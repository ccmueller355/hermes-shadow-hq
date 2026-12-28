#!/usr/bin/env python3
"""Atomic Office HQ telemetry & security flag helper for security-auditor.

Writes /opt/data/state/security_audit_state.json atomically with mode 0600.
Never prints or logs API keys, tokens, passwords, or phone numbers.
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import re
import sys
import tempfile
import time
import urllib.request
from pathlib import Path

VALID_MODES = ("idle", "patrol_internal", "research", "reporting")
VALID_FLOORS = ("L1", "B1")
VALID_SEVERITIES = ("critical", "high", "medium", "low")

_CTRL_RE = re.compile(r"[\x00-\x1f\x7f]")
_CTRL_KEEP_NL_RE = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")
_EMAIL_RE = re.compile(r"\b[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}\b")
_URL_RE = re.compile(r"(?:https?://\S+|www\.\S+)", re.IGNORECASE)
_SHELL_SUB_RE = re.compile(r"(\$\([^)]*\)|`[^`]*`)")
_LONG_TOKEN_RE = re.compile(r"\b[A-Za-z0-9]{16,}\b")
_DIGIT_SEQ_RE = re.compile(r"(?<!\d)(?:\d[\s\-]?){4,}(?!\d)")
_WS_RE = re.compile(r"\s+")

_SECRET_KV_RE = re.compile(
    r"(?i)(Bearer\s+[A-Za-z0-9._\-+/=]+|sk-[A-Za-z0-9_\-]{8,}|gh[pousr]_[A-Za-z0-9]{12,}|AIza[0-9A-Za-z\-_]{16,}|(?:api[_-]?key|token|password|secret)\s*[=:]\s*[^\s,;]+)"
)
_PHONE_RE = re.compile(r"(?<!\w)\+[\d*][\d\s\-*]{6,}\d(?!\w)")
_LONG_HEX_TOK_RE = re.compile(r"\b(?=[A-Za-z0-9_\-]{24,}\b)(?=.*[0-9])(?=.*[A-Za-z])[A-Za-z0-9_\-]+\b")


def _home() -> Path:
    raw = Path(os.environ.get("HERMES_HOME", "/opt/data"))
    # When invoked from a profile dir (<root>/profiles/<name>), resolve to the shared <root>.
    if raw.parent.name == "profiles" and (raw.parent.parent / "config.yaml").is_file():
        return raw.parent.parent
    return raw


def _state_path(home: Path) -> Path:
    return home / "state" / "security_audit_state.json"


def _sanitize(raw: str | None, max_len: int = 60) -> str:
    if raw is None:
        return ""
    s = _WS_RE.sub(" ", _CTRL_RE.sub(" ", str(raw))).strip()
    if not s:
        return ""
    if (
        _EMAIL_RE.search(s)
        or _URL_RE.search(s)
        or _SHELL_SUB_RE.search(s)
        or _LONG_TOKEN_RE.search(s)
        or _DIGIT_SEQ_RE.search(s)
    ):
        return "security audit finding"
    return (s[: max_len - 1].rstrip() + "…") if len(s) > max_len else s


def _sanitize_brief(raw: str | None, max_len: int = 1200) -> str:
    """Sanitize multi-line Signal brief while preserving risk scores, matrix labels, and Kanban IDs."""
    if raw is None:
        return ""
    cleaned_lines: list[str] = []
    for line in _CTRL_KEEP_NL_RE.sub(" ", str(raw)).splitlines():
        ln = re.sub(r"[ \t]+", " ", line).strip()
        if not ln:
            cleaned_lines.append("")
            continue
        ln = _SECRET_KV_RE.sub("[REDACTED]", ln)
        ln = _EMAIL_RE.sub("[EMAIL]", ln)
        ln = _PHONE_RE.sub("[PHONE]", ln)
        ln = _LONG_HEX_TOK_RE.sub("[TOKEN]", ln)
        ln = _SHELL_SUB_RE.sub("[CMD]", ln)
        cleaned_lines.append(ln)
    text = "\n".join(cleaned_lines).strip()
    if len(text) > max_len:
        text = text[: max_len - 1].rstrip() + "…"
    return text


def _default_state() -> dict:
    return {
        "mode": "idle",
        "current_floor": "L1",
        "current_target": None,
        "summary": "",
        "last_audit_at": None,
        "flags": [],
        "updated_at": None,
    }


def _load(home: Path) -> dict:
    p = _state_path(home)
    st = _default_state()
    if p.is_file():
        try:
            raw = json.loads(p.read_text(encoding="utf-8", errors="replace"))
            if isinstance(raw, dict):
                st.update(raw)
        except Exception:
            pass
    if not isinstance(st.get("flags"), list):
        st["flags"] = []
    return st


def _save(home: Path, st: dict) -> Path:
    p = _state_path(home)
    p.parent.mkdir(parents=True, exist_ok=True)
    st["updated_at"] = dt.datetime.now(dt.timezone.utc).isoformat()
    fd, tmp_name = tempfile.mkstemp(prefix=".sec_audit_", suffix=".tmp", dir=str(p.parent))
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            fh.write(json.dumps(st, indent=2, sort_keys=True) + "\n")
            fh.flush()
            os.fsync(fh.fileno())
        os.chmod(tmp_name, 0o600)
        os.replace(tmp_name, p)
    finally:
        if os.path.exists(tmp_name):
            try:
                os.unlink(tmp_name)
            except OSError:
                pass
    return p


def _read_signal_env(home: Path) -> dict[str, str]:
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
            if k in ("SIGNAL_HTTP_URL", "SIGNAL_ACCOUNT", "SIGNAL_HOME_CHANNEL", "SIGNAL_ALLOWED_USERS"):
                out[k] = v.strip().strip('"').strip("'")
    except Exception:
        return {}
    return out


def _send_signal_message(home: Path, message: str) -> bool:
    env = _read_signal_env(home)
    url = (env.get("SIGNAL_HTTP_URL") or "").rstrip("/")
    account = env.get("SIGNAL_ACCOUNT") or ""
    recip = env.get("SIGNAL_HOME_CHANNEL") or ""
    if not recip:
        allowed = [u.strip() for u in (env.get("SIGNAL_ALLOWED_USERS") or "").split(",") if u.strip()]
        recip = allowed[0] if allowed else ""
    if not url or not account or not recip:
        return False
    payload = {
        "jsonrpc": "2.0",
        "method": "send",
        "params": {"account": account, "recipient": [recip], "message": message},
        "id": int(time.time()),
    }
    req = urllib.request.Request(
        f"{url}/api/v1/rpc",
        data=json.dumps(payload).encode("utf-8"),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=5.0) as resp:
            return 200 <= resp.status < 300
    except Exception:
        return False


def _notify_signal(home: Path, severity: str, target: str, title: str) -> bool:
    msg = (
        f"[Security Auditor] {severity.upper()} flag on {target}: "
        f"{_sanitize(title, 60)}. Check Office HQ (/office-hq)."
    )
    return _send_signal_message(home, msg)


def main() -> int:
    parser = argparse.ArgumentParser(description="Update security audit telemetry for Office HQ")
    sub = parser.add_subparsers(dest="cmd", required=True)

    p_mode = sub.add_parser("set-mode")
    p_mode.add_argument("mode", choices=VALID_MODES)
    p_mode.add_argument("--floor", choices=VALID_FLOORS, default="L1")
    p_mode.add_argument("--target", default=None)
    p_mode.add_argument("--summary", default="")

    p_flag = sub.add_parser("flag")
    p_flag.add_argument("--target", required=True)
    p_flag.add_argument("--floor", choices=VALID_FLOORS, default="L1")
    p_flag.add_argument("--severity", choices=VALID_SEVERITIES, required=True)
    p_flag.add_argument("--title", required=True)
    p_flag.add_argument("--detail", default="")
    p_flag.add_argument("--notify-signal", action="store_true")

    p_brief = sub.add_parser("notify-brief")
    p_brief.add_argument("--message", default=None, help="Digest text (reads stdin if omitted)")
    p_brief.add_argument("--dry-run", action="store_true", help="Sanitize and preview without sending")

    p_cf = sub.add_parser("clear-flag")
    p_cf.add_argument("--target", required=True)

    sub.add_parser("clear-all")
    sub.add_parser("show")

    args = parser.parse_args()
    home = _home()
    st = _load(home)
    now_iso = dt.datetime.now(dt.timezone.utc).isoformat()

    if args.cmd == "set-mode":
        st["mode"] = args.mode
        st["current_floor"] = args.floor
        st["current_target"] = _sanitize(args.target, 48) if args.target else None
        st["summary"] = _sanitize(args.summary, 60)
        if args.mode in ("patrol_internal", "research", "reporting"):
            st["last_audit_at"] = now_iso
        _save(home, st)
        print(f"security-audit: mode={st['mode']} floor={st['current_floor']} target={st['current_target']}")
        return 0

    if args.cmd == "flag":
        target = str(args.target).strip()[:48]
        title = _sanitize(args.title, 60) or "Security finding"
        detail = _sanitize(args.detail, 72)
        flags = [f for f in st["flags"] if isinstance(f, dict) and f.get("target") != target]
        flags.append({
            "target": target,
            "floor": args.floor,
            "severity": args.severity,
            "title": title,
            "detail": detail,
            "detected_at": now_iso,
        })
        st["flags"] = flags
        st["last_audit_at"] = now_iso
        if args.severity in ("critical", "high"):
            st["mode"] = "reporting"
            st["current_floor"] = args.floor
            st["current_target"] = target
            st["summary"] = _sanitize(f"{args.severity.upper()}: {title}", 60)
        _save(home, st)
        sent = False
        if args.notify_signal:
            sent = _notify_signal(home, args.severity, target, title)
        print(f"security-audit: flagged {target} ({args.severity}) signal_sent={sent}")
        return 0

    if args.cmd == "notify-brief":
        raw_msg = args.message if args.message is not None else sys.stdin.read()
        safe_body = _sanitize_brief(raw_msg, max_len=1150)
        if not safe_body:
            print("security-audit: brief signal_sent=False (empty message)")
            return 0
        prefix = "[Security Auditor / Audit Brief]\n"
        full_msg = prefix + safe_body if not safe_body.startswith("[Security Auditor") else safe_body
        if len(full_msg) > 1200:
            full_msg = full_msg[:1199].rstrip() + "…"
        if args.dry_run:
            print(f"security-audit: brief dry_run=True len={len(full_msg)} signal_sent=False")
            print(full_msg)
            return 0
        sent = _send_signal_message(home, full_msg)
        print(f"security-audit: brief signal_sent={sent}")
        return 0

    if args.cmd == "clear-flag":
        target = str(args.target).strip()[:48]
        before = len(st["flags"])
        st["flags"] = [f for f in st["flags"] if isinstance(f, dict) and f.get("target") != target]
        _save(home, st)
        print(f"security-audit: cleared {before - len(st['flags'])} flag(s) for {target}")
        return 0

    if args.cmd == "clear-all":
        st["flags"] = []
        if st.get("mode") == "reporting":
            st["mode"] = "idle"
            st["current_target"] = None
            st["summary"] = ""
        _save(home, st)
        print("security-audit: cleared all flags")
        return 0

    print(json.dumps(st, indent=2, sort_keys=True))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
