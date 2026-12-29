import { useRef, useState } from "react";
import { useKeyboard } from "@opentui/react";
import type { ScrollBoxRenderable } from "@opentui/core";
import type { ScheduledTask } from "../scheduler.ts";
import { sanitizeText } from "../sanitize.ts";
import { keys, matchesKey } from "./keys.ts";
import { useTheme } from "./theme.ts";
import type { AgentRole, AgentStatus } from "./types.ts";

const statusMarks: Record<AgentStatus, string> = {
  idle: "○",
  running: "●",
  waiting: "·",
  done: "✓",
  "needs you": "!",
  stopped: "×",
};

export function AgentScreen({ team, tasks, transcripts, pending, onSend, onClose }: {
  team: AgentRole[];
  tasks: ScheduledTask[];
  transcripts: Record<string, string>;
  pending: boolean;
  onSend(agent: string, message: string): Promise<void>;
  onClose(): void;
}) {
  const theme = useTheme();
  const [row, setRow] = useState(0);
  const [draft, setDraft] = useState("");
  const [composing, setComposing] = useState(false);
  const [error, setError] = useState("");
  const transcriptRef = useRef<ScrollBoxRenderable>(null);
  const agent = team[Math.min(row, Math.max(0, team.length - 1))] ?? team[0];
  const assigned = agent ? tasks.filter((task) => task.agent === agent.name) : [];
  const active = assigned.find((task) => task.state === "running" || task.state === "needs-you") ?? assigned.at(-1);
  const fallback = active?.result ?? active?.error ?? "";
  const transcript = (agent ? transcripts[agent.name] : "") || fallback;

  async function send(): Promise<void> {
    if (!agent || pending || !draft.trim()) return;
    const message = draft.trim();
    setDraft("");
    setError("");
    try {
      await onSend(agent.name, message);
    } catch (cause) {
      setDraft(message);
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }

  useKeyboard((event) => {
    if (matchesKey(event, keys.back)) {
      event.preventDefault();
      if (composing) setComposing(false);
      else onClose();
      return;
    }
    if (matchesKey(event, keys.focus)) {
      event.preventDefault();
      setComposing((current) => !current);
      return;
    }
    if (!composing && (matchesKey(event, keys.up) || matchesKey(event, keys.down))) {
      event.preventDefault();
      const direction = matchesKey(event, keys.up) ? -1 : 1;
      setRow((current) => (current + direction + team.length) % team.length);
      setDraft("");
      setError("");
      transcriptRef.current?.scrollTo(0);
      return;
    }
    if (matchesKey(event, keys.scrollUp) || matchesKey(event, keys.scrollDown)) {
      event.preventDefault();
      transcriptRef.current?.scrollBy(matchesKey(event, keys.scrollUp) ? -0.5 : 0.5, "viewport");
    }
  });

  return (
    <box flexDirection="column" flexGrow={1} padding={2}>
      <box flexDirection="row" justifyContent="space-between" marginBottom={1} flexShrink={0}>
        <text fg={theme.text}>Agents</text>
        <text fg={pending ? theme.accent : theme.dim}>{pending ? "working…" : team.length ? `${row + 1} of ${team.length}` : "empty"}</text>
      </box>
      <box flexDirection="row" flexGrow={1} flexBasis={0} minHeight={0}>
        <box flexDirection="column" width={25} flexShrink={0} paddingRight={2}>
          {team.map((item, index) => (
            <box
              key={item.name}
              flexDirection="column"
              marginBottom={1}
              flexShrink={0}
              backgroundColor={index === row ? theme.selection : theme.background}
            >
              <text fg={index === row ? theme.accent : theme.text}>
                {sanitizeText(`${index === row ? "›" : " "} ${item.name}  ${statusMarks[item.status]} ${item.status}`)}
              </text>
              <text fg={theme.dim}>{sanitizeText(item.activity ?? item.purpose)}</text>
            </box>
          ))}
          {team.length === 0 && <text fg={theme.dim}>No agents configured</text>}
        </box>
        {agent && (
          <box flexDirection="column" flexGrow={1} flexBasis={0} minWidth={0}>
            <text fg={theme.accent} flexShrink={0}>{sanitizeText(agent.name)}</text>
            <text fg={theme.dim} flexShrink={0}>
              {sanitizeText(`${agent.provider} · ${agent.model ?? "model unavailable"} · ${agent.effort ?? "default effort"}`)}
            </text>
            <text fg={agent.status === "needs you" ? theme.warn : theme.text} marginTop={1} flexShrink={0}>
              {sanitizeText(active
                ? `${active.id} · ${active.title} · ${active.state.replace("-", " ")}`
                : agent.activity ?? "No task assigned yet")}
            </text>
            <scrollbox
              ref={transcriptRef}
              flexGrow={1}
              flexBasis={0}
              minHeight={0}
              marginTop={1}
              focused={false}
              stickyScroll
              stickyStart="bottom"
            >
              <text fg={theme.text}>
                {sanitizeText(transcript || "No output yet. Run a task or send this agent a message.")}
              </text>
            </scrollbox>
          </box>
        )}
      </box>
      {error && <text fg={theme.error} flexShrink={0}>{sanitizeText(error)}</text>}
      {agent && (
        <box flexDirection="row" marginTop={1} flexShrink={0}>
          <text fg={composing ? theme.accent : theme.dim}>› </text>
          <input
            value={draft}
            focused={composing}
            onInput={setDraft}
            onSubmit={() => void send()}
            placeholder={`Message ${agent.name}`}
            placeholderColor={theme.dim}
            textColor={theme.text}
            focusedTextColor={theme.text}
            backgroundColor={theme.background}
            focusedBackgroundColor={theme.background}
          />
        </box>
      )}
      <text fg={theme.dim} marginTop={1} flexShrink={0}>tab chat   enter send   ↑↓ agent   pgup/pgdn scroll   esc back</text>
    </box>
  );
}
