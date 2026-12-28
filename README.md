# Hermes Shadow HQ (`office-hq`)

[![License: MIT](https://img.shields.io/badge/License-MIT-00f0ff.svg)](LICENSE)
[![Changelog](https://img.shields.io/badge/Changelog-v1.0.0-ff5fd2.svg)](CHANGELOG.md)
[![Mode: Read-Only](https://img.shields.io/badge/Telemetry-Read--Only-5af7b0.svg)](#security--privacy-architecture)

A strictly read-only, Shadowrun-inspired **2D Isometric Office HQ** plugin for the [Hermes Agent](https://github.com/NousResearch/hermes-agent) Web Dashboard.

Visualize your AI agent personas, Kanban task queues, CRON schedules, gateway interfaces, FreeLLMAPI model/provider health, live activity logs, and optional security audit flags across two isometric floors:

- **L1 // Office HQ:** Persona runners walking between the **Safehouse Lounge**, **Task Queue Pile**, **Desks**, **Escalation Checkpoint**, and **Done Archive**; **Grid Links** server racks; **CRON Bay** pods; and blinking red **Security Alarm Flags**.
- **B1 // Server Vault:** Double-height **LLM Mainframe** towers with live availability (`working`, `healthy`, `rate_limited`, `quota_exhausted`, `degraded`, `broken`, `disabled`), central fiber riser uplink, towering **LOG SERVER** screen, patrolling maintenance drone, and direct FreeLLMAPI (`:3001`) deep links.

---

## Features

- **Dynamic Persona & Team Floors:** Auto-discovers Hermes profiles and maps them to floors (`OPS-01`, `DECK-02`, `SEC-03`, `LAB-04`). Customize any persona's label by setting `display_name:` in its `profile.yaml`.
- **Live Kanban Task Sync:** Reads Hermes Kanban SQLite databases (`?mode=ro` + `PRAGMA query_only = ON`). Recognizes both `running` and `in_progress` states plus live `task_runs` executor profiles.
- **CRON Scheduler Visualization:** Unified lifecycle view (`scheduled`, `working`, `done`, `error`, `paused`) with escalation drone animation on failures.
- **Grid Links Probes:** Cached non-blocking status probes for `api_server`, `signal`, `github`, `freellmapi`, and `cron_ticker`.
- **FreeLLMAPI Model Availability (Optional):** Reads FreeLLMAPI's SQLite DB strictly read-only (`FREELMAPI_DB_PATH`, default `/opt/freellmapi-data/freeapi.db`) to visualize key health, rate limits, cooldowns, and exhausted quotas.
- **Live Activity & Event Log:** Unified feed across `security`, `cron`, `kanban`, `auth`, and `error` logs with category filters and jump-to-log from B1's `LOG SERVER`.
- **Security Auditor Telemetry (Optional):** Includes `scripts/security-audit-state.py` to drive auditor patrol/research/reporting states and blinking red internal flags with automatic 15-minute staleness expiry.
- **Preview Demo Mode:** Built-in client-side choreography toggle (never touches backend state).
- **Synthwave Theme:** Matching dark dashboard theme in `themes/synthwave.yaml`.

---

## Security & Privacy Architecture

Shadow HQ is designed to be safe on a shared or Tailscale-exposed Hermes Dashboard:

- **Strictly Read-Only HTTP API:** Exposes only `GET /api/plugins/office-hq/state` and SSE `GET /api/plugins/office-hq/stream` (no mutating endpoints).
- **No `innerHTML` / `dangerouslySetInnerHTML`:** All UI elements are built with `React.createElement` plain text nodes or canvas `fillText`.
- **Strict Route Allow-Lists:** Internal navigation is validated against `ALLOWED_ROUTE_RE`; external FreeLLMAPI links are bound to `window.location.hostname:3001` and validated against `ALLOWED_FREELLM_PATH_RE` with `noopener noreferrer`.
- **Sanitization Firewall:** Strips control characters and redacts emails, URLs, shell substitutions, long tokens, IP addresses, and phone numbers from displayed task titles, log lines, and alerts.
- **Secret Isolation:** SQLite databases are opened strictly read-only (`?mode=ro`); secret columns (`encrypted_key`, `password_hash`, `token_hash`, etc.) are never queried. Runtime state files (`office_state.json`, `security_audit_state.json`) are written atomically with mode `0600`.

---

## Installation

### 1. Copy or Mount the Plugin

**Option A — Copy into Hermes home:**
```bash
mkdir -p ~/.hermes/plugins/office-hq ~/.hermes/dashboard-themes ~/.hermes/scripts
cp -r __init__.py plugin.yaml dashboard tests ~/.hermes/plugins/office-hq/
cp themes/synthwave.yaml ~/.hermes/dashboard-themes/synthwave.yaml
cp scripts/security-audit-state.py ~/.hermes/scripts/security-audit-state.py
chmod 755 ~/.hermes/scripts/security-audit-state.py
```

**Option B — Mount read-only in Podman / Docker (recommended):**
```bash
-v /path/to/hermes-shadow-hq:/opt/data/plugins/office-hq:ro
```
*(Optional env var for FreeLLMAPI B1 vault metrics: `-e FREELMAPI_DB_PATH=/opt/freellmapi-data/freeapi.db`.)*

### 2. Enable in `~/.hermes/config.yaml`

```yaml
plugins:
  enabled:
    - office-hq

dashboard:
  theme: synthwave
```

### 3. Custom Persona Display Names (Optional)

Add `display_name` to any profile's `~/.hermes/profiles/<profile>/profile.yaml`:
```yaml
display_name: Sentinel
```
Defaults: `Orchestrator` (`default`), `Security Auditor` (`security-auditor`), `Journaler` (`journaler`).

### 4. Restart the Dashboard

Restart `hermes-dashboard` (or your Hermes Web UI service) and open `/office-hq`.

---

## CLI Helpers

### Pause / Resume Alerts (`scripts/office-ctl.sh`)
```bash
./scripts/office-ctl.sh status
./scripts/office-ctl.sh pause
./scripts/office-ctl.sh resume
```
Supports `CONTAINER_RUNTIME` (default `podman`) and `HERMES_DASHBOARD_CONTAINER` (default `hermes-dashboard`).

### Security Auditor Telemetry (`scripts/security-audit-state.py`)
```bash
python3 scripts/security-audit-state.py set-mode patrol_internal --floor B1 --target log-server --summary "Daily audit"
python3 scripts/security-audit-state.py flag --target iface:freellmapi --floor L1 --severity high --title "Outdated image tag"
python3 scripts/security-audit-state.py notify-brief --dry-run --message "Daily audit summary"
python3 scripts/security-audit-state.py clear-all
python3 scripts/security-audit-state.py set-mode idle
```

---

## Tests

```bash
python3 tests/test_office_hq.py
node --check dashboard/dist/index.js
bash -n scripts/office-ctl.sh
```

The test suite runs 8 isolated unit tests covering the sanitization firewall, Kanban `running`/`task_runs` sync, CRON lifecycle, 45-minute watchdog & Signal alert deduplication, multi-persona state updates, B1 LLM servers & activity log redaction, FreeLLMAPI availability classification, and security-auditor flags/auto-expiry/display-name overrides.

---

## Changelog

See [CHANGELOG.md](CHANGELOG.md) for the full release history (`v1.0.0`).

## License

[MIT](LICENSE)
