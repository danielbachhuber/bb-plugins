# Thread Commander

Every thread on one page, sorted by what needs you, with the focused thread open as a live chat you can answer.

![Thread Commander zoomed out to Overview: two threads waiting on you with Answer buttons, a failed review in red, an unread finished thread, three working threads as single lines, and the quiet ones folded into counts](screenshots/page--overview.png)

## Key features

### Threads sorted by what needs you

The page puts every thread in one column, in bands: **Waiting on you** (the longest wait first), **Failed**, **Finished, unread**, **Working**, **Done recently**, and **Quiet**. Each row shows the same fields in the same places: state, project, title, goal progress, open card count, and age. Gray is the default; only threads that need you, failed, or are unread get color. The chips along the top filter to one state, and **Search threads…** filters by title or project.

### The focused thread open as a chat you can answer

![Thread Commander at Cards zoom: the oldest question open as a chat with its goal and card count in the header, and the next waiting thread below it](screenshots/page--cards.png)

The focused thread opens in place as bb's own chat, with its Impromptu UI cards above the composer, so you can reply without leaving the page. Rows near the focus show their last line; rows farther away shrink to one line, then fold into a count. A thread that needs you never folds. Click a row, or use the arrow keys, to move the focus; clicking a row at Overview also zooms to Cards. After you reply and the thread starts working, the focus moves to the next thread waiting on you. **Open ↗** opens the thread itself.

### Three zoom levels

**Overview** shows one line per thread and no chat. **Cards** opens the focused chat with its neighbours as strips. **Live** gives the chat most of the page. Switch with the **−** and **+** buttons, the `-` and `=` keys, or Ctrl or Cmd with the scroll wheel, or a trackpad pinch. Each wheel gesture moves one level.

### A row under New thread

**Thread Commander** sits in bb's sidebar directly under **New thread**, and is highlighted while the page is open. It also has a rail icon, which you can hide in bb's navigation settings.

## Requirements

Nothing to configure. Goal progress comes from [Tokenomics](https://getbb.app/marketplace/tokenomics), and open card counts come from [Impromptu UI](https://getbb.app/marketplace/impromptu-ui); without them the page still works and leaves those fields empty. Each refresh makes two calls to those plugins, plus one per thread on the page with open cards, and shares the result for five seconds. The plugin stores the last line of each thread's latest turn on this machine, and deletes it when the thread is deleted.

## Related plugins

_As of December 2, 2026_

- **[Focus Board](https://getbb.app/marketplace/focus-board)** (`focus-board`): A kanban of threads grouped by attention, activity, or project, with drag to act. Thread Commander is one sorted column instead of columns, and answers the focused thread in place.
- **[Agent Inbox](https://getbb.app/marketplace/agent-inbox)** (`agent-inbox`): One tab of threads that need you, replacing bb's thread list. Thread Commander keeps bb's sidebar and shows every thread, including working and quiet ones.
- **[Attention sidebar](https://getbb.app/marketplace/attention-sidebar)** (`attention-sidebar`): Puts threads waiting on you at the top of bb's sidebar. Thread Commander does the sorting on its own page, with each thread's goal, cards, and last line.
- **[Shop Kanban](https://getbb.app/marketplace/shop-kanban)** (`shop-kanban`): Cards placed by live state, with a limit on how many threads run at once and model-written summaries. Thread Commander spends no model tokens and shows the thread's own last line.
- **[Agent Board](https://getbb.app/marketplace/agent-board)** (`agent-board`): Live agent activity and health, grouped by project, provider, or status. Thread Commander is for answering threads rather than monitoring them.

## Develop

```sh
npm install
npx tsc --noEmit
npm test
bb plugin build . && bb plugin reload thread-commander
```
