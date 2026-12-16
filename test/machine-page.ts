import type { Page } from 'playwright-core';
import type { MachineCheck, PiPackage, Result, Setup } from '../src/protocol.ts';
import { missingLogin } from '../src/server/setup.ts';
import { machineLogin, signInCommand } from '../src/server/remote/onboarding.ts';

/** The throwaway server keeps the real list and opt-ins. Stand in for the remote end and Terminal:
 * an install offer, a login and finally a machine a profile may use. Never start SSH in browser tests. */
export async function machinePage(page: Page, manual = false) {
  let deleted = false;
  const pkg = (name: string, version: string): PiPackage => ({ name, version, kind: 'npm', source: `npm:${name}`, identity: `npm:${name}`, required: name === 'pi-optchat', installed: true, pinned: false, filtered: false });
  const remote = [pkg('pi-optchat', '0.14.1')];
  const local = [...remote, pkg('pi-web-access', '0.48.0'), pkg('@penumbral-labs/pi-copy-code', '0.4.0'),
    { ...pkg('pi-copy-button', '0.1.1'), kind: 'folder' as const, source: undefined }, { ...pkg('pi-quiet-tool-calls', '0.3.0'), filtered: true }];
  const fixture: { calls: { method: string; params: unknown }[]; check: MachineCheck; setup?: Setup; deleteError?: string; failLogin?: boolean; finishLogin?: () => void } = {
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
  await page.addInitScript(() => { window.open = () => null; });
  await page.routeWebSocket('**/*', socket => {
    let cancel: (() => void) | undefined;
    const server = socket.connectToServer();
    socket.onMessage(data => {
      const { id, method, params } = JSON.parse(String(data));
      const send = (result: Result<'checkMachine' | 'machineMemory' | 'signInMachine' | 'packages'>) => socket.send(JSON.stringify({ id, result }));
      if (method === 'setup' && fixture.setup) {
        if (params.fresh || params.providers) fixture.calls.push({ method, params });
        return socket.send(JSON.stringify({ id, result: fixture.setup }));
      }
      if (method === 'providerLogin') {
        const { attempt, provider, machine } = params;
        const command = machine ? signInCommand({ id: 'lab', host: 'lab', profiles: [] }, provider) : `pi auth login ${provider}`;
        const result = (status: string) => socket.send(JSON.stringify({ id, result: { status, command, terminal: !manual } }));
        if (!provider) return result('terminal');
        if (fixture.failLogin) return result('failed');
        fixture.finishLogin = () => result('done');
        cancel = () => result('cancelled');
        const approval = provider === 'anthropic' ? { url: 'https://claude.ai/oauth/authorize?state=test' }
          : { url: provider === 'github-copilot' ? 'https://github.com/login/device' : 'https://auth.openai.com/codex/device', code: 'TEST-CODE' };
        return socket.send(JSON.stringify({ push: 'challenge', attempt, ...approval }));
      }
      if (method === 'providerReply') {
        if (!params.code) cancel?.();
        else if (params.code === 'test-only') fixture.finishLogin?.();
        return send({});
      }
      if (method.endsWith('Machine') || method.endsWith('Memory')) fixture.calls.push({ method, params });
      switch (method) {
        case 'packages': {
          fixture.calls.push({ method, params });
          const added = local.find(pkg => pkg.source && pkg.source === params.change?.source);
          if (params.machine && added) remote.push(added);
          return send({ packages: params.machine ? remote : local });
        }
        case 'checkMachine': return send(fixture.check);
        case 'installMachine': return send({ status: 'login', message: 'Sign in on lab.', command: 'ssh -t lab pi', terminal: true });
        case 'signInMachine': return send({});
        case 'removeMachine':
          if (params.deleteCopies && fixture.deleteError) return socket.send(JSON.stringify({ id, error: fixture.deleteError }));
          // The server handles real window cleanup and removal, but never connect to delete a copy here.
          return server.send(JSON.stringify({ id, method, params: { id: params.id } }));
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
