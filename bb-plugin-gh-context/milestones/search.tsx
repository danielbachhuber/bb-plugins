// The search box on the Milestones page and on a milestone's page, and what
// it matches. Display only: the box filters rows the page already holds.
import { Icon } from "@/components/ui/icon";

/** Lower-cased words of the query; a row matches when it holds every one. */
export function searchWords(query: string): string[] {
  return query.trim().toLowerCase().split(/\s+/).filter((word) => word !== "");
}

function holdsEvery(haystack: string, words: readonly string[]): boolean {
  const text = haystack.toLowerCase();
  return words.every((word) => text.includes(word));
}

/** A milestone matches on its title. */
export function milestoneMatches(milestone: { title: string }, words: readonly string[]): boolean {
  return words.length === 0 || holdsEvery(milestone.title, words);
}

/** An issue matches on its title, its number (with or without `#`), an assignee's login, its type, or a label. */
export function issueMatches(
  issue: { number: number; title: string; assignees: readonly string[]; labels?: readonly string[]; issueType?: string | null },
  words: readonly string[],
): boolean {
  const text = `#${issue.number} ${issue.title} ${issue.assignees.join(" ")} ${issue.issueType ?? ""} ${(issue.labels ?? []).join(" ")}`;
  return words.length === 0 || holdsEvery(text, words);
}

export function SearchField({
  label,
  query,
  onChange,
}: {
  label: string;
  query: string;
  onChange: (query: string) => void;
}) {
  return (
    <div className="relative w-fit">
      <Icon
        name="Search"
        className="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground"
      />
      <input
        type="search"
        aria-label={label}
        autoComplete="off"
        spellCheck={false}
        placeholder={label}
        value={query}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape" && query !== "") {
            event.preventDefault();
            onChange("");
          }
        }}
        className="h-7 w-60 rounded-md border border-border bg-transparent pl-7 pr-2 text-xs text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring [&::-webkit-search-cancel-button]:appearance-none"
      />
    </div>
  );
}
