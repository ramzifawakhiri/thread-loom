## Thread board: every session keeps itself on the Thread Loom

I track my open Claude sessions ("threads") on a visual board ({{BOARD_URL}}).
Each session adds itself and keeps its own entry current, using the
`thread-board` skill (`~/.claude/skills/thread-board/SKILL.md`).

- **When real work starts** in a session: run
  `node ~/.claude/skills/thread-board/report.mjs list`. It prints the open
  threads and the `roadmaps` (one tab each on the board, with a description
  and goal slugs). If this session is not listed, add it with `started
  "<what it is for>" --title "<2-5 words>" --goal <slug>`, choosing the
  roadmap whose description covers the work. Once added, this session keeps
  updating that same thread.
- **A quick question, lookup or one-off fix stays off the board**, and so
  does a fork opened only to ask something. Add it only when it becomes a
  piece of work worth remembering. A fork carrying on the same work as a
  listed thread reports with `--parent <id>` (they show as one); a fork
  that became its own piece of work is its own thread.
- **When something is achieved** (a deliverable finished, a decision made,
  a test passed): `progress "<one plain line of what was achieved>"
  --summary "<where the whole thread stands now, 1 to 3 sentences>"`.
- **Every `progress` and `done` carries `--summary`**: it is what I read
  when I open the thread.
- **Each thing I can open** (main plan, published page, doc, deck, PR)
  goes in once as `--link "Label | https://url | Category > Sub |
  description"`.
- **Task bag (things for later):** when I say "add a task" / "for later" /
  "put it in the bag": run `tasks`, pick the roadmap whose description fits,
  and `task "<one actionable line>" --roadmap <id> [--why "..."]`, then say
  in one line where it went. When follow-up work turns up that is outside
  the current request, offer once in one line to add it, and add only on my
  yes.
- **When the work is finished and checked:** `done "<the result>"
  --summary "<where it ended>"`.
- Do it quietly. It must never delay or interrupt the work asked for, and
  a failure is one line at the end, not a stop.
- Not for scheduled or automated agent runs or subagents: only sessions I
  am working in.
