# GateKeeper (revised / v4)

Local Express service for architecture analysis demos. Runs on `http://127.0.0.1:4317` by default (`GK_PORT`).

```bash
pnpm install
cp .env.example .env   # then set GROQ_API_KEY
pnpm dev          # API + job queue
pnpm test         # vitest (queue + llm + facts + bootstrap + fixtures)
pnpm test:shop-api
pnpm bench:scan bench/cal.com   # local perf bench (optional)
```

If `pnpm` is not on your PATH, use `npx -y pnpm@10.30.3 <command>`. If port 4317 is taken, set `GK_PORT`. Check `GET /health` against the port you expect: the "listening" line alone does not prove this server owns it.

## LLM gateway (`src/llm/`)

`LlmGateway.ask` sends JSON-only requests through the job queue and validates the reply with a Zod schema, with one repair attempt.

| Variable | Default |
|----------|---------|
| `GROQ_API_KEY` | none (LLM calls are disabled without it) |
| `GK_LLM_URL` | `https://api.groq.com/openai/v1` |
| `GK_LLM_MODEL_SMALL` | `openai/gpt-oss-20b` |
| `GK_LLM_MODEL_DEEP` | `openai/gpt-oss-120b` |

- **Cache:** answers are stored by input hash in `.gatekeeper/cache/llm/`, so an identical request costs nothing.
- **Log:** `.gatekeeper/llm-calls.jsonl` has one line per provider call and per cache hit. The `outcome` is `ok`, `cached`, `retry`, `fatal` or `schema`. Prompts and the API key are not logged.
- **Rate limits:** the queue's tier buckets are synced from the provider's rate-limit headers.
- **Restarts:** prompts are held in memory only. Unfinished `llm` jobs are dropped as `orphaned after restart`; call again.
- **Check:** `POST /llm/ping` with `{"tier":"small"}` or `{"tier":"deep"}`.

## Architecture bootstrap (`src/bootstrap/`)

Turns a repository into a map of at most 15 subsystems.

1. **Facts:** scan the repository.
2. **Cards:** the small model writes a purpose and role for each file, 10 files per request. A card is reused while the file's hash is unchanged.
3. **Candidates:** files are grouped without a model. Priority: feature folder, then `app.use` route mount, then shared basename, then cross-cutting folder. Root files and entry points (`app`, `server`, `main`, `index`) go to `shared`. Other leftovers are grouped by their top two folders. Groups over 400 files are split by folder.
4. **Naming and merging:** the deep model names each candidate, then merges the candidates into subsystems. Every file ends up in exactly one.

| Endpoint | Purpose |
|----------|---------|
| `POST /bootstrap/plan` `{ "repoRoot": "..." }` | Start a run in the background (409 if one is running) |
| `GET /bootstrap/status` | Phase, progress and stats |
| `GET /bootstrap/subsystems` | Content of `subsystems.json` (`?repoRoot=` reads an earlier result) |

A bootstrap run sends file paths, import/route/export names and the first 60 lines (up to 1,500 characters) of each file to the LLM provider. Do not run it on code you may not share with that provider.

`allowedDeps` records the dependencies the code has **now**, including mistakes such as the planted cycle in shop-api. It is not an approved rule set: every subsystem starts with `confirmed: false`.

### Live run on shop-api (2026-11-27)

| Run | Files | Cards cached | Subsystems | LLM calls | Tokens | Time |
|-----|-------|--------------|------------|-----------|--------|------|
| First | 29 | 0 | 6 | 10 | 15,690 | 71 s |
| Second | 29 | 29 | 6 | 0 | 0 | 0.17 s |

## Where the architecture is stored

The Markdown files are the product: people and the model read them. The JSON is GateKeeper's working cache for code.

> **Status:** only the JSON exists today. Writing the Markdown files, and reading edits back, is planned for step 5b and is **not implemented yet**.

| Why JSON is needed too | |
|---|---|
| Find a file's subsystem on every commit | One lookup in `fileToSubsystem`; parsing a Markdown table would be fragile |
| Large repositories | Thousands of file entries are unreadable in a document |
| Unchanged files skip the model | Content hashes live in the JSON |
| Exactly one subsystem per file | A simple check on the JSON |

| What | Source of truth (from 5b) | Copy |
|---|---|---|
| Subsystem names, purpose, globs, allowed dependencies | `ARCHITECTURE.md` and `systems/<name>/README.md` | `.gatekeeper/subsystems.json` |
| NFRs, decisions, backlog | Markdown only | none |
| File cards, file-to-subsystem map, content hashes | `.gatekeeper/*.json` | Markdown shows only a short component list per subsystem |

The planned rule from 5b:

1. GateKeeper writes the Markdown files from the JSON once.
2. After that, the Markdown files win. If you rename a subsystem, change a glob or edit allowed dependencies there, the next run reads the Markdown back and rebuilds the JSON to match.
3. The JSON can be deleted and rebuilt from the code and the Markdown. `.gatekeeper/` is gitignored; the Markdown files are committed with your code.

Until 5b exists, hand edits to `subsystems.json` are overwritten by the next run. If you delete `.gatekeeper/` now, names are rebuilt by the model and can differ unless the LLM cache (in the server's own `.gatekeeper/`) still holds the earlier answers.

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

Full suite (`pnpm test`): **59 passed** in 6 test files.

Re-run after any change under `fixtures/shop-api/` or `make-expected.cjs`.

## Job queue (GateKeeper runtime)

Implemented under `src/queue/` — see `test/queue/queue.test.ts`. HTTP: `GET /queue`, `GET /queue/dead`, `POST /queue/retry/:id`, `POST /queue/demo`, `GET /events` (SSE).

- **Replay:** each job kind is `run` (default) or `drop` after a restart. `llm` is `drop`.
- **Priority:** enqueuing a queued job's key again with a higher priority promotes it.
- **Rate limits:** `syncTier` overwrites a tier's bucket levels with the provider's counts.

## Bench target (optional, local)

`bench/cal.com` — shallow clone, gitignored. Pin: `bench/calcom.commit`.