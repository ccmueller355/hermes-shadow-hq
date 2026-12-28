"""Automated unit tests for the Office HQ Hermes Dashboard plugin."""
from __future__ import annotations

import importlib.util
import json
import os
import sqlite3
import sys
import tempfile
import unittest
from pathlib import Path

API_PATH = Path(__file__).resolve().parent.parent / "dashboard" / "plugin_api.py"
SPEC = importlib.util.spec_from_file_location("office_hq_plugin_api", str(API_PATH))
assert SPEC and SPEC.loader
api = importlib.util.module_from_spec(SPEC)
sys.modules["office_hq_plugin_api"] = api
SPEC.loader.exec_module(api)


def _init_kanban_db(path: Path, rows: list[tuple]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(path))
    conn.execute(
        """
        CREATE TABLE tasks (
            id TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            assignee TEXT,
            status TEXT,
            priority INTEGER,
            created_at REAL,
            started_at REAL,
            completed_at REAL,
            last_heartbeat_at REAL
        )
        """
    )
    conn.executemany(
        "INSERT INTO tasks (id, title, assignee, status, priority, created_at, started_at, completed_at, last_heartbeat_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        rows,
    )
    conn.commit()
    conn.close()


def _init_state_db(path: Path, sessions: list[tuple] | None = None) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(path))
    conn.execute("CREATE TABLE sessions (id TEXT PRIMARY KEY, started_at REAL, ended_at REAL)")
    conn.execute(
        """
        CREATE TABLE session_model_usage (
            session_id TEXT, model TEXT, billing_provider TEXT, billing_base_url TEXT,
            billing_mode TEXT, task TEXT, api_call_count INTEGER, input_tokens INTEGER,
            output_tokens INTEGER, cache_read_tokens INTEGER, cache_write_tokens INTEGER,
            reasoning_tokens INTEGER, estimated_cost_usd REAL, first_seen REAL, last_seen REAL
        )
        """
    )
    if sessions:
        conn.executemany("INSERT INTO sessions VALUES (?, ?, ?)", sessions)
    conn.commit()
    conn.close()


class TestOfficeHQ(unittest.TestCase):
    def test_1_sanitization_firewall(self):
        self.assertEqual(api.sanitize_label("contact alice@example.com now"), "working on a task")
        self.assertEqual(api.sanitize_label("see https://example.com/secret"), "working on a task")
        self.assertEqual(api.sanitize_label("token AbCdEf1234567890xyz"), "working on a task")
        self.assertEqual(api.sanitize_label("pin 1234"), "working on a task")
        self.assertEqual(api.sanitize_label("code 12-34-56"), "working on a task")
        self.assertEqual(api.sanitize_label("phone 0170 1234"), "working on a task")
        self.assertEqual(api.sanitize_label("run $(whoami)"), "working on a task")
        self.assertEqual(api.sanitize_label("run `id`"), "working on a task")
        self.assertEqual(api.sanitize_label("clean\x00\x07title"), "clean title")
        long_clean = "Build modular dashboard telemetry view " * 3
        capped = api.sanitize_label(long_clean, max_len=60)
        self.assertLessEqual(len(capped), 60)

    def test_2_task_board_status_sync(self):
        with tempfile.TemporaryDirectory() as td:
            home = Path(td)
            now = 1_800_000_000.0
            _init_kanban_db(
                home / "kanban" / "boards" / "mobile-dev" / "kanban.db",
                [
                    ("t1", "Ship UI", "mobile-coder", "in_progress", 1, now - 100, now - 50, None, now - 10),
                    ("t2", "Await token", "default", "blocked", 1, now - 200, now - 120, None, None),
                    ("t3", "Verify patch", "mobile-coder", "review", 2, now - 300, now - 200, None, None),
                    ("t4", "Archive job", "default", "done", 3, now - 400, now - 350, now - 300, None),
                ],
            )
            info = api.collect_tasks(home)
            self.assertEqual(info["total"], 4)
            self.assertEqual(info["counts"]["in_progress"], 1)
            self.assertEqual(info["counts"]["blocked"], 1)
            self.assertEqual(info["counts"]["review"], 1)
            self.assertEqual(info["counts"]["done"], 1)
            self.assertEqual(info["counts"]["todo"], 0)
            self.assertEqual(info["boards"], ["mobile-dev"])

            # Verify Hermes Kanban "running" status beats older "blocked" row
            (home / "profiles" / "mobile-coder").mkdir(parents=True)
            (home / "profiles" / "security-auditor").mkdir(parents=True)
            kb_path = home / "kanban" / "boards" / "mobile-dev" / "kanban.db"
            conn = sqlite3.connect(str(kb_path))
            conn.execute(
                "INSERT INTO tasks (id, title, assignee, status, priority, created_at, started_at, completed_at, last_heartbeat_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                ("t5", "Active mobile task", "mobile-coder", "running", 10, now - 60, now - 30, None, now - 5),
            )
            conn.execute(
                "INSERT INTO tasks (id, title, assignee, status, priority, created_at, started_at, completed_at, last_heartbeat_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                ("t6", "Older blocked task", "mobile-coder", "blocked", 1, now - 500, None, None, None),
            )
            conn.commit()
            conn.close()
            snap = api.build_snapshot(home, now_ts=now, dispatch_alerts=False)
            mc = next(p for p in snap["personas"] if p["id"] == "mobile-coder")
            self.assertEqual(snap["tasks"]["counts"]["running"], 1)
            self.assertEqual(mc["runtime_state"], "working")
            self.assertEqual(mc["task_status"], "running")

            # Verify live task_runs profile overrides tasks.assignee
            conn = sqlite3.connect(str(kb_path))
            conn.execute("DELETE FROM tasks WHERE id IN ('t5', 't6')")
            conn.execute(
                "INSERT INTO tasks (id, title, assignee, status, priority, created_at, started_at, completed_at, last_heartbeat_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                ("t7", "Cross-profile run", "security-auditor", "running", 10, now - 40, now - 20, None, now - 5),
            )
            conn.execute(
                "CREATE TABLE task_runs (id INTEGER PRIMARY KEY, task_id TEXT, profile TEXT, status TEXT, started_at REAL, last_heartbeat_at REAL)"
            )
            conn.execute(
                "INSERT INTO task_runs (task_id, profile, status, started_at, last_heartbeat_at) VALUES (?, ?, ?, ?, ?)",
                ("t7", "mobile-coder", "running", now - 20, now - 5),
            )
            conn.commit()
            conn.close()
            snap2 = api.build_snapshot(home, now_ts=now, dispatch_alerts=False)
            mc2 = next(p for p in snap2["personas"] if p["id"] == "mobile-coder")
            self.assertEqual(mc2["runtime_state"], "working")
            self.assertEqual(mc2["task_status"], "running")
            self.assertEqual(mc2["label"], "Cross-profile run")

    def test_3_cron_telemetry_lifecycle(self):
        with tempfile.TemporaryDirectory() as td:
            home = Path(td)
            cron_dir = home / "cron"
            cron_dir.mkdir(parents=True)
            now = 1_800_000_000.0

            def write_jobs(jobs):
                (cron_dir / "jobs.json").write_text(json.dumps({"jobs": jobs}), encoding="utf-8")

            # Working -> Done
            write_jobs([
                {
                    "id": "job1",
                    "name": "nightly-sync",
                    "enabled": True,
                    "state": "running",
                    "schedule_display": "0 2 * * *",
                    "last_status": None,
                },
                {
                    "id": "job2",
                    "name": "weekly-report",
                    "enabled": True,
                    "state": "scheduled",
                    "schedule_display": "0 9 * * 1",
                    "last_status": "error",
                    "last_error": "boom",
                    "failure_streak": 2,
                },
            ])
            snap1 = api.build_snapshot(home, now_ts=now, dispatch_alerts=False)
            by_id = {j["id"]: j for j in snap1["cron_jobs"]}
            self.assertEqual(by_id["job1"]["runtime_state"], "working")
            self.assertEqual(by_id["job2"]["runtime_state"], "error")
            self.assertTrue(any(a["entity_type"] == "cron" and a["id"] == "job2" for a in snap1["needs_attention"]))

            write_jobs([
                {
                    "id": "job1",
                    "name": "nightly-sync",
                    "enabled": True,
                    "state": "scheduled",
                    "schedule_display": "0 2 * * *",
                    "last_status": "ok",
                }
            ])
            snap2 = api.build_snapshot(home, now_ts=now + 60, dispatch_alerts=False)
            self.assertEqual(snap2["cron_jobs"][0]["runtime_state"], "done")

    def test_4_watchdog_and_signal_dedupe_and_pause(self):
        with tempfile.TemporaryDirectory() as td:
            home = Path(td)
            now = 1_800_000_000.0
            state = api._default_office_state()
            state["seeded"] = True

            personas = [
                {
                    "id": "default",
                    "name": "Platform",
                    "runtime_state": "working",
                    "label": "compiling",
                    "last_seen_ts": now - 10,
                    "needs_attention": False,
                }
            ]
            crons = [
                {
                    "id": "j-stall",
                    "name": "stalled-job",
                    "runtime_state": "working",
                    "label": "stalled-job",
                    "last_seen_ts": now - 10,
                    "needs_attention": False,
                },
                {
                    "id": "j-err",
                    "name": "flapping-job",
                    "runtime_state": "error",
                    "label": "flapping-job failed",
                    "last_seen_ts": now - 10,
                    "needs_attention": True,
                },
            ]

            sent_msgs: list[str] = []

            def mock_sender(msg: str) -> bool:
                sent_msgs.append(msg)
                return True

            # Before 45m: only j-err triggers alert
            api.apply_watchdog(personas, crons, state, now)
            self.assertEqual(personas[0]["runtime_state"], "working")
            api.dispatch_signal_alerts(home, personas, crons, state, sender=mock_sender)
            self.assertEqual(len(sent_msgs), 1)

            # Repeat error tick: deduped (still 1 message)
            api.dispatch_signal_alerts(home, personas, crons, state, sender=mock_sender)
            self.assertEqual(len(sent_msgs), 1)

            # After 45m + 1s (2701s): persona -> waiting_user, stalled cron -> error
            later = now + 2701.0
            events = api.apply_watchdog(personas, crons, state, later)
            self.assertEqual(len(events), 2)
            self.assertEqual(personas[0]["runtime_state"], "waiting_user")
            self.assertEqual(personas[0]["label"], api.WATCHDOG_LABEL)
            self.assertEqual(crons[0]["runtime_state"], "error")
            self.assertEqual(crons[0]["label"], api.WATCHDOG_LABEL)

            api.dispatch_signal_alerts(home, personas, crons, state, sender=mock_sender)
            self.assertEqual(len(sent_msgs), 3)  # +1 persona watchdog, +1 cron watchdog

            # Repeat after watchdog: still deduped (3)
            api.dispatch_signal_alerts(home, personas, crons, state, sender=mock_sender)
            self.assertEqual(len(sent_msgs), 3)

            # Verify pause suppresses new alerts
            state["paused"] = True
            crons.append({
                "id": "j-new-err",
                "name": "new-err",
                "runtime_state": "error",
                "label": "new err",
                "last_seen_ts": later,
                "needs_attention": True,
            })
            api.dispatch_signal_alerts(home, personas, crons, state, sender=mock_sender)
            self.assertEqual(len(sent_msgs), 3)

    def test_5_live_multi_persona_update_isolated(self):
        with tempfile.TemporaryDirectory() as td:
            home = Path(td)
            now = 1_800_000_000.0
            _init_state_db(home / "state.db", [("s1", now - 120, now - 60)])
            for prof in ("mobile-coder", "qa-helper"):
                _init_state_db(home / "profiles" / prof / "state.db", [(f"s-{prof}", now - 5000, now - 4900)])
            (home / "runtime").mkdir(parents=True)
            (home / "runtime" / "active_sessions.json").write_text(
                json.dumps({
                    "entries": [
                        {"profile": "default", "title": "Inspecting telemetry", "updated_at": now},
                        {"profile": "mobile-coder", "title": "Drafting layout", "updated_at": now},
                    ]
                }),
                encoding="utf-8",
            )
            snap = api.build_snapshot(home, now_ts=now, dispatch_alerts=False)
            by_id = {p["id"]: p for p in snap["personas"]}
            self.assertEqual(by_id["default"]["runtime_state"], "working")
            self.assertEqual(by_id["mobile-coder"]["runtime_state"], "working")
            self.assertEqual(by_id["qa-helper"]["runtime_state"], "idle")
            self.assertTrue(by_id["qa-helper"]["stale"])
            self.assertFalse(by_id["default"]["stale"])
            self.assertFalse(by_id["mobile-coder"]["stale"])


    def test_6_llm_servers_and_activity_log_sanitization(self):
        with tempfile.TemporaryDirectory() as td:
            home = Path(td)
            now = 1_800_000_000.0
            (home / "config.yaml").write_text(
                "model:\n  default: auto\n  provider: custom\n", encoding="utf-8"
            )
            _init_state_db(home / "state.db", [("s1", now - 60, now - 10)])
            conn = sqlite3.connect(str(home / "state.db"))
            conn.execute(
                "INSERT INTO session_model_usage VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                ("s1", "auto", "custom", "", "", "", 12, 1000, 200, 0, 0, 0, 0.0, now - 60, now - 10),
            )
            conn.commit()
            conn.close()

            llms = api.collect_llm_servers(home, {"active_agents": 0}, now)
            self.assertTrue(any(s["name"] == "auto" and s["status"] == "working" for s in llms))

            # Logs: errors.log with email/phone/token + auth log with IP/email
            logs_dir = home / "logs"
            logs_dir.mkdir(parents=True)
            (logs_dir / "errors.log").write_text(
                "2026-12-27 22:00:00,100 WARNING my.logger: leak alice@example.com 01701234567\n",
                encoding="utf-8",
            )
            (logs_dir / "dashboard-auth.log").write_text(
                json.dumps({"ts": "2026-12-27T22:01:00+00:00", "event": "login_success", "provider": "basic", "user_id": "secret_user", "email": "bob@example.com", "ip": "198.51.100.42"}) + "\n",
                encoding="utf-8",
            )

            # Kanban with noisy heartbeat + real completed event
            kdb = home / "kanban" / "boards" / "mobile-dev" / "kanban.db"
            _init_kanban_db(kdb, [("t1", "Ship B1", "mobile-coder", "done", 1, now - 100, now - 50, now - 10, now - 10)])
            kc = sqlite3.connect(str(kdb))
            kc.execute("CREATE TABLE task_events (id INTEGER PRIMARY KEY, task_id TEXT, run_id INTEGER, kind TEXT, payload TEXT, created_at REAL)")
            kc.execute("INSERT INTO task_events VALUES (1, 't1', 1, 'heartbeat', '{}', ?)", (now - 20,))
            kc.execute("INSERT INTO task_events VALUES (2, 't1', 1, 'completed', '{}', ?)", (now - 10,))
            kc.commit()
            kc.close()

            evs = api.collect_activity_log(home, now)
            joined = json.dumps(evs)
            self.assertNotIn("alice@example.com", joined)
            self.assertNotIn("01701234567", joined)
            self.assertNotIn("bob@example.com", joined)
            self.assertNotIn("198.51.100.42", joined)
            self.assertNotIn("secret_user", joined)
            self.assertFalse(any("heartbeat" in e["message"] for e in evs))
            self.assertTrue(any("completed: Ship B1" in e["message"] for e in evs))

    def test_7_freellmapi_model_availability(self):
        with tempfile.TemporaryDirectory() as td:
            home = Path(td)
            now = 1_800_000_000.0
            now_dt = __import__("datetime").datetime.fromtimestamp(now, tz=__import__("datetime").timezone.utc)
            recent_str = (now_dt - __import__("datetime").timedelta(seconds=30)).strftime("%Y-%m-%d %H:%M:%S")
            old_str = (now_dt - __import__("datetime").timedelta(hours=2)).strftime("%Y-%m-%d %H:%M:%S")
            future_reset = (now_dt + __import__("datetime").timedelta(days=5)).strftime("%Y-%m-%dT%H:%M:%SZ")

            fdb = home / "freeapi.db"
            conn = sqlite3.connect(str(fdb))
            conn.execute("CREATE TABLE api_keys (id INTEGER PRIMARY KEY, platform TEXT, label TEXT, status TEXT, enabled INTEGER, encrypted_key TEXT)")
            conn.execute("CREATE TABLE rate_limit_cooldowns (platform TEXT, model_id TEXT, key_id INTEGER, expires_at_ms INTEGER, source TEXT)")
            conn.execute("CREATE TABLE provider_quota_state (platform TEXT, key_id INTEGER, quota_pool_key TEXT, metric TEXT, limit_value INTEGER, remaining_value INTEGER, reset_at TEXT, reset_strategy TEXT, source TEXT, notes TEXT, observed_at TEXT)")
            conn.execute("CREATE TABLE model_probe_status (platform TEXT, model_id TEXT, status TEXT, last_probed_at TEXT, last_error TEXT, latency_ms INTEGER)")
            conn.execute("CREATE TABLE models (platform TEXT, model_id TEXT, display_name TEXT, enabled INTEGER)")
            conn.execute("CREATE TABLE requests (id INTEGER PRIMARY KEY, platform TEXT, model_id TEXT, status TEXT, created_at TEXT)")

            conn.executemany("INSERT INTO api_keys VALUES (?, ?, ?, ?, ?, ?)", [
                (1, "groq", "", "invalid", 1, "SUPER_SECRET_KEY"),
                (6, "deepseek", "", "healthy", 0, "SUPER_SECRET_KEY6"),
                (2, "google", "free", "healthy", 1, "SUPER_SECRET_KEY2"),
                (3, "openrouter", "", "healthy", 1, "SUPER_SECRET_KEY3"),
                (4, "cohere", "", "healthy", 1, "SUPER_SECRET_KEY4"),
                (5, "mistral", "", "healthy", 1, "SUPER_SECRET_KEY5"),
            ])
            conn.execute("INSERT INTO rate_limit_cooldowns VALUES ('openrouter', 'm-rate', 3, ?, 'header')", (int((now + 120) * 1000),))
            conn.executemany("INSERT INTO provider_quota_state VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", [
                ("cohere", 4, "cohere::trial", "requests", 100, 0, future_reset, "provider_reported", "header", None, old_str),
                ("google", 99, "google::disabled", "requests", 100, 0, future_reset, "provider_reported", "header", "disabled key", old_str),
                ("google", 2, "google::project", "requests", None, 0, None, "unknown", "error_body", "rate limited", old_str),
                ("openrouter", 3, "openrouter::account", "credits", 0, 0, None, "provider_reported", "quota_api", "free tier", recent_str),
            ])
            conn.execute("INSERT INTO model_probe_status VALUES ('mistral', 'm-probe-err', 'error', ?, 'boom', 120)", (old_str,))
            conn.executemany("INSERT INTO requests (platform, model_id, status, created_at) VALUES (?, ?, ?, ?)", [
                ("google", "gemini-live", "success", recent_str),
                ("google", "gemini-dead", "error", old_str),
                ("google", "gemini-dead", "error", old_str),
                ("google", "gemini-dead", "error", old_str),
                ("google", "gemini-dead", "error", old_str),
                ("google", "gemini-dead", "error", old_str),
                ("openrouter", "m-rate", "error", old_str),
                ("cohere", "m-quota", "error", old_str),
                ("groq", "m-badkey", "error", old_str),
                ("deepseek", "m-disabled", "error", old_str),
            ])
            conn.commit()
            conn.close()

            servers, rows = api.collect_model_availability(home, {}, now, freellmapi_db=fdb)
            joined = json.dumps({"servers": servers, "rows": rows})
            self.assertNotIn("SUPER_SECRET_KEY", joined)

            by_prov = {s["provider"]: s["availability"] for s in servers}
            self.assertEqual(by_prov.get("groq"), "broken")
            self.assertEqual(by_prov.get("openrouter"), "rate_limited")
            self.assertEqual(by_prov.get("cohere"), "quota_exhausted")
            self.assertEqual(by_prov.get("deepseek"), "disabled")

            by_model = {r["id"]: r["availability"] for r in rows}
            self.assertEqual(by_model.get("google:gemini-live"), "working")
            self.assertEqual(by_model.get("google:gemini-dead"), "broken")
            self.assertEqual(by_model.get("mistral:m-probe-err"), "broken")
            self.assertEqual(by_model.get("openrouter:m-rate"), "rate_limited")
            self.assertEqual(by_model.get("cohere:m-quota"), "quota_exhausted")
            self.assertEqual(by_model.get("groq:m-badkey"), "broken")

    def test_8_security_audit_state_and_flags(self):
        import subprocess, time
        with tempfile.TemporaryDirectory() as td:
            home = Path(td)
            now = time.time()
            prof_dir = home / "profiles" / "security-auditor"
            prof_dir.mkdir(parents=True)
            (home / "profiles" / "journaler").mkdir(parents=True)
            (home / "config.yaml").write_text("gateway: {}\n", encoding="utf-8")
            env = dict(os.environ, HERMES_HOME=str(prof_dir))
            script = str(Path(__file__).resolve().parent.parent / "scripts" / "security-audit-state.py")

            # 1. patrol_internal mode (invoked with profile HERMES_HOME -> resolves shared root home)
            subprocess.run([sys.executable, script, "set-mode", "patrol_internal", "--floor", "B1", "--target", "llm:prov-google", "--summary", "Contact alice@example.com"], env=env, check=True)
            st_file = home / "state" / "security_audit_state.json"
            self.assertEqual(oct(st_file.stat().st_mode & 0o777), "0o600")
            snap1 = api.build_snapshot(home, now_ts=now, dispatch_alerts=False)
            aud1 = next(p for p in snap1["personas"] if p["id"] == "security-auditor")
            self.assertEqual(aud1["name"], "Security Auditor")
            chr1 = next(p for p in snap1["personas"] if p["id"] == "journaler")
            self.assertEqual(chr1["name"], "Journaler")
            (prof_dir / "profile.yaml").write_text("display_name: Sentinel\n", encoding="utf-8")
            snap_named = api.build_snapshot(home, now_ts=now, dispatch_alerts=False)
            aud_named = next(p for p in snap_named["personas"] if p["id"] == "security-auditor")
            self.assertEqual(aud_named["name"], "Sentinel")
            self.assertEqual(chr1["floor"], "LAB-04")
            self.assertEqual(chr1["team"], "Briefing / Journal")
            self.assertEqual(aud1["runtime_state"], "working")
            self.assertEqual(aud1["audit_mode"], "patrol_internal")
            self.assertEqual(aud1["audit_floor"], "B1")
            self.assertNotIn("alice@example.com", json.dumps(snap1))

            # 2. high flag -> auto-switches to reporting + surfaces in needs_attention & activity_log
            subprocess.run([sys.executable, script, "flag", "--target", "iface:freellmapi", "--floor", "L1", "--severity", "high", "--title", "Outdated container image", "--detail", "token AbCdEf1234567890xyz"], env=env, check=True)
            snap2 = api.build_snapshot(home, now_ts=now, dispatch_alerts=False)
            aud2 = next(p for p in snap2["personas"] if p["id"] == "security-auditor")
            self.assertEqual(aud2["runtime_state"], "waiting_user")
            self.assertEqual(aud2["audit_mode"], "reporting")
            self.assertTrue(any(a["entity_type"] == "security" and a["id"] == "iface:freellmapi" for a in snap2["needs_attention"]))
            self.assertTrue(any(e["category"] == "security" and e["level"] == "error" for e in snap2["activity_log"]))
            self.assertNotIn("AbCdEf1234567890xyz", json.dumps(snap2))

            # 3. research mode after clearing flags
            subprocess.run([sys.executable, script, "clear-all"], env=env, check=True)
            subprocess.run([sys.executable, script, "set-mode", "research", "--summary", "Linux CVE scan"], env=env, check=True)
            snap3 = api.build_snapshot(home, now_ts=now, dispatch_alerts=False)
            aud3 = next(p for p in snap3["personas"] if p["id"] == "security-auditor")
            self.assertEqual(aud3["audit_mode"], "research")
            self.assertEqual(aud3["runtime_state"], "working")
            self.assertEqual(snap3["security_audit"]["flags"], [])

            # 4. stale research (>15m without heartbeat, no flags) auto-expires to idle
            snap4 = api.build_snapshot(home, now_ts=now + 1200.0, dispatch_alerts=False)
            aud4 = next(p for p in snap4["personas"] if p["id"] == "security-auditor")
            self.assertEqual(aud4["audit_mode"], "idle")
            self.assertEqual(aud4["runtime_state"], "idle")
            self.assertEqual(snap4["security_audit"]["mode"], "idle")

if __name__ == "__main__":
    unittest.main(verbosity=2)
