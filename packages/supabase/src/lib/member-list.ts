/**
 * The people who aren't on a server's member list any more. A server always
 * has a member, so an empty list is one that didn't load: that throws, or
 * everybody would count as gone.
 */
export function missingFromMembers(people: Iterable<string>, memberIds: Iterable<string>): string[] {
  const members = new Set(memberIds);
  if (members.size === 0) throw new Error("The server's member list is empty, so it didn't load");
  return [...new Set(people)].filter((person) => !members.has(person));
}
