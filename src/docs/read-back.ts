import fs from "node:fs/promises";
import path from "node:path";
import {
  compare,
  readCards,
  subsystemsPath,
  writeCards,
  writeJson,
  type SubsystemMap,
} from "../bootstrap/store.js";
import { NfrId } from "../contracts/types.js";
import { ARCHITECTURE_DOC, loadMap, readmeDoc } from "./context.js";
import { clean, parseTable } from "./markdown.js";
import { findSection, isEdited, parse, type Part, type Section } from "./sections.js";

export interface DocChange {
  id: string;
  field: "name" | "purpose" | "globs" | "allowedDeps";
  from: string | string[];
  to: string | string[];
  source: string;
}

export interface ReadBackResult {
  changed: DocChange[];
  /** Quality requirements as written in each README; subsystems.json has no field for them. */
  nfrs: Record<string, Record<string, string>>;
  warnings: string[];
}

export async function readDocFile(repoRoot: string, doc: string): Promise<string | undefined> {
  try {
    return await fs.readFile(path.join(repoRoot, doc), "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      return undefined;
    }
    throw err;
  }
}

async function sections(repoRoot: string, doc: string): Promise<Part[]> {
  const text = await readDocFile(repoRoot, doc);
  if (text === undefined) {
    return [];
  }
  try {
    return parse(text);
  } catch (err) {
    throw new Error(`${doc}: ${(err as Error).message}`);
  }
}

interface MapRow {
  name: string;
  purpose: string;
  globs: string[];
}

function mapRows(section: Section): Map<string, MapRow> {
  const [header, ...rows] = parseTable(section.body);
  const column = (name: string) => header?.findIndex((h) => h.toLowerCase() === name) ?? -1;
  const [id, name, purpose, globs] = ["id", "name", "purpose", "globs"].map(column);
  if ([id, name, purpose, globs].includes(-1)) {
    throw new Error(`${ARCHITECTURE_DOC}: subsystem-map needs id, name, purpose and globs columns`);
  }
  return new Map(
    rows.map((cells) => {
      const raw = cells[globs] ?? "";
      const quoted = [...raw.matchAll(/`([^`]+)`/g)].map((m) => m[1]);
      return [
        (cells[id] ?? "").replace(/`/g, ""),
        {
          name: clean(cells[name] ?? ""),
          purpose: clean(cells[purpose] ?? ""),
          globs: quoted.length > 0 ? quoted : raw.split(",").map((g) => g.trim()).filter(Boolean),
        },
      ];
    })
  );
}

/** Row id -> allowed column ids, limited to the columns the table has. */
function matrix(section: Section): Map<string, Map<string, boolean>> {
  const [header, ...rows] = parseTable(section.body);
  return new Map(
    rows.map((cells) => [
      cells[0].replace(/`/g, ""),
      new Map(
        (header ?? []).slice(1).map((to, i) => [
          to.replace(/`/g, ""),
          /^(yes|y|x|✓|✔)$/i.test(cells[i + 1] ?? ""),
        ])
      ),
    ])
  );
}

function purposeText(section: Section): string {
  return clean(
    section.body
      .split(/\r?\n/)
      .filter((line) => !line.startsWith("#"))
      .join(" ")
  );
}

function nfrLines(section: Section): Record<string, string> {
  const found: Record<string, string> = {};
  for (const line of section.body.split(/\r?\n/)) {
    const match = /^[-*]\s+\*\*(\w+)\*\*\s*:?\s*(.+)$/.exec(line.trim());
    if (match && NfrId.safeParse(match[1]).success) {
      found[match[1]] = clean(match[2]);
    }
  }
  return found;
}

function globRegex(glob: string): RegExp {
  const source = glob
    .split("**")
    .map((part) =>
      part
        .split("*")
        .map((s) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
        .join("[^/]*")
    )
    .join(".*");
  return new RegExp(`^${source}$`);
}

/** An exact path beats a pattern; between patterns the longer literal prefix wins. */
function specificity(glob: string): number {
  const star = glob.indexOf("*");
  return star < 0 ? Number.MAX_SAFE_INTEGER : star;
}

export function assignByGlobs(
  file: string,
  subsystems: Array<{ id: string; globs: string[] }>
): string[] {
  let best = -1;
  let owners: string[] = [];
  for (const subsystem of subsystems) {
    for (const glob of subsystem.globs) {
      // The exact-path test also covers names containing regex characters such as [id].
      if (glob === file || globRegex(glob).test(file)) {
        const score = specificity(glob);
        if (score > best) {
          best = score;
          owners = [subsystem.id];
        } else if (score === best && !owners.includes(subsystem.id)) {
          owners.push(subsystem.id);
        }
      }
    }
  }
  return owners;
}

const sameSet = (a: string[], b: string[]) =>
  JSON.stringify([...a].sort(compare)) === JSON.stringify([...b].sort(compare));

/** Reads the user-owned sections and updates subsystems.json to match: Markdown wins. */
export async function readDocs(repoRoot: string): Promise<ReadBackResult> {
  const map = await loadMap(repoRoot);
  if (!map) {
    throw new Error("No usable subsystems.json. Run POST /docs/build first.");
  }
  const result: ReadBackResult = { changed: [], nfrs: {}, warnings: [] };
  const architecture = await sections(repoRoot, ARCHITECTURE_DOC);
  const mapSection = findSection(architecture, "subsystem-map");
  const rulesSection = findSection(architecture, "dependency-rules");
  const rows = mapSection ? mapRows(mapSection) : new Map<string, MapRow>();
  const allowed = rulesSection ? matrix(rulesSection) : new Map<string, Map<string, boolean>>();
  const ids = new Set(map.subsystems.map((s) => s.id));
  for (const id of new Set([...rows.keys(), ...allowed.keys()])) {
    if (!ids.has(id)) {
      result.warnings.push(`Unknown subsystem "${id}" ignored (adding or renaming ids is not supported)`);
    }
  }

  let globsChanged = false;
  for (const subsystem of map.subsystems) {
    const { id } = subsystem;
    const apply = (field: DocChange["field"], to: string | string[], source: string) => {
      result.changed.push({ id, field, from: subsystem[field], to, source });
      Object.assign(subsystem, { [field]: to });
    };

    const readme = await sections(repoRoot, readmeDoc(id));
    const nfrs = findSection(readme, "nfrs");
    if (nfrs) {
      result.nfrs[id] = nfrLines(nfrs);
    }

    const row = rows.get(id);
    if (row?.name && row.name !== clean(subsystem.name)) {
      apply("name", row.name, ARCHITECTURE_DOC);
    }

    // The purpose appears in two documents. The edited one wins; the README breaks ties.
    const own = findSection(readme, "purpose");
    const fromReadme = own ? purposeText(own) : "";
    const useMap =
      row?.purpose && (!fromReadme || (!isEdited(own!) && mapSection && isEdited(mapSection)));
    const purpose = useMap ? row.purpose : fromReadme;
    if (
      own &&
      mapSection &&
      isEdited(own) &&
      isEdited(mapSection) &&
      row &&
      row.purpose !== fromReadme
    ) {
      result.warnings.push(`${id}: the two purposes differ; the README wins`);
    }
    if (purpose && purpose !== clean(subsystem.purpose)) {
      apply("purpose", purpose, useMap ? ARCHITECTURE_DOC : readmeDoc(id));
    }

    if (row && row.globs.length > 0 && !sameSet(row.globs, subsystem.globs)) {
      apply("globs", row.globs, ARCHITECTURE_DOC);
      globsChanged = true;
    }

    const cells = allowed.get(id);
    if (cells) {
      // Subsystems without a column keep their current setting.
      const next = [...ids]
        .filter((to) => to !== id && (cells.get(to) ?? subsystem.allowedDeps.includes(to)))
        .sort(compare);
      if (!sameSet(next, subsystem.allowedDeps)) {
        apply("allowedDeps", next, ARCHITECTURE_DOC);
      }
    }
  }

  if (globsChanged) {
    for (const [file, current] of Object.entries(map.fileToSubsystem)) {
      const owners = assignByGlobs(file, map.subsystems);
      if (owners.length === 1) {
        map.fileToSubsystem[file] = owners[0];
      } else {
        result.warnings.push(
          `${file}: matched by ${owners.length === 0 ? "no" : "several"} globs; stays in ${current}`
        );
      }
    }
  }
  if (result.changed.length > 0) {
    await saveMap(repoRoot, map);
  }
  return result;
}

export async function saveMap(repoRoot: string, map: SubsystemMap): Promise<void> {
  await writeJson(subsystemsPath(repoRoot), { version: 1, ...map });
  const cards = await readCards(repoRoot);
  await writeCards(
    repoRoot,
    [...cards.values()].map((c) => ({
      ...c,
      subsystem: map.fileToSubsystem[c.path] ?? c.subsystem,
    }))
  );
}
