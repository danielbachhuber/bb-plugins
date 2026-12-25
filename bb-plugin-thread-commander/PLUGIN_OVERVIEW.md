## What you get

- One page with every thread as a lane of its goal's "Done is" entries, from Tokenomics: done stops in green, the current one outlined in the thread's color, and the ones still to do dashed. Under each lane is the thread's last line and its count of open cards.
- The most recent activity first, with each row's state (waiting on you, failed, unread, working, idle) in its color and a filter for each. A thread without a goal keeps its row, with its last line.
- The selected thread open beside the list as bb's own chat, with its goal and stops above it, so you answer without switching threads. After you reply, the next thread waiting on you opens.
- A row under New thread in bb's sidebar that opens the page.

## How it works

It reads bb's thread list, each open goal's entries from Tokenomics, and open card counts from Impromptu UI. It stores the last line of each thread's latest turn on this machine and deletes it with the thread.

## Requirements

Nothing to configure. Without Tokenomics the lanes have no stops; without Impromptu UI the rows have no card counts.
