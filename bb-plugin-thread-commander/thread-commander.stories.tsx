import { useState } from "react";

import type { Goal, Stop, ThreadView } from "./commander/types";
import { Lanes } from "./components/lanes";

export default { title: "thread-commander/Page" };

const NOW = 1_800_000_000_000;
const MIN = 60_000;

const stops = (spec: [string, Stop["state"], [number, number]?][]): Stop[] =>
  spec.map(([label, state, count]) => ({ label, state, count: count ? { done: count[0], total: count[1] } : null }));
const goal = (text: string, list: Stop[], left: string | null = null): Goal => ({
  text,
  stops: list,
  done: list.filter((s) => s.state === "done" || s.state === "dropped").length,
  total: list.length,
  left,
});

function thread(id: string, title: string, project: string, state: ThreadView["state"], minutesAgo: number, extra: Partial<ThreadView> = {}): ThreadView {
  const at = NOW - minutesAgo * MIN;
  return { id, title, project, state, since: at, updatedAt: at, goal: null, cards: 0, lastLine: null, href: `/t/${id}`, ...extra };
}

const THREADS: ThreadView[] = [
  thread("t1", "Dev #812: rebuild the gadget slider with keyboard steps", "widgets", "needs-you", 14, {
    goal: goal("The slider moves by keyboard", stops([["Arrow keys move in 5% steps", "done"], ["Page Up and Page Down decided", "current"], ["Tests pass", "todo"], ["PR open with checks passing", "todo"]]), "~2 turns left"),
    cards: 2,
    lastLine: "Should Page Up move 10% or jump to the next labelled stop?",
  }),
  thread("t2", "Redesign the gadget sweep page", "gadgets", "needs-you", 3, {
    goal: goal("A sweep page you can scan in one look", stops([["Framing agreed", "done"], ["Design picked from round 2", "current"], ["Built on real data", "todo"], ["Refined on your feedback", "todo"]])),
    cards: 4,
    lastLine: "Round 2 is above the composer: pick one of four layouts.",
  }),
  thread("t3", "Review #7571: bump the storybook group", "widgets", "failed", 8, {
    goal: goal("The storybook bump is assessed and merged", stops([["Assessment drafted", "todo"], ["Comment posted on your go-ahead", "todo"], ["Merged", "todo"]])),
    lastLine: "npm ci exited 1: peer dependency conflict on react",
  }),
  thread("t4", "Fill the Review tab with findings from the last three audit runs", "widgets", "unread", 12, {
    goal: goal("The Review tab lists every audit finding", stops([["Findings grouped", "done"], ["High findings addressed", "done", [3, 3]], ["Medium findings addressed", "current", [4, 9]]])),
    lastLine: "14 findings grouped into 4 sections; 4 of 9 medium ones fixed.",
  }),
  thread("t5", "Make widget sizing accessible to screen readers", "widgets", "working", 1, {
    goal: goal("Screen readers announce every widget size", stops([["Every control labelled", "done"], ["Tests pass", "current"], ["PR open with checks passing", "todo"]]), "~1 turn left"),
    lastLine: "Running npm test -- sizing (41 of 118 passed)",
  }),
  thread("t6", "Refine #7334: run the end-to-end suite against Postgres", "widgets", "working", 2, { lastLine: "spec/billing.e2e.ts: 18 of 22 passed so far" }),
  thread("t7", "Write the docs for the widget sizing API", "docs", "idle", 70, {
    goal: goal("docs/sizing.md covers every sizing option", stops([["Draft written", "done"], ["Examples run", "done"], ["Refined on your feedback", "todo"]])),
    lastLine: "The draft is in docs/sizing.md, with three examples that run.",
  }),
  thread("t8", "Research automatic merge conflict resolution", "gadgets", "idle", 130, { lastLine: "Wrote the research notes to notes/merge.md" }),
  thread("t9", "Centralize gadget data syncing", "gadgets", "idle", 60 * 26, {
    goal: goal("One sync loop for every gadget", stops([["Loops mapped", "done"], ["Three of four merged", "done"], ["Upload loop merged", "todo"], ["PR open with checks passing", "todo"]])),
    lastLine: "Waiting for review.",
  }),
  thread("t10", "Review #7556: bump ai from 7.0.161 to 7.0.170", "widgets", "idle", 60 * 30, { lastLine: "Approved." }),
  thread("t11", "Sketch the widget pricing page", "widgets", "idle", 60 * 50, { lastLine: "Left two options in the drafts folder." }),
  thread("t12", "Tidy the gadget changelog", "gadgets", "idle", 60 * 75, { lastLine: "Pushed." }),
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

function Page({ select, threads = THREADS }: { select: string | null; threads?: ThreadView[] }) {
  const [selectedId, setSelectedId] = useState(select);
  return (
    <div className="h-[900px] bg-background">
      <Lanes threads={threads} now={NOW} selectedId={selectedId} onSelect={setSelectedId} renderChat={(t) => <ChatStandIn thread={t} />} />
    </div>
  );
}

/** Every thread as a lane of its goal's stops, sorted by what needs you, with the oldest question open as a chat beside the list. */
export const Lanes_ = () => <Page select="t1" />;
Lanes_.storyName = "Lanes";

/** A thread without a goal keeps its row, with its last line and no stops. Quiet threads fold behind "Show more". */
export const WithoutGoals = () => <Page select="t6" />;
