import { useRef } from "react";
import { useKeyboard } from "@opentui/react";
import type { ScrollBoxRenderable } from "@opentui/core";
import { sanitizeText } from "../sanitize.ts";
import { bindingLabel, keys, matchesKey } from "./keys.ts";
import { useTheme } from "./theme.ts";
import type { AgentRole, ChatItem, ConnectionInfo, PermissionPresentation, Plan, UsageLimit } from "./types.ts";
import { compactUsage } from "./usage.ts";
import { Composer } from "./Composer.tsx";

export function shouldFocusPlan(input: string): boolean {
  return input.length === 0;
}

export function planKeysReady(createdAt: number, now = Date.now()): boolean {
  return now - createdAt >= 400;
}

export function canUsePlanKeys(
  focused: boolean,
  createdAt: number,
  now = Date.now(),
): boolean {
  return focused && planKeysReady(createdAt, now);
}

function status(agent: AgentRole, symbols: "unicode" | "ascii"): string {
  const marks = symbols === "unicode"
    ? { idle: "○", running: "●", waiting: "·", done: "✓", "needs you": "!", stopped: "×" }
    : { idle: "o", running: "*", waiting: "-", done: "+", "needs you": "!", stopped: "x" };
  return `${marks[agent.status]} ${agent.status}`;
}

function Sidebar({ team, symbols, compact, usage }: { team: AgentRole[]; symbols: "unicode" | "ascii"; compact: boolean; usage: UsageLimit[] }) {
  const theme = useTheme();
  if (compact) {
    const active = team.filter((agent) => agent.status === "running").length;
    const limit = usage.find((item) => !item.error);
    const shortLimit = limit ? `${limit.provider} ${compactUsage(limit).split(" · ")[0]}` : "limits unavailable";
    return (
      <box flexDirection="row" justifyContent="space-between" flexShrink={0}>
        <text fg={theme.dim}>
          {sanitizeText(`${active} running · ${team.filter((agent) => agent.status === "idle").length} idle · ${team.length} agents`)}
        </text>
        <text fg={theme.dim}>{sanitizeText(`${shortLimit} · ctrl+u`)}</text>
      </box>
    );
  }
  return (
    <box flexDirection="column" width={29} flexShrink={0}>
      <text fg={theme.dim} marginBottom={1} flexShrink={0}>TEAM</text>
      {team.map((agent) => (
        <box key={agent.name} flexDirection="column" marginBottom={1} flexShrink={0}>
          <text fg={agent.status === "running" ? theme.accent : theme.text}>
            {sanitizeText(`${agent.name}  ${status(agent, symbols)}`)}
          </text>
          <text fg={theme.dim}>{sanitizeText(agent.activity ?? agent.model ?? "missing")}</text>
          {usage.filter((item) => item.provider === agent.provider && !item.error).map((item, index) => (
            <text key={`${item.provider}:${item.label}:${index}`} fg={theme.dim}>{sanitizeText(compactUsage(item))}</text>
          ))}
        </box>
      ))}
    </box>
  );
}

function ConnectionSummary({ connections, team }: { connections: ConnectionInfo[]; team: AgentRole[] }) {
  const theme = useTheme();
  const describe = (connection: ConnectionInfo) => {
    const assigned = team.filter((agent) => agent.use?.includes(connection.name)).map((agent) => agent.name);
    return `${connection.name} (${assigned.join(", ") || "unused"})`;
  };
  const mcp = connections.filter((connection) => connection.kind === "mcp");
  const tools = connections.filter((connection) => connection.kind === "script");
  return (
    <box flexDirection="column" flexShrink={0} marginTop={1}>
      <text fg={theme.dim}>{sanitizeText(`MCP  ${mcp.length ? mcp.map(describe).join(" · ") : "none registered"}`)}</text>
      {tools.length > 0 && <text fg={theme.dim}>{sanitizeText(`TOOLS  ${tools.map(describe).join(" · ")}`)}</text>}
    </box>
  );
}

function PlanCard({ plan, focused, ready, team, selectedTask }: { plan: Plan; focused: boolean; ready: boolean; team: AgentRole[]; selectedTask: number }) {
  const theme = useTheme();
  return (
    <box flexDirection="column" marginTop={1} marginBottom={1} paddingLeft={1} backgroundColor={focused ? theme.selection : theme.background} flexShrink={0}>
      <text fg={theme.accent} marginBottom={1}>{sanitizeText(plan.title)}</text>
      {plan.tasks.map((task, index) => {
        const agent = team.find((role) => role.name === task.agent);
        return (
          <text key={task.id} fg={index === selectedTask ? theme.accent : theme.text}>
            {sanitizeText(`${index + 1}  ${task.title}  ${task.agent}  ${task.model ?? agent?.model ?? "missing"}${task.after.length ? `  after ${task.after.join(",")}` : ""}`)}
          </text>
        );
      })}
      <box marginTop={1}>
        <text fg={focused ? theme.accent : theme.dim}>
          {focused && !ready
            ? "reading…"
            : `${bindingLabel(keys.approve)} approve   ${keys.edit} edit   ${keys.model} model   ${keys.tools} tools   ${keys.discard} discard`}
        </text>
      </box>
    </box>
  );
}

export type ChatScreenProps = {
  projectName: string;
  cwd: string;
  branch: string;
  team: AgentRole[];
  usage: UsageLimit[];
  connections: ConnectionInfo[];
  messages: ChatItem[];
  plan?: Plan;
  permission?: PermissionPresentation;
  permissionFocused: boolean;
  permissionCreatedAt: number;
  planFocused: boolean;
  planCreatedAt: number;
  planTools: boolean;
  planTask: number;
  input: string;
  pending: boolean;
  queued: number;
  autoMode: boolean;
  notice?: string;
  sidebarVisible: boolean;
  symbols: "unicode" | "ascii";
  width: number;
  now: number;
  onInput(value: string): void;
  onSubmit(value: string): void;
};

export function ChatScreen(props: ChatScreenProps) {
  const theme = useTheme();
  const compact = props.width < 100;
  const running = props.team.filter((agent) => agent.status === "running").length;
  const planReady = planKeysReady(props.planCreatedAt, props.now);
  const coordinator = props.team.find((agent) => agent.name === "lead") ?? props.team[0];
  const transcript = useRef<ScrollBoxRenderable>(null);

  useKeyboard((event) => {
    if (!matchesKey(event, keys.scrollUp) && !matchesKey(event, keys.scrollDown)) return;
    event.preventDefault();
    transcript.current?.scrollBy(matchesKey(event, keys.scrollUp) ? -0.5 : 0.5, "viewport");
  });

  return (
    <box flexDirection="column" flexGrow={1} paddingLeft={2} paddingRight={2} paddingTop={1}>
      <box flexDirection="row" justifyContent="space-between" marginBottom={1}>
        <box flexDirection="row">
          <text fg={theme.accent}>quietcrew  </text>
          <text fg={theme.text}>{sanitizeText(props.projectName)}</text>
          <text fg={theme.dim}>{sanitizeText(` · ${props.branch}`)}</text>
        </box>
        <text fg={running ? theme.accent : theme.dim}>{`${running} running`}</text>
      </box>
      <text fg={theme.dim} flexShrink={0}>{sanitizeText(props.cwd)}</text>
      {props.sidebarVisible && compact && <Sidebar team={props.team} symbols={props.symbols} compact usage={props.usage} />}
      <box flexDirection="row" flexGrow={1} marginTop={1}>
        <box flexDirection="column" flexGrow={1} flexBasis={0} minWidth={0} paddingRight={compact ? 0 : 3}>
          <scrollbox
            ref={transcript}
            flexDirection="column"
            flexGrow={1}
            focused={false}
            stickyScroll
            stickyStart="bottom"
          >
            {props.messages.map((message) => (
              <box key={message.id} flexDirection="column" marginBottom={1}>
                <text fg={message.author === "lead" ? theme.accent : message.author === "you" ? theme.text : theme.dim}>
                  {message.author}
                </text>
                <text fg={message.author === "you" ? theme.dim : theme.text}>{sanitizeText(message.text)}</text>
              </box>
            ))}
            {props.pending && <text fg={theme.accent}>● lead is thinking</text>}
            {props.permission && (
              <box flexDirection="column" marginTop={1} marginBottom={1} paddingLeft={1} backgroundColor={theme.selection} flexShrink={0}>
                <text fg={theme.warn} marginBottom={1}>{sanitizeText(props.permission.title)}</text>
                <text fg={theme.text}>{sanitizeText(props.permission.command)}</text>
                <box marginTop={1}>
                  <text fg={theme.accent}>
                    {planKeysReady(props.permissionCreatedAt, props.now)
                      ? `enter allow once${props.permission.canRun ? "   r allow for this run" : ""}   d deny`
                      : "reading…"}
                  </text>
                </box>
                {!props.permissionFocused && <text fg={theme.warn}>tab to answer</text>}
              </box>
            )}
            {props.plan && (
              <PlanCard
                plan={props.plan}
                focused={props.planFocused}
                ready={planReady}
                team={props.team}
                selectedTask={props.planTask}
              />
            )}
            {props.planTools && props.plan && (
              <text fg={theme.dim}>
                {sanitizeText(props.plan.tasks.map((task) => `${task.id}: ${task.use.length ? task.use.join(", ") : "no connections"}`).join("  ·  "))}
              </text>
            )}
            {props.plan && !props.planFocused && <text fg={theme.warn}>tab to answer</text>}
            {props.notice && <text fg={theme.warn}>{sanitizeText(props.notice)}</text>}
          </scrollbox>
        </box>
        {props.sidebarVisible && !compact && <Sidebar team={props.team} symbols={props.symbols} compact={false} usage={props.usage} />}
      </box>
      <ConnectionSummary connections={props.connections} team={props.team} />
      <Composer
        value={props.input}
        focused={!props.planFocused && !props.permissionFocused}
        pending={props.pending}
        queued={props.queued}
        autoMode={props.autoMode}
        coordinator={coordinator?.name ?? "lead"}
        provider={coordinator?.provider ?? "unknown"}
        effort={coordinator?.effort ?? "default"}
        width={props.width}
        onInput={props.onInput}
        onSubmit={props.onSubmit}
      />
    </box>
  );
}
