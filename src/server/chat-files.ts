import { hostname } from 'node:os';
import { readRun } from 'pi-optchat/files';
import type { Params, WindowState } from '../protocol.ts';
import { inside, picture } from './files.ts';
import { mentions } from './mentions.ts';
import { profileDirectory } from './profiles.ts';
import { folders, remoteFiles } from './remote/files.ts';
import type { Machines } from './remote/machines.ts';
import type { Remote } from './remote/remote.ts';

/** File names are meaningful only on the machine that produced them. A report or an agent panel can be
 * shown in a different machine's window. Resolve its run even if it's too old to appear in the sidebar. */
export function chatFiles(home: string, windows: () => WindowState[], remote: Remote, machines: Pick<Machines, 'localOnly'>) {
  function origin(id: string, run?: string) {
    const window = windows().find(window => window.id === id);
    if (!window) throw new Error(`No window ${id}.`);
    const { profile, outside } = window;
    if (run !== undefined) {
      if (!/^[a-zA-Z0-9-]+$/.test(run)) return;
      try {
        const { machine } = readRun(profileDirectory(home, profile), run);
        if (machine) return { ...window, machine };
        // Keep editor links confined to the local window's folder. A run may choose a different cwd.
        if (window.machine) return;
      } catch {
        // A report can outlive its run. Preserve local links only when it couldn't have come from SSH.
        if (window.machine || !machines.localOnly) return;
      }
    }
    if (!outside) return window;
    if (outside !== 'unknown' && outside.host === hostname()) return { ...window, cwd: outside.cwd };
  }
  return {
    local({ window, run, path }: Params<'isFile'>) {
      const at = origin(window, run);
      return at && !at.machine ? inside(at.cwd, path) : undefined;
    },
    folders({ profile, machine, cwd }: Params<'remoteFolders'>) {
      if (machine === undefined) return folders(cwd);
      const target = remote.destination(profile, machine);
      return remoteFiles(target.ssh, { op: 'folders', cwd: cwd ?? target.machine.cwd });
    },
    async mentions({ window, query }: Params<'mentions'>) {
      const at = origin(window);
      if (!at || at.offline) return { mentions: [] };
      if (!at.machine) return { mentions: await mentions(at.cwd, query) };
      return remoteFiles(remote.destination(at.profile, at.machine).ssh, { op: 'mentions', cwd: at.cwd, query });
    },
    async image(params: URLSearchParams) {
      const path = params.get('path') ?? '', window = params.get('window');
      if (window === null) return params.has('run') ? undefined : picture(path);
      const at = origin(window, params.get('run') ?? undefined);
      if (!at) return;
      if (!at.machine) return picture(path);
      return remoteFiles(remote.destination(at.profile, at.machine).ssh, { op: 'picture', path });
    },
  };
}
