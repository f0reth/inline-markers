// true when the uri string is root itself or lies below it (root being a folder)
export function under(uri: string, root: string): boolean {
  return uri === root || uri.startsWith(`${root}/`);
}

// `under` for many roots at once: looks the uri and its parent folders up in the set, so that the
// cost does not depend on the number of roots
export function createUnderAny(roots: ReadonlySet<string>) {
  let shortest = Infinity;
  for (const root of roots) shortest = Math.min(shortest, root.length);
  return (uri: string): boolean => {
    for (let end = uri.length; end >= shortest; end = uri.lastIndexOf("/", end - 1)) {
      if (roots.has(uri.slice(0, end))) return true;
    }
    return false;
  };
}
