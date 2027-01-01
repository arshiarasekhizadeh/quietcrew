import type { CrewTask } from "../../src/scheduler.ts";
import { CrewState } from "../../src/state.ts";
import type { StoredRun } from "../../src/store.ts";
import type { AgentRole, Backend, Presets, Question } from "../../src/ui/types.ts";

export const testDiff = `diff --git a/one.ts b/one.ts
index 1111111..2222222 100644
--- a/one.ts
+++ b/one.ts
@@ -1,2 +1,2 @@
 const keep = 1;
-const old = 2;
+const fresh = 2;
diff --git a/two.ts b/two.ts
new file mode 100644
index 0000000..3333333
--- /dev/null
+++ b/two.ts
@@ -0,0 +1 @@
+const second = 3;
`;

/** Records what the UI asks for. Nothing here starts a process. */
export class TestBackend implements Backend {
  readonly state = new CrewState();
  calls: string[] = [];
  board: CrewTask[] = [];
  busy = false;
  automatic = false;
  saved: Presets = {};
  stored: StoredRun[] = [];
  ask?: (question: Question) => void;
  failure?: string;
  agents: AgentRole[] = [
    { name: "lead", purpose: "Coordinates", provider: "claude", model: "opus", effort: "high", access: "read", use: [] },
    { name: "builder", purpose: "Builds", provider: "codex", model: "astra", effort: "high", access: "edit", use: [], instructions: "Line one\nLine two" },
  ];

  task(id: string, state: CrewTask["state"], extra: Partial<CrewTask> = {}): void {
    this.board = [...this.board.filter((task) => task.id !== id), {
      id, state, title: `Title ${id}`, agent: "builder", mode: "edit", after: [], use: [], instructions: "Do it",
      changes: state === "review" ? { files: 2, added: 2, removed: 1 } : undefined, ...extra,
    }];
    this.state.touch();
  }

  private record(call: string): void {
    this.calls.push(call);
    if (this.failure) throw new Error(this.failure);
    this.state.touch();
  }

  tasks = () => this.board;
  leadName = () => "lead";
  leadBusy = () => this.busy;
  queued = () => 0;
  send(text: string) { this.record(`send ${text}`); this.state.add("lead", "you", text); }
  message(task: string, text: string) { this.record(`message ${task} ${text}`); }
  async stop(task?: string) { this.record(`stop ${task ?? "lead"}`); }
  retry(task: string) { this.record(`retry ${task}`); }
  async diff() { return testDiff; }
  async accept(task: string) { this.record(`accept ${task}`); this.task(task, "accepted"); }
  async reject(task: string) { this.record(`reject ${task}`); this.task(task, "rejected"); }
  async clearBoard() { this.record("clearBoard"); this.board = []; }
  onQuestion(handler: (question: Question) => void) { this.ask = handler; }
  team = () => this.agents;
  async updateTeam(team: AgentRole[]) { this.record("updateTeam"); this.agents = team; }
  models = () => ({
    claude: [{ provider: "claude", id: "opus", label: "Opus", efforts: ["low", "high"] }],
    codex: [{ provider: "codex", id: "astra", label: "Astra", efforts: ["low", "high"] }],
    antigravity: [{ provider: "antigravity", id: "gemini-4-neon", label: "Gemini Neon", efforts: ["low", "high"] }],
  });
  presets = () => this.saved;
  async savePreset(name: string) { this.record(`savePreset ${name}`); }
  async setTheme(theme: string) { this.record(`theme ${theme}`); }
  autoMode = () => this.automatic;
  async setAutoMode(enabled: boolean) { this.automatic = enabled; this.record(`auto ${enabled}`); }
  async usage() { return [{ provider: "claude", label: "Week", percentRemaining: 60 }]; }
  async branch() { return "main"; }
  connections = () => [{ name: "docs", about: "Test docs", kind: "mcp" as const }];
  async importConnections() { this.record("import"); return "1 imported"; }
  async runs() { return this.stored; }
  async restoreRun(run: StoredRun) { this.record(`restore ${run.id}`); }
  async discardRun(run: StoredRun) { this.record(`discard ${run.id}`); this.stored = []; }
  async workflows() { return ["nightly"]; }
  async saveWorkflow() { this.record("saveWorkflow"); return "saved"; }
  async startWorkflow(name: string) { this.record(`workflow ${name}`); }
  async dispose() {}
}
