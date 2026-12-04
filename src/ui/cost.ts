import { clamp, type Thinking } from '../models.ts';
import type { ImportPreview, Offered, Params } from '../protocol.ts';

/** What an import would cost, with no DOM: how many summaries the model writes for it, and what they come to in dollars by
 * the model's price in Pi's catalog, as a range ([ui.md](../../docs/ui.md#import)). The constants were measured: real imports
 * and the compactor's calls of two profiles' months of chat on Claude, and imports into throwaway profiles on OpenAI's and
 * Google's models at each level of thinking, under Pi 1.8.0 and pi-optchat 0.12.9. The midpoint came within 10–19% of what
 * each of those cost. */

type Mode = Params<'importStart'>['mode'];
/** pi-optchat's estimate of one way to import (`ImportEstimate`). From pi-optchat 0.12.10 on it counts the summaries the model
 * writes: of each message too long to be its own line (`longLeaves`) and of each two lines joined (`merges`). Before that, about
 * 72% of all its summaries are written. */
type Estimate = ImportPreview['append'] & { longLeaves?: number; merges?: number };

type Family = 'claude' | 'gemini' | 'openai' | 'other';
const family = ({ provider, id }: Offered): Family =>
  /claude/i.test(id) || provider === 'anthropic' ? 'claude'
  : /gemini/i.test(id) || provider.startsWith('google') ? 'gemini'
  : /gpt|codex|^o\d/i.test(id) || provider.startsWith('openai') ? 'openai' : 'other';

/** The tokens of output a summary takes at each level, thinking included (Pi counts it in the output, and bills it so): a
 * model that thinks little thinks little at any level, and one that thinks a lot gives most of the cost to it. */
const out = (off: number, low: number, medium: number, high: number, xhigh: number, max: number): Record<Thinking, number> => ({ off, minimal: low, low, medium, high, xhigh, max });
const OUT = {
  claude: out(220, 230, 230, 250, 1_100, 5_000), haiku: out(300, 400, 600, 2_500, 10_000, 15_000),
  sol: out(170, 145, 165, 330, 660, 5_100), gpt: out(170, 250, 500, 2_100, 2_400, 5_800),
  flash: out(165, 165, 1_350, 5_800, 10_000, 12_000), gemini: out(165, 1_700, 2_600, 7_300, 12_000, 15_000),
};
const output = (model: Offered, kind: Family) => {
  const { id } = model;
  if (kind === 'claude') return /haiku/i.test(id) ? OUT.haiku : OUT.claude;
  if (kind === 'gemini') return /flash|lite/i.test(id) ? OUT.flash : OUT.gemini;
  return kind === 'openai' && /sol|astra/i.test(id) ? OUT.sol : OUT.gpt;
};

/** How each summary's request is read: the memory's view in front of it, as the compactor sends it (`view` tokens once the
 * view is full), and what share of that the provider reads from its cache (`read`) and writes to it (`write`), the rest new.
 * Claude reads nearly all of it from the cache pi-optchat marks; Gemini half; OpenAI's GPT-6 models almost none, and bill
 * what they miss as written to the cache (`missed`), the rest of the request too. */
const READ: Record<Family, { view: number; read: number; write: number }> = {
  claude: { view: 11_000, read: 0.96, write: 0.04 }, gemini: { view: 7_800, read: 0.5, write: 0 },
  openai: { view: 7_000, read: 0.15, write: 0 }, other: { view: 8_000, read: 0.5, write: 0 },
};
const MISSED = { view: 7_000, read: 0.05, write: 0.95 };
/** What each summary sends besides the view: the compactor's prompt and the two lines it joins. */
const ASK = 700;
/** How many messages fill the view: until then it is shorter. */
const FILL = 100;
/** The view's average share of a full one while the memory grows from `from` messages to `to`. */
function filling(from: number, to: number) {
  const filled = (m: number) => m <= FILL ? m * m / (2 * FILL) : m - FILL / 2;
  return to > from ? (filled(to) - filled(from)) / (to - from) : 1;
}

/** How many summaries a model writes for an import: all but those of the short messages, which are their own line. */
export function written(preview: ImportPreview, mode: Mode) {
  const { summaries, longLeaves, merges }: Estimate = preview[mode];
  return longLeaves !== undefined && merges !== undefined ? longLeaves + merges : Math.round(summaries * 0.72);
}

/** What an import through `model` at `thinking` would cost in dollars, as a low and a high end, or nothing for a model Pi has
 * no price of. The range is wider for a model that thinks hard, which some summaries make think far longer than others. */
export function cost(preview: ImportPreview, mode: Mode, model: Offered | undefined, thinking: Thinking): [low: number, high: number] | undefined {
  const price = model?.cost;
  if (!model || !price || !price.input && !price.output) return undefined;
  const kind = family(model), level = clamp(model.levels, thinking), calls = written(preview, mode);
  const missed = kind === 'openai' && price.cacheWrite > 0, { view, read, write } = missed ? MISSED : READ[kind];
  const total = preview.memory.messages + preview.added + preview.conversations;
  const viewed = calls * view * filling(mode === 'append' ? preview.memory.messages : 0, total);
  const fresh = preview[mode].tokens + calls * ASK;
  // A provider with no price for its cache charges it as new input.
  const dollars = (viewed * (1 - read - write) * price.input + viewed * read * (price.cacheRead || price.input) + viewed * write * (price.cacheWrite || price.input)
    + fresh * (missed ? price.cacheWrite : price.input) + calls * output(model, kind)[level] * price.output) / 1e6;
  const spread = (kind === 'claude' ? 0.2 : 0.25) + (level === 'xhigh' || level === 'max' ? 0.15 : 0);
  return [dollars * (1 - spread), dollars * (1 + spread)];
}

/** A range of dollars as the page says it: rounded to what the larger end is worth saying to, so `~$7–$10`, `~$0.40–$0.65`,
 * or under ten cents for one that costs next to nothing. */
export function dollars([low, high]: [number, number]) {
  if (high < 0.1) return 'under $0.10';
  const step = high < 1 ? 0.05 : high < 10 ? 0.1 : high < 100 ? 1 : high < 1_000 ? 10 : 100;
  const said = (n: number) => `$${(Math.round(n / step) * step).toLocaleString('en-US', { minimumFractionDigits: step < 1 ? 2 : 0, maximumFractionDigits: step < 1 ? 2 : 0 })}`;
  const [from, to] = [said(Math.max(low, step)), said(high)];
  return from === to ? `~${to}` : `~${from}–${to}`;
}
