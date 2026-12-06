#!/usr/bin/env node
// Thread Loom setup. Takes you through the install one step at a time:
//   node setup.mjs
// It is safe to run again: it remembers your answers, keeps your keys and redeploys.
//
// For scripts and tests every answer can be given up front:
//   node setup.mjs --yes --project <id> --region <region> --site <name> [--function <name>]
//       [--prefix <collection prefix>] [--firestore-location <loc>] [--tz <zone>] [--owner <name>]
//       [--home <folder used in place of ~/.claude>] [--claude-md] [--helper] [--overwrite] [--only <step>]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import readline from 'node:readline';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const WIN = process.platform === 'win32';

/* ---------- arguments ---------- */
const flags = {};
{
  const BOOL = new Set(['yes', 'claude-md', 'helper', 'overwrite', 'help']);
  const a = process.argv.slice(2);
  for (let i = 0; i < a.length; i++) {
    if (!a[i].startsWith('--')) continue;
    const k = a[i].slice(2);
    flags[k] = BOOL.has(k) ? true : a[++i];
  }
}
if (flags.help) {
  console.log(fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').slice(1, 10).map((l) => l.replace(/^\/\/ ?/, '')).join('\n'));
  process.exit(0);
}
const YES = !!flags.yes;
const CLAUDE = path.resolve(flags.home || process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'));
const HOME = path.join(CLAUDE, 'thread-board'); // keys, config and the shared thread file
const SKILL = path.join(CLAUDE, 'skills', 'thread-board');
const STATE = path.join(HOME, 'setup.json');

/* ---------- small helpers ---------- */
const c = (n, s) => (process.stdout.isTTY ? `\x1b[${n}m${s}\x1b[0m` : s);
const bold = (s) => c(1, s), dim = (s) => c(2, s), green = (s) => c(32, s), red = (s) => c(31, s), yellow = (s) => c(33, s);
const say = (s = '') => console.log(s);
const ok = (s) => say('  ' + green('✓') + ' ' + s);
const note = (s) => say('  ' + dim(s));
const warn = (s) => say('  ' + yellow('!') + ' ' + s);
class Stop extends Error {}
const stop = (msg) => { throw new Stop(msg); };

const readJson = (p, d) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return d; } };
const state = readJson(STATE, {});
const save = () => { fs.mkdirSync(HOME, { recursive: true }); fs.writeFileSync(STATE, JSON.stringify(state, null, 1)); };

const rl = YES ? null : readline.createInterface({ input: process.stdin, output: process.stdout });
const question = (q) => new Promise((res) => rl.question(q, (a) => res(a.trim())));
// One answer: the flag if given, else the saved answer or the default, confirmed with Enter.
async function ask(name, label, fallback, test, hint) {
  const given = flags[name];
  const start = given ?? state[name] ?? fallback ?? '';
  for (let tries = 0; ; tries++) {
    let v = start;
    if (!YES && given === undefined) {
      if (hint && !tries) note(hint);
      v = (await question(`  ${label}${start ? dim(` [${start}]`) : ''}: `)) || start;
    }
    const bad = test ? test(v) : '';
    if (!bad) { state[name] = v; save(); return v; }
    say('  ' + red(bad));
    if (YES || given !== undefined) stop(`--${name}: ${bad}`);
  }
}
async function confirm(name, label, fallback) {
  if (flags[name] !== undefined) return !!flags[name];
  if (YES) return false;
  const a = (await question(`  ${label} ${dim(fallback ? '[Y/n]' : '[y/N]')}: `)).toLowerCase();
  return a ? a.startsWith('y') : fallback;
}
async function pause(text) { if (!YES) await question(dim(`  ${text || 'Press Enter to go on'} `)); }

// Run a command. Arguments are quoted for the shell, which is needed for the .cmd tools on Windows.
const q = (a) => (/^[A-Za-z0-9_\-.,:=/@+]+$/.test(a) ? a : WIN ? `"${String(a).replace(/"/g, '""')}"` : `'${String(a).replace(/'/g, `'\\''`)}'`);
function run(cmd, args, opts = {}) {
  const r = spawnSync([cmd, ...args.map(q)].join(' '), { shell: true, encoding: 'utf8', cwd: opts.cwd || ROOT, stdio: opts.show ? 'inherit' : 'pipe', maxBuffer: 64 * 1024 * 1024 });
  return { ok: r.status === 0, out: (r.stdout || '').trim(), err: (r.stderr || '').trim() };
}
const must = (r, what) => { if (!r.ok) stop(`${what} failed.${r.err ? '\n\n' + r.err.split('\n').slice(-12).join('\n') : ''}`); return r; };
const jsonOf = (r) => { const i = r.out.indexOf('{'); try { return i < 0 ? null : JSON.parse(r.out.slice(i)); } catch { return null; } };

let stepNo = 0;
const STEPS = ['tools', 'answers', 'project', 'keys', 'function', 'board', 'skill', 'extras', 'check'];
const TITLES = {
  tools: 'Check the tools', answers: 'A few questions', project: 'Prepare the Google Cloud project', keys: 'Make the two keys',
  function: 'Deploy the function (the data)', board: 'Publish the board page', skill: 'Install the Claude Code skill',
  extras: 'Optional extras', check: 'Check that it works',
};
function head(id) {
  stepNo = STEPS.indexOf(id) + 1;
  say(); say(bold(`Step ${stepNo} of ${STEPS.length}: ${TITLES[id]}`));
}

/* ---------- the steps ---------- */
const S = {};
const ctx = {};

S.tools = async () => {
  const major = Number(process.versions.node.split('.')[0]);
  if (major < 18) stop(`Node 18 or newer is needed (this is ${process.versions.node}). Get it from https://nodejs.org`);
  ok(`Node ${process.versions.node}`);

  if (!run('gcloud', ['--version']).ok) stop('The Google Cloud CLI (gcloud) is not installed or not on the PATH.\n  Install it: https://cloud.google.com/sdk/docs/install\n  Then run this setup again.');
  ok('gcloud is installed');
  const who = run('gcloud', ['auth', 'list', '--filter=status:ACTIVE', '--format=value(account)']).out.split('\n')[0];
  if (!who) stop('gcloud is not signed in. Run this, sign in with the Google account that owns the project, then run the setup again:\n\n  gcloud auth login');
  ok(`gcloud is signed in as ${who}`);

  if (!run('firebase', ['--version']).ok) stop('The Firebase CLI is not installed. Install it, then run this setup again:\n\n  npm install -g firebase-tools');
  ok('firebase is installed');
  const list = run('firebase', ['login:list']);
  if (!list.ok || /No authorized accounts/i.test(list.out + list.err)) stop('firebase is not signed in. Run this, sign in with the same Google account, then run the setup again:\n\n  firebase login');
  ok('firebase is signed in');
};

S.answers = async () => {
  note('Thread Loom runs in your own Google Cloud project: one small function, a Firestore database and a Firebase Hosting page.');
  note('The project needs billing switched on (Cloud Functions requires it). Normal personal use stays inside the free tiers.');
  say();
  const current = run('gcloud', ['config', 'get-value', 'project']).out.split('\n').pop();
  ctx.project = await ask('project', 'Google Cloud project id', /^[a-z][a-z0-9-]{4,29}$/.test(current) ? current : '',
    (v) => (/^[a-z][a-z0-9-]{4,29}$/.test(v) ? '' : 'A project id is 6 to 30 lowercase letters, digits and dashes. Create one at https://console.cloud.google.com/projectcreate'),
    'Which project should hold the board? Use an existing one or create one first at https://console.cloud.google.com/projectcreate');
  ctx.region = await ask('region', 'Region for the function', 'us-central1', (v) => (/^[a-z]+-[a-z]+[0-9]{1,2}$/.test(v) ? '' : 'A region looks like us-central1 or europe-west1.'),
    'Pick the region closest to you (us-central1, europe-west1, asia-southeast1, me-central1, ...).');
  ctx.site = await ask('site', 'Name of the board site', 'thread-loom-' + crypto.randomBytes(2).toString('hex'),
    (v) => (/^[a-z0-9][a-z0-9-]{4,28}[a-z0-9]$/.test(v) ? '' : 'A site name is 6 to 30 lowercase letters, digits and dashes.'),
    'The board will live at https://<name>.web.app. The name must be free across all of Firebase.');
  ctx.tz = await ask('tz', 'Your time zone', Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
    (v) => { try { new Intl.DateTimeFormat('en', { timeZone: v }); return ''; } catch { return 'Not a time zone name. Examples: Europe/London, America/New_York, Asia/Dubai.'; } },
    'Days on the board ("today", the daily report) are counted in this time zone.');
  ctx.owner = await ask('owner', 'Your first name (for the daily report, may be empty)', '', (v) => (v.length <= 60 ? '' : 'Shorter, please.'));
  ctx.fn = await ask('function', 'Function name', 'thread-board', (v) => (/^[a-z][a-z0-9-]{1,40}$/.test(v) ? '' : 'Lowercase letters, digits and dashes.'));
  ctx.prefix = flags.prefix || state.prefix || 'threadboard_';
  if (!/^[a-z0-9_]{1,40}$/.test(ctx.prefix)) stop('--prefix: lowercase letters, digits and underscores only.');
  state.prefix = ctx.prefix; save();
};

S.project = async () => {
  must(run('gcloud', ['projects', 'describe', ctx.project, '--format=value(projectId)']), `Reading the project "${ctx.project}" (does it exist, and can this account see it?)`);
  ok(`Project ${ctx.project} found`);

  const bill = run('gcloud', ['billing', 'projects', 'describe', ctx.project, '--format=value(billingEnabled)']);
  if (bill.ok && /true/i.test(bill.out)) ok('Billing is on');
  else if (bill.ok) stop(`Billing is not switched on for ${ctx.project}. Cloud Functions needs it.\n  Switch it on here, then run the setup again:\n  https://console.cloud.google.com/billing/linkedaccount?project=${ctx.project}`);
  else warn('Could not read the billing state; going on. If the next step fails, switch billing on for the project.');

  say('  Enabling the services the board uses (this can take a minute)...');
  must(run('gcloud', ['services', 'enable', 'cloudfunctions.googleapis.com', 'run.googleapis.com', 'cloudbuild.googleapis.com', 'artifactregistry.googleapis.com', 'firestore.googleapis.com', 'firebase.googleapis.com', 'firebasehosting.googleapis.com', '--project', ctx.project]), 'Enabling the services');
  ok('Services enabled');

  // Firebase has to be switched on for the project before Hosting can be used.
  const fb = jsonOf(run('firebase', ['projects:list', '--json']));
  const has = fb && Array.isArray(fb.result) && fb.result.some((p) => p.projectId === ctx.project);
  if (has) ok('Firebase is on for this project');
  else {
    say('  Adding Firebase to the project...');
    must(run('firebase', ['projects:addfirebase', ctx.project]), 'Adding Firebase to the project (you can also do it at https://console.firebase.google.com: Add project, pick the existing Google Cloud project)');
    ok('Firebase added');
  }

  // Firestore: use the database that is there, or make one.
  const dbs = run('gcloud', ['firestore', 'databases', 'describe', '--database=(default)', '--project', ctx.project, '--format=value(locationId,type)']);
  if (dbs.ok && dbs.out) {
    if (/DATASTORE_MODE/.test(dbs.out)) stop(`The project's default database is in Datastore mode; Thread Loom needs Firestore in Native mode. Use another project.`);
    ok(`Firestore is ready (${dbs.out.split(/\s+/)[0]})`);
  } else {
    for (;;) {
      const loc = await ask('firestore-location', 'Where to keep the Firestore database', ctx.region, (v) => (/^[a-z0-9-]{3,30}$/.test(v) ? '' : 'A location looks like nam5, eur3 or europe-west1.'),
        'This project has no Firestore database yet. Pick a location (it cannot be changed later): a region such as europe-west1, or nam5 / eur3 for multi-region.');
      const made = run('gcloud', ['firestore', 'databases', 'create', '--location', loc, '--type=firestore-native', '--project', ctx.project]);
      if (made.ok) { ok(`Firestore database created in ${loc}`); break; }
      say('  ' + red(made.err.split('\n').slice(-4).join('\n  ')));
      if (YES || flags['firestore-location']) stop('Could not create the Firestore database.');
      delete state['firestore-location'];
      note('Try another location. The list: https://firebase.google.com/docs/firestore/locations');
    }
  }
};

S.keys = async () => {
  fs.mkdirSync(HOME, { recursive: true });
  const make = (file, value) => {
    const p = path.join(HOME, file);
    if (fs.existsSync(p) && fs.readFileSync(p, 'utf8').trim().length >= 20) return false;
    fs.writeFileSync(p, value + '\n', { mode: 0o600 });
    return true;
  };
  const t = make('token', crypto.randomBytes(24).toString('hex'));
  const k = make('board-key', crypto.randomUUID());
  ok(`Reporter token: ${t ? 'made' : 'kept the one you have'} (${path.join(HOME, 'token')})`);
  ok(`Board key: ${k ? 'made' : 'kept the one you have'} (${path.join(HOME, 'board-key')})`);
  note('The token is what Claude sessions use to report. The board key is what you type on each device to open the board.');
  note('Neither is printed here or sent anywhere except to your own function.');
};

S.function = async () => {
  const there = run('gcloud', ['functions', 'describe', ctx.fn, '--gen2', '--region', ctx.region, '--project', ctx.project, '--format=value(name)']);
  if (there.ok && there.out && !state.url) {
    warn(`A function named "${ctx.fn}" already exists in ${ctx.project} (${ctx.region}), and this setup did not make it.`);
    note('Deploying would replace it: its keys, its settings and the addresses allowed to call it.');
    if (!(await confirm('overwrite', 'Replace that function?', false))) stop(`Left "${ctx.fn}" alone. Run the setup again and choose another function name (and pass --prefix <name>_ to keep its data apart).`);
  }
  ctx.origins = [`https://${ctx.site}.web.app`, `https://${ctx.site}.firebaseapp.com`];
  const token = fs.readFileSync(path.join(HOME, 'token'), 'utf8').trim();
  const key = fs.readFileSync(path.join(HOME, 'board-key'), 'utf8').trim();
  // Secrets go in a file that is deleted right after, never on the command line.
  const env = path.join(os.tmpdir(), `thread-loom-env-${crypto.randomBytes(6).toString('hex')}.yaml`);
  const y = (v) => JSON.stringify(String(v));
  fs.writeFileSync(env, [`BOARD_TOKEN: ${y(token)}`, `BOARD_KEY: ${y(key)}`, `BOARD_TZ: ${y(ctx.tz)}`, `BOARD_ORIGINS: ${y(ctx.origins.join(','))}`, `BOARD_OWNER: ${y(ctx.owner || '')}`, `BOARD_PREFIX: ${y(ctx.prefix)}`].join('\n') + '\n', { mode: 0o600 });
  say('  Deploying the function. The first time takes two to four minutes...');
  let r;
  try {
    r = run('gcloud', ['functions', 'deploy', ctx.fn, '--gen2', '--runtime', 'nodejs22', '--region', ctx.region, '--trigger-http', '--allow-unauthenticated',
      '--entry-point', 'board', '--memory', '256Mi', '--max-instances', '2', '--source', path.join(ROOT, 'function'), '--env-vars-file', env, '--project', ctx.project, '--quiet']);
  } finally { fs.rmSync(env, { force: true }); }
  if (!r.ok && /could not create or update Cloud Run service|build failed|PERMISSION_DENIED/i.test(r.err) && !state.retried) {
    // On a brand-new project the build service account can need a minute before its roles work.
    state.retried = true; save();
    warn('The first deploy on a new project sometimes fails while permissions settle. Waiting a minute and trying once more...');
    await new Promise((res) => setTimeout(res, 60000));
    return S.function();
  }
  must(r, 'Deploying the function');
  const url = must(run('gcloud', ['functions', 'describe', ctx.fn, '--gen2', '--region', ctx.region, '--project', ctx.project, '--format=value(serviceConfig.uri)']), 'Reading the function address').out.split('\n').pop();
  if (!/^https:\/\//.test(url)) stop('The function deployed but its address could not be read.');
  ctx.url = state.url = url; save();
  ok(`Function is live at ${url}`);
  note('"--allow-unauthenticated" means anyone can reach the address, but every route needs the token or the board key.');
};

S.board = async () => {
  ctx.url = ctx.url || state.url;
  if (!ctx.url) stop('The function has not been deployed yet: run the setup without --only.');
  const sites = jsonOf(run('firebase', ['hosting:sites:list', '--project', ctx.project, '--json']));
  const mine = sites && sites.result && Array.isArray(sites.result.sites) && sites.result.sites.some((s) => String(s.name || '').endsWith('/sites/' + ctx.site));
  if (mine) ok(`Site ${ctx.site} is already yours`);
  else {
    const made = run('firebase', ['hosting:sites:create', ctx.site, '--project', ctx.project]);
    if (!made.ok) stop(`Could not create the site "${ctx.site}" (the name may be taken by someone else).\n  Run the setup again and choose another site name.\n\n${made.err.split('\n').slice(-4).join('\n')}`);
    ok(`Site ${ctx.site} created`);
  }
  const hosting = path.join(ROOT, 'hosting');
  fs.writeFileSync(path.join(hosting, 'firebase.json'), JSON.stringify({ hosting: { site: ctx.site, public: 'public', ignore: ['firebase.json', '**/.*', 'config.example.js'],
    headers: [{ source: '**', headers: [{ key: 'Cache-Control', value: 'no-cache' }, { key: 'X-Robots-Tag', value: 'noindex, nofollow' }, { key: 'Referrer-Policy', value: 'no-referrer' }] }] } }, null, 2) + '\n');
  fs.writeFileSync(path.join(hosting, '.firebaserc'), JSON.stringify({ projects: { default: ctx.project } }) + '\n');
  fs.writeFileSync(path.join(hosting, 'public', 'config.js'), `// Written by setup.mjs. The address of your Thread Loom function (not a secret).\nwindow.THREAD_LOOM = { api: ${JSON.stringify(ctx.url)} };\n`);
  say('  Publishing the board page...');
  must(run('firebase', ['deploy', '--only', 'hosting:' + ctx.site, '--project', ctx.project], { cwd: hosting }), 'Publishing the board page');
  ctx.board = state.board = `https://${ctx.site}.web.app`; save();
  ok(`Board is live at ${ctx.board}`);
};

S.skill = async () => {
  fs.mkdirSync(SKILL, { recursive: true });
  for (const f of fs.readdirSync(path.join(ROOT, 'skill'))) fs.copyFileSync(path.join(ROOT, 'skill', f), path.join(SKILL, f));
  ok(`Skill installed in ${SKILL}`);
  const cfgPath = path.join(HOME, 'config.json');
  fs.writeFileSync(cfgPath, JSON.stringify({ ...readJson(cfgPath, {}), url: ctx.url || state.url, board_url: ctx.board || state.board }, null, 1) + '\n');
  ok(`Config written to ${cfgPath}`);
  note('Every Claude Code session on this machine can now use the skill "thread-board".');
};

S.extras = async () => {
  // 1. Tell every session to keep itself on the board.
  const md = path.join(CLAUDE, 'CLAUDE.md');
  const snippet = fs.readFileSync(path.join(ROOT, 'claude-md-snippet.md'), 'utf8').replace('{{BOARD_URL}}', ctx.board || state.board || 'your board address');
  const has = fs.existsSync(md) && /thread-board/.test(fs.readFileSync(md, 'utf8'));
  if (has) ok('Your CLAUDE.md already mentions the thread board');
  else {
    note(`Without this, a session uses the board only when you ask it to. With it, every session adds itself and reports at milestones.`);
    if (await confirm('claude-md', `Add the "Thread board" section to ${md}?`, true)) {
      fs.mkdirSync(CLAUDE, { recursive: true });
      fs.appendFileSync(md, (fs.existsSync(md) ? '\n\n---\n\n' : '') + snippet.trim() + '\n');
      ok('Section added to CLAUDE.md');
    } else note('Skipped. The text is in claude-md-snippet.md if you want it later.');
  }

  // 2. The desktop helper behind "Take me there" and "Start".
  say();
  note('The board has two buttons that act on your desktop: "Take me there" (open a session) and "Start" (open a new session for a task).');
  note('They need a small helper running on the computer where the Claude desktop app is.');
  const helper = path.join(SKILL, 'goto-watch.mjs');
  if (!(await confirm('helper', 'Start the helper every time you sign in to this computer?', false))) {
    note(`Skipped. To run it by hand when you want it:  node "${helper}"`);
    return;
  }
  if (WIN) {
    const dir = path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup');
    const vbs = path.join(flags.home ? HOME : dir, 'thread-loom-helper.vbs');
    const env = flags.home ? `CreateObject("WScript.Shell").Environment("Process")("THREAD_BOARD_HOME") = "${HOME}"\r\n` : '';
    fs.writeFileSync(vbs, `' Thread Loom desktop helper: opens Claude sessions asked for from the board.\r\n${env}CreateObject("WScript.Shell").Run """${process.execPath}"" ""${helper}""", 0, False\r\n`);
    ok(`Helper will start at sign-in (${vbs})`);
    if (!flags.home) { run('wscript', [vbs]); ok('Helper started now'); }
  } else if (process.platform === 'darwin') {
    const plist = path.join(os.homedir(), 'Library', 'LaunchAgents', 'app.threadloom.helper.plist');
    fs.mkdirSync(path.dirname(plist), { recursive: true });
    fs.writeFileSync(plist, `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict>\n<key>Label</key><string>app.threadloom.helper</string>\n<key>ProgramArguments</key><array><string>${process.execPath}</string><string>${helper}</string></array>\n<key>RunAtLoad</key><true/><key>KeepAlive</key><true/>\n</dict></plist>\n`);
    run('launchctl', ['unload', plist]); run('launchctl', ['load', plist]);
    ok(`Helper will start at sign-in (${plist})`);
  } else {
    note(`On Linux, add this to your session's autostart:  node "${helper}"`);
  }
};

S.check = async () => {
  const url = ctx.url || state.url, board = ctx.board || state.board;
  const token = fs.readFileSync(path.join(HOME, 'token'), 'utf8').trim();
  let res, body;
  for (let i = 0; i < 4; i++) {
    try { res = await fetch(url + '/roadmaps', { headers: { 'x-board-token': token } }); body = await res.json(); if (res.ok) break; } catch (e) { body = { error: e.message }; }
    await new Promise((r) => setTimeout(r, 3000));
  }
  if (!res || !res.ok) stop(`The function did not answer as expected (${res ? res.status : 'no answer'}: ${(body && body.error) || ''}).`);
  ok(`The function answers. Roadmaps: ${body.roadmaps.map((r) => r.name).join(', ')}`);
  const page = await fetch(board + '/config.js').then((r) => r.text()).catch(() => '');
  if (page.includes(url)) ok('The board page is published and points at your function');
  else warn('The board page did not show the new address yet; it can take a minute. Reload it if the board says it cannot reach the data.');

  say(); say(bold('Thread Loom is installed.')); say();
  say(`  1. Open ${bold(board)}`);
  say(`  2. It asks for the board key once per device. Your key is in this file:`);
  say(`       ${path.join(HOME, 'board-key')}`);
  say(`     Show it with:  ${WIN ? 'type' : 'cat'} "${path.join(HOME, 'board-key')}"`);
  say(`  3. Press "Edit" on the first tab and describe your roadmap in one line; add more with "+ New roadmap".`);
  say(`  4. In any Claude Code session say: ${bold('"put this session on the thread board"')}`);
  say();
  note('Run "node setup.mjs" again any time to redeploy after an update (git pull). Your keys and data stay.');
};

/* ---------- run ---------- */
try {
  say(bold('Thread Loom setup'));
  say(dim('A board of your open Claude sessions, each tied to the goal it serves.'));
  if (flags.home) note(`Using ${CLAUDE} in place of ~/.claude`);
  if (state.board && !YES) note(`Found an earlier install (${state.board}). Your earlier answers are offered as defaults.`);
  const only = flags.only ? String(flags.only).split(',') : null;
  const old = readJson(path.join(HOME, 'config.json'), {});
  if (old.url && !state.url && !(only && !only.includes('skill') && !only.includes('keys'))) {
    say(); warn(`${HOME} already holds a Thread Loom install that this setup did not make (${old.board_url || old.url}).`);
    note('Going on would replace its skill files and point this machine at the new board. Its keys are kept as they are.');
    if (!(await confirm('overwrite', 'Go on and replace it?', false))) stop('Left the existing install alone. To try this one beside it, pass --home <another folder>.');
  }
  if (only && only.some((s) => !STEPS.includes(s))) stop(`--only takes: ${STEPS.join(', ')}`);
  for (const id of STEPS) {
    if (only && !only.includes(id) && id !== 'answers') continue;
    head(id);
    await S[id]();
    if (id !== 'check' && id !== 'answers') await pause();
  }
  delete state.retried; save();
  if (rl) rl.close();
} catch (err) {
  if (rl) rl.close();
  say();
  if (err instanceof Stop) { say(red(stepNo ? `Stopped at step ${stepNo}: ` : 'Stopped: ') + err.message); say(); say(dim('Fix that and run "node setup.mjs" again: it carries on with your earlier answers.')); }
  else { say(red('Setup failed: ') + (err && err.stack ? err.stack : err)); }
  process.exit(1);
}
