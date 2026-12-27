# Contributing to Bot Hub for Orca

Thank you for your interest in contributing. Issues and pull requests are welcome in **English or Simplified Chinese**.

## Prerequisites

- **Node.js `>= 22.0.0`** (uses built-in `node:test`, `Intl.Segmenter`, `AbortSignal.any`, etc.)
- **Orca Desktop & CLI** (declares compatibility with `>= 1.4.291`; `1.4.321+` required to test side-chat closing). On Linux, use `orca-ide` or `~/.orca/cli/bin/orca` instead of bare `orca`; on Windows, use native `orca.exe`.
- **Zero runtime or dev dependencies** — no `npm install` or build step is required.
- Optional for layout tests & demo screenshots: local Chrome/Chromium (override path with `CHROME`) and `cwebp`.

## Architecture Overview

Data flows from the Orca CLI through the worker into the HTML panel:

```text
src/collect.mjs  ──▶  src/model.mjs  ──▶  src/worker.mjs  ◀──▶  panel/index.html
  (CLI & avatars)       (state model)       (host bridge)          (3-view UI)
```

| Path | Responsibility |
| --- | --- |
| `src/collect.mjs` | Cross-platform Orca CLI discovery, per-host polling (4 concurrent bot queries with wave deadlines & rotation, `nextCursor` pagination) |
| `src/avatars.mjs` | Local and opt-in SSH portraits, thumbnail queue, in-memory cache and per-sheet replies |
| `src/mascots.mjs` | Static bitmap and outfit lookup in the local Orca installation |
| `src/model.mjs` | Assembles bot chats, open items (`planned`/`working`/`waiting`/`needs_you`), worktrees, and workers into normalized rows; bucket state machine, triage wake-up logic, `closeBlocked`/`cleanupBlocked`, and notification gating |
| `src/worker.mjs` | Orca `trusted-worker` lifecycle, fail-closed settings gating, events/commands/status bar integration, `filters.v1` persistence, chunked snapshot delivery, action dispatch (`open`, `retry`, triage, `filters.set`) |
| `src/storage.mjs` | Atomic `inbox.v2` persistence with deflate compression and 7-day orphan pruning, plus `filters.v1` normalization |
| `src/close.mjs` | `1.4.321+` version checks on both local and target hosts, roster & activity re-verification, batch `bot chats close`, and refusal reason mapping |
| `src/i18n.mjs` | Side-by-side `en` and `zh-CN` message catalog and locale resolution |
| `panel/index.html` | Self-contained HTML/CSS/JS panel for Inbox, Sessions, and Courtyard with filter-linked 6-tile header counts, keyed DOM reconciliation, and keyboard/a11y handling |
| `tests/*.test.mjs` | Offline unit & regression suites (`audit`, `avatars`, `close`, `collect`, `hub`, `i18n`, `panel`, `portability`) |
| `tests/layout.mjs` | Headless Chrome layout regression matrix across 2 languages × 2 themes × 10 widths (40 cases) |
| `tests/fixtures/demo.mjs` | Frozen synthetic roster and geometric canvas portraits used by `scripts/demo.mjs` |
| `scripts/demo.mjs` | Generates both English (`docs/cover.webp`, `docs/screenshots/*.webp`) and Simplified Chinese (`docs/zh-CN/cover.webp`, `docs/zh-CN/screenshots/*.webp`) synthetic demo assets in an isolated headless Chrome profile (`--locale en\|zh-CN\|all`, default `all`) |
| `scripts/smoke-local.mjs` | Manual diagnostic against the local Orca CLI: prints local anonymous counts by default (note: local `orca bot list` still queries paired rosters by default); `--remote` polls paired hosts; `--names` prints host and bot names |

## Verification Commands

Run the checks relevant to your change before opening a PR (replace `orca` with `orca-ide` on Linux or `orca.exe` on Windows):

```sh
# 1. Offline unit and regression suite (required for all PRs)
npm test

# 2. Bilingual × Light/Dark × 10-width headless Chrome layout suite (required for UI/i18n changes)
npm run test:layout

# 3. Orca manifest & plugin checks (when Orca CLI is installed)
orca plugin validate .
orca plugin check .
orca plugin test .

# 4. Regenerate synthetic demo covers & screenshots for both EN and zh-CN (only if UI visuals changed; pass `-- --locale en` or `-- --locale zh-CN` for one language)
npm run demo

# 5. Manual local diagnostic (never run in CI; never post `--names` output publicly)
npm run smoke
```

## Contribution Guidelines

1. **Keep `en` and `zh-CN` in sync**
   - Every user-facing string belongs in `src/i18n.mjs` with both English and Simplified Chinese entries.
   - Run `npm test` (including `tests/i18n.test.mjs`) and `npm run test:layout` to verify neither language overflows or clips on narrow panels (`280 px`–`960 px`).
2. **Zero real data or private artifacts**
   - Never commit real chat transcripts, personal paths, email addresses, machine hostnames, tokens, or unredacted screenshots.
   - All tests and demo screenshots must use purely synthetic data (see `tests/fixtures/demo.mjs`).
   - Keep local preview captures inside `.orca/` (gitignored) or outside the repository.
3. **Keep runtime dependencies at zero**
   - Avoid adding npm packages, bundlers, external CDN assets, or binary executables unless discussed in an issue first.
4. **Document permission or behavior changes**
   - Any change to CLI commands, capabilities, settings, network/SSH behavior, or keyboard interactions must update both [README.md](README.md) and [README.zh-CN.md](README.zh-CN.md) (and [SECURITY.md](SECURITY.md) when trust boundaries change).
5. **Visual assets**
   - Any new or updated image/icon must have clear redistribution rights compatible with MIT and be recorded in [docs/ASSETS.md](docs/ASSETS.md).

## Pull Requests

- Use clear, scoped commit messages (for example, `fix: ...`, `feat: ...`, `docs: ...`, `test: ...`).
- Keep diffs free of trailing whitespace (`git diff --check`).
- Fill out the checklist in [.github/PULL_REQUEST_TEMPLATE.md](.github/PULL_REQUEST_TEMPLATE.md), noting which checks ran and how behavior was verified.
