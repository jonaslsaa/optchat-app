import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ImportPreview } from '../src/protocol.ts';
import { asks, chosen, key, modes, picked, priced, projects, summary, together, toggled, type Scans, type Through } from '../src/ui/imports.ts';

const now = Date.UTC(2026, 10, 17), day = 86_400_000;
const found = (id: string, project: string, ago: number, title = `talk ${id}`) => ({ id, title, project, date: new Date(now - ago * day).toISOString(), size: 1000 });
const scans: Scans = {
  claude: { found: [found('a', '~/code/app', 1), found('b', '~/code/app', 40, 'the CSV export'), found('c', '~/code/app', 400), found('d', '~/notes', 2)], warnings: [] },
  codex: { found: [found('a', '~/code/app', 5), found('e', '~/code/app', 6)], warnings: [] },
  pi: { error: 'unreadable' },
};

test('projects are each source\'s own, busiest first, and hold only what is in the range', () => {
  assert.deepEqual(projects(scans, ['claude', 'codex'], 'All', now).map(p => [p.source, p.project, p.conversations.length]),
    [['claude', '~/code/app', 3], ['codex', '~/code/app', 2], ['claude', '~/notes', 1]]);
  assert.deepEqual(projects(scans, ['claude'], '30 days', now).map(p => [p.project, p.conversations.map(c => c.id)]), [['~/code/app', ['a']], ['~/notes', ['d']]]);
  // The filter keeps a project by its name with all of it, or by the titles that have the text, with only those.
  assert.deepEqual(projects(scans, ['claude'], 'All', now, 'csv').map(p => p.conversations.map(c => c.id)), [['b']]);
  assert.deepEqual(projects(scans, ['claude'], 'All', now, 'NOTES').map(p => p.project), ['~/notes']);
  assert.deepEqual(projects(scans, ['pi'], 'All', now), []);
});

test('a pick is what was ticked of the chosen sources in the range; the filter only hides', () => {
  const app = projects(scans, ['claude'], 'A year', now, 'code/app');
  let picks = toggled(app, new Set());
  assert.equal(picked(app, picks), 'all');
  assert.deepEqual(chosen(scans, ['claude'], 'A year', now, picks), [{ source: 'claude', id: 'a' }, { source: 'claude', id: 'b' }]);
  // The same id in another source is another conversation.
  assert.deepEqual(chosen(scans, ['claude', 'codex'], 'A year', now, picks).length, 2);
  picks.delete(key('claude', 'a'));
  assert.equal(picked(app, picks), 'some');
  picks = toggled(app, picks);
  assert.equal(picked(app, picks), 'all');
  assert.equal(picked(app, toggled(app, picks)), 'none');
  // A narrower range leaves out what it does not reach, and a wider one brings back only what was ticked.
  assert.deepEqual(chosen(scans, ['claude'], '30 days', now, picks), [{ source: 'claude', id: 'a' }]);
  assert.deepEqual(chosen(scans, ['claude'], 'All', now, picks).map(c => c.id), ['a', 'b']);
  // A source that is not chosen any more brings nothing.
  assert.deepEqual(chosen(scans, [], 'All', now, picks), []);
});

test('select all covers only the visible conversations, even when a title matches part of a project', () => {
  const shown = projects(scans, ['claude', 'codex'], 'A year', now, 'talk');
  const hidden = key('claude', 'b'), picks = new Set([hidden]);
  assert.equal(picked(shown, picks), 'none');
  picks.add(key('claude', 'a'));
  assert.equal(picked(shown, picks), 'some');
  const all = toggled(shown, picks);
  assert.deepEqual(all, new Set([hidden, key('claude', 'a'), key('claude', 'd'), key('codex', 'a'), key('codex', 'e')]));
  assert.equal(picked(shown, all), 'all');
  assert.deepEqual(toggled(shown, all), new Set([hidden]));
});

test('the footer says what is picked and what it costs through the model it runs on', () => {
  const preview: ImportPreview = { conversations: 214, added: 12_960, skipped: 5440, warnings: [], memory: { messages: 10, summaries: 9 }, append: { tokens: 3_000_000, summaries: 26_000, bytes: 12_000_000, longLeaves: 5_800, merges: 12_920 }, rebuild: { tokens: 3_100_000, summaries: 26_020, bytes: 12_400_000, longLeaves: 5_810, merges: 12_930 } };
  const sonnet: Through = { name: 'Sonnet 5.5', thinking: 'medium', model: { provider: 'anthropic', id: 'claude-sonnet-5-5', name: 'Sonnet 5.5', levels: ['low', 'medium', 'high'], cost: { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 } } };
  assert.deepEqual(summary(0, undefined, 'append', sonnet), ['Nothing picked yet']);
  assert.deepEqual(summary(214, undefined, 'append', sonnet), ['214 picked', 'Counting…']);
  assert.deepEqual(summary(214, preview, 'append', sonnet), ['214 conversations', '12,960 new messages', '5,440 duplicates skipped', '~$90–$140 with Sonnet 5.5']);
  // A model Pi has no price of says how many summaries it writes.
  assert.equal(summary(214, preview, 'rebuild', { ...sonnet, model: undefined }).at(-1), 'about 18.7k summaries with Sonnet 5.5', 'the estimate is the way picked');
  assert.deepEqual(summary(1, { ...preview, conversations: 1, added: 0, skipped: 3 }, 'append', sonnet), ['1 conversation', '0 new messages', '3 duplicates skipped']);
  // Only a memory that has messages is asked how the history joins them: not with nothing picked, and not a new profile's.
  assert.deepEqual([asks(undefined), asks({ ...preview, memory: { messages: 0, summaries: 0 } }), asks(preview)], [false, false, true]);
  // Each way it can join a memory says what it costs, by its own estimate.
  assert.deepEqual(modes(preview, { ...sonnet, model: undefined }).map(m => [m.mode, m.line.split(' · ')[1]]), [['append', 'about 18.7k summaries'], ['rebuild', 'about 18.7k summaries']]);
  assert.equal(modes(preview, sonnet)[1].line.split(' · ')[1], '~$90–$140');
  // Under it, what the dollars are, or that a model Pi has no price of is not free.
  assert.equal(priced(preview, sonnet), 'Estimated at API prices, not your subscription bill.');
  assert.equal(priced(preview, { ...sonnet, model: undefined }), 'Pi lists no price for Sonnet 5.5, so its cost is not known.');
  assert.equal(priced({ ...preview, added: 0 }, sonnet), undefined);
});


test('identical project and conversation ids on two machines stay independently selectable', () => {
  const machine = { id: 'lab', profiles: [], host: 'lab' }, row = found('same', '/app', 3);
  const empty = { found: [], warnings: [] };
  const both = together({ codex: { found: [row], warnings: [] } }, [machine], {
    lab: { scans: { codex: { found: [{ ...row, machine: 'lab' }], warnings: [] }, claude: empty, 'claude-memory': empty, pi: empty } },
  });
  const rows = projects(both, ['codex'], 'All', now);
  assert.equal(rows.length, 2);
  const picks = toggled(rows.filter(r => r.machine), new Set());
  assert.equal(picked(rows, picks), 'some');
  assert.deepEqual(chosen(both, ['codex'], 'All', now, picks), [{ id: 'same', source: 'codex', machine: 'lab' }]);
  assert.equal(chosen(both, ['codex'], 'All', now, toggled(rows, picks)).length, 2);
});
