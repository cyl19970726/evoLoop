/** A path's last part; one that ends with "/" is a folder and keeps the mark. */
export function lastOf(path: string): string {
  const parts = path.split("/"), folder = path.endsWith("/");
  if (folder) parts.pop();
  return `${parts.at(-1)!}${folder ? "/" : ""}`;
}
/** Each file by its name only; where two go by one name, as many of the folders above are written as tell them apart. */
export function shortNames(paths: readonly string[]): Map<string, string> {
  const tail = (path: string, depth: number) => `${path.replace(/\/$/, "").split("/").slice(-depth).join("/")}${path.endsWith("/") ? "/" : ""}`;
  return new Map(paths.map(path => {
    let depth = 1, name = tail(path, depth);
    while (name !== path && paths.some(other => other !== path && tail(other, depth) === name)) name = tail(path, ++depth);
    return [path, name];
  }));
}
