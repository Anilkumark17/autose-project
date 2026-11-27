import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

export interface CacheKeyInput {
  model: string;
  messages: Array<{ role: string; content: string }>;
  schemaName: string;
  schemaVersion: number;
  temperature: number;
}

export function cacheKey({ model, messages, schemaName, schemaVersion, temperature }: CacheKeyInput): string {
  return createHash("sha256")
    .update(JSON.stringify({ model, messages, schemaName, schemaVersion, temperature }))
    .digest("hex");
}

export class LlmCache {
  private readonly dir: string;

  constructor(root: string) {
    this.dir = path.join(root, ".gatekeeper", "cache", "llm");
  }

  pathFor(key: string): string {
    return path.join(this.dir, key.slice(0, 2), `${key}.json`);
  }

  /** Returns undefined on a miss. A corrupt entry counts as a miss. */
  async get(key: string): Promise<{ value: unknown } | undefined> {
    let text: string;
    try {
      text = await fs.readFile(this.pathFor(key), "utf8");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") {
        return undefined;
      }
      throw err;
    }
    try {
      const entry = JSON.parse(text) as { value?: unknown };
      return entry && "value" in entry ? { value: entry.value } : undefined;
    } catch {
      return undefined;
    }
  }

  async put(key: string, value: unknown): Promise<void> {
    const file = this.pathFor(key);
    await fs.mkdir(path.dirname(file), { recursive: true });
    const tmp = `${file}.${randomUUID()}.tmp`;
    try {
      await fs.writeFile(tmp, JSON.stringify({ value }), "utf8");
      await fs.rename(tmp, file);
    } finally {
      await fs.rm(tmp, { force: true });
    }
  }
}
