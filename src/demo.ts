import { AcpSession } from "./acp.ts";
import { Scheduler, type ScheduledTask } from "./scheduler.ts";
import type { AgentRole, Backend, ConnectionInfo, ModelCatalog, Plan, UsageLimit } from "./ui/types.ts";
import { sanitizeText } from "./sanitize.ts";

export const demoModelCatalog: ModelCatalog = {
  claude: [
    { provider: "claude", id: "fake/claude", efforts: ["low", "high"] },
    { provider: "claude", id: "fake/claude-review", efforts: ["low", "high"] },
  ],
  codex: [
    { provider: "codex", id: "fake/codex", efforts: ["low", "medium", "high"] },
    { provider: "codex", id: "fake/codex-fast", efforts: ["medium"] },
  ],
  antigravity: [
    { provider: "antigravity", id: "fake/gemini", efforts: ["low", "high"] },
  ],
  opencode: [
    { provider: "opencode", id: "fake/opencode", efforts: ["default"] },
    { provider: "opencode", id: "fake/local", efforts: ["default"] },
  ],
};

export const demoTeam: AgentRole[] = [
  { name: "lead", purpose: "Coordinates the crew", provider: "claude", model: "fake/claude", effort: "high", access: "read", status: "idle" },
  { name: "builder", purpose: "General code", provider: "codex", model: "fake/codex", effort: "high", access: "edit", status: "idle" },
  { name: "gameplay", purpose: "Game code", provider: "codex", model: "fake/codex", effort: "high", access: "edit", status: "idle" },
  { name: "artist", purpose: "Shaders and effects", provider: "antigravity", model: "fake/gemini", effort: "high", access: "read", status: "idle" },
  { name: "reviewer", purpose: "Reviews the result", provider: "claude", model: "fake/claude-review", effort: "high", access: "read", status: "idle" },
  { name: "scout", purpose: "Research", provider: "opencode", model: "fake/opencode", effort: "default", access: "read", status: "idle" },
];

export const demoPlan: Plan = {
  title: "Double jump with landing dust",
  tasks: [
    { id: "t1", title: "Double jump", agent: "gameplay", mode: "edit", after: [], use: [], instructions: "Add a double jump." },
    { id: "t2", title: "Landing dust", agent: "artist", mode: "read", after: ["t1"], use: [], instructions: "Describe the landing dust change." },
    { id: "t3", title: "Review both", agent: "reviewer", mode: "read", after: ["t2"], use: [], instructions: "Review both changes." },
  ],
};

export function demoPlanBlock(): string {
  return `Three tasks. Dust waits for the jump event.\n\n\`\`\`quietcrew-plan\n${JSON.stringify(demoPlan, null, 2)}\n\`\`\``;
}

export class DemoBackend implements Backend {
  private onChunk?: (text: string) => void;
  private activeScheduler?: Scheduler;
  private automatic = false;
  private readonly transcripts = new Map<string, string>();

  private constructor(
    private readonly session: AcpSession,
    private readonly cwd: string,
    private readonly stderrPath: string,
  ) {}

  static async start(cwd: string, stderrPath: string): Promise<DemoBackend> {
    const bun = Bun.which("bun");
    if (!bun) throw new Error("Bun is required for the demo");
    const fakeAgent = new URL("../test/fake-agent.ts", import.meta.url).pathname;
    let backend: DemoBackend | undefined;
    const session = await AcpSession.start({
      command: [bun, fakeAgent],
      cwd,
      env: { QUIETCREW_FAKE_SCRIPT: "valid-plan" },
      stderrPath,
      onPermission: () => "deny",
      onUpdate: ({ update }) => {
        if (update.sessionUpdate === "agent_message_chunk" && update.content.type === "text") {
          backend?.onChunk?.(update.content.text);
        }
      },
    });
    await session.listOptions();
    await session.newSession();
    await session.configure({ mode: "default", model: "fake/claude", effort: "high" });
    backend = new DemoBackend(session, cwd, stderrPath);
    return backend;
  }

  async send(message: string, onChunk: (text: string) => void): Promise<string> {
    let reply = "";
    this.onChunk = (chunk: string) => {
      reply += chunk;
      this.appendTranscript("lead", chunk);
      onChunk(chunk);
    };
    try {
      await this.session.prompt(message);
      return reply;
    } finally {
      this.onChunk = undefined;
    }
  }

  async sendToAgent(_agent: string, message: string, onChunk: (text: string) => void): Promise<string> {
    return this.send(message, onChunk);
  }

  async cancel(): Promise<void> {
    if (this.activeScheduler) this.activeScheduler.stop();
    else await this.session.cancel();
  }

  async run(plan: Plan, onChange: (tasks: ScheduledTask[]) => void): Promise<ScheduledTask[]> {
    const bun = Bun.which("bun");
    if (!bun) throw new Error("Bun is required for the demo");
    const fakeAgent = new URL("../test/fake-agent.ts", import.meta.url).pathname;
    const scheduler = new Scheduler(plan, {
      goal: plan.title,
      agentInstructions: Object.fromEntries(demoTeam.map((agent) => [agent.name, agent.purpose])),
      maxParallel: 3,
      onChange,
      run: async ({ task, prompt }) => {
        this.appendTranscript(task.agent, `\n\n${task.id} · ${task.title}\n`);
        const session = await AcpSession.start({
          command: [bun, fakeAgent],
          cwd: this.cwd,
          env: { QUIETCREW_FAKE_SCRIPT: task.mode === "edit" ? "edit" : "normal" },
          stderrPath: this.stderrPath,
          onPermission: () => "deny",
        });
        try {
          await session.newSession();
          await session.configure({ mode: "default", model: "fake/claude", effort: "high" });
          let result = "";
          await session.prompt(prompt);
          const output = result || `${task.title} completed by the fake agent.`;
          this.appendTranscript(task.agent, output);
          return output;
        } finally {
          await session.dispose();
        }
      },
    });
    this.activeScheduler = scheduler;
    try {
      await scheduler.start();
      return scheduler.snapshot();
    } finally {
      this.activeScheduler = undefined;
    }
  }

  async models(): Promise<ModelCatalog> {
    return demoModelCatalog;
  }

  autoMode(): boolean {
    return this.automatic;
  }

  async setAutoMode(enabled: boolean): Promise<void> {
    this.automatic = enabled;
  }

  agentTranscript(agent: string): string {
    return this.transcripts.get(agent) ?? "";
  }

  private appendTranscript(agent: string, text: string): void {
    const combined = `${this.transcripts.get(agent) ?? ""}${text}`;
    this.transcripts.set(agent, combined.slice(-100_000));
  }

  async connections(): Promise<ConnectionInfo[]> {
    return [
      { name: "docs", about: "Demo documentation MCP server", kind: "mcp" },
      { name: "build", about: "Demo build script", kind: "script" },
    ];
  }

  async importConnections(): Promise<ConnectionInfo[]> {
    return [{ name: "imported-docs", about: "Credential-free imported demo server", kind: "mcp", warning: "Review before enabling" }];
  }

  async usage(): Promise<UsageLimit[]> {
    return [
      { provider: "claude", label: "Claude demo quota", percentRemaining: 73, remaining: 73, limit: 100, unit: "%", resetText: "resets in 42 min" },
      { provider: "codex", label: "Codex demo quota", percentRemaining: 41, remaining: 41, limit: 100, unit: "%", resetText: "resets tomorrow" },
      { provider: "antigravity", label: "Antigravity demo credits", remaining: 8250, limit: 10000, unit: "credits", resetText: "resets in 3 days" },
      { provider: "opencode", label: "OpenCode", error: "not reported" },
    ];
  }

  async dispose(): Promise<void> {
    await this.session.dispose();
  }
}

export function cleanDemoText(text: string): string {
  return sanitizeText(text);
}
