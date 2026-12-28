import { sanitizeText } from "../sanitize.ts";
import { useTheme } from "./theme.ts";
import type { UsageLimit } from "./types.ts";
import { detailedUsage } from "./usage.ts";

function providerLabel(provider: string): string {
  return ({ claude: "Claude", codex: "Codex", antigravity: "Gemini", opencode: "OpenCode" } as Record<string, string>)[provider] ?? provider;
}

export function UsageScreen({ usage }: { usage: UsageLimit[] }) {
  const theme = useTheme();
  return (
    <box flexDirection="column" flexGrow={1} padding={2}>
      <text fg={theme.text} marginBottom={2}>Usage limits</text>
      <scrollbox flexGrow={1} focused>
        <box flexDirection="column">
          {usage.map((item, index) => (
            <box key={`${item.provider}:${item.label}:${index}`} flexDirection="column" marginBottom={1}>
              <text fg={theme.accent}>{sanitizeText(`${providerLabel(item.provider)} · ${item.label}`)}</text>
              <text fg={item.error ? theme.dim : theme.text}>{sanitizeText(detailedUsage(item))}</text>
            </box>
          ))}
          {usage.length === 0 && <text fg={theme.dim}>No provider usage information is available yet.</text>}
        </box>
      </scrollbox>
      <text fg={theme.dim} marginTop={2}>↑↓/pgup/pgdn scroll · usage refreshes in the background · esc back</text>
    </box>
  );
}
