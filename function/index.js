// thread-board: the data behind the Thread Loom board.
// Sessions post "started / in_progress / done" events here with the reporter token.
// The board page reads /board and saves rest + repo changes with the board key.
const functions = require('@google-cloud/functions-framework');
const { Firestore } = require('@google-cloud/firestore');
const crypto = require('crypto');

const db = new Firestore();
const PREFIX = /^[a-z0-9_]{1,40}$/.test(process.env.BOARD_PREFIX || '') ? process.env.BOARD_PREFIX : 'threadboard_'; // Firestore collection prefix
const EVENTS = PREFIX + 'events';
const META = PREFIX + 'meta';
const REPO = PREFIX + 'repo';
const TASKS = PREFIX + 'tasks'; // the task bag: things to do later, one bag per roadmap
const TASK_RE = /^[a-z0-9]{6,20}$/;
const DONE_KEPT_DAYS = 14;
const TOKEN = process.env.BOARD_TOKEN || ''; // reporter (sessions): every route
const KEY = process.env.BOARD_KEY || ''; // board page: /board, /rest, /repo, /today
const TZ = process.env.BOARD_TZ || 'UTC'; // days are counted in this time zone
// The addresses the board page is served from, comma separated: the only ones allowed by CORS.
const ORIGINS = new Set(String(process.env.BOARD_ORIGINS || '').split(',').map((o) => o.trim().replace(/\/+$/, '')).filter(Boolean));
const OWNER = (process.env.BOARD_OWNER || '').trim().slice(0, 60); // whose threads these are, for the day summary
const STATUSES = ['started', 'in_progress', 'done'];
const ID_RE = /^[A-Za-z0-9_.:@+~-]{1,150}$/;
const WINDOW_DAYS = 60;
const SESSION_RE = /^local_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// A roadmap is one tab on the board. The ones here are the starting set; the live list
// is kept in <prefix>meta/roadmaps and is changed from the board ("+ New roadmap", "Edit").
const ROADMAPS = [
  { id: 'main', name: 'Main roadmap', description: 'Rename me on the board: what this roadmap is for, in one line. Sessions read this to decide where their work belongs.', color: 1 },
  { id: 'off-roadmap', name: 'Off roadmap', description: 'Everything outside the roadmaps.', color: 5 },
];
// Goals inside a roadmap, for a roadmap that has more than one. A roadmap with none here is
// drawn as one goal that carries the roadmap's own id, name and description. Example:
//   { id: 'launch', roadmap: 'main', name: 'Launch v2', why: 'Staging, production, move every account.', color: 1, order: 1 },
//   { id: 'first-client', roadmap: 'main', name: 'First client', why: 'New story, meetings, sign one.', color: 2, order: 2 },
const GOALS = [];
const slugOf = (v) => clip(String(v || ''), 60).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

function same(got, want) {
  got = String(got || '');
  if (!want || got.length !== want.length) return false;
  return crypto.timingSafeEqual(Buffer.from(got), Buffer.from(want));
}

function dayOf(date) {
  // YYYY-MM-DD in the board's time zone
  return new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
}

const clip = (v, n) => (typeof v === 'string' ? v.trim().slice(0, n) : '');
const httpUrl = (v) => { const u = clip(v, 600); return /^https?:\/\/[^\s<>"']+$/i.test(u) ? u : ''; };
// "Acme -> Sales", "Acme → Sales", "acme>sales" all become "Acme > Sales"
const category = (v) => clip(String(v || '').replace(/->|→|\//g, '>'), 120).split('>').map((p) => p.trim()).filter(Boolean).slice(0, 4).join(' > ');
const repoId = (url) => crypto.createHash('sha1').update(url).digest('hex').slice(0, 24);

function cleanLinks(list) {
  const out = [];
  for (const l of Array.isArray(list) ? list.slice(0, 12) : []) {
    const url = httpUrl(l && l.url);
    if (!url) continue;
    out.push({ url, label: clip(l.label, 140) || url, category: category(l.category), desc: clip(l.desc, 400) });
  }
  return out;
}

async function roadmaps() {
  const snap = await db.collection(META).doc('roadmaps').get();
  const list = snap.exists && Array.isArray(snap.data().list) && snap.data().list.length ? snap.data().list : ROADMAPS;
  return list.map((r, i) => ({ id: r.id, name: r.name, description: r.description || '', color: Number(r.color) || (i % 5) + 1, order: i + 1 }));
}

async function goals(maps) {
  maps = maps || (await roadmaps());
  const snap = await db.collection(META).doc('goals').get();
  const names = snap.exists ? snap.data().names || {} : {};
  const list = [];
  for (const r of maps) {
    const own = GOALS.filter((g) => g.roadmap === r.id);
    if (own.length) for (const g of own) list.push({ ...g, name: names[g.id] || g.name, order: r.order * 100 + g.order });
    else list.push({ id: r.id, roadmap: r.id, name: r.name, why: r.description, color: r.color, order: r.order * 100 });
  }
  return list;
}

async function loadEvents() {
  const since = new Date(Date.now() - WINDOW_DAYS * 864e5).toISOString();
  const snap = await db.collection(EVENTS).where('at', '>=', since).get();
  // In the order they were reported (ids start with the time of the report). A sync can
  // carry an older `at`, and the newest report must still win on title, goal and status.
  return snap.docs.map((d) => ({ _id: d.id, ...d.data() })).sort((a, b) => (a._id < b._id ? -1 : a._id > b._id ? 1 : 0));
}

// Fold events (in report order) into one record per thread.
// A thread and its forks share one `group` (the root thread's id) and count as one.
function fold(events) {
  const groupOf = new Map();
  const cameFrom = new Map(); // a session once reported as part of another thread
  for (const e of events) if (e.group) { groupOf.set(e.thread, e.group); if (e.group !== e.thread && !cameFrom.has(e.thread)) cameFrom.set(e.thread, e.group); }
  const threads = new Map();
  for (const e of events) {
    const key = groupOf.get(e.thread) || e.thread;
    let t = threads.get(key);
    if (!t) threads.set(key, (t = { thread: key, title: '', rootTitle: '', goal: '', summary: '', summaryAt: '', notes: [], links: new Map(), members: new Map(), first: e.at }));
    if (e.title) { t.title = t.title || e.title; if (e.thread === key) t.rootTitle = e.title; }
    if (e.goal && (e.thread === key || !t.goal)) t.goal = e.goal;
    t.members.set(e.thread, e.status);
    if (!t.updated || e.at > t.updated) { t.updated = e.at; t.day = e.day; t.session = e.thread; }
    if (e.thread === key && e.forkOf) t.forkOf = e.forkOf === 'none' ? '' : e.forkOf;
    if (e.note) t.notes.push({ at: e.at, day: e.day, status: e.status, note: e.note });
    // The summary of the most recently active session; report order breaks a tie.
    if (e.summary && (!t.summaryAt || e.at >= t.summaryAt)) { t.summary = e.summary; t.summaryAt = e.at; }
    for (const l of e.links || []) t.links.set(l.url, { ...(t.links.get(l.url) || {}), ...l });
  }
  for (const t of threads.values()) {
    const s = [...t.members.values()];
    t.status = s.includes('in_progress') ? 'in_progress' : s.includes('started') ? 'started' : 'done';
    t.title = t.rootTitle || t.title;
    // Split out of another thread, or reported as a fork: it is drawn on the fork side.
    if (t.forkOf === undefined) t.forkOf = cameFrom.get(t.thread) || '';
    t.notes.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  }
  return [...threads.values()];
}

const LABEL = { started: 'started', in_progress: 'in progress', done: 'done' };

function today(date, events, goalList) {
  const all = fold(events.filter((e) => e.day <= date));
  const touched = all.filter((t) => t.day === date);
  const stillOpen = all.filter((t) => t.day !== date && t.status !== 'done');
  const names = Object.fromEntries(goalList.map((g) => [g.id, g.name]));
  const counts = { started: 0, in_progress: 0, done: 0 };
  for (const t of touched) counts[t.status]++;

  const groups = new Map();
  for (const t of touched) {
    const g = t.goal || 'unlinked';
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g).push(t);
  }
  const order = [...goalList.map((g) => g.id), 'unlinked'];
  const out = [...groups.entries()]
    .sort((a, b) => order.indexOf(a[0]) - order.indexOf(b[0]))
    .map(([goal, threads]) => ({
      goal,
      name: names[goal] || (goal === 'unlinked' ? 'Not linked to a goal' : goal),
      threads: threads.map((t) => ({
        thread: t.thread,
        title: t.title || t.thread,
        status: t.status,
        notes: t.notes.filter((n) => n.day === date).map((n) => n.note),
      })),
    }));

  const lines = [`${OWNER ? OWNER + "'s threads" : 'Threads'}, ${date}`, `Done ${counts.done} · In progress ${counts.in_progress} · Started ${counts.started}`];
  for (const g of out) {
    lines.push('', g.name);
    for (const t of g.threads) {
      const last = t.notes[t.notes.length - 1];
      lines.push(`  [${LABEL[t.status]}] ${t.title}${last ? ': ' + last : ''}`);
    }
  }
  if (!touched.length) lines.push('', 'Nothing reported for this day.');
  if (stillOpen.length) lines.push('', `Open, not touched this day: ${stillOpen.length}`);
  return { date, tz: TZ, counts, goals: out, still_open: stillOpen.length, text: lines.join('\n') };
}

async function repoList() {
  const snap = await db.collection(REPO).get();
  return snap.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => (a.category || '').localeCompare(b.category || '') || (a.at < b.at ? 1 : -1));
}

// The task bag. Open tasks come back in priority order per roadmap: the saved order first,
// then anything added since (oldest first), so a task added while someone is dragging is kept.
async function taskList() {
  const [snap, ordSnap] = await Promise.all([db.collection(TASKS).get(), db.collection(META).doc('taskorder').get()]);
  const ord = ordSnap.exists ? ordSnap.data() : {};
  const order = ord.order || {};
  const cut = new Date(Date.now() - DONE_KEPT_DAYS * 864e5).toISOString();
  const all = snap.docs.map((d) => ({ id: d.id, ...d.data() })).filter((t) => !t.status || t.status === 'open' || (t.doneAt || t.startedAt || '') > cut);
  const place = (t) => { const i = (order[t.roadmap] || []).indexOf(t.id); return i < 0 ? 1e6 : i; };
  const off = (t) => (t.status === 'done' || t.status === 'started' ? 1 : 0), when = (t) => t.doneAt || t.startedAt || '';
  all.sort((a, b) => off(a) - off(b) || (off(a) ? (when(a) < when(b) ? 1 : -1) : place(a) - place(b) || (a.at < b.at ? -1 : 1)));
  return { tasks: all, orderedBy: ord.by || {} };
}

// The thread a session is drawn in today (itself, or the thread it is folded into).
function groupOfTitle(id, folded) {
  const t = folded.find((x) => x.thread === id || x.members.has(id));
  return t ? t.thread : id;
}

// Everything the board page draws, in one read.
async function board() {
  const maps = await roadmaps();
  const [events, goalList, restSnap, repo, laySnap, bag] = await Promise.all([loadEvents(), goals(maps), db.collection(META).doc('rested').get(), repoList(), db.collection(META).doc('layout').get(), taskList()]);
  const layout = laySnap.exists ? laySnap.data() : {};
  const folded = fold(events);
  const titleOf = new Map(folded.map((t) => [t.thread, t.title || t.thread]));
  for (const e of events) if (e.title && !titleOf.has(e.thread)) titleOf.set(e.thread, e.title);
  const rested = restSnap.exists ? restSnap.data().threads || {} : {};
  const date = dayOf(new Date());
  const saved = new Set(repo.map((r) => r.url));
  const threads = folded.map((t) => {
    const restedAt = rested[t.thread] || '';
    return {
      id: t.thread,
      title: t.title || t.thread,
      goal: t.goal,
      status: t.status,
      updated: t.updated,
      today: t.day === date,
      sessions: t.members.size,
      session: t.session || t.thread, // the session that reported last: where "Take me there" goes
      forkOf: t.forkOf || '',
      forkOfTitle: t.forkOf ? titleOf.get(groupOfTitle(t.forkOf, folded)) || titleOf.get(t.forkOf) || '' : '',
      side: (layout.sides || {})[t.thread] || '',
      summary: t.summary,
      summaryAt: t.summaryAt,
      links: [...t.links.values()].map((l) => ({ ...l, inRepo: saved.has(l.url) })),
      lines: t.notes.slice(-60).map((n) => ({ at: n.at, note: n.note })),
      // Resting lasts until the thread reports again.
      rested: !!restedAt && t.updated <= restedAt,
      restedAt,
    };
  });
  return { date, tz: TZ, roadmaps: maps, goals: goalList, layout: { goalOrder: layout.goalOrder || {}, sides: layout.sides || {} }, threads, repo, tasks: bag.tasks, taskOrderedBy: bag.orderedBy, report: today(date, events, goalList).text };
}

functions.http('board', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const origin = String(req.get('origin') || '');
  if (ORIGINS.has(origin)) {
    res.set('Access-Control-Allow-Origin', origin);
    res.set('Vary', 'Origin');
    res.set('Access-Control-Allow-Headers', 'x-board-key, content-type');
    res.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.set('Access-Control-Max-Age', '3600');
  }
  if (req.method === 'OPTIONS') return res.status(204).send('');

  const reporter = same(req.get('x-board-token'), TOKEN);
  const viewer = reporter || same(req.get('x-board-key'), KEY);
  if (!viewer) return res.status(401).json({ error: 'missing or wrong key' });
  const path = (req.path || '/').replace(/\/+$/, '') || '/';
  const b = req.body || {};
  try {
    /* ----- the board page ----- */
    if (req.method === 'GET' && path === '/board') return res.json(await board());
    if (req.method === 'GET' && path === '/today') {
      const date = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.date || '')) ? String(req.query.date) : dayOf(new Date());
      return res.json(today(date, await loadEvents(), await goals()));
    }
    if (req.method === 'GET' && path === '/roadmaps') {
      const maps = await roadmaps(); const gl = await goals(maps);
      return res.json({ roadmaps: maps.map((r) => ({ id: r.id, name: r.name, description: r.description, goals: gl.filter((g) => g.roadmap === r.id).map((g) => ({ slug: g.id, name: g.name, why: g.why })) })) });
    }
    if (req.method === 'POST' && path === '/roadmap') {
      // New tab, or a new name / description for one that exists.
      const name = clip(b.name, 60);
      const maps = (await roadmaps()).map((r) => ({ id: r.id, name: r.name, description: r.description, color: r.color }));
      // A name with no Latin letters (Arabic, say) still needs an id.
      const id = ID_RE.test(String(b.id || '')) ? String(b.id) : slugOf(name) || (name ? 'roadmap-' + crypto.randomBytes(3).toString('hex') : '');
      const at = maps.findIndex((r) => r.id === id);
      if (at >= 0) { if (name) maps[at].name = name; if (typeof b.description === 'string') maps[at].description = clip(b.description, 500); }
      else {
        if (!name || !id) return res.status(400).json({ error: 'a roadmap needs a name' });
        if (GOALS.some((g) => g.id === id)) return res.status(400).json({ error: 'that name is already a goal: pick another' });
        if (maps.length >= 12) return res.status(400).json({ error: 'twelve roadmaps is the limit' });
        const used = new Set(maps.map((r) => r.color));
        maps.push({ id, name, description: clip(b.description, 500), color: [2, 4, 1, 3, 5].find((c) => !used.has(c)) || (maps.length % 5) + 1 });
      }
      await db.collection(META).doc('roadmaps').set({ list: maps, at: new Date().toISOString() });
      return res.json({ ok: true, id, roadmaps: maps });
    }
    if (req.method === 'POST' && path === '/roadmap/remove') {
      const maps = (await roadmaps()).map((r) => ({ id: r.id, name: r.name, description: r.description, color: r.color }));
      const left = maps.filter((r) => r.id !== String(b.id || ''));
      if (left.length === maps.length) return res.status(400).json({ error: 'no such roadmap' });
      if (!left.length) return res.status(400).json({ error: 'the last roadmap stays' });
      await db.collection(META).doc('roadmaps').set({ list: left, at: new Date().toISOString() });
      return res.json({ ok: true, roadmaps: left });
    }
    if (req.method === 'POST' && path === '/layout') {
      // Where things were dragged on the board: the order of goals in a roadmap, the side a thread sits on.
      const ref = db.collection(META).doc('layout');
      const snap = await ref.get();
      const lay = snap.exists ? snap.data() : {};
      lay.goalOrder = lay.goalOrder || {}; lay.sides = lay.sides || {};
      if (ID_RE.test(String(b.roadmap || '')) && Array.isArray(b.goals)) lay.goalOrder[b.roadmap] = b.goals.filter((g) => ID_RE.test(String(g))).slice(0, 40);
      if (ID_RE.test(String(b.thread || ''))) { if (b.side === 'left' || b.side === 'right') lay.sides[b.thread] = b.side; else delete lay.sides[b.thread]; }
      await ref.set(lay);
      return res.json({ ok: true });
    }
    if (req.method === 'POST' && path === '/goto') {
      // "Take me there": ask the desktop helper to open this session in the Claude app.
      const session = String(b.session || '');
      if (!SESSION_RE.test(session)) return res.status(400).json({ error: 'not a desktop session' });
      const seen = await db.collection(META).doc('goto-helper').get();
      const last = seen.exists ? seen.data().at : '';
      await db.collection(META).doc('goto').set({ session, at: new Date().toISOString() });
      return res.json({ ok: true, helper: !!last && Date.now() - new Date(last).getTime() < 60000 });
    }
    if (req.method === 'POST' && path === '/rest') {
      const thread = clip(b.thread, 150);
      if (!ID_RE.test(thread)) return res.status(400).json({ error: 'thread id needed' });
      const ref = db.collection(META).doc('rested');
      const snap = await ref.get();
      const threads = snap.exists ? snap.data().threads || {} : {};
      if (b.rested === false) delete threads[thread]; else threads[thread] = new Date().toISOString();
      await ref.set({ threads });
      return res.json({ ok: true, thread, rested: b.rested !== false });
    }
    if (req.method === 'POST' && path === '/repo') {
      const url = httpUrl(b.url);
      if (!url) return res.status(400).json({ error: 'url must start with http:// or https://' });
      let cat = category(b.category) || 'Unsorted';
      // Same category typed in another case joins the one already there.
      // Level by level, so "acme > Sales" lands under an existing "Acme".
      const existing = (await repoList()).map((r) => String(r.category || '').split(' > '));
      const parts = cat.split(' > ');
      for (let i = 0; i < parts.length; i++) {
        const head = parts.slice(0, i + 1).join(' > ').toLowerCase();
        const hit = existing.find((e) => e.length > i && e.slice(0, i + 1).join(' > ').toLowerCase() === head);
        if (hit) parts[i] = hit[i];
      }
      cat = parts.join(' > ');
      const item = {
        url, label: clip(b.label, 140) || url, desc: clip(b.desc, 400), category: cat,
        thread: ID_RE.test(String(b.thread || '')) ? String(b.thread) : '', threadTitle: clip(b.threadTitle, 160),
        at: new Date().toISOString(),
      };
      const id = repoId(url);
      await db.collection(REPO).doc(id).set(item);
      return res.json({ ok: true, id, item });
    }
    if (req.method === 'POST' && path === '/repo/remove') {
      const id = clip(b.id, 40);
      if (!/^[a-f0-9]{24}$/.test(id)) return res.status(400).json({ error: 'id needed' });
      await db.collection(REPO).doc(id).delete();
      return res.json({ ok: true, id });
    }

    /* ----- the task bag: the board page and sessions both ----- */
    if (req.method === 'GET' && path === '/tasks') {
      const maps = await roadmaps(); const bag = await taskList();
      const want = String(req.query.roadmap || '');
      return res.json({
        roadmaps: maps.filter((r) => !want || r.id === want).map((r) => ({
          id: r.id, name: r.name, description: r.description, orderedBy: bag.orderedBy[r.id] || null,
          tasks: bag.tasks.filter((t) => t.roadmap === r.id && (t.status || 'open') === 'open').map((t, i) => ({ priority: i + 1, id: t.id, text: t.text, why: t.why || '', from: t.threadTitle || '', added: t.at })),
        })),
      });
    }
    if (req.method === 'POST' && path === '/task') {
      // A new task, or new wording / another roadmap for one that exists.
      const maps = await roadmaps();
      const edit = TASK_RE.test(String(b.id || '')) ? String(b.id) : '';
      const ref = db.collection(TASKS).doc(edit || `${Date.now().toString(36)}${crypto.randomBytes(2).toString('hex')}`);
      const old = edit ? await ref.get() : null;
      if (edit && !old.exists) return res.status(400).json({ error: 'no such task' });
      const was = old ? old.data() : {};
      const text = clip(b.text, 300) || was.text || '';
      if (!text) return res.status(400).json({ error: 'a task needs text' });
      const roadmap = String(b.roadmap || was.roadmap || '');
      if (!maps.some((r) => r.id === roadmap)) return res.status(400).json({ error: 'roadmap must be one of: ' + maps.map((r) => r.id).join(', ') });
      const task = {
        text, roadmap, why: typeof b.why === 'string' ? clip(b.why, 400) : was.why || '',
        thread: was.thread || (ID_RE.test(String(b.thread || '')) ? String(b.thread) : ''), threadTitle: was.threadTitle || clip(b.threadTitle, 160),
        status: was.status || 'open', at: was.at || new Date().toISOString(), doneAt: was.doneAt || '', startedAt: was.startedAt || '',
        addedBy: was.addedBy || (reporter ? 'session' : 'board'),
      };
      await ref.set(task);
      return res.json({ ok: true, id: ref.id, task });
    }
    if (req.method === 'POST' && path === '/task/order') {
      // Priority order of one roadmap's bag. It is dragged on the board; a session or an
      // agent (auto-prioritize) posts it with the reporter token and says why.
      const roadmap = String(b.roadmap || '');
      if (!ID_RE.test(roadmap) || !Array.isArray(b.ids)) return res.status(400).json({ error: 'roadmap and ids needed' });
      const bag = await taskList();
      const mine = bag.tasks.filter((t) => t.roadmap === roadmap && (t.status || 'open') === 'open').map((t) => t.id);
      // Ids that are not open tasks of this roadmap (ticked off meanwhile, say) are skipped and named.
      const all = [...new Set(b.ids.map(String))];
      const given = all.filter((id) => mine.includes(id));
      const ignored = all.filter((id) => !mine.includes(id)).slice(0, 50);
      if (all.length && !given.length) return res.status(400).json({ error: 'none of these are open tasks of this roadmap' });
      const ids = [...given, ...mine.filter((id) => !given.includes(id))]; // anything left out keeps its place after the rest
      const ref = db.collection(META).doc('taskorder');
      const snap = await ref.get();
      const ord = snap.exists ? snap.data() : {};
      ord.order = ord.order || {}; ord.by = ord.by || {};
      ord.order[roadmap] = ids;
      ord.by[roadmap] = { who: reporter ? 'auto' : 'board', name: reporter ? clip(b.by, 40) : '', note: reporter ? clip(b.note, 300) : '', at: new Date().toISOString() };
      await ref.set(ord);
      return res.json({ ok: true, roadmap, ids, ignored });
    }
    if (req.method === 'POST' && (path === '/task/done' || path === '/task/remove')) {
      const id = String(b.id || '');
      if (!TASK_RE.test(id)) return res.status(400).json({ error: 'task id needed' });
      const ref = db.collection(TASKS).doc(id);
      const snap = await ref.get();
      if (!snap.exists) return res.status(400).json({ error: 'no such task' });
      if (path === '/task/remove') { await ref.delete(); return res.json({ ok: true, id, removed: true }); }
      const done = b.done !== false;
      await ref.update({ status: done ? 'done' : 'open', doneAt: done ? new Date().toISOString() : '', startedAt: '' });
      return res.json({ ok: true, id, done, text: snap.data().text });
    }

    if (req.method === 'POST' && path === '/task/start') {
      // "Start": the task leaves the list and the desktop helper opens a new Claude session with it written in.
      const id = String(b.id || '');
      if (!TASK_RE.test(id)) return res.status(400).json({ error: 'task id needed' });
      const ref = db.collection(TASKS).doc(id);
      const snap = await ref.get();
      if (!snap.exists) return res.status(400).json({ error: 'no such task' });
      const k = snap.data();
      const prompt = k.text + (k.why ? '\n\n' + k.why : '');
      const seen = await db.collection(META).doc('goto-helper').get();
      const last = seen.exists ? seen.data().at : '';
      const now = new Date().toISOString();
      await Promise.all([ref.update({ status: 'started', startedAt: now, doneAt: '' }), db.collection(META).doc('goto').set({ start: prompt, at: now })]);
      return res.json({ ok: true, id, prompt, helper: !!last && Date.now() - new Date(last).getTime() < 60000 });
    }

    /* ----- sessions only ----- */
    if (!reporter) return res.status(403).json({ error: 'this key can only read the board, rest threads and keep the repo' });
    if (req.method === 'GET' && path === '/goto') {
      // The desktop helper asks every few seconds. A request is handed out once, and only while fresh.
      await db.collection(META).doc('goto-helper').set({ at: new Date().toISOString() });
      const ref = db.collection(META).doc('goto');
      const snap = await ref.get();
      if (!snap.exists) return res.json({ session: '', start: '' });
      await ref.delete();
      const g = snap.data(), fresh = Date.now() - new Date(g.at).getTime() < 90000;
      return res.json({ session: fresh && SESSION_RE.test(String(g.session || '')) ? g.session : '', start: fresh ? clip(g.start, 2000) : '' });
    }
    if (req.method === 'POST' && path === '/report') {
      const thread = clip(b.thread, 150);
      if (!ID_RE.test(thread)) return res.status(400).json({ error: 'thread must be 1-150 chars of letters, digits and _ - . ~ : @ +' });
      if (!STATUSES.includes(b.status)) return res.status(400).json({ error: 'status must be started, in_progress or done' });
      // A sync may carry the session's real last-activity time; everything else is stamped now.
      const given = b.source === 'sync' && b.at ? new Date(b.at) : null;
      const now = given && !isNaN(given) && given <= new Date() ? given : new Date();
      const id = ID_RE.test(String(b.id || '')) ? String(b.id) : `${now.getTime()}-${crypto.randomBytes(4).toString('hex')}`;
      const event = {
        thread,
        title: clip(b.title, 160),
        status: b.status,
        note: clip(b.note, 600),
        summary: clip(b.summary, 1200),
        links: cleanLinks(b.links),
        goal: clip(b.goal, 60),
        forkOf: b.forkOf === 'none' || ID_RE.test(String(b.forkOf || '')) ? String(b.forkOf) : '',
        group: ID_RE.test(String(b.group || '')) ? String(b.group) : '',
        guess: b.guess === true,
        cwd: clip(b.cwd, 200),
        source: clip(b.source, 40) || 'session',
        at: now.toISOString(),
        day: dayOf(now),
      };
      await db.collection(EVENTS).doc(id).set(event);
      return res.json({ ok: true, id, event });
    }
    if (req.method === 'POST' && path === '/goals') {
      const names = {};
      for (const [k, v] of Object.entries(b.names || {})) if (ID_RE.test(k)) names[k] = clip(v, 120);
      await db.collection(META).doc('goals').set({ names, at: new Date().toISOString() });
      return res.json({ ok: true, names });
    }
    return res.status(404).json({ error: 'routes: GET /board, POST /layout, POST /goto, GET /goto, GET /roadmaps, GET /today, POST /roadmap, POST /roadmap/remove, POST /rest, POST /repo, POST /repo/remove, GET /tasks, POST /task, POST /task/order, POST /task/done, POST /task/start, POST /task/remove, POST /report, POST /goals' });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: 'internal error' });
  }
});
