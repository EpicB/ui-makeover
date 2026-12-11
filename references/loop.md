# The unit loop

Phases 3, 4 and 5 put every unit of work through this one loop: a foundation step (the shared styling), a page, a
fix, a tweak. Read it whenever you read one of those phase files. **mk** is the `script:` line of `mk status`
followed by a command, run alone. Rebuild mode changes a few steps; `references/rebuild.md` says which.

The loop never writes `step` (the phase file does). It tracks its place with `current` and the page's `status`,
which `mk status` prints as `in progress:`.

Contents: Prompt lines · The page loop · Fix rounds and parking · The foundation loop · Not failed attempts ·
Shared requests · Tweaks and fixes on a finished page · Check-by-hand pages · A state or a variant declared
later · Resuming a unit

## Prompt lines

One labelled line per value, copied from `.makeover/state.json` or `mk status`, never rephrased. An agent starts
with no memory of the run: these lines and the files they point to are all it has.

Work agent, `subagent_type: "makeover-page"`:

```
job: page
mode: restyle
page: orders
type: list
example: invoices
repo: /abs/path/to/the/repository
script: node /abs/path/to/ui-makeover/scripts/mk.mjs
skill: /abs/path/to/ui-makeover
design: DESIGN.md
owns: web/src/app/orders/orders.ts, web/src/app/orders/list/
append-only: web/src/app/core/i18n.ts
freedom: layout
check-cmd: none
```

| Line | Value |
|---|---|
| `job:` | `foundation`, `page`, `fix` or `tweak` (`mock` belongs to phase 2, which gives its prompt in full) |
| `mode:` | state `mode` |
| `page:` | the page id, or `foundation` |
| `type:` | the page's `type`; left out for the foundation |
| `example:` | the finished example page of this type (state `examples.<type>`). The pilot gets `none: you are the example`; another type's example page gets `none: you are this type's example; the pilot, <pilot id>, shows the shared patterns`. Left out for the foundation |
| `repo:` | the path on the `repo:` line of `mk status`, up to ` · app:` |
| `script:`, `skill:` | those lines of `mk status`, as printed |
| `design:` | state `designFile` |
| `owns:` | the page's whole `owns` list; for the foundation the whole `foundation.files` list |
| `append-only:` | `profile.appendOnly`, or `none` |
| `freedom:` | state `freedom` |
| `check-cmd:` | `profile.check.cmd`, or `none` |
| `capture: manual` | only for a check-by-hand page |
| `request:` | what a foundation step or a tweak covers: one sentence that points at files |
| `findings:`, `problem:` | fix rounds only: the files to read, and mk's lines as printed |
| `source:` | rebuild mode only: the old files this page is rebuilt from |

Verdict agent, `subagent_type: "makeover-verifier"`, a new one every time (one that saw an earlier round has a
verdict to defend):

```
job: page
mode: restyle
target: orders
repo: /abs/path/to/the/repository
skill: /abs/path/to/ui-makeover
spec: .makeover/specs/orders.md
design: DESIGN.md
example: invoices
findings: .makeover/findings/orders.json
diff: .makeover/findings/orders.diff
out: .makeover/findings/orders.verdict.md
```

For the foundation every `orders` above becomes `foundation` and `example:` is left out. A sweep (phase 5) has
`job: sweep`, `target: <variant name>`, `findings: .makeover/findings/all.json`,
`out: .makeover/findings/sweep-<variant>.verdict.md`, and no `spec:`, `diff:` or `example:`. Add
`approved: <which suggestion, and the user's words>` only after the user said yes to that suggestion.

## The page loop

For page `<id>`. Start it (not when resuming) with
`mk set '{"current":"<id>","pages":{"<id>":{"status":"implementing","attempts":0}}}'`.

1. **Agent.** Start `makeover-page` with `job: page`, store its ID
   (`mk set '{"pages":{"<id>":{"agentId":"<ID>"}}}'`) and wait for its reply. Its first word:
   - `DONE` → go on.
   - `NEEDS_SHARED` → the page is finished as far as its own files allow. Note the request (Shared requests,
     below) and go on.
   - `BLOCKED` → only the user can settle it (the app is down, the login expired, a decision). Ask the user,
     then tell the same agent to continue. Not a fix round.
   - anything else → go on anyway: the reply is a claim, the next steps show what is really there.
2. **Ownership.** `mk own <id>` → `OWN_OK`.
   - `OWN_FAIL` with only `not owned by` lines → a fix round: the agent undoes its edits to those files and
     lists what it needed under "Foundation requests".
   - any other line (the branch, a commit, the stash, a file that was untracked before the makeover) → stop and
     tell the user. Something outside the run changed the repository, and guessing would make it worse.
3. **Build.** `mk check` → `BUILD_GREEN`.
   - `BUILD_RED` → a fix round, with the printed lines as `problem:`.
   - `BUILD_STALE` → once more; still stale → ask the user about the dev server.
   - `NO_CHECK` → run `profile.check.cmd` yourself as an ordinary command, alone, from the repository root. A
     failure counts as `BUILD_RED`.
4. **Capture.** `mk capture <id> --into after` → `CAPTURED <n>`.
   - `INVALID` because of the change (the page crashes, it sends a new request that changes data, it ends on
     another URL, it shows no controls, or `step N of M failed` because the control a declared step uses is
     gone, renamed or covered) → a fix round with the reason lines.
   - any other verdict → Not failed attempts, below.
5. **Compare.** `mk set '{"pages":{"<id>":{"status":"verifying"}}}'`, then `mk compare <id>` → `PASS`, `DIFF <n>`
   or `INVALID`. `INVALID … captured before the latest change; capture again` → step 4 again.
6. **Verifier**, when one is needed:
   - always for a foundation step, the pilot, each type's example page, every page in rebuild mode, and a
     suggestion the user approved;
   - otherwise when compare printed `DIFF`, or the work agent's reply says `layout changes:` above 0.

   Start a new `makeover-verifier` and record its first word:
   `mk set '{"pages":{"<id>":{"verdicts":{"judge":"PASS"}}}}'`, or `"FAIL <a few plain words, no quotes>"`.
   `FAIL` → a fix round. A page with `PASS` from compare and no declared layout change is committed on the
   scripts' word; the final sweep still looks at its screenshots.
7. **Commit.** `mk commit <id> -m "Makeover: <id> (<type>)" -m "<attribution line>"`. The attribution line is the
   one this session gives for commit messages (leave the second `-m` out if it gives none). Keep both messages
   plain: no `$`, no backticks, no double quotes inside. → `COMMITTED <sha>`: mk marks the page `done` and
   sends a desktop notification. Then tell the user in one line:

   `orders (list) · commit 1a2b3c4d · before .makeover/captures/baseline/orders/ · after .makeover/captures/after/orders/ · layout changes 2 · verifier PASS`
   (or `scripts only` when no verifier ran; for a check-by-hand page `not captured: needs your eyes`).

   | `REFUSED …` | Do |
   |---|---|
   | `files changed since they were checked` | steps 3 to 6 again |
   | `not verified: compare is …` | step 6: this page needs a verifier `PASS` |
   | `the verifier said FAIL for this exact code` | a fix round |
   | `the ownership check fails` | as `OWN_FAIL` in step 2 |
   | `BUILD_…` | as step 3 |
   | `nothing changed` | nothing to commit: `mk set '{"pages":{"<id>":{"status":"done"}}}'` |
   | `git did not commit` + lines | a commit hook failed: a fix round with those lines as `problem:` |
   | `commits are only made on the makeover branch` | stop and tell the user: the branch was switched outside the run |

## Fix rounds and parking

A fix round follows `OWN_FAIL` (not-owned lines), `BUILD_RED`, an `INVALID` the change caused, a verifier `FAIL`,
or a failed commit hook.

1. `attempts` is already 2 → park (below). Two rounds is the limit because a third rarely succeeds where two
   failed, and every round costs the user time.
2. Otherwise `mk set '{"pages":{"<id>":{"status":"implementing","attempts":<n+1>}}}'` and send the same agent
   (SendMessage, `to:` its `agentId`):

   ```
   job: fix
   page: <id>
   findings: .makeover/findings/<id>.json · .makeover/findings/<id>.verdict.md
   problem: <mk's lines, exactly as printed>
   ```

   Name only the files that exist. If the agent is gone, start a new `makeover-page` with all the usual lines,
   `job: fix`, and these two; store the new ID.
3. Continue at step 1's reply, then steps 2 to 7. A verifier after a fix round is a new verifier.

**Park:** `mk park <id>` → `PARKED <path>`. The work is saved as a patch (new files are moved aside, never
deleted), the files are back as committed, and the page is `parked`. Tell the user the page, the last verdict
line and the path, then take the next unit. A parked page is retried only when the user asks: a new page loop
with `request: an earlier attempt was set aside at <path>. Read it; do not apply it blindly`.

## The foundation loop

The shared styling changes every page at once, so it is checked against every page and always judged.

1. `mk set '{"current":"foundation","foundation":{"files":["<whole list>"],"attempts":0}}'`. The list is the
   design file plus every shared file this step and the earlier ones may change (the phase file says which).
2. Start `makeover-page` with `job: foundation`, `page: foundation`, `owns:` = that list, and `request:` = what
   this step covers. Store the ID: `mk set '{"foundation":{"agentId":"<ID>"}}'`.
3. `mk own foundation` → `mk check` → `mk capture --all --into after` → `mk compare foundation`. Verdicts as in
   the page loop. The compare covers every page that can be captured.
4. A new `makeover-verifier` with `target: foundation`, always. Record it:
   `mk set '{"foundation":{"verdicts":{"judge":"PASS"}}}'`.
5. `mk commit foundation -m "Makeover: shared styling (<what>)" -m "<attribution line>"`.
6. Fix rounds as above, counted in `foundation.attempts`. After two failed rounds: `mk park foundation`, then
   stop and ask the user how to go on. Every page depends on the foundation, so there is no "next unit".

## Not failed attempts

These say that the check could not look, not that the work is wrong. `attempts` stays as it is.

- `STACK_DOWN` → the app is not answering. Show the user their own start command (the line mk prints) and wait.
- `AUTH_EXPIRED`, `AUTH_MISSING` → the user logs in again through `mk login`.
- `BUILD_STALE` twice → ask the user whether the dev server is still running.
- `INVALID` for a reason the change did not cause (`the page never settled`, `still waiting for`, a readiness
  check that failed, a baseline that is itself invalid) → repeat once; then fix the profile or ask the user.
- `captured before the latest change; capture again` → capture again, then compare.

After the user's answer, repeat the step that stopped.

## Shared requests

A page agent that needs something from a shared file may not make that change (other pages depend on the file).
It replies `NEEDS_SHARED`, and its spec lists the request under "Foundation requests".

- Add `{ "page": "<id>", "followUp": true }` to `foundation.requests` (send the whole array). `followUp` is true
  when the reply says `follow-up needed:` above 0: the page must change again once the shared change exists.
- Commit the page as it is. The phase file says when the requests are handled: all of them in one foundation step
  with `request: the "Foundation requests" sections of .makeover/specs/<id>.md, .makeover/specs/<id2>.md`.
- Then one `tweak` for each page with `followUp`
  (`request: adopt foundation request <n> in .makeover/specs/<id>.md`), and
  `mk set '{"foundation":{"requests":[]}}'`.

## Tweaks and fixes on a finished page

A page that is `done` can change again and gets a second commit:
`mk set '{"current":"<id>","pages":{"<id>":{"status":"implementing","attempts":0}}}'`, then SendMessage to its
`agentId` (or a new `makeover-page` with all the usual lines) with `job: tweak` and `request:`, or `job: fix` with
`findings:` and `problem:`. Then the page loop from step 1's reply. A change the user asked for in their own
words is passed on in their words.

## Check-by-hand pages

A page with `capture: "manual"` cannot be captured safely. Add `capture: manual` to its prompt, skip step 4, and
run the rest: in restyle mode `mk compare <id>` then rests on the static check of the code alone. Tell the user
with its commit line that the page needs their eyes; the report lists it under "Check by hand".

## A state or a variant declared later

A page state or a variant that phase 1 did not declare can still be added after the makeover has started, for
a page that has a "before". Its shots are then checked "after only": the scripts report what they show wrong
(cut-off text, low contrast, sideways scrolling, untranslated keys, errors), and nothing can say what the state
looked like or did before the change. Do it when the user asks, or when a look at a finished page shows that
something a user meets was never captured: a second language, a dialog, a bar that appears after scrolling.

1. Add the entry at the end of the page's `routes`, or of `profile.variants`. `mk set` replaces a list, so send
   the whole list with the new entry last. The rules for steps are in `phases/1-discover.md`, step 3.
2. Each finished page it touches (a state: its page; a variant: every `done` page) goes through the end of the
   page loop again, one page at a time, with no agent: `mk set '{"current":"<id>","pages":{"<id>":{"status":"verifying"}}}'`,
   `mk capture <id> --into after`, then `mk compare <id>`. Each new shot comes back with one `no-before`
   finding, and with what it shows wrong as review findings, so the verdict is `DIFF`.
3. A new `makeover-verifier` for that page, always: compare cleared the earlier verdict, and only a look can
   judge a shot that has nothing to be compared with. Record its first word as in step 6 of the page loop.
   Its `diff:` file is empty, because the page's change is committed already.
4. `PASS` → no code changed, so there is nothing to commit:
   `mk set '{"current":null,"pages":{"<id>":{"status":"done"}}}'`. `FAIL` → a `fix` job, as in "Tweaks and
   fixes on a finished page".

Pages still to do pick the new entry up in their own loop. A variant declared later costs a verifier on every
page from then on, because its shots never have a "before": with many pages done, tell the user that number
before you add it. After a resume, a `done` page still has to go through this when
`.makeover/captures/after/<id>/` holds no shot of the new entry. A page with no "before" at all cannot be added
this way; it stays check by hand.

## Resuming a unit

`mk status` shows `in progress: <id> (<status>, fix round n)`, or `current` is `foundation`.

- Its agent is still running → wait for its notification.
- Otherwise run steps 2 to 5: they show what state the work is in. Unfinished work goes back to its agent
  (SendMessage: `continue from your spec`), or to a new `makeover-page` with the same lines; the spec in
  `.makeover/specs/` tells it to continue instead of starting over. This is not a fix round.
- `current` is `foundation` with no uncommitted files → look at `foundation.commits` in the state: if this
  step's commit is there, the step is finished.

When a unit ends and no other starts right away, clear the marker: `mk set '{"current":null}'`.
