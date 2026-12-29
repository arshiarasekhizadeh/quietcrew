import { useEffect, useRef, useState } from "react";
import type { ScrollBoxRenderable } from "@opentui/core";
import { useKeyboard } from "@opentui/react";
import { sanitizeText } from "../sanitize.ts";
import { keys, matchesKey } from "./keys.ts";
import { useTheme } from "./theme.ts";
import type { Question } from "./types.ts";

/** Answers cannot be given this soon after the card appears or the user stops typing. */
const guardMs = 400;

/** Floats above the composer. It only takes keys while the draft is empty, so typing is never interrupted. */
export function QuestionCard({ question, waiting, active, lastTyped, width, onAnswer }: {
  question: Question;
  waiting: number;
  active: boolean;
  lastTyped: { current: number };
  width: number;
  onAnswer(answer: "allow" | "always" | "deny"): void;
}) {
  const theme = useTheme();
  const shown = useRef(Date.now());
  const scroll = useRef<ScrollBoxRenderable>(null);
  const [choice, setChoice] = useState(0);
  useEffect(() => {
    shown.current = Date.now();
    setChoice(0);
  }, [question]);
  const choices = question.remember
    ? [["allow", "Allow once"], ["always", "Allow for this session"], ["deny", "Deny"]] as const
    : [["allow", "Yes"], ["deny", "No"]] as const;
  const body = sanitizeText(question.body);
  const lines = body.split("\n").reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / Math.max(10, width - 6))), 0);
  const height = Math.min(8, lines);

  useKeyboard((event) => {
    if (!active) return;
    if (matchesKey(event, keys.left)) setChoice(Math.max(0, choice - 1));
    else if (matchesKey(event, keys.right)) setChoice(Math.min(choices.length - 1, choice + 1));
    else if (lines > height && (matchesKey(event, keys.scrollUp) || matchesKey(event, keys.scrollDown))) scroll.current?.scrollBy(matchesKey(event, keys.scrollUp) ? -1 : 1, "viewport");
    else if (matchesKey(event, keys.enter)) {
      if (Date.now() - Math.max(shown.current, lastTyped.current) >= guardMs) onAnswer(choices[choice]![0]);
    } else return;
    event.preventDefault();
  });

  return (
    <box
      position="absolute" bottom={1} left={1} right={1} zIndex={5} flexDirection="column" border borderStyle="rounded" borderColor={theme.warn}
      title={` ${sanitizeText(question.title)}${waiting ? `  (${waiting} more waiting)` : ""} `} backgroundColor={theme.panel} shouldFill paddingX={1}
    >
      <scrollbox ref={scroll} height={height} scrollX={false} verticalScrollbarOptions={{ visible: false }}>
        <text fg={theme.text} wrapMode="char">{body}</text>
      </scrollbox>
      {lines > height && <text fg={theme.warn}>{`Read all ${lines} lines with pgup/pgdn`}</text>}
      <box flexDirection="row" marginTop={1} height={1}>
        {choices.map(([answer, label], index) => (
          <box key={answer} paddingX={1} marginRight={1} flexShrink={0} backgroundColor={active && index === choice ? theme.selection : undefined} onMouseDown={() => onAnswer(answer)}>
            <text fg={active && index === choice ? theme.accent : theme.dim}>{`${active && index === choice ? "›" : " "} ${label}`}</text>
          </box>
        ))}
        <text fg={theme.dim} flexShrink={1}>{active ? "←→ enter" : "clear draft first"}</text>
      </box>
    </box>
  );
}
