// What bb's own sidebar row icon says, as the goal donut shows it. On a
// thread with a goal the donut takes the icon's place, so every state bb can
// show needs one here. The record is keyed by the SDK's list of states, so a
// state bb adds fails the typecheck until it is mapped, and the "Every bb row
// state" story in goals.stories.tsx then draws it beside bb's own icon.
import type { PluginSidebarThreadIndicator } from "@get-bb/plugin-sdk/app";

import type { DonutActivity } from "./goal-line";

/** bb's states, plus archived, which bb draws from the thread rather than as a state. */
export type BbRowState = PluginSidebarThreadIndicator | "archived";

export const ROW_STATES: Record<BbRowState, { label: string; activity: DonutActivity; note: string }> = {
  none: { label: "Idle", activity: null, note: "bb shows nothing" },
  runtime: { label: "Working", activity: "working", note: "donut spins" },
  workflow: { label: "Workflow running", activity: "working", note: "donut spins" },
  "background-agent": { label: "Background agent", activity: "working", note: "donut spins" },
  "background-command": { label: "Background command", activity: "working", note: "donut spins" },
  "plan-mode": { label: "Plan mode", activity: "working", note: "donut spins" },
  goal: { label: "Codex goal active", activity: "working", note: "donut spins" },
  "working-draft": { label: "Working, with a draft", activity: "working", note: "donut spins" },
  "waiting-for-input": { label: "Needs your input", activity: "waiting", note: "done arc blue" },
  "queued-waiting": { label: "Message queued", activity: "queued", note: "same as idle; bb's icon alone on a retry" },
  "unread-error": { label: "Failed, unread", activity: "error", note: "bb's icon, no donut" },
  "queued-failed": { label: "Queued message failed", activity: "error", note: "bb's icon, no donut" },
  "unread-success": { label: "Finished, unread", activity: "unread", note: "done arc darker" },
  draft: { label: "Unsent draft", activity: "draft", note: "bb's draft icon" },
  archived: { label: "Archived", activity: null, note: "donut shows the outcome" },
};

/**
 * bb's accessible label for each state's icon, as bb's thread-list plugin
 * writes them. The sidebar donut reads the label off bb's hidden icon to
 * know the thread's state.
 */
export const BB_STATE_LABELS: Record<Exclude<BbRowState, "none">, string> = {
  "unread-error": "Unread thread failed",
  "waiting-for-input": "Thread needs user input",
  "working-draft": "Thread working with unsubmitted draft",
  workflow: "Workflow running",
  "background-agent": "Background agent running",
  "background-command": "Background command running",
  "plan-mode": "Plan mode active",
  goal: "Goal active",
  runtime: "Thread working",
  "queued-failed": "Queued message failed to send",
  "queued-waiting": "Thread has a message waiting to send",
  draft: "Thread has unsubmitted draft",
  "unread-success": "Unread thread succeeded",
  archived: "Archived thread",
};

const STATE_BY_LABEL = new Map(Object.entries(BB_STATE_LABELS).map(([state, label]) => [label, state as BbRowState]));

/** The state behind bb's icon label; "none" with no icon or a label this doesn't know. */
export function rowStateOf(label: string | null | undefined): BbRowState {
  return (label && STATE_BY_LABEL.get(label)) || "none";
}

/**
 * bb's state, or waiting when the thread has an open Impromptu UI card above
 * its composer and bb shows it as idle or finished. bb counts only its own
 * questions and approvals as needing you; a card asking you to pick is the
 * same thing to the person reading the sidebar. A thread that is working,
 * failed, or holds a draft keeps bb's state.
 */
export function withOpenCard(state: BbRowState, openCard: boolean): BbRowState {
  return openCard && (state === "none" || state === "unread-success") ? "waiting-for-input" : state;
}

/**
 * The state the donut shows: bb's, with an open card read as waiting (see
 * withOpenCard), and with background work shown as working when bb's row
 * shows only an unread or idle thread. bb ranks an unread turn ahead of a
 * background agent or command, so a thread whose turn ended while its
 * background command runs on would otherwise look finished.
 */
export function donutState(state: BbRowState, mark: { openCard?: boolean; background?: "background-agent" | "background-command" | null }): BbRowState {
  const next = withOpenCard(state, mark.openCard === true);
  return mark.background && (next === "none" || next === "unread-success") ? mark.background : next;
}

/**
 * States whose row shows bb's icon alone, with no donut: a failed turn and a
 * failed queued message. bb's icon says what went wrong; the donut cannot,
 * and the goal can wait until the thread runs again. A label this plugin does
 * not know keeps its icon too, so a state bb adds later is never hidden.
 *
 * A turn bb will retry after a provider error is labelled as a plain queued
 * message, so the sidebar also checks the thread's status (the `failed` flag
 * from sidebar_goals); a queued message on a thread that didn't fail keeps
 * the donut.
 */
const KEEPS_ICON: ReadonlySet<BbRowState> = new Set(["unread-error", "queued-failed"]);

export function keepsBbIcon(label: string | null): boolean {
  if (label === null) return false;
  const state = rowStateOf(label);
  return state === "none" || KEEPS_ICON.has(state);
}
