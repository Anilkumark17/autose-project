# Facts scan performance — `bench/cal.com`

**Bench command:** `pnpm bench:scan bench/cal.com`  
**Date:** 2026-11-27

## Summary

| Metric | Before | After | Goal |
|--------|--------|-------|------|
| Total wall time (`ms`) | 67,798 | **18,563** | &lt; 30 s (ideal &lt; 10 s) |
| `unresolvedPct` | 0.229% (50 / 21,843) | **0.055%** (12 / 21,843) | below 0.229% |
| `workersUsed` | — | **11** | &gt; 0 above 300 files |
| `fileIndexSize` | — | 5,403 | in-memory resolve index |

## Phase timings (ms)

| Phase | Before | After |
|-------|--------|-------|
| `discoverMs` | 23,309 | 3,939 |
| `workspaceMs` | 1,711 | 1,648 |
| `parseMs` | 4,870 | 9,100 |
| `resolveMs` | 22,008 | 3,801 |
| `validateMs` | 0 | 7 |

## What changed

- **Discovery:** single fast-glob pass builds `fileIndex` (sources + `.d.ts` + `.json` / `.css` for resolution only); parallel 300-byte generated-file probe.
- **Resolution:** zero `fs` during `resolveImport`; memo `(importerDir, spec)`; `.d.ts` and asset extensions in candidate expansion.
- **Parse:** worker pool (11 threads, chunks of ~200 files); read + parse in workers; sampling validation in bench (full Zod when `validateAll` / tests).

## Accuracy (regression)

| Suite | Result |
|-------|--------|
| `pnpm test` | **23 passed** (queue + shop-api facts + resolve) |
| Shop-api oracle | identical edges/routes/externals (`unresolvedPct: 0` on fixture) |

## Notes

- Remaining unresolved cal.com specs are mostly generated/missing on disk (`./generated/prisma/client`), extension-less tokens (`../webhooks.tokens`), or `?inline` CSS queries.
- Before metrics captured in `benchmark-calcom-before.json` (includes raw CLI banner lines on first line).