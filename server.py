"""Local-First Sync & Static File Server for СмартФерма.

Uses Python standard library only (http.server + sqlite3) to store farm snapshots
and merge offline change queues from mobile/web clients.
"""

from __future__ import annotations

import argparse
import json
import mimetypes
import os
import sqlite3
from datetime import datetime, timezone
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

from domain import calculate_dosage, calculate_ration_and_warehouse, check_inbreeding, evaluate_geofences

BASE_DIR = Path(__file__).resolve().parent
STATIC_DIR = BASE_DIR / "static"
DEFAULT_DB_PATH = BASE_DIR / "data" / "smartferma.db"


def default_seed_state() -> dict[str, Any]:
    """Create rich realistic initial farm state for СмартФерма."""
    return {
        "farmName": "Ферма «Алатау»",
        "currency": "₽",
        "plan": "fermer_pro",  # freemium | fermer_pro | enterprise
        "role": "Владелец",
        "lastSyncAt": datetime.now(timezone.utc).isoformat(),
        "herdLocation": {
            "activeSectorId": "sec-barn",
            "movedAt": "2026-11-28T07:30:00+05:00",
        },
        "animals": [
            {
                "id": "an-1",
                "tag": "KZ-1001",
                "rfid": "RFID-900118001",
                "name": "Буран",
                "breed": "Казахская белоголовая",
                "sex": "M",
                "birthDate": "2023-03-14",
                "goal": "откорм",
                "motherId": None,
                "fatherId": None,
                "weightKg": 520,
                "expectedDailyGainKg": 1.1,
                "milkYieldLiters": 0,
                "status": "active",
                "isLeader": True,
                "weighings": [
                    {"date": "2026-09-15", "weightKg": 468},
                    {"date": "2026-10-15", "weightKg": 495},
                    {"date": "2026-11-20", "weightKg": 520},
                ],
                "events": [
                    {"date": "2026-10-02", "type": "Вакцинация", "title": "Ящур (плановая)"},
                    {"date": "2026-11-05", "type": "Обработка", "title": "Ивермектин 1% (10.4 мл)"},
                ],
            },
            {
                "id": "an-2",
                "tag": "KZ-1002",
                "rfid": "RFID-900118002",
                "name": "Зорька",
                "breed": "Симментальская",
                "sex": "F",
                "birthDate": "2022-04-20",
                "goal": "удой",
                "motherId": None,
                "fatherId": None,
                "weightKg": 485,
                "expectedDailyGainKg": 0.15,
                "milkYieldLiters": 18.5,
                "status": "active",
                "isLeader": True,
                "weighings": [
                    {"date": "2026-09-15", "weightKg": 475},
                    {"date": "2026-11-20", "weightKg": 485},
                ],
                "events": [
                    {"date": "2026-05-12", "type": "Отёл", "title": "Отёл: телочка Астра (KZ-1004)"},
                    {"date": "2026-10-02", "type": "Вакцинация", "title": "Сибирская язва"},
                ],
            },
            {
                "id": "an-3",
                "tag": "KZ-1003",
                "rfid": "RFID-900118003",
                "name": "Алтай",
                "breed": "Герефорд",
                "sex": "M",
                "birthDate": "2024-02-11",
                "goal": "откорм",
                "motherId": "an-2",
                "fatherId": "an-1",
                "weightKg": 390,
                "expectedDailyGainKg": 1.05,
                "milkYieldLiters": 0,
                "status": "active",
                "isLeader": False,
                "weighings": [
                    {"date": "2026-09-15", "weightKg": 338},
                    {"date": "2026-10-15", "weightKg": 365},
                    {"date": "2026-11-20", "weightKg": 390},
                ],
                "events": [
                    {"date": "2026-10-10", "type": "Витамины", "title": "Витам 40 мл"},
                ],
            },
            {
                "id": "an-4",
                "tag": "KZ-1004",
                "rfid": "RFID-900118004",
                "name": "Астра",
                "breed": "Симментальская",
                "sex": "F",
                "birthDate": "2025-05-12",
                "goal": "зимовка",
                "motherId": "an-2",
                "fatherId": "an-1",
                "weightKg": 240,
                "expectedDailyGainKg": 0.65,
                "milkYieldLiters": 0,
                "status": "active",
                "isLeader": False,
                "weighings": [
                    {"date": "2026-09-15", "weightKg": 205},
                    {"date": "2026-11-20", "weightKg": 240},
                ],
                "events": [
                    {"date": "2026-09-25", "type": "Вакцинация", "title": "Бруцеллёз"},
                ],
            },
            {
                "id": "an-5",
                "tag": "KZ-1005",
                "rfid": "RFID-900118005",
                "name": "Марта",
                "breed": "Голштинская",
                "sex": "F",
                "birthDate": "2021-08-03",
                "goal": "удой",
                "motherId": None,
                "fatherId": None,
                "weightKg": 510,
                "expectedDailyGainKg": 0.1,
                "milkYieldLiters": 22.0,
                "status": "active",
                "isLeader": False,
                "weighings": [
                    {"date": "2026-10-15", "weightKg": 506},
                    {"date": "2026-11-20", "weightKg": 510},
                ],
                "events": [
                    {"date": "2026-10-02", "type": "Вакцинация", "title": "Ящур (плановая)"},
                ],
            },
            {
                "id": "an-6",
                "tag": "KZ-1006",
                "rfid": "RFID-900118006",
                "name": "Гром",
                "breed": "Абердин-ангус",
                "sex": "M",
                "birthDate": "2023-05-19",
                "goal": "откорм",
                "motherId": None,
                "fatherId": None,
                "weightKg": 460,
                "expectedDailyGainKg": 1.15,
                "milkYieldLiters": 0,
                "status": "active",
                "isLeader": False,
                "weighings": [
                    {"date": "2026-10-15", "weightKg": 430},
                    {"date": "2026-11-20", "weightKg": 460},
                ],
                "events": [
                    {"date": "2026-11-01", "type": "Взвешивание", "title": "Привес +1.0 кг/день"},
                ],
            },
        ],
        "inventory": [
            {"id": "inv-1", "name": "Сено луговое (тюки)", "category": "hay", "stockKg": 2200, "costPerKg": 11},
            {"id": "inv-2", "name": "Зерносмесь (ячмень + овёс)", "category": "grain", "stockKg": 2100, "costPerKg": 22},
            {"id": "inv-3", "name": "Силос кукурузный", "category": "silage", "stockKg": 4800, "costPerKg": 7},
            {"id": "inv-4", "name": "Премикс и соль-лизунец", "category": "mineral", "stockKg": 180, "costPerKg": 65},
        ],
        "vetTasks": [
            {
                "id": "vt-1",
                "title": "Плановая дегельминтизация (Альбен / Ивермектин)",
                "group": "Все группы (> 6 мес)",
                "dueDate": "2026-11-29",
                "status": "pending",
                "drugId": "ivermectin",
            },
            {
                "id": "vt-2",
                "title": "Витаминизация зимнего периода",
                "group": "Молодняк и откорм",
                "dueDate": "2026-12-03",
                "status": "pending",
                "drugId": "vitam",
            },
            {
                "id": "vt-3",
                "title": "Ревакцинация против ящура",
                "group": "Основное стадо",
                "dueDate": "2026-12-15",
                "status": "pending",
                "drugId": None,
            },
            {
                "id": "vt-4",
                "title": "Вакцинация против сибирской язвы",
                "group": "Все стадо",
                "dueDate": "2026-10-02",
                "status": "done",
                "drugId": None,
            },
        ],
        "pastures": [
            {
                "id": "sec-barn",
                "name": "База и зимний загон",
                "isBarn": True,
                "grassHealth": 0,
                "areaHa": 2.5,
                "status": "active",
                "polygon": [[10, 62], [32, 62], [32, 88], [10, 88]],
                "center": [21, 75],
            },
            {
                "id": "sec-a",
                "name": "Сектор А: Северный луг",
                "isBarn": False,
                "grassHealth": 88,
                "areaHa": 18.0,
                "status": "ready",
                "polygon": [[12, 12], [52, 10], [50, 44], [14, 46]],
                "center": [32, 28],
            },
            {
                "id": "sec-b",
                "name": "Сектор Б: Пойма реки",
                "isBarn": False,
                "grassHealth": 94,
                "areaHa": 24.0,
                "status": "ready",
                "polygon": [[54, 12], [90, 14], [88, 48], [52, 46]],
                "center": [71, 30],
            },
            {
                "id": "sec-c",
                "name": "Сектор В: Южный склон (восстановление)",
                "isBarn": False,
                "grassHealth": 34,
                "areaHa": 16.5,
                "status": "resting",
                "polygon": [[42, 52], [88, 52], [86, 88], [40, 86]],
                "center": [64, 70],
            },
        ],
        "waterPoints": [
            {"id": "wp-1", "name": "Скважина на базе", "x": 28, "y": 78},
            {"id": "wp-2", "name": "Родник Северный", "x": 45, "y": 24},
            {"id": "wp-3", "name": "Брод у реки", "x": 76, "y": 42},
        ],
        "trackers": [
            {"id": "tr-1", "animalId": "an-1", "animalName": "Буран", "batteryPct": 86, "x": 20, "y": 74},
            {"id": "tr-2", "animalId": "an-2", "animalName": "Зорька", "batteryPct": 72, "x": 24, "y": 77},
        ],
        "vetReports": [],
    }


class FarmStore:
    """SQLite persistence layer storing the canonical synced farm document and sync log."""

    def __init__(self, db_path: Path | str = DEFAULT_DB_PATH) -> None:
        self.db_path = Path(db_path)
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._init_db()

    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(self.db_path)
        conn.row_factory = sqlite3.Row
        return conn

    def _init_db(self) -> None:
        conn = self._connect()
        try:
            with conn:
                conn.execute(
                    """
                    CREATE TABLE IF NOT EXISTS farm_state (
                        id INTEGER PRIMARY KEY CHECK (id = 1),
                        payload TEXT NOT NULL,
                        version INTEGER NOT NULL DEFAULT 1,
                        updated_at TEXT NOT NULL
                    )
                    """
                )
                conn.execute(
                    """
                    CREATE TABLE IF NOT EXISTS sync_log (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        client_op_id TEXT UNIQUE,
                        action TEXT NOT NULL,
                        created_at TEXT NOT NULL
                    )
                    """
                )
                row = conn.execute("SELECT id FROM farm_state WHERE id = 1").fetchone()
                if not row:
                    seed = json.dumps(default_seed_state(), ensure_ascii=False)
                    now = datetime.now(timezone.utc).isoformat()
                    conn.execute(
                        "INSERT INTO farm_state (id, payload, version, updated_at) VALUES (1, ?, 1, ?)",
                        (seed, now),
                    )
        finally:
            conn.close()

    def get_state(self) -> tuple[dict[str, Any], int]:
        conn = self._connect()
        try:
            row = conn.execute("SELECT payload, version FROM farm_state WHERE id = 1").fetchone()
            return json.loads(row["payload"]), int(row["version"])
        finally:
            conn.close()

    def save_state(self, state: dict[str, Any], ops: list[dict[str, Any]] | None = None) -> tuple[dict[str, Any], int]:
        now = datetime.now(timezone.utc).isoformat()
        state["lastSyncAt"] = now
        serialized = json.dumps(state, ensure_ascii=False)
        conn = self._connect()
        try:
            with conn:
                row = conn.execute("SELECT version FROM farm_state WHERE id = 1").fetchone()
                new_version = (int(row["version"]) + 1) if row else 1
                conn.execute(
                    "UPDATE farm_state SET payload = ?, version = ?, updated_at = ? WHERE id = 1",
                    (serialized, new_version, now),
                )
                for op in ops or []:
                    op_id = op.get("id")
                    action = op.get("action", "update")
                    if op_id:
                        conn.execute(
                            "INSERT OR IGNORE INTO sync_log (client_op_id, action, created_at) VALUES (?, ?, ?)",
                            (str(op_id), str(action), now),
                        )
            return state, new_version
        finally:
            conn.close()


def make_handler(store: FarmStore):
    class SmartFermaHandler(BaseHTTPRequestHandler):
        def _send_json(self, data: Any, status: int = 200) -> None:
            body = json.dumps(data, ensure_ascii=False).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)

        def _read_json(self) -> dict[str, Any]:
            length = int(self.headers.get("Content-Length", "0") or 0)
            raw = self.rfile.read(length) if length > 0 else b"{}"
            return json.loads(raw.decode("utf-8"))

        def log_message(self, format: str, *args: Any) -> None:  # noqa: A003
            return

        def do_GET(self) -> None:
            parsed = urlparse(self.path)
            path = parsed.path

            if path == "/api/health":
                _, version = store.get_state()
                self._send_json({"ok": True, "version": version, "serverTime": datetime.now(timezone.utc).isoformat()})
                return

            if path == "/api/state":
                state, version = store.get_state()
                self._send_json(
                    {
                        "version": version,
                        "state": state,
                        "analytics": calculate_ration_and_warehouse(state),
                        "geofenceAlerts": evaluate_geofences(state),
                    }
                )
                return

            # Serve static PWA files
            rel_path = "index.html" if path in ("/", "") else path.lstrip("/")
            candidate = (STATIC_DIR / rel_path).resolve()
            if not str(candidate).startswith(str(STATIC_DIR.resolve())) or not candidate.is_file():
                candidate = STATIC_DIR / "index.html"
            if not candidate.is_file():
                self.send_error(HTTPStatus.NOT_FOUND)
                return
            mime, _ = mimetypes.guess_type(str(candidate))
            if candidate.suffix == ".webmanifest":
                mime = "application/manifest+json"
            data = candidate.read_bytes()
            self.send_response(200)
            self.send_header("Content-Type", f"{mime or 'application/octet-stream'}; charset=utf-8")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def do_POST(self) -> None:
            parsed = urlparse(self.path)
            path = parsed.path
            try:
                body = self._read_json()
            except Exception:
                self._send_json({"error": "Invalid JSON body"}, status=400)
                return

            if path == "/api/sync":
                incoming_state = body.get("state")
                ops = body.get("ops", [])
                if not isinstance(incoming_state, dict) or "animals" not in incoming_state:
                    self._send_json({"error": "Missing valid state payload"}, status=400)
                    return
                saved, version = store.save_state(incoming_state, ops=ops)
                self._send_json(
                    {
                        "ok": True,
                        "version": version,
                        "state": saved,
                        "analytics": calculate_ration_and_warehouse(saved),
                        "geofenceAlerts": evaluate_geofences(saved),
                    }
                )
                return

            if path == "/api/reset":
                saved, version = store.save_state(default_seed_state(), ops=[{"id": f"reset-{datetime.now().timestamp()}", "action": "reset"}])
                self._send_json(
                    {
                        "ok": True,
                        "version": version,
                        "state": saved,
                        "analytics": calculate_ration_and_warehouse(saved),
                        "geofenceAlerts": evaluate_geofences(saved),
                    }
                )
                return

            if path == "/api/inbreeding-check":
                state, _ = store.get_state()
                res = check_inbreeding(body.get("femaleId", ""), body.get("maleId", ""), state.get("animals", []))
                self._send_json(res)
                return

            if path == "/api/dosage":
                state, _ = store.get_state()
                animal = next((a for a in state.get("animals", []) if a["id"] == body.get("animalId")), None)
                if not animal:
                    self._send_json({"error": "Animal not found"}, status=404)
                    return
                try:
                    self._send_json(calculate_dosage(animal, body.get("drugId", "")))
                except ValueError as exc:
                    self._send_json({"error": str(exc)}, status=400)
                return

            self._send_json({"error": "Not found"}, status=404)

    return SmartFermaHandler


def run_server(host: str = "127.0.0.1", port: int = 8765, db_path: Path | str = DEFAULT_DB_PATH) -> None:
    store = FarmStore(db_path=db_path)
    httpd = ThreadingHTTPServer((host, port), make_handler(store))
    print(f"SmartFerma server listening on http://{host}:{port} (DB: {store.db_path})")
    httpd.serve_forever()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="СмартФерма Local-First Sync Server")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--db", default=str(DEFAULT_DB_PATH))
    args = parser.parse_args()
    run_server(host=args.host, port=args.port, db_path=args.db)
