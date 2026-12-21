import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { Type, type Static } from 'typebox';
import { Value } from 'typebox/value';
import { Machine, MachineVersions, type Params } from '../../protocol.ts';
import { profileDirectory } from '../profiles.ts';

export const sameEndpoint = (a: Machine, b: Params<'updateMachine'>) => a.host === b.host && a.user === b.user && a.port === b.port;

export const sameRuntime = (a: Machine, b: Machine) => sameEndpoint(a, b) && a.pi === b.pi && a.node === b.node;

/** Even a 64-character profile name has to leave room for windows.sock on macOS. */
export const workspaceKey = (homeId: string, profile: string) => createHash('sha256').update(`${homeId}:${profile}`).digest('hex').slice(0, 16);

/** One app folder can serve several OPTCHAT_HOMEs. A profile named work in one has not consented in another. */
const Homes = Type.Record(Type.String(), Type.Object({
  homeId: Type.String({ pattern: '^[0-9a-f]{16}$' }), machines: Type.Array(Machine), versions: Type.Optional(Type.Record(Type.String(), MachineVersions)),
}));
const newHome = () => ({ homeId: randomBytes(8).toString('hex'), machines: [] });

export class Machines {
  private readonly file: string;
  private readonly home: string;
  private readonly changed: (machines: Machine[]) => void;
  private readonly check?: (machines: Machine[]) => void;
  constructor(app: string, home: string, changed: (machines: Machine[]) => void, check?: (machines: Machine[]) => void) {
    this.file = join(app, 'machines.json');
    this.home = resolve(home);
    this.changed = changed; this.check = check;
  }

  /** Read on demand, never losing the old workspace identity by overwriting a bad file. */
  private read(): Static<typeof Homes> {
    if (!existsSync(this.file)) return {};
    const data: unknown = JSON.parse(readFileSync(this.file, 'utf8'));
    if (!Value.Check(Homes, data)) throw new Error(`Invalid machines file: ${this.file}`);
    const machines = data[this.home]?.machines ?? [];
    if (new Set(machines.map(m => m.id)).size !== machines.length) throw new Error(`Duplicate machine ID in ${this.file}`);
    return data;
  }
  private save(homes: Static<typeof Homes>) {
    mkdirSync(dirname(this.file), { recursive: true });
    const written = `${this.file}.${process.pid}.new`;
    writeFileSync(written, `${JSON.stringify(homes, null, 2)}\n`, { mode: 0o600 });
    renameSync(written, this.file);
  }
  // The home ID survives removal of the last machine. An empty list alone cannot prove all past runs were local.
  get localOnly() { return !this.read()[this.home]; }
  get homeId() {
    const homes = this.read();
    if (!homes[this.home]) {
      homes[this.home] = newHome();
      this.save(homes);
    }
    return homes[this.home].homeId;
  }
  list() { return { machines: this.read()[this.home]?.machines ?? [] }; }

  get versions() { return this.read()[this.home]?.versions ?? {}; }
  /** A probe can finish after a change of account. Never assign its results to a different Pi. */
  remember(machine: Machine, { pi, optchat, updatable, desktop, restart }: MachineVersions) {
    const homes = this.read(), home = homes[this.home];
    if (!home?.machines.some(m => m.id === machine.id && sameRuntime(machine, m))) return;
    const versions = home.versions ??= {};
    const old = versions[machine.id];
    if (old && old.pi === pi && old.optchat === optchat && old.updatable === updatable && old.desktop === desktop && !!old.restart === !!restart) return;
    versions[machine.id] = { pi, optchat, updatable, desktop, restart };
    this.save(homes);
  }

  private edit(change: (machines: Machine[]) => void) {
    const homes = this.read();
    const { machines } = homes[this.home] ??= newHome();
    const before = [...machines];
    change(machines);
    const versions = homes[this.home].versions;
    if (versions) for (const old of before) {
      if (!machines.some(m => m.id === old.id && sameRuntime(old, m))) delete versions[old.id];
    }
    this.check?.(machines);
    this.save(homes);
    this.changed(machines);
    return { machines };
  }
  add(machine: Machine) {
    return this.edit(machines => {
      if (machines.some(m => m.id === machine.id)) throw new Error(`Machine ${machine.id} already exists.`);
      for (const profile of machine.profiles) profileDirectory(this.home, profile);
      machines.push(machine);
    });
  }
  update(machine: Params<'updateMachine'>) {
    return this.edit(machines => {
      const index = find(machines, machine.id), old = machines[index];
      const same = sameEndpoint(old, machine);
      for (const profile of machine.profiles ?? []) profileDirectory(this.home, profile);
      machines[index] = { ...(old.computerUse === false && { computerUse: false }), ...machine, profiles: machine.profiles ?? (same ? old.profiles : []) };
    });
  }
  remove({ id }: Params<'removeMachine'>) {
    return this.edit(machines => machines.splice(find(machines, id), 1));
  }
  enable({ id, profile, enabled }: Params<'enableMachine'>) {
    return this.edit(machines => {
      const machine = machines[find(machines, id)];
      // A profile that no longer exists can still be removed.
      if (enabled) {
        profileDirectory(this.home, profile);
        if (!machine.profiles.includes(profile)) machine.profiles.push(profile);
      } else machine.profiles = machine.profiles.filter(name => name !== profile);
    });
  }
}

function find(machines: Machine[], id: string) {
  const index = machines.findIndex(machine => machine.id === id);
  if (index < 0) throw new Error(`No machine named ${id}.`);
  return index;
}
