import { readFile, readdir } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { ICON_NAMES } from "./components/ui/icon";

// <Icon> silently falls back to a lightning bolt for unknown names, and IconName is a plain string.
describe("Icon names", () => {
  it("uses only icons that exist in the BB icon set", async () => {
    const files = [
      "app.tsx",
      ...(await readdir("components"))
        .filter((file) => file.endsWith(".tsx") && !file.endsWith(".test.tsx"))
        .map((file) => `components/${file}`),
    ];
    const known = new Set<string>(ICON_NAMES);
    const missing: string[] = [];
    for (const file of files) {
      const source = await readFile(file, "utf8");
      for (const [, expression = ""] of source.matchAll(
        /<Icon\s[^>]*?\bname=(\{[^}]*\}|"[^"]*")/gu,
      ))
        for (const [, name = ""] of expression.matchAll(/"([A-Z][A-Za-z0-9]*)"/gu))
          if (!known.has(name)) missing.push(`${file}: ${name}`);
    }
    expect(missing).toEqual([]);
  });
});
