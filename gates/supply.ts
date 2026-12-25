/**
 * The licences of the dependencies, held to a list: what `pnpm licenses list --json` reports, read as it writes it (an
 * object of licence names, each a list of packages with a `name`), every licence outside the list named with its
 * packages. The package ships no dependency (package.json has no `dependencies`), so the list covers its tooling.
 */

/** Each licence of the report `report` outside `allowed`, `<licence>: <packages>`, sorted; or the one line refusing it. */
export function unlistedLicences(report: unknown, allowed: readonly string[]): string[] {
  if (typeof report !== "object" || report === null || Array.isArray(report)) {
    return ["the licence report is not an object of licences"];
  }
  const problems: string[] = [];
  for (const [licence, packages] of Object.entries(report)) {
    const names = Array.isArray(packages) ? packages.map((entry: unknown) => (typeof entry === "object" && entry !== null && "name" in entry && typeof entry.name === "string" ? entry.name : undefined)) : [undefined];
    if (names.includes(undefined)) {
      problems.push(`${licence}: a package list out of its form`);
    } else if (!allowed.includes(licence)) {
      problems.push(`${licence}: ${names.join(", ")}`);
    }
  }
  return problems.sort();
}
