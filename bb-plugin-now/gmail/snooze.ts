// Snoozing an email: Gmail's API cannot set Gmail's own snooze, so Snooze
// takes the threads out of the inbox under a label of their own, and a sync on
// the chosen day puts them back. This file decides which days the menu offers,
// when a snooze ends, and what a sync does with a snoozed thread. No I/O here.
import { addDaysTo, localDay, nextMonday } from "@danielbachhuber/bb-plugin-component-library/parse-day";

import { mergeItems } from "../now/items.js";
import type { NowList } from "../now/contract.js";
import type { Item } from "../now/types.js";
import { SOURCE_ID } from "./normalize.js";

/** The Gmail label a snoozed thread carries, so it can be found in Gmail while it is away. */
export const SNOOZE_LABEL = "Snoozed in Now";

/** The hour of the chosen day a snooze ends, as Gmail's own snooze does. */
export const WAKE_HOUR = 8;

/** How long a row that came back from a snooze sorts as new. */
export const WOKEN_KEEP_MS = 3 * 24 * 60 * 60 * 1000;

export interface SnoozeChoice {
  label: string;
  day: string;
}

/** The quick days: tomorrow, the coming Saturday, and next Monday. */
export function snoozeChoices(now: Date): SnoozeChoice[] {
  const today = localDay(now);
  const saturday = addDaysTo(today, ((6 - now.getDay() + 7) % 7) || 7);
  const choices = [
    { label: "Tomorrow", day: addDaysTo(today, 1) },
    { label: "This weekend", day: saturday },
    { label: "Next week", day: nextMonday(now) },
  ];
  // On a Friday the weekend is tomorrow, and on a Sunday next week is; a day is offered once.
  return choices.filter((choice, index) => choices.findIndex((other) => other.day === choice.day) === index);
}

/** Whether an email can be snoozed until `day`: a later day than today. */
export function canSnoozeTo(day: string, now: Date): boolean {
  return day > localDay(now);
}

/** When a snooze until `day` ends: that day at 8:00, local time. ISO 8601. */
export function wakeAt(day: string): string {
  const [year, month, date] = day.split("-").map(Number);
  return new Date(year!, month! - 1, date!, WAKE_HOUR).toISOString();
}

/** One snoozed Gmail thread. */
export interface Snooze {
  threadId: string;
  itemId: string;
  /** When it comes back. ISO 8601. */
  until: string;
  snoozedAt: string;
  /** When it came back, or null while it is still away. */
  wokeAt: string | null;
}

/** The snoozes that are still away and whose time has come. */
export function dueSnoozes(snoozes: readonly Snooze[], now: Date): Snooze[] {
  return snoozes.filter((snooze) => snooze.wokeAt === null && Date.parse(snooze.until) <= now.getTime());
}

export interface SnoozeOutcome {
  list: NowList;
  /** Threads a reply brought back before their day: their snooze is over. */
  replied: string[];
  /** Threads that came back earlier and are no longer worth remembering. */
  forget: string[];
}

/**
 * What a sync does with what it read, given the snoozes:
 *
 * - A row whose every thread is still snoozed is left out, for a search that
 *   reaches past the inbox ("is:unread") and still finds it.
 * - A snoozed thread with a message newer than the snooze has had a reply,
 *   which Gmail puts back in the inbox, so its snooze ends there.
 * - A row that came back from a snooze sorts as if its activity were the
 *   moment it came back, so it leads the emails, as Gmail's snooze does,
 *   for a few days or until it leaves the list.
 */
export function applySnoozes(list: NowList, snoozes: readonly Snooze[], now: Date): SnoozeOutcome {
  const byThread = new Map(snoozes.map((snooze) => [snooze.threadId, snooze]));
  const replied: string[] = [];
  const seen = new Set<string>();
  let hidden = 0;

  const items: Item[] = [];
  for (const item of list.items) {
    const threadIds = item.gmail?.threadIds ?? [];
    for (const threadId of threadIds) seen.add(threadId);
    const mine = threadIds.map((threadId) => byThread.get(threadId)).filter((snooze): snooze is Snooze => snooze !== undefined);
    if (mine.length === 0) {
      items.push(item);
      continue;
    }

    const away = mine.filter((snooze) => snooze.wokeAt === null);
    const answered = away.filter((snooze) => item.activityAt !== null && item.activityAt > snooze.snoozedAt);
    replied.push(...answered.map((snooze) => snooze.threadId));
    if (away.length === threadIds.length && answered.length === 0) {
      hidden++;
      continue;
    }

    const woke = mine.map((snooze) => snooze.wokeAt).filter((at): at is string => at !== null).sort().at(-1);
    items.push(woke !== undefined && (item.activityAt === null || woke > item.activityAt) ? { ...item, activityAt: woke } : item);
  }

  // A woken thread is forgotten once it leaves the list or has led it long enough,
  // but only when Gmail was read this time: a failed read says nothing about it.
  const gmailRead = list.sources.some((source) => source.id === SOURCE_ID && source.state === "ok");
  const forget = gmailRead
    ? snoozes
        .filter((snooze) => snooze.wokeAt !== null)
        .filter((snooze) => !seen.has(snooze.threadId) || now.getTime() - Date.parse(snooze.wokeAt!) > WOKEN_KEEP_MS)
        .map((snooze) => snooze.threadId)
    : [];

  return {
    list: {
      ...list,
      items: mergeItems([items]),
      sources: list.sources.map((source) =>
        source.id === SOURCE_ID && source.state === "ok" ? { ...source, count: source.count - hidden } : source,
      ),
    },
    replied,
    forget,
  };
}
