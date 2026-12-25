// bb-plugin-thread-commander app: one page with every thread as a lane of its
// goal's stops, sorted by what needs you, with the selected thread open as
// bb's live chat beside the list.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { definePluginApp, experimental_useSidebarThreads, ThreadChat, useRealtime, useRpc } from "@get-bb/plugin-sdk/app";

import { CHANGED } from "./commander/channel";
import { NO_EXTRAS, toThreadViews, type Extras } from "./commander/derive";
import { nextFocus, rankThreads } from "./commander/sort";
import { Lanes } from "./components/lanes";
import { SidebarLink } from "./components/sidebar-link";
import type { rpcContract } from "./contract";

// The last result, kept across visits so the page draws in its final order at once.
let lastExtras: Extras | null = null;

/** Goals, cards, and last lines from the server, refetched when any thread's turn changes. Null until the first answer. */
function useExtras(threadIds: readonly string[]): Extras | null {
  const rpc = useRpc<typeof rpcContract>();
  const [extras, setExtras] = useState<Extras | null>(lastExtras);
  const key = [...threadIds].sort().join(",");
  const refetch = useCallback(() => {
    if (key === "") return;
    const settle = (value: Extras) => {
      lastExtras = value;
      setExtras(value);
    };
    // A failed lookup still lets the page draw, without goals and cards.
    rpc.call("extras", { threadIds: key.split(",") }).then(settle, () => settle(lastExtras ?? NO_EXTRAS));
  }, [rpc, key]);
  useEffect(refetch, [refetch]);
  useRealtime(CHANGED, refetch);
  return extras;
}

/** "now" that ticks each minute, so ages stay current without a refetch. */
function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

function CommanderPage() {
  const state = experimental_useSidebarThreads();
  const activeIds = useMemo(() => state.threads.filter((t) => !t.isHidden && !t.isArchived).map((t) => t.id), [state.threads]);
  const extras = useExtras(activeIds);
  const now = useNow();
  const [focusId, setFocusId] = useState<string | null>(null);

  const threads = useMemo(() => {
    const names = Object.fromEntries(state.projects.map((p) => [p.id, p.name]));
    return toThreadViews(state.threads, names, extras ?? NO_EXTRAS, now);
  }, [state.threads, state.projects, extras, now]);

  // Open the oldest question first, until you pick a thread yourself.
  useEffect(() => {
    if (focusId === null && threads.length > 0) setFocusId(nextFocus(rankThreads(threads, Date.now()), null));
  }, [threads, focusId]);

  // After you answer the focused thread, move on to the next one waiting.
  const lastState = useRef<{ id: string | null; state: string | null }>({ id: null, state: null });
  useEffect(() => {
    const focused = threads.find((t) => t.id === focusId) ?? null;
    const before = lastState.current;
    if (focused && before.id === focused.id && before.state === "needs-you" && focused.state === "working") {
      setFocusId(nextFocus(rankThreads(threads, Date.now()), focused.id));
    }
    lastState.current = { id: focused?.id ?? null, state: focused?.state ?? null };
  }, [threads, focusId]);

  if (state.status === "loading" || (extras === null && activeIds.length > 0)) {
    return <div className="p-6 text-sm text-muted-foreground">Loading threads…</div>;
  }
  return (
    <Lanes
      threads={threads}
      now={now}
      selectedId={focusId}
      onSelect={setFocusId}
      renderChat={(thread) => <ThreadChat key={thread.id} threadId={thread.id} variant="compact" className="h-full" />}
    />
  );
}

export default definePluginApp((app) => {
  app.slots.navPanel({
    id: "commander",
    title: "Thread Commander",
    icon: "Layers",
    path: "commander",
    component: CommanderPage,
  });
  // A row under New thread, so the page is one click away without the rail icon.
  app.slots.experimental_appOverlay({ id: "sidebar-link", component: SidebarLink });
});
