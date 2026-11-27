import { z } from "zod";
import type { Flag } from "../bootstrap/rules.js";
import { compare } from "../bootstrap/store.js";
import { NfrId, type FileCard, type Subsystem } from "../contracts/types.js";
import { TEMPLATE_VERSION, componentsDoc, readmeDoc, type DocContext } from "./context.js";
import { cell, clean, label, lineLink, mermaid, table } from "./markdown.js";
import { applySections, type SectionSpec } from "./sections.js";

export const MAX_README_LINES = 300;
/** Above this many files the diagram shows one box per role. */
const MAX_DIAGRAM_FILES = 60;

const sentence = z.string().min(1).max(300);

const QualitySchema = z.object({
  nfrs: z.object(
    Object.fromEntries(NfrId.options.map((id) => [id, sentence])) as Record<
      z.infer<typeof NfrId>,
      typeof sentence
    >
  ),
  decision: z.object({ title: sentence, context: sentence, decision: sentence }),
});

const QUALITY_SYSTEM = `You write quality requirements and one architecture decision for a subsystem.
Return {"nfrs": {${NfrId.options.map((id) => `"${id}": string`).join(", ")}},
"decision": {"title": string, "context": string, "decision": string}}.
Each requirement is one measurable sentence (with a number or a checkable condition) naming this
subsystem's own files or behaviour. The decision describes the layering pattern found in these files.
Every string is at most 300 characters. Use only the facts given.`;

const fixKey = (f: Flag) => `${f.rule} ${f.from} -> ${f.to}`;

const FIX_SYSTEM = `You suggest fixes for dependencies that break architecture rules.
Return {"fixes": [{"key": string, "fix": string}]} with exactly one entry per input key.
Each "fix" is one line of at most 200 characters that names the file to change.`;

/** One call for all flags, made only if some backlog section needs rewriting. */
export function fixProvider(ctx: DocContext): () => Promise<Map<string, string>> {
  let pending: Promise<Map<string, string>> | undefined;
  const keys = ctx.flags.map(fixKey);
  const schema = z
    .object({ fixes: z.array(z.object({ key: z.string(), fix: z.string().min(1).max(200) })) })
    .superRefine(({ fixes }, issues) => {
      const missing = keys.filter((k) => !fixes.some((f) => f.key === k));
      if (missing.length > 0) {
        issues.addIssue({ code: "custom", message: `Missing fixes for: ${missing.join("; ")}` });
      }
    });
  return () =>
    (pending ??= ctx.gateway
      .ask({
        tier: "deep",
        priority: "bootstrap",
        schema,
        schemaName: "backlog-fixes",
        system: FIX_SYSTEM,
        user: JSON.stringify(
          ctx.flags.map((f) => ({ key: fixKey(f), reason: f.reason, evidence: f.evidence }))
        ),
        maxTokens: 4000,
      })
      .then(({ value }) => new Map(value.fixes.map((f) => [f.key, f.fix]))));
}

function componentDiagram(ctx: DocContext, subsystem: Subsystem, files: FileCard[]): string {
  const own = new Set(files.map((c) => c.path));
  const grouped = files.length > MAX_DIAGRAM_FILES;
  const roles = [...new Set(files.map((c) => c.role))].sort(compare);
  const nodeOf = new Map(
    files.map((c, i) => [c.path, grouped ? `r${roles.indexOf(c.role)}` : `f${i}`])
  );

  const lines = ["flowchart LR"];
  roles.forEach((role, r) => {
    const members = files.filter((c) => c.role === role);
    lines.push(`  subgraph g${r}["${label(role)}"]`);
    if (grouped) {
      lines.push(`    r${r}["${members.length} files"]`);
    } else {
      for (const card of members) {
        const name = card.path.split("/").at(-1)!;
        lines.push(`    ${nodeOf.get(card.path)}["${label(name)}"]`);
      }
    }
    lines.push("  end");
  });

  const targets = [
    ...new Set(ctx.edges.filter((e) => e.fromId === subsystem.id).map((e) => e.toId)),
  ].sort(compare);
  targets.forEach((id, i) => lines.push(`  s${i}["${label(id)}<br/>[Subsystem]"]`));

  // Edge text -> whether any import behind it is flagged.
  const arrows = new Map<string, boolean>();
  const flaggedLines = new Set(
    ctx.flags.flatMap((f) => f.evidence.map((e) => `${e.file}>${e.to}`))
  );
  for (const fact of ctx.facts) {
    if (!own.has(fact.path)) {
      continue;
    }
    for (const { resolved } of fact.imports) {
      const targetId = resolved ? ctx.map.fileToSubsystem[resolved] : undefined;
      if (!resolved || !targetId) {
        continue;
      }
      const from = nodeOf.get(fact.path)!;
      const to = own.has(resolved) ? nodeOf.get(resolved)! : `s${targets.indexOf(targetId)}`;
      if (from === to) {
        continue;
      }
      const edge = ctx.edges.find((e) => e.file === fact.path && e.to === resolved);
      const bad =
        flaggedLines.has(`${fact.path}>${resolved}`) ||
        (edge !== undefined && ctx.status(edge) === "not allowed");
      const arrow = `  ${from} --> ${to}`;
      arrows.set(arrow, (arrows.get(arrow) ?? false) || bad);
    }
  }
  const ordered = [...arrows].sort(([a], [b]) => compare(a, b));
  lines.push(...ordered.map(([arrow]) => arrow));
  const red = ordered.flatMap(([, bad], i) => (bad ? [i] : []));
  if (red.length > 0) {
    lines.push(`  linkStyle ${red.join(",")} stroke:red,stroke-width:2px`);
  }
  return mermaid(lines);
}

function componentsBody(files: FileCard[]): string {
  return [
    "## Components",
    "",
    table(
      ["file", "role", "purpose"],
      files.map((c) => [`\`${cell(c.path)}\``, c.role, cell(c.purpose)])
    ),
  ].join("\n");
}

function dependenciesBody(ctx: DocContext, subsystem: Subsystem): string {
  const doc = readmeDoc(subsystem.id);
  const edges = ctx.edges.filter((e) => e.fromId === subsystem.id);
  const list = (ids: string[]) => ids.join(", ") || "none";
  return [
    "## Dependencies",
    "",
    `- **Allowed:** ${list(subsystem.allowedDeps)}`,
    `- **Actual:** ${list([...new Set(edges.map((e) => e.toId))].sort(compare))}`,
    ...(edges.length === 0
      ? []
      : [
          "",
          table(
            ["from", "to", "imported file", "status"],
            edges.map((e) => [
              lineLink(doc, e.file, e.line),
              e.toId,
              `\`${cell(e.to)}\``,
              ctx.status(e),
            ])
          ),
        ]),
  ].join("\n");
}

async function backlogBody(
  doc: string,
  flags: Flag[],
  fixes: () => Promise<Map<string, string>>
): Promise<string> {
  if (flags.length === 0) {
    return "## Backlog\n\nNo flagged dependencies.";
  }
  const byKey = await fixes();
  const items = flags.map((f) => {
    const severity = f.rule === "R3" ? "MEDIUM" : "HIGH";
    const where = f.evidence.map((e) => lineLink(doc, e.file, e.line)).join(", ");
    return `- [ ] **${severity}** ${f.rule}: ${f.from} → ${f.to} at ${where}. Fix: ${clean(byKey.get(fixKey(f)) ?? "")}`;
  });
  return ["## Backlog", "", ...items].join("\n");
}

export interface RenderedFile {
  path: string;
  /** null: the file should not exist. */
  content: string | null;
}

export async function renderSubsystem(
  ctx: DocContext,
  subsystem: Subsystem,
  fixes: () => Promise<Map<string, string>>,
  read: (doc: string) => Promise<string | undefined>
): Promise<RenderedFile[]> {
  const doc = readmeDoc(subsystem.id);
  const files = [...ctx.cards.values()]
    .filter((c) => ctx.map.fileToSubsystem[c.path] === subsystem.id)
    .sort((a, b) => compare(a.path, b.path));
  const flags = ctx.flags.filter((f) => f.from === subsystem.id || f.to === subsystem.id);
  const input = (data: unknown) => [TEMPLATE_VERSION, data];

  let quality: Promise<z.infer<typeof QualitySchema>> | undefined;
  const askQuality = () =>
    (quality ??= ctx.gateway
      .ask({
        tier: "deep",
        priority: "bootstrap",
        schema: QualitySchema,
        schemaName: "subsystem-quality",
        system: QUALITY_SYSTEM,
        user: JSON.stringify({
          id: subsystem.id,
          purpose: subsystem.purpose,
          files: files.slice(0, 40).map((c) => ({ path: c.path, role: c.role, purpose: c.purpose })),
          imports: ctx.edges
            .filter((e) => e.fromId === subsystem.id)
            .slice(0, 40)
            .map((e) => `${e.file} -> ${e.to}`),
        }),
        maxTokens: 4000,
      })
      .then((r) => r.value));

  const diagram = componentDiagram(ctx, subsystem, files);
  const dependencies = dependenciesBody(ctx, subsystem);
  const components = componentsBody(files);
  const specs = (split: boolean): SectionSpec[] => [
    { name: "purpose", owner: "user", body: () => `## Purpose\n\n${clean(subsystem.purpose)}` },
    {
      name: "c4-component",
      owner: "gk",
      input: input(diagram),
      body: () => `## Component diagram\n\n${diagram}`,
    },
    {
      name: "components",
      owner: "gk",
      input: input([split, components]),
      body: () =>
        split
          ? "## Components\n\nThe component table is in [components.md](components.md)."
          : components,
    },
    {
      name: "dependencies",
      owner: "gk",
      input: input(dependencies),
      body: () => dependencies,
    },
    {
      name: "nfrs",
      owner: "user",
      body: async () => {
        const { nfrs } = await askQuality();
        const items = NfrId.options.map((id) => `- **${id}**: ${clean(nfrs[id])}`);
        return ["## Quality requirements", "", ...items].join("\n");
      },
    },
    {
      name: "decisions",
      owner: "user",
      body: async () => {
        const { decision } = await askQuality();
        return [
          "## Decisions",
          "",
          `### ADR-001: ${clean(decision.title)}`,
          "",
          "- **Status:** proposed",
          `- **Context:** ${clean(decision.context)}`,
          `- **Decision:** ${clean(decision.decision)}`,
        ].join("\n");
      },
    },
    {
      name: "backlog",
      owner: "gk",
      input: input(flags),
      body: () => backlogBody(doc, flags, fixes),
    },
  ];

  const title = clean(subsystem.name);
  const existing = await read(doc);
  let content = await applySections(existing, title, specs(false));
  const split = content.trimEnd().split("\n").length > MAX_README_LINES;
  const componentsPath = componentsDoc(subsystem.id);
  const componentsFile = await read(componentsPath);
  if (!split) {
    // A components.md left from an earlier split is no longer linked.
    return componentsFile === undefined
      ? [{ path: doc, content }]
      : [
          { path: doc, content },
          { path: componentsPath, content: null },
        ];
  }
  content = await applySections(existing, title, specs(true));
  const componentsContent = await applySections(componentsFile, `${title}: components`, [
    { name: "components", owner: "gk", input: input(components), body: () => components },
  ]);
  return [
    { path: doc, content },
    { path: componentsPath, content: componentsContent },
  ];
}
