import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";

import { mondaySchema, priorityInputSchema, priorityWeekSchema } from "./priorities.js";
import { itemSchema, todoistProjectSchema } from "./types.js";

/** How one source's fetch went. Its items, if any, are in the merged list. */
export const sourceStatusSchema = z.discriminatedUnion("state", [
  z.object({
    id: z.string(),
    name: z.string(),
    state: z.literal("unconfigured"),
    /** What to run or set to configure it. */
    hint: z.string(),
  }),
  z.object({
    id: z.string(),
    name: z.string(),
    state: z.literal("ok"),
    /** What the source was asked for, such as a Todoist filter. */
    query: z.string().nullable(),
    count: z.number().int(),
  }),
  z.object({
    id: z.string(),
    name: z.string(),
    state: z.literal("error"),
    query: z.string().nullable(),
    message: z.string(),
    /** How many of its items from the last good sync are still in the list. */
    kept: z.number().int(),
  }),
]);
export type SourceStatus = z.infer<typeof sourceStatusSchema>;

export const nowListSchema = z.object({
  items: z.array(itemSchema),
  sources: z.array(sourceStatusSchema),
  /** When this sync finished. ISO 8601. */
  fetchedAt: z.string(),
});
export type NowList = z.infer<typeof nowListSchema>;

/** The stored list, and whether a sync is running now. */
export const listingSchema = z.object({
  /** Null until the first sync finishes. */
  list: nowListSchema.nullable(),
  /** Item id to the thread started from it. */
  threads: z.record(z.string(), z.string()),
  /** The project a new thread starts in unless the composer picks another. */
  threadProjectId: z.string().nullable(),
  syncing: z.boolean(),
  /** The past hour's calls to each service, by sync and outside syncs, and GitHub's budget. */
  usage: z
    .object({
      syncs: z.array(
        z.object({
          at: z.number(),
          points: z.number().nullable(),
          calls: z.number(),
          ms: z.number(),
          services: z.record(z.string(), z.number()).optional(),
        }),
      ),
      budget: z.object({ used: z.number(), limit: z.number(), resetAt: z.number() }).nullable(),
      otherCalls: z.record(z.string(), z.number()).optional(),
    })
    .optional(),
});
export type Listing = z.infer<typeof listingSchema>;

/** One message of an email thread, as the Email tab shows it. */
export const emailMessageSchema = z.object({
  id: z.string(),
  /** The sender's name, their address when the header has no name, or "Me". */
  from: z.string(),
  address: z.string().nullable(),
  /** ISO 8601. */
  date: z.string().nullable(),
  /** Gmail's one-line preview, for a message shown collapsed. */
  snippet: z.string(),
  /** The message's HTML part, as the sender wrote it. */
  html: z.string().nullable(),
  text: z.string().nullable(),
});
export type EmailMessage = z.infer<typeof emailMessageSchema>;

export const emailThreadSchema = z.object({
  threadId: z.string(),
  subject: z.string(),
  /** The thread in Gmail's web app. */
  url: z.string(),
  messages: z.array(emailMessageSchema),
});
export type EmailThread = z.infer<typeof emailThreadSchema>;

/**
 * What bb's new-thread composer hands back, checked only as far as the plugin
 * relies on it: a project and some input. Everything else passes to
 * `threads.spawn` unchanged, where bb validates it.
 */
const newThreadRequestSchema = z.looseObject({
  projectId: z.string().min(1),
  input: z.array(z.looseObject({ type: z.string() })).min(1),
});

export const rpcContract = defineRpcContract({
  /** The stored list. Reads the database only; never calls a source. */
  items_list: {
    input: z.null(),
    output: listingSchema,
  },
  /**
   * Sync now, or join the sync already running. `ifOlderThanMs` skips the sync
   * when the stored list is newer than that, which is how the page refreshes
   * on open without syncing twice when it is opened twice.
   */
  items_sync: {
    input: z.object({ ifOlderThanMs: z.number().int().nonnegative().optional() }).nullable(),
    output: z.object({ synced: z.boolean(), error: z.string().nullable() }),
  },
  /** Take a Gmail row's threads out of the inbox, and the row off the page. */
  items_archive: {
    input: z.object({ id: z.string() }),
    output: z.object({ archived: z.boolean(), error: z.string().nullable() }),
  },
  /** Complete a Todoist row's task, and take the row off the page. */
  items_complete: {
    input: z.object({ id: z.string() }),
    output: z.object({
      completed: z.boolean(),
      /**
       * False for a recurring task: completing moves it to its next date, and
       * reopening does not move it back, so there is nothing to undo to.
       */
      undoable: z.boolean(),
      error: z.string().nullable(),
    }),
  },
  /** Your open Todoist projects, for the edit strip's project picker. Asks Todoist each time. */
  todoist_projects: {
    input: z.null(),
    output: z.object({ projects: z.array(todoistProjectSchema), error: z.string().nullable() }),
  },
  /**
   * Save a Todoist row's edit strip: the name, the description, the date in
   * words, the priority, and the project, sent together. The row takes what Todoist saved, and a sync
   * follows, since the new date or project can move it or take it off the page.
   */
  items_edit: {
    input: z.object({
      id: z.string(),
      /** Todoist caps a task's name at 500 characters. */
      content: z.string().max(500),
      /** Todoist caps a task's description at 16,383 characters. */
      description: z.string().max(16383),
      due: z.string().max(200),
      /** Already a day: Todoist does not read a deadline's words, so the page does. */
      deadline: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
      priority: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]),
      projectId: z.string().nullable(),
    }),
    output: z.object({ saved: z.boolean(), error: z.string().nullable() }),
  },
  /**
   * Move a recurring Todoist task's current occurrence to a later day, keeping
   * its rule and its time of day. A sync follows, as after an edit.
   */
  items_postpone: {
    input: z.object({ id: z.string(), day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }),
    output: z.object({ postponed: z.boolean(), error: z.string().nullable() }),
  },
  /**
   * Take a Gmail row's threads out of the inbox until 8:00 on a later day,
   * under the "Snoozed in Now" label, and the row off the page. The first sync
   * after that time puts them back in the inbox, unread; a reply brings them
   * back sooner. Undo puts them back now.
   */
  items_snooze: {
    input: z.object({ id: z.string(), day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }),
    output: z.object({ snoozed: z.boolean(), error: z.string().nullable() }),
  },
  /** Delete a Todoist row's task for good, and take the row off the page. There is no undo. */
  items_delete: {
    input: z.object({ id: z.string() }),
    output: z.object({ deleted: z.boolean(), error: z.string().nullable() }),
  },
  /**
   * A Gmail row's email in full, every message with its body, for the Email
   * tab. Asks Gmail each time; nothing is stored.
   */
  /**
   * The whole of a GitHub comment a row quotes, read from its email's body
   * because the snippet the row was built from stops at about 200 characters.
   * `comment` is what was written, as Markdown; `line` is the same with what
   * happened in front of it ("approved: …"), as an unread message's line has.
   */
  github_comment: {
    input: z.object({ id: z.string(), messageId: z.string() }),
    output: z.object({ comment: z.string(), line: z.string(), error: z.string().nullable() }),
  },
  email_thread: {
    input: z.object({ id: z.string() }),
    output: z.object({ thread: emailThreadSchema.nullable(), error: z.string().nullable() }),
  },
  /** Mark a Gmail row's threads read, leaving them in the inbox and the row on the page. */
  items_mark_read: {
    input: z.object({ id: z.string() }),
    output: z.object({ marked: z.boolean(), error: z.string().nullable() }),
  },
  /**
   * Reverse a recent archive, snooze, completion, or mark read: the threads go
   * back in the inbox or back to unread, or the task reopens, and the row returns as it
   * was. Only for what this server did since it last started.
   */
  items_undo: {
    input: z.object({ id: z.string() }),
    output: z.object({ restored: z.boolean(), error: z.string().nullable() }),
  },
  /**
   * Start a thread about a row, or about one of the week's priorities (an id
   * from `priorityThreadId`), from what bb's composer resolved, or return the
   * one already started from it.
   */
  items_start_thread: {
    input: z.object({ id: z.string(), request: newThreadRequestSchema }),
    output: z.object({ threadId: z.string().nullable(), existing: z.boolean(), error: z.string().nullable() }),
  },
  /**
   * Reply to a calendar invitation's event as you: yes, no, or maybe. The row
   * keeps its place and shows the reply.
   */
  items_rsvp: {
    input: z.object({ id: z.string(), response: z.enum(["accepted", "declined", "tentative"]) }),
    output: z.object({
      response: z.enum(["accepted", "declined", "tentative", "needsAction"]).nullable(),
      error: z.string().nullable(),
    }),
  },
  /**
   * Move a proposal row's event to the time its guest proposed, emailing every
   * guest. The row keeps its place and shows the event at its new time.
   */
  items_accept_proposal: {
    input: z.object({ id: z.string() }),
    output: z.object({ moved: z.boolean(), error: z.string().nullable() }),
  },
  /** Merge a GitHub row's pull request, as you. */
  items_merge: {
    input: z.object({ id: z.string(), method: z.enum(["merge", "squash", "rebase"]) }),
    output: z.object({ merged: z.boolean(), error: z.string().nullable() }),
  },
  /**
   * The week's priorities, or null when none have been written. `monday`
   * defaults to this week's. Reads the database only.
   */
  priorities_get: {
    input: z.object({ monday: mondaySchema.optional() }).nullable(),
    output: priorityWeekSchema.nullable(),
  },
  /**
   * Replace a week's priorities. Called by another plugin, such as Weekly
   * Review after it reads the journal. A priority whose text is unchanged
   * keeps its checked state; a reworded one starts unchecked. Returns the
   * week as stored, so the writer learns which are checked in the same call.
   */
  priorities_set: {
    input: z.object({
      monday: mondaySchema,
      source: z.string().min(1).max(100),
      heading: z.string().max(500).nullable(),
      hoursAt: z.string().nullable(),
      items: z.array(priorityInputSchema).max(30),
    }),
    output: priorityWeekSchema,
  },
  /** Check a priority off, or uncheck it. */
  priority_done: {
    input: z.object({ monday: mondaySchema, text: z.string().min(1).max(2000), done: z.boolean() }),
    output: z.object({ updated: z.boolean(), error: z.string().nullable() }),
  },
  /** Comment on a GitHub row's pull request or issue, as you. */
  items_reply: {
    input: z.object({ id: z.string(), body: z.string().trim().min(1).max(65_000) }),
    output: z.object({ url: z.string().nullable(), error: z.string().nullable() }),
  },
});

/** Published after the priorities change; the page re-reads them. */
export const PRIORITIES_CHANNEL = "now-priorities";

/** Published after a sync starts or finishes; the page re-reads the listing. */
export const SYNC_CHANNEL = "now-synced";
