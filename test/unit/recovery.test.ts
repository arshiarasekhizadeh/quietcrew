import { expect, test } from "bun:test";
import { limitRecoveryAction } from "../../src/ui/usage.ts";

test("fallback recovery keys match their labels", () => {
  expect(limitRecoveryAction(true, "allow")).toBe("fallback");
  expect(limitRecoveryAction(true, "run")).toBe("retry");
  expect(limitRecoveryAction(true, "deny")).toBe("skip");
  expect(limitRecoveryAction(false, "allow")).toBe("retry");
  expect(limitRecoveryAction(false, "run")).toBe("skip");
  expect(limitRecoveryAction(false, "deny")).toBe("stop");
});
