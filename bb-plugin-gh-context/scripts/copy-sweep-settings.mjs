#!/usr/bin/env node
// Copies a retired plugin's settings onto gh-context's prefixed keys,
// once, on a machine that had changed them. Only values that differ from the
// old plugin's defaults are copied, so gh-context's own defaults stay in
// charge of everything nobody chose.
//
//   node scripts/copy-sweep-settings.mjs <plugin id> [--dry-run]
import { execFileSync } from "node:child_process";

const MAPS = {
  "review-sweep": {
    syncIntervalMinutes: "reviewsSyncIntervalMinutes",
    // gh-context has one gh path for everything it does.
    ghPath: "ghPath",
    filterToProjects: "reviewsFilterToProjects",
    extraRepositories: "reviewsExtraRepositories",
    staleAfterDays: "reviewsStaleAfterDays",
    model: "reviewsModel",
    permissionMode: "reviewsPermissionMode",
    providerId: "reviewsProviderId",
  },
  "pr-sweep": {
    syncIntervalMinutes: "pullRequestsSyncIntervalMinutes",
    staleAfterDays: "pullRequestsStaleAfterDays",
    ghPath: "ghPath",
    filterToProjects: "pullRequestsFilterToProjects",
    extraRepositories: "pullRequestsExtraRepositories",
    reviewerOptionalRepositories: "pullRequestsReviewerOptionalRepositories",
    modelByAction: "pullRequestsModelByAction",
    permissionMode: "pullRequestsPermissionMode",
    providerId: "pullRequestsProviderId",
    adoptHandStartedThreads: "pullRequestsAdoptHandStartedThreads",
  },
  "issue-sweep": {
    syncIntervalMinutes: "issuesSyncIntervalMinutes",
    projectBoard: "issuesProjectBoard",
    boardStages: "issuesBoardStages",
    staleAfterDays: "issuesStaleAfterDays",
    ghPath: "ghPath",
    filterToProjects: "issuesFilterToProjects",
    extraRepositories: "issuesExtraRepositories",
    model: "issuesModel",
    permissionMode: "issuesPermissionMode",
    providerId: "issuesProviderId",
    countedStatuses: "issuesCountedStatuses",
    statusOnStart: "issuesStatusOnStart",
    statusOnPullRequest: "issuesStatusOnPullRequest",
    adoptHandStartedThreads: "issuesAdoptHandStartedThreads",
  },
  "milestone-sweep": {
    syncIntervalMinutes: "milestonesSyncIntervalMinutes",
    periodWeeks: "milestonesPeriodWeeks",
    extraRepositories: "milestonesExtraRepositories",
    ghPath: "ghPath",
  },
  "contributor-dashboard": {
    repository: "dashboardRepository",
    ghPath: "ghPath",
  },
};

const [pluginId, ...flags] = process.argv.slice(2);
const dryRun = flags.includes("--dry-run");
const map = MAPS[pluginId];
if (!map) {
  console.error(`usage: copy-sweep-settings.mjs <${Object.keys(MAPS).join("|")}> [--dry-run]`);
  process.exit(1);
}

// bb reports a plugin's settings only while it runs, so a retired plugin that
// was disabled has to be enabled for the copy, then disabled again.
let config;
try {
  config = JSON.parse(execFileSync("bb", ["plugin", "config", pluginId, "--json"], { encoding: "utf8" }));
} catch {
  console.error(
    `Could not read ${pluginId}'s settings. bb reports them only while the plugin runs: ` +
      `bb plugin enable ${pluginId}, run this again, then bb plugin disable ${pluginId}.`,
  );
  process.exit(1);
}
let copied = 0;
for (const [from, to] of Object.entries(map)) {
  const value = config.values?.[from];
  if (value === undefined || value === config.schema?.[from]?.default) continue;
  console.log(`${pluginId}.${from} -> gh-context.${to}`);
  if (!dryRun) execFileSync("bb", ["plugin", "config", "gh-context", "set", to, String(value)]);
  copied += 1;
}
console.log(copied === 0 ? "Nothing to copy: every setting is at its default." : `${dryRun ? "Would copy" : "Copied"} ${copied}.`);
