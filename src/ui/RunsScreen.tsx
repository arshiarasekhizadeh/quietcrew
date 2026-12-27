import { useState } from "react";
import { useKeyboard } from "@opentui/react";
import type { StoredRun } from "../store.ts";
import { sanitizeText } from "../sanitize.ts";
import { keys, matchesKey } from "./keys.ts";
import { useTheme } from "./theme.ts";

export function RunsScreen({ runs, onReview, onClose }: {
  runs: StoredRun[];
  onReview(run: StoredRun): Promise<void>;
  onClose(): void;
}) {
  const theme = useTheme();
  const [row, setRow] = useState(0);
  const [notice, setNotice] = useState("");
  useKeyboard((event) => {
    if (matchesKey(event, keys.back)) {
      event.preventDefault();
      onClose();
    } else if (matchesKey(event, keys.up) || matchesKey(event, keys.down)) {
      event.preventDefault();
      const direction = matchesKey(event, keys.up) ? -1 : 1;
      setRow((value) => Math.max(0, Math.min(runs.length - 1, value + direction)));
    } else if (matchesKey(event, keys.approve)) {
      event.preventDefault();
      const run = runs[row];
      if (run) void onReview(run).catch((error: unknown) => setNotice(error instanceof Error ? error.message : String(error)));
    }
  });
  return (
    <box flexDirection="column" flexGrow={1} padding={2}>
      <text fg={theme.text} marginBottom={2}>Unfinished runs</text>
      {runs.map((run, index) => (
        <box key={run.id} flexDirection="column" marginBottom={1}>
          <text fg={index === row ? theme.accent : theme.text}>{sanitizeText(`${index === row ? "›" : " "} ${run.id} · ${run.mode} · ${run.originalBranch || "detached"}`)}</text>
          <text fg={theme.dim}>{sanitizeText(`${run.tasks.length} tasks · ${run.createdAt}`)}</text>
        </box>
      ))}
      {runs.length === 0 && <text fg={theme.dim}>No unfinished runs. Nothing is deleted automatically.</text>}
      {notice && <text fg={theme.warn}>{sanitizeText(notice)}</text>}
      <text fg={theme.dim} marginTop={2}>enter review   esc back</text>
    </box>
  );
}
