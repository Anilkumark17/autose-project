import { z } from "zod";
import { RULE_TEXT } from "../bootstrap/rules.js";
import { compare } from "../bootstrap/store.js";
import { ARCHITECTURE_DOC, TEMPLATE_VERSION, type DocContext } from "./context.js";
import { cell, clean, label, lineLink, mermaid, table } from "./markdown.js";
import type { SectionSpec } from "./sections.js";

const DATA_STORES = new Set(["MongoDB", "SQL database", "Redis", "Pinecone"]);
/** Detected packages that are libraries, not systems outside this one. */
const LIBRARIES = new Set(["Express", "JWT", "Auth", "Node", "Winston", "bcrypt", "Socket.IO"]);
const DISPLAY: Record<string, string> = { Nodemailer: "Email service (Nodemailer)" };

const wordCount = (text: string) => text.split(/\s+/).filter(Boolean).length;

const SummarySchema = z.object({
  summary: z.string().refine((s) => wordCount(s) >= 120 && wordCount(s) <= 200, {
    message: "summary must be 120 to 200 words",
  }),
});

const SUMMARY_SYSTEM = `You summarize the architecture of a codebase for its README.
Return {"summary": string}. Write 120 to 200 words (aim for 160) of plain prose,
using only the subsystem purposes given. Do not invent features or technologies.`;

function externalSystems(externals: Iterable<string>): string[] {
  return [...new Set(externals)].filter((e) => !LIBRARIES.has(e)).sort(compare);
}

const node = (id: string, name: string, system: string) => {
  const text = `"${label(DISPLAY[name] ?? name)}<br/>[${system}]"`;
  return DATA_STORES.has(name) ? `  ${id}[(${text})]` : `  ${id}[${text}]`;
};

function contextDiagram(ctx: DocContext, externals: string[]): string {
  return mermaid([
    "flowchart LR",
    '  user(["User<br/>[Person]"])',
    `  system["${label(ctx.systemName)}<br/>[Software System]"]`,
    ...externals.map((e, i) =>
      node(`e${i}`, e, DATA_STORES.has(e) ? "External Data Store" : "External System")
    ),
    "  user --> system",
    ...externals.map((_, i) => `  system --> e${i}`),
  ]);
}

/** "apps/web" or "packages/lib" for monorepo files. */
const workspaceOf = (file: string) => /^((?:apps|packages)\/[^/]+)\//.exec(file)?.[1];

interface Containers {
  names: string[];
  externals: Array<[container: number, external: string]>;
  links: Array<[number, number]>;
}

function containers(ctx: DocContext): Containers {
  const monorepo = ctx.facts.some((f) => workspaceOf(f.path));
  const api = ctx.facts.some((f) => f.externals.includes("Express"))
    ? "Express API"
    : "Application";
  const containerOf = (file: string) =>
    monorepo ? (workspaceOf(file) ?? (file === "package.json" ? undefined : "root")) : api;
  const names = [
    ...new Set(ctx.facts.flatMap((f) => containerOf(f.path) ?? [])),
  ].sort(compare);
  const externals = new Set<string>();
  const links = new Set<string>();
  for (const fact of ctx.facts) {
    const from = containerOf(fact.path);
    if (!from) {
      continue;
    }
    externalSystems(fact.externals).forEach((e) => externals.add(`${names.indexOf(from)}\n${e}`));
    for (const { resolved } of fact.imports) {
      const to = resolved ? containerOf(resolved) : undefined;
      if (to && to !== from) {
        links.add(`${names.indexOf(from)}\n${names.indexOf(to)}`);
      }
    }
  }
  const pairs = (set: Set<string>) => [...set].sort(compare).map((s) => s.split("\n"));
  return {
    names,
    externals: pairs(externals).map(([c, e]) => [Number(c), e]),
    links: pairs(links).map(([a, b]) => [Number(a), Number(b)]),
  };
}

function containerDiagram(ctx: DocContext, found: Containers): string {
  const externals = [...new Set(found.externals.map(([, e]) => e))].sort(compare);
  return mermaid([
    "flowchart LR",
    `  subgraph system["${label(ctx.systemName)}"]`,
    ...found.names.map((n, i) => `    c${i}["${label(n)}<br/>[Container]"]`),
    "  end",
    ...externals.map((e, i) =>
      node(`e${i}`, e, DATA_STORES.has(e) ? "Data Store" : "External Service")
    ),
    ...found.links.map(([a, b]) => `  c${a} --> c${b}`),
    ...found.externals.map(([c, e]) => `  c${c} --> e${externals.indexOf(e)}`),
  ]);
}

function subsystemMap(ctx: DocContext): string {
  return [
    "## Subsystem map",
    "",
    "Edit names, purposes or globs here. GateKeeper reads them back and never overwrites this table.",
    "",
    table(
      ["id", "name", "purpose", "globs", "doc"],
      ctx.map.subsystems.map((s) => [
        s.id,
        cell(s.name),
        cell(s.purpose),
        s.globs.map((g) => `\`${cell(g)}\``).join(", "),
        `[README](systems/${s.id}/README.md)`,
      ])
    ),
  ].join("\n");
}

function dependencyRules(ctx: DocContext): string {
  const ids = ctx.map.subsystems.map((s) => s.id);
  return [
    "## Dependency rules",
    "",
    "A row may depend on the columns marked `yes`. These are proposals: edit a cell to `yes` or `-`.",
    "",
    table(
      ["from / to", ...ids],
      ids.map((from) => [
        from,
        ...ids.map((to) => (from === to ? "." : ctx.allows(from, to) ? "yes" : "-")),
      ])
    ),
    "",
    ...Object.entries(RULE_TEXT).map(([id, text]) => `- **${id}:** ${text}.`),
    "",
    "R3 applies to each imported file, so marking a pair `yes` does not lift it.",
  ].join("\n");
}

function flaggedSection(ctx: DocContext): string {
  if (ctx.flags.length === 0) {
    return "## Flagged dependencies\n\nNone.";
  }
  return [
    "## Flagged dependencies",
    "",
    table(
      ["from", "to", "rule", "reason", "evidence"],
      ctx.flags.map((f) => [
        f.from,
        f.to,
        f.rule,
        cell(f.reason),
        f.evidence.map((e) => lineLink(ARCHITECTURE_DOC, e.file, e.line)).join("<br/>"),
      ])
    ),
  ].join("\n");
}

export function architectureSections(ctx: DocContext): SectionSpec[] {
  const purposes = ctx.map.subsystems.map((s) => ({
    id: s.id,
    name: s.name,
    purpose: clean(s.purpose),
  }));
  const externals = externalSystems(ctx.facts.flatMap((f) => f.externals));
  const found = containers(ctx);
  const input = (data: unknown) => [TEMPLATE_VERSION, data];
  return [
    {
      name: "summary",
      owner: "gk",
      input: input([ctx.systemName, purposes]),
      body: async () => {
        const { value } = await ctx.gateway.ask({
          tier: "deep",
          priority: "bootstrap",
          schema: SummarySchema,
          schemaName: "architecture-summary",
          system: SUMMARY_SYSTEM,
          user: JSON.stringify({ system: ctx.systemName, subsystems: purposes }),
          maxTokens: 4000,
        });
        return `## Summary\n\n${clean(value.summary)}`;
      },
    },
    {
      name: "c4-context",
      owner: "gk",
      input: input([ctx.systemName, externals]),
      body: () => `## System context\n\n${contextDiagram(ctx, externals)}`,
    },
    {
      name: "c4-containers",
      owner: "gk",
      input: input([ctx.systemName, found]),
      body: () => `## Containers\n\n${containerDiagram(ctx, found)}`,
    },
    { name: "subsystem-map", owner: "user", body: () => subsystemMap(ctx) },
    { name: "dependency-rules", owner: "user", body: () => dependencyRules(ctx) },
    {
      name: "flagged",
      owner: "gk",
      input: input(ctx.flags),
      body: () => flaggedSection(ctx),
    },
  ];
}
