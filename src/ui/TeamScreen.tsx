import { useState } from "react";
import { useKeyboard } from "@opentui/react";
import { providers, type ProviderName } from "../providers.ts";
import { sanitizeText } from "../sanitize.ts";
import { keys, matchesKey } from "./keys.ts";
import { useTheme } from "./theme.ts";
import type { AgentRole, ModelCatalog } from "./types.ts";

type Editing = "name" | "purpose" | "instructions";

export function TeamScreen({
  team,
  catalog,
  onChange,
  onTools,
  onModels,
  onAskLead,
  onClose,
}: {
  team: AgentRole[];
  catalog: ModelCatalog;
  onChange(team: AgentRole[]): void;
  onTools(index: number): void;
  onModels(index: number): void;
  onAskLead(): void;
  onClose(): void;
}) {
  const theme = useTheme();
  const [row, setRow] = useState(0);
  const [editing, setEditing] = useState<Editing>();
  const [removing, setRemoving] = useState(false);
  const [notice, setNotice] = useState("");
  const agent = team[row];
  const pageSize = 6;
  const pageStart = Math.floor(row / pageSize) * pageSize;
  const visibleTeam = team.slice(pageStart, pageStart + pageSize);

  function addAgent(): void {
    const firstModel = Object.values(catalog).flat()[0];
    let suffix = team.length + 1;
    while (team.some((item) => item.name === `agent-${suffix}`)) suffix += 1;
    const name = `agent-${suffix}`;
    const provider = agent?.provider ?? firstModel?.provider ?? "claude";
    const model = agent?.model ?? firstModel?.id;
    const effort = agent?.effort ?? firstModel?.efforts[0];
    onChange([...team, {
      name,
      purpose: "Custom agent",
      provider,
      model,
      effort,
      access: "read",
      status: "idle",
      instructions: "Help with assigned work and return a clear result.",
      use: [],
    }]);
    setRow(team.length);
    setNotice(`${name} added · customize its purpose, model and instructions`);
  }

  function removeAgent(): void {
    if (!agent) return;
    if (team.length === 1) {
      setNotice("Keep at least one agent");
      return;
    }
    if (!removing) {
      setRemoving(true);
      setNotice(`Press r again to remove ${agent.name}`);
      return;
    }
    onChange(team.filter((_, index) => index !== row));
    setRow(Math.max(0, row - 1));
    setRemoving(false);
    setNotice(`${agent.name} removed`);
  }

  useKeyboard((event) => {
    if (matchesKey(event, keys.back)) {
      event.preventDefault();
      if (editing) setEditing(undefined);
      else onClose();
      return;
    }
    if (editing) return;
    if (matchesKey(event, keys.up) || matchesKey(event, keys.down)) {
      event.preventDefault();
      const direction = matchesKey(event, keys.up) ? -1 : 1;
      setRow((value) => (value + direction + team.length) % team.length);
      setRemoving(false);
    } else if (matchesKey(event, keys.approve)) {
      event.preventDefault();
      if (!agent) return;
      if (agent.access === "read" && providers[agent.provider as ProviderName]?.runsCommandsWithoutAsking) {
        setNotice("This provider requires allow_unsupervised: true for edit tasks");
        return;
      }
      onChange(team.map((item, index) => index === row ? { ...item, access: item.access === "read" ? "edit" : "read" } : item));
    } else if (event.sequence === "a") {
      event.preventDefault();
      addAgent();
    } else if (event.sequence === "r") {
      event.preventDefault();
      removeAgent();
    } else if (event.sequence === "n") {
      event.preventDefault();
      setEditing("name");
    } else if (event.sequence === "p") {
      event.preventDefault();
      setEditing("purpose");
    } else if (event.sequence === "i") {
      event.preventDefault();
      setEditing("instructions");
    } else if (event.sequence === "f") {
      event.preventDefault();
      if (!agent) return;
      const candidates = team.filter((item) => item.name !== agent.name).map((item) => item.name);
      const next = candidates[(candidates.indexOf(agent.fallback ?? "") + 1) % (candidates.length + 1)];
      onChange(team.map((item, index) => index === row ? { ...item, fallback: next } : item));
    } else if (event.sequence === "m") {
      event.preventDefault();
      onModels(row);
    } else if (event.sequence === "t") {
      event.preventDefault();
      onTools(row);
    } else if (event.sequence === "l") {
      event.preventDefault();
      onAskLead();
    }
  });

  const inputValue = editing === "name" ? agent?.name : editing === "purpose" ? agent?.purpose : agent?.instructions ?? agent?.purpose;
  return (
    <box flexDirection="column" padding={2} flexGrow={1}>
      <text fg={theme.text} marginBottom={2}>Team</text>
      {visibleTeam.map((item, visibleIndex) => {
        const index = pageStart + visibleIndex;
        return (
          <box key={item.name} flexDirection="column" marginBottom={1} flexShrink={0} backgroundColor={index === row ? theme.selection : theme.background}>
            <text fg={index === row ? theme.accent : theme.text}>
              {sanitizeText(`${index === row ? "›" : " "} ${item.name.padEnd(12)} ${item.provider.padEnd(12)} ${item.access}  fallback ${item.fallback ?? "none"}`)}
            </text>
            <text fg={theme.dim}>{sanitizeText(item.purpose)}</text>
          </box>
        );
      })}
      {team.length > pageSize && <text fg={theme.dim}>{`${pageStart + 1}–${Math.min(pageStart + pageSize, team.length)} of ${team.length}`}</text>}
      {editing && agent && (
        <box flexDirection="row" marginTop={1} flexShrink={0}>
          <text fg={theme.accent}>{`${editing} › `}</text>
          <input
            key={editing}
            focused
            value={inputValue}
            onInput={(value) => onChange(team.map((item, index) => {
              if (index !== row) return item;
              if (editing === "name") return { ...item, name: value };
              if (editing === "purpose") return { ...item, purpose: value };
              return { ...item, instructions: value };
            }))}
            placeholder={`Agent ${editing}`}
            onSubmit={() => setEditing(undefined)}
            textColor={theme.text}
            focusedTextColor={theme.text}
            backgroundColor={theme.background}
            focusedBackgroundColor={theme.background}
          />
        </box>
      )}
      {notice && <text fg={theme.warn}>{sanitizeText(notice)}</text>}
      <box flexDirection="column" marginTop={2} flexShrink={0}>
        <text fg={theme.dim}>a add   r remove   n name   p purpose   i instructions   m model</text>
        <text fg={theme.dim}>enter access   f fallback   t connections   l ask lead to design team   esc back</text>
      </box>
    </box>
  );
}
