import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Machine } from '../src/protocol.ts';
import { address, draftOf, fromAddress, machineId, machineOf, moved, suggested } from '../src/ui/machines.ts';

const lab: Machine = { id: 'lab', name: 'The lab', host: 'lab', user: 'dev', port: 2222, cwd: '/work here', profiles: ['work'] };

test('a form gives back the machine it was opened on, and empty fields are left to SSH', () => {
  assert.deepEqual(machineOf(draftOf(lab)), { machine: lab });
  const typed = { ...draftOf(undefined, ['work']), id: 'box', host: '  box.example.com ', user: ' ', port: '', name: '' };
  assert.deepEqual(machineOf(typed), { machine: { id: 'box', host: 'box.example.com', profiles: ['work'] } });
});

test('what the server would refuse is said by the field it is about', () => {
  const field = (patch: Partial<ReturnType<typeof draftOf>>) => { const made = machineOf({ ...draftOf(lab), ...patch }); return 'field' in made ? made.field : undefined; };
  for (const host of ['', 'dev@lab', 'a b', '-oProxyCommand=x', 'lab;true']) assert.equal(field({ host }), 'host', host);
  for (const port of ['0', '65536', '22.5', 'ssh']) assert.equal(field({ port }), 'port', port);
  for (const id of ['', 'main', '42', 'Lab', '-lab', 'a'.repeat(65)]) assert.equal(field({ id }), 'id', id);
  assert.equal(field({ user: '-l' }), 'user');
  assert.equal(field({ pi: 'pi\n--rm' }), 'pi');
  assert.equal(field({ host: '10.0.0.5', port: '22', id: 'lab-2', user: 'dev.ops' }), undefined);
});

test('a new machine is named after its host, never as main, a number or one that is taken', () => {
  assert.equal(machineId('Lab.Example.com'), 'lab.example.com');
  assert.equal(machineId(' my box '), 'my-box');
  assert.equal(machineId('lab', ['lab', 'lab-2']), 'lab-3');
  assert.equal(machineId('main'), 'host-main');
  assert.equal(machineId('42'), 'host-42');
  assert.equal(machineId('--'), '');
  for (const host of ['Lab.Example.com', 'main', '42', '[::1]', 'a'.repeat(80)]) assert.equal('machine' in machineOf({ ...draftOf(), host: 'lab', id: machineId(host) }), true, host);
});

test('only a new address drops the profiles, and an SSH alias already in use is not suggested again', () => {
  assert.equal(moved(lab, { host: 'lab', user: 'dev', port: 2222 }), false);
  for (const change of [{ host: 'other' }, { user: undefined }, { port: 22 }]) assert.equal(moved(lab, { ...lab, ...change }), true);
  assert.equal(address(lab), 'dev@lab:2222');
  assert.equal(address({ host: 'box' }), 'box');
  assert.deepEqual(suggested(['box', 'lab', 'pi'], [lab]), ['box', 'pi']);
});

test('one address keeps the SSH user and port separate from the host, including IPv6', () => {
  assert.deepEqual(fromAddress(' dev@lab:2222 ', ['lab']), { user: 'dev', host: 'lab', port: '2222', id: 'lab-2' });
  assert.equal(fromAddress('::1', [])?.host, '::1');
  const ipv6 = { host: '2001:db8::1', user: 'user', port: 2222 };
  assert.deepEqual(fromAddress(address(ipv6), []), { ...ipv6, id: '2001-db8-1', port: '2222' });
  for (const text of ['-p 2222 lab', 'dev@@lab', 'box:abc', '@host']) assert.equal(fromAddress(text, []), undefined);
});
