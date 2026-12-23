// Super Diff's server: stores one Super Diff per thread and diff
// target, asks the thread's agent to write one, and gives that agent the
// `bb super-diff` command to read the diff and submit.
import { readFile } from "node:fs/promises";
import path from "node:path";
import { defineRpcContract, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { GUIDE } from "./guide";
import { RULES_GUIDE } from "./rules-guide";
import { DEFAULT_RULES, OTHER_TITLE, sortByRules, validateRules, type Ruleset } from "./rules";
import {
  GENERATED_TITLE,
  anchorLines,
  diffSince,
  type LineSide,
  isPlacedByRule,
  patchHash,
  targetKey,
  validateSubmission,
  type DiffFile,
  type DiffTarget,
  type StoredSuperDiff,
} from "./grouping";

const PATCH_BATCH = 50;
const MAX_OUTPUT = 900_000;
// How much of the diff `read` prints after the guide and file list. It goes
// into a thread whose context may already be large, so it stops well short of
// MAX_OUTPUT and leaves the rest to `patch`.
const READ_PATCH_BUDGET = 200_000;

// The id `super-diff` once belonged to v1, whose database still holds these
// five migrations. bb rejects a changed or reused index, so they stay first,
// unchanged, and the next ones drop v1's tables.
const MIGRATIONS = [
  `CREATE TABLE groupings (
    thread_id TEXT PRIMARY KEY,
    grouping_json TEXT NOT NULL,
    assignments_json TEXT NOT NULL,
    base_sha TEXT NOT NULL,
    head_sha TEXT NOT NULL,
    grouped_at TEXT NOT NULL
  )`,
  `CREATE TABLE snapshot_files (
    thread_id TEXT NOT NULL,
    path TEXT NOT NULL,
    hash TEXT,
    content TEXT,
    PRIMARY KEY (thread_id, path)
  )`,
  `CREATE TABLE viewed (
    thread_id TEXT NOT NULL,
    path TEXT NOT NULL,
    hash TEXT NOT NULL,
    PRIMARY KEY (thread_id, path)
  )`,
  `DROP TABLE viewed`,
  `CREATE TABLE viewed_items (
    thread_id TEXT NOT NULL,
    path TEXT NOT NULL,
    idx INTEGER NOT NULL,
    hash TEXT NOT NULL,
    PRIMARY KEY (thread_id, path, idx)
  )`,
  `DROP TABLE groupings`,
  `DROP TABLE snapshot_files`,
  `DROP TABLE viewed_items`,
  `CREATE TABLE super_diffs (
    thread_id TEXT NOT NULL,
    target_key TEXT NOT NULL,
    stored_json TEXT NOT NULL,
    PRIMARY KEY (thread_id, target_key)
  )`,
  `CREATE TABLE generate_requests (
    thread_id TEXT PRIMARY KEY,
    target_json TEXT NOT NULL,
    requested_at TEXT NOT NULL
  )`,
  // One row per Explain this click: the hidden fork writing the note, and the
  // thread, diff, and line it is for. Deleted when the note is stored.
  `CREATE TABLE explain_requests (
    fork_thread_id TEXT PRIMARY KEY,
    thread_id TEXT NOT NULL,
    target_key TEXT NOT NULL,
    target_json TEXT NOT NULL,
    path TEXT NOT NULL,
    line INTEGER NOT NULL,
    requested_at TEXT NOT NULL
  )`,
  // "old" when the line is a removed one, numbered on the old side.
  `ALTER TABLE explain_requests ADD COLUMN side TEXT NOT NULL DEFAULT 'new'`,
  // One ruleset per bb project, written by the super-diff-rules skill.
  // Deleted with `bb super-diff rules clear`, or once the project is gone.
  `CREATE TABLE project_rules (
    project_id TEXT PRIMARY KEY,
    rules_json TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
];

/** An Explain this request older than this is treated as lost: its card goes, and the line can be asked again. */
const EXPLAIN_TIMEOUT_MS = 10 * 60_000;

const targetSchema = z.union([
  z.object({ type: z.enum(["all", "branch_committed"]), mergeBaseBranch: z.string().min(1) }),
  z.object({ type: z.literal("uncommitted") }),
]);

export const rpcContract = defineRpcContract({
  superdiff_get: {
    input: z.object({ threadId: z.string().min(1), target: targetSchema }),
    output: z.object({
      stored: z.string().nullable(),
      requestedAt: z.string().nullable(),
      /** Explain this requests still being written, for this diff. */
      explaining: z.array(z.object({ path: z.string(), line: z.number(), side: z.enum(["new", "old"]), requestedAt: z.string() })),
    }),
  },
  /** Only when the stored Super Diff was accepted, and any Generate request for this diff, so the Diff tab can check often. */
  superdiff_version: {
    input: z.object({ threadId: z.string().min(1), target: targetSchema }),
    output: z.object({ acceptedAt: z.string().nullable(), requestedAt: z.string().nullable() }),
  },
  superdiff_explain: {
    input: z.object({
      threadId: z.string().min(1),
      target: targetSchema,
      path: z.string().min(1),
      line: z.number().int().positive(),
      /** "old" for a removed line, whose number is on the old side. */
      side: z.enum(["new", "old"]).default("new"),
      text: z.string(),
    }),
    output: z.object({ requestedAt: z.string() }),
  },
  superdiff_generate: {
    input: z.object({ threadId: z.string().min(1), target: targetSchema }),
    output: z.object({ requestedAt: z.string() }),
  },
  /** The rules that group this thread's diff before a Super Diff is stored: its project's, or the defaults. */
  superdiff_rules: {
    input: z.object({ threadId: z.string().min(1) }),
    output: z.object({ rules: z.string(), source: z.enum(["project", "default"]), updatedAt: z.string().nullable() }),
  },
});

const USAGE = [
  "Usage:",
  "  bb super-diff read                  The guide, every changed file, and their patches, in one go",
  "  bb super-diff guide                 How to write a Super Diff",
  "  bb super-diff files                 Every changed file, and which ones the plugin places itself",
  "  bb super-diff patch <path>...       The patches for those paths",
  "  bb super-diff submit <file | json>  Check a Super Diff and store it if it passes",
  "  bb super-diff explain <file | json> Store one annotation asked for with Explain this (in its fork only)",
  "  bb super-diff status [--json]       Whether a Super Diff is stored for this diff, and whether the diff",
  "                                      has moved since. Exits 0 when one is stored and current, 2 when",
  "                                      none is stored, 3 when it is out of date, and 1 on an error.",
  "",
  "Rules that group every diff in this thread's project before anyone presses Generate:",
  "  bb super-diff rules guide                  How to write a ruleset",
  "  bb super-diff rules show [--json]          The project's ruleset, or the defaults it uses without one",
  "  bb super-diff rules check <file> <paths>   How a ruleset sorts a list of paths, one per line",
  "  bb super-diff rules set <file | json>      Check a ruleset and store it for this project",
  "  bb super-diff rules clear                  Delete the project's ruleset and go back to the defaults",
  "",
  "Options for read, files, patch, submit, and status:",
  "  --target all|uncommitted|committed  The diff to read and store the Super Diff for. Without it,",
  "                                      the diff the Diff tab's Generate button last asked for, or",
  "                                      All changes when nobody has pressed it.",
  "",
  "Each command acts on the thread it runs in. The Diff tab shows a Super Diff when its picker",
  "is on the diff it was stored for, so pass the --target the user will review.",
].join("\n");

/** `bb super-diff status` exit codes, besides 0 for stored and current and 1 for an error. */
const STATUS_NONE = 2;
const STATUS_OUT_OF_DATE = 3;

/** The values `--target` takes, and the diff each one names. */
const TARGET_FLAGS = { all: "all", uncommitted: "uncommitted", committed: "branch_committed" } as const;

export default async function plugin(bb: BbPluginApi) {
  const db = bb.storage.database();
  bb.storage.migrate(db, MIGRATIONS);

  const selectStored = db.prepare<[string, string], { stored_json: string }>(
    "SELECT stored_json FROM super_diffs WHERE thread_id = ? AND target_key = ?",
  );
  const selectAcceptedAt = db.prepare<[string, string], { accepted_at: string | null }>(
    "SELECT json_extract(stored_json, '$.acceptedAt') AS accepted_at FROM super_diffs WHERE thread_id = ? AND target_key = ?",
  );
  const upsertStored = db.prepare(
    `INSERT INTO super_diffs (thread_id, target_key, stored_json) VALUES (?, ?, ?)
     ON CONFLICT (thread_id, target_key) DO UPDATE SET stored_json = excluded.stored_json`,
  );
  const selectRequest = db.prepare<[string], { target_json: string; requested_at: string }>(
    "SELECT target_json, requested_at FROM generate_requests WHERE thread_id = ?",
  );
  const upsertRequest = db.prepare(
    `INSERT INTO generate_requests (thread_id, target_json, requested_at) VALUES (?, ?, ?)
     ON CONFLICT (thread_id) DO UPDATE SET target_json = excluded.target_json, requested_at = excluded.requested_at`,
  );

  type ExplainRow = { fork_thread_id: string; thread_id: string; target_key: string; target_json: string; path: string; line: number; side: LineSide; requested_at: string };
  const selectExplainByFork = db.prepare<[string], ExplainRow>("SELECT * FROM explain_requests WHERE fork_thread_id = ?");
  const selectExplains = db.prepare<[string, string], ExplainRow>(
    "SELECT * FROM explain_requests WHERE thread_id = ? AND target_key = ? ORDER BY requested_at",
  );
  const insertExplain = db.prepare(
    `INSERT INTO explain_requests (fork_thread_id, thread_id, target_key, target_json, path, line, side, requested_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const deleteExplain = db.prepare("DELETE FROM explain_requests WHERE fork_thread_id = ?");
  const deleteStaleExplains = db.prepare("DELETE FROM explain_requests WHERE requested_at < ?");

  const selectRules = db.prepare<[string], { rules_json: string; updated_at: string }>(
    "SELECT rules_json, updated_at FROM project_rules WHERE project_id = ?",
  );
  const upsertRules = db.prepare(
    `INSERT INTO project_rules (project_id, rules_json, updated_at) VALUES (?, ?, ?)
     ON CONFLICT (project_id) DO UPDATE SET rules_json = excluded.rules_json, updated_at = excluded.updated_at`,
  );
  const deleteRules = db.prepare("DELETE FROM project_rules WHERE project_id = ?");
  const selectRuleProjects = db.prepare<[], { project_id: string }>("SELECT project_id FROM project_rules");

  async function projectOf(threadId: string): Promise<string | null> {
    const thread = await bb.sdk.threads.get({ threadId });
    return thread.projectId ?? null;
  }

  /** A project's ruleset, or the defaults when it has none. */
  function rulesFor(projectId: string | null): { rules: Ruleset; source: "project" | "default"; updatedAt: string | null } {
    const row = projectId === null ? undefined : selectRules.get(projectId);
    if (row === undefined) return { rules: DEFAULT_RULES, source: "default", updatedAt: null };
    return { rules: JSON.parse(row.rules_json) as Ruleset, source: "project", updatedAt: row.updated_at };
  }

  /** The project's own `generated` patterns, which join the built-in Generated files rules. */
  async function projectRulesOf(threadId: string): Promise<Ruleset | null> {
    const found = rulesFor(await projectOf(threadId));
    return found.source === "project" ? found.rules : null;
  }

  /**
   * Deletes the rulesets of projects bb no longer has. Runs only when there
   * are rulesets, with one projects.list call, and deletes nothing when that
   * call fails or returns something other than a list.
   */
  async function forgetDeletedProjects(): Promise<void> {
    const ids = selectRuleProjects.all().map((row) => row.project_id);
    if (ids.length === 0) return;
    const projects = await bb.sdk.projects.list({ includePersonal: true }).catch(() => null);
    if (!Array.isArray(projects) || projects.length === 0) return;
    const live = new Set(projects.map((project) => project.id));
    for (const id of ids) if (!live.has(id)) deleteRules.run(id);
  }
  void forgetDeletedProjects();

  /** The thread's environment and the base its diff compares against, or why there is none. */
  async function environmentOf(threadId: string): Promise<{ environmentId: string; mergeBaseBranch: string } | string> {
    const thread = await bb.sdk.threads.get({ threadId });
    if (!thread.environmentId) return "This thread has no environment to diff.";
    const env = await bb.sdk.environments.get({ environmentId: thread.environmentId });
    const mergeBaseBranch = env.mergeBaseBranch ?? env.baseBranch ?? env.defaultBranch;
    if (!mergeBaseBranch) return "This environment has no base branch to compare against.";
    return { environmentId: thread.environmentId, mergeBaseBranch };
  }

  /**
   * The target `--target` names, or else the one the thread's last Generate
   * asked for, or else All changes. An explicit target leaves the Generate
   * request alone: if it is still waiting, the agent answers it in a later
   * turn, and that answer needs the request's target.
   */
  async function targetFor(
    threadId: string,
    flag: keyof typeof TARGET_FLAGS | undefined,
  ): Promise<{ environmentId: string; target: DiffTarget } | string> {
    const env = await environmentOf(threadId);
    if (typeof env === "string") return env;
    if (flag !== undefined) {
      const type = TARGET_FLAGS[flag];
      const target: DiffTarget = type === "uncommitted" ? { type } : { type, mergeBaseBranch: env.mergeBaseBranch };
      return { environmentId: env.environmentId, target };
    }
    const request = selectRequest.get(threadId);
    const target = request ? (JSON.parse(request.target_json) as DiffTarget) : { type: "all" as const, mergeBaseBranch: env.mergeBaseBranch };
    return { environmentId: env.environmentId, target };
  }

  async function listFiles(environmentId: string, target: DiffTarget): Promise<DiffFile[] | string> {
    const query = target.type === "uncommitted" ? { target: "uncommitted" as const } : { target: target.type, mergeBaseBranch: target.mergeBaseBranch };
    const result = await bb.sdk.environments.diffFiles({ environmentId, ...query });
    if (result.outcome !== "available") return "bb could not list this diff's files.";
    if (result.truncated) return "bb's file list for this diff was cut short, so Super Diff cannot check it.";
    return result.files as DiffFile[];
  }

  async function loadPatches(environmentId: string, target: DiffTarget, paths: string[]): Promise<Map<string, string>> {
    const patches = new Map<string, string>();
    for (let start = 0; start < paths.length; start += PATCH_BATCH) {
      const result = await bb.sdk.environments.diffPatch({ environmentId, target, paths: paths.slice(start, start + PATCH_BATCH) });
      for (const entry of (result as { patches?: Array<{ path: string; patch?: string }> }).patches ?? []) {
        if (typeof entry.patch === "string") patches.set(entry.path, entry.patch);
      }
    }
    return patches;
  }

  function describe(target: DiffTarget): string {
    if (target.type === "uncommitted") return "Uncommitted changes";
    return `${target.type === "all" ? "All changes" : "Committed changes"} against ${target.mergeBaseBranch}`;
  }

  /**
   * `bb super-diff status`: whether this diff has a Super Diff, and how the
   * diff moved since it was accepted, the way the Diff tab's row works it out.
   * With none stored it makes no diff requests. Otherwise one for the file
   * list, and one per 50 files the Super Diff fingerprinted, for patches.
   */
  async function status(threadId: string, environmentId: string, target: DiffTarget, json: boolean) {
    const row = selectStored.get(threadId, targetKey(target));
    const diff = describe(target);
    if (row === undefined) {
      return json
        ? { exitCode: STATUS_NONE, stdout: JSON.stringify({ stored: false, target, diff }) }
        : { exitCode: STATUS_NONE, stdout: `No Super Diff is stored for ${diff}.` };
    }
    const stored = JSON.parse(row.stored_json) as StoredSuperDiff;
    const files = await listFiles(environmentId, target);
    if (typeof files === "string") return { exitCode: 1, stderr: files };
    const paths = files.map((file) => file.path);
    const onDiff = new Set(paths);
    const patches = await loadPatches(environmentId, target, Object.keys(stored.hashes ?? {}).filter((path) => onDiff.has(path)));
    const since = diffSince(stored, paths, patches);
    const current = since.added.length === 0 && since.removed.length === 0 && since.changed.length === 0;
    const exitCode = current ? 0 : STATUS_OUT_OF_DATE;
    const summary = {
      stored: true,
      target,
      diff,
      acceptedAt: stored.acceptedAt,
      concerns: stored.submission.concerns.length,
      annotations: stored.submission.annotations.length,
      current,
      ...since,
    };
    if (json) return { exitCode, stdout: JSON.stringify(summary) };
    const plural = (n: number, word: string) => `${n} ${n === 1 ? word : `${word}s`}`;
    const lines = [
      `A Super Diff is stored for ${diff}, accepted ${stored.acceptedAt}: ${plural(summary.concerns, "concern")}, ${plural(summary.annotations, "annotation")}.`,
      current ? "It is up to date with the diff." : "The diff has changed since:",
      ...since.added.map((path) => `  added: ${path}`),
      ...since.removed.map((path) => `  removed: ${path}`),
      ...since.changed.map((path) => `  changed: ${path}`),
    ];
    if (!since.patchesChecked) lines.push("It was stored before Super Diff fingerprinted patches, so edits to files already in it are not detected.");
    return { exitCode, stdout: lines.join("\n") };
  }

  bb.rpc.register(rpcContract, {
    superdiff_get: async ({ threadId, target }) => {
      const row = selectStored.get(threadId, targetKey(target));
      // A request counts only for the diff it asked about: after the thread's
      // base branch changes, an older request is not one this diff waits on.
      const request = selectRequest.get(threadId);
      const forThis = request !== undefined && targetKey(JSON.parse(request.target_json) as DiffTarget) === targetKey(target);
      deleteStaleExplains.run(new Date(Date.now() - EXPLAIN_TIMEOUT_MS).toISOString());
      const explaining = selectExplains
        .all(threadId, targetKey(target))
        .map((entry) => ({ path: entry.path, line: entry.line, side: entry.side, requestedAt: entry.requested_at }));
      return { stored: row?.stored_json ?? null, requestedAt: forThis ? request.requested_at : null, explaining };
    },
    superdiff_version: async ({ threadId, target }) => {
      const request = selectRequest.get(threadId);
      const forThis = request !== undefined && targetKey(JSON.parse(request.target_json) as DiffTarget) === targetKey(target);
      return {
        acceptedAt: selectAcceptedAt.get(threadId, targetKey(target))?.accepted_at ?? null,
        requestedAt: forThis ? request.requested_at : null,
      };
    },
    superdiff_explain: async ({ threadId, target, path: filePath, line, side, text }) => {
      if (selectStored.get(threadId, targetKey(target)) === undefined) throw new Error("Generate a Super Diff for this diff first.");
      const requestedAt = new Date().toISOString();
      const which = side === "old" ? `removed line ${line}` : `line ${line}`;
      // A hidden fork has the thread's whole conversation, so it knows why
      // the code changed, and it runs beside the thread's agent rather than
      // queueing behind it. bb's side chat forks the same way.
      const fork = await bb.sdk.threads.fork({
        sourceThreadId: threadId,
        visibility: "hidden",
        title: `Explain ${filePath.split("/").pop()}:${line}${side === "old" ? " (removed)" : ""}`,
        input: [
          {
            type: "text",
            text: [
              `The reviewer is reading this thread's Super Diff and pressed Explain this on ${which} of ${filePath}:`,
              "",
              "```",
              text,
              "```",
              "",
              `Write one annotation explaining that line: run \`bb super-diff guide\` and follow its rules for annotations, read the patch with \`bb super-diff patch ${filePath}\` and whatever code you need, then store it with \`bb super-diff explain\`, passing JSON like {"title": "...", "body": "...", "anchor": "..."}. The anchor is text from ${which} (or the line you explain, if it is a better place) that appears once in the file's patch${side === "old" ? "; text that is also on an added or unchanged line puts the note there instead" : ""}. Explain why ${side === "old" ? "it was removed" : "the code is the way it is"}, from what you know of this thread's work, not only what it does. Then stop; do not change any files.`,
            ].join("\n"),
            mentions: [],
          },
        ],
      });
      insertExplain.run(fork.id, threadId, targetKey(target), JSON.stringify(target), filePath, line, side, requestedAt);
      return { requestedAt };
    },
    superdiff_rules: async ({ threadId }) => {
      const { rules, source, updatedAt } = rulesFor(await projectOf(threadId));
      return { rules: JSON.stringify(rules), source, updatedAt };
    },
    superdiff_generate: async ({ threadId, target }) => {
      const requestedAt = new Date().toISOString();
      upsertRequest.run(threadId, JSON.stringify(target), requestedAt);
      await bb.sdk.threads.send({
        threadId,
        input: [
          {
            type: "text",
            text: `Write a new Super Diff for this thread's diff (${describe(target)}), from scratch: run \`bb super-diff read\` and follow the guide it prints, then submit with \`bb super-diff submit\`. Do not reuse or resubmit an earlier Super Diff, even if the diff has not changed; read the patches again and write a fresh grouping and fresh annotations.`,
            mentions: [],
          },
        ],
        mode: "queue-if-active",
      });
      return { requestedAt };
    },
  });

  /** A file path, or JSON given inline, parsed. */
  async function readJson(source: string, cwd: string | undefined): Promise<unknown> {
    return JSON.parse(source.startsWith("{") ? source : await readFile(path.resolve(cwd ?? process.cwd(), source), "utf8"));
  }

  /** How a ruleset sorts a list of paths, the way the Diff tab would, with a few examples from each group. */
  function describeSort(rules: Ruleset, paths: string[]): string {
    const asFile = (filePath: string): DiffFile => ({ path: filePath, previousPath: null, changeKind: "modified", additions: 0, deletions: 0, binary: false, loadMode: "auto" });
    const generated = paths.filter((filePath) => isPlacedByRule(asFile(filePath), rules));
    const generatedSet = new Set(generated);
    const groups = sortByRules(rules, paths.filter((filePath) => !generatedSet.has(filePath)));
    const lines = [`${paths.length} paths.`, ""];
    for (const group of groups) {
      const shown = group.title === OTHER_TITLE ? 30 : 5;
      lines.push(`${group.title}: ${group.paths.length}`);
      lines.push(...group.paths.slice(0, shown).map((filePath) => `  ${filePath}`));
      if (group.paths.length > shown) lines.push(`  ... and ${group.paths.length - shown} more`);
    }
    if (generated.length > 0) {
      lines.push(`${GENERATED_TITLE}: ${generated.length}`, ...generated.slice(0, 5).map((filePath) => `  ${filePath}`));
      if (generated.length > 5) lines.push(`  ... and ${generated.length - 5} more`);
    }
    const empty = rules.groups.filter((group) => !groups.some((shown) => shown.title === group.title)).map((group) => group.title);
    if (empty.length > 0) lines.push("", `No paths: ${empty.join(", ")}`);
    return lines.join("\n");
  }

  /** `bb super-diff rules ...`: the ruleset of the thread's project. Needs no environment or diff. */
  async function rulesCommand(threadId: string, args: string[], json: boolean, cwd: string | undefined) {
    const [sub, ...rest] = args;
    if (sub === "guide") return { exitCode: 0, stdout: RULES_GUIDE };
    const projectId = await projectOf(threadId);
    if (projectId === null) return { exitCode: 1, stderr: "This thread belongs to no project, so it has no rules to show or store." };

    if (sub === "show" || sub === undefined) {
      const { rules, source, updatedAt } = rulesFor(projectId);
      if (json) return { exitCode: 0, stdout: JSON.stringify({ source, updatedAt, rules }) };
      const heading =
        source === "project"
          ? `This project's ruleset, stored ${updatedAt}:`
          : "This project has no ruleset, so its diffs are grouped by the defaults:";
      return { exitCode: 0, stdout: `${heading}\n\n${JSON.stringify(rules, null, 2)}` };
    }

    if (sub === "check" || sub === "set") {
      const [source, pathsFile] = sub === "check" ? rest : [rest.join(" ").trim(), undefined];
      if (!source) return { exitCode: 1, stderr: `Pass the ruleset as a file path${sub === "set" ? " or as JSON" : ""}.` };
      if (sub === "check" && !pathsFile) return { exitCode: 1, stderr: "Pass a file listing the paths to sort, one per line, such as the output of git ls-files." };
      let raw: unknown;
      try {
        raw = await readJson(source, cwd);
      } catch (cause) {
        return { exitCode: 1, stderr: `Could not read the ruleset: ${(cause as Error).message}` };
      }
      const result = validateRules(raw);
      if (!result.ok) return { exitCode: 1, stderr: `${sub === "set" ? "Not stored. " : ""}Fix these and run it again:\n- ${result.problems.join("\n- ")}` };
      if (sub === "check") {
        let paths: string[];
        try {
          paths = (await readFile(path.resolve(cwd ?? process.cwd(), pathsFile!), "utf8")).split("\n").map((line) => line.trim()).filter((line) => line !== "");
        } catch (cause) {
          return { exitCode: 1, stderr: `Could not read the paths: ${(cause as Error).message}` };
        }
        return { exitCode: 0, stdout: describeSort(result.rules, paths) };
      }
      upsertRules.run(projectId, JSON.stringify(result.rules), new Date().toISOString());
      void forgetDeletedProjects();
      return {
        exitCode: 0,
        stdout: `Stored ${result.rules.groups.length} groups for this project. The Diff tab groups its diffs by them until a Super Diff is generated.`,
      };
    }

    if (sub === "clear") {
      const removed = deleteRules.run(projectId).changes > 0;
      return { exitCode: 0, stdout: removed ? "Deleted this project's ruleset. Its diffs are grouped by the defaults now." : "This project had no ruleset; it already uses the defaults." };
    }

    return { exitCode: 1, stderr: `Unknown rules command "${sub}".\n\n${USAGE}` };
  }

  bb.cli.register({
    name: "super-diff",
    summary: "Group this thread's diff by concern, with notes on tricky code, for the Diff tab",
    commands: [
      { name: "read", summary: "Print the guide, the changed files, and their patches", usage: "bb super-diff read [--target all|uncommitted|committed]" },
      { name: "guide", summary: "How to write a Super Diff", usage: "bb super-diff guide" },
      { name: "files", summary: "List every changed file", usage: "bb super-diff files [--target all|uncommitted|committed]" },
      { name: "patch", summary: "Print patches for the given paths", usage: "bb super-diff patch <path>... [--target all|uncommitted|committed]" },
      { name: "submit", summary: "Check a Super Diff and store it", usage: "bb super-diff submit <file | json> [--target all|uncommitted|committed]" },
      { name: "explain", summary: "Store one annotation asked for with Explain this", usage: "bb super-diff explain <file | json>" },
      { name: "status", summary: "Whether a Super Diff is stored for this diff, and whether it is out of date", usage: "bb super-diff status [--target all|uncommitted|committed] [--json]" },
      { name: "rules", summary: "Show, check, store, or clear the rules that group this project's diffs", usage: "bb super-diff rules guide|show|check|set|clear" },
    ],

    async run(argv, ctx) {
      const threadFlag = argv.indexOf("--thread");
      const ownThreadId = threadFlag === -1 ? ctx.threadId : argv[threadFlag + 1];
      // In an Explain this fork, every command acts on the thread and diff the
      // reviewer was reading.
      const explain = ownThreadId ? selectExplainByFork.get(ownThreadId) : undefined;
      const threadId = explain?.thread_id ?? ownThreadId;
      const targetFlag = argv.indexOf("--target");
      const targetValue = targetFlag === -1 ? undefined : argv[targetFlag + 1];
      const positional = argv.filter((arg, i) => !arg.startsWith("--") && argv[i - 1] !== "--thread" && argv[i - 1] !== "--target");
      const [command, ...args] = positional;

      if (command === undefined || command === "help") return { exitCode: 0, stdout: USAGE };
      if (command === "guide") return { exitCode: 0, stdout: GUIDE };
      if (!threadId) return { exitCode: 1, stderr: "Run this from a bb thread, or pass --thread <id>." };
      if (command === "rules") return rulesCommand(threadId, args, argv.includes("--json"), ctx.cwd);
      if (targetFlag !== -1 && !Object.hasOwn(TARGET_FLAGS, targetValue ?? "")) {
        return { exitCode: 1, stderr: "--target takes all, uncommitted, or committed." };
      }

      const resolved = await targetFor(threadId, targetValue as keyof typeof TARGET_FLAGS | undefined);
      if (typeof resolved === "string") return { exitCode: 1, stderr: resolved };
      const environmentId = resolved.environmentId;
      const target = explain ? (JSON.parse(explain.target_json) as DiffTarget) : resolved.target;

      if (command === "status") return status(threadId, environmentId, target, argv.includes("--json"));

      const files = await listFiles(environmentId, target);
      if (typeof files === "string") return { exitCode: 1, stderr: files };
      const projectRules = await projectRulesOf(threadId);
      const placed = (file: DiffFile) => isPlacedByRule(file, projectRules);

      const fileList = (): string =>
        [
          `${describe(target)}, ${files.length} files`,
          "",
          ...files.map(
            (file) =>
              `${file.path}${file.previousPath && file.previousPath !== file.path ? ` (renamed from ${file.previousPath})` : ""} (${file.changeKind}, +${file.additions} -${file.deletions})${placed(file) ? " [placed by rule]" : ""}`,
          ),
        ].join("\n");

      /** Each path's patch under a heading, stopping before the output passes budget. */
      const patchBlocks = async (paths: string[], budget: number): Promise<{ out: string; remaining: string[] }> => {
        const patches = await loadPatches(environmentId, target, paths);
        let out = "";
        const remaining: string[] = [];
        for (const filePath of paths) {
          const block = `### ${filePath}\n${patches.get(filePath) ?? "(no patch)"}\n`;
          if (remaining.length > 0 || out.length + block.length > budget) remaining.push(filePath);
          else out += block;
        }
        return { out, remaining };
      };

      if (command === "files") return { exitCode: 0, stdout: fileList() };

      if (command === "read") {
        const { out, remaining } = await patchBlocks(
          files.filter((file) => !placed(file)).map((file) => file.path),
          READ_PATCH_BUDGET,
        );
        const rest =
          remaining.length > 0
            ? `\nStopped to keep this output small. Read the rest with: bb super-diff patch ${remaining.join(" ")}${targetValue ? ` --target ${targetValue}` : ""}\n`
            : "\nThat is every patch. Write the submission now.\n";
        const hint =
          projectRules === null
            ? []
            : [
                "# This project's groups",
                "",
                "Before Generate, the Diff tab groups this project's diffs by these rules. Use their names where they fit this diff; the grouping is still yours to decide.",
                "",
                ...projectRules.groups.map((group) => `- ${group.title}: ${group.explanation}`),
                "",
              ];
        return { exitCode: 0, stdout: [GUIDE, ...hint, "# Files", "", fileList(), "", "# Patches", "", out + rest].join("\n") };
      }

      if (command === "patch") {
        const known = new Set(files.map((file) => file.path));
        const unknown = args.filter((arg) => !known.has(arg));
        if (unknown.length > 0) return { exitCode: 1, stderr: `Not in this diff: ${unknown.join(", ")}` };
        const { out, remaining } = await patchBlocks(args, MAX_OUTPUT);
        return { exitCode: 0, stdout: remaining.length > 0 ? `${out}\nStopped to stay under the output limit. Run again for: ${remaining.join(" ")}` : out };
      }

      if (command === "submit") {
        const source = args.join(" ").trim();
        if (!source) return { exitCode: 1, stderr: "Pass the Super Diff as a file path or as JSON." };
        let raw: unknown;
        try {
          raw = JSON.parse(source.startsWith("{") ? source : await readFile(path.resolve(ctx.cwd ?? process.cwd(), source), "utf8"));
        } catch (cause) {
          return { exitCode: 1, stderr: `Could not read the Super Diff: ${(cause as Error).message}` };
        }
        const patches = await loadPatches(environmentId, target, files.filter((file) => !placed(file)).map((file) => file.path));
        const result = validateSubmission(raw, files, patches, projectRules);
        if (!result.ok) return { exitCode: 1, stderr: `Not stored. Fix these and submit again:\n- ${result.problems.join("\n- ")}` };
        const stored: StoredSuperDiff = {
          target,
          submission: result.submission,
          paths: files.map((file) => file.path),
          hashes: Object.fromEntries([...patches].map(([file, patch]) => [file, patchHash(patch)])),
          acceptedAt: new Date().toISOString(),
        };
        upsertStored.run(threadId, targetKey(target), JSON.stringify(stored));
        const ruleCount = files.filter(placed).length;
        return {
          exitCode: 0,
          stdout: `Stored: ${result.submission.concerns.length} concerns, ${result.submission.annotations.length} annotations, ${ruleCount} files placed by rule. The Diff tab shows it now.`,
        };
      }

      if (command === "explain") {
        if (explain === undefined) return { exitCode: 1, stderr: "bb super-diff explain only works in a thread started by Explain this." };
        const source = args.join(" ").trim();
        let raw: unknown;
        try {
          raw = JSON.parse(source.startsWith("{") ? source : await readFile(path.resolve(ctx.cwd ?? process.cwd(), source), "utf8"));
        } catch (cause) {
          return { exitCode: 1, stderr: `Could not read the annotation: ${(cause as Error).message}` };
        }
        const note = raw as { title?: unknown; body?: unknown; anchor?: unknown } | null;
        const problems: string[] = [];
        if (typeof note?.title !== "string" || note.title.trim() === "") problems.push("Give it a title.");
        if (typeof note?.body !== "string" || note.body.trim() === "") problems.push("Give it a body.");
        if (typeof note?.anchor !== "string" || note.anchor.trim() === "") problems.push("Give it an anchor.");
        const patch = (await loadPatches(environmentId, target, [explain.path])).get(explain.path) ?? "";
        if (typeof note?.anchor === "string" && note.anchor.trim() !== "") {
          const { lines } = anchorLines(patch, note.anchor);
          if (lines.length === 0) problems.push(`The anchor is on no line of ${explain.path}'s patch.`);
          if (lines.length > 1) problems.push(`The anchor appears on ${lines.length} lines (${lines.join(", ")}); add more of the line so it appears once.`);
        }
        const row = selectStored.get(threadId, explain.target_key);
        if (row === undefined) problems.push("This diff no longer has a Super Diff to add the note to.");
        if (problems.length > 0) return { exitCode: 1, stderr: `Not stored. Fix these and run it again:\n- ${problems.join("\n- ")}` };
        const stored = JSON.parse(row!.stored_json) as StoredSuperDiff;
        stored.submission.annotations.push({
          path: explain.path,
          anchor: note!.anchor as string,
          title: (note!.title as string).trim(),
          body: (note!.body as string).trim(),
          asked: true,
        });
        upsertStored.run(threadId, explain.target_key, JSON.stringify(stored));
        deleteExplain.run(ownThreadId!);
        // The fork is hidden already; archiving it once its turn has had time
        // to end keeps it out of searches and thread counts too.
        const forkId = ownThreadId!;
        setTimeout(() => void bb.sdk.threads.archive({ threadId: forkId }).catch(() => {}), 120_000);
        return { exitCode: 0, stdout: "Stored. The note shows under its line in the Super Diff now. You are done; stop here." };
      }

      return { exitCode: 1, stderr: `Unknown command "${command}".\n\n${USAGE}` };
    },
  });
}
