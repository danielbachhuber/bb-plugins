// Thread Commander's RPC contract. app.tsx imports only its type, because
// this file imports the SDK's root entry, which the app bundle can't load.
import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";

const goalSchema = z.object({ done: z.number(), total: z.number(), label: z.string() });

export const rpcContract = defineRpcContract({
  /** Goals, open card counts, failures, and last lines for every thread that has them. */
  extras: {
    /** The threads on the page; lookups skip everything else. */
    input: z.object({ threadIds: z.array(z.string()).max(2000) }),
    output: z.object({
      goals: z.record(z.string(), goalSchema),
      cards: z.record(z.string(), z.number()),
      lastLines: z.record(z.string(), z.string()),
      failed: z.array(z.string()),
    }),
  },
});
