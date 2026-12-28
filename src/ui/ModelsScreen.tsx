import { useMemo, useState } from "react";
import { useKeyboard } from "@opentui/react";
import { demoTeam } from "../demo.ts";
import { sanitizeText } from "../sanitize.ts";
import { bindingLabel, keys, matchesKey } from "./keys.ts";
import { useTheme } from "./theme.ts";
import type { AgentRole, ModelCatalog, ModelChoice } from "./types.ts";

export type ModelsScreenProps = {
  team: AgentRole[];
  catalog: ModelCatalog;
  onChange(team: AgentRole[]): void;
  onClose(): void;
  providerFilter?: string;
  initialRow?: number;
  onOverride?(model: ModelChoice, effort?: string): void;
};

export function allModels(catalog: ModelCatalog): ModelChoice[] {
  return Object.values(catalog).flat();
}

export function filterModels(catalog: ModelCatalog, query: string): ModelChoice[] {
  const needle = query.trim().toLowerCase();
  return allModels(catalog).filter((choice) =>
    `${choice.provider}/${choice.id} ${choice.label ?? ""}`.toLowerCase().includes(needle),
  );
}

export function ModelsScreen({ team, catalog, onChange, onClose, providerFilter, initialRow = 0, onOverride }: ModelsScreenProps) {
  const theme = useTheme();
  const [row, setRow] = useState(initialRow);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [preset, setPreset] = useState("balanced");
  const [search, setSearch] = useState("");
  const [choosing, setChoosing] = useState(false);
  const [choice, setChoice] = useState(0);
  const [notice, setNotice] = useState("");
  const matches = useMemo(
    () => filterModels(catalog, search).filter((model) => !providerFilter || model.provider === providerFilter),
    [catalog, search, providerFilter],
  );
  const pageSize = 6;
  const pageStart = Math.floor(choice / pageSize) * pageSize;
  const visibleModels = matches.slice(pageStart, pageStart + pageSize);
  const active = team[row] ?? team[0];

  function targets(index: number): number[] {
    return selected.size > 0 ? [...selected] : [index];
  }

  function chooseModel(model: ModelChoice): void {
    if (onOverride) {
      onOverride(model);
      onClose();
      return;
    }
    const changed = team.map((agent, index) =>
      targets(row).includes(index)
        ? { ...agent, provider: model.provider, model: model.id, effort: model.efforts.length === 0 ? undefined : model.efforts.includes(agent.effort ?? "") ? agent.effort : model.efforts[0] }
        : agent,
    );
    onChange(changed);
    setSelected(new Set());
    onClose();
  }

  function cycleEffort(direction: number): void {
    if (!active) return;
    const model = allModels(catalog).find((item) => item.provider === active.provider && item.id === active.model);
    const efforts = model?.efforts ?? (active.effort ? [active.effort] : []);
    if (efforts.length === 0) {
      setNotice("This provider has no effort option");
      return;
    }
    const current = Math.max(0, efforts.indexOf(active.effort ?? ""));
    const effort = efforts[(current + direction + efforts.length) % efforts.length] ?? active.effort ?? "default";
    if (onOverride) {
      const modelChoice = model ?? { provider: active.provider, id: active.model ?? "", efforts };
      onOverride(modelChoice, effort);
      return;
    }
    onChange(team.map((agent, index) => targets(row).includes(index) ? { ...agent, effort } : agent));
  }

  function cyclePreset(): void {
    if (preset === "balanced") {
      onChange(team.map((agent) => ({ ...agent, effort: agent.provider === "opencode" ? "default" : "high" })));
      setPreset("careful");
    } else if (preset === "careful") {
      onChange(team.map((agent) => ({ ...agent, provider: "opencode", model: "fake/local", effort: "default" })));
      setPreset("local");
    } else {
      onChange(demoTeam.map((agent) => ({ ...agent })));
      setPreset("balanced");
    }
  }

  useKeyboard((event) => {
    if (matchesKey(event, keys.back)) {
      event.preventDefault();
      if (choosing) {
        setChoosing(false);
        setSearch("");
      } else {
        onClose();
      }
      return;
    }
    if (matchesKey(event, keys.up) || matchesKey(event, keys.down)) {
      event.preventDefault();
      const direction = matchesKey(event, keys.up) ? -1 : 1;
      if (choosing) {
        setChoice((value) => Math.max(0, Math.min(Math.max(0, matches.length - 1), value + direction)));
      } else {
        setRow((value) => (value + direction + team.length) % team.length);
      }
      return;
    }
    if (matchesKey(event, keys.approve)) {
      event.preventDefault();
      if (choosing) {
        const model = matches[choice] ?? matches[0];
        if (model) chooseModel(model);
      } else {
        setSearch("");
        setChoice(0);
        setChoosing(true);
      }
      return;
    }
    if (choosing) return;

    if (matchesKey(event, keys.left) || matchesKey(event, keys.right)) {
      event.preventDefault();
      cycleEffort(matchesKey(event, keys.left) ? -1 : 1);
    } else if (matchesKey(event, keys.select)) {
      event.preventDefault();
      setSelected((current) => {
        const next = new Set(current);
        if (next.has(row)) next.delete(row);
        else next.add(row);
        return next;
      });
    } else if (matchesKey(event, keys.save)) {
      event.preventDefault();
      setPreset("custom");
      setNotice("Preset saved for this demo");
    } else if (matchesKey(event, keys.preset)) {
      event.preventDefault();
      cyclePreset();
    } else if (event.sequence.length === 1 && !event.ctrl && !event.meta && /\S/.test(event.sequence)) {
      event.preventDefault();
      setSearch(event.sequence);
      setChoice(0);
      setChoosing(true);
    }
  });

  return (
    <box flexDirection="column" flexGrow={1} padding={2}>
      <box flexDirection="row" justifyContent="space-between" marginBottom={2}>
        <text fg={theme.text}>Models</text>
        <text fg={theme.dim}>{sanitizeText(`preset  ${preset} ▾`)}</text>
      </box>
      {team.map((agent, index) => {
        const selectedModel = allModels(catalog).find((model) => model.provider === agent.provider && model.id === agent.model);
        const missing = !selectedModel;
        const modelText = selectedModel?.label ?? agent.model ?? "missing";
        const marker = selected.has(index) ? "+" : index === row ? "›" : " ";
        return (
          <box key={agent.name} flexDirection="row" backgroundColor={index === row ? theme.selection : theme.background}>
            <text fg={index === row ? theme.accent : theme.text}>
              {sanitizeText(`${marker} ${agent.name.padEnd(12)} ${agent.provider.padEnd(12)} ${modelText.padEnd(22)}`)}
            </text>
            <text fg={missing ? theme.error : theme.dim}>
              {sanitizeText(missing ? "missing" : index === row ? `‹ ${agent.effort ?? "default"} ›` : agent.effort ?? "default")}
            </text>
          </box>
        );
      })}
      {choosing && (
        <box flexDirection="column" marginTop={2}>
          <box flexDirection="row">
            <text fg={theme.accent}>› </text>
            <input
              value={search}
              focused
              onInput={(value) => { setSearch(value); setChoice(0); }}
              placeholder="search all models"
              placeholderColor={theme.dim}
              textColor={theme.text}
              focusedTextColor={theme.text}
              backgroundColor={theme.background}
              focusedBackgroundColor={theme.background}
            />
          </box>
          {visibleModels.map((model, index) => {
            const absoluteIndex = pageStart + index;
            return (
              <text key={`${model.provider}/${model.id}`} fg={absoluteIndex === choice ? theme.accent : theme.dim}>
                {sanitizeText(`${absoluteIndex === choice ? "›" : " "} ${model.provider}/${model.id}${model.label ? ` · ${model.label}` : ""}`)}
              </text>
            );
          })}
          {matches.length > pageSize && (
            <text fg={theme.dim}>{`${pageStart + 1}–${Math.min(pageStart + pageSize, matches.length)} of ${matches.length}`}</text>
          )}
          {matches.length === 0 && <text fg={theme.warn}>No matching models</text>}
        </box>
      )}
      {notice && <text fg={theme.accent}>{notice}</text>}
      <box marginTop={2}>
        <text fg={theme.dim}>
          {choosing
            ? `type to search   ${bindingLabel(keys.up)}/${bindingLabel(keys.down)} choose   enter select   esc back`
            : `type to search all models    ←→ effort    space select several    ${keys.save} save preset    ${keys.preset} preset    esc back`}
        </text>
      </box>
    </box>
  );
}
