import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ImportPreview, Offered } from '../src/protocol.ts';
import { cost, dollars } from '../src/ui/cost.ts';

// Prices as Pi 1.8.0's catalog has them, in dollars per million tokens.
const ALL: Offered['levels'] = ['low', 'medium', 'high', 'xhigh', 'max'];
const sonnet: Offered = { provider: 'anthropic', id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5', levels: ALL, cost: { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 } };
const haiku: Offered = { provider: 'anthropic', id: 'claude-haiku-5-5', name: 'Claude Haiku 5.5', levels: ['off', ...ALL], cost: { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 } };
const flash: Offered = { provider: 'github-copilot', id: 'gemini-3.8-flash', name: 'Gemini 3.8 Flash', levels: ['low', 'medium', 'high'], cost: { input: 0.75, output: 3.75, cacheRead: 0.075, cacheWrite: 0 } };
const neon: Offered = { provider: 'github-copilot', id: 'gemini-4-neon', name: 'Gemini 4 Neon', levels: ['low', 'medium', 'high', 'xhigh'], cost: { input: 3, output: 15, cacheRead: 0.15, cacheWrite: 0 } };
const sol: Offered = { provider: 'github-copilot', id: 'gpt-6.2-sol', name: 'GPT-6.2 Sol', levels: ALL, cost: { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 } };
const luna: Offered = { provider: 'github-copilot', id: 'gpt-6-luna', name: 'GPT-6 Luna', levels: ['off', ...ALL], cost: { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 } };
const codex: Offered = { provider: 'github-copilot', id: 'gpt-5.3-codex', name: 'GPT-5.3 Codex', levels: ['low', 'medium', 'high', 'xhigh'], cost: { input: 1.75, output: 14, cacheRead: 0.175, cacheWrite: 0 } };

/** A preview of `added` messages in one conversation, onto a memory of `messages`, with the estimate pi-optchat gave each way. */
const preview = (added: number, messages: number, estimate: { summaries: number; tokens: number; longLeaves: number; merges: number }): ImportPreview =>
  ({ conversations: 1, added: added - 1, skipped: 0, warnings: [], memory: { messages, summaries: 0 }, append: { bytes: 4 * estimate.tokens, ...estimate }, rebuild: { bytes: 4 * estimate.tokens, ...estimate } });
const middle = (range?: [number, number]) => { assert.ok(range); return (range[0] + range[1]) / 2; };
const near = (range: [number, number] | undefined, actual: number, within: number) => {
  const off = middle(range) / actual - 1;
  assert.ok(Math.abs(off) <= within, `${middle(range).toFixed(3)} is ${(100 * off).toFixed(1)}% off ${actual}`);
  assert.ok(range && range[0] <= actual && actual <= range[1], `${actual} is outside ${range}`);
};

test('an import costs what the imports and compactor runs it was measured against cost, within their spread', () => {
  // Two profiles' months of compactor calls on Sonnet 5.5 at medium: a join for every message but one, and the long messages
  // as many as the ledgers have calls besides (about 44% of them).
  near(cost(preview(10_966, 0, { summaries: 21_932, tokens: 4_210_000, longLeaves: 4_826, merges: 10_965 }), 'rebuild', sonnet, 'medium'), 99.12, 0.05);
  near(cost(preview(10_665, 0, { summaries: 21_330, tokens: 5_080_000, longLeaves: 4_694, merges: 10_664 }), 'rebuild', sonnet, 'medium'), 110.46, 0.12);
  // 160 messages rebuilt, half of them long, and 40 more appended to them: the view still fills in the one, not in the other.
  const rebuilt = preview(160, 0, { summaries: 318, tokens: 31_938, longLeaves: 80, merges: 158 }), appended = preview(40, 160, { summaries: 79, tokens: 8_124, longLeaves: 20, merges: 39 });
  near(cost(rebuilt, 'rebuild', flash, 'medium'), 1.91, 0.1);
  near(cost(rebuilt, 'rebuild', luna, 'medium'), 0.251, 0.15);
  near(cost(appended, 'append', sol, 'medium'), 1.044, 0.2);
  near(cost(appended, 'append', neon, 'medium'), 2.77, 0.2);
  near(cost(appended, 'append', codex, 'medium'), 1.337, 0.2);
});

test('the cost follows how hard the model thinks, at a level it has, and a model with no price has none', () => {
  const pick = preview(1000, 0, { summaries: 2000, tokens: 250_000, longLeaves: 500, merges: 999 });
  // Sonnet thinks about as much up to high; Haiku and Gemini think far more as the level goes up, and that is most of what they cost.
  assert.ok(middle(cost(pick, 'append', sonnet, 'high')) / middle(cost(pick, 'append', sonnet, 'low')) < 1.1);
  assert.ok(middle(cost(pick, 'append', haiku, 'high')) / middle(cost(pick, 'append', haiku, 'low')) > 3);
  assert.ok(middle(cost(pick, 'append', neon, 'high')) > 2 * middle(cost(pick, 'append', neon, 'low')));
  // A level the model has not got is the one it takes: Sonnet runs `off` as low, Gemini 3.8 Flash `max` as high.
  assert.deepEqual(cost(pick, 'append', sonnet, 'off'), cost(pick, 'append', sonnet, 'low'));
  assert.deepEqual(cost(pick, 'append', flash, 'max'), cost(pick, 'append', flash, 'high'));
  // Thinking hard is wider: some summaries make the model think far longer than others.
  const [low, high] = cost(pick, 'append', sonnet, 'xhigh') ?? [0, 0];
  assert.ok(high / low > 2);
  for (const model of [{ ...sonnet, cost: undefined }, { ...sonnet, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }, undefined])
    assert.equal(cost(pick, 'append', model, 'medium'), undefined);
  // A model of no family it knows, with no price for a cache, costs something still.
  const priced = { name: 'A model', levels: ['off'], cost: { input: 1, output: 3, cacheRead: 0, cacheWrite: 0 } } satisfies Partial<Offered>;
  assert.ok(middle(cost(pick, 'append', { ...priced, provider: 'mistral', id: 'large' }, 'off')) > 0);
  // OpenAI's o-models are OpenAI's through another provider too.
  assert.deepEqual(cost(pick, 'append', { ...priced, provider: 'openrouter', id: 'openai/o3' }, 'off'), cost(pick, 'append', { ...priced, provider: 'openai', id: 'o3' }, 'off'));
  assert.notDeepEqual(cost(pick, 'append', { ...priced, provider: 'openrouter', id: 'openai/o3' }, 'off'), cost(pick, 'append', { ...priced, provider: 'mistral', id: 'large' }, 'off'));
  // Short messages onto a memory, each its own line and joining none, have nothing to summarize, so nothing to pay.
  assert.deepEqual(cost(preview(3, 4, { summaries: 3, tokens: 900, longLeaves: 0, merges: 0 }), 'append', sonnet, 'medium'), [0, 0]);
});

test('dollars are said as a range rounded to what the larger end is worth', () => {
  assert.equal(dollars([6.8, 10.2]), '~$7–$10');
  assert.equal(dollars([0.375, 0.625]), '~$0.40–$0.65');
  assert.equal(dollars([1.41, 2.36]), '~$1.40–$2.40');
  assert.equal(dollars([80, 120]), '~$80–$120');
  assert.equal(dollars([1240, 1860]), '~$1,200–$1,900');
  assert.equal(dollars([0.01, 0.04]), 'under $0.10');
  assert.equal(dollars([0.02, 0.11]), '~$0.05–$0.10');
  assert.equal(dollars([0.98, 1.02]), '~$1.00');
});
