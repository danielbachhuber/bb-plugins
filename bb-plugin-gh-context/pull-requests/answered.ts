import { unansweredThreads } from "./actions.js";
import type { ClassifiedRow } from "./types.js";

/**
 * "Mark answered": moving a pull request on from its unanswered review
 * threads without replying, such as a question already settled elsewhere.
 *
 * The mark is recorded against the last comment on each unanswered thread
 * (`answerKey`). A new comment on any of them, or a new thread, no longer
 * matches, so the threads count as unanswered again and the sweep deletes the
 * mark.
 */

/** What a "Mark answered" on this row is recorded as, or null when nothing is unanswered. */
export function answerKeyOf(row: ClassifiedRow): string | null {
  if (unansweredThreads(row) === 0 || !row.answerKey) return null;
  return row.answerKey;
}

/**
 * The row as the panel and a spawned thread should see it. When the stored
 * mark still matches, its unanswered threads count as replied, and the row
 * says how many were marked. Otherwise the row is returned unchanged.
 */
export function applyAnswered(row: ClassifiedRow, answerKey: string | undefined): ClassifiedRow {
  if (answerKey === undefined || answerKeyOf(row) !== answerKey) return row;
  return {
    ...row,
    repliedThreads: row.unresolvedThreads,
    unansweredBy: [],
    unansweredComments: [],
    markedAnswered: unansweredThreads(row),
  };
}
