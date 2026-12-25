/**
 * The view file a skill publishes with `bb impromptu-ui publish`.
 *
 * A view is a title, an optional summary, and items grouped into sections.
 * Each item is a card: a title, badges, a markdown summary, markdown details,
 * and buttons. Parsed at the boundary, so the store and the
 * panel only see values that passed; the agent reads a failed parse and fixes
 * its file, so the messages from `describeIssues` stand on their own.
 */
import { z } from "zod";

const label = z.string().trim().min(1).max(60);
const markdown = z.string().max(20_000);

export const TONES = ["neutral", "info", "success", "warning", "danger"] as const;

export const badgeSchema = z
  .object({
    label: z.string().trim().min(1).max(80).describe("The badge's text."),
    tone: z.enum(TONES).default("neutral").describe("The badge's color: success for done or good, warning and danger for problems, info for neutral facts."),
  })
  .meta({ id: "badge", description: "A short label shown on the item's row and card, such as a state, a size, or a category." });

const actionBase = {
  label: label.describe("The button's text."),
  primary: z.boolean().default(false).describe("Draws the button as the likely choice. Mark at most one per item."),
  repeat: z
    .boolean()
    .optional()
    .describe("True leaves the item open after this button goes through, so it can be pressed again, as for another round. Otherwise the item is done."),
  doneLabel: label.optional().describe('What a list view\'s row says once this button went through, such as "Added".'),
  detail: z.string().trim().min(1).max(200).optional().describe("What the button does, in a line: shown when the pointer rests on it."),
};

/**
 * What a button does. `message` hands the decision back to the publishing
 * thread, which does the work with its own permissions; the others the plugin
 * does itself.
 */
export const actionSchema = z.discriminatedUnion("type", [
  z.object({
    ...actionBase,
    type: z.literal("message"),
    text: z
      .string()
      .trim()
      .min(1)
      .max(20_000)
      .describe("Sent to the thread that published the view, or to threadId, as if the user typed it. {draft} and {note} become the item's draft and note as the user left them."),
    threadId: z
      .string()
      .trim()
      .min(1)
      .max(100)
      .optional()
      .describe("Another bb thread to send to instead, such as the thread drafting this item with the user."),
  })
  .describe("Sends a message to the agent, which then does the work with its own permissions. The usual button for anything that needs judgment."),
  z.object({
    ...actionBase,
    type: z.literal("thread"),
    project: z.string().trim().min(1).max(200).describe("A bb project name as `bb project list` prints it, a project id, or `personal`."),
    title: z.string().trim().min(1).max(200).describe("The new thread's title."),
    prompt: z
      .string()
      .trim()
      .min(1)
      .max(50_000)
      .describe("The new thread's first message. It starts with no context from this thread, so make it stand alone. Can use {draft} and {note}."),
    baseBranch: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .regex(/^(?!-)[A-Za-z0-9._/-]+$/, "a branch or ref name, such as origin/feature")
      .optional()
      .describe("A ref such as origin/feature to start the thread in a new worktree from, and to diff it against. Without it, the project's default."),
  })
  .describe("Starts a new bb thread with a prompt."),
  z.object({
    ...actionBase,
    type: z.literal("command"),
    command: z
      .string()
      .trim()
      .min(1)
      .max(4_000)
      .describe('Run with the user\'s login shell. The panel shows it and asks first, unless confirm is false. Can use {draft}, as one quoted word, only in the "list" layout.'),
    cwd: z.string().trim().startsWith("/").optional().describe("Absolute. Defaults to the directory publish ran in."),
    confirm: z.boolean().default(true).describe("False runs the command as soon as the button is clicked, with no confirmation."),
  })
  .describe("Runs a shell command directly, for a step that needs no judgment."),
  z.object({
    ...actionBase,
    type: z.literal("link"),
    url: z.string().trim().url().describe("Opened in the browser."),
  })
  .describe("Opens a URL. Does not finish the item."),
]).meta({ id: "action", description: "A button. Its type says what pressing it does." });
export type Action = z.infer<typeof actionSchema>;

/** Every other thread a view names, for an item to show in or a button to send to, with where, so `publish` can check they exist. */
export function messageTargets(view: View): Array<{ threadId: string; where: string }> {
  const targets: Array<{ threadId: string; where: string }> = [];
  for (const item of view.sections.flatMap((section) => section.items)) {
    if (item.thread !== undefined) targets.push({ threadId: item.thread, where: `${item.id}, thread` });
    for (const action of item.actions) {
      if (action.type === "message" && action.threadId !== undefined) targets.push({ threadId: action.threadId, where: `${item.id}, "${action.label}"` });
    }
    for (const entry of item.related?.entries ?? []) {
      const action = entry.action;
      if (action?.type === "message" && action.threadId !== undefined) {
        targets.push({ threadId: action.threadId, where: `${item.id}, related ${entry.id}, "${action.label}"` });
      }
    }
  }
  return targets;
}

/**
 * The thread an item is worked in, when that is not the thread looking at it.
 * Opening such an item goes to its thread rather than the side panel.
 */
export function threadElsewhere(item: Item, threadId: string | undefined): string | null {
  return item.thread !== undefined && item.thread !== threadId ? item.thread : null;
}

/** The other threads a view's items show in. */
export function itemThreads(view: View): string[] {
  return [...new Set(view.sections.flatMap((section) => section.items.flatMap((item) => (item.thread === undefined ? [] : [item.thread]))))];
}

/** Where a button's text takes the item's draft, as the user left it. */
export const DRAFT = "{draft}";

/** Whether a button sends the item's draft, so the user should see it first. */
export function usesDraft(action: Action): boolean {
  if (action.type === "message") return action.text.includes(DRAFT);
  if (action.type === "thread") return action.prompt.includes(DRAFT);
  if (action.type === "command") return action.command.includes(DRAFT);
  return false;
}

/** Where a button's text takes the item's note, the user's push-back as typed. */
export const NOTE = "{note}";

/** Whether a button sends the item's note. Only a message or a new thread's prompt can. */
export function usesNote(action: Action): boolean {
  if (action.type === "message") return action.text.includes(NOTE);
  if (action.type === "thread") return action.prompt.includes(NOTE);
  return false;
}

/** The action with `{note}` replaced by what the user typed, or nothing when they typed nothing. */
export function fillNote(action: Action, note: string): Action {
  const fill = (template: string) => template.split(NOTE).join(note);
  if (action.type === "message") return { ...action, text: fill(action.text) };
  if (action.type === "thread") return { ...action, prompt: fill(action.prompt) };
  return action;
}

/** One shell word that is exactly `text`: single-quoted, so nothing in it expands or runs. */
export function shellQuote(text: string): string {
  return `'${text.split("'").join(`'\\''`)}'`;
}

/**
 * The action to run, with `{draft}` replaced by the draft as the user left it.
 * `edited` says whether they changed it from what the skill wrote.
 */
export function fillDraft(action: Action, original: string, draft: string | undefined): { action: Action; edited: boolean } {
  const text = draft ?? original;
  // A text field that started empty was filled in, not edited.
  const edited = draft !== undefined && original !== "" && draft !== original;
  // Split and join, so a "$" in the user's text is not read as a replace pattern.
  const fill = (template: string) => template.split(DRAFT).join(text);
  if (action.type === "message") return { action: { ...action, text: fill(action.text) }, edited };
  if (action.type === "thread") return { action: { ...action, prompt: fill(action.prompt) }, edited };
  // A command takes the draft as one quoted word, so the user's text never runs as shell.
  if (action.type === "command") return { action: { ...action, command: action.command.split(DRAFT).join(shellQuote(text)) }, edited };
  return { action, edited: false };
}

/**
 * One way a piece of UI could look, as an image: the first in a list is the
 * original, the rest the alternatives. `publish` reads the file and keeps a
 * copy, so the review shows what was proposed even after the code moves on.
 */
export const variationSchema = z
  .object({
    label: z.string().trim().min(1).max(80).describe('Its name in the film strip, such as "Original", "A", or "B". In a pair of two it is the tab and column heading: "Before" and "After" for an old and new version, or what each one is, such as "Mobile" and "Desktop".'),
    description: markdown.default("").describe("Markdown: what is different about this one."),
    image: z.string().trim().min(1).max(1_000).describe("A PNG, JPEG, WebP, or GIF, absolute or relative to where publish runs."),
  })
  .describe("One way a piece of UI could look, as a screenshot.");
export type Variation = z.infer<typeof variationSchema>;

/** Renames Dismiss, such as to "Skip". Set on the view, a section, or an item; the nearest one wins. */
const dismissLabel = {
  dismissLabel: label.optional().describe('Renames Dismiss, such as to "Skip". Set on the view, a section, or an item; the nearest one wins.'),
};

/**
 * How the side panel shows a view. `cards` shows one item at a time, opened
 * from the list above the composer. `list` shows the whole view as one list:
 * the items to decide at the top with their buttons on each row, and the items
 * with no buttons below as a plain list. `inline` never uses the side panel:
 * each item is a question answered with its buttons right above the composer.
 */
export const LAYOUTS = ["cards", "list", "inline"] as const;

/** An inline view asks at most this many questions. */
export const INLINE_QUESTIONS = 3;

/** Each inline question has this many answers, at least and at most. */
export const INLINE_ANSWERS = { min: 2, max: 4 } as const;

/** At most this many buttons on a list row, besides Dismiss, so it stays one line. */
export const LIST_ACTIONS = 3;

/**
 * How the opened item shows its draft. `markdown` is an editor with a
 * rendered preview, for a comment or a task. `text` is a one-line field beside
 * the buttons that send it, for a short answer or a value of the user's own.
 */
export const DRAFT_FORMATS = ["markdown", "text"] as const;

/**
 * Where an item stands, as the agent sees it: "In progress", "5 words over".
 * An item with a status is finished only when the agent says so, by
 * publishing it with `complete: true`; its buttons do not finish it.
 */
export const statusSchema = z
  .object({
    label: z.string().trim().min(1).max(80).describe("The status's text."),
    tone: z.enum(TONES).default("neutral").describe("The status's color."),
    complete: z.boolean().default(false).describe("True marks the item finished. Only republishing with this does; its buttons do not."),
  })
  .describe('Where the item stands, as you see it: "In progress", "5 words over". An item with a status stays open until you publish it with complete: true.');
export type Status = z.infer<typeof statusSchema>;

/** One step in an item's back and forth, such as a round proposed or the user's push-back. */
export const historyEntrySchema = z
  .object({
    who: z.enum(["agent", "user"]).default("agent").describe("Who took the step."),
    text: z.string().trim().min(1).max(2_000).describe("What happened, in a line or two."),
    at: z.string().trim().max(40).optional().describe("When it happened: an ISO time, shown as a time of day, or a short label shown as written."),
  })
  .describe("One step in an item's back and forth, such as a round proposed or the user's push-back.");
export type HistoryEntry = z.infer<typeof historyEntrySchema>;

/** How a change is drawn: prose as paired lines with the changed words marked, code as bb's diff view. */
export const CHANGE_FORMATS = ["prose", "code"] as const;

/**
 * What a change is: `current` is the change as it stands, such as the pull
 * request's own diff, and `proposed` is an edit you suggest on top of it,
 * such as a review finding's fix. The two are drawn in separate blocks so a
 * fix never reads as the code under review.
 */
export const CHANGE_ROLES = ["current", "proposed"] as const;

/**
 * One changed thing on an item: a file in a pull request, or a section of a
 * document. Given as `before` and `after` text, a unified `patch`, or a
 * `patchFile` that `publish` reads and splits into one change per file.
 * `before` with no `after` compares against the item's draft, and the draft
 * is then edited in the changes block.
 */
export const changeSchema = z
  .object({
    label: z
      .string()
      .trim()
      .min(1)
      .max(300)
      .optional()
      .describe("The file's path, or the section's name. Required unless patchFile is given, which names each file by its path."),
    format: z
      .enum(CHANGE_FORMATS)
      .optional()
      .describe("prose draws paired lines with the changed words marked; code draws a diff. Defaults to code for a patch, prose otherwise."),
    before: z.string().max(200_000).optional().describe("The old text. With no after, it is compared against the item's draft, which the user then edits in the changes block."),
    after: z.string().max(200_000).optional().describe("The new text. Needs before."),
    patch: z.string().max(1_000_000).optional().describe("A unified diff."),
    patchFile: z
      .string()
      .trim()
      .min(1)
      .max(1_000)
      .optional()
      .describe("A diff on disk, such as `gh pr diff 412 > /tmp/pr-412.diff`: absolute, or relative to where publish runs. Split into one change per file."),
    collapsed: z.boolean().default(false).describe("Starts folded to its header, for a file that matters less, such as a generated one."),
    role: z
      .enum(CHANGE_ROLES)
      .default("current")
      .describe("current is the change as it stands, such as a pull request's diff; proposed is an edit you suggest on top of it, such as a fix. They are drawn in separate blocks."),
  })
  .describe("One changed thing: a file in a pull request, or a section of a document. Give exactly one of patch, patchFile, or before.");
export type Change = z.infer<typeof changeSchema>;

/** Whether a change is drawn as prose or code: code for a patch, prose for text, unless it says. */
export function changeFormat(change: Change): (typeof CHANGE_FORMATS)[number] {
  return change.format ?? (change.patch !== undefined || change.patchFile !== undefined ? "code" : "prose");
}

/** A change compared against the item's draft, which the changes block then edits. */
export function usesDraftAsAfter(change: Change): boolean {
  return change.before !== undefined && change.after === undefined;
}

/**
 * The text an item's claims are found in: the draft, as the user left it, when
 * a change compares against it; otherwise each change's new text, the added
 * lines of a patch; otherwise the draft.
 */
export function evidenceText(item: Pick<Item, "changes">, draft: string): string {
  if (item.changes.length === 0 || item.changes.some(usesDraftAsAfter)) return draft;
  return item.changes
    .map((change) =>
      change.after ??
      (change.patch ?? "")
        .split("\n")
        .filter((line) => line.startsWith("+") && !line.startsWith("+++"))
        .map((line) => line.slice(1))
        .join("\n"),
    )
    .join("\n");
}

/** How much of a budget an item uses: lines of a page, words of a limit. Red once over. */
export const meterSchema = z
  .object({
    value: z.number().min(0).describe("How much the item uses."),
    max: z.number().positive().describe("The budget."),
    unit: z.string().trim().max(20).default("").describe('"lines", "words"; shown after the numbers.'),
  })
  .describe("How much of a budget the item uses, such as lines of a page or words of a limit. Red once over.");
export type Meter = z.infer<typeof meterSchema>;

const itemId = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9._:-]{1,80}$/, "must be 1 to 80 letters, digits, or . _ : -");

/**
 * Material that supports an item, which the user can act on one entry at a
 * time: notes to draw from, ranked by how well they fit, each with a badge
 * (such as "Used") and at most one button (such as "Add").
 */
export const relatedSchema = z
  .object({
    title: z.string().trim().min(1).max(80).default("Related").describe("The card's heading."),
    detail: z.string().trim().max(120).optional().describe("One line beside the title: how the entries are ranked, where they came from."),
    entries: z
      .array(
        z.object({
          id: itemId.describe("Unique within the item."),
          text: z.string().trim().min(1).max(1_000).describe("The entry itself."),
          detail: z.string().trim().max(300).optional().describe("A second, muted line: what the entry matches, where it is from."),
          badge: badgeSchema.optional().describe('One badge, such as "Used" or a fit score.'),
          action: actionSchema
            .optional()
            .describe("At most one button per entry: a message, thread, or link, without {draft} or {note}. Pressing it leaves the item open."),
        }),
      )
      .max(30)
      .describe("Ranked best first."),
  })
  .describe('Material that supports the item, in its own card, which the user can act on one entry at a time: notes to draw from, ranked by fit, each with a badge (such as "Used") and a button (such as "Add").');
export type Related = z.infer<typeof relatedSchema>;

/** How well a claim's sources back it. */
export const SUPPORT_LEVELS = ["full", "partial", "none"] as const;

/**
 * What backs one claim in an item's proposed text: the claim as it appears in
 * the text, how well it is supported, the verbatim quotes that support it and
 * where each is from, and a doubt about it, if any.
 */
export const evidenceSchema = z
  .object({
    id: itemId.describe("Unique within the item."),
    claim: z
      .string()
      .trim()
      .min(1)
      .max(1_000)
      .describe("Quoted exactly from the item's proposed text (its draft, or the new text of its changes), where the claim's mark attaches."),
    support: z.enum(SUPPORT_LEVELS).describe("How well the sources back the claim."),
    sources: z
      .array(
        z.object({
          quote: z.string().trim().min(1).max(2_000).describe("Verbatim from the source."),
          source: z.string().trim().min(1).max(200).describe("Where the quote is from: a file and its heading, a page."),
          url: z.string().trim().url().optional().describe("A link to the source."),
        }),
      )
      .max(10)
      .default([])
      .describe("The quotes that back the claim. None when its support is none."),
    note: z.string().trim().max(500).optional().describe("A doubt about the claim, shown beside it."),
  })
  .describe("What backs one claim in the item's proposed text, marked where the claim appears.");
export type Evidence = z.infer<typeof evidenceSchema>;

export const verdictSchema = z
  .object({
    label: z.string().trim().min(1).max(24).describe('A word or two for how the item does on this case: "Strong", "Partly", "No help".'),
    tone: z.enum(TONES).default("neutral").describe("The cell's color: success for a strong fit, warning for partial, neutral for none, danger for a fit that makes the case worse."),
  })
  .describe("How one option does against one of the view's compare cases.");
export type Verdict = z.infer<typeof verdictSchema>;

export const compareSchema = z
  .object({
    criteria: z
      .array(
        z.object({
          id: itemId.describe("What each item's fit names it by."),
          label: z.string().trim().min(1).max(30).describe('The column heading: "Mobile guest", "Search filters".'),
        }),
      )
      .min(1)
      .max(5)
      .describe("The cases or criteria every option is judged against, as columns, in order."),
  })
  .describe(
    "Options side by side against the same cases, as a grid at the top of the side panel: one row per item, one column per case, each cell the item's fit for it. The open item's row is outlined, handled rows are marked, and clicking a row opens its item. For choosing a few of several options judged on the same cases. Needs the cards layout.",
  );
export type Compare = z.infer<typeof compareSchema>;

export const itemSchema = z
  .object({
    id: itemId.describe("Stable across republishing, so the user's decision on the item survives it."),
    title: z.string().trim().min(1).max(300).describe("The row's text above the composer and the opened item's heading."),
    url: z
      .string()
      .trim()
      .url()
      .optional()
      .describe("What the item is about on the web (an issue, a PR, a review comment); the opened item's title links to it."),
    badges: z.array(badgeSchema).max(8).default([]).describe("Short labels on the row and card. The row shows the first two, so put the most telling first."),
    status: statusSchema.optional(),
    meter: meterSchema.optional(),
    related: relatedSchema.optional(),
    thread: z
      .string()
      .trim()
      .min(1)
      .max(100)
      .optional()
      .describe("Another bb thread that shows this item too, above its composer, such as the thread drafting it with the user. It is the same item, so what is done in either thread shows in both. Needs the cards layout."),
    evidence: z.array(evidenceSchema).max(50).default([]).describe("What backs each claim in the proposed text. Needs the cards layout."),
    history: z.array(historyEntrySchema).max(50).default([]).describe("The item's back and forth, oldest first. Shown under the summary."),
    summary: markdown.default("").describe("Markdown. Its first line shows on the row above the composer; all of it shows when the item is opened."),
    changes: z
      .array(changeSchema)
      .max(50)
      .default([])
      .describe("What changed, shown after the summary: files in a pull request, a section's text against the document."),
    changesLabel: z
      .string()
      .trim()
      .max(80)
      .default("Changes")
      .describe('The heading over the changes: "Files changed", "In this PR", "Changes against the Doc".'),
    proposedLabel: z.string().trim().max(80).default("Suggested fix").describe("The heading over the changes whose role is proposed."),
    details: markdown.default("").describe("Markdown shown after the summary, changes, and evidence, for what the user may want but does not need to decide."),
    draft: z
      .string()
      .max(50_000)
      .default("")
      .describe("Text the user can edit before a button sends it: a comment to post, the task for a new thread. A message or thread button puts {draft} in its text where the draft goes, so several buttons share one draft."),
    draftLabel: z.string().trim().max(80).default("Draft").describe('The label over the draft: "Comment to post", "Task for the new thread".'),
    draftFormat: z
      .enum(DRAFT_FORMATS)
      .default("markdown")
      .describe("markdown is an editor with a rendered preview, for a comment or a task. text is a one-line field beside the buttons that send it, for a short answer; it can start empty for the user to fill in."),
    draftPlaceholder: z.string().trim().max(120).optional().describe('Shown in an empty text field: "Fuji ×12, or another product". Needs draftFormat text.'),
    actions: z
      .array(actionSchema)
      .max(6)
      .default([])
      .describe("The item's buttons. Every item also gets Start thread and Dismiss. An item with no buttons is something to read, not decide."),
    note: z
      .object({
        label: z.string().trim().min(1).max(80).default("Note").describe("The field's label."),
        placeholder: z.string().trim().max(120).optional().describe("Shown in the empty field: what to write there."),
      })
      .optional()
      .describe("A one-line field beside the buttons for the user's push-back, such as what to change in the next round. A button puts {note} in its text where the note goes; an empty note sends nothing there."),
    variations: z
      .array(variationSchema)
      .max(6)
      .default([])
      .describe("Makes the item a visual review: the original first, then at least one alternative. The user picks one, notes on any, and sends it all back as one message. Needs the cards layout."),
    built: z
      .boolean()
      .default(false)
      .describe("Marks a before and after (two variations) as work already done, for screenshots of what you built rather than a change you propose: its buttons read Looks good and Send note instead of Build it and Send note only."),
    fit: z
      .record(z.string(), verdictSchema)
      .optional()
      .describe("The item's verdict on each of the view's compare cases, keyed by the case's id. A case left out shows as a dash. Keep the full reasoning in the summary; a cell holds only the verdict."),
    closing: z
      .boolean()
      .default(false)
      .describe("Makes this the step after every other item, such as a review's verdict: shown under the list, left out of the count, and opened only once the others are handled. {tally} in its summary or a button's text becomes what was done with them. At most one per view; needs the cards layout."),
    ...dismissLabel,
  })
  .describe("One thing for the user to read or decide on: a row above the composer that opens as a card.");
export type Item = z.infer<typeof itemSchema>;

export const sectionSchema = z
  .object({
    title: z.string().trim().max(200).default("").describe("The heading over the section's items, such as a group of findings or a decision they share."),
    items: z.array(itemSchema).max(200).describe("The section's items, the one that most needs a decision first."),
    ...dismissLabel,
  })
  .describe("A group of items under a heading.");
export type Section = z.infer<typeof sectionSchema>;

/**
 * A view's fields, without the rules that relate one field to another. The
 * RPCs that return saved views check this, not `viewSchema`: a rule added
 * after a view was published must not stop that view, and every other view
 * returned with it, from reaching the composer.
 */
export const viewShapeSchema = z
  .object({
    title: z.string().trim().min(1).max(200).describe("What the view is, shown over its rows."),
    summary: markdown.default("").describe("Markdown shown above the items."),
    sections: z.array(sectionSchema).min(1).max(20).describe("The items, grouped. One section with an empty title for an ungrouped list."),
    layout: z
      .enum(LAYOUTS)
      .default("cards")
      .describe(
        `cards: rows above the composer, each opening as a card in the side panel; holds everything. list: the whole view in the side panel as one list, one line per item, with at most ${LIST_ACTIONS} buttons on each row, for quick yes-or-no items that need no reading, such as tasks to add; a finding, a drafted comment, or anything with a paragraph to read needs cards, and publish turns a list whose items hold more than a line into cards, with a warning. inline: ${INLINE_QUESTIONS} questions at most, answered right above the composer with ${INLINE_ANSWERS.min} to ${INLINE_ANSWERS.max} buttons each, and nothing that needs the side panel; publish turns an inline view that holds more into cards, with a warning.`,
      ),
    numbered: z
      .boolean()
      .default(true)
      .describe('Numbers the rows above the composer in the order published, so the user can say "the third one". Off for a list whose order means nothing.'),
    map: z
      .object({
        pages: z
          .array(
            z.object({
              label: z.string().trim().min(1).max(40).describe("The page's name, such as \"Page 1\"."),
              columns: z.array(z.array(itemId).min(1).max(30)).min(1).max(3).describe("Item ids, top to bottom, in one to three columns side by side."),
            }),
          )
          .min(1)
          .max(6)
          .describe("The pages, in order."),
      })
      .optional()
      .describe("The items laid out as the pages they fill, at the top of the side panel: each block sized by its item's meter max and filled by its value. Clicking a block opens its item. Needs the cards layout."),
    compare: compareSchema.optional(),
    ...dismissLabel,
  });

export const viewSchema = viewShapeSchema
  .describe("A view published with `bb impromptu-ui publish --file <view.json>`: items for the user to read and act on, grouped into sections.")
  .superRefine((view, ctx) => {
    const seen = new Set<string>();
    view.sections.forEach((section, s) =>
      section.items.forEach((item, i) => {
        if (view.layout === "list") {
          if (item.variations.length > 0) {
            ctx.addIssue({ code: "custom", path: ["sections", s, "items", i, "variations"], message: 'a visual review needs the "cards" layout' });
          }
          if (item.actions.length > LIST_ACTIONS) {
            ctx.addIssue({
              code: "custom",
              path: ["sections", s, "items", i, "actions"],
              message: `an item in a "list" layout has at most ${LIST_ACTIONS} buttons, so its row stays one line`,
            });
          }
        }
        item.actions.forEach((action, a) => {
          const path = ["sections", s, "items", i, "actions", a];
          if (action.type === "command" && action.command.includes(DRAFT) && view.layout !== "list") {
            ctx.addIssue({
              code: "custom",
              path: [...path, "command"],
              message: 'a command can use {draft} only in the "list" layout; use a message button',
            });
          }
          // A card's text field can start empty: the user types the whole answer.
          if (usesDraft(action) && item.draft.trim() === "" && (item.draftFormat !== "text" || view.layout === "list")) {
            ctx.addIssue({ code: "custom", path: [...path, "type"], message: "uses {draft} but the item has no draft" });
          }
        });
        const itemPath = ["sections", s, "items", i];
        if (item.draftFormat === "text") {
          if (item.draft.includes("\n")) {
            ctx.addIssue({ code: "custom", path: [...itemPath, "draft"], message: 'a "text" draft is one line; use "markdown" for more' });
          }
          if (!item.actions.some(usesDraft)) {
            ctx.addIssue({ code: "custom", path: [...itemPath, "draftFormat"], message: 'a "text" draft needs a message or thread button that uses {draft}' });
          }
        } else if (item.draftPlaceholder !== undefined) {
          ctx.addIssue({ code: "custom", path: [...itemPath, "draftPlaceholder"], message: 'a placeholder needs "draftFormat": "text"' });
        }
        item.changes.forEach((change, c) => {
          const path = [...itemPath, "changes", c];
          const sources = [change.patch, change.patchFile, change.before].filter((source) => source !== undefined).length;
          if (sources !== 1) {
            ctx.addIssue({ code: "custom", path, message: "a change needs exactly one of patch, patchFile, or before (with after, or the item's draft)" });
          }
          if (change.label === undefined && change.patchFile === undefined) {
            ctx.addIssue({ code: "custom", path: [...path, "label"], message: "a change needs a label: the file's path or the section's name" });
          }
          if (change.after !== undefined && change.before === undefined) {
            ctx.addIssue({ code: "custom", path: [...path, "after"], message: "after needs before" });
          }
          if (change.format === "prose" && (change.patch !== undefined || change.patchFile !== undefined)) {
            ctx.addIssue({ code: "custom", path: [...path, "format"], message: 'a patch is code; use before and after for "prose"' });
          }
          if (usesDraftAsAfter(change) && (item.draft.trim() === "" || item.draftFormat === "text")) {
            ctx.addIssue({ code: "custom", path: [...path, "before"], message: "before with no after compares against the item's draft, and the item has no markdown draft" });
          }
        });
        if (item.changes.filter(usesDraftAsAfter).length > 1) {
          ctx.addIssue({ code: "custom", path: [...itemPath, "changes"], message: "only one change can compare against the draft" });
        }
        item.actions.forEach((action, a) => {
          if (usesNote(action) && item.note === undefined) {
            ctx.addIssue({ code: "custom", path: [...itemPath, "actions", a], message: "uses {note} but the item has no note field; add note" });
          }
        });
        if (item.note !== undefined) {
          if (!item.actions.some(usesNote)) {
            ctx.addIssue({ code: "custom", path: [...itemPath, "note"], message: "a note field needs a message or thread button that uses {note}" });
          }
          if (item.draftFormat === "text" || view.layout === "list") {
            ctx.addIssue({ code: "custom", path: [...itemPath, "note"], message: 'a note field needs a card with a markdown draft or none, not a "text" draft or a "list" row' });
          }
        }
        const seenEvidence = new Set<string>();
        // A patch on disk is read after parsing, so its claims are checked only once it is in the view.
        const claimsText = item.changes.some((change) => change.patchFile !== undefined) ? undefined : evidenceText(item, item.draft);
        item.evidence.forEach((entry, e) => {
          const path = [...itemPath, "evidence", e];
          if (seenEvidence.has(entry.id)) {
            ctx.addIssue({ code: "custom", path: [...path, "id"], message: `duplicate evidence id "${entry.id}"` });
          }
          seenEvidence.add(entry.id);
          if (claimsText !== undefined && !claimsText.includes(entry.claim)) {
            ctx.addIssue({
              code: "custom",
              path: [...path, "claim"],
              message: "a claim must be quoted exactly from the item's proposed text: its draft, or the new text of its changes",
            });
          }
        });
        if (item.evidence.length > 0 && view.layout === "list") {
          ctx.addIssue({ code: "custom", path: [...itemPath, "evidence"], message: 'evidence needs the "cards" layout' });
        }
        if (item.thread !== undefined && view.layout === "list") {
          ctx.addIssue({ code: "custom", path: [...itemPath, "thread"], message: 'showing an item in another thread needs the "cards" layout' });
        }
        const seenEntries = new Set<string>();
        item.related?.entries.forEach((entry, e) => {
          const path = [...itemPath, "related", "entries", e];
          if (entry.action !== undefined && (entry.action.type === "command" || usesDraft(entry.action) || usesNote(entry.action))) {
            ctx.addIssue({
              code: "custom",
              path: [...path, "action"],
              message: "a related entry's button is a message, a thread, or a link, and cannot use {draft} or {note}",
            });
          }
          if (seenEntries.has(entry.id)) {
            ctx.addIssue({ code: "custom", path: [...path, "id"], message: `duplicate related entry id "${entry.id}"` });
          }
          seenEntries.add(entry.id);
        });
        if (item.closing && view.layout === "list") {
          ctx.addIssue({ code: "custom", path: [...itemPath, "closing"], message: 'a closing step needs the "cards" layout' });
        }
        if (item.closing && view.sections.flatMap((other) => other.items).filter((other) => other.closing)[0] !== item) {
          ctx.addIssue({ code: "custom", path: [...itemPath, "closing"], message: "a view has at most one closing step" });
        }
        if (item.variations.length === 1) {
          ctx.addIssue({
            code: "custom",
            path: ["sections", s, "items", i, "variations"],
            message: "a visual review needs at least two variations: the original and an alternative",
          });
        }
        if (item.built && item.variations.length !== 2) {
          ctx.addIssue({
            code: "custom",
            path: ["sections", s, "items", i, "built"],
            message: "built needs a before and after: exactly two variations",
          });
        }
        if (seen.has(item.id)) {
          ctx.addIssue({
            code: "custom",
            path: ["sections", s, "items", i, "id"],
            message: `duplicate item id "${item.id}"`,
          });
        }
        seen.add(item.id);
      }),
    );
    if (view.layout === "inline") checkInline(view, ctx);
    if (view.map !== undefined) {
      if (view.layout !== "cards") ctx.addIssue({ code: "custom", path: ["map"], message: 'a map needs the "cards" layout' });
      const placed = new Set<string>();
      view.map.pages.forEach((page, p) =>
        page.columns.forEach((column, c) =>
          column.forEach((id, i) => {
            const path = ["map", "pages", p, "columns", c, i];
            if (!seen.has(id)) ctx.addIssue({ code: "custom", path, message: `no item "${id}"` });
            else if (placed.has(id)) ctx.addIssue({ code: "custom", path, message: `"${id}" is on the map twice` });
            placed.add(id);
          }),
        ),
      );
    }
    const cases = new Set<string>();
    if (view.compare !== undefined) {
      if (view.layout !== "cards") ctx.addIssue({ code: "custom", path: ["compare"], message: 'a compare grid needs the "cards" layout' });
      view.compare.criteria.forEach((criterion, c) => {
        if (cases.has(criterion.id)) ctx.addIssue({ code: "custom", path: ["compare", "criteria", c, "id"], message: `duplicate case id "${criterion.id}"` });
        cases.add(criterion.id);
      });
    }
    view.sections.forEach((section, s) =>
      section.items.forEach((item, i) => {
        if (item.fit === undefined) return;
        const path = ["sections", s, "items", i, "fit"];
        if (view.compare === undefined) ctx.addIssue({ code: "custom", path, message: "fit needs a compare on the view, listing the cases" });
        else if (item.closing) ctx.addIssue({ code: "custom", path, message: "a closing step is not a row of the compare grid, so it has no fit" });
        else
          for (const id of Object.keys(item.fit)) {
            if (!cases.has(id)) ctx.addIssue({ code: "custom", path: [...path, id], message: `no compare case "${id}"` });
          }
      }),
    );
  });
export type View = z.infer<typeof viewSchema>;

/** Marks an issue that only the "inline" layout raises, so the view can fall back to "cards". */
const INLINE_ONLY = { inlineOnly: true } as const;

/** What `hide` is for, named wherever an inline question turns up with nothing to answer. */
export const HIDE_HINT =
  "if the user already answered in the composer and the work is done, take the question down with `bb impromptu-ui hide --key <key>` instead of publishing it again";

/**
 * What an inline view cannot hold: anything that needs the side panel. Each
 * item is a question, its buttons the answers. Every issue but a question with
 * no buttons at all is marked INLINE_ONLY: the cards layout holds it, so
 * `readView` publishes the view as cards instead of refusing it.
 */
function checkInline(view: { sections: Array<{ items: Item[] }> }, ctx: z.RefinementCtx) {
  const inlineOnly = (path: Array<string | number>, message: string) => ctx.addIssue({ code: "custom", path, message, params: INLINE_ONLY });
  const items = view.sections.flatMap((section) => section.items);
  if (items.length > INLINE_QUESTIONS) {
    inlineOnly(["sections"], `an "inline" view asks at most ${INLINE_QUESTIONS} questions; use "cards" for more`);
  }
  view.sections.forEach((section, s) =>
    section.items.forEach((item, i) => {
      const path = ["sections", s, "items", i];
      const answers = item.actions.filter((action) => action.type !== "link").length;
      if (item.actions.length === 0) {
        // Not a cards view in disguise: a question with nothing to answer is usually one already answered.
        ctx.addIssue({
          code: "custom",
          path: [...path, "actions"],
          message: `a question in an "inline" view needs ${INLINE_ANSWERS.min} to ${INLINE_ANSWERS.max} answer buttons; ${HIDE_HINT}`,
        });
      } else if (answers < INLINE_ANSWERS.min || item.actions.length > INLINE_ANSWERS.max) {
        inlineOnly(
          [...path, "actions"],
          `a question in an "inline" view has ${INLINE_ANSWERS.min} to ${INLINE_ANSWERS.max} buttons, at least ${INLINE_ANSWERS.min} of them answers rather than links`,
        );
      }
      item.actions.forEach((action, a) => {
        if (action.type === "command") {
          inlineOnly([...path, "actions", a, "type"], 'an "inline" view answers with message, thread, or link buttons; a command needs the "cards" layout');
        }
      });
      const panelOnly: Array<[keyof Item, boolean]> = [
        ["summary", item.summary.trim() !== ""],
        ["draft", item.draft !== ""],
        ["note", item.note !== undefined],
        ["changes", item.changes.length > 0],
        ["evidence", item.evidence.length > 0],
        ["variations", item.variations.length > 0],
        ["related", item.related !== undefined],
        ["history", item.history.length > 0],
        ["thread", item.thread !== undefined],
        ["closing", item.closing],
        ["status", item.status !== undefined],
        ["meter", item.meter !== undefined],
      ];
      for (const [field, present] of panelOnly) {
        if (present) inlineOnly([...path, field], `${field} needs the side panel, so the "cards" layout, not "inline"`);
      }
    }),
  );
}

/** A list row shows one line of summary and a one-line draft field; anything longer belongs on a card. */
export const LIST_LINE = { summary: 160, draft: 80 } as const;

/** Why each item in a "list" view is too big for its row, empty when every item fits. */
function listOverflow(view: View): string[] {
  if (view.layout !== "list") return [];
  const reasons: string[] = [];
  view.sections.forEach((section, s) =>
    section.items.forEach((item, i) => {
      const path = `sections.${s}.items.${i}`;
      const summary = item.summary.trim();
      if (summary.includes("\n") || summary.length > LIST_LINE.summary) reasons.push(`${path}.summary is more than one line`);
      const draft = item.draft.trim();
      if (draft.includes("\n") || draft.length > LIST_LINE.draft) reasons.push(`${path}.draft is more than one short line`);
    }),
  );
  return reasons;
}

function isInlineOnly(issue: z.core.$ZodIssue): boolean {
  return issue.code === "custom" && (issue.params as { inlineOnly?: boolean } | undefined)?.inlineOnly === true;
}

/**
 * An inline item with a note but no button that sends it. The inline layout's
 * "Something else…" field already takes a typed reply, so the note is dropped
 * rather than refused, and the view stays inline if nothing else needs cards.
 */
function dropUnsentNotes(json: unknown, warnings: string[]): unknown {
  const view = json as { layout?: unknown; sections?: unknown };
  if (view === null || typeof view !== "object" || view.layout !== "inline" || !Array.isArray(view.sections)) return json;
  return {
    ...view,
    sections: view.sections.map((section: unknown, s) => {
      const items = (section as { items?: unknown } | null)?.items;
      if (!Array.isArray(items)) return section;
      return {
        ...(section as object),
        items: items.map((item: unknown, i) => {
          if (item === null || typeof item !== "object" || !("note" in item)) return item;
          const actions = (item as { actions?: unknown }).actions;
          const sendsNote = Array.isArray(actions) && actions.some((action) => JSON.stringify(action ?? null).includes(NOTE));
          if (sendsNote) return item;
          warnings.push(`sections.${s}.items.${i}.note: left out, since no button sends {note}; an inline question's "Something else…" field already takes a typed reply`);
          const { note: _note, ...rest } = item as Record<string, unknown>;
          return rest;
        }),
      };
    }),
  };
}

/** Whether an item sends text you drafted, such as a comment to post or the task for a new thread. */
function sendsDraft(item: Item): boolean {
  return item.draftFormat === "markdown" && item.draft.trim() !== "" && item.actions.some(usesDraft);
}

/**
 * Whether an item suggests a change of yours: a fix, new text against old, a
 * section compared against its draft, or a draft a button sends.
 */
export function suggestsChange(item: Item): boolean {
  return sendsDraft(item) || item.changes.some((change) => change.role === "proposed" || change.after !== undefined || usesDraftAsAfter(change));
}

/**
 * A card that suggests a course of action gets a note field and a Revise
 * button that sends it, so the user can ask for something else instead of
 * retyping the card in chat. That is any card with a button that acts, such
 * as Apply and Skip for a fix, Post for a drafted comment, or a choice
 * between two ways forward. A card whose buttons only open links, a visual
 * review, a closing step, and a one-line answer field are left alone.
 */
function addRevise(view: View, warnings: string[]): View {
  if (view.layout !== "cards") return view;
  return {
    ...view,
    sections: view.sections.map((section, s) => ({
      ...section,
      items: section.items.map((item, i) => {
        const acts = item.actions.some((action) => action.type !== "link");
        if (!acts || item.note !== undefined || item.closing || item.variations.length > 0 || item.draftFormat === "text") return item;
        if (item.actions.length >= 6) {
          warnings.push(`sections.${s}.items.${i}: suggests a course of action but has no Revise field, and has no room for one; drop a button and add a note with a Revise button that sends {note}`);
          return item;
        }
        const change = suggestsChange(item);
        const draft = item.changes.some(usesDraftAsAfter) || sendsDraft(item) ? `\n\nThe text as I left it:\n\n${DRAFT}` : "";
        const revise: Action = {
          type: "message",
          label: "Revise",
          primary: false,
          repeat: true,
          text: `Revise ${item.id} ("${item.title}"): ${NOTE}${draft}`,
        };
        warnings.push(`${item.id}: added a Revise field, since it suggests a course of action; a press sends "Revise ${item.id} (…): <note>". Give it your own note and Revise button to word them yourself.`);
        return {
          ...item,
          note: { label: "Revise", placeholder: change ? "What to change instead" : "What to do instead" },
          actions: [...item.actions, revise],
        };
      }),
    })),
  };
}

function sectionOf(view: View, item: Item): Section | undefined {
  return view.sections.find((section) => section.items.some((candidate) => candidate.id === item.id));
}

/** An item in a list view with nothing to decide: a plain row, never counted as open. */
export function isQuiet(view: View, item: Item): boolean {
  return view.layout === "list" && item.actions.length === 0;
}

/** What Dismiss is called on this item. */
export function dismissLabelOf(view: View, item: Item): string {
  return item.dismissLabel ?? sectionOf(view, item)?.dismissLabel ?? view.dismissLabel ?? "Dismiss";
}

/** Whether a button asks before it runs. Only a command does, unless it says not to. */
export function needsConfirm(action: Action): boolean {
  return action.type === "command" && action.confirm;
}

export function describeIssues(error: z.ZodError): string {
  return error.issues
    .slice(0, 8)
    .map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`)
    .join("; ");
}

export function parseView(raw: string): View {
  return readView(raw).view;
}

/**
 * Parses a view file. An "inline" view holding something only cards can show,
 * such as a status, a draft, a command, or one answer, is published as "cards"
 * instead of refused, and so is a "list" view with an item longer than its
 * one-line row. `warnings` names each field that moved it.
 */
export function readView(raw: string): { view: View; warnings: string[] } {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch (error) {
    throw new Error(`That file is not JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
  const warnings: string[] = [];
  json = dropUnsentNotes(json, warnings);
  const parsed = viewSchema.safeParse(json);
  if (parsed.success) {
    const overflow = listOverflow(parsed.data);
    if (overflow.length > 0) {
      const cards = viewSchema.safeParse({ ...(json as object), layout: "cards" });
      if (cards.success) {
        warnings.push(`Published as "cards", not "list", because ${overflow.slice(0, 8).join("; ")}. A list is for quick yes-or-no items that need no reading.`);
        return { view: addRevise(cards.data, warnings), warnings };
      }
    }
    return { view: addRevise(parsed.data, warnings), warnings };
  }
  if (parsed.error.issues.every(isInlineOnly)) {
    const cards = viewSchema.safeParse({ ...(json as object), layout: "cards" });
    if (cards.success) {
      warnings.push(`Published as "cards", not "inline", because ${describeIssues(parsed.error)}`);
      return { view: addRevise(cards.data, warnings), warnings };
    }
  }
  throw new Error(`That is not a valid view. ${describeIssues(parsed.error)}`);
}
