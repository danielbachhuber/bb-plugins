import { useState } from "react";

import type { ThreadView, Zoom } from "./commander/types";
import { Fisheye } from "./components/fisheye";

export default { title: "thread-commander/Page" };

const NOW = 1_800_000_000_000;
const MIN = 60_000;

function thread(id: string, title: string, project: string, state: ThreadView["state"], minutesAgo: number, extra: Partial<ThreadView> = {}): ThreadView {
  const at = NOW - minutesAgo * MIN;
  return { id, title, project, state, since: at, updatedAt: at, goal: null, cards: 0, lastLine: null, href: `/t/${id}`, ...extra };
}

const THREADS: ThreadView[] = [
  thread("t1", "Dev #812: rebuild the gadget slider with keyboard steps", "widgets", "needs-you", 14, {
    goal: { done: 1, total: 3, label: "1 of 3 · Slider moves by keyboard" },
    cards: 2,
    lastLine: "Should Page Up move 10% or jump to the next labelled stop?",
  }),
  thread("t2", "Redesign the gadget sweep page", "gadgets", "needs-you", 3, {
    goal: { done: 1, total: 4, label: "1 of 4 · Round 1 mocked up" },
    cards: 4,
    lastLine: "Round 2 is above the composer: pick one of four layouts.",
  }),
  thread("t3", "Review #7571: bump the storybook group", "widgets", "failed", 8, {
    lastLine: "npm ci exited 1: peer dependency conflict on react",
  }),
  thread("t4", "Fill the Review tab with findings from the last three audit runs", "widgets", "unread", 12, {
    goal: { done: 3, total: 3, label: "3 of 3 · Review tab lists findings" },
    lastLine: "Done. 14 findings grouped into 4 sections.",
  }),
  thread("t5", "Make widget sizing accessible to screen readers", "widgets", "working", 1, {
    goal: { done: 2, total: 4, label: "2 of 4 · Slider labelled" },
    lastLine: "Running npm test -- sizing (41 of 118 passed)",
  }),
  thread("t6", "Refine #7334: run the end-to-end suite against Postgres", "widgets", "working", 2, {
    lastLine: "spec/billing.e2e.ts: 18 of 22 passed so far",
  }),
  thread("t7", "Write the docs for the widget sizing API", "docs", "working", 1, { lastLine: "Editing docs/sizing.md" }),
  thread("t8", "Research automatic merge conflict resolution", "gadgets", "idle", 70, { lastLine: "Wrote the research notes to notes/merge.md" }),
  thread("t9", "Review #7573: bump the typescript-eslint group", "widgets", "idle", 130, { lastLine: "Approved and merged." }),
  thread("t10", "Centralize gadget data syncing", "gadgets", "idle", 300, {
    goal: { done: 2, total: 3, label: "2 of 3 · One sync loop" },
    lastLine: "Waiting for review.",
  }),
  thread("t11", "Check for an issue about preparing docs", "docs", "idle", 60 * 26, { lastLine: "No matching issue found." }),
  thread("t12", "Review #7556: bump ai from 7.0.161 to 7.0.170", "widgets", "idle", 60 * 30, { lastLine: "Approved." }),
  thread("t13", "Sketch the widget pricing page", "widgets", "idle", 60 * 50, { lastLine: "Left two options in the drafts folder." }),
  thread("t14", "Tidy the gadget changelog", "gadgets", "idle", 60 * 75, { lastLine: "Pushed." }),
];

// A stand-in for bb's ThreadChat, which needs a running server.
function ChatStandIn({ thread: t }: { thread: ThreadView }) {
  return (
    <div className="flex h-full flex-col gap-3 p-4 text-sm">
      <div className="ml-auto max-w-[70%] rounded-lg bg-muted px-3 py-2">Rebuild the slider so it moves by keyboard.</div>
      <div className="text-muted-foreground">Read components/slider.tsx · Edited components/slider.tsx (+42 −9)</div>
      <div>Arrow keys now move the slider in 5% steps. Two ways Page Up could behave:</div>
      <ol className="list-decimal pl-6">
        <li>Move 10%</li>
        <li>Jump to the next labelled stop</li>
      </ol>
      <div>{t.lastLine}</div>
      <div className="mt-auto rounded-lg border border-border p-3 text-muted-foreground">Reply…</div>
    </div>
  );
}

function Page({ zoom: initialZoom, focus }: { zoom: Zoom; focus: string }) {
  const [focusId, setFocusId] = useState(focus);
  const [zoom, setZoom] = useState<Zoom>(initialZoom);
  return (
    <div className="h-[900px] overflow-auto bg-background">
      <Fisheye
        threads={THREADS}
        now={NOW}
        focusId={focusId}
        onFocus={setFocusId}
        zoom={zoom}
        onZoom={setZoom}
        renderChat={(t) => <ChatStandIn thread={t} />}
      />
    </div>
  );
}

/** Threads sorted by what needs you, with the oldest question open as a chat; nearby threads show their last line and quiet ones fold into a count. */
export const Cards = () => <Page zoom="cards" focus="t1" />;

/** Zoomed out to Overview: one line per thread, the threads that need you as strips, and no chat. */
export const Overview = () => <Page zoom="overview" focus="t1" />;

