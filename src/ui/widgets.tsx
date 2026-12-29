import { useEffect, useMemo, useState, type ReactNode } from "react";
import { SyntaxStyle } from "@opentui/core";
import { useAnimationTick, useRenderer } from "@opentui/react";
import { sanitizeText } from "../sanitize.ts";
import type { CrewTask, TaskState } from "../scheduler.ts";
import { useTheme, type Theme } from "./theme.ts";

const spinnerFrames = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

export function Spinner({ color }: { color?: string }) {
  const [frame, setFrame] = useState(0);
  useAnimationTick(12, (_delta, ticks) => setFrame((value) => (value + ticks) % spinnerFrames.length));
  return <text fg={color} flexShrink={0}>{spinnerFrames[frame]}</text>;
}

export function elapsed(milliseconds: number): string {
  const seconds = Math.max(0, Math.floor(milliseconds / 1000));
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, "0")}s`;
}

export function Elapsed({ since, color }: { since: number; color?: string }) {
  const [, tick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => tick((value) => value + 1), 1000);
    return () => clearInterval(timer);
  }, []);
  return <text fg={color} flexShrink={0}>{elapsed(Date.now() - since)}</text>;
}

export const taskLook: Record<TaskState, { icon: string; label: string; color: "dim" | "accent" | "warn" | "error" | "success" }> = {
  waiting: { icon: "○", label: "waiting", color: "dim" },
  blocked: { icon: "◌", label: "blocked by another task", color: "dim" },
  running: { icon: "●", label: "working", color: "accent" },
  review: { icon: "◆", label: "ready for review", color: "warn" },
  accepted: { icon: "✓", label: "accepted", color: "success" },
  done: { icon: "✓", label: "done", color: "success" },
  failed: { icon: "✕", label: "failed", color: "error" },
  limit: { icon: "!", label: "usage limit reached", color: "error" },
  stopped: { icon: "■", label: "stopped", color: "dim" },
  rejected: { icon: "✕", label: "rejected", color: "dim" },
};

export function TaskIcon({ task }: { task: CrewTask }) {
  const theme = useTheme();
  const look = taskLook[task.state];
  return task.state === "running" ? <Spinner color={theme[look.color]} /> : <text fg={theme[look.color]} flexShrink={0}>{look.icon}</text>;
}

/** Colours for markdown and code, built from the theme. */
export function useSyntaxStyle(theme: Theme): SyntaxStyle {
  const renderer = useRenderer();
  const style = useMemo(() => SyntaxStyle.fromStyles({
    default: { fg: theme.text },
    "markup.heading": { fg: theme.accent, bold: true },
    "markup.strong": { bold: true },
    "markup.italic": { italic: true },
    "markup.strikethrough": { dim: true },
    "markup.raw": { fg: theme.agents?.[1] ?? theme.accent },
    "markup.raw.block": { fg: theme.text },
    "markup.list": { fg: theme.accent },
    "markup.quote": { fg: theme.dim, italic: true },
    "markup.link.label": { fg: theme.accent, underline: true },
    "markup.link.url": { fg: theme.dim },
    conceal: { fg: theme.border },
    comment: { fg: theme.dim, italic: true },
    keyword: { fg: theme.agents?.[3] ?? theme.accent },
    string: { fg: theme.success },
    number: { fg: theme.agents?.[2] ?? theme.warn },
    boolean: { fg: theme.agents?.[2] ?? theme.warn },
    constant: { fg: theme.agents?.[2] ?? theme.warn },
    function: { fg: theme.agents?.[1] ?? theme.accent },
    type: { fg: theme.agents?.[5] ?? theme.warn },
    operator: { fg: theme.dim },
    punctuation: { fg: theme.dim },
  }, renderer.nativeScene), [theme, renderer]);
  useEffect(() => () => style.destroy(), [style]);
  return style;
}

/** A window over the page. The screen below stays where it is. */
export function Popup({ title, hint, notice, children }: { title: string; hint: string; notice?: string; children: ReactNode }) {
  const theme = useTheme();
  return (
    <box
      position="absolute" zIndex={10} top={1} bottom={1} left={0} right={0} flexDirection="column"
      border borderStyle="rounded" borderColor={theme.accent} title={` ${sanitizeText(title)} `} backgroundColor={theme.panel} shouldFill paddingX={2} paddingTop={1}
    >
      <box flexDirection="column" flexGrow={1} flexShrink={1} overflow="hidden">{children}</box>
      <text fg={theme.warn} flexShrink={0} wrapMode="word">{sanitizeText(notice ?? " ")}</text>
      <text fg={theme.dim} flexShrink={0} wrapMode="word">{hint}</text>
    </box>
  );
}

export type Row = { key: string; left: string; right?: string; color?: string; detail?: string };

/** A list that keeps the selected row in view. */
export function Rows({ rows, selected, height, empty }: { rows: Row[]; selected: number; height: number; empty: string }) {
  const theme = useTheme();
  const lines = rows.some((row) => row.detail) ? 2 : 1;
  const size = Math.max(1, Math.floor(height / lines));
  const start = Math.max(0, Math.min(selected - Math.floor(size / 2), rows.length - size));
  if (!rows.length) return <text fg={theme.dim} wrapMode="word">{empty}</text>;
  return (
    <box flexDirection="column" flexShrink={0}>
      {rows.slice(start, start + size).map((row, offset) => {
        const active = start + offset === selected;
        return (
          <box key={row.key} flexDirection="column" flexShrink={0} paddingX={1} backgroundColor={active ? theme.selection : undefined}>
            <box flexDirection="row" justifyContent="space-between" height={1}>
              <text fg={row.color ?? (active ? theme.accent : theme.text)} wrapMode="none" truncate flexShrink={1}>{sanitizeText(`${active ? "›" : " "} ${row.left}`)}</text>
              {row.right !== undefined && <text fg={theme.dim} flexShrink={0}>{sanitizeText(` ${row.right}`)}</text>}
            </box>
            {row.detail && <text fg={theme.dim} height={1} wrapMode="none" truncate>{sanitizeText(`  ${row.detail}`)}</text>}
          </box>
        );
      })}
      {rows.length > size && <text fg={theme.dim}>{`  ${start + 1}–${Math.min(start + size, rows.length)} of ${rows.length}`}</text>}
    </box>
  );
}

export function Field({ label, value, placeholder, onInput, onSubmit }: {
  label: string;
  value: string;
  placeholder?: string;
  onInput(value: string): void;
  onSubmit?(): void;
}) {
  const theme = useTheme();
  return (
    <box flexDirection="row" flexShrink={0} height={1} marginBottom={1}>
      <text fg={theme.accent} flexShrink={0}>{`${label} › `}</text>
      <input
        flexGrow={1} focused value={value} placeholder={placeholder} onInput={onInput} onSubmit={() => onSubmit?.()}
        maxLength={4000} placeholderColor={theme.dim} textColor={theme.text} focusedTextColor={theme.text}
        backgroundColor={theme.panel} focusedBackgroundColor={theme.panel}
      />
    </box>
  );
}
