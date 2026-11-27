# GateKeeper (revised / v4)

Local Express service for architecture analysis demos. Runs on `http://127.0.0.1:4317` by default (`GK_PORT`).

```bash
pnpm install
pnpm dev          # API + job queue
pnpm test         # vitest (queue + facts + fixtures)
pnpm test:shop-api
pnpm bench:scan bench/cal.com   # local perf bench (optional)
```

## Facts scanner (`src/facts/`)

Extracts per-file imports, routes, and externals into `FileFact` records (contract: `src/contracts/types.ts`).

| Command | Purpose |
|---------|---------|
| `pnpm test` | Includes `test/facts/*` (shop-api parity + resolver unit tests) |
| `pnpm bench:scan <repo>` | Prints scan `stats` JSON (phase timings + unresolved %) |
| `POST /scan` | HTTP scan (`body.repoRoot`, optional `files`) |

### Latency & accuracy (2026-11-27)

**Target:** `bench/cal.com` (~4.5k source files).

| | Before | After |
|--|--------|-------|
| Wall time | ~68 s | **~18.6 s** |
| `unresolvedPct` | 0.229% | **0.055%** |
| `workersUsed` | — | 11 (chunks of ~200 files) |

Phase breakdown (ms): discover **3.9k**, workspace **1.6k**, parse **9.1k**, resolve **3.8k**, validate **&lt;10** (bench samples; tests use `validateAll: true`).

Full numbers: [`results/scan-performance-report.md`](results/scan-performance-report.md), [`results/benchmark-calcom-before.json`](results/benchmark-calcom-before.json), [`results/benchmark-calcom-after.json`](results/benchmark-calcom-after.json).

**Shop-api:** 23/23 tests pass; oracle file list, edges, routes, and externals unchanged (`unresolvedPct: 0` on the fixture).

## Shop API fixture (first analysis target)

**Path:** `fixtures/shop-api/`

Plain CommonJS Express demo (~29 tracked paths): auth, payments, orders, chat, notify. It is **source-only** (no `pnpm install` inside the fixture). Six architecture smells are planted with `// GK-PLANTED: Pn` comments.

| ID | Rule | Location |
|----|------|----------|
| P1 | forbidden-dep | `src/modules/orders/order.controller.js:4` → `payment.model.js` |
| P2 | cycle | `order.service.js:3` ↔ `payment.service.js:4` |
| P3 | cross-internal | `chat.service.js:3` → `auth/user.model.js` |
| P4 | forbidden-dep | `shared/errors.js:3` → `payment.service.js` |
| P5 | oversized | `payment.service.js` (747 lines) |
| P6 | n-plus-one | `order.service.js:82` |

**Oracle:** `fixtures/shop-api/expected.json` — file list, `internalEdges`, `routes`, `externals`, `subsystems`, and `planted` entries. Regenerate with:

```bash
node fixtures/shop-api/make-expected.cjs
```

### Testing against shop-api

Automated checks live in `test/fixtures/shop-api-oracle.test.ts`:

1. Run `make-expected.cjs` and assert output matches committed `expected.json`.
2. Assert 29 files, 7 planted records, `payment.service.js` ≥ 400 lines, routes/edges present.
3. Assert each `planted.line` still contains the matching `GK-PLANTED` comment.

```bash
pnpm test:shop-api
```

This is the **first** regression gate for GateKeeper: future extractors/checkers should stay consistent with this oracle before running on larger targets (e.g. `bench/cal.com`).

### Latest shop-api test run

**Date:** 2026-11-27

```
pnpm test:shop-api
# Test Files  1 passed (1)  |  Tests  3 passed (3)
```

| Test | What it checks |
|------|----------------|
| regenerates expected.json | `make-expected.cjs` output matches committed oracle |
| meets fixture shape checks | 29 files, 7 planted, payment.service ≥ 400 lines |
| GK-PLANTED markers | Oracle line numbers match source comments |

Full suite (`pnpm test`): **23 passed** (11 queue + 9 facts + 3 shop-api oracle).

Re-run after any change under `fixtures/shop-api/` or `make-expected.cjs`.

## Job queue (GateKeeper runtime)

Implemented under `src/queue/` — see `test/queue/queue.test.ts`. HTTP: `GET /queue`, `POST /queue/demo`, `GET /events` (SSE).

## Bench target (optional, local)

`bench/cal.com` — shallow clone, gitignored. Pin: `bench/calcom.commit`.