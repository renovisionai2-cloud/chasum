# GVM-TZ01 task-owned browser fixture

Run only with authorization for private disposable database tests. No hosted credentials or configuration. This is not a production server or a general Supabase emulator.

Prerequisites: existing dependencies/browsers and PostgreSQL 17 at `/opt/homebrew/opt/postgresql@17/bin`. No install step. From this worktree, use a new, nonexistent evidence subdirectory:

```sh
env -i PATH=/opt/homebrew/bin:/usr/bin:/bin HOME="$HOME" TMPDIR=/private/tmp TZ=UTC PLAYWRIGHT_BROWSERS_PATH="$HOME"/Library/Caches/ms-playwright node tests/browser/gvm-tz01/run.mjs /absolute/new/evidence/directory after
```

Default `after` executes 16 primary and six supplementary cases, requires all 22, and records zero skips. Optional `first` / `extras` are explicitly partial diagnostic inventories, not full acceptance. `before` captures divergence without asserting the corrected labels.

`runtime.mjs` creates a fresh private Unix-socket-only PostgreSQL cluster and verifies its identity before fixture DDL. Real actions/writers issue reads and writes through a synthetic PostgREST-shaped adapter into owned timestamptz storage. Auth/catalog and slot-RPC boundaries are synthetic. The action's `start_time` path is exercised; the legacy date/time fallback is not. Notification context and templates are real; delivery is capture-only. Next cache/router are fixture adapters. See the task review for parity limits.

External browser routes and Node fetch/HTTP/socket destinations are denied; environment names carrying hosted credentials/configuration are rejected. This is a fixture transport guard, not an OS-wide network sandbox. All subprocesses are explicit local PostgreSQL tools. No source SQL/migration is executed.

Assertions include effective browser zone/offset, fixed required UTC instants, raw slot/hidden payload/writer/database/read-back identity, duration, insert/update cardinality, original-time preservation, calendar/drawer and customer/staff notices, opposite-zone reopen, zone precedence/fallback and responsive label/action visibility. Each completed fixture truncates only its owned tables. Finalization closes contexts, browser, server and database; cleanup failures fail the run. Failed runs retain partial evidence and may retain synthetic rows in a stopped cluster. Retained data directories are not existing services.

Do not claim Supabase schema/RLS/RPC/Auth, Next production build, queue/provider delivery, hosted or physical-device acceptance. Review `summary.json`, `results.json`, `extras.json`, `fixture-cleanup.json`, `database-cleanup.json`, `cleanup.json`, raw logs and screenshots together. Prior partial failures remain in separate evidence directories.
