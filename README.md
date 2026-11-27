# GateKeeper (revised / v4)

Local Express service for architecture analysis demos. Runs on `http://127.0.0.1:4317` by default (`GK_PORT`).

```bash
pnpm install
cp .env.example .env   # then set GROQ_API_KEY
pnpm dev          # API + job queue
pnpm test         # vitest (queue + llm + facts + bootstrap + docs + fixtures)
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
| `GK_REASONING_SMALL` | `low` |
| `GK_REASONING_DEEP` | `medium` |

If the provider rejects `reasoning_effort` with a 400, the request is retried once without it, and it is left out until the server restarts.

- **Cache:** answers are stored by input hash in `.gatekeeper/cache/llm/`, so an identical request costs nothing.
- **Log:** `.gatekeeper/llm-calls.jsonl` has one line per provider call and per cache hit. The `outcome` is `ok`, `cached`, `retry`, `fatal` or `schema`. Prompts and the API key are not logged.
- **Rate limits:** the queue's tier buckets are synced from the provider's rate-limit headers.
- **Restarts:** prompts are held in memory only. Unfinished `llm` jobs are dropped as `orphaned after restart`; call again.
- **Check:** `POST /llm/ping` with `{"tier":"small"}` or `{"tier":"deep"}`.

## Architecture bootstrap (`src/bootstrap/`)

Turns a repository into a map of at most 15 subsystems.

1. **Facts:** scan the repository.
2. **Cards:** the small model writes a purpose and role for each file, 10 files per request. A card is reused while the file's hash is unchanged.
3. **Candidates:** files are grouped without a model. Priority: feature folder, then `app.use` route mount, then shared basename, then cross-cutting folder. Entry points form the `app` subsystem: files that call `express()`, `app.listen` or `http.createServer`, mount routers with `app.use('/path', router)`, or are `package.json` `main`. Other root files, and remaining `app`, `server`, `main` or `index` files at the root or in `src/`, go to `shared`. Other leftovers are grouped by their top two folders. Groups over 400 files are split by folder.
4. **Naming and merging:** the deep model names each candidate, then merges the candidates into subsystems. `app` and `shared` are never merged. Every file ends up in exactly one.
5. **Dependency rules:** `observedDeps` records current imports with evidence. `allowedDeps` is a proposal that follows the rules below, and `flagged` lists the imports that break them.

| Rule | Meaning | Decided by |
|------|---------|------------|
| R1 | `shared` and `config` depend on no feature subsystem | code |
| R2 | No cycles between subsystems | the model picks the direction; code rejects any answer with a cycle |
| R3 | A feature uses another feature only through its service or client files | code |
| R4 | `app` may depend on everything | code |

| Endpoint | Purpose |
|----------|---------|
| `POST /bootstrap/plan` `{ "repoRoot": "..." }` | Start a run in the background (409 if one is running) |
| `GET /bootstrap/status` | Phase, progress and stats |
| `GET /bootstrap/subsystems` | Content of `subsystems.json` (`?repoRoot=` reads an earlier result) |

A bootstrap run sends file paths, import/route/export names and the first 60 lines (up to 1,500 characters) of each file to the LLM provider. Do not run it on code you may not share with that provider.

`allowedDeps` is a proposal, not an approved rule set: every subsystem starts with `confirmed: false`.

### Live run on shop-api, step 5a (2026-11-27, before the `app` subsystem)

| Run | Files | Cards cached | Subsystems | LLM calls | Tokens | Time |
|-----|-------|--------------|------------|-----------|--------|------|
| First | 29 | 0 | 6 | 10 | 15,690 | 71 s |
| Second | 29 | 29 | 6 | 0 | 0 | 0.17 s |

## Architecture documents (`src/docs/`)

Writes `<repo>/gatekeeper/ARCHITECTURE.md` and one `systems/<id>/README.md` per subsystem. The Markdown is the product; commit it with the code.

| Endpoint | Purpose |
|----------|---------|
| `POST /docs/build` `{ "repoRoot": "..." }` | Plan if needed, then write the documents. Progress is on `GET /bootstrap/status` |
| `POST /docs/sync` `{ "repoRoot": "..." }` | Read Markdown edits into `subsystems.json` |
| `GET /docs?repoRoot=&path=` | Return one Markdown file under `gatekeeper/` |

- **Sections:** `owner=gk` sections are rewritten only when their inputs change. `owner=user` sections are written once and never overwritten. Text outside the markers is kept.
- **Editable:** names, purposes and globs (subsystem map), allowed dependencies (matrix), and each README's purpose. If both purposes were edited, the README wins. Quality requirements are read back, but `subsystems.json` has no field for them.
- **Limits:** subsystem ids cannot be renamed. A new subsystem is not added to the existing user tables. Marking a matrix cell `yes` does not lift R3.
- **Size:** a README over 300 lines moves its component table to `components.md`.

### Live build on shop-api (2026-11-27, empty caches)

| Run | Wall time | Model calls | Files written |
|-----|-----------|-------------|---------------|
| First | 272.2 s (plan 145.0 s, documents 126.9 s) | 21 | 8 |
| Rerun | 0.45 s | 0 | 0 |

The first run logged 24 provider calls (21 `ok`, 2 `schema` repaired, 1 `retry`) and 38,503 tokens. The 5a plan took 71 s with 10 calls and 15,690 tokens, but it wrote no documents. The call times add up to about 37 s; the rest was not measured, and rate-limit waiting is the likely cause. Requirements and fix texts are model proposals and need human review.

## Where the architecture is stored

The Markdown files are the product: people and the model read them. The JSON is GateKeeper's working cache for code.

| Why JSON is needed too | |
|---|---|
| Find a file's subsystem on every commit | One lookup in `fileToSubsystem`; parsing a Markdown table would be fragile |
| Large repositories | Thousands of file entries are unreadable in a document |
| Unchanged files skip the model | Content hashes live in the JSON |
| Exactly one subsystem per file | A simple check on the JSON |

| What | Source of truth | Copy |
|---|---|---|
| Subsystem names, purpose, globs, allowed dependencies | `ARCHITECTURE.md` and `systems/<name>/README.md` | `.gatekeeper/subsystems.json` |
| NFRs, decisions, backlog | Markdown only | none |
| File cards, file-to-subsystem map, content hashes | `.gatekeeper/*.json` | Markdown shows only a short component list per subsystem |

## Measured results (2026-11-27)

The bootstrap and test figures in this section were measured at step 5a, before the `app` subsystem and the documents step.

**Machine for the shop-api, test and LLM numbers:** 13th Gen Intel Core i7-1355U, 16 GB RAM, Windows 11, Node v24.21.0. The cal.com numbers are copied from the saved files in `results/`. They were not re-run here (`bench/cal.com` is not on this machine).

### Scanner on cal.com

| Metric | Before | After |
|--------|--------|-------|
| Files | 4,548 | 4,549 |
| Total time | 67,798 ms | 18,563 ms (3.7x faster) |
| Discover | 23,309 ms | 3,939 ms |
| Workspace | 1,711 ms | 1,648 ms |
| Parse | 4,870 ms | 9,100 ms |
| Resolve | 22,008 ms | 3,801 ms |
| Validate | 0 ms | 7 ms |
| Imports | 21,843 | 21,843 |
| Internal | 12,581 | 14,056 |
| External | 9,212 | 7,775 |
| Unresolved | 50 (0.229%) | 12 (0.055%) |
| Skipped files | 0 | 0 |
| Workers used | not recorded | 11 |
| File index size | not recorded | 5,403 |

`unresolvedPct` shows how many imports got no classification. It does **not** prove that the classified imports are correct: no reference answer exists for cal.com.

### Scanner on shop-api (3 runs)

| Metric | Run 1 | Run 2 | Run 3 |
|--------|-------|-------|-------|
| Total | 320 ms | 211 ms | 268 ms |
| Discover | 122 ms | 76 ms | 89 ms |
| Workspace | 10 ms | 9 ms | 7 ms |
| Parse | 142 ms | 93 ms | 133 ms |
| Resolve | 15 ms | 12 ms | 13 ms |
| Validate | 0 ms | 0 ms | 1 ms |

Each run: 29 files, 0 skipped, 85 imports (64 internal, 21 external, 0 unresolved), 0 workers, file index size 31.

### Scanner accuracy on shop-api

The tests require an exact match with `expected.json`, and they pass.

| Checked | Reference size | Result |
|---------|----------------|--------|
| File list | 29 files | exact match |
| Internal import edges | 64 | exact match |
| Routes | 14 | exact match |
| Externals | 18 files with externals | exact match |

shop-api is a small fixture built for this project, so these results do not predict accuracy on other repositories. Detection of the six planted smells is **not measured**: the tests check dependency edges and source markers, not a smell detector.

### Bootstrap: time and tokens

| Run | Time | LLM calls | Tokens | Cards cached | Candidates | Subsystems |
|-----|------|-----------|--------|--------------|------------|------------|
| First | 71,065 ms | 10 | 15,690 | 0 / 29 | 6 | 6 |
| Second | 170 ms | 0 | 0 | 29 / 29 | 6 | 6 |

First run, by step:

| Step | Model tier | Calls | Prompt tokens | Completion tokens | Total tokens | Time per call |
|------|------------|-------|---------------|-------------------|--------------|---------------|
| File cards | small | 3 | 8,801 | 3,096 | 11,897 | 1,612 to 2,010 ms |
| Candidate naming | deep | 6 | 1,942 | 656 | 2,598 | 431 to 925 ms |
| Final merge | deep | 1 | 585 | 610 | 1,195 | 1,722 ms |
| **All** | | **10** | **11,328** | **4,362** | **15,690** | |

- All 10 calls were `ok`: no retries, schema repairs or fatal errors.
- The 10 call times add up to about 11.1 s, and some calls overlap. Most of the 71 s was therefore spent outside provider calls. Waiting on the rate-limit buckets is the likely cause, but it was not measured.
- In the second run, the 29 cards came from `cards.json`. The 7 naming and merge requests came from the LLM cache (2 to 4 ms each).
- Money cost was not measured.

### Bootstrap accuracy on shop-api (one live run)

| Check | Result |
|-------|--------|
| Files mapped to exactly one subsystem | 29 / 29 |
| Mapping agrees with `expected.json` | 28 / 28 files that it covers |
| `package.json` (not covered by `expected.json`) | mapped to `shared` |
| Card role agrees with the filename suffix | 20 / 20 (`.controller`, `.service`, `.model`, `.routes`, `.middleware`, `.client`) |
| Longest card purpose | 133 characters (limit 160) |

- The file grouping comes mostly from folder rules. In this run the model kept all 6 candidates separate, so 28 / 28 mainly measures those rules.
- The filename suffix is given to the model as a hint, so 20 / 20 is not an independent accuracy test.
- Whether card and subsystem descriptions are correct is **not measured**. One known gap: the `shared` description does not mention app startup or middleware.
- This is a single run. Model output can differ between runs.

Card roles: 5 service, 4 controller, 4 model, 4 config, 3 route, 3 util, 2 middleware, 2 client, 2 other.

| Subsystem | Files | Observed dependencies |
|-----------|-------|-----------------------|
| auth | 4 | notify, shared |
| chat | 4 | auth, shared |
| notify | 1 | shared |
| orders | 4 | payment, shared |
| payment | 6 | notify, orders, shared |
| shared | 10 | auth, chat, orders, payment |

### LLM ping (one call per tier, then repeated)

| Tier | Prompt tokens | Completion tokens | First call | Cached call |
|------|---------------|-------------------|------------|-------------|
| small | 142 | 223 | 1,271 ms | 7 ms |
| deep | 142 | 131 | 576 ms | 8 ms |

Both replies named the model as `gpt-4o`, although the configured models are `gpt-oss`. A model's claim about its own name is not reliable.

### Tests

59 / 59 passed. Full suite duration in this run: 12.22 s. Per-file times are from a separate run and exclude startup and imports.

| Test file | Tests | Time |
|-----------|-------|------|
| `test/queue/queue.test.ts` | 17 | 1,289 ms |
| `test/llm/gateway.test.ts` | 19 | 1,924 ms |
| `test/bootstrap/bootstrap.test.ts` | 11 | 2,008 ms |
| `test/facts/shop-api-facts.test.ts` | 4 | 320 ms |
| `test/facts/resolve.test.ts` | 5 | 119 ms |
| `test/fixtures/shop-api-oracle.test.ts` | 3 | 250 ms |

Test coverage was not measured. The bootstrap HTTP routes have no automated tests.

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

Full suite (`pnpm test`): **74 passed** in 8 test files.

Re-run after any change under `fixtures/shop-api/` or `make-expected.cjs`.

## Job queue (GateKeeper runtime)

Implemented under `src/queue/` — see `test/queue/queue.test.ts`. HTTP: `GET /queue`, `GET /queue/dead`, `POST /queue/retry/:id`, `POST /queue/demo`, `GET /events` (SSE).

- **Replay:** each job kind is `run` (default) or `drop` after a restart. `llm` is `drop`.
- **Priority:** enqueuing a queued job's key again with a higher priority promotes it.
- **Rate limits:** `syncTier` overwrites a tier's bucket levels with the provider's counts.

## Bench target (optional, local)

`bench/cal.com` — shallow clone, gitignored. Pin: `bench/calcom.commit`.