#!/usr/bin/env node
// thread-board reporter. Keeps the shared thread file and posts each event to the
// reporting function, which is what the Thread Loom board reads.
//
//   node report.mjs list                              read the shared file: open threads + this session
//   node report.mjs started  "<what this thread is for>" --title "<short title>" [--goal <slug>] [--parent <thread id>]
//   node report.mjs progress "<what was achieved>" --summary "<where the thread stands now>" [--link "..."]
//   node report.mjs done     "<the result>"        --summary "<where it ended>" [--link "..."]
//   node report.mjs today [--date YYYY-MM-DD] [--json]  day summary
//   node report.mjs goals '<{"slug":"Name"}>'         replace the goal names used in summaries
//
// The task bag (things to do later, one bag per roadmap):
//   node report.mjs tasks [--roadmap <id>]            every roadmap with its open tasks in priority order
//   node report.mjs task "<what to do>" --roadmap <id> [--why "<why it matters>"]
//   node report.mjs task --id <task id> ["<new text>"] [--roadmap <id>] [--why ...]   reword or move a task
//   node report.mjs task-order --roadmap <id> <task id> ... [--note "<why this order>"] [--by <name>]
//   node report.mjs task-done <task id> | task-reopen <task id> | task-remove <task id>
//
// Options:
//   --summary "<text>"   where the thread stands, 1 to 3 sentences; the newest one is shown on the board
//   --link "Label | https://url | Category > Sub | description"   repeatable; category and description optional
//   --thread <id>        default: this session's id
//   --parent <id>        this session is a fork or continuation of that thread: they show as one
//   --fork-of <id>       this thread is its own piece of work but forked from that thread: drawn on the fork side
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

const HOME = process.env.THREAD_BOARD_HOME || path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'thread-board');
const cfg = JSON.parse(fs.readFileSync(path.join(HOME, 'config.json'), 'utf8'));
const token = fs.readFileSync(path.join(HOME, 'token'), 'utf8').trim();
const sharedPath = path.join(HOME, 'threads.json'); // the shared file every session reads and updates
const readJson = (p, d) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return d; } };
const writeJson = (p, v) => { const tmp = `${p}.${process.pid}.tmp`; fs.writeFileSync(tmp, JSON.stringify(v, null, 1)); fs.renameSync(tmp, p); };

const argv = process.argv.slice(2);
const cmd = argv.shift();
const BOOL = new Set(['guess', 'headless', 'json', 'all']);
const MANY = new Set(['link']);
const flags = { link: [] };
const rest = [];
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (!a.startsWith('--')) { rest.push(a); continue; }
  const k = a.slice(2);
  if (BOOL.has(k)) flags[k] = true;
  else if (MANY.has(k)) flags[k].push(argv[++i] || '');
  else flags[k] = argv[++i];
}
const me = flags.thread || process.env.CLAUDE_CODE_HOST_SESSION_ID || process.env.CLAUDE_CODE_SESSION_ID || '';

// "Label | https://url | Category > Sub | description": the url can sit anywhere, the rest keeps its order.
function parseLink(text) {
  const parts = String(text).split('|').map((p) => p.trim());
  const at = parts.findIndex((p) => /^https?:\/\/\S+$/i.test(p));
  if (at < 0) throw new Error(`--link needs an http(s) address: "${text}"`);
  const url = parts[at];
  const others = parts.filter((_, i) => i !== at);
  return { url, label: others[0] || url, category: others[1] || '', desc: others.slice(2).join(' | ') };
}

async function call(method, route, body) {
  const res = await fetch(cfg.url + route, {
    method,
    headers: { 'x-board-token': token, 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${res.status} ${json.error || res.statusText}`);
  return json;
}

const STATUS = { started: 'started', start: 'started', progress: 'in_progress', in_progress: 'in_progress', done: 'done' };

try {
  if (cmd === 'list') {
    const shared = readJson(sharedPath, {});
    const recent = Date.now() - 4 * 864e5;
    const rows = Object.entries(shared)
      .filter(([, t]) => flags.all || (t.status !== 'done' && (!t.updated || new Date(t.updated).getTime() > recent)))
      .map(([id, t]) => ({ id, title: t.title, status: t.status || 'started', goal: t.goal || '', group: t.group || '', cwd: t.cwd || '', updated: t.updated || '' }));
    // The roadmaps (one tab each on the board) and the goals a thread can tie into.
    // Kept beside the shared file so a session offline still sees the last list.
    const mapsPath = path.join(HOME, 'roadmaps.json');
    let roadmaps = readJson(mapsPath, []);
    try { roadmaps = (await call('GET', '/roadmaps')).roadmaps; writeJson(mapsPath, roadmaps); } catch { /* keep the saved list */ }
    console.log(JSON.stringify({ me, on_board: !!shared[me], mine: shared[me] || null, roadmaps, open: rows }));
  } else if (STATUS[cmd]) {
    const shared = readJson(sharedPath, {});
    const title = flags.title || '';
    const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60);
    const thread = me || (slug && `manual-${slug}`);
    if (!thread) throw new Error('no session id in the environment: pass --thread <id> or --title "<title>"');
    const known = shared[thread] || {};
    if (!title && !known.title) throw new Error('first report for this thread: pass --title "<short thread title>"');
    let group = known.group || '';
    // "--parent none": a fork that became its own piece of work stands alone from now on.
    if (flags.parent === 'none') group = thread;
    else if (flags.parent && flags.parent !== thread) group = (shared[flags.parent] && shared[flags.parent].group) || flags.parent;
    const goal = flags.goal || known.goal || (group && shared[group] && shared[group].goal) || '';
    const note = rest.join(' ');
    const summary = flags.summary || '';
    const links = flags.link.map(parseLink);

    const out = await call('POST', '/report', {
      id: `${Date.now()}-${crypto.randomBytes(4).toString('hex')}`,
      thread, title: title || known.title, status: STATUS[cmd], note, summary, links, goal, group, forkOf: flags['fork-of'] || '',
      guess: !!flags.guess, cwd: process.cwd(), source: flags.source || 'session',
      at: flags.at || undefined,
    });

    const fresh = readJson(sharedPath, {});
    const entry = fresh[thread] || {};
    const allLinks = new Map((entry.links || []).map((l) => [l.url, l]));
    for (const l of links) allLinks.set(l.url, { ...(allLinks.get(l.url) || {}), ...l });
    fresh[thread] = {
      ...entry, title: title || known.title, goal, group, status: STATUS[cmd],
      cwd: flags.source === 'sync' ? entry.cwd || '' : process.cwd(), updated: out.event.at,
      achieved: note ? [...(entry.achieved || []), note].slice(-30) : entry.achieved || [],
      summary: summary || entry.summary || '',
      links: [...allLinks.values()],
    };
    writeJson(sharedPath, fresh);

    const result = { ok: true, reported: `${out.event.status}: ${out.event.title}` };
    if (STATUS[cmd] !== 'started' && !fresh[thread].summary) result.hint = 'this thread has no summary yet: add --summary "<where it stands>" to the next report';
    console.log(JSON.stringify(result));
  } else if (cmd === 'task') {
    // Put a task in a roadmap's bag for later. Works from any session, on the board or not.
    const shared = readJson(sharedPath, {});
    const text = rest.join(' ');
    if (!text && !flags.id) throw new Error('usage: task "<what to do>" --roadmap <id> [--why "<why it matters>"]');
    if (!flags.roadmap && !flags.id) throw new Error('pass --roadmap <id> (run "tasks" to see the roadmaps and what is already in each bag)');
    const src = shared[me] || {};
    const out = await call('POST', '/task', {
      id: flags.id, text, roadmap: flags.roadmap, why: flags.why,
      thread: (src.group || (shared[me] ? me : '')) || '', threadTitle: (src.group && shared[src.group] && shared[src.group].title) || src.title || '',
    });
    console.log(JSON.stringify({ ok: true, id: out.id, roadmap: out.task.roadmap, task: out.task.text }));
  } else if (cmd === 'tasks') {
    const out = await call('GET', '/tasks' + (flags.roadmap ? `?roadmap=${encodeURIComponent(flags.roadmap)}` : ''));
    console.log(JSON.stringify(out));
  } else if (cmd === 'task-done' || cmd === 'task-reopen' || cmd === 'task-remove') {
    if (!rest[0]) throw new Error(`usage: ${cmd} <task id>`);
    console.log(JSON.stringify(await call('POST', cmd === 'task-remove' ? '/task/remove' : '/task/done', { id: rest[0], done: cmd !== 'task-reopen' })));
  } else if (cmd === 'task-order') {
    // Priority order, first id = do first. Ids left out keep their order after the ones given.
    if (!flags.roadmap || !rest.length) throw new Error('usage: task-order --roadmap <id> <task id> <task id> ... [--note "<why this order>"] [--by <name>]');
    console.log(JSON.stringify(await call('POST', '/task/order', { roadmap: flags.roadmap, ids: rest, note: flags.note || '', by: flags.by || '' })));
  } else if (cmd === 'today') {
    const out = await call('GET', '/today' + (flags.date ? `?date=${flags.date}` : ''));
    console.log(flags.json ? JSON.stringify(out) : out.text);
  } else if (cmd === 'goals') {
    console.log(JSON.stringify(await call('POST', '/goals', { names: JSON.parse(rest[0] || '{}') })));
  } else {
    console.error('usage: report.mjs list | started|progress|done "<note>" [--title T] [--goal G] [--parent ID] [--summary S] [--link "Label | url | Category > Sub | description"] | tasks | task "<text>" --roadmap ID [--why W] | task-order --roadmap ID <ids> | task-done ID | today | goals <json>');
    process.exit(2);
  }
} catch (err) {
  console.error('thread-board: ' + err.message);
  process.exit(1);
}
