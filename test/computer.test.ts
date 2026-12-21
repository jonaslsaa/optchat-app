import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Result } from '../src/protocol.ts';
import { computer } from '../src/server/computer.ts';

const binary = '/Applications/CuaDriver.app/Contents/MacOS/cua-driver';
const standard = { running: true, pid: 21, mode: 'standard', existingProfileGrant: false, launchAgent: false } as const;
const ready = { os: 'darwin', ready: true, installed: true, binary, daemon: standard };

test('signed-in Chrome starts only after confirmation, stops just the confirmed PID and verifies the replacement', async () => {
  const commands: string[][] = [];
  let checks = 0;
  const driver = computer({
    async probe() {
      if (!commands.length) return ready;
      return { ...ready, daemon: ++checks === 1 ? { running: false, launchAgent: false } : { ...standard, pid: 22, existingProfileGrant: true } };
    },
    async run(command, args) { commands.push([command, ...args]); },
  });
  assert.equal((await driver.probeComputer()).canEnableChrome, true);
  await assert.rejects(driver.enableChrome({}), /setup changed/);
  await assert.rejects(driver.enableChrome({ pid: 20 }), /setup changed/);
  assert.equal(commands.length, 0);
  const result = await driver.enableChrome({ pid: standard.pid });
  assert.equal(result.daemon?.pid, 22);
  assert.deepEqual(commands, [
    [binary, 'stop', '--expected-pid', '21'],
    ['/usr/bin/open', '-n', '-g', '--env', 'CUA_DRIVER_RS_TELEMETRY_ENABLED=false',
      '-a', '/Applications/CuaDriver.app', '--args', 'serve', '--permission-mode', 'standard', '--grant', 'existing-profile'],
  ]);
});

test('a cold Mac driver can start without a stop, but managed or unknown policies are left alone', async () => {
  let status: Result<'probeComputer'> = { ...ready, daemon: { running: false, launchAgent: false } };
  const driver = computer({
    async probe() { return status; },
    async run(command) {
      assert.equal(command, '/usr/bin/open');
      status = { ...ready, daemon: { ...standard, existingProfileGrant: true } };
    },
  });
  assert.equal((await driver.enableChrome({})).daemon?.existingProfileGrant, true);
  for (const daemon of [{ ...standard, launchAgent: true }, { ...standard, existingProfileGrant: undefined },
    { ...standard, mode: 'bounded' as const }, { ...standard, mode: 'unrestricted' as const }, { ...standard, existingProfileGrant: true }]) {
    status = { ...ready, daemon };
    assert.ok(!(await driver.probeComputer()).canEnableChrome);
    await assert.rejects(driver.enableChrome({ pid: standard.pid }), /setup changed/);
  }
});
