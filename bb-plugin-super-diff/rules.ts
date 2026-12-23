// Rules that group a diff before anyone presses Generate: an ordered list of
// groups, each with path patterns, written once per project by the
// `super-diff-rules` skill, or the built-in defaults when a project has none.
// No node or SDK imports: the app bundles this file.

export type RuleGroup = {
  title: string;
  explanation: string;
  patterns: string[];
  /** Catches every file no group's patterns match, in this group's place in the order. At most one group has it. */
  rest?: boolean;
};
export type Ruleset = {
  groups: RuleGroup[];
  /** Extra patterns for files that join Generated files, such as committed build output. */
  generated?: string[];
};

export const OTHER_TITLE = "Other changes";
export const OTHER_EXPLANATION = "Files no rule matches.";

/** Used when a project has no ruleset of its own. Grouped by what a file is for, since nothing here knows the project's layout. */
export const DEFAULT_RULES: Ruleset = {
  groups: [
    { title: "Code", explanation: "Source files, and any file the other groups don't match.", patterns: [], rest: true },
    {
      title: "Tests",
      explanation: "Test files and the helpers they share.",
      patterns: ["**/*.test.*", "**/*.spec.*", "**/__tests__/**", "**/test/**", "**/tests/**", "**/*_test.*", "**/test_*.py"],
    },
    {
      title: "Stories and fixtures",
      explanation: "Storybook and Ladle stories, fixtures, and mocks.",
      patterns: ["**/*.stories.*", "**/*.fixtures.*", "**/fixtures/**", "**/__fixtures__/**", "**/__mocks__/**", "**/mocks/**"],
    },
    {
      title: "Docs",
      explanation: "Markdown, text, and documentation folders.",
      patterns: ["**/*.md", "**/*.mdx", "**/*.txt", "**/*.rst", "**/docs/**", "**/LICENSE*"],
    },
    {
      title: "Config and CI",
      explanation: "Build, package, editor, and CI settings.",
      patterns: [
        "**/package.json",
        "**/tsconfig*.json",
        "**/*.config.*",
        "**/.github/**",
        "**/.gitignore",
        "**/.nvmrc",
        "**/.editorconfig",
        "**/*.yml",
        "**/*.yaml",
        "**/*.toml",
        "**/Dockerfile*",
        "**/Makefile",
        "**/*.sh",
      ],
    },
  ],
};

const cache = new Map<string, RegExp | string>();

/**
 * A glob as a regular expression over a repo-relative path: `*` and `?` stop
 * at a slash, `**` crosses them (and `a/**\/b` matches `a/b`), `{x,y}` is
 * either. A pattern with no slash matches the file's name in any folder, as
 * in a .gitignore. Returns the problem as a string when the glob is invalid.
 */
export function compileGlob(glob: string): RegExp | string {
  const known = cache.get(glob);
  if (known !== undefined) return known;
  const compiled = compile(glob);
  cache.set(glob, compiled);
  return compiled;
}

function compile(glob: string): RegExp | string {
  const pattern = glob.trim();
  if (pattern === "") return "is empty";
  if (pattern.startsWith("/")) return "starts with a slash; patterns are relative to the repository root";
  const anchored = pattern.includes("/") ? pattern : `**/${pattern}`;
  let out = "";
  let depth = 0;
  for (let i = 0; i < anchored.length; i++) {
    const char = anchored[i]!;
    if (char === "*") {
      if (anchored[i + 1] === "*") {
        const atStart = i === 0 || anchored[i - 1] === "/";
        const slashAfter = anchored[i + 2] === "/";
        i++;
        if (atStart && slashAfter) {
          out += "(?:.*/)?";
          i++;
        } else out += ".*";
      } else out += "[^/]*";
    } else if (char === "?") out += "[^/]";
    else if (char === "{") {
      depth++;
      out += "(?:";
    } else if (char === "}") {
      if (depth === 0) return "has a } with no {";
      depth--;
      out += ")";
    } else if (char === "," && depth > 0) out += "|";
    else out += char.replace(/[.+^$()|[\]\\]/g, "\\$&");
  }
  if (depth > 0) return "has a { with no }";
  return new RegExp(`^${out}$`);
}

export function matchesGlob(path: string, glob: string): boolean {
  const regex = compileGlob(glob);
  return typeof regex !== "string" && regex.test(path);
}

/** The index of the first group with a pattern matching `path`, else the rest group's, else -1. */
export function groupIndexOf(rules: Ruleset, path: string): number {
  const index = rules.groups.findIndex((group) => group.patterns.some((pattern) => matchesGlob(path, pattern)));
  return index !== -1 ? index : rules.groups.findIndex((group) => group.rest === true);
}

export function isGeneratedByRules(rules: Ruleset, path: string): boolean {
  return (rules.generated ?? []).some((pattern) => matchesGlob(path, pattern));
}

/**
 * Sorts paths into the rules' groups, in the rules' order, keeping the paths'
 * own order inside each group; groups with no paths are left out. A path goes
 * in the first group with a matching pattern, else the rest group, else last,
 * under Other changes. Every path lands exactly once.
 */
export function sortByRules(rules: Ruleset, paths: string[]): { title: string; explanation: string; paths: string[] }[] {
  const buckets = rules.groups.map((): string[] => []);
  const other: string[] = [];
  for (const path of paths) {
    const index = groupIndexOf(rules, path);
    (index === -1 ? other : buckets[index]!).push(path);
  }
  const groups = rules.groups
    .map((group, index) => ({ title: group.title, explanation: group.explanation, paths: buckets[index]! }))
    .filter((group) => group.paths.length > 0);
  if (other.length > 0) groups.push({ title: OTHER_TITLE, explanation: OTHER_EXPLANATION, paths: other });
  return groups;
}

function isText(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "";
}

/** Checks a ruleset, listing every problem at once. */
export function validateRules(raw: unknown): { ok: true; rules: Ruleset } | { ok: false; problems: string[] } {
  const problems: string[] = [];
  const body = raw as { groups?: unknown; generated?: unknown } | null;
  if (typeof body !== "object" || body === null || !Array.isArray(body.groups)) {
    return { ok: false, problems: ['The ruleset must be an object with a "groups" array.'] };
  }
  if (body.groups.length === 0) problems.push("Add at least one group.");
  const checkPatterns = (label: string, patterns: unknown, optional = false): string[] => {
    if (optional && (patterns === undefined || (Array.isArray(patterns) && patterns.length === 0))) return [];
    if (!Array.isArray(patterns) || patterns.length === 0) {
      problems.push(`${label} has no patterns.`);
      return [];
    }
    const kept: string[] = [];
    for (const pattern of patterns) {
      if (typeof pattern !== "string") {
        problems.push(`${label}: every pattern must be a string.`);
        continue;
      }
      const compiled = compileGlob(pattern);
      if (typeof compiled === "string") problems.push(`${label}: the pattern "${pattern}" ${compiled}.`);
      else kept.push(pattern.trim());
    }
    return kept;
  };
  const seen = new Set<string>();
  const groups: RuleGroup[] = [];
  body.groups.forEach((value, index) => {
    const group = value as Partial<RuleGroup> | null;
    const label = isText(group?.title) ? `Group "${group.title}"` : `Group ${index + 1}`;
    if (!isText(group?.title)) problems.push(`${label} has no title.`);
    else if (group.title.trim() === OTHER_TITLE) problems.push(`${label}: "${OTHER_TITLE}" is the name for files no group matches; pick another.`);
    else if (seen.has(group.title.trim())) problems.push(`${label} appears twice.`);
    else seen.add(group.title.trim());
    if (!isText(group?.explanation)) problems.push(`${label} has no explanation.`);
    if (group?.rest !== undefined && typeof group.rest !== "boolean") problems.push(`${label}: "rest" must be true or false.`);
    const rest = group?.rest === true;
    const patterns = checkPatterns(label, group?.patterns, rest);
    groups.push({ title: String(group?.title ?? "").trim(), explanation: String(group?.explanation ?? "").trim(), patterns, ...(rest ? { rest } : {}) });
  });
  if (groups.filter((group) => group.rest).length > 1) problems.push('Only one group can have "rest": true.');
  let generated: string[] | undefined;
  if (body.generated !== undefined) {
    if (!Array.isArray(body.generated)) problems.push('"generated" must be an array of patterns.');
    else if (body.generated.length > 0) generated = checkPatterns('"generated"', body.generated);
  }
  if (problems.length > 0) return { ok: false, problems };
  return { ok: true, rules: generated ? { groups, generated } : { groups } };
}
