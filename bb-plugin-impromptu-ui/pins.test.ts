import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";
import { createFakePluginHost, makeThreadResponse } from "@get-bb/plugin-sdk/testing";
import plugin from "./server";
import { MAX_PINS, PIN_MIGRATIONS, createPinStore, pinKind, pinName, pinPath } from "./view/pins.js";

async function start() {
  const host = createFakePluginHost({
    pluginId: "impromptu-ui",
    sdk: {
      threads: { get: async () => ({ ...makeThreadResponse({ id: "thr_a" }), environmentId: "env_a" }), send: async () => ({}) },
      environments: { get: async () => ({ id: "env_a", hostId: "host_a" }) },
    } as never,
  });
  await plugin(host.bb);
  const cli = (cwd: string, ...argv: string[]) => host.harness.behavior.runCli(argv, { threadId: "thr_a", cwd } as never);
  const rpc = (method: string, input: unknown) => host.harness.behavior.callRpc(method, input as never) as Promise<any>;
  return { cli, rpc };
}

function workdir(...files: string[]): string {
  const dir = mkdtempSync(join(tmpdir(), "impromptu-ui-pins-"));
  for (const file of files) writeFileSync(join(dir, file), "x");
  return dir;
}

describe("bb impromptu-ui pin", () => {
  it("pins files relative to where it ran, with the thread's host, and lists them", async () => {
    const { cli, rpc } = await start();
    const dir = workdir("draft.md", "whats-new.png");
    const result = await cli(dir, "pin", "draft.md", "whats-new.png");
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain(`Pinned ${join(dir, "draft.md")}.`);
    const { pins } = await rpc("composer_pins", { threadId: "thr_a" });
    expect(pins.map((pin: { path: string }) => pin.path)).toEqual([join(dir, "draft.md"), join(dir, "whats-new.png")]);
    expect(pins[0].hostId).toBe("host_a");
    expect((await cli(dir, "pins")).stdout).toBe(`${join(dir, "draft.md")}\n${join(dir, "whats-new.png")}`);
  });

  it("refuses a path with no file", async () => {
    const { cli, rpc } = await start();
    const dir = workdir();
    const result = await cli(dir, "pin", "missing.md");
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toContain("No file at");
    expect((await rpc("composer_pins", { threadId: "thr_a" })).pins).toEqual([]);
  });

  it("does not pin again a file the user unpinned, unless --again", async () => {
    const { cli, rpc } = await start();
    const dir = workdir("index.html");
    await cli(dir, "pin", "index.html");
    expect((await rpc("pin_remove", { threadId: "thr_a", path: join(dir, "index.html") })).removed).toBe(true);
    const refused = await cli(dir, "pin", "index.html");
    expect(refused.stdout).toContain("the user unpinned");
    expect((await rpc("composer_pins", { threadId: "thr_a" })).pins).toEqual([]);
    await cli(dir, "pin", "index.html", "--again");
    expect((await rpc("composer_pins", { threadId: "thr_a" })).pins).toHaveLength(1);
  });

  it("unpins one file or all of them", async () => {
    const { cli, rpc } = await start();
    const dir = workdir("a.md", "b.md");
    await cli(dir, "pin", "a.md", "b.md");
    expect((await cli(dir, "unpin", "a.md")).stdout).toBe(`Unpinned ${join(dir, "a.md")}.`);
    expect((await rpc("composer_pins", { threadId: "thr_a" })).pins).toHaveLength(1);
    await cli(dir, "unpin", "--all");
    expect((await cli(dir, "pins")).stdout).toBe("Nothing is pinned.");
    // The agent unpinned it, so pinning it again needs no --again.
    expect((await cli(dir, "pin", "a.md")).stdout).toContain("Pinned");
  });
});

describe("bb impromptu-ui pin, with links", () => {
  it("pins a link without a file or a host, with an optional title", async () => {
    const { cli, rpc } = await start();
    const dir = workdir();
    const issue = "https://github.com/acme/widgets/issues/12";
    const sheet = "https://docs.google.com/spreadsheets/d/abc123/edit#gid=0";
    expect((await cli(dir, "pin", issue)).stdout).toBe(`Pinned ${issue}.`);
    expect((await cli(dir, "pin", sheet, "--title", "Docs inventory")).stdout).toBe(`Pinned ${sheet}.`);
    const { pins } = await rpc("composer_pins", { threadId: "thr_a" });
    const byPath = Object.fromEntries(pins.map((pin: { path: string }) => [pin.path, pin]));
    expect(byPath[issue]).toMatchObject({ hostId: null, title: null });
    expect(byPath[sheet]).toMatchObject({ hostId: null, title: "Docs inventory" });
    expect((await cli(dir, "unpin", issue)).stdout).toBe(`Unpinned ${issue}.`);
  });

  it("renames a pinned link given a new title, and refuses one title for several pins", async () => {
    const { cli, rpc } = await start();
    const dir = workdir();
    const url = "https://example.com/report";
    await cli(dir, "pin", url);
    expect((await cli(dir, "pin", url, "--title", "Report")).stdout).toBe(`Renamed ${url} to Report.`);
    expect((await rpc("composer_pins", { threadId: "thr_a" })).pins[0].title).toBe("Report");
    expect((await cli(dir, "pin", url, "https://example.com/b", "--title", "X")).exitCode).toBe(1);
  });
});

describe("pin store", () => {
  function setup() {
    const db = new Database(":memory:");
    for (const statement of PIN_MIGRATIONS) db.exec(statement);
    return createPinStore(db);
  }

  it(`keeps the newest ${MAX_PINS} pins of a thread`, () => {
    const pins = setup();
    for (let i = 0; i < MAX_PINS + 2; i++) pins.add("thr_a", `/f/${i}.md`, null, `2026-03-12T12:${String(i).padStart(2, "0")}:00Z`, false);
    const kept = pins.list("thr_a").map((pin) => pin.path);
    expect(kept).toHaveLength(MAX_PINS);
    expect(kept[0]).toBe("/f/2.md");
  });

  it("forgets a thread's pins", () => {
    const pins = setup();
    pins.add("thr_a", "/f/a.md", null, "2026-03-12T12:00:00Z", false);
    pins.add("thr_b", "/f/b.md", null, "2026-03-12T12:00:00Z", false);
    pins.forget(["thr_a"]);
    expect(pins.threads()).toEqual(["thr_b"]);
  });
});

describe("pin paths", () => {
  it("expands ~ and resolves a relative path from where the command ran", () => {
    expect(pinPath("~/drafts/a.md", "/work", "/home/octocat")).toBe("/home/octocat/drafts/a.md");
    expect(pinPath("tmp/../index.html", "/work")).toBe("/work/index.html");
    expect(pinPath("/abs//b.png", "/work")).toBe("/abs/b.png");
    expect(pinPath("https://example.com/a", "/work")).toBe("https://example.com/a");
  });

  it("names a link by its GitHub number, its Google file kind, its title, or its host and last segment", () => {
    expect(pinName("https://github.com/acme/widgets/pull/7")).toBe("widgets#7");
    expect(pinName("https://docs.google.com/spreadsheets/d/abc/edit")).toBe("Google Sheet");
    expect(pinName("https://docs.google.com/document/d/abc/edit", "Plan")).toBe("Plan");
    expect(pinName("https://example.com/reports/q3")).toBe("example.com/…/q3");
    expect(pinName("https://www.example.com/")).toBe("example.com");
    expect(pinKind("https://example.com/shot.png")).toBe("link");
  });

  it("names a pin by its file and picks its icon from the extension", () => {
    expect(pinName("/a/b/whats-new.png")).toBe("whats-new.png");
    expect(pinKind("/a/index.html")).toBe("code");
    expect(pinKind("/a/shot.PNG")).toBe("image");
    expect(pinKind("/a/draft.md")).toBe("file");
  });
});
