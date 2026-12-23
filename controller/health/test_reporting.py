"""Reporting regressions only: never connect to or mutate a controller."""
import copy
import json
import unittest
from pathlib import Path
from unittest.mock import patch
from test_auth import load


class ReportingTests(unittest.TestCase):
    def setUp(self):
        self.measurements = load("health_measurements")
        rhee = json.loads((Path(__file__).parents[1] / "machines/rhee.json").read_text())
        self.measurements.RESEARCHER_MAP = [tuple(row.values()) for row in rhee["health"]["potMap"]]
        self.module = load("health_status")

    def test_archived_experiment_uses_documented_software_assignments(self):
        pairings = []
        for pot, address, valve in [(93, "o", 46), (95, "r", 48)]:
            pairings.append({"name": "Zone4-Pot%d" % pot,
                "Sensor": {"boardSerialId": "D30GQN2E", "address": address},
                "Valve": {"relayAddress": "0x20", "address": valve},
                "WTCPercentLimit": -999999, "ValveOpenTime": 10000})
        before = copy.deepcopy(pairings)
        report = self.measurements.validate_researcher_map(pairings)
        self.assertEqual(report["wrong"], [])
        self.assertEqual(pairings, before)
        pairings[0]["Sensor"]["address"] = "r"
        self.assertEqual(self.measurements.validate_researcher_map(pairings)["wrong"][0]["physicalPot"], 93)

    def test_machine_without_a_fixed_list_is_judged_on_its_pairings(self):
        self.measurements.RESEARCHER_MAP = []
        pairings = [{"name": name, "sensorId": n, "valveId": n, "Sensor": {"boardSerialId": "D30GQN2Q", "address": str(n)},
            "Valve": {"relayAddress": "0x20", "address": n}} for n, name in enumerate(["Sensor One", "Zone1-Pot02"], 1)]
        report = self.measurements.validate_researcher_map(pairings)
        self.assertEqual([row["physicalPot"] for row in report["rows"]], [None, 2])
        self.assertEqual((report["wrong"], report["missing"]), ([], []))
        self.assertNotIn("Zone2-Pot41", str(report))

    def test_valve_lock_is_reported_from_cron_and_the_watchdog(self):
        import tempfile
        controller = load("health_controller")
        clear = {"arbiter": {"fault": None}, "watchdogReconciled": False}
        with tempfile.TemporaryDirectory() as folder:
            missing = str(Path(folder) / "valve-watchdog.json")
            self.assertEqual(controller.valve_lock_health(clear, missing), {"checked": True, "locked": False, "reason": None})
            faulted = {"arbiter": {"fault": {"reason": "pulse not confirmed", "source": "pulse"}}}
            self.assertEqual(controller.valve_lock_health(faulted, missing)["reason"], "pulse not confirmed")
            # A cron restart forgets its fault; the watchdog still holds the boards off.
            Path(missing).write_text(json.dumps({"tripped": True, "reason": "lease overrun", "acknowledged": True}))
            lock = controller.valve_lock_health(clear, missing)
            self.assertEqual((lock["locked"], lock["reason"]), (True, "valve watchdog: lease overrun"))
            Path(missing).write_text(json.dumps({"tripped": False}))
            self.assertFalse(controller.valve_lock_health(clear, missing)["locked"])
            Path(missing).write_text("{not json")
            self.assertFalse(controller.valve_lock_health(clear, missing)["checked"])
        with patch.object(controller, "fetch_json", return_value={"ok": False, "error": "refused"}):
            self.assertEqual(controller.valve_lock_health(None, ""),
                             {"checked": False, "locked": False, "reason": "the valve scheduler did not answer"})

    def test_gpio_relay_machine_reads_the_relay_agents_own_lock(self):
        # The 4-pot testbed drives its valves through the GPIO relay agent, which locks itself
        # apart from the watchdog. Health asks the running agent (real agent code, real socket).
        import importlib.util
        import socket
        import tempfile
        import threading
        controller = load("health_controller")
        spec = importlib.util.spec_from_file_location("gpio_relay_agent", Path(__file__).parents[1] / "testbed/gpio_relay_agent.py")
        relay = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(relay)

        class Outputs:
            def write(self, channel, active): pass
            def close_all(self): pass
            def shutdown(self): pass

        config = {"boardAddress": 32, "chip": 0, "chipLabel": "pinctrl-bcm2711", "lineOffsets": [5, 6, 13, 19], "activeLevel": 0}
        agent = relay.RelayAgent(config, Outputs())
        clear = {"arbiter": {"fault": None}}
        with tempfile.TemporaryDirectory() as folder:
            watchdog = str(Path(folder) / "valve-watchdog.json")  # never tripped
            path = str(Path(folder) / "relay.sock")
            server = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
            server.bind(path)
            server.listen(4)
            # Short waits, so the server notices it was told to stop. On Linux, closing a socket
            # from another thread does not wake a thread blocked in accept().
            server.settimeout(0.05)
            stop = threading.Event()

            def serve():
                while not stop.is_set():
                    try:
                        conn, _ = server.accept()
                    except socket.timeout:
                        continue
                    except OSError:
                        return
                    conn.settimeout(2)
                    with conn:
                        data = b""
                        while b"\n" not in data:
                            part = conn.recv(4096)
                            if not part:
                                break
                            data += part
                        conn.sendall(json.dumps(agent.dispatch(json.loads(data.split(b"\n", 1)[0]))).encode() + b"\n")

            thread = threading.Thread(target=serve, daemon=True)
            thread.start()
            try:
                with patch.object(controller, "GPIO_RELAY_SOCKET", path):
                    lock = controller.valve_lock_health(clear, watchdog, "gpio_relay")
                    self.assertEqual(lock, {"checked": True, "locked": False, "reason": None})
                    # Tripped in memory only, as after a failed close: the watchdog stays clear.
                    agent.tripped = True
                    lock = controller.valve_lock_health(clear, watchdog, "gpio_relay")
                    self.assertEqual(lock, {"checked": True, "locked": True, "reason": "GPIO relay lock: tripped"})
                    agent.dispatch({"op": "reconcile"})
                    self.assertFalse(controller.valve_lock_health(clear, watchdog, "gpio_relay")["locked"])
            finally:
                stop.set()
                thread.join(5)
                server.close()
                Path(path).unlink(missing_ok=True)
            # The agent is gone, and nothing is left listening on its socket.
            self.assertFalse(thread.is_alive())
            with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as probe:
                with self.assertRaises(OSError):
                    probe.connect(path)
            # Never reported as clear.
            with patch.object(controller, "GPIO_RELAY_SOCKET", path):
                lock = controller.valve_lock_health(clear, watchdog, "gpio_relay")
            self.assertEqual(lock, {"checked": False, "locked": False, "reason": "the GPIO relay agent did not answer"})
        # An answer that does not say whether it is locked counts as unread.
        for reply in (None, {"ok": False, "error": "busy"}, {"ok": True}, {"ok": True, "tripped": "no"}):
            self.assertFalse(controller.valve_lock_health(clear, "", "gpio_relay", reply)["checked"])
        # Relay-board machines have no relay agent to ask.
        self.assertEqual(controller.valve_lock_health(clear, "", "expand13", None), {"checked": True, "locked": False, "reason": None})

    def test_an_outlet_that_did_not_confirm_closed_is_reported_alone(self):
        controller = load("health_controller")
        arbiter = {"arbiter": {"fault": None}, "outletFaults": [{"relayAddress": 32, "address": 3, "reason": "close unconfirmed", "at": "2026-12-13T20:00:00.000Z"}, "junk"]}
        lock = controller.valve_lock_health(arbiter, "")
        self.assertEqual(lock, {"checked": True, "locked": False, "reason": None,
                                "outlets": [{"relayAddress": 32, "address": 3, "at": "2026-12-13T20:00:00.000Z"}]})
        health = {"api": {"healthcheck": {"ok": True}}, "valveLock": lock}
        status = self.module.canonical_owner_status(health)
        self.assertEqual(status["valve_lock"]["outlets"], lock["outlets"])
        self.assertFalse(status["valve_lock"]["locked"])
        self.assertIn("Valve fault on outlet 0x20:3.", status["active_alerts"])

    def test_busy_readings_page_only_recovers_omitted_mapped_ids(self):
        api = load("health_controller")
        page = {"ok": True, "data": {"data": [{"sensorId": 1}]}}
        pairs = [{"sensorId": "1"}, {"sensorId": 2}]
        with patch.object(api, "READINGS_PAGE_SIZE", 1), patch.object(api, "fetch_json_post") as read:
            read.return_value = {"ok": True, "data": {"data": [{"sensorId": "2"}, {"sensorId": 99}]}}
            recovered = api.mapped_readings(pairs, page, "direct-api")
            self.assertEqual(read.call_args.args[1]["sensorIds"], ["2"])
            self.assertEqual(recovered["data"]["data"], [{"sensorId": 1}, {"sensorId": "2"}])
            self.assertIs(api.mapped_readings(pairs, page, "device-ssh"), page)
            read.return_value = {"ok": False}
            self.assertIs(api.mapped_readings(pairs, page, "direct-api"), page)
            self.assertEqual(len(page["data"]["data"]), 1)

    def test_output_timing_and_numeric_sensor_ids_reach_health(self):
        controller = load("health_controller")
        arbiter = {"arbiter": {"fault": None}, "pulseTimingVersion": 1}
        lock = controller.valve_lock_health(arbiter, "", "expand13", None)
        self.assertEqual(self.module.canonical_owner_status({"valveLock": lock})["valve_lock"]["pulse_timing"], 1)
        self.measurements.RESEARCHER_MAP = []
        pairings = [{"name": "Pot 1", "sensorId": 42, "valveId": 1, "Sensor": {"boardSerialId": "A", "address": "a"},
                     "Valve": {"relayAddress": "0x20", "address": 1}}]
        readings = {"data": {"data": [{"sensorId": "42", "rawValue": 1800, "createdAt": "2026-12-18T13:01:00Z"},
                                      {"sensorId": 42, "rawValue": 1700, "createdAt": "2026-12-18T13:00:00Z"}]}}
        rows = self.measurements.validate_researcher_map(pairings, readings)["rows"]
        self.assertEqual(rows[0]["latestReading"]["rawValue"], 1800)

    def test_valve_lock_reaches_the_uploaded_status(self):
        health = {"api": {"healthcheck": {"ok": True}}, "valveLock": {"checked": True, "locked": True, "reason": "valve watchdog: lease overrun"}}
        status = self.module.canonical_owner_status(health)
        self.assertEqual(status["valve_lock"], {"checked": True, "locked": True, "reason": "valve watchdog: lease overrun"})
        self.assertIn("Valves are locked: valve watchdog: lease overrun.", status["active_alerts"])
        self.assertEqual(self.module.canonical_owner_status({})["valve_lock"], {"checked": False, "locked": False, "reason": None})

    def test_dark_sensor_adapters_and_missing_relay_boards_are_named(self):
        reading = {"createdAt": "2099-01-01T00:00:00Z"}
        rows = [
            {"ok": True, "actualSensor": "D30GQN2E:a", "latestReading": None},
            {"ok": True, "actualSensor": "D30GQN2E:b", "latestReading": None},
            {"ok": True, "actualSensor": "D30GQN2Q:a", "latestReading": None},
            {"ok": True, "actualSensor": "D30GQN2Q:b", "latestReading": reading},
        ]
        health = {"api": {"healthcheck": {"ok": True}, "researcherMap": {"rows": rows}},
                  "piLocal": {"i2c": {"available": True, "missing": ["0x24"]}}}
        status = self.module.canonical_owner_status(health)
        self.assertEqual(status["sensor_boards_dark"], ["D30GQN2E"])
        self.assertEqual(status["relay_boards_missing"], ["0x24"])
        self.assertIsNone(self.module.canonical_owner_status({})["relay_boards_missing"])

    def test_device_upload_uses_the_levels_the_server_accepts(self):
        for level, sent in [("OK", "ok"), ("WATCH", "warning"), ("DEGRADED", "warning"), ("DOWN", "critical")]:
            report = self.module.device_status({"generatedAt": "2026-12-03T00:00:00Z", "ownerStatus": {
                "overall_status": level, "active_alerts": ["x"]}}, "https://a.trycloudflare.com")
            self.assertEqual(report["overall_status"], sent)
            self.assertEqual(report["observed_at"], "2026-12-03T00:00:00Z")
            self.assertEqual(report["controller_url"], "https://a.trycloudflare.com")

    def status(self, count=45, jobs=45, inventory_ok=True):
        health = {"api": {"healthcheck": {"ok": True},
            "pairings": {"ok": inventory_ok, "count": count},
            "researcherMap": {"rows": []}, "boards": {"ok": True}},
            "scheduler": {"available": True, "totalPending": jobs},
            "piLocal": {"ethernet": {"linkDetected": True, "ipv4": "test"}}}
        with patch.object(self.module, "recent_restart_summary", return_value={}):
            return self.module.canonical_owner_status(health)

    def test_scheduler_counts_all_configured_pairings(self):
        status = self.status()
        self.assertEqual(status["scheduler_expected_matt_jobs"], 45)
        self.assertFalse(status["scheduler_overloaded"])
        self.assertFalse(status["active_alerts"])

    def test_real_excess_and_empty_queue_still_raise_alerts(self):
        status = self.status(jobs=46)
        self.assertTrue(status["scheduler_overloaded"])
        self.assertIn("1 excess jobs", status["active_alerts"][0])
        self.assertIn("Scheduler has no queued jobs.", self.status(jobs=0)["active_alerts"])

    def test_missing_inventory_does_not_invent_an_expected_count(self):
        status = self.status(inventory_ok=False)
        self.assertIsNone(status["scheduler_expected_matt_jobs"])
        self.assertFalse(status["scheduler_overloaded"])


if __name__ == "__main__":
    unittest.main()
