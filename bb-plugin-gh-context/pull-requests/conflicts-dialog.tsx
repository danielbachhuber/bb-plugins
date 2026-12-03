import { useEffect, useState } from "react";
import { PullRequestIcon } from "sweep-ui/pull-request";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { Row } from "./list-view.js";

const keyOf = (row: Row) => `${row.repo}#${row.number}`;

export interface ConflictsPickerProps {
  /** The Need you rows that conflict with their base, in list order. */
  rows: Row[];
  /** Shown beside each title once the rows span more than one repository. */
  showRepo: boolean;
  /** Resolves once the thread has started, or failed to. */
  onStart: (rows: Row[]) => Promise<void>;
  onCancel: () => void;
}

/** The dialog's body: every conflicted pull request, ticked, and one button to hand the ticked ones to a thread. */
export function ConflictsPicker({ rows, showRepo, onStart, onCancel }: ConflictsPickerProps) {
  const [unpicked, setUnpicked] = useState<ReadonlySet<string>>(new Set());
  const [starting, setStarting] = useState(false);

  // Read from the rows, so one a sync resolved while the dialog was open is no longer counted.
  const ticked = rows.filter((row) => !unpicked.has(keyOf(row)));
  const all = ticked.length === rows.length;

  const toggle = (row: Row) =>
    setUnpicked((current) => {
      const next = new Set(current);
      if (!next.delete(keyOf(row))) next.add(keyOf(row));
      return next;
    });

  const start = async () => {
    setStarting(true);
    try {
      await onStart(ticked);
    } finally {
      setStarting(false);
    }
  };

  return (
    <>
      <div className="overflow-hidden rounded-lg border border-border">
        <label className="flex items-center gap-3 border-b border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
          <Checkbox
            checked={all ? true : ticked.length === 0 ? false : "indeterminate"}
            onCheckedChange={() => setUnpicked(all ? new Set(rows.map(keyOf)) : new Set())}
            aria-label="Pick every pull request"
          />
          {ticked.length} of {rows.length} picked
        </label>
        <ul className="max-h-[55vh] divide-y divide-border overflow-y-auto">
          {rows.map((row) => (
            <li key={keyOf(row)}>
              <label className="flex cursor-pointer items-center gap-3 px-3 py-2 text-sm">
                <Checkbox
                  checked={!unpicked.has(keyOf(row))}
                  onCheckedChange={() => toggle(row)}
                  aria-label={`Pick #${row.number}`}
                />
                <span className="flex shrink-0">
                  <PullRequestIcon draft={row.isDraft} />
                </span>
                <span className="min-w-0 flex-1 truncate" title={row.title}>
                  {row.title}
                </span>
                {row.stack ? (
                  <span className="shrink-0 text-[11px] text-muted-foreground">
                    stack {row.stack.position}/{row.stack.size}
                  </span>
                ) : null}
                <span className="shrink-0 text-xs text-muted-foreground">
                  {showRepo ? `${row.repo}#${row.number}` : `#${row.number}`}
                </span>
              </label>
            </li>
          ))}
        </ul>
      </div>
      <div className="mt-4 flex items-center justify-end gap-2">
        <Button size="sm" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        <Button size="sm" disabled={ticked.length === 0 || starting} onClick={() => void start()}>
          {starting
            ? "Starting…"
            : `Resolve ${ticked.length} in one thread`}
        </Button>
      </div>
    </>
  );
}

/**
 * Resolve conflicts' dialog: pick which conflicted pull requests one thread
 * brings up to date with their base branches. The thread merges the base in,
 * or rebases a stacked one, and asks before pushing each.
 */
export function ConflictsDialog({
  open,
  onOpenChange,
  ...picker
}: Omit<ConflictsPickerProps, "onCancel"> & { open: boolean; onOpenChange: (open: boolean) => void }) {
  // Remounted on each open, so a closed dialog's unticks do not come back.
  const [session, setSession] = useState(0);
  useEffect(() => {
    if (open) setSession((count) => count + 1);
  }, [open]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Resolve merge conflicts</DialogTitle>
          <DialogDescription>
            One thread brings each picked pull request up to date with its base branch: a merge, or a rebase for
            one in a stack. It shows you each resolution before anything is pushed.
          </DialogDescription>
        </DialogHeader>
        <ConflictsPicker key={session} {...picker} onCancel={() => onOpenChange(false)} />
      </DialogContent>
    </Dialog>
  );
}
