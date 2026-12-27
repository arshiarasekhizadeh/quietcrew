import { sanitizeText } from "../sanitize.ts";
import { bindingLabel, keys } from "./keys.ts";
import { useTheme } from "./theme.ts";
import type { AgentRole, ChatItem, PermissionPresentation, Plan, UsageLimit } from "./types.ts";
import { compactUsage } from "./usage.ts";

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
    const limits = usage.filter((item) => !item.error).slice(0, 2).map((item) => `${item.provider} ${compactUsage(item)}`);
    return (
      <text fg={theme.dim}>
        {sanitizeText(`${active} running · ${team.filter((agent) => agent.status === "idle").length} idle · ${team.length} agents${limits.length ? ` · ${limits.join(" · ")}` : ""}`)}
      </text>
    );
  }
  return (
    <box flexDirection="column" width={25} flexShrink={0}>
      {team.map((agent) => (
        <box key={agent.name} flexDirection="column" marginBottom={1}>
          <text fg={agent.status === "running" ? theme.accent : theme.text}>
            {sanitizeText(`${agent.name}  ${status(agent, symbols)}`)}
          </text>
          <text fg={theme.dim}>{sanitizeText(agent.activity ?? agent.model ?? "missing")}</text>
          {usage.filter((item) => item.provider === agent.provider && !item.error).map((item) => (
            <text key={item.provider} fg={theme.dim}>{sanitizeText(compactUsage(item))}</text>
          ))}
        </box>
      ))}
    </box>
  );
}

function PlanCard({ plan, focused, ready, team, selectedTask }: { plan: Plan; focused: boolean; ready: boolean; team: AgentRole[]; selectedTask: number }) {
  const theme = useTheme();
  return (
    <box flexDirection="column" marginTop={1} marginBottom={1}>
      <text fg={theme.accent}>{sanitizeText(plan.title)}</text>
      {plan.tasks.map((task, index) => {
        const agent = team.find((role) => role.name === task.agent);
        return (
          <text key={task.id} fg={index === selectedTask ? theme.accent : theme.text}>
            {sanitizeText(`  ${index + 1}  ${task.title}  ${task.agent}  ${task.model ?? agent?.model ?? "missing"}${task.after.length ? `  after ${task.after.join(",")}` : ""}`)}
          </text>
        );
      })}
      <text fg={focused ? theme.accent : theme.dim}>
        {focused && !ready
          ? "reading…"
          : `${bindingLabel(keys.approve)} approve   ${keys.edit} edit   ${keys.model} model   ${keys.tools} tools   ${keys.discard} discard`}
      </text>
    </box>
  );
}

export type ChatScreenProps = {
  projectName: string;
  branch: string;
  team: AgentRole[];
  usage: UsageLimit[];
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
  return (
    <box flexDirection="column" flexGrow={1} paddingLeft={2} paddingRight={2} paddingTop={1}>
      <box flexDirection="row" justifyContent="space-between">
        <text fg={theme.dim}>{sanitizeText(`${props.projectName} · ${props.branch}`)}</text>
        <text fg={theme.dim}>{`${running} running`}</text>
      </box>
      <box marginTop={1} marginBottom={1}>
        {props.sidebarVisible && compact && <Sidebar team={props.team} symbols={props.symbols} compact usage={props.usage} />}
      </box>
      <box flexDirection="row" flexGrow={1}>
        <box flexDirection="column" flexGrow={1} paddingRight={compact ? 0 : 3}>
          {props.messages.slice(-8).map((message) => (
            <box key={message.id} flexDirection="column" marginBottom={1}>
              <text fg={message.author === "you" ? theme.accent : theme.dim}>{message.author}</text>
              <text fg={theme.text}>{sanitizeText(message.text)}</text>
            </box>
          ))}
          {props.pending && <text fg={theme.accent}>● lead is thinking</text>}
          {props.permission && (
            <box flexDirection="column" marginTop={1} marginBottom={1}>
              <text fg={theme.warn}>{sanitizeText(props.permission.title)}</text>
              <text fg={theme.text}>{sanitizeText(props.permission.command)}</text>
              <text fg={theme.dim}>
                {planKeysReady(props.permissionCreatedAt, props.now)
                  ? `enter allow once${props.permission.canRun ? "   r allow for this run" : ""}   d deny`
                  : "reading…"}
              </text>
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
        </box>
        {props.sidebarVisible && !compact && <Sidebar team={props.team} symbols={props.symbols} compact={false} usage={props.usage} />}
      </box>
      <box flexDirection="row" justifyContent="space-between" marginTop={1}>
        <box flexDirection="row" flexGrow={1}>
          <text fg={theme.accent}>› </text>
          <input
            value={props.input}
            focused={!props.planFocused}
            onInput={props.onInput}
            onSubmit={props.onSubmit}
            placeholder="ask anything, or @agent"
            placeholderColor={theme.dim}
            textColor={theme.text}
            focusedTextColor={theme.text}
            backgroundColor={theme.background}
            focusedBackgroundColor={theme.background}
          />
        </box>
        <text fg={theme.dim}>{`${bindingLabel(keys.menu)} menu`}</text>
      </box>
    </box>
  );
}
