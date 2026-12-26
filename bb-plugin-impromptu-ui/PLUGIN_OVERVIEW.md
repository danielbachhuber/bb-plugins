## With Impromptu UI, you can

- **Triage your milestone** without getting lost in paragraphs of feedback. Each recommendation becomes a row with a drafted comment and buttons to post it, post and close, or start a thread.
- **Create several PRs at once** without juggling threads. Each fix waits on its own card, with its diff and PR description, until you click **Commit, push, and open PR**.
- **Answer "Should I go ahead?" in one click.** The question sits above the composer with its answers as buttons and a field for something else.
- **Find the design you want** by reacting to variations instead of describing it up front. Pick one from a film strip, or leave notes for the next round.
- **Keep the files and links you're working on one click away.** The agent pins them as chips above the composer. A file opens in bb's file preview, and a link, such as an issue or a spreadsheet, in the browser.

## How it works

Impromptu UI gives your agent a toolkit for generating interfaces on the fly. A skill publishes its results as numbered rows above the composer. Click one to open its card in the side panel, with its details, any diff, a draft you can edit, and the buttons that act on it. The agent reads back what you did. Cards you answered leave the composer 10 minutes later. The agent dismisses a card you answered in chat or that a later round replaced, and the card says why, and a view you archive mid-turn with a question still open comes back when that turn ends. Views are stored in the plugin's own database on this machine. A view is deleted 30 days after its threads are archived.

## For agents

Agents get the `impromptu-ui` skill and the `bb impromptu-ui` command: `publish`, `state`, `hide`, `dismiss`, `clear-resolved`, `list`, `pin`, `unpin`, `pins`, and `schema`, which prints everything a view can hold. Type `/impromptu-ui-refresh-cards` to take the cards you have already handled out of a thread's views. Every thread is also told to build a view whenever the user would otherwise reply to act on its output, so an agent can make one for whatever task it is on without a skill asking it to. The `fix-impromptu-ui` skill finds where a view should have appeared, in this thread or recent ones, and proposes each fix as a card: an edit to a skill or the guide, or an anonymized issue.

## Requirements

Nothing to configure. A command button runs with your permissions, so read the command before you confirm it.
