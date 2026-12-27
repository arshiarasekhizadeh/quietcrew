import { demoModelCatalog } from "../../src/demo.ts";
import type { Backend, ConnectionInfo, ModelCatalog, UsageLimit } from "../../src/ui/types.ts";

export class TestBackend implements Backend {
  reply = "Hello from the fake agent.";
  sent: string[] = [];
  cancelled = false;
  disposed = false;
  usage?: () => Promise<UsageLimit[]>;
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
