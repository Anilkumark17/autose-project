import { readFileSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import type { Job, JobStatus } from "./types.js";

const TERMINAL: ReadonlySet<JobStatus> = new Set(["done", "failed", "dead"]);

export interface JournalEntry {
  at: number;
  job: Job;
}

export interface QueueJournalOptions {
  root: string;
  maxLinesBeforeCompact?: number;
  terminalKeep?: number;
}

export class QueueJournal {
  readonly filePath: string;
  private readonly maxLinesBeforeCompact: number;
  private readonly terminalKeep: number;

  constructor({ root, maxLinesBeforeCompact = 10_000, terminalKeep = 500 }: QueueJournalOptions) {
    this.filePath = path.join(root, ".gatekeeper", "queue.jsonl");
    this.maxLinesBeforeCompact = maxLinesBeforeCompact;
    this.terminalKeep = terminalKeep;
  }

  private async ensureDir(): Promise<void> {
    await fs.mkdir(path.dirname(this.filePath), { recursive: true });
  }

  async append(job: Job, at: number): Promise<void> {
    await this.ensureDir();
    const line = `${JSON.stringify({ at, job })}\n`;
    const handle = await fs.open(this.filePath, "a");
    try {
      await handle.writeFile(line, "utf8");
      await handle.sync();
    } finally {
      await handle.close();
    }
    await this.maybeCompact();
  }

  async readEntries(): Promise<JournalEntry[]> {
    try {
      const text = await fs.readFile(this.filePath, "utf8");
      return text
        .split(/\r?\n/)
        .filter(Boolean)
        .map((line) => JSON.parse(line) as JournalEntry);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") {
        return [];
      }
      throw err;
    }
  }

  replay(): Map<string, Job> {
    const entries = this.readEntriesSync();
    const jobs = new Map<string, Job>();
    for (const entry of entries) {
      jobs.set(entry.job.id, structuredClone(entry.job));
    }
    for (const job of jobs.values()) {
      if (job.status === "running") {
        job.status = "queued";
        delete job.startedAt;
      }
    }
    return jobs;
  }

  private readEntriesSync(): JournalEntry[] {
    try {
      const text = readFileSync(this.filePath, "utf8");
      return text
        .split(/\r?\n/)
        .filter(Boolean)
        .map((line) => JSON.parse(line) as JournalEntry);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") {
        return [];
      }
      throw err;
    }
  }

  async replayAsync(): Promise<Map<string, Job>> {
    const entries = await this.readEntries();
    const jobs = new Map<string, Job>();
    for (const entry of entries) {
      jobs.set(entry.job.id, structuredClone(entry.job));
    }
    for (const job of jobs.values()) {
      if (job.status === "running") {
        job.status = "queued";
        delete job.startedAt;
      }
    }
    return jobs;
  }

  private async maybeCompact(): Promise<void> {
    let text: string;
    try {
      text = await fs.readFile(this.filePath, "utf8");
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === "ENOENT" || code === "EPERM") {
        return;
      }
      throw err;
    }
    const lines = text.split(/\r?\n/).filter(Boolean);
    if (lines.length <= this.maxLinesBeforeCompact) {
      return;
    }
    await this.compact();
  }

  async compact(): Promise<void> {
    const entries = await this.readEntries();
    const lastByJob = new Map<string, JournalEntry>();
    for (const entry of entries) {
      lastByJob.set(entry.job.id, entry);
    }
    const all = [...lastByJob.values()].sort((a, b) => a.at - b.at);
    const nonTerminal = all.filter((entry) => !TERMINAL.has(entry.job.status));
    const terminal = all.filter((entry) => TERMINAL.has(entry.job.status));
    const keptTerminal = terminal.slice(-this.terminalKeep);
    const keep = [...nonTerminal, ...keptTerminal].sort((a, b) => a.at - b.at);
    const body = keep.map((entry) => JSON.stringify(entry)).join("\n");
    const dir = path.dirname(this.filePath);
    const tmp = path.join(dir, `queue.${process.pid}.${Date.now()}.tmp`);
    await fs.writeFile(tmp, body ? `${body}\n` : "", "utf8");
    await fs.rename(tmp, this.filePath);
  }
}