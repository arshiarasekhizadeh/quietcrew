import { watch as watchFile } from "node:fs";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { ScrollBoxRenderable } from "@opentui/core";
import { useKeyboard, useRenderer, useTerminalDimensions } from "@opentui/react";
import { sanitizeText } from "../sanitize.ts";
import type { StoredRun } from "../store.ts";
import { Board, BoardStrip } from "./Board.tsx";
import { Composer } from "./Composer.tsx";
import { Conversation } from "./Conversation.tsx";
import { keys, matchesKey, verticalStep } from "./keys.ts";
import { QuestionCard } from "./QuestionCard.tsx";
import { Review } from "./Review.tsx";
import { Settings, settingsTabs, type Action, type SettingsTab } from "./Settings.tsx";
import { agentColor, builtInThemes, customThemePath, getTheme, loadCustomTheme, ThemeContext, type Theme } from "./theme.ts";
import type { AgentRole, AppProps, Question, UsageLimit } from "./types.ts";
import { compactUsage } from "./usage.ts";
import { taskLook, useSyntaxStyle } from "./widgets.tsx";

type Popup = { kind: "settings"; tab: SettingsTab } | { kind: "review"; id: string };

const noticeMs = 6_000;
const usageRefreshMs = 5 * 60_000;

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function App({ backend, projectName = "project", initialTheme = "quiet", onExit }: AppProps) {
  useSyncExternalStore(backend.state.subscribe, () => backend.state.version);
  const renderer = useRenderer();
  const { width, height } = useTerminalDimensions();
  const [themeName, setThemeName] = useState(initialTheme);
  const [theme, setTheme] = useState<Theme>(() => getTheme(initialTheme));
  const syntax = useSyntaxStyle(theme);
  const [target, setTarget] = useState("lead");
  const [focus, setFocus] = useState<"composer" | "board">("composer");
  const [selected, setSelected] = useState(0);
  const [boardHidden, setBoardHidden] = useState(false);
  const [details, setDetails] = useState(false);
  const [popup, setPopup] = useState<Popup>();
  const [questions, setQuestions] = useState<Question[]>([]);
  const [notice, setNotice] = useState<string>();
  const [branch, setBranch] = useState("");
  const [usage, setUsage] = useState<UsageLimit[]>();
  const [earlier, setEarlier] = useState<StoredRun[]>([]);
  const [workflows, setWorkflows] = useState<string[]>([]);
  // Each conversation keeps its own draft, so text meant for one agent never reaches another.
  const drafts = useRef(new Map<string, string>());
  const [hasDraft, setHasDraft] = useState(false);
  const [composerKey, setComposerKey] = useState(0);
  const lastTyped = useRef(0);
  const quitting = useRef(0);
  const conversation = useRef<ScrollBoxRenderable>(null);
  const teamScroll = useRef<ScrollBoxRenderable>(null);

  const team = backend.team();
  const tasks = backend.tasks();
  const lead = backend.leadName();
  const task = tasks.find((item) => item.id === target);
  const thread = task ? task.id : "lead";
  const name = task?.agent ?? lead;
  const working = task ? task.state === "running" : backend.leadBusy();
  const color = agentColor(theme, team.findIndex((agent) => agent.name === name));
  // Questions from work that has stopped no longer need an answer.
  const waiting = questions.filter((item) => !item.thread || (item.thread === "lead" ? backend.leadBusy() : tasks.some((candidate) => candidate.id === item.thread && candidate.state === "running")));
  const question = waiting[0];
  const running = tasks.filter((item) => item.state === "running").length;
  const wide = width >= 100;
  const showBoard = wide ? !boardHidden || focus === "board" : focus === "board";

  useEffect(() => {
    backend.onQuestion((item) => setQuestions((current) => [...current, item]));
    backend.branch().then(setBranch, () => setBranch(""));
    backend.runs().then(setEarlier, (error: unknown) => setNotice(errorText(error)));
    // A failed refresh keeps the last known limits.
    const refresh = () => void backend.usage().then(setUsage, () => setUsage((current) => current ?? []));
    refresh();
    const timer = setInterval(refresh, usageRefreshMs);
    return () => clearInterval(timer);
  }, [backend]);

  useEffect(() => {
    if ((builtInThemes as readonly string[]).includes(themeName)) {
      setTheme(getTheme(themeName));
      return;
    }
    // A custom theme redraws as soon as its file is saved.
    const load = () => void loadCustomTheme(themeName).then(setTheme, (error: unknown) => setNotice(`Theme ${themeName}: ${errorText(error)}`));
    load();
    try {
      const watcher = watchFile(customThemePath(themeName), { persistent: false }, load);
      return () => watcher.close();
    } catch {
      // The missing file is already reported by load().
    }
  }, [themeName]);

  useEffect(() => {
    renderer.setBackgroundColor(theme.background ?? "transparent");
  }, [theme, renderer]);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(undefined), noticeMs);
    return () => clearTimeout(timer);
  }, [notice]);

  useEffect(() => {
    if (popup?.kind === "settings") backend.workflows().then(setWorkflows, () => setWorkflows([]));
  }, [popup?.kind]);

  function attempt(work: () => unknown): void {
    try {
      void Promise.resolve(work()).catch((error: unknown) => setNotice(errorText(error)));
    } catch (error) {
      setNotice(errorText(error));
    }
  }

  function show(id: string): void {
    setTarget(id);
    setSelected(id === "lead" ? 0 : tasks.findIndex((item) => item.id === id) + 1);
    setFocus("composer");
    setHasDraft(Boolean(drafts.current.get(id)));
  }

  function setDraft(id: string, text: string): void {
    drafts.current.set(id, text);
    setComposerKey((value) => value + 1);
    setHasDraft(Boolean(text));
  }

  function submit(text: string): void {
    if (!text.trim()) return;
    try {
      if (task) backend.message(task.id, text.trim());
      else backend.send(text.trim());
      setDraft(thread, "");
      conversation.current?.scrollTo(Infinity);
    } catch (error) {
      setNotice(errorText(error));
    }
  }

  function review(id?: string): void {
    const chosen = tasks.find((item) => item.id === id && item.changes) ?? tasks.find((item) => item.state === "review");
    if (chosen) setPopup({ kind: "review", id: chosen.id });
    else setNotice("Nothing to review yet");
  }

  function stop(id: string): void {
    const chosen = tasks.find((item) => item.id === id);
    if (chosen ? !["running", "waiting"].includes(chosen.state) : !backend.leadBusy()) setNotice(`${chosen?.agent ?? lead} is not working right now`);
    else attempt(() => backend.stop(chosen?.id));
  }

  function toggleAuto(): void {
    if (backend.autoMode()) {
      attempt(() => backend.setAutoMode(false).then(() => setNotice("Auto mode is off: agents ask before risky commands")));
      return;
    }
    setQuestions((current) => current.some((item) => item.id === "auto") ? current : [{
      id: "auto",
      title: "Turn on auto mode?",
      body: "Agents will run every command without asking, including installs, deletes and commands that reach outside this project. It stays on until you press ctrl+a again.",
      respond: (answer) => {
        if (answer !== "deny") attempt(() => backend.setAutoMode(true).then(() => setNotice("Auto mode is on: agents never ask")));
      },
    }, ...current]);
  }

  function clearBoard(): void {
    const current = backend.tasks();
    if (!current.length) return setNotice("The board is already empty");
    if (backend.leadBusy() || current.some((item) => ["running", "waiting"].includes(item.state))) {
      return setNotice("Agents are still working. Wait for them or stop them with ctrl+x first.");
    }
    const describe = () => backend.tasks().filter((item) => ["review", "failed", "limit", "stopped"].includes(item.state))
      .map((item) => `${item.id} ${item.title} (${taskLook[item.state].label})`).join("\n");
    const unaccepted = describe();
    setFocus("composer");
    setQuestions((items) => [{
      id: "clear",
      title: "Clear the board?",
      body: `Removes every task and its conversation. Files that are only in a task's own copy are deleted.${unaccepted ? `\nNot accepted yet:\n${unaccepted}` : ""}`,
      respond: (answer) => {
        if (answer === "deny") return;
        // Work that finished while the question was open was never mentioned in it.
        if (describe() !== unaccepted) return clearBoard();
        attempt(() => backend.clearBoard().then(() => {
          leaveTasks();
          setNotice("Board cleared");
        }));
      },
    }, ...items.filter((item) => item.id !== "clear")]);
  }

  /** The board is a different one now: t1 is no longer the same task. */
  function leaveTasks(): void {
    for (const id of drafts.current.keys()) if (id !== "lead") drafts.current.delete(id);
    setQuestions((current) => current.filter((item) => !item.thread));
    show("lead");
  }

  function applyTheme(name: string): void {
    setThemeName(name);
    attempt(() => backend.setTheme(name));
  }

  function quit(): void {
    if (running && Date.now() - quitting.current > noticeMs) {
      quitting.current = Date.now();
      setNotice(`${running} ${running === 1 ? "agent is" : "agents are"} still working. Press ctrl+c again to stop and quit. Changes are kept for next time.`);
      return;
    }
    onExit?.();
  }

  const close = () => setPopup(undefined);
  const settings = (tab: SettingsTab) => setPopup({ kind: "settings", tab });
  const actions: Action[] = [
    { label: "Review finished work", hint: keys.review, run: () => { close(); review(thread); } },
    { label: `Auto mode: turn ${backend.autoMode() ? "off" : "on"}`, hint: keys.auto, run: () => { close(); toggleAuto(); } },
    ...settingsTabs.filter((tab) => tab !== "Actions").map((tab) => ({ label: `Open ${tab}`, hint: { Team: keys.team, Models: keys.models, History: keys.history, Usage: keys.usage }[tab as string], run: () => settings(tab) })),
    { label: `${boardHidden ? "Show" : "Hide"} the board`, hint: keys.board, run: () => { close(); setBoardHidden(!boardHidden); } },
    { label: "Clear the board", hint: "c on the board", run: () => { close(); clearBoard(); } },
    { label: `${details ? "Hide" : "Show"} every step agents take`, hint: keys.details, run: () => { close(); setDetails(!details); } },
    ...workflows.map((workflow) => ({ label: `Start workflow ${workflow}`, run: () => { close(); attempt(() => backend.startWorkflow(workflow)); } })),
    ...builtInThemes.map((name) => ({ label: `Theme: ${name}`, hint: themeName === name ? "current" : undefined, run: () => applyTheme(name) })),
    { label: "Quit", hint: keys.quit, run: () => { close(); quit(); } },
  ];

  useKeyboard((event) => {
    const opens = ([[keys.menu, "Actions"], [keys.models, "Models"], [keys.team, "Team"], [keys.usage, "Usage"], [keys.history, "History"]] as const).find(([key]) => matchesKey(event, key));
    if (matchesKey(event, keys.quit)) quit();
    else if (popup?.kind === "review") return;
    else if (opens) {
      if (popup?.kind === "settings" && popup.tab === opens[1]) close();
      else settings(opens[1]);
    } else if (popup) return;
    else if (matchesKey(event, keys.review)) review(focus === "board" ? tasks[selected - 1]?.id : thread);
    else if (matchesKey(event, keys.auto)) toggleAuto();
    else if (matchesKey(event, keys.details)) setDetails(!details);
    else if (matchesKey(event, keys.board)) {
      setBoardHidden(!boardHidden);
      setFocus("composer");
    } else if (matchesKey(event, keys.stop)) stop(focus === "board" ? tasks[selected - 1]?.id ?? "lead" : thread);
    else if (matchesKey(event, keys.focus)) setFocus(focus === "board" ? "composer" : "board");
    else if (matchesKey(event, keys.back)) {
      if (focus === "board") setFocus("composer");
      else if (task) show("lead");
      else return;
    } else if (focus === "board") {
      const step = verticalStep(event);
      if (step) setSelected(Math.max(0, Math.min(tasks.length, selected + step)));
      else if (matchesKey(event, keys.enter)) show(tasks[selected - 1]?.id ?? "lead");
      else if (event.name === "r" && !event.ctrl) {
        const chosen = tasks[selected - 1];
        if (chosen) attempt(() => backend.retry(chosen.id));
      } else if (event.name === "c" && !event.ctrl) clearBoard();
      else if (matchesKey(event, keys.scrollUp)) teamScroll.current?.scrollBy(-0.8, "viewport");
      else if (matchesKey(event, keys.scrollDown)) teamScroll.current?.scrollBy(0.8, "viewport");
      else return;
    } else if (!(question && !hasDraft) && matchesKey(event, keys.scrollUp)) conversation.current?.scrollBy(-0.8, "viewport");
    else if (!(question && !hasDraft) && matchesKey(event, keys.scrollDown)) conversation.current?.scrollBy(0.8, "viewport");
    else return;
    event.preventDefault();
  });

  if (width < 60 || height < 16) {
    return <box padding={1}><text fg={theme.text} wrapMode="word">Please make the window larger (at least 60 × 16).</text></box>;
  }

  const reviewed = popup?.kind === "review" ? tasks.find((item) => item.id === popup.id) : undefined;
  const leadRole = team.find((agent) => agent.name === lead);
  const leadUsage = usage?.find((item) => item.provider === leadRole?.provider && !item.error);
  const entries = backend.state.thread(thread);
  const queued = task ? 0 : backend.queued();
  const hint = focus === "board"
    ? "↑↓ choose  enter open  ctrl+r review  ctrl+x stop  r retry  c clear  tab back"
    : `enter send   ${task ? "esc lead   " : ""}tab board   ${working ? "ctrl+x stop   " : ""}ctrl+r review   ctrl+k settings`;

  return (
    <ThemeContext.Provider value={theme}>
      <box width="100%" height="100%" flexDirection="column" backgroundColor={theme.background}>
        <box flexDirection="row" justifyContent="space-between" height={1} paddingX={1} flexShrink={0}>
          <box flexDirection="row" flexShrink={1} overflow="hidden">
            <text fg={theme.accent} flexShrink={0}>quietcrew</text>
            <text fg={theme.dim} wrapMode="none">{sanitizeText(`  ${projectName}${branch ? `  ${branch}` : ""}`)}</text>
          </box>
          <box flexDirection="row" flexShrink={0}>
            {backend.autoMode() && <text fg={theme.warn}>AUTO  </text>}
            {leadUsage && <text fg={theme.dim}>{sanitizeText(`${leadUsage.provider} ${compactUsage(leadUsage)}`)}</text>}
          </box>
        </box>
        <box flexDirection="row" flexGrow={1} flexShrink={1}>
          {(wide || !showBoard) && (
            <box flexGrow={1} flexShrink={1} flexBasis={0} flexDirection="column">
              <box
                flexGrow={1} flexShrink={1} flexDirection="column" border borderStyle="rounded" borderColor={theme.border} paddingX={1}
                title={sanitizeText(task ? ` ${task.id} · ${task.agent} · ${task.title} ` : ` ${lead} · ${leadRole?.model ?? leadRole?.provider ?? ""} `).slice(0, width - 10)}
              >
                {working || entries.some((entry) => task || entry.kind !== "note")
                  ? <Conversation key={thread} entries={entries} name={name} color={color} working={working} details={details} syntax={syntax} scroll={conversation} />
                  : task ? <text fg={theme.dim} marginTop={1}>{taskLook[task.state].label}</text> : <Welcome team={team} lead={lead} earlier={earlier} notes={entries.map((entry) => entry.text)} theme={theme} />}
                {task?.state === "review" && <text fg={theme.warn} flexShrink={0}>◆ Ready for review. ctrl+r shows the changes, or type what should be different.</text>}
              </box>
              {question && (
                <QuestionCard
                  question={question} waiting={waiting.length - 1} active={!hasDraft && focus === "composer" && !popup} lastTyped={lastTyped} width={wide && showBoard ? width - boardWidth(width) : width}
                  onAnswer={(answer) => {
                    setQuestions((current) => current.filter((item) => item !== question));
                    question.respond(answer);
                  }}
                />
              )}
            </box>
          )}
          {showBoard && (
            <box width={wide ? boardWidth(width) : "100%"} flexShrink={0}>
              <Board
                tasks={tasks} team={team} lead={lead} leadBusy={backend.leadBusy()} selected={selected} open={thread} focused={focus === "board"} state={backend.state} teamScroll={teamScroll}
                onSelect={(index) => show(tasks[index - 1]?.id ?? "lead")}
              />
            </box>
          )}
        </box>
        {!wide && !showBoard && <BoardStrip tasks={tasks} open={thread} />}
        <box border borderStyle="rounded" borderColor={focus === "composer" ? color : theme.border} backgroundColor={theme.panel} paddingX={1} flexShrink={0} title={queued ? ` ${queued} queued ` : undefined}>
          <Composer
            key={`${thread}:${composerKey}`} initial={drafts.current.get(thread) ?? ""} focused={focus === "composer" && !popup} height={height < 24 ? 2 : 3}
            placeholder={task ? `Message ${task.agent} about ${task.id}` : `Tell ${lead} what you want, or write @agent to ask one directly`}
            onInput={(value) => {
              if (value === (drafts.current.get(thread) ?? "")) return;
              drafts.current.set(thread, value);
              lastTyped.current = Date.now();
              setHasDraft(Boolean(value));
            }}
            onSubmit={submit}
          />
        </box>
        <box height={1} paddingX={1} flexShrink={0} overflow="hidden">
          <text fg={notice ? theme.warn : theme.dim} wrapMode="none">{sanitizeText(notice ?? (popup ? " " : hint))}</text>
        </box>
        {popup?.kind === "settings" && (
          <Settings
            backend={backend} tab={popup.tab} onTab={settings} actions={actions} usage={usage} height={height} onClose={close}
            onDesignTeam={() => {
              close();
              show("lead");
              setDraft("lead", "Design a team for this project. It should ");
            }}
            onResumed={() => {
              close();
              leaveTasks();
              setNotice("Continuing this conversation. Nothing runs until you write.");
            }}
          />
        )}
        {reviewed && (
          <Review
            key={reviewed.id} task={reviewed} load={(id) => backend.diff(id)} width={width} syntax={syntax} onClose={close}
            onAccept={() => backend.accept(reviewed.id)} onReject={() => backend.reject(reviewed.id)}
            onRequest={() => { close(); show(reviewed.id); }}
          />
        )}
      </box>
    </ThemeContext.Provider>
  );
}

function boardWidth(width: number): number {
  return Math.min(56, Math.max(36, Math.floor(width * 0.34)));
}

function Welcome({ team, lead, earlier, notes, theme }: { team: AgentRole[]; lead: string; earlier: StoredRun[]; notes: string[]; theme: Theme }) {
  const unfinished = earlier.filter((run) => run.status === "unfinished").length;
  return (
    <box flexDirection="column" padding={1}>
      <text fg={theme.text} marginBottom={1}>What should we make together?</text>
      <text fg={theme.dim} wrapMode="word">{sanitizeText(`Describe it in your own words. ${lead} starts the right agents, and you can keep talking while they work.`)}</text>
      {notes.map((note) => <text key={note} fg={theme.warn} marginTop={1} wrapMode="word">{sanitizeText(note)}</text>)}
      {!notes.length && <text fg={theme.dim} marginTop={1} wrapMode="word">You review every change before it reaches your folder.</text>}
      {!team.some((agent) => agent.access === "edit") && <text fg={theme.warn} marginTop={1} wrapMode="word">No agent may edit files yet. Press ctrl+g, choose an agent and set access to "can edit files".</text>}
      {earlier[0] && <text fg={theme.accent} marginTop={1} wrapMode="word">{sanitizeText(`Continue where you left off: press ctrl+o. Last time: ${earlier[0].title ?? "unfinished work"}`)}</text>}
      {unfinished > 0 && <text fg={theme.warn} marginTop={1} wrapMode="word">{`${unfinished} earlier ${unfinished === 1 ? "session has" : "sessions have"} unfinished work.`}</text>}
    </box>
  );
}
