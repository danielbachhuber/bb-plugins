// The Dashboard's title: the repository it shows, opening a list of the ones
// added to it, and a field to add another. Only the repository shown syncs,
// so the list is opt-in: a repository is imported only once someone adds it.
// Display only; the page makes the calls.
import { useState, type FormEvent } from "react";
import { syncedAgo } from "@danielbachhuber/bb-plugin-component-library/sync-status";

import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Input } from "@/components/ui/input";
import { Icon } from "@/components/ui/icon";
import { REPOSITORY_PATTERN } from "@/dashboard/repository-pattern";
import type { Repositories } from "@/dashboard/contract";

export function RepositorySwitcher({
  repositories,
  onSelect,
  onRemove,
  now = Date.now(),
  defaultOpen = false,
}: {
  /** Null while the list loads. */
  repositories: Repositories | null;
  onSelect: (repository: string) => Promise<unknown>;
  onRemove: (repository: string) => Promise<unknown>;
  now?: number;
  /** Opens the list on mount, for stories. */
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const [adding, setAdding] = useState("");
  const [error, setError] = useState<string | null>(null);
  const selected = repositories?.selected ?? null;
  const typed = adding.trim().replace(/^https:\/\/github\.com\//, "").replace(/\/$/, "");
  const valid = REPOSITORY_PATTERN.test(typed);

  const pick = (repository: string) => {
    setError(null);
    onSelect(repository).then(
      () => {
        setAdding("");
        setOpen(false);
      },
      (cause: unknown) => setError(cause instanceof Error ? cause.message : String(cause)),
    );
  };
  const add = (event: FormEvent) => {
    event.preventDefault();
    if (valid) pick(typed);
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          title="Switch repository"
          className="-ml-1 flex min-w-0 cursor-pointer items-center gap-1.5 rounded px-1 py-0.5 text-sm font-medium text-foreground hover:bg-muted"
        >
          <Icon name="Home" className="size-3.5 shrink-0" />
          <span className="truncate">{selected ?? "Choose a repository"}</span>
          <Icon name="ChevronDown" className="size-3.5 shrink-0 text-muted-foreground" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-80 p-1" mobileTitle="Repositories">
        {repositories === null ? (
          <p className="px-2 py-1.5 text-xs text-muted-foreground">Loading…</p>
        ) : repositories.repositories.length === 0 ? (
          <p className="px-2 py-1.5 text-xs text-muted-foreground">No repositories yet. Add one below.</p>
        ) : (
          <ul role="listbox" aria-label="Repositories">
            {repositories.repositories.map((choice) => {
              const current = choice.repository === selected;
              return (
                <li key={choice.repository} className="group flex items-center gap-1 rounded hover:bg-muted">
                  <button
                    type="button"
                    role="option"
                    aria-selected={current}
                    onClick={() => (current ? setOpen(false) : pick(choice.repository))}
                    className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 px-2 py-1.5 text-left text-sm"
                  >
                    <Icon name="Check" className={`size-3.5 shrink-0 ${current ? "" : "invisible"}`} />
                    <span className="min-w-0 flex-1 truncate">{choice.repository}</span>
                    <span className="shrink-0 text-xs text-muted-foreground">
                      {choice.syncedAt === null ? "not synced" : `synced ${syncedAgo(choice.syncedAt, now)}`}
                    </span>
                  </button>
                  {current ? (
                    <span className="size-6 shrink-0" />
                  ) : (
                    <button
                      type="button"
                      title={`Remove ${choice.repository} and delete its mirror`}
                      aria-label={`Remove ${choice.repository}`}
                      onClick={() => {
                        setError(null);
                        onRemove(choice.repository).catch((cause: unknown) =>
                          setError(cause instanceof Error ? cause.message : String(cause)),
                        );
                      }}
                      className="mr-1 flex size-6 shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground opacity-0 hover:bg-background hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100"
                    >
                      <Icon name="X" className="size-3.5" />
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        <form onSubmit={add} className="mt-1 border-t border-border px-1 pb-1 pt-2">
          <div className="flex items-center gap-1.5">
            <Input
              value={adding}
              onChange={(event) => setAdding(event.target.value)}
              placeholder="owner/name"
              aria-label="Add a repository"
              className="h-7 text-sm"
            />
            <button
              type="submit"
              disabled={!valid}
              className="h-7 shrink-0 cursor-pointer rounded-md border border-border px-2 text-xs font-medium hover:bg-muted disabled:cursor-default disabled:opacity-50"
            >
              Add
            </button>
          </div>
          <p className="mt-1.5 text-xs text-muted-foreground">
            Adding imports two years of its pull requests and issues. Only the repository shown syncs.
          </p>
          {error === null ? null : (
            <p role="alert" className="mt-1 text-xs text-destructive">
              {error}
            </p>
          )}
        </form>
      </PopoverContent>
    </Popover>
  );
}
