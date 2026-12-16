import { CheckIcon, PlusIcon, ServerIcon } from 'lucide-react';
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import type { Machine } from '../protocol.ts';
import { escapes } from './keys.ts';
import { address, draftOf, machineId, machineOf, moved, suggested, type Draft } from './machines.ts';
import { app, byName, profileName, type State } from './store.ts';
import { Button, cn, Spinner } from './ui.tsx';

/** Settings → Machines: the computers you reach over SSH where a profile's agents can work too, as the server keeps them
 * (`machines.ts` there). A machine is used only by the profiles turned on under it. One is added from an alias of your SSH
 * config, or typed; edited and removed in the same form, in its place in the list. What a field says is checked here
 * first (`machines.ts`), and what the server refuses is said under the form, which keeps what was typed. */

const FIELD = 'h-7 w-full min-w-0 rounded-[var(--control-radius)] border border-input bg-popover px-2 text-sm outline-none placeholder:text-muted-foreground/70 focus-visible:ring-2 focus-visible:ring-ring aria-invalid:border-error-foreground dark:bg-input/32';
/** The form open: a new machine, or one being edited by its ID. */
type Open = { draft: Draft; editing?: Machine };

export function Machines({ state }: { state: State }) {
  const { machines } = state, [open, setOpen] = useState<Open>();
  // Read each time the tab is shown: your SSH config may have changed since. Changes come as pushes, from any page.
  useEffect(() => { void app.readMachines(); }, []);
  if (!machines) return <p className="py-2 text-muted-foreground text-sm"><Spinner className="me-2 inline" />Reading the machines…</p>;
  const profiles = (machine?: Machine) => [...new Set([...byName(state), ...machine?.profiles ?? []])];
  const taken = machines.map(machine => machine.id), close = () => setOpen(undefined);
  // A new machine is for the profile in front unless you say otherwise: it is in sight, and taken off with a click.
  const add = (host = '') => setOpen({ draft: { ...draftOf(undefined, state.profile ? [state.profile] : []), host, id: machineId(host, taken) } });
  const form = (editing?: Machine) => open && <MachineForm key={editing?.id ?? 'new'} state={state} open={open} taken={taken} profiles={profiles(editing)} onDone={close} />;
  const hosts = suggested(state.sshHosts ?? [], machines);
  return (
    <>
      {machines.length > 0 && (
        <ul aria-label="Machines" className="mb-3 divide-y rounded-lg border">
          {machines.map(machine => open?.editing?.id === machine.id ? <li key={machine.id} className="p-3">{form(machine)}</li> : (
            <MachineRow key={machine.id} state={state} machine={machine} profiles={profiles(machine)} onEdit={() => setOpen({ draft: draftOf(machine), editing: machine })} />
          ))}
        </ul>
      )}
      {open && !open.editing ? <div className="rounded-lg border p-3">{form()}</div> : (
        <div className="flex flex-wrap items-center gap-2">
          {!machines.length && <p className="w-full pb-1 text-muted-foreground text-sm">No machines yet. Agents work on this computer only.</p>}
          <Button variant="outline" onClick={() => add()}><PlusIcon />Add machine</Button>
          {hosts.length > 0 && <>
            <span className="ms-2 text-muted-foreground text-xs">From your SSH config:</span>
            {hosts.map(host => <Button key={host} variant="outline" size="xs" className="font-mono" aria-label={`Add ${host} from your SSH config`} onClick={() => add(host)}>{host}</Button>)}
          </>}
        </div>
      )}
    </>
  );
}

/** A machine: what it is called, where SSH goes, and which profiles use it, each turned on or off with a click. */
function MachineRow({ state, machine, profiles, onEdit }: { state: State; machine: Machine; profiles: string[]; onEdit: () => void }) {
  const [problem, setProblem] = useState<string>(), name = machine.name ?? machine.host;
  const toggle = async (profile: string) => setProblem(await app.editMachine('enableMachine', { id: machine.id, profile, enabled: !machine.profiles.includes(profile) }));
  return (
    <li aria-label={name} className="px-3 py-2.5">
      <div className="flex items-start gap-3">
        <ServerIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
        <div className="min-w-0 flex-1">
          <p className="truncate font-medium text-sm">{name}</p>
          <p className="truncate font-mono text-muted-foreground text-xs">{address(machine)}{machine.cwd && ` · ${machine.cwd}`}</p>
        </div>
        {/* Whether the app can reach it goes here, once the server says. */}
        <Button variant="ghost-muted" size="xs" aria-label={`Edit ${name}`} onClick={onEdit}>Edit</Button>
      </div>
      <Profiles state={state} label={`Profiles that use ${name}`} all={profiles} on={machine.profiles} className="mt-2 ps-7" onToggle={profile => void toggle(profile)} />
      {problem && <p role="alert" className="mt-1.5 ps-7 text-error-foreground text-xs">{problem}</p>}
    </li>
  );
}

/** The profiles as buttons that are pressed while the profile uses the machine. */
function Profiles({ state, label, all, on, className, onToggle }: { state: State; label: string; all: string[]; on: string[]; className?: string; onToggle: (profile: string) => void }) {
  if (!all.length) return <p className={cn('text-muted-foreground text-xs', className)}>No profiles yet.</p>;
  return (
    <div role="group" aria-label={label} className={cn('flex flex-wrap gap-1.5', className)}>
      {all.map(profile => {
        const pressed = on.includes(profile);
        return (
          <button key={profile} type="button" aria-pressed={pressed} onClick={() => onToggle(profile)}
            className={cn('inline-flex h-6 cursor-pointer items-center gap-1 rounded-full border px-2.5 text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring', pressed ? 'border-primary/40 bg-primary/10 text-foreground' : 'text-muted-foreground hover:bg-accent hover:text-foreground')}>
            {pressed && <CheckIcon className="-ms-0.5 size-3" />}{profileName(state, profile)}
          </button>
        );
      })}
    </div>
  );
}

/** One row of the form: what the field is at the left, the field, and under it what it means. */
function Row({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return <>
    <span aria-hidden="true" className="pt-1.5 text-muted-foreground text-xs">{label}</span>
    <div className="min-w-0">{children}{hint && <p className="mt-1 text-muted-foreground text-xs">{hint}</p>}</div>
  </>;
}

/** A machine's form, new or edited. Enter keeps it; Esc or Cancel puts it away and leaves the settings open. A new machine's
 * ID follows the host until it is typed itself. An edited one keeps its ID and the profiles that use it, unless its address
 * changes: a new destination starts with none, which the form says before it is saved. */
function MachineForm({ state, open: { draft: start, editing }, taken, profiles, onDone }: { state: State; open: Open; taken: string[]; profiles: string[]; onDone: () => void }) {
  const [draft, setDraft] = useState(start), [typedId, setTypedId] = useState(false), [saving, setSaving] = useState(false), [removing, setRemoving] = useState(false);
  const [problem, setProblem] = useState<{ problem: string; field?: keyof Draft }>(), id = useId(), fields = useRef<HTMLFormElement>(null);
  const others = taken.filter(other => other !== editing?.id), made = machineOf(draft);
  const change = (patch: Partial<Draft>) => {
    setProblem(undefined);
    setDraft(draft => ({ ...draft, ...patch, ...!editing && !typedId && patch.host !== undefined && { id: machineId(patch.host, others) } }));
  };
  const field = (name: Exclude<keyof Draft, 'profiles'>, label: string, more: { placeholder?: string; mono?: boolean } = {}) => (
    <input id={`${id}-${name}`} aria-label={label} aria-invalid={problem?.field === name || undefined} value={draft[name]} placeholder={more.placeholder} spellCheck={false} autoCapitalize="off" autoCorrect="off"
      onChange={event => { if (name === 'id') setTypedId(event.target.value !== ''); change({ [name]: event.target.value }); }} className={cn(FIELD, more.mono && 'font-mono text-xs')} />
  );
  const done = (why: string | undefined) => { setSaving(false); if (why === undefined) onDone(); else setProblem({ problem: why }); };
  const save = async (event: FormEvent) => {
    event.preventDefault();
    if ('problem' in made) { setProblem(made); return fields.current?.querySelector<HTMLElement>(`#${CSS.escape(`${id}-${made.field}`)}`)?.focus(); }
    if (!editing && others.includes(made.machine.id)) { setProblem({ problem: 'Another machine has this ID.', field: 'id' }); return; }
    setSaving(true);
    // Profiles are left out of a change, so the server keeps them for the same address and drops them for a new one.
    const { profiles: _, ...destination } = made.machine;
    done(await (editing ? app.editMachine('updateMachine', destination) : app.editMachine('addMachine', made.machine)));
  };
  const remove = async () => { if (editing) { setSaving(true); done(await app.editMachine('removeMachine', { id: editing.id })); } };
  const away = editing && 'machine' in made && editing.profiles.length > 0 && moved(editing, made.machine);
  return (
    <form ref={fields} aria-label={editing ? `Edit ${editing.name ?? editing.host}` : 'New machine'} onSubmit={event => void save(event)} onKeyDown={event => escapes(event, onDone)}
      className="grid grid-cols-[5.5rem_1fr] items-start gap-x-3 gap-y-2">
      <Row label="Host" hint="An alias from your SSH config, a hostname or an address. SSH connects with your keys and config.">
        {/* The first field has the keys: a host from your SSH config is there already, and Enter adds it. */}
        <input autoFocus id={`${id}-host`} aria-label="Host" aria-invalid={problem?.field === 'host' || undefined} value={draft.host} placeholder="lab, lab.example.com or 10.0.0.5" spellCheck={false} autoCapitalize="off" autoCorrect="off"
          onChange={event => change({ host: event.target.value })} className={cn(FIELD, 'font-mono text-xs')} />
      </Row>
      <Row label="Name">{field('name', 'Name', { placeholder: draft.host.trim() || 'The lab' })}</Row>
      <Row label="User and port">
        <div className="flex gap-2">
          {field('user', 'User', { placeholder: 'From SSH', mono: true })}
          <div className="w-24 shrink-0">{field('port', 'Port', { placeholder: '22', mono: true })}</div>
        </div>
      </Row>
      <Row label="Folder" hint="Where its agents start. Your home folder there unless you name one.">{field('cwd', 'Folder on the machine', { placeholder: '~', mono: true })}</Row>
      {editing ? (
        <Row label="ID"><p className="pt-1.5 font-mono text-xs">{editing.id}</p></Row>
      ) : (
        <Row label="ID" hint="How agents name this machine. Lowercase letters, digits, dots, hyphens and underscores.">{field('id', 'Machine ID', { placeholder: 'lab', mono: true })}</Row>
      )}
      <details className="col-span-2 text-xs" open={Boolean(start.node || start.pi) || undefined}>
        <summary className="w-fit cursor-pointer rounded-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">Node and Pi on the machine</summary>
        <div className="mt-2 grid grid-cols-[5.5rem_1fr] items-start gap-x-3 gap-y-2">
          <Row label="Node">{field('node', 'Node on the machine', { placeholder: 'node', mono: true })}</Row>
          <Row label="Pi" hint="Paths on the machine, for when they are not on its PATH.">{field('pi', 'Pi on the machine', { placeholder: 'pi', mono: true })}</Row>
        </div>
      </details>
      {!editing && <Row label="Used by" hint="Only these profiles' agents can work there.">
        <Profiles state={state} label="Profiles that use the new machine" all={profiles} on={draft.profiles} className="pt-0.5"
          onToggle={profile => change({ profiles: draft.profiles.includes(profile) ? draft.profiles.filter(name => name !== profile) : [...draft.profiles, profile] })} />
      </Row>}
      {away && <p role="status" className="col-span-2 text-warning-foreground text-xs">A new address starts with no profiles. Turn them on again once it is saved.</p>}
      {problem && <p role="alert" className="enter col-span-2 text-error-foreground text-xs">{problem.problem}</p>}
      <div className="col-span-2 mt-1 flex flex-wrap items-center justify-end gap-2">
        {editing && (removing ? <>
          <span className="me-auto text-xs">Remove {editing.name ?? editing.host}? Its files on the machine stay.</span>
          <Button variant="ghost-muted" onClick={() => setRemoving(false)}>Keep</Button>
          <Button variant="outline" className="text-error-foreground" disabled={saving} onClick={() => void remove()}>Remove</Button>
        </> : <Button variant="ghost-muted" className="-ms-2.5 me-auto text-error-foreground" onClick={() => setRemoving(true)}>Remove…</Button>)}
        {!removing && <>
          <Button variant="ghost-muted" onClick={onDone}>Cancel</Button>
          <Button type="submit" variant="outline" disabled={saving}>{saving ? <Spinner /> : editing ? <CheckIcon /> : <PlusIcon />}{editing ? 'Save' : 'Add machine'}</Button>
        </>}
      </div>
    </form>
  );
}
