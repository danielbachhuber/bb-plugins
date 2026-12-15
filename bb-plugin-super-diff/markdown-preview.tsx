// A markdown file's card can show the file rendered instead of its diff.
// The text comes from bb's git plugin (`fileSide`), and bb's own Markdown
// renders it, resolving relative links and images against the file's place
// in the workspace.
//
// The list is a content script's own React root, outside bb's providers, and
// bb's Markdown needs them (its query client, its navigation). So the card
// draws an empty slot, and `PreviewPortals`, registered as an app overlay and
// so rendered inside bb's providers, portals the Markdown into each slot.
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { Markdown, type MarkdownProps } from "@get-bb/plugin-sdk/app";
import type { DiffFile as FileEntry, DiffTarget as Target } from "./grouping";
import { PatchSkeleton } from "./outline";

const MARKDOWN = /\.(md|markdown|mdx)$/i;

export function isMarkdownPath(path: string): boolean {
  return MARKDOWN.test(path);
}

/** Where a preview reads from: the diff's environment and target, and what bb's file listing returned with it. */
export type PreviewSource = {
  threadId: string;
  environmentId: string;
  target: Target;
  /** The merge base commit bb compared against; null for uncommitted changes. */
  mergeBaseRef: string | null;
  /** The repository's absolute path, which relative links resolve from. */
  rootPath: string;
};

/** Paths showing their preview, kept outside the list so the choice survives it remounting. */
const previewing = new Set<string>();

export function usePreviewing(path: string): [boolean, (on: boolean) => void] {
  const [on, setOn] = useState(() => previewing.has(path));
  return [
    on,
    (next) => {
      if (next) previewing.add(path);
      else previewing.delete(path);
      setOn(next);
    },
  ];
}

const SEGMENT_BUTTON =
  "inline-flex cursor-pointer items-center rounded px-1.5 h-5 text-[11px] font-medium text-muted-foreground transition-colors hover:text-foreground aria-pressed:bg-state-active aria-pressed:text-foreground";

/** Diff | Preview, in the card's header. */
export function PreviewToggle({ on, onChange, label }: { on: boolean; onChange: (on: boolean) => void; label: string }) {
  return (
    <span className="mr-1 inline-flex items-center gap-0.5 rounded-md border border-border p-px" role="group" aria-label={`Show ${label} as`}>
      <button type="button" className={SEGMENT_BUTTON} aria-pressed={!on} onClick={() => onChange(false)}>
        Diff
      </button>
      <button type="button" className={SEGMENT_BUTTON} aria-pressed={on} onClick={() => onChange(true)}>
        Preview
      </button>
    </span>
  );
}

type FileSideQuery =
  | { target: "uncommitted"; path: string; side: "old" | "new" }
  | { target: "all" | "branch_committed"; mergeBaseRef: string; path: string; side: "old" | "new" };

function fileSideQuery(source: PreviewSource, path: string, side: "old" | "new"): FileSideQuery | null {
  if (source.target.type === "uncommitted") return { target: "uncommitted", path, side };
  if (source.mergeBaseRef === null) return null;
  return { target: source.target.type, mergeBaseRef: source.mergeBaseRef, path, side };
}

type FileSideResult = { outcome: string; file?: { content: string } };

type TextState = { phase: "loading" } | { phase: "ready"; text: string } | { phase: "error"; message: string };

/** One request per preview opened, when it opens. */
function useFileText(source: PreviewSource, path: string, side: "old" | "new", revision: string | undefined): TextState {
  const [state, setState] = useState<TextState>({ phase: "loading" });
  useEffect(() => {
    const query = fileSideQuery(source, path, side);
    if (query === null) {
      setState({ phase: "error", message: "bb did not say which commit this diff compares against." });
      return;
    }
    let cancelled = false;
    setState({ phase: "loading" });
    fetch("/api/v1/plugins/bb--git/rpc/fileSide", {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ environmentId: source.environmentId, query }),
    })
      .then(async (response) => {
        const body = (await response.json().catch(() => null)) as { ok?: boolean; result?: FileSideResult } | null;
        if (cancelled) return;
        const content = body?.ok === true ? body.result?.file?.content : undefined;
        setState(
          typeof content === "string"
            ? { phase: "ready", text: content }
            : { phase: "error", message: "bb could not read this file to preview it." },
        );
      })
      .catch(() => {
        if (!cancelled) setState({ phase: "error", message: "bb could not read this file to preview it." });
      });
    return () => {
      cancelled = true;
    };
  }, [source.environmentId, source.target.type, source.mergeBaseRef, path, side, revision]);
  return state;
}

/** A slot a card has drawn, and what to render into it. */
type Slot = { element: HTMLElement; props: MarkdownProps };

const slots = new Map<string, Slot>();
const listeners = new Set<() => void>();
let snapshot: Slot[] = [];

function publish(): void {
  snapshot = [...slots.values()];
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

let nextSlot = 0;

/** Renders every open preview into its card. Registered as an app overlay, so bb's Markdown has the providers it needs. */
export function PreviewPortals() {
  const open = useSyncExternalStore(subscribe, () => snapshot);
  return <>{open.map((slot, index) => createPortal(<Markdown {...slot.props} />, slot.element, `preview-${index}`))}</>;
}

/** The file rendered as markdown: its new version, or its last version when the change deletes it. */
export function MarkdownFilePreview({ source, file }: { source: PreviewSource; file: FileEntry }) {
  const side = file.changeKind === "deleted" ? "old" : "new";
  const state = useFileText(source, file.path, side, file.revision);
  const slotRef = useRef<HTMLDivElement | null>(null);
  const [id] = useState(() => `slot-${nextSlot++}`);
  const text = state.phase === "ready" ? state.text : null;
  useEffect(() => {
    const element = slotRef.current;
    if (text === null || element === null) return;
    slots.set(id, {
      element,
      props: {
        content: text,
        experimental_document: {
          threadId: source.threadId,
          rootPath: source.rootPath,
          target: { kind: "workspace", environmentId: source.environmentId, path: file.path },
        },
      },
    });
    publish();
    return () => {
      slots.delete(id);
      publish();
    };
  }, [id, text, source.threadId, source.rootPath, source.environmentId, file.path]);
  if (state.phase === "loading") return <PatchSkeleton />;
  if (state.phase === "error") return <div className="px-3 py-3 text-xs text-muted-foreground">{state.message}</div>;
  return <div ref={slotRef} className="px-5 py-4" />;
}
