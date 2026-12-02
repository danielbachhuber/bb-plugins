import type { ThreadLinksBridge } from "../links.js";
import type { Store } from "./store.js";

/**
 * The links bridge for a sweep that runs inside gh-context, reading and
 * writing the store directly instead of over RPC. It is always available, and
 * each write tells the banners on the thread to look again, as the RPC
 * methods do.
 */
export function createLocalThreadLinks(
  store: Store,
  changed: (threadId: string) => void,
  now: () => number = Date.now,
): ThreadLinksBridge {
  return {
    async available() {
      return true;
    },
    async linkThread({ threadId, repo, kind, number, source }) {
      store.link({ threadId, repo, kind, number, source, createdAt: now() });
      changed(threadId);
    },
    async unlinkThread({ threadId, source }) {
      store.unlink(threadId, source);
      changed(threadId);
    },
    async threadsForItems(items) {
      return store.threadsForItems(items);
    },
    async itemsForThread(threadId) {
      return store
        .itemsForThread(threadId)
        .map(({ repo, kind, number, source }) => ({ repo, kind, number, source }));
    },
  };
}
