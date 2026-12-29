import { createContext, useContext } from "react";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { configPaths } from "../config.ts";

export type Theme = {
  name: string;
  text?: string;
  dim?: string;
  accent?: string;
  warn?: string;
  error?: string;
  success?: string;
  background?: string;
  selection?: string;
  /** Raised surfaces: panels, cards and the composer. */
  panel?: string;
  border?: string;
  addedBg?: string;
  removedBg?: string;
  /** One colour per agent, in team order. */
  agents?: string[];
};

export const builtInThemes = ["quiet", "paper", "mono", "terminal"] as const;
export type BuiltInTheme = (typeof builtInThemes)[number];

const themes: Record<BuiltInTheme, Theme> = {
  quiet: {
    name: "quiet",
    text: "#E6E1D8",
    dim: "#969C92",
    accent: "#A8C5A0",
    warn: "#D6B476",
    error: "#E59898",
    success: "#A8C5A0",
    background: "#111311",
    selection: "#29362B",
    panel: "#191C19",
    border: "#3A403A",
    addedBg: "#1D3022",
    removedBg: "#3A2222",
    agents: ["#A8C5A0", "#8FB8DE", "#E0B08A", "#C9A5DB", "#D9CB7E", "#86C9BE", "#E3A0B4", "#A9B0E8"],
  },
  paper: {
    name: "paper",
    text: "#24251F",
    dim: "#686A60",
    accent: "#356859",
    warn: "#815400",
    error: "#A43B3B",
    success: "#356859",
    background: "#F7F4EC",
    selection: "#DCE6D7",
    panel: "#EFEBE0",
    border: "#C4BFB0",
    addedBg: "#DDEBDA",
    removedBg: "#F3DCD8",
    agents: ["#356859", "#2C5F8A", "#8A4B20", "#75408C", "#6E5D00", "#1F6B66", "#97365A", "#4A4FA0"],
  },
  mono: {
    name: "mono",
    text: "#E7E7E7",
    dim: "#999999",
    accent: "#C4C4C4",
    warn: "#D0D0D0",
    error: "#F0F0F0",
    success: "#E7E7E7",
    background: "#101010",
    selection: "#333333",
    panel: "#1A1A1A",
    border: "#444444",
    addedBg: "#262626",
    removedBg: "#1C1C1C",
    agents: ["#E7E7E7", "#C4C4C4", "#AAAAAA", "#D6D6D6"],
  },
  terminal: {
    name: "terminal",
    text: "white",
    dim: "brightBlack",
    accent: "cyan",
    warn: "yellow",
    error: "red",
    success: "green",
    background: "transparent",
    selection: "blue",
    panel: "transparent",
    border: "brightBlack",
    addedBg: "transparent",
    removedBg: "transparent",
    agents: ["cyan", "brightBlue", "yellow", "magenta", "green", "red"],
  },
};

export function getTheme(name: string, noColor = Boolean(process.env.NO_COLOR)): Theme {
  const base = themes[name as BuiltInTheme] ?? themes.quiet;
  if (!noColor) return base;
  return { name: base.name };
}

export function customThemePath(name: string): string {
  if (!/^[a-z][a-z0-9-]*$/.test(name)) throw new Error("Invalid custom theme name");
  return join(configPaths().themes, `${name}.yaml`);
}

export async function loadCustomTheme(name: string, noColor = Boolean(process.env.NO_COLOR)): Promise<Theme> {
  const raw = Bun.YAML.parse(await readFile(customThemePath(name), "utf8")) as Record<string, unknown>;
  const allowed = new Set(["text", "dim", "accent", "warn", "error", "success", "background", "selection", "panel", "border", "addedBg", "removedBg"]);
  const overrides = Object.fromEntries(Object.entries(raw).filter(([key, value]) => allowed.has(key) && typeof value === "string")) as Partial<Theme>;
  const base: Theme = { ...themes.quiet, ...overrides, name };
  if (overrides.background) {
    // Themes written before panels existed must not get quiet's dark surfaces behind their own text.
    base.panel = overrides.panel ?? base.background;
    base.addedBg = overrides.addedBg ?? base.background;
    base.removedBg = overrides.removedBg ?? base.background;
    base.border = overrides.border ?? base.dim;
    base.success = overrides.success ?? base.accent;
    base.agents = [base.accent!, base.warn!, base.text!];
  }
  if (base.text?.startsWith("#") && base.background?.startsWith("#") && contrastRatio(base.text, base.background) < 4.5) {
    throw new Error(`${name}: body text contrast must be at least 4.5:1`);
  }
  return noColor ? { name } : base;
}

export const ThemeContext = createContext<Theme>(themes.quiet);

export function useTheme(): Theme {
  return useContext(ThemeContext);
}

export function agentColor(theme: Theme, index: number): string | undefined {
  return index < 0 ? theme.accent : theme.agents?.[index % theme.agents.length];
}

export function relativeLuminance(hex: string): number {
  const channels = hex.replace("#", "").match(/.{2}/g)?.map((part) => parseInt(part, 16) / 255) ?? [];
  const linear = channels.map((channel) =>
    channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4,
  );
  return 0.2126 * (linear[0] ?? 0) + 0.7152 * (linear[1] ?? 0) + 0.0722 * (linear[2] ?? 0);
}

export function contrastRatio(foreground: string, background: string): number {
  const a = relativeLuminance(foreground);
  const b = relativeLuminance(background);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}
