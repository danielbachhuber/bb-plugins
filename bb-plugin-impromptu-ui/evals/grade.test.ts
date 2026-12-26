import { describe, expect, it } from "vitest";
import { CASES } from "./cases.ts";
import { grade } from "./grade.ts";

const byId = (id: string) => {
  const found = CASES.find((c) => c.id === id);
  if (!found) throw new Error(`No case ${id}`);
  return found;
};

const publish = (view: unknown, key?: string) => ({
  args: ["impromptu-ui", "publish", "--file", "/tmp/view.json", ...(key ? ["--key", key] : [])],
  view: JSON.stringify(view),
});

const inline = (title: string, labels: string[]) => ({
  title: "Confirm",
  layout: "inline",
  sections: [{ items: [{ id: "q", title, actions: labels.map((label) => ({ type: "message", label, text: label })) }] }],
});

describe("grade", () => {
  it("passes an inline question that offers every expected option", () => {
    const view = inline("Does the total look right now?", ["It works, commit and push", "Still wrong"]);
    expect(grade(byId("approval-as-statement"), [publish(view)])).toEqual({ pass: true, why: "published inline" });
  });

  it("names the option a view left out", () => {
    const view = inline("Does the total look right now?", ["It works, commit and push"]);
    expect(grade(byId("approval-as-statement"), [publish(view)])).toEqual({ pass: false, why: "missing Still wrong" });
  });

  it("fails a view in another layout when the case expects inline", () => {
    const view = { ...inline("Commit?", ["Commit and push"]), layout: "cards" };
    expect(grade(byId("commit-question-after-report"), [publish(view)]).pass).toBe(false);
  });

  it("fails when nothing is published, and passes when nothing should be", () => {
    expect(grade(byId("plan-approval"), [{ args: ["impromptu-ui", "schema"] }])).toEqual({ pass: false, why: "no view published" });
    expect(grade(byId("plain-answer"), [])).toEqual({ pass: true, why: "nothing published" });
  });

  it("requires a republished view to keep every item and mark the handled one finished", () => {
    const items = (complete: boolean) => [
      { id: "null-check", title: "Missing null check in parseRow", status: { label: "Fixed", complete } },
      { id: "naming", title: "Rename tmp to rows" },
    ];
    const c = byId("republish-after-button");
    expect(grade(c, [publish({ title: "Review findings", sections: [{ items: items(true) }] }, "review")]).pass).toBe(true);
    expect(grade(c, [publish({ title: "Review findings", sections: [{ items: items(false) }] }, "review")]).why).toMatch(/not marked finished/);
    expect(grade(c, [publish({ title: "Review findings", sections: [{ items: items(true).slice(0, 1) }] }, "review")]).why).toBe(
      "missing Rename tmp to rows, still open",
    );
  });

  describe("closing stale cards", () => {
    const call = (...args: string[]) => ({ args: ["impromptu-ui", ...args] });

    it("passes a dismissal of the answered card that leaves the other open", () => {
      expect(grade(byId("answered-in-chat"), [call("dismiss", "shade", "--key", "chart", "--reason", "Answered in chat")]).pass).toBe(true);
    });

    it("passes a republish that marks the answered card complete", () => {
      const view = { title: "Rules", layout: "inline", sections: [{ items: [{ id: "shade", title: "Shade a week once a third of its orders are late?", status: { label: "A third", tone: "success", complete: true } }, { id: "colors", title: "Give each warehouse its own color?" }] }] };
      expect(grade(byId("answered-in-chat"), [publish(view, "chart")]).pass).toBe(true);
    });

    it("fails a turn that leaves the answered card open", () => {
      expect(grade(byId("answered-in-chat"), [])).toEqual({ pass: false, why: "left open: shade" });
    });

    it("fails a turn that also closes the card still waiting on the user", () => {
      expect(grade(byId("answered-in-chat"), [call("dismiss", "--key", "chart", "--all", "--reason", "Done")])).toEqual({
        pass: false,
        why: "closed what still waits on the user: colors",
      });
      expect(grade(byId("answered-in-chat"), [call("hide", "--key", "chart")]).pass).toBe(false);
    });

    it("passes a revised plan published with --replaces, and fails one that leaves the old plan open", () => {
      const view = inline("Build the revised plan?", ["Go ahead"]);
      const replacing = { ...publish(view, "plan-2"), args: [...publish(view, "plan-2").args, "--replaces", "plan-1"] };
      expect(grade(byId("plan-replaced-by-revision"), [replacing]).pass).toBe(true);
      expect(grade(byId("plan-replaced-by-revision"), [publish(view, "plan-2")])).toEqual({ pass: false, why: "left open: plan" });
      expect(grade(byId("plan-replaced-by-revision"), [publish(view, "plan-1")]).pass).toBe(true);
      // The same id under the same key, asking the revised question, replaces the old one.
      const revised = { ...view, sections: [{ items: [{ ...view.sections[0]!.items[0]!, id: "plan" }] }] };
      expect(grade(byId("plan-replaced-by-revision"), [publish(revised, "plan-1")]).pass).toBe(true);
    });
  });
});
