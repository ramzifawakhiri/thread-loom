---
name: thread-board
description: |
  Put this Claude session (a "thread") on the user's Thread Loom board and keep it current:
  read the shared thread file, add this thread if it is missing, record what was achieved,
  where the thread stands and its links, mark it done. Forks of a thread show as one. Use at
  the start of real work in any session, at each real milestone, and when the work is
  finished; also when asked to "put this session on the board", "report this thread",
  "update the board", "mark this thread done", "what did I work on today", "daily summary",
  or `/thread-board`. Also keeps the **task bag**: use it when the user says "add a task",
  "add this for later", "put it in the bag", "remind me to do X later", "what's in the task
  bag", "prioritize the tasks" / "auto prioritize", or when follow-up work turns up that
  will not be done in this session and is worth offering to save for later.
---

# Thread board

The user keeps a visual board, **Thread Loom** (its address is `board_url` in
`~/.claude/thread-board/config.json`): every piece of work they have open in a Claude
session is a thread. The board has one tab per **roadmap**; each thread is drawn as a line
into the goal it serves on its roadmap. The point of the board is memory: the user opens a
thread and sees where they reached in it.
When they open a thread they see three things, all of which come from your reports:

1. **Where we are**: the newest `--summary`.
2. **Links**: every `--link` reported, each with an "Add to repo" button that files it in
   their link Repo under a category (for example Acme → Sales).
3. **So far**: the one-line notes, oldest first.

Everything goes through one script:

```
node ~/.claude/skills/thread-board/report.mjs <command>
```

It keeps the **shared file** `~/.claude/thread-board/threads.json` (every session reads and
updates it) and posts each report to the user's own reporting function, which the board reads.

## 1. Read the shared file

```
node ~/.claude/skills/thread-board/report.mjs list
```

It prints `me` (this session's id), `on_board`, `mine` (this session's entry, if any),
`roadmaps` (each with its description and its goals: `slug`, `name`, `why`) and `open`
(the other open threads: id, title, status, goal, group, cwd).

- `on_board: true`: this thread is already there. From now on every report from this
  session updates that same thread. Go to step 3 when there is something to add.
- `on_board: false`: decide whether this session belongs on the board at all:

| This session is | Do |
|---|---|
| A quick question, a lookup, a one-off fix, or a fork opened only to ask something | **Nothing.** It stays off the board. |
| A fork or continuation that carries on the **same** piece of work as a thread in `open` | Add it with `--parent <that thread's id>`: the two show as one thread. |
| A fork that has turned into its **own** piece of work, or a new piece of work | Add it as its own thread (step 2), no `--parent`. If it forked from a thread in `open`, add `--fork-of <that thread's id>`: the board draws it on the fork side (right) and shows where it came from. |

  A session that started as a question and later becomes real work is added at that moment,
  not before. When unsure whether it is worth keeping, wait until something is achieved.

- `me` is empty when the session has no id in its environment (some terminals). Then pass
  `--thread <an id you choose and keep>` on every report, or the first report's `--title`
  becomes the id (`manual-<title>`) and later reports need the same `--title`.

## 2. Add this thread

```
node ~/.claude/skills/thread-board/report.mjs started "<what this thread is for>" --title "<short title>" --goal <slug> [--parent <id>]
```

- Note: one line on what the thread is for, so the card is not empty while the first
  stretch of work is under way.
- Title: 2 to 5 words, the name the user would recognise. A fork needs no goal; it takes its parent's.
- Goal: read `roadmaps` from step 1. Find the roadmap whose **description** covers this
  work, then pass the `slug` of the goal inside it that the work serves. A roadmap with one
  goal has a slug equal to its own id. The list is live: the user adds roadmaps from the
  board, so never work from a remembered list.
- Nothing fits: use `off-roadmap` if it exists, else the closest roadmap. Never force a
  goal on work that does not serve it.

## 3. Update when something was achieved

```
node ~/.claude/skills/thread-board/report.mjs progress "<what was achieved>" --summary "<where the thread stands now>" --link "Label | https://url | Category > Sub | description"
node ~/.claude/skills/thread-board/report.mjs done "<the result>" --summary "<where it ended>"
```

- **Note** (the quoted first argument): one line, a result the user can read cold: "Deck
  slide 7 rewritten and published", not "worked on the deck".
- **`--summary`: pass it on every `progress` and `done`.** One to three sentences on where
  the whole thread stands now, not just this step: what exists, what was decided, what is
  next. Example: "We have a marketing plan and added the launch calendar to it. Next: pick
  the first three channels." Each new summary replaces the last one on the board.
- **`--link`: one per thing the user can open** that this thread made or depends on: the
  main plan, a published page, a doc, a deck, a board, a PR. Repeat the flag for several.
  Report a link once; later reports need it again only to change its label, category or
  description.
  - Format: `Label | https://url | Category > Sub | description`. Category and description
    are optional but fill them: they prefill the "Add to repo" form.
  - Category is a path, top level first: `Acme > Sales`, `Acme > Investors`. Reuse a
    category already in use before inventing one.
  - Only `http(s)` addresses that open for the user. No local file paths, no links that
    carry a key or token in the address.
- No secrets, tokens or client-confidential detail in notes, summaries or links.
- Report at real milestones: a deliverable finished, a decision made, a test passed. Not per
  tool call, and not more than a few times an hour.
- `done` when the thread's purpose is met and checked. A done thread leaves the board the
  next day. If work resumes later, `progress` puts it back.

## 4. The task bag (things to do later)

Each roadmap has a bag of tasks: things to do later that nobody is working on now. On the
board the user opens a roadmap, presses **Tasks**, and sees that roadmap's bag in priority
order (top is first); they hold a task for 2 seconds and drag it to change the order.
Any session can use the bag, whether or not it is on the board as a thread.
On each task there is a checkbox (tick: struck through and moved to the Done view of the
same sheet) and **Start**: the task leaves the list (status `started`) and the desktop
helper `goto-watch.mjs` opens a new Claude Code session with the task text written in. A
session opened that way starts from that text; when its work is real, it adds itself as a
thread as usual, and marks the task done with `task-done <id>` when finished.

```
node ~/.claude/skills/thread-board/report.mjs tasks [--roadmap <id>]
node ~/.claude/skills/thread-board/report.mjs task "<what to do>" --roadmap <id> [--why "<why it matters>"]
node ~/.claude/skills/thread-board/report.mjs task-order --roadmap <id> <task id> <task id> ... --note "<why this order>" [--by <name>]
node ~/.claude/skills/thread-board/report.mjs task-done <task id>      (also task-reopen, task-remove)
node ~/.claude/skills/thread-board/report.mjs task --id <task id> ["<new text>"] [--roadmap <id>] [--why "..."]
```

**Adding.** Two ways a task gets in:

| Situation | Do |
|---|---|
| The user tells you to add it ("add a task", "put that in the bag", "for later") | Add it at once, then say in one line what was added and to which roadmap. |
| You notice work worth doing later that is outside what was asked for now (a follow-up, a loose end set aside, something the user said "later" about) | Offer it in one line: "Add to the <roadmap> bag for later: <task>?" Add only on a yes. At most one or two offers in a session; never offer what you are about to do anyway. |

- Run `tasks` first. It prints every roadmap with its description and its open tasks. Pick
  the roadmap whose **description** covers the task, from the context of the conversation.
  If the same task is already in the bag, do not add it again.
- Task text: one line the user can act on cold, starting with a verb, with the name of the
  person, client or thing in it: "Send Dana the updated deck", not "follow up".
- `--why`: one short line on why it matters or what it waits on, when that is not obvious.
- No secrets, tokens or client-confidential detail.
- When a task from the bag gets done in a session, mark it: `task-done <id>`.

**Prioritizing ("auto prioritize").** When the user asks to prioritize a bag, or an agent
does it on a routine: run `tasks --roadmap <id>`, read the roadmap's description and its
goals (`list` prints them), order the tasks by what moves the roadmap's goals soonest (what
unblocks other work, what has a date, what someone is waiting for), then post the whole
order with `task-order`, first id = do first. Always pass `--note` with the reasoning in one
line; the board shows it above the list ("Prioritized automatically: ..."). Pass
`--by <name>` when an agent does it. Ids left out keep their order after the ones given.
The user's own drag on the board replaces the order, and the next automatic pass replaces
theirs: whoever ordered last wins, and the board says who.

## Rules

- This is bookkeeping. Do it quietly, never let it delay or interrupt the work the user
  asked for, and do not mention it unless they ask. If the script fails, carry on and say so
  in one line at the end.
- Skip it for a session that only answers a quick question.
- Never print the token (`~/.claude/thread-board/token`) or the board key
  (`~/.claude/thread-board/board-key`), and never put either in a page, a link or a report.
  If the user asks for the board key, tell them the file it is in.

## Rest and the Repo (the user's side)

- **Rest:** on the board the user can rest a thread; it goes off the tracker and sits under
  "Resting". It comes back when they bring it back, or when its session reports again. So do
  not report on a thread just to keep it alive: report only real work.
- **Repo:** links filed with "Add to repo", grouped by category. Sessions do not add to the
  Repo themselves; they supply good links and the user chooses what to keep.

## Day summary

- `report.mjs today` prints the day's summary (`--date YYYY-MM-DD` for another day, `--json`
  for the structured form). Days are counted in the board's time zone. Forks count as one
  thread.
- The board's "Today's report" button shows the same summary and copies it.

## Changing things the user asks for

- **Move a thread to another goal:** report from that thread with `--goal <slug>`, or for a
  thread that is not this session add `--thread <id>`.
- **Merge two threads into one:** report from the fork with `--parent <root id>`
  (`--thread <fork id>` if it is not this session).
- **Split a fork out into its own thread** (it was reported with `--parent` and has since
  become its own piece of work): report from it with `--parent none --title "<new title>"`.
- **Rest or bring back a thread:** the user does that on the board.
- **Roadmaps (tabs):** created, described and removed on the board ("+ New roadmap",
  "Edit"). A roadmap made there has one goal, with the roadmap's own id as slug.
- **Several goals inside one roadmap:** the `GOALS` constant in `function/index.js` of the
  Thread Loom repository; change it there and run `node setup.mjs` again.
  `report.mjs goals '{"slug":"Name"}'` renames a goal without a deploy.
- **The board page or the function:** source and setup are in the Thread Loom repository
  the user installed from.
