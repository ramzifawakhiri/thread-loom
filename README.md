# Thread Loom

![The Thread Loom board: sessions on the left drawn as threads into the goals of a roadmap, forks on the right](docs/board.png)

A visual board of your open Claude Code sessions. Each session is a **thread**, drawn as a
line into the goal it serves on one of your roadmaps. Open a thread and you see where you
reached in it: a short summary, its links, and what was achieved so far.

Sessions put themselves on the board through a small Claude Code skill. You only look.

- **Roadmaps and goals:** one tab per roadmap; each session picks the roadmap whose
  description covers its work.
- **Where we are:** every thread carries a one-to-three sentence summary, written by the
  session at each milestone.
- **Links and a Repo:** sessions report the things you can open (a plan, a page, a PR); you
  file the ones worth keeping under categories.
- **Rest and idle:** rest a thread to take it off the tracker; a thread with no report for
  24 hours is shown as idle.
- **Task bag:** a bag of things to do later per roadmap. Say "add a task" in any session, or
  type one on the board. Hold and drag to prioritize, tick to finish, or press **Start** to
  open a new Claude session with the task written in.
- **Take me there:** open the board on a tablet and jump to a session on your desktop.
- **Today's report:** what was done today, grouped by goal, ready to copy.

| Open a thread: where you reached, its links, what was done | The task bag of a roadmap |
|---|---|
| ![A thread opened: status, Take me there, the summary, links with Add to repo, and the notes so far](docs/thread.png) | ![The task bag: tasks in priority order with a checkbox, Start and Remove](docs/tasks.png) |

The screenshots show made-up example data.

It runs in **your own** Google Cloud project. Nothing is shared with anyone else.

## What you need

| | |
|---|---|
| Claude Code | The CLI or the desktop app. |
| Node.js 18 or newer | https://nodejs.org |
| A Google Cloud project **with billing switched on** | Cloud Functions requires billing. A board for one person stays within the free tiers in normal use. Create a project at https://console.cloud.google.com/projectcreate |
| Google Cloud CLI | https://cloud.google.com/sdk/docs/install, then `gcloud auth login` |
| Firebase CLI | `npm install -g firebase-tools`, then `firebase login` (same Google account) |

## Install

```bash
git clone https://github.com/ramzifawakhiri/thread-loom.git
cd thread-loom
node setup.mjs
```

The setup takes you through nine steps, one at a time, and stops with a plain message when
something is missing. Run it again and it carries on with your earlier answers.

| Step | What happens |
|---|---|
| 1. Check the tools | Node, `gcloud`, `firebase`, and that both are signed in. |
| 2. A few questions | Project id, region, a name for the board site, your time zone, your first name. |
| 3. Prepare the project | Checks billing, enables the services, adds Firebase, creates the Firestore database if there is none. |
| 4. Make the two keys | A reporter token (for sessions) and a board key (for you), saved in `~/.claude/thread-board/`. |
| 5. Deploy the function | One Cloud Run function that holds the data. |
| 6. Publish the board page | A Firebase Hosting site at `https://<your-site-name>.web.app`. |
| 7. Install the skill | Copies `skill/` to `~/.claude/skills/thread-board/` and writes the config. |
| 8. Optional extras | Add a section to `~/.claude/CLAUDE.md` so every session reports by itself; start the desktop helper at sign-in. |
| 9. Check that it works | Calls the function and the page, then tells you how to open the board. |

When it finishes:

1. Open your board address.
2. Enter the board key (once per device). It is in `~/.claude/thread-board/board-key`.
3. Press **Edit** on the first tab and describe your roadmap in one line. Add more with
   **+ New roadmap**.
4. In any Claude Code session, say: *"put this session on the thread board"*.

## How it works

```
Claude Code session ──report.mjs──▶ function (Cloud Run + Firestore) ◀──every 20 s── board page
                                              ▲
                              desktop helper ─┘ (asks every 4 s: anything to open?)
```

| Piece | Where | What it is |
|---|---|---|
| Function | `function/` | All the data and rules. One HTTP function, Firestore behind it. |
| Board | `hosting/public/` | One HTML page, no build step. Reads `/board` every 20 seconds. |
| Skill | `skill/` | `SKILL.md` tells sessions when and how to report; `report.mjs` does it. |
| Helper | `skill/goto-watch.mjs` | Optional. Opens sessions on your desktop for the board's buttons. |

Two keys guard the function:

| Header | Who holds it | What it can do |
|---|---|---|
| `x-board-token` | sessions, in `~/.claude/thread-board/token` | everything |
| `x-board-key` | the board page, typed once per device | read the board, roadmaps, rest, layout, repo, tasks |

The function's address is public but every route needs one of the two keys, and browsers
may call it only from your board's address. The board page is marked `noindex`.

## The skill, from a session

```bash
node ~/.claude/skills/thread-board/report.mjs list
node ~/.claude/skills/thread-board/report.mjs started "What this thread is for" --title "Short title" --goal <slug>
node ~/.claude/skills/thread-board/report.mjs progress "What was achieved" --summary "Where the thread stands" --link "Plan | https://... | Acme > Sales | the main plan"
node ~/.claude/skills/thread-board/report.mjs done "The result" --summary "Where it ended"
node ~/.claude/skills/thread-board/report.mjs task "Send Dana the updated deck" --roadmap <id> --why "She asked on Monday"
node ~/.claude/skills/thread-board/report.mjs tasks
node ~/.claude/skills/thread-board/report.mjs today
```

You do not type these: Claude does, following `SKILL.md`. With the `CLAUDE.md` section from
step 8, every session adds itself when real work starts and reports at milestones. Without
it, ask: "put this session on the board", "add a task for later", "what did I work on today".

## Take me there and Start

These two buttons act on the computer where the Claude desktop app runs. They need the
helper running there:

```bash
node ~/.claude/skills/thread-board/goto-watch.mjs
```

Step 8 of the setup can start it at every sign-in (Windows and macOS). If the helper is not
running, the board says so. Start then opens the new session on the device you are on;
Take me there shows an "Open on this device" link.

The helper uses the desktop app's own `claude://` links. Those links are not documented by
Anthropic and may change with an app update; if they do, these two buttons stop working and
the rest of the board is unaffected.

## Several goals in one roadmap

A roadmap made on the board has one goal. To give a roadmap several, edit the `GOALS` list
near the top of `function/index.js` (an example is in the comment there) and run
`node setup.mjs` again.

## A second computer

Copy `~/.claude/thread-board/token`, `board-key` and `config.json` to the same place on the
other computer, then copy `skill/` to `~/.claude/skills/thread-board/`. Both computers then
report to the same board. (`threads.json` in that folder is per computer; the board itself
has everything.)

## Update

```bash
git pull
node setup.mjs
```

Your keys, answers and data are kept.

## Remove

```bash
gcloud functions delete thread-board --gen2 --region <region> --project <project>
firebase hosting:sites:delete <site-name> --project <project>
```

Then delete the Firestore collections `threadboard_events`, `threadboard_meta`,
`threadboard_repo` and `threadboard_tasks` in the Firebase console, and the folders
`~/.claude/thread-board` and `~/.claude/skills/thread-board`.

## Known limits

- One person per board. There are no accounts: whoever has the board key sees the board.
- A session in a terminal that exposes no session id needs `--thread <id>` on its reports
  (the skill explains this to Claude).
- Tasks have no due date or owner.
- Status comes only from session reports; it cannot be changed on the board.
- The setup has been run on Windows, on a project that already had billing, Firebase and
  Firestore. The path through a brand-new project (switching on Firebase, creating the
  database), macOS and Linux, and the helper at sign-in were written but not run by the
  author. If a step fails there, the message says what to fix; please open an issue.
- If `~/.claude/thread-board` already holds another Thread Loom install, the setup asks
  before replacing it. Use `--home <folder>` to try a second install beside it.

## License

MIT. See [LICENSE](LICENSE).
