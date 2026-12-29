import * as acp from "@agentclientprotocol/sdk";
import type {
  ClientConnection,
  ClientContext,
} from "@agentclientprotocol/sdk";
import type {
  InitializeResponse,
  McpServer,
  NewSessionResponse,
  PromptResponse,
  RequestPermissionRequest,
  RequestPermissionResponse,
  SessionConfigOption,
  SessionNotification,
  SessionOptionsResponse,
  ToolCall,
  ToolCallUpdate,
} from "@agentclientprotocol/sdk";
import { appendFile, chmod, mkdir, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, resolve } from "node:path";
import nodeProcess from "node:process";

export type PermissionDecision = "allow" | "deny";
export type SessionConfig = {
  mode?: string;
  model?: string;
  effort?: string;
  skipModeSet?: boolean;
};

export type AcpSessionOptions = {
  command: string[];
  cwd: string;
  env?: Record<string, string>;
  stderrPath: string;
  mcpServers?: McpServer[];
  onPermission: (
    request: RequestPermissionRequest,
    knownToolCall: ToolCallUpdate | undefined,
  ) => Promise<PermissionDecision> | PermissionDecision;
  onUpdate?: (notification: SessionNotification) => void;
  redactions?: string[];
};

const cancelOutcome = (): RequestPermissionResponse => ({
  outcome: { outcome: "cancelled" },
});

function selectedOutcome(
  request: RequestPermissionRequest,
  decision: PermissionDecision,
): RequestPermissionResponse {
  if (decision === "deny") {
    const option = request.options.find((item) => item.kind === "reject_once");
    return option
      ? { outcome: { outcome: "selected", optionId: option.optionId } }
      : cancelOutcome();
  }

  const option = request.options.find((item) => item.kind === "allow_once");
  if (!option) {
    throw new Error("The agent did not offer an allow-once permission option");
  }
  return { outcome: { outcome: "selected", optionId: option.optionId } };
}

function optionCategory(option: SessionConfigOption): string {
  return option.category ?? option.id;
}

export function findConfigOption(
  options: SessionConfigOption[],
  kind: "mode" | "model" | "thought_level",
): SessionConfigOption | undefined {
  const category = options.find((option) => optionCategory(option) === kind);
  if (category) return category;

  const ids =
    kind === "thought_level"
      ? ["thought_level", "reasoning_effort", "effort"]
      : [kind];
  return options.find((option) => ids.includes(option.id));
}

export class AcpSession {
  readonly cwd: string;
  readonly pid: number;

  private readonly process: Bun.Subprocess<"pipe", "pipe", "pipe">;
  private readonly connection: ClientConnection;
  private readonly agent: ClientContext;
  private readonly initialization: InitializeResponse;
  private readonly onUpdate?: (notification: SessionNotification) => void;
  private readonly toolCalls = new Map<string, ToolCallUpdate>();
  private readonly waitingPermissions = new Set<() => void>();
  private readonly permissionToolIds = new Set<string>();
  private readonly stderrLines: string[] = [];
  private readonly stderrPath: string;
  private readonly redactions: string[];
  private stderrWrite = Promise.resolve();
  private sessionId?: string;
  private configOptions: SessionConfigOption[] = [];
  private currentMode?: string;
  private closed = false;

  private constructor(
    process: Bun.Subprocess<"pipe", "pipe", "pipe">,
    connection: ClientConnection,
    agent: ClientContext,
    initialization: InitializeResponse,
    options: AcpSessionOptions,
  ) {
    this.process = process;
    this.pid = process.pid;
    this.connection = connection;
    this.agent = agent;
    this.initialization = initialization;
    this.cwd = options.cwd;
    this.stderrPath = options.stderrPath;
    this.redactions = [...new Set((options.redactions ?? []).filter((value) => value.length > 0))];
    this.onUpdate = options.onUpdate;
  }

  static async start(options: AcpSessionOptions): Promise<AcpSession> {
    if (!isAbsolute(options.cwd)) {
      throw new Error("The ACP working directory must be absolute");
    }
    await mkdir(dirname(options.stderrPath), { recursive: true, mode: 0o700 });
    await writeFile(options.stderrPath, "", { mode: 0o600 });
    await chmod(options.stderrPath, 0o600);

    const env = Object.fromEntries(
      [...Object.entries(process.env), ...Object.entries(options.env ?? {})].filter(
        (entry): entry is [string, string] => typeof entry[1] === "string",
      ),
    );
    delete env.CLAUDECODE;
    const child = Bun.spawn(options.command, {
      cwd: options.cwd,
      env,
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
      detached: true,
    });

    let session: AcpSession | undefined;
    const input = new WritableStream<Uint8Array>({
      write(chunk) {
        child.stdin.write(chunk);
      },
      close() {
        child.stdin.end();
      },
    });
    const stream = acp.ndJsonStream(input, child.stdout);
    const app = acp
      .client({ name: "quietcrew" })
      .onRequest(
        acp.methods.client.session.requestPermission,
        async ({ params }) => {
          if (!session) return cancelOutcome();
          return session.handlePermission(params, options.onPermission);
        },
      )
      .onNotification(acp.methods.client.session.update, ({ params }) => {
        session?.handleUpdate(params);
      });

    try {
      const connection = app.connect(stream);
      const agent = connection.agent;
      const initialization = await agent.request(
        acp.methods.agent.initialize,
        {
          protocolVersion: acp.PROTOCOL_VERSION,
          clientCapabilities: {},
          clientInfo: { name: "quietcrew", version: "0.1.0" },
        },
        { cancellationSignal: AbortSignal.timeout(20_000) },
      );
      session = new AcpSession(
        child,
        connection,
        agent,
        initialization,
        options,
      );
      void session.captureStderr();
      return session;
    } catch (error) {
      await terminateGroup(child);
      throw error;
    }
  }

  get id(): string | undefined {
    return this.sessionId;
  }

  get capabilities(): InitializeResponse["agentCapabilities"] {
    return this.initialization.agentCapabilities;
  }

  async quotaStatus(): Promise<unknown | undefined> {
    const capabilities = this.initialization.agentCapabilities as { quota?: boolean } | undefined;
    if (!capabilities?.quota) return undefined;
    return this.agent.request("quota/status", {});
  }

  get modelOptions(): { id: string; label: string }[] {
    const model = findConfigOption(this.configOptions, "model");
    return model && model.type === "select"
      ? selectEntries(model).map((item) => ({ id: item.value, label: item.name }))
      : [];
  }

  get models(): string[] {
    return this.modelOptions.map((model) => model.id);
  }

  get efforts(): string[] {
    const effort = findConfigOption(this.configOptions, "thought_level");
    return effort && effort.type === "select" ? selectValues(effort) : [];
  }

  get selectedConfig(): { mode?: string; model?: string; effort?: string } {
    const mode = findConfigOption(this.configOptions, "mode");
    const model = findConfigOption(this.configOptions, "model");
    const effort = findConfigOption(this.configOptions, "thought_level");
    return {
      mode: currentValue(mode) ?? this.currentMode,
      model: currentValue(model),
      effort: currentValue(effort),
    };
  }

  async listOptions(): Promise<SessionOptionsResponse | undefined> {
    if (!this.capabilities?.sessionCapabilities?.options) return undefined;
    const response = await this.agent.request(
      acp.methods.agent.session.options,
      { cwd: this.cwd },
      { cancellationSignal: AbortSignal.timeout(20_000) },
    );
    this.configOptions = response.configOptions ?? [];
    this.currentMode = response.modes?.currentModeId;
    return response;
  }

  async newSession(mcpServers: McpServer[] = []): Promise<NewSessionResponse> {
    const response = await this.agent.request(
      acp.methods.agent.session.new,
      { cwd: this.cwd, mcpServers },
      { cancellationSignal: AbortSignal.timeout(30_000) },
    );
    this.sessionId = response.sessionId;
    this.configOptions = response.configOptions ?? this.configOptions;
    this.currentMode = response.modes?.currentModeId ?? this.currentMode;
    return response;
  }

  /** Reopens an earlier session with everything it remembers. False when the provider cannot, so a new one is needed. */
  async resumeSession(sessionId: string, mcpServers: McpServer[] = []): Promise<boolean> {
    if (!this.capabilities?.sessionCapabilities?.resume) return false;
    const response = await this.agent.request(
      acp.methods.agent.session.resume,
      { sessionId, cwd: this.cwd, mcpServers },
      { cancellationSignal: AbortSignal.timeout(30_000) },
    ).catch(() => undefined);
    // Without its options the mode could not be verified before the first prompt.
    if (!response?.configOptions) return false;
    this.sessionId = sessionId;
    this.configOptions = response.configOptions;
    this.currentMode = response.modes?.currentModeId ?? this.currentMode;
    return true;
  }

  async configure(config: SessionConfig): Promise<void> {
    if (!this.sessionId) throw new Error("Create the ACP session first");

    const mode = findConfigOption(this.configOptions, "mode");
    if (config.mode && mode && !config.skipModeSet) {
      await this.setConfig(mode.id, config.mode, "mode");
    } else if (config.mode && this.currentMode !== undefined && !config.skipModeSet) {
      await this.agent.request(acp.methods.agent.session.setMode, {
        sessionId: this.sessionId,
        modeId: config.mode,
      });
      this.currentMode = config.mode;
    }

    const actualMode =
      currentValue(findConfigOption(this.configOptions, "mode")) ?? this.currentMode;
    if (config.mode && actualMode !== config.mode) {
      await this.dispose();
      throw new Error(
        `Unsafe mode: expected ${config.mode}, received ${actualMode ?? "none"}; no prompt was sent`,
      );
    }

    if (config.model) {
      const model = findConfigOption(this.configOptions, "model");
      if (!model) throw new Error("Choose a model: this provider has no model option");
      const wanted = splitModelId(config.model, this.models);
      await this.setConfig(model.id, wanted.model, "model");
      config = { ...config, effort: config.effort ?? wanted.effort };
    }
    if (config.effort) {
      const effort = findConfigOption(this.configOptions, "thought_level");
      if (!effort) throw new Error("Choose an effort: this provider has no effort option");
      await this.setConfig(effort.id, config.effort, "effort");
    }
  }

  async prompt(text: string): Promise<PromptResponse> {
    return this.promptContent([{ type: "text", text }]);
  }

  async promptContent(prompt: acp.ContentBlock[]): Promise<PromptResponse> {
    if (!this.sessionId) throw new Error("Create the ACP session first");
    return this.agent.request(acp.methods.agent.session.prompt, {
      sessionId: this.sessionId,
      prompt,
    });
  }

  async cancel(): Promise<void> {
    for (const cancel of [...this.waitingPermissions]) cancel();
    if (!this.sessionId || this.closed) return;
    await this.agent.notify(acp.methods.agent.session.cancel, {
      sessionId: this.sessionId,
    });
  }

  async dispose(): Promise<void> {
    if (this.closed) return;
    try {
      await this.cancel();
    } catch {
      // The process may already have exited.
    }
    this.closed = true;
    this.connection.close();
    this.process.stdin.end();
    const exited = await Promise.race([
      this.process.exited.then(() => true),
      Bun.sleep(5_000).then(() => false),
    ]);
    if (!exited) await terminateGroup(this.process);
    await this.stderrWrite;
  }

  wasPermissionRequested(toolCallId: string): boolean {
    return this.permissionToolIds.has(toolCallId);
  }

  lastStderrLines(count = 20): string[] {
    return this.stderrLines.slice(-count);
  }

  private async setConfig(
    configId: string,
    value: string,
    label: "mode" | "model" | "effort",
  ): Promise<void> {
    if (!this.sessionId) throw new Error("Create the ACP session first");
    const response = await this.agent.request(
      acp.methods.agent.session.setConfigOption,
      { sessionId: this.sessionId, configId, value },
    );
    this.configOptions = response.configOptions;
    const actual = currentValue(findConfigOption(this.configOptions, label === "effort" ? "thought_level" : label));
    if (actual !== value) {
      if (label === "mode") {
        await this.dispose();
        throw new Error(
          `Unsafe mode: expected ${value}, received ${actual ?? "none"}; no prompt was sent`,
        );
      }
      throw new Error(`Could not set ${label} to ${value}; received ${actual ?? "none"}`);
    }
  }

  private async handlePermission(
    request: RequestPermissionRequest,
    decide: AcpSessionOptions["onPermission"],
  ): Promise<RequestPermissionResponse> {
    this.permissionToolIds.add(request.toolCall.toolCallId);
    const known = this.toolCalls.get(request.toolCall.toolCallId);
    const merged = { ...known, ...request.toolCall };
    this.toolCalls.set(request.toolCall.toolCallId, merged);

    let cancel!: () => void;
    const cancelled = new Promise<RequestPermissionResponse>((resolveCancel) => {
      cancel = () => resolveCancel(cancelOutcome());
    });
    this.waitingPermissions.add(cancel);
    try {
      const decision = Promise.resolve(decide(request, merged)).then((choice) =>
        selectedOutcome(request, choice),
      );
      return await Promise.race([decision, cancelled]);
    } finally {
      this.waitingPermissions.delete(cancel);
    }
  }

  private handleUpdate(notification: SessionNotification): void {
    const update = notification.update;
    if (update.sessionUpdate === "tool_call") {
      const call = update as ToolCall & { sessionUpdate: "tool_call" };
      const { sessionUpdate: _sessionUpdate, ...toolCall } = call;
      this.toolCalls.set(call.toolCallId, {
        ...this.toolCalls.get(call.toolCallId),
        ...toolCall,
      });
    } else if (update.sessionUpdate === "tool_call_update") {
      this.toolCalls.set(update.toolCallId, {
        ...this.toolCalls.get(update.toolCallId),
        ...update,
      });
    } else if (update.sessionUpdate === "current_mode_update") {
      this.currentMode = update.currentModeId;
    } else if (update.sessionUpdate === "config_option_update") {
      this.configOptions = update.configOptions;
    }
    this.onUpdate?.(notification);
  }

  private async captureStderr(): Promise<void> {
    const decoder = new TextDecoder();
    let pending = "";
    let secretTail = "";
    const retained = Math.max(0, ...this.redactions.map((secret) => secret.length - 1));
    try {
      for await (const chunk of this.process.stderr) {
        secretTail = redactSecrets(secretTail + decoder.decode(chunk, { stream: true }), this.redactions);
        const readyLength = Math.max(0, secretTail.length - retained);
        const text = secretTail.slice(0, readyLength);
        secretTail = secretTail.slice(readyLength);
        pending += text;
        const lines = pending.split(/\r?\n/);
        pending = lines.pop() ?? "";
        this.stderrLines.push(...lines);
        if (this.stderrLines.length > 200) {
          this.stderrLines.splice(0, this.stderrLines.length - 200);
        }
        this.stderrWrite = this.stderrWrite.then(() =>
          appendFile(this.stderrPath, text, { mode: 0o600 }),
        );
      }
      pending += secretTail + decoder.decode();
      if (pending) {
        const safePending = redactSecrets(pending, this.redactions);
        this.stderrLines.push(safePending);
        this.stderrWrite = this.stderrWrite.then(() =>
          appendFile(this.stderrPath, safePending, { mode: 0o600 }),
        );
      }
    } catch {
      // Process teardown can close stderr while the connection is shutting down.
    }
  }
}

/** Antigravity's CLI lists `model-effort` names, but its sessions take the model and the effort separately. */
export function splitModelId(id: string, models: string[]): { model: string; effort?: string } {
  const match = /^(.+)-(low|medium|high|xhigh)$/.exec(id);
  return match && !models.includes(id) && models.includes(match[1]!)
    ? { model: match[1]!, effort: match[2] }
    : { model: id };
}

function currentValue(option: SessionConfigOption | undefined): string | undefined {
  if (!option || option.type !== "select") return undefined;
  return option.currentValue;
}

function selectEntries(option: SessionConfigOption & { type: "select" }) {
  return option.options.flatMap((item) => "options" in item ? item.options : [item]);
}

function selectValues(option: SessionConfigOption & { type: "select" }): string[] {
  return selectEntries(option).map((item) => item.value);
}

async function terminateGroup(
  child: Bun.Subprocess<"pipe", "pipe", "pipe">,
): Promise<void> {
  if (child.exitCode !== null) return;
  signalGroup(child.pid, "SIGTERM");
  const terminated = await Promise.race([
    child.exited.then(() => true),
    Bun.sleep(3_000).then(() => false),
  ]);
  if (groupExists(child.pid)) {
    signalGroup(child.pid, "SIGKILL");
    await Bun.sleep(50);
  }
  if (!terminated && child.exitCode === null) await child.exited;
}

function groupExists(pid: number): boolean {
  try {
    nodeProcess.kill(-pid, 0);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") return false;
    throw error;
  }
}

function signalGroup(pid: number, signal: "SIGTERM" | "SIGKILL"): void {
  try {
    nodeProcess.kill(-pid, signal);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
  }
}

export function redactSecrets(text: string, secrets: string[]): string {
  return [...secrets].filter(Boolean).sort((a, b) => b.length - a.length).reduce(
    (safe, secret) => safe.replaceAll(secret, "[redacted]"),
    text,
  );
}

export function absoluteCwd(path: string): string {
  return resolve(path);
}
