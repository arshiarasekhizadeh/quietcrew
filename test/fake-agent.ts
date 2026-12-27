import * as acp from "@agentclientprotocol/sdk";
import type {
  AgentContext,
  PromptRequest,
  SessionConfigOption,
  SessionNotification,
} from "@agentclientprotocol/sdk";
import { Readable, Writable } from "node:stream";
import { writeFile } from "node:fs/promises";
import { demoPlanBlock } from "../src/demo.ts";

type FakeSession = {
  id: string;
  cancelled: boolean;
  options: SessionConfigOption[];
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

async function permission(client: AgentContext, sessionId: string, idOnly: boolean): Promise<void> {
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
  await update(client, sessionId, {
    sessionUpdate: "tool_call_update",
    toolCallId: "fake-command",
    status: response.outcome.outcome === "selected" && response.outcome.optionId === "allow" ? "completed" : "failed",
  });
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
      sessionCapabilities: { options: {} },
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
