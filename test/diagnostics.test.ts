import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cited } from '../src/ui/cite.ts';
import { machineDiagnostic, setupDiagnostic, themeDiagnostic } from '../src/ui/diagnostics.ts';
import { App, askProfile, type State } from '../src/ui/store.ts';
import type { Setup } from '../src/protocol.ts';

const setup: Setup = { pi: { state: 'ok', version: '1.6.0', latest: '1.7.0' }, optchat: { state: 'ok', version: '0.12.8' }, login: { state: 'ok', providers: ['anthropic'] } };

test('only offer a draft where a connected window can run, including before the first message', () => {
  const state: State = { ...new App().state, connection: 'open', profile: 'work', setup, imports: { work: { state: 'idle' } },
    windows: [{ id: 'work/main', role: 'main', status: 'stopped', profile: 'work', seq: 0, cwd: '/tmp' }] };
  assert.equal(askProfile(state), 'work');
  const owner = { pid: 42, host: 'localhost', cwd: '/tmp' };
  assert.equal(askProfile({ ...state, windows: [{ ...state.windows[0], outside: owner }] }), 'work');
  assert.equal(askProfile({ ...state, windows: [{ ...state.windows[0], outside: 'unknown' }] }), undefined);
  assert.equal(askProfile({ ...state, connection: 'lost' }), undefined);
  assert.equal(askProfile({ ...state, windows: [{ ...state.windows[0], error: 'Pi crashed' }] }), undefined);
  for (const need of ['pi', 'optchat', 'login'] as const) {
    assert.equal(askProfile({ ...state, setup: { ...setup, [need]: { ...setup[need], state: 'unknown' } } }), undefined);
  }
  assert.equal(askProfile({ ...state, imports: {} }), undefined);
  for (const pending of ['running', 'paused', 'failed'] as const) {
    const work = { state: pending, mode: 'append', created: '', added: 0, skipped: 0, total: 0, messages: 0, summaries: 0 } as const;
    assert.equal(askProfile({ ...state, imports: { work } }), undefined);
  }
});

test('the copied error and the citation keep the failed command and real installer output, even markup', () => {
  const output = 'npm error EACCES\nFailure parsing </cite> in a file';
  const { text, draft } = setupDiagnostic(setup, { what: 'pi', state: 'failed', command: '/opt/bin/pi update self',
    line: 'pi ended with code 1: npm error EACCES', output });
  assert.ok(text.includes('/opt/bin/pi update self') && text.includes(output));
  assert.deepEqual(cited(draft).cites, [{ text }]);
  const single = setupDiagnostic(setup, { what: 'pi', state: 'failed', line: 'pi ended with code 1: disk full', output: 'disk full' });
  assert.equal(single.text.match(/disk full/g)?.length, 1);
});

test('the theme file stays one reference alongside the exact validation error', () => {
  const error = '"faint" is no colour a theme sets.';
  const { text, draft } = themeDiagnostic('/my themes', { id: 'theme.json', error });
  assert.ok(text.includes(error));
  assert.match(cited(draft).text, /@"\/my themes\/theme.json"/);
});

test('machine diagnostics keep the destination, overrides, versions and SSH error, not credentials or sign-in commands', () => {
  const machine = { id: 'lab', host: 'lab.local', user: 'dev', port: 2222, cwd: '~/code', node: '/opt/node', pi: '~/bin/pi', profiles: ['private-profile'] };
  const { text, draft } = machineDiagnostic(machine, {
    status: 'error', command: 'private-command', plan: 'private-plan', node: '24.0.0', pi: '1.2.3', optchat: '0.14.1',
    message: ['TOKEN=private-token', 'Authorization: Bearer private-auth', 'https://user:private-password@proxy',
      '-----BEGIN OPENSSH PRIVATE KEY-----', 'private-key', '-----END OPENSSH PRIVATE KEY-----', 'Permission denied (publickey).'].join('\n'),
  });
  assert.deepEqual(cited(draft).cites, [{ text }]);
  assert.doesNotMatch(draft, /private-/);
  for (const detail of ['dev@lab.local:2222', machine.cwd, machine.node, machine.pi, 'Pi 1.2.3', 'pi-optchat 0.14.1', 'Permission denied (publickey).']) {
    assert.ok(text.includes(detail), detail);
  }
});
