"""Local, same-origin server for the meeting room scheduler. Python 3.10+."""

import argparse
import hashlib
import json
import mimetypes
import os
import re
import secrets
import sqlite3
import sys
from contextlib import closing
from datetime import date, datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote, urlsplit


ROOT = Path(__file__).resolve().parent
LOCAL = ROOT / ".local"
BEIJING = timezone(timedelta(hours=8))
MAX_BODY = 16 * 1024


class Problem(Exception):
    def __init__(self, message, kind="validation", status=400):
        self.status = status
        self.payload = {"error": message, "kind": kind}
        super().__init__(message)


def credentials(folder):
    """Environment overrides never get written to disk."""
    keys = ("ROOM_CODE", "ROOM_ADMIN")
    path = folder / "credentials.json"
    defaults = {}
    if not all(os.getenv(k) for k in keys):
        folder.mkdir(mode=0o700, parents=True, exist_ok=True)
        if not path.exists():
            generated = {k: secrets.token_urlsafe(n) for k, n in zip(keys, (12, 24))}
            with open(path, "x", encoding="utf-8",
                      opener=lambda p, flags: os.open(p, flags, 0o600)) as f:
                json.dump(generated, f, indent=2)
        defaults = json.loads(path.read_text(encoding="utf-8"))
        print(f"未在环境变量中指定的口令请查看 {path}", flush=True)
    values = [os.getenv(k) or defaults.get(k) for k in keys]
    if (not all(isinstance(v, str) and v.strip() for v in values)
            or values[0] == values[1]):
        raise ValueError("群口令、管理口令必须非空且不同。")
    return tuple(values)


def initialize(path):
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    with closing(sqlite3.connect(path)) as db, db:
        db.executescript("""
            PRAGMA journal_mode=WAL;
            CREATE TABLE IF NOT EXISTS rooms (
                id TEXT PRIMARY KEY,
                building TEXT NOT NULL,
                number TEXT NOT NULL COLLATE NOCASE,
                active INTEGER NOT NULL CHECK(active IN (0,1)),
                UNIQUE(building, number)
            );
            CREATE TABLE IF NOT EXISTS bookings (
                id TEXT PRIMARY KEY,
                room TEXT NOT NULL REFERENCES rooms(id),
                date TEXT NOT NULL,
                start INTEGER NOT NULL,
                end INTEGER NOT NULL,
                name TEXT NOT NULL,
                purpose TEXT NOT NULL,
                owner BLOB NOT NULL,
                created TEXT NOT NULL,
                phone TEXT NOT NULL DEFAULT '',
                CHECK(0 <= start AND start < end AND end <= 1440)
            );
            CREATE INDEX IF NOT EXISTS schedule ON bookings(date, room, start);
        """)
        db.execute("BEGIN IMMEDIATE")
        if not any(col[1] == "phone" for col in db.execute("PRAGMA table_info(bookings)")):
            db.execute("ALTER TABLE bookings ADD COLUMN phone TEXT NOT NULL DEFAULT ''")
        db.executemany("INSERT OR IGNORE INTO rooms VALUES (?,?,?,1)", [
            ("a103", "信息北楼", "A103"), ("a104", "信息北楼", "A104"),
            ("a106", "信息北楼", "A106"), ("c204", "信息南楼", "C204"),
        ])


def field(data, key, label, limit=24, optional=False):
    value = data.get(key, "")
    if optional and value is None and key in ("room", "id"):
        return ""
    if not isinstance(value, str):
        raise Problem(f"{label}格式不正确。")
    value = value.strip()
    if re.search(r"[\x00-\x1f\x7f\ud800-\udfff]", value):
        raise Problem(f"{label}格式不正确。")
    if key == "number":
        value = value.upper()
    if not optional and not value:
        raise Problem(f"请填写{label}。")
    if len(value) > limit:
        raise Problem(f"{label}最多填写 {limit} 个字。")
    return value


def parse_day(value):
    if isinstance(value, str) and re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", value):
        try:
            return date.fromisoformat(value)
        except ValueError:
            pass
    raise Problem("请填写有效日期。")


def schedule(db, data, owner, admin):
    first, last = parse_day(data.get("from")), parse_day(data.get("to"))
    if not 0 <= (last - first).days < 93:
        raise Problem("结束日期不能早于开始日期，单次最多查询 93 天。")
    rooms = [dict(row, active=bool(row["active"])) for row in db.execute(
        "SELECT id, building, number, active FROM rooms ORDER BY building, number")]
    room = field(data, "room", "房间编号", 64, True)
    sql = """SELECT id, room, date, start, end, name, purpose, owner = ? AS mine, created,
                    phone <> '' AS hasPhone
             FROM bookings WHERE date BETWEEN ? AND ?"""
    args = [owner, first.isoformat(), last.isoformat()]
    if room:
        sql += " AND room = ?"
        args.append(room)
    rows = db.execute(sql + " ORDER BY date, start, room", args)
    bookings = [dict(r, mine=bool(r["mine"]), hasPhone=bool(r["hasPhone"])) for r in rows]
    return {"rooms": rooms, "bookings": bookings, "admin": admin}


def contact(db, data):
    bid = field(data, "id", "预约编号", 64, optional=True)
    row = db.execute("SELECT phone FROM bookings WHERE id=?", (bid,)).fetchone()
    if not row:
        raise Problem("没有操作权限或记录已不存在。", "permission", 403)
    return {"phone": row["phone"]}


def edit_room(db, data, admin):
    if not admin:
        raise Problem("仅管理员可管理房间。", "permission", 403)
    rid = field(data, "id", "房间编号", 64, True)
    building = field(data, "building", "楼宇名称")
    number = field(data, "number", "房间号")
    active = data.get("active")
    if not isinstance(active, bool):
        raise Problem("请选择房间启用状态。")
    try:
        if rid:
            updated = db.execute("UPDATE rooms SET building=?, number=?, active=? WHERE id=?",
                                 (building, number, active, rid))
            if not updated.rowcount:
                raise Problem("房间不存在，请刷新后重试。")
        else:
            rid = secrets.token_hex(16)
            db.execute("INSERT INTO rooms VALUES (?,?,?,?)", (rid, building, number, active))
    except sqlite3.IntegrityError:
        raise Problem("该楼宇已存在同号房间。", "conflict", 409) from None
    return {"id": rid}


def edit_booking(db, data, owner, admin):
    cancel = data["action"] == "cancel"
    bid = field(data, "id", "预约编号", 64, optional=True)
    today = datetime.now(BEIJING).date()
    if bid or cancel:
        row = db.execute("SELECT owner,date FROM bookings WHERE id=?", (bid,)).fetchone()
        if not row or (not admin and not secrets.compare_digest(row["owner"], owner)):
            raise Problem("没有操作权限或记录已不存在。", "permission", 403)
        if cancel:
            db.execute("DELETE FROM bookings WHERE id=?", (bid,))
            return {"ok": True}
        if row["date"] < today.isoformat():
            raise Problem("不能修改过去的预约。", "permission", 403)

    room = field(data, "room", "房间编号", 64)
    day = parse_day(data.get("date"))
    if day < today:
        raise Problem("不能预约过去的日期。")
    start, end = data.get("start"), data.get("end")
    if type(start) is not int or type(end) is not int or not 0 <= start < end <= 1440:
        raise Problem("请在当天范围内选择有效时段，结束时间须晚于开始时间。")
    name = field(data, "name", "预约人")
    purpose = field(data, "purpose", "事由", 60, True)
    # A missing field from an older client preserves the number. An explicit "" clears it.
    phone = field(data, "phone", "联系电话", 32, True) if "phone" in data else None
    if phone and (not re.fullmatch(r"[0-9+() #转xX-]+", phone)
                  or not 5 <= len(re.findall(r"[0-9]", phone)) <= 20):
        raise Problem("请填写有效的联系电话，包含 5 至 20 位数字。")
    if not db.execute("SELECT 1 FROM rooms WHERE id=? AND active=1", (room,)).fetchone():
        raise Problem("该房间不存在或已停用。")
    # A single write transaction covers both the overlap check and the mutation.
    # Intervals are half-open, so adjacent bookings never conflict.
    busy = db.execute("""SELECT 1 FROM bookings WHERE room=? AND date=? AND id<>?
                         AND start < ? AND end > ? LIMIT 1""",
                      (room, day.isoformat(), bid, end, start)).fetchone()
    if busy:
        raise Problem("该房间在所选时段已有预约，请调整时间或更换房间。", "conflict", 409)
    values = (room, day.isoformat(), start, end, name, purpose)
    if bid:
        db.execute("""UPDATE bookings SET room=?, date=?, start=?, end=?, name=?, purpose=?,
                      phone=coalesce(?,phone) WHERE id=?""", (*values, phone, bid))
    else:
        bid = secrets.token_hex(16)
        now = datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
        db.execute("""INSERT INTO bookings (id,room,date,start,end,name,purpose,owner,created,phone)
                      VALUES (?,?,?,?,?,?,?,?,?,?)""", (bid, *values, owner, now, phone or ""))
    return {"id": bid}


def matches(value, expected):
    return (isinstance(value, str) and
            secrets.compare_digest(value.encode("utf-8", "replace"), expected.encode("utf-8")))


class RoomServer(ThreadingHTTPServer):
    request_queue_size = 64

    def __init__(self, address, database, codes, public=ROOT / "public"):
        self.public = public.resolve()
        self.database = database.resolve()
        if self.database.is_relative_to(self.public):
            raise ValueError("数据库不能放在网页目录中。")
        self.code, self.admin = codes
        initialize(self.database)
        super().__init__(address, Handler)

    def dispatch(self, data):
        if not isinstance(data, dict):
            raise Problem("请提交 JSON 对象。")
        if not matches(data.get("code"), self.code):
            raise Problem("群口令不正确。", "access", 403)
        admin = matches(data.get("admin"), self.admin)
        if data.get("admin") not in (None, "") and not admin:
            raise Problem("管理口令不正确。", "permission", 403)
        device = data.get("device")
        if not isinstance(device, str) or not re.fullmatch(r"[a-fA-F0-9]{64}", device):
            raise Problem("设备凭证无效，请重新进入。")
        owner = hashlib.sha256(bytes.fromhex(device)).digest()
        action = data.get("action")
        with closing(sqlite3.connect(self.database, timeout=10)) as db, db:
            db.row_factory = sqlite3.Row
            db.execute("PRAGMA foreign_keys=ON")
            if action == "list":
                db.execute("BEGIN")
                return schedule(db, data, owner, admin)
            if action == "contact":
                return contact(db, data)
            db.execute("BEGIN IMMEDIATE")
            if action == "room":
                return edit_room(db, data, admin)
            if action in ("save", "cancel"):
                return edit_booking(db, data, owner, admin)
            raise Problem("未知操作。")


class Handler(BaseHTTPRequestHandler):
    timeout = 15

    def log_message(self, *args):
        pass  # Do not log request paths, credentials or booking data.

    def respond(self, status, body, mime):
        self.send_response(status)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("X-Frame-Options", "DENY")
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def send_json(self, status, payload):
        self.respond(status, json.dumps(payload, ensure_ascii=False).encode("utf-8"),
                     "application/json; charset=utf-8")

    def do_POST(self):
        try:
            if urlsplit(self.path).path != "/api":
                raise Problem("地址不存在。", status=404)
            if self.headers.get_content_type() != "application/json":
                raise Problem("请提交 JSON 数据。", status=415)
            size = int(self.headers.get("Content-Length", "0"))
            if not 0 < size <= MAX_BODY:
                raise Problem("请求为空或过大。", status=413)
            body = json.loads(self.rfile.read(size).decode("utf-8"))
            result = self.server.dispatch(body)
        except Problem as exc:
            self.send_json(exc.status, exc.payload)
        except (ValueError, RecursionError):
            self.send_json(400, {"kind": "validation", "error": "请求格式不正确。"})
        except sqlite3.Error as exc:
            print(f"数据库错误 {type(exc).__name__}", file=sys.stderr)
            self.send_json(500, {"kind": "validation", "error": "数据库暂时不可用，请稍后重试。"})
        else:
            self.send_json(200, result)

    def do_GET(self):
        try:
            path = unquote(urlsplit(self.path).path)
            if path == "/api":
                return self.send_json(405, {"kind": "validation", "error": "请使用 POST 请求。"})
            parts = ("index.html" if path == "/" else path.lstrip("/")).split("/")
            if any(not re.fullmatch(r"[\w@-][\w.@ -]*", p) or p.endswith((".", " "))
                   for p in parts):
                raise ValueError
            root = self.server.public
            target = root.joinpath(*parts).resolve(strict=True)
            if not target.is_relative_to(root) or not target.is_file():
                raise ValueError
            body = target.read_bytes()
            mime = {".js": "text/javascript", ".mjs": "text/javascript",
                    ".css": "text/css", ".webmanifest": "application/manifest+json"}.get(
                target.suffix.lower()) or mimetypes.guess_type(target.name)[0]
        except (OSError, ValueError, RuntimeError):
            self.respond(404, b"Not found", "text/plain")
            return
        if mime and mime.startswith("text/"):
            mime += "; charset=utf-8"
        self.respond(200, body, mime or "application/octet-stream")

    do_HEAD = do_GET


def main():
    parser = argparse.ArgumentParser(description="西海岸场地预约本地服务")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8000)
    parser.add_argument("--db", type=Path, default=LOCAL / "rooms.sqlite3")
    args = parser.parse_args()
    with RoomServer((args.host, args.port), args.db, credentials(LOCAL)) as server:
        print(f"预约服务已启动 http://{args.host}:{server.server_port}/", flush=True)
        if args.host not in ("127.0.0.1", "localhost"):
            print("当前服务使用 HTTP，仅适用于可信局域网。公网部署请使用 HTTPS。", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()
