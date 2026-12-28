# Changelog

All notable changes to **Hermes Shadow HQ** (`office-hq`) will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.0.0] - 2026-12-28

### Added
- **L1 // Office HQ (2D Isometric Floor):** Shadowrun-inspired cutaway canvas featuring the Safehouse Lounge, Task Queue Pile, worker desks, Escalation Checkpoint, Done Archive, Grid Links server racks, CRON Bay pods, animated runner/drone pathing, and a client-side **Preview Demo** mode.
- **B1 // Server Vault (Sub-Level Floor):** Double-height LLM mainframe towers with live availability visuals (`working`, `healthy`, `rate_limited`, `quota_exhausted`, `degraded`, `broken`, `disabled`), central fiber riser uplink, towering clickable **LOG SERVER** with live scrolling feed and jump-to-log / double-click navigation, **SYS / UPDATES** console, patrolling maintenance drone, and direct FreeLLMAPI (`:3001`) deep links.
- **Live Activity & Event Log:** Unified telemetry feed across `security`, `cron`, `kanban`, `auth`, and `error` categories with filter pills and system status chips.
- **Kanban & CRON Telemetry:** Read-only SQLite sync supporting `running` / `in_progress` states, live `task_runs` executor profile matching, status-priority precedence, unified CRON lifecycle tracking, 45-minute stalled-task watchdog, and deduplicated Signal alert hooks.
- **Security Auditor Telemetry (`scripts/security-audit-state.py`):** Atomic `0600` state helper supporting `patrol_internal`, `research`, `reporting`, and `idle` modes, blinking red L1/B1 alarm flags, 15-minute staleness auto-expiry, and sanitized `notify-brief` with `--dry-run`.
- **Customization & Theme:** Matching `themes/synthwave.yaml` Hermes Dashboard dark theme, `display_name:` override in `profile.yaml`, configurable `FREELMAPI_DB_PATH` environment variable, and `scripts/office-ctl.sh` (`CONTAINER_RUNTIME` / `HERMES_DASHBOARD_CONTAINER` support).
- **Documentation & Tests:** `README.md`, MIT `LICENSE`, and 8 standalone unit tests in `tests/test_office_hq.py`.

### Security
- Strictly read-only HTTP API (`GET /api/plugins/office-hq/state` and SSE `GET /api/plugins/office-hq/stream`); zero mutating endpoints.
- Zero `innerHTML` / `dangerouslySetInnerHTML` usage; plain React text nodes and canvas `fillText` only.
- Strict navigation allow-lists (`ALLOWED_ROUTE_RE` for internal routes; `ALLOWED_FREELLM_PATH_RE` host-bound to `window.location.hostname:3001` with `noopener noreferrer`).
- Sanitization firewall stripping control characters and redacting emails, URLs, shell substitutions, long tokens, IP addresses, and phone numbers (including partially masked formats).
- All SQLite databases opened read-only (`?mode=ro` + `PRAGMA query_only = ON`) without querying secret columns; runtime state files written atomically with mode `0600`.
