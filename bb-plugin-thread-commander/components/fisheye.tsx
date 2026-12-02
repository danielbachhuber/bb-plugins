// The fisheye page, drawn from plain props so stories can render it without
// bb. Two rules hold everywhere: gray by default (color only for what needs
// you), and fixed fields (each detail always in the same column).
import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";

import { lineFor } from "@/commander/derive";
import { layoutFisheye } from "@/commander/layout";
import { ago, rankThreads } from "@/commander/sort";
import { NO_GESTURE, wheelStep } from "@/commander/wheel";
import { ZOOMS, type Goal, type LayoutItem, type ThreadState, type ThreadView, type Zoom } from "@/commander/types";
import { cn } from "@/lib/utils";

const ALERT: Partial<Record<ThreadState, string>> = {
  "needs-you": "rgb(245 158 11)",
  failed: "rgb(239 68 68)",
  unread: "rgb(59 130 246)",
};
const ZOOM_LABEL: Record<Zoom, string> = { overview: "Overview", cards: "Cards", live: "Live" };

export type Filter = "all" | "needs-you" | "failed" | "unread" | "working";
const FILTERS: { id: Filter; label: string; state?: ThreadState }[] = [
  { id: "needs-you", label: "Needs you", state: "needs-you" },
  { id: "failed", label: "Failed", state: "failed" },
  { id: "unread", label: "Unread", state: "unread" },
  { id: "working", label: "Working", state: "working" },
  { id: "all", label: "All" },
];

// ---------------------------------------------------------------------------
// Glyphs

export function StateGlyph({ state, size = 14 }: { state: ThreadState; size?: number }) {
  const color = ALERT[state];
  const box: CSSProperties = { width: size, height: size, flexShrink: 0 };
  if (state === "working") {
    const r = size / 2 - 1.5;
    return (
      <svg style={box} viewBox={`0 0 ${size} ${size}`} className="animate-spin text-muted-foreground" aria-label="Working">
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="currentColor" strokeOpacity={0.25} strokeWidth={2} />
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="currentColor" strokeWidth={2} strokeDasharray={`${r * 2} ${r * 8}`} strokeLinecap="round" />
      </svg>
    );
  }
  if (state === "unread")
    return (
      <span style={box} className="inline-flex items-center justify-center" aria-label="Finished, unread">
        <span className="rounded-full" style={{ width: size * 0.55, height: size * 0.55, background: color }} />
      </span>
    );
  if (color)
    return (
      <span style={{ ...box, background: color, fontSize: size * 0.68 }} className="inline-flex items-center justify-center rounded-full font-bold text-white" aria-label={state === "failed" ? "Failed" : "Needs you"}>
        {state === "failed" ? "✕" : "?"}
      </span>
    );
  return (
    <span style={{ ...box, fontSize: size * 0.6 }} className="inline-flex items-center justify-center rounded-full border border-border text-muted-foreground" aria-label={state === "done" ? "Done" : "Idle"}>
      {state === "done" ? "✓" : ""}
    </span>
  );
}

function Donut({ goal, size = 14 }: { goal: Goal; size?: number }) {
  const r = size / 2 - 2;
  const circ = 2 * Math.PI * r;
  const seg = circ / Math.max(goal.total, 1);
  const gap = goal.total > 1 ? 2 : 0;
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} style={{ transform: "rotate(-90deg)", flexShrink: 0 }} aria-hidden>
      {Array.from({ length: goal.total }, (_, i) => (
        <circle key={i} cx={size / 2} cy={size / 2} r={r} fill="none" stroke="currentColor" strokeOpacity={i < goal.done ? 0.6 : 0.18} strokeWidth={3} strokeDasharray={`${seg - gap} ${circ - seg + gap}`} strokeDashoffset={-seg * i} />
      ))}
    </svg>
  );
}

// ---------------------------------------------------------------------------
// Fixed fields: state · project · title · goal · cards · age

const COLUMNS = "16px 72px minmax(0,1fr) 52px 36px 44px";

/** Tokenomics' own count when its label leads with one ("6 of 30 · …", for grouped entries), else entries reached. */
export function goalCount(goal: Goal): string {
  const match = /^(\d+) of (\d+)/.exec(goal.label);
  return match ? `${match[1]}/${match[2]}` : `${goal.done}/${goal.total}`;
}

export function Fields({ thread, now, dense }: { thread: ThreadView; now: number; dense?: boolean }) {
  const color = ALERT[thread.state];
  return (
    <div className="grid items-center gap-2" style={{ gridTemplateColumns: COLUMNS }}>
      <StateGlyph state={thread.state} size={dense ? 11 : 14} />
      <span className="truncate text-xs text-muted-foreground">{thread.project}</span>
      <span className={cn("truncate", dense ? "text-xs" : "text-sm font-medium", dense && !color ? "text-muted-foreground" : "text-foreground")} title={thread.title}>
        {thread.title}
      </span>
      <span className="flex items-center gap-1 text-xs text-muted-foreground" title={thread.goal?.label}>
        {thread.goal ? (
          <>
            <Donut goal={thread.goal} />
            {goalCount(thread.goal)}
          </>
        ) : null}
      </span>
      <span className={cn("text-xs", thread.state === "needs-you" ? "font-semibold text-foreground" : "text-muted-foreground")} title={thread.cards ? `${thread.cards} Impromptu UI items open` : undefined}>
        {thread.cards ? `▤ ${thread.cards}` : ""}
      </span>
      <span className={cn("text-right text-xs", color ? "font-semibold" : "text-muted-foreground")} style={{ color }}>
        {ago(thread.since, now)}
      </span>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Rows

function Row({ item, now, onFocus, chat }: { item: Extract<LayoutItem, { kind: "row" }>; now: number; onFocus: () => void; chat: ReactNode }) {
  const { thread, size } = item;
  const color = ALERT[thread.state];
  if (size === "chat") {
    return (
      <div className="flex h-full flex-col overflow-hidden rounded-xl border border-border bg-background shadow-lg" style={{ borderLeft: `3px solid ${color ?? "var(--border)"}` }} data-focused>
        <div className="border-b border-border px-3.5 py-2.5">
          <div className="flex items-center gap-3">
            <div className="min-w-0 flex-1">
              <Fields thread={thread} now={now} />
            </div>
            <a href={thread.href} className="shrink-0 text-xs text-muted-foreground hover:text-foreground">
              Open ↗
            </a>
          </div>
          {thread.goal ? <div className="ml-6 mt-1 truncate text-xs text-muted-foreground">Goal: {thread.goal.label}</div> : null}
        </div>
        <div className="min-h-0 flex-1">{chat}</div>
      </div>
    );
  }
  if (size === "line") {
    return (
      <button type="button" onClick={onFocus} className="w-full rounded-sm px-2.5 py-0.5 text-left hover:bg-accent" style={{ borderLeft: `3px solid ${color ?? "transparent"}` }}>
        <Fields thread={thread} now={now} dense />
      </button>
    );
  }
  return (
    <button type="button" onClick={onFocus} className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5 text-left hover:bg-accent" style={{ borderLeft: `3px solid ${color ?? "var(--border)"}` }}>
      <Fields thread={thread} now={now} />
      <div
        className={cn("ml-6 mt-0.5 truncate text-xs", thread.state === "failed" ? "font-mono" : "", thread.state === "needs-you" ? "text-foreground" : "text-muted-foreground")}
        style={{ color: thread.state === "failed" ? color : undefined }}
      >
        {lineFor(thread)}
      </div>
      {thread.state === "needs-you" ? (
        <div className="ml-6 mt-1.5 flex gap-1 text-xs">
          <span className="rounded-md bg-foreground px-2 py-0.5 text-background">Answer</span>
        </div>
      ) : null}
    </button>
  );
}

function Folded({ threads, onOpen }: { threads: ThreadView[]; onOpen: () => void }) {
  const projects = new Set(threads.map((t) => t.project));
  const label = projects.size === 1 ? `${threads.length} more in ${[...projects][0]}` : `${threads.length} more, by last activity`;
  return (
    <button type="button" onClick={onOpen} className="flex w-full items-center gap-2 px-3 py-0.5 text-left text-xs text-muted-foreground hover:text-foreground">
      <span className="tracking-[3px]">{"•".repeat(Math.min(threads.length, 24))}</span>
      <span>{label}</span>
    </button>
  );
}

// ---------------------------------------------------------------------------
// Page

export interface FisheyeProps {
  threads: readonly ThreadView[];
  now: number;
  focusId: string | null;
  onFocus: (id: string) => void;
  zoom: Zoom;
  onZoom: (zoom: Zoom) => void;
  /** The live chat for the focused thread. Only one is ever mounted. */
  renderChat: (thread: ThreadView) => ReactNode;
  initialFilter?: Filter;
}

export function Fisheye({ threads, now, focusId, onFocus, zoom, onZoom, renderChat, initialFilter = "all" }: FisheyeProps) {
  const [filter, setFilter] = useState<Filter>(initialFilter);
  const [query, setQuery] = useState("");
  const [unfolded, setUnfolded] = useState<Set<string>>(new Set());

  const counts = useMemo(() => {
    const out: Record<string, number> = { all: threads.length };
    for (const t of threads) out[t.state] = (out[t.state] ?? 0) + 1;
    return out;
  }, [threads]);

  const ranked = useMemo(() => {
    const state = FILTERS.find((f) => f.id === filter)?.state;
    const q = query.trim().toLowerCase();
    return rankThreads(
      threads.filter((t) => (!state || t.state === state) && (!q || t.title.toLowerCase().includes(q) || t.project.toLowerCase().includes(q))),
      now,
    );
  }, [threads, filter, query, now]);

  const effectiveFocus = ranked.some((t) => t.id === focusId) ? focusId : (ranked[0]?.id ?? null);
  const items = useMemo(() => {
    const laid = layoutFisheye(ranked, effectiveFocus, zoom, now);
    // A folded run the user opened shows as lines.
    return laid.flatMap((item): LayoutItem[] =>
      item.kind === "folded" && unfolded.has(item.threads[0].id) ? item.threads.map((thread) => ({ kind: "row", size: "line", thread, distance: 99 })) : [item],
    );
  }, [ranked, effectiveFocus, zoom, now, unfolded]);

  // Arrow keys move focus; - and = zoom. Ignored while typing.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest("input, textarea, [contenteditable=true]")) return;
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        const index = ranked.findIndex((t) => t.id === effectiveFocus);
        const next = ranked[Math.min(ranked.length - 1, Math.max(0, index + (event.key === "ArrowDown" ? 1 : -1)))];
        if (next) {
          event.preventDefault();
          onFocus(next.id);
        }
      } else if (event.key === "-" || event.key === "=" || event.key === "+") {
        const index = ZOOMS.indexOf(zoom) + (event.key === "-" ? -1 : 1);
        if (index >= 0 && index < ZOOMS.length) onZoom(ZOOMS[index]);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [ranked, effectiveFocus, zoom, onFocus, onZoom]);

  // Clicking a row at Overview opens it as a chat at Cards; at Cards and Live it moves the chat there.
  const openRow = (id: string) => {
    onFocus(id);
    if (zoom === "overview") onZoom("cards");
  };

  // Ctrl or Cmd + wheel, and trackpad pinch, zoom one level per gesture; a plain wheel scrolls.
  // Listens without `passive` so it can stop the browser zooming the whole window.
  const root = useRef<HTMLDivElement>(null);
  const zoomRef = useRef({ zoom, onZoom });
  zoomRef.current = { zoom, onZoom };
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    let gesture = NO_GESTURE;
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      const result = wheelStep(gesture, event.deltaY, event.timeStamp);
      gesture = result.gesture;
      if (result.step === 0) return;
      const { zoom: current, onZoom: setZoom } = zoomRef.current;
      const index = ZOOMS.indexOf(current) + result.step;
      if (index >= 0 && index < ZOOMS.length) setZoom(ZOOMS[index]);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  // Bring the focused row into view when focus or zoom changes; one call, no layout reads.
  const scroller = useRef<HTMLDivElement>(null);
  useEffect(() => {
    scroller.current?.querySelector(`[data-row="${CSS.escape(effectiveFocus ?? "")}"]`)?.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
  }, [effectiveFocus, zoom]);

  const chatIndex = items.findIndex((i) => i.kind === "row" && i.size === "chat");
  const anchor = chatIndex === -1 ? items.findIndex((i) => i.kind === "row" && i.thread.id === effectiveFocus) : chatIndex;

  return (
    <div ref={root} className="flex h-full min-h-0 flex-1 flex-col">
      <div className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-4">
        {FILTERS.map((f) => (
          <button
            key={f.id}
            type="button"
            onClick={() => setFilter(f.id)}
            className={cn("flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs", filter === f.id ? "border-foreground text-foreground" : "border-border text-foreground")}
            aria-pressed={filter === f.id}
          >
            {f.state && ALERT[f.state] ? <span className="size-[7px] rounded-full" style={{ background: ALERT[f.state] }} /> : null}
            {f.label} <span className="text-muted-foreground">{counts[f.state ?? "all"] ?? 0}</span>
          </button>
        ))}
        <div className="ml-auto flex items-center rounded-md border border-border text-xs" role="group" aria-label="Zoom">
          <button type="button" className="px-2 py-1 disabled:opacity-40" disabled={zoom === "overview"} onClick={() => onZoom(ZOOMS[ZOOMS.indexOf(zoom) - 1])} aria-label="Zoom out">
            −
          </button>
          {ZOOMS.map((z) => (
            <button key={z} type="button" onClick={() => onZoom(z)} className={cn("px-1.5 py-1", z === zoom ? "font-semibold text-foreground" : "text-muted-foreground")} aria-pressed={z === zoom}>
              {ZOOM_LABEL[z]}
            </button>
          ))}
          <button type="button" className="px-2 py-1 disabled:opacity-40" disabled={zoom === "live"} onClick={() => onZoom(ZOOMS[ZOOMS.indexOf(zoom) + 1])} aria-label="Zoom in">
            ＋
          </button>
        </div>
        <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search threads…" aria-label="Search threads" className="w-48 rounded-md border border-border bg-transparent px-2.5 py-1 text-xs outline-none placeholder:text-muted-foreground" />
      </div>
      <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto bg-muted/40">
        <div className="mx-auto flex w-full max-w-[920px] flex-col gap-1 px-4 py-3">
          {ranked.length === 0 ? (
            <div role="status" className="rounded-lg border border-dashed border-border px-4 py-6 text-center text-sm text-muted-foreground">
              {threads.length === 0 ? "No threads yet." : "No threads match."}
            </div>
          ) : null}
          {items.map((item, index) => {
            // A gentle arc: rows drift right the farther they are from the focus.
            const off = Math.min(Math.abs(index - anchor), 6);
            const style: CSSProperties = { transform: `translateX(${off * off * 1.6}px)` };
            if (item.kind === "band")
              return (
                <div key={`band-${item.band}`} style={style} className="px-1 pt-2 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                  {item.band}
                </div>
              );
            if (item.kind === "folded")
              return (
                <div key={`fold-${item.threads[0].id}`} style={style}>
                  <Folded threads={item.threads} onOpen={() => setUnfolded((prev) => new Set(prev).add(item.threads[0].id))} />
                </div>
              );
            return (
              <div key={item.thread.id} data-row={item.thread.id} style={{ ...style, height: item.size === "chat" ? (zoom === "live" ? "max(600px, calc(100vh - 110px))" : "max(560px, calc(100vh - 200px))") : undefined }}>
                <Row item={item} now={now} onFocus={() => openRow(item.thread.id)} chat={item.size === "chat" ? renderChat(item.thread) : null} />
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
