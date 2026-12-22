# AGENTS.md

Read the root `AGENTS.md` first. This file covers only Impromptu UI.

## Test instruction changes with the evals

`evals/` checks whether threads publish the view they should. When you
change what threads are told about publishing, in `view/instructions.ts` or
`skills/impromptu-ui/SKILL.md`:

- Run `npm run eval` before and after the change, and report both pass
  rates. Add `--without-instructions` to confirm a new case fails without
  the change, so it tests something.
- Each time a thread publishes the wrong view or misses one, add the moment
  to `evals/cases.ts` as a case, with invented names as the root
  `AGENTS.md` requires. When the grader in `evals/grade.ts` cannot tell
  the wrong view from the right one, extend it in the same change.
- `evals/run.ts` appends only `view/instructions.ts` to the prompt. To test
  a skill change, have it load the skill as well.
- Each run is a model session, so the evals are not part of `npm test`.
