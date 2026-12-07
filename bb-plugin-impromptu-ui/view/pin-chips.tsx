// The files and links pinned above a thread's composer: one line of chips at
// the top of the composer card, each opening its file or link and each with an
// × to unpin it.
// Past the card's width the line scrolls sideways.
import type { ReactNode } from "react";
import { HugeiconsIcon } from "@hugeicons/react";
import PinIcon from "@hugeicons/core-free-icons/PinIcon";
import File01Icon from "@hugeicons/core-free-icons/File01Icon";
import Image01Icon from "@hugeicons/core-free-icons/Image01Icon";
import SourceCodeIcon from "@hugeicons/core-free-icons/SourceCodeIcon";
import Link01Icon from "@hugeicons/core-free-icons/Link01Icon";
import Cancel01Icon from "@hugeicons/core-free-icons/Cancel01Icon";
import { pinKind, pinName } from "./pin-names";

export interface PinChip {
  /** A file's absolute path, or a link's URL. */
  path: string;
  hostId: string | null;
  title?: string | null;
}

const KIND_ICON = { image: Image01Icon, code: SourceCodeIcon, file: File01Icon, link: Link01Icon } as const;

export function PinChips({
  pins,
  onUnpin,
  link,
}: {
  pins: PinChip[];
  onUnpin: (pin: PinChip) => void;
  /** Wraps the pin's name in what opens it: bb's file or URL link in the app, a plain anchor in a story. */
  link: (pin: PinChip, children: ReactNode, className: string) => ReactNode;
}) {
  if (pins.length === 0) return null;
  return (
    <div className="flex items-center gap-1.5 overflow-x-auto px-3 py-1.5" aria-label="Pinned files and links">
      <HugeiconsIcon icon={PinIcon} className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
      {pins.map((pin) => (
        <span
          key={pin.path}
          className="flex max-w-[240px] shrink-0 items-center gap-1 rounded-md border border-border bg-background py-0.5 pl-1.5 pr-1 text-xs"
          title={pin.path}
        >
          <HugeiconsIcon icon={KIND_ICON[pinKind(pin.path)]} className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
          {link(pin, pinName(pin.path, pin.title), "min-w-0 truncate text-foreground hover:underline")}
          <button
            type="button"
            className="shrink-0 rounded text-muted-foreground hover:text-foreground"
            aria-label={`Unpin ${pinName(pin.path, pin.title)}`}
            title="Unpin"
            onClick={() => onUnpin(pin)}
          >
            <HugeiconsIcon icon={Cancel01Icon} className="size-3" />
          </button>
        </span>
      ))}
    </div>
  );
}
