import type { ItemKind, ItemThreads, Store } from "./store.js";

/**
 * One page's view of the thread links, for one kind of item.
 *
 * A thread counts as the page's when its link was recorded as
 * `spawned:<id>` (the page started it) or `adopted:<id>` (someone started it
 * from the composer and the page claimed it). The banner's own `prompt` links
 * are candidates for adoption, not yet any page's business.
 *
 * The ids are the retired sweeps' plugin ids, such as `pr-sweep`, so the links
 * those plugins recorded still count as the page's.
 */
export function spawnedSource(pageId: string): string {
  return `spawned:${pageId}`;
}

export function adoptedSource(pageId: string): string {
  return `adopted:${pageId}`;
}

function isOwn(source: string, pageId: string): boolean {
  return source === spawnedSource(pageId) || source === adoptedSource(pageId);
}

/** A page's threads for one item, newest first, each once. */
export function ownThreadIds(entry: ItemThreads, pageId: string): string[] {
  const seen = new Set<string>();
  const ids: string[] = [];
  // The store answers oldest first, in the order links were recorded.
  for (const thread of [...entry.threads].reverse()) {
    if (!isOwn(thread.source, pageId) || seen.has(thread.threadId)) continue;
    seen.add(thread.threadId);
    ids.push(thread.threadId);
  }
  return ids;
}

/** Threads whose first prompt names the item and that the page has not claimed. */
export function unclaimedPromptThreadIds(entry: ItemThreads, pageId: string): string[] {
  const own = new Set(ownThreadIds(entry, pageId));
  const ids: string[] = [];
  for (const thread of entry.threads) {
    if (thread.source !== "prompt" || own.has(thread.threadId) || ids.includes(thread.threadId)) {
      continue;
    }
    ids.push(thread.threadId);
  }
  return ids;
}

export interface PageLinks {
  /** Each item's entry, in the order asked. */
  entries(items: readonly { repo: string; number: number }[]): Promise<ItemThreads[]>;
  /** The page's threads per item, newest first, keyed `repo#number` as given. */
  threadMap(items: readonly { repo: string; number: number }[]): Promise<Map<string, string[]>>;
  /** The newest of the page's threads on the item, the one its row acts on. */
  threadFor(repo: string, number: number): Promise<string | null>;
  link(repo: string, number: number, threadId: string, how: "spawned" | "adopted"): Promise<void>;
  /** Drops the page's claim on a thread, leaving the banner's own links alone. */
  release(threadId: string): Promise<void>;
}

/**
 * Reads and writes the store directly. Each write tells the banners on the
 * thread to look again, so a thread a page starts shows its item at once.
 */
export function createPageLinks(
  store: Store,
  changed: (threadId: string) => void,
  pageId: string,
  kind: ItemKind,
  now: () => number = Date.now,
): PageLinks {
  async function entries(items: readonly { repo: string; number: number }[]) {
    if (items.length === 0) return [];
    return store.threadsForItems(items.map((item) => ({ repo: item.repo, kind, number: item.number })));
  }

  return {
    entries,
    async threadMap(items) {
      const found = await entries(items);
      const map = new Map<string, string[]>();
      items.forEach((item, index) => {
        const entry = found[index];
        map.set(`${item.repo}#${item.number}`, entry ? ownThreadIds(entry, pageId) : []);
      });
      return map;
    },
    async threadFor(repo, number) {
      const [entry] = await entries([{ repo, number }]);
      return entry ? (ownThreadIds(entry, pageId)[0] ?? null) : null;
    },
    async link(repo, number, threadId, how) {
      const source = how === "spawned" ? spawnedSource(pageId) : adoptedSource(pageId);
      store.link({ threadId, repo, kind, number, source, createdAt: now() });
      changed(threadId);
    },
    async release(threadId) {
      store.unlink(threadId, spawnedSource(pageId));
      store.unlink(threadId, adoptedSource(pageId));
      changed(threadId);
    },
  };
}
