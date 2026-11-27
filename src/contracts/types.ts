// GateKeeper contracts v4. Frozen: agents never edit this file.
import { z } from "zod";

// ---------- Facts (dependency-cruiser + Express extractor) ----------
export const Lang = z.enum(["ts", "js"]);

export const ImportFact = z.object({
  spec: z.string(),
  resolved: z.string().nullable(),
  external: z.string().nullable(),
  line: z.number().int().positive(),
});

export const RouteFact = z.object({
  method: z.string(),
  path: z.string(),
  line: z.number().int().positive(),
});

export const FileFact = z.object({
  path: z.string(),
  lang: Lang,
  sha256: z.string(),
  lines: z.number().int().nonnegative(),
  imports: z.array(ImportFact),
  exports: z.array(z.string()),
  routes: z.array(RouteFact),
  externals: z.array(z.string()),
});

export const FileCard = z.object({
  path: z.string(),
  sha256: z.string(),
  purpose: z.string().max(160),
  role: z.string(),
  subsystem: z.string(),
});

// ---------- Change detection ----------
export const ManifestEntry = z.object({
  subsystem: z.string(),
  size: z.number().int().nonnegative(),
  mtimeMs: z.number(),
  sha256: z.string(),
});
export const Manifest = z.object({
  commit: z.string().nullable(),
  files: z.record(z.string(), ManifestEntry),
  dirs: z.record(z.string(), z.string()),
});

export const ChangeSet = z.object({
  full: z.boolean(),
  busy: z.boolean().default(false),
  changed: z.array(z.string()),
  deleted: z.array(z.string()),
  renamed: z.array(z.object({ from: z.string(), to: z.string() })),
  importers: z.record(z.string(), z.array(z.string())),
});

// ---------- Docs model ----------
export const Subsystem = z.object({
  id: z.string(),
  name: z.string(),
  purpose: z.string(),
  globs: z.array(z.string()),
  externals: z.array(z.string()),
  allowedDeps: z.array(z.string()),
  confirmed: z.boolean(),
});

export const NfrId = z.enum(["modularity", "changeability", "analysability", "testability"]);

export const SectionRef = z.object({
  doc: z.string(),
  section: z.string(),
});

export const Citation = z.union([
  z.object({ kind: z.literal("code"), file: z.string(), line: z.number().int().positive(), endLine: z.number().int().positive().optional() }),
  z.object({ kind: z.literal("doc"), ref: SectionRef }),
]);

// ---------- Findings and backlog ----------
export const Severity = z.enum(["HIGH", "MEDIUM", "LOW"]);

export const Finding = z.object({
  id: z.string(),
  rule: z.string(),
  nfr: NfrId,
  severity: Severity,
  subsystem: z.string(),
  message: z.string(),
  evidence: z.array(Citation).min(1),
  source: z.enum(["check", "llm"]),
});

export const BacklogItem = z.object({
  id: z.string(),
  title: z.string(),
  findingIds: z.array(z.string()),
  fix: z.string(),
  status: z.enum(["open", "accepted", "dismissed", "done"]),
  firstSeen: z.string(),
});

export const Decision = z.object({
  id: z.string(),
  title: z.string(),
  status: z.enum(["proposed", "accepted", "superseded"]),
  context: z.string(),
  decision: z.string(),
});

// ---------- Ask path ----------
export const AskRequest = z.object({
  question: z.string().min(3),
  focusFile: z.string().optional(),
});

export const AskAnswer = z.object({
  rootCause: z.string(),
  explanation: z.string(),
  fix: z.string(),
  components: z.array(z.string()),
  faultyEdges: z.array(z.object({ from: z.string(), to: z.string() })),
  citations: z.array(Citation).min(1),
  mermaid: z.string(),
  confidence: z.enum(["high", "medium", "low"]),
});

// ---------- LLM gateway ----------
export const Priority = z.enum(["ask", "update", "bootstrap"]);
export const LlmTier = z.enum(["small", "deep"]);

export const LlmCallLog = z.object({
  tier: LlmTier,
  priority: Priority,
  inputHash: z.string(),
  cached: z.boolean(),
  promptTokens: z.number().int().nonnegative(),
  completionTokens: z.number().int().nonnegative(),
  ms: z.number().nonnegative(),
});

// ---------- Run event log ----------
export const RunEvent = z.object({
  at: z.string(),
  kind: z.enum(["bootstrap", "update", "ask", "accept", "dismiss"]),
  commit: z.string().nullable(),
  changed: z.number().int().nonnegative(),
  findings: z.number().int().nonnegative(),
  llmCalls: z.number().int().nonnegative(),
  ms: z.number().nonnegative(),
});

export type FileFact = z.infer<typeof FileFact>;
export type FileCard = z.infer<typeof FileCard>;
export type Manifest = z.infer<typeof Manifest>;
export type ChangeSet = z.infer<typeof ChangeSet>;
export type Subsystem = z.infer<typeof Subsystem>;
export type SectionRef = z.infer<typeof SectionRef>;
export type Citation = z.infer<typeof Citation>;
export type Finding = z.infer<typeof Finding>;
export type BacklogItem = z.infer<typeof BacklogItem>;
export type Decision = z.infer<typeof Decision>;
export type AskRequest = z.infer<typeof AskRequest>;
export type AskAnswer = z.infer<typeof AskAnswer>;
export type LlmCallLog = z.infer<typeof LlmCallLog>;
export type RunEvent = z.infer<typeof RunEvent>;
