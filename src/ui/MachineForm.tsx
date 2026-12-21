import { CheckIcon, ChevronRightIcon, CornerDownLeftIcon, ServerIcon, TerminalIcon } from 'lucide-react';
import { useId, useRef, useState, type ReactNode } from 'react';
import { working } from '../agent.ts';
import { disposable } from '../window.ts';
import type { Machine } from '../protocol.ts';
import { escapes, walk } from './keys.ts';
import { address, draftOf, fromAddress, machineId, machineOf, moved, needsCheck, suggested, type Draft, type Field } from './machines.ts';
import { app, useApp } from './store.ts';
import { Button, cn, Kbd, Spinner, Switch } from './ui.tsx';

const FIELD = 'h-7 w-full min-w-0 rounded-[var(--control-radius)] border border-input bg-popover px-2 text-sm outline-none placeholder:text-muted-foreground/70 focus-visible:ring-2 focus-visible:ring-ring aria-invalid:border-error-foreground dark:bg-input/32';
/** One row of the form: what the field is at the left, the field, and under it what it means. */
function Row({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return <>
    <span aria-hidden="true" className="pt-1.5 text-muted-foreground text-xs">{label}</span>
    <div className="min-w-0">{children}{hint && <p className="mt-1 text-muted-foreground text-xs">{hint}</p>}</div>
  </>;
}

/** Adding starts with one address. Advanced and Edit are the same fields; only Edit can change a saved machine.
 * Neither form chooses profiles: that is a separate, explicit decision, after checking the machine. */
export function MachineForm({ machines, hosts, editing, onDone }: { machines: Machine[]; hosts: string[]; editing?: Machine; onDone: () => void }) {
  const [draft, setDraft] = useState(() => draftOf(editing)), [advanced, setAdvanced] = useState(!!editing);
  const [value, setValue] = useState(''), [saving, setSaving] = useState(false), [removing, setRemoving] = useState(false);
  const [problem, setProblem] = useState<{ problem: string; field?: keyof Draft }>(), id = useId(), aliases = useRef<HTMLDivElement>(null);
  const taken = machines.map(machine => machine.id), current = fromAddress(value, taken);
  const afterUser = value.lastIndexOf('@') + 1, query = value.slice(afterUser).trim().toLowerCase();
  const matches = suggested(hosts, machines).filter(host => host.toLowerCase().includes(query));
  const change = (patch: Partial<Draft>) => { setProblem(undefined); setDraft({ ...draft, ...patch }); };
  const field = (name: Field, label: string, placeholder: string) => (
    <input autoFocus={name === 'host'} id={`${id}-${name}`} aria-label={label} aria-invalid={problem?.field === name || undefined} value={draft[name]} placeholder={placeholder} spellCheck={false} autoCapitalize="off" autoCorrect="off"
      onChange={event => change({ [name]: event.target.value })} className={cn(FIELD, name !== 'name' && 'font-mono text-xs')} />
  );
  const edited = editing ? draft : { ...draft, id: machineId(draft.host, taken) };
  const check = async (alias?: string) => {
    const address = alias ? fromAddress(value.slice(0, afterUser) + alias, taken) : current;
    if (!advanced && !address) return setProblem({ problem: 'Enter an SSH host or user@host, optionally followed by :port.' });
    const made = machineOf(advanced ? edited : { ...draftOf(), ...address, computerUse: draft.computerUse });
    if ('problem' in made) {
      setProblem(made);
      document.getElementById(`${id}-${made.field}`)?.focus();
      return;
    }
    setSaving(true);
    const { profiles: _, ...destination } = made.machine;
    const issue = await (editing ? app.editMachine('updateMachine', destination) : app.editMachine('addMachine', made.machine));
    setSaving(false);
    if (issue) return setProblem({ problem: issue });
    onDone();
    if (!editing || needsCheck(editing, made.machine)) void app.checkMachine(destination.id);
  };
  if (editing && removing) return <Remove machine={editing} cancel={() => setRemoving(false)} onDone={onDone} />;
  const made = machineOf(edited), away = editing && 'machine' in made && editing.profiles.length > 0 && moved(editing, made.machine);
  const cancel = () => {
    if (!editing && advanced) { setAdvanced(false); setProblem(undefined); }
    else onDone();
  };
  const computer = <div className="flex items-center justify-between gap-3">
    <div><p className="text-sm">Computer use</p><p className="text-xs text-muted-foreground">Let agents see and control this desktop when Cua Driver is ready.</p></div>
    <Switch label="Computer use" checked={draft.computerUse !== false} onChange={computerUse => change({ computerUse })} />
  </div>;
  const error = problem && <p role="alert" className="enter col-span-2 text-error-foreground text-xs">{problem.problem}</p>;
  return (
    <form aria-label={editing ? `Edit ${editing.name ?? editing.host}` : 'New machine'} onSubmit={event => { event.preventDefault(); if (!saving) void check(); }}
      onKeyDown={event => { if (advanced || machines.length) escapes(event, cancel); }}>
      {!advanced ? <>
        <div className="mb-3 flex items-center gap-2">
          <label className="relative min-w-0 flex-1">
            <TerminalIcon className="absolute top-2 left-2.5 size-4 text-muted-foreground" />
            <input autoFocus={machines.length > 0} id={`${id}-host`} aria-label="SSH host or user@host" value={value} placeholder="SSH host or user@host" spellCheck={false} autoCapitalize="off" autoCorrect="off"
              onChange={event => { setValue(event.target.value); setProblem(undefined); }} onKeyDown={event => { if (event.key === 'ArrowDown' && matches.length) { event.preventDefault(); aliases.current?.querySelector('button')?.focus(); } }} className={cn(FIELD, 'h-8 ps-8 shadow-xs/5')} />
          </label>
          <Button type="submit" variant="outline" disabled={saving || !value.trim()}>Check</Button>
        </div>
        {error}
        <div className="mb-3">{computer}</div>
        <div className="mb-1 flex items-center justify-between text-muted-foreground text-xs">
          <span>{matches.length > 0 && 'From your SSH config'}</span>
          <div>
            {machines.length > 0 && <Button variant="ghost-muted" size="xs" onClick={cancel}>Cancel</Button>}
            <Button variant="ghost-muted" size="xs" className="-me-2" onClick={() => { change({ ...draftOf(), computerUse: draft.computerUse, ...(current ?? { host: value }) }); setAdvanced(true); }}><ChevronRightIcon />Advanced</Button>
          </div>
        </div>
        {matches.length > 0 && <div ref={aliases} className="max-h-64 overflow-y-auto rounded-lg border p-1" onKeyDown={walk}>
          {matches.map(host => <Button key={host} disabled={saving} aria-label={`Check ${host} from your SSH config`} variant="ghost-muted" className="group flex h-8 w-full justify-start rounded-sm px-2 focus-visible:bg-accent" onClick={() => void check(host)}>
            <ServerIcon /><span className="me-auto truncate font-mono font-normal text-foreground text-sm">{host}</span>
            <ChevronRightIcon className="size-3.5 group-hover:hidden group-focus-visible:hidden" />
            <span className="hidden items-center gap-1.5 font-normal text-xs group-hover:flex group-focus-visible:flex">Check <Kbd><CornerDownLeftIcon className="size-3" /></Kbd></span>
          </Button>)}
        </div>}
      </> : <div className="grid grid-cols-[5.5rem_1fr] items-start gap-x-3 gap-y-2">
        <Row label="Host" hint="An alias from your SSH config, a hostname or an address.">
          {field('host', 'Host', 'lab, lab.example.com or 10.0.0.5')}
        </Row>
        <Row label="Name">{field('name', 'Name', draft.host.trim() || 'The lab')}</Row>
        <Row label="User and port"><div className="flex gap-2">{field('user', 'User', 'From SSH')}<div className="w-24 shrink-0">{field('port', 'Port', '22')}</div></div></Row>
        <Row label="Folder" hint="Where agents start. Defaults to your home folder there.">{field('cwd', 'Folder on the machine', '~')}</Row>
        {editing && <Row label="ID"><p className="pt-1.5 font-mono text-xs wrap-anywhere">{editing.id}</p></Row>}
        <details className="col-span-2 text-xs" open={Boolean(draft.node || draft.pi) || undefined}>
          <summary className="w-fit cursor-pointer rounded-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">Node and Pi on the machine</summary>
          <div className="mt-2 grid grid-cols-[5.5rem_1fr] items-start gap-x-3 gap-y-2">
            <Row label="Node">{field('node', 'Node on the machine', 'node')}</Row>
            <Row label="Pi" hint="Paths on the machine, for when they are not on its PATH.">{field('pi', 'Pi on the machine', 'pi')}</Row>
          </div>
        </details>
        <div className="col-span-2 mt-1">{computer}</div>
        {away && <p role="status" className="col-span-2 text-warning-foreground text-xs">A new address starts with no profiles. Delete any offline copies you don’t want before changing it.</p>}
        {error}
        <div className="col-span-2 mt-1 flex flex-wrap items-center justify-end gap-2">
          {editing && <Button variant="ghost-muted" className="-ms-2.5 me-auto text-error-foreground" disabled={saving} onClick={() => setRemoving(true)}>Remove…</Button>}
          <Button variant="ghost-muted" onClick={cancel}>Cancel</Button>
          <Button type="submit" variant="outline" disabled={saving}>{saving ? <Spinner /> : <CheckIcon />}{editing ? 'Save' : 'Check'}</Button>
        </div>
      </div>}
    </form>
  );
}

function Remove({ machine, cancel, onDone }: { machine: Machine; cancel: () => void; onDone: () => void }) {
  const [saving, save] = useState(false), [problem, setProblem] = useState<string>();
  const name = machine.name ?? machine.host, count = machine.profiles.length;
  const { windows, agents } = useApp();
  const here = windows.filter(w => w.machine === machine.id);
  const active = Object.values(agents).some(list => list.agents.some(agent => agent.machine === machine.id && working(agent)));
  const remove = async (deleteCopies: boolean) => {
    save(true);
    setProblem(undefined);
    const issue = await app.editMachine('removeMachine', { id: machine.id, deleteCopies });
    if (issue) { setProblem(issue); save(false); } else onDone();
  };
  return <div onKeyDown={event => escapes(event, () => { if (!saving) cancel(); })}>
    <p className="font-medium">Remove {name}{address(machine) !== name && ` (${address(machine)})`}?</p>
    <p className="mt-1 text-muted-foreground">{count ? <>
      Also delete {count === 1 ? 'the offline memory copy' : `the offline memory copies for ${count} profiles`} on {name}? Your original memory stays here. Other files on {name} stay there.
    </> : 'Files and any offline copies stay on the machine.'}</p>
    {here.length > 0 && here.every(disposable) && <p className="mt-2 text-muted-foreground text-xs">
      This also closes {here.length} {here.every(w => w.completed) ? 'completed' : 'connected'} {here.length === 1 ? 'window' : 'windows'}.
    </p>}
    {active && <p className="mt-2 text-warning-foreground text-xs">
      Agents may still be working on {name}. Removing it disconnects them without stopping them{count ? ', and deleting copies removes the memory they read from' : ''}.
    </p>}
    {problem && <p role="alert" className="mt-2 text-error-foreground text-xs">{problem}</p>}
    <div className="mt-4 flex flex-wrap items-center justify-end gap-2">
      {saving && <Spinner />}
      <Button autoFocus variant="ghost-muted" disabled={saving} onClick={cancel}>Cancel</Button>
      <Button variant="outline" disabled={saving} onClick={() => void remove(false)}>{count ? 'Remove only' : 'Remove'}</Button>
      {count > 0 && <Button variant="outline" className="text-error-foreground" disabled={saving} onClick={() => void remove(true)}>Remove and delete {count === 1 ? 'copy' : 'copies'}</Button>}
    </div>
  </div>;
}
