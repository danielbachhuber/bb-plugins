import { describe, expect, it } from "vitest";
import { DEFAULT_RULES, OTHER_TITLE, compileGlob, isGeneratedByRules, matchesGlob, sortByRules, validateRules, type Ruleset } from "./rules";

describe("matchesGlob", () => {
  it("stops * at a slash and lets ** cross folders", () => {
    expect(matchesGlob("src/a.ts", "src/*.ts")).toBe(true);
    expect(matchesGlob("src/deep/a.ts", "src/*.ts")).toBe(false);
    expect(matchesGlob("src/deep/a.ts", "src/**/*.ts")).toBe(true);
    expect(matchesGlob("src/a.ts", "src/**/*.ts")).toBe(true);
    expect(matchesGlob("src/a/b/c", "src/**")).toBe(true);
  });

  it("matches a pattern with no slash against the name in any folder", () => {
    expect(matchesGlob("a/b/package.json", "package.json")).toBe(true);
    expect(matchesGlob("package.json", "package.json")).toBe(true);
    expect(matchesGlob("a/b/package.json.bak", "package.json")).toBe(false);
  });

  it("takes ?, braces, and literal dots", () => {
    expect(matchesGlob("acme/widgets/a1.ts", "acme/{widgets,gadgets}/a?.ts")).toBe(true);
    expect(matchesGlob("acme/gadgets/a12.ts", "acme/{widgets,gadgets}/a?.ts")).toBe(false);
    expect(matchesGlob("xts", "*.ts")).toBe(false);
  });

  it("explains a pattern it cannot read", () => {
    expect(compileGlob("src/{a,b")).toBe("has a { with no }");
    expect(compileGlob("/src/*.ts")).toMatch(/starts with a slash/);
  });
});

describe("sortByRules", () => {
  const rules: Ruleset = {
    groups: [
      { title: "Servers", explanation: "Server code.", patterns: ["bb-plugin-*/server.ts"] },
      { title: "Tests", explanation: "Tests.", patterns: ["**/*.test.ts"] },
    ],
    generated: ["**/dist/**"],
  };

  it("puts each path in the first group that matches, in the rules' order, and the rest under Other changes", () => {
    const groups = sortByRules(rules, ["README.md", "bb-plugin-b/server.test.ts", "bb-plugin-a/server.ts"]);
    expect(groups).toEqual([
      { title: "Servers", explanation: "Server code.", paths: ["bb-plugin-a/server.ts"] },
      { title: "Tests", explanation: "Tests.", paths: ["bb-plugin-b/server.test.ts"] },
      { title: OTHER_TITLE, explanation: expect.any(String), paths: ["README.md"] },
    ]);
  });

  it("leaves out groups with no paths", () => {
    expect(sortByRules(rules, ["a/b.test.ts"]).map((group) => group.title)).toEqual(["Tests"]);
  });

  it("sends unmatched paths to the rest group, in its place", () => {
    const groups = sortByRules(DEFAULT_RULES, ["README.md", "src/a.ts", "src/a.test.ts", "package.json"]);
    expect(groups.map((group) => [group.title, group.paths])).toEqual([
      ["Code", ["src/a.ts"]],
      ["Tests", ["src/a.test.ts"]],
      ["Docs", ["README.md"]],
      ["Config and CI", ["package.json"]],
    ]);
  });

  it("knows the project's generated patterns", () => {
    expect(isGeneratedByRules(rules, "bb-plugin-a/dist/app.js")).toBe(true);
    expect(isGeneratedByRules(rules, "bb-plugin-a/app.tsx")).toBe(false);
  });
});

describe("validateRules", () => {
  it("accepts the defaults", () => {
    expect(validateRules(DEFAULT_RULES)).toEqual({ ok: true, rules: DEFAULT_RULES });
  });

  it("lists every problem at once", () => {
    const result = validateRules({
      groups: [
        { title: "", explanation: "x", patterns: ["a/**"] },
        { title: "B", explanation: "", patterns: [] },
        { title: OTHER_TITLE, explanation: "x", patterns: ["src/{a"] },
        { title: "R1", explanation: "x", rest: true },
        { title: "R2", explanation: "x", rest: true },
      ],
      generated: "dist",
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.problems).toEqual([
      "Group 1 has no title.",
      'Group "B" has no explanation.',
      'Group "B" has no patterns.',
      `Group "${OTHER_TITLE}": "${OTHER_TITLE}" is the name for files no group matches; pick another.`,
      `Group "${OTHER_TITLE}": the pattern "src/{a" has a { with no }.`,
      'Only one group can have "rest": true.',
      '"generated" must be an array of patterns.',
    ]);
  });
});
