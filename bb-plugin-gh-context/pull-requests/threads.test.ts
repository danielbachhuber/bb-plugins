import { describe, expect, it } from "vitest";
import { excerptOf, fetchThreadCounts, parseThreadCounts, threadKey } from "./threads.js";
import type { GhRunner } from "@danielb/gh-shared/gh";

const response = (nodes: unknown[]) => JSON.stringify({ data: { viewer: { login: "octocat" }, nodes } });

/** A thread whose last comment is by `login`. */
const lastBy = (login: string) => ({ comments: { nodes: [{ author: { login } }] } });

const node = (
  number: number,
  threads: Array<{ isResolved: boolean; isOutdated?: boolean; comments?: unknown }>,
  repo = "acme/widgets",
) => ({
  number,
  repository: { nameWithOwner: repo },
  reviewThreads: { nodes: threads },
});

describe("parseThreadCounts", () => {
  it("counts only the unresolved threads", () => {
    const counts = parseThreadCounts(
      response([
        node(42, [
          { isResolved: false },
          { isResolved: true },
          { isResolved: false, isOutdated: true },
        ]),
      ]),
    );
    expect(counts.get(threadKey("acme/widgets", 42))).toEqual({ unresolved: 2, outdated: 1, replied: 0, unansweredBy: [], inlineComments: 0, unanswered: [], answerKey: "" });
  });

  it("counts the unresolved threads you answered last as replied", () => {
    const counts = parseThreadCounts(
      response([
        node(42, [
          { isResolved: false, ...lastBy("octocat") },
          { isResolved: false, ...lastBy("hubot") },
          { isResolved: false, ...lastBy("hubber") },
          { isResolved: false, ...lastBy("hubber") },
          { isResolved: true, ...lastBy("octocat") },
        ]),
      ]),
    );
    // Whoever spoke last on an unanswered thread is waiting on you, most threads first.
    expect(counts.get(threadKey("acme/widgets", 42))).toEqual({
      unresolved: 4,
      outdated: 0,
      replied: 1,
      unansweredBy: ["hubber", "hubot"],
      inlineComments: 0,
      unanswered: [],
      answerKey: "",
    });
  });

  it("reports zero for a pull request with no threads, not absence", () => {
    // The difference matters: absence means the query did not cover it, zero
    // means it genuinely has none.
    const counts = parseThreadCounts(response([node(42, [])]));
    expect(counts.get(threadKey("acme/widgets", 42))).toEqual({ unresolved: 0, outdated: 0, replied: 0, unansweredBy: [], inlineComments: 0, unanswered: [], answerKey: "" });
  });

  it("counts every inline comment, resolved threads included", () => {
    const counts = parseThreadCounts(
      response([
        node(42, [
          { isResolved: true, comments: { totalCount: 3, nodes: [{ author: { login: "octocat" } }] } },
          { isResolved: false, comments: { totalCount: 2, nodes: [{ author: { login: "octocat" } }] } },
        ]),
      ]),
    );
    expect(counts.get(threadKey("acme/widgets", 42))!.inlineComments).toBe(5);
  });

  it("keeps each unanswered thread as the comment that opened it, cut to an excerpt", () => {
    const comment = (id: string, login: string, bodyText: string) => ({
      id,
      author: { login, avatarUrl: `https://avatars.example/${login}` },
      bodyText,
      url: `https://github.com/acme/widgets/pull/42#discussion_${id}`,
    });
    const counts = parseThreadCounts(
      response([
        node(42, [
          {
            isResolved: false,
            path: "src/gadget/widget.ts",
            line: 12,
            first: { nodes: [comment("c1", "hubber", "Should this retry?\nIt fails twice a day.   Third sentence here.")] },
            comments: { totalCount: 1, nodes: [comment("c1", "hubber", "")] },
          },
          {
            // You opened it and hubot answered, so hubot's reply is what waits on you.
            isResolved: false,
            path: "README.md",
            line: null,
            originalLine: 4,
            first: { nodes: [comment("c2", "octocat", "Is this clear?")] },
            comments: { totalCount: 2, nodes: [comment("c3", "hubot", "Not quite.")] },
          },
          {
            // Replied to and resolved threads are not kept.
            isResolved: false,
            path: "a.ts",
            line: 1,
            first: { nodes: [comment("c4", "hubber", "Nit.")] },
            comments: { totalCount: 2, nodes: [comment("c5", "octocat", "Done.")] },
          },
          {
            isResolved: true,
            path: "b.ts",
            line: 1,
            first: { nodes: [comment("c6", "hubber", "Old.")] },
            comments: { totalCount: 1, nodes: [comment("c6", "hubber", "Old.")] },
          },
        ]),
      ]),
    );
    const found = counts.get(threadKey("acme/widgets", 42))!;
    expect(found.unanswered).toEqual([
      {
        author: "hubber",
        avatarUrl: "https://avatars.example/hubber",
        path: "src/gadget/widget.ts",
        line: 12,
        excerpt: "Should this retry? It fails twice a day.",
        url: "https://github.com/acme/widgets/pull/42#discussion_c1",
      },
      {
        author: "hubot",
        avatarUrl: "https://avatars.example/hubot",
        path: "README.md",
        line: 4,
        excerpt: "Not quite.",
        url: "https://github.com/acme/widgets/pull/42#discussion_c3",
      },
    ]);
    // The last comment on each unanswered thread, which a new comment changes.
    expect(found.answerKey).toBe("c1,c3");
  });

  it("keys by repository as well as number", () => {
    const counts = parseThreadCounts(
      response([
        node(42, [{ isResolved: false }]),
        node(42, [{ isResolved: false }, { isResolved: false }], "acme/gadgets"),
      ]),
    );
    expect(counts.get(threadKey("acme/widgets", 42))!.unresolved).toBe(1);
    expect(counts.get(threadKey("acme/gadgets", 42))!.unresolved).toBe(2);
  });

  it("skips a node too incomplete to key", () => {
    const counts = parseThreadCounts(
      response([{ reviewThreads: { nodes: [] } }, { number: 1, repository: {} }]),
    );
    expect(counts.size).toBe(0);
  });

  it("skips a null node, which nodes returns for an id it cannot see", () => {
    expect(parseThreadCounts(response([null, node(7, [])])).size).toBe(1);
  });

  it("tolerates an empty result", () => {
    expect(parseThreadCounts(JSON.stringify({ data: { nodes: [] } })).size).toBe(0);
    expect(parseThreadCounts(JSON.stringify({})).size).toBe(0);
  });
});

describe("excerptOf", () => {
  it("keeps the first two sentences on one line", () => {
    expect(excerptOf("One.  Two?\n\nThree!")).toBe("One. Two?");
    expect(excerptOf("No full stop at all")).toBe("No full stop at all");
    expect(excerptOf("Why does widget.ts call gadget.load() here? It ran twice. Third.")).toBe(
      "Why does widget.ts call gadget.load() here? It ran twice.",
    );
  });

  it("cuts a long excerpt with an ellipsis", () => {
    const excerpt = excerptOf("word ".repeat(100));
    expect(excerpt.length).toBeLessThanOrEqual(240);
    expect(excerpt.endsWith("…")).toBe(true);
  });
});

describe("fetchThreadCounts", () => {
  it("reads the comment text in the same one call per hundred pull requests", async () => {
    const calls: string[][] = [];
    const gh: GhRunner = {
      async run(args) {
        calls.push(args);
        return response([node(42, [{ isResolved: false }])]);
      },
    };
    await fetchThreadCounts(gh, ["PR_42", "PR_43"]);
    expect(calls).toHaveLength(1);
    const query = calls[0]!.find((arg) => arg.startsWith("query="))!;
    for (const field of ["path", "line", "bodyText", "url", "avatarUrl", "first: comments(first: 1)"]) {
      expect(query).toContain(field);
    }
  });

  it("asks GraphQL, since gh pr list cannot return reviewThreads", async () => {
    const calls: string[][] = [];
    const gh: GhRunner = {
      async run(args) {
        calls.push(args);
        return response([node(42, [{ isResolved: false }])]);
      },
    };
    const counts = await fetchThreadCounts(gh, ["PR_42"]);
    expect(calls[0]!.slice(0, 2)).toEqual(["api", "graphql"]);
    expect(calls[0]).toContain("ids[]=PR_42");
    expect(counts.get(threadKey("acme/widgets", 42))!.unresolved).toBe(1);
  });

  it("makes no call when there are no pull requests", async () => {
    const gh: GhRunner = { async run() { throw new Error("should not be called"); } };
    expect((await fetchThreadCounts(gh, [])).size).toBe(0);
  });

  it("asks for at most a hundred pull requests per call, which nodes caps", async () => {
    const calls: string[][] = [];
    const gh: GhRunner = {
      async run(args) {
        calls.push(args);
        return response([node(calls.length, [{ isResolved: false }])]);
      },
    };
    const ids = Array.from({ length: 150 }, (_, i) => `PR_${i}`);
    const counts = await fetchThreadCounts(gh, ids);
    expect(calls.map((args) => args.filter((arg) => arg.startsWith("ids[]=")).length)).toEqual([100, 50]);
    expect(counts.size).toBe(2);
  });
});
