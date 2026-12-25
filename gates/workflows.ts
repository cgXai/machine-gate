/**
 * The gate of the package's workflows: a workflow read as its meaningful lines (`meaningful`), every comment line and
 * blank line dropped, so that a commented step is never read as one that runs, and every action pinned by a full
 * commit hash with its tag beside it, read as `<action>@<tag>`, so that a law can compare the whole text exactly.
 */

/** An action's line as the workflows write it: its name, a full commit hash, and the tag that hash is. */
const PINNED = /^(\s*(?:- )?uses: )([\w.-]+\/[\w./-]+)@([0-9a-f]{40}) # (v[0-9][\w.-]*)$/u;

/**
 * The meaningful lines of the workflow `text`, each action as `<action>@<tag>`; or the one line refusing an action
 * not pinned that way, by its line number.
 */
export function meaningful(text: string): { readonly lines: readonly string[] } | { readonly error: string } {
  const lines: string[] = [];
  for (const [index, line] of text.split("\n").entries()) {
    if (line.trim() === "" || line.trimStart().startsWith("#")) {
      continue;
    }
    if (/^\s*(?:- )?uses:/u.test(line)) {
      if (!PINNED.test(line)) {
        return { error: `line ${String(index + 1)}: an action pinned by no full commit hash with its tag: ${line.trim()}` };
      }
      // The action named by its tag in place of its hash: the line as `PINNED` reads it, rewritten.
      lines.push(line.replace(PINNED, "$1$2@$4"));
      continue;
    }
    lines.push(line);
  }
  return { lines };
}
