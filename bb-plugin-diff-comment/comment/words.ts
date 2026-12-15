// Which words a suggestion changes, so a suggested change can highlight them
// the way GitHub does. Pure: lines in, marked pieces of those lines out.

/** A run of a line's text, and whether the other side lacks it. */
export interface Segment {
  text: string;
  changed: boolean;
}

export interface WordDiff {
  /** The original lines, cut into segments. */
  before: Segment[][];
  /** The suggested lines, cut into segments. */
  after: Segment[][];
}

/** Past this many tokens a side, the comparison is skipped. */
const MAX_TOKENS = 2000;

/**
 * Below this share of unchanged text, the lines are a rewrite rather than an
 * edit, and highlighting nearly every word says nothing.
 */
const MIN_SHARED = 0.4;

function tokenize(lines: readonly string[]): string[] {
  const tokens: string[] = [];
  lines.forEach((line, index) => {
    if (index > 0) tokens.push("\n");
    tokens.push(...(line.match(/\s+|[\p{L}\p{N}_]+|[^\s\p{L}\p{N}_]/gu) ?? []));
  });
  return tokens;
}

/** Marks each token on both sides as kept or changed, by longest common subsequence. */
function compare(a: string[], b: string[]): [boolean[], boolean[]] {
  const width = b.length + 1;
  const table = new Uint16Array((a.length + 1) * width);
  for (let i = a.length - 1; i >= 0; i -= 1) {
    for (let j = b.length - 1; j >= 0; j -= 1) {
      table[i * width + j] =
        a[i] === b[j]
          ? table[(i + 1) * width + j + 1]! + 1
          : Math.max(table[(i + 1) * width + j]!, table[i * width + j + 1]!);
    }
  }
  const changedA = a.map(() => true);
  const changedB = b.map(() => true);
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      changedA[i] = false;
      changedB[j] = false;
      i += 1;
      j += 1;
    } else if (table[(i + 1) * width + j]! >= table[i * width + j + 1]!) {
      i += 1;
    } else {
      j += 1;
    }
  }
  return [changedA, changedB];
}

/**
 * Joins changed words across the spaces between them, so "nobody reads"
 * highlights as one run rather than two with a gap.
 */
function bridge(tokens: string[], changed: boolean[]): void {
  for (let index = 1; index < tokens.length - 1; index += 1) {
    if (!changed[index] && /^[ \t]+$/.test(tokens[index]!) && changed[index - 1] && changed[index + 1]) {
      changed[index] = true;
    }
  }
}

function toLines(tokens: string[], changed: boolean[]): Segment[][] {
  const lines: Segment[][] = [[]];
  tokens.forEach((token, index) => {
    if (token === "\n") {
      lines.push([]);
      return;
    }
    const line = lines[lines.length - 1]!;
    const last = line[line.length - 1];
    if (last !== undefined && last.changed === changed[index]) last.text += token;
    else line.push({ text: token, changed: changed[index]! });
  });
  return lines;
}

function plain(lines: readonly string[]): Segment[][] {
  return lines.map((line) => (line === "" ? [] : [{ text: line, changed: false }]));
}

/**
 * The words that differ between the original lines and the suggested ones.
 * Leaves both sides unmarked when they share too little to call it an edit,
 * or are too long to compare quickly.
 */
export function wordDiff(before: readonly string[], after: readonly string[]): WordDiff {
  const unmarked = { before: plain(before), after: plain(after) };
  const a = tokenize(before);
  const b = tokenize(after);
  if (a.length === 0 || b.length === 0 || a.length > MAX_TOKENS || b.length > MAX_TOKENS) {
    return unmarked;
  }

  const [changedA, changedB] = compare(a, b);
  const kept = (tokens: string[], changed: boolean[]) =>
    tokens.reduce((sum, token, index) => sum + (changed[index] ? 0 : token.length), 0);
  const total = (tokens: string[]) => tokens.reduce((sum, token) => sum + token.length, 0);
  if (kept(a, changedA) / total(a) < MIN_SHARED || kept(b, changedB) / total(b) < MIN_SHARED) {
    return unmarked;
  }

  bridge(a, changedA);
  bridge(b, changedB);
  return { before: toLines(a, changedA), after: toLines(b, changedB) };
}
