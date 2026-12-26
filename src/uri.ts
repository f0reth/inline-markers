// true when the uri string is root itself or lies below it (root being a folder)
export function under(uri: string, root: string): boolean {
  return uri === root || uri.startsWith(`${root}/`);
}
