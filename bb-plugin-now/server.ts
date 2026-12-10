// bb-plugin-now — what needs doing now, gathered from every configured source.
import type { BbPluginApi } from "@get-bb/plugin-sdk";

import { acceptProposal, fetchInviteStates, reply as replyToInvite } from "./calendar/api.js";
import { createGhRunner, fetchStates, mergePullRequest, postComment, type GhRunner } from "./github/gh.js";
import { emailThread, githubComment } from "./gmail/body.js";
import { createGwsRunner, runJson, type GwsRunner } from "./gmail/gws.js";
import { applySnoozes, canSnoozeTo, dueSnoozes, SNOOZE_LABEL, wakeAt } from "./gmail/snooze.js";
import { createSnoozeStore } from "./gmail/snooze-store.js";
import { DEFAULT_MAX_THREADS, DEFAULT_QUERY, gmailSource, rememberedAccount } from "./gmail/source.js";
import { nowCli } from "./now/cli.js";
import { PRIORITIES_CHANNEL, rpcContract, SYNC_CHANNEL } from "./now/contract.js";
import { mondayOf, parsePriorityThreadId } from "./now/priorities.js";
import { createPriorityStore } from "./now/priorities-store.js";
import { readable } from "./now/items.js";
import { keepFailedSources, loadSources, type Source } from "./now/sources.js";
import { createStore, MIGRATIONS } from "./now/store.js";
import { createTodoistApi } from "./todoist/api.js";
import { createCallLog, gwsService } from "./now/usage.js";
import { hasChanges, taskChanges } from "./todoist/edit.js";
import { normalizeTask, projectMap, projectTree } from "./todoist/normalize.js";
import { canPostponeTo, movedDate, postponeTarget } from "./todoist/postpone.js";
import { CONFIGURE_HINT, DEFAULT_FILTER, todoistSource } from "./todoist/source.js";
import type { Item } from "./now/types.js";

export { rpcContract } from "./now/contract.js";

export interface PluginDeps {
  fetch?: typeof fetch;
  /** Builds the gws runner for a command path. */
  gws?: (command: string) => GwsRunner;
  /** Builds the gh runner for a command path. */
  gh?: (command: string) => GhRunner;
  now?: () => Date;
  /** Waits between background syncs; resolves early when the signal aborts. */
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
}

/** A plain setTimeout would sleep through a reload's stop window. */
function sleepUntilAborted(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The plugin factory, with its I/O injected so it is testable without a network. */
export function createPlugin(deps: PluginDeps = {}) {
  const now = deps.now ?? (() => new Date());
  const makeRunner = deps.gws ?? createGwsRunner;
  const makeGh = deps.gh ?? createGhRunner;
  const sleep = deps.sleep ?? sleepUntilAborted;

  return async function plugin(bb: BbPluginApi) {
    const settings = bb.settings.define({
      todoistApiToken: {
        type: "string",
        label: "Todoist API token",
        description: "From Todoist's Settings → Integrations → Developer.",
        secret: true,
      },
      todoistFilter: {
        type: "string",
        label: "Todoist filter",
        description: 'A Todoist filter query, such as "today | overdue" or "#Work & p1".',
        experimental_multiline: true,
        default: DEFAULT_FILTER,
      },
      gmailEnabled: {
        type: "boolean",
        label: "Show Gmail",
        description: "Read Gmail through the gws CLI.",
        default: true,
      },
      gmailQuery: {
        type: "string",
        label: "Gmail search",
        description: 'A Gmail search, such as "in:inbox" or "in:inbox is:unread".',
        default: DEFAULT_QUERY,
      },
      gmailMaxThreads: {
        type: "number",
        label: "Gmail threads to show",
        description: "The most recent threads matching the search, up to 500.",
        default: DEFAULT_MAX_THREADS,
      },
      gwsPath: {
        type: "string",
        label: "Path to the gws CLI",
        default: "gws",
      },
      ghPath: {
        type: "string",
        label: "Path to the gh CLI",
        description: "Used for the state of pull requests and issues GitHub emails about, and for replying to them.",
        default: "gh",
      },
      threadProjectId: {
        type: "project",
        label: "Project for new threads",
        description: "Where Start thread's composer opens. You can pick another in the composer.",
      },
      syncIntervalMinutes: {
        type: "select",
        label: "Sync interval (minutes)",
        description: "How often the list syncs in the background. Opening the page also syncs a list older than a minute.",
        options: ["5", "15", "30", "60"],
        default: "15",
      },
    });

    const db = bb.storage.database();
    bb.storage.migrate(db, MIGRATIONS);
    const store = createStore(db as never);
    const priorities = createPriorityStore(db as never);
    const snoozes = createSnoozeStore(db as never);

    // Every call to Todoist, Gmail, Calendar, and GitHub, for the sync status.
    const callLog = createCallLog(() => now().getTime());
    const todoistFetch = callLog.countFetch(deps.fetch ?? fetch, "Todoist");

    // Read here only to decide the load-time status: with no source switched
    // on, the page has nothing to show. The handler re-reads, so a changed
    // setting takes effect on the next refresh.
    const initial = await settings.get();
    if (!initial.todoistApiToken && !initial.gmailEnabled) bb.status.needsConfiguration(CONFIGURE_HINT);

    /** One runner and remembered account per gws path, so the account is asked for once. */
    let gws: { path: string; run: GwsRunner; account: () => Promise<string | null> } | null = null;
    function gwsFor(path: string) {
      if (gws === null || gws.path !== path) {
        const run = callLog.countRunner(makeRunner(path), gwsService);
        gws = { path, run, account: rememberedAccount(run) };
      }
      return gws;
    }

    async function gh(): Promise<GhRunner> {
      const { ghPath } = await settings.get();
      return callLog.countRunner(makeGh(ghPath.trim() || "gh"), () => "GitHub");
    }

    async function sources(): Promise<Source[]> {
      const values = await settings.get();
      const list = [
        todoistSource({ token: values.todoistApiToken, filter: values.todoistFilter, fetch: todoistFetch }),
      ];
      if (values.gmailEnabled) {
        const { run, account } = gwsFor(values.gwsPath.trim() || "gws");
        const ghRun = await gh();
        list.push(
          gmailSource({
            run,
            account,
            query: values.gmailQuery,
            maxThreads: values.gmailMaxThreads,
            githubStates: (refs) => fetchStates(ghRun, refs),
            inviteStates: (eventIds) => fetchInviteStates(run, eventIds),
            onWarn: (message) => bb.log.warn(message),
          }),
        );
      }
      return list;
    }

    /** The sync running now, which every caller joins rather than starting a second. */
    let running: Promise<void> | null = null;

    /**
     * Rows taken off or put back on the page while a sync is reading its
     * sources. What the sync read can predate them, so they are applied again
     * over what it stores; otherwise a task completed mid-sync comes back.
     */
    type Change = { removed: string } | { restored: Item; position: number } | { updated: Item };
    let changesDuringSync: Change[] | null = null;

    function removeRow(id: string) {
      store.removeItem(id);
      changesDuringSync?.push({ removed: id });
    }

    function restoreRow(item: Item, position: number) {
      store.restoreItem(item, position);
      changesDuringSync?.push({ restored: item, position });
    }

    /** Replaces a row where it is, as a reply to an invitation does. */
    function updateRow(item: Item) {
      const position = store.positionOf(item.id);
      if (position === -1) return;
      store.restoreItem(item, position);
      changesDuringSync?.push({ updated: item });
    }

    function sync(): Promise<void> {
      running ??= (async () => {
        bb.realtime.publish(SYNC_CHANNEL, { syncing: true });
        const changes: Change[] = [];
        changesDuringSync = changes;
        const synced = callLog.startSync();
        try {
          await wakeSnoozes();
          const loaded = await loadSources(await sources(), now(), (source, message) => {
            bb.log.warn(`Could not load ${source.name}: ${message}`);
          });
          const snoozed = applySnoozes(loaded, snoozes.all(), now());
          if (snoozed.replied.length > 0) {
            snoozes.remove(snoozed.replied);
            bb.log.info(`A reply ended the snooze of ${snoozed.replied.length} thread(s)`);
            // The reply put them back in the inbox; the label only says they are away.
            await modifyThreads(snoozed.replied, { removeLabelIds: [await snoozeLabelId()] }).catch((error) => {
              bb.log.warn(`Could not take the snooze label off: ${messageOf(error)}`);
            });
          }
          snoozes.remove(snoozed.forget);
          store.replace(keepFailedSources(store.read(), snoozed.list));
          for (const change of changes) {
            if ("removed" in change) store.removeItem(change.removed);
            else if ("updated" in change) {
              const position = store.positionOf(change.updated.id);
              if (position !== -1) store.restoreItem(change.updated, position);
            } else if (store.positionOf(change.restored.id) === -1) store.restoreItem(change.restored, change.position);
          }
        } finally {
          synced();
          changesDuringSync = null;
          running = null;
          bb.realtime.publish(SYNC_CHANNEL, { syncing: false });
        }
      })();
      return running;
    }

    /** Milliseconds since the stored list synced, or null before the first sync. */
    function age(): number | null {
      const stored = store.read();
      return stored === null ? null : now().getTime() - Date.parse(stored.fetchedAt);
    }

    function announce() {
      bb.realtime.publish(SYNC_CHANNEL, { syncing: running !== null });
    }

    /**
     * Rows archived, completed, or marked read from the page, kept so Undo can put them back.
     * In memory only: an undo is for the moment after the click, and a
     * restart ends that moment.
     */
    type UndoAction = "archive" | "snooze" | "complete" | "read";
    const undoable = new Map<string, { item: Item; action: UndoAction; position: number }>();
    const UNDO_LIMIT = 50;
    function remember(item: Item, action: UndoAction) {
      undoable.delete(item.id);
      undoable.set(item.id, { item, action, position: store.positionOf(item.id) });
      if (undoable.size > UNDO_LIMIT) undoable.delete(undoable.keys().next().value!);
    }

    async function todoist() {
      const { todoistApiToken } = await settings.get();
      return todoistApiToken ? createTodoistApi({ token: todoistApiToken, fetch: todoistFetch }) : null;
    }

    async function gwsRun(): Promise<GwsRunner> {
      const { gwsPath } = await settings.get();
      return gwsFor(gwsPath.trim() || "gws").run;
    }

    async function modifyThreads(threadIds: readonly string[], labels: { addLabelIds?: string[]; removeLabelIds?: string[] }) {
      const run = await gwsRun();
      for (const threadId of threadIds) {
        await runJson(run, [
          "gmail", "users", "threads", "modify",
          "--params", JSON.stringify({ userId: "me", id: threadId }),
          "--json", JSON.stringify(labels),
        ]);
      }
    }

    /**
     * The id of the label a snoozed thread carries, found by name or made the
     * first time, then remembered until the server restarts. One or two calls.
     */
    let snoozeLabel: Promise<string> | null = null;
    function snoozeLabelId(): Promise<string> {
      snoozeLabel ??= (async () => {
        const run = await gwsRun();
        const listed = await runJson<{ labels?: Array<{ id?: unknown; name?: unknown }> }>(run, [
          "gmail", "users", "labels", "list", "--params", JSON.stringify({ userId: "me" }),
        ]);
        const found = listed.labels?.find((label) => label.name === SNOOZE_LABEL)?.id;
        if (typeof found === "string") return found;
        const made = await runJson<{ id?: unknown }>(run, [
          "gmail", "users", "labels", "create",
          "--params", JSON.stringify({ userId: "me" }),
          "--json", JSON.stringify({ name: SNOOZE_LABEL, labelListVisibility: "labelShow", messageListVisibility: "show" }),
        ]);
        if (typeof made.id !== "string") throw new Error(`Gmail did not return the "${SNOOZE_LABEL}" label's id.`);
        bb.log.info(`Made the Gmail label "${SNOOZE_LABEL}"`);
        return made.id;
      })();
      // A failure is not remembered, so the next snooze asks again.
      snoozeLabel.catch(() => {
        snoozeLabel = null;
      });
      return snoozeLabel;
    }

    /**
     * Puts each snoozed thread whose time has come back in the inbox, unread,
     * one call per thread. A thread that fails stays snoozed for the next
     * sync, unless Gmail says it is gone.
     */
    async function wakeSnoozes() {
      const due = dueSnoozes(snoozes.all(), now());
      if (due.length === 0) return;
      let label: string;
      try {
        label = await snoozeLabelId();
      } catch (error) {
        bb.log.warn(`Could not end snoozes: ${messageOf(error)}`);
        return;
      }
      for (const snooze of due) {
        try {
          await modifyThreads([snooze.threadId], { addLabelIds: ["INBOX", "UNREAD"], removeLabelIds: [label] });
          snoozes.woke(snooze.threadId, now());
          bb.log.info(`Ended the snooze of ${snooze.itemId}`);
        } catch (error) {
          const message = messageOf(error);
          if (/not found|404/i.test(message)) snoozes.remove([snooze.threadId]);
          bb.log.warn(`Could not end the snooze of ${snooze.itemId}: ${message}`);
        }
      }
    }

    const starting = new Map<string, Promise<{ threadId: string | null; existing: boolean; error: string | null }>>();

    function findItem(id: string) {
      return store.read()?.items.find((item) => item.id === id) ?? null;
    }

    /** A task read back on its own lacks its subtasks, which the next sync reads again; until then it keeps the row's. */
    function keepSubtasks(saved: Item, item: Item): Item {
      const subtasks = item.todoist?.subtasks;
      return subtasks === undefined || saved.todoist == null ? saved : { ...saved, todoist: { ...saved.todoist, subtasks } };
    }

    async function postponeItem(id: string, day: string) {
      const item = findItem(id);
      if (item?.source !== "todoist") return { postponed: false, error: "Only a Todoist task can be postponed." };
      const target = postponeTarget(item, now());
      if (target === null) {
        return {
          postponed: false,
          error: "Only a recurring task, or one whose date or deadline has come, can be postponed. Edit sets any other date.",
        };
      }
      if (!canPostponeTo(target.due, day, now())) return { postponed: false, error: "Pick a later day than its date, and not a past one." };
      const api = await todoist();
      if (api === null) return { postponed: false, error: "Todoist is not set up." };
      const taskId = id.slice("todoist:".length);
      try {
        const date = movedDate(target.due.date, day);
        if (target.kind === "occurrence") await api.postpone(taskId, { date, string: target.due.text });
        else if (target.kind === "due") await api.postpone(taskId, { date });
        else await api.update(taskId, { deadline_date: day });
        const [task, projects] = await Promise.all([api.task(taskId), api.projects()]);
        const saved = normalizeTask(task, projectMap(projects));
        if (saved !== null) updateRow(keepSubtasks(saved, item));
        bb.log.info(`Postponed ${id} to ${day}`);
        return { postponed: true, error: null };
      } catch (error) {
        bb.log.warn(`Could not postpone ${id}: ${messageOf(error)}`);
        return { postponed: false, error: messageOf(error) };
      } finally {
        announce();
        void sync().catch((error) => bb.log.error(`Sync failed: ${messageOf(error)}`));
      }
    }

    async function deleteItem(id: string) {
      const item = findItem(id);
      if (item?.source !== "todoist") return { deleted: false, error: "Only a Todoist task can be deleted." };
      const api = await todoist();
      if (api === null) return { deleted: false, error: "Todoist is not set up." };
      try {
        await api.delete(id.slice("todoist:".length));
      } catch (error) {
        bb.log.warn(`Could not delete ${id}: ${messageOf(error)}`);
        return { deleted: false, error: messageOf(error) };
      }
      bb.log.info(`Deleted ${id}`);
      removeRow(id);
      announce();
      return { deleted: true, error: null };
    }

    /**
     * The title for a thread started from a row, or from one of the week's
     * priorities. Null when neither is there any more.
     */
    function titleFor(id: string): string | null {
      const priority = parsePriorityThreadId(id);
      if (priority !== null) {
        const listed = priorities.read(priority.monday)?.items.some((each) => each.text === priority.text) === true;
        return listed ? priority.text : null;
      }
      return (findItem(id) ?? store.read()?.items.find((kept) => kept.id === id) ?? null)?.title ?? null;
    }

    bb.rpc.register(rpcContract, {
      items_list: async () => {
        const stored = store.read();
        const threads = Object.fromEntries(store.threads());
        const { threadProjectId } = await settings.get();
        const project = threadProjectId?.trim() || null;
        return { list: stored, threads, threadProjectId: project, syncing: running !== null, usage: callLog.snapshot() };
      },
      items_archive: async ({ id }) => {
        const item = findItem(id);
        if (item?.gmail == null) return { archived: false, error: "Only an email can be archived." };
        try {
          // Archiving marks the threads read too, as leaving them unread outside the inbox only hides them.
          await modifyThreads(item.gmail.threadIds, { removeLabelIds: ["INBOX", "UNREAD"] });
        } catch (error) {
          bb.log.warn(`Could not archive ${id}: ${messageOf(error)}`);
          return { archived: false, error: messageOf(error) };
        }
        remember(item, "archive");
        removeRow(id);
        announce();
        return { archived: true, error: null };
      },
      items_snooze: async ({ id, day }) => {
        const item = findItem(id);
        if (item?.gmail == null) return { snoozed: false, error: "Only an email can be snoozed." };
        if (!canSnoozeTo(day, now())) return { snoozed: false, error: "Pick a day after today." };
        try {
          const label = await snoozeLabelId();
          await modifyThreads(item.gmail.threadIds, { addLabelIds: [label], removeLabelIds: ["INBOX"] });
        } catch (error) {
          bb.log.warn(`Could not snooze ${id}: ${messageOf(error)}`);
          return { snoozed: false, error: messageOf(error) };
        }
        snoozes.add(item.gmail.threadIds, { itemId: id, until: wakeAt(day), snoozedAt: now().toISOString() });
        bb.log.info(`Snoozed ${id} until ${day}`);
        remember(item, "snooze");
        removeRow(id);
        announce();
        return { snoozed: true, error: null };
      },
      github_comment: async ({ id, messageId }) => {
        const github = findItem(id)?.github ?? null;
        const quoted = [github?.comment, ...(github?.unreadQuotes ?? [])].some((quote) => quote?.messageId === messageId);
        if (github === null || !quoted) return { comment: "", line: "", error: "That comment is not on this row." };
        try {
          const { gwsPath } = await settings.get();
          const raw = await runJson<unknown>(gwsFor(gwsPath.trim() || "gws").run, [
            "gmail", "users", "messages", "get",
            "--params", JSON.stringify({ userId: "me", id: messageId, format: "full" }),
          ]);
          const comment = githubComment(raw);
          return comment === null
            ? { comment: "", line: "", error: "GitHub's email has no comment in it to show." }
            : { ...comment, error: null };
        } catch (error) {
          bb.log.warn(`Could not read the comment on ${id}: ${messageOf(error)}`);
          return { comment: "", line: "", error: messageOf(error) };
        }
      },
      email_thread: async ({ id }) => {
        const item = findItem(id);
        const threadId = item?.gmail?.threadIds[0];
        if (item == null || threadId === undefined || !readable(item)) {
          return { thread: null, error: "Only an email can be read here." };
        }
        try {
          const { gwsPath } = await settings.get();
          const { run, account } = gwsFor(gwsPath.trim() || "gws");
          const [raw, address] = await Promise.all([
            runJson<unknown>(run, [
              "gmail", "users", "threads", "get",
              "--params", JSON.stringify({ userId: "me", id: threadId, format: "full" }),
            ]),
            account(),
          ]);
          const thread = emailThread(raw, address);
          return thread === null ? { thread: null, error: "Gmail returned no messages for this email." } : { thread, error: null };
        } catch (error) {
          bb.log.warn(`Could not read ${id}: ${messageOf(error)}`);
          return { thread: null, error: messageOf(error) };
        }
      },
      items_mark_read: async ({ id }) => {
        const item = findItem(id);
        if (item?.gmail == null) return { marked: false, error: "Only an email can be marked read." };
        try {
          await modifyThreads(item.gmail.threadIds, { removeLabelIds: ["UNREAD"] });
        } catch (error) {
          bb.log.warn(`Could not mark ${id} read: ${messageOf(error)}`);
          return { marked: false, error: messageOf(error) };
        }
        remember(item, "read");
        updateRow({
          ...item,
          gmail: { ...item.gmail, unread: false, unreadMessages: 0 },
          github: item.github === null ? null : { ...item.github, unreadQuotes: [] },
        });
        announce();
        return { marked: true, error: null };
      },
      items_complete: async ({ id }) => {
        const item = findItem(id);
        if (item?.source !== "todoist") {
          return { completed: false, undoable: false, error: "Only a Todoist task can be completed." };
        }
        const api = await todoist();
        if (api === null) return { completed: false, undoable: false, error: "Todoist is not set up." };
        try {
          await api.close(id.slice("todoist:".length));
        } catch (error) {
          bb.log.warn(`Could not complete ${id}: ${messageOf(error)}`);
          return { completed: false, undoable: false, error: messageOf(error) };
        }
        const recurring = item.due?.recurring === true;
        if (!recurring) remember(item, "complete");
        removeRow(id);
        announce();
        return { completed: true, undoable: !recurring, error: null };
      },
      todoist_projects: async () => {
        const api = await todoist();
        if (api === null) return { projects: [], error: "Todoist is not set up." };
        try {
          return { projects: projectTree(await api.projects()), error: null };
        } catch (error) {
          bb.log.warn(`Could not list Todoist projects: ${messageOf(error)}`);
          return { projects: [], error: messageOf(error) };
        }
      },
      items_edit: async ({ id, ...draft }) => {
        const item = findItem(id);
        if (item?.source !== "todoist") return { saved: false, error: "Only a Todoist task can be edited." };
        const api = await todoist();
        if (api === null) return { saved: false, error: "Todoist is not set up." };
        const changes = taskChanges(item, draft);
        if (!hasChanges(changes)) return { saved: true, error: null };
        const taskId = id.slice("todoist:".length);
        try {
          if (changes.update !== null) await api.update(taskId, changes.update);
          if (changes.move !== null) await api.move(taskId, changes.move);
          const [task, projects] = await Promise.all([api.task(taskId), api.projects()]);
          const saved = normalizeTask(task, projectMap(projects));
          if (saved !== null) updateRow(keepSubtasks(saved, item));
          bb.log.info(`Edited ${id}`);
          return { saved: true, error: null };
        } catch (error) {
          bb.log.warn(`Could not edit ${id}: ${messageOf(error)}`);
          return { saved: false, error: messageOf(error) };
        } finally {
          announce();
          // The new date or project decides whether the filter still matches, and which section it is in.
          void sync().catch((error) => bb.log.error(`Sync failed: ${messageOf(error)}`));
        }
      },
      items_postpone: ({ id, day }) => postponeItem(id, day),
      items_delete: ({ id }) => deleteItem(id),
      items_undo: async ({ id }) => {
        const entry = undoable.get(id);
        if (entry === undefined) return { restored: false, error: "That is too long ago to undo here." };
        try {
          if (entry.action === "read") {
            await modifyThreads(entry.item.gmail?.threadIds ?? [], { addLabelIds: ["UNREAD"] });
          } else if (entry.action === "snooze") {
            const threadIds = entry.item.gmail?.threadIds ?? [];
            await modifyThreads(threadIds, { addLabelIds: ["INBOX"], removeLabelIds: [await snoozeLabelId()] });
            snoozes.remove(threadIds);
          } else if (entry.action === "archive") {
            // Unread comes back only for a row that was unread when archived.
            const unread = entry.item.gmail?.unread === true;
            await modifyThreads(entry.item.gmail?.threadIds ?? [], { addLabelIds: unread ? ["INBOX", "UNREAD"] : ["INBOX"] });
          } else {
            const api = await todoist();
            if (api === null) return { restored: false, error: "Todoist is not set up." };
            await api.reopen(id.slice("todoist:".length));
          }
        } catch (error) {
          bb.log.warn(`Could not undo ${entry.action} of ${id}: ${messageOf(error)}`);
          return { restored: false, error: messageOf(error) };
        }
        undoable.delete(id);
        if (entry.action === "read") updateRow(entry.item);
        else restoreRow(entry.item, entry.position);
        announce();
        return { restored: true, error: null };
      },
      items_start_thread: async ({ id, request }) => {
        const existing = store.threads().get(id);
        if (existing !== undefined) return { threadId: existing, existing: true, error: null };

        // One thread per row, even when two submits race before the first
        // spawn returns and the link above is still empty.
        const inFlight = starting.get(id);
        if (inFlight !== undefined) return inFlight;

        const attempt = (async () => {
          const title = titleFor(id);
          if (title === null) return { threadId: null, existing: false, error: "That row is no longer on the page." };
          try {
            // Everything the composer resolved goes through unchanged; the
            // title is the one thing it has no field for.
            const thread = await bb.sdk.threads.spawn({
              ...request,
              title,
            } as Parameters<typeof bb.sdk.threads.spawn>[0]);
            store.linkThread(id, thread.id, now());
            announce();
            bb.log.info(`Started ${thread.id} for ${id}`);
            return { threadId: thread.id, existing: false, error: null };
          } catch (error) {
            bb.log.warn(`Could not start a thread for ${id}: ${messageOf(error)}`);
            return { threadId: null, existing: false, error: messageOf(error) };
          }
        })();
        starting.set(id, attempt);
        try {
          return await attempt;
        } finally {
          starting.delete(id);
        }
      },
      items_rsvp: async ({ id, response }) => {
        const item = findItem(id);
        const eventId = item?.invite?.eventId;
        if (item == null || !eventId) return { response: null, error: "Only a calendar invitation can be replied to." };
        try {
          const { gwsPath } = await settings.get();
          const state = await replyToInvite(gwsFor(gwsPath.trim() || "gws").run, eventId, response);
          updateRow({ ...item, invite: { ...item.invite!, response: state.response, cancelled: state.cancelled } });
          announce();
          bb.log.info(`Replied ${response} to ${id}`);
          return { response: state.response, error: null };
        } catch (error) {
          bb.log.warn(`Could not reply to ${id}: ${messageOf(error)}`);
          return { response: null, error: messageOf(error) };
        }
      },
      items_accept_proposal: async ({ id }) => {
        const item = findItem(id);
        const proposal = item?.proposal;
        if (item == null || proposal == null || !proposal.eventId) return { moved: false, error: "Only a proposed new time can be accepted." };
        if (proposal.cancelled) return { moved: false, error: "This event was canceled." };
        try {
          const { gwsPath } = await settings.get();
          const state = await acceptProposal(gwsFor(gwsPath.trim() || "gws").run, proposal.eventId, proposal.proposed);
          updateRow({ ...item, proposal: { ...proposal, current: state.time, cancelled: state.cancelled } });
          announce();
          bb.log.info(`Moved the event of ${id} to its proposed time`);
          return { moved: true, error: null };
        } catch (error) {
          bb.log.warn(`Could not accept the proposal of ${id}: ${messageOf(error)}`);
          return { moved: false, error: messageOf(error) };
        }
      },
      items_merge: async ({ id, method }) => {
        const item = findItem(id);
        const github = item?.github;
        if (item == null || github == null || github.kind !== "pull") return { merged: false, error: "Only a pull request can be merged." };
        const ref = { repo: github.repo, number: github.number, kind: github.kind };
        try {
          const run = await gh();
          await mergePullRequest(run, ref, method);
          bb.log.info(`Merged ${github.repo}#${github.number} (${method})`);
          // Read it back rather than assume: a merge queue takes it without merging yet.
          const state = (await fetchStates(run, [ref]).catch(() => null))?.get(`${ref.repo}#${ref.number}`);
          const next = state ?? { state: "merged" as const, review: null };
          updateRow({
            ...item,
            github: {
              ...github,
              state: next.state,
              review: next.review,
              checks: next.checks ?? null,
              mergeMethods: next.mergeMethods ?? [],
            },
          });
          announce();
          return { merged: next.state === "merged", error: null };
        } catch (error) {
          bb.log.warn(`Could not merge ${github.repo}#${github.number}: ${messageOf(error)}`);
          return { merged: false, error: messageOf(error) };
        }
      },
      items_reply: async ({ id, body }) => {
        const item = findItem(id);
        if (item?.github == null) return { url: null, error: "Only a GitHub row can be replied to." };
        try {
          const url = await postComment(await gh(), item.github, body);
          bb.log.info(`Commented on ${item.github.repo}#${item.github.number}`);
          return { url: url === "" ? null : url, error: null };
        } catch (error) {
          bb.log.warn(`Could not comment on ${item.github.repo}#${item.github.number}: ${messageOf(error)}`);
          return { url: null, error: messageOf(error) };
        }
      },
      items_sync: async (input) => {
        const current = age();
        if (input?.ifOlderThanMs !== undefined && current !== null && current < input.ifOlderThanMs) {
          return { synced: false, error: null };
        }
        try {
          await sync();
          return { synced: true, error: null };
        } catch (error) {
          bb.log.error(`Sync failed: ${messageOf(error)}`);
          return { synced: false, error: messageOf(error) };
        }
      },
      priorities_get: async (input) => priorities.read(input?.monday ?? mondayOf(new Date())),
      priorities_set: async (week) => {
        priorities.write(week, new Date());
        bb.realtime.publish(PRIORITIES_CHANNEL, { monday: week.monday });
        return priorities.read(week.monday)!;
      },
      priority_done: async ({ monday, text, done }) => {
        if (!priorities.setDone(monday, text, done, new Date())) {
          return { updated: false, error: "That priority is no longer in this week's list." };
        }
        bb.realtime.publish(PRIORITIES_CHANNEL, { monday });
        return { updated: true, error: null };
      },
    });

    bb.cli.register(
      nowCli({
        now,
        tasks: () => (store.read()?.items ?? []).filter((item) => item.source === "todoist"),
        fetchTask: async (taskId) => {
          const api = await todoist();
          if (api === null) throw new Error("Todoist is not set up.");
          return api.task(taskId);
        },
        addTask: async (content, due) => {
          const api = await todoist();
          if (api === null) throw new Error("Todoist is not set up.");
          const task = (await api.create(due === undefined ? { content } : { content, due_string: due })) as { id?: unknown };
          if (typeof task.id !== "string") throw new Error("Todoist did not return the new task's id.");
          bb.log.info(`Added todoist:${task.id} from the CLI`);
          await sync();
          return `todoist:${task.id}`;
        },
        postpone: postponeItem,
        remove: deleteItem,
      }),
    );

    // A row whose thread has been archived or deleted offers to start a new
    // one rather than opening a thread that is gone.
    for (const event of ["thread.archived", "thread.deleted"] as const) {
      bb.events.on(event, async ({ thread }) => {
        if (store.releaseThread(thread.id) > 0) announce();
      });
    }

    bb.background.service("sync", {
      async start(signal) {
        while (!signal.aborted) {
          try {
            await sync();
          } catch (error) {
            bb.log.error(`Sync failed: ${messageOf(error)}`);
          }
          if (signal.aborted) return;
          const { syncIntervalMinutes } = await settings.get();
          await sleep(Number(syncIntervalMinutes) * 60_000, signal);
        }
      },
    });
  };
}

export default createPlugin();
