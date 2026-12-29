import type {
  RequestPermissionRequest,
  RequestPermissionResponse,
  ToolCallUpdate,
  ToolKind,
} from "@agentclientprotocol/sdk";
import { existsSync, realpathSync } from "node:fs";
import { commandText, isSafeCommand } from "./commands.ts";
import { basename, dirname, isAbsolute, relative, resolve, sep } from "node:path";

export type PermissionChoice = "allow" | "ask" | "deny";
export type PermissionContext = {
  agent: string;
  access: "read" | "edit";
  workspace: string;
  cwd?: string;
  allowedRunActions?: ReadonlySet<string>;
  trustedMcpServers?: ReadonlySet<string>;
  /** Commands that run without asking: only ones that look, or also the project's own tests and builds. */
  commands?: "read" | "project";
};

const pathKinds = new Set(["read", "search", "edit", "move"]);
const askKinds = new Set(["other", "execute", "fetch", "delete", "switch_mode"]);

export function canonicalJson(value: unknown): string {
  if (value === undefined) return "undefined";
  return JSON.stringify(value, (_key, item: unknown) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return item;
    return Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b)));
  });
}

export function runActionKey(agent: string, kind: ToolKind | string, rawInput: unknown): string {
  // Agents describe the same command differently every time, so compare the command itself.
  const command = kind === "execute" ? commandText(rawInput) : undefined;
  return `${agent}\0${kind}\0${command ?? canonicalJson(rawInput)}`;
}

export function decidePermission(
  request: RequestPermissionRequest,
  knownToolCall: ToolCallUpdate | undefined,
  context: PermissionContext,
): PermissionChoice {
  const call = { ...knownToolCall, ...request.toolCall };
  const kind = call.kind;
  if (context.access === "read" && kind && ["edit", "delete", "move"].includes(kind)) {
    return "deny";
  }

  const runAllowed = kind && call.rawInput !== undefined && context.allowedRunActions?.has(
    runActionKey(context.agent, kind, call.rawInput),
  );
  const trusted = trustedMcp(call, context.trustedMcpServers ?? new Set());
  if (kind === "execute" && context.commands && isSafeCommand(call.rawInput, context.commands, context.workspace, (path) => safeWorkspacePath(path, context))) {
    return "allow";
  }

  if (!kind || askKinds.has(kind) || !["read", "search", "edit", "move", "think", "delete"].includes(kind)) {
    return runAllowed || trusted ? "allow" : "ask";
  }
  if (pathKinds.has(kind)) {
    const paths = toolPaths(call);
    if (paths.length === 0) return "ask";
    if (paths.some((path) => !safeWorkspacePath(path, context))) return "ask";
    return "allow";
  }
  if (kind === "think") return "allow";
  if (runAllowed || trusted) return "allow";
  return "ask";
}

export function permissionResponse(
  request: RequestPermissionRequest,
  choice: Exclude<PermissionChoice, "ask">,
): RequestPermissionResponse {
  const kind = choice === "allow" ? "allow_once" : "reject_once";
  const option = request.options.find((item) => item.kind === kind);
  if (!option) return { outcome: { outcome: "cancelled" } };
  return { outcome: { outcome: "selected", optionId: option.optionId } };
}

export function toolPaths(call: ToolCallUpdate): string[] {
  const locations = call.locations?.map((location) => location.path) ?? [];
  const diffs = call.content?.flatMap((content) => content.type === "diff" ? [content.path] : []) ?? [];
  return [...locations, ...diffs];
}

export function safeWorkspacePath(
  path: string,
  context: Pick<PermissionContext, "workspace" | "cwd">,
): boolean {
  const root = realpathSync(context.workspace);
  const candidate = resolve(context.cwd ?? context.workspace, path);
  const canonical = canonicalParent(candidate);
  const inside = canonical === root || canonical.startsWith(`${root}${sep}`);
  if (!inside || protectedPath(relative(root, canonical))) return false;
  return true;
}

function canonicalParent(path: string): string {
  let existing = path;
  while (!existsSync(existing) && dirname(existing) !== existing) existing = dirname(existing);
  const real = realpathSync(existing);
  return existing === path ? real : resolve(real, relative(existing, path));
}

function protectedPath(relativePath: string): boolean {
  if (!relativePath || relativePath.startsWith("..")) return true;
  const parts = relativePath.split(sep);
  if ([".git", ".quietcrew", ".claude", ".codex", ".opencode"].includes(parts[0] ?? "")) return true;
  const name = basename(relativePath);
  return name === ".mcp.json" || name.startsWith("opencode.json") || name.startsWith(".env");
}

function trustedMcp(call: ToolCallUpdate, trusted: ReadonlySet<string>): boolean {
  const server = mcpServerName(call);
  return server !== undefined && trusted.has(server);
}

function mcpServerName(call: ToolCallUpdate): string | undefined {
  const meta = call._meta as Record<string, unknown> | null | undefined;
  const explicit = meta?.["quietcrewMcpServer"];
  if (typeof explicit === "string") return explicit;
  if (call.name?.startsWith("mcp__")) {
    const parts = call.name.split("__");
    if (parts.length === 3 && parts[1]) return parts[1];
  }
  return undefined;
}

export function absoluteWorkspace(path: string): string {
  if (!isAbsolute(path)) throw new Error("Workspace must be absolute");
  return realpathSync(path);
}
