/**
 * The gate of a document's generated sections: the text between `<!-- <name>:begin -->` and `<!-- <name>:end -->`,
 * each marker on its own line and present exactly once, the begin first, so that a table a test writes from the code
 * is compared with what the document holds, never with nothing.
 */

/** The text of the section `name` of `text`, without its markers, or the one line refusing them. */
export function section(text: string, name: string): { readonly text: string } | { readonly error: string } {
  const begin = `<!-- ${name}:begin -->\n`;
  const end = `<!-- ${name}:end -->`;
  const starts = text.split(begin).length - 1;
  const ends = text.split(end).length - 1;
  if (starts !== 1 || ends !== 1) {
    return { error: `the section ${name} needs one begin marker and one end marker (found ${String(starts)} and ${String(ends)})` };
  }
  const start = text.indexOf(begin) + begin.length;
  const stop = text.indexOf(end);
  if (stop < start) {
    return { error: `the section ${name} ends before it begins` };
  }
  if (text[stop - 1] !== "\n") {
    return { error: `the section ${name}'s end marker is not at the start of a line` };
  }
  return { text: text.slice(start, stop) };
}
