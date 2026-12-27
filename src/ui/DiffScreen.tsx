import { useRef, useState } from "react";
import { useKeyboard } from "@opentui/react";
import { sanitizeText } from "../sanitize.ts";
import { keys, matchesKey } from "./keys.ts";
import { useTheme } from "./theme.ts";

export function DiffScreen({ diff, onApply, onDiscard, onClose }: {
  diff: string;
  onApply(): Promise<void>;
  onDiscard(): Promise<void>;
  onClose(): void;
}) {
  const theme = useTheme();
  const opened = useRef(Date.now());
  const [confirming, setConfirming] = useState(false);
  const [notice, setNotice] = useState("");

  useKeyboard((event) => {
    if (matchesKey(event, keys.back)) {
      event.preventDefault();
      onClose();
      return;
    }
    if (Date.now() - opened.current < 400) return;
    if (matchesKey(event, keys.approve)) {
      event.preventDefault();
      void onApply().catch((error: unknown) => setNotice(error instanceof Error ? error.message : String(error)));
    } else if (matchesKey(event, keys.discard)) {
      event.preventDefault();
      if (confirming) void onDiscard().catch((error: unknown) => setNotice(error instanceof Error ? error.message : String(error)));
      else {
        setConfirming(true);
        setNotice("Press x again to discard only this run's Quietcrew worktrees and branches");
      }
    }
  });

  return (
    <box flexDirection="column" flexGrow={1} padding={2}>
      <text fg={theme.text} marginBottom={1}>Diff review</text>
      <scrollbox flexGrow={1} focused>
        <text fg={theme.text}>{sanitizeText(diff || "No changes")}</text>
      </scrollbox>
      {notice && <text fg={theme.warn}>{sanitizeText(notice)}</text>}
      <text fg={theme.dim} marginTop={1}>enter apply   x discard   esc back</text>
    </box>
  );
}
