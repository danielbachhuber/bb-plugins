---
name: impromptu-ui-refresh-cards
description: Use when the user invokes /impromptu-ui-refresh-cards, or asks to clear, tidy, or remove the Impromptu UI cards above the composer that have already been handled, such as "clear the done cards", "get rid of the resolved ones", or "only show what's still open", or to clear cards that are stale because their work is already done, here or on the default branch.
---

# Clear resolved cards

Takes the cards the user has already acted on, and the cards whose work is already done, out of this thread's Impromptu UI views, so only the open ones stay above the composer.

## Run it

From the thread whose views to clear:

```bash
bb impromptu-ui clear-resolved            # every view in this thread
bb impromptu-ui clear-resolved --key <k>  # one view
```

It prints one line per view:

- A card is resolved once one of its buttons went through or the user dismissed it. A card with a `status` is resolved once you marked it `complete`.
- A view with some cards still open keeps only those, in its place above the composer. What the user did to each remaining card stays.
- A view with nothing left open is hidden, as `bb impromptu-ui hide` does.
- A view whose closing step is still open is left as it is, because its `{tally}` counts the other cards. Answer or dismiss the closing step first.
- Plain rows in a list view have nothing to decide, so they stay.

## Clear stale cards too

A card can still be open after its work is done: the fix landed in a later turn, another thread made the change, or the PR it asks about was merged or closed. Before running `clear-resolved`, check each open card against the current state of things:

1. Run `bb impromptu-ui state` to list the open cards in each view.
2. For each one, check whether what it asks for is already true. Read the file it would change, run `gh pr view` or `gh issue view` on what it links, or look for the commit that did it in `git log`.
3. If this thread is on a branch other than the default branch, check the default branch as well, since the work may have landed there instead. Run `git fetch origin <default>`, then read the file with `git show origin/<default>:<path>` or search `git log origin/<default>` for the change. A card is stale if its work is on either one.
4. Publish each view with stale cards again, from the same view file and under the same key, giving each stale card `"status": { "label": "<where it was done>", "tone": "success", "complete": true }`, such as "Done in a1b2c3d on main" or "PR merged". A card marked complete counts as resolved.

5. A card can also be stale without its work being done: the user answered it in chat, or a later round in this thread asks it again or replaces it. Dismiss each of those with a reason, such as `bb impromptu-ui dismiss shading --key chart --reason "Answered in chat: a third"` or `bb impromptu-ui dismiss --key round-4 --all --reason "Replaced by round 5"`. Read the thread's recent messages for the answer before you dismiss a question.

Leave a card open when you can't tell whether it still applies, or when deciding it is the user's call, such as a design choice or a draft to approve, that nothing in the thread has answered yet. Only clear what you checked.

Then run `clear-resolved` as above. Tell the user in one line what was cleared, which of those were stale and why, and what is still open.

## After clearing

Publishing a view again with the cleared cards still in its file brings them back, marked done. When you publish the next round of a view you cleared, leave the cleared cards out of the file.

If the command says `Unknown command` or prints usage without `clear-resolved`, the installed plugin is older than this skill. Hide each view whose cards are all resolved with `bb impromptu-ui hide --key <k>`, checking `bb impromptu-ui list` and `state` first, and tell the user the rest needs the plugin rebuilt.
