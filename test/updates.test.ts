import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Setup } from '../src/protocol.ts';
import { summary, updates } from '../src/ui/updates.ts';

const fine = { state: 'ok', version: '1.6.0', checked: true } as const, login: Setup['login'] = { state: 'ok', providers: ['anthropic'] };

test('what can be updated now is what the app can change: a pi-optchat that is a folder of yours is only told of', () => {
  const setup: Setup = {
    pi: { state: 'ok', version: '1.5.2', latest: '1.6.0', checked: true, installable: true, command: 'pi update self' },
    optchat: { state: 'ok', version: '0.12.2', latest: '0.12.8', checked: true, message: 'A folder of yours: update it there.' },
    login,
  };
  const { lines, available, installs } = updates({ setup });
  assert.deepEqual(lines.map(({ name, says, action }) => [name, says, action?.kind]), [['Pi', '1.5.2 → 1.6.0', 'install'], ['pi-optchat', '0.12.2 · 0.12.8 is out', undefined]]);
  assert.equal(lines[1].note, 'A folder of yours: update it there.');
  assert.deepEqual({ available, installs }, { available: 1, installs: true });
  assert.equal(summary(updates({ setup })), 'Updates: 1 available');
  // From npm, it is one more, and Update all does both.
  assert.partialDeepStrictEqual(updates({ setup: { ...setup, optchat: { ...setup.optchat, installable: true } } }), { available: 2, all: 2 });
});

test('up to date is said only once the app has heard what is out', () => {
  const unheard = updates({ setup: { pi: { state: 'ok', version: '1.6.0' }, optchat: { state: 'ok', version: '0.12.8' }, login } });
  assert.deepEqual(unheard.lines.map(line => line.says), ['1.6.0 · not checked yet', '0.12.8 · not checked yet']);
  assert.equal(updates({ setup: { pi: fine, optchat: fine, login } }).lines[0].says, '1.6.0 · Up to date');
});

test('an install under way holds its line and Update all, and one that failed says why and can be tried again', () => {
  const pi = { state: 'ok', version: '1.5.2', latest: '1.6.0', checked: true, installable: true } as const, optchat = { ...pi, version: '0.12.2', latest: '0.12.8' };
  const running = updates({ setup: { pi, optchat, login, job: { what: 'pi', state: 'running', line: 'added 12 packages' } } });
  // Pi waits; Update all still counts both (it stays where it is, held, while `installing`), and only pi-optchat is available.
  assert.partialDeepStrictEqual(running, { busy: true, installing: true, available: 1, all: 2, lines: [{ name: 'Pi', busy: true, note: 'added 12 packages' }, { name: 'pi-optchat', says: '0.12.2 → 0.12.8' }] });
  assert.equal(summary(running), 'Updates: updating…');
  const job = { what: 'pi', state: 'failed', line: 'pi ended with code 1: error: pi cannot self-update this installation.' } as const;
  const failed = updates({ setup: { pi, optchat: fine, login, job } });
  assert.partialDeepStrictEqual(failed, { failed: true, busy: false, lines: [{ failed: true, job, action: { kind: 'install', what: 'pi', label: 'Update' } }] });
  // The mark is the failure's, and so is the name: it says what is still there to do as well.
  assert.equal(summary(failed), 'Updates: one failed, 1 available');
  // Where Update all stopped is said though there is nothing to click there: the Pi it updated cannot list its packages, or
  // has pi-optchat pinned behind what is out.
  const stopped = { what: 'optchat', state: 'failed', line: 'Pi did not list its packages.' } as const;
  for (const optchat of [{ state: 'unknown', message: 'Pi did not list its packages.' }, { state: 'ok', version: '0.12.2', latest: '0.12.8', checked: true }] as const) {
    assert.partialDeepStrictEqual(updates({ setup: { pi: fine, optchat, login, job: stopped } }), { failed: true, available: 0, lines: [{}, { failed: true, note: 'Pi did not list its packages.' }] });
  }
});

test('the app\'s own update is a line where the app updates itself, which Update all does last', () => {
  assert.equal(updates({ setup: { pi: fine, optchat: fine, login } }).lines.some(line => line.name === 'OptChat'), false);
  const ready = updates({ update: { state: 'ready', version: '1.4.0' }, setup: { pi: { ...fine, latest: '1.7.0', installable: true }, optchat: fine, login } });
  assert.partialDeepStrictEqual(ready, { available: 2, installs: true, lines: [{ name: 'OptChat', says: '1.4.0 is ready', action: { kind: 'restart' } }] });
  assert.equal(updates({ update: { state: 'ready', version: '1.4.0' } }).installs, false);
  assert.partialDeepStrictEqual(updates({ update: { state: 'downloading', version: '1.4.0', percent: 40 } }), { busy: true, lines: [{ percent: 40, busy: true }] });
  assert.equal(summary(updates({ update: { state: 'idle', looked: true }, setup: { pi: fine, optchat: fine, login } })), 'Updates');
});

test('the release feed, not the local install, decides remote offers; only actionable ones light the badge', () => {
  const targets = { pi: '1.10.0', optchat: '0.15.3' }, behind = { pi: '1.9.1', optchat: '0.15.2', updatable: true };
  const versions = { lab: behind, offline: behind, checkout: { ...behind, updatable: false }, legacy: { ...behind, oldHelper: true }, current: targets,
    draining: { ...targets, helperPending: true }, running: { ...targets, restart: true }, broken: { ...targets, error: 'Pi failed' } };
  const machines = Object.keys(versions).map(id => ({ id, host: id, profiles: [] }));
  const { available, all, failed, remote } = updates({ setup: { pi: fine, optchat: fine, login, targets }, machines, versions,
    connections: { lab: 'online', offline: 'offline', checkout: 'disconnected', legacy: 'online', draining: 'online' } });
  assert.deepEqual(remote.map(group => group.id), ['lab', 'offline', 'checkout', 'legacy', 'draining', 'running', 'broken']);
  assert.deepEqual(remote.flatMap(group => group.upgrade ?? []), [{ id: 'lab', what: 'all' }, { id: 'checkout', what: 'pi' }]);
  assert.equal(remote[2].items.find(item => item.what === 'optchat')?.manual, true);
  assert.equal(remote[3].oldHelper, true);
  assert.equal(remote[3].available, 0);
  assert.equal(remote[4].helperPending, true);
  assert.equal(remote[4].available, 0);
  assert.deepEqual({ available, all, failed }, { available: 4, all: 3, failed: true });
});
