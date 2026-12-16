import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Push } from '../src/protocol.ts';
import { Windows } from '../src/server/windows.ts';
import { createProfile, temporaryHome } from './support.ts';

// PI_OPTCHAT=<checkout> node --test test/window-tools.ts. Real Pi and extension, no network or account.
test('Main opens a conversation, that window opens a sibling, and both ways to Complete hand off', { timeout: 40_000 }, async t => {
  const checkout = process.env.PI_OPTCHAT;
  assert.ok(checkout, 'Set PI_OPTCHAT to a pi-optchat checkout with its dependencies installed');
  const home = temporaryHome(), dir = createProfile(home, 'work');
  process.env.PI_CODING_AGENT_DIR = join(home, 'agent');
  const fixture = { provider: 'fixture', model: 'fixture', thinking: 'off' };
  writeFileSync(join(dir, 'config.json'), JSON.stringify({ compactor: fixture, subagent: fixture }));
  const events: Push[] = [];
  const windows = new Windows({ home, app: join(home, 'app'), cwd: () => home, grace: 5000,
    pi: async () => ({ command: process.execPath, args: [join(checkout, 'node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js'),
      '-ne', '-ns', '-np', '-nc', '--no-themes', '-e', join(checkout, 'src/index.ts'),
      '-e', join(checkout, 'test/fixtures/rpc-provider.ts'), '--provider', 'fixture', '--model', 'fixture', '--session-dir', join(home, 'sessions')] }),
    versions: async () => ({}), catalog: async () => assert.fail('unused'), push: event => events.push(event),
  });
  t.after(() => windows.shutdown());
  const main = (await windows.open({ profile: 'work' })).window;
  async function call(window: string, tool: string, args: object) {
    const before = events.length;
    await windows.prompt({ window, text: `CALL ${tool} ${JSON.stringify(args)}` });
    await t.waitFor(() => assert.ok(events.slice(before).some(e => e.push === 'record' && e.window === window && e.record.type === 'tool_execution_end' && e.record.toolName === tool)), { timeout: 15000 });
    return JSON.stringify(events.slice(before).filter(e => e.push === 'record' && e.window === window && e.record.type === 'tool_execution_end'));
  }
  const blank = await call(main.id, 'open_window', {});
  const empty = windows.list().windows[1];
  assert.ok(empty.emptyRef && blank.includes(`app window reference: ${empty.emptyRef}`));
  assert.partialDeepStrictEqual(empty, { cwd: main.cwd, model: main.model, status: 'stopped' });
  const moved = (await windows.open({ profile: 'work', role: 'connected', replace: empty.id, cwd: dir })).window;
  assert.notEqual(moved.id, empty.id);
  assert.equal(moved.emptyRef, empty.emptyRef);
  await windows.close({ window: moved.id });
  const answer = await call(main.id, 'open_window', { title: 'Ideas', prompt: 'Which colour?' });
  assert.match(answer, /Opened conversation/);
  const first = windows.list().windows[1];
  assert.equal(first.name, 'Ideas');
  assert.ok(first.agent && answer.includes(first.agent));
  assert.match(JSON.stringify(events), /Opened by Main chat agent, not the user/);
  await t.waitFor(() => assert.equal(first.status, 'idle'));
  const sibling = await call(first.id, 'open_window', { prompt: 'Review the palette.' });
  const second = windows.list().windows[2];
  assert.ok(second.agent && sibling.includes(second.agent));
  assert.match(JSON.stringify(events), new RegExp(`Opened by connected window ${first.agent} agent, not the user`));
  await t.waitFor(() => assert.equal(second.status, 'idle'));
  assert.match(await call(first.id, 'complete_window', { id: second.agent }), /can only complete itself/);
  assert.match(await call(first.id, 'complete_window', {}), /Complete queued/);
  await t.waitFor(() => assert.equal(first.completed, true));
  assert.match(await call(main.id, 'complete_window', { id: second.id }), /current conversation ID/);
  assert.match(await call(main.id, 'complete_window', { id: second.agent }), /Handoff started/);
  await t.waitFor(() => assert.equal(second.completed, true));
});
