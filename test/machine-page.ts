import type { Page } from 'playwright-core';
import type { MachineCheck, Result, Setup } from '../src/protocol.ts';
import { missingLogin } from '../src/server/setup.ts';
import { machineLogin } from '../src/server/remote/onboarding.ts';

/** The throwaway server keeps the real list and opt-ins. Stand in for the remote end and Terminal:
 * an install offer, a login and finally a machine a profile may use. Never start SSH in browser tests. */
export async function machinePage(page: Page, manual = false) {
  let deleted = false;
  const fixture: { calls: { method: string; params: unknown }[]; check: MachineCheck; setup?: Setup; deleteError?: string } = {
    calls: [],
    check: { status: 'install', plan: 'install-lab', message: 'Install Node.js 24 in ~/.optchat-remote, plus Pi and pi-optchat if missing. Pi uses this SSH account’s settings.' },
  };
  if (manual) {
    fixture.check = machineLogin({ id: 'lab', host: 'lab', profiles: [] }, false);
    fixture.setup = {
      pi: { state: 'ok', version: '1.10.0', path: '/usr/local/bin/pi' },
      optchat: { state: 'ok', version: '0.14.1', path: '~/.pi/agent/npm/node_modules/pi-optchat' },
      login: missingLogin({ command: 'pi', args: [] }, false),
    };
  }
  await page.routeWebSocket('**/*', socket => {
    const server = socket.connectToServer();
    socket.onMessage(data => {
      const { id, method, params } = JSON.parse(String(data));
      const send = (result: Result<'checkMachine' | 'machineMemory' | 'signInMachine'>) => socket.send(JSON.stringify({ id, result }));
      if (method === 'setup' && fixture.setup) {
        if (params.fresh) fixture.calls.push({ method, params });
        return socket.send(JSON.stringify({ id, result: fixture.setup }));
      }
      if (method.endsWith('Machine') || method.endsWith('Memory')) fixture.calls.push({ method, params });
      switch (method) {
        case 'checkMachine': return send(fixture.check);
        case 'installMachine': return send({ status: 'login', message: 'Sign in on lab.', command: 'ssh -t lab pi', terminal: true });
        case 'signInMachine': return send({});
        case 'deleteMachineMemory':
          if (fixture.deleteError) return socket.send(JSON.stringify({ id, error: fixture.deleteError }));
          deleted = true; return send({ state: 'deleted' });
        case 'machineMemory': return send({ state: deleted ? 'deleted' : 'complete' });
        default: server.send(data);
      }
    });
  });
  return fixture;
}
