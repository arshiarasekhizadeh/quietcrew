import { useEffect, useMemo, useRef } from "react";
import { defaultTextareaKeyBindings, type TextareaRenderable, type TextareaOptions } from "@opentui/core";
import { bindingLabel, keys } from "./keys.ts";
import { useTheme } from "./theme.ts";

export function Composer({
  value,
  focused,
  pending,
  coordinator,
  provider,
  effort,
  width,
  onInput,
  onSubmit,
}: {
  value: string;
  focused: boolean;
  pending: boolean;
  coordinator: string;
  provider: string;
  effort: string;
  width: number;
  onInput(value: string): void;
  onSubmit(value: string): void;
}) {
  const theme = useTheme();
  const editor = useRef<TextareaRenderable>(null);
  const bindings = useMemo<NonNullable<TextareaOptions["keyBindings"]>>(() => [
    ...defaultTextareaKeyBindings.filter((binding) =>
      !(["return", "kpenter", "linefeed"].includes(binding.name) && ["newline", "submit"].includes(binding.action))),
    { name: "return", action: "submit" },
    { name: "kpenter", action: "submit" },
    { name: "j", ctrl: true, action: "newline" },
    { name: "return", shift: true, action: "newline" },
    { name: "kpenter", shift: true, action: "newline" },
  ], []);

  useEffect(() => {
    if (editor.current && editor.current.plainText !== value) {
      editor.current.initialValue = value;
    }
  }, [value]);

  const narrow = width < 80;
  return (
    <box flexDirection="column" marginTop={1} flexShrink={0}>
      <box flexDirection="row" flexShrink={0}>
        <text fg={theme.accent}>┃ </text>
        <textarea
          ref={editor}
          flexGrow={1}
          height={3}
          initialValue={value}
          focused={focused}
          onContentChange={() => onInput(editor.current?.plainText ?? "")}
          onSubmit={() => onSubmit(editor.current?.plainText ?? "")}
          placeholder={"Ask anything, or @agent\nDescribe a change. The coordinator plans first."}
          placeholderColor={theme.dim}
          textColor={theme.text}
          focusedTextColor={theme.text}
          backgroundColor={theme.background}
          focusedBackgroundColor={theme.background}
          cursorColor={theme.accent}
          selectionBg={theme.selection}
          wrapMode="word"
          keyBindings={bindings}
        />
      </box>
      <box flexDirection="row" justifyContent="space-between" flexShrink={0}>
        <text fg={theme.dim}>
          {`╹ ${coordinator} · ${provider} · ${effort}${pending ? " · working…" : ""}`}
        </text>
        <text fg={pending ? theme.warn : theme.accent}>
          {pending ? "ctrl+x stop" : narrow ? "enter send" : `enter send · ${bindingLabel(keys.newline)} newline`}
        </text>
      </box>
      <box flexDirection="row" justifyContent="space-between" marginTop={1} flexShrink={0}>
        <text fg={theme.dim}>
          {narrow ? "ctrl+k menu" : "ctrl+k menu · ctrl+p models · ctrl+u usage · ctrl+g team"}
        </text>
        <text fg={theme.dim}>ctrl+b sidebar</text>
      </box>
    </box>
  );
}
