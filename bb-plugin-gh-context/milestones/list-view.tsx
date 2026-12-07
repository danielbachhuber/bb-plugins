// The Milestones page: every repository's open milestones, a table each,
// due soonest first, with a box that narrows them by title or repository.
// Display only.
import { useState, type ReactNode } from "react";
import { MilestonesLegend, MilestonesTable } from "@danielbachhuber/bb-plugin-component-library/milestones";

import type { Listing } from "./contract";
import { milestoneMatches, SearchField, searchWords } from "./search";

export function MilestoneList({
  listing,
  onOpenMilestone,
  query: givenQuery,
  onQueryChange,
  now = Date.now(),
}: {
  /** Null until the first read lands. */
  listing: Listing | null;
  onOpenMilestone: (repo: string, number: number) => void;
  /** The search box's text, when the caller keeps it, so it survives opening a milestone and coming back. */
  query?: string;
  onQueryChange?: (query: string) => void;
  now?: number;
}) {
  const [ownQuery, setOwnQuery] = useState("");
  const query = givenQuery ?? ownQuery;
  const setQuery = onQueryChange ?? setOwnQuery;
  if (listing === null) {
    return <Page>{<p className="text-sm text-muted-foreground">Reading milestones…</p>}</Page>;
  }
  const withMilestones = listing.repositories.filter((repository) => repository.milestones.length > 0);
  const words = searchWords(query);
  const shown = withMilestones
    .map((repository) => ({
      ...repository,
      matching: repository.milestones.filter((milestone) => milestoneMatches(milestone, repository.repo, words)),
    }))
    .filter((repository) => repository.matching.length > 0);
  const without = listing.repositories.filter((repository) => repository.milestones.length === 0 && repository.error === null);
  const failed = listing.repositories.filter((repository) => repository.error !== null && repository.milestones.length === 0);
  return (
    <Page>
      {listing.lastError === null ? null : (
        <p role="alert" className="mb-3 text-sm text-destructive">
          {listing.lastError}
        </p>
      )}
      {listing.repositories.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          {listing.syncedAt === null
            ? "Reading milestones…"
            : "No repositories to list. Add a bb project with a GitHub remote, or name repositories in the plugin's settings."}
        </p>
      ) : withMilestones.length === 0 ? (
        <p className="text-sm text-muted-foreground">No open milestones in the repositories checked out here.</p>
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
            <MilestonesLegend periodLabel={listing.periodLabel} />
            <SearchField label="Search milestones" query={query} onChange={setQuery} />
          </div>
          {shown.length === 0 ? (
            <p className="mt-6 text-sm text-muted-foreground">No milestones match “{query.trim()}”.</p>
          ) : null}
          {shown.map((repository) => (
            <section key={repository.repo} className="mt-6">
              <h2 className="flex items-baseline gap-2 text-sm font-semibold">
                <a
                  href={`https://github.com/${repository.repo}/milestones`}
                  target="_blank"
                  rel="noreferrer"
                  className="hover:underline"
                >
                  {repository.repo}
                </a>
                <span className="font-normal tabular-nums text-muted-foreground">
                  {words.length === 0 ? repository.milestones.length : `${repository.matching.length} of ${repository.milestones.length}`}
                </span>
                {repository.error === null ? null : (
                  <span className="text-xs font-normal text-destructive" title={repository.error}>
                    could not sync; showing the last read
                  </span>
                )}
              </h2>
              <MilestonesTable
                milestones={repository.matching}
                periodLabel={listing.periodLabel}
                onOpenMilestone={(number) => onOpenMilestone(repository.repo, number)}
                now={now}
                perPage={0}
                legend={false}
                fixedColumns
              />
            </section>
          ))}
        </>
      )}
      {without.length === 0 && failed.length === 0 ? null : (
        <div className="mt-6 space-y-1 text-xs text-muted-foreground">
          {without.length === 0 ? null : <p>No open milestones: {without.map((repository) => repository.repo).join(", ")}.</p>}
          {failed.length === 0 ? null : (
            <p className="text-destructive">
              Could not read: {failed.map((repository) => `${repository.repo} (${repository.error})`).join(", ")}.
            </p>
          )}
        </div>
      )}
    </Page>
  );
}

function Page({ children }: { children: ReactNode }) {
  return (
    <div className="h-full min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto box-border w-full max-w-5xl px-4 pb-6 pt-3 md:px-5 md:pt-4">{children}</div>
    </div>
  );
}
