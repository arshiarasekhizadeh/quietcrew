import { useState } from "react";
import { useKeyboard } from "@opentui/react";
import { providers, type ProviderName } from "../providers.ts";
import { sanitizeText } from "../sanitize.ts";
import { keys, matchesKey } from "./keys.ts";
import { useTheme } from "./theme.ts";
import type { AgentRole } from "./types.ts";

export function TeamScreen({
  team,
  onChange,
  onTools,
  onClose,
}: {
  team: AgentRole[];
  onChange(team: AgentRole[]): void;
  onTools(index: number): void;
  onClose(): void;
}) {
  const theme = useTheme();
  const [row, setRow] = useState(0);
  const [editing, setEditing] = useState(false);
  const [notice, setNotice] = useState("");
  const agent = team[row];

  useKeyboard((event) => {
    if (matchesKey(event, keys.back)) {
      event.preventDefault();
      if (editing) setEditing(false);
      else onClose();
      return;
    }
    if (editing) return;
    if (matchesKey(event, keys.up) || matchesKey(event, keys.down)) {
      event.preventDefault();
      const direction = matchesKey(event, keys.up) ? -1 : 1;
      setRow((value) => (value + direction + team.length) % team.length);
    } else if (matchesKey(event, keys.approve)) {
      event.preventDefault();
      if (!agent) return;
      if (agent.access === "read" && providers[agent.provider as ProviderName]?.runsCommandsWithoutAsking) {
        setNotice("This provider requires allow_unsupervised: true for edit tasks");
        return;
      }
      onChange(team.map((item, index) => index === row ? { ...item, access: item.access === "read" ? "edit" : "read" } : item));
    } else if (event.sequence === "i") {
      event.preventDefault();
      setEditing(true);
    } else if (event.sequence === "f") {
      event.preventDefault();
      if (!agent) return;
      const candidates = team.filter((item) => item.name !== agent.name).map((item) => item.name);
      const next = candidates[(candidates.indexOf(agent.fallback ?? "") + 1) % (candidates.length + 1)];
      onChange(team.map((item, index) => index === row ? { ...item, fallback: next } : item));
    } else if (event.sequence === "t") {
      event.preventDefault();
      onTools(row);
    }
  });

  return (
    <box flexDirection="column" padding={2} flexGrow={1}>
      <text fg={theme.text} marginBottom={2}>Team</text>
      {team.map((item, index) => (
        <box key={item.name} flexDirection="column" marginBottom={1} backgroundColor={index === row ? theme.selection : theme.background}>
          <text fg={index === row ? theme.accent : theme.text}>
            {sanitizeText(`${index === row ? "›" : " "} ${item.name.padEnd(12)} ${item.provider.padEnd(12)} ${item.access}  fallback ${item.fallback ?? "none"}`)}
          </text>
          <text fg={theme.dim}>{sanitizeText(item.instructions ?? item.purpose)}</text>
        </box>
      ))}
      {editing && agent && (
        <box flexDirection="row" marginTop={1}>
          <text fg={theme.accent}>instructions › </text>
          <input
            focused
            value={agent.instructions ?? agent.purpose}
            onInput={(instructions) => onChange(team.map((item, index) => index === row ? { ...item, instructions } : item))}
            placeholder="Agent instructions"
            textColor={theme.text}
            focusedTextColor={theme.text}
            backgroundColor={theme.background}
            focusedBackgroundColor={theme.background}
          />
        </box>
      )}
      {notice && <text fg={theme.warn}>{notice}</text>}
      <text fg={theme.dim} marginTop={2}>enter access   i instructions   f fallback   t connections   esc back</text>
    </box>
  );
}
