// One row of a list of issues or pull requests: who it is assigned to, what
// it is, the facts that list cares about, and the two things worth doing from
// here. Drawn like the sweeps' rows, and the same height as before: an icon
// button is no taller than the line of text beside it.
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { UrlLink } from "@get-bb/plugin-sdk/app";
import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react";
import {
  BubbleChatAddIcon,
  BubbleChatIcon,
  Bug01Icon,
  CircleIcon,
  Copy01Icon,
  SparklesIcon,
  TaskDone01Icon,
  Tick02Icon,
  UserAdd01Icon,
} from "@hugeicons/core-free-icons";

import { writeLinkToClipboard } from "../copy-link/copy-link";
import { cn } from "../lib/cn";
import { StartingThreadLine, THREAD_EDGE_INSET, ThreadLine, type ThreadStatus } from "../thread-status/thread-status";

/** How long the tick stays up before the copy glyph returns. */
const COPIED_MS = 1500;

// Written out rather than set as Tailwind classes: bb's stylesheet is
// prebuilt, so an arbitrary colour class a plugin invents has no rule.
const INITIAL_COLORS = ["#6b4fbb", "#1b7f5a", "#b4530a", "#2a5fb0", "#8a2f6b"];
const UNASSIGNED = "#f08a24";

function Initial({ login }: { login: string }) {
  return (
    <span
      style={{ background: INITIAL_COLORS[login.charCodeAt(0) % INITIAL_COLORS.length] }}
      className="inline-flex size-4 shrink-0 items-center justify-center rounded-full text-[9px] font-medium uppercase leading-none text-white"
    >
      {login[0]}
    </span>
  );
}

/**
 * Initials when someone owns it, and the glyph gh-context draws for a pull
 * request nobody has been asked to review when nobody does. Most rows are the
 * second case: on a real repository seven issues in ten have no assignee.
 */
export function Assignees({ logins }: { logins: readonly string[] }) {
  if (logins.length === 0) {
    return (
      <span style={{ color: UNASSIGNED }} title="Nobody assigned" className="inline-flex shrink-0">
        <HugeiconsIcon icon={UserAdd01Icon} aria-hidden="true" className="size-3.5" />
      </span>
    );
  }
  return (
    <span className="inline-flex shrink-0 -space-x-1" title={logins.join(", ")}>
      {logins.slice(0, 3).map((login) => (
        <Initial key={login} login={login} />
      ))}
    </span>
  );
}

/**
 * What a row's thread is doing, from bb's sidebar. The page provides it once,
 * from useThreadStatus, so the views between need not
 * pass it down; the stories provide fixtures.
 */
export const ThreadStatusContext = createContext<(threadId: string | null) => ThreadStatus | null>(() => null);

/**
 * Each row's Start thread box, by its number, while the row's button has it
 * open, and whether its thread is starting. From the page, so the views
 * between need not pass it down. Issues and pull requests share GitHub's
 * numbering, so the number alone names the row.
 */
export interface StartThreadRows {
  /** The box under the row; null for every row without one. */
  boxFor: (number: number) => ReactNode;
  /** The row's thread is being started from its box. */
  isStarting: (number: number) => boolean;
  /** The thread just started from the row, until the page's data lists it. */
  startedThread: (number: number) => string | null;
}

export const StartThreadContext = createContext<StartThreadRows>({
  boxFor: () => null,
  isStarting: () => false,
  startedThread: () => null,
});

function RowAction({
  icon,
  label,
  expanded,
  disabled = false,
  onClick,
}: {
  icon: IconSvgElement;
  label: string;
  /** Set on a button that opens something under the row; it stays pressed while that is open. */
  expanded?: boolean;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-expanded={expanded}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        "shrink-0 cursor-pointer rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground disabled:cursor-default disabled:opacity-50 disabled:hover:bg-transparent",
        expanded && "bg-accent text-foreground",
      )}
    >
      <HugeiconsIcon icon={icon} aria-hidden="true" className="size-3.5" />
    </button>
  );
}

/** One chip style for the type and every label. */
const LABEL_CHIP = "max-w-32 truncate rounded-full border border-border px-1.5 text-[11px] leading-4 text-muted-foreground";

/** At most this many label chips; the rest count as "+N". */
const MAX_LABELS = 3;

/** A chip the list can filter by: a button when it can, plain text when it cannot. */
function Chip({ className, title, onPick, children }: { className: string; title: string; onPick?: () => void; children: ReactNode }) {
  if (onPick === undefined) {
    return (
      <span className={className} title={title}>
        {children}
      </span>
    );
  }
  return (
    <button
      type="button"
      title={`${title}. Show only these`}
      onClick={onPick}
      className={cn(className, "cursor-pointer hover:border-foreground/30 hover:text-foreground")}
    >
      {children}
    </button>
  );
}

/**
 * An issue's labels as small neutral chips after its title. With `onPick`,
 * each is a button that filters the list to that label.
 */
export function Labels({ names, onPick }: { names: readonly string[]; onPick?: (name: string) => void }) {
  if (names.length === 0) return null;
  const shown = names.slice(0, MAX_LABELS);
  const more = names.length - shown.length;
  return (
    <span className="flex shrink-0 items-center gap-1">
      {shown.map((name) => (
        <Chip key={name} className={LABEL_CHIP} title={name} onPick={onPick && (() => onPick(name))}>
          {name}
        </Chip>
      ))}
      {more > 0 ? (
        <span className="text-[11px] leading-4 text-muted-foreground" title={names.slice(MAX_LABELS).join(", ")}>
          +{more}
        </span>
      ) : null}
    </span>
  );
}

/** Glyphs for GitHub's default issue types; a type an organization adds gets a dot. */
const TYPE_ICONS: Record<string, IconSvgElement> = { Bug: Bug01Icon, Task: TaskDone01Icon, Feature: SparklesIcon };

/** GitHub's issue type, such as Bug: a label chip with the type's glyph inside, drawn before the labels. */
export function IssueType({ name, onPick }: { name: string; onPick?: (name: string) => void }) {
  return (
    <Chip className={cn(LABEL_CHIP, "inline-flex shrink-0 items-center gap-0.5")} title={`Type: ${name}`} onPick={onPick && (() => onPick(name))}>
      <HugeiconsIcon icon={TYPE_ICONS[name] ?? CircleIcon} aria-hidden="true" className="size-3 shrink-0" />
      {name}
    </Chip>
  );
}

export function ItemRow({
  number,
  title,
  url,
  facts,
  assignees,
  labels,
  issueType,
  onLabel,
  onIssueType,
  threadId: listedThreadId,
  onThread,
}: {
  number: number;
  title: string;
  url: string;
  /** What this list says about the row, drawn muted before the actions. */
  facts: ReactNode;
  /** Left out where the list is already about one person's own work. */
  assignees?: readonly string[];
  /** The issue's label names, drawn after the title. */
  labels?: readonly string[];
  /** GitHub's issue type, such as Bug, drawn before the labels. */
  issueType?: string | null;
  /** Filters the list to a label; without it the chips are plain text. */
  onLabel?: (name: string) => void;
  /** Filters the list to an issue type; without it the chip is plain text. */
  onIssueType?: (name: string) => void;
  /** The thread this plugin started for the row, if it started one. */
  threadId: string | null;
  /** Opens the thread when there is one, and otherwise offers to start one. */
  onThread: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const threadStatus = useContext(ThreadStatusContext);
  const rows = useContext(StartThreadContext);
  const startThreadBox = rows.boxFor(number);
  const threadId = listedThreadId ?? rows.startedThread(number);
  const starting = threadId === null && rows.isStarting(number);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // The list can unmount the row mid-tick.
  useEffect(
    () => () => {
      if (timer.current !== null) clearTimeout(timer.current);
    },
    [],
  );

  const copy = async () => {
    if (!(await writeLinkToClipboard(`${title} (#${number})`, url))) return;
    setCopied(true);
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), COPIED_MS);
  };

  return (
    <li className={cn("px-3 py-2", threadId !== null && cn(THREAD_EDGE_INSET, "pl-[10px]"))}>
      <div className="flex items-center justify-between gap-3">
        <span className="flex min-w-0 items-center gap-2">
          <UrlLink href={url} className="min-w-0 truncate hover:underline">
            <span className="tabular-nums text-muted-foreground">#{number}</span> {title}
          </UrlLink>
          {issueType ? <IssueType name={issueType} onPick={onIssueType} /> : null}
          {labels === undefined ? null : <Labels names={labels} onPick={onLabel} />}
        </span>
        <span className="flex shrink-0 items-center gap-2 text-xs tabular-nums text-muted-foreground">
          {assignees === undefined ? null : <Assignees logins={assignees} />}
          {facts}
          <span className="flex items-center gap-0.5">
            <RowAction
              icon={threadId === null && !starting ? BubbleChatAddIcon : BubbleChatIcon}
              label={starting ? "Starting a thread" : threadId === null ? "Start a thread" : "Open the thread"}
              expanded={threadId === null && !starting ? startThreadBox !== null : undefined}
              disabled={starting}
              onClick={onThread}
            />
            <RowAction
              icon={copied ? Tick02Icon : Copy01Icon}
              label={copied ? "Copied" : "Copy link"}
              onClick={() => void copy()}
            />
          </span>
        </span>
      </div>
      {startThreadBox}
      {starting ? <StartingThreadLine title={`${title} (#${number})`} /> : null}
      {/* Open thread is the icon on the right; what the thread is doing goes under the title. */}
      {threadId === null ? null : <ThreadLine status={threadStatus(threadId)} onOpen={onThread} />}
    </li>
  );
}
