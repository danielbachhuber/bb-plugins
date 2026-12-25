import { describe, expect, it, vi } from "vitest";

import { cachedGather, gatherExtras, lastLineOf, openItems, type PluginCall } from "./extras";

const views = (states: Record<string, string>, ids: string[]) => ({
  views: [{ view: { sections: [{ items: ids.map((id) => ({ id })) }] }, items: Object.fromEntries(Object.entries(states).map(([id, state]) => [id, { state }])) }],
});

describe("gatherExtras", () => {
  it("reads goal stops and cards through callRpc", async () => {
    const call = vi.fn<PluginCall>(async (pluginId, method, input) => {
      if (method === "goal_progress")
        return {
          goals: [
            {
              threadId: "a",
              text: "Export the widget list to CSV",
              entries: [
                { label: "Export built", state: "done", count: null },
                { label: "Tests pass", state: "current", count: null },
                { label: "Findings addressed", state: "todo", count: { done: 2, total: 9 } },
              ],
              left: "~2 turns left",
              failed: false,
            },
            { threadId: "b", text: "Bump the storybook group", entries: [], left: null, failed: true },
            { threadId: "archived", text: "Elsewhere", entries: [{ label: "Done", state: "todo", count: null }], left: null, failed: false },
          ],
        };
      if (method === "waiting_threads") return { threadIds: ["a"] };
      if (method === "composer_views") return views({ x: "done" }, ["x", "y", "z"]);
      throw new Error(`${pluginId}.${method} ${JSON.stringify(input)}`);
    });
    const extras = await gatherExtras(call, { a: "Done." }, ["a", "b"]);
    expect(extras.goals).toEqual({
      a: {
        text: "Export the widget list to CSV",
        done: 1,
        total: 3,
        stops: [
          { label: "Export built", state: "done", count: null },
          { label: "Tests pass", state: "current", count: null },
          { label: "Findings addressed", state: "todo", count: { done: 2, total: 9 } },
        ],
        left: "~2 turns left",
      },
    });
    expect(extras.cards).toEqual({ a: 2 });
    expect(extras.failed).toEqual(["b"]);
    expect(extras.lastLines).toEqual({ a: "Done." });
  });

  it("falls back to sidebar_goals on an older Tokenomics", async () => {
    const call = vi.fn<PluginCall>(async (pluginId, method, input) => {
      if (method === "goal_progress") throw new Error("unknown method");
      if (method === "sidebar_goals")
        return {
          show: true,
          goals: [
            { threadId: "a", label: "1 of 3 · Tests pass", stages: 3, reached: 1, failed: false, outcome: null },
            { threadId: "b", label: "Met", stages: 2, reached: 2, failed: true, outcome: "met" },
          ],
        };
      if (method === "waiting_threads") return { threadIds: ["a"] };
      if (method === "composer_views") return views({ x: "done" }, ["x", "y", "z"]);
      throw new Error(`${pluginId}.${method} ${JSON.stringify(input)}`);
    });
    const extras = await gatherExtras(call, {}, ["a", "b"]);
    expect(extras.goals.a?.stops.map((stop) => stop.state)).toEqual(["done", "todo", "todo"]);
    expect(extras.goals.a?.text).toBe("1 of 3 · Tests pass");
    expect(extras.failed).toEqual(["b"]);
  });

  it("caps and caches lookups", async () => {
    const call = vi.fn<PluginCall>(async (_pluginId, method) => {
      if (method === "goal_progress") return { goals: [] };
      if (method === "waiting_threads") return { threadIds: ["a", "b", "archived"] };
      return views({}, ["x"]);
    });
    // Two calls for the whole list, plus one per thread on the page with an open card.
    await gatherExtras(call, {}, ["a", "b", "c"]);
    expect(call).toHaveBeenCalledTimes(4);

    let now = 0;
    const cache = cachedGather((ids) => gatherExtras(call, {}, ids), 5000, () => now);
    call.mockClear();
    await Promise.all([cache.get(["a", "b"]), cache.get(["b", "a"]), cache.get(["a", "b"])]);
    expect(call).toHaveBeenCalledTimes(4);
    now = 4000;
    await cache.get(["a", "b"]);
    expect(call).toHaveBeenCalledTimes(4);
    now = 6000;
    await cache.get(["a", "b"]);
    expect(call).toHaveBeenCalledTimes(8);
  });

  it("keeps going when another plugin is missing", async () => {
    const call = vi.fn<PluginCall>(async () => {
      throw new Error("plugin not installed");
    });
    expect(await gatherExtras(call, {}, ["a"])).toEqual({ goals: {}, cards: {}, lastLines: {}, failed: [] });
  });

  it("counts open items", () => {
    expect(openItems(views({ a: "done", b: "dismissed" }, ["a", "b", "c"]))).toBe(1);
  });
});

describe("lastLineOf", () => {
  it("takes the last non-empty line and cuts it", () => {
    expect(lastLineOf("First\n\nSecond line\n  ")).toBe("Second line");
    expect(lastLineOf(null)).toBeNull();
    expect(lastLineOf("x".repeat(300), 10)).toBe(`${"x".repeat(9)}…`);
  });
});
