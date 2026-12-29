import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseConfig, saveInitialConfig, type AgentConfig } from "./config.ts";
import { LiveBackend, type LiveOptions } from "./live.ts";
import type { ProviderCatalog, ProviderUsage } from "./providers.ts";

export const demoCatalogs: Record<string, ProviderCatalog> = {
  claude: { models: ["fake/claude", "fake/claude-review"], efforts: ["low", "high"] },
  codex: { models: ["fake/codex", "fake/codex-fast"], efforts: ["low", "medium", "high"] },
  antigravity: { models: ["fake/gemini"], efforts: ["low", "high"] },
  opencode: { models: ["fake/opencode", "fake/local"], efforts: [] },
};

const demoAgents = [
  ["lead", "Coordinates the crew", "claude", "fake/claude", "read"],
  ["builder", "General code", "codex", "fake/codex", "edit"],
  ["gameplay", "Game code", "codex", "fake/codex", "edit"],
  ["reviewer", "Reviews the result", "claude", "fake/claude-review", "read"],
  ["scout", "Research", "opencode", "fake/opencode", "read"],
] as const;

const demoUsage: ProviderUsage[] = [
  { provider: "claude", label: "Claude demo quota", percentRemaining: 73, resetText: "resets in 42 min" },
  { provider: "codex", label: "Codex demo quota", percentRemaining: 41, resetText: "resets tomorrow" },
  { provider: "opencode", label: "OpenCode", error: "not reported" },
];

const playerSource = `using UnityEngine;

public class Player : MonoBehaviour
{
    void Update()
    {
        if (Input.GetButtonDown("Jump")) Jump();
    }

    void Jump()
    {
        GetComponent<Rigidbody>().linearVelocity = Vector3.up * 6f;
    }
}
`;

/** The real engine with scripted agents, in a throwaway project and a throwaway home. Needs no accounts. */
export async function startDemo(options: { pace?: number; /** "strict" ends the turn on a denial, as Codex does. */ ask?: boolean | "strict" } = {}): Promise<{ backend: LiveBackend; cwd: string; live: LiveOptions; close(): Promise<void> }> {
  const root = await mkdtemp(join(tmpdir(), "quietcrew-demo-"));
  const homes = ["XDG_CONFIG_HOME", "XDG_STATE_HOME", "XDG_DATA_HOME"] as const;
  const original = homes.map((name) => process.env[name]);
  // Every settings and run file goes below the throwaway folder, never into the user's own setup.
  for (const name of homes) process.env[name] = join(root, name);
  const restore = () => homes.forEach((name, index) => {
    if (original[index] === undefined) delete process.env[name];
    else process.env[name] = original[index];
  });
  try {
    const cwd = join(root, "my-game");
    await mkdir(cwd);
    await writeFile(join(cwd, "Player.cs"), playerSource);
    for (const args of [
      ["init", "--quiet", "--initial-branch=main"], ["config", "user.name", "Demo"], ["config", "user.email", "demo@example.invalid"],
      ["add", "-A"], ["-c", "commit.gpgsign=false", "commit", "--quiet", "-m", "Start"],
    ]) {
      const result = Bun.spawnSync(["git", ...args], { cwd });
      if (result.exitCode !== 0) throw new Error(`The demo needs git: ${result.stderr}`);
    }
    await saveInitialConfig(parseConfig("version: 1\n"), demoAgents.map(([name, about, provider, model, access]): AgentConfig => ({
      name, about, provider, model, access, effort: demoCatalogs[provider]!.efforts!.at(-1), use: [], instructions: about, path: "", hash: "", project: false, warnings: [],
    })));
    const fakeAgent = fileURLToPath(new URL("../test/fake-agent.ts", import.meta.url));
    const live: LiveOptions = {
      catalogs: demoCatalogs,
      usage: async () => demoUsage,
      launch: (_agent, thread) => ({
        command: [process.execPath, fakeAgent],
        env: {
          QUIETCREW_FAKE_SCRIPT: thread === "lead" ? "lead" : "worker",
          QUIETCREW_FAKE_PACE: String(options.pace ?? 600),
          ...(options.ask === false ? {} : { QUIETCREW_FAKE_ASK: String(options.ask ?? true) }),
        },
      }),
    };
    const backend = await LiveBackend.start(cwd, live);
    return {
      backend,
      cwd,
      live,
      close: async () => {
        await backend.dispose();
        restore();
        await rm(root, { recursive: true, force: true });
      },
    };
  } catch (error) {
    restore();
    await rm(root, { recursive: true, force: true });
    throw error;
  }
}
