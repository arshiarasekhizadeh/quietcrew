import { describe, expect, test } from "bun:test";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { parseColor } from "@opentui/core";
import { builtInThemes, contrastRatio, getTheme } from "../../src/ui/theme.ts";
import { validBinding } from "../../src/ui/keys.ts";

 describe("themes", () => {
  test("body text contrast is at least 4.5:1", () => {
    for (const name of builtInThemes.filter((theme) => theme !== "terminal")) {
      const theme = getTheme(name, false);
      for (const surface of [theme.background!, theme.panel!, theme.selection!, theme.addedBg!, theme.removedBg!]) {
        expect(contrastRatio(theme.text!, surface)).toBeGreaterThanOrEqual(4.5);
      }
      for (const color of theme.agents!) expect(contrastRatio(color, theme.background!)).toBeGreaterThanOrEqual(4.5);
    }
  });

  test("every colour is one the terminal library knows", () => {
    // Unknown names are drawn as magenta.
    const wrong = parseColor("no-such-colour").toString();
    for (const name of builtInThemes) {
      const { name: _name, agents, ...colors } = getTheme(name, false);
      for (const color of [...Object.values(colors), ...agents!]) {
        if (color !== "magenta") expect([color, parseColor(color).toString()]).not.toEqual([color, wrong]);
      }
    }
  });

  test("NO_COLOR removes every colour", () => {
    for (const name of builtInThemes) {
      const theme = getTheme(name, true);
      expect(Object.values(theme)).toEqual([name]);
    }
  });

  test("colour literals only appear in theme.ts", async () => {
    const files = await readdir(join(process.cwd(), "src/ui"));
    for (const file of files.filter((file) => /\.tsx?$/.test(file) && file !== "theme.ts")) {
      const source = await readFile(join(process.cwd(), "src/ui", file), "utf8");
      expect(source).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
      expect(source).not.toMatch(/["'](?:red|blue|green|yellow|cyan|magenta|white|black|brightBlack)["']/);
    }
  });

  test("UI files never spawn processes or run git", async () => {
    const files = await readdir(join(process.cwd(), "src/ui"));
    for (const file of files.filter((file) => /\.tsx?$/.test(file))) {
      const source = await readFile(join(process.cwd(), "src/ui", file), "utf8");
      expect(source).not.toMatch(/Bun\.spawn|node:child_process|\bgit\s+(?:merge|commit|worktree)/);
    }
  });
});

describe("key bindings", () => {
  test("ambiguous terminal bindings are rejected", () => {
    for (const binding of ["ctrl+m", "ctrl+i", "ctrl+h", "ctrl+["]) {
      expect(validBinding(binding)).toBe(false);
    }
    expect(validBinding("ctrl+k")).toBe(true);
  });
});
