// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Goal, ThreadView } from "@/commander/types";
import { Lanes } from "./lanes";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const NOW = 1_800_000_000_000;
const goal: Goal = {
  text: "Export the widget list to CSV",
  done: 1,
  total: 3,
  stops: [
    { label: "Export built", state: "done", count: null },
    { label: "Tests pass", state: "todo", count: null },
    { label: "Findings addressed", state: "todo", count: { done: 2, total: 9 } },
  ],
  left: "~2 turns left",
};
const thread = (id: string, state: ThreadView["state"], minutesAgo: number, extra: Partial<ThreadView> = {}): ThreadView => ({
  id, title: `Thread ${id}`, project: "widgets", state, since: NOW - minutesAgo * 60_000, updatedAt: NOW - minutesAgo * 60_000,
  goal: null, cards: 0, lastLine: null, href: `/t/${id}`, ...extra,
});

let host: HTMLDivElement | null = null;
let root: ReturnType<typeof createRoot> | null = null;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  host = null;
});

function render(threads: ThreadView[], selectedId: string | null) {
  host = document.createElement("div");
  document.body.append(host);
  const renderChat = vi.fn((t: ThreadView) => <div data-testid="chat">{t.id}</div>);
  const onSelect = vi.fn();
  root = createRoot(host);
  act(() => root!.render(<Lanes threads={threads} now={NOW} selectedId={selectedId} onSelect={onSelect} renderChat={renderChat} />));
  return { host, onSelect };
}

const threads = [
  thread("a", "needs-you", 40, { goal, cards: 2, lastLine: "Should Page Up move 10%?" }),
  thread("b", "working", 1),
  thread("c", "failed", 5, { lastLine: "npm ci exited 1" }),
  ...Array.from({ length: 8 }, (_, i) => thread(`q${i}`, "idle", 900 + i)),
];

describe("Lanes", () => {
  it("draws a lane of stops for a thread with a goal, and the selected thread's chat", () => {
    const { host } = render(threads, "a");
    const stops = host.querySelector("[aria-label='Goal stops']")!;
    expect([...stops.querySelectorAll("li")].map((li) => li.textContent)).toEqual(["✓Export built", "Tests pass", "Findings addressed2/9"]);
    expect(host.textContent).toContain("No goal set");
    expect(host.textContent).toContain("2 cards");
    expect([...host.querySelectorAll("[data-testid=chat]")].map((c) => c.textContent)).toEqual(["a"]);
  });

  it("puts what needs you first and folds quiet threads", () => {
    const { host } = render(threads, null);
    const headings = [...host.querySelectorAll("h2")].map((h) => h.textContent);
    expect(headings).toEqual(["Waiting on you · 1", "Failed · 1", "Working · 1", "Quiet · 8"]);
    expect(host.textContent).toContain("Show 5 more quiet threads");
  });

  it("filters by state", () => {
    const { host } = render(threads, null);
    const failed = [...host.querySelectorAll("button")].find((b) => b.textContent?.startsWith("Failed"))!;
    act(() => failed.click());
    expect([...host.querySelectorAll("h2")].map((h) => h.textContent)).toEqual(["Failed · 1"]);
  });

  it("moves the selection with the arrow keys", () => {
    const { onSelect } = render(threads, "a");
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown" }));
    });
    expect(onSelect).toHaveBeenCalledWith("c");
  });
});
