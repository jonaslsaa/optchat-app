import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Setup } from '../src/protocol.ts';
import { summary, updates } from '../src/ui/updates.ts';

const fine = { state: 'ok', version: '1.6.0' } as const, login: Setup['login'] = { state: 'ok', providers: ['anthropic'] };

test('what can be updated now is what the app can change: a pi-optchat that is a folder of yours is only told of', () => {
  const setup: Setup = {
    pi: { state: 'ok', version: '1.5.2', latest: '1.6.0', installable: true, command: 'pi update self' },
    optchat: { state: 'ok', version: '0.12.2', latest: '0.12.8', message: '0.12.8 is out. This is a folder of yours, so the app leaves it alone: update it there.' },
    login,
  };
  const { lines, available, installs } = updates({ setup });
  assert.deepEqual(lines.map(({ name, says, action }) => [name, says, action?.kind]), [['Pi', '1.5.2 → 1.6.0', 'install'], ['pi-optchat', '0.12.2 · 0.12.8 is out', undefined]]);
  assert.equal(lines[1].note, 'A folder of yours: update it there.');
  assert.deepEqual({ available, installs }, { available: 1, installs: ['pi'] });
  assert.equal(summary(updates({ setup })), 'Updates: 1 available');
  // From npm, it is one more; with two, Update all does both.
  assert.deepEqual(updates({ setup: { ...setup, optchat: { ...setup.optchat, installable: true } } }).installs, ['pi', 'optchat']);
});

test('an install under way takes the buttons away, and one that failed says why and can be tried again', () => {
  const pi = { state: 'ok', version: '1.5.2', latest: '1.6.0', installable: true } as const;
  const running = updates({ setup: { pi, optchat: fine, login, job: { what: 'pi', state: 'running', line: 'added 12 packages' } } });
  assert.partialDeepStrictEqual(running, { busy: true, installing: true, lines: [{ name: 'Pi', busy: true, note: 'added 12 packages' }, { name: 'pi-optchat', says: '1.6.0 · Up to date' }] });
  assert.equal(running.lines[0].action, undefined);
  assert.equal(summary(running), 'Updates: updating…');
  const job = { what: 'pi', state: 'failed', line: 'pi ended with code 1: error: pi cannot self-update this installation.' } as const;
  const failed = updates({ setup: { pi, optchat: fine, login, job } });
  assert.partialDeepStrictEqual(failed, { failed: true, busy: false, lines: [{ failed: true, action: { kind: 'install', what: 'pi', label: 'Update' } }] });
  // Put right another way since (updated in a terminal), it is not said any more.
  assert.partialDeepStrictEqual(updates({ setup: { pi: fine, optchat: fine, login, job } }), { failed: false, lines: [{ says: '1.6.0 · Up to date' }] });
});

test('the app\'s own update is a line where the app updates itself, which Update all does last', () => {
  assert.equal(updates({ setup: { pi: fine, optchat: fine, login } }).lines.some(line => line.name === 'OptChat'), false);
  const ready = updates({ update: { state: 'ready', version: '1.4.0' }, setup: { pi: { ...fine, latest: '1.7.0', installable: true }, optchat: fine, login } });
  assert.partialDeepStrictEqual(ready, { available: 2, installs: ['pi'], lines: [{ name: 'OptChat', says: '1.4.0 is ready', action: { kind: 'restart' } }] });
  assert.partialDeepStrictEqual(updates({ update: { state: 'downloading', version: '1.4.0', percent: 40 } }), { busy: true, lines: [{ percent: 40, busy: true }] });
  assert.equal(summary(updates({ update: { state: 'idle', looked: true }, setup: { pi: fine, optchat: fine, login } })), 'Updates');
});
