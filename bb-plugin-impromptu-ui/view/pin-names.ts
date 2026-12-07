// A pin's name and icon kind, shared by the server and the chips.

/** Whether a pin is a web link rather than a file. */
export function isPinUrl(path: string): boolean {
  return /^https?:\/\//i.test(path);
}

const GOOGLE_KINDS: Record<string, string> = {
  document: "Google Doc",
  spreadsheets: "Google Sheet",
  presentation: "Google Slides",
  forms: "Google Form",
};

/** A short name for a link: `widgets#12` for a GitHub issue or pull request, the kind of a Google file, or the host and last path segment. */
function urlName(url: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return url;
  }
  const segments = parsed.pathname.split("/").filter(Boolean);
  const host = parsed.hostname.replace(/^www\./, "");
  if (host === "github.com" && segments.length >= 4 && ["issues", "pull", "discussions"].includes(segments[2]!)) {
    return `${segments[1]}#${segments[3]}`;
  }
  if (host === "docs.google.com" && segments[0] !== undefined && GOOGLE_KINDS[segments[0]] !== undefined) {
    return GOOGLE_KINDS[segments[0]]!;
  }
  const last = segments.pop();
  return last === undefined ? host : `${host}/…/${last}`;
}

/** The name a pin's chip shows: its title when it has one, else the file's name or a short name for the link. */
export function pinName(path: string, title?: string | null): string {
  if (title) return title;
  if (isPinUrl(path)) return urlName(path);
  return path.split("/").filter(Boolean).pop() ?? path;
}

/** The kind of icon a chip shows for the pin. */
export function pinKind(path: string): "image" | "code" | "file" | "link" {
  if (isPinUrl(path)) return "link";
  const ext = pinName(path).split(".").pop()?.toLowerCase() ?? "";
  if (["png", "jpg", "jpeg", "gif", "webp", "svg", "avif"].includes(ext)) return "image";
  if (["html", "htm", "js", "jsx", "ts", "tsx", "css", "json", "py", "rb", "go", "rs", "sh"].includes(ext)) return "code";
  return "file";
}
