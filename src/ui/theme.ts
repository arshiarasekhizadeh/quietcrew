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
  background?: string;
  selection?: string;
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
    background: "#111311",
    selection: "#29362B",
  },
  paper: {
    name: "paper",
    text: "#24251F",
    dim: "#686A60",
    accent: "#356859",
    warn: "#815400",
    error: "#A43B3B",
    background: "#F7F4EC",
    selection: "#DCE6D7",
  },
  mono: {
    name: "mono",
    text: "#E7E7E7",
    dim: "#999999",
    accent: "#C4C4C4",
    warn: "#D0D0D0",
    error: "#F0F0F0",
    background: "#101010",
    selection: "#333333",
  },
  terminal: {
    name: "terminal",
    text: "white",
    dim: "brightBlack",
    accent: "cyan",
    warn: "yellow",
    error: "red",
    background: "default",
    selection: "blue",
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
  const allowed = new Set(["text", "dim", "accent", "warn", "error", "background", "selection"]);
  const overrides = Object.fromEntries(Object.entries(raw).filter(([key, value]) => allowed.has(key) && typeof value === "string")) as Partial<Theme>;
  const base = { ...themes.quiet, ...overrides, name };
  if (base.text?.startsWith("#") && base.background?.startsWith("#") && contrastRatio(base.text, base.background) < 4.5) {
    throw new Error(`${name}: body text contrast must be at least 4.5:1`);
  }
  return noColor ? { name } : base;
}

export const ThemeContext = createContext<Theme>(themes.quiet);

export function useTheme(): Theme {
  return useContext(ThemeContext);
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
