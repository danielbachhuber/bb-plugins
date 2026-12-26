/**
 * Published views and what the user did with each item, in the plugin's own
 * database.
 *
 * A view belongs to the thread that published it and is named by a key, so a
 * skill that publishes again under the same key replaces its view instead of
 * adding a second one. What the user did to an item is kept by item id, so it
 * survives the replacement.
 *
 * Views quote the user's own work, which is why they live in the database bb
 * keeps under its data directory and never in a file inside this checkout.
 */
import type { Database } from "better-sqlite3";
import type { Feedback } from "./review.js";
import type { ViewThreads } from "./cleanup.js";
import { dismissLabelOf, isQuiet, itemThreads, usesNote, type Action, type Item, type View } from "./schema.js";
import { INLINE_REPLY_LABEL } from "./inline.js";

export const MIGRATIONS = [
  `CREATE TABLE views (
     id           INTEGER PRIMARY KEY AUTOINCREMENT,
     thread_id    TEXT NOT NULL,
     key          TEXT NOT NULL,
     body         TEXT NOT NULL,
     cwd          TEXT,
     published_at TEXT NOT NULL,
     UNIQUE (thread_id, key)
   )`,
  `CREATE TABLE item_states (
     view_id    INTEGER NOT NULL REFERENCES views(id) ON DELETE CASCADE,
     item_id    TEXT NOT NULL,
     state      TEXT NOT NULL,
     result     TEXT,
     updated_at TEXT NOT NULL,
     PRIMARY KEY (view_id, item_id)
   )`,
  // A visual review's images, copied at publish so the review keeps showing
  // what was proposed.
  `CREATE TABLE images (
     view_id  INTEGER NOT NULL REFERENCES views(id) ON DELETE CASCADE,
     item_id  TEXT NOT NULL,
     idx      INTEGER NOT NULL,
     mime     TEXT NOT NULL,
     data     BLOB NOT NULL,
     PRIMARY KEY (view_id, item_id, idx)
   )`,
  // Set when the user hides a view from above the composer; the next publish
  // under its key clears it, since that brings something new to look at.
  `ALTER TABLE views ADD COLUMN hidden_at TEXT`,
  // What each related entry's button did, by entry id, as JSON. The item's
  // own buttons leave it alone.
  `ALTER TABLE item_states ADD COLUMN related TEXT`,
  // When the user hid a view from above another thread's composer, one that
  // shows some of the view's items. Hiding it there leaves it in the thread
  // that published it, and the next publish shows it again.
  `CREATE TABLE linked_hidden (
     view_id   INTEGER NOT NULL REFERENCES views(id) ON DELETE CASCADE,
     thread_id TEXT NOT NULL,
     hidden_at TEXT NOT NULL,
     PRIMARY KEY (view_id, thread_id)
   )`,
  // Who hid the view: "user" from its archive button, "agent" from the CLI.
  // Only a view the user archived comes back when the thread's turn ends.
  `ALTER TABLE views ADD COLUMN hidden_by TEXT`,
];

/**
 * View migrations added after the pins' migrations, which run between
 * MIGRATIONS and these. bb records each statement by its place in the list,
 * so these go at the end, after PIN_MIGRATIONS.
 */
export const LATER_MIGRATIONS = [
  // Who dismissed an item and why, as JSON, when the agent did it with
  // `dismiss`. Null for the user's own Dismiss.
  `ALTER TABLE item_states ADD COLUMN dismissal TEXT`,
];

export type HiddenBy = "user" | "agent";

export type ItemState = "open" | "done" | "dismissed";

/** What the last action on an item did, shown on its card. */
export interface ActionResult {
  label: string;
  at: string;
  /** A thread the action opened. */
  threadId?: string;
  /** Another thread a message went to, instead of the one that published the view. */
  sentTo?: string;
  /** A command's exit code and the tail of its output. */
  exitCode?: number;
  output?: string;
  error?: string;
  /** The user changed the text before sending it. */
  edited?: boolean;
  /** The draft as sent, when the user changed it or typed it into a one-line field. */
  draft?: string;
  /** The push-back note the user sent with the button, when it used one. */
  note?: string;
  /** What a visual review sent back. */
  feedback?: Feedback;
}

export interface StoredImage {
  mime: string;
  data: Buffer;
}

/**
 * Set when the agent dismissed an item with `bb impromptu-ui dismiss`, because
 * a later round replaced it, the user answered it in chat, or the agent's work
 * made it moot. The card shows the reason so the user can tell why it closed.
 */
export interface Dismissal {
  by: "agent";
  reason: string;
  at: string;
}

export interface ItemRecord {
  state: ItemState;
  result: ActionResult | null;
  /** Why the agent dismissed it; absent when the user did, or it is not dismissed. */
  dismissal?: Dismissal;
  /** What each related entry's button did, by entry id. */
  related?: Record<string, ActionResult>;
  /** When the state or result last changed. */
  updatedAt?: string;
}

export interface StoredView {
  id: number;
  threadId: string;
  key: string;
  view: View;
  /** Where `publish` ran, the default directory for command actions. */
  cwd: string | null;
  publishedAt: string;
  /** When it was hidden from above the composer, until the next publish. */
  hiddenAt: string | null;
  /** Who hid it; null for a view hidden before this was recorded. */
  hiddenBy?: HiddenBy | null;
  items: Record<string, ItemRecord>;
}

export interface Store {
  publish(threadId: string, key: string, view: View, cwd: string | null, now: string): StoredView;
  get(id: number): StoredView | null;
  forThread(threadId: string): StoredView[];
  /** Views not hidden from above the composer, published at or after `since`. */
  shownSince(since: string): StoredView[];
  /** Views another thread published with items that show in this one, each narrowed to those items, newest first. */
  linkedTo(threadId: string): StoredView[];
  /** Sets an item's state and last result, leaving what its related entries' buttons did. */
  setItem(viewId: number, itemId: string, record: ItemRecord, now: string): StoredView | null;
  setRelated(viewId: number, itemId: string, entryId: string, result: ActionResult, now: string): StoredView | null;
  setHidden(viewId: number, hidden: boolean, now: string, by?: HiddenBy): StoredView | null;
  /** Replaces a view's items in place, keeping when it was published, so it keeps its place above the composer. */
  replaceView(viewId: number, view: View): StoredView | null;
  /** Hides a view from above a thread that shows some of its items, leaving it in the thread that published it. */
  setLinkedHidden(viewId: number, threadId: string, hidden: boolean, now: string): void;
  /** Replaces every image a view holds, as one publish's set. */
  putImages(viewId: number, images: Array<{ itemId: string; index: number } & StoredImage>): void;
  image(viewId: number, itemId: string, index: number): StoredImage | null;
  /** Every view, with the threads it shows in. */
  viewThreads(): ViewThreads[];
  /** Deletes views with their item states, images, and hidden marks. */
  remove(viewIds: number[]): void;
  /** Gives freed pages back to the disk once there are enough to be worth a VACUUM. Returns the bytes given back. */
  reclaim(): number;
}

/** Below this much free space, a VACUUM rewrites the file for too little. */
const RECLAIM_MIN_BYTES = 32 * 1024 * 1024;

/**
 * What an item is once one of its buttons went through. A failure leaves it
 * open to try again. A button marked `repeat`, or any button on an item whose
 * status the agent sets, leaves it open too: the agent finishes it.
 */
export function stateAfterAction(item: Item, action: Action, failed: boolean): ItemState {
  return failed || action.repeat === true || item.status !== undefined ? "open" : "done";
}

/**
 * The view's items with each agent-set status applied: complete is done,
 * anything else open. A dismissal, the user's or the agent's, stands, and the last
 * button's result stays on the item.
 */
export function applyStatus(view: View, items: Record<string, ItemRecord>): Record<string, ItemRecord> {
  const next = { ...items };
  for (const item of view.sections.flatMap((section) => section.items)) {
    if (item.status === undefined) continue;
    const record = items[item.id];
    if (record?.state === "dismissed") continue;
    next[item.id] = { ...record, state: item.status.complete ? "done" : "open", result: record?.result ?? null };
  }
  return next;
}

/**
 * Items this publish marks complete that ask the user something they never
 * answered: the item has buttons, none went through, the user did not dismiss
 * it, and it was not already complete. The card closes as done although the
 * user decided nothing, so the publish warns the agent. The user may have
 * answered in chat, which the plugin cannot see, so it is not refused.
 */
export function completedUnanswered(view: View, previous: StoredView | undefined): Item[] {
  const before = new Map(previous?.view.sections.flatMap((section) => section.items.map((item) => [item.id, item])));
  return view.sections.flatMap((section) =>
    section.items.filter((item) => {
      if (item.status?.complete !== true || item.actions.length === 0) return false;
      if (before.get(item.id)?.status?.complete === true) return false;
      const record = previous?.items[item.id];
      return record?.state !== "dismissed" && (record?.result ?? null) === null;
    }),
  );
}

/**
 * Items the user sent back with a note, such as Revise without `repeat`,
 * answered in their own words in an inline question's field, or sent a visual
 * review's feedback on, that this publish replaces with a new version: anything about the item other than
 * its status is different, such as its draft, summary, or a button's brief. The button closed the
 * card, and a publish keeps what the user did, so the new version would arrive
 * already done. It is a new question, so the publish reopens it. An item the
 * agent marks complete stays done.
 */
export function revisedAfterNote(view: View, previous: StoredView | undefined): Item[] {
  if (previous === undefined) return [];
  const before = new Map(previous.view.sections.flatMap((section) => section.items.map((item) => [item.id, item])));
  const content = ({ status: _status, ...rest }: Item) => JSON.stringify(rest);
  return view.sections.flatMap((section) =>
    section.items.filter((item) => {
      const record = previous.items[item.id];
      const old = before.get(item.id);
      if (record?.state !== "done" || record.result === null || old === undefined) return false;
      if (item.status?.complete === true) return false;
      if (record.result.label === INLINE_REPLY_LABEL && record.result.draft !== undefined) return content(item) !== content(old);
      // A visual review's feedback, a pick or a note, asks the agent for another round.
      if (record.result.feedback !== undefined) return content(item) !== content(old);
      const pressed = old.actions.find((action) => action.label === record.result!.label);
      return pressed !== undefined && usesNote(pressed) && content(item) !== content(old);
    }),
  );
}

/**
 * Items the user already answered or dismissed that this publish changes, and
 * that stay closed: the button they pressed sent no note, so the new version
 * keeps their answer. The agent may mean it as a new question, which would
 * never show, so the publish names each one. `reopened` is what
 * `revisedAfterNote` already reopened.
 */
export function changedButClosed(view: View, previous: StoredView | undefined, reopened: Item[]): Item[] {
  if (previous === undefined) return [];
  const before = new Map(previous.view.sections.flatMap((section) => section.items.map((item) => [item.id, item])));
  const content = ({ status: _status, ...rest }: Item) => JSON.stringify(rest);
  const skip = new Set(reopened.map((item) => item.id));
  return view.sections.flatMap((section) =>
    section.items.filter((item) => {
      const record = previous.items[item.id];
      const old = before.get(item.id);
      if (skip.has(item.id) || old === undefined || record === undefined || record.state === "open") return false;
      if (item.status?.complete === true) return false;
      return content(item) !== content(old);
    }),
  );
}

/**
 * The view as a thread sees it. The thread that published it sees all of it;
 * a thread its items name sees only those items, without the page map or the
 * compare grid, which lay out items it does not have.
 */
export function viewFor(stored: StoredView, threadId: string): StoredView {
  if (stored.threadId === threadId) return stored;
  const sections = stored.view.sections
    .map((section) => ({ ...section, items: section.items.filter((item) => item.thread === threadId) }))
    .filter((section) => section.items.length > 0);
  const kept = new Set(sections.flatMap((section) => section.items.map((item) => item.id)));
  const { map: _map, compare: _compare, ...view } = stored.view;
  return {
    ...stored,
    view: { ...view, sections },
    items: Object.fromEntries(Object.entries(stored.items).filter(([itemId]) => kept.has(itemId))),
  };
}

type ViewRow = {
  id: number;
  thread_id: string;
  key: string;
  body: string;
  cwd: string | null;
  published_at: string;
  hidden_at: string | null;
  hidden_by: string | null;
};

type StateRow = {
  item_id: string;
  state: ItemState;
  result: string | null;
  related: string | null;
  dismissal: string | null;
  updated_at: string;
};

export function createStore(db: Database): Store {
  function hydrate(row: ViewRow): StoredView {
    const view = JSON.parse(row.body) as View;
    const known = new Set(view.sections.flatMap((section) => section.items.map((item) => item.id)));
    const items: Record<string, ItemRecord> = {};
    for (const state of db
      .prepare("SELECT item_id, state, result, related, dismissal, updated_at FROM item_states WHERE view_id = ?")
      .all(row.id) as StateRow[]) {
      if (!known.has(state.item_id)) continue;
      items[state.item_id] = {
        state: state.state,
        result: state.result === null ? null : (JSON.parse(state.result) as ActionResult),
        ...(state.related === null ? {} : { related: JSON.parse(state.related) as Record<string, ActionResult> }),
        ...(state.dismissal === null || state.state !== "dismissed" ? {} : { dismissal: JSON.parse(state.dismissal) as Dismissal }),
        updatedAt: state.updated_at,
      };
    }
    return {
      id: row.id,
      threadId: row.thread_id,
      key: row.key,
      view,
      cwd: row.cwd,
      publishedAt: row.published_at,
      hiddenAt: row.hidden_at,
      hiddenBy: row.hidden_at === null ? null : (row.hidden_by as HiddenBy | null),
      items: applyStatus(view, items),
    };
  }

  function get(id: number): StoredView | null {
    const row = db.prepare("SELECT * FROM views WHERE id = ?").get(id) as ViewRow | undefined;
    return row === undefined ? null : hydrate(row);
  }

  return {
    publish(threadId, key, view, cwd, now) {
      // An upsert keeps the row id, so item states and any open tab that
      // names the view by id carry over to the new version.
      db.prepare(
        `INSERT INTO views (thread_id, key, body, cwd, published_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (thread_id, key) DO UPDATE SET body = excluded.body, cwd = excluded.cwd,
           published_at = excluded.published_at, hidden_at = NULL, hidden_by = NULL`,
      ).run(threadId, key, JSON.stringify(view), cwd, now);
      const row = db
        .prepare("SELECT * FROM views WHERE thread_id = ? AND key = ?")
        .get(threadId, key) as ViewRow;
      return hydrate(row);
    },

    get,

    shownSince(since) {
      return (
        db.prepare("SELECT * FROM views WHERE hidden_at IS NULL AND published_at >= ?").all(since) as ViewRow[]
      ).map(hydrate);
    },

    forThread(threadId) {
      return (
        db
          .prepare("SELECT * FROM views WHERE thread_id = ? ORDER BY published_at DESC, id DESC")
          .all(threadId) as ViewRow[]
      ).map(hydrate);
    },

    setItem(viewId, itemId, record, now) {
      if (get(viewId) === null) return null;
      db.prepare(
        `INSERT INTO item_states (view_id, item_id, state, result, dismissal, updated_at) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (view_id, item_id) DO UPDATE SET state = excluded.state,
           result = excluded.result, dismissal = excluded.dismissal, updated_at = excluded.updated_at`,
      ).run(
        viewId,
        itemId,
        record.state,
        record.result === null ? null : JSON.stringify(record.result),
        record.dismissal === undefined ? null : JSON.stringify(record.dismissal),
        now,
      );
      return get(viewId);
    },

    setRelated(viewId, itemId, entryId, result, now) {
      const stored = get(viewId);
      if (stored === null) return null;
      const related = { ...stored.items[itemId]?.related, [entryId]: result };
      db.prepare(
        `INSERT INTO item_states (view_id, item_id, state, result, related, updated_at) VALUES (?, ?, 'open', NULL, ?, ?)
         ON CONFLICT (view_id, item_id) DO UPDATE SET related = excluded.related, updated_at = excluded.updated_at`,
      ).run(viewId, itemId, JSON.stringify(related), now);
      return get(viewId);
    },

    linkedTo(threadId) {
      // The body is JSON, so a view naming the thread has its id in quotes.
      const rows = db
        .prepare("SELECT * FROM views WHERE thread_id != ? AND instr(body, ?) > 0 ORDER BY published_at DESC, id DESC")
        .all(threadId, JSON.stringify(threadId)) as ViewRow[];
      const hiddenAt = db.prepare("SELECT hidden_at FROM linked_hidden WHERE view_id = ? AND thread_id = ?");
      return rows.flatMap((row) => {
        const stored = viewFor(hydrate(row), threadId);
        if (stored.view.sections.length === 0) return [];
        const hidden = (hiddenAt.get(row.id, threadId) as { hidden_at: string } | undefined)?.hidden_at ?? null;
        // A publish since it was hidden brings something new to look at.
        return [{ ...stored, hiddenAt: hidden !== null && hidden >= stored.publishedAt ? hidden : null }];
      });
    },

    setLinkedHidden(viewId, threadId, hidden, now) {
      if (hidden) {
        db.prepare(
          `INSERT INTO linked_hidden (view_id, thread_id, hidden_at) VALUES (?, ?, ?)
           ON CONFLICT (view_id, thread_id) DO UPDATE SET hidden_at = excluded.hidden_at`,
        ).run(viewId, threadId, now);
      } else {
        db.prepare("DELETE FROM linked_hidden WHERE view_id = ? AND thread_id = ?").run(viewId, threadId);
      }
    },

    setHidden(viewId, hidden, now, by = "agent") {
      db.prepare("UPDATE views SET hidden_at = ?, hidden_by = ? WHERE id = ?").run(hidden ? now : null, hidden ? by : null, viewId);
      return get(viewId);
    },

    replaceView(viewId, view) {
      db.prepare("UPDATE views SET body = ? WHERE id = ?").run(JSON.stringify(view), viewId);
      return get(viewId);
    },

    putImages(viewId, images) {
      const insert = db.prepare("INSERT INTO images (view_id, item_id, idx, mime, data) VALUES (?, ?, ?, ?, ?)");
      db.transaction(() => {
        db.prepare("DELETE FROM images WHERE view_id = ?").run(viewId);
        for (const image of images) insert.run(viewId, image.itemId, image.index, image.mime, image.data);
      })();
    },

    viewThreads() {
      return (db.prepare("SELECT id, thread_id, body FROM views").all() as Array<Pick<ViewRow, "id" | "thread_id" | "body">>).map(
        (row) => ({ id: row.id, threads: [...new Set([row.thread_id, ...itemThreads(JSON.parse(row.body) as View)])] }),
      );
    },

    remove(viewIds) {
      const statements = ["linked_hidden", "item_states", "images", "views"].map((table) =>
        db.prepare(`DELETE FROM ${table} WHERE ${table === "views" ? "id" : "view_id"} = ?`),
      );
      db.transaction(() => {
        for (const id of viewIds) for (const statement of statements) statement.run(id);
      })();
    },

    reclaim() {
      const pageSize = db.pragma("page_size", { simple: true }) as number;
      const free = (db.pragma("freelist_count", { simple: true }) as number) * pageSize;
      const total = (db.pragma("page_count", { simple: true }) as number) * pageSize;
      if (free < RECLAIM_MIN_BYTES || free < total / 4) return 0;
      db.exec("VACUUM");
      db.pragma("wal_checkpoint(TRUNCATE)");
      return free;
    },

    image(viewId, itemId, index) {
      const row = db
        .prepare("SELECT mime, data FROM images WHERE view_id = ? AND item_id = ? AND idx = ?")
        .get(viewId, itemId, index) as StoredImage | undefined;
      return row ?? null;
    },
  };
}

/** Items still waiting on the user: not quiet, not done or dismissed. */
/** The items still waiting on the user. A quiet row has nothing to decide, so it is never open. */
export function openItems(stored: StoredView): Item[] {
  return stored.view.sections.flatMap((section) =>
    section.items.filter((item) => !isQuiet(stored.view, item) && (stored.items[item.id]?.state ?? "open") === "open"),
  );
}

export function openItemCount(stored: StoredView): number {
  return openItems(stored).length;
}

/**
 * Where an item stands, for the CLI and the agent reading it back. A quiet row
 * has no decision on it, so it reads as listed rather than open.
 */
export function describeItems(stored: StoredView): string[] {
  return stored.view.sections.flatMap((section) =>
    section.items.flatMap((item) => {
      if (isQuiet(stored.view, item)) return [`[listed] ${item.id}  ${item.title}`];
      const record = stored.items[item.id];
      const state = record?.state ?? "open";
      const result = record?.result;
      const dismissLabel = dismissLabelOf(stored.view, item);
      const detail =
        state === "dismissed" && record?.dismissal !== undefined
          ? `  (dismissed by you: ${record.dismissal.reason})`
          : state === "dismissed" && dismissLabel !== "Dismiss"
          ? `  (${dismissLabel})`
          : result === null || result === undefined
          ? ""
          : `  (${result.label}${result.note === undefined ? "" : `, note: "${result.note}"`}${result.edited ? (result.draft === undefined ? ", edited" : `, edited to "${result.draft}"`) : result.draft === undefined ? "" : `: "${result.draft}"`}${result.sentTo === undefined ? "" : `, sent to ${result.sentTo}`}${result.threadId === undefined ? "" : ` → ${result.threadId}`}${
              result.exitCode === undefined ? "" : `, exit ${result.exitCode}`
            }${result.error === undefined ? "" : `, failed: ${result.error}`}${
              result.feedback?.pick == null ? "" : `, picked ${item.variations[result.feedback.pick]?.label ?? result.feedback.pick}`
            })`;
      const related = Object.entries(record?.related ?? {}).map(
        ([entryId, entry]) => `    [related] ${entryId}  (${entry.label}${entry.sentTo === undefined ? "" : `, sent to ${entry.sentTo}`}${entry.error === undefined ? "" : `, failed: ${entry.error}`})`,
      );
      return [`[${state}] ${item.id}  ${item.title}${item.status === undefined ? "" : `  {${item.status.label}}`}${detail}`, ...related];
    }),
  );
}

/**
 * A card's title as compared across views: case, spacing, and closing
 * punctuation ignored, so "Pick a version" in round 5 matches "Pick a
 * version?" in round 4.
 */
export function normalizeTitle(title: string): string {
  return title.toLowerCase().replace(/\s+/g, " ").trim().replace(/[\s.?!:…]+$/, "");
}
