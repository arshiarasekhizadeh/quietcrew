import { appendFile, mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { homedir } from "node:os";
import type { CrewTask } from "./scheduler.ts";
import type { Entry } from "./state.ts";
import type { TaskTree, WorkspaceMode } from "./workspace.ts";

/** One session in one folder: the board here, the conversations in transcript.json beside it. */
export type StoredRun = {
  id: string;
  cwd: string;
  mode: WorkspaceMode;
  /** The user's first message. Missing when nothing was said. */
  title?: string;
  /** The lead's own session at its provider, so it can be reopened with its full memory. */
  lead?: { provider: string; session: string };
  /** The Quietcrew process that has this run open. */
  pid?: number;
  updatedAt?: string;
  /** Tasks without a branch have nothing left on disk. Runs saved before 0.2 hold little more than the branch. */
  tasks: Array<Omit<Partial<CrewTask>, "state"> & Partial<TaskTree> & {
    id: string;
    state: string;
    /** Started by the user, so the lead is not woken up for it. */
    direct?: boolean;
  }>;
  /** Set only by runs saved before 0.2, which merged every task into one branch. */
  originalCommit?: string;
  mainBranch?: string;
  mainPath?: string;
  status: "unfinished" | "finished" | "applied" | "discarded";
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

  /** Everything that was not deleted, newest first. */
  async all(): Promise<StoredRun[]> {
    const directory = join(this.root, "runs");
    const names = await readdir(directory, { withFileTypes: true }).catch(() => []);
    const runs: StoredRun[] = [];
    for (const name of names) {
      if (!name.isDirectory()) continue;
      try {
        const run = await this.load(name.name);
        if (run.status !== "discarded") runs.push(run);
      } catch {
        // A corrupt run stays on disk for manual inspection; never delete it automatically.
      }
    }
    return runs.sort((a, b) => (b.updatedAt ?? b.createdAt).localeCompare(a.updatedAt ?? a.createdAt));
  }

  async load(runId: string): Promise<StoredRun> {
    return JSON.parse(await readFile(join(this.root, "runs", runId, "run.json"), "utf8")) as StoredRun;
  }

  async saveTranscript(runId: string, threads: Record<string, Entry[]>): Promise<void> {
    const directory = join(this.root, "runs", runId);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await atomicWrite(join(directory, "transcript.json"), `${JSON.stringify(threads)}\n`);
  }

  async transcript(runId: string): Promise<Record<string, Entry[]>> {
    return JSON.parse(await readFile(join(this.root, "runs", runId, "transcript.json"), "utf8")) as Record<string, Entry[]>;
  }

  /** Deletes the conversation. What is left of the run only records that it existed. */
  async discard(run: StoredRun): Promise<void> {
    await rm(join(this.root, "runs", run.id, "transcript.json"), { force: true });
    await this.save({ id: run.id, cwd: run.cwd, mode: run.mode, tasks: [], status: "discarded", createdAt: run.createdAt });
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
