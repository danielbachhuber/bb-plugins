// Snooze on an email row: a menu of later days. The email leaves the inbox
// under its own label and comes back at 8:00 on the day picked. Draws only;
// the inside is component-library's DayMenu, as Postpone's is.
import { useState } from "react";
import { DayMenu } from "@danielbachhuber/bb-plugin-component-library/day-menu";
import { describeDay } from "@danielbachhuber/bb-plugin-component-library/parse-day";

import { Icon } from "@/components/ui/icon";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";

import { canSnoozeTo, snoozeChoices, SNOOZE_LABEL, WAKE_HOUR } from "../gmail/snooze.js";

export function SnoozeMenu({
  now,
  disabled,
  working,
  onSnooze,
  defaultOpen = false,
}: {
  now: Date;
  disabled: boolean;
  /** The snooze is running. */
  working: boolean;
  onSnooze: (day: string) => void;
  /** Starts open, for a story. */
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);

  if (working) {
    return (
      <span className="-mx-1 inline-flex items-center gap-1 px-1 text-foreground" role="status">
        <Icon name="Loading" className="size-3 animate-spin" />
        Snoozing…
      </span>
    );
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          disabled={disabled}
          className={cn(
            "-mx-1 inline-flex items-center gap-1 rounded px-1 hover:bg-accent hover:text-foreground",
            "disabled:pointer-events-none disabled:opacity-50",
            open && "bg-accent text-foreground",
          )}
        >
          <Icon name="Clock" className="size-3" />
          Snooze
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-72 p-1" mobileTitle="Snooze">
        <DayMenu
          heading="Snooze until"
          choices={snoozeChoices(now)}
          describe={(day) => describeDay(day, now)}
          check={(day) => (canSnoozeTo(day, now) ? null : "Too early")}
          onPick={(day) => {
            setOpen(false);
            onSnooze(day);
          }}
          now={now}
          menuLabel="Snooze until"
          inputLabel="Snooze until a day"
          footer={`Back at ${WAKE_HOUR}:00, or sooner on a reply. In Gmail under “${SNOOZE_LABEL}”.`}
        />
      </PopoverContent>
    </Popover>
  );
}
