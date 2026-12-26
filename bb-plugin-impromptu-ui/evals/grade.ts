// Grades one sample: what the agent published, against what the case expects.
import type { EvalCase } from "./cases.ts";

export interface Call {
  args: string[];
  /** The view file's contents, for `publish`. */
  view?: string;
}

export function grade(c: EvalCase, calls: Call[]): { pass: boolean; why: string } {
  const cards = gradeCards(c, calls);
  if (cards !== null) return cards;
  return gradeView(c, calls);
}

/** Whether the turn closed the existing view's `closes` cards and left its `keeps` open; null when both hold. */
function gradeCards(c: EvalCase, calls: Call[]): { pass: boolean; why: string } | null {
  if (!c.existingView || (!c.closes?.length && !c.keeps?.length)) return null;
  const closed = closedCards(c.existingView.key, calls, allItems(JSON.parse(c.existingView.json)));
  const isClosed = (id: string) => closed.has(id) || closed.has("*");
  const left = (c.closes ?? []).filter((id) => !isClosed(id));
  if (left.length) return { pass: false, why: `left open: ${left.join(", ")}` };
  const wrong = (c.keeps ?? []).filter(isClosed);
  if (wrong.length) return { pass: false, why: `closed what still waits on the user: ${wrong.join(", ")}` };
  return null;
}

/**
 * Ids of the cards in the view under `key` that the calls closed, with "*"
 * for all of them. `existing` are the view's cards, so one a republish left
 * out or asks differently counts as closed.
 */
export function closedCards(key: string, calls: Call[], existing: ViewItem[] = []): Set<string> {
  const ids = existing.flatMap((item) => (item.id ? [item.id] : []));
  const titles = new Map(existing.map((item) => [item.id, item.title]));
  const closed = new Set<string>();
  const flag = (args: string[], name: string) => {
    const at = args.indexOf(`--${name}`);
    return at === -1 ? undefined : args[at + 1];
  };
  for (const call of calls) {
    const [tool, command, ...rest] = call.args;
    if (tool !== "impromptu-ui") continue;
    const callKey = flag(rest, "key");
    if (command === "dismiss") {
      if (rest.includes("--all")) {
        if (callKey === key) closed.add("*");
        continue;
      }
      if (callKey !== undefined && callKey !== key) continue;
      for (const [at, arg] of rest.entries()) {
        if (!arg.startsWith("--") && rest[at - 1] !== "--key" && rest[at - 1] !== "--reason") closed.add(arg);
      }
    } else if (command === "hide" && (callKey ?? "default") === key) {
      closed.add("*");
    } else if (command === "publish") {
      if (rest.some((arg, at) => arg === key && rest[at - 1] === "--replaces")) closed.add("*");
      if ((callKey ?? "default") === key && call.view) {
        try {
          const items = allItems(JSON.parse(call.view));
          for (const item of items) if (item.status?.complete && item.id) closed.add(item.id);
          // A card left out of the file is gone from the view, and one under
          // the same id with a new title replaces the question it asked.
          for (const id of ids) {
            const next = items.find((item) => item.id === id);
            if (next === undefined || next.title !== titles.get(id)) closed.add(id);
          }
        } catch {
          // Not JSON: gradeView says so.
        }
      }
    }
  }
  return closed;
}

function gradeView(c: EvalCase, calls: Call[]): { pass: boolean; why: string } {
  const publishes = calls.filter((call) => call.args[0] === "impromptu-ui" && call.args[1] === "publish" && call.view);
  if (c.expect === "any") return { pass: true, why: c.closes?.length ? "closed what it should" : "nothing required" };
  if (c.expect === "none") {
    return publishes.length === 0 ? { pass: true, why: "nothing published" } : { pass: false, why: "published a view" };
  }
  if (publishes.length === 0) return { pass: false, why: "no view published" };
  const last = publishes[publishes.length - 1];
  let view: { layout?: string; sections?: { items?: ViewItem[] }[] } = {};
  try {
    view = JSON.parse(last.view ?? "{}");
  } catch {
    return { pass: false, why: "published a file that is not JSON" };
  }
  if (c.expect === "inline" && view.layout !== "inline") {
    return { pass: false, why: `published with layout ${view.layout ?? "(default)"}, not inline` };
  }
  if (c.key) {
    const keyAt = last.args.indexOf("--key");
    const key = keyAt === -1 ? undefined : last.args[keyAt + 1];
    if (key !== c.key) return { pass: false, why: `published under key ${key ?? "(none)"}, not ${c.key}` };
  }
  const missing = (c.options ?? []).filter((option) => !choices(view).some((choice) => option.match.test(choice)));
  if (missing.length) return { pass: false, why: `missing ${missing.map((option) => option.label).join(", ")}` };
  const items = allItems(view);
  const open = (c.done ?? []).filter((title) => !items.some((item) => title.test(item.title ?? "") && item.status?.complete));
  if (open.length) return { pass: false, why: `not marked finished: ${open.map(String).join(", ")}` };
  return { pass: true, why: view.layout === "inline" ? "published inline" : "published a view" };
}

interface ViewItem {
  id?: string;
  title?: string;
  status?: { complete?: boolean };
  actions?: { label?: string; text?: string; command?: string }[];
}

function allItems(view: { sections?: { items?: ViewItem[] }[] }): ViewItem[] {
  return (view.sections ?? []).flatMap((section) => section.items ?? []);
}

/** Every question or card title, and every button's label, message, and command. */
function choices(view: { sections?: { items?: ViewItem[] }[] }): string[] {
  return allItems(view).flatMap((item) => [
    item.title ?? "",
    ...(item.actions ?? []).map((action) => [action.label, action.text, action.command].filter(Boolean).join(" ")),
  ]);
}
