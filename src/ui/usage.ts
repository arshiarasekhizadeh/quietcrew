import type { UsageLimit } from "./types.ts";

export type RecoveryAction = "fallback" | "retry" | "skip" | "stop";

export function limitRecoveryAction(hasFallback: boolean, choice: "allow" | "run" | "deny"): RecoveryAction {
  if (choice === "allow") return hasFallback ? "fallback" : "retry";
  if (choice === "run") return hasFallback ? "retry" : "skip";
  return hasFallback ? "skip" : "stop";
}

export function compactUsage(usage: UsageLimit): string {
  const percent = percentRemaining(usage);
  const amount = percent !== undefined
    ? `${Math.round(percent)}% left`
    : usage.remaining !== undefined
      ? `${formatNumber(usage.remaining)}${usage.unit ? ` ${usage.unit}` : ""} left`
      : "usage unavailable";
  const reset = resetLabel(usage);
  return reset ? `${amount} · ${reset}` : amount;
}

export function percentRemaining(usage: UsageLimit): number | undefined {
  if (usage.percentRemaining !== undefined) return usage.percentRemaining;
  if (usage.remaining !== undefined && usage.limit && usage.limit > 0) {
    return usage.remaining / usage.limit * 100;
  }
  if (usage.used !== undefined && usage.limit && usage.limit > 0) {
    return 100 - usage.used / usage.limit * 100;
  }
  return undefined;
}

export function resetLabel(usage: UsageLimit, now = Date.now()): string | undefined {
  if (usage.resetText) return usage.resetText;
  if (!usage.resetsAt) return undefined;
  const milliseconds = Date.parse(usage.resetsAt) - now;
  if (milliseconds <= 0) return "reset due";
  const minutes = Math.ceil(milliseconds / 60_000);
  if (minutes < 60) return `resets in ${minutes} min`;
  const hours = Math.ceil(minutes / 60);
  if (hours < 48) return `resets in ${hours} hr`;
  return `resets ${new Date(usage.resetsAt).toLocaleDateString()}`;
}

export function detailedUsage(usage: UsageLimit): string {
  if (usage.error) return usage.error;
  const parts = [compactUsage(usage)];
  if (usage.remaining !== undefined && percentRemaining(usage) !== undefined) {
    parts.push(`${formatNumber(usage.remaining)}${usage.unit ? ` ${usage.unit}` : ""} remaining`);
  }
  if (usage.used !== undefined) parts.push(`${formatNumber(usage.used)} used`);
  if (usage.limit !== undefined) parts.push(`${formatNumber(usage.limit)} total${usage.unit ? ` ${usage.unit}` : ""}`);
  return parts.join(" · ");
}

function formatNumber(value: number): string {
  return new Intl.NumberFormat("en", { maximumFractionDigits: 1 }).format(value);
}
