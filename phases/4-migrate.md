# Phase 4: Migrate

Every remaining page gets the new design: the rest of the shared styling, then one example page per page type,
then everything else. Read `<skill>/references/loop.md` again now (and `<skill>/references/rebuild.md` in
rebuild mode). Step words work as in phase 1.

Pages run one at a time, because there is one working tree and one dev server: a half-finished edit in one
page would break every other page's capture, and a commit could hold work nobody checked.

## 1. `gate4`: the task list

Build the order:

1. the rest of the shared styling, when the first part left any;
2. the example pages: one for each type that has none yet (the pilot is its type's example). Take the most
   typical page of the type, not the hardest;
3. the other pages, grouped by type, simple before complex, check-by-hand pages last.

Put it in chat as a numbered list (id, type, "example" or the example it follows), with a count of agent runs:
about two per page, plus the foundation steps. Say that it is an estimate.

Store it: `mk set '{"order":["<id>","<id>"],"examples":{"<type>":"<id>"}}'`. `order` holds every page still to
do, in order; `examples` holds each type's example page, the pilot's included.

AskUserQuestion: "Go", "Change the order or leave pages out" (they say what; update the list and show it
again) or "Stop here" (record nothing; a later `/ui-makeover` asks this gate again). A page left out is taken
off `order` and stays `pending`; the final report shows it as not done. Record the go:
`mk set '{"gates":{"4":{"at":"<date>","answer":"<their words, short>"}},"step":"foundation"}'`.

From here to Gate 5, and from Gate 5 to the end of the phase, do not stop to ask between units. The user said
go, and a parked page is reported at the end, not discussed on the spot.

## 2. `foundation`: the rest of the shared styling

Run "The foundation loop" with the whole `foundation.files` list (the first part's files and the remaining
shared components) and `request: second part: the remaining shared components: <paths>`. Skip the step when
the first part left nothing.

## 3. `examples`: one page per type

Run "The page loop" for each example page on `order`, with
`example: none: you are this type's example; the pilot, <pilot id>, shows the shared patterns`. The verifier
always runs for an example page: every later page of its type is built to look like it.

## 4. `gate5`: a look at the examples

`mk report`, then in chat the example pages with their before and after folders, and the "Notes" of each
one's verdict file (`.makeover/findings/<id>.verdict.md`) in plain words. AskUserQuestion, with the
report's full path: "Approve", "Tweak one" (they say which and what: a `tweak` job, then ask again) or "Stop
here" (record nothing). Record an approval:
`mk set '{"gates":{"5":{"at":"<date>","answer":"<their words, short>"}},"step":"pages"}'`.

Skip this gate for a small app (fewer than about eight pages, or a single type), where the pilot already
showed what an example would. Record that too, with `"answer":"skipped: small app"`.

## 5. `pages`: everything else

For each remaining page on `order`: "The page loop", with `example: <the example page of its type>`. The loop
says when the verifier runs, and gives the one chat line that reports each finished page. Skip a page whose
status is already `done` or `parked`.

When three or more pages have asked for the same shared change, handle the requests then rather than at the
end ("Shared requests" in `loop.md`): every further page would otherwise work around the same gap.

## 6. `requests`: what pages asked of the shared code

When `foundation.requests` is not empty: "Shared requests" in `loop.md`. One foundation step for all of them,
one `tweak` for each page that needs a follow-up, then the list is cleared.

## Done

The phase is done when every page on `order` is `done` or `parked`. Tell the user the counts, and for each
parked page where its patch is (each page's `parked` entry in `.makeover/state.json`). Then
`mk set '{"phase":5,"step":"recapture","current":null}'`.
