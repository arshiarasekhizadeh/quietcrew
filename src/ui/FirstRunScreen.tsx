import { useKeyboard } from "@opentui/react";
import type { AgentConfig } from "../config.ts";
import { sanitizeText } from "../sanitize.ts";
import { keys, matchesKey } from "./keys.ts";
import { ThemeContext, getTheme } from "./theme.ts";

export function FirstRunScreen({ team, onConfirm, onCancel }: {
  team: AgentConfig[];
  onConfirm(): void;
  onCancel(): void;
}) {
  const theme = getTheme("quiet");
  useKeyboard((event) => {
    if (matchesKey(event, keys.approve)) {
      event.preventDefault();
      onConfirm();
    } else if (matchesKey(event, keys.back)) {
      event.preventDefault();
      onCancel();
    }
  });
  return (
    <ThemeContext.Provider value={theme}>
      <box flexDirection="column" padding={2} backgroundColor={theme.background} width="100%" height="100%">
        <text fg={theme.text} marginBottom={2}>Welcome to Quietcrew</text>
        <text fg={theme.dim} marginBottom={2}>Review the proposed team. Models came from the installed providers.</text>
        {team.map((agent) => (
          <box key={agent.name} flexDirection="column" marginBottom={1}>
            <text fg={theme.accent}>{sanitizeText(`${agent.name} · ${agent.provider} · ${agent.model} · ${agent.access}`)}</text>
            <text fg={theme.dim}>{sanitizeText(agent.about)}</text>
            {agent.warnings.map((warning) => <text key={warning} fg={theme.warn}>{sanitizeText(warning)}</text>)}
          </box>
        ))}
        {team.length === 0 && <text fg={theme.warn} marginBottom={1}>No providers found. You can save an empty setup and use --demo.</text>}
        <text fg={theme.text} marginTop={2}>enter save team   esc cancel</text>
      </box>
    </ThemeContext.Provider>
  );
}
