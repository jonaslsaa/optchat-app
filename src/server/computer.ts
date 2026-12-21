import { execFile } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { DRIVER_ENV, probeComputer } from 'pi-optchat/files';
import type { Params, Result } from '../protocol.ts';

type Status = Result<'probeComputer'>;
export interface Driver {
  probe(): Promise<Status>;
  run(command: string, args: string[]): Promise<void>;
}

const local: Driver = {
  probe: probeComputer,
  async run(command, args) {
    await promisify(execFile)(command, args, { env: { ...process.env, ...DRIVER_ENV }, timeout: 10_000 });
  },
};

/** Never replace an unknown, managed or custom policy. Only the installed app owns the Mac permissions. */
function bundle({ os, ready, binary, daemon }: Status) {
  if (os !== 'darwin' || !ready || !daemon || daemon.launchAgent) return;
  if (daemon.running && (!daemon.pid || daemon.mode !== 'standard' || daemon.existingProfileGrant !== false)) return;
  return binary?.match(/^(\/.*\/CuaDriver\.app)\/Contents\/MacOS\/cua-driver$/)?.[1];
}

export function computer(driver: Driver = local) {
  async function probeComputer(): Promise<Status> {
    const status = await driver.probe();
    return bundle(status) ? { ...status, canEnableChrome: true } : status;
  }

  async function enableChrome({ pid }: Params<'enableChrome'>): Promise<Status> {
    const before = await driver.probe(), app = bundle(before);
    if (!app || !before.binary || before.daemon?.pid !== pid) throw new Error('Cua Driver setup changed. Check it again before enabling signed-in Chrome.');
    // The confirmation covers only the process the user saw. Cua waits for its socket to close.
    if (pid) await driver.run(before.binary, ['stop', '--expected-pid', String(pid)]);
    await driver.run('/usr/bin/open', ['-n', '-g', '--env', `CUA_DRIVER_RS_TELEMETRY_ENABLED=${DRIVER_ENV.CUA_DRIVER_RS_TELEMETRY_ENABLED}`,
      '-a', app, '--args', 'serve', '--permission-mode', 'standard', '--grant', 'existing-profile']);
    // LaunchServices returns before the daemon is listening. A successful open alone is not a grant.
    const until = Date.now() + 5_000;
    do {
      await delay(150);
      const current = await driver.probe();
      const { daemon } = current;
      if (current.ready && daemon?.running && daemon.mode === 'standard' && daemon.pid !== pid && daemon.existingProfileGrant) return current;
    } while (Date.now() < until);
    throw new Error('Could not verify signed-in Chrome access. Check Cua Driver again.');
  }
  return { probeComputer, enableChrome };
}
