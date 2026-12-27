import { useState } from "react";
import { useKeyboard } from "@opentui/react";
import { sanitizeText } from "../sanitize.ts";
import { keys, matchesKey } from "./keys.ts";
import { useTheme } from "./theme.ts";

export function WorkflowsScreen({ names, onLoad, onClose }: {
  names: string[];
  onLoad(name: string): Promise<void>;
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
      setRow((value) => Math.max(0, Math.min(names.length - 1, value + direction)));
    } else if (matchesKey(event, keys.approve)) {
      event.preventDefault();
      const name = names[row];
      if (name) void onLoad(name).catch((error: unknown) => setNotice(error instanceof Error ? error.message : String(error)));
    }
  });
  return (
    <box flexDirection="column" flexGrow={1} padding={2}>
      <text fg={theme.text} marginBottom={2}>Workflows</text>
      {names.map((name, index) => <text key={name} fg={index === row ? theme.accent : theme.text}>{sanitizeText(`${index === row ? "›" : " "} ${name}`)}</text>)}
      {names.length === 0 && <text fg={theme.dim}>No saved workflows. Press w on a plan to save it.</text>}
      {notice && <text fg={theme.warn}>{sanitizeText(notice)}</text>}
      <text fg={theme.dim} marginTop={2}>enter load for approval   esc back</text>
    </box>
  );
}
