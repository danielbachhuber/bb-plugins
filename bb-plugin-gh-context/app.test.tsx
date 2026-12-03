// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it } from "vitest";
import { fireEvent, waitFor } from "@testing-library/react";
import { loadPluginApp, renderSlot, type RenderedSlot } from "@get-bb/plugin-sdk/testing/app";
import type { ContextReviewer, ThreadContext } from "./context/contract.js";

const app = await loadPluginApp(() => import("./app.js"));

let mounted: RenderedSlot | null = null;
afterEach(() => {
  mounted?.unmount();
  mounted = null;
});

function context(overrides: Partial<ThreadContext> = {}): ThreadContext {
  return {
    archived: false,
    hide: true,
    environmentId: "env_one",
    pullRequest: {
      repo: "acme/widgets",
      number: 128,
      title: "Promote widgets into core",
      url: "https://github.com/acme/widgets/pull/128",
      state: "open",
      attention: "checks_pending",
      checks: { state: "pending", totalCount: 3, passedCount: 1, failedCount: 0, pendingCount: 2 },
      canMerge: true,
      conflicted: false,
      myReview: null,
      reviewers: [],
      stack: null,
      checkList: null,
    },
    issues: [],
    changes: null,
    harvest: { available: false, running: null },
    ...overrides,
  };
}

function render(value: ThreadContext) {
  const banner = app.composerCustomizations.find((entry) => entry.id === "context")!.banners![0]!;
  mounted = renderSlot(banner, {}, {
    rpc: { threadContext: () => value, pullRequests: () => ({ env_one: { outcome: "absent" } }) },
    composer: { scope: { kind: "thread", threadId: "thr_one" } },
  });
  return mounted;
}

describe("registration", () => {
  it("adds a bare composer banner for threads, and the hiding script", () => {
    const customization = app.composerCustomizations.find((entry) => entry.id === "context")!;
    expect(customization.scopes).toEqual(["thread"]);
    expect(customization.banners?.map((banner) => [banner.id, banner.chrome])).toEqual([
      ["context", "bare"],
    ]);
    expect(app.contentScripts.map((script) => script.id)).toEqual(["hide-default-banner", "nav-badge-red", "hide-fixed-environment-pickers"]);
  });
});

describe("banner", () => {
  it("asks for this thread's context and shows its pull request", async () => {
    const slot = render(context());
    expect(await slot.findByText("PR #128")).toBeInTheDocument();
    expect(slot.inspection.rpcCalls[0]).toMatchObject({
      method: "threadContext",
      input: { threadId: "thr_one" },
    });
  });

  it("warns after the changes when the pull request conflicts with its base", async () => {
    const conflicted = render(
      context({
        pullRequest: { ...context().pullRequest!, conflicted: true },
        changes: { label: "Committed", files: 4, insertions: 50, deletions: 12 },
      }),
    );
    const warning = await conflicted.findByLabelText("Merge conflict");
    const tally = conflicted.getByText("+50");
    expect(tally.compareDocumentPosition(warning) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    conflicted.lifecycle.unmount();

    const clean = render(context());
    await clean.findByText("PR #128");
    expect(clean.queryByLabelText("Merge conflict")).not.toBeInTheDocument();
  });

  it("shows the pull request's place in its stack", async () => {
    const stacked = render(
      context({
        pullRequest: {
          ...context().pullRequest!,
          stack: {
            number: 131,
            position: 2,
            size: 3,
            entries: [
              { number: 118, title: "Widget change 118", url: "https://github.com/acme/widgets/pull/118", state: "merged" },
              { number: 128, title: "Widget change 128", url: "https://github.com/acme/widgets/pull/128", state: "open" },
              { number: 133, title: "Widget change 133", url: "https://github.com/acme/widgets/pull/133", state: "open" },
            ],
          },
        },
      }),
    );
    expect(await stacked.findByLabelText("Stack #131: 2 of 3")).toHaveTextContent("2/3");
    stacked.lifecycle.unmount();

    const alone = render(context());
    await alone.findByText("PR #128");
    expect(alone.queryByLabelText(/^Stack #/)).not.toBeInTheDocument();
  });

  it("carries the hide marker only while hiding is on", async () => {
    const on = render(context());
    await on.findByText("PR #128");
    expect(on.container.querySelector("[data-gh-context-hide]")).not.toBeNull();
    on.unmount();

    const off = render(context({ hide: false }));
    await off.findByText("PR #128");
    expect(off.container.querySelector("[data-gh-context-banner]")).not.toBeNull();
    expect(off.container.querySelector("[data-gh-context-hide]")).toBeNull();
  });

  it("draws no card when there is nothing to show, but still hides bb's", async () => {
    const slot = render(context({ pullRequest: null }));
    await waitFor(() => expect(slot.inspection.rpcCalls.length).toBeGreaterThan(0));
    await waitFor(() =>
      expect(slot.container.querySelector("[data-gh-context-hide]")).not.toBeNull(),
    );
    expect(slot.container.querySelector(".rounded-lg")).toBeNull();
  });

  it("draws nothing for an archived thread, leaving bb's archived row", async () => {
    const slot = render(context({ archived: true, pullRequest: null }));
    await waitFor(() => expect(slot.inspection.rpcCalls.length).toBeGreaterThan(0));
    await waitFor(() => expect(slot.queryByRole("status", { name: "Loading thread context" })).toBeNull());
    expect(slot.container.querySelector(".rounded-lg")).toBeNull();
    expect(slot.queryByText("Thread is archived")).toBeNull();
  });
});

describe("loading", () => {
  it("holds the banner open with a skeleton until the context arrives", async () => {
    let answer: (value: ThreadContext) => void = () => {};
    const banner = app.composerCustomizations.find((entry) => entry.id === "context")!.banners![0]!;
    mounted = renderSlot(banner, {}, {
      rpc: { threadContext: () => new Promise<ThreadContext>((resolve) => (answer = resolve)) },
      composer: { scope: { kind: "thread", threadId: "thr_loading" } },
    });
    const skeleton = await mounted.findByRole("status", { name: "Loading thread context" });
    expect(skeleton).toHaveAttribute("aria-busy", "true");
    // bb's banner stays hidden under the skeleton rather than flashing.
    expect(mounted.container.querySelector("[data-gh-context-hide]")).not.toBeNull();

    answer(context());
    expect(await mounted.findByText("PR #128")).toBeInTheDocument();
    expect(mounted.queryByRole("status", { name: "Loading thread context" })).toBeNull();
  });
});

describe("merged pull request", () => {
  it("suggests archiving the thread, and archives it", async () => {
    const slot = render(
      context({
        pullRequest: { ...context().pullRequest!, state: "merged", attention: "merged", checks: null },
      }),
    );
    const archive = await slot.findByRole("button", { name: "Archive thread" });
    expect(slot.queryByRole("button", { name: /merge/i })).toBeNull();
    fireEvent.click(archive);
    await waitFor(() =>
      expect(slot.inspection.rpcCalls.map((call) => call.method)).toContain("archiveThread"),
    );
  });

  it("suggests it for a pull request you have reviewed, and says how", async () => {
    const slot = render(
      context({
        pullRequest: { ...context().pullRequest!, attention: "none", checks: null, canMerge: false, myReview: "approved" },
      }),
    );
    expect(await slot.findByRole("button", { name: "Archive thread" })).toBeInTheDocument();
    expect(slot.getByText("PR #128 · You approved")).toBeInTheDocument();
  });

  it("does not offer it while your review is requested again", async () => {
    const slot = render(
      context({
        pullRequest: { ...context().pullRequest!, attention: "none", checks: null, canMerge: false, myReview: "re-requested" },
      }),
    );
    expect(await slot.findByText("PR #128 · Re-review requested")).toBeInTheDocument();
    expect(slot.queryByRole("button", { name: "Archive thread" })).toBeNull();
  });

  it("does not offer it while the pull request is open", async () => {
    const slot = render(context());
    await slot.findByText("PR #128");
    expect(slot.queryByRole("button", { name: "Archive thread" })).toBeNull();
  });
});

describe("reviewers", () => {
  const withReviewers = (reviewers: ContextReviewer[] | null, fields = {}) =>
    context({ pullRequest: { ...context().pullRequest!, reviewers, ...fields } });

  it("names each reviewer and where their review stands", async () => {
    const slot = render(
      withReviewers([
        { login: "octocat", team: false, state: "approved", avatarUrl: "https://github.com/octocat.png?size=40" },
        { login: "acme/core", team: true, state: "pending", avatarUrl: "https://github.com/acme.png?size=40" },
      ]),
    );
    expect(
      await slot.findByRole("img", { name: "Reviewers: octocat approved, @acme/core review pending" }),
    ).toBeInTheDocument();
  });

  it("says when nobody has been asked to review", async () => {
    const slot = render(withReviewers([]));
    expect(await slot.findByRole("img", { name: "No reviewers assigned" })).toBeInTheDocument();
  });

  it("says nothing once a pull request nobody reviewed has merged, or when gh cannot say", async () => {
    const merged = render(withReviewers([], { state: "merged", attention: "merged" }));
    await merged.findByText("PR #128 · Merged");
    expect(merged.queryByRole("img", { name: /reviewers/i })).toBeNull();
    merged.unmount();
    mounted = null;

    const unknown = render(withReviewers(null));
    await unknown.findByText("PR #128");
    expect(unknown.queryByRole("img", { name: /reviewers/i })).toBeNull();
  });
});

describe("pages", () => {
  it("registers a nav panel for each page, with the Milestones icon under gh-context's id", () => {
    expect(app.navPanels.map((panel) => panel.path)).toEqual(["dashboard", "milestones", "issues", "pull-requests", "reviews"]);
    expect(app.navPanels.find((panel) => panel.path === "milestones")!.icon).toBe("gh-context/milestone");
  });
});
