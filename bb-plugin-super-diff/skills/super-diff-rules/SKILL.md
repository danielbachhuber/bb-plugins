---
name: super-diff-rules
description: Write or refresh the rules Super Diff uses to group every diff in this bb project before anyone presses Generate, using `bb super-diff rules`. Use when the user asks to set up, write, refine, or update Super Diff's default grouping, sort order, or rules for a project, or says the Diff tab's grouping before Generate doesn't fit the project.
---

# Write Super Diff rules for a project

Run `bb super-diff rules guide` and follow it exactly. It explains the
ruleset's format, how to check a draft against the project's files and recent
commits with `bb super-diff rules check`, and how to store it with
`bb super-diff rules set`.

The rules belong to the bb project of the thread you run in, and every thread
in that project uses them. Run this from any thread in the project; it doesn't
need a diff. Running it again replaces the ruleset.
