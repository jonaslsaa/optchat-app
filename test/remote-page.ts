import type { Page } from 'playwright-core';
import type { Method, Params, ServerMessage, WindowState } from '../src/protocol.ts';

type Request = { [M in Method]: { id: number; method: M; params: Params<M> } }[Method];

/** A single remote window on a real page. No SSH: only its part of the protocol is staged. */
export async function remotePage(page: Page, profile: string, now = Date.now()) {
  const window: WindowState = { id: `${profile}/w-lab`, profile, role: 'connected', unused: true, machine: 'build-box', cwd: '~/workspace', status: 'stopped', seq: 0,
    model: { provider: 'openai', model: 'GPT-6.3 Astra', thinking: 'high' } };
  const messages: object[] = [];
  let update: () => void;
  let push: (change: Partial<WindowState>) => void;
  await page.routeWebSocket('**/*', socket => {
    const server = socket.connectToServer();
    const send = (message: ServerMessage) => socket.send(JSON.stringify(message));
    const connections = () => ({ 'build-box': window.offline ? 'offline' : 'online', studio: 'disconnected' } as const);
    update = () => send({ push: 'connections', connections: connections() });
    push = change => send({ push: 'window', window: Object.assign(window, change) });
    socket.onMessage(frame => {
      const req: Request = JSON.parse(String(frame)), { id } = req;
      if (req.method === 'machineMemory') return send({ id, result: { state: req.params.id === 'studio' ? 'idle' : 'complete' } });
      if (req.method === 'machines') return send({ id, result: { connections: connections(), machines: [
        { id: 'build-box', name: 'lab', host: 'build-box', cwd: '~/workspace', profiles: [profile] }, { id: 'studio', host: 'studio', profiles: [profile] }, { id: 'private', host: 'private', profiles: [] },
      ] } });
      if (req.method === 'remoteFolders' && req.params.machine) {
        const cwd = req.params.cwd?.replace(/^~/, '/home/dev') ?? '/home/dev/workspace';
        return send({ id, result: { cwd, parent: cwd.slice(0, cwd.lastIndexOf('/')) || undefined, folders: cwd.endsWith('workspace') ? ['docs', 'optchat-app', 'pi-optchat'] : [] } });
      }
      if (req.method === 'open' && req.params.machine === window.machine) {
        window.cwd = req.params.cwd ?? window.cwd;
        return send({ id, result: { window } });
      }
      if (!('window' in req.params) || req.params.window !== window.id) return server.send(frame);
      switch (req.method) {
        case 'close':
          if (!window.offline || !req.params.forget || window.queue) return send({ id, error: 'Unexpected close' });
          push({ status: 'closed' });
          return send({ id, result: {} });
        case 'models': return send({ id, result: { models: [] } });
        case 'records': return send({ id, result: { seq: window.seq, complete: true, records: [], ui: [{ type: 'extension_ui_request', method: 'setStatus', statusKey: 'optchat', statusText: 'OptChat: work · 2 pending' }] } });
        case 'command': return send({ id, result: { data: { messages } } });
        case 'prompt':
          if (window.offline) {
            if (req.params.whenBusy !== 'followUp') return send({ id, error: 'Cannot steer offline' });
            push({ queue: { items: [{ id: 'later', text: req.params.text, images: 0 }] } });
            return send({ id, result: { disposition: 'queued' } });
          }
          messages.push({ role: 'user', content: req.params.text, timestamp: now }, { role: 'assistant', timestamp: now + 3000, content: [
            { type: 'text', text: 'The build is healthy. The slowdown is in the test runner, which starts a fresh browser for each file.\n\nI ran the same tests twice:\n- One browser per file: **46 seconds**\n- One shared browser, isolated contexts: **19 seconds**\n\nAll 86 browser tests passed both times. I haven’t changed the build config.' },
          ] });
          push({ unused: undefined, agent: '0123abcd', title: 'Check the Linux build', status: 'idle', seq: 2 });
          send({ push: 'record', window: window.id, seq: 1, record: { type: 'message_end', message: messages[0] } });
          send({ push: 'record', window: window.id, seq: 2, record: { type: 'agent_settled' } });
          return send({ id, result: { disposition: 'started' } });
        case 'editQueued': return send({ id, result: { text: window.queue!.items[0].text } });
        case 'finishEdit':
          push({ queue: { items: [{ id: 'later', text: req.params.message?.text ?? '', images: 0 }] } });
          return send({ id, result: {} });
        default: return send({ id, error: `Unexpected remote ${req.method}` });
      }
    });
  });
  await page.reload();
  return {
    complete() { push({ offline: undefined, completed: true }); update(); },
    disconnect: (status = window.status) => { push({ offline: true, status }); update(); },
    reconnect() {
      messages.push({ role: 'user', content: window.queue!.items[0].text, timestamp: now + 4000 }, { role: 'assistant', timestamp: now + 5000, content: [{ type: 'text', text: 'The full suite passed.' }] });
      push({ offline: undefined, status: 'idle', queue: undefined, seq: 5 });
      update();
    },
  };
}
