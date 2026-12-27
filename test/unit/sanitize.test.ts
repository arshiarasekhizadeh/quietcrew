import { describe, expect, test } from "bun:test";
import { sanitizeText } from "../../src/sanitize.ts";

describe("sanitizeText", () => {
  test("removes CSI, OSC, control and bidi override characters", () => {
    expect(sanitizeText("a\u001b[31mb\u001b[0mc")).toBe("abc");
    expect(sanitizeText("a\u001b]52;c;Zml4ZWQ=\u0007b")).toBe("ab");
    expect(sanitizeText("a\u202Eb\u2066c\u0000d\u0007e")).toBe("abcde");
  });

  test("keeps safe whitespace and Unicode", () => {
    expect(sanitizeText("hello\n\t世界 ✓")).toBe("hello\n\t世界 ✓");
  });
});
