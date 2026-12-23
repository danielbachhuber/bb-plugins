import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createFakePluginHost, makeThreadResponse } from "@get-bb/plugin-sdk/testing";
import plugin from "./server";

const PATCH = "@@ -1 +1,2 @@\n export const a = 1;\n+export const b = 2;\n";
const FILE = { path: "src/a.ts", previousPath: null, changeKind: "modified", additions: 1, deletions: 0, binary: false, loadMode: "auto" };
const SUBMISSION = {
  concerns: [{ title: "Export b", explanation: "Adds a second export.", files: ["src/a.ts"], summaries: { "src/a.ts": "Exports b" } }],
  annotations: [],
};
const ALL = { type: "all", mergeBaseBranch: "origin/main" } as const;
const UNCOMMITTED = { type: "uncommitted" } as const;

/** A host whose thread has one environment, based on origin/main, with one changed file in every diff unless given others. */
async function start(files: object[] = [FILE], patchFor: (path: string) => string = () => PATCH, projects: { id: string }[] | null = [{ id: "proj_a" }]) {
  const diffQueries: unknown[] = [];
  const forks: { input: { text: string }[]; title: string }[] = [];
  const host = createFakePluginHost({
    pluginId: "super-diff",
    sdk: {
      threads: {
        get: async () => makeThreadResponse({ id: "thr_a", environmentId: "env_a", projectId: "proj_a" }),
        send: async () => ({}),
        fork: async (request: { input: { text: string }[]; title: string }) => {
          forks.push(request);
          return { id: `thr_fork${forks.length}` };
        },
        archive: async () => ({}),
      },
      projects: {
        list: async () => {
          if (projects === null) throw new Error("offline");
          return projects;
        },
      },
      environments: {
        get: async () => ({ id: "env_a", mergeBaseBranch: "origin/main" }),
        diffFiles: async (query: unknown) => {
          diffQueries.push(query);
          return { outcome: "available", truncated: false, files };
        },
        diffPatch: async ({ paths }: { paths: string[] }) => ({ patches: paths.map((path) => ({ path, patch: patchFor(path) })) }),
      },
    } as never,
  });
  await plugin(host.bb);
  const cli = (...argv: string[]) => host.harness.behavior.runCli(argv, { threadId: "thr_a" } as never);
  const stored = async (target: object) => {
    const result = (await host.harness.behavior.callRpc("superdiff_get", { threadId: "thr_a", target })) as { stored: string | null };
    return result.stored === null ? null : (JSON.parse(result.stored) as { target: unknown });
  };
  return { ...host, cli, stored, diffQueries, forks };
}

function submissionFile(): string {
  const file = join(mkdtempSync(join(tmpdir(), "super-diff-")), "submission");
  writeFileSync(file, JSON.stringify(SUBMISSION));
  return file;
}

describe("bb super-diff --target", () => {
  it("reads All changes when nobody pressed Generate and no target is given", async () => {
    const { cli, diffQueries } = await start();
    const result = await cli("files");
    expect(result).toMatchObject({ exitCode: 0 });
    expect(result.stdout).toMatch(/^All changes against origin\/main, 1 files/);
    expect(diffQueries).toEqual([{ environmentId: "env_a", target: "all", mergeBaseBranch: "origin/main" }]);
  });

  it("reads the diff each target names", async () => {
    const { cli, diffQueries } = await start();
    expect((await cli("files", "--target", "uncommitted")).stdout).toMatch(/^Uncommitted changes, /);
    expect((await cli("files", "--target", "committed")).stdout).toMatch(/^Committed changes against origin\/main, /);
    expect(diffQueries).toEqual([
      { environmentId: "env_a", target: "uncommitted" },
      { environmentId: "env_a", target: "branch_committed", mergeBaseBranch: "origin/main" },
    ]);
  });

  it("stores a submission under the target it names, where the Diff tab looks for it", async () => {
    const { cli, stored } = await start();
    const result = await cli("submit", submissionFile(), "--target", "uncommitted");
    expect(result).toMatchObject({ exitCode: 0 });
    expect((await stored(UNCOMMITTED))?.target).toEqual(UNCOMMITTED);
    expect(await stored(ALL)).toBeNull();
  });

  it("uses an explicit target over a Generate request for another diff, and leaves the request waiting", async () => {
    const { cli, stored, harness } = await start();
    await harness.behavior.callRpc("superdiff_generate", { threadId: "thr_a", target: ALL });

    expect(await cli("submit", submissionFile(), "--target", "uncommitted")).toMatchObject({ exitCode: 0 });
    expect(await stored(ALL)).toBeNull();
    const all = (await harness.behavior.callRpc("superdiff_get", { threadId: "thr_a", target: ALL })) as { requestedAt: string | null };
    expect(all.requestedAt).not.toBeNull();

    // Without --target, the agent answering that request still writes for its diff.
    expect(await cli("submit", submissionFile())).toMatchObject({ exitCode: 0 });
    expect((await stored(ALL))?.target).toEqual(ALL);
  });

  it("rejects a target it does not know, before reading the diff", async () => {
    const { cli, diffQueries } = await start();
    for (const argv of [["files", "--target", "staged"], ["files", "--target"]]) {
      expect(await cli(...argv)).toMatchObject({ exitCode: 1, stderr: "--target takes all, uncommitted, or committed." });
    }
    expect(diffQueries).toEqual([]);
  });

  it("does not read the target's value as a patch path", async () => {
    const { cli } = await start();
    const result = await cli("patch", "--target", "all", "src/a.ts");
    expect(result).toMatchObject({ exitCode: 0 });
    expect(result.stdout).toContain("### src/a.ts");
  });
});

describe("bb super-diff read", () => {
  it("prints the guide, the file list, and every patch in one output", async () => {
    const lockfile = { ...FILE, path: "package-lock.json" };
    const { cli } = await start([FILE, lockfile]);
    const result = await cli("read");
    expect(result).toMatchObject({ exitCode: 0 });
    expect(result.stdout).toMatch(/^# Write a Super Diff/);
    expect(result.stdout).toContain("All changes against origin/main, 2 files");
    expect(result.stdout).toContain("package-lock.json (modified, +1 -0) [placed by rule]");
    expect(result.stdout).toContain(`### src/a.ts\n${PATCH}`);
    // A file placed by rule needs no patch, since the agent leaves it out.
    expect(result.stdout).not.toContain("### package-lock.json");
    expect(result.stdout).toContain("That is every patch.");
  });

  it("stops before the output grows large and names the paths left, with the same target", async () => {
    const files = ["src/a.ts", "src/b.ts", "src/c.ts"].map((path) => ({ ...FILE, path }));
    const { cli } = await start(files, () => `@@ -1 +1 @@\n+${"x".repeat(80_000)}\n`);
    const result = await cli("read", "--target", "uncommitted");
    expect(result.stdout).toContain("### src/a.ts");
    expect(result.stdout).toContain("### src/b.ts");
    expect(result.stdout).not.toContain("### src/c.ts");
    expect(result.stdout).toContain("Read the rest with: bb super-diff patch src/c.ts --target uncommitted");
  });
});

describe("superdiff_version", () => {
  const version = async (harness: Awaited<ReturnType<typeof start>>["harness"], target: object) =>
    (await harness.behavior.callRpc("superdiff_version", { threadId: "thr_a", target })) as { acceptedAt: string | null; requestedAt: string | null };

  it("moves when a submission from the command line replaces the stored one, so the Diff tab can pick it up", async () => {
    const { cli, stored, harness } = await start();
    expect(await version(harness, ALL)).toEqual({ acceptedAt: null, requestedAt: null });

    await cli("submit", submissionFile());
    const first = await version(harness, ALL);
    expect(first.acceptedAt).toBe(((await stored(ALL)) as { acceptedAt?: string } | null)?.acceptedAt);

    await new Promise((resolve) => setTimeout(resolve, 5));
    await cli("submit", submissionFile());
    expect((await version(harness, ALL)).acceptedAt! > first.acceptedAt!).toBe(true);
    expect(await version(harness, UNCOMMITTED)).toEqual({ acceptedAt: null, requestedAt: null });
  });

  it("reports a Generate request only for the diff it asked about", async () => {
    const { harness } = await start();
    await harness.behavior.callRpc("superdiff_generate", { threadId: "thr_a", target: ALL });
    expect((await version(harness, ALL)).requestedAt).not.toBeNull();
    expect((await version(harness, UNCOMMITTED)).requestedAt).toBeNull();
  });
});

describe("Explain this", () => {
  const REMOVAL = "@@ -1,2 +1 @@\n export const a = 1;\n-export const old = 2;\n";

  it("explains a removed line and stores a note anchored on it", async () => {
    const { cli, harness, forks } = await start([FILE], () => REMOVAL);
    await cli("submit", submissionFile());
    await harness.behavior.callRpc("superdiff_explain", { threadId: "thr_a", target: ALL, path: "src/a.ts", line: 2, side: "old", text: "export const old = 2;" });
    expect(forks[0]!.title).toBe("Explain a.ts:2 (removed)");
    expect(forks[0]!.input[0]!.text).toContain("pressed Explain this on removed line 2 of src/a.ts");

    const pending = (await harness.behavior.callRpc("superdiff_get", { threadId: "thr_a", target: ALL })) as { explaining: unknown[] };
    expect(pending.explaining).toEqual([expect.objectContaining({ path: "src/a.ts", line: 2, side: "old" })]);

    const note = JSON.stringify({ title: "Drops old", body: "Nothing reads it.", anchor: "const old" });
    const result = await harness.behavior.runCli(["explain", note], { threadId: "thr_fork1" } as never);
    expect(result).toMatchObject({ exitCode: 0 });
    const after = (await harness.behavior.callRpc("superdiff_get", { threadId: "thr_a", target: ALL })) as { stored: string; explaining: unknown[] };
    expect(after.explaining).toEqual([]);
    expect(JSON.parse(after.stored).submission.annotations).toEqual([
      { path: "src/a.ts", anchor: "const old", title: "Drops old", body: "Nothing reads it.", asked: true },
    ]);
  });
});

describe("bb super-diff status", () => {
  const TWO = {
    concerns: [{ title: "Exports", explanation: "Adds exports.", files: ["src/a.ts", "src/b.ts"], summaries: { "src/a.ts": "Exports b", "src/b.ts": "Exports c" } }],
    annotations: [],
  };

  it("exits 2 and makes no diff requests when none is stored", async () => {
    const { cli, diffQueries } = await start();
    const result = await cli("status");
    expect(result).toMatchObject({ exitCode: 2, stdout: "No Super Diff is stored for All changes against origin/main." });
    expect(diffQueries).toEqual([]);
  });

  it("exits 2 for a target with nothing stored, even when another target has one", async () => {
    const { cli } = await start();
    await cli("submit", submissionFile(), "--target", "uncommitted");
    expect(await cli("status", "--target", "all")).toMatchObject({ exitCode: 2 });
    expect(await cli("status", "--target", "uncommitted")).toMatchObject({ exitCode: 0 });
  });

  it("exits 0 and reports the stored Super Diff when the diff has not moved", async () => {
    const { cli, stored } = await start();
    await cli("submit", submissionFile());
    const acceptedAt = ((await stored(ALL)) as { acceptedAt: string }).acceptedAt;
    const result = await cli("status");
    expect(result).toMatchObject({ exitCode: 0 });
    expect(result.stdout).toBe(
      `A Super Diff is stored for All changes against origin/main, accepted ${acceptedAt}: 1 concern, 0 annotations.\nIt is up to date with the diff.`,
    );

    const json = await cli("status", "--json");
    expect(json.exitCode).toBe(0);
    expect(JSON.parse(json.stdout!)).toEqual({
      stored: true,
      target: ALL,
      diff: "All changes against origin/main",
      acceptedAt,
      concerns: 1,
      annotations: 0,
      current: true,
      added: [],
      removed: [],
      changed: [],
      patchesChecked: true,
    });
  });

  it("prints JSON when none is stored", async () => {
    const { cli } = await start();
    const result = await cli("status", "--json", "--target", "uncommitted");
    expect(result.exitCode).toBe(2);
    expect(JSON.parse(result.stdout!)).toEqual({ stored: false, target: UNCOMMITTED, diff: "Uncommitted changes" });
  });

  it("exits 3 and names the files added, removed, and changed since it was accepted", async () => {
    const files: object[] = [FILE, { ...FILE, path: "src/b.ts" }];
    const patches = new Map([["src/a.ts", PATCH], ["src/b.ts", PATCH]]);
    const { cli } = await start(files, (path) => patches.get(path) ?? "");
    const submission = join(mkdtempSync(join(tmpdir(), "super-diff-")), "submission");
    writeFileSync(submission, JSON.stringify(TWO));
    expect(await cli("submit", submission)).toMatchObject({ exitCode: 0 });

    // b leaves the diff, c joins it, and a's patch is edited.
    files.splice(1, 1, { ...FILE, path: "src/c.ts" });
    patches.set("src/a.ts", `${PATCH}+export const d = 4;\n`);

    const result = await cli("status");
    expect(result.exitCode).toBe(3);
    expect(result.stdout).toContain("The diff has changed since:\n  added: src/c.ts\n  removed: src/b.ts\n  changed: src/a.ts");
    expect(JSON.parse((await cli("status", "--json")).stdout!)).toMatchObject({
      current: false,
      added: ["src/c.ts"],
      removed: ["src/b.ts"],
      changed: ["src/a.ts"],
    });
  });

  it("uses the target a Generate request asked for when none is given", async () => {
    const { cli, harness } = await start();
    await harness.behavior.callRpc("superdiff_generate", { threadId: "thr_a", target: UNCOMMITTED });
    expect((await cli("status")).stdout).toBe("No Super Diff is stored for Uncommitted changes.");
  });

  it("rejects a target it does not know", async () => {
    const { cli } = await start();
    expect(await cli("status", "--target", "staged")).toMatchObject({ exitCode: 1, stderr: "--target takes all, uncommitted, or committed." });
  });
});

function jsonFile(value: unknown, name = "file"): string {
  const file = join(mkdtempSync(join(tmpdir(), "super-diff-")), name);
  writeFileSync(file, typeof value === "string" ? value : JSON.stringify(value));
  return file;
}

const RULES = {
  groups: [
    { title: "Widget tests", explanation: "Their tests.", patterns: ["**/*.test.ts"] },
    { title: "Widgets", explanation: "The widget code.", patterns: ["src/**"], rest: true },
  ],
  generated: ["**/dist/**"],
};

describe("bb super-diff rules", () => {
  it("shows the defaults for a project with no ruleset", async () => {
    const { cli } = await start();
    const result = await cli("rules", "show", "--json");
    expect(JSON.parse(result.stdout!)).toMatchObject({ source: "default", updatedAt: null, rules: { groups: expect.any(Array) } });
  });

  it("stores a ruleset for the thread's project, which the Diff tab then reads", async () => {
    const { cli, harness } = await start();
    expect(await cli("rules", "set", jsonFile(RULES))).toMatchObject({ exitCode: 0 });
    const result = (await harness.behavior.callRpc("superdiff_rules", { threadId: "thr_a" })) as { rules: string; source: string };
    expect(result.source).toBe("project");
    expect(JSON.parse(result.rules)).toEqual(RULES);
  });

  it("refuses a ruleset with problems, listing them, and stores nothing", async () => {
    const { cli } = await start();
    const result = await cli("rules", "set", JSON.stringify({ groups: [{ title: "A", explanation: "", patterns: ["src/{a"] }] }));
    expect(result).toMatchObject({ exitCode: 1 });
    expect(result.stderr).toMatch(/Not stored[\s\S]*no explanation[\s\S]*has a \{ with no \}/);
    expect(JSON.parse((await cli("rules", "show", "--json")).stdout!).source).toBe("default");
  });

  it("sorts a list of paths the way the Diff tab would", async () => {
    const { cli } = await start();
    const paths = jsonFile(["src/a.ts", "src/a.test.ts", "lib/x.ts", "dist/app.js", "package-lock.json"].join("\n"));
    const result = await cli("rules", "check", jsonFile(RULES), paths);
    expect(result.stdout).toContain("Widgets: 2\n  src/a.ts\n  lib/x.ts");
    expect(result.stdout).toContain("Widget tests: 1\n  src/a.test.ts");
    expect(result.stdout).toContain("Generated files: 2\n  dist/app.js\n  package-lock.json");
  });

  it("goes back to the defaults when cleared", async () => {
    const { cli } = await start();
    await cli("rules", "set", jsonFile(RULES));
    expect((await cli("rules", "clear")).stdout).toMatch(/Deleted/);
    expect(JSON.parse((await cli("rules", "show", "--json")).stdout!).source).toBe("default");
  });

  it("places the project's generated files by rule in a submission, and names its groups in read", async () => {
    const files = [FILE, { ...FILE, path: "dist/app.js" }];
    const { cli } = await start(files);
    await cli("rules", "set", jsonFile(RULES));
    const read = await cli("read");
    expect(read.stdout).toContain("dist/app.js (modified, +1 -0) [placed by rule]");
    expect(read.stdout).toContain("# This project's groups\n");
    expect(read.stdout).toContain("- Widget tests: Their tests.");
    expect(await cli("submit", submissionFile())).toMatchObject({ exitCode: 0 });
  });
});
