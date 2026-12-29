import { memo, type RefObject } from "react";
import type { ScrollBoxRenderable, SyntaxStyle } from "@opentui/core";
import { visibleReply } from "../plan.ts";
import { sanitizeText } from "../sanitize.ts";
import type { Entry } from "../state.ts";
import { useTheme } from "./theme.ts";
import { Spinner } from "./widgets.tsx";

/** Neighbouring tool calls become one group, shown as a single row. */
export function groupEntries(entries: Entry[]): Array<Entry | Entry[]> {
  const groups: Array<Entry | Entry[]> = [];
  for (const entry of entries) {
    const last = groups.at(-1);
    if (entry.kind !== "tool") {
      // A reply that holds only a request to Quietcrew has nothing to show.
      if (entry.kind !== "agent" || visibleReply(entry.text).trim()) groups.push(entry);
    } else if (Array.isArray(last)) last.push(entry);
    else groups.push([entry]);
  }
  return groups;
}

function ToolRow({ entry, more, working }: { entry: Entry; more: number; working: boolean }) {
  const theme = useTheme();
  const failed = entry.status === "failed";
  return (
    <box flexDirection="row" height={1} paddingLeft={1} flexShrink={0}>
      {working && entry.status === "running" ? <Spinner color={theme.accent} /> : <text fg={failed ? theme.error : theme.dim} flexShrink={0}>{failed ? "✕" : "✓"}</text>}
      <text fg={theme.dim} wrapMode="none" truncate flexShrink={1}>{sanitizeText(` ${entry.text.replace(/\s+/g, " ")}`)}</text>
      {more > 0 && <text fg={theme.dim} flexShrink={0}>{`  +${more} earlier ${more === 1 ? "step" : "steps"}`}</text>}
    </box>
  );
}

const Message = memo(function Message({ entry, name, color, streaming, syntax }: { entry: Entry; name: string; color?: string; streaming: boolean; syntax: SyntaxStyle }) {
  const theme = useTheme();
  if (entry.kind === "you") {
    return (
      <box marginTop={1} flexShrink={0} border={["left"]} borderStyle="heavy" borderColor={theme.accent} backgroundColor={theme.panel} paddingX={1}>
        <text fg={theme.text} wrapMode="word">{sanitizeText(entry.text)}</text>
      </box>
    );
  }
  if (entry.kind === "agent") {
    return (
      <box marginTop={1} flexDirection="column" flexShrink={0} paddingLeft={1}>
        <text fg={color}>{sanitizeText(name)}</text>
        <markdown content={sanitizeText(visibleReply(entry.text)).trim()} syntaxStyle={syntax} streaming={streaming} conceal fg={theme.text} />
      </box>
    );
  }
  return (
    <box marginTop={1} flexShrink={0} paddingLeft={1}>
      <text fg={entry.kind === "error" ? theme.error : theme.dim} wrapMode="word">{sanitizeText(`${entry.kind === "error" ? "✕" : "·"} ${entry.text}`)}</text>
    </box>
  );
});

export function Conversation({ entries, name, color, working, details, syntax, scroll }: {
  entries: Entry[];
  name: string;
  color?: string;
  working: boolean;
  details: boolean;
  syntax: SyntaxStyle;
  scroll: RefObject<ScrollBoxRenderable | null>;
}) {
  const theme = useTheme();
  const groups = groupEntries(entries);
  const last = groups.at(-1);
  const stepShown = Array.isArray(last) && last.at(-1)!.status === "running";
  return (
    <scrollbox ref={scroll} flexGrow={1} flexShrink={1} stickyScroll stickyStart="bottom" scrollX={false} verticalScrollbarOptions={{ visible: false }}>
      {groups.map((group) => Array.isArray(group) ? (
        <box key={group[0]!.id} flexDirection="column" flexShrink={0} marginTop={1}>
          {(details ? group : group.slice(-1)).map((entry) => <ToolRow key={entry.id} entry={entry} working={working} more={details ? 0 : group.length - 1} />)}
        </box>
      ) : (
        <Message key={group.id} entry={group} name={name} color={color} syntax={syntax} streaming={working && group === last} />
      ))}
      {working && !stepShown && (
        <box flexDirection="row" marginTop={1} paddingLeft={1} flexShrink={0}>
          <Spinner color={color} />
          <text fg={theme.dim}>{sanitizeText(` ${name} is working`)}</text>
        </box>
      )}
    </scrollbox>
  );
}
