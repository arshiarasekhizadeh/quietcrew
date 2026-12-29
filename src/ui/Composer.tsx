import { useEffect, useRef } from "react";
import { defaultTextareaKeyBindings, type TextareaOptions, type TextareaRenderable } from "@opentui/core";
import { useTheme } from "./theme.ts";

/** Enter submits; ctrl+j and shift+enter add a line. */
const bindings: NonNullable<TextareaOptions["keyBindings"]> = [
  ...defaultTextareaKeyBindings.filter((binding) =>
    !(["return", "kpenter", "linefeed"].includes(binding.name) && ["newline", "submit"].includes(binding.action))),
  { name: "return", action: "submit" },
  { name: "kpenter", action: "submit" },
  { name: "j", ctrl: true, action: "newline" },
  { name: "return", shift: true, action: "newline" },
  { name: "kpenter", shift: true, action: "newline" },
];

export function Composer({ initial, focused, placeholder, height, onInput, onSubmit }: {
  initial: string;
  focused: boolean;
  placeholder: string;
  height: number;
  onInput(value: string): void;
  onSubmit(value: string): void;
}) {
  const theme = useTheme();
  const editor = useRef<TextareaRenderable>(null);
  useEffect(() => {
    if (editor.current) editor.current.cursorOffset = initial.length;
  }, []);
  return (
    <textarea
      ref={editor} flexGrow={1} height={height} initialValue={initial} focused={focused} wrapMode="word" keyBindings={bindings}
      onContentChange={() => onInput(editor.current?.plainText ?? "")}
      onSubmit={() => onSubmit(editor.current?.plainText ?? "")}
      placeholder={placeholder} placeholderColor={theme.dim} textColor={theme.text} focusedTextColor={theme.text}
      backgroundColor={theme.panel} focusedBackgroundColor={theme.panel} cursorColor={theme.accent} selectionBg={theme.selection}
    />
  );
}
