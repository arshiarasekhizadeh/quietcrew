import { realpathSync } from "node:fs";
import { isAbsolute } from "node:path";

/** Fields that only describe a command. Anything else (network, extra permissions, sandbox escapes) means "ask". */
const plainFields = new Set(["command", "description", "timeout", "cwd", "workdir", "reason"]);

/** The shell text of a tool call, or undefined when the call asks for more than running one command. */
export function commandText(rawInput: unknown): string | undefined {
  if (!rawInput || typeof rawInput !== "object" || Array.isArray(rawInput)) return undefined;
  const input = rawInput as Record<string, unknown>;
  if (Object.entries(input).some(([key, value]) => !plainFields.has(key) && value)) return undefined;
  if (typeof input.command === "string") return input.command;
  if (!Array.isArray(input.command) || input.command.some((part) => typeof part !== "string")) return undefined;
  const parts = input.command as string[];
  if (parts.length === 3 && isShell(parts[0]!) && /^-l?c$/.test(parts[1]!)) return parts[2];
  return parts.map((part) => /^[\w@%+=:,./-]+$/.test(part) ? part : `'${part.replaceAll("'", `'\\''`)}'`).join(" ");
}

function isShell(name: string): boolean {
  return /^(?:\/(?:usr\/)?bin\/)?(?:ba|z|da)?sh$/.test(name);
}

type Token = { text: string; operator?: boolean };

/** Splits simple shell text. Returns undefined for expansion, redirection, globs or anything else it cannot vouch for. */
function tokenize(source: string): Token[] | undefined {
  const tokens: Token[] = [];
  let rest = source.trim();
  while (rest) {
    const skipped = /^(?:2>&1|2>\s?\/dev\/null)(?=\s|$)/.exec(rest);
    if (skipped) {
      rest = rest.slice(skipped[0].length).trimStart();
      continue;
    }
    const operator = /^(?:&&|\|\||\||;)/.exec(rest);
    if (operator) {
      tokens.push({ text: operator[0], operator: true });
      rest = rest.slice(operator[0].length).trimStart();
      continue;
    }
    const word = /^(?:[\w@%+=:,./^-]+|'[^'\n]*'|"(?:[^"$`\\!\n]|\\[^"$`\\\n])*")+/.exec(rest);
    if (!word || !/^(?:\s|&&|\||;|$)/.test(rest.slice(word[0].length))) return undefined;
    if (/\n/.test(rest.slice(word[0].length).match(/^\s*/)![0])) return undefined;
    tokens.push({ text: word[0].replace(/'([^']*)'|"([^"]*)"/g, (_match, single?: string, double?: string) => single ?? double ?? "") });
    rest = rest.slice(word[0].length).trimStart();
  }
  return tokens;
}

const flagsOnly = (pattern: RegExp) => (args: string[]) => args.every((arg) => !arg.startsWith("-") || pattern.test(arg));
const script = /^(?:test|build|lint|typecheck|check|format|(?:test|lint):[\w-]+)$/;
const runScript = (args: string[]) => args[0] === "test" || (args[0] === "run" && script.test(args[1] ?? ""));
const subcommand = (allowed: string[]) => (args: string[]) =>
  allowed.includes(args[0] ?? "") && !args.some((arg) => /^--?(?:exec|toolexec|config)(?:=|$)/.test(arg));

const gitRead = flagsOnly(/^(?:-\d+|-[pswn]|--(?:stat|numstat|shortstat|name-only|name-status|oneline|cached|staged|short|porcelain|branch|show-current|graph|all|decorate|no-color|abbrev-ref|show-toplevel|(?:max-count|format|pretty|since|until|author)=.*))$/);

const looks: Record<string, (args: string[]) => boolean> = {
  pwd: () => true,
  true: () => true,
  echo: () => true,
  ls: flagsOnly(/^-[1aAlhRtrS]+$/),
  cat: flagsOnly(/^-n$/),
  head: flagsOnly(/^-(?:[nc]?\d+|[nc])$/),
  tail: flagsOnly(/^-(?:[nc]?\d+|[nc])$/),
  wc: flagsOnly(/^-[lwcm]+$/),
  sort: (args) => args.every((arg) => /^-[nruf]+$/.test(arg)),
  uniq: (args) => args.every((arg) => arg === "-c"),
  sed: (args) => args[0] === "-n" && /^\d+(?:,\d+)?p$/.test(args[1] ?? "") && args.slice(2).every((arg) => !arg.startsWith("-")),
  // Recursive grep would also read ignored secrets such as .env; rg skips them.
  grep: flagsOnly(/^-(?:[nicvwxoFElqhHe]+|[ABC]?\d+|[ABC])$/),
  rg: flagsOnly(/^(?:-(?:[nicvwxoFlSNe]+|[ABCgtm]?\d*)|--(?:files|line-number|ignore-case|files-with-matches|count|no-heading))$/),
  find: flagsOnly(/^-(?:name|iname|type|path|not|maxdepth|mindepth)$/),
  git: (args) => ["status", "diff", "log", "show", "rev-parse", "ls-files", "blame"].includes(args[0] ?? "")
    ? gitRead(args.slice(1))
    : args.length === 2 && args[0] === "branch" && args[1] === "--show-current",
};

const projectCommands: Record<string, (args: string[]) => boolean> = {
  bun: runScript,
  npm: runScript,
  pnpm: runScript,
  yarn: (args) => runScript(args) || (args.length === 1 && script.test(args[0]!)),
  tsc: () => true,
  pytest: () => true,
  cargo: subcommand(["test", "build", "check", "clippy", "fmt"]),
  go: subcommand(["test", "build", "vet"]),
  dotnet: subcommand(["test", "build"]),
};

/**
 * True only for short, plain commands on the lists above that stay inside the workspace. Everything else asks.
 * Tests and builds run project code, which an agent may have just written: this limits prompts, it is not a sandbox.
 */
export function isSafeCommand(
  rawInput: unknown,
  level: "read" | "project",
  workspace: string,
  safePath: (path: string) => boolean,
): boolean {
  const source = commandText(rawInput);
  if (source === undefined) return false;
  const { cwd, workdir } = rawInput as { cwd?: unknown; workdir?: unknown };
  for (const directory of [cwd, workdir]) if (directory != null && !isWorkspace(directory, workspace)) return false;
  let tokens = tokenize(source);
  if (tokens?.length === 3 && isShell(tokens[0]!.text) && /^-l?c$/.test(tokens[1]!.text)) tokens = tokenize(tokens[2]!.text);
  if (!tokens?.length) return false;
  const commands: string[][] = [[]];
  for (const token of tokens) {
    if (token.operator) commands.push([]);
    else commands.at(-1)!.push(token.text);
  }
  return commands.every(([name, ...args]) => {
    if (!name) return false;
    if (name === "cd") return args.length === 1 && isWorkspace(args[0], workspace);
    const table = Object.hasOwn(looks, name) ? looks : level === "project" && Object.hasOwn(projectCommands, name) ? projectCommands : undefined;
    if (!table?.[name]!(args)) return false;
    return name === "echo" || args.every((arg) => {
      // "./..." is how Go names every package below a folder.
      const path = arg.replace(/\/\.\.\.$/, "");
      if (!arg.startsWith("-")) return path === "." || safePath(path);
      const value = arg.includes("=") ? arg.slice(arg.indexOf("=") + 1) : arg;
      return !value.includes("/") || (arg.includes("=") && safePath(value));
    });
  });
}

function isWorkspace(path: unknown, workspace: string): boolean {
  if (typeof path !== "string" || !isAbsolute(path)) return false;
  try {
    return realpathSync(path) === realpathSync(workspace);
  } catch {
    return false;
  }
}
