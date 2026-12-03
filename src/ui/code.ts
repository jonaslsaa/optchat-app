/** Where a message is code, as Markdown reads it (CommonMark): a name of a skill written there is no skill, and the `/` list
 * offers none there. */

// A fence opens a line with three or more backticks or tildes, up to three spaces in (a backtick fence has no backtick in its
// info string), and is closed by a line of only as many or more of the same; one that is never closed runs to the end.
const OPEN = /^ {0,3}(`{3,}|~{3,})(.*)$/, CLOSE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/, BLANK = /\n[ \t]*(?:\r?\n|$)/;

/** The stretches of `text` that are code, from where each begins to where it ends: fenced blocks, and code spans (a run of
 * backticks to the next run of as many, over line ends but not a blank line). A run of backticks closed by none is a letter. */
export function code(text: string): [number, number][] {
  const found: [number, number][] = [];
  // The code spans between `from` and `to`, which hold no fence.
  const spans = (from: number, to: number) => {
    const runs = [...text.slice(from, to).matchAll(/`+/g)];
    for (let k = 0; k < runs.length; k++) {
      const open = runs[k], close = runs.findIndex((run, m) => m > k && run[0].length === open[0].length);
      if (close < 0 || BLANK.test(text.slice(from + open.index, from + runs[close].index))) continue;
      found.push([from + open.index, from + runs[close].index + runs[close][0].length]);
      k = close;
    }
  };
  let fence: { mark: string; from: number } | undefined, prose = 0, at = 0;
  for (const line of text.split('\n')) {
    const end = at + line.length, bare = line.replace(/\r$/, '');
    if (fence) {
      const close = CLOSE.exec(bare)?.[1];
      if (close && close[0] === fence.mark[0] && close.length >= fence.mark.length) { found.push([fence.from, end]); fence = undefined; prose = end; }
    } else {
      const open = OPEN.exec(bare);
      if (open && !(open[1][0] === '`' && open[2].includes('`'))) { spans(prose, at); fence = { mark: open[1], from: at }; }
    }
    at = end + 1;
  }
  if (fence) found.push([fence.from, text.length]);
  else spans(prose, text.length);
  return found.sort(([a], [b]) => a - b);
}
/** Whether `index` is in one of the stretches of code `code` found. */
export const inCode = (ranges: readonly [number, number][], index: number) => ranges.some(([from, to]) => index >= from && index < to);
/** Whether what is at `index` in `text` is code, or is being typed as code: after a run of backticks in its paragraph that
 * nothing closes (yet). */
export function coded(text: string, index: number) {
  const ranges = code(text);
  if (inCode(ranges, index)) return true;
  const paragraph = Math.max(0, ...[...text.slice(0, index).matchAll(/\n[ \t]*\r?\n/g)].map(blank => blank.index + blank[0].length));
  return [...text.slice(paragraph, index).matchAll(/`+/g)].some(run => !inCode(ranges, paragraph + run.index));
}
