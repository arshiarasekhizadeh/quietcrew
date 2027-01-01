import type { ProviderUsage } from "../providers.ts";
import type { CrewTask } from "../scheduler.ts";
import type { CrewState } from "../state.ts";
import type { StoredRun } from "../store.ts";

export type { ApprovedPlan as Plan } from "../plan.ts";

export type AgentRole = {
  name: string;
  purpose: string;
  provider: string;
  model?: string;
  effort?: string;
  access: "read" | "edit";
  instructions?: string;
  fallback?: string;
  use?: string[];
};

export type ModelChoice = {
  provider: string;
  id: string;
  label?: string;
  efforts: string[];
};

export type ModelCatalog = Record<string, ModelChoice[]>;

/** Saved models per agent name. */
export type Presets = Record<string, Record<string, Pick<AgentRole, "provider" | "model" | "effort">>>;

export type UsageLimit = ProviderUsage;

export type ConnectionInfo = {
  name: string;
  about: string;
  kind: "mcp" | "script";
};

/** Something only the user can decide. */
export type Question = {
  id: string;
  /** The task that is asking, or "lead". */
  thread?: string;
  title: string;
  body: string;
  /** Offers "allow for this session". */
  remember?: boolean;
  respond(answer: "allow" | "always" | "deny"): void;
};

export type Backend = {
  /** Conversations, plus the change notifications for everything below. */
  readonly state: CrewState;
  tasks(): CrewTask[];
  leadName(): string;
  leadBusy(): boolean;
  queued(): number;
  send(text: string): void;
  message(task: string, text: string): void;
  /** Stops one task, or the lead's current reply. */
  stop(task?: string): Promise<void>;
  retry(task: string): void;
  diff(task: string): Promise<string>;
  accept(task: string): Promise<void>;
  reject(task: string): Promise<void>;
  /** Removes every task and its unaccepted work. Refuses while agents work. */
  clearBoard(): Promise<void>;
  onQuestion(handler: (question: Question) => void): void;
  team(): AgentRole[];
  updateTeam(team: AgentRole[]): Promise<void>;
  models(): ModelCatalog;
  presets(): Presets;
  savePreset(name: string): Promise<void>;
  setTheme(theme: string): Promise<void>;
  autoMode(): boolean;
  setAutoMode(enabled: boolean): Promise<void>;
  usage(): Promise<UsageLimit[]>;
  branch(): Promise<string>;
  connections(): ConnectionInfo[];
  importConnections(): Promise<string>;
  runs(): Promise<StoredRun[]>;
  restoreRun(run: StoredRun): Promise<void>;
  discardRun(run: StoredRun): Promise<void>;
  workflows(): Promise<string[]>;
  saveWorkflow(): Promise<string>;
  startWorkflow(name: string): Promise<void>;
  dispose(): Promise<void>;
};

export type AppProps = {
  backend: Backend;
  projectName?: string;
  initialTheme?: string;
  onExit?: () => void;
};
