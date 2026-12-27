import { useState } from "react";
import { useKeyboard } from "@opentui/react";
import { sanitizeText } from "../sanitize.ts";
import { keys, matchesKey } from "./keys.ts";
import { useTheme } from "./theme.ts";
import type { AgentRole, ConnectionInfo } from "./types.ts";

export function ConnectionsScreen({
  agent,
  connections,
  onChange,
  onImport,
  onClose,
}: {
  agent: AgentRole;
  connections: ConnectionInfo[];
  onChange(agent: AgentRole): void;
  onImport(): Promise<void>;
  onClose(): void;
}) {
  const theme = useTheme();
  const [row, setRow] = useState(0);
  const assigned = new Set(agent.use ?? []);

  useKeyboard((event) => {
    if (matchesKey(event, keys.back)) {
      event.preventDefault();
      onClose();
    } else if (matchesKey(event, keys.up) || matchesKey(event, keys.down)) {
      event.preventDefault();
      const direction = matchesKey(event, keys.up) ? -1 : 1;
      setRow((value) => Math.max(0, Math.min(connections.length - 1, value + direction)));
    } else if (matchesKey(event, keys.select) || matchesKey(event, keys.approve)) {
      event.preventDefault();
      const connection = connections[row];
      if (!connection) return;
      const next = new Set(assigned);
      if (next.has(connection.name)) next.delete(connection.name);
      else next.add(connection.name);
      onChange({ ...agent, use: [...next] });
    } else if (event.sequence === "i") {
      event.preventDefault();
      void onImport();
    }
  });

  return (
    <box flexDirection="column" padding={2} flexGrow={1}>
      <text fg={theme.text} marginBottom={1}>Connections · {sanitizeText(agent.name)}</text>
      <text fg={theme.dim} marginBottom={2}>MCP servers and script tools assigned to this agent</text>
      {connections.map((connection, index) => (
        <box key={connection.name} flexDirection="column" marginBottom={1}>
          <text fg={index === row ? theme.accent : theme.text}>
            {sanitizeText(`${assigned.has(connection.name) ? "+" : " "} ${connection.name.padEnd(18)} ${connection.kind}`)}
          </text>
          <text fg={connection.warning ? theme.warn : theme.dim}>{sanitizeText(connection.warning ?? connection.about)}</text>
        </box>
      ))}
      {connections.length === 0 && <text fg={theme.dim}>No connections registered. Press i to import.</text>}
      <text fg={theme.dim} marginTop={2}>space assign   i import   esc back</text>
    </box>
  );
}
