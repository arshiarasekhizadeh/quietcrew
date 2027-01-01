import { useEffect, useRef, type RefObject } from "react";
import type { ScrollBoxRenderable } from "@opentui/core";
import { sanitizeText } from "../sanitize.ts";
import type { CrewTask } from "../scheduler.ts";
import type { CrewState } from "../state.ts";
import { agentColor, useTheme } from "./theme.ts";
import type { AgentRole } from "./types.ts";
import { Elapsed, TaskIcon, elapsed, taskLook } from "./widgets.tsx";

export function taskDetail(task: CrewTask, state: CrewState): string {
  if (task.state === "running") return state.thread(task.id).findLast((entry) => entry.kind === "tool")?.text.replace(/\s+/g, " ") ?? "starting";
  if (task.state === "waiting" && task.after.length) return `waiting for ${task.after.join(", ")}`;
  return taskLook[task.state].label;
}

const settled = (task: CrewTask) => ["accepted", "done", "rejected"].includes(task.state);

export function Board({ tasks, team, lead, leadBusy, selected, open, focused, state, teamScroll, onSelect }: {
  tasks: CrewTask[];
  team: AgentRole[];
  lead: string;
  leadBusy: boolean;
  /** 0 is the lead; tasks follow. */
  selected: number;
  open: string;
  focused: boolean;
  state: CrewState;
  teamScroll: RefObject<ScrollBoxRenderable | null>;
  onSelect(index: number): void;
}) {
  const theme = useTheme();
  const scroll = useRef<ScrollBoxRenderable>(null);
  const color = (name: string) => agentColor(theme, team.findIndex((agent) => agent.name === name));
  useEffect(() => {
    if (focused) scroll.current?.scrollChildIntoView(`task-${selected}`);
  }, [selected, focused]);
  const others = team.filter((agent) => agent.name !== lead);
  const background = (index: number, id: string) => focused && index === selected ? theme.selection : open === id ? theme.panel : undefined;
  return (
    <box flexDirection="column" flexGrow={1} border borderStyle="rounded" borderColor={focused ? theme.accent : theme.border} title={` Board${tasks.length ? ` ${tasks.filter(settled).length}/${tasks.length}` : ""} `}>
      <scrollbox ref={scroll} flexGrow={1} flexShrink={1} flexBasis={0} minHeight="50%" scrollX={false} verticalScrollbarOptions={{ visible: false }}>
        <box id="task-0" flexDirection="row" paddingX={1} flexShrink={0} backgroundColor={background(0, "lead")} onMouseDown={() => onSelect(0)}>
          <text fg={color(lead)}>{sanitizeText(`${leadBusy ? "●" : "○"} ${lead}`)}</text>
          <text fg={theme.dim}>{leadBusy ? "  thinking" : "  ready"}</text>
        </box>
        {tasks.map((task, index) => (
          <box key={task.id} id={`task-${index + 1}`} flexDirection="column" marginTop={1} paddingX={1} flexShrink={0} backgroundColor={background(index + 1, task.id)} onMouseDown={() => onSelect(index + 1)}>
            <box flexDirection="row" height={1}>
              <TaskIcon task={task} />
              <text fg={settled(task) ? theme.dim : theme.text} wrapMode="none" truncate flexGrow={1} flexShrink={1}>{sanitizeText(` ${task.id} ${task.title}`)}</text>
              {task.changes && <text fg={theme.success} flexShrink={0}>{` +${task.changes.added}`}</text>}
              {task.changes && <text fg={theme.error} flexShrink={0}>{` -${task.changes.removed}`}</text>}
            </box>
            <box flexDirection="row" height={1} paddingLeft={2}>
              <text fg={color(task.agent)} flexShrink={0}>{sanitizeText(task.agent)}</text>
              <text fg={task.state === "running" ? theme.dim : theme[taskLook[task.state].color]} wrapMode="none" truncate flexGrow={1} flexShrink={1}>{sanitizeText(` · ${taskDetail(task, state)}`)}</text>
              {task.state === "running" && task.startedAt !== undefined && <Elapsed since={task.startedAt} color={theme.dim} />}
              {task.state !== "running" && task.startedAt !== undefined && task.finishedAt !== undefined && <text fg={theme.dim} flexShrink={0}>{elapsed(task.finishedAt - task.startedAt)}</text>}
            </box>
          </box>
        ))}
        {!tasks.length && <text fg={theme.dim} marginTop={1} marginLeft={1} wrapMode="word">Tasks appear here when the lead starts them.</text>}
      </scrollbox>
      <scrollbox ref={teamScroll} height={others.length + 1} flexShrink={1} scrollX={false} border={["top"]} borderColor={theme.border} title={focused ? " Team · pgup/pgdn " : " Team "}>
        {others.map((agent) => (
          <box key={agent.name} flexDirection="row" height={1} paddingX={1} flexShrink={0}>
            <text fg={color(agent.name)} flexShrink={0}>{sanitizeText(`${tasks.some((task) => task.agent === agent.name && task.state === "running") ? "●" : "○"} ${agent.name}`)}</text>
            <text fg={theme.dim} wrapMode="none" truncate flexShrink={1}>{sanitizeText(`  ${agent.model ?? agent.provider}${agent.access === "read" ? " · read only" : ""}`)}</text>
          </box>
        ))}
      </scrollbox>
    </box>
  );
}

/** One line for narrow windows. */
export function BoardStrip({ tasks, open }: { tasks: CrewTask[]; open: string }) {
  const theme = useTheme();
  if (!tasks.length) return null;
  const review = tasks.filter((task) => task.state === "review").length;
  return (
    <box flexDirection="row" height={1} paddingX={1} flexShrink={0} overflow="hidden">
      {review > 0 && <text fg={theme.warn} flexShrink={0}>{`${review} to review  `}</text>}
      {tasks.slice(-6).map((task) => (
        <box key={task.id} flexDirection="row" marginRight={2} flexShrink={0}>
          <TaskIcon task={task} />
          <text fg={task.id === open ? theme.accent : theme.dim}>{sanitizeText(` ${task.id} ${task.agent}`)}</text>
        </box>
      ))}
    </box>
  );
}
