import { StoryCard, StoryRow } from "@bb-ladle/story-card";

import { SnoozeMenu } from "./now/snooze-menu";

export default {
  title: "now/Snooze menu",
};

/** Thursday morning, as in the Item list stories. */
const now = new Date(2026, 8, 24, 9, 30);
const noop = () => {};

/** The menu Snooze opens on an email row: tomorrow, the weekend, next week, and a box for any later day. */
export function Open() {
  return (
    <StoryCard>
      <StoryRow label="An email" hint="Each pick takes the email out of the inbox until 8:00 that day.">
        <div className="h-72 text-xs text-muted-foreground">
          <SnoozeMenu defaultOpen now={now} disabled={false} working={false} onSnooze={noop} />
        </div>
      </StoryRow>
    </StoryCard>
  );
}
