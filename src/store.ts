import { appendFile, mkdir, readFile, readdir, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { homedir } from "node:os";
import type { WorkspaceMode } from "./workspace.ts";

export type StoredRun = {
  id: string;
  cwd: string;
  mode: WorkspaceMode;
  originalBranch: string;
  originalCommit: string;
  mainBranch: string;
  mainPath: string;
  tasks: Array<{ id: string; branch: string; path: string; state: string }>;
  status: "unfinished" | "applied" | "discarded";
  createdAt: string;
};

export class RunStore {
  constructor(readonly root = defaultStateRoot()) {}

  async create(run: Omit<StoredRun, "status" | "createdAt">): Promise<StoredRun> {
    const stored: StoredRun = { ...run, status: "unfinished", createdAt: new Date().toISOString() };
    await this.save(stored);
    return stored;
  }

  async save(run: StoredRun): Promise<void> {
    const directory = join(this.root, "runs", run.id);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await atomicWrite(join(directory, "run.json"), `${JSON.stringify(run, null, 2)}\n`);
  }

  async event(runId: string, event: Record<string, unknown>): Promise<void> {
    const directory = join(this.root, "runs", runId);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const line = `${JSON.stringify({ at: new Date().toISOString(), ...event })}\n`;
    await appendFile(join(directory, "events.jsonl"), line, { mode: 0o600 });
  }

  async unfinished(): Promise<StoredRun[]> {
    const directory = join(this.root, "runs");
    const names = await readdir(directory, { withFileTypes: true }).catch(() => []);
    const runs: StoredRun[] = [];
    for (const name of names) {
      if (!name.isDirectory()) continue;
      try {
        const run = JSON.parse(await readFile(join(directory, name.name, "run.json"), "utf8")) as StoredRun;
        if (run.status === "unfinished") runs.push(run);
      } catch {
        // A corrupt run stays on disk for manual inspection; never delete it automatically.
      }
    }
    return runs.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  async transcript(runId: string, items: unknown[]): Promise<void> {
    const recent = items.slice(-2_000);
    const directory = join(this.root, "runs", runId);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await atomicWrite(join(directory, "transcript.json"), `${JSON.stringify(recent, null, 2)}\n`);
  }
}

export function newRunId(): string {
  const date = new Date().toISOString().slice(0, 10).replaceAll("-", "");
  return `${date}-${crypto.randomUUID().slice(0, 8)}`;
}

export function defaultStateRoot(env = process.env): string {
  return join(env.XDG_STATE_HOME || join(homedir(), ".local", "state"), "quietcrew");
}

async function atomicWrite(path: string, content: string): Promise<void> {
  const temporary = `${path}.${process.pid}.${crypto.randomUUID()}.tmp`;
  await writeFile(temporary, content, { mode: 0o600 });
  await rename(temporary, path);
}
