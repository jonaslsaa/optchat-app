import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { formatWindowOpened } from 'pi-optchat/core';
import type { Script } from '../test/fake-pi.ts';
import { issue, pullRequest, writeRun } from '../test/support.ts';

/** A profile's log for the screenshots: a believable chat with everything the UI draws, written as pi-optchat writes one. */
type Said = [kind: 'user' | 'talk' | 'tool' | 'echo' | 'work' | 'note', text: string];
const TURNS: Said[][] = [
  [
    ['user', 'Can you look at why the server takes so long to stop when I press Ctrl+C?'],
    ['talk', 'I\'ll read the shutdown path first.'],
    ['tool', 'read {"path":"src/server/pi.ts"}'],
    ['echo', 'read: export class Pi {\n  async stop(grace: number) {\n    this.child.stdin?.end();\n    …'],
    ['tool', 'bash {"command":"grep -rn \\"SIGKILL\\" src/server"}'],
    ['echo', 'bash: src/server/pi.ts:74:      else try { process.kill(-pid, \'SIGKILL\'); } catch {}'],
    ['talk', 'Found it. `stop()` waited for the full grace period even when Pi had already exited, because the timer was never cleared.\n\n```ts\nconst kill = setTimeout(() => { /* … */ }, grace);\nawait this.exited;\nclearTimeout(kill); // this line was missing\n```\n\nWith the timer cleared, a clean stop takes **under a second**.'],
  ],
  [
    ['user', 'Nice. What does the protocol look like now?'],
    ['talk', 'One WebSocket carrying JSON. The client sends a request and gets one response; the server also pushes what happens in windows.\n\n| Method | What it does |\n| --- | --- |\n| `history` | A page of the log, read from disk |\n| `prompt` | Sends your message, starting Pi if needed |\n| `abort` | Stops the run and returns what was queued |\n\nEverything is typed from one schema in `src/protocol.ts`.'],
  ],
  [
    ['user', 'Spawn someone to check how T3 Code handles reconnects, I want to compare.'],
    ['tool', 'spawn {"tasks":[{"title":"How T3 Code reconnects","task":"Read-only investigation of the reconnect path…"}]}'],
    ['echo', 'spawn: Started: ce3d516d. Reports will arrive automatically.'],
    ['talk', 'Started an investigator. I\'ll go on with the tests meanwhile.'],
  ],
  [
    ['work', '[ce3d516d] **T3 Code replays by sequence number.** Each thread keeps a numbered event log; a client that reconnects sends the last number it saw and gets the rest, or a fresh snapshot when the log no longer reaches that far.\n\n- Sequence numbers are per thread\n- The snapshot is the fallback, not the default\n- Nothing is replayed twice'],
    ['talk', 'That matches what we built: numbered records per window, and the profile\'s log as the snapshot. Two differences worth knowing:\n\n1. We keep only the latest run in memory, since the log has the rest.\n2. Streaming updates are dropped once their message is finished.'],
  ],
  [
    ['user', 'run the whole test suite and tell me if anything is slow'],
    ['tool', 'bash {"command":"npm test"}'],
    ['echo', 'bash: ℹ tests 18\nℹ pass 18\nℹ fail 0\nℹ duration_ms 2212.4'],
    ['talk', 'All 18 pass in 2.2 s. The slowest is the 20,000-message paging test at about 600 ms, which is the point of that test.'],
  ],
  [
    ['user', 'ok stop, that is enough'],
    ['tool', 'bash {"command":"npm run test:live"}'],
    ['echo', 'Agent aborted: No further details'],
  ],
];
const NOTE: Said = ['note', 'Jonas prefers short answers, typed protocols, and tests that are focused.'];

const RECONNECTS = '**T3 Code replays by sequence number.** Each thread keeps a numbered event log; a client that reconnects sends the last number it saw and gets the rest, or a fresh snapshot when the log no longer reaches that far.\n\n- Sequence numbers are per thread\n- The snapshot is the fallback, not the default\n- Nothing is replayed twice';
const WINDOWS_NOTE = '# Windows\n\nPi is started through `cmd.exe` there, so a signal reaches the shell and not Pi.\n\n- `stop()` closes stdin first, which Pi takes as the end of the session\n- only after the grace period is the process tree killed, with `taskkill /T /F`\n';
/** A chat whose agent changed files and handed work out: what the agents panel and an opened edit are pictured with. Its agents
 * are `agents` below. */
export const TEAM: Said[][] = [
  [
    ['user', 'The shutdown test fails on Windows. Can you fix the timeout and write down why it is different there?'],
    ['talk', 'The test gives Pi two seconds to stop, which is not enough for `taskkill`. I\'ll raise it and note why.'],
    ['tool', `edit ${JSON.stringify({ path: 'test/pi.test.ts', edits: [{ oldText: '  await pi.stop(2_000);\n  assert.equal(pi.running, false);', newText: '  // Windows ends the whole process tree, which takes longer than a signal.\n  await pi.stop(process.platform === \'win32\' ? 10_000 : 2_000);\n  assert.equal(pi.running, false);' }] })}`],
    ['echo', 'edit: Successfully replaced 1 block(s) in test/pi.test.ts.'],
    ['tool', `write ${JSON.stringify({ path: 'docs/windows.md', content: WINDOWS_NOTE })}`],
    ['echo', 'write: Successfully wrote 263 bytes to docs/windows.md'],
    ['talk', 'Done: the test waits ten seconds on Windows, and `docs/windows.md` says why stopping is slower there.'],
  ],
  [
    ['user', 'Good. Get someone to check how T3 Code handles reconnects, and someone to run that test on Windows.'],
    ['tool', 'spawn {"tasks":[{"title":"How T3 Code reconnects","task":"Read-only investigation of the reconnect path…"},{"title":"Run the shutdown test on Windows","task":"Run test/pi.test.ts on the Windows runner…"}]}'],
    ['echo', 'spawn: Started: ce3d516d, a41f09c2. Reports will arrive automatically.'],
    ['talk', 'Started two agents. I\'ll tell you when they report.'],
  ],
  [
    ['work', `[ce3d516d · How T3 Code reconnects] ${RECONNECTS}\n\nFull chat: zoom("ce3d516d")`],
    ['talk', 'That matches what we built: numbered records per window, and the profile\'s log as the snapshot. The Windows run is still going.'],
  ],
];

/** A chat whose four agents reported together (pi-optchat's `groupReports`): two long reviews, one that failed and one you
 * stopped, joined as pi-optchat joins them. Its agents are `grouped` below. */
const SECURITY = '**Security review of #11952: one HIGH, two LOW.** Not mergeable until the HIGH is fixed.\n\n### HIGH: the export token is compared with `==`\n`src/export/token.ts:41` checks the signed token with a plain comparison, so its timing leaks how many leading bytes match. The token lives for 7 days and the endpoint is public.\n\n```ts\n// today\nif (given == expected) return grant(user);\n// fix\nif (given.length === expected.length && timingSafeEqual(Buffer.from(given), Buffer.from(expected))) return grant(user);\n```\n\n### LOW\n- `src/export/routes.ts:88` logs the full URL, token and all.\n- The new `/export/:id` route has no rate limit.\n\n### Checked and fine\n- Ownership is checked before any read (`routes.ts:72`).\n- No new dependencies.';
const GENERAL = '**Round-2 review of #11952: approvable, no blockers.** All four round-1 MUSTs are fixed; two SHOULDs remain.\n\n### Round-1 MUSTs\n1. Pagination off-by-one in `listExports`: fixed, with a test.\n2. Missing migration for `exports.expires_at`: added.\n3. Error swallowed in the upload retry: rethrown after 3 tries.\n4. `ExportStatus` drifted from the API schema: now inferred from it.\n\n### SHOULD\n- `ExportJob.run()` is 140 lines; the upload and the notify halves split cleanly.\n- `expiresIn` is seconds in one place and a `Duration` in another.';
export const GROUPED_REPORTS = [
  ['be099958', 'Security review #11952', SECURITY],
  ['f6513611', 'General review #11952', GENERAL],
  ['c02d9e7a', 'Check the npm tarball', 'Task error: 503 Service Unavailable from registry.npmjs.org (retried 3 times)'],
  ['91d0f3b5', 'How T3 Code groups reports', 'Stopped by the user. They ended it on purpose, so it did not fail: do not redo or delegate this task again unless they ask. Its chat is kept, so tell resumes it where it stopped.\n\nIts last message before the stop:\nLooking at `apps/web/src/components/chat/`: T3 has no grouped reports; each provider message is its own row.'],
] as const;
export const GROUPED: Said[][] = [[
  ['user', 'Review #11952 twice, security and general, check the npm tarball, and look at how T3 Code groups reports.'],
  ['tool', `spawn ${JSON.stringify({ tasks: GROUPED_REPORTS.map(([, title]) => ({ title, task: `${title}.` })) })}`],
  ['echo', `spawn: Started: ${GROUPED_REPORTS.map(([id]) => id).join(', ')}. Reports will arrive automatically.`],
  ['talk', 'Started four agents. I\'ll go through their reports together.'],
  ['work', GROUPED_REPORTS.map(([id, title, report]) => `[${id} · ${title}] ${report}\n\nFull chat: zoom("${id}")`).join('\n\n')],
  ['talk', 'Fix the token comparison before merging: that is the one blocker. The general review is happy, the tarball check hit an npm outage, and you stopped the T3 Code look.'],
]];
/** The agents of `GROUPED`, as their records were left once all four had reported. */
export function grouped(directory: string, end: number) {
  const ago = (seconds: number) => end - seconds * 1000, models = ['anthropic/claude-fable-5', 'anthropic/claude-opus-5-5', 'anthropic/claude-haiku-5-5', 'anthropic/claude-sonnet-5'];
  const states = ['completed', 'completed', 'failed', 'stopped'] as const, took = [401, 543, 12, 90];
  GROUPED_REPORTS.forEach(([id, title, report], at) => writeRun(directory, { id, title, task: `${title}.`, state: states[at], started: ago(600), ended: ago(600 - took[at]), model: models[at], report }));
}

const opened = (agent: string, cwd: string, task: string) => formatWindowOpened({ agent, cwd, task, by: 'user', external: true });
/** The build window staged by remotePage. */
export const BUILD_WINDOW = opened('0123abcd', '/home/dev/workspace/optchat-app', 'Could you check what’s slowing down the build on lab?');
/** The first message of the window the screenshots open, which the fake Pi knows as `w1`. */
export const ALERT = 'Look at why the session-api alert fires every night at 02:00, and whether we can quiet it without hiding a real outage.';
/** A main chat that two connected windows were opened from: one has handed off, with its handoff under it, and the other is the
 * one the screenshots open and talk with. Its entries are six minutes apart. */
export const WINDOWED: Said[][] = [[
  ['user', 'What is left before we promote session-api?'],
  ['talk', 'Only the stage bump, and a look at the canary once it runs.'],
  ['work', opened('7c41d2e0', '/Users/jonas/Work/environment-stage', 'Bump session-api to 4.12.1 in stage and check the canary looks healthy before we promote.')],
  ['work', '[7c41d2e0] Connected conversation completed by user. This describes the conversation ending, not proof that every task succeeded.\nBumped `session-api` to **4.12.1** in environment-stage. The canary ran 15 minutes: p99 212 ms against 205 ms before, no 5xx, no restarts.\n\nSafe to promote to qa. One thing to know: the `SESSION_TTL` default changed in 4.12; stage sets it, qa does not.\n[7c41d2e0] completed\nFull transcript: /Users/jonas/.pi/agent/sessions/7c41d2e0.jsonl\n\nFull chat: zoom("7c41d2e0")'],
  ['user', 'ok nice. what was the TTL thing again, does it matter for qa?'],
  ['talk', 'A little: without `SESSION_TTL` set, qa falls back to the new default of 30 minutes (it was 2 hours), so long test sessions there expire sooner. I can add it to qa\'s values before you promote.'],
  ['work', opened('w1', '/Users/jonas/Work/service-containers', ALERT)],
]];

/** What a connected window of `HANDING` was opened with. */
const RESTART = 'Find out why nothing shows that a handoff is still being written after the app restarts.';
/** A main chat a connected window was opened from, whose conversation has ended: the main chat's Pi is writing its handoff in
 * the background, as it does after a restart, so the chat has no report of it yet (`handing`). */
export const HANDING: Said[][] = [[
  ['user', 'Can you look into the restart thing in a window of its own?'],
  ['talk', 'Opened one for it: it works on it with you there, and hands it back here when you complete it.'],
  ['work', opened('9b2e4f17', '/Users/jonas/Personal/optchat-app', RESTART)],
]];
/** The record of `HANDING`'s window: ended (`ended`), with a handoff not in the main chat yet. */
export function handing(directory: string, ended: number) {
  writeRun(directory, { id: '9b2e4f17', task: RESTART, state: 'interrupted', started: ended - 600_000, ended, connected: true, model: 'anthropic/claude-opus-5-5', handoff: { reason: 'owner-stopped' } });
}

/** A long edit, for a diff that is longer than the box it opens in: one function rewritten and its tests, most lines kept. */
const STOP_BEFORE = `  async stop(grace: number) {
    const pid = this.child.pid;
    this.child.stdin?.end();
    const kill = setTimeout(() => {
      if (process.platform === 'win32') spawn('taskkill', ['/pid', String(pid), '/T', '/F']);
      else try { process.kill(-pid, 'SIGKILL'); } catch {}
    }, grace);
    await this.exited;
    this.closed = true;
  }`;
const STOP_AFTER = `  /** Ends Pi: its input first, which Pi takes as the end of the session, and after \`grace\` the whole process tree. */
  async stop(grace: number) {
    if (this.closed) return;
    const pid = this.child.pid;
    if (pid === undefined) return;
    this.child.stdin?.end();
    const kill = setTimeout(() => this.kill(pid), grace);
    await this.exited;
    clearTimeout(kill);
    this.closed = true;
  }

  /** The process tree, at once: Windows has no process groups, so \`taskkill\` walks it. */
  private kill(pid: number) {
    if (process.platform === 'win32') spawn('taskkill', ['/pid', String(pid), '/T', '/F']);
    else try { process.kill(-pid, 'SIGKILL'); } catch {}
  }

  /** Stops Pi if it is running, and says whether it had to. */
  async ensureStopped(grace = 2_000) {
    const running = !this.closed;
    await this.stop(grace);
    return running;
  }

  /** How long Pi has run, for the status line. */
  get uptime() {
    return this.closed ? 0 : Date.now() - this.started;
  }`;
export const CHANGES: Said[][] = [
  [
    ['user', 'Tidy up `stop()` in the Pi class: one way to kill, and nothing left running after it returns.'],
    ['tool', `edit ${JSON.stringify({ path: 'src/server/pi.ts', edits: [{ oldText: STOP_BEFORE, newText: STOP_AFTER }] })}`],
    ['echo', 'edit: Successfully replaced 1 block(s) in src/server/pi.ts.'],
    ['talk', 'Done: `stop()` clears its timer, returns early when Pi is gone, and kills through one `kill()`.'],
  ],
];

/** A table with paths, numbers and prose that needs more room than the chat column. */
export const LATENCY: Said[][] = [[
  ['user', 'Which endpoints should we speed up first?'],
  ['talk', `### Worst latency offenders over the last 14 days

| Endpoint | 14d hits | p50 | p95 | p99 | Server hours | Slowest operation | Tracking ticket |
| --- | ---: | ---: | ---: | ---: | ---: | --- | --- |
| \`GET /reports/{reportId}/overview\` | 4.88M | 962ms | 1.86s | **2.25s** | 1,351 | Downloads 32 blobs per report | PERF-3284 |
| \`GET /answers/{sessionId}\` | 3.19M | 751ms | 1.71s | **2.13s** | 723 | Waits for a database lock | PERF-3272 |
| \`GET /challenges/{challengeId}/players/{playerId}/stats\` | 8.19M | 68ms | 1.59s | **2.09s** | 455 | Loads all players on a cache miss | PERF-3275 |
| \`POST /reports/export\` | 49.5K | 7.51s | 22.9s | **47.9s** | 113 | Builds the spreadsheet in memory | PERF-3281 |

Start with **report overviews**. Batching those downloads would help nearly five million requests every two weeks.`],
]];
/** A reply with formulas, prices beside them, and a table: what math and a table's copy buttons are pictured with. */
export const FORMULAS: Said[][] = [[
  ['user', 'How much does the cache save us, roughly?'],
  ['talk', 'A cached read costs a tenth of new input, so with a cache share $c$ the input bill is\n\n$$\n\\text{cost} = (1 - c) + \\frac{c}{10}\n$$\n\nof what it was. At $c = 0.92$ that is about $0.17$ of it: last week\'s $57.89 would have been about $340 without it.\n\n| Role | Cost | Cache read |\n| --- | ---: | ---: |\n| Main chat | $36.41 | 92% |\n| Subagents | $19.45 | 88% |\n| Compactor | $2.02 | 71% |'],
]];
/** A reply whose work has a call that failed, as one often harmlessly does: a `grep` that found nothing, then the run it was after. */
export const FAILED: Said[][] = [[
  ['user', 'Is any test slow?'],
  ['tool', 'bash {"command":"npm test | grep slow"}'],
  ['echo', 'bash: \nCommand exited with code 1'],
  ['tool', 'bash {"command":"npm test"}'],
  ['echo', 'bash: ℹ tests 18\nℹ pass 18\nℹ fail 0\nℹ duration_ms 2212.4'],
  ['talk', 'None: all 18 pass in 2.2 s.'],
]];
/** A picture wider than Pi takes, as it is logged: Pi made it smaller and noted so under what was typed (`RESIZED_IMAGE`, which
 * whoever seeds it writes). */
export const RESIZED_IMAGE = '7a3c9e1f0b2d4c6e';
export const RESIZED: Said[][] = [[
  ['user', `Why is the gap under the composer so big?\n\n[Image: original 2532x1690, displayed at 2000x1335. Multiply coordinates by 1.27 to map to original image.]\n[image ${RESIZED_IMAGE}]`],
  ['talk', 'The composer keeps a 24px margin under it on top of the window\'s own padding. I\'ll drop the margin.'],
]];
/** Pictures you sent: with words, alone, and with words under what they cite (`SENT_IMAGE`, which whoever seeds it writes). */
export const SENT_IMAGE = '5e1d2c3b4a596877';
export const SENT: Said[][] = [[
  ['user', `Is the badge centred now?\n[image ${SENT_IMAGE}]`],
  ['talk', 'Yes: the letters sit on the badge\'s middle now, not 1px above it.'],
  ['user', `[image ${SENT_IMAGE}]`],
  ['talk', 'That is the same badge, in the dark theme. It is centred there too.'],
  ['user', `<cite zoom="1">the letters sit on the badge's middle now</cite>\n\nAnd in the sidebar?\n[image ${SENT_IMAGE}]`],
  ['talk', 'The sidebar draws the same badge, so it is centred there as well.'],
]];
/** A message that runs a skill, as Pi sends `/skill:sol-loop …`: the skill's file, and what was typed under it. */
const LOOP = '# Sol loop\n\nReview the change with a GPT Sol subagent, fix what it finds, and review again until it finds nothing.\n\n## Steps\n\n1. Diff the branch against `main`.\n2. Spawn the reviewer with the diff and the repository\'s AGENTS.md.\n3. Fix every finding that is real; say why for the rest.\n4. Repeat until the reviewer passes it.';
export const SKILLED: Said[][] = [[
  ['user', `<skill name="sol-loop" location="/home/.agents/skills/sol-loop/SKILL.md">\nReferences are relative to /home/.agents/skills/sol-loop.\n\n${LOOP}\n</skill>\n\nthe last commit, before I open the PR`],
  ['talk', 'Round 1 found two things: `stop()` never clears its timer, and the test reads the log before it is flushed. Both are fixed in `a1b2c3d`. Round 2 passed with nothing to add.'],
]];
/** Messages that name skills further on and several at once, as pi-optchat sends them: each skill's file in front of the message
 * as it was typed, and one with what it cites as well. */
const CODEX = '# Use Codex\n\nRun the Codex CLI headlessly as an independent second opinion.\n\n1. Write the question and the context it needs to a file.\n2. Run `codex exec` on it, read-only.\n3. Report where it agrees and where it does not.';
const skill = (name: string, body: string) => `<skill name="${name}" location="/home/.agents/skills/${name}/SKILL.md">\nReferences are relative to /home/.agents/skills/${name}.\n\n${body}\n</skill>`;
export const SKILLS_ANYWHERE: Said[][] = [[
  ['user', `${skill('sol-loop', LOOP)}\n\n${skill('use-codex', CODEX)}\n\nReview the shutdown fix with /skill:sol-loop, then ask /skill:use-codex whether the timer can still leak.`],
  ['talk', 'Sol passed it after one round. Codex agrees the timer is cleared on every path now, including the one where `stop()` is called twice.'],
  ['user', `${skill('use-codex', CODEX)}\n\n<cite zoom="2">including the one where \`stop()\` is called twice</cite>\n\nHave /skill:use-codex write a test for that one.`],
  ['talk', 'Added `stops twice` to `test/pi.test.ts`: it calls `stop()` twice and checks that the process exits once.'],
]];
/** A reply that shows pictures: one on this machine by its absolute path (`chart`), one that is no longer there, and one on the
 * web, which stays a link. */
export const GONE = '/tmp/optchat-gone/last-week.png';
export const PICTURED = (chart: string): Said[][] => [[
  ['user', 'How did the cache do this week?'],
  ['talk', `Here is the week as \`npm run usage\` drew it:\n\n![Cache share by day](${chart})\n\nLast week's chart was in /tmp and is gone: ![last week](${GONE})\n\nThe rates are on the pricing page: ![pricing](https://example.com/pricing.png)`],
]];
/** A reply that names files: two that are in the window's folder (`FILES`), and one that is not. */
export const FILES = ['src/server/pi.ts', 'test/pi.test.ts'];
export const NAMED: Said[][] = [[
  ['user', 'Where does the server wait for Pi to stop?'],
  ['talk', 'In `src/server/pi.ts:74`, where `stop()` waits out the grace period ([`src/server/pi.ts` on GitHub](https://github.com/acme/optchat-app/blob/main/src/server/pi.ts#L74)); [the shutdown test in `test/pi.test.ts`](test/pi.test.ts) covers it. The old `src/server/wait.ts` is gone.'],
]];
/** A reply whose work read a picture, as Pi's read tool returns one and pi-optchat logs it: named by its file in the profile
 * (`SEEN_IMAGE`), which whoever seeds it writes. */
export const SEEN_IMAGE = '5e1f0c2a9b3d4e6f';
export const SEEN: Said[][] = [[
  ['user', 'The chat looks cramped on a narrow window. Can you see why?'],
  ['tool', 'bash {"command":"npm run screenshots /tmp/shots"}'],
  ['echo', 'bash: /tmp/shots/11-narrow.png'],
  ['tool', 'read {"path":"/tmp/shots/11-narrow.png"}'],
  ['echo', `read: Read image file [image/png]\n[image ${SEEN_IMAGE}]`],
  ['talk', 'The composer keeps its wide padding under 480px, so the message box is narrower than it needs to be. I\'ll take the padding down to `px-3` there.'],
]];
/** A chat that names issues and pull requests, for the GitHub list: by link in what was said, in an agent's report and in what
 * `gh pr create` printed, and one only by its number, which the list cannot know. */
export const SHIPPING: Said[][] = [
  [
    ['user', 'Where does 0.2.0 stand? The Windows failure is https://github.com/acme/optchat-app/issues/38.'],
    ['talk', 'Two things went in since 0.1.0: the numbered records (https://github.com/acme/optchat-app/pull/36), which closed https://github.com/acme/optchat-app/issues/29, and the first try at the Windows stop, https://github.com/acme/pi-tools/pull/112, which was closed unmerged.\n\nStill open: https://github.com/acme/optchat-app/pull/41 stops a Pi that does not answer, and https://github.com/acme/optchat-app/pull/43 reconnects by sequence number. #40 can wait, and so can https://github.com/acme/optchat-app/issues/31 and https://github.com/acme/optchat-app/issues/33.'],
  ],
  [
    ['user', 'Open a draft for the release notes, and ask infra whether the runner image changed.'],
    ['tool', `bash ${JSON.stringify({ command: 'gh pr create --draft --title "Release notes for 0.2.0" --body-file notes.md' })}`],
    ['echo', 'bash: https://github.com/acme/optchat-app/pull/44'],
    ['work', '[5d0e6f1b · Ask infra about the runner] The image changed on Monday, in https://github.com/acme/infra/pull/7: it now ships Node 26.\n\nFull chat: zoom("5d0e6f1b")'],
    ['talk', 'The draft is https://github.com/acme/optchat-app/pull/44. Infra changed the runner image on Monday, which is when the Windows test began to fail.'],
  ],
];
/** What GitHub has of the SHIPPING chat's items, as its GraphQL answers for each: for the fake `gh`. One of them is in a
 * repository this login is not shown. */
export const SHIPPED = {
  'acme/optchat-app#31': issue('Say which window a queued message is for', 'CLOSED'), 'acme/optchat-app#33': issue('Esc in the settings stops the run', 'CLOSED'),
  'acme/optchat-app#38': issue('The shutdown test fails on Windows', 'OPEN'), 'acme/optchat-app#29': issue('A window forgets its queue when the page reloads', 'CLOSED'),
  'acme/optchat-app#36': pullRequest('Number each window\'s records', 'MERGED'), 'acme/pi-tools#112': pullRequest('Use taskkill /T on Windows', 'CLOSED'),
  'acme/optchat-app#41': pullRequest('Stop a Pi that does not answer', 'OPEN', { checks: 'SUCCESS', reviewDecision: 'APPROVED' }),
  'acme/optchat-app#43': pullRequest('Reconnect with the last sequence number the page saw', 'OPEN', { checks: 'FAILURE', reviewDecision: 'CHANGES_REQUESTED' }),
  'acme/optchat-app#44': pullRequest('Release notes for 0.2.0', 'OPEN', { checks: 'PENDING', reviewDecision: 'REVIEW_REQUIRED', isDraft: true }),
};

/** One of an agent's replies: what it says, and the tools it calls with what each printed. A call with nothing printed is
 * still running. */
type Reply = { say?: string; calls?: [name: string, args: object, result?: string][] };
/** An agent's chat as Pi keeps it in a session file: its task, then its replies, each followed by its tools' results. */
function session(task: string, replies: Reply[], start: number): object[] {
  let clock = start, calls = 0;
  return [{ role: 'user', content: [{ type: 'text', text: `<chat>\n…\n</chat>\n\nYour task:\n${task}` }], timestamp: clock }, ...replies.flatMap(({ say, calls: called = [] }) => {
    const made = called.map(([name, args, result]) => ({ id: `call-${calls++}`, name, args, result }));
    return [
      { role: 'assistant', timestamp: clock += 3000, stopReason: made.length ? 'toolUse' : 'stop', content: [...say ? [{ type: 'text', text: say }] : [], ...made.map(({ id, name, args }) => ({ type: 'toolCall', id, name, arguments: args }))] },
      ...made.flatMap(({ id, name, result }) => result === undefined ? [] : [{ role: 'toolResult', toolCallId: id, toolName: name, content: [{ type: 'text', text: result }], timestamp: clock += 2000 }]),
    ];
  })];
}
/** The agents of the TEAM chat, as pi-optchat keeps them in the profile's `runs`: two at work (one with an agent of its own),
 * and others that ended each way. `end` is when the picture is taken. */
export function agents(directory: string, end: number) {
  const ago = (seconds: number) => end - seconds * 1000;
  const run = (id: string, title: string | undefined, task: string, state: Parameters<typeof writeRun>[1]['state'], started: number, more: Partial<Parameters<typeof writeRun>[1]> = {}, replies: Reply[] = []) =>
    writeRun(directory, { id, ...title && { title }, task, state, started: ago(started), model: 'anthropic/claude-sonnet-5', ...more }, session(task, replies, ago(started)));
  run('a41f09c2', 'Run the shutdown test on Windows', 'Run test/pi.test.ts on the Windows runner and say whether the ten-second grace is enough. Do not change the test.', 'running', 96, {}, [
    { say: 'I\'ll read the test, then find the run that failed.', calls: [['read', { path: 'test/pi.test.ts' }, 'test(\'stop() ends a Pi that does not answer\', async () => {\n  const pi = start();\n  await pi.stop(process.platform === \'win32\' ? 10_000 : 2_000);\n  …']] },
    { calls: [['spawn', { tasks: [{ title: 'Find the failing CI run', task: 'Find the last failing windows-latest run of the test workflow…' }] }, 'Started: 7be2d1a0. Reports will arrive automatically.']] },
    { say: 'The failing run timed out after two seconds. Running it with the new grace now.', calls: [['bash', { command: 'gh workflow run test.yml --ref fix/windows-stop && gh run watch' }]] },
  ]);
  run('7be2d1a0', 'Find the failing CI run', 'Find the last failing windows-latest run of the test workflow and say which assertion failed.', 'completed', 80, { parentId: 'a41f09c2', depth: 2, ended: ago(58), report: 'Run 8841 failed in `stop() ends a Pi that does not answer`: Pi was still running after 2,000 ms.' }, [
    { calls: [['bash', { command: 'gh run list --workflow test.yml --status failure --limit 5' }, 'completed\tfailure\tFix the shutdown test\ttest\tmain\tpush\t8841\t1m12s\t2h']] },
    { say: 'Run 8841 failed in `stop() ends a Pi that does not answer`: Pi was still running after 2,000 ms.' },
  ]);
  run('5d0e6f1b', 'Draft the release notes', 'Draft release notes for 0.2.0 from the merged pull requests since v0.1.0.', 'running', 9);
  run('ce3d516d', 'How T3 Code reconnects', 'Read-only investigation of the reconnect path in ~/Downloads/t3code: what does a client send when its socket comes back, and what does the server answer? Change nothing.', 'completed', 420, { ended: ago(318), report: RECONNECTS }, [
    { say: 'I\'ll find where the client reconnects.', calls: [['grep', { pattern: 'reconnect', path: 'apps/web/src' }, 'apps/web/src/rpc/wsTransport.ts:112:  private reconnect() {\napps/web/src/rpc/wsTransport.ts:131:    this.send({ type: \'resume\', after: this.lastSequence });'], ['read', { path: 'apps/web/src/rpc/wsTransport.ts', offset: 100, limit: 60 }, '  private reconnect() {\n    this.socket = new WebSocket(this.url);\n    …']] },
    { say: 'The client sends the last sequence number it saw. Now the server side.', calls: [['read', { path: 'apps/server/src/orchestration/replay.ts' }, 'export function replay(thread: Thread, after: number) {\n  if (after < thread.log.first) return snapshot(thread);\n  return thread.log.since(after);\n}']] },
    { say: RECONNECTS },
  ]);
  run('3f6c88e1', 'Benchmark the log reader', 'Time reading a 20,000-message log, page by page.', 'failed', 1560, { sessionFile: undefined, ended: ago(1556), report: 'Task error: 529 {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}' });
  run('0d93b7aa', 'Audit the WebSocket origin check', 'Read src/server/server.ts and say whether a page on another origin can connect.', 'stopped', 3600, { ended: ago(3570), report: 'Stopped by the main agent.' });
  run('b2c4e6f8', undefined, 'Count the lines of TypeScript in src/ and say which file is the longest.\nReport one line.', 'completed', 7200, { ended: ago(7188), report: '4,812 lines; `src/ui/transcript.ts` is the longest at 361.' });
}

/** A chat whose agent looked back in its memory, at an agent's chat, told an agent something and started two: the rows that name a message
 * or an agent by its number, and a report whose agent was started further back than the chat. Its earlier turns are spread
 * over the nine days before `end`, the last of them a few messages before the call that looks back at it; its agents are
 * `agents`'. */
export function recalled(directory: string, end: number) {
  const said: { kind: Said[0]; text: string; date: number }[] = [], minute = 60_000, day = 24 * 60 * minute;
  /** Says a turn from `start` on, a message a minute, and gives the number of its first message. */
  const turn = (lines: Said[], start: number) => { const first = said.length; lines.forEach(([kind, text], at) => said.push({ kind, text, date: start + at * minute })); return first; };
  const lastWeek = turn(TURNS[0], end - 9 * day), sixDays = turn(TURNS[1], end - 6 * day);
  turn(TURNS[3], end - 5 * day);
  const threeDays = turn(TURNS[4], end - 3 * day), yesterday = turn(TURNS[2], end - day), today = turn(TEAM[0], end - 5 * 60 * minute);
  turn(TURNS[4], end - 3 * 60 * minute);
  turn(TURNS[1], end - 40 * minute);
  const near = said.length - 1, zoom = (id: number | string, n?: number): Said => ['tool', `zoom ${JSON.stringify({ id, ...n && { n } })}`];
  turn([
    ['user', 'Where did we leave the Windows shutdown fix? And did the reconnect agent find anything we missed?'],
    ['talk', 'I\'ll look back at what we said, then check on the agents.'],
    ['tool', `zoom ${JSON.stringify({ id: near, n: 1, offset: 0, limit: 25000 })}`], ['echo', `zoom: ${near}+1|talk: One WebSocket carrying JSON…\n[showing characters 0-29 of 29]\n[note: this message is only 29 characters and fits in one zoom; offset/limit are for messages over 25,000]`],
    zoom(today), ['echo', 'zoom: user: The shutdown test fails on Windows…'],
    zoom(yesterday), ['echo', 'zoom: user: Spawn someone to check how T3 Code handles reconnects…'],
    zoom(threeDays), ['echo', 'zoom: user: run the whole test suite…'],
    zoom(sixDays, 4), ['echo', 'zoom: summary of the protocol and the reconnect report…'],
    zoom(lastWeek), ['echo', 'zoom: user: Can you look at why the server takes so long to stop…'],
    zoom('ce3d516d'), ['echo', 'zoom: [user] Read-only investigation of the reconnect path…'],
    ['tool', `tell ${JSON.stringify({ id: 'a41f09c2', message: 'Use the ten-second grace on Windows, and report when the run is green.' })}`], ['echo', 'tell: Sent.'],
    ['tool', `spawn ${JSON.stringify({ tasks: [{ title: 'Draft the release notes', task: 'Draft release notes for 0.2.0 from the merged pull requests since v0.1.0.' }, { task: 'Count the lines of TypeScript in src/ and say which file is the longest.' }] })}`],
    ['echo', 'spawn: Started: 5d0e6f1b, b2c4e6f8. Reports will arrive automatically.'],
    ['talk', 'The fix raised the grace to ten seconds on Windows (`test/pi.test.ts`), and `docs/windows.md` says why. The reconnect agent found nothing we missed: T3 Code replays by sequence number, as we do. I told the Windows agent to report once its run is green.'],
    ['work', '[a41f09c2] **Green on Windows.** The shutdown test passes with the ten-second grace: run 8852, 4.1 s.\n\nFull chat: zoom("a41f09c2")'],
  ], end - 18 * minute);
  mkdirSync(join(directory, 'main'), { recursive: true });
  writeFileSync(join(directory, 'main', '2026-11-12.jsonl'), said.map(({ kind, text, date }, i) => `${JSON.stringify({ i, kind, date: new Date(date).toISOString(), text })}\n`).join(''));
  agents(directory, end);
}

/** What a connected window's agent does when asked to "delegate": it starts two agents of its own, and the one that reads the
 * rule reports while the other still works. Their records are `windowAgents`. */
export const DELEGATED: Script['replies'][string] = {
  turns: [{
    content: [
      { type: 'text', text: 'I\'ll split this in two: one reads the alert rule, the other finds what happens at 02:00.' },
      { type: 'toolCall', id: 'call-spawn', name: 'spawn', arguments: { tasks: [
        { title: 'Find what runs at 02:00', task: 'Find what runs against session-api every night at 02:00: cron jobs, backups, deploys. Read-only.' },
        { title: 'Read the alert rule', task: 'Read the session-api alert rule and say what it fires on. Read-only.' },
      ] } },
    ],
    results: ['Started: 4c1d7a20, 8e5b3f91. Reports will arrive automatically.'],
    reports: ['[8e5b3f91 · Read the alert rule] **It fires on 5xx above 1% for five minutes.** Nothing in the rule knows about planned work, so a nightly job that makes the API slow for a few minutes trips it.\n\nFull chat: zoom("8e5b3f91")'],
  }],
  answer: 'The rule fires on 5xx above 1% for five minutes, and knows nothing of planned work. The other agent is still finding what runs at 02:00; I\'ll say once it reports.',
};
/** The records of the agents a connected window started (`DELEGATED`): the window is `w1` to the fake Pi, which is the id of its
 * conversation. One works with an agent of its own, and one has reported. `end` is when the picture is taken. */
export function windowAgents(directory: string, end: number) {
  const ago = (seconds: number) => end - seconds * 1000;
  writeRun(directory, { id: '4c1d7a20', title: 'Find what runs at 02:00', task: 'Find what runs against session-api every night at 02:00: cron jobs, backups, deploys. Read-only.', state: 'waiting', started: ago(38), parentId: 'w1', depth: 2, model: 'anthropic/claude-sonnet-5' },
    session('Find what runs against session-api every night at 02:00: cron jobs, backups, deploys. Read-only.', [
      { say: 'I\'ll look at the cron jobs first, and have the logs pulled meanwhile.', calls: [['bash', { command: 'kubectl get cronjobs -A | grep session' }, 'session-api   session-backup   0 2 * * *   False   0   21h'], ['spawn', { tasks: [{ title: 'Pull last night\'s 02:00 logs', task: 'Pull the session-api logs from 01:55 to 02:15 last night.' }] }, 'Started: 2f9a6b44. Reports will arrive automatically.']] },
    ], ago(38)));
  writeRun(directory, { id: '2f9a6b44', title: 'Pull last night\'s 02:00 logs', task: 'Pull the session-api logs from 01:55 to 02:15 last night.', state: 'running', started: ago(22), parentId: '4c1d7a20', depth: 3, model: 'anthropic/claude-haiku-5-5' },
    session('Pull the session-api logs from 01:55 to 02:15 last night.', [{ calls: [['bash', { command: 'logcli query \'{app="session-api"}\' --from=01:55 --to=02:15' }]] }], ago(22)));
  writeRun(directory, { id: '8e5b3f91', title: 'Read the alert rule', task: 'Read the session-api alert rule and say what it fires on. Read-only.', state: 'completed', started: ago(38), ended: ago(9), parentId: 'w1', depth: 2, model: 'anthropic/claude-sonnet-5',
    report: '**It fires on 5xx above 1% for five minutes.** Nothing in the rule knows about planned work, so a nightly job that makes the API slow for a few minutes trips it.' },
    session('Read the session-api alert rule and say what it fires on. Read-only.', [
      { say: 'Reading the rule.', calls: [['read', { path: 'alerts/session-api.yaml' }, 'expr: sum(rate(http_requests_total{app="session-api",code=~"5.."}[5m])) / sum(rate(http_requests_total{app="session-api"}[5m])) > 0.01\nfor: 5m']] },
      { say: '**It fires on 5xx above 1% for five minutes.** Nothing in the rule knows about planned work, so a nightly job that makes the API slow for a few minutes trips it.' },
    ], ago(38)));
}

/** Writes `turns` turns of the chat (`from`, over again) to the profile in `directory`, a message a minute (or every `apart`
 * ms), the newest that long before `end`. */
export function seed(directory: string, turns: number, end = Date.UTC(2026, 10, 12, 9, 0, 0), from = TURNS, apart = 60_000) {
  const said = [NOTE, ...Array.from({ length: turns }, (_, turn) => from[turn % from.length]).flat()];
  const entries = said.map(([kind, text], i) => JSON.stringify({ i, kind, date: new Date(end - (said.length - i) * apart).toISOString(), text }));
  mkdirSync(join(directory, 'main'), { recursive: true });
  writeFileSync(join(directory, 'main', '2026-11-12.jsonl'), `${entries.join('\n')}\n`);
}
/** The summaries and the view of a seeded profile, as pi-optchat would have left them: a line for every message, a summary
 * for every two lines under it (here the first words of what was asked and answered, where pi-optchat has a model write
 * one), and a view that keeps the last `kept` messages one by one and folds the rest, the oldest the most. */
export function remember(directory: string, kept = 9) {
  const entries: { kind: string; text: string }[] = readFileSync(join(directory, 'main', '2026-11-12.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  const sentence = (text: string) => text.split(/(?<=[.?!:])\s|\n/)[0].replace(/[`*#]/g, '').trim();
  const nodes = entries.map(({ kind, text }, i) => ({ l: 0, i, text: `${kind}: ${text}`.slice(0, 480) }));
  for (let l = 1; entries.length >> l > 0; l++) for (let i = 0; i < entries.length >> l; i++) {
    const among = entries.slice(i * 2 ** l, (i + 1) * 2 ** l), of = (kind: string) => among.filter(entry => entry.kind === kind), calls = of('tool');
    const lines = [
      ...of('user').slice(0, 3).map(entry => `user: ${sentence(entry.text)}`),
      ...of('talk').slice(-2).map(entry => `talk: ${sentence(entry.text)}`),
      ...calls.length ? [`tool: ${calls.length} ${calls.length === 1 ? 'call' : 'calls'}, the first to ${calls[0].text.split(' ')[0]}`] : [],
    ];
    nodes.push({ l, i, text: lines.join('\n') || `${among[0].kind}: ${sentence(among[0].text)}` });
  }
  const parts: [l: number, i: number][] = [];
  for (let l = 20, covered = 0; l >= 0; l--) while (covered + 2 ** l <= entries.length - (l ? kept : 0)) { parts.push([l, covered / 2 ** l]); covered += 2 ** l; }
  mkdirSync(join(directory, 'tree'), { recursive: true });
  writeFileSync(join(directory, 'tree', '2026-11-12.jsonl'), `${nodes.map(node => JSON.stringify({ ...node, size: Buffer.byteLength(node.text) })).join('\n')}\n`);
  writeFileSync(join(directory, 'view.json'), JSON.stringify({ parts, merging: false }));
}

const ANSWER = `## What I found

The working tree is clean apart from **two files**, and the README describes the layout the UI follows:

- \`src/server\` runs each window as one \`pi --mode rpc\` process
- \`src/ui\` is the page you are looking at
- the profile's memory is read from disk, so history shows without Pi running

\`\`\`ts
const { window } = await client.request('open', { profile: 'work' });
await client.request('prompt', { window: window.id, text: 'hello' });
\`\`\`

| Piece | State |
| --- | --- |
| Server | merged |
| UI | this slice |

Next I would wire the agents panel.`;
/** What the fake Pi answers in the screenshots: asked for a "demo" it thinks, runs two tools and answers in Markdown. Its
 * messages are dated from `clock` on, so the pictures do not change with the time of day. */
export const demo = (clock: number): Script => ({
  clock,
  handoff: 'Goal: a tour of this repository.\n\nDone: Read `src/` and `README.md` and described the server, the protocol and the UI. Nothing was changed.\n\nOpen: The agents panel is not wired yet.',
  replies: {
    demo: {
      turns: [{
        content: [
          { type: 'thinking', thinking: 'The user wants an overview. I should look at the repository before answering.' },
          { type: 'text', text: 'I\'ll look at the repository first.' },
          { type: 'toolCall', id: 'call-1', name: 'bash', arguments: { command: 'git status --short' } },
          { type: 'toolCall', id: 'call-2', name: 'read', arguments: { path: 'README.md' } },
        ],
        results: [' M src/server/windows.ts\n?? src/ui/\n', '# OptChat app\n\nA desktop app for pi-optchat: one chat per profile that never ends.\n'],
      }],
      answer: ANSWER,
    },
    'check the tests': { turns: [{ content: [{ type: 'toolCall', id: 'call-3', name: 'bash', arguments: { command: 'npm test' } }], results: ['ℹ tests 27\nℹ pass 27\nℹ fail 0\n'] }], answer: 'All 27 tests pass.' },
    'pull request': { turns: [], answer: 'Opened the pull request: the UI, its tests and the screenshot script.' },
  },
});

/** What a million tokens cost, by model: in, out, read from the cache, written to it. */
const PRICES: Record<string, [input: number, output: number, read: number, write: number]> = {
  'claude-opus-5-5': [5, 25, 0.5, 6.25], 'claude-sonnet-5-5': [3, 15, 0.3, 3.75], 'claude-haiku-5-5': [1, 5, 0.1, 1.25],
};
/** A profile's usage ledger as pi-optchat writes one, for the `days` before `now`: the main chat's answers through each day's
 * working hours, its agents' and its summaries', and an import on the first day. The same lines every time. */
export function spend(directory: string, now: number, days = 10) {
  let state = 7;
  const chance = () => (state = state * 16807 % 2147483647) / 2147483647, between = (low: number, high: number) => Math.round(low + chance() * (high - low));
  const line = (at: number, role: string, model: string, input: number, output: number, cacheRead: number, cacheWrite: number) => {
    const [i, o, r, w] = PRICES[model], cost = { input: input * i / 1e6, output: output * o / 1e6, cacheRead: cacheRead * r / 1e6, cacheWrite: cacheWrite * w / 1e6 };
    return JSON.stringify({ id: `entry:${at}:${role}`, date: new Date(at).toISOString(), role, session: 'seeded', provider: 'anthropic', model,
      usage: { input, output, cacheRead, cacheWrite, totalTokens: input + output + cacheRead + cacheWrite, cost: { ...cost, total: cost.input + cost.output + cost.cacheRead + cost.cacheWrite } } });
  };
  const first = now - days * 86400_000, lines = [line(first, 'import', 'claude-sonnet-5-5', 912_000, 71_400, 0, 0)];
  for (let at = first + 1200_000; at <= now; at += 1200_000) {
    const hour = new Date(at).getUTCHours();
    if (hour < 7 || hour > 17 || chance() < 0.35) continue;
    lines.push(line(at, 'main', 'claude-opus-5-5', between(8, 40), between(400, 5200), between(90_000, 260_000), between(1500, 22_000)));
    if (chance() < 0.45) lines.push(line(at + 60_000, 'subagent', chance() < 0.7 ? 'claude-opus-5-5' : 'claude-haiku-5-5', between(10, 60), between(900, 9000), between(40_000, 420_000), between(4000, 60_000)));
    if (chance() < 0.5) lines.push(line(at + 90_000, 'compactor', 'claude-sonnet-5-5', between(1200, 6400), between(300, 900), between(9000, 24_000), between(0, 2600)));
  }
  writeFileSync(join(directory, 'usage.jsonl'), lines.join('\n') + '\n');
}

/** A subscription's limits as pi-optchat saves them (`limits.json`): counted `ago` before `now`, with the five hours ending
 * some three hours after that and the week some four days after, and the monthly `spend` of extra usage at the new year.
 * Only the windows given are counted, as an account on a spending cap alone has only the monthly spend. A window used up is
 * reached. */
export function limited(directory: string, now: number, { five, week, spend, ago = 3 * 60_000, overage = false, refused }: { five?: number; week?: number; spend?: number; ago?: number; overage?: boolean; refused?: number }) {
  const at = now - ago, date = (time: number) => new Date(time).toISOString();
  const windows = [['5h', five, at + 178 * 60_000], ['7d', week, at + 86 * 3600_000], ['overage', spend, Date.parse('2027-01-01T00:00:00.000Z')]] as const;
  writeFileSync(join(directory, 'limits.json'), JSON.stringify({ at: date(at), overage, ...refused !== undefined && { refused: date(now - refused) },
    limits: windows.flatMap(([window, used, resets]) => used === undefined ? [] : [{ window, used, resets: date(resets), reached: used >= 1 }]) }));
}
