// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CommentCard, CommentComposer, type GithubTarget } from "./cards";
import type { Comment } from "./types";

vi.mock("@get-bb/plugin-sdk/app", () => ({
  Markdown: ({ content }: { content: string }) => <p>{content}</p>,
  UrlLink: (props: React.ComponentProps<"a">) => <a {...props} />,
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let container: HTMLElement | null = null;

async function render(element: React.ReactElement): Promise<HTMLElement> {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root!.render(element));
  return container;
}

afterEach(async () => {
  await act(async () => root?.unmount());
  container?.remove();
  root = null;
});

function button(scope: HTMLElement, label: string): HTMLButtonElement | null {
  return (
    Array.from(scope.querySelectorAll("button")).find((node) => node.textContent === label) ?? null
  );
}

async function type(box: HTMLTextAreaElement, text: string): Promise<void> {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
  await act(async () => {
    setter.call(box, text);
    box.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function composer(target: GithubTarget, post = vi.fn(async () => {})) {
  return (
    <CommentComposer
      location="src/a.ts:2"
      onAsk={() => {}}
      onCancel={() => {}}
      github={{ check: async () => target, post }}
    />
  );
}

describe("CommentComposer's GitHub button", () => {
  it("shows disabled, with the reason, when there is no pull request", async () => {
    const view = await render(
      composer({ state: "blocked", reason: "Open a pull request to add review comments." }),
    );
    const add = button(view, "Add to GitHub review")!;
    expect(add.disabled).toBe(true);
    expect(add.parentElement!.title).toBe("Open a pull request to add review comments.");
  });

  it("is absent when GitHub is turned off", async () => {
    const view = await render(composer({ state: "off" }));
    expect(button(view, "Add to GitHub review")).toBeNull();
  });

  it("posts the body, and keeps it with the reason when GitHub refuses", async () => {
    const post = vi.fn(async () => {
      throw new Error("pull request is locked");
    });
    const view = await render(composer({ state: "ready", number: 7 }, post));
    const box = view.querySelector("textarea")!;
    await type(box, "Why four?");
    await act(async () => button(view, "Add to GitHub review")!.click());

    expect(post).toHaveBeenCalledWith("Why four?");
    expect(view.textContent).toContain("pull request is locked");
    expect(box.value).toBe("Why four?");
    expect(button(view, "Add to GitHub review")!.disabled).toBe(false);
  });
});

describe("CommentCard's Post to GitHub", () => {
  const base: Comment = {
    id: "c1",
    threadId: "thr_1",
    path: "src/a.ts",
    side: "new",
    line: 2,
    anchor: { text: "b", before: null, after: null },
    body: "Why b?",
    state: "addressed",
    reply: "Because the gadget needs it.",
    seq: 1,
    createdAt: "2026-09-14T00:00:00.000Z",
    updatedAt: "2026-09-14T00:00:00.000Z",
  };
  const card = (
    comment: Comment,
    check = vi.fn(async (): Promise<GithubTarget> => ({ state: "ready", number: 7 })),
    post: (body: string) => Promise<void> = async () => {},
    draft = async () => "```suggestion\nconst b = 2;\n```",
  ) => (
    <CommentCard
      comment={comment}
      onSetState={() => {}}
      onEdit={() => {}}
      onRemove={() => {}}
      github={{ check, draft, post }}
    />
  );

  it("opens an editor holding the draft, and posts the text as edited", async () => {
    const post = vi.fn(async (_body: string) => {});
    const view = await render(card(base, undefined, post));
    await act(async () => button(view, "Post to GitHub")!.click());
    const box = view.querySelector("textarea")!;
    expect(box.value).toBe("```suggestion\nconst b = 2;\n```");
    expect(view.textContent).toContain("pending review on #7");
    await type(box, "Maybe this?\n\n```suggestion\nconst b = 2;\n```");
    await act(async () => button(view, "Add to GitHub review")!.click());
    expect(post).toHaveBeenCalledWith("Maybe this?\n\n```suggestion\nconst b = 2;\n```");
  });

  it("keeps the text, with the reason, when GitHub refuses", async () => {
    const post = vi.fn(async () => {
      throw new Error("pull request is locked");
    });
    const view = await render(card(base, undefined, post));
    await act(async () => button(view, "Post to GitHub")!.click());
    await act(async () => button(view, "Add to GitHub review")!.click());
    expect(view.textContent).toContain("pull request is locked");
    expect(view.querySelector("textarea")!.value).toBe("```suggestion\nconst b = 2;\n```");
  });

  it("closes the editor on Cancel without posting", async () => {
    const post = vi.fn(async () => {});
    const view = await render(card(base, undefined, post));
    await act(async () => button(view, "Post to GitHub")!.click());
    await act(async () => button(view, "Cancel")!.click());
    expect(view.querySelector("textarea")).toBeNull();
    expect(post).not.toHaveBeenCalled();
  });

  it("is offered on an answered comment", async () => {
    const view = await render(card(base));
    expect(button(view, "Post to GitHub")!.disabled).toBe(false);
  });

  it("is offered on an open comment with no answer", async () => {
    const view = await render(card({ ...base, state: "open", reply: null }));
    expect(button(view, "Post to GitHub")!.disabled).toBe(false);
  });

  it("is not offered, or checked, once resolved", async () => {
    const check = vi.fn(async (): Promise<GithubTarget> => ({ state: "ready", number: 7 }));
    const view = await render(card({ ...base, state: "resolved" }, check));
    expect(button(view, "Post to GitHub")).toBeNull();
    expect(check).not.toHaveBeenCalled();
  });

  it("links to GitHub instead once posted", async () => {
    const view = await render(card({ ...base, github: { url: "https://github.com/acme/widgets/pull/7#discussion_r1" } }));
    expect(button(view, "Post to GitHub")).toBeNull();
    const link = view.querySelector("a")!;
    expect(link.getAttribute("href")).toContain("discussion_r1");
    // No target, so bb's "Open links in bb" setting decides where it opens.
    expect(link.hasAttribute("target")).toBe(false);
  });
});

describe("Ask agent", () => {
  const open: Comment = {
    id: "c1",
    threadId: "thr_1",
    path: "src/a.ts",
    side: "new",
    line: 2,
    anchor: { text: "b", before: null, after: null },
    body: "Why b?",
    state: "open",
    reply: null,
    seq: 1,
    createdAt: "2026-09-14T00:00:00.000Z",
    updatedAt: "2026-09-14T00:00:00.000Z",
  };
  const card = (comment: Comment, onAsk = vi.fn(async () => {})) => (
    <CommentCard
      comment={comment}
      onSetState={() => {}}
      onEdit={() => {}}
      onRemove={() => {}}
      onAsk={onAsk}
    />
  );

  it("is the composer's submit button, and ⌘↵ does the same", async () => {
    const onAsk = vi.fn();
    const view = await render(
      <CommentComposer location="src/a.ts:2" onAsk={onAsk} onCancel={() => {}} />,
    );
    expect(button(view, "Comment")).toBeNull();
    const box = view.querySelector("textarea")!;
    await type(box, "Why four?");
    await act(async () => {
      box.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", metaKey: true, bubbles: true }));
    });
    expect(onAsk).toHaveBeenCalledWith("Why four?");
  });

  it("is offered on an open comment that has not been asked", async () => {
    const onAsk = vi.fn(async () => {});
    const view = await render(card(open, onAsk));
    await act(async () => button(view, "Ask agent")!.click());
    expect(onAsk).toHaveBeenCalledOnce();
  });

  it("links to the subthread answering it", async () => {
    const view = await render(
      <CommentCard
        comment={{ ...open, askedAt: "2026-09-14T00:01:00.000Z", askThreadId: "thr_2" }}
        onSetState={() => {}}
        onEdit={() => {}}
        onRemove={() => {}}
        onAsk={vi.fn(async () => {})}
        subthreadHref={(id) => `/threads/${id}`}
      />,
    );
    expect(button(view, "Ask agent")).toBeNull();
    const link = Array.from(view.querySelectorAll("a")).find((a) => a.textContent === "Answering in a subthread")!;
    expect(link.getAttribute("href")).toBe("/threads/thr_2");
  });

  it("says the agent was asked instead of offering it twice", async () => {
    const view = await render(card({ ...open, askedAt: "2026-09-14T00:01:00.000Z" }));
    expect(button(view, "Ask agent")).toBeNull();
    expect(view.textContent).toContain("Asked the agent");
  });

  it("is not offered once the agent has answered", async () => {
    const view = await render(card({ ...open, state: "addressed", reply: "Because." }));
    expect(button(view, "Ask agent")).toBeNull();
  });

  it("shows why the message could not be sent", async () => {
    const view = await render(
      card(open, vi.fn(async () => {
        throw new Error("thread is archived");
      })),
    );
    await act(async () => button(view, "Ask agent")!.click());
    expect(view.textContent).toContain("thread is archived");
    expect(button(view, "Ask agent")!.disabled).toBe(false);
  });
});

describe("CommentCard's Reply", () => {
  const answered: Comment = {
    id: "c1",
    threadId: "thr_1",
    path: "src/a.ts",
    side: "new",
    line: 2,
    anchor: { text: "b", before: null, after: null },
    body: "Why b?",
    state: "addressed",
    reply: "Because the gadget needs it.",
    seq: 1,
    createdAt: "2026-09-14T00:00:00.000Z",
    updatedAt: "2026-09-14T00:00:00.000Z",
  };
  const card = (comment: Comment, onFollowUp = vi.fn(async () => {})) => (
    <CommentCard
      comment={comment}
      onSetState={() => {}}
      onEdit={() => {}}
      onRemove={() => {}}
      onFollowUp={onFollowUp}
    />
  );

  it("is offered once the agent has answered, and not before", async () => {
    const view = await render(card({ ...answered, state: "open", reply: null }));
    expect(button(view, "Reply")).toBeNull();
    await act(async () => root!.render(card(answered)));
    expect(button(view, "Reply")).not.toBeNull();
  });

  it("is not offered while the agent is answering a reply", async () => {
    const view = await render(
      card({
        ...answered,
        state: "open",
        askedAt: "2026-09-14T01:00:00.000Z",
        messages: [
          { author: "agent", body: "Because the gadget needs it.", at: "2026-09-14T00:00:00.000Z" },
          { author: "you", body: "Which gadget?", at: "2026-09-14T01:00:00.000Z" },
        ],
      }),
    );
    expect(button(view, "Reply")).toBeNull();
    expect(view.textContent).toContain("You replied");
    expect(view.textContent).toContain("Which gadget?");
  });

  it("sends the reply, and keeps it with the reason when it can't", async () => {
    const onFollowUp = vi.fn(async () => {
      throw new Error("thread is gone");
    });
    const view = await render(card(answered, onFollowUp));
    await act(async () => button(view, "Reply")!.click());
    const box = view.querySelector("textarea")!;
    await type(box, "Which gadget?");
    await act(async () => button(view, "Send")!.click());

    expect(onFollowUp).toHaveBeenCalledWith("Which gadget?");
    expect(box.value).toBe("Which gadget?");
    expect(view.textContent).toContain("thread is gone");
  });
});

describe("CommentComposer's toolbar", () => {
  const line = "  return gear.teeth * ratio;";
  const byLabel = (scope: HTMLElement, label: string) =>
    scope.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);

  it("starts a suggestion holding the commented line", async () => {
    const onAsk = vi.fn();
    const view = await render(
      <CommentComposer location="src/a.ts:2" onAsk={onAsk} onCancel={() => {}} suggestionLine={line} />,
    );
    await act(async () => byLabel(view, "Add a suggestion (⌘G)")!.click());
    const box = view.querySelector("textarea")!;
    expect(box.value).toBe(`\`\`\`suggestion\n${line}\n\`\`\`\n`);
    expect(box.value.slice(box.selectionStart, box.selectionEnd)).toBe(line);

    await act(async () => button(view, "Ask agent")!.click());
    expect(onAsk).toHaveBeenCalledWith(`\`\`\`suggestion\n${line}\n\`\`\``);
  });

  it("previews a suggestion as a change to the line", async () => {
    const view = await render(
      <CommentComposer
        location="src/a.ts:2"
        initialBody={"Clamp it.\n\n```suggestion\n  return gear.teeth * Math.max(1, ratio);\n```\n"}
        onAsk={() => {}}
        onCancel={() => {}}
        suggestionLine={line}
      />,
    );
    await act(async () => button(view, "Preview")!.click());
    expect(view.textContent).toContain("Suggested change");
    expect(view.textContent).toContain(`- ${line}`);
    expect(view.textContent).toContain("+   return gear.teeth * Math.max(1, ratio);");
  });

  it("offers no suggestion on a line of old code", async () => {
    const view = await render(<CommentComposer location="src/a.ts:2 (old)" onAsk={() => {}} onCancel={() => {}} />);
    expect(byLabel(view, "Add a suggestion (⌘G)")).toBeNull();
    expect(byLabel(view, "Bold (⌘B)")).not.toBeNull();
  });

  it("bolds the selection with ⌘B", async () => {
    const view = await render(<CommentComposer location="src/a.ts:2" initialBody="make this loud" onAsk={() => {}} onCancel={() => {}} />);
    const box = view.querySelector("textarea")!;
    box.setSelectionRange(10, 14);
    await act(async () => {
      box.dispatchEvent(new KeyboardEvent("keydown", { key: "b", metaKey: true, bubbles: true }));
    });
    expect(box.value).toBe("make this **loud**");
  });
});
