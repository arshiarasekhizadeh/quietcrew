import { demoModelCatalog } from "../../src/demo.ts";
import type { Backend, ConnectionInfo, ModelCatalog, PermissionPresentation, UsageLimit } from "../../src/ui/types.ts";

export class TestBackend implements Backend {
  reply = "Hello from the fake agent.";
  sent: string[] = [];
  cancelled = false;
  disposed = false;
  usage?: () => Promise<UsageLimit[]>;
  run?: Backend["run"];
  diff?: Backend["diff"];
  apply?: Backend["apply"];
  discard?: Backend["discard"];
  summarize?: Backend["summarize"];
  permissionHandler?: (request: PermissionPresentation) => void;
  teamUpdates = 0;
  transcripts: Record<string, string> = {};
  agentSent: Array<{ agent: string; message: string }> = [];
  recovered: string[] = [];
  skipped: string[] = [];
  automatic = false;
  private waiting?: { resolve(value: string): void };

  constructor(reply?: string) {
    if (reply) this.reply = reply;
  }

  defer(): void {
    this.waiting = {
      resolve: (value) => {
        this.reply = value;
        this.waiting = undefined;
      },
    };
  }

  finish(value: string): void {
    this.waiting?.resolve(value);
  }

  async send(message: string, onChunk: (text: string) => void): Promise<string> {
    this.sent.push(message);
    const deferred = this.waiting;
    if (deferred) {
      await new Promise<void>((resolve) => {
        const original = deferred.resolve;
        deferred.resolve = (value) => {
          original(value);
          resolve();
        };
      });
    }
    onChunk(this.reply);
    return this.reply;
  }

  async cancel(): Promise<void> {
    this.cancelled = true;
  }

  async models(): Promise<ModelCatalog> {
    return demoModelCatalog;
  }

  agentTranscript(agent: string): string {
    return this.transcripts[agent] ?? "";
  }

  async sendToAgent(agent: string, message: string, onChunk: (text: string) => void): Promise<string> {
    this.agentSent.push({ agent, message });
    const reply = `${agent} reply: ${message}`;
    this.transcripts[agent] = `${this.transcripts[agent] ?? ""}${reply}`;
    onChunk(reply);
    return reply;
  }

  async recover(taskId: string): Promise<void> {
    this.recovered.push(taskId);
  }

  async skip(taskId: string): Promise<void> {
    this.skipped.push(taskId);
  }

  async updateTeam(): Promise<void> {
    this.teamUpdates += 1;
  }

  autoMode(): boolean {
    return this.automatic;
  }

  async setAutoMode(enabled: boolean): Promise<void> {
    this.automatic = enabled;
  }

  setPermissionHandler(handler: (request: PermissionPresentation) => void): void {
    this.permissionHandler = handler;
  }

  async connections(): Promise<ConnectionInfo[]> {
    return [{ name: "docs", about: "Test docs", kind: "mcp" }];
  }

  async dispose(): Promise<void> {
    this.disposed = true;
  }
}

export const planReply = `Three tasks.\n\n\`\`\`quietcrew-plan\n${JSON.stringify({
  title: "Test plan",
  tasks: [
    { id: "t1", title: "Edit", agent: "builder", mode: "edit", after: [], use: [], instructions: "Edit." },
  ],
})}\n\`\`\``;
