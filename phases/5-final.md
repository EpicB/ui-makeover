# Phase 5: Final check and hand-off

Every page was checked on its own. This phase checks the app as a whole, offers the suggestions collected on
the way, and hands the branch to the user. Read `<skill>/references/loop.md` again (and
`<skill>/references/rebuild.md` in rebuild mode). Step words work as in phase 1.

## 1. `recapture`: the whole app against the "before"

`mk check` (on `NO_CHECK`, run `profile.check.cmd` yourself), then `mk capture --all --into after`, then
`mk compare --all`. The result is `.makeover/findings/all.json`. It repeats findings that were already judged
page by page; the sweep in step 3 sorts the known from the new.

`INVALID`, `STACK_DOWN` or `AUTH_EXPIRED` here is not a failure of the makeover: see "Not failed attempts" in
`loop.md`.

## 2. `checks`: the project's own checks

Run each command in `profile.finalChecks` yourself, as an ordinary command, alone, from the repository root.
Only the non-fixing variants: a formatter or a `--fix` run would change files nobody checked.

- A failure in a file the makeover changed (`git diff --name-only <base branch>...HEAD` lists them) goes to the
  page that owns the file as a `fix` job with the failing lines as `problem:`, or into a foundation step for a
  shared file ("Tweaks and fixes on a finished page" in `loop.md`).
- A failure in a file the makeover did not touch was most likely there before. Report it at Gate 6. Do not fix
  it, and do not switch branches to find out.

## 3. `sweep`: consistency across pages

Start one new `makeover-verifier` per variant, all at once: they only read, and each writes its own file.

```
job: sweep
mode: <state mode>
target: <variant name>
repo: <the repository root>
skill: <the skill: line>
design: <designFile>
findings: .makeover/findings/all.json
out: .makeover/findings/sweep-<variant name>.verdict.md
```

Record the result: `mk set '{"sweep":{"verdicts":{"judge":"PASS"}}}'` when every variant passed, otherwise
`"FAIL <the variants that failed>"`.

## 4. `fixes`: what the sweep found

Each finding in a sweep verdict names a page. Send it to that page's agent as a `fix` job, with
`findings: .makeover/findings/sweep-<variant name>.verdict.md` and the finding's line as `problem:`, and run
the page loop from its step 2; a finished page can be committed again. Drift that sits in a shared component
is a foundation step. Then repeat steps 1 and 3 for the variants that failed.

Two rounds at most. What is still open after that goes to the user at Gate 6 as it is: a third round rarely
fixes what two did not.

## 5. `suggestions`: the ideas that needed a yes

Collect the "Suggestions needing a yes" sections from `.makeover/specs/*.md` (the shared styling's is
`foundation.md`) and put them in chat as one numbered list: the page, what, and what a user would gain. With
none, say so and go on.

Add a second list, numbered on from the first: defects that were there before the makeover and still are.
They are the `already` entries of `.makeover/findings/all.json` and the verdict notes marked "already there"
(`.makeover/findings/*.verdict.md`): text cut off by its box, weak contrast, sideways scrolling at some width.
The makeover did not cause them, so nothing fixed them; the user decides which ones are fixed with it. One
line each: the page, what, and where it shows.

AskUserQuestion: "None" or "All of them"; "Other" takes the numbers they want. For each one picked:

1. a `tweak` job to that page's agent, with `request: implement suggestion <n> in .makeover/specs/<id>.md`
   (an older defect: `request:` is its line, as listed; one that sits in a shared file is a foundation step);
2. the page loop from its step 2, with the verifier always, and in the verifier's prompt
   `approved: suggestion <n> of <id>: <the user's words>`. A change to what a user can do passes only on that
   line;
3. its own commit, `mk commit <id> -m "Makeover: <id>, suggestion <n>"` (and the attribution line, as in the
   loop), so that the user can revert one suggestion without losing the page.

## 6. `gate6`: hand-off

`mk report`. Put the summary in chat:

- pages done, parked (each with its patch path) and left out; and the check-by-hand pages, which need the
  user's eyes;
- the branch, the number of commits, and that nothing was pushed or merged;
- the final checks and the sweep: what passed, what is still open;
- what no script exercised: keyboard navigation, drag and drop, uploads, hover unless a step declared it, and
  every state nobody declared (name the ones you know of). Those were compared in the code only. Contrast and
  cut-off text were worked out from the styles: text over an image was not judged;
- in rebuild mode: the cut-over notes (`references/rebuild.md`, "Cut-over").

AskUserQuestion, with the report's full path:

| Answer | What to do |
|---|---|
| **Keep it** | The branch is theirs to merge when they want. |
| **Discard it** | The skill deletes nothing. Give them the two commands to run themselves: `git checkout <base branch>` and `git branch -D style-<name>-makeover`. |
| **Not yet** | They want to look first. Record nothing and leave everything; a later `/ui-makeover` comes back to this gate. |

For keep or discard, record it:
`mk set '{"gates":{"6":{"at":"<date>","answer":"<their words, short>"}},"step":"done","current":null}'`. Then
suggest that they delete `.makeover/auth.json`, the saved login, now that no capture needs it.

`PHASE 5 done` on a later start means this run is finished: say so. A new makeover of the same app starts
after the user removes `.makeover/`.
