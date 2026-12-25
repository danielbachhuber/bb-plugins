import { useState } from "react";

import type { ThreadView } from "./commander/types";
import { Lanes } from "./components/lanes";
import { NOW, THREADS } from "./thread-commander.fixtures";

export default { title: "thread-commander/Page" };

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

/** Every thread as a lane of its goal's stops, the most recent activity first, with the oldest question open as a chat beside the list. */
export const Lanes_ = () => <Page select="t1" />;
Lanes_.storyName = "Lanes";

/** A thread without a goal keeps its row, with its last line and no stops. */
export const WithoutGoals = () => <Page select="t6" />;
