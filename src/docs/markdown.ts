/** Makes model or user text safe on one line: it can neither break a table nor forge a marker. */
export function clean(text: string): string {
  return text
    .replace(/<!--|-->/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export const cell = (text: string): string => clean(text).replace(/\|/g, "\\|");

export function table(header: string[], rows: string[][]): string {
  const line = (cells: string[]) => `| ${cells.join(" | ")} |`;
  return [line(header), line(header.map(() => "---")), ...rows.map(line)].join("\n");
}

/** Rows of the first table in a section body, header included, separator dropped. */
export function parseTable(body: string): string[][] {
  return body
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.startsWith("|") && l.endsWith("|"))
    .map((l) =>
      l
        .slice(1, -1)
        .split(/(?<!\\)\|/)
        .map((c) => c.trim().replace(/\\\|/g, "|"))
    )
    .filter((cells) => !cells.every((c) => /^:?-+:?$/.test(c)));
}

/** A relative link from a document to a source line. Both paths are repo-relative. */
export function lineLink(fromDoc: string, file: string, line: number): string {
  const up = "../".repeat(fromDoc.split("/").length - 1);
  const href = encodeURI(`${up}${file}`).replace(/\(/g, "%28").replace(/\)/g, "%29");
  return `[${cell(file).replace(/[[\]]/g, "\\$&")}:${line}](${href}#L${line})`;
}

/** Text for a quoted Mermaid label. */
export const label = (text: string): string => clean(text).replace(/["`<>]/g, "'");

export const mermaid = (lines: string[]): string => ["```mermaid", ...lines, "```"].join("\n");
