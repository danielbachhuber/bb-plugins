# Thread Commander

Every thread on one page as a lane of its goal's stops, sorted by what needs you, with the selected thread's chat beside it.

![Thread Commander: two threads waiting on you at the top, each a lane of its goal's stops with the current one outlined, a failed review in red, and the oldest question open as a chat on the right](screenshots/page--lanes.png)

## Key features

### Each thread as a lane of its goal

A thread with a goal from [Tokenomics](https://getbb.app/marketplace/tokenomics) shows its "Done is" entries as stops along a lane. Done stops are green with a check, the current one is outlined in the thread's color, and the stops still to do are dashed. A grouped entry shows its count, such as 4/9. When no entry is marked current, the first one not yet done stands for where the thread is. Under the lane are the thread's last line, the time left on its estimate, and how many Impromptu UI cards are open above its composer. A thread without a goal keeps its row, with its last line in place of the stops.

### Sorted by what needs you

The list is in bands: **Waiting on you** (the longest wait first), **Failed**, **Finished, unread**, **Working**, **Done recently**, and **Quiet**. Past the first three quiet threads, the rest fold behind **Show more**. The chips along the top filter to one state, and **Search threads…** matches titles, projects, and goals.

### The selected thread open beside the list

The selected thread opens on the right as bb's own chat, under its title, goal, and stops, so you can reply without leaving the page. Click a row, or use the arrow keys or `j` and `k`, to select another. The page opens on the oldest question, and after you reply and the thread starts working, the next thread waiting on you opens. **Open ↗** opens the thread itself.

### A row under New thread

**Thread Commander** sits in bb's sidebar directly under **New thread**, and is highlighted while the page is open. It also has a rail icon, which you can hide in bb's navigation settings.

## Requirements

Nothing to configure. Goals and their entries come from [Tokenomics](https://getbb.app/marketplace/tokenomics), and open card counts come from [Impromptu UI](https://getbb.app/marketplace/impromptu-ui); without them the page still works, with no stops or card counts. Each refresh makes two calls to those plugins, plus one per thread on the page with open cards, and shares the result for five seconds. A Tokenomics too old to list goal entries costs one more call, and its stops show as numbered steps. The plugin stores the last line of each thread's latest turn on this machine, and deletes it when the thread is deleted.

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
