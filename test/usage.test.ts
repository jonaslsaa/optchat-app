// The ledger's "Today" is by the clock on the wall, and the terminal's lines below were taken in UTC.
process.env.TZ = 'UTC';
import assert from 'node:assert/strict';
import { copyFileSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { connect } from '../src/client.ts';
import { startServer } from '../src/server/server.ts';
import { usage } from '../src/server/usage.ts';
import { App } from '../src/ui/store.ts';
import type { Limits } from '../src/protocol.ts';
import { ago, breakdown, chart, headline, limits, short } from '../src/ui/usage.ts';
import { createProfile, temporaryHome } from './support.ts';

const home = temporaryHome(), NOW = Date.UTC(2026, 10, 16, 12);
/** A ledger as pi-optchat writes one (`test/usage.jsonl`): every role, a record from before providers and sessions were
 * kept, two lines that cannot be read and an answer that was logged twice. */
const work = createProfile(home, 'work'), ledger = join(work, 'usage.jsonl');
copyFileSync(join(import.meta.dirname, 'usage.jsonl'), ledger);
/** What pi-optchat's own usage page said of that ledger at `NOW`, for each range (`test/usage-terminal.txt`): the lines
 * of `/optchat usage` in pi-optchat 0.11.13, 100 columns wide, without their colours. */
const terminal = Object.fromEntries(readFileSync(join(import.meta.dirname, 'usage-terminal.txt'), 'utf8').split(/^# /m).slice(1).map(block => {
  const [range, , , said, , , ...rest] = block.split('\n'), rows = rest.slice(0, rest.indexOf('')), warnings = rest.slice(rows.length + 2).filter(Boolean);
  return [range, { said, rows: rows.map(row => row.trim().split(/\s{2,}/)), warnings }];
}));

test('the page says what /optchat usage says in a terminal, for each range', () => {
  for (const [range, { said, rows, warnings }] of Object.entries(terminal)) {
    const read = usage(work, range, NOW);
    assert.equal(headline(read), said, range);
    // The terminal names a role on the first of its lines, and has no line for the role itself.
    assert.deepEqual(breakdown(read).flatMap(role => role.models.map(({ model, cost, share, out, cached }, index) => [...index ? [] : [role.short], model, cost, share, out, cached])), rows, range);
    assert.deepEqual(read.warnings, warnings, range);
  }
  assert.deepEqual(Object.keys(terminal), usage(work, undefined, NOW).ranges, 'and those are all the ranges there are');
  assert.equal(usage(work, undefined, NOW).range, 'Today');
  assert.deepEqual([999, 999.5, 12_345, 164_400, 999_950, 2_449_000].map(short), ['999', '1k', '12.3k', '164k', '1M', '2.4M']);
});

test('the bars cover the range from its first spending to now, add up to its total, and a role\'s line to its models\'', () => {
  const cost = (bar: { cost: Record<string, number> }) => Object.values(bar.cost).reduce((a, b) => a + b, 0);
  for (const [range, step, count] of [['Last hour', 'minutes', 9], ['Today', 'hour', 10], ['Last 7 days', 'day', 7], ['All time', 'day', 21]] as const) {
    const read = usage(work, range, NOW);
    assert.deepEqual([read.step, read.bars.length], [step, count], range);
    assert.ok(Math.abs(read.bars.reduce((sum, bar) => sum + cost(bar), 0) - read.usage.cost.total) < 1e-9, range);
    assert.equal(read.bars.reduce((sum, bar) => sum + bar.tokens, 0), read.usage.totalTokens, range);
  }
  const today = usage(work, 'Today', NOW), drawn = chart(today, 'en-GB', 'UTC');
  assert.deepEqual(today.bars.map(bar => bar.start.slice(11, 16)), ['03:00', '04:00', '05:00', '06:00', '07:00', '08:00', '09:00', '10:00', '11:00', '12:00']);
  assert.deepEqual(today.bars.map(bar => Object.entries(bar.cost).filter(([, spent]) => spent > 0).map(([role]) => role)), [['compactor'], ['subagent'], [], [], ['subagent'], [], [], [], ['main', 'subagent', 'compactor'], []]);
  // Over a round scale, $1 for a tallest of $0.80, with a line at each half dollar; the axis names the first, middle and last bar.
  assert.deepEqual([drawn.ends, drawn.peak, drawn.lines, drawn.axis.map(tick => tick.label), drawn.bars[8].height.toFixed(2), drawn.bars[9].height], [['03:00', '12:00'], '$0.80', [{ at: 0.5, mark: '$0.50' }, { at: 1, mark: '$1' }], ['03:00', '07:00', '12:00'], '0.80', 0]);
  // A bar pointed at says the hour it covers, what it cost in all and by role, and its tokens.
  assert.deepEqual([drawn.bars[8].span, drawn.bars[8].cost, drawn.bars[8].tokens, drawn.bars[8].parts.map(part => `${part.name} ${part.cost}`)], ['11:00–12:00', '$0.80', '503k tokens', ['Main chat $0.31', 'Subagents $0.46', 'Compactor $0.02']]);
  assert.equal(drawn.bars[9].text, '12:00–13:00: $0.00, 0 tokens');
  // Bars of hours that go past midnight say the day, and longer ones the day alone.
  const nothing = { tokens: 0, cost: { main: 0, subagent: 0, compactor: 0, import: 0 } };
  assert.deepEqual(chart({ step: 'hour', bars: [{ start: '2026-11-16T23:00:00.000Z', ...nothing }, { start: '2026-11-17T00:00:00.000Z', ...nothing }] }, 'en-GB', 'UTC').ends, ['16 Nov, 23:00', '17 Nov, 00:00']);
  const all = chart(usage(work, 'All time', NOW), 'en-GB', 'UTC');
  assert.deepEqual([all.ends, all.bars[0].span, all.lines.map(line => line.mark)], [['27 Oct', '16 Nov'], 'Tue 27 Oct', ['$2', '$4', '$6']]);
  // The night the clocks go back an hour comes twice (here 01:00 to 02:00 in New York, at 05:00 and at 06:00 UTC): the bars go on
  // through both, five minutes each, and an answer in the second is in its own bar, not in the first hour's.
  const night = createProfile(home, 'night'), at = (time: string) => `2026-11-01T${time}:00.000Z`;
  const spent = (date: string) => `${JSON.stringify({ date, role: 'main', model: 'claude-opus-5-5', usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 1, cacheRead: 0, cacheWrite: 0, total: 1 } } })}\n`;
  writeFileSync(join(night, 'usage.jsonl'), [at('05:50'), at('06:35')].map(spent).join(''));
  process.env.TZ = 'America/New_York';
  try {
    assert.deepEqual(usage(night, 'Last hour', Date.parse(at('06:45'))).bars.map(bar => [bar.start.slice(11, 16), bar.tokens]),
      [['05:50', 2], ...['05:55', '06:00', '06:05', '06:10', '06:15', '06:20', '06:25', '06:30'].map(time => [time, 0]), ['06:35', 2], ['06:40', 0], ['06:45', 0]]);
    // Where the clocks go forward at midnight (Santiago, 6 September) that day begins at one, and the next at midnight again:
    // an answer half an hour into the 7th is the 7th's.
    process.env.TZ = 'America/Santiago';
    const spring = createProfile(home, 'spring');
    writeFileSync(join(spring, 'usage.jsonl'), ['2026-09-04T16:00:00.000Z', '2026-09-07T03:30:00.000Z'].map(spent).join(''));
    assert.deepEqual(usage(spring, 'Last 7 days', Date.parse('2026-09-08T12:00:00.000Z')).bars.map(bar => [bar.start.slice(5, 16), bar.tokens]), [['09-04T04:00', 2], ['09-05T04:00', 0], ['09-06T04:00', 0], ['09-07T03:00', 2], ['09-08T03:00', 0]]);
  } finally { process.env.TZ = 'UTC'; }
  const [main, subagents] = breakdown(today);
  assert.deepEqual([main.name, main.cost, main.share, main.out, main.cached, subagents.name, subagents.cost, subagents.share, subagents.out, subagents.cached], ['Main chat', '$0.31', '34%', '3.9k', '98%', 'Subagents', '$0.55', '60%', '11.8k', '90%']);
});

test('the scale of the bars is a cent apart at the least, with a top at or over the peak', () => {
  const scaled = (main: number) => {
    const { lines, bars } = chart({ step: 'day', bars: [{ start: '2026-11-16T00:00:00.000Z', tokens: 1, cost: { main, subagent: 0, compactor: 0, import: 0 } }] }, 'en-GB', 'UTC');
    return [lines.map(line => `${line.mark}@${line.at}`), Number(bars[0].height.toFixed(3))];
  };
  // A third of a cent stands under one line of a cent, and a cent is that line; more is under lines 1, 2 or 5 of a power of ten apart.
  assert.deepEqual(scaled(0.003), [['$0.01@1'], 0.3]);
  assert.deepEqual(scaled(0.01), [['$0.01@1'], 1]);
  assert.deepEqual(scaled(0.07), [['$0.05@0.5', '$0.10@1'], 0.7]);
  assert.deepEqual(scaled(0.8), [['$0.50@0.5', '$1@1'], 0.8]);
});

test('the server reads a profile\'s ledger without writing to it, and the page keeps what it said', { timeout: 30_000 }, async t => {
  createProfile(home, 'new');
  const server = await startServer({ home, cwd: home, now: () => NOW }), client = await connect(server.url), before = [readFileSync(ledger, 'utf8'), statSync(ledger).mtimeMs];
  t.after(async () => { client.close(); await server.close(); });
  const week = await client.request('usage', { profile: 'work', range: 'Last 7 days' });
  assert.deepEqual(week, usage(work, 'Last 7 days', NOW));
  assert.equal(headline(week), terminal['Last 7 days'].said);
  // A profile that has used nothing yet, which has no ledger.
  const none = await client.request('usage', { profile: 'new' });
  assert.deepEqual([none.range, none.usage.totalTokens, none.cached, none.roles, none.bars, none.warnings], ['Today', 0, 0, [], [], []]);
  await assert.rejects(client.request('usage', { profile: 'work', range: 'This session' }), /^Error: No usage range named This session: there are Last hour, Today, Last 7 days, All time\.$/);
  await assert.rejects(client.request('usage', { profile: 'nobody' }), /No profile named nobody\./);
  assert.deepEqual([readFileSync(ledger, 'utf8'), statSync(ledger).mtimeMs], before);

  const app = new App({ storage: () => ({ getItem: () => null, setItem: () => {} }) });
  t.after(() => app.close());
  await app.start(server.url);
  await app.readUsage('work', 'All time');
  assert.equal(headline(app.state.usage.work), terminal['All time'].said);
});

test('a subscription\'s limits are shown as pi-optchat saved them: how much is left, when they reset, how old, and what has to be said', async t => {
  // What pi-optchat saved from a real answer of Anthropic's: past the five hours, and let through as extra usage.
  const saved = { at: '2026-11-16T13:12:51.000Z', overage: true, limits: [
    { window: '5h' as const, used: 1.01, resets: '2026-11-16T16:30:00.000Z', reached: true },
    { window: '7d' as const, used: 0.4, resets: '2026-11-20T04:00:00.000Z', reached: false },
  ] };
  const at = (time: string) => Date.parse(`2026-11-${time}:00.000Z`), words = (snapshot: Limits, now: number) => limits(snapshot, now, 'en-GB', 'UTC');
  const limited = createProfile(home, 'limited'), server = await startServer({ home, cwd: home, now: () => NOW }), client = await connect(server.url);
  t.after(async () => { client.close(); await server.close(); });
  assert.equal((await client.request('usage', { profile: 'limited' })).limits, undefined, 'none saved yet');
  writeFileSync(join(limited, 'limits.json'), JSON.stringify(saved));
  assert.deepEqual((await client.request('usage', { profile: 'limited', range: 'All time' })).limits, saved, 'whatever the range');
  writeFileSync(join(limited, 'limits.json'), '{"at":"2026');
  assert.equal((await client.request('usage', { profile: 'limited' })).limits, undefined, 'a file that is not one is none, not an error');

  assert.deepEqual(words(saved, at('16T13:16')), { age: 'As of 3 min ago', notes: ['Past the 5-hour limit: running on extra usage until it resets 16:30.'], rows: [
    { ...saved.limits[0], name: '5-hour limit', noun: '5-hour limit', reset: false, fill: 0, left: '0% left', out: 'extra', text: 'resets 16:30' },
    { ...saved.limits[1], name: 'Weekly limit', noun: 'weekly limit', reset: false, fill: 60, left: '60% left', out: undefined, text: 'resets 20 Nov, 04:00' },
  ] });
  // Without extra usage a reached limit refuses requests, and says nothing more with that: the count is from before it.
  const near = { ...saved, overage: false, limits: [{ ...saved.limits[0], used: 0.98, reached: false }, saved.limits[1]] }, refused = '2026-11-16T13:20:00.000Z';
  assert.deepEqual(words({ ...near, limits: [saved.limits[0], saved.limits[1]] }, at('16T13:16')).notes, ['The 5-hour limit is reached: it resets 16:30.']);
  assert.deepEqual(words(near, at('16T13:21')).notes, []);
  assert.deepEqual(words({ ...saved, limits: [{ ...saved.limits[0], used: 0.5, reached: false }, saved.limits[1]] }, at('16T13:16')).notes, ['Running on extra usage.']);
  // What is left rounding to none is not a window that is out: the provider's word and the whole of it used are.
  const edge = words({ ...near, limits: [{ ...saved.limits[0], used: 0.996, reached: false }, saved.limits[1]] }, at('16T13:16'));
  assert.deepEqual([edge.notes, edge.rows[0].left, edge.rows[0].out], [[], '<1% left', undefined]);
  // A refusal is said alone, with the fullest window as it was: what else was counted (extra usage, reached) is from before it.
  assert.deepEqual(words({ ...near, refused }, at('16T13:21')).notes, ['A request was refused for a rate limit at 13:20. The 5-hour limit had 2% left and resets 16:30.']);
  assert.deepEqual(words({ ...saved, refused }, at('16T13:21')).notes, ['A request was refused for a rate limit at 13:20. The 5-hour limit had 0% left and resets 16:30.'], 'not also "running on extra usage"');
  // A refusal after the window began again is not that window's, and is still said.
  assert.deepEqual(words({ ...near, refused: '2026-11-16T17:20:00.000Z' }, at('16T17:21')).notes, ['A request was refused for a rate limit at 17:20.']);
  // Once a window has begun again its count is gone, and so is what was said of it.
  const later = words(saved, at('16T17:00'));
  assert.deepEqual([later.age, later.notes, later.rows.map(row => [row.fill, row.left, row.text])], ['As of 3 h ago', [], [[undefined, undefined, 'Reset 16:30, not counted since'], [60, '60% left', 'resets 20 Nov, 04:00']]]);
  const gone = words({ ...saved, refused }, at('21T09:00'));
  assert.deepEqual([gone.age, gone.notes, gone.rows.map(row => row.text)], ['As of 4 days ago', ['A request was refused for a rate limit at 16 Nov, 13:20. The 5-hour limit had 0% left and reset 16 Nov, 16:30.'], ['Reset 16 Nov, 16:30, not counted since', 'Reset 20 Nov, 04:00, not counted since']]);
  // An account on a monthly spending cap alone: what the month may still spend, and whether requests are billed as extra usage
  // now, which the provider says apart from it.
  const spend = { at: saved.at, overage: true, limits: [{ window: 'overage' as const, used: 0.06, resets: '2027-01-01T00:00:00.000Z', reached: false }] };
  writeFileSync(join(limited, 'limits.json'), JSON.stringify(spend));
  assert.deepEqual((await client.request('usage', { profile: 'limited' })).limits, spend, 'server reads an overage-only snapshot');
  const mixed = { ...saved, limits: [...saved.limits, spend.limits[0]] };
  writeFileSync(join(limited, 'limits.json'), JSON.stringify(mixed));
  assert.deepEqual((await client.request('usage', { profile: 'limited' })).limits, mixed, 'server reads a mixed snapshot');
  assert.deepEqual(words(spend, at('16T13:16')), { age: 'As of 3 min ago', notes: ['Running on extra usage.'], rows: [
    { ...spend.limits[0], name: 'Monthly spend', noun: 'monthly spend limit', reset: false, fill: 94, left: '94% left', out: undefined, text: 'resets 1 Jan, 00:00' },
  ] });
  assert.deepEqual(words({ ...spend, overage: false }, at('16T13:16')).notes, []);
  // Past the monthly spend there is no extra usage left to run on: every window that is out is only reached.
  const spent = words({ ...saved, limits: [...saved.limits, { ...spend.limits[0], used: 1, reached: true }] }, at('16T13:16'));
  assert.deepEqual([spent.notes, spent.rows.map(row => row.out)], [['The 5-hour limit is reached: it resets 16:30.', 'The monthly spend limit is reached: it resets 1 Jan, 00:00.'], ['reached', undefined, 'reached']]);
  assert.deepEqual([0, 59_000, 60_000, 3_599_000, 3_600_000, 86_400_000, 172_800_000].map(ago), ['just now', 'just now', '1 min ago', '59 min ago', '1 h ago', '1 day ago', '2 days ago']);
});
