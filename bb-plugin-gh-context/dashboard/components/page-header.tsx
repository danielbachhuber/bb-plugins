// The header every page shares: a toolbar with the repository on the left,
// which goes back to the dashboard, and the person and team finder and span picker on
// the right; then, on every page but the dashboard, the page's title and a
// line saying what it covers. Display only.
import type { ReactNode } from "react";

import { PersonFinder, type FinderEntry } from "./person-finder";
import { Icon } from "@/components/ui/icon";

export function PageHeader({
  repository,
  onHome,
  everyone,
  everyTeam = [],
  current = null,
  onOpenPerson,
  onOpenTeam,
  period = null,
  title = null,
  subtitle = null,
  actions = null,
  loading = false,
  switcher = null,
}: {
  /** Null before the repository is set, or while the page loads. */
  repository: string | null;
  /** Opens the dashboard. Left out on the dashboard itself. */
  onHome?: () => void;
  /** Who the finder offers, most recently active first. */
  everyone: readonly string[];
  /** Team slugs the finder offers, when `onOpenTeam` is given. */
  everyTeam?: readonly string[];
  /** The person or team whose page this is, marked in the finder's list. */
  current?: FinderEntry | null;
  onOpenPerson: (login: string) => void;
  onOpenTeam?: (slug: string) => void;
  /** The span picker, on the pages a span changes. */
  period?: ReactNode;
  /** The page's own title. Null on the dashboard, where the repository is it. */
  title?: ReactNode;
  subtitle?: ReactNode;
  /** Controls at the right of the title, such as a list's toolbar. */
  actions?: ReactNode;
  /**
   * The page's first load is on its way: grey blocks hold the repository's
   * and the finder's places, so nothing shifts when they arrive.
   */
  loading?: boolean;
  /** The repository switcher, in the repository's place on the dashboard itself. */
  switcher?: ReactNode;
}) {
  const home = (
    <>
      <Icon name="Home" className="size-3.5 shrink-0" />
      {loading ? (
        <span aria-hidden className="h-3.5 w-40 animate-pulse rounded bg-muted motion-reduce:animate-none" />
      ) : (
        <span className="truncate">{repository ?? "Dashboard"}</span>
      )}
    </>
  );

  return (
    <header>
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b border-border pb-2">
        {switcher !== null ? (
          switcher
        ) : onHome === undefined ? (
          <h1 className="-ml-1 flex min-w-0 items-center gap-1.5 px-1 py-0.5 text-sm font-medium text-foreground">{home}</h1>
        ) : (
          <button
            type="button"
            onClick={onHome}
            title="Back to the dashboard"
            className="-ml-1 flex min-w-0 cursor-pointer items-center gap-1.5 rounded px-1 py-0.5 text-sm text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            {home}
          </button>
        )}
        <div className="flex flex-wrap items-center gap-2">
          {loading ? (
            <div aria-hidden className="h-7 w-52 rounded-md border border-border" />
          ) : null}
          {repository === null ? null : <PersonFinder everyone={everyone} everyTeam={everyTeam} current={current} onOpenPerson={onOpenPerson} onOpenTeam={onOpenTeam} />}
          {period}
        </div>
      </div>
      {title === null ? null : (
        <div className="mt-3 flex flex-wrap items-end justify-between gap-2">
          <div className="min-w-0">
            <h1 className="text-lg font-semibold">{title}</h1>
            {subtitle === null ? null : <p className="mt-0.5 text-xs text-muted-foreground">{subtitle}</p>}
          </div>
          {actions}
        </div>
      )}
    </header>
  );
}
