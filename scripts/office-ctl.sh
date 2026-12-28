#!/usr/bin/env bash
set -euo pipefail

CMD="${1:-status}"
if [[ "$CMD" != "pause" && "$CMD" != "resume" && "$CMD" != "status" ]]; then
  echo "Usage: $0 {pause|resume|status}" >&2
  exit 2
fi

RUNTIME="${CONTAINER_RUNTIME:-podman}"
CONTAINER="${HERMES_DASHBOARD_CONTAINER:-hermes-dashboard}"
"$RUNTIME" exec -i "$CONTAINER" python3 - "$CMD" <<'PY'
import datetime as dt
import json
import os
import sys
import tempfile
from pathlib import Path

cmd = sys.argv[1]
path = Path(os.environ.get("HERMES_HOME", "/opt/data")) / "state" / "office_state.json"

state = {
    "paused": False,
    "alerts_enabled": True,
    "personas": {},
    "cron_jobs": {},
    "alert_dedupe": {},
    "seeded": False,
    "updated_at": None,
}
if path.is_file():
    try:
        raw = json.loads(path.read_text(encoding="utf-8", errors="replace"))
        if isinstance(raw, dict):
            state.update(raw)
    except Exception:
        pass

if cmd == "pause":
    state["paused"] = True
elif cmd == "resume":
    state["paused"] = False

if cmd in ("pause", "resume"):
    state["updated_at"] = dt.datetime.now(dt.timezone.utc).isoformat()
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(prefix=".office_state_", suffix=".tmp", dir=str(path.parent))
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            fh.write(json.dumps(state, indent=2, sort_keys=True) + "\n")
            fh.flush()
            os.fsync(fh.fileno())
        os.chmod(tmp_name, 0o600)
        try:
            import pwd, grp
            os.chown(tmp_name, pwd.getpwnam("hermes").pw_uid, grp.getgrnam("hermes").gr_gid)
        except Exception:
            pass
        os.replace(tmp_name, path)
    finally:
        if os.path.exists(tmp_name):
            try:
                os.unlink(tmp_name)
            except OSError:
                pass

status = "paused" if state.get("paused") else "active"
print(f"office-hq: {status} (alerts_enabled={bool(state.get('alerts_enabled', True))}, updated_at={state.get('updated_at')})")
PY
