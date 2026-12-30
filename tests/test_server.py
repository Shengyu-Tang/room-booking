"""Run from the repository root: python -B -m unittest discover -s tests -v"""

from concurrent.futures import ThreadPoolExecutor
from contextlib import closing, redirect_stdout
from datetime import datetime, timedelta
import hashlib
from http.client import HTTPConnection
from io import StringIO
import json
import os
from pathlib import Path
import sqlite3
import tempfile
import threading
import unittest
from unittest.mock import patch

from server import BEIJING, RoomServer, credentials, initialize


class RoomTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.folder = Path(directory.name)
        public = self.folder / "public"
        public.mkdir()
        (public / "index.html").write_text("预约", encoding="utf-8")
        (public / "app.js").write_text("1", encoding="utf-8")
        self.db = self.folder / "test.sqlite3"
        self.http = RoomServer(("127.0.0.1", 0), self.db, ("群口令", "管理"), public)
        thread = threading.Thread(target=self.http.serve_forever, args=(0.01,), daemon=True)
        thread.start()
        self.addCleanup(self.http.server_close)
        self.addCleanup(thread.join, 5)
        self.addCleanup(self.http.shutdown)
        self.day = datetime.now(BEIJING).date() + timedelta(days=7)
        self.first = self.day.isoformat()
        self.second = (self.day + timedelta(days=1)).isoformat()
        self.booking = {"action": "save", "room": "a104", "date": self.first,
                        "start": 540, "end": 600, "name": "小甲", "phone": "12345#12"}
        self.query = {"action": "list", "from": self.first, "to": self.second}

    def request(self, path, body=None, mime="application/json"):
        with closing(HTTPConnection(*self.http.server_address, timeout=10)) as client:
            client.request("GET" if body is None else "POST", path, body, {"Content-Type": mime})
            result = client.getresponse()
            return result.status, result.read()

    def post(self, payload, **changes):
        data = {"device": "a1" * 32, "code": "群口令", **payload, **changes}
        status, body = self.request("/api", json.dumps(data).encode())
        return status, json.loads(body)

    def ok(self, payload, **changes):
        status, body = self.post(payload, **changes)
        self.assertEqual(status, 200, body)
        return body

    def fail(self, kind, payload, **changes):
        status, body = self.post(payload, **changes)
        self.assertEqual(status, {"validation": 400, "access": 403,
                                  "permission": 403, "conflict": 409}[kind], body)
        self.assertEqual(body["kind"], kind)
        self.assertTrue(body["error"])

    def test_static_and_malformed_requests(self):
        self.assertEqual(self.request("/"), (200, "预约".encode()))
        self.assertEqual(self.request("/app.js?v=3"), (200, b"1"))
        for path in ("/../test.sqlite3", "/%2e%2e/test.sqlite3", "/..%5Ctest.sqlite3",
                     "/.local/credentials.json", "/test.sqlite3", "/index.html:stream"):
            self.assertEqual(self.request(path)[0], 404)
        self.assertEqual(self.request("/api")[0], 405)
        self.assertEqual(self.request("/api", b"{}", "text/plain")[0], 415)
        self.assertEqual(self.request("/api", b"{")[0], 400)
        self.assertEqual(self.request("/api", b"[]" * 9000)[0], 413)
        with self.assertRaises(ValueError):
            RoomServer(("127.0.0.1", 0), self.db, ("x", "y"), self.folder)

    def test_secret_file_and_storage(self):
        with patch.dict(os.environ, {"ROOM_CODE": "", "ROOM_ADMIN": ""}), redirect_stdout(StringIO()) as output:
            code, admin = credentials(self.folder)
            self.assertNotEqual(code, admin)
            self.assertEqual((code, admin), credentials(self.folder))
            os.environ["ROOM_CODE"] = "覆盖默认"
            self.assertEqual(credentials(self.folder), ("覆盖默认", admin))
        self.assertNotIn(code, output.getvalue())
        self.assertNotIn(admin, output.getvalue())
        self.assertNotIn("覆盖默认", (self.folder / "credentials.json").read_text())
        self.ok(self.booking)
        with closing(sqlite3.connect(self.db)) as db:
            owner = db.execute("SELECT owner FROM bookings").fetchone()[0]
            self.assertNotEqual(owner, bytes.fromhex("a1" * 32))

    def test_authentication_and_validation(self):
        self.fail("access", self.query, code="")
        self.fail("permission", self.query, admin="错误")
        self.fail("validation", self.query, device="a" * 63)
        self.fail("validation", self.query, action="other")
        for changes in [{"name": "   "}, {"name": "字" * 25}, {"purpose": "文" * 61},
                        {"start": -1}, {"start": True}, {"start": 100.5}, {"end": 1441},
                        {"end": 540}, {"end": 539}, {"room": "unknown"},
                        {"date": "2020-01-01"}, {"date": "2100-02-29"}, {"date": "21000301"}]:
            self.fail("validation", self.booking, **changes)
        self.fail("validation", self.query, **{"from": self.second, "to": self.first})
        self.fail("validation", self.query, to=(self.day + timedelta(days=93)).isoformat())
        self.ok(self.query, to=(self.day + timedelta(days=92)).isoformat())

    def test_list_filters_and_persistence(self):
        saved = self.ok(self.booking, name="   小甲 ", purpose="讨论")
        self.ok(self.booking, room="c204", device="b2" * 32)
        self.ok(self.booking, date=self.second)
        initialize(self.db)
        result = self.ok(self.query)
        self.assertEqual([r["id"] for r in result["rooms"]], ["a103", "a104", "a106", "c204"])
        self.assertFalse(result["admin"])
        self.assertEqual(len(result["bookings"]), 3)
        mine, other = self.ok(self.query, to=self.first)["bookings"]
        self.assertEqual(mine["id"], saved["id"])
        self.assertEqual(set(mine), {"id", "room", "date", "start", "end", "name",
                                     "purpose", "mine", "created", "hasPhone"})
        self.assertIs(mine["hasPhone"], True)
        self.assertTrue(mine["mine"])
        self.assertFalse(other["mine"])
        self.assertEqual(mine["name"], "小甲")
        self.assertEqual(mine["purpose"], "讨论")
        self.assertTrue(mine["created"].endswith("Z"))
        self.assertEqual(self.ok(self.query, room="c204")["bookings"], [other])

    def test_migrate_existing_bookings(self):
        old = self.folder / "legacy.sqlite3"
        with closing(sqlite3.connect(old)) as db, db:
            db.execute("""CREATE TABLE bookings (
                id TEXT PRIMARY KEY, room TEXT NOT NULL REFERENCES rooms(id),
                date TEXT NOT NULL, start INTEGER NOT NULL, end INTEGER NOT NULL,
                name TEXT NOT NULL, purpose TEXT NOT NULL, owner BLOB NOT NULL,
                created TEXT NOT NULL, CHECK(0 <= start AND start < end AND end <= 1440))""")
            owner = hashlib.sha256(bytes.fromhex("a1" * 32)).digest()
            db.executemany("""INSERT INTO bookings VALUES
                           (?,'a104',?,540,600,'小甲','原预约',?, '2026-01-01T00:00:00Z')""",
                           [("old", self.first, owner), ("old2", self.second, owner)])
        initialize(old)
        self.http.database = old
        self.ok({"action": "cancel", "id": "old2"})
        saved, = self.ok(self.query)["bookings"]
        self.assertEqual((saved["id"], saved["purpose"], saved["created"]),
                         ("old", "原预约", "2026-01-01T00:00:00Z"))
        self.assertIs(saved["hasPhone"], False)
        request = {"action": "contact", "id": "old"}
        self.assertEqual(self.ok(request), {"phone": ""})
        self.fail("validation", self.booking, id="old", phone="", purpose="未补电话")
        self.assertEqual(self.ok(self.query)["bookings"], [saved])
        self.ok(self.booking, id="old", phone="12345")
        initialize(old)
        self.assertEqual(self.ok(request), {"phone": "12345"})
        self.fail("conflict", self.booking)

    def test_contact_is_single_record_only(self):
        phone = "+86 (0532) 1234-5678 转123"
        bid = self.ok(self.booking, phone="  " + phone + "  ")["id"]
        second = self.ok(self.booking, date=self.second, phone="54321")["id"]
        other = "b2" * 32
        for role in ({}, {"device": other}, {"admin": "管理"}):
            result = self.ok(self.query, **role)
            self.assertEqual(len(result["bookings"]), 2)
            for row in result["bookings"]:
                self.assertIs(row["hasPhone"], True)
                self.assertNotIn("phone", row)
            body = json.dumps(result, ensure_ascii=False)
            self.assertNotIn(phone, body)
            self.assertNotIn("54321", body)
        request = {"action": "contact", "id": bid}
        self.assertEqual(self.ok(request, device=other), {"phone": phone})
        self.assertEqual(self.ok(request, id=second, admin="管理"), {"phone": "54321"})
        self.fail("access", request, code="")
        self.fail("access", request, code="错误", admin="管理")
        self.fail("permission", request, admin="错误")
        self.fail("validation", request, device="无效")
        self.fail("permission", request, id="unknown")
        self.fail("permission", {"action": "contact"})
        self.fail("validation", request, id=[bid, second])
        self.ok({"action": "cancel", "id": bid})
        self.fail("permission", request)

    def test_phone_required_for_new_and_updated_bookings(self):
        missing = self.booking.copy()
        del missing["phone"]
        self.fail("validation", missing)
        bid = self.ok(self.booking)["id"]
        self.fail("validation", missing, id=bid)
        self.fail("validation", missing, id=bid, device="b2" * 32, admin="管理")
        self.fail("permission", missing, id=bid, device="b2" * 32)
        self.assertEqual(self.ok({"action": "contact", "id": bid}), {"phone": "12345#12"})

    def test_edit_phone(self):
        bid = self.ok(self.booking)["id"]
        request = {"action": "contact", "id": bid}
        self.ok(self.booking, id=bid, purpose="更新事由")
        self.ok(self.booking, id=bid, device="b2" * 32, admin="管理")
        self.fail("permission", self.booking, id=bid, device="b2" * 32, phone="")
        self.assertEqual(self.ok(request), {"phone": "12345#12"})
        for number in ("12345", "12345x123", "12345X123", "1" * 20 + "-" * 12):
            with self.subTest(number=number):
                self.ok(self.booking, id=bid, phone=number)
                self.assertEqual(self.ok(request), {"phone": number.strip()})
                self.assertIs(self.ok(self.query)["bookings"][0]["hasPhone"], True)

    def test_invalid_phone_not_saved(self):
        bid = self.ok(self.booking, phone="12345")["id"]
        for number in ("", "  ", "\t　", None, 12345, True, [], {}, "1234", "++-#",
                       "1" * 21, "1" * 20 + "-" * 13,
                       "12345a", "12345\n67", "12345.6", "12345/6", "１２３４５", "12345（6）"):
            with self.subTest(number=number):
                self.fail("validation", self.booking, date=self.second, phone=number)
                self.fail("validation", self.booking, id=bid, phone=number)
        self.assertEqual(len(self.ok(self.query)["bookings"]), 1)
        self.assertEqual(self.ok({"action": "contact", "id": bid}), {"phone": "12345"})

    def test_time_boundaries_and_atomic_edits(self):
        current = self.ok(self.booking)["id"]
        self.ok(self.booking, start=0, end=540)
        self.ok(self.booking, start=600, end=1440)
        self.ok(self.booking, id=current, purpose="变更事由")
        self.fail("conflict", self.booking, id=current, end=601)
        self.assertEqual(self.ok(self.query)["bookings"][1]["end"], 600)
        self.ok(self.booking, date=self.second, start=0, end=1440)
        self.fail("conflict", self.booking, date=self.second)
        self.fail("conflict", self.booking, start=0, end=1440, room="a104")

    def test_owner_and_admin(self):
        bid = self.ok(self.booking)["id"]
        other = {"device": "ff" * 32, "id": bid}
        self.fail("permission", self.booking, **other)
        self.fail("permission", self.booking, **other, action="cancel")
        self.fail("permission", {"action": "cancel"}, **other)
        self.ok(self.booking, **other, admin="管理", name="代为调整")
        self.assertTrue(self.ok(self.query)["bookings"][0]["mine"])
        self.assertTrue(self.ok(self.query, admin="管理")["admin"])
        self.ok({"action": "cancel", "id": bid})
        self.assertFalse(self.ok(self.query)["bookings"])
        self.fail("permission", self.booking, id=bid)
        self.fail("permission", {"action": "cancel"})
        bid = self.ok(self.booking)["id"]
        self.ok({"action": "cancel", "id": bid, "device": "ff" * 32, "admin": "管理"})

    def test_room_management_and_deactivation(self):
        room = {"action": "room", "building": "信息北楼", "number": "a999", "active": True}
        self.fail("permission", room)
        room["admin"] = "管理"
        self.fail("validation", room, active=1)
        rid = self.ok(room)["id"]
        self.fail("conflict", room, number="A999")
        self.ok(room, building="信息南楼")
        bid = self.ok(self.booking, room=rid)["id"]
        self.ok(room, id=rid, active=False)
        result = self.ok(self.query)
        updated = next(r for r in result["rooms"] if r["id"] == rid)
        self.assertFalse(updated["active"])
        self.assertEqual(updated["number"], "A999")
        self.assertEqual(result["bookings"][0]["id"], bid)
        self.fail("validation", self.booking, room=rid, date=self.second)
        self.ok({"action": "cancel", "id": bid})

    def test_simultaneous_bookings(self):
        barrier = threading.Barrier(10)

        def reserve(i):
            barrier.wait(timeout=10)
            return self.post(self.booking, device=f"{i:064x}")[0]

        with ThreadPoolExecutor(max_workers=10) as pool:
            statuses = list(pool.map(reserve, range(10)))
        self.assertCountEqual(statuses, [200] + [409] * 9)
        self.assertEqual(len(self.ok(self.query)["bookings"]), 1)


if __name__ == "__main__":
    unittest.main()
