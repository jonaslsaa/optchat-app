import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { createServer, Socket } from 'node:net';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import type { TestContext } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { loadConfig, profileSocket } from 'pi-optchat/files';
import { RELEASE } from '../src/server/remote/mux.ts';
import { Remote } from '../src/server/remote/remote.ts';
import { createProfile, temporaryHome } from './support.ts';

export async function until(check: () => boolean) {
  for (let i = 0; i < 1000; i++) { if (check()) return; await wait(10); }
  assert.fail(`Timed out: ${check}`);
}

/** A stand-in Home: keep the catalog open, send one message down each new link and collect the worker's answer. */
export async function owner(t: TestContext, home: string, name: string, mode?: 'retry' | 'drain' | 'seed', ready = 'busy') {
  const directory = createProfile(home, name);
  let catalog: Socket | undefined;
  const attempts: number[] = [], machines: string[][] = [], computers: string[][] = [], links = new Map<string, Socket>();
  const replies: { machine: string; pid: number; cwd: string; text: string }[] = [];
  const server = createServer(socket => {
    let machine: string;
    socket.on('close', () => {
      if (links.get(machine) !== socket) return;
      links.delete(machine);
      if (mode === 'retry' && !replies.length && catalog?.writable) catalog.write(JSON.stringify({ machine, kind: 'connect' }) + '\n');
    });
    createInterface({ input: socket }).on('line', line => {
      const frame = JSON.parse(line);
      if (frame.kind === 'machines') {
        catalog = socket; machines.push(frame.machines); computers.push(frame.computers);
        // Home rechecks overnight work on each announcement. No pending RPC is polling for a connection.
        if (mode === 'drain' && !replies.length && frame.machines.includes('lab')) socket.write('{"kind":"connect","machine":"lab"}\n');
      } else if (frame.kind === 'link') {
        machine = frame.machine; links.set(machine, socket); attempts.push(Date.now());
        socket.write(JSON.stringify({ text: mode === 'seed' ? loadConfig(directory).subagent.model : `from ${name} 🌍` }) + '\n');
      } else {
        catalog!.write(JSON.stringify({ machine, kind: ready }) + '\n');
        replies.push({ machine, ...frame });
      }
    });
  });
  server.listen(profileSocket(directory, 'remote'));
  await once(server, 'listening');
  t.after(() => { server.close(); });
  return { directory, machines, computers, links, attempts, replies, send(machine: string, kind = 'connect', useMemory?: boolean) {
    catalog!.write(JSON.stringify({ machine, kind, useMemory }) + '\n');
  } };
}

export function accountFor(t: TestContext, home: string, idleMs = 300, hooks?: { desktop?: boolean; upgrade?: boolean; owned?: (profile: string) => Promise<void>; unfinished?: (machine: string) => string[] }) {
  const account = temporaryHome(), pi = join(account, 'pi');
  const plugin = fileURLToPath(import.meta.resolve('pi-optchat/package.json'));
  mkdirSync(join(account, 'project'));
  // A Linux SSH account, even on a Mac with Cua Driver in /Applications. Never probe the test host’s desktop.
  writeFileSync(join(account, 'linux.cjs'), "Object.defineProperty(process, 'platform', { value: 'linux' })");
  writeFileSync(pi, `#!${process.execPath}
    const fs = require('node:fs'), path = require('node:path');
    if (process.argv[2] === '--offline') return console.log('provider model context');
    const version = path.join(process.env.HOME, 'version');
    if (process.argv[2] === '--version') return console.log(fs.existsSync(version) ? fs.readFileSync(version, 'utf8') : '1.6.0');
    if (process.argv[2] === 'update' && process.argv[3] === 'self') return fs.writeFileSync(version, '1.7.0');
    if (process.argv[2] === 'list') return console.log(path.dirname(${JSON.stringify(plugin)}));
    if (process.argv.includes('--optchat-worker-window') || process.argv.includes('--no-extensions')) {
      const session = process.argv[process.argv.indexOf('--session') + 1];
      const send = frame => console.log(JSON.stringify(frame));
      let agent = 'first', completed = false;
      let model = {provider:'fixture', id:'remote'}, thinkingLevel = 'off';
      const role = () => send({type:'extension_ui_request', method:'setStatus', statusKey:'optchat.role', statusText:JSON.stringify({profile:'work', id:agent, completed})});
      if (process.argv.includes('--optchat-worker-window')) {
        if (process.argv.includes('--no-session') || !session.endsWith('.jsonl')) process.exit(2);
        setInterval(() => { if (!fs.existsSync(process.env.HOME)) process.exit(); }, 250);
        fs.appendFileSync(path.join(process.env.HOME,'pids'), process.pid+'\\n');
        if (process.argv.includes('--optchat-persist-window')) fs.writeFileSync(session, 'persistent');
        role();
      }
      const messages = [];
      require('node:readline').createInterface({input:process.stdin}).on('line', line => {
        const {type, message, id, provider, modelId, level, value} = JSON.parse(line);
        const answer = data => send({type:'response',success:true,id,data});
        if (type === 'set_model') { model = {provider, id:modelId}; answer(); }
        if (type === 'set_thinking_level') { thinkingLevel = level; answer(); }
        if (type === 'get_state') answer({thinkingLevel, model});
        if (type === 'get_available_models') answer({models:[]});
        if (type === 'get_commands') answer({commands:[]});
        if (type === 'get_messages') answer({messages,pid:process.pid,cwd:process.cwd(),session});
        if (type === 'prompt') {
          if (message === '/complete') {completed = true; role(); return answer({disposition:'handled'});}
          if (completed) {agent = 'second';completed = false;role();}
          messages.push(message); send({type:'agent_start'});
          send({type:'message_update', text:'streamed'});
          if (message === 'hold') {const done = setInterval(() => {if (fs.existsSync(path.join(process.env.HOME,'finish'))) {clearInterval(done); send({type:'agent_settled'});}}, 20);}
          else if (message.startsWith('window:')) send({type:'extension_ui_request',method:'input',id:'tool',title:'optchat.window',placeholder:message.slice(7)});
          else if (message === 'dialog') send({type:'extension_ui_request',method:'confirm',id:'question'});
          else send({type:'agent_settled'});
          answer({disposition:'started'});
        }
        if (type === 'extension_ui_response') { messages.push(value ?? id);send({type:'agent_settled'}); }
      }).on('close', () => process.exit());
      return;
    }
    require('node:assert/strict').deepEqual(process.argv.slice(2,6), ['--mode','rpc','--no-session','--optchat-worker']);
    const dir = process.argv[6];
    if (process.env.DISPLAY && !process.env.PRIVATE) fs.writeFileSync(path.join(process.env.HOME, 'worker-display'), process.env.DISPLAY);
    setInterval(() => { if (!fs.existsSync(dir)) process.exit(); }, 250);
    process.stdin.on('end', () => { fs.rmSync(path.join(dir, 'windows.sock'), { force: true }); fs.rmSync(path.join(dir, 'remote.sock'), { force: true }); process.exit(); }).resume();
    require('node:net').createServer(socket => {
      require('node:readline').createInterface({input: socket}).on('line', line => {
        const req = JSON.parse(line);
        if (req.action !== 'end-window') return socket.destroy();
        fs.appendFileSync(path.join(dir, 'ended'), req.text+'\\n');
        socket.write(JSON.stringify({ kind:'reply', id:req.id })+'\\n');
      });
    }).listen(path.join(dir,'windows.sock'));
    require('node:net').createServer(socket => {
      require('node:readline').createInterface({input: socket}).on('line', line => {
        if (fs.existsSync(path.join(process.env.HOME, 'refuse'))) return socket.destroy();
        socket.write(JSON.stringify({pid: process.pid, cwd: process.cwd(), text: JSON.parse(line).text}) + '\\n');
      });
    }).listen(path.join(dir,'remote.sock'));
  `, { mode: 0o700 });
  const bridges: ChildProcess[] = [], errors: string[] = [];
  const remote = new Remote({ home, owned: hooks?.owned ?? (async () => {}), unfinished: hooks?.unfinished, warn: (_, message) => errors.push(message), transport: {
    // On the second bridge, act as the next app release. Its replacement daemon and
    // subsequent bridges again agree on the same bundled release.
    release: () => hooks?.upgrade && bridges.length === 1 ? '99.0.0' : RELEASE,
    idleMs, backoffMs: 10, launch(args) {
      const command = existsSync(join(account, 'offline')) ? 'exit 255' : existsSync(join(account, 'deny')) ? 'echo Permission denied >&2; exit 255' : args.at(-1)!;
      const child = spawn('/bin/sh', ['-c', command], { cwd: account, env: { HOME: account, PATH: '/usr/bin:/bin',
        NODE_OPTIONS: `--require=${account}/linux.cjs`,
        ...(hooks?.desktop && { PATH: `${account}:/usr/bin:/bin`, XAUTHORITY: '/private/authority' }),
        OPTCHAT_HOME: join(account, 'profiles'), OPTCHAT_APP_HOME: join(account, 'app'), PI_CODING_AGENT_DIR: join(account, 'agent'), OPTCHAT_DAEMON_IDLE_MS: '100' } });
      bridges.push(child); return child;
    },
  } });
  t.after(() => remote.close());
  const lab = { id: 'lab', host: 'lab', node: process.execPath, pi, cwd: '~/project', profiles: ['work', 'personal'] };
  return { account, remote, lab, bridges, errors };
}

/** Run the actual Linux branch of pi-optchat's doctor probe, including on a Mac test host. */
export function desktopAccount(t: TestContext, home: string) {
  const fixture = accountFor(t, home, 600, { desktop: true });
  const { account } = fixture;
  const script = (name: string, body: string) => writeFileSync(join(account, name), `#!/bin/sh\n${body}\n`, { mode: 0o700 });
  script('systemctl', 'test "$*" = "--user show-environment" && /bin/cat "$HOME/session"');
  script('cua-driver', `test "$CUA_DRIVER_RS_TELEMETRY_ENABLED" = false || exit 1
    test -z "$PRIVATE" && test "$DISPLAY" = :5 && test "$XAUTHORITY" = /private/authority && result=ok || result=warn
    echo '{"ok":true,"probes":[{"label":"display server","status":"'"$result"'"}]}'`);
  const login = (on: boolean) => writeFileSync(join(account, 'session'), on ? 'DISPLAY=:5\nPRIVATE=ignore\nPATH=/bad\n' : '');
  return { ...fixture, login };
}
