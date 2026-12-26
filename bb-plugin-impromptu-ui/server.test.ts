import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createFakePluginHost, makeThreadResponse } from "@get-bb/plugin-sdk/testing";
import plugin from "./server";

async function start({ status = "idle" }: { status?: string } = {}) {
  const thread = { status };
  const host = createFakePluginHost({
    pluginId: "impromptu-ui",
    sdk: { threads: { get: async () => makeThreadResponse({ id: "thr_a", status: thread.status } as never), send: async () => ({}) } } as never,
  });
  await plugin(host.bb);
  const cli = (...argv: string[]) => host.harness.behavior.runCli(argv, { threadId: "thr_a" } as never);
  const views = async () =>
    ((await host.harness.behavior.callRpc("thread_views", { threadId: "thr_a" })) as { views: Array<{ key: string; view: { layout: string } }> }).views;
  const rpc = (method: string, input: unknown) => host.harness.behavior.callRpc(method, input as never) as Promise<any>;
  const idle = () =>
    host.harness.behavior.emitThreadEvent("thread.idle", { thread: makeThreadResponse({ id: "thr_a" }), lastAssistantText: null } as never);
  const setStatus = (status: string) => (thread.status = status);
  return { cli, views, rpc, idle, setStatus };
}

function viewFile(view: object): string {
  const file = join(mkdtempSync(join(tmpdir(), "impromptu-ui-")), "view.json");
  writeFileSync(file, JSON.stringify(view));
  return file;
}

const answer = (label: string) => ({ type: "message", label, text: label });

describe("bb impromptu-ui publish", () => {
  it("publishes an inline view with a status and one button as cards, with a warning", async () => {
    const { cli, views } = await start();
    const file = viewFile({
      title: "Fix the check",
      layout: "inline",
      sections: [{ items: [{ id: "q", title: "Push the fix?", status: { label: "In progress" }, actions: [answer("Push")] }] }],
    });
    const result = await cli("publish", "--file", file, "--key", "fix");
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toMatch(/^Published "Fix the check"/);
    expect(result.stdout).toMatch(/Warning: Published as "cards", not "inline", because .*status needs the side panel/);
    expect(result.stdout).toMatch(/actions: a question in an "inline" view has 2 to 4 buttons/);
    expect((await views()).find((view) => view.key === "fix")?.view.layout).toBe("cards");
  });

  it("refuses an inline question with no buttons, naming hide with the view's key", async () => {
    const { cli, views } = await start();
    const file = viewFile({ title: "T", layout: "inline", sections: [{ items: [{ id: "q", title: "Go ahead?", actions: [] }] }] });
    const result = await cli("publish", "--file", file, "--key", "deploy");
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toMatch(/bb impromptu-ui hide --key deploy/);
    expect(await views()).toEqual([]);
  });

  it("publishes a valid inline view with no warning", async () => {
    const { cli, views } = await start();
    const file = viewFile({ title: "T", layout: "inline", sections: [{ items: [{ id: "q", title: "Go?", actions: [answer("Yes"), answer("No")] }] }] });
    const result = await cli("publish", "--file", file);
    expect(result).toMatchObject({ exitCode: 0 });
    expect(result.stdout).not.toMatch(/Warning/);
    expect((await views())[0]?.view.layout).toBe("inline");
  });
});

describe("publish says what is open", () => {
  const pick = (id: string, title: string) => ({ id, title, actions: [answer("Show me"), answer("Skip")] });
  const view = (...items: object[]) => viewFile({ title: "Design", sections: [{ items }] });
  const viewIdOf = (stdout: string) => Number(/view (\d+)/.exec(stdout)![1]);

  it("counts the open items", async () => {
    const { cli } = await start();
    const result = await cli("publish", "--file", view(pick("a", "A?"), pick("b", "B?")), "--key", "design");
    expect(result.stdout).toMatch(/^Published "Design" \(2 items, 2 open\) as view \d+\. It is above this thread's composer\./);
  });

  it("warns when a changed item the user already answered stays closed", async () => {
    const { cli, rpc } = await start();
    const first = await cli("publish", "--file", view(pick("a", "A?"), pick("b", "B?")), "--key", "design");
    const viewId = viewIdOf(first.stdout);
    await rpc("action_run", { viewId, itemId: "a", index: 0 });
    await rpc("item_dismiss", { viewId, itemId: "b", dismissed: true });
    const again = await cli("publish", "--file", view(pick("a", "A, round 2?"), pick("b", "B, round 2?")), "--key", "design");
    expect(again.stdout).toMatch(/^Published "Design" \(2 items, 0 open\) as view \d+\. Nothing is open above this thread's composer/);
    expect(again.stdout).toMatch(/Warning: a changed, but the user already answered it with "Show me", so it stays closed\. If this is a new question, give it a new id\./);
    expect(again.stdout).toMatch(/Warning: b changed, but the user dismissed it, so it stays closed/);
  });

  it("does not warn when the item is unchanged or marked complete", async () => {
    const { cli, rpc } = await start();
    const first = await cli("publish", "--file", view(pick("a", "A?"), pick("b", "B?")), "--key", "design");
    await rpc("action_run", { viewId: viewIdOf(first.stdout), itemId: "a", index: 0 });
    const done = { ...pick("a", "A, built"), status: { label: "Built", complete: true } };
    const again = await cli("publish", "--file", view(done, pick("b", "B?")), "--key", "design");
    expect(again.stdout).toMatch(/\(2 items, 1 open\)/);
    expect(again.stdout).not.toMatch(/stays closed/);
  });
});

describe("hidden views", () => {
  const question = (id: string, title: string) => ({ id, title, actions: [answer("Yes"), answer("No")] });

  it("state says a hidden view is not above the composer", async () => {
    const { cli } = await start();
    await cli("publish", "--file", viewFile({ title: "Next steps", layout: "inline", sections: [{ items: [question("pr2", "Start PR 2?")] }] }), "--key", "next");
    await cli("hide", "--key", "next");
    const result = await cli("state", "--key", "next");
    expect(result.stdout).toMatch(/^Next steps \(view \d+\)\nHidden: not above the composer/);
    expect(result.stdout).toMatch(/\[open\] pr2/);
  });

  it("publish names other hidden views that still have open items", async () => {
    const { cli } = await start();
    await cli("publish", "--file", viewFile({ title: "Next steps", layout: "inline", sections: [{ items: [question("pr2", "Start PR 2?")] }] }), "--key", "next");
    await cli("hide", "--key", "next");
    const result = await cli("publish", "--file", viewFile({ title: "Draft", layout: "inline", sections: [{ items: [question("d", "Apply?")] }] }), "--key", "draft");
    expect(result.stdout).toMatch(/Hidden, so not above the composer: "Next steps" \(next\) with 1 open item\./);
  });

  it("publish says nothing about a hidden view with nothing open", async () => {
    const { cli } = await start();
    await cli("publish", "--file", viewFile({ title: "Info", layout: "list", sections: [{ items: [{ id: "n", title: "A note" }] }] }), "--key", "info");
    await cli("hide", "--key", "info");
    const result = await cli("publish", "--file", viewFile({ title: "Draft", layout: "inline", sections: [{ items: [question("d", "Apply?")] }] }), "--key", "draft");
    expect(result.stdout).not.toMatch(/Hidden|Still above/);
  });
});

describe("replacing an earlier question", () => {
  const question = (id: string, title: string) => ({ id, title, actions: [answer("Yes"), answer("No")] });
  const publish = (cli: (...argv: string[]) => Promise<any>, key: string, title: string, ...extra: string[]) =>
    cli("publish", "--file", viewFile({ title: key, layout: "inline", sections: [{ items: [question("q", title)] }] }), "--key", key, ...extra);
  const shown = async (rpc: (method: string, input: unknown) => Promise<any>) =>
    ((await rpc("composer_views", { threadId: "thr_a" })).views as Array<{ key: string }>).map((view) => view.key);

  it("names each open card in the other views, with the command that dismisses it", async () => {
    const { cli } = await start();
    await publish(cli, "step", "Commit the fix?");
    const { stdout } = await publish(cli, "fix-1", "Push the branch?");
    expect(stdout).toMatch(/Still open above the composer in "step" \(step\):\n  q  "Commit the fix\?"\n  Settled\? bb impromptu-ui dismiss q --key step --reason "<why>"/);
    expect(stdout).toMatch(/Leave the ones still waiting on the user/);
  });

  it("counts the other views' open cards on the first line, for an agent that reads only that", async () => {
    const { cli } = await start();
    await publish(cli, "rules", "Shade late weeks?");
    await publish(cli, "round-4", "Pick a version?");
    const [first] = (await publish(cli, "name", "What should the page be called?")).stdout.split("\n");
    expect(first).toMatch(/^Published "name" .* 2 cards in other views are still open above the composer: dismiss the settled ones/);
    const [one] = (await publish(cli, "solo", "Ship it?", "--replaces", "name", "--replaces", "round-4")).stdout.split("\n");
    expect(one).toMatch(/1 card in another view is still open/);
  });

  it("leaves the first line alone when nothing else is open", async () => {
    const { cli } = await start();
    const [first] = (await publish(cli, "only", "Go?")).stdout.split("\n");
    expect(first).not.toMatch(/still open/);
  });

  it("dismisses an open card that the new view asks again under the same title", async () => {
    const { cli, rpc } = await start();
    await publish(cli, "round-4", "Pick a version?");
    const { stdout } = await publish(cli, "round-5", "pick a version");
    expect(stdout).toMatch(/Dismissed q in "round-4" \(round-4\): this view asks it again\./);
    expect(stdout).not.toMatch(/Still open/);
    const state = await cli("state", "--key", "round-4");
    expect(state.stdout).toMatch(/\[dismissed\] q  Pick a version\?  \(dismissed by you: Asked again in "round-5"\)/);
    // Its view has nothing open, so it leaves with the answered cards; the new one stays.
    const views = (await rpc("composer_views", { threadId: "thr_a" })).views as Array<{ key: string; items: Record<string, any> }>;
    expect(views.find((view) => view.key === "round-4")?.items.q.dismissal.reason).toBe('Asked again in "round-5"');
  });

  it("says nothing about a view whose items are answered, or the view being republished", async () => {
    const { cli, rpc } = await start();
    const { stdout: first } = await publish(cli, "step", "Go?");
    await rpc("item_dismiss", { viewId: Number(/view (\d+)/.exec(first)![1]), itemId: "q", dismissed: true });
    await publish(cli, "next", "Next?");
    const { stdout } = await publish(cli, "next", "Next, revised?");
    expect(stdout).not.toMatch(/Still open/);
  });

  it("hides the views --replaces names once the new view is published", async () => {
    const { cli, rpc, idle } = await start();
    await publish(cli, "step", "Commit?");
    await publish(cli, "other", "Push?");
    const { stdout } = await publish(cli, "fix-1", "Commit?", "--replaces", "step", "--replaces", "other");
    expect(stdout).toMatch(/Replaced "step" \(step\): it is no longer above the composer\. Its 1 open card is dismissed\./);
    expect(stdout).not.toMatch(/Still open|Hidden/);
    expect((await cli("state", "--key", "other")).stdout).toMatch(/\[dismissed\] q  Push\?  \(dismissed by you: Replaced by "fix-1"\)/);
    expect(await shown(rpc)).toEqual(["fix-1"]);
    // Hidden by the agent, so the end of the turn does not bring it back.
    await idle();
    expect(await shown(rpc)).toEqual(["fix-1"]);
  });

  it("refuses an unknown key, or the key being published, and publishes nothing", async () => {
    const { cli, rpc } = await start();
    await publish(cli, "step", "Commit?");
    const unknown = await publish(cli, "fix-1", "Commit?", "--replaces", "nope");
    expect(unknown.exitCode).toBe(1);
    expect(unknown.stderr).toMatch(/no view with that key/);
    const self = await publish(cli, "step", "Commit?", "--replaces", "step");
    expect(self.exitCode).toBe(1);
    expect(await shown(rpc)).toEqual(["step"]);
  });
});

describe("bb impromptu-ui dismiss", () => {
  const question = (id: string, title: string) => ({ id, title, actions: [answer("Yes"), answer("No")] });
  const publish = (cli: (...argv: string[]) => Promise<any>, key: string, ...items: object[]) =>
    cli("publish", "--file", viewFile({ title: key, layout: "inline", sections: [{ items }] }), "--key", key);

  it("dismisses cards by id with a reason the card and state show, and Restore reopens them", async () => {
    const { cli, rpc } = await start();
    const { stdout: published } = await publish(cli, "rules", question("shade", "Shade late weeks?"), question("color", "Color each warehouse?"));
    const result = await cli("dismiss", "shade", "--reason", "Answered in chat");
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toMatch(/Dismissed shade in "rules" \(rules\)\./);
    expect(result.stdout).toMatch(/shows "Answered in chat" and has Restore/);
    const state = await cli("state", "--key", "rules");
    expect(state.stdout).toMatch(/\[dismissed\] shade  Shade late weeks\?  \(dismissed by you: Answered in chat\)/);
    expect(state.stdout).toMatch(/\[open\] color/);
    // The user's Restore clears the agent's reason with the dismissal.
    const viewId = Number(/view (\d+)/.exec(published)![1]);
    const restored = await rpc("item_dismiss", { viewId, itemId: "shade", dismissed: false });
    expect(restored.items.shade.state).toBe("open");
    expect(restored.items.shade.dismissal).toBeUndefined();
  });

  it("dismisses every open card in a view with --all, leaving answered ones", async () => {
    const { cli, rpc } = await start();
    const { stdout: published } = await publish(cli, "round-4", question("a", "A?"), question("b", "B?"));
    await rpc("action_run", { viewId: Number(/view (\d+)/.exec(published)![1]), itemId: "a", index: 0 });
    const result = await cli("dismiss", "--key", "round-4", "--all", "--reason", "Replaced by round 5");
    expect(result.stdout).toMatch(/Dismissed b in "round-4"/);
    expect(result.stdout).not.toMatch(/ a in/);
    expect((await cli("dismiss", "--key", "round-4", "--all", "--reason", "Again")).stdout).toMatch(/has no open cards/);
  });

  it("needs a reason, and says which ids it could not find or would not close", async () => {
    const { cli, rpc } = await start();
    const { stdout: published } = await publish(cli, "one", question("q", "Go?"), question("done", "Ship?"));
    await rpc("action_run", { viewId: Number(/view (\d+)/.exec(published)![1]), itemId: "done", index: 0 });
    expect((await cli("dismiss", "q")).stderr).toMatch(/Give --reason/);
    const result = await cli("dismiss", "q", "done", "nope", "--reason", "Moot");
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toMatch(/Dismissed q/);
    expect(result.stdout).toMatch(/done in "one" \(one\): already answered with "Yes", so left as is\./);
    expect(result.stdout).toMatch(/nope: no card with that id/);
  });

  it("asks for --key when an id is in more than one view", async () => {
    const { cli } = await start();
    await publish(cli, "one", question("q", "Go?"));
    await publish(cli, "two", question("q", "Stop?"));
    const result = await cli("dismiss", "q", "--reason", "Moot");
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toMatch(/q is in 2 views \(.*\)\. Name one with --key\./);
    expect((await cli("dismiss", "q", "--key", "one", "--reason", "Moot")).stdout).toMatch(/Dismissed q in "one"/);
  });
});

describe("reopening an archived view", () => {
  const question = (id: string, title: string) => ({ id, title, actions: [answer("Yes"), answer("No")] });
  const publishQuestion = async (cli: (...argv: string[]) => Promise<any>, key: string) =>
    cli("publish", "--file", viewFile({ title: key, layout: "inline", sections: [{ items: [question("q", "Go?")] }] }), "--key", key);
  const shown = async (rpc: (method: string, input: unknown) => Promise<any>) =>
    ((await rpc("composer_views", { threadId: "thr_a" })).views as Array<{ key: string }>).map((view) => view.key);

  it("brings back a view the user archived mid-turn with an open question when the turn ends", async () => {
    const { cli, rpc, idle } = await start({ status: "active" });
    const { stdout } = await publishQuestion(cli, "next");
    const viewId = Number(/view (\d+)/.exec(stdout)![1]);
    await rpc("view_hide", { viewId, hidden: true, threadId: "thr_a" });
    expect(await shown(rpc)).toEqual([]);
    expect((await publishQuestion(cli, "other")).stdout).toMatch(/Archived by the user: "next" \(next\) with 1 open item\. It comes back above the composer when this turn ends\./);
    await idle();
    expect(await shown(rpc)).toEqual(["other", "next"]);
  });

  it("leaves a view the user archived while the thread was idle", async () => {
    const { cli, rpc, idle } = await start();
    const { stdout } = await publishQuestion(cli, "next");
    const viewId = Number(/view (\d+)/.exec(stdout)![1]);
    await rpc("view_hide", { viewId, hidden: true, threadId: "thr_a" });
    expect((await publishQuestion(cli, "other")).stdout).toMatch(/Archived by the user, so not above the composer: "next" \(next\) with 1 open item\./);
    await idle();
    await idle();
    expect(await shown(rpc)).toEqual(["other"]);
  });

  it("brings a view back only at the end of the turn it was archived in", async () => {
    const { cli, rpc, idle, setStatus } = await start({ status: "active" });
    const { stdout } = await publishQuestion(cli, "next");
    const viewId = Number(/view (\d+)/.exec(stdout)![1]);
    await rpc("view_hide", { viewId, hidden: true, threadId: "thr_a" });
    setStatus("idle");
    await idle();
    expect(await shown(rpc)).toEqual(["next"]);
    await rpc("view_hide", { viewId, hidden: true, threadId: "thr_a" });
    setStatus("active");
    await idle();
    expect(await shown(rpc)).toEqual([]);
  });

  it("leaves a view the agent hid, and one with nothing open", async () => {
    const { cli, rpc, idle } = await start();
    await publishQuestion(cli, "agent");
    await cli("hide", "--key", "agent");
    const { stdout } = await publishQuestion(cli, "answered");
    const viewId = Number(/view (\d+)/.exec(stdout)![1]);
    await rpc("item_dismiss", { viewId, itemId: "q", dismissed: true });
    await rpc("view_hide", { viewId, hidden: true, threadId: "thr_a" });
    await idle();
    expect(await shown(rpc)).toEqual([]);
  });
});
