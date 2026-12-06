#!/usr/bin/env node
// Desktop helper for the Thread Loom "Take me there" button.
// The board (on the tablet, say) leaves a request with the function; this script,
// running on the desktop, picks it up and opens that session in the Claude app.
//
//   node goto-watch.mjs          keep watching (leave it running)
//   node goto-watch.mjs --once   ask once and exit (for testing)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const HOME = process.env.THREAD_BOARD_HOME || path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'thread-board');
const cfg = JSON.parse(fs.readFileSync(path.join(HOME, 'config.json'), 'utf8'));
const token = fs.readFileSync(path.join(HOME, 'token'), 'utf8').trim();
const SESSION = /^local_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const once = process.argv.includes('--once');
const log = (m) => console.log(new Date().toISOString().slice(0, 19) + ' ' + m);

function open(session, start) {
  // The app's own links: to a session, or to a new Code session with the text written in (not sent).
  const url = start ? 'claude://code/new?q=' + encodeURIComponent(start) : 'claude://claude.ai/epitaxy/' + session;
  const [cmd, args] = process.platform === 'win32' ? ['rundll32', ['url.dll,FileProtocolHandler', url]]
    : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  spawn(cmd, args, { detached: true, stdio: 'ignore' }).unref();
  log(start ? 'opened a new session for a task' : 'opened ' + session);
}

async function ask() {
  const res = await fetch(cfg.url + '/goto', { headers: { 'x-board-token': token } });
  if (!res.ok) throw new Error('the board answered ' + res.status);
  const { session, start } = await res.json();
  if (start) open('', String(start).slice(0, 2000));
  else if (session && SESSION.test(session)) open(session);
  return start ? 'new session' : session;
}

if (once) {
  console.log(JSON.stringify({ session: await ask().catch((e) => 'error: ' + e.message) }));
} else {
  log('watching for "Take me there"');
  let quiet = 0;
  for (;;) {
    try { await ask(); quiet = 0; } catch (e) { if (quiet++ % 60 === 0) log('cannot reach the board: ' + e.message); }
    await new Promise((r) => setTimeout(r, 4000));
  }
}
