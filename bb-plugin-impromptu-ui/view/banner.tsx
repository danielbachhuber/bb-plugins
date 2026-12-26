// A thread's view as a compact list right above the composer. Each row is one
// item: its title, badges, one line of summary, and a chevron. Clicking
// the row opens the item in the side panel with everything else, or goes to the
// thread the item is worked in when it has one elsewhere. A view with
// the "list" layout lives in the side panel instead, so here it is one row
// that previews it and opens it. Kept free of RPC so a story can render it
// with fixture props. An "inline" view is answered right here instead: each
// item is a question, with its buttons and a field for an answer of the
// user's own under it, and a green banner in their place once it is answered.
import { useState } from "react";
import { UrlLink } from "@get-bb/plugin-sdk/app";
import { Button, buttonVariants } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import { closingItem, fillTally, openBeforeClosing, stepsBefore } from "./closing.js";
import { answerText, inlineProgress, questions } from "./inline.js";
import { feedbackLabel } from "./review.js";
import { isQuiet, threadElsewhere, type Item } from "./schema.js";
import type { ItemRecord, StoredView } from "./store.js";
import { MeterBar, TONE_CLASS } from "./view-panel.js";

export interface ViewBannerProps {
  stored: StoredView;
  collapsed: boolean;
  onToggle: () => void;
  /** Dismisses the view: hides it from above the composer until the thread publishes again. */
  onHide: () => void;
  /** Which item has an action in flight. */
  busyItem: string | null;
  /** The item the side panel shows, highlighted here. */
  focusedItem: string | null;
  onOpenItem: (item: Item) => void;
  onGoToThread: (threadId: string) => void;
  /** Opens a "list" layout view in the side panel. */
  onOpenView: () => void;
  /** The thread showing the list. An item worked in another thread opens that thread instead of the side panel. */
  currentThreadId?: string;
  /** Presses one of an inline question's buttons, by its index in the item's actions. */
  onAnswer?: (item: Item, index: number) => void;
  /** Answers an inline question with what the user typed. */
  onReply?: (item: Item, text: string) => void;
  /** Reopens an inline question that was dismissed. */
  onRestore?: (item: Item) => void;
  /** The time the header counts how long ago it was published from, in epoch milliseconds. Defaults to the time of render. */
  now?: number;
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** How long ago a view was published, short enough for the header: "just now", "12m ago", "3h ago", "2d ago". */
export function publishedAgo(publishedAt: string, now: number): string {
  const elapsed = Math.max(0, now - Date.parse(publishedAt));
  if (Number.isNaN(elapsed)) return "";
  if (elapsed < MINUTE) return "just now";
  if (elapsed < HOUR) return `${Math.floor(elapsed / MINUTE)}m ago`;
  if (elapsed < DAY) return `${Math.floor(elapsed / HOUR)}h ago`;
  return `${Math.floor(elapsed / DAY)}d ago`;
}

/** One line of plain text from a markdown summary, for the row. */
export function firstLine(markdown: string): string {
  const line = markdown.split("\n").find((l) => l.trim() !== "") ?? "";
  return line
    .replace(/^\s*(?:[-*+]|\d+\.|>)\s*/, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[*_`]/g, "")
    .trim();
}

/** Open items in the order published, then done or dismissed ones, so what is left stays at the top. */
export function orderItems(stored: StoredView): Item[] {
  const items = stored.view.sections.flatMap((section) => section.items);
  const isOpen = (item: Item) => (stored.items[item.id]?.state ?? "open") === "open";
  return [...items.filter(isOpen), ...items.filter((item) => !isOpen(item))];
}

/**
 * The rows above the composer, grouped by section when the view titles any
 * of them. Sections are optional: a view with no titles is one untitled
 * group, as before. Within each group, open items come first. The closing
 * step is drawn under the rows instead, so it is in no group.
 */
export function rowGroups(stored: StoredView): Array<{ title: string; items: Item[] }> {
  const isOpen = (item: Item) => (stored.items[item.id]?.state ?? "open") === "open";
  const steps = (items: Item[]) => items.filter((item) => !item.closing);
  if (stored.view.sections.every((section) => section.title === "")) {
    return [{ title: "", items: steps(orderItems(stored)) }];
  }
  return stored.view.sections
    .map((section) => {
      const items = steps(section.items);
      return { title: section.title, items: [...items.filter(isOpen), ...items.filter((item) => !isOpen(item))] };
    })
    .filter((group) => group.items.length > 0);
}

/**
 * Each row's number: its place in the order published, counting every item
 * but the closing step, so a number stays put as rows move. None for a view
 * that turns numbering off.
 */
export function rowNumbers(stored: StoredView): Map<string, number> {
  if (!stored.view.numbered || stored.view.layout === "list") return new Map();
  const items = stored.view.sections.flatMap((section) => section.items).filter((item) => !item.closing);
  return new Map(items.map((item, index) => [item.id, index + 1]));
}

/** The items with a decision on them: every one but a list view's plain rows. */
export function decisionItems(stored: StoredView): Item[] {
  return stored.view.sections.flatMap((section) => section.items.filter((item) => !isQuiet(stored.view, item)));
}

/** Every item with a decision is done or dismissed. A view with none has nothing to finish. */
export function allHandled(stored: StoredView): boolean {
  const items = decisionItems(stored);
  return items.length > 0 && items.every((item) => (stored.items[item.id]?.state ?? "open") !== "open");
}

/**
 * Whether a view starts folded to its header: once everything in it is
 * handled, except an inline view, whose green answers are what to see.
 */
export function startsCollapsed(stored: StoredView): boolean {
  return stored.view.layout !== "inline" && allHandled(stored);
}

/**
 * The count beside the view's title. Once any item has an agent-set status,
 * the view is a piece of work in progress, so it counts what is complete;
 * otherwise it counts what is left to decide.
 */
export function progressLabel(stored: StoredView): string {
  // The closing step is what the count leads up to, not one of the things counted.
  const items = (stored.view.layout === "list" ? decisionItems(stored) : orderItems(stored)).filter((item) => !item.closing);
  if (items.length === 0) return "nothing to decide";
  const state = (item: Item) => stored.items[item.id]?.state ?? "open";
  if (items.some((item) => item.status !== undefined)) {
    return `${items.filter((item) => state(item) === "done").length} of ${items.length} complete`;
  }
  const open = items.filter((item) => state(item) === "open").length;
  return open === 0 ? `all ${items.length} handled` : `${open} of ${items.length} open`;
}

/**
 * A "list" layout view's one row above the composer: what is left to decide,
 * and under it what is on the list, each as names. The whole list is in the
 * side panel.
 */
export function listPreview(stored: StoredView): { deciding: string[]; listed: string[] } {
  const items = stored.view.sections.flatMap((section) => section.items);
  const state = (item: Item) => stored.items[item.id]?.state ?? "open";
  // What was added, as it was sent; what is left, as the skill wrote it.
  const name = (item: Item) => stored.items[item.id]?.result?.draft ?? (item.draft || item.title);
  return {
    deciding: items.filter((item) => !isQuiet(stored.view, item) && state(item) === "open").map(name),
    listed: items.filter((item) => isQuiet(stored.view, item) || state(item) === "done").map(name),
  };
}

function ListRow({ stored, onOpen }: { stored: StoredView; onOpen: () => void }) {
  const { deciding, listed } = listPreview(stored);
  return (
    <ul className="border-t border-border">
      <li className="flex items-center gap-2 px-3 py-1.5">
        <span className={cn("w-3 shrink-0 text-center text-xs", deciding.length === 0 ? "text-success" : "text-muted-foreground")} aria-hidden>
          {deciding.length === 0 ? "✓" : "○"}
        </span>
        <button type="button" className="min-w-0 flex-1 text-left" onClick={onOpen} title="Open in the side panel">
          <span className="block truncate text-sm text-foreground">{deciding.length === 0 ? "Nothing left to decide" : deciding.join(", ")}</span>
          {listed.length === 0 ? null : (
            <span className="block truncate text-xs text-muted-foreground">On the list: {listed.join(", ")}</span>
          )}
        </button>
        <Button size="sm" variant={deciding.length === 0 ? "ghost" : "default"} className="h-6 shrink-0 px-2 text-xs" onClick={onOpen}>
          Review
        </Button>
      </li>
    </ul>
  );
}

export function ViewBanner({
  stored,
  collapsed,
  onToggle,
  onHide,
  busyItem,
  focusedItem,
  onOpenItem,
  onGoToThread,
  onOpenView,
  currentThreadId,
  onAnswer,
  onReply,
  onRestore,
  now = Date.now(),
}: ViewBannerProps) {
  const list = stored.view.layout === "list";
  const inline = stored.view.layout === "inline";
  const closing = list ? undefined : closingItem(stored);
  const numbers = rowNumbers(stored);

  return (
    <div>
      <div className="flex items-center pr-1.5">
        <button type="button" className="flex min-w-0 flex-1 items-center gap-2 px-3 py-2 text-left" onClick={onToggle} aria-expanded={!collapsed}>
          <span className="text-xs text-muted-foreground">{collapsed ? "▸" : "▾"}</span>
          {/* The title gives way first, so a long one never hides how much is left. */}
          <span className="flex min-w-0 flex-1 items-baseline text-sm">
            <b className="min-w-0 truncate font-medium text-foreground">{stored.view.title}</b>
            <span className="shrink-0 whitespace-pre text-muted-foreground"> · {inline ? inlineProgress(stored) : progressLabel(stored)}</span>
            <span className="shrink-0 whitespace-pre text-muted-foreground" title={`Published ${new Date(stored.publishedAt).toLocaleString()}`}>
              {" · "}
              {publishedAgo(stored.publishedAt, now)}
            </span>
          </span>
        </button>
        <button
          type="button"
          className="flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-state-hover hover:text-foreground"
          onClick={onHide}
          aria-label="Dismiss"
          title="Dismiss: hide until this thread publishes again"
        >
          <Icon name="Archive" className="size-4" />
        </button>
      </div>
      {collapsed ? null : inline ? (
        <div className="divide-y divide-border border-t border-border">
          {questions(stored).map((item) => (
            <InlineQuestion
              key={item.id}
              stored={stored}
              item={item}
              busy={busyItem === item.id}
              onAnswer={(index) => onAnswer?.(item, index)}
              onReply={(text) => onReply?.(item, text)}
              onRestore={onRestore === undefined ? undefined : () => onRestore(item)}
            />
          ))}
        </div>
      ) : list ? (
        <ListRow stored={stored} onOpen={onOpenView} />
      ) : (
        <ul className="max-h-72 overflow-y-auto border-t border-border">
          {rowGroups(stored).map((group, g) => [
            group.title === "" ? null : (
              <li
                key={`section-${g}`}
                className="border-b border-border bg-muted/40 px-3 pb-1 pt-1.5 text-[11px] font-medium uppercase tracking-wide text-muted-foreground"
              >
                {group.title}
              </li>
            ),
            ...group.items.map((item) => {
            const record = stored.items[item.id];
            const state = record?.state ?? "open";
            const result = record?.result;
            const failed = result?.error !== undefined || (result?.exitCode !== undefined && result.exitCode !== 0);
            const summary = firstLine(item.summary);
            const elsewhere = threadElsewhere(item, currentThreadId);
            const open = () => (elsewhere === null ? onOpenItem(item) : onGoToThread(elsewhere));
            return (
              <li
                key={item.id}
                className={cn(
                  "group flex items-center gap-2 border-b border-border px-3 py-1.5 last:border-0",
                  focusedItem === item.id && "bg-state-active",
                  state === "dismissed" && "opacity-50",
                )}
              >
                <span
                  className={cn(
                    "shrink-0 text-center text-xs tabular-nums",
                    numbers.size === 0 ? "w-3" : "w-4",
                    failed ? "text-destructive" : state === "done" ? "text-success" : "text-muted-foreground",
                    state === "dismissed" && numbers.size > 0 && "line-through",
                  )}
                  aria-hidden
                >
                  {failed ? "!" : state === "done" ? "✓" : (numbers.get(item.id) ?? (state === "dismissed" ? "–" : "○"))}
                </span>
                <button type="button" className="min-w-0 flex-1 text-left" onClick={open} title={elsewhere === null ? "Open in the side panel" : "Open its thread"}>
                  <span className="flex min-w-0 items-baseline gap-2">
                    <span className="truncate text-sm text-foreground">{item.title}</span>
                    {item.status === undefined ? null : (
                      <span className={cn("shrink-0 rounded border px-1 text-[10px]", TONE_CLASS[item.status.tone])}>{item.status.label}</span>
                    )}
                    {item.badges.slice(0, 2).map((badge) => (
                      <span key={badge.label} className={cn("shrink-0 rounded border px-1 text-[10px]", TONE_CLASS[badge.tone])}>
                        {badge.label}
                      </span>
                    ))}
                    {item.meter === undefined ? null : (
                      <span className="ml-auto">
                        <MeterBar meter={item.meter} />
                      </span>
                    )}
                  </span>
                  {failed || state !== "open" || summary ? (
                    <span className="block truncate text-xs text-muted-foreground">
                      {failed
                        ? `${result!.label} failed`
                        : state === "dismissed" && record?.dismissal !== undefined
                          ? dismissedText(record)
                        : state === "done" && result?.feedback
                          ? feedbackLabel(item, result.feedback)
                          : state === "done" && result && item.status === undefined
                            ? result.label
                            : summary}
                    </span>
                  ) : null}
                </button>
                {elsewhere !== null ? (
                  <Button size="sm" variant="ghost" className="h-6 shrink-0 px-2 text-xs" onClick={open}>
                    <Icon name="SideChat" aria-hidden />
                    Open thread
                  </Button>
                ) : state !== "open" ? (
                  result?.threadId ? (
                    <Button size="sm" variant="ghost" className="h-6 shrink-0 px-2 text-xs" onClick={() => onGoToThread(result.threadId!)}>
                      Go to thread
                    </Button>
                  ) : null
                ) : (
                  // Always opens the item: nothing runs from the list, so every
                  // action is taken with its details, draft, or command in view.
                  // Quiet, since the whole row opens it too: the titles are what to read.
                  busyItem === item.id ? (
                    <span className="shrink-0 text-xs text-muted-foreground">Working…</span>
                  ) : (
                    <OpenChevron label={`Review ${item.title}`} strong={focusedItem === item.id} onClick={() => onOpenItem(item)} />
                  )
                )}
              </li>
            );
            }),
          ])}
        </ul>
      )}
      {collapsed || closing === undefined ? null : (
        <ClosingRow stored={stored} item={closing} focused={focusedItem === closing.id} wide={numbers.size > 0} onOpen={() => onOpenItem(closing)} />
      )}
    </div>
  );
}

/**
 * The closing step under the rows: what it is, and either how many items are
 * left before it or what was done with them. Muted until it is ready.
 */
function ClosingRow({ stored, item, focused, wide, onOpen }: { stored: StoredView; item: Item; focused: boolean; wide: boolean; onOpen: () => void }) {
  const state = stored.items[item.id]?.state ?? "open";
  const left = openBeforeClosing(stored);
  const ready = left === 0;
  const before = stepsBefore(stored).length;
  return (
    <div className={cn("group flex items-center gap-2 border-t border-border px-3 py-1.5", focused && "bg-state-active")}>
      <span className={cn("shrink-0 text-center text-xs", wide ? "w-4" : "w-3", state === "done" ? "text-success" : "text-muted-foreground")} aria-hidden>
        {state === "done" ? "✓" : "→"}
      </span>
      <button type="button" className="min-w-0 flex-1 text-left" onClick={onOpen} title="Open in the side panel">
        <span className="flex min-w-0 items-baseline gap-2">
          <span className="shrink-0 text-xs font-medium text-muted-foreground">Then</span>
          <span className={cn("truncate text-sm", ready && state === "open" ? "text-foreground" : "text-muted-foreground")}>{item.title}</span>
        </span>
        <span className="block truncate text-xs text-muted-foreground">
          {state === "done"
            ? (stored.items[item.id]?.result?.label ?? "Done")
            : ready
              ? fillTally(firstLine(item.summary) || "Everything above is handled.", stored)
              : `After the ${left} of ${before} still open above`}
        </span>
      </button>
      {state !== "open" ? null : <OpenChevron label={`Review ${item.title}`} strong={focused || ready} onClick={onOpen} />}
    </div>
  );
}

/** A row's way into the side panel: a chevron that darkens on hover and on the row the panel shows. */
function OpenChevron({ label, strong, onClick }: { label: string; strong: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-label={label}
      title="Open in the side panel"
      onClick={onClick}
      className={cn(
        "flex size-6 shrink-0 items-center justify-center rounded-md hover:bg-state-hover hover:text-foreground group-hover:text-foreground",
        strong ? "text-foreground" : "text-muted-foreground/60",
      )}
    >
      <Icon name="ChevronRight" className="size-4" aria-hidden />
    </button>
  );
}

/**
 * One question of an inline view: the question, then its buttons and a field
 * for an answer of the user's own; once answered, a green banner with the
 * answer in their place. A failed send shows red over the buttons, which stay
 * so the user can try again.
 */
function InlineQuestion({
  stored,
  item,
  busy,
  onAnswer,
  onReply,
  onRestore,
}: {
  stored: StoredView;
  item: Item;
  busy: boolean;
  onAnswer: (index: number) => void;
  onReply: (text: string) => void;
  onRestore?: () => void;
}) {
  const [text, setText] = useState("");
  const record = stored.items[item.id];
  const result = record?.result ?? null;
  const answered = record?.state === "done" && result !== null;
  const dismissed = record?.state === "dismissed";
  const failed = result?.error !== undefined;
  const reply = () => {
    if (text.trim() !== "" && !busy) onReply(text.trim());
  };
  return (
    <div className="flex flex-col gap-1.5 px-3 py-2">
      <span className="text-sm text-foreground">{item.title}</span>
      {dismissed ? (
        // Closed without an answer: by the user, or by the agent once a later
        // round, a reply in chat, or its own work settled it. Restore asks again.
        <div role="status" className="flex items-baseline gap-2 rounded-md border border-border bg-muted/40 px-3 py-2 text-sm text-muted-foreground">
          <span aria-hidden>–</span>
          <span className="min-w-0 flex-1 truncate">{dismissedText(record)}</span>
          {onRestore === undefined ? null : (
            <button type="button" className="shrink-0 text-xs underline-offset-2 hover:text-foreground hover:underline" disabled={busy} onClick={onRestore}>
              Restore
            </button>
          )}
        </div>
      ) : answered ? (
        <div role="status" className="flex items-baseline gap-2 rounded-md border border-success/40 bg-success/10 px-3 py-2 text-sm">
          <span className="font-medium text-success" aria-hidden>
            ✓
          </span>
          <span className="min-w-0 flex-1 truncate font-medium text-foreground">{answerText(result)}</span>
          <span className="shrink-0 text-xs text-muted-foreground">Sent {sentAt(result.at)}</span>
        </div>
      ) : (
        <>
          {failed ? (
            <div role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm">
              <span className="font-medium text-foreground">{answerText(result)}</span>
              <span className="text-muted-foreground"> didn't send: </span>
              <span className="text-destructive">{result.error}</span>
            </div>
          ) : null}
          <div className="flex flex-wrap gap-1.5">
            {item.actions.map((action, index) => {
              // A native button, since bb's Button leaves out the title that shows each answer's detail.
              const look = buttonVariants({ size: "sm", variant: action.type !== "link" && action.primary ? "default" : "outline", className: "h-7 px-2.5 text-xs" });
              return action.type === "link" ? (
                <UrlLink key={index} href={action.url} className={look} title={action.detail}>
                  {action.label}
                </UrlLink>
              ) : (
                <button key={index} type="button" className={look} title={action.detail} disabled={busy} onClick={() => onAnswer(index)}>
                  {action.label}
                </button>
              );
            })}
          </div>
          <form
            className="flex items-center gap-1.5"
            onSubmit={(event) => {
              event.preventDefault();
              reply();
            }}
          >
            <input
              className="h-7 min-w-0 flex-1 rounded-md border border-input bg-transparent px-2 text-xs text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              placeholder="Something else…"
              aria-label={`Answer "${item.title}" in your own words`}
              value={text}
              disabled={busy}
              onChange={(event) => setText(event.target.value)}
            />
            {text.trim() === "" ? null : (
              <Button type="submit" size="sm" variant="outline" className="h-7 px-2.5 text-xs" disabled={busy}>
                Send
              </Button>
            )}
          </form>
        </>
      )}
    </div>
  );
}

/** What a dismissed card says in place of its buttons: the agent's reason when it closed the card. */
export function dismissedText(record: ItemRecord | undefined): string {
  return record?.dismissal === undefined ? "Dismissed" : `Dismissed: ${record.dismissal.reason}`;
}

/** "9:41 AM" today, "Mar 12" before today. */
function sentAt(at: string): string {
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return "";
  return date.toDateString() === new Date().toDateString()
    ? date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
    : date.toLocaleDateString([], { month: "short", day: "numeric" });
}
