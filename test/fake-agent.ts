import * as acp from "@agentclientprotocol/sdk";
import type {
  AgentContext,
  PromptRequest,
  SessionConfigOption,
  SessionNotification,
} from "@agentclientprotocol/sdk";
import { Readable, Writable } from "node:stream";
import { appendFile, writeFile } from "node:fs/promises";

const demoPlan = {
  title: "Double jump with landing dust",
  tasks: [
    { id: "t1", title: "Add a double jump", agent: "gameplay", mode: "edit", after: [], use: [], instructions: "Add a double jump to Player.cs." },
    { id: "t2", title: "Add landing dust", agent: "builder", mode: "edit", after: [], use: [], instructions: "Add a landing dust effect in Dust.cs." },
    { id: "t3", title: "Review the double jump", agent: "reviewer", mode: "read", after: ["t1"], use: [], instructions: "Review the double jump." },
  ],
};

function demoPlanBlock(): string {
  return `I'll split this up: **gameplay** adds the jump, **builder** adds the dust, and **reviewer** checks the jump when it is ready.\n\n\`\`\`quietcrew-plan\n${JSON.stringify(demoPlan, null, 2)}\n\`\`\``;
}

type FakeSession = {
  id: string;
  cancelled: boolean;
  options: SessionConfigOption[];
  resumed?: boolean;
};

const script = process.env.QUIETCREW_FAKE_SCRIPT ?? "normal";
const sessions = new Map<string, FakeSession>();

const initialOptions = (): SessionConfigOption[] => [
  {
    id: "mode",
    name: "Mode",
    category: "mode",
    type: "select",
    currentValue: script === "ignored-mode" ? "auto" : "default",
    options: [
      { value: "default", name: "Default" },
      { value: "auto", name: "Automatic" },
    ],
  },
  {
    id: "model",
    name: "Model",
    category: "model",
    type: "select",
    currentValue: "fake/claude",
    options: [
      { value: "fake/claude", name: "Fake Claude" },
      { value: "fake/claude-review", name: "Fake Claude Review" },
      // The demo team also uses other vendors' models.
      ...(["lead", "worker"].includes(script) ? ["fake/codex", "fake/codex-fast", "fake/gemini", "fake/opencode", "fake/local"].map((value) => ({ value, name: value })) : []),
    ],
  },
  {
    id: "thought_level",
    name: "Effort",
    category: "thought_level",
    type: "select",
    currentValue: "high",
    options: [
      { value: "low", name: "Low" },
      ...(["lead", "worker"].includes(script) ? [{ value: "medium", name: "Medium" }] : []),
      { value: "high", name: "High" },
    ],
  },
];

function sessionFor(params: { sessionId: string }): FakeSession {
  const session = sessions.get(params.sessionId);
  if (!session) throw new Error("Unknown fake session");
  return session;
}

async function update(
  client: AgentContext,
  sessionId: string,
  body: SessionNotification["update"],
): Promise<void> {
  await client.notify(acp.methods.client.session.update, {
    sessionId,
    update: body,
  });
}

async function text(client: AgentContext, sessionId: string, value: string): Promise<void> {
  await update(client, sessionId, {
    sessionUpdate: "agent_message_chunk",
    content: { type: "text", text: value },
  });
}

async function pause(milliseconds: number, session: FakeSession): Promise<void> {
  const end = Date.now() + milliseconds;
  while (Date.now() < end && !session.cancelled) await Bun.sleep(Math.min(10, milliseconds));
}

async function permission(client: AgentContext, sessionId: string, idOnly: boolean): Promise<boolean> {
  if (!idOnly) {
    await update(client, sessionId, {
      sessionUpdate: "tool_call",
      toolCallId: "fake-command",
      title: "touch probe.txt",
      name: "bash",
      kind: "execute",
      status: "pending",
      rawInput: { command: ["touch", "probe.txt"] },
    });
  }
  const response = await client.request(acp.methods.client.session.requestPermission, {
    sessionId,
    toolCall: idOnly
      ? { toolCallId: "fake-command" }
      : {
          toolCallId: "fake-command",
          title: "touch probe.txt",
          kind: "execute",
          rawInput: { command: ["touch", "probe.txt"] },
        },
    options: [
      { optionId: "allow", name: "Allow once", kind: "allow_once" },
      { optionId: "deny", name: "Reject once", kind: "reject_once" },
      { optionId: "always", name: "Always allow", kind: "allow_always" },
    ],
  });
  const allowed = response.outcome.outcome === "selected" && response.outcome.optionId === "allow";
  await update(client, sessionId, {
    sessionUpdate: "tool_call_update",
    toolCallId: "fake-command",
    status: allowed ? "completed" : "failed",
  });
  return allowed;
}

async function prompt(
  client: AgentContext,
  params: PromptRequest,
): Promise<acp.PromptResponse> {
  const session = sessionFor(params);
  session.cancelled = false;
  if (process.env.QUIETCREW_FAKE_PROMPT_MARKER) {
    await writeFile(process.env.QUIETCREW_FAKE_PROMPT_MARKER, "prompt sent");
  }
  const promptText = params.prompt.flatMap((block) => block.type === "text" ? [block.text] : []).join("\n");

  if (script === "secret") {
    const secret = process.env.QUIETCREW_FAKE_SECRET ?? "";
    process.stderr.write(process.env.QUIETCREW_FAKE_SECRET_NEWLINE
      ? `${secret}x`
      : secret.slice(0, Math.ceil(secret.length / 2)));
    await pause(20, session);
    process.stderr.write(`${process.env.QUIETCREW_FAKE_SECRET_NEWLINE ? `${secret.slice(1)}\n` : `${secret.slice(Math.ceil(secret.length / 2))}\n`}`);
    await text(client, session.id, "Secret test complete");
    return { stopReason: "end_turn" };
  }
  if (script === "lead" || script === "worker") return scripted(client, session, promptText);
  if (script === "crash") process.exit(1);
  if (script === "limit") throw new acp.RequestError(-32003, "Fake usage limit reached");
  if (script === "refusal") return { stopReason: "refusal" };
  if (script === "hang") {
    while (!session.cancelled) await Bun.sleep(20);
    return { stopReason: "cancelled" };
  }
  if (script === "command" || script === "id-only") {
    await permission(client, session.id, script === "id-only");
    await text(client, session.id, "Permission handled.");
    return { stopReason: session.cancelled ? "cancelled" : "end_turn" };
  }
  if (script === "ignored-mode") {
    await text(client, session.id, "Mode was not changed.");
    return { stopReason: "end_turn" };
  }
  if (script === "escape") {
    await text(client, session.id, "Safe \u001b[31mred\u001b[0m \u001b]52;c;Zml4ZWQ=\u0007 \u202Etext");
    return { stopReason: "end_turn" };
  }
  if (script === "edit") {
    await update(client, session.id, {
      sessionUpdate: "tool_call",
      toolCallId: "fake-edit",
      title: "Edit Player.cs",
      kind: "edit",
      status: "completed",
      locations: [{ path: "Player.cs" }],
      content: [{ type: "diff", path: "Player.cs", oldText: "jump", newText: "doubleJump" }],
    });
    await text(client, session.id, "Edited Player.cs.");
    return { stopReason: "end_turn" };
  }
  if (script === "slow") {
    for (let index = 0; index < 20 && !session.cancelled; index += 1) {
      await text(client, session.id, `chunk ${index} `);
      await pause(100, session);
    }
    return { stopReason: session.cancelled ? "cancelled" : "end_turn" };
  }
  if (script === "broken-plan") {
    await text(client, session.id, "```quietcrew-plan\n{\"title\":\"Broken\",\"tasks\":[]}\n```");
    return { stopReason: "end_turn" };
  }
  if (script === "valid-plan" && /add|build|create|plan|jump|work/i.test(promptText)) {
    await text(client, session.id, demoPlanBlock().slice(0, 38));
    await pause(80, session);
    if (!session.cancelled) await text(client, session.id, demoPlanBlock().slice(38));
    return { stopReason: session.cancelled ? "cancelled" : "end_turn" };
  }

  await text(client, session.id, "I’m ready. ");
  await pause(80, session);
  if (!session.cancelled) {
    await text(client, session.id, "Ask for a plan, or type add to see the demo crew.");
  }
  return { stopReason: session.cancelled ? "cancelled" : "end_turn" };
}

/** Streams text word by word, like a model does. */
async function speak(client: AgentContext, session: FakeSession, value: string): Promise<void> {
  for (const word of value.match(/\S+\s*|\s+/g) ?? []) {
    if (session.cancelled) return;
    await text(client, session.id, word);
    await pause(pace / 12, session);
  }
}

async function tool(client: AgentContext, session: FakeSession, title: string, kind: acp.ToolKind, action?: () => Promise<void>): Promise<void> {
  if (session.cancelled) return;
  const toolCallId = crypto.randomUUID();
  await update(client, session.id, { sessionUpdate: "tool_call", toolCallId, title, kind, status: "in_progress" });
  await pause(pace, session);
  if (!session.cancelled) await action?.();
  await update(client, session.id, { sessionUpdate: "tool_call_update", toolCallId, status: session.cancelled ? "failed" : "completed" });
}

/** A lead and workers that behave like real ones, for the demo and engine tests. */
async function scripted(client: AgentContext, session: FakeSession, prompt: string): Promise<acp.PromptResponse> {
  const done = (): acp.PromptResponse => ({ stopReason: session.cancelled ? "cancelled" : "end_turn" });
  if (script === "lead") {
    const request = prompt.split("User: ").at(-1) ?? "";
    if (prompt.includes("The board changed.")) await speak(client, session, "The crew has news. Open a finished task on the board to **review its changes**.");
    else if (/remember/i.test(request)) await speak(client, session, session.resumed ? "I kept my own memory." : prompt.includes("The conversation so far:") ? "I read what we said." : "This is new to me.");
    else if (/broken/i.test(request) && !prompt.includes("Fix only these errors")) await text(client, session.id, "```quietcrew-plan\n{}\n```");
    else if (/faster/i.test(request)) await text(client, session.id, 'On it.\n\n```quietcrew-control\n{"actions":[{"type":"message","task":"t1","text":"Work faster"}]}\n```');
    else if (/add|build|create|plan|jump|broken|Fix only these errors/i.test(request || prompt)) await speak(client, session, demoPlanBlock());
    else await speak(client, session, "I'm the lead. Tell me what you want, and I'll put the right agents on it while we keep talking.\n\n- Type **add a double jump** to see the crew at work\n- Type `@scout` and a question to ask one agent directly");
    return done();
  }
  const task = /\nTask: (.*)/.exec(prompt)?.[1];
  if (!task) {
    // A follow-up in the same conversation.
    await tool(client, session, "Edit notes.md", "edit", () => appendFile("notes.md", `${prompt.trim()}\n`));
    await speak(client, session, `Done: ${prompt.trim()}`);
    return done();
  }
  if (/double jump/i.test(task) && !/review/i.test(task)) {
    await speak(client, session, "I'll read the player code first.\n");
    await tool(client, session, "Read Player.cs", "read");
    await tool(client, session, "Search for \"Jump\"", "search");
    await tool(client, session, "Edit Player.cs", "edit", () => writeFile("Player.cs", playerAfter));
    if (process.env.QUIETCREW_FAKE_ASK && !(await permission(client, session.id, false)) && process.env.QUIETCREW_FAKE_ASK === "strict") {
      return { stopReason: "cancelled" };
    }
    await speak(client, session, "The player can now jump a second time in the air:\n\n```csharp\nif (jumps < maxJumps) Jump();\n```\n\nLanding resets the counter.");
  } else if (/dust/i.test(task)) {
    await tool(client, session, "Read Player.cs", "read");
    await tool(client, session, "Create Dust.cs", "edit", () => writeFile("Dust.cs", "using UnityEngine;\n\npublic class Dust : MonoBehaviour\n{\n    public ParticleSystem effect;\n\n    public void OnLand() => effect.Play();\n}\n"));
    await speak(client, session, "Added `Dust.cs`. It plays one short particle burst on landing.");
  } else {
    await tool(client, session, "Read Player.cs", "read");
    await speak(client, session, `Finished: ${task}. I found no problems.`);
  }
  return done();
}

const pace = Number(process.env.QUIETCREW_FAKE_PACE ?? 0);
const playerAfter = `using UnityEngine;

public class Player : MonoBehaviour
{
    public int maxJumps = 2;
    int jumps;

    void Update()
    {
        if (Input.GetButtonDown("Jump") && jumps < maxJumps) Jump();
    }

    void Jump()
    {
        jumps++;
        GetComponent<Rigidbody>().linearVelocity = Vector3.up * 6f;
    }

    void OnCollisionEnter() => jumps = 0;
}
`;

const stream = acp.ndJsonStream(
  Writable.toWeb(process.stdout) as WritableStream<Uint8Array>,
  Readable.toWeb(process.stdin) as unknown as ReadableStream<Uint8Array>,
);

const app = acp
  .agent({ name: "quietcrew-fake-agent" })
  .onRequest(acp.methods.agent.initialize, async ({ params }) => ({
    protocolVersion: Math.min(params.protocolVersion, acp.PROTOCOL_VERSION),
    agentCapabilities: {
      promptCapabilities: { image: true, embeddedContext: true },
      mcpCapabilities: { http: true },
      sessionCapabilities: { options: {}, ...(process.env.QUIETCREW_FAKE_FORGETS ? {} : { resume: {} }) },
    },
    agentInfo: { name: "quietcrew-fake-agent", version: "1.0.0" },
  }))
  .onRequest(acp.methods.agent.session.options, async () => ({
    configOptions: initialOptions(),
    modes: {
      currentModeId: "default",
      availableModes: [{ id: "default", name: "Default" }],
    },
  }))
  .onRequest(acp.methods.agent.session.new, async () => {
    const id = crypto.randomUUID();
    const options = initialOptions();
    sessions.set(id, { id, cancelled: false, options });
    return {
      sessionId: id,
      configOptions: options,
      modes: {
        currentModeId: "default",
        availableModes: [{ id: "default", name: "Default" }],
      },
    };
  })
  .onRequest(acp.methods.agent.session.resume, async ({ params }) => {
    const options = initialOptions();
    sessions.set(params.sessionId, { id: params.sessionId, cancelled: false, options, resumed: true });
    return { configOptions: options };
  })
  .onRequest(acp.methods.agent.session.setConfigOption, async ({ params }) => {
    const session = sessionFor(params);
    if (script === "ignored-mode" && params.configId === "mode") {
      return { configOptions: session.options };
    }
    const option = session.options.find((item) => item.id === params.configId);
    if (!option || option.type !== "select" || typeof params.value !== "string") {
      throw acp.RequestError.invalidParams("Unknown fake option");
    }
    const available = option.options.flatMap((item) =>
      "options" in item ? item.options.map((value) => value.value) : [item.value],
    );
    if (available.includes(params.value)) option.currentValue = params.value;
    return { configOptions: session.options };
  })
  .onRequest(acp.methods.agent.session.prompt, async ({ params, client }) => prompt(client, params))
  .onNotification(acp.methods.agent.session.cancel, ({ params }) => {
    const session = sessions.get(params.sessionId);
    if (session) session.cancelled = true;
  });

const connection = app.connect(stream);
void connection.closed.then(() => process.exit(0));
