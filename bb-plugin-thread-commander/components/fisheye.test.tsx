// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ThreadView } from "@/commander/types";
import { Fisheye, goalCount } from "./fisheye";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const NOW = 1_800_000_000_000;
const thread = (id: string, state: ThreadView["state"], minutesAgo: number): ThreadView => ({
  id, title: `Thread ${id}`, project: "widgets", state, since: NOW - minutesAgo * 60_000, updatedAt: NOW - minutesAgo * 60_000,
  goal: null, cards: 0, lastLine: null, href: `/t/${id}`,
});

let host: HTMLDivElement | null = null;
afterEach(() => {
  host?.remove();
  host = null;
});

function render(threads: ThreadView[], focusId: string | null, zoom: "overview" | "cards" | "live") {
  host = document.createElement("div");
  document.body.append(host);
  const renderChat = vi.fn((t: ThreadView) => <div data-testid="chat">{t.id}</div>);
  const onFocus = vi.fn();
  const onZoom = vi.fn();
  const root = createRoot(host);
  act(() => root.render(<Fisheye threads={threads} now={NOW} focusId={focusId} onFocus={onFocus} zoom={zoom} onZoom={onZoom} renderChat={renderChat} />));
  return { host, renderChat, onFocus, onZoom, unmount: () => act(() => root.unmount()) };
}

describe("Fisheye", () => {
  const threads = [thread("a", "needs-you", 40), thread("b", "working", 1), thread("c", "failed", 5), ...Array.from({ length: 20 }, (_, i) => thread(`q${i}`, "idle", 900 + i))];

  it("mounts one chat", () => {
    const { host, unmount } = render(threads, "b", "cards");
    const chats = host.querySelectorAll("[data-testid=chat]");
    expect([...chats].map((c) => c.textContent)).toEqual(["b"]);
    unmount();
  });

  it("mounts no chat at Overview", () => {
    const { host, unmount } = render(threads, "b", "overview");
    expect(host.querySelectorAll("[data-testid=chat]")).toHaveLength(0);
    unmount();
  });

  it("focuses the top thread when none is chosen", () => {
    const { host, unmount } = render(threads, null, "cards");
    expect(host.querySelector("[data-testid=chat]")?.textContent).toBe("a");
    unmount();
  });

  it("opens a clicked row at Cards from Overview", () => {
    const { host, onFocus, onZoom, unmount } = render(threads, "b", "overview");
    const row = [...host.querySelectorAll("button")].find((b) => b.textContent?.includes("Thread c"));
    act(() => row?.click());
    expect(onFocus).toHaveBeenCalledWith("c");
    expect(onZoom).toHaveBeenCalledWith("cards");
    unmount();
  });

  it("keeps the zoom when a row is clicked at Live", () => {
    const { host, onFocus, onZoom, unmount } = render(threads, "b", "live");
    const row = [...host.querySelectorAll("button")].find((b) => b.textContent?.includes("Thread a"));
    act(() => row?.click());
    expect(onFocus).toHaveBeenCalledWith("a");
    expect(onZoom).not.toHaveBeenCalled();
    unmount();
  });

  it("reads Tokenomics' grouped count from its label", () => {
    expect(goalCount({ done: 0, total: 3, label: "6 of 30 · Critical issues addressed" })).toBe("6/30");
    expect(goalCount({ done: 1, total: 3, label: "Exploring" })).toBe("1/3");
  });
});
