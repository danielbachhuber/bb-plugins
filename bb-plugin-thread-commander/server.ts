// bb-plugin-thread-commander server: keeps each thread's last line, and
// gathers goals and open cards from Tokenomics and Impromptu UI in one
// batched, cached lookup. All bb and plugin I/O lives here; commander/ is pure.
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";

import { CHANGED } from "./commander/channel";
import { cachedGather, gatherExtras, lastLineOf } from "./commander/extras";
import { rpcContract } from "./contract";

const LINE_PREFIX = "line:";

export default async function plugin(bb: BbPluginApi) {
  // One row per thread, holding its last line. Deleted with the thread.
  const lastLines: Record<string, string> = {};
  for (const key of await bb.storage.kv.list(LINE_PREFIX)) {
    const text = await bb.storage.kv.get<string>(key);
    if (typeof text === "string") lastLines[key.slice(LINE_PREFIX.length)] = text;
  }

  let calls = 0;
  const extras = cachedGather(
    (threadIds) =>
      gatherExtras(async (pluginId, method, input) => {
        calls += 1;
        return bb.sdk.plugins.callRpc({ pluginId, method, input: input as never, outputSchema: z.unknown() });
      }, { ...lastLines }, threadIds),
    5_000,
  );

  let timer: ReturnType<typeof setTimeout> | null = null;
  function changed() {
    extras.invalidate();
    if (timer) return;
    timer = setTimeout(() => {
      timer = null;
      bb.realtime.publish(CHANGED, {});
    }, 500);
  }

  async function remember(threadId: string, text: string | null) {
    const line = lastLineOf(text);
    if (line === null) return;
    lastLines[threadId] = line;
    await bb.storage.kv.set(LINE_PREFIX + threadId, line);
  }

  bb.events.on("thread.idle", async ({ thread, lastAssistantText }) => {
    await remember(thread.id, lastAssistantText);
    changed();
  });
  bb.events.on("thread.failed", async ({ thread, error }) => {
    await remember(thread.id, error);
    changed();
  });
  bb.events.on("thread.active", () => changed());
  bb.events.on("thread.created", () => changed());
  bb.events.on("thread.deleted", async ({ thread }) => {
    delete lastLines[thread.id];
    await bb.storage.kv.delete(LINE_PREFIX + thread.id);
    changed();
  });

  bb.rpc.register(rpcContract, {
    extras: async ({ threadIds }) => {
      const before = calls;
      const result = await extras.get(threadIds);
      if (calls > before) bb.log.info(`extras: ${calls - before} plugin calls`);
      return result;
    },
  });

  bb.onDispose(() => {
    if (timer) clearTimeout(timer);
  });
}
