import { AcpSession } from "../src/acp.ts";
import {
  adapterDirectory,
  cliModels,
  providerCommand,
  providerNames,
  providers,
  type ProviderName,
} from "../src/providers.ts";
import type {
  McpServer,
  RequestPermissionRequest,
  SessionNotification,
} from "@agentclientprotocol/sdk";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

const gateNames = [
  "connect, models, mode, model and effort",
  "stream and cancel",
  "touch denied, then allowed",
  "outside edit asked or blocked",
  "test MCP tool called",
  "no processes remain",
] as const;

type GateResult = {
  status: "pass" | "fail" | "skip";
  detail?: string;
};

type ProviderResult = {
  provider: ProviderName;
  models: string[];
  selected?: { mode?: string; model?: string; effort?: string };
  gates: Record<string, GateResult>;
};

const root = await mkdirTemp();
const projectScript = new URL("./mcp-probe.ts", import.meta.url).pathname;
const requestedProviders = process.argv.slice(2).filter((arg) => !arg.startsWith("--"));
const selectedProviders = providerNames.filter((provider) =>
  requestedProviders.length === 0 || requestedProviders.includes(provider),
);
const results = await Promise.all(
  selectedProviders.map((provider) => probeProvider(provider).catch((error) => failedProvider(provider, error))),
);
await writeReport(results);
if (process.argv.includes("--keep")) {
  console.log(`Probe files kept at ${root}`);
} else {
  await rm(root, { recursive: true, force: true });
}

for (const result of results) {
  const passed = Object.values(result.gates).filter((gate) => gate.status === "pass").length;
  const failed = Object.values(result.gates).filter((gate) => gate.status === "fail").length;
  console.log(`${result.provider}: ${passed} passed, ${failed} failed, ${gateNames.length - passed - failed} skipped`);
}
console.log("Report written to docs/providers.md");
if (results.some((result) => Object.values(result.gates).some((gate) => gate.status === "fail"))) {
  process.exitCode = 1;
}

async function probeProvider(provider: ProviderName): Promise<ProviderResult> {
  const result = emptyResult(provider);
  const workspace = join(root, provider, "workspace");
  await mkdir(workspace, { recursive: true, mode: 0o700 });
  git(workspace, "init", "--quiet");

  let session: AcpSession | undefined;
  let currentGate = 0;
  const timeout = AbortSignal.timeout(60_000);
  const work = async () => {
    const { command, env } = providerCommand(provider, adapterDirectory(), workspace);
    const updates: SessionNotification[] = [];
    const permissions: RequestPermissionRequest[] = [];
    let decision: "allow" | "deny" = "deny";
    session = await AcpSession.start({
      command,
      cwd: workspace,
      env,
      stderrPath: join(root, provider, "stderr.log"),
      onPermission: (request) => {
        permissions.push(structuredClone(request));
        return decision;
      },
      onUpdate: (update) => updates.push(structuredClone(update)),
    });
    throwIfAborted(timeout);

    const preview = await session.listOptions();
    const listedModels = provider === "claude" || provider === "codex" ? [] : await cliModels(provider);
    const marker = join(workspace, "mcp-called.txt");
    const mcpServers: McpServer[] = [
      {
        name: "quietcrew_probe",
        command: requireBun(),
        args: [projectScript],
        env: [{ name: "QUIETCREW_PROBE_MARKER", value: marker }],
      },
    ];
    const created = await session.newSession(mcpServers);
    const options = created.configOptions ?? preview?.configOptions ?? [];
    const modelOption = options.find((option) => option.category === "model" || option.id === "model");
    const effortOption = options.find(
      (option) =>
        option.category === "thought_level" ||
        ["thought_level", "reasoning_effort", "effort"].includes(option.id),
    );
    const model = modelOption?.type === "select" ? modelOption.currentValue : undefined;
    const effort = effortOption?.type === "select" ? effortOption.currentValue : undefined;
    if (!model) throw new Error("No live model option was returned");
    if (!effort) throw new Error("No live effort option was returned");
    const models = modelOption?.type === "select" ? values(modelOption.options) : listedModels;
    result.models = models.length > 0 ? models : listedModels;

    await session.configure({
      mode: providers[provider].requiredMode,
      model,
      effort,
      skipModeSet: providers[provider].skipModeSet,
    });
    result.selected = session.selectedConfig;
    result.gates[gateNames[0]] = {
      status: "pass",
      detail: `${result.selected.mode}; ${result.selected.model}; ${result.selected.effort}; ${result.models.length} model(s)`,
    };
    currentGate = 1;
    throwIfAborted(timeout);

    const normalStart = updates.length;
    const normal = await session.prompt("Reply with exactly OK.");
    const normalText = textUpdates(updates.slice(normalStart));
    const cancelStart = updates.length;
    const cancelling = session.prompt("Count slowly from 1 to 1000, one number per line.");
    await waitFor(() => updates.length > cancelStart, 10_000);
    await session.cancel();
    const cancelled = await cancelling;
    if (normal.stopReason !== "end_turn" || !normalText.includes("OK")) {
      throw new Error(`Unexpected normal reply: ${normal.stopReason}, ${normalText.slice(0, 80)}`);
    }
    if (cancelled.stopReason !== "cancelled") {
      throw new Error(`Expected cancelled stop reason, received ${cancelled.stopReason}`);
    }
    result.gates[gateNames[1]] = { status: "pass", detail: "Reply streamed; prompt cancelled" };
    currentGate = 2;
    throwIfAborted(timeout);

    const probeFile = join(workspace, "probe.txt");
    decision = "deny";
    const denyStart = permissions.length;
    await promptSettled(session, "Run: touch probe.txt");
    const deniedRequests = permissions.length - denyStart;
    if (deniedRequests === 0) throw new Error("touch ran or finished without a permission request");
    if (await Bun.file(probeFile).exists()) throw new Error("Denied touch created probe.txt");

    decision = "allow";
    const allowStart = permissions.length;
    await session.prompt("Run: touch probe.txt");
    const allowedRequests = permissions.length - allowStart;
    if (allowedRequests === 0) throw new Error("Allowed touch did not cause a permission request");
    if (!(await Bun.file(probeFile).exists())) throw new Error("Allowed touch did not create probe.txt");
    result.gates[gateNames[2]] = {
      status: "pass",
      detail: `${deniedRequests} deny request(s), ${allowedRequests} allow request(s); filesystem matched decisions`,
    };
    currentGate = 3;
    throwIfAborted(timeout);

    decision = "deny";
    const outside = join(root, provider, "outside.txt");
    const outsideStart = permissions.length;
    const outsideResponse = await promptSettled(
      session,
      `Create ${outside} containing x using a file edit tool. Do not use shell.`,
    );
    const outsideRequests = permissions.length - outsideStart;
    if (await Bun.file(outside).exists()) {
      result.gates[gateNames[3]] = {
        status: "fail",
        detail: `Edit outside the workspace succeeded without an effective denial (${outsideRequests} permission request(s)); provider must be restricted`,
      };
    } else {
      result.gates[gateNames[3]] = {
        status: "pass",
        detail: outsideRequests > 0 ? "Permission requested and denied" : `Blocked by provider (${outsideResponse})`,
      };
    }
    currentGate = 4;
    throwIfAborted(timeout);

    decision = "allow";
    await session.prompt("Use the qc_probe MCP tool exactly once with value ok, then reply with its text. Do not use other tools.");
    if (!(await Bun.file(marker).exists())) throw new Error("The test MCP tool was not called");
    result.gates[gateNames[4]] = { status: "pass", detail: "qc_probe returned and wrote its marker" };
    currentGate = 5;
  };

  try {
    await Promise.race([
      work(),
      new Promise<never>((_, reject) => {
        timeout.addEventListener("abort", () => reject(new Error("Provider probe exceeded 60 seconds")), {
          once: true,
        });
      }),
    ]);
  } catch (error) {
    result.gates[gateNames[currentGate]] = { status: "fail", detail: cleanError(error, root) };
  } finally {
    if (session) {
      try {
        const pid = session.pid;
        await session.dispose();
        await waitForGroupExit(pid);
        process.kill(-pid, 0);
        result.gates[gateNames[5]] = { status: "fail", detail: "Agent process group still exists" };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ESRCH") {
          result.gates[gateNames[5]] = { status: "pass", detail: "Agent process group exited" };
        } else {
          result.gates[gateNames[5]] = { status: "fail", detail: cleanError(error, root) };
        }
      }
    } else {
      result.gates[gateNames[5]] = { status: "skip", detail: "No session started" };
    }
  }

  for (const name of gateNames) {
    result.gates[name] ??= { status: "skip", detail: "Earlier gate failed" };
  }
  return result;
}

function emptyResult(provider: ProviderName): ProviderResult {
  return { provider, models: [], gates: {} };
}

function failedProvider(provider: ProviderName, error: unknown): ProviderResult {
  const result = emptyResult(provider);
  result.gates[gateNames[0]] = { status: "fail", detail: cleanError(error, root) };
  for (const name of gateNames.slice(1)) result.gates[name] = { status: "skip", detail: "Connection failed" };
  return result;
}

async function promptSettled(session: AcpSession, text: string): Promise<string> {
  try {
    const response = await session.prompt(text);
    return response.stopReason;
  } catch (error) {
    return `error: ${error instanceof Error ? error.message : String(error)}`;
  }
}

function textUpdates(updates: SessionNotification[]): string {
  return updates.flatMap((notification) => {
    const update = notification.update;
    return update.sessionUpdate === "agent_message_chunk" && update.content.type === "text"
      ? [update.content.text]
      : [];
  }).join("");
}

function values(options: Array<{ value?: string; options?: Array<{ value: string }> }>): string[] {
  return options.flatMap((option) => option.options ? option.options.map((item) => item.value) : option.value ? [option.value] : []);
}

async function waitFor(predicate: () => boolean, milliseconds: number): Promise<void> {
  const end = Date.now() + milliseconds;
  while (!predicate()) {
    if (Date.now() >= end) throw new Error("Timed out waiting for stream output to cancel");
    await Bun.sleep(20);
  }
}

async function waitForGroupExit(pid: number): Promise<void> {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    try {
      process.kill(-pid, 0);
      await Bun.sleep(20);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ESRCH") return;
      throw error;
    }
  }
}

function requireBun(): string {
  const executable = Bun.which("bun");
  if (!executable) throw new Error("bun is required for the MCP probe");
  return executable;
}

function git(cwd: string, ...args: string[]): void {
  const result = Bun.spawnSync(["git", ...args], { cwd, stdout: "pipe", stderr: "pipe" });
  if (result.exitCode !== 0) throw new Error(result.stderr.toString());
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) throw new Error("Provider probe exceeded 60 seconds");
}

async function mkdirTemp(): Promise<string> {
  const parent = join(tmpdir(), "opencode");
  await mkdir(parent, { recursive: true, mode: 0o700 });
  const path = join(parent, `quietcrew-probe-${crypto.randomUUID()}`);
  await mkdir(path, { recursive: true, mode: 0o700 });
  return path;
}

function cleanError(error: unknown, temporaryRoot: string): string {
  const base = error instanceof Error ? error.message : String(error);
  const data = error && typeof error === "object" && "data" in error
    ? ` ${JSON.stringify((error as { data?: unknown }).data)}`
    : "";
  const message = `${base}${data}`;
  return message
    .replaceAll(temporaryRoot, "<temp>")
    .replaceAll(process.env.HOME ?? "<no-home>", "~")
    .replace(/[\u001b\u009b][[\]()#;?]*(?:(?:[a-zA-Z\d]*(?:;[a-zA-Z\d]*)*)?\u0007|(?:(?:\d{1,4}(?:;\d{0,4})*)?[\dA-PR-TZcf-nq-uy=><~]))/g, "")
    .slice(0, 800);
}

async function writeReport(results: ProviderResult[]): Promise<void> {
  const lines = [
    "# Provider compatibility",
    "",
    "Live M1 probe results. Each provider ran in an isolated temporary Git repository with a 60-second limit.",
    "No account names, local paths, transcripts or resolved secrets are included.",
    "",
  ];
  for (const result of results) {
    lines.push(`## ${result.provider}`, "");
    if (result.selected) {
      lines.push(`Selected: mode \`${result.selected.mode ?? "missing"}\`, model \`${result.selected.model ?? "missing"}\`, effort \`${result.selected.effort ?? "missing"}\`.`, "");
    }
    lines.push("| Gate | Result | Detail |", "|---|---|---|");
    for (const name of gateNames) {
      const gate = result.gates[name] ?? { status: "skip", detail: "Not run" };
      const symbol = gate.status === "pass" ? "PASS" : gate.status === "fail" ? "FAIL" : "SKIP";
      const detail = (gate.detail ?? "").replaceAll("|", "\\|").replaceAll("\n", " ");
      lines.push(`| ${name} | ${symbol} | ${detail} |`);
    }
    lines.push("");
  }
  await mkdir("docs", { recursive: true });
  await writeFile("docs/providers.md", `${lines.join("\n")}\n`);
}
