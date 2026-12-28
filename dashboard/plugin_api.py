"""Office HQ dashboard plugin backend, mounted at /api/plugins/office-hq/.

Strictly read-only HTTP API delivering sanitized live telemetry for:
- Personas & Team Floors (discovered dynamically from Hermes home & profiles)
- Task Board sync (exact Kanban SQLite statuses, never duplicated)
- CRON job telemetry & schedule visualization
- Gateway Interfaces Floor ("Grid Links": api_server, signal, github, freellmapi, cron_ticker)
- Observable usage summary (real DB metrics only, never estimated)
- 45-minute stalled watchdog & deduplicated Signal gateway alerts
"""
from __future__ import annotations

import asyncio
import datetime as _dt
import glob
import json
import logging
import os
import re
import socket
import sqlite3
import subprocess
import tempfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Tuple

from fastapi import APIRouter
from fastapi.responses import StreamingResponse

try:
    import yaml
except Exception:  # pragma: no cover
    yaml = None

try:
    from hermes_constants import get_hermes_home
except Exception:  # pragma: no cover
    def get_hermes_home() -> Path:
        return Path(os.environ.get("HERMES_HOME", "/opt/data"))

_log = logging.getLogger(__name__)
router = APIRouter()

WATCHDOG_SECONDS = 45 * 60  # 2700s (45 min)
STALE_SECONDS = 45 * 60
PROBE_CACHE_TTL = 15.0
SSE_INTERVAL_SECONDS = 5.0
DEFAULT_REDACTED_LABEL = "working on a task"
WATCHDOG_LABEL = "quiet for 45 min, check me"

# Strict internal route allow-list matching frontend validator.
ALLOWED_ROUTES = {
    "/office-hq",
    "/sessions",
    "/cron",
    "/kanban",
    "/logs",
    "/profiles",
    "/channels",
    "/analytics",
    "/models",
}

KANBAN_STATUS_ORDER = (
    "running",
    "in_progress",
    "blocked",
    "review",
    "ready",
    "todo",
    "triage",
    "scheduled",
    "done",
)

_KANBAN_STATUS_PRIORITY = {
    "running": 4,
    "in_progress": 4,
    "review": 3,
    "blocked": 2,
    "ready": 1,
    "todo": 1,
    "triage": 1,
    "scheduled": 1,
    "done": 0,
    "archived": 0,
}

# ---------------------------------------------------------------------------
# Sanitization Firewall
# ---------------------------------------------------------------------------
_CTRL_RE = re.compile(r"[\x00-\x1f\x7f]")
_EMAIL_RE = re.compile(r"\b[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}\b")
_URL_RE = re.compile(r"(?:https?://\S+|www\.\S+)", re.IGNORECASE)
_SHELL_SUB_RE = re.compile(r"(\$\([^)]*\)|`[^`]*`)")
_LONG_TOKEN_RE = re.compile(r"\b[A-Za-z0-9]{16,}\b")
_DIGIT_SEQ_RE = re.compile(r"(?<!\d)(?:\d[\s\-]?){4,}(?!\d)")
_WS_RE = re.compile(r"\s+")


def sanitize_label(raw: Optional[str], max_len: int = 60) -> str:
    """Strip control chars and redact sensitive patterns to 'working on a task'."""
    if raw is None:
        return ""
    text = _CTRL_RE.sub(" ", str(raw))
    text = _WS_RE.sub(" ", text).strip()
    if not text:
        return ""
    if (
        _EMAIL_RE.search(text)
        or _URL_RE.search(text)
        or _SHELL_SUB_RE.search(text)
        or _LONG_TOKEN_RE.search(text)
        or _DIGIT_SEQ_RE.search(text)
    ):
        return DEFAULT_REDACTED_LABEL
    if len(text) > max_len:
        return text[: max_len - 1].rstrip() + "…"
    return text


def _clean_catalog_name(raw: Optional[str], max_len: int = 36) -> str:
    """Clean catalog/model identifiers without redacting year/version digits (e.g. 2024/2025)."""
    if raw is None:
        return ""
    text = _WS_RE.sub(" ", _CTRL_RE.sub(" ", str(raw))).strip()
    if len(text) > max_len:
        return text[: max_len - 1].rstrip() + "…"
    return text


def _safe_route(route: str) -> str:
    if route in ALLOWED_ROUTES:
        return route
    if route.startswith("/"):
        base = "/" + route.lstrip("/").split("/", 1)[0]
        if base in ALLOWED_ROUTES:
            return base
    return "/office-hq"


def _parse_iso_ts(val: Any) -> Optional[float]:
    if val is None or val == "":
        return None
    if isinstance(val, (int, float)):
        return float(val) if val > 0 else None
    text = str(val).strip()
    if not text:
        return None
    # Handle ticker_heartbeat format: "<float_ts> <pid>"
    first = text.split()[0]
    try:
        num = float(first)
        if num > 1_000_000_000:
            return num
    except ValueError:
        pass
    try:
        if text.endswith("Z"):
            text = text[:-1] + "+00:00"
        dt = _dt.datetime.fromisoformat(text)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=_dt.timezone.utc)
        return dt.timestamp()
    except ValueError:
        return None


def _iso_utc(ts: Optional[float]) -> Optional[str]:
    if ts is None:
        return None
    try:
        return _dt.datetime.fromtimestamp(float(ts), tz=_dt.timezone.utc).isoformat()
    except (OSError, OverflowError, ValueError):
        return None


def _read_json(path: Path) -> Any:
    try:
        if not path.is_file():
            return None
        return json.loads(path.read_text(encoding="utf-8", errors="replace"))
    except Exception:
        return None


def _read_yaml(path: Path) -> dict[str, Any]:
    if yaml is None or not path.is_file():
        return {}
    try:
        data = yaml.safe_load(path.read_text(encoding="utf-8", errors="replace"))
        return data if isinstance(data, dict) else {}
    except Exception:
        return {}


def _read_env_keys(home: Path) -> dict[str, str]:
    """Read only Signal keys needed for alerting; never return or log values."""
    out: dict[str, str] = {}
    env_file = home / ".env"
    if not env_file.is_file():
        return out
    try:
        for line in env_file.read_text(encoding="utf-8", errors="replace").splitlines():
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            k, v = line.split("=", 1)
            k = k.strip()
            if k in ("SIGNAL_HTTP_URL", "SIGNAL_ACCOUNT", "SIGNAL_ALLOWED_USERS"):
                out[k] = v.strip().strip('"').strip("'")
    except Exception:
        return {}
    return out


# ---------------------------------------------------------------------------
# Atomic Office State Store (chmod 600)
# ---------------------------------------------------------------------------
_STATE_LOCK = threading.Lock()


def _office_state_path(home: Path) -> Path:
    return home / "state" / "office_state.json"


def _default_office_state() -> dict[str, Any]:
    return {
        "paused": False,
        "alerts_enabled": True,
        "personas": {},
        "cron_jobs": {},
        "alert_dedupe": {},
        "seeded": False,
        "updated_at": None,
    }


def load_office_state(home: Path) -> dict[str, Any]:
    path = _office_state_path(home)
    raw = _read_json(path)
    state = _default_office_state()
    if isinstance(raw, dict):
        state["paused"] = bool(raw.get("paused", False))
        state["alerts_enabled"] = bool(raw.get("alerts_enabled", True))
        if isinstance(raw.get("personas"), dict):
            state["personas"] = dict(raw["personas"])
        if isinstance(raw.get("cron_jobs"), dict):
            state["cron_jobs"] = dict(raw["cron_jobs"])
        if isinstance(raw.get("alert_dedupe"), dict):
            state["alert_dedupe"] = dict(raw["alert_dedupe"])
        state["seeded"] = bool(raw.get("seeded", False))
        state["updated_at"] = raw.get("updated_at")
    return state


def save_office_state(home: Path, state: dict[str, Any]) -> Path:
    path = _office_state_path(home)
    path.parent.mkdir(parents=True, exist_ok=True)
    payload = json.dumps(state, indent=2, sort_keys=True) + "\n"
    fd, tmp_name = tempfile.mkstemp(prefix=".office_state_", suffix=".tmp", dir=str(path.parent))
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            fh.write(payload)
            fh.flush()
            os.fsync(fh.fileno())
        os.chmod(tmp_name, 0o600)
        os.replace(tmp_name, path)
    finally:
        if os.path.exists(tmp_name):
            try:
                os.unlink(tmp_name)
            except OSError:
                pass
    return path


# ---------------------------------------------------------------------------
# Team & Look Mapping (deterministic visuals, never hardcoded entity lists)
# ---------------------------------------------------------------------------
_TEAM_LOOKS = [
    {"team": "Platform / Ops", "floor": "OPS-01", "shape": "hex-visor", "accessory": "hud-antenna", "color": "#00f0ff"},
    {"team": "Deck / Engineering", "floor": "DECK-02", "shape": "circuit-deck", "accessory": "mono-jack", "color": "#ff5fd2"},
    {"team": "Operations", "floor": "OPS-03", "shape": "radar-node", "accessory": "amber-beacon", "color": "#ff6b00"},
    {"team": "Research", "floor": "LAB-04", "shape": "diamond-core", "accessory": "optic-ring", "color": "#5af7b0"},
]


def _team_and_look(profile_id: str) -> tuple[str, dict[str, str]]:
    if profile_id == "default":
        look = _TEAM_LOOKS[0]
        return look["team"], dict(look)
    if "coder" in profile_id or "dev" in profile_id or "mobile" in profile_id:
        look = _TEAM_LOOKS[1]
        return look["team"], dict(look)
    if "sec" in profile_id or "audit" in profile_id:
        return "Security / Audit", {"team": "Security / Audit", "floor": "SEC-03", "shape": "radar-node", "accessory": "amber-beacon", "color": "#ff6b00"}
    if "journal" in profile_id or "briefing" in profile_id:
        return "Briefing / Journal", {"team": "Briefing / Journal", "floor": "LAB-04", "shape": "diamond-core", "accessory": "optic-ring", "color": "#5af7b0"}
    if "research" in profile_id or "lab" in profile_id:
        look = _TEAM_LOOKS[3]
        return look["team"], dict(look)
    look = _TEAM_LOOKS[2]
    return look["team"], dict(look)


# ---------------------------------------------------------------------------
# Read-only SQLite helper
# ---------------------------------------------------------------------------
def _ro_connect(db_path: Path) -> Optional[sqlite3.Connection]:
    if not db_path.is_file():
        return None
    try:
        uri = f"file:{urllib.parse.quote(str(db_path))}?mode=ro"
        conn = sqlite3.connect(uri, uri=True, timeout=2.0)
        conn.row_factory = sqlite3.Row
        return conn
    except Exception:
        return None


# ---------------------------------------------------------------------------
# Task Board Sync (Kanban SQLite — single source of truth)
# ---------------------------------------------------------------------------
def collect_tasks(home: Path) -> dict[str, Any]:
    counts: dict[str, int] = {s: 0 for s in KANBAN_STATUS_ORDER}
    tasks_out: list[dict[str, Any]] = []
    boards_found: list[str] = []

    db_candidates: list[tuple[str, Path]] = []
    root_db = home / "kanban.db"
    if root_db.is_file():
        db_candidates.append(("default", root_db))
    boards_dir = home / "kanban" / "boards"
    if boards_dir.is_dir():
        for child in sorted(boards_dir.iterdir()):
            cand = child / "kanban.db"
            if cand.is_file():
                db_candidates.append((child.name, cand))

    active_by_assignee: dict[str, dict[str, Any]] = {}
    status_by_assignee: dict[str, str] = {}

    for board_name, db_path in db_candidates:
        conn = _ro_connect(db_path)
        if conn is None:
            continue
        boards_found.append(board_name)
        try:
            rows = conn.execute(
                """
                SELECT id, title, assignee, status, priority, created_at, started_at, completed_at, last_heartbeat_at
                FROM tasks
                ORDER BY COALESCE(started_at, created_at, 0) DESC
                LIMIT 100
                """
            ).fetchall()
            for r in rows:
                status = str(r["status"] or "unknown").strip().lower()
                counts[status] = counts.get(status, 0) + 1
                assignee = str(r["assignee"] or "unassigned").strip()
                title = sanitize_label(r["title"], max_len=60) or DEFAULT_REDACTED_LABEL
                item = {
                    "id": str(r["id"]),
                    "board": board_name,
                    "title": title,
                    "assignee": assignee,
                    "status": status,
                    "priority": r["priority"],
                    "started_at": _iso_utc(_parse_iso_ts(r["started_at"])),
                    "completed_at": _iso_utc(_parse_iso_ts(r["completed_at"])),
                    "last_heartbeat_at": _iso_utc(_parse_iso_ts(r["last_heartbeat_at"])),
                    "route": "/kanban",
                }
                tasks_out.append(item)
                prev_st = status_by_assignee.get(assignee)
                if prev_st is None or _KANBAN_STATUS_PRIORITY.get(status, 0) > _KANBAN_STATUS_PRIORITY.get(prev_st, -1):
                    active_by_assignee[assignee] = item
                    status_by_assignee[assignee] = status

            if _table_exists(conn, "task_runs"):
                run_rows = conn.execute(
                    """
                    SELECT tr.profile, tr.task_id, tr.started_at, tr.last_heartbeat_at, t.title, t.priority
                    FROM task_runs tr
                    LEFT JOIN tasks t ON t.id = tr.task_id
                    WHERE lower(COALESCE(tr.status, '')) = 'running'
                    ORDER BY COALESCE(tr.last_heartbeat_at, tr.started_at, 0) DESC
                    """
                ).fetchall()
                for rr in run_rows:
                    runner = str(rr["profile"] or "").strip()
                    if not runner:
                        continue
                    run_item = {
                        "id": str(rr["task_id"] or ""),
                        "board": board_name,
                        "title": sanitize_label(rr["title"], max_len=60) or DEFAULT_REDACTED_LABEL,
                        "assignee": runner,
                        "status": "running",
                        "priority": rr["priority"],
                        "started_at": _iso_utc(_parse_iso_ts(rr["started_at"])),
                        "completed_at": None,
                        "last_heartbeat_at": _iso_utc(_parse_iso_ts(rr["last_heartbeat_at"])),
                        "route": "/kanban",
                    }
                    active_by_assignee[runner] = run_item
                    status_by_assignee[runner] = "running"
        except Exception as exc:
            _log.debug("office-hq: failed reading kanban db %s: %s", db_path, exc)
        finally:
            conn.close()

    # Keep counts limited to statuses actually present or in canonical order
    ordered_counts: dict[str, int] = {}
    for s in KANBAN_STATUS_ORDER:
        ordered_counts[s] = counts.get(s, 0)
    for k, v in counts.items():
        if k not in ordered_counts:
            ordered_counts[k] = v

    return {
        "boards": boards_found,
        "total": sum(ordered_counts.values()),
        "counts": ordered_counts,
        "recent": tasks_out[:24],
        "_active_by_assignee": active_by_assignee,
        "_status_by_assignee": status_by_assignee,
    }


# ---------------------------------------------------------------------------
# Personas & Team Floors
# ---------------------------------------------------------------------------
def _persona_kb_links(profile_dir: Path) -> list[dict[str, Any]]:
    """Return ONLY names/counts of attached knowledge bases & skills, never contents."""
    links: list[dict[str, Any]] = []
    mem_dir = profile_dir / "memories"
    if mem_dir.is_dir():
        names = sorted(f.name for f in mem_dir.glob("*.md") if f.is_file())
        if names:
            links.append({"type": "memory", "label": "memories", "count": len(names), "names": names})
    skills_dir = profile_dir / "skills"
    if skills_dir.is_dir():
        count = sum(1 for _ in skills_dir.rglob("SKILL.md"))
        if count > 0:
            links.append({"type": "skills", "label": "skills", "count": count, "names": []})
    return links


def _profile_last_session(profile_dir: Path) -> tuple[Optional[float], int]:
    conn = _ro_connect(profile_dir / "state.db")
    if conn is None:
        return None, 0
    try:
        row = conn.execute(
            "SELECT COUNT(*) AS cnt, MAX(COALESCE(ended_at, started_at)) AS last_ts FROM sessions"
        ).fetchone()
        if not row:
            return None, 0
        return _parse_iso_ts(row["last_ts"]), int(row["cnt"] or 0)
    except Exception:
        return None, 0
    finally:
        conn.close()


def collect_personas(
    home: Path,
    gateway_state: dict[str, Any],
    task_info: dict[str, Any],
    state: dict[str, Any],
    now_ts: float,
) -> list[dict[str, Any]]:
    profiles: list[tuple[str, Path]] = [("default", home)]
    profiles_dir = home / "profiles"
    if profiles_dir.is_dir():
        for child in sorted(profiles_dir.iterdir()):
            if child.is_dir() and not child.name.startswith("."):
                profiles.append((child.name, child))

    active_sessions_raw = _read_json(home / "runtime" / "active_sessions.json")
    active_entries = active_sessions_raw.get("entries", []) if isinstance(active_sessions_raw, dict) else []
    active_by_profile: dict[str, dict[str, Any]] = {}
    if isinstance(active_entries, list):
        for e in active_entries:
            if not isinstance(e, dict):
                continue
            prof = str(e.get("profile") or "default")
            active_by_profile[prof] = e

    active_by_assignee = task_info.get("_active_by_assignee", {})
    status_by_assignee = task_info.get("_status_by_assignee", {})
    persisted_personas = state.get("personas", {})

    personas_out: list[dict[str, Any]] = []
    for prof_id, prof_dir in profiles:
        meta = _read_yaml(prof_dir / "profile.yaml")
        team, look = _team_and_look(prof_id)
        custom_name = sanitize_label(str(meta.get("display_name") or ""), max_len=32) if meta.get("display_name") else ""
        default_aliases = {
            "default": "Orchestrator",
            "security-auditor": "Security Auditor",
            "journaler": "Journaler",
        }
        alias = custom_name or default_aliases.get(prof_id, prof_id)
        desc = sanitize_label(meta.get("description", ""), max_len=60) if meta.get("description") else ""
        kb_links = _persona_kb_links(prof_dir)
        last_session_ts, session_count = _profile_last_session(prof_dir)

        persisted = persisted_personas.get(prof_id) if isinstance(persisted_personas.get(prof_id), dict) else {}
        persisted_last_seen = _parse_iso_ts(persisted.get("last_seen"))
        last_seen_ts = max(
            [t for t in (last_session_ts, persisted_last_seen) if t is not None],
            default=None,
        )

        kanban_status = status_by_assignee.get(prof_id)
        active_task = active_by_assignee.get(prof_id)
        active_sess = active_by_profile.get(prof_id)

        runtime_state = "idle"
        label = desc or "standby"
        if active_sess:
            runtime_state = "working"
            last_seen_ts = max([t for t in (last_seen_ts, _parse_iso_ts(active_sess.get("updated_at")), now_ts) if t is not None], default=now_ts)
            label = sanitize_label(active_sess.get("title") or active_sess.get("label") or DEFAULT_REDACTED_LABEL)
        elif active_task:
            t_status = active_task["status"]
            label = active_task["title"]
            if t_status in ("running", "in_progress"):
                runtime_state = "working"
                hb = _parse_iso_ts(active_task.get("last_heartbeat_at")) or _parse_iso_ts(active_task.get("started_at"))
                if hb:
                    last_seen_ts = max([t for t in (last_seen_ts, hb) if t is not None], default=hb)
            elif t_status == "blocked":
                runtime_state = "waiting_user"
            elif t_status == "review":
                runtime_state = "waiting_user"
            elif t_status == "done":
                runtime_state = "idle"
        elif prof_id == "default" and int(gateway_state.get("active_agents") or 0) > 0:
            runtime_state = "working"
            label = sanitize_label(str(gateway_state.get("active_work") or DEFAULT_REDACTED_LABEL))
            last_seen_ts = max([t for t in (last_seen_ts, _parse_iso_ts(gateway_state.get("updated_at"))) if t is not None], default=last_seen_ts)

        stale = True if last_seen_ts is None else (now_ts - last_seen_ts) > STALE_SECONDS
        personas_out.append({
            "id": prof_id,
            "entity_type": "persona",
            "name": alias,
            "profile": prof_id,
            "team": team,
            "floor": look["floor"],
            "look": {
                "shape": look["shape"],
                "accessory": look["accessory"],
                "color": look["color"],
            },
            "runtime_state": runtime_state,
            "task_status": kanban_status or "none",
            "label": label or DEFAULT_REDACTED_LABEL,
            "kb_links": kb_links,
            "session_count": session_count,
            "last_seen": _iso_utc(last_seen_ts),
            "last_seen_ts": last_seen_ts,
            "stale": stale,
            "needs_attention": runtime_state in ("waiting_user", "error"),
            "route": "/sessions" if prof_id == "default" else "/profiles",
        })

    return personas_out


# ---------------------------------------------------------------------------
# CRON Jobs Telemetry (unified reporting schema)
# ---------------------------------------------------------------------------
def _active_cron_locks(cron_dir: Path) -> set[str]:
    active: set[str] = set()
    if not cron_dir.is_dir():
        return active
    now = time.time()
    for p in cron_dir.glob(".fire-*.lock"):
        try:
            # A recently touched lock (< 2h) indicates an active or just-fired run
            if (now - p.stat().st_mtime) < 7200 and p.stat().st_size > 0:
                active.add(p.stem)
        except OSError:
            pass
    return active


def collect_cron_jobs(home: Path, state: dict[str, Any], now_ts: float) -> list[dict[str, Any]]:
    sources: list[tuple[str, Path]] = [("default", home / "cron")]
    profiles_dir = home / "profiles"
    if profiles_dir.is_dir():
        for child in sorted(profiles_dir.iterdir()):
            cdir = child / "cron"
            if cdir.is_dir():
                sources.append((child.name, cdir))

    persisted_cron = state.get("cron_jobs", {})
    jobs_out: list[dict[str, Any]] = []

    for prof_id, cron_dir in sources:
        data = _read_json(cron_dir / "jobs.json")
        if not isinstance(data, dict):
            continue
        raw_jobs = data.get("jobs", [])
        if not isinstance(raw_jobs, list):
            continue
        locks = _active_cron_locks(cron_dir)
        for j in raw_jobs:
            if not isinstance(j, dict):
                continue
            jid = str(j.get("id") or "")
            raw_name = str(j.get("name") or jid or "cron-job")
            safe_name = sanitize_label(raw_name, max_len=60) or "cron-job"
            enabled = bool(j.get("enabled", False))
            cron_state = str(j.get("state") or ("scheduled" if enabled else "paused")).lower()
            last_status = str(j.get("last_status")).lower() if j.get("last_status") is not None else None
            failure_streak = int(j.get("failure_streak") or 0)
            last_run_ts = _parse_iso_ts(j.get("last_run_at"))
            next_run_ts = _parse_iso_ts(j.get("next_run_at"))
            persisted = persisted_cron.get(jid) if isinstance(persisted_cron.get(jid), dict) else {}

            if cron_state == "running" or (jid and f".fire-{jid}" in locks):
                runtime_state = "working"
            elif last_status in ("error", "failed", "delivery_failed", "timeout") or failure_streak > 0:
                runtime_state = "error"
            elif last_status == "ok" and (not enabled or cron_state == "completed"):
                runtime_state = "done"
            elif last_status == "ok":
                runtime_state = "done"
            else:
                runtime_state = "idle"

            last_error = j.get("last_error") or j.get("last_delivery_error")
            if runtime_state == "error" and last_error:
                label = sanitize_label(f"{safe_name}: {last_error}", max_len=60)
            elif runtime_state == "error" and last_status:
                label = sanitize_label(f"{safe_name} ({last_status})", max_len=60)
            else:
                label = safe_name

            if label == DEFAULT_REDACTED_LABEL and last_status:
                label = sanitize_label(f"{safe_name} {last_status}", max_len=60)

            last_seen_ts = max(
                [t for t in (last_run_ts, _parse_iso_ts(persisted.get("last_seen"))) if t is not None],
                default=None,
            )

            jobs_out.append({
                "id": jid,
                "entity_type": "cron",
                "name": safe_name,
                "profile": prof_id,
                "schedule": str(j.get("schedule_display") or (j.get("schedule") or {}).get("display") or ""),
                "enabled": enabled,
                "cron_state": cron_state,
                "runtime_state": runtime_state,
                "last_status": last_status,
                "failure_streak": failure_streak,
                "deliver": str(j.get("deliver") or "none"),
                "last_run": _iso_utc(last_run_ts),
                "next_run": _iso_utc(next_run_ts),
                "last_seen": _iso_utc(last_seen_ts),
                "last_seen_ts": last_seen_ts,
                "label": label,
                "needs_attention": runtime_state in ("waiting_user", "error"),
                "route": "/cron",
            })

    return jobs_out


# ---------------------------------------------------------------------------
# Gateway Interfaces Floor ("Grid Links") — cached non-blocking probes
# ---------------------------------------------------------------------------
_PROBE_CACHE_LOCK = threading.Lock()
_PROBE_CACHE: dict[str, Any] = {"at": 0.0, "data": None}


def _http_ok(url: str, timeout: float = 1.0) -> tuple[bool, str]:
    try:
        req = urllib.request.Request(url, method="GET")
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return (200 <= resp.status < 400), f"HTTP {resp.status}"
    except urllib.error.HTTPError as exc:
        return (exc.code < 500), f"HTTP {exc.code}"
    except Exception:
        return False, "unreachable"


def _tcp_ok(host: str, port: int, timeout: float = 0.8) -> bool:
    try:
        with socket.create_connection((host, port), timeout=timeout):
            return True
    except OSError:
        return False


def _probe_interfaces(home: Path, gateway_state: dict[str, Any], now_ts: float) -> list[dict[str, Any]]:
    platforms = gateway_state.get("platforms") if isinstance(gateway_state.get("platforms"), dict) else {}
    interfaces: list[dict[str, Any]] = []

    # 1. api_server
    api = platforms.get("api_server") if isinstance(platforms.get("api_server"), dict) else {}
    api_metrics = api.get("metrics") if isinstance(api.get("metrics"), dict) else {}
    api_state = str(api.get("state") or "offline").lower()
    api_hb = _parse_iso_ts(api_metrics.get("last_heartbeat") or api.get("updated_at"))
    interfaces.append({
        "id": "api_server",
        "name": "API Server",
        "kind": "gateway",
        "status": "connected" if api_state == "connected" else ("retrying" if api.get("retrying_since") else api_state),
        "detail": f"runs={api_metrics.get('active_runs', 0)} · port {api_metrics.get('port', 8642)}",
        "last_heartbeat": _iso_utc(api_hb),
        "route": "/channels",
    })

    # 2. signal
    sig = platforms.get("signal") if isinstance(platforms.get("signal"), dict) else {}
    sig_gw_state = str(sig.get("state") or "offline").lower()
    env_keys = _read_env_keys(home)
    sig_url = env_keys.get("SIGNAL_HTTP_URL") or "http://127.0.0.1:8080"
    parsed_sig = urllib.parse.urlparse(sig_url)
    sig_host = parsed_sig.hostname or "127.0.0.1"
    sig_port = parsed_sig.port or (443 if parsed_sig.scheme == "https" else 80)
    sig_tcp = _tcp_ok(sig_host, sig_port)
    if sig_gw_state == "connected" and sig_tcp:
        sig_status = "connected"
        sig_detail = "gateway linked · daemon reachable"
    elif sig_gw_state == "connected" and not sig_tcp:
        sig_status = "degraded"
        sig_detail = "gateway linked · daemon unreachable"
    elif sig.get("retrying_since"):
        sig_status = "retrying"
        sig_detail = "reconnecting"
    else:
        sig_status = "offline" if sig_gw_state in ("", "offline") else "error"
        sig_detail = f"state: {sig_gw_state or 'offline'}"
    interfaces.append({
        "id": "signal",
        "name": "Signal",
        "kind": "messaging",
        "status": sig_status,
        "detail": sig_detail,
        "last_heartbeat": _iso_utc(_parse_iso_ts(sig.get("updated_at"))),
        "route": "/channels",
    })

    # 3. github (never leak tokens)
    gh_hosts = home / ".config" / "gh" / "hosts.yml"
    gh_present = gh_hosts.is_file()
    repos = []
    ws_dir = home / "workspace"
    if ws_dir.is_dir():
        for child in sorted(ws_dir.iterdir()):
            if (child / ".git").is_dir():
                repos.append(child.name)
    gh_status = "connected" if gh_present else "offline"
    gh_detail = f"auth ok · {len(repos)} repos" if gh_present else "no gh auth file"
    interfaces.append({
        "id": "github",
        "name": "GitHub",
        "kind": "external",
        "status": gh_status,
        "detail": sanitize_label(gh_detail, max_len=60),
        "last_heartbeat": None,
        "route": "/office-hq",
    })

    # 4. freellmapi
    llm_ok, llm_msg = _http_ok("http://127.0.0.1:3001/api/ping", timeout=0.9)
    interfaces.append({
        "id": "freellmapi",
        "name": "FreeLLMAPI",
        "kind": "router",
        "status": "connected" if llm_ok else "offline",
        "detail": f"port 3001 · {llm_msg}",
        "last_heartbeat": _iso_utc(now_ts) if llm_ok else None,
        "route": "/office-hq",
    })

    # 5. cron_ticker
    hb_file = home / "cron" / "ticker_heartbeat"
    ok_file = home / "cron" / "ticker_last_success"
    hb_ts = _parse_iso_ts(hb_file.read_text(encoding="utf-8", errors="replace").strip()) if hb_file.is_file() else None
    ok_ts = _parse_iso_ts(ok_file.read_text(encoding="utf-8", errors="replace").strip()) if ok_file.is_file() else None
    age = (now_ts - hb_ts) if hb_ts is not None else None
    if age is not None and age < 180:
        cron_status = "connected"
        cron_detail = f"tick {int(max(0, age))}s ago"
    elif age is not None and age < 900:
        cron_status = "degraded"
        cron_detail = f"tick {int(age)}s ago (slow)"
    else:
        cron_status = "offline" if hb_ts is None else "error"
        cron_detail = "no heartbeat" if hb_ts is None else f"stale ({int(age // 60)}m)"
    interfaces.append({
        "id": "cron_ticker",
        "name": "CRON Ticker",
        "kind": "scheduler",
        "status": cron_status,
        "detail": cron_detail,
        "last_heartbeat": _iso_utc(ok_ts or hb_ts),
        "route": "/cron",
    })

    return interfaces


def collect_interfaces(home: Path, gateway_state: dict[str, Any], now_ts: float) -> list[dict[str, Any]]:
    with _PROBE_CACHE_LOCK:
        cached = _PROBE_CACHE.get("data")
        cached_at = float(_PROBE_CACHE.get("at") or 0.0)
        if cached is not None and (now_ts - cached_at) < PROBE_CACHE_TTL:
            return cached
    data = _probe_interfaces(home, gateway_state, now_ts)
    with _PROBE_CACHE_LOCK:
        _PROBE_CACHE["at"] = now_ts
        _PROBE_CACHE["data"] = data
    return data


# ---------------------------------------------------------------------------
# Observable Usage Summary (real DB metrics only — never estimated)
# ---------------------------------------------------------------------------
def collect_usage(home: Path, now_ts: float) -> dict[str, Any]:
    cutoff_24h = now_ts - 86400.0
    now_dt = _dt.datetime.fromtimestamp(now_ts, tz=_dt.timezone.utc)
    next_reset = (now_dt + _dt.timedelta(days=1)).replace(hour=0, minute=0, second=0, microsecond=0)

    profiles: list[tuple[str, Path]] = [("default", home)]
    pdir = home / "profiles"
    if pdir.is_dir():
        for child in sorted(pdir.iterdir()):
            if child.is_dir() and not child.name.startswith("."):
                profiles.append((child.name, child))

    totals = {
        "api_calls": 0,
        "input_tokens": 0,
        "output_tokens": 0,
        "cache_read_tokens": 0,
        "reasoning_tokens": 0,
        "estimated_cost_usd": 0.0,
    }
    window_24h = {
        "api_calls": 0,
        "input_tokens": 0,
        "output_tokens": 0,
        "cache_read_tokens": 0,
        "reasoning_tokens": 0,
        "estimated_cost_usd": 0.0,
    }
    per_persona: dict[str, dict[str, Any]] = {}

    for prof_id, prof_dir in profiles:
        conn = _ro_connect(prof_dir / "state.db")
        if conn is None:
            continue
        try:
            row = conn.execute(
                """
                SELECT
                    COUNT(*) AS rows_cnt,
                    COALESCE(SUM(api_call_count), 0) AS calls,
                    COALESCE(SUM(input_tokens), 0) AS inp,
                    COALESCE(SUM(output_tokens), 0) AS outp,
                    COALESCE(SUM(cache_read_tokens), 0) AS cache_r,
                    COALESCE(SUM(reasoning_tokens), 0) AS reas,
                    COALESCE(SUM(estimated_cost_usd), 0.0) AS cost
                FROM session_model_usage
                """
            ).fetchone()
            if row and int(row["rows_cnt"] or 0) > 0:
                p_entry = {
                    "api_calls": int(row["calls"] or 0),
                    "input_tokens": int(row["inp"] or 0),
                    "output_tokens": int(row["outp"] or 0),
                    "cache_read_tokens": int(row["cache_r"] or 0),
                    "reasoning_tokens": int(row["reas"] or 0),
                    "estimated_cost_usd": round(float(row["cost"] or 0.0), 4),
                }
                per_persona[prof_id] = p_entry
                for k in totals:
                    totals[k] += p_entry[k]

            r24 = conn.execute(
                """
                SELECT
                    COALESCE(SUM(api_call_count), 0) AS calls,
                    COALESCE(SUM(input_tokens), 0) AS inp,
                    COALESCE(SUM(output_tokens), 0) AS outp,
                    COALESCE(SUM(cache_read_tokens), 0) AS cache_r,
                    COALESCE(SUM(reasoning_tokens), 0) AS reas,
                    COALESCE(SUM(estimated_cost_usd), 0.0) AS cost
                FROM session_model_usage
                WHERE COALESCE(last_seen, first_seen, 0) >= ?
                """,
                (cutoff_24h,),
            ).fetchone()
            if r24:
                window_24h["api_calls"] += int(r24["calls"] or 0)
                window_24h["input_tokens"] += int(r24["inp"] or 0)
                window_24h["output_tokens"] += int(r24["outp"] or 0)
                window_24h["cache_read_tokens"] += int(r24["cache_r"] or 0)
                window_24h["reasoning_tokens"] += int(r24["reas"] or 0)
                window_24h["estimated_cost_usd"] += float(r24["cost"] or 0.0)
        except Exception as exc:
            _log.debug("office-hq: usage read failed for %s: %s", prof_id, exc)
        finally:
            conn.close()

    totals["estimated_cost_usd"] = round(totals["estimated_cost_usd"], 4)
    window_24h["estimated_cost_usd"] = round(window_24h["estimated_cost_usd"], 4)

    return {
        "window_24h": window_24h,
        "lifetime": totals,
        "per_persona": per_persona,
        "reset_at": next_reset.isoformat(),
    }


# ---------------------------------------------------------------------------
# Sub-Level B1 Telemetry: LLM Mainframes, Activity Log & System Status
# ---------------------------------------------------------------------------
_ERR_LOG_LINE_RE = re.compile(
    r"^(\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2})(?:,\d+)?\s+(DEBUG|INFO|WARNING|ERROR|CRITICAL)\s+([^\s:]+):\s*(.*)$"
)


def _cached_freellmapi_up(now_ts: float) -> bool:
    with _PROBE_CACHE_LOCK:
        data = _PROBE_CACHE.get("data")
    if isinstance(data, list):
        for item in data:
            if item.get("id") == "freellmapi":
                return item.get("status") == "connected"
    ok, _ = _http_ok("http://127.0.0.1:3001/api/ping", timeout=0.6)
    return ok


def collect_llm_servers(home: Path, gateway_state: dict[str, Any], now_ts: float) -> list[dict[str, Any]]:
    """Discover configured & recently used LLM model mainframes (read-only)."""
    servers: dict[str, dict[str, Any]] = {}
    active_agents = int(gateway_state.get("active_agents") or 0)
    router_up = _cached_freellmapi_up(now_ts)

    def _upsert(model: str, provider: str, *, calls: int = 0, tokens: int = 0, last_ts: Optional[float] = None, primary: bool = False):
        m = str(model or "").strip()
        p = str(provider or "custom").strip() or "custom"
        if not m:
            return
        key = f"{p}:{m}"
        existing = servers.get(key)
        if existing is None:
            servers[key] = {
                "id": key.replace("/", "_").replace(":", "_").replace(" ", "_"),
                "name": _clean_catalog_name(m, max_len=40) or m[:40],
                "provider": sanitize_label(p, max_len=24) or p[:24],
                "api_calls": int(calls),
                "tokens": int(tokens),
                "last_seen_ts": last_ts,
                "primary": primary,
                "route": "/models",
            }
        else:
            existing["api_calls"] += int(calls)
            existing["tokens"] += int(tokens)
            existing["primary"] = existing["primary"] or primary
            if last_ts is not None and (existing["last_seen_ts"] is None or last_ts > existing["last_seen_ts"]):
                existing["last_seen_ts"] = last_ts

    # Configured primary model
    cfg = _read_yaml(home / "config.yaml")
    m_cfg = cfg.get("model") if isinstance(cfg.get("model"), dict) else {}
    if m_cfg.get("default"):
        _upsert(str(m_cfg["default"]), str(m_cfg.get("provider") or "custom"), primary=True)

    # Profile configured models
    pdir = home / "profiles"
    profiles: list[tuple[str, Path]] = [("default", home)]
    if pdir.is_dir():
        for child in sorted(pdir.iterdir()):
            if child.is_dir() and not child.name.startswith("."):
                profiles.append((child.name, child))
                pcfg = _read_yaml(child / "config.yaml")
                pm = pcfg.get("model") if isinstance(pcfg.get("model"), dict) else {}
                if pm.get("default"):
                    _upsert(str(pm["default"]), str(pm.get("provider") or "custom"))

    # Coding plugin agy-acp if mounted
    if Path("/opt/hermes/plugins/model-providers/agy-acp").is_dir():
        _upsert("agy-acp", "agy-acp")

    # Observed usage from state.db across profiles
    for _pid, prof_dir in profiles:
        conn = _ro_connect(prof_dir / "state.db")
        if conn is None:
            continue
        try:
            rows = conn.execute(
                """
                SELECT model, billing_provider,
                       COALESCE(SUM(api_call_count), 0) AS calls,
                       COALESCE(SUM(input_tokens + output_tokens), 0) AS toks,
                       MAX(COALESCE(last_seen, first_seen, 0)) AS last_ts
                FROM session_model_usage
                GROUP BY model, billing_provider
                ORDER BY last_ts DESC
                LIMIT 6
                """
            ).fetchall()
            for r in rows:
                _upsert(
                    str(r["model"] or ""),
                    str(r["billing_provider"] or "custom"),
                    calls=int(r["calls"] or 0),
                    tokens=int(r["toks"] or 0),
                    last_ts=_parse_iso_ts(r["last_ts"]),
                )
        except Exception as exc:
            _log.debug("office-hq: llm server usage read failed: %s", exc)
        finally:
            conn.close()

    ordered = sorted(
        servers.values(),
        key=lambda s: (1 if s["primary"] else 0, float(s["last_seen_ts"] or 0.0), s["api_calls"]),
        reverse=True,
    )[:6]

    out: list[dict[str, Any]] = []
    for s in ordered:
        lts = s["last_seen_ts"]
        recent = lts is not None and (now_ts - lts) < 120.0
        if recent or (s["primary"] and active_agents > 0):
            status = "working"
        elif (s["primary"] and router_up) or s["provider"] == "agy-acp" or (lts is not None and (now_ts - lts) < 86400.0):
            status = "connected"
        else:
            status = "idle"
        detail = f"{s['api_calls']} calls · {s['tokens']} tok" if s["api_calls"] > 0 else "standby"
        out.append({
            "id": s["id"],
            "name": s["name"],
            "provider": s["provider"],
            "status": status,
            "api_calls": s["api_calls"],
            "tokens": s["tokens"],
            "last_seen": _iso_utc(lts),
            "detail": detail,
            "primary": s["primary"],
            "route": "/models",
        })
    return out


FREELMAPI_DB_DEFAULT = Path(os.environ.get("FREELMAPI_DB_PATH", "/opt/freellmapi-data/freeapi.db"))

_AVAIL_PRIORITY = {
    "broken": 0,
    "rate_limited": 1,
    "quota_exhausted": 2,
    "degraded": 3,
    "working": 4,
    "healthy": 5,
    "connected": 5,
    "idle": 6,
    "disabled": 7,
}


def _ro_query_only_connect(db_path: Path) -> Optional[sqlite3.Connection]:
    conn = _ro_connect(db_path)
    if conn is None:
        return None
    try:
        conn.execute("PRAGMA query_only = ON")
    except Exception:
        pass
    return conn


def _parse_utc_sqlite_ts(val: Any) -> Optional[float]:
    if val is None or val == "":
        return None
    s = str(val).strip()
    if "T" not in s and len(s) >= 19 and s[10] == " ":
        s = s.replace(" ", "T", 1) + "+00:00"
    return _parse_iso_ts(s)


def _table_exists(conn: sqlite3.Connection, table_name: str) -> bool:
    try:
        row = conn.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", (table_name,)
        ).fetchone()
        return row is not None
    except Exception:
        return False


def collect_model_availability(
    home: Path,
    gateway_state: dict[str, Any],
    now_ts: float,
    freellmapi_db: Optional[Path] = None,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """Read live provider/model availability from FreeLLMAPI freeapi.db (read-only).

    Never selects secret columns (encrypted_key, iv, auth_tag, password_hash, token_hash).
    Returns (llm_servers_for_b1, model_availability_rows).
    """
    db_path = freellmapi_db if freellmapi_db is not None else FREELMAPI_DB_DEFAULT
    fallback_servers = collect_llm_servers(home, gateway_state, now_ts)

    conn = _ro_query_only_connect(db_path)
    if conn is None:
        rows = [
            {
                "id": s["id"],
                "name": s["name"],
                "platform": s["provider"],
                "availability": "working" if s["status"] == "working" else ("healthy" if s["status"] == "connected" else "idle"),
                "reason": s["detail"],
                "ok_24h": 0,
                "err_24h": 0,
                "cooldown_until": None,
                "reset_at": None,
                "remaining": None,
                "limit": None,
                "last_seen": s["last_seen"],
                "route": "/models",
            }
            for s in fallback_servers
        ]
        for s in fallback_servers:
            s["availability"] = "working" if s["status"] == "working" else ("healthy" if s["status"] == "connected" else "idle")
            s["reason"] = s["detail"]
            s["ok_24h"] = 0
            s["err_24h"] = 0
            s["cooldown_until"] = None
            s["reset_at"] = None
        return fallback_servers, rows

    now_ms = int(now_ts * 1000)
    cutoff_iso = _dt.datetime.fromtimestamp(now_ts - 86400.0, tz=_dt.timezone.utc).strftime("%Y-%m-%d %H:%M:%S")

    platform_keys: dict[str, list[dict[str, Any]]] = {}
    enabled_key_ids: set[int] = set()
    cooldowns_by_pm: dict[tuple[str, str], float] = {}
    cooldowns_by_p: dict[str, float] = {}
    quotas_by_p: dict[str, list[dict[str, Any]]] = {}
    probes_by_pm: dict[tuple[str, str], dict[str, Any]] = {}
    req_24h_by_pm: dict[tuple[str, str], dict[str, Any]] = {}
    model_names: dict[tuple[str, str], str] = {}

    try:
        if _table_exists(conn, "api_keys"):
            for r in conn.execute("SELECT id, platform, label, status, enabled FROM api_keys"):
                plat = str(r["platform"] or "").lower().strip()
                if not plat:
                    continue
                if bool(r["enabled"]):
                    enabled_key_ids.add(int(r["id"]))
                platform_keys.setdefault(plat, []).append({
                    "id": r["id"],
                    "label": sanitize_label(str(r["label"] or ""), 24),
                    "status": str(r["status"] or "unknown").lower(),
                    "enabled": bool(r["enabled"]),
                })

        if _table_exists(conn, "rate_limit_cooldowns"):
            for r in conn.execute(
                "SELECT platform, model_id, expires_at_ms, source FROM rate_limit_cooldowns WHERE expires_at_ms > ?",
                (now_ms,),
            ):
                plat = str(r["platform"] or "").lower().strip()
                mid = str(r["model_id"] or "").strip()
                exp_s = float(r["expires_at_ms"]) / 1000.0
                if plat and mid:
                    prev = cooldowns_by_pm.get((plat, mid))
                    if prev is None or exp_s > prev:
                        cooldowns_by_pm[(plat, mid)] = exp_s
                if plat:
                    prev_p = cooldowns_by_p.get(plat)
                    if prev_p is None or exp_s > prev_p:
                        cooldowns_by_p[plat] = exp_s

        if _table_exists(conn, "provider_quota_state"):
            q_cols = {row[1] for row in conn.execute("PRAGMA table_info(provider_quota_state)").fetchall()}
            sel_cols = ["platform", "quota_pool_key", "metric", "limit_value", "remaining_value", "reset_at", "reset_strategy"]
            for opt in ("key_id", "source", "notes", "observed_at"):
                if opt in q_cols:
                    sel_cols.append(opt)
            for r in conn.execute(f"SELECT {', '.join(sel_cols)} FROM provider_quota_state"):
                plat = str(r["platform"] or "").lower().strip()
                if not plat:
                    continue
                if "key_id" in q_cols and r["key_id"] is not None:
                    if int(r["key_id"]) not in enabled_key_ids:
                        continue
                rem = r["remaining_value"]
                lim = r["limit_value"]
                # Skip $0/$0 free-tier account credit caps (e.g. OpenRouter free tier)
                if lim == 0 and rem == 0:
                    continue
                reset_ts = _parse_utc_sqlite_ts(r["reset_at"])
                if reset_ts is not None and reset_ts < now_ts:
                    continue
                src = str(r["source"] or "").lower() if "source" in q_cols else ""
                notes = str(r["notes"] or "") if "notes" in q_cols else ""
                obs_ts = _parse_utc_sqlite_ts(r["observed_at"]) if "observed_at" in q_cols else None
                quotas_by_p.setdefault(plat, []).append({
                    "pool": sanitize_label(str(r["quota_pool_key"] or plat), 36),
                    "metric": str(r["metric"] or "requests"),
                    "remaining": rem,
                    "limit": lim,
                    "reset_at": _iso_utc(reset_ts) if reset_ts is not None else None,
                    "source": src,
                    "notes": notes,
                    "observed_ts": obs_ts,
                })

        if _table_exists(conn, "model_probe_status"):
            for r in conn.execute(
                "SELECT platform, model_id, status, last_probed_at, last_error, latency_ms FROM model_probe_status"
            ):
                plat = str(r["platform"] or "").lower().strip()
                mid = str(r["model_id"] or "").strip()
                if plat and mid:
                    probes_by_pm[(plat, mid)] = {
                        "status": str(r["status"] or "unknown").lower(),
                        "last_probed_at": _iso_utc(_parse_utc_sqlite_ts(r["last_probed_at"])),
                        "last_error": sanitize_label(str(r["last_error"] or ""), 48),
                        "latency_ms": r["latency_ms"],
                    }

        if _table_exists(conn, "models"):
            for r in conn.execute("SELECT platform, model_id, display_name FROM models WHERE enabled = 1"):
                plat = str(r["platform"] or "").lower().strip()
                mid = str(r["model_id"] or "").strip()
                if plat and mid:
                    model_names[(plat, mid)] = _clean_catalog_name(str(r["display_name"] or mid), 36)

        if _table_exists(conn, "requests"):
            for r in conn.execute(
                """
                SELECT platform, model_id, status, COUNT(*) AS cnt, MAX(created_at) AS last_at
                FROM requests
                WHERE created_at >= ?
                GROUP BY platform, model_id, status
                """,
                (cutoff_iso,),
            ):
                plat = str(r["platform"] or "").lower().strip()
                mid = str(r["model_id"] or "").strip()
                if not plat or not mid:
                    continue
                st = str(r["status"] or "").lower()
                rec = req_24h_by_pm.setdefault((plat, mid), {"ok": 0, "err": 0, "last_ok_ts": None, "last_err_ts": None, "last_ts": None, "last_status": None})
                cnt = int(r["cnt"] or 0)
                lts = _parse_utc_sqlite_ts(r["last_at"])
                if st in ("success", "ok"):
                    rec["ok"] += cnt
                    if lts and (rec["last_ok_ts"] is None or lts > rec["last_ok_ts"]):
                        rec["last_ok_ts"] = lts
                else:
                    rec["err"] += cnt
                    if lts and (rec["last_err_ts"] is None or lts > rec["last_err_ts"]):
                        rec["last_err_ts"] = lts
                if lts and (rec["last_ts"] is None or lts > rec["last_ts"]):
                    rec["last_ts"] = lts
                    rec["last_status"] = "ok" if st in ("success", "ok") else "error"
    except Exception as exc:
        _log.debug("office-hq: freeapi.db read failed: %s", exc)
    finally:
        conn.close()

    def _classify_provider_key(plat: str) -> tuple[bool, bool, bool, str]:
        keys = platform_keys.get(plat, [])
        if not keys:
            return False, False, False, "no key"
        enabled_keys = [k for k in keys if k["enabled"]]
        if not enabled_keys:
            return False, False, True, "key disabled"
        enabled_healthy = [k for k in enabled_keys if k["status"] == "healthy"]
        if enabled_healthy:
            return True, False, False, "key healthy"
        enabled_invalid = [k for k in enabled_keys if k["status"] == "invalid"]
        if enabled_invalid:
            return False, True, False, "invalid API key"
        return False, False, False, "key status unknown"

    def _quota_status_for(plat: str, last_ok_ts: Optional[float]) -> tuple[Optional[str], Optional[dict[str, Any]]]:
        for q in quotas_by_p.get(plat, []):
            rem = q.get("remaining")
            if rem is None or rem > 0:
                continue
            obs_ts = q.get("observed_ts")
            src = q.get("source") or ""
            notes_l = (q.get("notes") or "").lower()
            # If a newer successful request occurred after the observation, it recovered
            if obs_ts is not None and last_ok_ts is not None and last_ok_ts > obs_ts:
                continue
            if src == "error_body":
                is_exhaust = any(w in notes_l for w in ("exhaust", "quota", "credit"))
                if not is_exhaust and "rate limit" in notes_l:
                    if obs_ts is not None and (now_ts - obs_ts) <= 900.0:
                        return "rate_limited", q
                    continue
                if obs_ts is not None and (now_ts - obs_ts) > 86400.0:
                    continue
                return "quota_exhausted", q
            # Explicit provider-reported quota (e.g. limit > 0 and remaining == 0)
            return "quota_exhausted", q
        return None, None

    # Build per-model availability rows
    model_rows: list[dict[str, Any]] = []
    seen_pm = set(req_24h_by_pm.keys()) | set(cooldowns_by_pm.keys()) | set(probes_by_pm.keys())

    # Include agy-acp coding backend first if present in fallback_servers
    for s in fallback_servers:
        if s["provider"] == "agy-acp":
            av = "working" if s["status"] == "working" else "healthy"
            model_rows.append({
                "id": "agy-acp",
                "name": "agy-acp",
                "platform": "agy-acp",
                "availability": av,
                "reason": "coding backend" if av == "healthy" else "active coding run",
                "ok_24h": s["api_calls"],
                "err_24h": 0,
                "cooldown_until": None,
                "reset_at": None,
                "remaining": None,
                "limit": None,
                "last_seen": s["last_seen"],
                "route": "/models",
            })

    for plat, mid in sorted(seen_pm):
        key_ok, key_invalid, key_disabled, key_reason = _classify_provider_key(plat)
        cd_ts = cooldowns_by_pm.get((plat, mid)) or cooldowns_by_p.get(plat)
        probe = probes_by_pm.get((plat, mid))
        rstat = req_24h_by_pm.get((plat, mid), {"ok": 0, "err": 0, "last_ok_ts": None, "last_err_ts": None, "last_ts": None, "last_status": None})
        q_kind, q_ex = _quota_status_for(plat, rstat["last_ok_ts"])
        ok_24 = rstat["ok"]
        err_24 = rstat["err"]
        total_24 = ok_24 + err_24

        avail = "healthy"
        reason = key_reason
        cooldown_until = None
        reset_at = None
        remaining = None
        limit = None

        if key_disabled:
            avail = "disabled"
            reason = key_reason
        elif key_invalid:
            avail = "broken"
            reason = key_reason
        elif probe and probe["status"] in ("error", "failed", "broken", "unhealthy"):
            avail = "broken"
            reason = probe["last_error"] or "probe failed"
        elif err_24 >= 5 and ok_24 == 0:
            avail = "broken"
            reason = f"{err_24} errors / 0 ok (24h)"
        elif cd_ts is not None:
            avail = "rate_limited"
            cooldown_until = _iso_utc(cd_ts)
            reason = "active rate-limit cooldown"
        elif q_ex is not None and q_kind == "rate_limited":
            avail = "rate_limited"
            reason = f"recent rate limit ({q_ex['pool']})"
        elif q_ex is not None and q_kind == "quota_exhausted":
            avail = "quota_exhausted"
            remaining = q_ex["remaining"]
            limit = q_ex["limit"]
            reset_at = q_ex["reset_at"]
            reason = f"pool empty ({q_ex['pool']})"
        elif err_24 > 0 and total_24 > 0 and (err_24 / total_24) > 0.25:
            avail = "degraded"
            reason = f"{ok_24} ok / {err_24} err (24h)"
        elif rstat["last_ok_ts"] and (now_ts - rstat["last_ok_ts"]) < 120.0:
            avail = "working"
            reason = f"{ok_24} ok (active)"
        elif key_ok:
            avail = "healthy"
            reason = f"{ok_24} ok / {err_24} err (24h)" if total_24 > 0 else "ready"
        else:
            avail = "idle"
            reason = key_reason

        model_rows.append({
            "id": f"{plat}:{mid}",
            "name": model_names.get((plat, mid)) or _clean_catalog_name(mid, 34),
            "platform": plat,
            "availability": avail,
            "reason": sanitize_label(reason, 52),
            "ok_24h": ok_24,
            "err_24h": err_24,
            "cooldown_until": cooldown_until,
            "reset_at": reset_at,
            "remaining": remaining,
            "limit": limit,
            "last_seen": _iso_utc(rstat["last_ts"]),
            "route": "/models",
        })

    model_rows.sort(
        key=lambda m: (
            _AVAIL_PRIORITY.get(m["availability"], 9),
            -(m["ok_24h"] + m["err_24h"]),
            m["name"].lower(),
        )
    )
    model_availability = model_rows[:16]

    # Build up to 6 B1 Mainframe Towers (agy-acp + top 5 FreeLLMAPI providers)
    b1_servers: list[dict[str, Any]] = []
    for s in fallback_servers:
        if s["provider"] == "agy-acp":
            av = "working" if s["status"] == "working" else "healthy"
            b1_servers.append({
                "id": "agy-acp",
                "name": "agy-acp",
                "provider": "agy-acp",
                "status": av,
                "availability": av,
                "reason": "coding backend",
                "api_calls": s["api_calls"],
                "tokens": s["tokens"],
                "ok_24h": 0,
                "err_24h": 0,
                "cooldown_until": None,
                "reset_at": None,
                "last_seen": s["last_seen"],
                "detail": "coding engine · ready",
                "primary": False,
                "route": "/models",
            })
            break

    provider_entries: list[dict[str, Any]] = []
    for plat in sorted(platform_keys.keys()):
        key_ok, key_invalid, key_disabled, key_reason = _classify_provider_key(plat)
        cd_ts = cooldowns_by_p.get(plat)
        ok_24 = sum(v["ok"] for (p, _m), v in req_24h_by_pm.items() if p == plat)
        err_24 = sum(v["err"] for (p, _m), v in req_24h_by_pm.items() if p == plat)
        last_ok_ts = max([v["last_ok_ts"] for (p, _m), v in req_24h_by_pm.items() if p == plat and v["last_ok_ts"]], default=None)
        q_kind, q_ex = _quota_status_for(plat, last_ok_ts)
        last_ts = max([v["last_ts"] for (p, _m), v in req_24h_by_pm.items() if p == plat and v["last_ts"]], default=None)

        cooldown_until = None
        reset_at = None
        if key_disabled:
            av, reason = "disabled", key_reason
        elif key_invalid:
            av, reason = "broken", key_reason
        elif cd_ts is not None:
            av, reason, cooldown_until = "rate_limited", "rate-limit cooldown", _iso_utc(cd_ts)
        elif q_ex is not None and q_kind == "rate_limited":
            av, reason = "rate_limited", f"recent rate limit ({q_ex['pool']})"
        elif q_ex is not None and q_kind == "quota_exhausted":
            av, reason, reset_at = "quota_exhausted", f"quota out ({q_ex['pool']})", q_ex["reset_at"]
        elif err_24 >= 5 and ok_24 == 0:
            av, reason = "broken", f"{err_24} err / 0 ok (24h)"
        elif err_24 > 0 and (ok_24 + err_24) > 0 and (err_24 / (ok_24 + err_24)) > 0.25:
            av, reason = "degraded", f"{ok_24} ok / {err_24} err (24h)"
        elif last_ok_ts and (now_ts - last_ok_ts) < 120.0:
            av, reason = "working", f"{ok_24} ok (active)"
        elif key_ok:
            av, reason = "healthy", (f"{ok_24} ok / {err_24} err (24h)" if (ok_24 + err_24) > 0 else "key healthy")
        else:
            av, reason = "idle", key_reason

        provider_entries.append({
            "id": f"prov-{plat}",
            "name": plat,
            "provider": plat,
            "status": av,
            "availability": av,
            "reason": sanitize_label(reason, 48),
            "api_calls": ok_24 + err_24,
            "tokens": 0,
            "ok_24h": ok_24,
            "err_24h": err_24,
            "cooldown_until": cooldown_until,
            "reset_at": reset_at,
            "last_seen": _iso_utc(last_ts),
            "detail": sanitize_label(reason, 48),
            "primary": False,
            "route": "/models",
        })

    # Prioritize interesting/active providers first so broken/rate_limited/quota_exhausted are always visible in B1!
    provider_entries.sort(
        key=lambda s: (
            _AVAIL_PRIORITY.get(s["availability"], 9),
            -(s["ok_24h"] + s["err_24h"]),
            s["name"],
        )
    )
    b1_servers.extend(provider_entries[: max(0, 6 - len(b1_servers))])
    return b1_servers, model_availability


def _tail_lines(path: Path, max_lines: int = 80) -> list[str]:
    if not path.is_file():
        return []
    try:
        with path.open("rb") as fh:
            fh.seek(0, os.SEEK_END)
            size = fh.tell()
            fh.seek(max(0, size - 32768), os.SEEK_SET)
            chunk = fh.read().decode("utf-8", errors="replace")
        return chunk.splitlines()[-max_lines:]
    except Exception:
        return []


def collect_activity_log(home: Path, now_ts: float, limit: int = 30) -> list[dict[str, Any]]:
    """Aggregate strictly sanitized events from CRON, Kanban, Auth, and Error logs."""
    events: list[dict[str, Any]] = []

    # Build job_id -> sanitized name map
    job_names: dict[str, str] = {}
    raw_jobs = _read_json(home / "cron" / "jobs.json")
    if isinstance(raw_jobs, dict):
        for j in raw_jobs.get("jobs", []) or []:
            if isinstance(j, dict) and j.get("id"):
                job_names[str(j["id"])] = sanitize_label(str(j.get("name") or j["id"]), 40)

    # 1. CRON executions & incidents
    edb = _ro_connect(home / "cron" / "executions.db")
    if edb is not None:
        try:
            for r in edb.execute(
                "SELECT id, job_id, status, delivery_outcome, finished_at, started_at FROM executions ORDER BY COALESCE(finished_at, started_at) DESC LIMIT 10"
            ).fetchall():
                ts = _parse_iso_ts(r["finished_at"] or r["started_at"])
                jname = job_names.get(str(r["job_id"]), sanitize_label(str(r["job_id"]), 24))
                deliv = str(r["delivery_outcome"] or "none").lower()
                st = str(r["status"] or "done").lower()
                if deliv == "failed" or st in ("failed", "error"):
                    lvl = "error"
                elif deliv == "delivered" or st == "completed":
                    lvl = "ok"
                else:
                    lvl = "info"
                msg = sanitize_label(f"{jname} ({st}, delivery={deliv})", 72)
                events.append({
                    "id": f"cron-exec:{r['id']}",
                    "ts": _iso_utc(ts),
                    "_ts": ts or 0.0,
                    "category": "cron",
                    "level": lvl,
                    "source": "cron",
                    "message": msg,
                    "route": "/cron",
                })
            for r in edb.execute(
                "SELECT id, job_id, state, failure_type, last_seen_at FROM cron_incidents ORDER BY last_seen_at DESC LIMIT 8"
            ).fetchall():
                ts = _parse_iso_ts(r["last_seen_at"])
                jname = job_names.get(str(r["job_id"]), sanitize_label(str(r["job_id"]), 24))
                istate = str(r["state"] or "detected").lower()
                ftype = sanitize_label(str(r["failure_type"] or "error"), 24)
                lvl = "ok" if istate == "resolved" else "error"
                msg = sanitize_label(f"{jname} incident {istate} ({ftype})", 72)
                events.append({
                    "id": f"cron-inc:{r['id']}",
                    "ts": _iso_utc(ts),
                    "_ts": ts or 0.0,
                    "category": "cron",
                    "level": lvl,
                    "source": "incident",
                    "message": msg,
                    "route": "/cron",
                })
        except Exception as exc:
            _log.debug("office-hq: cron activity read failed: %s", exc)
        finally:
            edb.close()

    # 2. Kanban non-heartbeat events
    boards_dir = home / "kanban" / "boards"
    if boards_dir.is_dir():
        for child in sorted(boards_dir.iterdir()):
            kdb = _ro_connect(child / "kanban.db")
            if kdb is None:
                continue
            try:
                rows = kdb.execute(
                    """
                    SELECT e.id, e.task_id, e.kind, e.created_at, t.title
                    FROM task_events e
                    LEFT JOIN tasks t ON t.id = e.task_id
                    WHERE LOWER(COALESCE(e.kind, '')) != 'heartbeat'
                    ORDER BY e.id DESC
                    LIMIT 10
                    """
                ).fetchall()
                for r in rows:
                    ts = _parse_iso_ts(r["created_at"])
                    kind = sanitize_label(str(r["kind"] or "event"), 24)
                    title = sanitize_label(str(r["title"] or r["task_id"]), 44)
                    lvl = "ok" if kind in ("completed", "done") else ("warn" if kind in ("blocked", "retry") else "info")
                    events.append({
                        "id": f"kb:{child.name}:{r['id']}",
                        "ts": _iso_utc(ts),
                        "_ts": ts or 0.0,
                        "category": "kanban",
                        "level": lvl,
                        "source": child.name,
                        "message": sanitize_label(f"{kind}: {title}", 72),
                        "route": "/kanban",
                    })
            except Exception as exc:
                _log.debug("office-hq: kanban activity read failed: %s", exc)
            finally:
                kdb.close()

    # 3. Dashboard auth log (strip ip / email / user_id completely!)
    for idx, line in enumerate(_tail_lines(home / "logs" / "dashboard-auth.log", 8)):
        try:
            obj = json.loads(line)
            if not isinstance(obj, dict):
                continue
            ts = _parse_iso_ts(obj.get("ts"))
            ev = sanitize_label(str(obj.get("event") or "auth"), 28)
            reason = sanitize_label(str(obj.get("reason") or ""), 28)
            prov = sanitize_label(str(obj.get("provider") or ""), 16)
            detail = " ".join(p for p in [ev, f"({prov})" if prov else "", f"- {reason}" if reason else ""] if p)
            lvl = "ok" if "success" in ev else ("warn" if "reject" in ev or "fail" in ev else "info")
            events.append({
                "id": f"auth:{idx}:{int(ts or 0)}",
                "ts": _iso_utc(ts),
                "_ts": ts or 0.0,
                "category": "auth",
                "level": lvl,
                "source": "auth",
                "message": sanitize_label(detail, 72),
                "route": "/logs",
            })
        except Exception:
            continue

    # 4. Gateway errors.log (sanitized, redacted)
    for idx, line in enumerate(_tail_lines(home / "logs" / "errors.log", 12)):
        m = _ERR_LOG_LINE_RE.match(line.strip())
        if not m:
            continue
        ts_str, level_str, logger_name, raw_msg = m.groups()
        ts = _parse_iso_ts(ts_str.replace(" ", "T") + "+00:00")
        safe_msg = sanitize_label(raw_msg, 72) or DEFAULT_REDACTED_LABEL
        lvl = "error" if level_str in ("ERROR", "CRITICAL") else ("warn" if level_str == "WARNING" else "info")
        short_src = sanitize_label(logger_name.split(".")[-1], 20) or "gateway"
        events.append({
            "id": f"log:{idx}:{int(ts or 0)}",
            "ts": _iso_utc(ts),
            "_ts": ts or 0.0,
            "category": "error",
            "level": lvl,
            "source": short_src,
            "message": safe_msg,
            "route": "/logs",
        })

    events.sort(key=lambda e: float(e.get("_ts") or 0.0), reverse=True)
    return [{k: v for k, v in e.items() if k != "_ts"} for e in events[:limit]]


def collect_system_status(home: Path, now_ts: float) -> dict[str, Any]:
    """Read plugin update status, workspace git branches, and recent log counts."""
    total_plugins = 0
    updates_available = 0
    res_data = _read_json(home / "plugin-update-checks" / "results.json")
    if isinstance(res_data, list):
        total_plugins = len(res_data)
        updates_available = sum(1 for r in res_data if isinstance(r, dict) and r.get("update_available"))

    last_check = None
    last_run_f = home / "plugin-update-checks" / "last-run"
    if last_run_f.is_file():
        try:
            last_check = _iso_utc(last_run_f.stat().st_mtime)
        except OSError:
            pass

    repos: list[dict[str, str]] = []
    ws_dir = home / "workspace"
    if ws_dir.is_dir():
        for child in sorted(ws_dir.iterdir()):
            head_f = child / ".git" / "HEAD"
            if head_f.is_file():
                try:
                    raw = head_f.read_text(encoding="utf-8", errors="replace").strip()
                    branch = raw.split("refs/heads/", 1)[1] if raw.startswith("ref: refs/heads/") else raw[:10]
                    repos.append({
                        "repo": sanitize_label(child.name, 24),
                        "branch": _WS_RE.sub(" ", _CTRL_RE.sub("", branch)).strip()[:40],
                    })
                except OSError:
                    pass

    recent_warnings = 0
    recent_errors = 0
    for line in _tail_lines(home / "logs" / "errors.log", 50):
        m = _ERR_LOG_LINE_RE.match(line.strip())
        if not m:
            continue
        lv = m.group(2)
        if lv in ("ERROR", "CRITICAL"):
            recent_errors += 1
        elif lv == "WARNING":
            recent_warnings += 1

    return {
        "total_plugins": total_plugins,
        "updates_available": updates_available,
        "last_plugin_check": last_check,
        "repos": repos,
        "recent_warnings": recent_warnings,
        "recent_errors": recent_errors,
    }


# ---------------------------------------------------------------------------
# Security Auditor Telemetry & Red Alarm Flags (read-only)
# ---------------------------------------------------------------------------
_VALID_AUDIT_MODES = {"idle", "patrol_internal", "research", "reporting"}
_VALID_AUDIT_FLOORS = {"L1", "B1"}
_VALID_AUDIT_SEVERITIES = {"critical", "high", "medium", "low"}


def collect_security_audit(home: Path, now_ts: float) -> dict[str, Any]:
    """Read /opt/data/state/security_audit_state.json strictly read-only."""
    raw = _read_json(home / "state" / "security_audit_state.json")
    mode = "idle"
    current_floor = "L1"
    current_target = None
    summary = ""
    last_audit_at = None
    updated_at_ts: Optional[float] = None
    flags_out: list[dict[str, Any]] = []

    if isinstance(raw, dict):
        m = str(raw.get("mode") or "idle").lower().strip()
        if m in _VALID_AUDIT_MODES:
            mode = m
        fl = str(raw.get("current_floor") or "L1").upper().strip()
        if fl in _VALID_AUDIT_FLOORS:
            current_floor = fl
        if raw.get("current_target"):
            current_target = _clean_catalog_name(str(raw.get("current_target")), 48)
        summary = sanitize_label(str(raw.get("summary") or ""), 60)
        last_audit_at_ts = _parse_iso_ts(raw.get("last_audit_at"))
        last_audit_at = _iso_utc(last_audit_at_ts)
        updated_at_ts = _parse_iso_ts(raw.get("updated_at")) or last_audit_at_ts
        raw_flags = raw.get("flags")
        if isinstance(raw_flags, list):
            for f in raw_flags:
                if not isinstance(f, dict):
                    continue
                target = _clean_catalog_name(str(f.get("target") or ""), 48)
                if not target:
                    continue
                ff = str(f.get("floor") or "L1").upper().strip()
                if ff not in _VALID_AUDIT_FLOORS:
                    ff = "L1"
                sev = str(f.get("severity") or "medium").lower().strip()
                if sev not in _VALID_AUDIT_SEVERITIES:
                    sev = "medium"
                flags_out.append({
                    "target": target,
                    "floor": ff,
                    "severity": sev,
                    "title": sanitize_label(str(f.get("title") or "Security finding"), 60) or "Security finding",
                    "detail": sanitize_label(str(f.get("detail") or ""), 72),
                    "detected_at": _iso_utc(_parse_iso_ts(f.get("detected_at"))),
                })

    return {
        "mode": mode,
        "current_floor": current_floor,
        "current_target": current_target,
        "summary": summary,
        "last_audit_at": last_audit_at,
        "updated_at": _iso_utc(updated_at_ts),
        "_updated_at_ts": updated_at_ts,
        "flags": flags_out,
    }


# ---------------------------------------------------------------------------
# 45-Minute Watchdog (pure, testable with simulated clock)
# ---------------------------------------------------------------------------
def apply_watchdog(
    personas: list[dict[str, Any]],
    cron_jobs: list[dict[str, Any]],
    state: dict[str, Any],
    now_ts: float,
    threshold_seconds: float = WATCHDOG_SECONDS,
) -> list[dict[str, Any]]:
    """Transition entities stuck in 'working' > threshold_seconds without heartbeat."""
    events: list[dict[str, Any]] = []
    p_store = state.setdefault("personas", {})
    c_store = state.setdefault("cron_jobs", {})

    for p in personas:
        pid = p["id"]
        rec = p_store.setdefault(pid, {})
        if p.get("last_seen_ts") is not None:
            rec["last_seen"] = _iso_utc(p["last_seen_ts"])
        if p["runtime_state"] == "working":
            ws = _parse_iso_ts(rec.get("working_since"))
            if ws is None:
                ws = p.get("last_seen_ts") or now_ts
                rec["working_since"] = _iso_utc(ws)
            hb = p.get("last_seen_ts") or ws
            quiet_for = now_ts - max(ws, hb)
            if quiet_for > threshold_seconds:
                p["runtime_state"] = "waiting_user"
                p["label"] = WATCHDOG_LABEL
                p["needs_attention"] = True
                p["watchdog_triggered"] = True
                events.append({"entity_type": "persona", "id": pid, "name": p["name"], "status": "waiting_user", "label": WATCHDOG_LABEL})
        else:
            rec.pop("working_since", None)
        rec["last_state"] = p["runtime_state"]

    for j in cron_jobs:
        jid = j["id"]
        rec = c_store.setdefault(jid, {})
        if j.get("last_seen_ts") is not None:
            rec["last_seen"] = _iso_utc(j["last_seen_ts"])
        if j["runtime_state"] == "working":
            ws = _parse_iso_ts(rec.get("working_since"))
            if ws is None:
                ws = j.get("last_seen_ts") or now_ts
                rec["working_since"] = _iso_utc(ws)
            hb = j.get("last_seen_ts") or ws
            quiet_for = now_ts - max(ws, hb)
            if quiet_for > threshold_seconds:
                j["runtime_state"] = "error"
                j["label"] = WATCHDOG_LABEL
                j["needs_attention"] = True
                j["watchdog_triggered"] = True
                events.append({"entity_type": "cron", "id": jid, "name": j["name"], "status": "error", "label": WATCHDOG_LABEL})
        else:
            rec.pop("working_since", None)
        rec["last_state"] = j["runtime_state"]

    return events


# ---------------------------------------------------------------------------
# Signal Gateway Alerts (deduplicated per incident, injectable sender)
# ---------------------------------------------------------------------------
def _default_signal_sender(home: Path, message: str) -> bool:
    env = _read_env_keys(home)
    url = (env.get("SIGNAL_HTTP_URL") or "").rstrip("/")
    account = env.get("SIGNAL_ACCOUNT") or ""
    allowed = [u.strip() for u in (env.get("SIGNAL_ALLOWED_USERS") or "").split(",") if u.strip()]
    if not url or not account or not allowed:
        return False
    payload = {
        "jsonrpc": "2.0",
        "method": "send",
        "params": {
            "account": account,
            "recipient": [allowed[0]],
            "message": message,
        },
        "id": int(time.time()),
    }
    data = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(
        f"{url}/api/v1/rpc",
        data=data,
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=3.0) as resp:
            return 200 <= resp.status < 300
    except Exception:
        return False


def dispatch_signal_alerts(
    home: Path,
    personas: list[dict[str, Any]],
    cron_jobs: list[dict[str, Any]],
    state: dict[str, Any],
    *,
    sender: Optional[Callable[[str], bool]] = None,
) -> list[dict[str, Any]]:
    """Emit max 1 Signal alert per incident for waiting_user / error / watchdog."""
    dedupe = state.setdefault("alert_dedupe", {})
    sent: list[dict[str, Any]] = []
    is_initial_seed = not bool(state.get("seeded", False))

    entities = [
        ("persona", p["id"], p["name"], p["runtime_state"], p["label"], p.get("watchdog_triggered", False))
        for p in personas
    ] + [
        ("cron", j["id"], j["name"], j["runtime_state"], j["label"], j.get("watchdog_triggered", False))
        for j in cron_jobs
    ]

    send_fn = sender if sender is not None else (lambda msg: _default_signal_sender(home, msg))

    for etype, eid, ename, estatus, elabel, is_wd in entities:
        key = f"{etype}:{eid}"
        if estatus not in ("waiting_user", "error"):
            dedupe.pop(key, None)
            continue
        incident_sig = f"{estatus}:{'wd' if is_wd else 'live'}:{sanitize_label(elabel, 60)}"
        if dedupe.get(key) == incident_sig:
            continue
        # On first seed of an existing environment without explicit sender, record baseline without spamming old incidents.
        if is_initial_seed and sender is None:
            dedupe[key] = incident_sig
            continue
        if state.get("paused") or not state.get("alerts_enabled", True):
            continue
        safe_name = sanitize_label(ename, 48)
        safe_lbl = sanitize_label(elabel, 60) or DEFAULT_REDACTED_LABEL
        msg = f"[Office HQ] {etype} {safe_name} -> {estatus}: {safe_lbl}. Check Hermes Dashboard (/office-hq)."
        ok = False
        try:
            ok = bool(send_fn(msg))
        except Exception:
            ok = False
        if ok:
            dedupe[key] = incident_sig
            sent.append({"key": key, "status": estatus, "message": msg})

    if is_initial_seed:
        state["seeded"] = True
    return sent


# ---------------------------------------------------------------------------
# Snapshot Builder
# ---------------------------------------------------------------------------
def build_snapshot(
    home: Optional[Path] = None,
    *,
    now_ts: Optional[float] = None,
    persist_state: bool = True,
    dispatch_alerts: bool = True,
    alert_sender: Optional[Callable[[str], bool]] = None,
) -> dict[str, Any]:
    h = home if home is not None else get_hermes_home()
    ts = float(now_ts if now_ts is not None else time.time())
    gw = _read_json(h / "gateway_state.json")
    gateway_state = gw if isinstance(gw, dict) else {}

    with _STATE_LOCK:
        state = load_office_state(h)
        task_info = collect_tasks(h)
        personas = collect_personas(h, gateway_state, task_info, state, ts)
        security_audit = collect_security_audit(h, ts)
        _sec_updated_ts = security_audit.pop("_updated_at_ts", None)
        _sec_ttl = 900.0
        _am = security_audit["mode"]
        if _am in ("patrol_internal", "research") and _sec_updated_ts is not None and (ts - _sec_updated_ts) > _sec_ttl:
            _am = "reporting" if security_audit["flags"] else "idle"
            security_audit["mode"] = _am
        for _p in personas:
            if _p["id"] == "security-auditor":
                _p["audit_mode"] = _am
                _p["audit_floor"] = security_audit["current_floor"]
                _p["audit_target"] = security_audit["current_target"]
                if _p.get("task_status") in ("running", "in_progress"):
                    continue
                if _am in ("patrol_internal", "research"):
                    _seen = _sec_updated_ts or ts
                    _p["runtime_state"] = "working"
                    _p["label"] = security_audit["summary"] or ("Internal audit patrol" if _am == "patrol_internal" else "Researching CVEs")
                    _p["stale"] = False
                    _p["last_seen_ts"] = _seen
                    _p["last_seen"] = _iso_utc(_seen)
                elif _am == "reporting":
                    _seen = _sec_updated_ts or ts
                    _p["runtime_state"] = "waiting_user"
                    _p["label"] = security_audit["summary"] or "Security audit finding"
                    _p["needs_attention"] = True
                    _p["stale"] = False
                    _p["last_seen_ts"] = _seen
                    _p["last_seen"] = _iso_utc(_seen)
        cron_jobs = collect_cron_jobs(h, state, ts)
        watchdog_events = apply_watchdog(personas, cron_jobs, state, ts)
        alerts_sent = (
            dispatch_signal_alerts(h, personas, cron_jobs, state, sender=alert_sender)
            if dispatch_alerts
            else []
        )
        state["updated_at"] = _iso_utc(ts)
        if persist_state:
            try:
                save_office_state(h, state)
            except Exception as exc:
                _log.debug("office-hq: failed saving state: %s", exc)

    # Strip internal timestamp keys from wire format
    clean_personas = [{k: v for k, v in p.items() if k != "last_seen_ts"} for p in personas]
    clean_crons = [{k: v for k, v in j.items() if k != "last_seen_ts"} for j in cron_jobs]

    # Group personas into team floors
    floors_map: dict[str, dict[str, Any]] = {}
    for p in clean_personas:
        tname = p["team"]
        if tname not in floors_map:
            floors_map[tname] = {
                "team": tname,
                "floor": p["floor"],
                "color": p["look"]["color"],
                "personas": [],
            }
        floors_map[tname]["personas"].append(p)
    teams = list(floors_map.values())

    needs_attention: list[dict[str, Any]] = []
    for p in clean_personas:
        if p["needs_attention"]:
            needs_attention.append({
                "entity_type": "persona",
                "id": p["id"],
                "name": p["name"],
                "status": p["runtime_state"],
                "label": p["label"],
                "last_seen": p["last_seen"],
                "route": _safe_route(p["route"]),
            })
    for j in clean_crons:
        if j["needs_attention"]:
            needs_attention.append({
                "entity_type": "cron",
                "id": j["id"],
                "name": j["name"],
                "status": j["runtime_state"],
                "label": j["label"],
                "last_seen": j["last_seen"],
                "route": _safe_route(j["route"]),
            })

    for fl in security_audit.get("flags", []):
        if fl.get("severity") in ("critical", "high"):
            needs_attention.append({
                "entity_type": "security",
                "id": fl["target"],
                "name": f"{fl['target']} ({fl['severity'].upper()})",
                "status": "error",
                "label": fl["title"],
                "last_seen": fl.get("detected_at"),
                "route": "/office-hq",
            })

    interfaces = collect_interfaces(h, gateway_state, ts)
    usage = collect_usage(h, ts)
    llm_servers, model_availability = collect_model_availability(h, gateway_state, ts)
    activity_log = collect_activity_log(h, ts)
    for fl in security_audit.get("flags", []):
        _lvl = "error" if fl.get("severity") in ("critical", "high") else "warn"
        activity_log.insert(0, {
            "id": f"sec:{fl['target']}",
            "ts": fl.get("detected_at") or _iso_utc(ts),
            "category": "security",
            "level": _lvl,
            "source": "security-auditor",
            "message": sanitize_label(f"{fl['severity'].upper()} [{fl['target']}]: {fl['title']}", 72),
            "route": "/office-hq",
        })
    activity_log = activity_log[:30]
    system_status = collect_system_status(h, ts)

    public_tasks = {
        "boards": task_info["boards"],
        "total": task_info["total"],
        "counts": task_info["counts"],
        "recent": task_info["recent"],
    }

    return {
        "ok": True,
        "branding": {
            "org": "Aethelred Cybernetics",
            "product": "OFFICE // HQ",
            "version": "1.0.0",
        },
        "gateway": {
            "state": str(gateway_state.get("gateway_state") or "unknown"),
            "version": str(gateway_state.get("code_version") or "unknown"),
            "active_agents": int(gateway_state.get("active_agents") or 0),
            "served_profiles": gateway_state.get("served_profiles") or [],
            "updated_at": gateway_state.get("updated_at"),
        },
        "control": {
            "paused": bool(state.get("paused", False)),
            "alerts_enabled": bool(state.get("alerts_enabled", True)),
            "watchdog_minutes": WATCHDOG_SECONDS // 60,
        },
        "needs_attention": needs_attention,
        "personas": clean_personas,
        "teams": teams,
        "tasks": public_tasks,
        "cron_jobs": clean_crons,
        "interfaces": interfaces,
        "llm_servers": llm_servers,
        "model_availability": model_availability,
        "activity_log": activity_log,
        "system_status": system_status,
        "security_audit": security_audit,
        "usage": usage,
        "watchdog_events": watchdog_events,
        "alerts_sent_count": len(alerts_sent),
        "generated_at": _iso_utc(ts),
    }


# ---------------------------------------------------------------------------
# Strictly Read-Only Routes
# ---------------------------------------------------------------------------
@router.get("/state")
async def get_office_state():
    return await asyncio.to_thread(build_snapshot)


@router.get("/stream")
async def stream_office_state():
    async def event_gen():
        try:
            while True:
                snap = await asyncio.to_thread(build_snapshot)
                yield f"data: {json.dumps(snap)}\n\n"
                await asyncio.sleep(SSE_INTERVAL_SECONDS)
        except asyncio.CancelledError:
            return

    return StreamingResponse(
        event_gen(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache, no-transform",
            "X-Accel-Buffering": "no",
            "Connection": "keep-alive",
        },
    )
