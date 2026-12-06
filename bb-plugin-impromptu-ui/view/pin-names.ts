// A pinned file's name and icon kind, shared by the server and the chips.

/** The file's name, which its chip shows. */
export function pinName(path: string): string {
  return path.split("/").filter(Boolean).pop() ?? path;
}

/** The kind of icon a chip shows for the file. */
export function pinKind(path: string): "image" | "code" | "file" {
  const ext = pinName(path).split(".").pop()?.toLowerCase() ?? "";
  if (["png", "jpg", "jpeg", "gif", "webp", "svg", "avif"].includes(ext)) return "image";
  if (["html", "htm", "js", "jsx", "ts", "tsx", "css", "json", "py", "rb", "go", "rs", "sh"].includes(ext)) return "code";
  return "file";
}
