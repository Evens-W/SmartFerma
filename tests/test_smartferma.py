"""Automated tests for SmartFerma domain logic and Local-First SQLite sync server."""

from __future__ import annotations

import json
import sys
import tempfile
import threading
import unittest
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from domain import (
    calculate_dosage,
    calculate_ration_and_warehouse,
    check_inbreeding,
    evaluate_geofences,
    point_in_polygon,
)
from server import FarmStore, default_seed_state, make_handler
from http.server import ThreadingHTTPServer


class SmartFermaDomainTests(unittest.TestCase):
    def setUp(self) -> None:
        self.state = default_seed_state()

    def test_inbreeding_detects_parent_child_and_siblings(self) -> None:
        # an-4 (Астра) is daughter of an-1 (Буран) and an-2 (Зорька)
        parent_child = check_inbreeding("an-4", "an-1", self.state["animals"])
        self.assertFalse(parent_child["compatible"])
        self.assertEqual(parent_child["risk"], "critical")

        # an-3 (Алтай) and an-4 (Астра) are full siblings
        siblings = check_inbreeding("an-4", "an-3", self.state["animals"])
        self.assertFalse(siblings["compatible"])
        self.assertEqual(siblings["risk"], "critical")

        # an-5 (Марта) and an-6 (Гром) are unrelated
        safe = check_inbreeding("an-5", "an-6", self.state["animals"])
        self.assertTrue(safe["compatible"])
        self.assertEqual(safe["risk"], "safe")

    def test_weighing_cascades_to_ration_warehouse_and_dosage(self) -> None:
        before_analytics = calculate_ration_and_warehouse(self.state)
        animal = next(a for a in self.state["animals"] if a["id"] == "an-1")
        before_dose = calculate_dosage(animal, "nitox")

        # Increase weight by 100 kg
        animal["weightKg"] = 620
        animal["weighings"].append({"date": "2026-11-28", "weightKg": 620})

        after_analytics = calculate_ration_and_warehouse(self.state)
        after_dose = calculate_dosage(animal, "nitox")

        self.assertGreater(after_analytics["dailyNeedKg"]["grain"], before_analytics["dailyNeedKg"]["grain"])
        self.assertLess(after_analytics["bottleneckDaysLeft"], before_analytics["bottleneckDaysLeft"])
        self.assertGreater(after_dose["doseMl"], before_dose["doseMl"])
        self.assertEqual(after_dose["doseMl"], 62.0)

    def test_pasture_rotation_reduces_hay_usage_and_extends_stock(self) -> None:
        barn_analytics = calculate_ration_and_warehouse(self.state)
        self.assertEqual(barn_analytics["haySavedPercent"], 0)

        # Move herd to Sector B (grassHealth 94%)
        self.state["herdLocation"]["activeSectorId"] = "sec-b"
        pasture_analytics = calculate_ration_and_warehouse(self.state)

        barn_hay = next(i for i in barn_analytics["stockItems"] if i["category"] == "hay")
        pasture_hay = next(i for i in pasture_analytics["stockItems"] if i["category"] == "hay")
        self.assertGreater(pasture_analytics["haySavedPercent"], 50)
        self.assertLess(pasture_analytics["dailyNeedKg"]["hay"], barn_analytics["dailyNeedKg"]["hay"])
        self.assertGreater(pasture_hay["daysLeft"], barn_hay["daysLeft"])
        self.assertGreater(pasture_analytics["bottleneckDaysLeft"], barn_analytics["bottleneckDaysLeft"])

    def test_geofence_detects_leader_exit(self) -> None:
        self.assertTrue(point_in_polygon((20, 74), self.state["pastures"][0]["polygon"]))
        self.assertEqual(evaluate_geofences(self.state), [])

        # Move leader outside barn polygon
        self.state["trackers"][0]["x"] = 95
        self.state["trackers"][0]["y"] = 8
        alerts = evaluate_geofences(self.state)
        self.assertEqual(len(alerts), 1)
        self.assertIn("Буран", alerts[0]["message"])


class SmartFermaServerTests(unittest.TestCase):
    def test_sqlite_sync_roundtrip(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            db_path = Path(tmpdir) / "test.db"
            store = FarmStore(db_path=db_path)
            httpd = ThreadingHTTPServer(("127.0.0.1", 0), make_handler(store))
            port = httpd.server_address[1]
            thread = threading.Thread(target=httpd.serve_forever, daemon=True)
            thread.start()
            try:
                with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/state") as resp:
                    initial = json.loads(resp.read().decode("utf-8"))
                self.assertEqual(initial["version"], 1)

                state = initial["state"]
                state["herdLocation"]["activeSectorId"] = "sec-a"
                req = urllib.request.Request(
                    f"http://127.0.0.1:{port}/api/sync",
                    data=json.dumps({"state": state, "ops": [{"id": "op-1", "action": "move_herd"}]}).encode("utf-8"),
                    headers={"Content-Type": "application/json"},
                    method="POST",
                )
                with urllib.request.urlopen(req) as resp:
                    synced = json.loads(resp.read().decode("utf-8"))
                self.assertTrue(synced["ok"])
                self.assertEqual(synced["version"], 2)
                self.assertEqual(synced["state"]["herdLocation"]["activeSectorId"], "sec-a")
                self.assertGreater(synced["analytics"]["haySavedPercent"], 0)
            finally:
                httpd.shutdown()
                httpd.server_close()


if __name__ == "__main__":
    unittest.main(verbosity=2)
