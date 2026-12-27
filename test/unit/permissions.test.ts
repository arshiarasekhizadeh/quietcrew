import { beforeEach, afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { RequestPermissionRequest, ToolCallUpdate, ToolKind } from "@agentclientprotocol/sdk";
import {
  decidePermission,
  permissionResponse,
  runActionKey,
  type PermissionContext,
} from "../../src/permissions.ts";

let root = "";
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "quietcrew-permissions-"));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

function request(kind?: ToolKind | string, rawInput: unknown = { command: ["touch", "x"] }): RequestPermissionRequest {
  return {
    sessionId: "s",
    toolCall: { toolCallId: "call", kind: kind as ToolKind | undefined, rawInput },
    options: [
      { optionId: "always", name: "Always", kind: "allow_always" },
      { optionId: "once", name: "Once", kind: "allow_once" },
      { optionId: "reject", name: "Reject", kind: "reject_once" },
    ],
  };
}

function context(access: "read" | "edit" = "edit"): PermissionContext {
  return { agent: "builder", access, workspace: root };
}

describe("permission rows", () => {
  test("read tasks deny writes before any allow-for-run rule", () => {
    for (const kind of ["edit", "delete", "move"] as const) {
      const req = request(kind);
      const allowed = new Set([runActionKey("builder", kind, req.toolCall.rawInput)]);
      expect(decidePermission(req, undefined, { ...context("read"), allowedRunActions: allowed })).toBe("deny");
    }
  });

  test("dangerous and unknown kinds ask unless allowed for this exact run action", () => {
    for (const kind of [undefined, "other", "execute", "fetch", "delete", "switch_mode", "new_kind"] as const) {
      expect(decidePermission(request(kind), undefined, context())).toBe("ask");
    }
    const req = request("execute", { command: ["npm", "test"] });
    const allowed = new Set([runActionKey("builder", "execute", { command: ["npm", "test"] })]);
    expect(decidePermission(req, undefined, { ...context(), allowedRunActions: allowed })).toBe("allow");
    const different = request("execute", { command: ["npm", "build"] });
    expect(decidePermission(different, undefined, { ...context(), allowedRunActions: allowed })).toBe("ask");
  });

  test("think is allowed and missing paths ask", () => {
    expect(decidePermission(request("think"), undefined, context())).toBe("allow");
    expect(decidePermission(request("read"), undefined, context())).toBe("ask");
  });

  test("trusted MCP requires a reliable server name", () => {
    const trustedMcpServers = new Set(["docs"]);
    const known: ToolCallUpdate = { toolCallId: "call", name: "mcp__docs__read", kind: "other" };
    expect(decidePermission(request("other"), known, { ...context(), trustedMcpServers })).toBe("allow");
    const other = { ...known, name: "mcp__other__read" };
    expect(decidePermission(request("other"), other, { ...context(), trustedMcpServers })).toBe("ask");
    const uncertain = { ...known, name: "docs_read" };
    expect(decidePermission(request("other"), uncertain, { ...context(), trustedMcpServers })).toBe("ask");
  });
});

describe("workspace paths", () => {
  test("inside paths are automatic for read, search, edit and move", () => {
    for (const kind of ["read", "search", "edit", "move"] as const) {
      const known: ToolCallUpdate = { toolCallId: "call", locations: [{ path: "src/file.ts" }] };
      expect(decidePermission(request(kind), known, context())).toBe("allow");
    }
  });

  test("parent traversal, missing paths and sibling prefixes ask", () => {
    for (const path of ["../outside", root.replace(/\/[^/]+$/, ""), `${root}-evil/file`]) {
      const known: ToolCallUpdate = { toolCallId: "call", locations: [{ path }] };
      expect(decidePermission(request("edit"), known, context())).toBe("ask");
    }
  });

  test("diff paths and a new file in a new folder are handled", async () => {
    const known: ToolCallUpdate = {
      toolCallId: "call",
      content: [{ type: "diff", path: "new/folder/file.ts", oldText: null, newText: "ok" }],
    };
    expect(decidePermission(request("edit"), known, context())).toBe("allow");
    const outside = join(root, "..", "outside-diff");
    expect(decidePermission(request("edit"), { ...known, content: [{ type: "diff", path: outside, newText: "no" }] }, context())).toBe("ask");
  });

  test("a symlink out of the workspace asks", async () => {
    const outside = await mkdtemp(join(tmpdir(), "quietcrew-outside-"));
    await writeFile(join(outside, "secret"), "x");
    await symlink(outside, join(root, "link"));
    const known: ToolCallUpdate = { toolCallId: "call", locations: [{ path: "link/secret" }] };
    expect(decidePermission(request("read"), known, context())).toBe("ask");
    await rm(outside, { recursive: true, force: true });
  });

  test("protected files ask even when inside", () => {
    for (const path of [".git/config", ".quietcrew/run.json", ".claude/settings", ".codex/config", ".opencode/config", ".mcp.json", "opencode.jsonc", ".env", ".env.local"]) {
      const known: ToolCallUpdate = { toolCallId: "call", locations: [{ path }] };
      expect(decidePermission(request("edit"), known, context())).toBe("ask");
    }
  });

  test("an id-only request uses the known paths", () => {
    const idOnly = request("edit");
    idOnly.toolCall = { toolCallId: "call" };
    const known: ToolCallUpdate = { toolCallId: "call", kind: "edit", locations: [{ path: "../outside" }] };
    expect(decidePermission(idOnly, known, context())).toBe("ask");
    known.locations = [{ path: "safe.ts" }];
    expect(decidePermission(idOnly, known, context())).toBe("allow");
  });
});

test("responses never select allow_always", () => {
  const req = request("execute");
  expect(permissionResponse(req, "allow")).toEqual({ outcome: { outcome: "selected", optionId: "once" } });
  expect(permissionResponse(req, "deny")).toEqual({ outcome: { outcome: "selected", optionId: "reject" } });
  req.options = req.options.filter((option) => option.kind !== "allow_once");
  expect(permissionResponse(req, "allow")).toEqual({ outcome: { outcome: "cancelled" } });
});
