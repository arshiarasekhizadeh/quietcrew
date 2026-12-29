export type Entry = {
  id: number;
  kind: "you" | "agent" | "tool" | "note" | "error";
  text: string;
  /** Tool calls only. */
  callId?: string;
  status?: "running" | "done" | "failed";
};

const maxEntries = 400;
const maxText = 100_000;

/** Conversations and change notifications shared by every backend. One thread for the lead, one per task. */
export class CrewState {
  version = 0;
  private readonly entries = new Map<string, Entry[]>();
  private readonly listeners = new Set<() => void>();
  private timer?: ReturnType<typeof setTimeout>;
  private nextEntry = 1;
  private readonly ended = new Set<string>();

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** Batches bursts of streamed text into one redraw per frame. */
  touch = (): void => {
    this.timer ??= setTimeout(() => {
      this.timer = undefined;
      this.version += 1;
      for (const listener of this.listeners) listener();
    }, 16);
  };

  thread(id: string): Entry[] {
    return this.entries.get(id) ?? [];
  }

  threads(): Record<string, Entry[]> {
    return Object.fromEntries(this.entries);
  }

  /** Swaps every conversation for saved ones. Steps that were cut off count as failed. */
  replace(threads: Record<string, Entry[]>): void {
    this.entries.clear();
    this.ended.clear();
    for (const [id, entries] of Object.entries(threads)) {
      this.entries.set(id, entries.map((entry) => ({ ...entry, id: this.nextEntry++, ...(entry.status === "running" ? { status: "failed" as const } : {}) })));
      this.ended.add(id);
    }
    this.touch();
  }

  add(thread: string, kind: Entry["kind"], text: string): void {
    this.set(thread, [...this.thread(thread), { id: this.nextEntry++, kind, text }]);
  }

  /** The next streamed text starts a new message instead of growing the last one. */
  endTurn(thread: string): void {
    this.ended.add(thread);
  }

  stream(thread: string, chunk: string): void {
    const entries = this.thread(thread);
    const last = entries.at(-1);
    if (last?.kind === "agent" && !this.ended.delete(thread)) {
      this.set(thread, [...entries.slice(0, -1), { ...last, text: `${last.text}${chunk}`.slice(-maxText) }]);
    } else {
      this.ended.delete(thread);
      this.add(thread, "agent", chunk);
    }
  }

  tool(thread: string, callId: string, title: string | undefined, status: Entry["status"]): void {
    const entries = this.thread(thread);
    const index = entries.findLastIndex((entry) => entry.callId === callId);
    if (index < 0) {
      this.set(thread, [...entries, { id: this.nextEntry++, kind: "tool", callId, text: title ?? "Tool", status: status ?? "running" }]);
      return;
    }
    const current = entries[index]!;
    if ((title ?? current.text) === current.text && (status ?? current.status) === current.status) return;
    const next = [...entries];
    next[index] = { ...current, text: title ?? current.text, status: status ?? current.status };
    this.set(thread, next);
  }

  private set(thread: string, entries: Entry[]): void {
    this.entries.set(thread, entries.slice(-maxEntries));
    this.touch();
  }
}
