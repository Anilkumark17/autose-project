import fs from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import type { FileCard, FileFact } from "../contracts/types.js";
import { compare, readCards, writeCards, type Gateway } from "./store.js";

const BATCH_SIZE = 10;
const HEAD_LINES = 60;
const HEAD_CHARS = 1500;
const MAX_EXPORTS = 15;

const Role = z.enum([
  "controller",
  "service",
  "model",
  "route",
  "middleware",
  "client",
  "config",
  "util",
  "ui",
  "job",
  "test",
  "other",
]);

const SYSTEM = `You describe source files for an architecture map.
Return {"cards":[{"path":string,"purpose":string,"role":string}]}.
Return exactly one card for every input path, copying the path unchanged.
"purpose" is one sentence of at most 160 characters.
"role" is one of: ${Role.options.join(", ")}.`;

export function cardsSchema(paths: string[]) {
  return z
    .object({
      cards: z.array(z.object({ path: z.string(), purpose: z.string().max(160), role: Role })),
    })
    .superRefine(({ cards }, ctx) => {
      const seen = new Map<string, number>();
      for (const card of cards) {
        seen.set(card.path, (seen.get(card.path) ?? 0) + 1);
      }
      const missing = paths.filter((p) => !seen.has(p));
      const duplicated = paths.filter((p) => (seen.get(p) ?? 0) > 1);
      const unknown = [...seen.keys()].filter((p) => !paths.includes(p));
      for (const [label, list] of [
        ["Missing", missing],
        ["Duplicated", duplicated],
        ["Unknown", unknown],
      ] as const) {
        if (list.length > 0) {
          ctx.addIssue({ code: "custom", message: `${label} card paths: ${list.join(", ")}` });
        }
      }
    });
}

function roleHints(file: string): string {
  const segments = file.split("/");
  const name = segments.pop() ?? "";
  const suffixes = name.split(".").slice(1, -1);
  return [...suffixes.map((s) => `.${s}`), ...segments].join(" ");
}

async function describeFile(repoRoot: string, fact: FileFact): Promise<string> {
  const text = await fs.readFile(path.join(repoRoot, fact.path), "utf8");
  const head = text.split(/\r?\n/).slice(0, HEAD_LINES).join("\n").slice(0, HEAD_CHARS);
  const imports = [...new Set(fact.imports.flatMap((i) => (i.resolved ? [i.resolved] : [])))];
  return [
    `=== FILE ${fact.path}`,
    `hints: ${roleHints(fact.path)}`,
    `imports: ${imports.join(", ")}`,
    `routes: ${fact.routes.map((r) => `${r.method} ${r.path}`).join(", ")}`,
    `exports: ${fact.exports.slice(0, MAX_EXPORTS).join(", ")}`,
    `externals: ${fact.externals.join(", ")}`,
    "head:",
    head,
  ].join("\n");
}

export interface CardOptions {
  onProgress?: (done: number, total: number) => void;
  onCached?: (count: number) => void;
}

export async function makeCards(
  repoRoot: string,
  facts: FileFact[],
  gateway: Gateway,
  options: CardOptions = {}
): Promise<FileCard[]> {
  const previous = await readCards(repoRoot);
  const cards = new Map<string, FileCard>();
  const pending: FileFact[] = [];
  for (const fact of [...facts].sort((a, b) => compare(a.path, b.path))) {
    const old = previous.get(fact.path);
    if (old && old.sha256 === fact.sha256) {
      cards.set(fact.path, old);
    } else {
      pending.push(fact);
    }
  }
  options.onCached?.(cards.size);
  options.onProgress?.(cards.size, facts.length);

  // Writes are chained so concurrent batches never overwrite a newer snapshot.
  let saved: Promise<void> = Promise.resolve();
  const save = () => (saved = saved.then(() => writeCards(repoRoot, cards.values())));

  const batches: FileFact[][] = [];
  for (let i = 0; i < pending.length; i += BATCH_SIZE) {
    batches.push(pending.slice(i, i + BATCH_SIZE));
  }

  // allSettled: finished batches are saved even when another batch fails, so a rerun resumes.
  const results = await Promise.allSettled(
    batches.map(async (batch) => {
      const blocks = await Promise.all(batch.map((fact) => describeFile(repoRoot, fact)));
      const { value } = await gateway.ask({
        tier: "small",
        priority: "bootstrap",
        schema: cardsSchema(batch.map((f) => f.path)),
        schemaName: "file-cards",
        system: SYSTEM,
        user: blocks.join("\n\n"),
        maxTokens: 3000,
      });
      const byPath = new Map(value.cards.map((c) => [c.path, c]));
      for (const fact of batch) {
        const card = byPath.get(fact.path);
        if (!card) {
          throw new Error(`No card returned for ${fact.path}`);
        }
        cards.set(fact.path, { ...card, sha256: fact.sha256, subsystem: "" });
      }
      await save();
      options.onProgress?.(cards.size, facts.length);
    })
  );
  const failed = results.find((r) => r.status === "rejected");
  if (failed) {
    throw failed.reason;
  }

  await save();
  return [...cards.values()].sort((a, b) => compare(a.path, b.path));
}
