import { createHash } from "node:crypto";

export type Owner = "gk" | "user";

export interface Section {
  type: "section";
  name: string;
  owner: Owner;
  hash: string;
  body: string;
  /** The exact source text, so untouched sections render unchanged. */
  raw: string;
}

export type Part = { type: "text"; text: string } | Section;

const SECTION =
  /<!-- gk:section ([\w-]+) owner=(gk|user) hash=([0-9a-f]{12}) -->\r?\n([\s\S]*?)<!-- gk:end \1 -->/g;
const OPENING = /<!-- gk:section /g;

export function hash12(text: string): string {
  return createHash("sha256").update(text).digest("hex").slice(0, 12);
}

const normalize = (body: string) => body.replace(/\r\n/g, "\n").trim();

export function parse(markdown: string): Part[] {
  const parts: Part[] = [];
  const names = new Set<string>();
  let end = 0;
  for (const match of markdown.matchAll(SECTION)) {
    const [raw, name, owner, hash, body] = match;
    if (names.has(name)) {
      throw new Error(`Duplicate section "${name}"`);
    }
    names.add(name);
    if (match.index > end) {
      parts.push({ type: "text", text: markdown.slice(end, match.index) });
    }
    parts.push({
      type: "section",
      name,
      owner: owner as Owner,
      hash,
      body: body.replace(/\r?\n$/, ""),
      raw,
    });
    end = match.index + raw.length;
  }
  if (end < markdown.length) {
    parts.push({ type: "text", text: markdown.slice(end) });
  }
  // A broken marker must stop the write: appending a fresh copy would bury the user's text.
  if ((markdown.match(OPENING)?.length ?? 0) !== names.size) {
    throw new Error("Malformed gk:section marker (check for a missing or renamed gk:end)");
  }
  return parts;
}

export function render(parts: Part[]): string {
  return parts.map((p) => (p.type === "text" ? p.text : p.raw)).join("");
}

export function findSection(parts: Part[], name: string): Section | undefined {
  return parts.find((p): p is Section => p.type === "section" && p.name === name);
}

/** True when the text no longer matches the hash written with a user section. */
export function isEdited(section: Section): boolean {
  return hash12(normalize(section.body)) !== section.hash;
}

export function makeSection(
  name: string,
  owner: Owner,
  hash: string,
  body: string,
  eol = "\n"
): Section {
  const text = normalize(body).replace(/\n/g, eol);
  const raw = `<!-- gk:section ${name} owner=${owner} hash=${hash} -->${eol}${text}${eol}<!-- gk:end ${name} -->`;
  return { type: "section", name, owner, hash, body: text, raw };
}

export type SectionSpec =
  /** Rewritten only when the hash of `input` changes. */
  | { name: string; owner: "gk"; input: unknown; body: () => string | Promise<string> }
  /** Written once. The body is only produced when the section does not exist. */
  | { name: string; owner: "user"; body: () => string | Promise<string> };

/**
 * Applies the specs to a document. Text outside markers, user sections and unknown sections
 * are kept exactly. Missing sections are appended in order.
 */
export async function applySections(
  existing: string | undefined,
  title: string,
  specs: SectionSpec[]
): Promise<string> {
  const eol = existing?.includes("\r\n") ? "\r\n" : "\n";
  const parts = existing === undefined ? [] : parse(existing);
  if (existing === undefined) {
    parts.push({ type: "text", text: `# ${title}${eol}` });
  }
  for (const spec of specs) {
    const index = parts.findIndex((p) => p.type === "section" && p.name === spec.name);
    const current = index < 0 ? undefined : (parts[index] as Section);
    if (current && (spec.owner === "user" || current.owner === "user")) {
      continue;
    }
    const inputHash = spec.owner === "gk" ? hash12(JSON.stringify(spec.input)) : undefined;
    if (current && current.hash === inputHash) {
      continue;
    }
    const body = await spec.body();
    const section = makeSection(spec.name, spec.owner, inputHash ?? hash12(normalize(body)), body, eol);
    if (current) {
      parts[index] = section;
    } else {
      const soFar = render(parts);
      const gap = soFar.endsWith(`${eol}${eol}`) ? "" : soFar.endsWith(eol) ? eol : `${eol}${eol}`;
      parts.push({ type: "text", text: gap }, section, { type: "text", text: eol });
    }
  }
  return render(parts);
}
