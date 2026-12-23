// Replaces the Diff tab's virtualized file list with Super Diff's own
// grouped list, built from bb's git plugin, while keeping the card DOM shape Diff
// Viewed and Diff Comment look for. The grouping, explanations, and notes are
// written by the thread's agent (Generate asks it) and stored by the server.
import { Component, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { definePluginApp, experimental_Diff as Diff } from "@get-bb/plugin-sdk/app";
import { ExplainTrigger, NoteRows, NotesBox, placeNotes, scrollToNote, type PlacedNote } from "./annotations";
import { SuperDiffRow, type ConcernLink, type Explaining, type Loaded, type ThreadState } from "./row";
import { ConcernHeader } from "./concern";
import { OutlineList, PatchSkeleton } from "./outline";
import { MarkdownFilePreview, PreviewPortals, PreviewToggle, isMarkdownPath, usePreviewing, type PreviewSource } from "./markdown-preview";
import {
  GENERATED_TITLE,
  UNGROUPED_TITLE,
  changedPaths,
  isPlacedByRule,
  targetKey,
  type DiffFile as FileEntry,
  type DiffTarget as Target,
  type StoredSuperDiff,
  type LineSide,
} from "./grouping";
import { sortByRules, type Ruleset } from "./rules";

const REPLACED_ATTR = "data-super-diff-replaced";
const HOST_ATTR = "data-super-diff-host";
const ROW_ATTR = "data-super-diff-row";
const TOOLBAR = '[data-testid="git-diff-toolbar-actions"]';
const SELECTOR_SLOT = '[data-testid="git-diff-toolbar-selector-slot"]';
const SUMMARY = '[data-testid="git-diff-toolbar-summary"]';
const LAYOUT = '[data-testid="git-diff-toolbar-layout"]';
const TIMELINE = "[data-timeline-file-diff]";
const PATCH_BATCH = 50;
const POLL_MS = 2000;

const STYLE = `[${REPLACED_ATTR}] { display: none !important; }`;

type Group = {
  kind: "concern" | "generated" | "ungrouped";
  title: string;
  explanation: string;
  files: FileEntry[];
  summaries?: Record<string, string>;
  others?: string;
};

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`/api/v1${path}`, {
    credentials: "same-origin",
    ...init,
    headers: { "content-type": "application/json", ...(init?.headers ?? {}) },
  });
  if (!response.ok) throw new Error(`${path} failed (${response.status})`);
  return (await response.json()) as T;
}

/** The plugin's own RPC route; a content script has no `useRpc`. */
async function callRpc<T>(pluginId: string, method: string, input: unknown): Promise<T> {
  const response = await fetch(`/api/v1/plugins/${encodeURIComponent(pluginId)}/rpc/${encodeURIComponent(method)}`, {
    method: "POST",
    credentials: "same-origin",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input),
  });
  const body = (await response.json().catch(() => null)) as { ok?: boolean; result?: T } | null;
  if (!response.ok || body?.ok !== true || body.result === undefined) throw new Error(`${method} failed (${response.status})`);
  return body.result;
}

function threadIdFromPath(pathname: string): string | null {
  const match = /\/threads\/([^/?#]+)/.exec(pathname);
  return match?.[1] ? decodeURIComponent(match[1]) : null;
}

/** The toolbar's diff picker label: "All changes", "Committed changes", ... */
function readSelection(toolbarRoot: ParentNode): string {
  return toolbarRoot.querySelector(SELECTOR_SLOT)?.textContent?.trim() ?? "";
}

type DiffContext = { environmentId: string; target: Target };

/** The thread's environment and the diff target the picker shows, or why Super Diff can't use it. */
async function resolveContext(threadId: string, selection: string): Promise<DiffContext | string> {
  const thread = await api<{ environmentId: string | null }>(`/threads/${threadId}`);
  if (thread.environmentId === null) return "This thread has no environment to diff.";
  if (/uncommitted/i.test(selection)) return { environmentId: thread.environmentId, target: { type: "uncommitted" } };
  const env = await api<{ mergeBaseBranch: string | null; baseBranch: string | null; defaultBranch: string | null }>(
    `/environments/${thread.environmentId}`,
  );
  const mergeBaseBranch = env.mergeBaseBranch ?? env.baseBranch ?? env.defaultBranch;
  if (mergeBaseBranch === null) return "This environment has no base branch to compare against.";
  if (/committed/i.test(selection)) return { environmentId: thread.environmentId, target: { type: "branch_committed", mergeBaseBranch } };
  if (/all changes/i.test(selection) || selection === "") return { environmentId: thread.environmentId, target: { type: "all", mergeBaseBranch } };
  return "The prototype can't group a single commit yet. Pick All changes.";
}

/** bb's diffs come from its bundled git plugin, through the same RPC route as this plugin's own. */
const GIT_PLUGIN = "bb--git";

/** The `patches` key for one file, as the git plugin's contract builds it with `gitPatchKey`. */
function patchKey(environmentId: string, target: Target, file: FileEntry): string {
  return JSON.stringify([environmentId, target, false, file.path, file.revision]);
}

type PatchRow = { outcome: "available"; patch: { path: string; patch: string } } | { outcome: string };

async function loadDiff({ environmentId, target }: DiffContext): Promise<Loaded> {
  const listing = await callRpc<{
    outcome: string;
    files?: FileEntry[];
    initialPatches?: { path: string; patch: string }[];
    mergeBaseRef?: string | null;
    repos?: { rootPath: string }[];
  }>(
    GIT_PLUGIN,
    "files",
    { environmentId, target, ignoreWhitespace: false },
  );
  if (listing.outcome !== "available" || listing.files === undefined) throw new Error("bb could not list this diff's files.");
  const files = listing.files;
  const patches = new Map<string, string>((listing.initialPatches ?? []).map((entry) => [entry.path, entry.patch]));
  const loadable = files.filter((file) => file.loadMode !== "too_large" && !patches.has(file.path));
  for (let start = 0; start < loadable.length; start += PATCH_BATCH) {
    const keys = loadable.slice(start, start + PATCH_BATCH).map((file) => patchKey(environmentId, target, file));
    const rows = await callRpc<Record<string, PatchRow>>(GIT_PLUGIN, "patches", { keys });
    for (const row of Object.values(rows)) {
      if (row.outcome === "available" && "patch" in row) patches.set(row.patch.path, row.patch.patch);
    }
  }
  return { environmentId, files, patches, target, mergeBaseRef: listing.mergeBaseRef ?? null, rootPath: listing.repos?.[0]?.rootPath ?? null };
}

/** bb's Viewed marks for a diff: each marked path and the revision it was marked at. */
type Marks = ReadonlyMap<string, string>;

async function readMarks({ environmentId, target }: Pick<Loaded, "environmentId" | "target">): Promise<Marks> {
  const result = await callRpc<{ files: { path: string; revision: string }[] }>(GIT_PLUGIN, "viewed", { environmentId, target });
  return new Map(result.files.map((file) => [file.path, file.revision]));
}

/**
 * bb's own Viewed marks, the ones its Viewed checkboxes read and write, so a
 * file checked here is checked in Original and on bb's list, and back. Read
 * when the list mounts and whenever the window regains focus. `marks` is null
 * until the first read, and stays null if bb has no Viewed marks to read, so
 * no checkboxes or counts show.
 */
function useViewedMarks(data: Loaded): {
  marks: Marks | null;
  setViewed: (file: FileEntry, viewed: boolean) => void;
} {
  const [marks, setMarks] = useState<Marks | null>(null);
  useEffect(() => {
    let live = true;
    const read = () => {
      readMarks(data)
        .then((next) => {
          if (live) setMarks(next);
        })
        .catch(() => {});
    };
    read();
    window.addEventListener("focus", read);
    return () => {
      live = false;
      window.removeEventListener("focus", read);
    };
  }, [data]);

  const setViewed = useCallback(
    (file: FileEntry, viewed: boolean) => {
      const revision = file.revision;
      if (revision === undefined) return;
      const apply = (on: boolean) =>
        setMarks((previous) => {
          const next = new Map(previous ?? []);
          if (on) next.set(file.path, revision);
          else next.delete(file.path);
          return next;
        });
      apply(viewed);
      const input = { environmentId: data.environmentId, target: data.target, path: file.path };
      callRpc(GIT_PLUGIN, viewed ? "markViewed" : "clearViewed", viewed ? { ...input, revision } : input).catch(() => apply(!viewed));
    },
    [data],
  );
  return { marks, setViewed };
}

/**
 * A grouping by rules, in the shape of a stored Super Diff so the same list
 * draws it: one concern per group with files, no summaries or notes. Its
 * empty `acceptedAt` sorts before any real Super Diff's, so one stored later
 * always counts as newer.
 */
function ruledSuperDiff(rules: Ruleset, target: Target, files: FileEntry[]): StoredSuperDiff {
  const grouped = sortByRules(
    rules,
    files.filter((file) => !isPlacedByRule(file, rules)).map((file) => file.path),
  );
  return {
    target,
    submission: { concerns: grouped.map((group) => ({ title: group.title, explanation: group.explanation, files: group.paths })), annotations: [] },
    paths: files.map((file) => file.path),
    acceptedAt: "",
  };
}

/**
 * The agent's concerns, in its order, holding the files still on the diff;
 * then Generated files; then any file no concern holds, so every file on the
 * diff is shown exactly once.
 */
function buildGroups(stored: StoredSuperDiff, files: FileEntry[], rules: Ruleset | null = null): Group[] {
  const byPath = new Map(files.map((file) => [file.path, file]));
  const shown = new Set<string>();
  const groups: Group[] = [];
  for (const concern of stored.submission.concerns) {
    const present = concern.files.map((path) => byPath.get(path)).filter((file): file is FileEntry => file !== undefined && !shown.has(file.path));
    present.forEach((file) => shown.add(file.path));
    if (present.length > 0) {
      groups.push({ kind: "concern", title: concern.title, explanation: concern.explanation, files: present, summaries: concern.summaries, others: concern.others });
    }
  }
  const generated = files.filter((file) => !shown.has(file.path) && isPlacedByRule(file, rules));
  generated.forEach((file) => shown.add(file.path));
  if (generated.length > 0) {
    groups.push({ kind: "generated", title: GENERATED_TITLE, explanation: "Lockfiles, snapshots, binary files, and files too large to show. Placed by rule.", files: generated });
  }
  const ungrouped = files.filter((file) => !shown.has(file.path));
  if (ungrouped.length > 0) {
    groups.push({ kind: "ungrouped", title: UNGROUPED_TITLE, explanation: "Changed since the Super Diff was generated.", files: ungrouped });
  }
  return groups;
}

class Boundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  render() {
    if (this.state.error) {
      return <pre className="px-3 py-2 text-xs text-destructive">Super Diff: {this.state.error.message}</pre>;
    }
    return this.props.children;
  }
}

function Chevron({ open }: { open: boolean }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="size-3.5 shrink-0 transition-transform duration-150"
      style={{ transform: open ? "rotate(90deg)" : undefined }}
      aria-hidden
    >
      <path d="m9 18 6-6-6-6" />
    </svg>
  );
}

/**
 * bb's Viewed checkbox, drawn the way its DiffFileCard draws it: a Radix-style
 * `role="checkbox"` button with `data-state`, labelled "Viewed <file>", inside
 * a `<label>`. Diff Viewed finds bb's boxes by that shape, so it counts these
 * and syncs them with GitHub too.
 */
function ViewedBox({ label, checked, onChange }: { label: string; checked: boolean; onChange: (checked: boolean) => void }) {
  return (
    <label className="ml-1 flex shrink-0 cursor-pointer items-center gap-1.5 border-l border-border pl-3 whitespace-nowrap text-xs leading-none text-muted-foreground">
      <button
        type="button"
        role="checkbox"
        aria-checked={checked}
        aria-label={`Viewed ${label}`}
        data-state={checked ? "checked" : "unchecked"}
        onClick={() => onChange(!checked)}
        className="peer flex size-4 shrink-0 items-center justify-center rounded-sm border border-input shadow-xs focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring data-[state=checked]:border-muted-foreground data-[state=checked]:bg-muted data-[state=checked]:text-foreground"
      >
        {checked ? (
          <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d="M20 6 9 17l-5-5" />
          </svg>
        ) : null}
      </button>
      <span>Viewed</span>
    </label>
  );
}

/**
 * One file, in the DOM shape of bb's DiffFileCard: Diff Viewed resolves a card
 * from a `justify-between` row of exactly two children whose first child's
 * first child is the `aria-expanded` toggle, and Diff Comment walks up from
 * `diffs-container` to the nearest such toggle for the path.
 */
function FileCard({
  file,
  index,
  patch,
  split,
  wrap,
  notes,
  highlightId,
  collapsed,
  setCollapsed,
  viewed,
  onViewedChange,
  onExplain,
  preview,
  deferred = false,
}: {
  file: FileEntry;
  /** Where a markdown file's preview reads from; null when it can't be previewed. */
  preview: PreviewSource | null;
  index: number;
  patch: string | undefined;
  /** Not drawn yet: the list draws its cards a few at a time, and shows grey lines until then. */
  deferred?: boolean;
  split: boolean;
  wrap: boolean;
  notes: PlacedNote[];
  highlightId: string | null;
  collapsed: boolean;
  setCollapsed: (path: string, collapsed: boolean) => void;
  /** null when bb's Viewed marks are not available, so no checkbox shows. */
  viewed: boolean | null;
  onViewedChange: (file: FileEntry, viewed: boolean) => void;
  /** Missing while the list shows a grouping by rules, which has no Super Diff to add a note to. */
  onExplain?: (path: string, line: number, side: LineSide, text: string) => void;
}) {
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const explain = useCallback(
    (line: number, side: LineSide, text: string) => onExplain?.(file.path, line, side, text),
    [onExplain, file.path],
  );
  const label = file.previousPath && file.previousPath !== file.path ? `${file.previousPath} -> ${file.path}` : file.path;
  const canPreview = preview !== null && isMarkdownPath(file.path) && !file.binary;
  const [previewing, setPreviewing] = usePreviewing(file.path);
  const showPreview = canPreview && previewing;
  return (
    <div data-index={index} style={{ paddingBottom: 8 }}>
      <div className="overflow-clip rounded-lg border border-border bg-background">
        <div
          className={`sticky top-0 z-30 -mt-px border-t border-border rounded-lg bg-background py-1.5 pl-2 pr-3 text-xs font-medium text-foreground ${collapsed ? "" : "rounded-b-none"}`}
        >
          <div className="flex w-full min-w-0 items-center justify-between gap-2">
            <span className="flex min-w-0 items-center">
              <button
                type="button"
                className="inline-flex w-8 shrink-0 items-center justify-center text-muted-foreground transition-colors hover:text-foreground"
                onClick={() => setCollapsed(file.path, !collapsed)}
                aria-label={`${collapsed ? "Expand" : "Collapse"} ${label}`}
                aria-expanded={!collapsed}
              >
                <Chevron open={!collapsed} />
              </button>
              <span className="flex min-w-0 items-center gap-1.5 pl-[1ch]">
                <span className="truncate font-mono font-medium text-foreground">{label}</span>
              </span>
            </span>
            <span className="flex shrink-0 items-center gap-1">
              {canPreview ? (
                <PreviewToggle
                  on={previewing}
                  label={label}
                  onChange={(on) => {
                    setPreviewing(on);
                    if (collapsed) setCollapsed(file.path, false);
                  }}
                />
              ) : null}
              <span className="whitespace-nowrap text-xs">
                <span className="text-diff-added">+{file.additions}</span>{" "}
                <span className="text-diff-removed">-{file.deletions}</span>
              </span>
              {viewed !== null ? <ViewedBox label={label} checked={viewed} onChange={(value) => onViewedChange(file, value)} /> : null}
            </span>
          </div>
        </div>
        {collapsed ? null : showPreview && preview !== null ? (
          <Boundary>
            <MarkdownFilePreview source={preview} file={file} />
          </Boundary>
        ) : deferred && patch !== undefined ? (
          <PatchSkeleton />
        ) : patch !== undefined ? (
          <Boundary>
            <div ref={bodyRef}>
              <Diff patch={patch} path={file.path} view={split ? "split" : "unified"} overflow={wrap ? "wrap" : "scroll"} />
              <NoteRows containerRef={bodyRef} notes={notes} highlightId={highlightId} />
              {onExplain ? <ExplainTrigger containerRef={bodyRef} onExplain={explain} /> : null}
            </div>
          </Boundary>
        ) : (
          <div className="px-3 py-3 text-xs text-muted-foreground">
            {file.binary ? "Binary file." : file.loadMode === "too_large" ? "Too large to show here." : "Loading…"}
          </div>
        )}
      </div>
    </div>
  );
}

/** Cards drawn straight away, then how many more each step draws. Drawing all of an 80-file diff at once held the page for over a second. */
const FIRST_CARDS = 6;
const CARDS_PER_STEP = 3;

/** How many of the list's cards to draw: a few at first, then more each frame until all are drawn. */
function useRevealed(total: number): [number, () => void] {
  const [revealed, setRevealed] = useState(FIRST_CARDS);
  useEffect(() => {
    if (revealed >= total) return;
    const timer = window.setTimeout(() => setRevealed((n) => n + CARDS_PER_STEP), 0);
    return () => window.clearTimeout(timer);
  }, [revealed, total]);
  return [revealed, () => setRevealed(Number.MAX_SAFE_INTEGER)];
}

/** The card shown under a line while an Explain this fork writes its note. */
function explainingNote(entry: Explaining): PlacedNote {
  return {
    id: `explaining-${entry.side}-${entry.line}`,
    n: 0,
    path: entry.path,
    anchor: "",
    line: entry.line,
    side: entry.side,
    pending: true,
    title: entry.side === "old" ? `Explaining removed line ${entry.line}…` : `Explaining line ${entry.line}…`,
    body: "A hidden side chat of this thread is reading the change. The note appears here when it is written, usually within a couple of minutes.",
  };
}

/** How the list tells the row (a separate React root) what to list, and lets it jump. */
type Nav = {
  report: (links: ConcernLink[], current: number) => void;
  jump: { current: ((index: number) => void) | null };
};

/**
 * Which cards are collapsed, kept outside the list so it survives the list
 * remounting (switching to Original and back), as bb keeps its own cards'.
 * `autoCollapsed` holds the viewed files already folded once, so a viewed
 * file you reopen stays open. Keys carry the file's line counts, so a file
 * that changes since is folded again once it is marked viewed again.
 * Switching to another thread clears `autoCollapsed`, so coming back folds
 * every viewed file again.
 */
type CardMemory = { collapsed: Set<string>; autoCollapsed: Set<string> };

const cardKey = (file: FileEntry) => `${file.path} +${file.additions} -${file.deletions}`;

function GroupedList({
  data,
  stored,
  split,
  wrap,
  nav,
  memory,
  explaining,
  onExplain,
  threadId,
  rules = null,
  ruled = false,
}: {
  threadId: string;
  data: Loaded;
  stored: StoredSuperDiff;
  split: boolean;
  wrap: boolean;
  nav: Nav;
  memory: CardMemory;
  explaining: Explaining[];
  onExplain?: (path: string, line: number, side: LineSide, text: string) => void;
  /** The project's ruleset, whose `generated` patterns join Generated files. */
  rules?: Ruleset | null;
  /** True when `stored` is a grouping by rules: its groups list no files, since there are no summaries to show. */
  ruled?: boolean;
}) {
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const [highlightId, setHighlightId] = useState<string | null>(null);
  const groups = useMemo(() => buildGroups(stored, data.files, rules), [stored, data, rules]);
  const preview = useMemo<PreviewSource | null>(
    () =>
      data.rootPath == null
        ? null
        : { threadId, environmentId: data.environmentId, target: data.target, mergeBaseRef: data.mergeBaseRef ?? null, rootPath: data.rootPath },
    [threadId, data],
  );
  const notes = useMemo(() => {
    const order = groups.flatMap((group) => group.files.map((file) => file.path));
    const fromAgent = stored.submission.annotations.map((note, index) => ({ ...note, id: `note-${index}` }));
    return placeNotes(fromAgent, order, data.patches);
  }, [stored, data, groups]);

  // Each note is listed under the group its file is in. A note whose file
  // has left the diff goes with the concern the agent put that file in, or
  // the last group when that concern has no files left either.
  const notesByGroup = useMemo(() => {
    const lists = groups.map((): PlacedNote[] => []);
    for (const note of notes) {
      let at = groups.findIndex((group) => group.files.some((file) => file.path === note.path));
      if (at === -1) {
        const concern = stored.submission.concerns.find((c) => c.files.includes(note.path));
        at = concern === undefined ? -1 : groups.findIndex((group) => group.kind === "concern" && group.title === concern.title);
      }
      lists[at === -1 ? lists.length - 1 : at]?.push(note);
    }
    return lists;
  }, [groups, notes, stored]);

  const { marks, setViewed } = useViewedMarks(data);
  const [revealed, revealAll] = useRevealed(data.files.length);
  // A file counts as viewed while its mark matches its current revision, as
  // on bb's list: an edit after marking it brings it back.
  const viewed = useMemo<ReadonlySet<string> | null>(
    () =>
      marks === null
        ? null
        : new Set(data.files.filter((file) => file.revision !== undefined && marks.get(file.path) === file.revision).map((file) => file.path)),
    [marks, data],
  );

  // A viewed file starts folded, as on bb's list, the first time it shows as
  // viewed. Checking a box folds its card and clearing one opens it.
  const [collapsed, setCollapsedState] = useState<ReadonlySet<string>>(() => new Set(memory.collapsed));
  const setCollapsed = (path: string, value: boolean) => {
    const file = data.files.find((entry) => entry.path === path);
    if (file === undefined) return;
    const key = cardKey(file);
    if (value) memory.collapsed.add(key);
    else memory.collapsed.delete(key);
    setCollapsedState(new Set(memory.collapsed));
  };
  useEffect(() => {
    if (viewed === null) return;
    let changed = false;
    for (const file of data.files) {
      const key = cardKey(file);
      if (!viewed.has(file.path) || memory.autoCollapsed.has(key)) continue;
      memory.autoCollapsed.add(key);
      if (!memory.collapsed.has(key)) {
        memory.collapsed.add(key);
        changed = true;
      }
    }
    if (changed) setCollapsedState(new Set(memory.collapsed));
  }, [viewed, data, memory]);
  const toggleViewed = (file: FileEntry, value: boolean) => {
    memory.autoCollapsed.add(cardKey(file));
    setCollapsed(file.path, value);
    setViewed(file, value);
  };
  // Marks or clears every file in a section that has a Viewed box, one
  // markViewed or clearViewed call per file whose mark changes.
  const markSection = (files: FileEntry[], value: boolean) => {
    for (const file of files) {
      if (file.revision === undefined || viewed === null || viewed.has(file.path) === value) continue;
      toggleViewed(file, value);
    }
  };

  const changed = useMemo(() => changedPaths(stored, data.patches), [stored, data]);

  const links = useMemo(() => {
    let number = 0;
    return groups.map(
      (group): ConcernLink => ({
        number: group.kind === "concern" ? ++number : null,
        title: group.title,
        viewed: viewed === null ? null : group.files.filter((file) => viewed.has(file.path)).length,
        total: group.files.length,
        changed: group.files.filter((file) => changed.has(file.path)).length,
      }),
    );
  }, [groups, viewed, changed]);

  // The section at the top of the scroller, for the row to highlight. Sections
  // are few, so reading their positions once per scrolled frame is cheap.
  const [current, setCurrent] = useState(0);
  useEffect(() => {
    const scroller = wrapperRef.current?.closest<HTMLElement>(`[${HOST_ATTR}]`);
    if (!scroller) return;
    let frame = 0;
    const read = () => {
      frame = 0;
      const top = scroller.getBoundingClientRect().top + 24;
      let at = 0;
      scroller.querySelectorAll<HTMLElement>("[data-super-diff-section]").forEach((section, index) => {
        if (section.getBoundingClientRect().top <= top) at = index;
      });
      setCurrent(at);
    };
    const onScroll = () => {
      if (frame === 0) frame = window.requestAnimationFrame(read);
    };
    scroller.addEventListener("scroll", onScroll, { passive: true });
    read();
    return () => {
      scroller.removeEventListener("scroll", onScroll);
      if (frame !== 0) window.cancelAnimationFrame(frame);
    };
  }, [groups]);

  useEffect(() => nav.report(links, current), [nav, links, current]);
  useEffect(() => {
    nav.jump.current = (index: number) => {
      const scroller = wrapperRef.current?.closest<HTMLElement>(`[${HOST_ATTR}]`);
      const section = scroller?.querySelectorAll<HTMLElement>("[data-super-diff-section]")[index];
      if (!scroller || !section) return;
      scroller.scrollTop += section.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
    };
    return () => {
      nav.jump.current = null;
    };
  }, [nav]);

  const jumpToFile = (path: string) => {
    const scroller = wrapperRef.current?.closest<HTMLElement>(`[${HOST_ATTR}]`);
    const toggle = [...(wrapperRef.current?.querySelectorAll("[data-index] button[aria-expanded]") ?? [])].find(
      (button) => button.getAttribute("aria-label")?.replace(/^(Collapse|Expand) /, "") === path,
    );
    const row = toggle?.closest("[data-index]");
    if (!scroller || !row) return;
    scroller.scrollTop += row.getBoundingClientRect().top - scroller.getBoundingClientRect().top - 8;
  };

  const jump = (id: string) => {
    // A note in a collapsed file opens the file first.
    const note = notes.find((entry) => entry.id === id);
    if (note !== undefined) setCollapsed(note.path, false);
    revealAll();
    setHighlightId(id);
    const scroller = wrapperRef.current?.closest<HTMLElement>(`[${HOST_ATTR}]`);
    if (!scroller) return;
    // A collapsed file opens first, so its card may take a few frames to appear.
    let tries = 0;
    const attempt = () => {
      if (!scrollToNote(scroller, id) && tries++ < 20) window.requestAnimationFrame(attempt);
    };
    attempt();
  };
  useEffect(() => {
    if (highlightId === null) return;
    const timer = window.setTimeout(() => setHighlightId(null), 1600);
    return () => window.clearTimeout(timer);
  }, [highlightId]);

  let index = 0;
  let concernNumber = 0;
  return (
    <div ref={wrapperRef}>
      <FilesProps files={data.files} target={data.target}>
        {groups.map((group, groupIndex) => (
          <section key={`${group.kind}:${group.title}`} data-super-diff-section="">
            <ConcernHeader
              number={group.kind === "concern" ? ++concernNumber : null}
              first={groupIndex === 0}
              title={group.title}
              explanation={group.explanation}
              files={group.files.map((file) => ({ path: file.path, summary: group.summaries?.[file.path] }))}
              others={group.others}
              showList={group.kind === "concern" && !ruled}
              viewed={viewed}
              onJump={jumpToFile}
              changed={changed}
              markable={group.files.filter((file) => file.revision !== undefined).length}
              onMarkViewed={(value) => markSection(group.files, value)}
            >
              <NotesBox notes={notesByGroup[groupIndex] ?? []} onJump={jump} />
            </ConcernHeader>
            {group.files.map((file) => (
              <FileCard
                key={file.path}
                file={file}
                index={index++}
                patch={data.patches.get(file.path)}
                split={split}
                wrap={wrap}
                notes={[
                  ...notes.filter((note) => note.path === file.path),
                  ...explaining.filter((entry) => entry.path === file.path).map(explainingNote),
                ]}
                highlightId={highlightId}
                collapsed={collapsed.has(cardKey(file))}
                setCollapsed={setCollapsed}
                viewed={viewed === null || file.revision === undefined ? null : viewed.has(file.path)}
                onViewedChange={toggleViewed}
                onExplain={onExplain}
                preview={preview}
                deferred={index > revealed}
              />
            ))}
          </section>
        ))}
      </FilesProps>
    </div>
  );
}

/**
 * Diff Viewed counts progress from a `files` (and `target`) prop it finds by
 * walking React fibers up from a `[data-index]` row, which is where bb's own
 * DiffFilesPanel keeps them. Carrying the same props here keeps that working.
 */
function FilesProps({ children }: { files: FileEntry[]; target: Target; children: ReactNode }) {
  return <div>{children}</div>;
}

/**
 * bb's Unified/Split and Wrap lines settings. They live in the Diff settings
 * menu, which is not in the page until it opens, so they are read from the
 * props of bb's GitDiffToolbar, found by walking React's fibers up from the
 * toolbar's layout row. Fiber fields are React internals; when the walk finds
 * no such props, the list shows unified and unwrapped.
 */
function readViewSettings(layout: Element): { split: boolean; wrap: boolean } {
  const key = Object.keys(layout).find((name) => name.startsWith("__reactFiber$"));
  type Fiber = { memoizedProps?: unknown; return?: Fiber | null };
  let fiber = key === undefined ? null : ((layout as unknown as Record<string, Fiber | undefined>)[key] ?? null);
  for (let depth = 0; fiber !== null && depth < 12; depth++) {
    const props = fiber.memoizedProps as { displayMode?: unknown; lineOverflowMode?: unknown } | null | undefined;
    if (typeof props === "object" && props !== null && "displayMode" in props) {
      return { split: props.displayMode === "split", wrap: props.lineOverflowMode === "wrap" };
    }
    fiber = fiber.return ?? null;
  }
  return { split: false, wrap: false };
}

/**
 * bb's list scrolls inside `div.overflow-y-auto > div.relative.w-full`, with
 * no attribute of its own. Walk up from the toolbar to the first ancestor that
 * holds one, outside the timeline. `list` is null while bb shows a message in
 * its place, such as "No diff to display.", and `root` is then the nearest
 * ancestor holding the whole toolbar.
 */
function findPanel(doc: Document): { toolbar: HTMLElement; list: HTMLElement | null; root: HTMLElement } | null {
  const toolbar = doc.querySelector<HTMLElement>(TOOLBAR);
  if (toolbar === null) return null;
  let root: HTMLElement | null = null;
  let node: HTMLElement | null = toolbar.parentElement;
  while (node !== null) {
    if (root === null && node.querySelector(LAYOUT) !== null) root = node;
    for (const candidate of node.querySelectorAll<HTMLElement>("div.overflow-y-auto")) {
      if (candidate.hasAttribute(HOST_ATTR) || candidate.closest(TIMELINE) !== null) continue;
      const inner = candidate.firstElementChild;
      if (inner instanceof HTMLElement && inner.classList.contains("relative") && inner.classList.contains("w-full")) {
        return { toolbar, list: candidate, root: node };
      }
    }
    node = node.parentElement;
  }
  return root === null ? null : { toolbar, list: null, root };
}

/** Where the last Super Diffs seen are kept, so a thread's opens drawn from it before the server answers. */
const CACHE_ITEM = "super-diff:recent";
/** How many Super Diffs the cache keeps, most recently shown first. Each is a few kilobytes, at most about 30. */
const CACHE_MAX = 20;

/**
 * The last Super Diff shown for each recent thread and diff target, kept in
 * localStorage. It only decides what the first frame draws; the server's copy
 * replaces it as soon as it arrives, and a thread whose Super Diff is gone is
 * dropped from it.
 */
function recentCache() {
  let entries: [string, StoredSuperDiff][] = [];
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(CACHE_ITEM) ?? "[]");
    if (Array.isArray(parsed)) entries = parsed as [string, StoredSuperDiff][];
  } catch {
    // An unreadable cache is the same as an empty one.
  }
  const save = () => {
    try {
      window.localStorage.setItem(CACHE_ITEM, JSON.stringify(entries));
    } catch {
      // Storage full or blocked: the next open waits for the server, as without a cache.
    }
  };
  return {
    get: (key: string) => entries.find(([entry]) => entry === key)?.[1] ?? null,
    set: (key: string, stored: StoredSuperDiff | null) => {
      const rest = entries.filter(([entry]) => entry !== key);
      if (stored === null && rest.length === entries.length) return;
      if (stored !== null && entries[0]?.[0] === key && entries[0][1].acceptedAt === stored.acceptedAt) return;
      entries = stored === null ? rest : [[key, stored] as [string, StoredSuperDiff], ...rest].slice(0, CACHE_MAX);
      save();
    },
  };
}

function mount(pluginId: string, signal: AbortSignal): () => void {
  const cache = recentCache();
  const style = document.createElement("style");
  style.setAttribute("data-super-diff-style", "");
  style.textContent = STYLE;
  document.head.append(style);

  /** Keyed by thread and picker label, so each diff target has its own Super Diff. */
  const states = new Map<string, ThreadState>();
  const contexts = new Map<string, Promise<DiffContext | string>>();
  const keyOf = (threadId: string, selection: string) => `${threadId}|${selection}`;
  const contextOf = (threadId: string, selection: string) => {
    const key = keyOf(threadId, selection);
    let context = contexts.get(key);
    if (context === undefined) {
      context = resolveContext(threadId, selection);
      contexts.set(key, context);
    }
    return context;
  };

  let listHost: HTMLDivElement | null = null;
  let listRoot: Root | null = null;
  let replaced: HTMLElement | null = null;
  let rowHost: HTMLDivElement | null = null;
  let rowRoot: Root | null = null;
  let frame = 0;
  /** The thread and target the Diff tab is showing, or null when no Diff tab is open. */
  let shownKey: string | null = null;
  /** The last thread the page showed, to notice switching threads. */
  let lastThreadId: string | null = null;

  // What the list last reported for the row's list of concerns.
  let links: ConcernLink[] = [];
  let current = 0;
  /** Which thread and target `links` came from, so another thread's list is never shown in the row. */
  let linksKey: string | null = null;
  /** bb's toolbar summary ("25 files +316 -328") last seen for each key; a change means the diff changed. */
  const summaries = new Map<string, string>();
  // sync() runs on most page mutations, so the count is worked out once per
  // loaded diff and Super Diff rather than rehashing every patch each time.
  const changedCounts = new WeakMap<Loaded, { stored: StoredSuperDiff; count: number }>();
  const changedCountOf = (stored: StoredSuperDiff, data: Loaded) => {
    const cached = changedCounts.get(data);
    if (cached?.stored === stored) return cached.count;
    const count = changedPaths(stored, data.patches).size;
    changedCounts.set(data, { stored, count });
    return count;
  };
  /**
   * Each thread's rules, from its project or the defaults: one request per
   * thread, asked again when the window regains focus, so rules stored by
   * the super-diff-rules skill show without a reload.
   */
  type Rules = { rules: Ruleset; source: "project" | "default" };
  const rulesRequests = new Map<string, Promise<Rules | null>>();
  const rulesLoaded = new Map<string, Rules>();
  const rulesOf = (threadId: string) => {
    let request = rulesRequests.get(threadId);
    if (request === undefined) {
      request = callRpc<{ rules: string; source: "project" | "default" }>(pluginId, "superdiff_rules", { threadId })
        .then((result) => {
          const rules = { rules: JSON.parse(result.rules) as Ruleset, source: result.source };
          rulesLoaded.set(threadId, rules);
          return rules;
        })
        .catch(() => {
          // Tried again on the next focus; meanwhile the tab shows bb's list and the Generate button.
          rulesRequests.delete(threadId);
          return null;
        });
      rulesRequests.set(threadId, request);
    }
    return request;
  };
  /** The project's own ruleset, for its `generated` patterns; null with only the defaults, or before it loads. */
  const projectRulesOf = (threadId: string) => {
    const loaded = rulesLoaded.get(threadId);
    return loaded?.source === "project" ? loaded.rules : null;
  };
  const memories = new Map<string, CardMemory>();
  // One stable callback per key, so the list's hover buttons are not rewired on every render.
  const explainers = new Map<string, (path: string, line: number, side: LineSide, text: string) => void>();
  const setExplainer = (key: string, threadId: string, selection: string) => {
    const handler = (path: string, line: number, side: LineSide, text: string) =>
      void explain(threadId, selection, path, line, side, text);
    explainers.set(key, handler);
    return handler;
  };
  const memoryOf = (key: string) => {
    let memory = memories.get(key);
    if (memory === undefined) {
      memory = { collapsed: new Set(), autoCollapsed: new Set() };
      memories.set(key, memory);
    }
    return memory;
  };
  const nav: Nav = {
    report: (nextLinks, nextCurrent) => {
      if (linksKey === shownKey && nextCurrent === current && JSON.stringify(nextLinks) === JSON.stringify(links)) return;
      linksKey = shownKey;
      links = nextLinks;
      current = nextCurrent;
      schedule();
    },
    jump: { current: null },
  };

  const unmountLater = (root: Root | null) => {
    if (root !== null) setTimeout(() => root.unmount(), 0);
  };

  /** Puts bb's own list back. */
  const showOriginal = () => {
    replaced?.removeAttribute(REPLACED_ATTR);
    replaced = null;
    unmountLater(listRoot);
    listRoot = null;
    listHost?.remove();
    listHost = null;
  };

  const removeRow = () => {
    unmountLater(rowRoot);
    rowRoot = null;
    rowHost?.remove();
    rowHost = null;
  };

  const fail = (key: string, cause: unknown) => {
    states.set(key, { phase: "error", message: cause instanceof Error ? cause.message : String(cause) });
    schedule();
  };

  type GetResult = { stored: string | null; requestedAt: string | null; explaining: Explaining[] };

  /** Moves to whatever superdiff_get found: waiting on the agent, a stored Super Diff, or nothing yet. */
  const apply = (threadId: string, selection: string, result: GetResult) => {
    const key = keyOf(threadId, selection);
    const stored = result.stored === null ? null : (JSON.parse(result.stored) as StoredSuperDiff);
    cache.set(key, stored);
    const current = states.get(key);
    // A request newer than what is stored means the agent is still working on it.
    if (result.requestedAt !== null && (stored === null || stored.acceptedAt < result.requestedAt)) {
      states.set(key, { phase: "generating", requestedAt: result.requestedAt });
      void poll(threadId, selection, result.requestedAt);
    } else if (current?.phase === "ready" && stored !== null && current.stored.acceptedAt === stored.acceptedAt) {
      // The cached copy drawn first was the current one: keep the diff it is loading.
      states.set(key, { ...current, stored, explaining: result.explaining });
      if (result.explaining.length > 0) void watchExplains(threadId, selection);
    } else {
      // A stored Super Diff opens by default; Original is one click away.
      states.set(
        key,
        stored === null ? { phase: "idle" } : { phase: "ready", showing: "original", stored, data: null, explaining: result.explaining },
      );
      if (result.explaining.length > 0) void watchExplains(threadId, selection);
      if (stored !== null) void show(threadId, selection, "super");
      else void groupByRules(threadId, selection);
    }
    schedule();
  };

  /**
   * With no Super Diff stored, groups the diff by the thread's rules and
   * shows that instead of bb's list. Leaves the Generate button alone if the
   * rules or diff can't be read, or the state moved on while they loaded.
   * Keeps whichever view was on show when it groups again.
   */
  const groupByRules = async (threadId: string, selection: string) => {
    const key = keyOf(threadId, selection);
    const ruledNow = (state: ThreadState | undefined) => state?.phase === "idle" || (state?.phase === "ready" && state.ruled !== undefined);
    if (!ruledNow(states.get(key))) return;
    try {
      const context = await contextOf(threadId, selection);
      if (typeof context === "string") return;
      const rules = await rulesOf(threadId);
      if (rules === null) return;
      const data = await loadDiff(context);
      const latest = states.get(key);
      if (!ruledNow(latest)) return;
      states.set(key, {
        phase: "ready",
        showing: latest?.phase === "ready" ? latest.showing : "super",
        stored: ruledSuperDiff(rules.rules, context.target, data.files),
        data,
        ruled: rules.source,
      });
      schedule();
    } catch {
      // The Generate button stays, as before rules existed.
    }
  };

  const onFocus = () => {
    rulesRequests.clear();
    if (shownKey === null) return;
    const state = states.get(shownKey);
    const [threadId, ...rest] = shownKey.split("|");
    if (threadId && state?.phase === "ready" && state.ruled !== undefined) void groupByRules(threadId, rest.join("|"));
  };
  window.addEventListener("focus", onFocus);
  signal.addEventListener("abort", () => window.removeEventListener("focus", onFocus));

  /** Asks the server for a stored Super Diff, once per thread and target. */
  const check = async (threadId: string, selection: string) => {
    const key = keyOf(threadId, selection);
    // The copy from the last visit draws the outline at once, and starts the
    // diff loading while the server confirms it.
    const cached = cache.get(key);
    states.set(key, cached === null ? { phase: "checking" } : { phase: "ready", showing: "original", stored: cached, data: null });
    if (cached !== null) void show(threadId, selection, "super");
    try {
      const context = await contextOf(threadId, selection);
      if (typeof context === "string") return fail(key, context);
      apply(threadId, selection, await callRpc<GetResult>(pluginId, "superdiff_get", { threadId, target: context.target }));
    } catch (cause) {
      fail(key, cause);
    }
  };

  /**
   * While the tab shows the Generate button or a Super Diff, checks for a
   * newer one stored another way, such as an agent running `bb super-diff
   * submit` on its own, and shows it. Each check asks only for timestamps;
   * the Super Diff itself is fetched when one is newer. Stops when the tab
   * moves to another thread or target, starts generating, or closes; sync
   * starts it again when the tab comes back. Skips the request while the
   * window is hidden.
   */
  const storedWatching = new Set<string>();
  const acceptedAtOf = (state: ThreadState | undefined) =>
    state?.phase === "ready" ? state.stored.acceptedAt : state?.phase === "idle" ? null : undefined;
  const watchStored = async (threadId: string, selection: string) => {
    const key = keyOf(threadId, selection);
    if (storedWatching.has(key)) return;
    storedWatching.add(key);
    try {
      while (!signal.aborted) {
        await new Promise((resolve) => setTimeout(resolve, POLL_MS));
        if (shownKey !== key || acceptedAtOf(states.get(key)) === undefined) return;
        if (document.visibilityState === "hidden") continue;
        const context = await contextOf(threadId, selection);
        if (typeof context === "string") return;
        // A failed request is tried again next time; the tab stays as it is.
        const version = await callRpc<{ acceptedAt: string | null; requestedAt: string | null }>(pluginId, "superdiff_version", {
          threadId,
          target: context.target,
        }).catch(() => null);
        const known = acceptedAtOf(states.get(key));
        if (version === null || known === undefined) continue;
        const newer = version.acceptedAt !== null && version.acceptedAt !== known;
        const asked = version.requestedAt !== null && (known === null || known < version.requestedAt);
        if (!newer && !asked) continue;
        const result = await callRpc<GetResult>(pluginId, "superdiff_get", { threadId, target: context.target }).catch(() => null);
        const latest = states.get(key);
        if (result === null || acceptedAtOf(latest) !== known) continue;
        const stored = result.stored === null ? null : (JSON.parse(result.stored) as StoredSuperDiff);
        cache.set(key, stored);
        if (latest?.phase === "ready" && latest.ruled === undefined && stored !== null && !asked) {
          // Keeps the loaded diff and whichever view is on show.
          states.set(key, { ...latest, stored, explaining: result.explaining });
          schedule();
          continue;
        }
        return apply(threadId, selection, result);
      }
    } finally {
      storedWatching.delete(key);
    }
  };

  /**
   * The diff changed under us: bb's file and line counts moved. The thread's
   * base branch may have changed, which makes it a different diff with its
   * own Super Diff (or none), so the base is looked up again. On the same
   * base, a Super Diff on show reloads the diff, so new files show under Not
   * yet grouped and the row says it is out of date.
   */
  const refresh = async (threadId: string, selection: string) => {
    const key = keyOf(threadId, selection);
    const before = await contextOf(threadId, selection);
    contexts.delete(key);
    const after = await contextOf(threadId, selection);
    const current = states.get(key);
    if (typeof before === "string" || typeof after === "string" || targetKey(before.target) !== targetKey(after.target)) {
      return check(threadId, selection);
    }
    if (current?.phase !== "ready" || current.data === null) return;
    try {
      const data = await loadDiff(after);
      const latest = states.get(key);
      if (latest?.phase === "ready" && latest.stored === current.stored) {
        const rules = latest.ruled !== undefined ? rulesLoaded.get(threadId) : undefined;
        states.set(key, { ...latest, data, ...(rules ? { stored: ruledSuperDiff(rules.rules, after.target, data.files) } : {}) });
        schedule();
      }
    } catch (cause) {
      fail(key, cause);
    }
  };

  /** Asks a fork of the thread to explain one line, and shows its card at once. */
  const explain = async (threadId: string, selection: string, path: string, line: number, side: LineSide, text: string) => {
    const key = keyOf(threadId, selection);
    const current = states.get(key);
    if (current?.phase !== "ready" || current.ruled !== undefined) return;
    if (current.explaining?.some((entry) => entry.path === path && entry.line === line && entry.side === side)) return;
    try {
      const context = await contextOf(threadId, selection);
      if (typeof context === "string") return fail(key, context);
      const { requestedAt } = await callRpc<{ requestedAt: string }>(pluginId, "superdiff_explain", {
        threadId,
        target: context.target,
        path,
        line,
        side,
        text: text.trimEnd(),
      });
      const latest = states.get(key);
      if (latest?.phase !== "ready") return;
      states.set(key, { ...latest, explaining: [...(latest.explaining ?? []), { path, line, side, requestedAt }] });
      schedule();
      void watchExplains(threadId, selection);
    } catch (cause) {
      fail(key, cause);
    }
  };

  /** Polls while Explain this notes are being written, and picks each one up as it is stored. */
  const watching = new Set<string>();
  const watchExplains = async (threadId: string, selection: string) => {
    const key = keyOf(threadId, selection);
    if (watching.has(key)) return;
    watching.add(key);
    try {
      while (!signal.aborted) {
        await new Promise((resolve) => setTimeout(resolve, POLL_MS));
        const current = states.get(key);
        if (current?.phase !== "ready" || (current.explaining ?? []).length === 0) return;
        const context = await contextOf(threadId, selection);
        if (typeof context === "string") return;
        const result = await callRpc<{ stored: string | null; explaining: Explaining[] }>(pluginId, "superdiff_get", {
          threadId,
          target: context.target,
        });
        const latest = states.get(key);
        if (latest?.phase !== "ready" || result.stored === null) return;
        const stored = JSON.parse(result.stored) as StoredSuperDiff;
        const changed = stored.submission.annotations.length !== latest.stored.submission.annotations.length;
        states.set(key, { ...latest, stored: changed ? stored : latest.stored, explaining: result.explaining });
        schedule();
      }
    } catch {
      // A failed poll leaves the cards as they are; reopening the tab checks again.
    } finally {
      watching.delete(key);
    }
  };

  /** Waits for the agent's submission, then shows it. */
  const poll = async (threadId: string, selection: string, requestedAt: string) => {
    const key = keyOf(threadId, selection);
    while (!signal.aborted) {
      await new Promise((resolve) => setTimeout(resolve, POLL_MS));
      const current = states.get(key);
      if (current?.phase !== "generating" || current.requestedAt !== requestedAt) return;
      try {
        const context = await contextOf(threadId, selection);
        if (typeof context === "string") return fail(key, context);
        const result = await callRpc<{ stored: string | null }>(pluginId, "superdiff_get", { threadId, target: context.target });
        const stored = result.stored === null ? null : (JSON.parse(result.stored) as StoredSuperDiff);
        if (stored !== null && stored.acceptedAt >= requestedAt) {
          cache.set(key, stored);
          const data = await loadDiff(context);
          states.set(key, { phase: "ready", showing: "super", stored, data });
          schedule();
          return;
        }
        schedule(); // keeps "asked N min ago" current
      } catch (cause) {
        return fail(key, cause);
      }
    }
  };

  const generate = async (threadId: string, selection: string) => {
    const key = keyOf(threadId, selection);
    try {
      const context = await contextOf(threadId, selection);
      if (typeof context === "string") return fail(key, context);
      const { requestedAt } = await callRpc<{ requestedAt: string }>(pluginId, "superdiff_generate", { threadId, target: context.target });
      states.set(key, { phase: "generating", requestedAt });
      schedule();
      void poll(threadId, selection, requestedAt);
    } catch (cause) {
      fail(key, cause);
    }
  };

  const show = async (threadId: string, selection: string, showing: "super" | "original") => {
    const key = keyOf(threadId, selection);
    const current = states.get(key);
    if (current?.phase !== "ready") return;
    states.set(key, { ...current, showing });
    schedule();
    if (showing === "super" && current.data === null) {
      try {
        const context = await contextOf(threadId, selection);
        if (typeof context === "string") return fail(key, context);
        const data = await loadDiff(context);
        const latest = states.get(key);
        if (latest?.phase === "ready") states.set(key, { ...latest, data });
        schedule();
      } catch (cause) {
        fail(key, cause);
      }
    }
  };

  const sync = () => {
    frame = 0;
    if (signal.aborted) return;
    const threadId = threadIdFromPath(window.location.pathname);
    if (threadId !== null && threadId !== lastThreadId) {
      lastThreadId = threadId;
      // Viewed files start folded again on each visit to a thread.
      for (const memory of memories.values()) memory.autoCollapsed.clear();
    }
    const panel = findPanel(document);
    if (threadId === null || panel === null) {
      shownKey = null;
      // A list or row bb has taken out stays mounted, to be put back with what it drew when the toolbar returns.
      return;
    }
    const toolbarRoot = panel.root;
    const layout = toolbarRoot.querySelector<HTMLElement>(LAYOUT);
    if (layout === null) {
      shownKey = null;
      return;
    }
    const summaryEl = toolbarRoot.querySelector(SUMMARY);
    const summary = summaryEl?.getAttribute("title") ?? summaryEl?.textContent ?? "";
    const selection = readSelection(toolbarRoot);
    const { split, wrap } = readViewSettings(layout);

    if (rowHost === null) {
      rowHost = document.createElement("div");
      rowHost.setAttribute(ROW_ATTR, "");
      rowRoot = createRoot(rowHost);
    }
    // bb redraws its toolbar now and then; moving the row keeps what it drew, where a new one would show empty for a frame.
    if (!rowHost.isConnected || rowHost.previousElementSibling !== layout) layout.after(rowHost);
    const key = keyOf(threadId, selection);
    shownKey = key;
    if (!states.has(key)) {
      void check(threadId, selection);
      // A stored Super Diff needs them too, for the project's Generated files patterns.
      if (!rulesLoaded.has(threadId)) void rulesOf(threadId).then(schedule);
    }
    const lastSummary = summaries.get(key);
    if (summary !== "" && summary !== lastSummary) {
      summaries.set(key, summary);
      if (lastSummary !== undefined) void refresh(threadId, selection);
    }
    const state = states.get(key) ?? { phase: "checking" as const };
    if (state.phase === "idle" || state.phase === "ready") void watchStored(threadId, selection);
    const fileCount = summary === "No changes" ? 0 : Number(/^(\d+) files?/.exec(summary)?.[1] ?? NaN);
    const showingSuper = state.phase === "ready" && state.showing === "super";
    // The list reports its concerns once it has drawn; until then they come from the stored Super Diff.
    const rowLinks =
      state.phase !== "ready" || !showingSuper
        ? []
        : state.data !== null && linksKey === key
          ? links
          : state.stored.submission.concerns.map((concern, index) => ({ number: index + 1, title: concern.title, viewed: null, total: concern.files.length }));
    rowRoot?.render(
      <SuperDiffRow
        state={state}
        // bb reads "No changes" for a moment while it loads; with a Super Diff on show and its diff not loaded, that is not news.
        fileCount={Number.isFinite(fileCount) && !(fileCount === 0 && state.phase === "ready" && state.data === null) ? fileCount : null}
        onGenerate={() => void generate(threadId, selection)}
        onShow={(showing) => void show(threadId, selection, showing)}
        concernLinks={rowLinks}
        introKey={key}
        changedCount={state.phase === "ready" && state.data !== null ? changedCountOf(state.stored, state.data) : 0}
        current={current}
        onJump={(index) => nav.jump.current?.(index)}
      />,
    );

    if (panel.list === null || state.phase !== "ready" || state.showing !== "super") {
      if (listHost !== null) showOriginal();
      return;
    }
    if (listHost === null) {
      listHost = document.createElement("div");
      listHost.setAttribute(HOST_ATTR, "");
      listHost.className = "min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-4 pb-3";
      listRoot = createRoot(listHost);
    }
    // bb swaps its list element when its own data loads; moving ours next to
    // the new one keeps what it drew, where a new root would show empty for a frame.
    if (replaced !== panel.list || !listHost.isConnected || listHost.previousElementSibling !== panel.list) {
      replaced?.removeAttribute(REPLACED_ATTR);
      panel.list.after(listHost);
      panel.list.setAttribute(REPLACED_ATTR, "");
      replaced = panel.list;
    }
    if (state.data === null) {
      listRoot?.render(<OutlineList key={key} stored={state.stored} />);
      return;
    }
    listRoot?.render(
      <GroupedList
        key={key}
        threadId={threadId}
        data={state.data}
        stored={state.stored}
        split={split}
        wrap={wrap}
        nav={nav}
        memory={memoryOf(key)}
        explaining={state.explaining ?? []}
        onExplain={state.ruled !== undefined ? undefined : (explainers.get(key) ?? setExplainer(key, threadId, selection))}
        rules={projectRulesOf(threadId)}
        ruled={state.ruled !== undefined}
      />,
    );
  };

  const schedule = () => {
    if (frame === 0) frame = window.requestAnimationFrame(sync);
  };
  const observer = new MutationObserver((records) => {
    // Ignore churn inside Super Diff's own nodes; bb's re-renders are what matter.
    const ours = (node: Node) =>
      (listHost !== null && listHost.contains(node)) || (rowHost !== null && rowHost.contains(node));
    if (records.every((record) => ours(record.target))) return;
    schedule();
  });
  observer.observe(document.body, {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
    attributeFilter: ["aria-label", "aria-pressed", "title"],
  });
  // Keeps "generated N min ago" current.
  const clock = window.setInterval(schedule, 30_000);
  schedule();

  return () => {
    observer.disconnect();
    window.clearInterval(clock);
    if (frame !== 0) window.cancelAnimationFrame(frame);
    showOriginal();
    removeRow();
    style.remove();
  };
}

export default definePluginApp((app) => {
  app.slots.experimental_appOverlay({ id: "markdown-preview", component: PreviewPortals });
  app.contentScripts.register({
    id: "super-diff-grouped-list",
    mount({ pluginId, signal }) {
      return mount(pluginId, signal);
    },
  });
});
