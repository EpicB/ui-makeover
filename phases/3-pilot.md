# Phase 3: Pilot

The first changes to the app: the makeover branch, the first part of the shared styling, and one page. It ends
at Gate 3, where the user sees the design on their own app and decides whether it goes on.

Read `<skill>/references/loop.md` now: both units of work below run through it, and it holds the prompts. In
rebuild mode read `<skill>/references/rebuild.md` as well: the foundation is a different job there, and a few
things are set up before it. Step words work as in phase 1.

## 1. `branch`

`mk branch` takes the name from the state and prints `BRANCH_OK` and the branch.

| mk prints | What to do |
|---|---|
| `REFUSED a branch … already exists` | Ask the user for another name, then `mk branch <name>`. An existing branch may hold work, so it is never reused or deleted. |
| `REFUSED there are uncommitted changes` | Something outside `.makeover/` changed since Gate 1. `mk own foundation` lists the files. If they are not yours, ask the user. |
| `REFUSED on branch …, expected …` | The user switched branches. Ask them to switch back; do not do it yourself. |
| `REFUSED <base> has moved since the makeover started` | The user committed on the base branch after the "before" capture, so the capture no longer matches the code. Stop and tell them. Either the run starts again from the new commit (they remove `.makeover/` and type `/ui-makeover`), or they put the base branch back themselves. |

Then copy the draft into the repository, as an ordinary command run alone: `cp .makeover/DESIGN.md <designFile>`.
It is committed with the first foundation step.

## 2. `foundation`: the shared styling, first part

Most of an app's look lives in shared code, so that changes first and in one place. This first part covers only
what the pilot page needs. The rest waits for phase 4, so that the user sees a real page, and can still change
their mind, before the whole shared layer is redone.

Run "The foundation loop" in `loop.md` with:

- `foundation.files`: the design file, the token and global style files, the shell or shells, the component
  library's theme, and the shared components the pilot page imports (from the shared-files list in
  `.makeover/conventions.md`);
- `request: first part: tokens, global styles, the shell, and the shared components <pilot id> uses`.

The loop captures every page again after the agent, because a shared change touches them all. After its
commit, `mk report`, and tell the user that the report now shows every page with the shared styling alone:
how far the shared change carries before any page work.

## 3. `pilot`: one page, start to finish

Run "The page loop" for the pilot page with `example: none: you are the example`. The verifier always runs for
the pilot. After its commit, record it as its type's example: `mk set '{"examples":{"<type>":"<pilot id>"}}'`.

If `foundation.requests` is not empty after the commit, handle the requests now ("Shared requests" in
`loop.md`): Gate 3 should show the pilot as it is meant to look.

If the pilot is parked after two failed rounds, do not go to Gate 3 with nothing to show. Tell the user what
failed (the verdict file and the parked patch) and ask: try again with their guidance, take another pilot
page, or stop.

## 4. `gate3`: does the user like it?

`mk report`. Put in chat what the user needs to judge the look, and what the checks did not see:

- the pilot's before and after folders, and the report's full path;
- "Deliberate layout changes" and "Suggestions needing a yes", from the pilot's spec and from the shared
  styling's (`.makeover/specs/foundation.md`);
- the "Notes" of both verdict files (`.makeover/findings/<pilot id>.verdict.md` and `foundation.verdict.md`),
  in plain words. What a verifier saw and let pass is what the user should look at first;
- what was wrong before the change and still is (the `already` list in `.makeover/findings/<pilot id>.json`).
  It is not the makeover's doing, but the user may want it fixed along the way, as a tweak;
- what was never captured on this page: a language, a dialog, a tab, a bar that appears after scrolling. Offer
  to declare it now ("A state or a variant declared later" in `loop.md`), before every other page goes unseen
  the same way.

Say also whether permission prompts interrupted the pilot, and for each the exact allow rule that would cover
it. The user adds the rules they want; you never edit settings yourself.

AskUserQuestion, with the report's full path in the question:

| Answer | What to do |
|---|---|
| **Approve** | `mk set '{"gates":{"3":{"at":"<date>","answer":"<their words, short>"}},"phase":4,"step":"gate4"}'`, then go straight on: phase 4 opens with Gate 4. |
| **Tweak and re-shoot** | They say what. A change to this page is a `tweak` job for the pilot's agent; a change to the look as a whole (a colour, the font, the shell) is a foundation step. Pass their words on as they said them ("Tweaks and fixes on a finished page" in `loop.md`). Something they want captured as well (a language, a dialog) is declared now ("A state or a variant declared later"). Then Gate 3 again. |
| **Another design** | The branch and its commits stay. `mk set '{"phase":2,"step":"shortlist","gates":{"2":null,"3":null},"examples":null}'`, and run phase 2 again with a new `name`. `mk branch` then makes a fresh branch from the starting commit and sets every page back to pending; it needs a clean tree, so commit or park what is open first. Copy the new draft with `cp` again. |
| **Stop here** | `mk report`. The branch stays as it is, and nothing was pushed. `mk set '{"step":"stopped"}'`. The gate is not recorded, so a later `/ui-makeover` asks it again: the user may have looked in the meantime. |
