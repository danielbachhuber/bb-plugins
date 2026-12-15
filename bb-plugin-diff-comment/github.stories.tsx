import type { ReactNode } from "react";
import { CommentCard, CommentComposer, type GithubTarget } from "./comment/cards";
import type { Comment } from "./comment/types";
import { GithubThreadCard } from "./github/card";
import { GithubSection } from "./github/section";
import type { GithubComment, GithubReview, GithubThread } from "./github/threads";

export default { title: "diff-comment/GitHub review comments" };

const NOW = Date.parse("2026-09-17T12:00:00Z");
const PR = "https://github.com/acme/widgets/pull/42";

function comment(id: number, author: string, body: string, hoursAgo: number, pending = false): GithubComment {
  return {
    id: `PRRC_${id}`,
    url: `${PR}#discussion_r${id}`,
    author,
    body,
    createdAt: new Date(NOW - hoursAgo * 3_600_000).toISOString(),
    pending,
    // Your own comment is the one you can edit.
    editable: pending,
  };
}

function thread(overrides: Partial<GithubThread> & Pick<GithubThread, "id" | "comments">): GithubThread {
  return {
    path: "src/sprocket.ts",
    side: "new",
    line: 18,
    anchor: { text: "  return gear.teeth * ratio;", before: null, after: null },
    lines: ["  return gear.teeth * ratio;"],
    resolved: false,
    resolvable: true,
    outdated: false,
    ...overrides,
  };
}

const conversation = thread({
  id: "PRRT_1",
  comments: [
    comment(1, "octocat", "Can `ratio` be zero here? A sprocket with no teeth would divide by it later.", 30),
    comment(2, "hubber", "It can't: `ratio` is clamped to `1` in `gearFor()`. I'll add a comment saying so.", 26),
  ],
});

const draft = thread({
  id: "PRRT_2",
  comments: [comment(3, "hubber", "Nit: `teethCount` would match the other getters.", 0.1, true)],
});

const review: GithubReview = {
  number: 42,
  url: PR,
  threads: [
    conversation,
    draft,
    thread({
      id: "PRRT_3",
      path: "src/gadget.ts",
      line: 7,
      outdated: true,
      comments: [comment(4, "octocat", "This import is unused now.", 50)],
    }),
    thread({
      id: "PRRT_4",
      path: "README.md",
      line: null,
      anchor: null,
      comments: [comment(5, "octocat", "Worth a sentence on sprockets in the usage section.", 48)],
    }),
    thread({
      id: "PRRT_5",
      resolved: true,
      comments: [comment(6, "octocat", "Typo in the docstring.", 72)],
    }),
  ],
};

function Frame({ children, width = 640 }: { children: ReactNode; width?: number }) {
  return <div style={{ width, padding: 16 }}>{children}</div>;
}

/** A review thread on the diff: the comment and its reply, with Mark resolved and a link to answer on GitHub. */
export const ThreadOnTheDiff = () => (
  <Frame>
    <GithubThreadCard thread={conversation} number={42} now={NOW} onResolve={async () => {}} />
  </Frame>
);

/** A draft on your own unsubmitted review is marked Pending, since only you can see it, and has an Edit button. */
export const PendingDraft = () => (
  <Frame>
    <GithubThreadCard thread={draft} number={42} now={NOW} onEdit={async () => {}} />
  </Frame>
);

const PROSE =
  "Sprockets turn the gears in a widget. Once a widget has dozens of gears, nobody tracks the whole train, so builders can't tell which gear sets the speed.";

const suggestion = thread({
  id: "PRRT_6",
  path: "docs/sprockets.md",
  line: 3,
  anchor: { text: PROSE, before: null, after: null },
  lines: [PROSE],
  comments: [
    comment(
      7,
      "hubber",
      "```suggestion\nSprockets turn the gears in a widget. As a widget grows to dozens of gears, it becomes hard to follow the entire train, and builders can't tell which gear sets the speed.\n```\n\nThis reads as a claim we could measure.",
      0.1,
      true,
    ),
  ],
});

/** A suggestion shows as a change to the commented line, with the words it changes highlighted on each side. */
export const SuggestedChange = () => (
  <Frame>
    <GithubThreadCard thread={suggestion} number={42} now={NOW} onEdit={async () => {}} />
  </Frame>
);

/**
 * The Diff comments panel lists every unresolved thread on the pull request,
 * including ones the diff cannot show: outdated threads and comments on a whole file.
 */
export const PanelSection = () => (
  <Frame width={380}>
    <div className="bg-background rounded-md border">
      <GithubSection review={review} />
    </div>
  </Frame>
);

const noop = () => {};
const never = () => new Promise<void>(noop);
const checked = (target: GithubTarget) => async () => target;

// The composer opens with text so the buttons show their enabled state.
const QUESTION = "Does `ratio` need clamping here too?";

/** With a pull request, a comment can go to GitHub as a draft on your pending review instead of staying local. */
export const ComposerWithPullRequest = () => (
  <Frame>
    <CommentComposer
      location="src/sprocket.ts:18"
      initialBody={QUESTION}
      onAsk={noop}
      onCancel={noop}
      github={{ check: checked({ state: "ready", number: 42 }), post: never }}
    />
  </Frame>
);

/** Without a pull request the GitHub button stays visible but disabled; its tooltip says why. */
export const ComposerWithoutPullRequest = () => (
  <Frame>
    <CommentComposer
      location="src/sprocket.ts:18"
      initialBody={QUESTION}
      onAsk={noop}
      onCancel={noop}
      github={{
        check: checked({ state: "blocked", reason: "Open a pull request to add review comments." }),
        post: never,
      }}
    />
  </Frame>
);

const answered: Comment = {
  id: "c1",
  threadId: "thr_1",
  path: "src/sprocket.ts",
  side: "new",
  line: 18,
  anchor: { text: "  return gear.teeth * ratio;", before: null, after: null },
  body: QUESTION,
  state: "addressed",
  reply: "No: `gearFor()` already clamps it to at least `1`, and this is its only caller.",
  seq: 3,
  createdAt: new Date(NOW - 2 * 3_600_000).toISOString(),
  updatedAt: new Date(NOW - 3_600_000).toISOString(),
};

/** Once the agent answers a local question, Post to GitHub opens an editor holding the question and the answer, or only the agent's suggestion when it made one, to edit before it goes to your pending review. */
export const AnsweredCommentToPost = () => (
  <Frame>
    <CommentCard
      comment={answered}
      onSetState={noop}
      onEdit={noop}
      onRemove={noop}
      github={{ check: checked({ state: "ready", number: 42 }), draft: async () => QUESTION, post: never }}
    />
  </Frame>
);
