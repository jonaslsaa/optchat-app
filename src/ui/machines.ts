import { MACHINE_FIELDS, type Machine } from '../protocol.ts';

/** What the machines tab does with a machine, apart from drawing it: the form's fields as typed, the machine they make, the
 * ID a new one gets, and the aliases of your SSH config it can start from. The server checks every machine again
 * (`machines.ts`): these checks are here to say what is wrong in words, beside the field, before it is asked. */

/** The form's fields, each as typed. Empty means not set: SSH and the remote shell decide. */
export type Draft = { [K in 'id' | 'name' | 'host' | 'user' | 'port' | 'cwd' | 'node' | 'pi']: string } & Pick<Machine, 'profiles' | 'computerUse'>;
export type Field = keyof Omit<Draft, 'profiles' | 'computerUse'>;

export const draftOf = (machine?: Machine, profiles: string[] = []): Draft => ({
  id: machine?.id ?? '', name: machine?.name ?? '', host: machine?.host ?? '', user: machine?.user ?? '', port: machine?.port?.toString() ?? '',
  cwd: machine?.cwd ?? '', node: machine?.node ?? '', pi: machine?.pi ?? '', profiles: machine?.profiles ?? profiles, computerUse: machine?.computerUse,
});


/** The machine a draft makes, or what is wrong with it and in which field. */
export function machineOf(draft: Draft): { machine: Machine } | { problem: string; field: Field } {
  const text = (field: Field) => draft[field].trim(), set = (field: Field) => text(field) ? { [field]: text(field) } : {};
  const host = text('host'), user = text('user'), id = text('id'), port = text('port') ? Number(text('port')) : undefined;
  if (!host) return { problem: 'Name the SSH host: an alias from your SSH config, a hostname or an address.', field: 'host' };
  if (!MACHINE_FIELDS.host.test(host)) return { problem: 'A host is one alias, name or address: no spaces, no user@ and no options. User and port have fields of their own.', field: 'host' };
  if (user && !MACHINE_FIELDS.user.test(user)) return { problem: 'A user name has letters, digits, dots, hyphens and underscores.', field: 'user' };
  if (port !== undefined && !(Number.isInteger(port) && port >= 1 && port <= 65535)) return { problem: 'A port is a whole number from 1 to 65535.', field: 'port' };
  if (!MACHINE_FIELDS.id.test(id) || id.length > 64) return { problem: 'An ID has lowercase letters, digits, dots, hyphens and underscores, starts with a letter or digit, and is not main or only digits.', field: 'id' };
  for (const field of ['cwd', 'node', 'pi'] as const) if (text(field) && !MACHINE_FIELDS.path.test(text(field))) return { problem: 'A path is one line.', field };
  return { machine: { id, ...set('name'), host, ...set('user'), ...port !== undefined && { port }, ...set('cwd'), ...set('node'), ...set('pi'), profiles: draft.profiles, ...(draft.computerUse !== undefined && { computerUse: draft.computerUse }) } };
}

/** The ID a machine reached at `host` gets: the host as an ID may be written, and not one that is
 * `taken` (`lab`, then `lab-2`). A host with no letter or digit gives none. */
export function machineId(host: string, taken: readonly string[] = []) {
  let id = host.trim().toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^[^a-z0-9]+/, '').slice(0, 60).replace(/[-.]+$/, '');
  if (!id) return '';
  if (id === 'main' || /^[0-9]+$/.test(id)) id = `host-${id}`;
  let free = id;
  for (let n = 2; taken.includes(free); n++) free = `${id}-${n}`;
  return free;
}

type Destination = Pick<Machine, 'host' | 'user' | 'port'>;
/** Where SSH goes, as you would type it after `ssh`: `dev@lab -p 2222` reads as `dev@lab:2222`. */
export const address = ({ host, user, port }: Destination) => `${user ? `${user}@` : ''}${port && host.includes(':') ? `[${host}]` : host}${port ? `:${port}` : ''}`;

/** Whether a change of the address leaves the machine with no profiles: the server starts a new destination with none. */
export const moved = (old: Destination, next: Destination) => old.host !== next.host || old.user !== next.user || old.port !== next.port;

/** A different address or runtime needs its own setup check. A rename or a change of profiles does not. */
export const needsCheck = (old: Machine, next: Machine) => moved(old, next) || old.node !== next.node || old.pi !== next.pi || old.cwd !== next.cwd;

/** The aliases of your SSH config that no machine is reached at yet. */
export const suggested = (hosts: readonly string[], machines: readonly Pick<Machine, 'host'>[]) => hosts.filter(host => !machines.some(machine => machine.host === host));

/** Keep SSH aliases intact. A single colon separates a port; an IPv6 address has several. */
export function fromAddress(value: string, taken: readonly string[]) {
  const match = /^(?:([^@\s]+)@)?(\[[^\]]+\]|[^@:\s]+|[^@:\s]*:[^@:\s]*:[^@\s]*)(?::(\d+))?$/.exec(value.trim());
  if (!match) return;
  const [, user = '', raw, port = ''] = match, host = raw.replace(/^\[(.*)\]$/, '$1');
  return { user, host, port, id: machineId(host, taken) };
}
