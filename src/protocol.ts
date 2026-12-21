import type { Entry } from 'pi-optchat/core';
import type { controlImport, Conversation, ImportMode, ImportPreview, ImportStatus, RunState, Source } from 'pi-optchat/files';
import { Type, type Static, type TSchema } from 'typebox';
import { THINKING } from './models.ts';

/** The protocol between the app's server and its UI: one WebSocket carrying JSON. The client sends requests and gets one response
 * each; the server also pushes what happens in windows. Every type the UI needs is inferred from the schemas in this file, which
 * imports nothing from Node. */

/** What the desktop app's preload gives its page, as `window.optchat` (`src/desktop/preload.ts`): the path of a file dropped
 * on it. A page in a browser has none. */
export interface Desktop { pathOf: (file: File) => string }

const id = Type.Integer({ minimum: 0 });
/** The longest name a window is given, as pi-optchat cuts a run's title. */
export const NAME = 128;
/** The longest name a profile is shown by, as long as the longest profile id pi-optchat takes. */
export const PROFILE_NAME = 64;
/** The most lines, and the most runs, one `refs` asks of. */
export const REFS = 500;

/** A message of a profile's log, as pi-optchat keeps it (its `Entry`): `user` (your words), `talk` (the agent's replies), `tool`
 * and `echo` (tool calls and results), `note`, `work` (subagent reports). One with an `origin` is imported history. */
export const Message = Type.Unsafe<Entry>({});
export type Message = Entry;

/** Who said a message: one of the kinds above. */
const Kind = Type.Unsafe<Entry['kind']>(Type.String());
/** A line of the summary tree, in pi-optchat's own notation: the `n` messages from `id` on, summarized in `text` as pi-optchat
 * keeps it. No `text` means its summary is not built yet. A line of one message has its `kind`. `from` and `to` are the dates of its earliest and latest message. */
export const Line = Type.Object({ id, n: Type.Integer({ minimum: 1 }), text: Type.Optional(Type.String()), kind: Type.Optional(Kind), from: Type.String(), to: Type.String() });
export type Line = Static<typeof Line>;
/** A message that a search found: message `id`, with who said it (`kind`), when (`date`) and whether it is `imported` history,
 * and the stretch of it around where it first says what was searched for: `lead`, then the `match` as the message writes it,
 * then `rest`. A stretch that is cut from more begins or ends with an ellipsis. */
export const Hit = Type.Object({
  id, kind: Kind, date: Type.String(), imported: Type.Optional(Type.Boolean()),
  lead: Type.String(), match: Type.String(), rest: Type.String(),
});
export type Hit = Static<typeof Hit>;

/** A record Pi wrote in RPC mode, passed through as it is: a session event (`agent_start`, `message_update`, `tool_execution_end`,
 * ...) or an `extension_ui_request`. Pi's docs (rpc.md, json.md, rpc-extension-ui.md) define them; the server reads only what tells it a window's state. */
export const PiRecord = Type.Intersect([Type.Object({ type: Type.String() }), Type.Record(Type.String(), Type.Unknown())]);
export type PiRecord = Static<typeof PiRecord>;

/** A model and how hard it thinks, as pi-optchat names one in a profile (its `ModelChoice`): Pi's `provider`, the model's id
 * there, and one of Pi's thinking levels. */
const Thinking = Type.Enum([...THINKING]);
export const ModelChoice = Type.Object({ provider: Type.String(), model: Type.String(), thinking: Thinking });
export type ModelChoice = Static<typeof ModelChoice>;
/** A command Pi runs for a message that begins with `/` and its name: an extension's, a prompt template, or a skill
 * (`skill:<name>`). */
export const Command = Type.Object({ name: Type.String(), description: Type.Optional(Type.String()), source: Type.Enum(['extension', 'prompt', 'skill']) });
export type Command = Static<typeof Command>;
/** What a model costs, in dollars per million tokens, as Pi's catalog has it: of input that is new, of output (its thinking
 * too), of input read from a cache and written to one. A provider of models that are free, or one Pi has no price of, says 0. */
export const Price = Type.Object({ input: Type.Number(), output: Type.Number(), cacheRead: Type.Number(), cacheWrite: Type.Number() });
export type Price = Static<typeof Price>;
/** A model Pi can use now, as Pi lists it: its `name`, the `levels` it can think at (`off` alone for one that does not
 * reason), and its `cost`, where Pi has one. */
export const Offered = Type.Object({ provider: Type.String(), id: Type.String(), name: Type.String(), levels: Type.Array(Thinking), cost: Type.Optional(Price) });
export type Offered = Static<typeof Offered>;
/** A file or a folder (`dir`) a message can name with `@`, by its path under the folder the window runs in. */
export const Mention = Type.Object({ path: Type.String(), dir: Type.Boolean() });
export type Mention = Static<typeof Mention>;

/** A window is a conversation in the app, and one Pi process when it runs. `role` is its place in the app and never changes: the
 * profile's `main` chat, or a `connected` window beside it, whose conversation ends in a handoff to the main chat.
 * The main window's Pi owns the profile. While a Pi outside the app holds it (one in a terminal), the main window says who in
 * `outside` (`unknown` when that Pi does not say) and takes no prompt; a connected window's Pi only ever joins, that one too. `completed` is pi-optchat's word that a
 * connected window's conversation is handed off; its next prompt begins a new conversation in it, and `since` is then when the
 * last one was handed off, as pi-optchat says it: what its Pi said before then belongs to conversations the main chat has.
 * `stopped`: no process (not started yet, closed, or it exited: `error` says why if it failed). `idle` and `running`: whether the
 * agent is in a run. `closed`: a connected window that is gone, pushed once as it leaves the list. `seq` is the number of the last
 * record the window pushed. `cwd` is where its Pi runs, set when the window is first opened.
 * `model` is what its agent runs on: its Pi's own word once that runs. Before, it is the model you picked for the window,
 * which its Pi is given as it starts, or for the main chat the one it was last on, which pi-optchat keeps in the profile and
 * starts it on. With neither it is absent: the window starts on Pi's default, which `models` tells.
 * `completing`: a connected window's Complete is under way, however it was asked (a button, or `/complete` typed): from the
 * moment it is sent until its Pi has answered, which pi-optchat does once the handoff is written and handed over.
 * `stale`, on a main window: its Pi still runs the Pi or pi-optchat it started on, older than the one installed since (named
 * with its version, as `Pi 1.5.3`), and was at work when the server looked, so it was not started again unasked (`restart`).
 * `name`, on a connected window: what you called it (`rename`), which takes precedence over the generated `title`.
 * `title` belongs to the conversation, not the window. `titling` is set while its title is being generated.
 * `agent`, on a connected window: the conversation it is in, by the id pi-optchat gives it in the main chat (the agent's id its
 * report that the window was opened and its handoff are headed with), once its Pi has said it. A new conversation has a new one. */
export const WindowState = Type.Object({
  id: Type.String(), profile: Type.String(), role: Type.Enum(['main', 'connected']), cwd: Type.String(), machine: Type.Optional(Type.String()),
  status: Type.Enum(['stopped', 'starting', 'idle', 'running', 'closed']), seq: id,
  /** A remote owner can keep the conversation alive even after its window Pi exits. */
  persistent: Type.Optional(Type.Boolean()),
  /** Stable link from an open_window card until the empty tab gets its first message. */
  emptyRef: Type.Optional(Type.String()),
  /** An unprompted connected window can be replaced even if looking up slash commands started its Pi. */
  unused: Type.Optional(Type.Boolean()), closeFailed: Type.Optional(Type.Boolean()), offline: Type.Optional(Type.Boolean()), completionQueued: Type.Optional(Type.Boolean()), completed: Type.Optional(Type.Boolean()), completing: Type.Optional(Type.Boolean()), since: Type.Optional(Type.Number()), error: Type.Optional(Type.String()),
  outside: Type.Optional(Type.Union([Type.Object({ pid: Type.Integer(), host: Type.String(), cwd: Type.String() }), Type.Literal('unknown')])),
  /** Editable follow-ups, not Pi's native steering queue. Only an editor needs the actual image bytes. */
  queue: Type.Optional(Type.Object({
    items: Type.Array(Type.Object({ id: Type.String(), text: Type.String(), images: id })),
    editing: Type.Optional(Type.String()), sending: Type.Optional(Type.String()), paused: Type.Optional(Type.String()),
  })),
  model: Type.Optional(ModelChoice), stale: Type.Optional(Type.String()), name: Type.Optional(Type.String({ maxLength: NAME })), agent: Type.Optional(Type.String()),
  title: Type.Optional(Type.String({ maxLength: NAME })), titling: Type.Optional(Type.Boolean()),
});
export type WindowState = Static<typeof WindowState>;

/** An issue or pull request the chat named: `repo` is `owner/name`, `at` the last message that names it, `url` its address,
 * made from those parts. `kind` is what the address says until GitHub has said. The rest is
 * GitHub's, and absent until it has answered, or when it does not show the item to this login: `state` (a `draft` is an open pull
 * request that is one), and for an open pull request how its `checks` stand and what its `review` came to. */
export const GitHubItem = Type.Object({
  repo: Type.String(), number: Type.Integer({ minimum: 1 }), url: Type.String(), kind: Type.Enum(['pull', 'issue']), at: id,
  title: Type.Optional(Type.String()), state: Type.Optional(Type.Enum(['open', 'draft', 'merged', 'closed'])),
  checks: Type.Optional(Type.Enum(['passing', 'failing', 'pending'])), review: Type.Optional(Type.Enum(['approved', 'changes_requested', 'review_required'])),
});
export type GitHubItem = Static<typeof GitHubItem>;

/** The app's own settings, kept in its own folder (never in pi-optchat's). `cwd`: where new windows run; your home directory
 * when it is not set. `theme`: light or dark, the system's by default. `palette`: the theme drawn in light and the one in dark,
 * each by its id (`ui/themes.ts`), and the app's own colours where none is named. `art`: whether a theme that has a drawing
 * for the top of the sidebar shows it. `awake`: whether the desktop app keeps the Mac from sleeping while agents work, which
 * it does until you turn it off; a browser cannot. `editor`: the one files open in, as you picked it from those `editors`
 * lists (an id of `EDITORS` in `server/files.ts`). `reports`: how the reports of agents that arrive together are drawn, as tabs
 * (one shown at a time) or as sections of one card, one under the other. `names`: the name each profile is shown by, by its id,
 * where you gave it one; pi-optchat knows the profile by its id alone, which stays as it was. */
const Theme = Type.Enum(['system', 'light', 'dark']);
const Reports = Type.Enum(['tabs', 'sections']);
const Palette = Type.Object({ light: Type.Optional(Type.String()), dark: Type.Optional(Type.String()) });
const Shown = Type.String({ minLength: 1, maxLength: PROFILE_NAME });
export const Settings = Type.Object({ cwd: Type.Optional(Type.String()), theme: Theme, palette: Type.Optional(Palette), art: Type.Boolean(), awake: Type.Boolean(), editor: Type.Optional(Type.String()), reports: Reports, names: Type.Optional(Type.Record(Type.String(), Shown)) });
export type Settings = Static<typeof Settings>;

/** What a machine's fields must be, which the settings page checks too, to say in words what is wrong before it asks. `id`: a
 * stable name in spawn and in remote run records, distinct from the SSH alias and optional display name. */
export const MACHINE_FIELDS = { id: /^(?!main$|[0-9]+$)[a-z0-9][a-z0-9._-]*$/, host: /^(?!-)[a-zA-Z0-9._:%-]+$/, user: /^(?!-)[a-zA-Z0-9._-]+$/, path: /^[^\x00-\x1f\x7f]+$/ };
const MachineId = Type.String({ pattern: MACHINE_FIELDS.id.source, maxLength: 64 });
const RemotePath = Type.String({ minLength: 1, pattern: MACHINE_FIELDS.path.source });
const OptIns = Type.Array(Type.String({ minLength: 1, maxLength: PROFILE_NAME }), { uniqueItems: true });
const destination = {
  id: MachineId, name: Type.Optional(Type.String({ minLength: 1, maxLength: NAME })),
  host: Type.String({ pattern: MACHINE_FIELDS.host.source }), computerUse: Type.Optional(Type.Boolean()),
  user: Type.Optional(Type.String({ pattern: MACHINE_FIELDS.user.source })),
  port: Type.Optional(Type.Integer({ minimum: 1, maximum: 65535 })),
  cwd: Type.Optional(RemotePath), node: Type.Optional(RemotePath), pi: Type.Optional(RemotePath),
};
/** Only the profiles explicitly named here may use this machine. */
export const Machine = Type.Object({ ...destination, profiles: OptIns }, { additionalProperties: false });
export type Machine = Static<typeof Machine>;
const PiPackage = Type.Object({
  name: Type.String(), version: Type.Optional(Type.String()), kind: Type.Enum(['npm', 'git', 'folder', 'other']),
  source: Type.Optional(Type.String()), identity: Type.Optional(Type.String()), required: Type.Boolean(), pinned: Type.Boolean(), filtered: Type.Boolean(), installed: Type.Boolean(),
});
export type PiPackage = Static<typeof PiPackage>;
const PackageChange = Type.Object({ action: Type.Enum(['install', 'update', 'remove']), source: Type.String({ minLength: 1, maxLength: 512 }) });
export type PackageChange = Static<typeof PackageChange>;
const MachineProfile = Type.Object({ id: MachineId, profile: Type.String() });
const MachineMemory = Type.Object({ state: Type.Enum(['idle', 'syncing', 'complete', 'offline', 'failed', 'deleted']), error: Type.Optional(Type.String()) });
const Machines = Type.Object({ machines: Type.Array(Machine) });
const desktop = Type.Optional(Type.Enum(['ready', 'headless', 'missing', 'permissions', 'unavailable']));
export const MachineVersions = Type.Object({
  desktop,
  pi: Type.Optional(Type.String()), optchat: Type.Optional(Type.String()), updatable: Type.Optional(Type.Boolean()),
  restart: Type.Optional(Type.Boolean()), busy: Type.Optional(Type.Boolean()), error: Type.Optional(Type.String()),
  oldHelper: Type.Optional(Type.Boolean()), helperLegacy: Type.Optional(Type.Boolean()), helperPending: Type.Optional(Type.Boolean()),
});
export type MachineVersions = Static<typeof MachineVersions>;
const Versions = Type.Optional(Type.Record(Type.String(), MachineVersions));
const Connections = Type.Record(Type.String(), Type.Enum(['disconnected', 'connecting', 'online', 'offline']));
/** The providers the app starts a sign-in for, by Pi's name for them: the ones Pi signs in to with an account, in the browser.
 * A sign-in is only ever started for one of these. */
const Account = Type.Enum(['anthropic', 'openai-codex', 'github-copilot']);
/** A setup check is a snapshot, not a connection indicator. Only an explicit install may echo the plan. */
const MachineCheck = Type.Object({
  desktop,
  updatable: Type.Optional(Type.Boolean()), status: Type.Enum(['ready', 'install', 'login', 'error']), message: Type.String(), plan: Type.Optional(Type.String()),
  command: Type.Optional(Type.String()), terminal: Type.Optional(Type.Boolean()), signIns: Type.Optional(Type.Record(Account, Type.String())),
  node: Type.Optional(Type.String()), pi: Type.Optional(Type.String()), optchat: Type.Optional(Type.String()),
});
export type MachineCheck = Static<typeof MachineCheck>;

/** One thing the app needs before it can run a chat. `ok`: there and new enough. `missing`: not there. `old`: there, and too
 * old. `unknown`: could not be told (Pi itself is missing, or did not answer). `message` says what is wrong and what to do in
 * the other states, and `command` is the exact line that does it in a terminal; `path` is where it was found. `latest`: a
 * newer one that is out, which `message` tells of; `checked`: the app has heard what is out, so no `latest` means it is up to
 * date (until then it may not be). `installable`: the app can put it right or update it itself (`install`),
 * which it does only when you ask, and only for what it can change: Pi (the app's own with npm, one of yours with Pi's own
 * `pi update self`), and a pi-optchat that Pi installed from npm. Never a pi-optchat that is a folder on your disk. */
const Need = Type.Object({
  state: Type.Enum(['ok', 'missing', 'old', 'unknown']), version: Type.Optional(Type.String()), path: Type.Optional(Type.String()),
  latest: Type.Optional(Type.String()), checked: Type.Optional(Type.Boolean()), message: Type.Optional(Type.String()), command: Type.Optional(Type.String()), installable: Type.Optional(Type.Boolean()),
});
/** What the app can install. */
const Installed = Type.Enum(['pi', 'optchat']);
/** What the app needs, and whether it is there: Pi (`shell`: for the Pi the app installed
 * into its own folder, the line that puts it on your PATH), pi-optchat in that Pi, and a model provider that is logged in
 * (`providers`: those that are; `terminal`: the app can open a terminal here for Pi's sign-in, `signIn`). `job` is an install in progress or its result (a failure goes away once the requested version is installed). `line` is the latest line it
 * printed, `command` the command that failed (if one ran), and `output` the end of what it printed. */
export const Setup = Type.Object({
  targets: Type.Optional(Type.Object({ pi: Type.Optional(Type.String()), optchat: Type.Optional(Type.String()) })),
  pi: Type.Intersect([Need, Type.Object({ shell: Type.Optional(Type.String()) })]),
  optchat: Need,
  login: Type.Intersect([Need, Type.Object({ providers: Type.Array(Type.String()), terminal: Type.Optional(Type.Boolean()) })]),
  job: Type.Optional(Type.Object({
    what: Installed, state: Type.Enum(['running', 'done', 'failed']), line: Type.String(),
    command: Type.Optional(Type.String()), output: Type.Optional(Type.String()),
  })),
});
export type Setup = Static<typeof Setup>;

/** A subagent of a profile's main agent, from the record pi-optchat keeps of it (its `RunInfo`). `state` is pi-optchat's:
 * `running`, `waiting` (for its own agents' reports), `paused`, `stopping`, or ended as `completed`, `failed`, `stopped` or
 * `interrupted`. A local agent saved as working when no Pi has the profile open is `interrupted`; one on another `machine`
 * keeps its last reported state (`offline` on a connection failure or withdrawn access, not deliberate sleep). `started` and `ended` are times in milliseconds, `parent` the agent that started it, when one
 * did. `doing`: the tool calls it is waiting on now. `headline`: the first line of what it reported. */
export const Agent = Type.Object({
  computer: Type.Optional(Type.Boolean()),
  id: Type.String(), title: Type.Optional(Type.String()), task: Type.String(), model: Type.String(), state: Type.Unsafe<RunState>(Type.String()),
  started: Type.Number(), ended: Type.Optional(Type.Number()), parent: Type.Optional(Type.String()), machine: Type.Optional(Type.String()), offline: Type.Optional(Type.Boolean()),
  doing: Type.Array(Type.Object({ name: Type.String(), args: Type.Record(Type.String(), Type.Unknown()) })), headline: Type.Optional(Type.String()),
});
export type Agent = Static<typeof Agent>;
/** A connected window whose conversation has ended and whose handoff the main chat's Pi is writing, by its run: `id` is the
 * agent's id the window's line in the chat goes by, `task` its first message. Only while a Pi has the profile open: none is
 * written otherwise. */
export const Handing = Type.Pick(Agent, ['id', 'task']);
export type Handing = Static<typeof Handing>;

/** One of a profile's settings, as pi-optchat describes it (its `SETTINGS`) and as the profile has it (`value`). A `toggle` is
 * on or off; a `number` is whole, from `min` to `max` where it has them, of a `unit` where it has one; a `percent` is kept as
 * a fraction of 1. `applies` says when a change takes hold. */
export const Setting = Type.Object({
  key: Type.String(), kind: Type.Enum(['number', 'toggle', 'percent']), label: Type.String(), description: Type.String(), applies: Type.String(),
  value: Type.Union([Type.Number(), Type.Boolean()]), default: Type.Union([Type.Number(), Type.Boolean()]),
  min: Type.Optional(Type.Number()), max: Type.Optional(Type.Number()), unit: Type.Optional(Type.String()),
});
export type Setting = Static<typeof Setting>;
export const COMPUTER_MODES = ['standard', 'bounded', 'unrestricted'] as const;
const ComputerMode = Type.Enum([...COMPUTER_MODES]);
const ComputerStatus = Type.Object({
  os: Type.String(), installed: Type.Boolean(), ready: Type.Boolean(), binary: Type.Optional(Type.String()), issue: Type.Optional(Type.String()),
  canEnableChrome: Type.Optional(Type.Boolean()),
  daemon: Type.Optional(Type.Object({
    running: Type.Boolean(), pid: Type.Optional(Type.Integer({ minimum: 1 })), mode: Type.Optional(ComputerMode),
    existingProfileGrant: Type.Optional(Type.Boolean()), launchAgent: Type.Boolean(),
  })),
  permissions: Type.Optional(Type.Object({ accessibility: Type.Boolean(), screenRecording: Type.Boolean() })),
});
/** What pi-optchat keeps of a profile for you to change: its `settings`, in pi-optchat's order; the model that writes its
 * summaries (`compactor`, a new profile's being `standard`) and the one its agents run on (`subagent`); and its
 * `instructions`, the profile's AGENTS.md, which its agents are given every turn. `os` is the server platform, not a saved setting. */
export const Config = Type.Object({
  os: Type.String(), computer: Type.Optional(ModelChoice), computerPermissionMode: Type.Optional(ComputerMode),
  settings: Type.Array(Setting), compactor: ModelChoice, standard: ModelChoice, subagent: ModelChoice, instructions: Type.String(),
});
export type Config = Static<typeof Config>;

/** Tokens and dollars as pi-optchat's usage ledger counts them (its `UsageTotals`): `input` is what was neither read from the
 * cache nor written to it, and `cost` is at the provider's API prices, which a subscription does not bill. With them,
 * `cached`: how much of all that went in was read from the cache, a whole percent, by pi-optchat's own sum (its `cacheShare`). */
const amount = Type.Number({ minimum: 0 });
const used = {
  usage: Type.Object({ input: amount, output: amount, cacheRead: amount, cacheWrite: amount, totalTokens: amount, cost: Type.Object({ input: amount, output: amount, cacheRead: amount, cacheWrite: amount, total: amount }) }),
  cached: Type.Integer({ minimum: 0, maximum: 100 }),
};
/** What a profile used in a `range`, from pi-optchat's ledger and summed by pi-optchat (its `summarizeUsage`, which is what
 * `/optchat usage` shows in a terminal): all of it (`usage`, `cached`), and the same for each role that used something
 * and for each of a role's models. `ranges` are those there are to ask for. `bars` are the spending over time, oldest first,
 * from the first of it to now: each begins at `start` and lasts a `step` (five `minutes`, an `hour`, a `day` or a `month`,
 * by how long ago the first was), with its cost by role. `warnings` are pi-optchat's, about lines of the ledger it could not read.
 * `limits` are the subscription's, whatever the range, where pi-optchat has saved them. */
/** How much of a subscription's limits is used, as its provider said with its latest answer to the profile (pi-optchat's
 * `Limits`, which only Anthropic gives): when that was (`at`), each window it counts in (five hours, seven days, and the
 * extra usage a month may spend, `overage`) with the share `used` (1 is all of it), when it `resets` and whether it is `reached`; whether requests past a reached limit go
 * through as extra usage (`overage`); and when a request was last `refused` for a rate limit since. Dates are ISO. */
export const Limits = Type.Object({
  at: Type.String(), overage: Type.Boolean(), refused: Type.Optional(Type.String()),
  limits: Type.Array(Type.Object({ window: Type.Enum(['5h', '7d', 'overage']), used: amount, resets: Type.String(), reached: Type.Boolean() })),
});
export type Limits = Static<typeof Limits>;
export const Usage = Type.Object({
  ranges: Type.Array(Type.String()), range: Type.String(), ...used,
  roles: Type.Array(Type.Object({ role: Type.Enum(['main', 'subagent', 'compactor', 'import']), ...used, models: Type.Array(Type.Object({ model: Type.String(), ...used })) })),
  step: Type.Enum(['minutes', 'hour', 'day', 'month']),
  bars: Type.Array(Type.Object({ start: Type.String(), tokens: amount, cost: Type.Object({ main: amount, subagent: amount, compactor: amount, import: amount }) })),
  warnings: Type.Array(Type.String()),
  limits: Type.Optional(Limits),
});
export type Usage = Static<typeof Usage>;

/** Where another tool's history comes from (pi-optchat's `Source`): Claude Code's conversations, its memories (a file a note),
 * Codex, Pi and OMP, and a ChatGPT export. */
export const SOURCES = ['claude', 'claude-memory', 'codex', 'pi', 'chatgpt'] as const satisfies readonly Source[];
const From = Type.Enum([...SOURCES]);
/** How an import joins the memory (pi-optchat's `ImportMode`), and what can be done to one under way. */
export const MODES = ['append', 'rebuild'] as const satisfies readonly ImportMode[];
export const ACTIONS = ['pause', 'resume', 'discard'] as const satisfies readonly Parameters<typeof controlImport>[1][];
/** A conversation another tool kept, as the server's scan found it (pi-optchat's `Conversation`, without its file, which only
 * the server knows): its `title`, its `project` (the folder it ran in, with your home folder as `~`), when it began (`date`)
 * and its `size` in bytes. A memory of Claude Code's is one too. */
export type Found = Omit<Conversation, 'source' | 'file' | 'exported'> & { machine?: string };
const Found = Type.Unsafe<Found>(Type.Object({}));
/** Conversations picked for an import, by their source and id in the scan: the page never names a file. */
const Picked = Type.Array(Type.Object({ source: From, id: Type.String(), machine: Type.Optional(MachineId) }));
const Scan = Type.Object({ found: Type.Array(Found), warnings: Type.Array(Type.String()), note: Type.Optional(Type.String()) });
/** How an import of a profile stands, as pi-optchat says it (its `ImportStatus`): `idle` (none, or the last one finished),
 * `running`, `paused` (also when the Pi that ran it is gone) or `failed`, with its numbers. */
const Status = Type.Unsafe<ImportStatus>(Type.Object({}));
export type { ImportPreview, ImportStatus };
/** How much of a ChatGPT export one `importUpload` carries at most, in characters of base64: 6 MiB of the file, in whole 4-character groups. */
export const PIECE = 8 << 20;

const Image = Type.Object({ type: Type.Literal('image'), data: Type.String(), mimeType: Type.String() });
export const FollowUp = Type.Object({ text: Type.String(), images: Type.Optional(Type.Array(Image)) });
export type FollowUp = Static<typeof FollowUp>;
const chatFile = { window: Type.String(), run: Type.Optional(Type.String()), path: Type.String({ maxLength: 1024 }) };
const queued = Type.Object({ window: Type.String(), id: Type.String() });
const target = Type.Object({ window: Type.String() });
/** A run's messages that wait for the agent: those that steer it, and those for after it. */
const Queue = Type.Object({ steering: Type.Array(Type.String()), followUp: Type.Array(Type.String()) });
const none = Type.Object({});
const method = <P extends TSchema, R extends TSchema>(params: P, result: R) => ({ params, result });

const version = Type.String();
/** What the desktop app's updater is doing (docs/desktop.md): nothing (and whether it has `looked` since the app opened, and
 * found nothing newer), looking, downloading a version (`percent` of its file), waiting with it `ready` to take the app's
 * place at the next quit, knowing of one this copy cannot install itself (`manual`, with the release's `page`), or `failed`,
 * with why in the error's own words. */
export const Updating = Type.Union([
  Type.Object({ state: Type.Literal('idle'), looked: Type.Boolean() }),
  Type.Object({ state: Type.Literal('looking') }),
  Type.Object({ state: Type.Literal('downloading'), version, percent: Type.Integer({ minimum: 0, maximum: 100 }) }),
  Type.Object({ state: Type.Literal('ready'), version }),
  Type.Object({ state: Type.Literal('manual'), version, page: Type.String() }),
  Type.Object({ state: Type.Literal('failed'), error: Type.String() }),
]);
export type Updating = Static<typeof Updating>;

/** Every request: what it takes and what it answers. */
export const methods = {
  /** The profiles on disk. */
  profiles: method(none, Type.Object({ profiles: Type.Array(Type.Object({ name: Type.String() })) })),
  /** Makes a new, empty profile, as pi-optchat makes one (its `createProfile`): refused when the name is not one pi-optchat
   * takes, or is taken. Of a profile that exists, the app changes only its settings and its instructions (`configure`, `instruct`), and those by pi-optchat's hand too. */
  createProfile: method(Type.Object({ name: Type.String() }), none),
  /** The `limit` chat messages before log entry `before` (newest by default), oldest first. `start` is the next `before`,
   * zero when no chat messages remain. `total` is the full log length, including imports, for numbering live messages. */
  history: method(Type.Object({ profile: Type.String(), before: Type.Optional(id), limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 500 })) }),
    Type.Object({ total: id, start: id, messages: Type.Array(Message) })),
  /** The memory view: the lines the agent reads its memory as, oldest first, tiling the whole log. `size` is how many bytes
   * they are as the agent gets them, of the `budget` pi-optchat keeps the view under. It is read from the profile's files, so
   * it can trail a running chat by what its Pi has not written yet. `memory` names the memory it is of: a line is the same
   * line only for as long as that stays. */
  view: method(Type.Object({ profile: Type.String() }), Type.Object({ memory: Type.String(), total: id, lines: Type.Array(Line), size: id, budget: id })),
  /** Opens line `id`+`n` into the two lines of `n`/2 under it (`n` at least 2; a line of one message opens with `original`). */
  zoom: method(Type.Object({ profile: Type.String(), id, n: Type.Integer({ minimum: 2 }) }), Type.Object({ lines: Type.Array(Line) })),
  /** Message `id` as it was said, under a line of one message. A tool call comes with what it printed, and what a tool
   * printed with its call, since the chat draws the two as one row. */
  original: method(Type.Object({ profile: Type.String(), id }), Type.Object({ messages: Type.Array(Message) })),
  /** The messages that contain `text`, as the agent's own `search` tool finds them (pi-optchat's `Memory.search`): the messages
   * as they were said, never their summaries nor a logged zoom or search, in any case, newest first. `hits` are the newest 20
   * of those before message `before` (of all, without it), and `more` is how many older ones that leaves. */
  search: method(Type.Object({ profile: Type.String(), text: Type.String({ minLength: 1 }), before: Type.Optional(id) }), Type.Object({ hits: Type.Array(Hit), more: id })),
  /** What the chat's tool calls and reports name by number, so the page can say it in words: when the messages `id`+`n` of
   * `lines` were said (`from` and `to`, as a `Line` has them), and what each run of `runs` (an agent, or a connected window) is
   * called: the title it was started under, or else the first line of its task. What the profile does not have is left out. */
  refs: method(Type.Object({ profile: Type.String(), lines: Type.Array(Type.Object({ id, n: Type.Integer({ minimum: 1 }) }), { maxItems: REFS }), runs: Type.Array(Type.String(), { maxItems: REFS }) }),
    Type.Object({ lines: Type.Array(Type.Object({ id, n: Type.Integer({ minimum: 1 }), from: Type.String(), to: Type.String() })), runs: Type.Array(Type.Object({ id: Type.String(), title: Type.String() })) })),

  /** A profile's subagents, read from disk: those at work, and the newest `limit` of those that have ended (30 unless said);
   * `more` is how many ended ones that leaves out. No Pi is asked, so the list is there whether or not one runs. `under`: only
   * the agents that run started and theirs, all the way down: a connected window's, by its conversation (its `agent`). `handing`:
   * the connected windows whose handoff is being written, when there are any, in the profile's list alone. */
  agents: method(Type.Object({ profile: Type.String(), limit: Type.Optional(Type.Integer({ minimum: 0 })), under: Type.Optional(Type.String()) }), Type.Object({ agents: Type.Array(Agent), more: id, handing: Type.Optional(Type.Array(Handing)) })),
  /** One agent's chat, from its Pi session file: its messages as Pi wrote them (Pi's docs: session.md), from number `after` on,
   * of `total`. The first is its task, without the view of the profile's memory it was sent with, and a tool's image carries only a `ref` (run/index).
   * `report` is what it reported, whole, and `ended` when it ended. `queued`: your messages to it that it has not read yet
   * (`tellAgent`). An agent there is no record of has no messages. */
  agent: method(Type.Object({ profile: Type.String(), id: Type.String(), after: Type.Optional(id) }),
    Type.Object({ total: id, messages: Type.Array(Type.Unknown()), report: Type.Optional(Type.String()), ended: Type.Optional(Type.Number()), queued: Type.Optional(Type.Array(Type.String())) })),
  /** Your message to one of a profile's agents, through the Pi that has the profile open (pi-optchat's `attachAgent`), which
   * is the only one that reaches it: the main window's Pi is started first if no Pi has it. An agent at work reads the message
   * after its current tool calls; one that has ended goes on with it in its earlier conversation, and its new report goes to
   * the agent that started it (`resumed`). The server picks by how pi-optchat's record of the agent stands. pi-optchat can
   * refuse, and the error is its own words: only the main agent's own agents are resumed, not the agents those started. */
  tellAgent: method(Type.Object({ profile: Type.String(), id: Type.String(), text: Type.String() }), Type.Object({ resumed: Type.Boolean() })),
  /** Cuts an agent's current step, as Esc does in its terminal view: it goes on at once with your messages it has not read
   * yet, or else waits (`paused`) for the next one. It ends nothing. */
  interruptAgent: method(Type.Object({ profile: Type.String(), id: Type.String() }), none),
  /** Ends an agent and the agents it started. The agent that started it gets a report that says you stopped it. */
  stopAgent: method(Type.Object({ profile: Type.String(), id: Type.String() }), none),
  /** The main chat's own local agents that their Pi's close or crash cut off, in every profile that has some, from the records
   * alone: those pi-optchat marked `cutOff`, and, in a profile no Pi has open, those saved as running or waiting for their
   * own agents (pi-optchat marks them once the profile is next opened). `started`: when each last started. */
  cutOff: method(none, Type.Object({ profiles: Type.Array(Type.Object({ profile: Type.String(), agents: Type.Array(Type.Object({ id: Type.String(), started: Type.Number() })) })) })),
  /** Resumes a profile's cut-off agents (`cutOff`) as interactive Pi does when it opens a profile, through the Pi that has it
   * open, which is started first if none has (pi-optchat's `resumeCutOff`). Their agents go on through them, and the main agent
   * is told once. An RPC Pi resumes none by itself: resuming spends tokens, so the app asks you first. */
  resumeAgents: method(Type.Object({ profile: Type.String() }), none),
  /** Starts the Pi of a profile's main chat again, the app's own, on the pi-optchat installed now: what it was doing stops. */
  restart: method(Type.Object({ profile: Type.String() }), none),

  /** The issues and pull requests the profile's main chat named by their address on github.com, with what GitHub says of
   * them: the latest named first, `limit` of them (30 unless said), and `more` for how many that leaves
   * out. They are found in the log each time, so nothing of them is kept. What GitHub says is asked through the GitHub CLI
   * (`gh`) with the login it has, after the answer: `pending` is how many items it is being asked about, which a look a
   * moment later has the news of. `gh` says how the last asking went: `missing` (no `gh`), `signed_out`, or `failed`
   * (`message` has why). The list is there either way, without the status. A `gh` that could not ask is tried again by a look
   * a few seconds later, or at once by one that is `fresh`, and such a look waits for it. */
  github: method(Type.Object({ profile: Type.String(), limit: Type.Optional(Type.Integer({ minimum: 0 })), fresh: Type.Optional(Type.Boolean()) }),
    Type.Object({ items: Type.Array(GitHubItem), more: id, pending: id, gh: Type.Enum(['ok', 'missing', 'signed_out', 'failed']), message: Type.Optional(Type.String()) })),

  /** Browse directories here or on an enabled machine. Children are base names. */
  remoteFolders: method(Type.Object({ profile: Type.String(), machine: Type.Optional(MachineId), cwd: Type.Optional(RemotePath) }),
    Type.Object({ cwd: Type.String(), parent: Type.Optional(Type.String()), folders: Type.Array(Type.String()) })),
  /** Only a local file under the window’s folder can open in the editor. `run` identifies an agent or report shown there. */
  isFile: method(Type.Object(chatFile), Type.Object({ file: Type.Boolean() })),
  /** Opens that file in your editor, at `line`. Refused for anything else. */
  openFile: method(Type.Object({ ...chatFile, line: Type.Optional(Type.Integer({ minimum: 1 })) }), none),
  /** The files and folders under the folder the window runs in that a message's `@` can name: the 20 that match `query`
   * best, which is what is typed after the `@`. A `query` with a `/` lists the folder before its last `/`. Refused for one that
   * leaves the window's folder: absolute, from `~`, or with a `..`. */
  mentions: method(Type.Object({ window: Type.String(), query: Type.String({ maxLength: 1024 }) }), Type.Object({ mentions: Type.Array(Mention) })),
  /** Every window the server knows. */
  windows: method(none, Type.Object({ windows: Type.Array(WindowState) })),
  /** A profile's main window (the same one each time), or a new connected window, which runs in `cwd` or else the folder in
   * the settings. No Pi starts until its first prompt; a connected window's first prompt starts the main window's Pi too if the
   * profile has no owner yet. Opening the main window also looks again at who holds the profile (`outside`).
   * `replace` changes the destination of an unused connected window, giving it a new host-specific ID. */
  open: method(Type.Object({ profile: Type.String(), role: Type.Optional(Type.Enum(['main', 'connected'])), replace: Type.Optional(Type.String()), machine: Type.Optional(MachineId), cwd: Type.Optional(Type.String()) }), Type.Object({ window: WindowState })),
  /** Sends your message, starting the window's Pi first if it has none. In a run it is queued: `steer` (the default) reaches the
   * agent after its current tool calls, `followUp` once it has stopped. `disposition` is: `started`, `queued`, or `handled`
   * (a command took it and no run started). */
  prompt: method(Type.Object({ window: Type.String(), text: Type.String(), images: Type.Optional(Type.Array(Image)), whenBusy: Type.Optional(Type.Enum(['steer', 'followUp'])) }),
    Type.Object({ disposition: Type.Enum(['started', 'queued', 'handled']) })),
  /** Open a follow-up in this client's composer. Delivery waits for finishEdit (omit message to cancel). */
  editQueued: method(queued, FollowUp),
  finishEdit: method(Type.Object({ ...queued.properties, message: Type.Optional(FollowUp) }), none),
  queueAction: method(Type.Union([
    Type.Object({ ...queued.properties, action: Type.Enum(['send', 'remove']) }),
    Type.Object({ window: Type.String(), action: Type.Literal('resume') }),
  ]), none),
  /** Takes back all waiting messages. Pi returns text only; app-held follow-ups retain their images. */
  dequeue: method(target, Type.Object({ ...Queue.properties, images: Type.Optional(Type.Array(Image)) })),
  /** Stops the run, returning native pending messages and pausing editable follow-ups. */
  abort: method(target, Queue),
  /** Complete waits for a running agent by default. A queued request answers immediately; only `force` can interrupt it.
   * Once sent to Pi (`/complete`), answers once the handoff
   * is written, which takes a turn of the window's agent; until then the window takes no prompt, and a Complete asked again (or
   * a `/complete` prompt) answers at once with no error. One the window's close ends answers with none either. */
  complete: method(Type.Object({ ...target.properties, action: Type.Optional(Type.Enum(['force', 'cancel'])) }), none),
  /** Stops the window's Pi, letting it shut down cleanly. A main window stays in the list and starts again on its next prompt;
   * a connected window leaves it. */
  close: method(Type.Object({ ...target.properties, forget: Type.Optional(Type.Literal(true)) }), none),
  /** Names a connected window, trimmed; an empty name gives it back its automatic one. The name lives in the server as long as
   * the window does, and is only sent to Pi on explicit regeneration. The main chat has no name to give. */
  rename: method(Type.Object({ window: Type.String(), name: Type.String({ maxLength: NAME }) }), none),
  /** Generates a new title from the conversation, replacing even a manual name on success. */
  regenerateTitle: method(target, none),
  /** For a client that connects late. `seq` is the number of the last record the window pushed. `records`: what it pushed
   * after number `after` and still keeps, which is everything since its latest run began. `complete` is false when there were
   * more before these: a main window's are in `history` by now, a connected window's only in its Pi (`command` with Pi's
   * `get_messages`). `ui`: what Pi's extensions show now, as the `extension_ui_request` records that said so: the latest
   * status, widget and title, and the dialogs still waiting for an `answer`. */
  records: method(Type.Object({ window: Type.String(), after: Type.Optional(id) }),
    Type.Object({ seq: id, records: Type.Array(Type.Object({ seq: id, record: PiRecord })), complete: Type.Boolean(), ui: Type.Array(PiRecord) })),
  /** Any other Pi RPC command (`get_state`, `set_model`, `get_messages`, ...), answered with Pi's `data`. Not a message to the
   * agent: that is `prompt`. */
  command: method(Type.Object({ window: Type.String(), command: PiRecord }), Type.Object({ data: Type.Optional(Type.Unknown()) })),
  /** The commands the window's Pi knows (its `get_commands`). They come from its extensions, prompt templates and skills, so
   * the window's Pi answers, and is started for it as for a first message: a main chat's Pi then goes on with what waited for
   * it, as after any start (summaries still to write, a window's handoff, which begins a turn). */
  commands: method(Type.Object({ window: Type.String() }), Type.Object({ commands: Type.Array(Command) })),
  /** The models the window's agent can run on: those of the providers Pi is logged in to. The window's Pi is asked; when it
   * has none yet, a Pi that only answers this is, and `preset` is then what a Pi started now runs on by itself. */
  models: method(Type.Object({ window: Type.String() }), Type.Object({ models: Type.Array(Offered), preset: Type.Optional(ModelChoice) })),
  /** Picks the model of the window's agent and how hard it thinks, at once and in the middle of a run too: the request under
   * way keeps its model and the next is made with the new one. A window with no Pi yet keeps the pick for when it starts.
   * The main chat's pick is the profile's from then on (pi-optchat keeps it); a connected window's is that window's alone.
   * Refused for a main chat a Pi outside the app runs, whose model is picked there. The window's `model` then says what it
   * runs on, which is Pi's word: a level the model has not got becomes the nearest it has. */
  setModel: method(Type.Object({ window: Type.String(), model: ModelChoice }), none),
  /** Answers a dialog Pi asked for in an `extension_ui_request` (select, confirm, input, editor): Pi's `extension_ui_response`
   * fields, `id` and one of `value`, `confirmed` or `cancelled`. */
  answer: method(Type.Object({ window: Type.String(), id: Type.String(), value: Type.Optional(Type.String()), confirmed: Type.Optional(Type.Boolean()), cancelled: Type.Optional(Type.Boolean()) }), none),

  probeComputer: method(none, ComputerStatus),
  /** Explicitly start the shared Mac driver with the signed-in browser grant. A restart names the confirmed PID. */
  enableChrome: method(Type.Object({ pid: Type.Optional(Type.Integer({ minimum: 1 })) }), ComputerStatus),
  /** A profile's settings and instructions as pi-optchat keeps them, read from its files. */
  config: method(Type.Object({ profile: Type.String() }), Config),
  /** Changes a setting, a model or the desktop permission mode. Null resets either computer override.
   * pi-optchat judges the change: the Pi that has the profile open applies it at once, or the file is changed under its lock. */
  configure: method(Type.Object({ profile: Type.String(), key: Type.String(), value: Type.Union([Type.Number(), Type.Boolean(), ModelChoice, ComputerMode, Type.Null()]) }), Config),
  /** Keeps a profile's instructions (pi-optchat's `saveInstructions`). Its agents read them again each turn. */
  instruct: method(Type.Object({ profile: Type.String(), text: Type.String() }), none),
  /** Opens a profile's instructions (its AGENTS.md) in your editor, as `openFile` opens a file. */
  openInstructions: method(Type.Object({ profile: Type.String() }), none),
  /** The editors on this machine a file can open in, in the order they are listed, and the one it opens in now (`current`):
   * the one in the settings while it is there, else one found as `openFile` says. None: the Mac's text editor. */
  editors: method(none, Type.Object({ editors: Type.Array(Type.Object({ id: Type.String(), label: Type.String() })), current: Type.Optional(Type.String()) })),

  /** What a profile used, in tokens and dollars, in one of pi-optchat's ranges (`Today`, unless said): read from its usage
   * ledger each time, which the Pi that has the profile writes at every answer of a model. Nothing is written. */
  usage: method(Type.Object({ profile: Type.String(), range: Type.Optional(Type.String()) }), Usage),

  /** The conversations of a source on this machine, as pi-optchat's scan finds them, newest first: read from files only, no
   * model and no Pi. Kept in the server until `fresh` asks again. A ChatGPT export is the one `importUpload` gave last. */
  importScan: method(Type.Object({ source: From, fresh: Type.Optional(Type.Boolean()) }), Scan),
  /** All four on-disk sources, in one SSH visit to a configured account. */
  importMachine: method(Type.Object({ machine: MachineId }), Type.Object({ claude: Scan, 'claude-memory': Scan, codex: Scan, pi: Scan })),
  /** A ChatGPT export, sent a piece at a time (`data` in base64, at `offset`): one at `offset` 0 begins a new one in place of the
   * last. `name` says whether it is a ZIP or a JSON file. */
  importUpload: method(Type.Object({ name: Type.String({ pattern: '\\.([zZ][iI][pP]|[jJ][sS][oO][nN])$' }), offset: Type.Integer({ minimum: 0 }), data: Type.String({ maxLength: PIECE }) }), Type.Object({ received: Type.Integer({ minimum: 0 }) })),
  /** Abandon a preview and release any temporary remote entries. */
  importCancel: method(Type.Object({ profile: Type.String() }), none),
  /** What importing the picked conversations into a profile would bring (pi-optchat's `previewImport`): how many are new and how many the
   * memory has already, its warnings, and what it would cost appended or rebuilt. Never changes the profile. A newer preview
   * for the same profile cuts this one short. */
  importPreview: method(Type.Object({ profile: Type.String(), picked: Picked }), Type.Unsafe<ImportPreview>(Type.Object({}))),
  /** Starts an import of the picked conversations in the Pi that has the profile open, which is started first if none has
   * (pi-optchat's `startImport`). Answers once it runs. Refused in pi-optchat's words. */
  importStart: method(Type.Object({ profile: Type.String(), picked: Picked, mode: Type.Enum([...MODES]), model: Type.Optional(ModelChoice) }), Status),
  /** Pauses, resumes or discards a profile's import (pi-optchat's `controlImport`). Resuming starts the profile's Pi if none has it. */
  importControl: method(Type.Object({ profile: Type.String(), action: Type.Enum([...ACTIONS]) }), Status),
  /** How a profile's import stands, from its files (pi-optchat's `readImport`): no Pi is needed. */
  importStatus: method(Type.Object({ profile: Type.String() }), Status),

  /** Machines set up for this home, including ones no profile uses yet. */
  machines: method(none, Type.Object({ ...Machines.properties, connections: Connections, versions: Versions })),
  /** User packages of this Pi or a saved machine's. With a change, return the new inventory. */
  packages: method(Type.Object({ machine: Type.Optional(MachineId), change: Type.Optional(PackageChange) }), Type.Object({ packages: Type.Array(PiPackage) })),
  /** Last observed sync state; reading it never wakes SSH. Delete removes just the offline copy until next use. */
  machineMemory: method(MachineProfile, MachineMemory),
  deleteMachineMemory: method(MachineProfile, MachineMemory),
  upgradeMachine: method(Type.Object({ id: MachineId, what: Type.Enum(['pi', 'optchat', 'all', 'restart', 'helper']) }), none),
  checkMachine: method(Type.Object({ id: MachineId }), MachineCheck),
  installMachine: method(Type.Object({ id: MachineId, plan: Type.String({ minLength: 1 }) }), MachineCheck),
  signInMachine: method(Type.Object({ id: MachineId, provider: Type.Optional(Account) }), none),
  addMachine: method(Machine, Machines),
  /** Replace the destination by id. Omitting profiles keeps them only if host, user and port are unchanged. */
  updateMachine: method(Type.Object({ ...destination, profiles: Type.Optional(OptIns) }, { additionalProperties: false }), Machines),
  removeMachine: method(Type.Object({ id: MachineId, deleteCopies: Type.Optional(Type.Boolean()) }), Machines),
  enableMachine: method(Type.Object({ id: MachineId, profile: Type.String(), enabled: Type.Boolean() }), Machines),
  sshHosts: method(none, Type.Object({ hosts: Type.Array(Type.String()) })),
  /** The app's settings. */
  settings: method(none, Settings),
  /** Changes the settings it names and leaves the others, and answers them all as they are kept. A `cwd` has to be a directory
   * that exists (`~` is your home folder); `null` puts back the default. A `palette` names the theme of the appearances it
   * names and leaves the other's, and `names` the name of the profiles it names: an empty one, or `null`, shows it by its id again. */
  setSettings: method(Type.Object({ theme: Type.Optional(Theme), palette: Type.Optional(Type.Object({ light: Type.Optional(Type.Union([Type.String(), Type.Null()])), dark: Type.Optional(Type.Union([Type.String(), Type.Null()])) })), art: Type.Optional(Type.Boolean()), cwd: Type.Optional(Type.Union([Type.String(), Type.Null()])), awake: Type.Optional(Type.Boolean()), editor: Type.Optional(Type.String()), reports: Type.Optional(Reports), names: Type.Optional(Type.Record(Type.String(), Type.Union([Type.String({ maxLength: PROFILE_NAME }), Type.Null()]))) }), Settings),
  /** The theme files in the app's `themes` folder (`folder`), by name, each with its text or why it was not read. The page reads
   * them as it reads its own (`ui/themes.ts`): the server only hands them on. */
  themes: method(none, Type.Object({ folder: Type.String(), files: Type.Array(Type.Object({ file: Type.String(), text: Type.Optional(Type.String()), error: Type.Optional(Type.String()) })) })),
  /** Opens the themes folder in the Finder, made first if it is not there. Refused by a server that opens nothing. */
  openThemes: method(none, none),
  /** What the desktop app's updater is doing now. None where the app does not update itself: a server a browser is opened
   * on, or the app run from the checkout. */
  update: method(none, Type.Object({ update: Type.Optional(Updating) })),
  /** What a click on the app's Update does, which depends on what the updater is doing: it looks now, asks whether to restart
   * into an update that is ready, or opens the page of one you have to get yourself. `look`: it only looks, and says what it
   * found in the update button alone, as Check for updates does. Refused where there is no updater. */
  updateNow: method(Type.Object({ look: Type.Optional(Type.Boolean()) }), none),
  /** What the app needs and whether it is there, as last checked; `fresh` checks again now. */
  setup: method(Type.Object({ fresh: Type.Optional(Type.Boolean()), providers: Type.Optional(Type.Boolean()) }), Setup),
  /** Installs what is missing, or updates what is too old or has a newer one out, where the setup says `installable`: Pi into
   * the app's own folder (or a Pi of yours with `pi update self`), pi-optchat with Pi's `pi install` or `pi update`. `all`:
   * each that is installable, Pi first, stopping at one that fails. Answers once it has started, or with `wait` once all of it
   * has ended, with whether all of it worked (`done`); its progress and its end come as `setup` pushes. */
  install: method(Type.Object({ what: Type.Union([Installed, Type.Literal('all')]), wait: Type.Optional(Type.Boolean()) }), Type.Object({ done: Type.Optional(Type.Boolean()) })),
  /** Opens a terminal in which Pi signs you in to a provider with your account, in your browser (`pi auth login`). The sign-in
   * is between you, Pi and the provider: the app starts it, and sees nothing of it. */
  signIn: method(Type.Object({ provider: Type.Optional(Account) }), none),
  /** A one-shot sign-in. Omit provider for the interactive terminal command. A challenge belongs only to
   * this caller; reply without a code to cancel. No session, challenge or reply is replayed. */
  providerLogin: method(Type.Object({ attempt: Type.String(), machine: Type.Optional(MachineId), provider: Type.Optional(Account) }),
    Type.Object({ status: Type.Enum(['done', 'cancelled', 'failed', 'timeout', 'terminal']), command: Type.String(), terminal: Type.Boolean() })),
  providerReply: method(Type.Object({ attempt: Type.String(), code: Type.Optional(Type.String({ maxLength: 8192 })) }), none),
  /** Whether Pi can use a provider now, in Pi's own word (`pi auth check`): asked while a sign-in is under way. Refused, with
   * the command that shows it, when Pi cannot tell (its `invalid`: it cannot read its own logins). */
  signedIn: method(Type.Object({ provider: Account }), Type.Object({ status: Type.Enum(['ready', 'not_ready']) })),
};
export type Method = keyof typeof methods;
export type Params<M extends Method> = Static<(typeof methods)[M]['params']>;
export type Result<M extends Method> = Static<(typeof methods)[M]['result']>;

/** What the client sends: `id` is its own number for the request, repeated in the response. */
export const Envelope = Type.Object({ id, method: Type.String(), params: Type.Unknown() });
/** The code a socket is closed with when its address has no token, or one from before the server started again. */
export const REFUSED = 4001;
export type Response<M extends Method = Method> = { id: number; result: Result<M> } | { id: number; error: string };

/** A sign-in challenge goes only to the socket that started the attempt. Window records, settings, machines,
 * setup and updater changes go to every client. */
export const Push = Type.Union([
  Type.Object({ push: Type.Literal('challenge'), attempt: Type.String(), url: Type.String(), code: Type.Optional(Type.String()) }),
  Type.Object({ push: Type.Literal('window'), window: WindowState, replacement: Type.Optional(Type.String()), error: Type.Optional(Type.String()) }),
  Type.Object({ push: Type.Literal('record'), window: Type.String(), seq: id, record: PiRecord }),
  Type.Object({ push: Type.Literal('settings'), settings: Settings }),
  Type.Object({ push: Type.Literal('machines'), ...Machines.properties }),
  Type.Object({ push: Type.Literal('connections'), connections: Connections, versions: Versions }),
  Type.Object({ push: Type.Literal('setup'), setup: Setup }),
  Type.Object({ push: Type.Literal('update'), update: Updating }),
]);
export type Push = Static<typeof Push>;
export type ServerMessage = Response | Push;
