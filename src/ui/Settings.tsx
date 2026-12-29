import { useEffect, useState } from "react";
import { useKeyboard } from "@opentui/react";
import { splitModelId } from "../acp.ts";
import { providers, type ProviderName } from "../providers.ts";
import type { StoredRun } from "../store.ts";
import { Composer } from "./Composer.tsx";
import { keys, matchesKey, verticalStep } from "./keys.ts";
import { agentColor, useTheme } from "./theme.ts";
import type { AgentRole, Backend, ModelCatalog, ModelChoice, UsageLimit } from "./types.ts";
import { detailedUsage } from "./usage.ts";
import { Field, Popup, Rows, type Row } from "./widgets.tsx";

export const settingsTabs = ["Actions", "Team", "Models", "Connections", "Workflows", "History", "Usage"] as const;
export type SettingsTab = (typeof settingsTabs)[number];
export type Action = { label: string; hint?: string; run(): void };

type Pane = {
  backend: Backend;
  height: number;
  /** The agent that Team, Models and Connections are working on. */
  agent: number;
  setAgent(index: number): void;
  say(text?: string): void;
  /** Runs something that can fail and shows why it did. */
  attempt(work: Promise<unknown>, done?: string): void;
  setHint(hint: string): void;
  /** While true, tab does not leave the pane, so half-typed text is not lost. */
  setTyping(typing: boolean): void;
  open(tab: SettingsTab): void;
  onClose(): void;
};

export function Settings({ backend, tab, onTab, actions, usage, height, onDesignTeam, onResumed, onClose }: {
  backend: Backend;
  tab: SettingsTab;
  onTab(tab: SettingsTab): void;
  actions: Action[];
  usage?: UsageLimit[];
  height: number;
  onDesignTeam(): void;
  onResumed(): void;
  onClose(): void;
}) {
  const theme = useTheme();
  const [agent, setAgent] = useState(0);
  const [notice, say] = useState<string>();
  const [hint, setHint] = useState("");
  const [typing, setTyping] = useState(false);
  useEffect(() => {
    say(undefined);
    setTyping(false);
  }, [tab]);
  useKeyboard((event) => {
    if (typing || !(matchesKey(event, keys.focus) || matchesKey(event, keys.previous))) return;
    event.preventDefault();
    const step = matchesKey(event, keys.focus) ? 1 : -1;
    onTab(settingsTabs[(settingsTabs.indexOf(tab) + step + settingsTabs.length) % settingsTabs.length]!);
  });
  const pane: Pane = {
    backend, agent: Math.min(agent, backend.team().length - 1), setAgent, say, setHint, setTyping, open: onTab, onClose, height: height - 11,
    attempt: (work, done) => void work.then(
      (result) => say(typeof result === "string" ? result : done),
      (error: unknown) => say(error instanceof Error ? error.message : String(error)),
    ),
  };
  return (
    <Popup title="Settings" notice={notice} hint={`${hint}${typing ? "" : "   tab next page   esc close"}`}>
      <box flexDirection="row" flexShrink={0} height={1} marginBottom={1}>
        {settingsTabs.map((name) => (
          <box key={name} paddingX={1} flexShrink={0} backgroundColor={name === tab ? theme.selection : undefined} onMouseDown={() => onTab(name)}>
            <text fg={name === tab ? theme.accent : theme.dim}>{name}</text>
          </box>
        ))}
      </box>
      {tab === "Actions" && <ActionsPane {...pane} actions={actions} />}
      {tab === "Team" && <TeamPane {...pane} onDesignTeam={onDesignTeam} />}
      {tab === "Models" && <ModelsPane {...pane} />}
      {tab === "Connections" && <ConnectionsPane {...pane} />}
      {tab === "Workflows" && <WorkflowsPane {...pane} />}
      {tab === "History" && <HistoryPane {...pane} onResumed={onResumed} />}
      {tab === "Usage" && <UsagePane {...pane} usage={usage} />}
    </Popup>
  );
}

function useHint(pane: Pane, hint: string): void {
  useEffect(() => pane.setHint(hint), [hint]);
}

function useTyping(pane: Pane, typing: boolean): void {
  useEffect(() => pane.setTyping(typing), [typing]);
}

const move = (row: number, step: number, count: number) => Math.max(0, Math.min(count - 1, row + step));

function ActionsPane(pane: Pane & { actions: Action[] }) {
  const [search, setSearch] = useState("");
  const [row, setRow] = useState(0);
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  const found = pane.actions.filter((action) => words.every((word) => action.label.toLowerCase().includes(word)));
  useHint(pane, "type to search   ↑↓ choose   enter run");
  useKeyboard((event) => {
    const step = verticalStep(event);
    if (step) setRow((value) => move(value, step, found.length));
    else if (matchesKey(event, keys.enter)) found[row]?.run();
    else if (matchesKey(event, keys.back)) pane.onClose();
    else return;
    event.preventDefault();
  });
  return (
    <>
      <Field label="Search" value={search} placeholder="actions, settings, themes, workflows" onInput={(value) => { setSearch(value); setRow(0); }} />
      <Rows rows={found.map((action) => ({ key: action.label, left: action.label, right: action.hint }))} selected={row} height={pane.height - 2} empty="Nothing matches." />
    </>
  );
}

const fields = ["name", "purpose", "instructions", "model", "effort", "access", "fallback", "connections"] as const;

function next<T>(values: T[], current: T, step = 1): T {
  return values[(Math.max(0, values.indexOf(current)) + step + values.length) % values.length]!;
}

function effortsOf(catalog: ModelCatalog, agent: AgentRole): string[] {
  return catalog[agent.provider]?.find((model) => model.id === agent.model)?.efforts ?? catalog[agent.provider]?.[0]?.efforts ?? [];
}

function TeamPane(pane: Pane & { onDesignTeam(): void }) {
  const theme = useTheme();
  const { backend } = pane;
  const team = backend.team();
  const agent = team[pane.agent]!;
  const [field, setField] = useState<number>();
  const [text, setText] = useState<string>();
  const [removing, setRemoving] = useState(false);
  const typing = text !== undefined;
  const unsupervised = providers[agent.provider as ProviderName]?.runsCommandsWithoutAsking === true;
  useTyping(pane, typing);
  useHint(pane, typing ? "enter save   ctrl+j new line   esc cancel" : field === undefined ? "enter edit   a add   r remove   l let the lead design a team" : "enter change   esc back to the team");

  const save = (change: Partial<AgentRole>) =>
    pane.attempt(backend.updateTeam(team.map((item, index) => index === pane.agent ? { ...item, ...change } : item)));

  function change(name: (typeof fields)[number]): void {
    if (name === "name" || name === "purpose" || name === "instructions") setText(agent[name] ?? agent.purpose);
    else if (name === "model") pane.open("Models");
    else if (name === "connections") pane.open("Connections");
    else if (name === "access") {
      save({ access: agent.access === "read" ? "edit" : "read" });
      if (agent.access === "read" && unsupervised) pane.say(`${agent.provider} changes files without asking, so it still only gets read tasks unless config.yaml has allow_unsupervised: true`);
    } else if (name === "effort") {
      const efforts = effortsOf(backend.models(), agent);
      if (efforts.length) save({ effort: next<string | undefined>(efforts, agent.effort) });
      else pane.say("This model has no effort setting");
    } else save({ fallback: next<string | undefined>([undefined, ...team.filter((item) => item !== agent).map((item) => item.name)], agent.fallback) });
  }

  function add(): void {
    let number = team.length + 1;
    while (team.some((item) => item.name === `agent-${number}`)) number += 1;
    const model = Object.values(backend.models()).flat()[0];
    const provider = agent.provider;
    pane.attempt(backend.updateTeam([...team, {
      name: `agent-${number}`, purpose: "Describe what this agent is for", provider: provider ?? model?.provider, model: agent.model ?? model?.id, effort: agent.effort,
      access: unsupervised ? "read" : "edit", instructions: "Do the assigned work and return a clear result.", use: [],
    }]).then(() => {
      pane.setAgent(team.length);
      setField(0);
    }));
  }

  useKeyboard((event) => {
    if (typing) {
      if (!matchesKey(event, keys.back)) return;
      event.preventDefault();
      setText(undefined);
      return;
    }
    const step = verticalStep(event);
    if (step && field !== undefined) setField(move(field, step, fields.length));
    else if (step) pane.setAgent(move(pane.agent, step, team.length));
    else if (matchesKey(event, keys.enter)) {
      if (field === undefined) setField(0);
      else change(fields[field]!);
    } else if (matchesKey(event, keys.back)) {
      if (field === undefined) pane.onClose();
      else setField(undefined);
    } else if (field === undefined && !event.ctrl && event.name === "a") add();
    else if (field === undefined && !event.ctrl && event.name === "l") pane.onDesignTeam();
    else if (field === undefined && !event.ctrl && event.name === "r") {
      if (team.length === 1) pane.say("Keep at least one agent");
      else if (!removing) pane.say(`Press r again to remove ${agent.name}`);
      else pane.attempt(backend.updateTeam(team.filter((item) => item !== agent)), `${agent.name} removed`);
      setRemoving(!removing && team.length > 1);
      event.preventDefault();
      return;
    } else return;
    event.preventDefault();
    setRemoving(false);
  });

  if (field === undefined) {
    return (
      <Rows
        rows={team.map((item, index) => ({
          key: item.name, left: `${item.name}${item.name === backend.leadName() ? " (lead)" : ""}`, color: agentColor(theme, index),
          right: `${item.provider}/${item.model ?? "default"} · ${item.access === "edit" ? "can edit" : "read only"}`, detail: item.purpose,
        }))}
        selected={pane.agent} height={pane.height} empty=""
      />
    );
  }
  const values: Record<(typeof fields)[number], string> = {
    name: agent.name,
    purpose: agent.purpose,
    instructions: (agent.instructions ?? agent.purpose).replace(/\s+/g, " "),
    model: `${agent.provider}/${agent.model ?? "default"}`,
    effort: agent.effort ?? "default",
    access: agent.access === "edit" ? "can edit files" : "read only",
    fallback: agent.fallback ?? "none",
    connections: agent.use?.join(", ") || "none",
  };
  return (
    <>
      <text fg={agentColor(theme, pane.agent)} marginBottom={1}>{agent.name}</text>
      <Rows rows={fields.map((name) => ({ key: name, left: `${name.padEnd(13)}${values[name]}` }))} selected={field} height={Math.max(8, pane.height - 8)} empty="" />
      {typing && (
        <box border borderStyle="rounded" borderColor={theme.accent} marginTop={1} flexShrink={0} title={` ${fields[field]} `}>
          <Composer
            initial={text} focused height={fields[field] === "instructions" ? 4 : 1} placeholder="" onInput={() => undefined}
            onSubmit={(value) => {
              save({ [fields[field]!]: value.trim() });
              setText(undefined);
            }}
          />
        </box>
      )}
    </>
  );
}

export function filterModels(catalog: ModelCatalog, query: string): ModelChoice[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return Object.values(catalog).flat().filter((choice) => {
    const text = `${choice.provider}/${choice.id} ${choice.label ?? ""}`.toLowerCase();
    return words.every((word) => text.includes(word));
  });
}

function ModelsPane(pane: Pane) {
  const theme = useTheme();
  const { backend } = pane;
  const team = backend.team();
  const catalog = backend.models();
  const agent = team[pane.agent]!;
  const [marked, setMarked] = useState<string[]>([]);
  const [search, setSearch] = useState<string>();
  const [choice, setChoice] = useState(0);
  const [preset, setPreset] = useState<string>();
  const found = filterModels(catalog, search ?? "");
  const presets = backend.presets();
  const typing = search !== undefined || preset !== undefined;
  const targets = marked.length ? marked : [agent.name];
  useTyping(pane, typing);
  useHint(pane, preset !== undefined ? "enter save   esc cancel" : search !== undefined ? "type to search   ↑↓ choose   enter use   esc back" : "enter choose model   ←→ effort   space mark several   s save preset   p next preset");

  const save = (change: (item: AgentRole) => Partial<AgentRole>, done?: string) =>
    pane.attempt(backend.updateTeam(team.map((item) => ({ ...item, ...change(item) }))), done);

  useKeyboard((event) => {
    const step = verticalStep(event);
    if (preset !== undefined) {
      if (!matchesKey(event, keys.back)) return;
      setPreset(undefined);
    } else if (search !== undefined) {
      if (step) setChoice(move(choice, step, found.length));
      else if (matchesKey(event, keys.back)) setSearch(undefined);
      else if (matchesKey(event, keys.enter)) {
        const model = found[choice];
        if (!model) return;
        save((item) => targets.includes(item.name)
          ? { provider: model.provider, model: model.id, effort: model.efforts.includes(item.effort ?? "") ? item.effort : undefined }
          : {}, `${targets.join(", ")} now ${targets.length > 1 ? "use" : "uses"} ${model.label ?? model.id}`);
        setSearch(undefined);
        setMarked([]);
      } else return;
    } else if (step) pane.setAgent(move(pane.agent, step, team.length));
    else if (matchesKey(event, keys.back)) pane.onClose();
    else if (matchesKey(event, keys.enter)) {
      setSearch("");
      setChoice(0);
    } else if (matchesKey(event, keys.left) || matchesKey(event, keys.right)) {
      if (!effortsOf(catalog, agent).length) pane.say("This model has no effort setting");
      else save((item) => {
        const efforts = effortsOf(catalog, item);
        return targets.includes(item.name) && efforts.length ? { effort: next<string | undefined>(efforts, item.effort, matchesKey(event, keys.left) ? -1 : 1) } : {};
      });
    } else if (matchesKey(event, keys.select)) {
      setMarked(marked.includes(agent.name) ? marked.filter((name) => name !== agent.name) : [...marked, agent.name]);
    } else if (!event.ctrl && event.name === "s") setPreset("");
    else if (!event.ctrl && event.name === "p") {
      const names = Object.keys(presets);
      if (!names.length) pane.say("No presets yet. Press s to save these models as one.");
      else {
        const active = names.find((name) => team.every((item) => !presets[name]![item.name] || ["provider", "model", "effort"].every((key) => presets[name]![item.name]![key as "model"] === item[key as "model"])));
        const chosen = active ? next(names, active) : names[0]!;
        save((item) => presets[chosen]![item.name] ?? {}, `Preset ${chosen}`);
      }
    } else return;
    event.preventDefault();
  });

  if (search !== undefined) {
    return (
      <>
        <Field label={`Model for ${targets.join(", ")}`} value={search} placeholder="search" onInput={(value) => { setSearch(value); setChoice(0); }} />
        <Rows
          rows={found.map((model) => ({ key: `${model.provider}/${model.id}`, left: `${model.provider}/${model.id}`, right: model.label }))}
          selected={choice} height={pane.height - 2} empty={Object.keys(catalog).length ? "No model matches." : "Still loading models from your providers…"}
        />
      </>
    );
  }
  return (
    <>
      {preset !== undefined && (
        <Field label="Preset name" value={preset} onInput={setPreset} onSubmit={() => {
          if (!/^[a-z][a-z0-9-]*$/.test(preset)) return pane.say("Use lowercase letters, numbers and dashes");
          pane.attempt(backend.savePreset(preset), `Preset ${preset} saved`);
          setPreset(undefined);
        }} />
      )}
      <Rows
        rows={team.map((item): Row => {
          const model = catalog[item.provider]?.find((candidate) => candidate.id === (item.model && splitModelId(item.model, catalog[item.provider]!.map(({ id }) => id)).model));
          const missing = Boolean(item.model && catalog[item.provider]?.length && !model);
          return {
            key: item.name,
            left: `${marked.includes(item.name) ? "✓ " : ""}${item.name.padEnd(14)}${item.provider}/${model?.label ?? item.model ?? "default"}`,
            color: missing ? theme.error : undefined,
            right: missing ? "not in the provider's list" : `‹ ${item.effort ?? "default"} ›`,
          };
        })}
        selected={pane.agent} height={pane.height - 2} empty=""
      />
    </>
  );
}

function ConnectionsPane(pane: Pane) {
  const theme = useTheme();
  const { backend } = pane;
  const team = backend.team();
  const agent = team[pane.agent]!;
  const connections = backend.connections();
  const [row, setRow] = useState(0);
  useHint(pane, "←→ agent   space give or take   i import from your other AI tools");
  useKeyboard((event) => {
    const step = verticalStep(event);
    if (step) setRow(move(row, step, connections.length));
    else if (matchesKey(event, keys.left) || matchesKey(event, keys.right)) pane.setAgent(move(pane.agent, matchesKey(event, keys.left) ? -1 : 1, team.length));
    else if (matchesKey(event, keys.back)) pane.onClose();
    else if (matchesKey(event, keys.select) || matchesKey(event, keys.enter)) {
      const name = connections[row]?.name;
      if (!name) return;
      const use = agent.use?.includes(name) ? agent.use.filter((item) => item !== name) : [...agent.use ?? [], name];
      pane.attempt(backend.updateTeam(team.map((item) => item === agent ? { ...item, use } : item)));
    } else if (!event.ctrl && event.name === "i") pane.attempt(backend.importConnections());
    else return;
    event.preventDefault();
  });
  return (
    <>
      <text fg={agentColor(theme, pane.agent)} marginBottom={1}>{`‹ ${agent.name} › can use:`}</text>
      <Rows
        rows={connections.map((item) => ({ key: item.name, left: `${agent.use?.includes(item.name) ? "✓" : "·"} ${item.name}`, right: item.kind === "mcp" ? "MCP server" : "script", detail: item.about }))}
        selected={row} height={pane.height - 2} empty="No MCP servers or scripts yet. Press i to import the ones your other AI tools use."
      />
    </>
  );
}

function WorkflowsPane(pane: Pane) {
  const [names, setNames] = useState<string[]>([]);
  const [row, setRow] = useState(0);
  const load = () => pane.backend.workflows().then(setNames);
  useEffect(() => pane.attempt(load()), []);
  useHint(pane, "enter start   s save the lead's last tasks as a workflow");
  useKeyboard((event) => {
    const step = verticalStep(event);
    if (step) setRow(move(row, step, names.length));
    else if (matchesKey(event, keys.back)) pane.onClose();
    else if (matchesKey(event, keys.enter)) {
      if (names[row]) pane.attempt(pane.backend.startWorkflow(names[row]).then(pane.onClose));
    } else if (!event.ctrl && event.name === "s") pane.attempt(pane.backend.saveWorkflow().then(async (name) => { await load(); return `Saved as ${name}`; }));
    else return;
    event.preventDefault();
  });
  return <Rows rows={names.map((name) => ({ key: name, left: name }))} selected={row} height={pane.height} empty="No workflows yet. After the lead has started some tasks, press s to keep them for next time." />;
}

function HistoryPane(pane: Pane & { onResumed(): void }) {
  const [runs, setRuns] = useState<StoredRun[]>([]);
  const [row, setRow] = useState(0);
  const [discarding, setDiscarding] = useState(false);
  const load = () => pane.backend.runs().then(setRuns);
  useEffect(() => pane.attempt(load()), []);
  useHint(pane, "enter continue this conversation   x delete");
  useKeyboard((event) => {
    const step = verticalStep(event);
    const run = runs[row];
    if (!event.ctrl && event.name === "x" && run) {
      if (discarding) pane.attempt(pane.backend.discardRun(run).then(load), "Deleted");
      else pane.say("Press x again to delete this conversation and its unfinished work for good");
      setDiscarding(!discarding);
      event.preventDefault();
      return;
    }
    if (step) setRow(move(row, step, runs.length));
    else if (matchesKey(event, keys.back)) pane.onClose();
    else if (matchesKey(event, keys.enter)) {
      if (run) {
        pane.say("Opening…");
        pane.attempt(pane.backend.restoreRun(run).then(pane.onResumed));
      }
    } else return;
    setDiscarding(false);
    event.preventDefault();
  });
  return (
    <Rows
      rows={runs.map((run) => ({
        key: run.id, left: run.title ?? "Unfinished work", right: new Date(run.updatedAt ?? run.createdAt).toLocaleString(),
        detail: `${run.status === "unfinished" ? "◆ unfinished work · " : ""}${run.tasks.map((task) => task.title ?? task.id).join(", ") || "no tasks"}`,
      }))}
      selected={row} height={pane.height} empty="No earlier conversations in this folder yet."
    />
  );
}

function UsagePane(pane: Pane & { usage?: UsageLimit[] }) {
  const [row, setRow] = useState(0);
  const usage = pane.usage ?? [];
  useHint(pane, "↑↓ scroll");
  useKeyboard((event) => {
    const step = verticalStep(event);
    if (step) setRow(move(row, step, usage.length));
    else if (matchesKey(event, keys.back)) pane.onClose();
    else return;
    event.preventDefault();
  });
  return (
    <Rows
      rows={usage.map((item, index) => ({ key: String(index), left: `${item.provider} · ${item.label}`, detail: detailedUsage(item) }))}
      selected={row} height={pane.height} empty={pane.usage ? "Your providers report no limits." : "Asking your providers…"}
    />
  );
}
