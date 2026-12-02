import Database from "better-sqlite3";
import { describe, expect, it, vi } from "vitest";
import { createPageLinks, ownThreadIds, releaseWhenArchived, unclaimedPromptThreadIds } from "./page-links.js";
import { MIGRATIONS, createStore, type DatabaseLike } from "./store.js";

const entry = {
  repo: "acme/widgets",
  kind: "pull" as const,
  number: 42,
  threads: [
    { threadId: "thr_old", source: "spawned:pr-sweep" },
    { threadId: "thr_prompted", source: "prompt" },
    { threadId: "thr_old", source: "prompt" },
    { threadId: "thr_other", source: "spawned:review-sweep" },
    { threadId: "thr_new", source: "adopted:pr-sweep" },
  ],
};

describe("ownThreadIds", () => {
  it("lists this page's threads newest first, each once", () => {
    expect(ownThreadIds(entry, "pr-sweep")).toEqual(["thr_new", "thr_old"]);
  });
});

describe("unclaimedPromptThreadIds", () => {
  it("lists prompt-linked threads this page has not claimed", () => {
    expect(unclaimedPromptThreadIds(entry, "pr-sweep")).toEqual(["thr_prompted"]);
  });
});

function pageLinks(pageId = "pr-sweep") {
  const db = new Database(":memory:");
  for (const statement of MIGRATIONS) db.exec(statement);
  const store = createStore(db as unknown as DatabaseLike);
  const changed: string[] = [];
  let clock = 0;
  const links = createPageLinks(store, (id) => changed.push(id), pageId, "pull", () => ++clock);
  return { store, links, changed };
}

describe("createPageLinks", () => {
  it("keys the map by the row's own repository spelling", async () => {
    const { links } = pageLinks();
    await links.link("acme/widgets", 42, "thr_one", "spawned");
    await links.link("acme/widgets", 42, "thr_two", "adopted");
    const map = await links.threadMap([{ repo: "Acme/Widgets", number: 42 }]);
    expect(map.get("Acme/Widgets#42")).toEqual(["thr_two", "thr_one"]);
    expect(await links.threadFor("acme/widgets", 42)).toBe("thr_two");
  });

  it("releases only its own links, keeps the banner's, and tells the banner each time", async () => {
    const { store, links, changed } = pageLinks();
    store.link({ threadId: "thr_one", repo: "acme/widgets", kind: "pull", number: 42, source: "prompt", createdAt: 0 });
    await links.link("acme/widgets", 42, "thr_one", "spawned");
    await links.release("thr_one");
    expect(store.itemsForThread("thr_one").map((link) => link.source)).toEqual(["prompt"]);
    expect(changed).toEqual(["thr_one", "thr_one"]);
  });

  it("does not count another page's threads", async () => {
    const { store, links } = pageLinks();
    store.link({ threadId: "thr_x", repo: "acme/widgets", kind: "pull", number: 42, source: "spawned:review-sweep", createdAt: 0 });
    expect(await links.threadFor("acme/widgets", 42)).toBeNull();
    expect(await links.entries([])).toEqual([]);
  });
});

describe("release and threadIds", () => {
  it("counts what it removed, across kinds, and lists the page's threads", () => {
    const { store, links } = pageLinks("contributor-dashboard");
    links.link("acme/widgets", 1, "thr_a", "spawned");
    store.link({ threadId: "thr_b", repo: "acme/widgets", kind: "issue", number: 2, source: "spawned:contributor-dashboard", createdAt: 0 });
    store.link({ threadId: "thr_c", repo: "acme/widgets", kind: "pull", number: 3, source: "spawned:pr-sweep", createdAt: 0 });
    expect(links.threadIds().sort()).toEqual(["thr_a", "thr_b"]);
    expect(links.release("thr_b")).toBe(1);
    expect(links.release("thr_gone")).toBe(0);
    expect(links.threadIds()).toEqual(["thr_a"]);
  });
});

describe("releaseWhenArchived", () => {
  function host(liveIds: string[]) {
    const handlers = new Map<string, (event: { thread: { id: string } }) => void>();
    const bb = {
      events: { on: (name: string, handler: (event: { thread: { id: string } }) => void) => handlers.set(name, handler) },
      log: { info: vi.fn(), warn: vi.fn() },
      sdk: { threads: { list: vi.fn(async () => liveIds.map((id) => ({ id }))) } },
    };
    return { bb, handlers };
  }

  it("releases the page's threads bb no longer has, once at start", async () => {
    const { links } = pageLinks("milestone-sweep");
    links.link("acme/widgets", 1, "thr_live", "spawned");
    links.link("acme/widgets", 2, "thr_archived", "spawned");
    const { bb } = host(["thr_live"]);
    const released = vi.fn();
    releaseWhenArchived(bb as never, links, released);
    await vi.waitFor(() => expect(released).toHaveBeenCalledTimes(1));
    expect(links.threadIds()).toEqual(["thr_live"]);
  });

  it("releases a thread when it is archived, and says so only when it was the page's", async () => {
    const { links } = pageLinks("milestone-sweep");
    links.link("acme/widgets", 1, "thr_a", "spawned");
    const { bb, handlers } = host(["thr_a"]);
    const released = vi.fn();
    releaseWhenArchived(bb as never, links, released);
    await vi.waitFor(() => expect(bb.sdk.threads.list).toHaveBeenCalled());
    handlers.get("thread.archived")!({ thread: { id: "thr_other" } });
    expect(released).not.toHaveBeenCalled();
    handlers.get("thread.archived")!({ thread: { id: "thr_a" } });
    expect(released).toHaveBeenCalledTimes(1);
    expect(links.threadFor("acme/widgets", 1)).toBeNull();
  });
});
