// Every thread as a lane of its goal's stops, sorted by what needs you, with
// the selected thread's chat in a panel beside the list. Display only: the
// caller owns selection and supplies the chat.
import { useEffect, useMemo, useState, type CSSProperties, type ReactNode } from "react";

import { lineFor } from "@/commander/derive";
import { ago, bandOf, rankThreads } from "@/commander/sort";
import { BANDS, type Band, type Stop, type ThreadState, type ThreadView } from "@/commander/types";

// Inline colors, because bb's stylesheet doesn't carry every Tailwind color.
const AMBER = "#d97706";
const RED = "#dc2626";
const BLUE = "#2563eb";
const GREEN = "#059669";
const MUTED = "#a1a1aa";
const LINE = "var(--border, #e4e4e7)";

const TONE: Record<ThreadState, string> = { "needs-you": AMBER, failed: RED, unread: BLUE, working: MUTED, done: MUTED, idle: MUTED };
const WORD: Record<ThreadState, string> = { "needs-you": "Waiting on you", failed: "Failed", unread: "Unread", working: "Working", done: "Done", idle: "Idle" };

type Filter = "all" | "needs-you" | "failed" | "unread" | "working";
const FILTERS: { id: Filter; label: string }[] = [
  { id: "needs-you", label: "Needs you" },
  { id: "failed", label: "Failed" },
  { id: "unread", label: "Unread" },
  { id: "working", label: "Working" },
  { id: "all", label: "All" },
];

/** Quiet threads past this many fold behind a "Show N more" row. */
const QUIET_SHOWN = 3;

/** Each stop's look: done, the current one (in the thread's tone), still to do, or dropped. */
function stopStyle(stop: Stop, tone: string): CSSProperties {
  switch (stop.state) {
    case "done":
      return { background: "color-mix(in srgb, #10b981 10%, transparent)", border: "1px solid color-mix(in srgb, #10b981 25%, transparent)", color: GREEN };
    case "current":
      return { background: `color-mix(in srgb, ${tone} 8%, transparent)`, border: `1.5px solid ${tone}`, fontWeight: 600 };
    case "dropped":
      return { border: `1px dashed ${LINE}`, color: MUTED, textDecoration: "line-through" };
    default:
      return { border: `1px dashed ${LINE}`, color: MUTED };
  }
}

/** The goal's stops in order. With no stop current, the first unfinished one stands for where the thread is. */
export function Stops({ stops, tone, compact = false }: { stops: readonly Stop[]; tone: string; compact?: boolean }) {
  const hasCurrent = stops.some((stop) => stop.state === "current");
  const firstOpen = stops.findIndex((stop) => stop.state === "todo");
  return (
    <ol className="flex min-w-0 flex-1 items-stretch gap-1" aria-label="Goal stops">
      {stops.map((stop, index) => {
        const shown = !hasCurrent && index === firstOpen ? { ...stop, state: "current" as const } : stop;
        return (
          <li
            key={index}
            title={`${stop.label}${stop.count ? ` (${stop.count.done} of ${stop.count.total})` : ""}`}
            className="flex min-w-0 flex-1 items-center gap-1 rounded px-1.5 text-[11.5px] leading-tight"
            style={{ minHeight: compact ? 26 : 38, flexGrow: shown.state === "current" ? 1.6 : 1, ...stopStyle(shown, tone) }}
          >
            {stop.state === "done" && <span aria-hidden>✓</span>}
            <span className="min-w-0" style={{ display: "-webkit-box", WebkitLineClamp: compact ? 1 : 2, WebkitBoxOrient: "vertical", overflow: "hidden" }}>
              {stop.label}
            </span>
            {stop.count && <span className="ml-auto shrink-0 tabular-nums text-muted-foreground">{stop.count.done}/{stop.count.total}</span>}
          </li>
        );
      })}
    </ol>
  );
}

function Row({ thread, now, selected, onSelect }: { thread: ThreadView; now: number; selected: boolean; onSelect: () => void }) {
  const tone = TONE[thread.state];
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-current={selected ? "true" : undefined}
      className="flex w-full gap-3 border-b px-3 py-2 text-left hover:bg-muted/40"
      style={{ borderColor: LINE, boxShadow: selected ? `inset 3px 0 0 ${tone === MUTED ? "var(--foreground)" : tone}` : undefined, background: selected ? "var(--muted)" : undefined }}
    >
      <div className="flex w-44 shrink-0 flex-col gap-0.5">
        <div className="flex items-start gap-1.5">
          <span className="mt-1.5 shrink-0" style={{ width: 7, height: 7, borderRadius: 4, background: tone }} />
          <span className="text-[13px] font-medium leading-snug" style={{ display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical", overflow: "hidden" }}>
            {thread.title}
          </span>
        </div>
        <div className="pl-3 text-[11px] text-muted-foreground">
          {thread.project && `${thread.project} · `}
          <span style={{ color: tone === MUTED ? undefined : tone }}>{WORD[thread.state]}</span> · {ago(thread.since, now)}
        </div>
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        {thread.goal ? (
          <Stops stops={thread.goal.stops} tone={tone === MUTED ? "var(--foreground)" : tone} />
        ) : (
          <div className="flex items-center rounded px-2 text-[11.5px] text-muted-foreground" style={{ minHeight: 38, border: `1px dashed ${LINE}` }}>
            No goal set
          </div>
        )}
        <div className="flex min-w-0 items-center gap-2 text-[12px]">
          <span className="min-w-0 flex-1 truncate" style={{ color: thread.state === "failed" ? RED : undefined }}>{lineFor(thread)}</span>
          {thread.goal?.left && <span className="shrink-0 text-[11px] text-muted-foreground">{thread.goal.left}</span>}
          {thread.cards > 0 && (
            <span className="shrink-0 rounded px-1.5 text-[11px] font-medium" style={{ background: "color-mix(in srgb, #d97706 14%, transparent)", color: AMBER }}>
              {thread.cards} {thread.cards === 1 ? "card" : "cards"}
            </span>
          )}
        </div>
      </div>
    </button>
  );
}

export interface LanesProps {
  threads: readonly ThreadView[];
  now: number;
  selectedId: string | null;
  onSelect: (id: string) => void;
  renderChat: (thread: ThreadView) => ReactNode;
}

export function Lanes({ threads, now, selectedId, onSelect, renderChat }: LanesProps) {
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");
  const [showQuiet, setShowQuiet] = useState(false);

  const ranked = useMemo(() => rankThreads(threads, now), [threads, now]);
  const shown = useMemo(() => {
    const words = query.trim().toLowerCase();
    return ranked.filter(
      (t) => (filter === "all" || t.state === filter) && (!words || `${t.title} ${t.project} ${t.goal?.text ?? ""}`.toLowerCase().includes(words)),
    );
  }, [ranked, filter, query]);

  const bands = useMemo(() => {
    const grouped = new Map<Band, ThreadView[]>();
    for (const thread of shown) {
      const band = bandOf(thread, now);
      grouped.set(band, [...(grouped.get(band) ?? []), thread]);
    }
    return BANDS.flatMap((band) => (grouped.has(band) ? [{ band, threads: grouped.get(band)! }] : []));
  }, [shown, now]);

  const visible = useMemo(
    () => bands.flatMap(({ band, threads: list }) => (band === "Quiet" && !showQuiet && !query ? list.slice(0, QUIET_SHOWN) : list)),
    [bands, showQuiet, query],
  );
  const selected = threads.find((t) => t.id === selectedId) ?? null;

  // Arrow keys (or j and k) move the selection through the visible rows.
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      const target = event.target as HTMLElement | null;
      if (target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))) return;
      const step = event.key === "ArrowDown" || event.key === "j" ? 1 : event.key === "ArrowUp" || event.key === "k" ? -1 : 0;
      if (step === 0 || visible.length === 0) return;
      event.preventDefault();
      const at = visible.findIndex((t) => t.id === selectedId);
      const next = visible[Math.min(visible.length - 1, Math.max(0, at === -1 ? 0 : at + step))];
      if (next) onSelect(next.id);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [visible, selectedId, onSelect]);

  const count = (id: Filter) => (id === "all" ? threads.length : threads.filter((t) => t.state === id).length);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center gap-2 border-b px-4 py-2" style={{ borderColor: LINE }}>
        {FILTERS.map(({ id, label }) => {
          const n = count(id);
          if (n === 0 && id !== "all") return null;
          return (
            <button
              key={id}
              type="button"
              onClick={() => setFilter(id)}
              aria-pressed={filter === id}
              className="flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs"
              style={{ borderColor: filter === id ? "var(--foreground)" : LINE }}
            >
              {id !== "all" && <span style={{ width: 6, height: 6, borderRadius: 3, background: TONE[id as ThreadState] }} />}
              {label} {n}
            </button>
          );
        })}
        <input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search threads…"
          aria-label="Search threads"
          className="ml-auto w-56 rounded-md border bg-transparent px-2 py-1 text-xs"
          style={{ borderColor: LINE }}
        />
      </div>
      <div className="flex min-h-0 flex-1">
        <div className="min-w-0 flex-1 overflow-y-auto" role="list" aria-label="Threads">
          {bands.length === 0 && <div className="p-6 text-sm text-muted-foreground">No threads match.</div>}
          {bands.map(({ band, threads: list }) => {
            const folded = band === "Quiet" && !showQuiet && !query ? list.length - QUIET_SHOWN : 0;
            return (
              <section key={band}>
                <h2 className="sticky top-0 z-10 border-b bg-background px-3 py-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground" style={{ borderColor: LINE }}>
                  {band} · {list.length}
                </h2>
                {(folded > 0 ? list.slice(0, QUIET_SHOWN) : list).map((thread) => (
                  <Row key={thread.id} thread={thread} now={now} selected={thread.id === selectedId} onSelect={() => onSelect(thread.id)} />
                ))}
                {folded > 0 && (
                  <button type="button" onClick={() => setShowQuiet(true)} className="w-full px-3 py-2 text-left text-xs text-muted-foreground hover:bg-muted/40">
                    Show {folded} more quiet {folded === 1 ? "thread" : "threads"}
                  </button>
                )}
              </section>
            );
          })}
        </div>
        <aside className="flex w-[40%] min-w-[400px] max-w-[720px] shrink-0 flex-col border-l" style={{ borderColor: LINE }} aria-label="Selected thread">
          {selected ? (
            <>
              <div className="flex shrink-0 flex-col gap-2 border-b px-4 py-3" style={{ borderColor: LINE }}>
                <div className="flex items-start gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="text-sm font-medium leading-snug">{selected.title}</div>
                    <div className="text-[11px] text-muted-foreground">
                      {selected.project && `${selected.project} · `}
                      {WORD[selected.state]} · {ago(selected.since, now)}
                      {selected.goal?.left ? ` · ${selected.goal.left}` : ""}
                    </div>
                  </div>
                  <a href={selected.href} className="shrink-0 text-xs text-muted-foreground hover:underline">
                    Open ↗
                  </a>
                </div>
                {selected.goal && (
                  <>
                    <div className="text-[12px] text-muted-foreground">Goal: {selected.goal.text}</div>
                    <Stops stops={selected.goal.stops} tone={TONE[selected.state] === MUTED ? "var(--foreground)" : TONE[selected.state]} compact />
                  </>
                )}
              </div>
              <div className="min-h-0 flex-1">{renderChat(selected)}</div>
            </>
          ) : (
            <div className="p-6 text-sm text-muted-foreground">Select a thread to read and answer it here.</div>
          )}
        </aside>
      </div>
    </div>
  );
}
