import { useEffect, useRef, useState } from "react";
import { useKeyboard, useTerminalDimensions } from "@opentui/react";
import { demoTeam } from "../demo.ts";
import { sanitizeText } from "../sanitize.ts";
import { canUsePlanKeys, ChatScreen, shouldFocusPlan } from "./ChatScreen.tsx";
import { keys, matchesKey } from "./keys.ts";
import { ModelsScreen } from "./ModelsScreen.tsx";
import { UsageScreen } from "./UsageScreen.tsx";
import { TeamScreen } from "./TeamScreen.tsx";
import { ConnectionsScreen } from "./ConnectionsScreen.tsx";
import { DiffScreen } from "./DiffScreen.tsx";
import { RunsScreen } from "./RunsScreen.tsx";
import { WorkflowsScreen } from "./WorkflowsScreen.tsx";
import { DirtyWorkspaceError } from "../live.ts";
import type { StoredRun } from "../store.ts";
import { limitRecoveryAction } from "./usage.ts";
import { builtInThemes, customThemePath, getTheme, loadCustomTheme, ThemeContext } from "./theme.ts";
import { watch as watchFile } from "node:fs";
import type { AppProps, ChatItem, ModelCatalog, Plan, AgentStatus, UsageLimit, ConnectionInfo, PermissionPresentation } from "./types.ts";
import type { ScheduledTask } from "../scheduler.ts";

type Screen = "chat" | "models" | "usage" | "team" | "connections" | "diff" | "runs" | "workflows" | "menu";

export function lastPlan(reply: string): { plan?: Plan; summary: string; error?: string } {
  const blocks = [...reply.matchAll(/```quietcrew-plan\s*\n([\s\S]*?)```/g)];
  const last = blocks.at(-1);
  if (!last || last.index === undefined) return { summary: reply.trim() };
  const summary = reply.slice(0, last.index).trim();
  try {
    const value = JSON.parse(last[1] ?? "") as Partial<Plan>;
    if (!value.title || !Array.isArray(value.tasks) || value.tasks.length === 0) {
      return { summary, error: "The plan has no title or tasks" };
    }
    return { plan: value as Plan, summary };
  } catch {
    return { summary, error: "The plan is not valid JSON" };
  }
}

const menuItems = [
  { id: "chat", label: "Back to chat" },
  { id: "models", label: "Choose models" },
  { id: "usage", label: "View usage limits" },
  { id: "team", label: "Edit team" },
  { id: "connections", label: "Assign connections" },
  { id: "diff", label: "Review current diff" },
  { id: "runs", label: "Unfinished runs" },
  { id: "workflows", label: "Saved workflows" },
  { id: "sidebar", label: "Toggle team sidebar" },
  { id: "theme", label: "Preview next theme" },
  { id: "stop", label: "Stop coordinator" },
  { id: "quit", label: "Quit Quietcrew" },
] as const;

export function App({
  backend,
  projectName = "my-game",
  branch = "main",
  initialTheme = "quiet",
  onExit,
}: AppProps) {
  const dimensions = useTerminalDimensions();
  const [screen, setScreen] = useState<Screen>("chat");
  const [themeName, setThemeName] = useState(initialTheme);
  const [customTheme, setCustomTheme] = useState<ReturnType<typeof getTheme>>();
  const [team, setTeam] = useState(() => backend.team?.() ?? demoTeam.map((agent) => ({ ...agent })));
  const [catalog, setCatalog] = useState<ModelCatalog>({});
  const [usage, setUsage] = useState<UsageLimit[]>([]);
  const [connections, setConnections] = useState<ConnectionInfo[]>([]);
  const [connectionAgent, setConnectionAgent] = useState(0);
  const [permission, setPermission] = useState<PermissionPresentation>();
  const [permissionFocused, setPermissionFocused] = useState(false);
  const [permissionCreatedAt, setPermissionCreatedAt] = useState(0);
  const [diff, setDiff] = useState("");
  const [runs, setRuns] = useState<StoredRun[]>([]);
  const [workflows, setWorkflows] = useState<string[]>([]);
  const [continueDirty, setContinueDirty] = useState(false);
  const [messages, setMessages] = useState<ChatItem[]>([
    { id: 0, author: "lead", text: "What should we make together? Type add for a small demo plan." },
  ]);
  const [input, setInput] = useState("");
  const inputRef = useRef("");
  const [pending, setPending] = useState(false);
  const pendingRef = useRef(false);
  const [plan, setPlan] = useState<Plan>();
  const [planFocused, setPlanFocused] = useState(false);
  const [planCreatedAt, setPlanCreatedAt] = useState(0);
  const [planTools, setPlanTools] = useState(false);
  const [planTask, setPlanTask] = useState(0);
  const [editingPlanTask, setEditingPlanTask] = useState(false);
  const [notice, setNotice] = useState<string>();
  const [sidebarVisible, setSidebarVisible] = useState(true);
  const [menuRow, setMenuRow] = useState(0);
  const [now, setNow] = useState(Date.now());
  const messageId = useRef(1);
  const runId = useRef(0);
  const quitStarted = useRef(0);
  const permissionRef = useRef<PermissionPresentation | undefined>(undefined);
  const permissionQueue = useRef<PermissionPresentation[]>([]);
  const notifiedTasks = useRef(new Set<string>());
  const streamText = useRef("");
  const streamTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const theme = customTheme ?? getTheme(themeName);

  useEffect(() => {
    if (builtInThemes.includes(themeName as (typeof builtInThemes)[number])) {
      setCustomTheme(undefined);
      return;
    }
    const reload = () => loadCustomTheme(themeName).then(setCustomTheme).catch((error: unknown) => {
      setNotice(error instanceof Error ? error.message : String(error));
    });
    void reload();
    const watcher = watchFile(customThemePath(themeName), { persistent: false }, () => void reload());
    return () => watcher.close();
  }, [themeName]);

  useEffect(() => {
    void backend.models().then(setCatalog).catch((error: unknown) => {
      setNotice(error instanceof Error ? error.message : String(error));
    });
  }, [backend]);

  const teamSignature = JSON.stringify(team.map((agent) => [agent.name, agent.provider, agent.model, agent.effort, agent.access, agent.fallback, agent.use, agent.instructions]));
  const mountedTeam = useRef(false);
  useEffect(() => {
    if (!mountedTeam.current) {
      mountedTeam.current = true;
      return;
    }
    if (backend.updateTeam) void backend.updateTeam(team).catch((error: unknown) => setNotice(error instanceof Error ? error.message : String(error)));
  }, [backend, teamSignature]);

  const mountedTheme = useRef(false);
  useEffect(() => {
    if (!mountedTheme.current) {
      mountedTheme.current = true;
      return;
    }
    if (backend.setTheme) void backend.setTheme(themeName).catch(() => undefined);
  }, [backend, themeName]);

  useEffect(() => {
    backend.setPermissionHandler?.(presentPermission);
    backend.setEventHandler?.((text) => addMessage("quietcrew", text));
    for (const agent of backend.projectApprovals?.() ?? []) {
      presentPermission({
        id: `project-${agent.hash}`,
        title: `Trust project agent ${agent.name}?`,
        command: agent.instructions,
        canRun: false,
        respond: (choice) => {
          if (choice !== "deny" && backend.approveProject) {
            void backend.approveProject(agent).then(() => setTeam(backend.team?.() ?? team));
          }
        },
      });
    }
    if (backend.runs) void backend.runs().then((unfinished) => {
      setRuns(unfinished);
      if (unfinished.length) setNotice(`${unfinished.length} unfinished run(s) · ctrl+k runs to review or discard`);
    });
    if (backend.workflows) void backend.workflows().then(setWorkflows);
  }, [backend]);

  useEffect(() => {
    if (backend.connections) void backend.connections().then(setConnections);
  }, [backend]);

  useEffect(() => {
    const refresh = () => {
      if (!backend.usage) return;
      void backend.usage().then(setUsage).catch((error: unknown) => {
        setNotice(error instanceof Error ? error.message : String(error));
      });
    };
    refresh();
    const interval = setInterval(refresh, 300_000);
    return () => clearInterval(interval);
  }, [backend]);

  useEffect(() => () => {
    if (streamTimer.current) clearTimeout(streamTimer.current);
  }, []);

  function presentPermission(request: PermissionPresentation): void {
    if (permissionRef.current) {
      permissionQueue.current.push(request);
      return;
    }
    permissionRef.current = request;
    const createdAt = Date.now();
    setPermission(request);
    setPermissionCreatedAt(createdAt);
    setNow(createdAt);
    setPermissionFocused(shouldFocusPlan(inputRef.current));
    setNotice(shouldFocusPlan(inputRef.current) ? undefined : "tab to answer");
    setScreen("chat");
    setTimeout(() => setNow(Date.now()), 410);
  }

  function answerPermission(choice: "allow" | "run" | "deny"): void {
    const current = permissionRef.current;
    if (!current) return;
    current.respond(choice);
    permissionRef.current = undefined;
    setPermission(undefined);
    setPermissionFocused(false);
    const next = permissionQueue.current.shift();
    if (next) presentPermission(next);
  }

  function addMessage(author: ChatItem["author"], text: string): void {
    if (!text) return;
    const id = messageId.current++;
    setMessages((current) => [...current.slice(-30), { id, author, text }]);
  }

  function updateInput(value: string): void {
    inputRef.current = value;
    setInput(value);
  }

  function flushStream(): void {
    if (streamTimer.current) {
      clearTimeout(streamTimer.current);
      streamTimer.current = undefined;
    }
    if (!streamText.current) return;
    const chunk = streamText.current;
    streamText.current = "";
    setMessages((current) => {
      const last = current.at(-1);
      if (last?.author === "lead") {
        return [...current.slice(0, -1), { ...last, text: `${last.text}${chunk}` }];
      }
      const id = messageId.current++;
      return [...current, { id, author: "lead", text: chunk }];
    });
  }

  function queueStream(chunk: string): void {
    streamText.current += chunk;
    if (!streamTimer.current) {
      streamTimer.current = setTimeout(flushStream, 34);
    }
  }

  async function submit(value: string): Promise<void> {
    const message = value.trim();
    if (!message || pendingRef.current) return;
    updateInput("");
    setNotice(undefined);
    setPlan(undefined);
    setPlanTools(false);
    addMessage("you", message);
    setPending(true);
    pendingRef.current = true;
    setTeam((current) => current.map((agent) => agent.name === "lead" ? { ...agent, status: "running", activity: "thinking" } : agent));
    const thisRun = ++runId.current;
    const streamBase = messageId.current;
    try {
      const reply = await backend.send(message, queueStream);
      if (thisRun !== runId.current) return;
      flushStream();
      setMessages((current) => current.filter((item) => item.id < streamBase));
      const parsed = lastPlan(reply);
      if (parsed.summary) addMessage("lead", parsed.summary);
      if (parsed.plan) {
        const createdAt = Date.now();
        setPlan(parsed.plan);
        setPlanTask(0);
        setEditingPlanTask(false);
        setPlanCreatedAt(createdAt);
        setNow(createdAt);
        setPlanFocused(shouldFocusPlan(inputRef.current));
        setNotice(shouldFocusPlan(inputRef.current) ? undefined : "tab to answer");
        setTimeout(() => setNow(Date.now()), 410);
      }
      if (parsed.error) {
        setNotice(parsed.error);
        addMessage("lead", reply);
      }
    } catch (error) {
      if (thisRun === runId.current) {
        setNotice(error instanceof Error ? error.message : String(error));
      }
    } finally {
      if (thisRun === runId.current) {
        setPending(false);
        pendingRef.current = false;
        setTeam((current) => current.map((agent) => agent.name === "lead" ? { ...agent, status: "idle", activity: undefined } : agent));
      }
    }
  }

  async function stop(): Promise<void> {
    if (!pendingRef.current) {
      setNotice("The coordinator is idle");
      return;
    }
    ++runId.current;
    setPending(false);
    pendingRef.current = false;
    setTeam((current) => current.map((agent) => agent.name === "lead" ? { ...agent, status: "stopped", activity: "cancelled" } : agent));
    setNotice("Coordinator stopped");
    await backend.cancel();
  }

  function updateScheduledTasks(tasks: ScheduledTask[]): void {
    for (const task of tasks) {
      const key = `${task.id}:${task.attempt}:${task.state}`;
      if (task.state === "needs-you" && task.reason === "limit" && !notifiedTasks.current.has(key)) {
        notifiedTasks.current.add(key);
        const hasFallback = backend.canFallback?.(task.id) === true;
        presentPermission({
          id: `limit-${key}`,
          title: `${task.agent} reached its usage limit`,
          command: hasFallback ? "enter fallback agent   r retry   d skip this task" : "No fallback registered · enter retry   r skip   d stop run",
          canRun: true,
          respond: (choice) => {
            const recovery = limitRecoveryAction(hasFallback, choice);
            const action = recovery === "fallback" ? backend.fallback?.(task.id)
              : recovery === "retry" ? backend.retry?.(task.id)
                : recovery === "skip" ? backend.skip?.(task.id) : backend.cancel();
            void action?.catch((error: unknown) => {
              notifiedTasks.current.delete(key);
              setNotice(error instanceof Error ? error.message : String(error));
            });
          },
        });
      }
      if (["failed", "conflict"].includes(task.state) && !notifiedTasks.current.has(key)) {
        notifiedTasks.current.add(key);
        presentPermission({
          id: `recovery-${key}`,
          title: `${task.title} ${task.state}`,
          command: `${task.error ?? "Task failed"}\n\nenter retry   r skip   d stop run · ctrl+g changes the agent before retry`,
          canRun: true,
          respond: (choice) => {
            const action = choice === "allow" ? backend.retry?.(task.id) : choice === "run" ? backend.skip?.(task.id) : backend.cancel();
            void action?.catch((error: unknown) => {
              notifiedTasks.current.delete(key);
              setNotice(error instanceof Error ? error.message : String(error));
            });
          },
        });
      }
    }
    setTeam((current) => current.map((agent) => {
      const assigned = tasks.filter((task) => task.agent === agent.name);
      const active = assigned.find((task) => task.state === "running" || task.state === "needs-you") ?? assigned.at(-1);
      if (!active) return { ...agent, status: "idle", activity: undefined };
      const states: Record<string, AgentStatus> = {
        waiting: "waiting",
        running: "running",
        done: "done",
        failed: "needs you",
        stopped: "stopped",
        conflict: "needs you",
        "needs-you": "needs you",
        blocked: "waiting",
        skipped: "stopped",
      };
      return { ...agent, status: states[active.state] ?? "idle", activity: active.title };
    }));
  }

  async function approvePlan(): Promise<void> {
    if (!plan) return;
    const approved = plan;
    setPlan(undefined);
    setPlanFocused(false);
    if (!backend.run) {
      addMessage("quietcrew", "Plan approved. This design demo does not execute tasks.");
      return;
    }
    addMessage("quietcrew", `Plan approved: ${approved.title}`);
    setPending(true);
    pendingRef.current = true;
    try {
      const tasks = await backend.run(approved, updateScheduledTasks, continueDirty);
      setContinueDirty(false);
      const done = tasks.filter((task) => task.state === "done").length;
      const summary = await backend.summarize?.();
      addMessage("lead", summary || `${done} of ${tasks.length} tasks finished. Review the results when ready.`);
      if (backend.diff) {
        setDiff(await backend.diff());
        setScreen("diff");
      }
      if (backend.runs) setRuns(await backend.runs());
    } catch (error) {
      if (error instanceof DirtyWorkspaceError) {
        setPlan(approved);
        setContinueDirty(true);
        setPlanFocused(true);
      }
      setNotice(error instanceof Error ? error.message : String(error));
    } finally {
      setPending(false);
      pendingRef.current = false;
    }
  }

  function exit(): void {
    void backend.dispose().finally(() => onExit?.());
  }

  function cycleTheme(): void {
    const index = builtInThemes.indexOf(themeName as (typeof builtInThemes)[number]);
    setThemeName(builtInThemes[(index + 1 + builtInThemes.length) % builtInThemes.length] ?? "quiet");
    setScreen("chat");
  }

  function runMenuItem(id: (typeof menuItems)[number]["id"]): void {
    if (id === "chat") setScreen("chat");
    if (id === "models") setScreen("models");
    if (id === "usage") setScreen("usage");
    if (id === "team") setScreen("team");
    if (id === "connections") setScreen("connections");
    if (id === "diff") setScreen("diff");
    if (id === "runs") {
      if (backend.runs) void backend.runs().then(setRuns);
      setScreen("runs");
    }
    if (id === "workflows") {
      if (backend.workflows) void backend.workflows().then(setWorkflows);
      setScreen("workflows");
    }
    if (id === "sidebar") {
      setSidebarVisible((visible) => !visible);
      setScreen("chat");
    }
    if (id === "theme") cycleTheme();
    if (id === "stop") {
      setScreen("chat");
      void stop();
    }
    if (id === "quit") exit();
  }

  useKeyboard((event) => {
    if (matchesKey(event, keys.quit)) {
      event.preventDefault();
      const timestamp = Date.now();
      if (timestamp - quitStarted.current < 1400) {
        exit();
      } else {
        quitStarted.current = timestamp;
        setNotice(pendingRef.current ? "Agents are running. Press ctrl+c again to quit." : "Press ctrl+c again to quit.");
      }
      return;
    }
    if (matchesKey(event, keys.menu)) {
      event.preventDefault();
      setScreen((current) => current === "menu" ? "chat" : "menu");
      return;
    }
    if (matchesKey(event, keys.usage)) {
      event.preventDefault();
      setScreen("usage");
      return;
    }
    if (matchesKey(event, keys.team)) {
      event.preventDefault();
      setScreen("team");
      return;
    }
    if (screen === "usage" && matchesKey(event, keys.back)) {
      event.preventDefault();
      setScreen("chat");
      return;
    }
    if (["models", "usage", "team", "connections", "diff", "runs", "workflows"].includes(screen)) return;
    if (matchesKey(event, keys.models)) {
      event.preventDefault();
      setEditingPlanTask(false);
      setScreen("models");
      return;
    }
    if (matchesKey(event, keys.sidebar)) {
      event.preventDefault();
      setSidebarVisible((visible) => !visible);
      return;
    }
    if (matchesKey(event, keys.stop)) {
      event.preventDefault();
      void stop();
      return;
    }
    if (screen === "menu") {
      if (matchesKey(event, keys.back)) {
        event.preventDefault();
        setScreen("chat");
      } else if (matchesKey(event, keys.up) || matchesKey(event, keys.down)) {
        event.preventDefault();
        const direction = matchesKey(event, keys.up) ? -1 : 1;
        setMenuRow((row) => (row + direction + menuItems.length) % menuItems.length);
      } else if (matchesKey(event, keys.approve)) {
        event.preventDefault();
        const item = menuItems[menuRow];
        if (item) runMenuItem(item.id);
      }
      return;
    }
    if (matchesKey(event, keys.back)) {
      event.preventDefault();
      setPlanFocused(false);
      setPermissionFocused(false);
      setScreen("chat");
      return;
    }
    if (permission) {
      if (matchesKey(event, keys.focus)) {
        event.preventDefault();
        setPermissionFocused(true);
        setNotice(undefined);
      } else if (canUsePlanKeys(permissionFocused, permissionCreatedAt)) {
        if (matchesKey(event, keys.approve)) {
          event.preventDefault();
          answerPermission("allow");
        } else if (event.sequence === "r" && permission.canRun) {
          event.preventDefault();
          answerPermission("run");
        } else if (event.sequence === "d") {
          event.preventDefault();
          answerPermission("deny");
        }
      }
      return;
    }
    if (!plan) return;
    if (matchesKey(event, keys.focus)) {
      event.preventDefault();
      setPlanFocused(true);
      setNotice(undefined);
      return;
    }
    if (planFocused && (matchesKey(event, keys.up) || matchesKey(event, keys.down))) {
      event.preventDefault();
      const direction = matchesKey(event, keys.up) ? -1 : 1;
      setPlanTask((current) => Math.max(0, Math.min(plan.tasks.length - 1, current + direction)));
      return;
    }
    if (!canUsePlanKeys(planFocused, planCreatedAt)) return;
    if (matchesKey(event, keys.approve)) {
      event.preventDefault();
      void approvePlan();
    } else if (matchesKey(event, keys.discard)) {
      event.preventDefault();
      setPlan(undefined);
      setPlanFocused(false);
      setNotice("Plan discarded");
    } else if (matchesKey(event, keys.edit)) {
      event.preventDefault();
      updateInput("Edit plan: ");
      setPlanFocused(false);
    } else if (event.sequence === "w") {
      event.preventDefault();
      if (backend.saveWorkflow) {
        const name = plan.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
        void backend.saveWorkflow(name, plan).then(() => {
          setNotice(`Saved workflow ${name}`);
          if (backend.workflows) void backend.workflows().then(setWorkflows);
        });
      }
    } else if (matchesKey(event, keys.tools)) {
      event.preventDefault();
      setPlanTools((visible) => !visible);
    } else if (matchesKey(event, keys.model)) {
      event.preventDefault();
      setEditingPlanTask(true);
      setScreen("models");
    }
  });

  return (
    <ThemeContext.Provider value={theme}>
      <box flexDirection="column" width="100%" height="100%" backgroundColor={theme.background}>
        {dimensions.width < 60 || dimensions.height < 15 ? (
          <box flexGrow={1} alignItems="center" justifyContent="center">
            <text fg={theme.warn}>make the window larger</text>
          </box>
        ) : screen === "models" ? (
          <ModelsScreen
            team={team}
            catalog={catalog}
            onChange={setTeam}
            providerFilter={editingPlanTask && plan ? team.find((agent) => agent.name === plan.tasks[planTask]?.agent)?.provider : undefined}
            onOverride={editingPlanTask && plan ? (model, effort) => {
              setPlan((current) => current ? {
                ...current,
                tasks: current.tasks.map((task, index) => index === planTask ? {
                  ...task,
                  model: model.id,
                  effort: effort ?? task.effort,
                } : task),
              } : current);
            } : undefined}
            onClose={() => { setEditingPlanTask(false); setScreen("chat"); }}
          />
        ) : screen === "usage" ? (
          <UsageScreen usage={usage} />
        ) : screen === "team" ? (
          <TeamScreen
            team={team}
            onChange={setTeam}
            onTools={(index) => { setConnectionAgent(index); setScreen("connections"); }}
            onClose={() => setScreen("chat")}
          />
        ) : screen === "connections" ? (
          <ConnectionsScreen
            agent={team[connectionAgent] ?? team[0]!}
            connections={connections}
            onChange={(changed) => setTeam((current) => current.map((agent) => agent.name === changed.name ? changed : agent))}
            onImport={async () => {
              const imported = await backend.importConnections?.();
              if (imported) setConnections((current) => [...current, ...imported.filter((item) => !current.some((existing) => existing.name === item.name))]);
            }}
            onClose={() => setScreen("team")}
          />
        ) : screen === "diff" ? (
          <DiffScreen
            diff={diff}
            onApply={async () => {
              await backend.apply?.();
              setNotice("Result staged for your commit");
              setScreen("chat");
            }}
            onDiscard={async () => {
              await backend.discard?.();
              setNotice("Run discarded");
              setScreen("chat");
              if (backend.runs) setRuns(await backend.runs());
            }}
            onClose={() => setScreen("chat")}
          />
        ) : screen === "runs" ? (
          <RunsScreen
            runs={runs}
            onReview={async (run) => {
              await backend.openRun?.(run);
              if (backend.diff) setDiff(await backend.diff());
              setScreen("diff");
            }}
            onClose={() => setScreen("chat")}
          />
        ) : screen === "workflows" ? (
          <WorkflowsScreen
            names={workflows}
            onLoad={async (name) => {
              const loaded = await backend.loadWorkflow?.(name);
              if (loaded) {
                const createdAt = Date.now();
                setPlan(loaded);
                setPlanCreatedAt(createdAt);
                setNow(createdAt);
                setPlanFocused(shouldFocusPlan(inputRef.current));
                setScreen("chat");
              }
            }}
            onClose={() => setScreen("chat")}
          />
        ) : screen === "menu" ? (
          <box flexDirection="column" padding={2}>
            <text fg={theme.text} marginBottom={2}>Quietcrew menu</text>
            {menuItems.map((item, index) => (
              <text key={item.id} fg={index === menuRow ? theme.accent : theme.dim}>
                {`${index === menuRow ? "›" : " "} ${item.label}`}
              </text>
            ))}
            <text fg={theme.dim} marginTop={2}>↑↓ choose   enter open   esc back</text>
          </box>
        ) : (
          <ChatScreen
            projectName={sanitizeText(projectName)}
            branch={sanitizeText(branch)}
            team={team}
            usage={usage}
            messages={messages}
            plan={plan}
            permission={permission}
            permissionFocused={permissionFocused}
            permissionCreatedAt={permissionCreatedAt}
            planFocused={planFocused}
            planCreatedAt={planCreatedAt}
            planTools={planTools}
            planTask={planTask}
            input={input}
            pending={pending}
            notice={notice}
            sidebarVisible={sidebarVisible}
            symbols="unicode"
            width={dimensions.width}
            now={now}
            onInput={updateInput}
            onSubmit={(value) => void submit(value)}
          />
        )}
      </box>
    </ThemeContext.Provider>
  );
}
