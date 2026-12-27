import type { KeyEvent } from "@opentui/core";

export const keys = {
  menu: "ctrl+k",
  models: "ctrl+p",
  usage: "ctrl+u",
  team: "ctrl+g",
  sidebar: "ctrl+b",
  stop: "ctrl+x",
  quit: "ctrl+c",
  approve: "return",
  edit: "e",
  discard: "x",
  tools: "t",
  model: "m",
  save: "s",
  preset: "p",
  select: "space",
  back: "escape",
  focus: "tab",
  up: "up",
  down: "down",
  left: "left",
  right: "right",
} as const;

export type KeyBinding = (typeof keys)[keyof typeof keys];
const ambiguous = new Set(["ctrl+m", "ctrl+i", "ctrl+h", "ctrl+["]);

export function validBinding(binding: string): boolean {
  return !ambiguous.has(binding) && /^(ctrl\+.|.|up|down|left|right|return|escape|tab|space)$/.test(binding);
}

export function matchesKey(event: KeyEvent, binding: KeyBinding): boolean {
  if (binding.startsWith("ctrl+")) {
    return event.ctrl && event.name === binding.slice(5);
  }
  if (binding === "space") return event.name === "space" || event.sequence === " ";
  return !event.ctrl && !event.meta && event.name === binding;
}

export function bindingLabel(binding: KeyBinding): string {
  return binding.replace("return", "enter").replace("escape", "esc");
}
