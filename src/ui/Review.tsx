import { useEffect, useMemo, useRef, useState } from "react";
import { pathToFiletype, type ScrollBoxRenderable, type SyntaxStyle } from "@opentui/core";
import { useKeyboard } from "@opentui/react";
import { sanitizeText } from "../sanitize.ts";
import type { CrewTask } from "../scheduler.ts";
import { keys, matchesKey, verticalStep } from "./keys.ts";
import { useTheme } from "./theme.ts";
import { Popup } from "./widgets.tsx";

export type FileDiff = { path: string; text: string; drawable: boolean; hidden: number };

const maxLines = 2_000;

/** Splits a diff into files. Very long files are cut, and the cut is reported. */
export function splitDiff(diff: string): FileDiff[] {
  return diff.split(/^(?=diff --git )/m).filter((part) => part.startsWith("diff --git ")).map((part) => {
    const lines = part.trimEnd().split("\n");
    const target = lines.find((line) => line.startsWith("+++ b/"))?.slice(6)
      ?? lines.find((line) => line.startsWith("--- a/"))?.slice(6)
      ?? / b\/(.*)$/.exec(lines[0]!)?.[1]
      ?? lines[0]!;
    return {
      path: target.replace(/\t$/, ""),
      text: `${lines.length > maxLines ? cut(lines) : lines.join("\n")}\n`,
      drawable: lines.some((line) => line.startsWith("@@ ")),
      hidden: Math.max(0, lines.length - maxLines),
    };
  });
}

/** A cut hunk needs new line counts in its header, or it cannot be drawn. */
function cut(lines: string[]): string {
  const kept = lines.slice(0, maxLines);
  const start = kept.findLastIndex((line) => line.startsWith("@@ "));
  if (start >= 0) {
    const body = kept.slice(start + 1);
    const count = (signs: RegExp) => body.filter((line) => line === "" || signs.test(line)).length;
    kept[start] = kept[start]!.replace(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/, `@@ -$1,${count(/^[ -]/)} +$2,${count(/^[ +]/)} @@`);
  }
  return kept.join("\n");
}

export function Review({ task, load, width, syntax, onAccept, onReject, onRequest, onClose }: {
  task: CrewTask;
  load(id: string): Promise<string>;
  width: number;
  syntax: SyntaxStyle;
  onAccept(): Promise<void>;
  onReject(): Promise<void>;
  onRequest(): void;
  onClose(): void;
}) {
  const theme = useTheme();
  const scroll = useRef<ScrollBoxRenderable>(null);
  const [diff, setDiff] = useState<string>();
  const [index, setIndex] = useState(0);
  const [split, setSplit] = useState(width >= 150);
  const [rejecting, setRejecting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string>();
  const files = useMemo(() => splitDiff(sanitizeText(diff ?? "")), [diff]);
  const file = files[index];
  const decidable = task.state === "review";

  useEffect(() => {
    let current = true;
    load(task.id).then(
      (text) => { if (current) setDiff(text); },
      (error: unknown) => { if (current) setNotice(error instanceof Error ? error.message : String(error)); },
    );
    return () => { current = false; };
  }, [task.id]);

  function decide(action: () => Promise<void>): void {
    setBusy(true);
    setNotice("Applying your decision…");
    action().then(onClose, (error: unknown) => {
      setNotice(error instanceof Error ? error.message : String(error));
      setBusy(false);
      setRejecting(false);
    });
  }

  useKeyboard((event) => {
    if (matchesKey(event, keys.quit)) return;
    event.preventDefault();
    if (busy) return;
    if (rejecting && event.name !== "x") {
      setRejecting(false);
      setNotice(undefined);
    }
    const step = verticalStep(event);
    if (matchesKey(event, keys.back)) onClose();
    else if (step) scroll.current?.scrollBy(step * 2);
    else if (matchesKey(event, keys.scrollUp)) scroll.current?.scrollBy(-0.8, "viewport");
    else if (matchesKey(event, keys.scrollDown)) scroll.current?.scrollBy(0.8, "viewport");
    else if (matchesKey(event, keys.left) || matchesKey(event, keys.right)) {
      setIndex((value) => Math.max(0, Math.min(files.length - 1, value + (matchesKey(event, keys.left) ? -1 : 1))));
      scroll.current?.scrollTo(0);
    } else if (event.ctrl || event.meta) return;
    else if (event.name === "v") setSplit((value) => !value);
    else if (event.name === "m") onRequest();
    else if (event.name === "a" && decidable && diff !== undefined) decide(onAccept);
    else if (event.name === "x" && decidable) {
      if (rejecting) decide(onReject);
      else {
        setRejecting(true);
        setNotice(`Press x again to delete ${task.agent}'s changes`);
      }
    }
  });

  return (
    <Popup
      title={`Review ${task.id} · ${task.title}`}
      notice={notice}
      hint={`${decidable ? "a accept   x reject   " : ""}m ask for changes   ←→ file   ↑↓ scroll   v ${split ? "one column" : "side by side"}   esc close`}
    >
      <box flexDirection="row" flexShrink={0} height={1} marginBottom={1}>
        <text fg={theme.text} wrapMode="none" truncate flexShrink={1}>{sanitizeText(file?.path ?? (diff === undefined ? "Loading changes…" : "No changes"))}</text>
        {files.length > 1 && <text fg={theme.dim} flexShrink={0}>{`   file ${index + 1} of ${files.length}`}</text>}
        {task.changes && <text fg={theme.success} flexShrink={0}>{`   +${task.changes.added}`}</text>}
        {task.changes && <text fg={theme.error} flexShrink={0}>{` -${task.changes.removed}`}</text>}
      </box>
      {file && (
        <scrollbox ref={scroll} flexGrow={1} flexShrink={1} scrollX={false}>
          {file.hidden > 0 && <text fg={theme.warn} wrapMode="word">{`This file is long. ${file.hidden} more lines are part of the change but not shown here.`}</text>}
          {file.drawable ? (
            <diff
              key={`${file.path}:${split}`} diff={file.text} view={split ? "split" : "unified"} filetype={pathToFiletype(file.path)} syntaxStyle={syntax} wrapMode="word" showLineNumbers
              fg={theme.text} lineNumberFg={theme.dim} lineNumberBg={theme.panel} contextBg={theme.panel}
              addedBg={theme.addedBg} removedBg={theme.removedBg} addedLineNumberBg={theme.addedBg} removedLineNumberBg={theme.removedBg}
              addedSignColor={theme.success} removedSignColor={theme.error}
            />
          ) : <text fg={theme.dim} wrapMode="word">{file.text}</text>}
        </scrollbox>
      )}
    </Popup>
  );
}
