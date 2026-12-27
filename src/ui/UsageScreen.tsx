import { sanitizeText } from "../sanitize.ts";
import { useTheme } from "./theme.ts";
import type { UsageLimit } from "./types.ts";
import { detailedUsage } from "./usage.ts";

export function UsageScreen({ usage }: { usage: UsageLimit[] }) {
  const theme = useTheme();
  return (
    <box flexDirection="column" flexGrow={1} padding={2}>
      <text fg={theme.text} marginBottom={2}>Usage limits</text>
      {usage.map((item) => (
        <box key={item.provider} flexDirection="column" marginBottom={1}>
          <text fg={theme.accent}>{sanitizeText(item.label)}</text>
          <text fg={item.error ? theme.dim : theme.text}>{sanitizeText(detailedUsage(item))}</text>
        </box>
      ))}
      {usage.length === 0 && <text fg={theme.dim}>No provider usage information is available yet.</text>}
      <text fg={theme.dim} marginTop={2}>Usage refreshes in the background · esc back</text>
    </box>
  );
}
