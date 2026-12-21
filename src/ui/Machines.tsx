import { CheckIcon, ChevronsUpDownIcon, CircleMinusIcon, DownloadIcon, EllipsisIcon, PlusIcon, RefreshCwIcon, ServerIcon, Trash2Icon, TriangleAlertIcon, WifiOffIcon } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { Machine, MachineCheck, Result } from '../protocol.ts';
import { Diagnostics } from './Diagnostics.tsx';
import { machineDiagnostic } from './diagnostics.ts';
import { escapes, MACHINE, useOverlay, walk } from './keys.ts';
import { MachineForm } from './MachineForm.tsx';
import { address } from './machines.ts';
import { ProfileBadge } from './Profiles.tsx';
import { ConnectedProvider, ProviderLogin } from './ProviderLogin.tsx';
import { app, byName, profileName, type State } from './store.ts';
import { MachineUpdates, RestartHelper } from './Update.tsx';
import { machineUpdate } from './updates.ts';
import { Button, CopyButton, ROW, Spinner, Switch } from './ui.tsx';

/** Machines are saved without access. Only Allow, after a successful check, can turn a profile on. */
export function Machines({ state, visible, onOpen }: { state: State; visible: boolean; onOpen: () => void }) {
  const { machines } = state, [form, setForm] = useState<string>();
  useEffect(() => { void app.readMachines(); }, []);
  if (!machines) return <p className="py-2 text-muted-foreground text-sm"><Spinner className="me-2 inline" />Reading the machines…</p>;
  const fields = { machines, hosts: state.sshHosts ?? [], onDone: () => setForm(undefined) };
  return <>
    {machines.length > 0 && <ul aria-label="Machines" className="mb-3 space-y-3 text-sm">
      {machines.map(machine => <li key={machine.id} aria-label={machine.name ?? machine.host} className="rounded-lg border wrap-anywhere">
        {form === machine.id ? <div className="p-3"><MachineForm {...fields} editing={machine} /></div> :
          <MachineCard key={address(machine)} state={state} machine={machine} visible={visible} onOpen={onOpen} edit={() => setForm(machine.id)} />}
      </li>)}
    </ul>}
    {!machines.length || form === '' ? <MachineForm {...fields} /> : !form && <Button variant="outline" onClick={() => setForm('')}><PlusIcon />Add machine</Button>}
  </>;
}

type Access = { action: 'delete' | 'disable'; profile: string };
/** Distinguish profiles with the same display name before sharing a copy of either. */
function labelOf(state: State, profile: string) {
  const name = profileName(state, profile);
  return state.profiles.some(id => id !== profile && profileName(state, id) === name) ? `${name} (${profile})` : name;
}
const PANEL = 'border-t p-3.5';
const ACTIONS = 'mt-4 flex flex-wrap items-center justify-end gap-2';
const CONNECTION = { disconnected: 'On demand', connecting: 'Connecting…', online: 'Connected', offline: 'Offline' };
const LABEL = { idle: 'Syncs on first use', syncing: 'Syncing memory…', complete: 'Memory synced', offline: 'Sync paused', failed: 'Sync failed', deleted: 'Offline copy deleted' };

function MachineCard({ state, machine, visible, edit, onOpen }: { state: State; machine: Machine; visible: boolean; edit: () => void; onOpen: () => void }) {
  const { id, profiles } = machine, name = machine.name ?? machine.host;
  const connection = profiles.length && state.connections && Object.hasOwn(state.connections, id) ? state.connections[id] : 'disconnected';
  const selected = state.profile && state.selected[state.profile];
  const fromOffline = state.windows.some(w => w.id === selected && w.machine === id && w.offline);
  const check = state.machineChecks && Object.hasOwn(state.machineChecks, id) ? state.machineChecks[id] : undefined;
  const pending = typeof check === 'string', ready = check && !pending && check.status === 'ready';
  const status = profiles.length ? CONNECTION[connection] : ready && 'Ready';
  const checked = profiles.length ? connection === 'online' : ready;
  const [panel, show] = useState<Access | 'allow' | 'closed'>();
  const access = typeof panel === 'object' ? panel : undefined;
  const choices = byName(state).filter(profile => !profiles.includes(profile));
  const start = (plan?: string) => { if (panel === 'closed') show(undefined); void app.checkMachine(id, plan); };
  const cancel = () => show('closed');
  const setup = check && !pending && !ready && panel !== 'closed' && !access;
  const consent = ready && choices.length > 0 && (panel === 'allow' || (!panel && !profiles.length));
  const offer = !setup && choices.length > 0 && (ready || profiles.length > 0);
  const update = machineUpdate(state, machine);
  const { pi, optchat, desktop } = state.versions?.[id] ?? (ready ? check : {});
  const description = checked && ready ? [check.message, check.node && `Node ${check.node}`, pi && `Pi ${pi}`, optchat && `pi-optchat ${optchat}`].filter(Boolean).join(' · ') : '';
  const details = [address(machine) !== name && address(machine), machine.cwd].filter(Boolean).join(' · ');
  return <>
    <div className="flex items-center gap-2 px-3 py-2.5">
      <ServerIcon className="size-4 shrink-0 text-muted-foreground" />
      <div className="min-w-0"><p className="truncate font-medium">{name}</p>{details && <p className="truncate font-mono text-muted-foreground text-xs">{details}</p>}</div>
      {!pending && status && <span title={description} className="ms-1 inline-flex shrink-0 items-center gap-1 text-muted-foreground text-xs">
        {connection === 'offline' ? <WifiOffIcon className="size-3.5 text-warning-foreground" /> : checked && <CheckIcon className="size-3.5 text-success-foreground" />}{status}
      </span>}
      <div className="ms-auto flex shrink-0">
        {!pending && !setup && !consent && !access && <Button autoFocus={visible && fromOffline} variant="ghost-muted" size="xs" disabled={update?.busy} aria-label={`Check ${name}`} onClick={() => start()}>{checked ? <RefreshCwIcon /> : 'Check'}</Button>}
        <Button variant="ghost-muted" size="xs" disabled={pending || update?.busy} aria-label={`Edit ${name}`} onClick={edit}>Edit</Button>
      </div>
    </div>
    {!pending && !setup && <Desktop machine={machine} desktop={desktop ?? (ready ? 'unsupported' : undefined)} />}
    {state.connectedProvider?.machine === id && <div className="mb-2 px-9"><ConnectedProvider state={state} machine={id} /></div>}
    {pending && <div role="status" className={PANEL}>
      <p className="flex items-center gap-2 font-medium"><Spinner />{check === 'checking' ? `Checking ${name}…` : `Installing on ${name}…`}</p>
      <p className="mt-1 text-muted-foreground">{check === 'checking' ? 'Connecting over SSH and looking for Pi.' : 'You can close Settings while this runs.'}</p>
    </div>}
    {visible && setup && <SetupStep machine={machine} check={check} onOpen={onOpen} start={start} cancel={cancel} />}
    {access ? <Confirm key={access.profile} state={state} machine={machine} access={access} cancel={cancel} /> :
      consent ? <Consent state={state} machine={machine} choices={choices} cancel={cancel} /> :
      !pending && <div className="ps-9 pe-3 empty:hidden">
        {profiles.map(profile => <Memory key={profile} id={id} profile={profile} name={labelOf(state, profile)} visible={visible} choose={show} />)}
        {visible && !setup && (ready || profiles.length > 0) && <div className="mb-2"><ProviderLogin ready machine={machine} onOpen={onOpen} /></div>}
        <div className="mb-2 flex flex-wrap items-center gap-1 empty:hidden">
          {offer && <Button variant="ghost-muted" size="xs" className="-ms-2" onClick={() => {
            show('allow'); if (!ready) void app.checkMachine(id);
          }}><PlusIcon />{profiles.length ? 'Allow another profile…' : 'Allow a profile…'}</Button>}
          {!setup && state.versions?.[id] && connection !== 'offline' && !state.versions[id].helperLegacy && !update?.helperPending && !update?.oldHelper && <RestartHelper id={id} name={name} disabled={update?.busy} />}
        </div>
      </div>}
    {update && !pending && !setup && !access && !consent && <MachineUpdates group={update} card />}
  </>;
}

const desktopLabels = {
  ready: 'Desktop ready', headless: 'No display · Sign in to a desktop, then check again',
  missing: 'Cua Driver not installed', permissions: 'Allow Accessibility and Screen Recording for Cua Driver',
  unavailable: 'Desktop unavailable · Check Cua Driver', unsupported: 'Update pi-optchat and the SSH helper for desktop support',
};

function Desktop({ machine, desktop }: { machine: Machine; desktop?: keyof typeof desktopLabels }) {
  const [issue, setIssue] = useState<string>();
  const toggle = async (computerUse: boolean) => {
    const { profiles: _, ...destination } = machine;
    setIssue(await app.editMachine('updateMachine', { ...destination, computerUse }));
  };
  return <div className="mb-3 ps-9 pe-3 text-xs">
    <div className="flex items-center gap-3">
      <div className="flex flex-1 flex-wrap items-baseline gap-x-2">
        <span>Computer use</span>
        <span className="text-muted-foreground">{desktop ? desktopLabels[desktop] : 'Check for desktop support'}</span>
      </div>
      <Switch label={`Computer use on ${machine.name ?? machine.host}`} checked={machine.computerUse !== false} onChange={on => void toggle(on)} />
    </div>
    {issue && <p role="alert" className="text-error-foreground">{issue}</p>}
  </div>;
}

function SetupStep({ machine, check, start, cancel, onOpen }: { machine: Machine; check: MachineCheck; start: (plan?: string) => void; cancel: () => void; onOpen: () => void }) {
  const name = machine.name ?? machine.host;
  const { status, command, plan } = check, install = status === 'install';
  if (status === 'login') return <div className={PANEL} onKeyDown={event => escapes(event, cancel)}>
    <p className="font-medium">Sign in to Pi on {name}</p>
    <ProviderLogin machine={machine} onOpen={onOpen} />
    <Button variant="ghost-muted" className="mt-2 -ms-2" onClick={() => start()}><RefreshCwIcon />Check again</Button>
  </div>;
  return <div className={PANEL} onKeyDown={event => escapes(event, cancel)}>
    <p className="font-medium">{install ? `Set up ${name}?` : <><TriangleAlertIcon className="me-1.5 inline size-4 text-warning-foreground" />Couldn’t set up {name}</>}</p>
    <p className="mt-1 text-muted-foreground">{check.message}</p>
    {command && <code className="mt-2 block rounded-md border bg-muted/50 p-2 text-xs wrap-anywhere">{command}</code>}
    <div className={ACTIONS}>
      {status === 'error' && <div className="me-auto -mt-1.5"><Diagnostics snapshot={machineDiagnostic(machine, check)} onOpen={onOpen} /></div>}
      {command && <div className="first:me-auto"><CopyButton key={command} label="Copy command" text={command}>Copy command</CopyButton></div>}
      {install && plan ? <>
        <Button variant="ghost-muted" onClick={cancel}>Not now</Button>
        <Button className="max-w-full" onClick={() => start(plan)}><DownloadIcon /><span className="truncate">Install on {name}</span></Button>
      </> : <Button onClick={() => start()}><RefreshCwIcon />Retry</Button>}
    </div>
  </div>;
}

function Consent({ state, machine, choices, cancel }: { state: State; machine: Machine; choices: string[]; cancel: () => void }) {
  const [selected, select] = useState(state.profile), [problem, setProblem] = useState<string>(), [saving, save] = useState(false);
  const profile = selected && choices.includes(selected) ? selected : choices[0];
  const label = labelOf(state, profile), name = machine.name ?? machine.host;
  const allow = async () => {
    save(true);
    const issue = await app.editMachine('enableMachine', { id: machine.id, profile, enabled: true });
    if (issue) { setProblem(issue); save(false); } else cancel();
  };
  return <div className={PANEL} onKeyDown={event => escapes(event, cancel)}>
    <div className="flex flex-wrap items-center gap-2 font-medium">Allow
      <label className="relative inline-flex h-7 max-w-full items-center gap-1.5 rounded-[var(--control-radius)] border border-input bg-popover px-2 shadow-xs/5 focus-within:ring-2 focus-within:ring-ring">
        <ProfileBadge name={label} /><span className="truncate">{label}</span><ChevronsUpDownIcon className="size-3.5 shrink-0 text-muted-foreground" />
        <select aria-label="Profile to allow" className="absolute inset-0 w-full cursor-pointer opacity-0" disabled={saving} value={profile} onChange={event => select(event.target.value)}>
          {choices.map(id => <option key={id} value={id}>{labelOf(state, id)}</option>)}
        </select>
      </label> to use {name}?
    </div>
    <p className="mt-2 text-muted-foreground">Agents and connected windows can work on {name}{machine.computerUse !== false && ', including seeing and controlling its desktop when available'}. OptChat will copy the profile’s full memory there and keep it up to date.</p>
    {problem && <p role="alert" className="mt-2 text-error-foreground text-xs">{problem}</p>}
    <div className={ACTIONS}>
      <Button variant="ghost-muted" onClick={cancel}>Not now</Button>
      <Button className="max-w-full" disabled={saving} onClick={() => void allow()}><span className="truncate">Allow {label} on {name}</span></Button>
    </div>
  </div>;
}

/** machineMemory reads local state only. Never wake SSH just to draw the settings. */
function Memory({ id, profile, name, visible, choose }: { id: string; profile: string; name: string; visible: boolean; choose: (next: Access) => void }) {
  const [memory, setMemory] = useState<Result<'machineMemory'>>(), [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null), opener = useRef<HTMLButtonElement>(null);
  useOverlay(open, () => setOpen(false), root, opener);
  useEffect(() => {
    if (!visible) return;
    let stopped = false, timer: number;
    const read = async () => {
      const next = await app.machineMemory('machineMemory', { id, profile });
      if (stopped) return;
      setMemory(next);
      timer = window.setTimeout(read, 2500);
    };
    void read();
    return () => { stopped = true; clearTimeout(timer); };
  }, [visible, id, profile]);
  return <div className="mb-2">
    <div className="flex items-center gap-1.5">
      <ProfileBadge name={name} /><span className="truncate font-medium">{name}</span>
      {memory && <span className="ms-1 shrink-0 text-muted-foreground text-xs">{LABEL[memory.state]}</span>}
      <div ref={root} className="relative ms-auto">
        <Button ref={opener} variant="ghost-muted" size="icon-xs" aria-label={`Manage ${name}`} aria-expanded={open} onClick={() => setOpen(!open)}><EllipsisIcon /></Button>
        {open && <div className="absolute end-0 top-full z-10 mt-1 w-56 rounded-xl border bg-popover p-1 shadow-md" onKeyDown={walk}>
          {memory?.state !== 'deleted' && <button autoFocus className={`${ROW} hover:bg-accent focus-visible:bg-accent`} onClick={() => choose({ action: 'delete', profile })}><Trash2Icon className="size-4 text-muted-foreground" />Delete offline copy…</button>}
          <button autoFocus={memory?.state === 'deleted'} className={`${ROW} hover:bg-accent focus-visible:bg-accent`} onClick={() => choose({ action: 'disable', profile })}><CircleMinusIcon className="size-4 shrink-0 text-muted-foreground" /><span className="truncate">Turn off for {name}…</span></button>
        </div>}
      </div>
    </div>
    {memory?.error && <p className="mt-1 text-error-foreground text-xs">{memory.error}</p>}
  </div>;
}

function Confirm({ state, machine, access, cancel }: { state: State; machine: Machine; access: Access; cancel: () => void }) {
  const { profile, action } = access, { id } = machine, remove = action === 'delete';
  const [saving, save] = useState(false), [problem, setProblem] = useState<string>();
  const label = labelOf(state, profile), name = machine.name ?? machine.host;
  const confirm = async () => {
    save(true);
    const issue = remove ? (await app.machineMemory('deleteMachineMemory', { id, profile })).error : await app.editMachine('enableMachine', { id, profile, enabled: false });
    if (issue) { setProblem(issue); save(false); } else cancel();
  };
  return <div className={PANEL} onKeyDown={event => escapes(event, cancel)}>
    <p className="font-medium">{remove ? `Delete the offline copy of ${label}’s memory on ${name}?` : `Turn off ${name} for ${label}?`}</p>
    <p className="mt-1 text-muted-foreground">{remove ? `The original stays on this ${MACHINE}. If you use ${name} again, OptChat will make a new copy.` : `This leaves any offline copy on ${name}. If you don’t want it there, delete it before turning off access.`}</p>
    {problem && <p role="alert" className="mt-2 text-error-foreground text-xs">{problem}</p>}
    <div className={ACTIONS}>
      <Button autoFocus variant="ghost-muted" disabled={saving} onClick={cancel}>Cancel</Button>
      <Button variant="outline" className="text-error-foreground" disabled={saving} onClick={() => void confirm()}>{saving && <Spinner />}{remove ? 'Delete offline copy' : 'Turn off'}</Button>
    </div>
  </div>;
}
