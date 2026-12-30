"""Opt-in live RPC test. Run with python tests/cloud_smoke.py --run."""
import argparse
import http.client
import json
import re
import secrets
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import date, timedelta
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


class CheckFailed(Exception):
    pass


def check(condition, message):
    if not condition:
        raise CheckFailed(message)


def run():
    source = (ROOT / "public/config.js").read_text(encoding="utf-8")
    host = re.search(r"""url:\s*['"]https://([a-z0-9]+\.supabase\.co)/?['"]""", source)
    key = re.search(r"""key:\s*['"](sb_publishable_[A-Za-z0-9_-]+)['"]""", source)
    check(host and key, "Missing Supabase project URL or publishable key.")
    codes = json.loads((ROOT / ".local/cloud.json").read_text(encoding="utf-8-sig"))
    check(codes["group_code"] and codes["admin_code"], "Missing private test configuration.")

    def rpc(device, action, **fields):
        payload = {"device": device, "action": action, "code": codes["group_code"], **fields}
        # Do not follow redirects or include any credentials in the URL or diagnostics.
        conn = http.client.HTTPSConnection(host.group(1), timeout=15)
        try:
            conn.request("POST", "/rest/v1/rpc/room_api", json.dumps({"payload": payload}),
                         {"apikey": key.group(1), "Content-Type": "application/json"})
            response = conn.getresponse()
            check(response.status == 200, f"RPC HTTP {response.status}")
            result = json.loads(response.read())
            check(isinstance(result, dict), "Invalid RPC response.")
            return result
        finally:
            conn.close()

    day = (date(2099, 1, 1) + timedelta(days=secrets.randbelow(365))).isoformat()
    devices = [secrets.token_hex(32) for _ in range(2)]
    marker = "smoke-" + secrets.token_hex(12)
    dates = {"from": day, "to": day}
    wrong = rpc(devices[0], "list", **dates, code="deliberately-invalid")
    check(wrong.get("kind") == "access" and "bookings" not in wrong, "Wrong code accepted.")
    initial = rpc(devices[0], "list", **dates)
    check(initial.get("admin") is False and initial.get("rooms"), "Room list unavailable.")
    busy = {b["room"] for b in initial["bookings"]}
    room = next((r for r in initial["rooms"] if r["active"] and r["id"] not in busy), None)
    check(room, "No empty room on selected day. No writes attempted.")
    booking = dict(room=room["id"], date=day, start=540, end=600, name="联调测试", purpose=marker)
    phone = "+1 (202) 555-0148 转 123"
    print(f"PASS access and room list ({len(initial['rooms'])} rooms). Test date {day}.", flush=True)

    def records(device, **extra):
        page = rpc(device, "list", **dates, room=room["id"], **extra)
        check(page.get("admin") is bool(extra.get("admin")), "Incorrect role or list failure.")
        return [b for b in page["bookings"] if b["room"] == booking["room"]
                and b["date"] == day and b["name"] == booking["name"] and b["purpose"] == marker]

    start = threading.Barrier(len(devices), timeout=10)

    def reserve(device):
        start.wait()
        return rpc(device, "save", **booking, phone=phone)

    def clean():
        # Recover even after a write succeeded but its HTTP response was lost.
        for device in devices:
            for b in records(device):
                if b["mine"] is True:
                    result = rpc(device, "cancel", id=b["id"])
                    check(result.get("ok") is True, "Test cancellation failed.")
        check(not records(devices[0]), "A test record remains.")

    try:
        for missing in ({}, {"phone": "   "}, {"phone": None}):
            check(rpc(devices[0], "save", **booking, **missing).get("kind") == "validation",
                  "Missing phone was accepted for a new booking.")
        with ThreadPoolExecutor(max_workers=len(devices)) as pool:
            results = list(pool.map(reserve, devices))
        winners = [i for i, result in enumerate(results) if result.get("id")]
        check(len(winners) == 1 and sum(r.get("kind") == "conflict" for r in results) == 1,
              "Expected one success and one conflict.")
        winner = winners[0]
        owner, other = devices[winner], devices[1 - winner]
        item = results[winner]["id"]
        saved = records(owner)
        check(len(saved) == 1 and saved[0]["id"] == item and saved[0]["mine"] is True,
              "Booking ownership mismatch.")
        print("PASS simultaneous requests: one success, one conflict.")
        check(saved[0].get("hasPhone") is True and "phone" not in saved[0],
              "Unexpected contact data in schedule.")
        check(rpc(other, "contact", id=item, code="invalid").get("kind") == "access",
              "Contact visible without group access.")
        check(rpc(other, "contact", id=item) == {"phone": phone}, "Contact lookup failed.")
        check(rpc(owner, "save", **booking, id=item, phone="123").get("kind") == "validation",
              "Invalid phone was accepted.")
        check(rpc(owner, "save", **booking, id=item).get("kind") == "validation",
              "Phone omitted from edit was accepted.")
        check(rpc(owner, "save", **booking, id=item, phone="").get("kind") == "validation",
              "Empty phone was accepted.")
        check(rpc(other, "contact", id=item) == {"phone": phone}, "Rejected edit changed contact.")
        check(rpc(owner, "save", **booking, id=item, phone=phone).get("id")==item,
              "Owner edit failed.")
        print("PASS required phone on creation and edit, single-record access and owner edit.")
        edited = rpc(other, "save", **{**booking, "id": item, "start": 555, "phone": phone, "mine": True})
        check(edited.get("kind") == "permission", "Non-owner edit was not rejected.")
        deleted = rpc(other, "cancel", id=item)
        check(deleted.get("kind") == "permission", "Non-owner cancellation was not rejected.")
        adjacent = rpc(other, "save", **{**booking, "start": 600, "end": 660, "phone": phone})
        check(adjacent.get("id") and adjacent["id"] != item, "Adjacent booking failed.")
        rows = records(other, admin=codes["admin_code"])
        check(sorted((b["start"], b["end"], b["mine"]) for b in rows) ==
              [(540, 600, False), (600, 660, True)], "Unexpected administrator view.")
        print("PASS edit and cancellation permissions, adjacent slot and administrator view.")
    finally:
        for attempt in range(3):
            try:
                clean()
                print("PASS test bookings removed and no test records remain.")
                break
            except Exception:
                if attempt == 2:
                    raise CheckFailed(f"Unable to confirm cleanup for {day}.") from None
                time.sleep(1 + attempt)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument("--run", action="store_true", required=True,
                        help="Create and clean up synthetic reservations in the configured cloud project.")
    parser.parse_args()
    try:
        run()
    except CheckFailed as exc:
        sys.exit(f"FAIL {exc}")
    except Exception as exc:
        sys.exit(f"FAIL {type(exc).__name__}. Check local configuration and network access.")
