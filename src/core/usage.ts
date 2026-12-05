/**
 * Does a drift finding touch something the frontend actually reads?
 *
 * Yes if the UI read that exact path, or anything inside it:
 *   finding $.user          + UI read $.user.name  -> used (the object it reads from broke)
 *   finding $.user.age      + UI read $.user.age   -> used
 *   finding $.user.email    + UI read $.user.name  -> not used
 *
 * Paths use the same format on both sides ($.a.b, $["x y"], $.items[*].id),
 * so a plain prefix check is enough. We check the character after the prefix
 * so that "$.user" doesn't match "$.username".
 */
export function isPathUsed(findingPath: string, usedPaths: ReadonlySet<string>): boolean {
  if (usedPaths.has(findingPath)) return true;
  for (const used of usedPaths) {
    if (used.length > findingPath.length && used.startsWith(findingPath)) {
      const next = used[findingPath.length];
      if (next === "." || next === "[") return true;
    }
  }
  return false;
}
