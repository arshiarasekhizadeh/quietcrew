import type { KeyEvent } from "@opentui/core";

export const keys = {
  menu: "ctrl+k",
  models: "ctrl+p",
  usage: "ctrl+u",
  team: "ctrl+g",
  agents: "ctrl+o",
  auto: "ctrl+a",
  sidebar: "ctrl+b",
  stop: "ctrl+x",
  quit: "ctrl+c",
  approve: "return",
  newline: "ctrl+j",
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
  scrollUp: "pageup",
  scrollDown: "pagedown",
} as const;

export type KeyBinding = (typeof keys)[keyof typeof keys];
const ambiguous = new Set(["ctrl+m", "ctrl+i", "ctrl+h", "ctrl+["]);

export function validBinding(binding: string): boolean {
  return !ambiguous.has(binding) && /^(?:(?:ctrl|shift|meta)\+)*(?:.|up|down|left|right|return|escape|tab|space|pageup|pagedown)$/.test(binding);
}

export function matchesKey(event: KeyEvent, binding: KeyBinding): boolean {
  const parts = binding.split("+");
  const name = parts.at(-1);
  const ctrl = parts.includes("ctrl");
  const shift = parts.includes("shift");
  const meta = parts.includes("meta");
  if (event.ctrl !== ctrl || event.shift !== shift || event.meta !== meta) return false;
  if (binding === "space") return event.name === "space" || event.sequence === " ";
  return event.name === name;
}

export function bindingLabel(binding: KeyBinding): string {
  return binding.replace("return", "enter").replace("escape", "esc");
}
