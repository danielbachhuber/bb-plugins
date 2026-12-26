// bb-plugin-impromptu-ui — lets a skill show its results as a list above the
// thread's composer, instead of as a list in chat.
//
// The skill writes a view file and runs `bb impromptu-ui publish --file`. The
// view belongs to the thread that published it and appears above that
// thread's composer; each item opens in the side panel. Each button sends a
// message back to that thread, opens a new thread, runs a shell command the
// user has confirmed, or opens a link.
import { execFile } from "node:child_process";
import { readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, resolve } from "node:path";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { expandPatchFiles } from "./view/changes.js";
import { composerView, planClear } from "./view/clear.js";
import { DAY_MS, expiredViews, isNotFound, type ThreadState } from "./view/cleanup.js";
import { fillTally, openBeforeClosing } from "./view/closing.js";
import { rpcContract } from "./view/contract.js";
import { viewJsonSchema } from "./view/describe.js";
import { INLINE_REPLY_LABEL, inlineReplyMessage } from "./view/inline.js";
import { runCommand } from "./view/run-command.js";
import { THREAD_INSTRUCTIONS } from "./view/instructions.js";
import { PIN_MIGRATIONS, createPinStore, isPinUrl, pinPath } from "./view/pins.js";
import { fetchArgsFor, threadEnvironment } from "./view/thread-environment.js";
import { itemThreadPrompt } from "./view/thread-prompt.js";
import { MAX_IMAGE_BYTES, feedbackMessage, hasFeedback, imageMime, type Feedback } from "./view/review.js";
import { fillDraft, fillNote, isQuiet, itemThreads, messageTargets, parseView, readView, usesDraft, usesNote, type Action, type View } from "./view/schema.js";
import { LATER_MIGRATIONS, MIGRATIONS, changedButClosed, normalizeTitle, completedUnanswered, createStore, describeItems, openItemCount, openItems, revisedAfterNote, stateAfterAction, viewFor, type ActionResult, type StoredImage, type StoredView } from "./view/store.js";

export { rpcContract };

/** Published with `{ threadId, viewId, title }` whenever a view is published. */
const PUBLISHED = "impromptu-ui-published";
/** Published with `{ threadId, viewId }` whenever an item changes. */
const CHANGED = "impromptu-ui-changed";

const KEY = /^[A-Za-z0-9._-]{1,60}$/;

export default async function plugin(bb: BbPluginApi) {
  const settings = bb.settings.define({
    providerId: {
      type: "string",
      label: "Provider for threads a view opens",
      // A view's task usually names a skill, and skills belong to one provider.
      default: "claude-code",
    },
    threadInstructions: {
      type: "boolean",
      label: "Tell every thread when to publish a view",
      description: "Adds a short section to each thread's instructions on when to show results above the composer.",
      default: true,
    },
    autoClearMinutes: {
      type: "number",
      label: "Minutes before answered cards leave the composer",
      description:
        "A card you answered or dismissed leaves the cards above the composer this many minutes later, and a view goes once all of its cards have. The view's side panel keeps them. 0 keeps them on screen.",
      default: 10,
    },
    keepArchivedDays: {
      type: "number",
      label: "Days to keep views after their threads are archived",
      description:
        "A view and its images are deleted once every thread it shows in was deleted or archived this many days ago. 0 keeps them forever.",
      default: 30,
    },
  });

  // The instructions hook must answer synchronously, so keep the setting in hand.
  let threadInstructions = (await settings.get()).threadInstructions;
  settings.onChange((next) => {
    threadInstructions = next.threadInstructions;
  });
  bb.agents.contributeInstructions(() => (threadInstructions ? THREAD_INSTRUCTIONS : null));

  const db = bb.storage.database();
  // bb records migrations by position, so a new view migration goes in LATER_MIGRATIONS, after the pins'.
  bb.storage.migrate(db, [...MIGRATIONS, ...PIN_MIGRATIONS, ...LATER_MIGRATIONS]);
  const store = createStore(db as never);
  const pins = createPinStore(db as never);
  const now = () => new Date().toISOString();

  // Once a day, and once at start: one threads.get for each thread that
  // published a view or that a view's items name, then the deletes.
  async function cleanUp(): Promise<void> {
    const days = (await settings.get()).keepArchivedDays;
    if (!(days > 0)) return;
    const views = store.viewThreads();
    const pinThreads = pins.threads();
    const states = new Map<string, ThreadState>();
    for (const threadId of new Set([...views.flatMap((view) => view.threads), ...pinThreads])) {
      try {
        states.set(threadId, { archivedAt: (await bb.sdk.threads.get({ threadId })).archivedAt });
      } catch (error) {
        states.set(threadId, isNotFound(error) ? "gone" : "unknown");
      }
    }
    // A thread's pins go when its views would: deleted, or archived this long.
    const pinsExpired = expiredViews(pinThreads.map((threadId, id) => ({ id, threads: [threadId] })), states, Date.now(), days * DAY_MS);
    if (pinsExpired.length > 0) {
      pins.forget(pinsExpired.map((id) => pinThreads[id]!));
      bb.log.info(`deleted the pins of ${pinsExpired.length} threads`);
    }
    const expired = expiredViews(views, states, Date.now(), days * DAY_MS);
    if (expired.length === 0) return;
    store.remove(expired);
    const freed = store.reclaim();
    bb.log.info(`deleted ${expired.length} views${freed > 0 ? `, gave back ${Math.round(freed / 1048576)} MB` : ""}`);
  }
  bb.background.service("cleanup", {
    async start(signal) {
      while (!signal.aborted) {
        try {
          await cleanUp();
        } catch (error) {
          bb.log.warn(`cleanup failed: ${String(error)}`);
        }
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, DAY_MS);
          signal.addEventListener("abort", () => {
            clearTimeout(timer);
            resolve();
          });
        });
      }
    },
  });

  // A view the user archived mid-turn with a question still open comes back
  // when that turn ends, so the agent's closing message never points at
  // something hidden. One archived while the thread was idle stays hidden:
  // the user had read the turn and put it away. One the agent hid stays
  // hidden too. Held in memory, so a restart leaves archived views hidden.
  const reopenAtTurnEnd = new Set<number>();
  bb.events.on("thread.idle", ({ thread }) => {
    for (const stored of store.forThread(thread.id)) {
      if (!reopenAtTurnEnd.delete(stored.id)) continue;
      if (stored.hiddenAt === null || stored.hiddenBy !== "user" || openItemCount(stored) === 0) continue;
      store.setHidden(stored.id, false, now());
      changed(stored);
    }
    for (const stored of store.linkedTo(thread.id)) {
      if (stored.hiddenAt === null || openItemCount(stored) === 0) continue;
      store.setLinkedHidden(stored.id, thread.id, false, now());
      bb.realtime.publish(CHANGED, { threadId: thread.id, viewId: stored.id });
    }
  });

  /** Whether the thread is in a turn. Unknown counts as not, so the view stays where the user put it. */
  async function turnRunning(threadId: string): Promise<boolean> {
    try {
      const { status } = await bb.sdk.threads.get({ threadId });
      return status === "starting" || status === "active" || status === "stopping";
    } catch {
      return false;
    }
  }

  /** projects.list leaves out the personal project; the sidebar bootstrap has it. */
  async function personalProjectId(): Promise<string | null> {
    try {
      const bootstrap = (await bb.sdk.projects.sidebarBootstrap()) as { personalProject?: { id?: string } };
      return bootstrap.personalProject?.id ?? null;
    } catch (error) {
      bb.log.warn(`could not resolve the personal project: ${String(error)}`);
      return null;
    }
  }

  type ProjectSource = { path?: string | null; hostId?: string | null; isDefault?: boolean | null };

  /** The project, with where its default checkout is, which a worktree for it is made from. */
  async function projectFor(
    name: string,
  ): Promise<{ id: string; personal: boolean; hostId: string | null; path: string | null }> {
    const wanted = name.trim();
    const personal = await personalProjectId();
    if (personal !== null && (wanted.toLowerCase() === "personal" || wanted === personal)) {
      return { id: personal, personal: true, hostId: null, path: null };
    }
    const projects = (await bb.sdk.projects.list({})) as Array<{ id: string; name: string; sources?: ProjectSource[] | null }>;
    const match = projects.find(
      (project) => project.id === wanted || project.name.toLowerCase() === wanted.toLowerCase(),
    );
    if (match === undefined) {
      throw new Error(`No bb project named "${name}". Projects: ${projects.map((p) => p.name).join(", ")}.`);
    }
    const sources = (match.sources ?? []).filter((source) => source.path && source.hostId);
    const source = sources.find((candidate) => candidate.isDefault) ?? sources[0];
    return { id: match.id, personal: false, hostId: source?.hostId ?? null, path: source?.path ?? null };
  }

  function git(cwd: string, args: string[]): Promise<{ ok: boolean; stdout: string; stderr: string }> {
    return new Promise((resolve) => {
      execFile("git", ["-C", cwd, ...args], { timeout: 60_000 }, (error, stdout, stderr) =>
        resolve({ ok: !error, stdout: stdout ?? "", stderr: (stderr ?? "").trim() || (error ? error.message : "") }),
      );
    });
  }

  /**
   * Fetches a `<remote>/<branch>` base before a worktree is cut from it, so a
   * branch pushed or rebased on GitHub since the last fetch is current. A
   * failed fetch is logged rather than thrown: the ref may still be good.
   */
  async function fetchBase(path: string, baseBranch: string) {
    const remotes = (await git(path, ["remote"])).stdout.split("\n").map((line) => line.trim()).filter(Boolean);
    const args = fetchArgsFor(baseBranch, remotes);
    if (args === null) return;
    const fetched = await git(path, args);
    if (!fetched.ok) bb.log.warn(`could not fetch ${baseBranch} in ${path}: ${fetched.stderr}`);
  }

  /** Tells every thread that shows the view to look again: the one that published it, and each one its items show in. */
  function changed(stored: StoredView) {
    for (const threadId of [stored.threadId, ...itemThreads(stored.view)]) {
      bb.realtime.publish(CHANGED, { threadId, viewId: stored.id });
    }
  }

  /** The banner refetches on this, as it does when a view changes. */
  function pinsChanged(threadId: string) {
    bb.realtime.publish(CHANGED, { threadId, viewId: null });
  }

  /** The host the thread's files are on, which bb's file preview needs to open one. */
  async function threadHost(threadId: string): Promise<string | null> {
    try {
      const thread = await bb.sdk.threads.get({ threadId });
      const environmentId = (thread as { environmentId?: string | null }).environmentId ?? null;
      if (environmentId === null) return null;
      return (await bb.sdk.environments.get({ environmentId }))?.hostId ?? null;
    } catch {
      return null;
    }
  }

  function requireView(viewId: number): StoredView {
    const stored = store.get(viewId);
    if (stored === null) throw new Error(`No view ${viewId}.`);
    return stored;
  }

  function findItem(stored: StoredView, itemId: string) {
    for (const section of stored.view.sections) {
      const item = section.items.find((candidate) => candidate.id === itemId);
      if (item !== undefined) return item;
    }
    throw new Error(`No item ${itemId} in view ${stored.id}.`);
  }

  function threadName(thread: { id: string; title: string | null; titleFallback: string | null }): string {
    const title = thread.title ?? thread.titleFallback;
    return title === null ? thread.id : `${title} (${thread.id})`;
  }

  /** Refuses a view whose buttons send to a thread that does not exist. An archived one is fine: it can be unarchived. */
  async function checkTargets(view: View) {
    for (const { threadId, where } of messageTargets(view)) {
      try {
        await bb.sdk.threads.get({ threadId });
      } catch {
        throw new Error(`${where}: no bb thread ${threadId}.`);
      }
    }
  }

  /** Where a message goes when that is not the thread that published the view, kept whether or not the send works. */
  function sentTo(stored: StoredView, action: Action): Pick<ActionResult, "sentTo"> {
    return action.type === "message" && action.threadId !== undefined && action.threadId !== stored.threadId ? { sentTo: action.threadId } : {};
  }

  async function perform(stored: StoredView, action: Action): Promise<Omit<ActionResult, "label" | "at">> {
    switch (action.type) {
      case "message": {
        // "auto" starts a turn in an idle thread and joins a running one, as typing into it would.
        const target = action.threadId ?? stored.threadId;
        if (target !== stored.threadId) {
          const thread = await bb.sdk.threads.get({ threadId: target });
          if (thread.archivedAt !== null) throw new Error(`${threadName(thread)} is archived. Unarchive it and try again.`);
        }
        await bb.sdk.threads.send({
          threadId: target,
          mode: "auto",
          input: [{ type: "text", text: action.text, mentions: [] }],
        });
        return {};
      }
      case "thread": {
        const project = await projectFor(action.project);
        const environment = threadEnvironment({ baseBranch: action.baseBranch, project: action.project, ...project });
        if (action.baseBranch !== undefined && project.path !== null) await fetchBase(project.path, action.baseBranch);
        const providerId = (await settings.get()).providerId.trim();
        const thread = await bb.sdk.threads.spawn({
          projectId: project.id,
          environment,
          ...(providerId === "" ? {} : { providerId }),
          prompt: action.prompt,
          title: action.title,
        });
        return { threadId: thread.id };
      }
      case "command": {
        const { exitCode, output } = await runCommand(action.command, action.cwd ?? stored.cwd ?? homedir());
        return { exitCode, output };
      }
      case "link":
        // The panel opens links itself; nothing for the server to do.
        return {};
    }
  }

  /** A closing step's button with `{tally}` filled in from what was done with the items before it. */
  function withTally(action: Action, stored: StoredView): Action {
    if (action.type === "message") return { ...action, text: fillTally(action.text, stored) };
    if (action.type === "thread") return { ...action, prompt: fillTally(action.prompt, stored) };
    return action;
  }

  async function runAction(viewId: number, itemId: string, index: number, draft?: string, note?: string): Promise<StoredView> {
    const stored = requireView(viewId);
    const item = findItem(stored, itemId);
    const original = item.actions[index];
    if (original === undefined) throw new Error(`Item ${itemId} has no action ${index}.`);
    // Only a button that sends the draft takes the user's version of it.
    if (draft !== undefined && !usesDraft(original)) throw new Error(`"${original.label}" does not send the draft.`);
    // A text field can start empty, and an empty answer is not one to send.
    if (usesDraft(original) && (draft ?? item.draft).trim() === "") throw new Error(`Fill in "${item.draftLabel}" before "${original.label}".`);
    if (note !== undefined && !usesNote(original)) throw new Error(`"${original.label}" does not send the note.`);
    // The panel disables these too, but what it draws is not a check.
    const left = item.closing ? openBeforeClosing(stored) : 0;
    if (left > 0) throw new Error(`Handle the ${left} open item${left === 1 ? "" : "s"} before "${original.label}".`);
    const filled = fillDraft(original, item.draft, draft);
    const edited = filled.edited;
    const noted = usesNote(original) ? fillNote(filled.action, note ?? "") : filled.action;
    const action = item.closing ? withTally(noted, stored) : noted;
    // What was sent is kept when the user changed it, or typed it into a
    // one-line field, so the card, the list, and the agent see it.
    const keep = edited || (item.draftFormat === "text" && usesDraft(original));
    const sent = {
      ...sentTo(stored, action),
      ...(edited ? { edited: true } : {}),
      ...(keep ? { draft: draft ?? item.draft } : {}),
      ...(note === undefined || note === "" ? {} : { note }),
    };
    let result: ActionResult;
    try {
      result = { label: action.label, at: now(), ...sent, ...(await perform(stored, action)) };
    } catch (error) {
      result = { label: action.label, at: now(), ...sent, error: error instanceof Error ? error.message : String(error) };
    }
    // A failed command or spawn leaves the item open, with the failure on it.
    const failed = result.error !== undefined || (result.exitCode !== undefined && result.exitCode !== 0);
    const updated = store.setItem(viewId, itemId, { state: stateAfterAction(item, original, failed), result }, now())!;
    changed(stored);
    bb.log.info(`ran "${action.label}" (${action.type}) on ${itemId} in view ${viewId}${failed ? ", failed" : ""}`);
    return updated;
  }

  /**
   * Answers an inline question with the user's own words, sent to the thread
   * with the question so the agent knows what they answer. Recorded like a
   * button, under the field's label, with the text as typed.
   */
  async function replyInline(viewId: number, itemId: string, text: string): Promise<StoredView> {
    const stored = requireView(viewId);
    const item = findItem(stored, itemId);
    if (stored.view.layout !== "inline") throw new Error(`View ${viewId} is not an inline view.`);
    if ((stored.items[itemId]?.state ?? "open") !== "open") throw new Error(`"${item.title}" is already answered.`);
    let result: ActionResult = { label: INLINE_REPLY_LABEL, at: now(), draft: text };
    try {
      await bb.sdk.threads.send({
        threadId: stored.threadId,
        mode: "auto",
        input: [{ type: "text", text: inlineReplyMessage(item, text), mentions: [] }],
      });
    } catch (error) {
      result = { ...result, error: error instanceof Error ? error.message : String(error) };
    }
    const updated = store.setItem(viewId, itemId, { state: result.error === undefined ? "done" : "open", result }, now())!;
    changed(stored);
    bb.log.info(`answered ${itemId} in view ${viewId} in the user's words${result.error === undefined ? "" : ", failed"}`);
    return updated;
  }

  /** Runs a related entry's button. The item stays as it was; only the entry records what happened. */
  async function runRelated(viewId: number, itemId: string, entryId: string): Promise<StoredView> {
    const stored = requireView(viewId);
    const item = findItem(stored, itemId);
    const entry = item.related?.entries.find((candidate) => candidate.id === entryId);
    if (entry?.action === undefined) throw new Error(`Item ${itemId} has no related entry ${entryId} with a button.`);
    let result: ActionResult;
    try {
      result = { label: entry.action.label, at: now(), ...sentTo(stored, entry.action), ...(await perform(stored, entry.action)) };
    } catch (error) {
      result = { label: entry.action.label, at: now(), ...sentTo(stored, entry.action), error: error instanceof Error ? error.message : String(error) };
    }
    const updated = store.setRelated(viewId, itemId, entryId, result, now())!;
    changed(stored);
    bb.log.info(`ran "${entry.action.label}" on related ${entryId} of ${itemId} in view ${viewId}${result.error === undefined ? "" : ", failed"}`);
    return updated;
  }

  /** Dismisses the given open items for the agent, with the reason the card shows. Returns the ids it closed. */
  function agentDismiss(stored: StoredView, itemIds: string[], reason: string): string[] {
    const closed: string[] = [];
    for (const itemId of itemIds) {
      const record = stored.items[itemId];
      if ((record?.state ?? "open") !== "open") continue;
      store.setItem(stored.id, itemId, { state: "dismissed", result: record?.result ?? null, dismissal: { by: "agent", reason, at: now() } }, now());
      closed.push(itemId);
    }
    if (closed.length > 0) changed(stored);
    return closed;
  }

  function dismiss(viewId: number, itemId: string, dismissed: boolean): StoredView {
    const stored = requireView(viewId);
    findItem(stored, itemId);
    const previous = stored.items[itemId]?.result ?? null;
    const updated = store.setItem(viewId, itemId, { state: dismissed ? "dismissed" : "open", result: previous }, now())!;
    changed(stored);
    return updated;
  }

  /** Reads every visual review image a view names, so a bad path fails the publish. */
  async function loadImages(view: View, cwd: string | undefined) {
    const images: Array<{ itemId: string; index: number } & StoredImage> = [];
    for (const item of view.sections.flatMap((section) => section.items)) {
      for (const [index, variation] of item.variations.entries()) {
        const where = `${item.id}, variation ${index + 1} ("${variation.label}")`;
        const mime = imageMime(variation.image);
        if (mime === null) throw new Error(`${where}: ${variation.image} is not a PNG, JPEG, WebP, or GIF.`);
        const path = cwd === undefined || isAbsolute(variation.image) ? variation.image : resolve(cwd, variation.image);
        let size: number;
        try {
          size = (await stat(path)).size;
        } catch {
          throw new Error(`${where}: no image at ${path}.`);
        }
        if (size > MAX_IMAGE_BYTES) {
          throw new Error(`${where}: ${path} is ${Math.round(size / 1024 / 1024)} MB; the limit is 8 MB. Crop it or take it at a lower scale.`);
        }
        images.push({ itemId: item.id, index, mime, data: await readFile(path) });
      }
    }
    return images;
  }

  async function submitReview(viewId: number, itemId: string, feedback: Feedback): Promise<StoredView> {
    const stored = requireView(viewId);
    const item = findItem(stored, itemId);
    if (item.variations.length === 0) throw new Error(`Item ${itemId} is not a visual review.`);
    if (feedback.pick !== null && item.variations[feedback.pick] === undefined) throw new Error(`Item ${itemId} has no variation ${feedback.pick}.`);
    if (!hasFeedback(feedback)) throw new Error("Pick a variation or write a note first.");
    if ((stored.items[itemId]?.state ?? "open") === "done") throw new Error("This review's feedback was already sent.");
    let result: ActionResult = { label: "Send feedback", at: now(), feedback };
    try {
      await bb.sdk.threads.send({
        threadId: stored.threadId,
        mode: "auto",
        input: [{ type: "text", text: feedbackMessage(item, feedback), mentions: [] }],
      });
    } catch (error) {
      result = { ...result, error: error instanceof Error ? error.message : String(error) };
    }
    const updated = store.setItem(viewId, itemId, { state: result.error === undefined ? "done" : "open", result }, now())!;
    changed(stored);
    bb.log.info(`sent visual review feedback on ${itemId} in view ${viewId}${result.error === undefined ? "" : ", failed"}`);
    return updated;
  }

  bb.rpc.register(rpcContract, {
    // A thread's own views first, then the ones whose items show in it.
    thread_views: ({ threadId }) => ({ views: [...store.forThread(threadId), ...store.linkedTo(threadId)] }),
    composer_views: async ({ threadId }) => {
      const afterMs = (await settings.get()).autoClearMinutes * 60_000;
      const nowMs = Date.now();
      let refreshAt: number | null = null;
      const views = [...store.forThread(threadId), ...store.linkedTo(threadId)].flatMap((stored) => {
        if (stored.hiddenAt !== null) return [];
        const shown = composerView(stored, nowMs, afterMs);
        if (shown.refreshAt !== null) refreshAt = refreshAt === null ? shown.refreshAt : Math.min(refreshAt, shown.refreshAt);
        return shown.stored === null ? [] : [shown.stored];
      });
      return { views, refreshAt };
    },
    view_get: ({ viewId }) => store.get(viewId),
    action_run: ({ viewId, itemId, index, draft, note }) => runAction(viewId, itemId, index, draft, note),
    related_run: ({ viewId, itemId, entryId }) => runRelated(viewId, itemId, entryId),
    inline_reply: ({ viewId, itemId, text }) => replyInline(viewId, itemId, text),
    view_threads: async ({ viewId }) => {
      const threads: Record<string, { title: string; archived: boolean }> = {};
      for (const { threadId } of messageTargets(requireView(viewId).view)) {
        if (threadId in threads) continue;
        try {
          const thread = await bb.sdk.threads.get({ threadId });
          threads[threadId] = { title: thread.title ?? thread.titleFallback ?? threadId, archived: thread.archivedAt !== null };
        } catch {
          // Deleted since the view was published: the panel shows the id.
        }
      }
      return { threads };
    },
    view_hide: async ({ viewId, hidden, threadId }) => {
      const stored = requireView(viewId);
      if (threadId !== undefined && threadId !== stored.threadId) {
        // Hidden only from above that thread; the thread that published it keeps it.
        store.setLinkedHidden(viewId, threadId, hidden, now());
        bb.realtime.publish(CHANGED, { threadId, viewId });
        return viewFor(stored, threadId);
      }
      reopenAtTurnEnd.delete(viewId);
      if (hidden && (await turnRunning(stored.threadId))) reopenAtTurnEnd.add(viewId);
      const updated = store.setHidden(viewId, hidden, now(), "user")!;
      changed(stored);
      return updated;
    },
    item_dismiss: ({ viewId, itemId, dismissed }) => dismiss(viewId, itemId, dismissed),
    waiting_threads: ({ days }) => {
      const since = new Date(Date.now() - days * 86_400_000).toISOString();
      const threadIds = new Set(store.shownSince(since).filter((stored) => openItemCount(stored) > 0).map((stored) => stored.threadId));
      return { threadIds: [...threadIds] };
    },
    item_thread_seed: async ({ viewId, itemId }) => {
      const stored = requireView(viewId);
      const item = findItem(stored, itemId);
      // The thread that published the view knows the codebase the item is about.
      const source = await bb.sdk.threads.get({ threadId: stored.threadId });
      const providerId = (await settings.get()).providerId.trim();
      return {
        projectId: source.projectId,
        providerId: providerId === "" ? null : providerId,
        prompt: itemThreadPrompt(stored.view.title, item, stored.threadId),
      };
    },
    item_thread_start: async ({ viewId, itemId, request }) => {
      const stored = requireView(viewId);
      const item = findItem(stored, itemId);
      const thread = await bb.sdk.threads.spawn({ ...request, title: item.title } as Parameters<typeof bb.sdk.threads.spawn>[0]);
      bb.log.info(`started ${thread.id} from ${itemId} in view ${viewId}`);
      return { threadId: thread.id };
    },
    review_submit: ({ viewId, itemId, pick, notes, overall }) => submitReview(viewId, itemId, { pick, notes, overall }),
    composer_pins: ({ threadId }) => ({ pins: pins.list(threadId) }),
    pin_remove: ({ threadId, path }) => {
      const removed = pins.remove(threadId, path, "user", now());
      if (removed) pinsChanged(threadId);
      return { removed };
    },
    image_get: ({ viewId, itemId, index }) => {
      const image = store.image(viewId, itemId, index);
      return { dataUrl: image === null ? null : `data:${image.mime};base64,${Buffer.from(image.data).toString("base64")}` };
    },
  });

  const usage = [
    "Usage:",
    "  bb impromptu-ui publish --file <view.json> [--key <name>] [--replaces <key> ...]",
    "  bb impromptu-ui state [--key <name>]",
    "  bb impromptu-ui hide [--key <name>]",
    "  bb impromptu-ui dismiss <item-id> ... [--key <name>] --reason \"<why>\"",
    "  bb impromptu-ui dismiss --key <name> --all --reason \"<why>\"",
    "  bb impromptu-ui clear-resolved [--key <name>]",
    "  bb impromptu-ui list",
    "  bb impromptu-ui pin <path|url> ... [--title <name>] [--again]",
    "  bb impromptu-ui unpin <path|url> ... | --all",
    "  bb impromptu-ui pins",
    "  bb impromptu-ui schema",
    "",
    "Run these from the thread the view belongs to. `publish` shows the view above",
    "that thread's composer; publishing again with the same key replaces it and",
    "keeps what the user already did to each item. `--replaces <key>` hides an",
    "earlier view this one asks again or makes moot; repeat it for several, and",
    "publish lists the thread's other views that still have open items. `state` prints each item's",
    "state and the result of the last button pressed on it. `hide` takes the view",
    "down from above the composer, as its archive button does, until the next",
    "publish under its key. `dismiss` closes open cards that no longer need the",
    "user: a later round replaced them, the user answered in chat, or your work",
    "made them moot. The card shows the reason and keeps Restore. `--all`",
    "dismisses every open card in the view. `clear-resolved` takes the cards the user already",
    "acted on (done or dismissed) out of this thread's views, and hides a view",
    "once nothing in it is open. `schema` prints the JSON Schema of the view file,",
    "everything a view can hold; the impromptu-ui skill shows how to use it.",
    "",
    "`pin` puts files and http(s) links at the top of the composer card, where a",
    "click opens a file in bb's file preview and a link in the browser, until",
    "`unpin` or the user's × takes them off. Pin the files and links the thread",
    "keeps working on, such as a draft, an issue, or a spreadsheet. `--title`",
    "names the chip, for one pin at a time; without it a GitHub link shows as",
    "`repo#12` and a Google file by its kind. A pin the user unpinned stays off",
    "unless `--again` is given, for when they ask for it back. `pins` lists them.",
  ].join("\n");

  function flag(args: string[], name: string): string | undefined {
    const at = args.indexOf(`--${name}`);
    return at === -1 ? undefined : args[at + 1];
  }

  /** Every value of a flag that may repeat, such as `--replaces a --replaces b`. */
  function flags(args: string[], name: string): string[] {
    return args.flatMap((arg, at) => (arg === `--${name}` && args[at + 1] !== undefined ? [args[at + 1]!] : []));
  }

  bb.cli.register({
    name: "impromptu-ui",
    summary: "Show a skill's results above the thread's composer, with buttons",
    commands: [
      {
        name: "publish",
        summary: "Publish or replace this thread's view from a JSON file",
        usage: "bb impromptu-ui publish --file <view.json> [--key <name>] [--replaces <key> ...]",
      },
      {
        name: "state",
        summary: "Print each item's state and the result of its last action",
        usage: "bb impromptu-ui state [--key <name>]",
      },
      {
        name: "hide",
        summary: "Take this thread's view down from above the composer until the next publish",
        usage: "bb impromptu-ui hide [--key <name>]",
      },
      {
        name: "dismiss",
        summary: "Dismiss open cards a later round, the user's chat reply, or your own work made moot",
        usage: 'bb impromptu-ui dismiss <item-id> ... [--key <name>] --reason "<why>" | --key <name> --all --reason "<why>"',
      },
      {
        name: "clear-resolved",
        summary: "Take done and dismissed cards out of this thread's views, and hide views with nothing open",
        usage: "bb impromptu-ui clear-resolved [--key <name>]",
      },
      { name: "list", summary: "List this thread's views", usage: "bb impromptu-ui list" },
      {
        name: "pin",
        summary: "Pin files or links to the top of this thread's composer card",
        usage: "bb impromptu-ui pin <path|url> ... [--title <name>] [--again]",
      },
      {
        name: "unpin",
        summary: "Take pinned files or links off this thread's composer card",
        usage: "bb impromptu-ui unpin <path|url> ... | --all",
      },
      { name: "pins", summary: "List the files and links pinned above this thread's composer", usage: "bb impromptu-ui pins" },
      {
        name: "schema",
        summary: "Print the JSON Schema of the view file: everything a view can hold",
        usage: "bb impromptu-ui schema",
      },
    ],
    async run(argv, ctx) {
      const [command, ...args] = argv;
      if (command === undefined || command === "help" || command === "--help") {
        return { exitCode: 0, stdout: usage };
      }
      if (command === "schema") return { exitCode: 0, stdout: viewJsonSchema() };
      const threadId = ctx.threadId;
      if (threadId === undefined) {
        return { exitCode: 1, stderr: "Run this from inside a bb thread: a view belongs to the thread that publishes it." };
      }
      const key = flag(args, "key") ?? "default";
      if (!KEY.test(key)) return { exitCode: 1, stderr: "A key is 1 to 60 letters, digits, or . _ -" };

      switch (command) {
        case "publish": {
          const file = flag(args, "file");
          if (file === undefined) return { exitCode: 1, stderr: usage };
          const replaces = [...new Set(flags(args, "replaces"))];
          const mine = store.forThread(threadId);
          for (const other of replaces) {
            if (other === key) return { exitCode: 1, stderr: `--replaces ${other} names the view being published. Publishing under the same key already replaces it.` };
            if (!mine.some((candidate) => candidate.key === other)) {
              return { exitCode: 1, stderr: `--replaces ${other}: this thread has no view with that key. \`bb impromptu-ui list\` shows them.` };
            }
          }
          try {
            // The server's working directory is not the caller's.
            const path = ctx.cwd === undefined || isAbsolute(file) ? file : resolve(ctx.cwd, file);
            // A patchFile is read now, like an image, so the view keeps what was proposed.
            const { view: parsed, warnings } = readView(await readFile(path, "utf8"));
            const view = await expandPatchFiles(parsed, (patchFile) =>
              readFile(ctx.cwd === undefined || isAbsolute(patchFile) ? patchFile : resolve(ctx.cwd, patchFile), "utf8"),
            );
            await checkTargets(view);
            const images = await loadImages(view, ctx.cwd);
            const previous = store.forThread(threadId).find((candidate) => candidate.key === key);
            const unanswered = completedUnanswered(view, previous);
            const revised = revisedAfterNote(view, previous);
            const stillClosed = changedButClosed(view, previous, revised);
            let stored = store.publish(threadId, key, view, ctx.cwd ?? null, now());
            for (const item of revised) {
              stored = store.setItem(stored.id, item.id, { state: "open", result: previous!.items[item.id]!.result }, now()) ?? stored;
            }
            store.putImages(stored.id, images);
            for (const shown of [threadId, ...itemThreads(view)]) {
              bb.realtime.publish(PUBLISHED, { threadId: shown, viewId: stored.id, title: view.title });
            }
            // Only once the new view is up, so a bad file leaves the old question where it was.
            // A replaced view's open cards are dismissed, not just hidden, so
            // its side panel and `state` say why they closed.
            const replaced = replaces.flatMap((other) => {
              const earlier = store.forThread(threadId).find((candidate) => candidate.key === other)!;
              const closed = agentDismiss(earlier, openItems(earlier).map((item) => item.id), `Replaced by "${view.title}"`);
              const dismissedNote = closed.length === 0 ? "" : ` Its ${closed.length} open card${closed.length === 1 ? " is" : "s are"} dismissed.`;
              if (earlier.hiddenAt !== null) return [`"${earlier.view.title}" (${other}) was already hidden.${dismissedNote}`];
              store.setHidden(earlier.id, true, now());
              changed(earlier);
              return [`Replaced "${earlier.view.title}" (${other}): it is no longer above the composer.${dismissedNote}`];
            });
            // A card this view asks again under the same title replaces the
            // earlier one in any other view still above the composer.
            const askedAgain = new Set(
              view.sections.flatMap((section) => section.items.filter((item) => !isQuiet(view, item)).map((item) => normalizeTitle(item.title))),
            );
            const repeated = store.forThread(threadId).flatMap((other) => {
              if (other.key === key || other.hiddenAt !== null || replaces.includes(other.key)) return [];
              const same = openItems(other).filter((item) => askedAgain.has(normalizeTitle(item.title)));
              const closed = agentDismiss(other, same.map((item) => item.id), `Asked again in "${view.title}"`);
              return closed.map((itemId) => `Dismissed ${itemId} in "${other.view.title}" (${other.key}): this view asks it again.`);
            });
            const count = view.sections.reduce((sum, section) => sum + section.items.length, 0);
            // Count what the user will see open, not what the file holds: an
            // item they already answered keeps that answer when it comes back.
            const asks = view.sections.reduce((sum, section) => sum + section.items.filter((item) => !isQuiet(view, item)).length, 0);
            const open = openItemCount(stored);
            // Agents often read only the first line (`| head -1`), so the
            // count of cards still open in the thread's other views goes on it.
            const otherOpen = store
              .forThread(threadId)
              .filter((other) => other.key !== key && other.hiddenAt === null)
              .reduce((sum, other) => sum + openItemCount(other), 0);
            const otherNote =
              otherOpen === 0
                ? ""
                : ` ${otherOpen} card${otherOpen === 1 ? " in another view is" : "s in other views are"} still open above the composer: dismiss the settled ones (listed below, or run \`bb impromptu-ui state --key <key>\`).`;
            const headline =
              (asks === 0
                ? `Published "${view.title}" (${count} items) as view ${stored.id}. It is above this thread's composer.`
                : open === 0
                  ? `Published "${view.title}" (${count} items, 0 open) as view ${stored.id}. Nothing is open above this thread's composer: every item is already answered, dismissed, or complete.`
                  : `Published "${view.title}" (${count} items, ${open} open) as view ${stored.id}. It is above this thread's composer.`) + otherNote;
            // An earlier question the agent asked again under a new key, or
            // that the user answered in chat or its work made moot, stays above
            // the composer until it is dismissed, so name each one with the
            // command that dismisses it.
            const stillOpen = store.forThread(threadId).flatMap((other) => {
              const open = openItems(other);
              if (other.key === key || other.hiddenAt !== null || open.length === 0) return [];
              const shown = open.slice(0, 5);
              return [
                `Still open above the composer in "${other.view.title}" (${other.key}):`,
                ...shown.map((item) => `  ${item.id}  "${item.title}"`),
                ...(open.length > shown.length ? [`  and ${open.length - shown.length} more`] : []),
                open.length === 1
                  ? `  Settled? bb impromptu-ui dismiss ${open[0]!.id} --key ${other.key} --reason "<why>"`
                  : `  Settled? bb impromptu-ui dismiss <id> ... --key ${other.key} --reason "<why>", or --all for every one`,
              ];
            });
            // The user may have archived an earlier view, so its open items are off screen.
            const offScreen = store.forThread(threadId).flatMap((other) => {
              const open = openItemCount(other);
              if (other.hiddenAt === null || open === 0 || replaces.includes(other.key)) return [];
              const items = `"${other.view.title}" (${other.key}) with ${open} open item${open === 1 ? "" : "s"}.`;
              return [
                other.hiddenBy !== "user"
                  ? `Hidden, so not above the composer: ${items}`
                  : reopenAtTurnEnd.has(other.id)
                    ? `Archived by the user: ${items} It comes back above the composer when this turn ends.`
                    : `Archived by the user, so not above the composer: ${items}`,
              ];
            });
            return {
              exitCode: 0,
              stdout: [
                headline,
                ...warnings.map((warning) => `Warning: ${warning}`),
                ...stillClosed.map((item) => {
                  const record = previous!.items[item.id]!;
                  const how =
                    record.state === "dismissed"
                      ? record.dismissal !== undefined
                        ? "you dismissed it"
                        : "the user dismissed it"
                      : record.result !== null
                        ? `the user already answered it with "${record.result.label}"`
                        : "it was already complete";
                  return `Warning: ${item.id} changed, but ${how}, so it stays closed. If this is a new question, give it a new id.`;
                }),
                ...unanswered.map(
                  (item) =>
                    `Warning: ${item.id} is marked complete, but the user never pressed one of its buttons. Unless they answered it in chat, publish it again without "complete" so they can still decide. If a later round or the user's reply settled it instead, \`bb impromptu-ui dismiss ${item.id} --key ${key} --reason "<why>"\` says so on the card.`,
                ),
                ...revised.map(
                  (item) =>
                    `Reopened ${item.id}: the user sent it back with "${previous!.items[item.id]!.result!.label}", and this version changes it, so it is open again for them to decide.`,
                ),
                ...replaced,
                ...repeated,
                ...stillOpen,
                ...(stillOpen.length > 0
                  ? [
                      "Each of those still asks the user to decide. Dismiss the ones this view asks again, the user already answered in chat, or your work made moot, with a reason such as \"Replaced by round 5\" or \"Answered in chat\". Leave the ones still waiting on the user.",
                    ]
                  : []),
                ...offScreen,
              ].join("\n"),
            };
          } catch (error) {
            // The agent reads this and fixes its file.
            const message = error instanceof Error ? error.message : String(error);
            return { exitCode: 1, stderr: message.replaceAll("--key <key>", `--key ${key}`) };
          }
        }
        case "state": {
          const stored = store.forThread(threadId).find((candidate) => candidate.key === key);
          if (stored !== undefined) {
            const hidden =
              stored.hiddenAt === null
                ? []
                : [
                    stored.hiddenBy === "user" && openItemCount(stored) > 0 && reopenAtTurnEnd.has(stored.id)
                      ? `Archived by the user at ${stored.hiddenAt}: not above the composer until this turn ends, when it comes back because it has open items.`
                      : `Hidden: not above the composer since ${stored.hiddenAt}. Publish under key "${key}" again to show it.`,
                  ];
            return { exitCode: 0, stdout: [`${stored.view.title} (view ${stored.id})`, ...hidden, ...describeItems(stored)].join("\n") };
          }
          // A thread an item shows in reads back that item, from each view that has one.
          const linked = store.linkedTo(threadId);
          if (flag(args, "key") === undefined && linked.length > 0) {
            return {
              exitCode: 0,
              stdout: linked
                .map((view) => [`${view.view.title} (view ${view.id}, published by ${view.threadId})`, ...describeItems(view)].join("\n"))
                .join("\n\n"),
            };
          }
          return { exitCode: 1, stderr: `This thread has no view with key "${key}".` };
        }
        case "hide": {
          const stored = store.forThread(threadId).find((candidate) => candidate.key === key);
          if (stored === undefined) return { exitCode: 1, stderr: `This thread has no view with key "${key}".` };
          store.setHidden(stored.id, true, now());
          changed(stored);
          return {
            exitCode: 0,
            stdout: `Hid "${stored.view.title}" (view ${stored.id}). Publishing again under key "${key}" shows it again.`,
          };
        }
        case "dismiss": {
          const reason = flag(args, "reason")?.trim();
          if (reason === undefined || reason === "") {
            return {
              exitCode: 1,
              stderr: 'Give --reason, such as --reason "Replaced by round 5" or --reason "Answered in chat". The card shows it, so the user can tell why it closed.',
            };
          }
          const ids = [
            ...new Set(args.filter((arg, at) => !arg.startsWith("--") && args[at - 1] !== "--key" && args[at - 1] !== "--reason")),
          ];
          const all = args.includes("--all");
          if (all === (ids.length > 0)) return { exitCode: 1, stderr: usage };
          const mine = store.forThread(threadId);
          // Without --key, find each id in whichever of this thread's views has it.
          const targets: Array<{ stored: StoredView; itemId: string } | { missing: string }> = [];
          if (all || flag(args, "key") !== undefined) {
            const stored = mine.find((candidate) => candidate.key === key);
            if (stored === undefined) return { exitCode: 1, stderr: `This thread has no view with key "${key}". \`bb impromptu-ui list\` shows them.` };
            for (const itemId of all ? openItems(stored).map((item) => item.id) : ids) targets.push({ stored, itemId });
            if (targets.length === 0) return { exitCode: 0, stdout: `"${stored.view.title}" (${key}) has no open cards.` };
          } else {
            for (const itemId of ids) {
              const found = mine.filter((candidate) => candidate.view.sections.some((section) => section.items.some((item) => item.id === itemId)));
              if (found.length > 1) {
                return { exitCode: 1, stderr: `${itemId} is in ${found.length} views (${found.map((v) => v.key).join(", ")}). Name one with --key.` };
              }
              targets.push(found.length === 1 ? { stored: found[0]!, itemId } : { missing: itemId });
            }
          }
          const touched = new Map<number, StoredView>();
          let failed = false;
          const lines = targets.map((target) => {
            if ("missing" in target) {
              failed = true;
              return `${target.missing}: no card with that id in this thread's views. \`bb impromptu-ui state --key <key>\` lists them.`;
            }
            const stored = touched.get(target.stored.id) ?? target.stored;
            const name = `${target.itemId} in "${stored.view.title}" (${stored.key})`;
            const item = stored.view.sections.flatMap((section) => section.items).find((candidate) => candidate.id === target.itemId);
            if (item === undefined) {
              failed = true;
              return `${target.itemId}: no card with that id in "${stored.view.title}" (${stored.key}).`;
            }
            if (isQuiet(stored.view, item)) return `${name}: a plain row, with nothing to decide, so left as is.`;
            const record = stored.items[item.id];
            if (record?.state === "dismissed") return `${name}: already dismissed.`;
            if (record?.state === "done") {
              return `${name}: already ${record.result === null ? "complete" : `answered with "${record.result.label}"`}, so left as is.`;
            }
            const next = store.setItem(stored.id, item.id, { state: "dismissed", result: record?.result ?? null, dismissal: { by: "agent", reason, at: now() } }, now())!;
            touched.set(stored.id, next);
            return `Dismissed ${name}.`;
          });
          for (const stored of touched.values()) changed(stored);
          const clearMinutes = (await settings.get()).autoClearMinutes;
          return {
            exitCode: failed ? 1 : 0,
            stdout: [
              ...lines,
              ...(touched.size === 0
                ? []
                : [
                    `Each shows "${reason}" and has Restore, in case the user still wants it.${clearMinutes > 0 ? ` It leaves above the composer in ${clearMinutes} minutes.` : ""}`,
                  ]),
            ].join("\n"),
          };
        }
        case "clear-resolved": {
          const views = store
            .forThread(threadId)
            .filter((candidate) => flag(args, "key") === undefined || candidate.key === key);
          if (views.length === 0) {
            return flag(args, "key") === undefined
              ? { exitCode: 0, stdout: "This thread has no views." }
              : { exitCode: 1, stderr: `This thread has no view with key "${key}".` };
          }
          let pruned = false;
          const lines = views.map((stored) => {
            const name = `"${stored.view.title}" (${stored.key})`;
            if (stored.hiddenAt !== null) return `${name}: already hidden.`;
            const plan = planClear(stored);
            if (plan.kind === "keep") {
              return plan.reason === "closing-open"
                ? `${name}: left as is, because its closing step is still open and counts the other cards.`
                : `${name}: nothing resolved.`;
            }
            if (plan.kind === "hide") {
              store.setHidden(stored.id, true, now());
              changed(stored);
              return `${name}: ${plan.resolved.length === 1 ? "its one card is" : `all ${plan.resolved.length} cards are`} resolved, so the view is hidden.`;
            }
            try {
              // Checked like a publish, so a pruned view never breaks the panel.
              const view = parseView(JSON.stringify(plan.view));
              const next = store.replaceView(stored.id, view);
              if (next !== null) changed(next);
              pruned = true;
            } catch (error) {
              return `${name}: left as is: ${error instanceof Error ? error.message : String(error)}`;
            }
            return `${name}: cleared ${plan.resolved.length} (${plan.resolved.map((item) => item.id).join(", ")}), ${plan.open} still open.`;
          });
          return {
            exitCode: 0,
            stdout: [
              ...lines,
              ...(pruned ? ["", "Publishing a view again with the cleared cards in its file brings them back, with what the user did to them."] : []),
            ].join("\n"),
          };
        }
        case "pin": {
          const title = flag(args, "title")?.trim() || null;
          const paths = args.filter((arg, at) => arg !== "--again" && arg !== "--title" && args[at - 1] !== "--title");
          if (paths.length === 0) return { exitCode: 1, stderr: usage };
          if (title !== null && paths.length > 1) return { exitCode: 1, stderr: "--title names one pin; pin the others in their own command." };
          const hostId = paths.every(isPinUrl) ? null : await threadHost(threadId);
          const lines: string[] = [];
          let failed = false;
          for (const arg of paths) {
            const path = pinPath(arg, ctx.cwd);
            const url = isPinUrl(path);
            if (url) {
              try {
                new URL(path);
              } catch {
                lines.push(`Not a link: ${path}.`);
                failed = true;
                continue;
              }
            } else {
              try {
                if (!(await stat(path)).isFile()) throw new Error();
              } catch {
                lines.push(`No file at ${path}.`);
                failed = true;
                continue;
              }
            }
            const result = pins.add(threadId, path, url ? null : hostId, now(), args.includes("--again"), title);
            lines.push(
              result === "pinned"
                ? `Pinned ${path}.`
                : result === "renamed"
                  ? `Renamed ${path} to ${title}.`
                  : result === "already"
                    ? `${path} is already pinned.`
                    : `Not pinned: the user unpinned ${path}. Pin it with --again only if they ask for it back.`,
            );
          }
          pinsChanged(threadId);
          return failed ? { exitCode: 1, stdout: lines.join("\n") } : { exitCode: 0, stdout: lines.join("\n") };
        }
        case "unpin": {
          const targets = args.includes("--all") ? pins.list(threadId).map((pin) => pin.path) : args.map((arg) => pinPath(arg, ctx.cwd));
          if (targets.length === 0) return args.includes("--all") ? { exitCode: 0, stdout: "Nothing is pinned." } : { exitCode: 1, stderr: usage };
          const lines = targets.map((path) => (pins.remove(threadId, path, "agent", now()) ? `Unpinned ${path}.` : `${path} was not pinned.`));
          pinsChanged(threadId);
          return { exitCode: 0, stdout: lines.join("\n") };
        }
        case "pins": {
          const pinned = pins.list(threadId);
          return { exitCode: 0, stdout: pinned.length === 0 ? "Nothing is pinned." : pinned.map((pin) => pin.path).join("\n") };
        }
        case "list": {
          const views = [...store.forThread(threadId), ...store.linkedTo(threadId)];
          return {
            exitCode: 0,
            stdout:
              views.length === 0
                ? "This thread has no views."
                : views
                    .map((v) => `${v.id}  ${v.key}  ${v.publishedAt.slice(0, 16).replace("T", " ")}  ${v.view.title}${v.threadId === threadId ? "" : `  (from ${v.threadId})`}${v.hiddenAt === null ? "" : "  (hidden)"}`).join("\n"),
          };
        }
      }
      return { exitCode: 1, stderr: usage };
    },
  });
}
