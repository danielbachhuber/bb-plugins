// The instructions `bb super-diff rules guide` prints for the agent writing a
// project's ruleset.
export const RULES_GUIDE = `# Write Super Diff rules for this project

Before anyone presses Generate, the Diff tab groups a thread's changed files by
rules: an ordered list of groups, each matching files by path. A project with
no ruleset of its own uses the defaults (Code, Tests, Stories and fixtures,
Docs, Config and CI). You are writing rules that fit this project, so every
diff in it opens in groups a reviewer recognizes. No agent reads the diff for
this grouping, so the rules have to work for diffs you have not seen.

## Steps

1. Run \`bb super-diff rules show\` to see the rules the project uses now. If it
   already has a ruleset, improve on it rather than starting over, unless the
   user asked for a fresh one.
2. Learn the layout: \`git ls-files\`, the root README and any AGENTS.md or
   CLAUDE.md, and the workspace or package manifests.
3. See what changes together: \`git log --name-only --format='--- %s' -n 150\`.
   Files that keep changing together for one reason are one group.
4. Write the ruleset (below) to a new file made with
   \`mktemp /tmp/super-diff-rules-XXXXXX\`.
5. Check it against every file and against recent changes:
   \`git ls-files > "$(mktemp /tmp/super-diff-paths-XXXXXX)"\`, then
   \`bb super-diff rules check <ruleset> <paths file>\`. Do the same with the
   paths from \`git log --name-only --format= -n 150 | sort -u\`. Adjust until
   each group catches what its title says, few files go to Other changes, and
   no group is empty for no reason.
6. Store it with \`bb super-diff rules set <ruleset>\`. It replaces the
   project's earlier ruleset.
7. Tell the user the groups in a short list, one line each. Do not change any
   code.

## Groups

- 4 to 10 groups. Order them as a reviewer should read them: the code a change
  is about first, then what follows from it (tests, stories, docs), then
  config.
- A file goes in the FIRST group with a matching pattern, so put narrow
  groups before broad ones (\`**/*.test.ts\` before \`src/**\`).
- Give exactly one group \`"rest": true\`, usually the main code group, so a
  file no pattern matches lands there instead of in Other changes. It can
  have patterns of its own too.
- Title: a few words, sentence case, naming what the files are for in this
  project ("Plugin servers and CLI commands"), not only a folder name.
- Explanation: one short sentence on what the group holds.
- Patterns are globs over repo-relative paths: \`*\` and \`?\` stay inside one
  folder, \`**\` crosses folders, \`{a,b}\` is either. A pattern with no slash
  matches the file name in any folder, as in a .gitignore. Prefer patterns
  that will still match next month's files (\`packages/*/src/**\`) over lists of
  today's files.
- In a monorepo, decide whether a reviewer thinks in packages or in kinds of
  file. When packages change one at a time, a group per area of packages
  helps; when most changes cross packages, group by kind.

## Generated files

Lockfiles, snapshots, binary files, and files too large to show always go in
Generated files. Add \`generated\` patterns for anything else nobody reviews by
hand, such as committed build output (\`**/dist/**\`) or generated clients.
These files also stay out of Super Diffs written by Generate.

## Ruleset

{
  "groups": [
    { "title": "...", "explanation": "...", "patterns": ["packages/*/src/**"], "rest": true },
    { "title": "...", "explanation": "...", "patterns": ["**/*.test.ts"] }
  ],
  "generated": ["**/dist/**"]
}
`;
