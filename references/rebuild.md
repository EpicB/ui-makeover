# Rebuild mode

Read this when `mode` starts with `rebuild`: the frontend is written again, page by page, in a new folder, and
the old app is the reference for what every page must still do. The phase files and `references/loop.md` hold
unless this file says otherwise. **mk** is the `script:` line of `mk status` followed by a command, run alone.

This mode is written but has not been run on a real app yet. Where this file disagrees with what the
framework's generator produces, or with the documentation of the installed version, they are right: follow
them and tell the user what differed.

Who reads what. The orchestrator: all of it, on entering phases 1, 3, 4 and 5. A page agent: "Architecture",
"Scenarios", "For the page agent". A verifier: "Architecture", "Scenarios", "For the verifier". The sections
before "Architecture" speak to the orchestrator: to an agent they are background, not instructions.

Contents: What it is · What changes in each phase · Before the foundation · The foundation · The page loop ·
Architecture · Scenarios · For the page agent · For the verifier · Cut-over

## What it is

- **The old app is the reference.** It keeps running and is never edited. Every "before" comes from it.
- **New code goes in a new folder** beside it, on the same makeover branch (`targetDir` in the state). Never
  an existing folder, so nothing of the user's can be overwritten.
- **Two targets**, chosen by the user at Gate 1: `rebuild-sveltekit` (a new SvelteKit app) or `rebuild-same`
  (the app's own framework, built clean).
- **A page is done** when it answers at the same URL, has every control, link and heading of the old page,
  sends the same requests while loading, passes its scenario on the old app and then on the new one with the
  same data requests, and a verifier has passed it.

What the script does differently once `mode` starts with `rebuild`:

| Command | Difference |
|---|---|
| `mk capture … --into after` | Opens `profile.newUrl` at the same route paths, with the saved login carried over to that address. No dev-log check and no readiness check there. |
| `mk compare <id>` | Browser facts only. No static check of the code (a new file has no old version) and no comparison of attached listeners (two frameworks attach them differently). |
| `mk compare foundation` | Compares no page: prints `DIFF 1` with one `not-compared` finding, and records which code was checked. |
| `mk scenario <id> --on old`, `--on new` | Runs the page's scenario ("Scenarios"). |
| `mk commit <id>` | Refuses a captured page without a green scenario on the new app for exactly this code. Does not re-check the build. |

## What changes in each phase

**Phase 1.** Write `"mode":"rebuild"`; Gate 1 adds the target. Everything comes from the old app as written,
with three differences:

- In `.makeover/pages.json`, put each page's old files under `source` instead of `owns` (same form). No script
  reads `source`: it goes into the page agent's prompt. Leave `owns` out for now: without it `mk own <id>`
  fails for every changed file, which is the safe default until the new folder exists.
- `.makeover/conventions.md` gets a section **Carry over**: what the new app must keep because users, the API
  or the captures depend on it. The storage keys and the exact format of their values (login, language, theme,
  saved views); how the API is called (base path or proxy, auth header, what a failed call and a 401 lead to);
  guards and redirects; the languages and where the texts live. Its "Shared files" list is then what the
  foundation agent reads, not what it edits.
- Leave `profile.wiring` out: the static check does not run.

**Phase 2.** Unchanged.

**Phase 3.** After `mk branch` and the copy of the design file: "Before the foundation", "The foundation", then
the pilot through "The page loop". Skip the `mk report` after the foundation: it has nothing new to show until
the pilot.

If the user picks "Another design" at Gate 3, the next branch starts from the base commit: the new folder's
committed files are gone, and what git ignored there is left (installed packages, build output, perhaps a
local environment file). Its ignore file is gone too, so until the scaffold is back git sees all of that as
new files. Ask the user to stop the new dev server, then start again at step 3 of "Before the foundation": the
generator needs its option for a folder that is not empty, or the user removes the folder first. The settings
of steps 5 to 8 are still in the state and only need checking. Each page's `owns` is kept: check it against
the new foundation. The scenario files and their runs on the old app stay valid.

**Phase 4.** The second foundation step builds the rest of the UI kit. Every page gets a verifier.

**Phase 5.**

- After the full re-capture, run `mk scenario <id> --on new` once more for every captured page that is `done`:
  a later foundation step can break a page that was green when it was committed. A failure joins the findings
  of the `fixes` step.
- A fix or an approved suggestion on a finished page goes through "The page loop" like any other change,
  scenario included.
- A suggestion the user approved may change what the page sends, and then the scenario differs from the old
  app on purpose. The page agent cuts the scenario back to what both apps still do, runs it `--on old` and then
  `--on new`, and says so in the spec. The verifier passes that only with the `approved:` line.
- A parked or left-out page is still a placeholder, so the full comparison reports everything on it as gone.
  That is its true state: report it as not rebuilt, not as a regression.
- At Gate 6 give the user the cut-over notes ("Cut-over").

## Before the foundation

Phase 3, on the makeover branch, before any agent starts. You do these yourself, with the user: each one is a
decision about their project, or a command an agent may not run.

1. **Folder.** Agree the new folder's name and record it: `mk set '{"targetDir":"<dir>"}'` (relative to the
   repository root; it must not exist yet). When the old app sits at the repository root, the new folder ends
   up inside it: check that the old app's compiler, linter and dev server do not pick it up. Excluding it
   means a line in the old app's configuration, which needs the user's yes; that file then joins the first
   foundation step's file list.
2. **Dependencies.** Agree the list before anything is installed: the generator's add-ons, a UI kit if any, a
   translation library, a test runner. Packages are installed only by you, with the user's yes, never by an
   agent: a dependency is a decision about the user's project, and installing runs other people's code on
   their machine.
3. **Scaffold.** Run the framework's own generator as an ordinary command, once the user has approved the
   exact line. For SvelteKit read `npx sv create --help` first and pass the options that match the agreed
   list. Give every choice as an option, so that the generator asks nothing: there is no terminal to answer
   in. A hand-written scaffold would freeze whatever version this file was written against.
4. **Ignore rules.** Check that the new folder's installed packages and build output are ignored by git
   (`git status --short` lists a handful of files, not thousands): mk counts every file that git does not
   ignore as changed.
5. **Dev server.** The user starts the new app's dev server on its own port, next to the old one. Show them
   the command; do not run it. Then `mk set '{"profile":{"newUrl":"http://localhost:<port>"}}'`.
6. **Build check.** `mk set '{"profile":{"check":{"devLog":null,"cmd":"<the new app's check command>"}}}'`,
   the command written to run from the repository root without `cd` (`npm --prefix <dir> run check`).
   `mk check` then prints `NO_CHECK` and whoever asked runs that command. The old app's dev log says nothing
   about code in another folder, and would read as green for it.
7. **Final checks.** `mk set '{"profile":{"finalChecks":["<the new app's typecheck, lint, tests, build>"]}}'`.
8. **API address.** Decide with the user how the new dev server reaches the API, and add it to "Carry over":
   the same paths, through the same kind of dev proxy as the old app. Requests are compared by method and
   path as the browser sends them, so an app that calls another address reports every call as new. When the
   old app calls an API on another origin directly, that API's CORS settings must accept the new address:
   the user's to change.
9. **Stack notes.** Add a section **New stack** to `.makeover/conventions.md`: the target and the folder, the
   agreed dependencies, the installed versions (from the new `package.json`), the import aliases and file
   layout the generator used, the check and test commands, and whatever the current documentation says
   differently from "Architecture" (SvelteKit's index: `https://svelte.dev/docs/kit/llms.txt`; send nothing
   about the user's project when fetching it). Agents cannot browse: this section is how they learn it.

## The foundation

A different job from restyle mode: nothing is restyled in place. It builds what every page stands on.

- **First part (phase 3):** the scaffold cleaned of demo content; design tokens and global styles from the
  design file; the app shell (navigation, header, language and theme switches); the API client; the session
  (login state, guards, what a 401 leads to); the texts of every language the old app has; a route for every
  URL in the page list, each with a placeholder page (a heading and a link, so that it can be captured); and
  the UI-kit components the pilot needs.
- **Second part (phase 4):** the rest of the UI kit, from what the page types need.

Run "The foundation loop" of `references/loop.md` with these differences:

- `foundation.files` is `["<designFile>", "<targetDir>/"]`, plus the old app's configuration file if step 1
  above needed one.
- The prompt has `mode: rebuild-…`, `source:` with the old shared files (the "Shared files" list of
  `.makeover/conventions.md`), and a `request:` that names the part: `first part`, or `second part: <the
  components the page types still need>`.
- No capture. After the agent: `mk own foundation`, then `profile.check.cmd` (what `mk check` sends you to),
  then `mk compare foundation`. It prints `DIFF 1` with one `not-compared` finding. That is expected: no page
  is built yet, and the command still records which code was checked, which `mk commit` asks for.
- The verifier judges the foundation from its code ("For the verifier").

After the first foundation commit:

- Give every page its `owns`: `mk set '{"pages":{"<id>":{"owns":["<paths>"]}}}'`. Exact files, or folders
  ending in `/`, all inside `targetDir`: the page's route files (where its placeholder is now) and its
  feature folder. A folder entry covers everything below it, so no two pages may overlap: a list page owns
  its route's files one by one, the detail page below it owns its `[id]/` folder. Name the route files a
  page may still add as well; a path that does not exist yet is fine.
- Point `profile.appendOnly` at the new translation files, so that page agents may add texts to them.

A later foundation step changes code that finished pages use. Before committing it, spot-check two or three
of them: `mk capture <id> --into after`, then `mk compare <id>`. A hard finding is a fix round for the
foundation agent. (This overwrites the page's findings file and clears its recorded verifier verdict in the
state. The page is committed already, and its verdict file stays.)

## The page loop

"The page loop" of `references/loop.md`, with one step added and five changed.

- **Prompt.** `mode: rebuild-sveltekit` (or `rebuild-same`), `source:` the page's old files, `owns:` its new
  ones, `check-cmd:` the new app's check command.
- **Step 1, the reply.** `NEEDS_SHARED` works as written: the agent has built what it needed inside its own
  files, so the page works. Two kinds of `BLOCKED` are new:
  - *A package is missing* → ask the user. On a yes: install it yourself, add the manifest and the lockfile
    to this page's `owns` (send the whole list) so that the change is committed with the page that needed it,
    tell the agent to continue, and put `approved: package <name>: <the user's words>` in the verifier's
    prompt. Take the two paths off `owns` after the commit.
  - *A shared file is wrong* (the API client, the session, the route table) → no question for the user.
    `mk park <id>`, one foundation step with the agent's line as `request:`, then the page again at once,
    the way `loop.md` retries a parked page. Nothing was wrong with the page, so this does not wait for the
    user to ask.
- **Step 3, build.** `mk check` prints `NO_CHECK`: run `profile.check.cmd`. A failure counts as `BUILD_RED`.
- **Step 4, capture.** It captures the new app. `AUTH_EXPIRED` straight after a fresh `mk login`, or while
  `mk scenario <id> --on old` still passes, is not the login: the new app does not present it (another
  storage key or value format, the header not attached). That is a fix round.
- **Step 5a, scenario (added).** After `mk compare <id>`, run `mk scenario <id> --on new`:

  | mk prints | Do |
  |---|---|
  | `SCENARIO_OK` … `same <n> data requests as the old app` | Go on. |
  | `SCENARIO_FAIL step <n>: …`, or `SCENARIO_DIFF` and lines | A fix round, with mk's lines as `problem:`. |
  | `INVALID run it on the old app first`, or `INVALID the scenario changed since it ran on the old app` | `mk scenario <id> --on old`, then `--on new` again. A failure on the old app is a fix round: the scenario is wrong. |
  | `INVALID no scenario file …` | A fix round: the agent wrote none. |
  | `STACK_DOWN`, `AUTH_EXPIRED`, `AUTH_MISSING` | Not a failed attempt (`loop.md`, "Not failed attempts"). |

- **Step 6, verifier.** Always, whatever compare printed.
- **Step 7, commit.** One more refusal: `REFUSED no green scenario on the new app for this exact code` → run
  `mk scenario <id> --on new` again. An edit after the last green run means this code was never tested: after
  an edit, steps 3 to 5a again.

A check-by-hand page (`capture: "manual"`, or no routes): `mk compare <id>` prints `DIFF 1` with the
`not-compared` finding, and the script asks for no scenario. Have one written and run anyway when opening the
page is safe. Its verifier works from the code and the old source.

A fix or a tweak on a finished page (`loop.md`, "Tweaks and fixes on a finished page") runs the same steps,
5a included.

## Architecture

The aim is code a maintainer finds their way in: each kind of thing in one place, dependencies pointing one
way, thin pages. `.makeover/conventions.md` ("New stack") and the framework's own conventions win where they
differ from this section.

| Layer (SvelteKit path in the new folder) | Holds | Imports |
|---|---|---|
| `src/lib/api/` | the only code that talks to the server: one client (base path, auth header, errors) and a typed function per endpoint | nothing of the app |
| `src/lib/session/` | who is logged in, the old app's storage keys, guards | `api` |
| `src/lib/i18n/` | the texts of every language, the current language and direction | nothing of the app |
| `src/lib/ui/` | the UI kit: components that only show what they are given, built on the design tokens | `i18n` at most |
| `src/lib/features/<feature>/` | one feature's components, state and view logic | the four above |
| `src/routes/` | one thin file per URL: guard, load, render the feature | everything |

- **Dependencies point one way:** routes → features → `api`, `session`, `i18n`, `ui`. `ui` never imports a
  feature, and a feature never reaches into another feature's files. What two features share moves down.
- **No data call outside `api`.** One place for the auth header and the error handling, and one place where a
  verifier can hold the new calls against the old ones.
- **State lives as low as it can.** Components get data through props and report through callbacks. What
  several components share goes through context or one small state module, not a global.
- **No literal user-facing text** in a component: everything through `i18n`, with the old app's keys and
  texts. Lay out with logical properties (`margin-inline-start`, `inset-inline-end`, `text-align: start`) so
  that right-to-left needs no second stylesheet. `lang` and `dir` on `<html>` follow the current language.
- **Tokens only.** Colours, sizes, radii and shadows come from the design file's tokens, never from literals.
- **Accessible by construction.** Native elements first (`<button>`, `<a href>`, `<label>`), a visible focus
  state, a name for every icon-only control. The comparison finds controls by role and name, so this is also
  what makes a page pass.

**SvelteKit target.** Read in the documentation in December 2026 and not verified by running anything: the
installed version decides.

- A client-only app that calls the existing API: the static adapter with a fallback page, and
  `export const ssr = false` in the root layout. No server routes, form actions or remote functions: they
  need a server this app does not have.
- Svelte 5 idioms: runes (`$state`, `$derived`, `$effect`, `$props`), `$derived` instead of keeping state in
  step inside an `$effect`, snippets with `{@render …}`, event attributes (`onclick`), typed props. Not the
  older forms: `export let`, `$:`, `on:click`, `<slot>`.
- Guards redirect from a `load` function, outside any `try`, because `redirect(…)` works by throwing.
- Versions differ in where the configuration lives and in the import aliases (`$lib` or `#lib`, `$app/stores`
  or `$app/state`). Write both the way the generator's own files do.

**Same-framework target.** The rule files quoted in `.makeover/conventions.md` still apply (naming, lint,
formatting). Its excerpts of old code show what exists, not what to copy. Use the framework's current idioms
as its generator and documentation give them, and the same layers in the framework's own terms.

## Scenarios

A scenario is a short list of steps a user would take on the page. The script runs it on the old app and then
on the new one, and it passes there when every step works and the page sent the same data requests. Nothing
else exercises a page beyond loading it, so walk the page's main job: submit the form, open the row, apply
the filter.

`.makeover/scenarios/<page>.json` is data, never code:

```json
{
  "variant": "en-light-desktop",
  "respond": { "POST /api/orders/*/notes": { "status": 201, "json": { "id": 7 } } },
  "steps": [
    { "goto": "/orders/1042" },
    { "expect": { "role": "heading", "name": "Order 1042" } },
    { "click": { "role": "button", "name": "Add note" } },
    { "fill": { "role": "textbox", "name": "Note", "value": "Called the customer" } },
    { "click": { "role": "button", "name": "Save" } },
    { "expect": { "request": "POST /api/orders/:id/notes" } },
    { "expect": { "text": "Note added" } }
  ]
}
```

| Step | Does |
|---|---|
| `{ "goto": "/path" }` | opens a path of the app under test; it cannot leave the app |
| `{ "click": { "role", "name" } }` | clicks the first element with that role and exactly that accessible name |
| `{ "hover": { "role", "name" } }` | moves the pointer onto it |
| `{ "scroll": 600 }`, `"bottom"` or a target | scrolls the window to that many pixels from the top, to its end, or until the target shows; for a list that scrolls inside the page, give a target inside it |
| `{ "fill": { "role", "name", "value" } }` | types into a field |
| `{ "select": { "role", "name", "value" } }` | picks an option of a native `<select>`; drive a custom dropdown with `click` steps |
| `{ "press": "Enter" }` | presses a key |
| `{ "dialog": "accept" }` or `"dismiss"` | sets how native dialogs are answered from here on (until then: dismissed), so it goes before the step that opens one |
| `{ "expect": { "text": "…" } }` | that text becomes visible; part of a text is enough |
| `{ "expect": { "role", "name" } }` | such an element becomes visible |
| `{ "expect": { "url": "/orders/*" } }` | the address path matches (`*` one segment, `**` anything) |
| `{ "expect": { "request": "POST /api/orders/:id/notes" } }` | such a request has been sent |

- A target is `{ "role", "name" }` or, for something that has no role of its own, `{ "text": "…" }` with its
  exact text. Never a CSS selector.
- `variant` is the name of one of `profile.variants`; without it the first one is used. A control's `name` is
  matched exactly, so write it in that variant's language, as the old page exposes it: the same step must find
  the control on both apps. A variant's own `steps` (a language reached by a click) are not run in a scenario:
  put them at the start of the scenario's steps, after its `goto`.
- Each step gets five seconds (opening a page: thirty), and the page is given time to settle after every
  action.
- **Requests.** Every request that is not a GET, to the app or to `profile.apiOrigins`, is recorded as its
  method, its path with ids replaced by `:id`, and the names of its body's fields. `expect.request` is written
  in that form. The old run's list is the reference, and the new run must produce the same set; how often and
  in which order is not compared.
- **Nothing is written.** The script answers a recorded request itself: with the `respond` entry whose key
  matches (the method, then the real path with `*` where an id goes), else with status 200 and `{}`. Add an
  entry when the page needs something from the answer. `profile.requests` makes two exceptions: a request
  classified `allow` (a read done with POST) goes to the server and is recorded, and one classified `ignore`
  is dropped without a record. A request to any other address is blocked.
- **GET requests reach the real server.** Never write a step that logs out, or that opens a link whose loading
  alone changes something.
- The old run counts only for the scenario as it was then: after editing the file, run it `--on old` again.

| mk prints | Means |
|---|---|
| `SCENARIO_OK` | every step passed; on the new app also: the same data requests as on the old one |
| `SCENARIO_FAIL step <n>: …` | that step did not work on this app |
| `SCENARIO_DIFF`, then `missing on the new app: …` or `only on the new app: …` | the steps passed and the requests differ |
| `INVALID …` | no scenario file; not run on the old app yet; or changed since it ran there |
| `AUTH_EXPIRED` | a step failed after a request was answered 401 or 403 |

## For the page agent

This section replaces "What must not change (restyle mode)" in your instructions; the rest of them holds. You
are not restyling. You write the page again in new files, so that someone who used the old page finds
everything on the new one.

**More that you may touch.** `.makeover/scenarios/<page>.json`, and two more commands, run alone like `check`
and `capture`: the `script:` line followed by `scenario <page> --on old` or `scenario <page> --on new`. The old
app's files (`source:`, and everything else outside `owns:`) are read-only: the old app must keep working as
the reference.

**The work, in this order.**

1. Read the `source:` files, and what they import that shapes the page's behaviour.
2. Write the spec. Besides the usual headings it gets `## Behaviour inventory`: every data call (method, path,
   when it fires), guard and redirect, form field with its validators and defaults, handler, condition, and
   state (loading, empty, error, no permission) of the old page, each with the old file and line. You build
   from this list and the verifier checks you against it, so what is left off it is lost.
3. Write the scenario and run it `--on old` until it prints `SCENARIO_OK`. Doing this before you build is the
   point: it proves the scenario describes the old page, not your idea of it.
4. Build the page in your `owns:` files, following "Architecture" and the example page.
5. `check` (on `NO_CHECK`, the `check-cmd:` line) → `capture <page> --into after` → every screenshot next to
   its baseline → `scenario <page> --on new` until it prints `SCENARIO_OK`. Reply only after that.

`job: fix` and `job: tweak` end with step 5 too, all of it: the commit is refused unless the scenario was
green on exactly the code that was checked.

**What must hold.**

- The same URLs, with the parameters and query strings the old page reads.
- Every control, link, heading and form field of the old page, with the same role and the same accessible
  name in every language. The comparison matches on exactly that, so a renamed button reads as a removed one.
  Take the texts from the old translations; do not reword them.
- The same requests: the same calls while loading, and for every action the same method, path and body fields.
- The same validation, defaults, guards, redirects, confirmations and error handling.
- The same storage keys and value formats, languages and text direction ("Carry over" in the conventions).
- `freedom:` works as in restyle mode: free to move, not to remove. What would change what a user can do goes
  under "Suggestions needing a yes" and is not built.

**When something is missing.**

- A shared piece does not exist yet (a UI-kit component, a helper): build it inside your own files so that the
  page works, list it under "Foundation requests", and reply `NEEDS_SHARED` with a follow-up. A rebuilt page
  is committed only when it works, so leave no gap for later.
- A shared file is wrong and your own files cannot work around it (the API client, the session, the route
  table): reply `BLOCKED` with the file and the fault.
- A package is missing: never install one. Reply `BLOCKED` with its name and what it is for.
- `AUTH_EXPIRED` from the new app: run `scenario <page> --on old`. If that passes, the login is fine and the
  new app is not presenting it: fix that when the code is yours, else `BLOCKED` naming the shared file. If it
  fails with `AUTH_EXPIRED` too, the login has expired: `BLOCKED`.
- Every captured page needs a scenario; its commit is refused without a green one. For a page that only shows
  data, a `goto` and an `expect` of something that only the loaded data produces is enough.
- `capture: manual`: no capture, and a scenario only when merely opening the page changes nothing on the
  server.
- What the cut-over will need to know (an environment variable, a server rewrite, a build setting) goes under
  `## Cut-over notes` in your spec.

**`job: foundation`.** Build what "The foundation" lists for the part named in `request:`, on top of the
scaffold that is already in the new folder. The `source:` files show how the old app does it: the storage
keys, the API calls, the guards. No capture and no scenario: the check command must pass, and a verifier reads
your code. Every route path under `pages` in `.makeover/state.json` gets a route; a page that is not built yet
gets a placeholder with a heading and a link to the start page, because a page without any control cannot be
captured and the final comparison captures them all. Spec: `.makeover/specs/foundation.md`, with
`## Cut-over notes`.

## For the verifier

Your steps stay. This is what changes in them.

- **The code change.** `diff:` is mostly lines `new file, read it directly: <path>`: read those files. They
  have no old version, so "no change of logic" becomes a comparison with the old source, listed under `source`
  in the page's entry of `.makeover/state.json`.
- **Behaviour inventory.** For each entry of the spec's `## Behaviour inventory`, open the old file at the
  cited line and the new code. An entry the new code does not honour is a finding. So is a handler, condition,
  validator, guard or data call of the old files that the inventory leaves out: read the old files, not only
  the list.
- **Scenario.** `.makeover/scenarios/<page>.json` walks the page's main job, and the `.old.json` and
  `.new.json` beside it list the same `requests`. The script has already refused a commit without a green
  run. What it cannot judge is whether the scenario is worth anything: one that only opens a page whose job
  is to save something is a finding.
- **Screenshots.** Before is the old app, after is the new one: the same content and data in the new design.
  A column, field, badge or action that the old screenshot shows and the new one lacks is a finding, even when
  the scripts are silent: they compare roles and names, not every cell.
- **Findings.** `not-compared` is expected for a foundation and for a check-by-hand page: pass it with the
  reason "judged from the code". The rest as in your instructions.
- **Architecture.** A breach of its rules (a data call outside the API layer, literal user-facing text, a
  literal where a token exists, an older idiom) is a finding, with file and line.
- **Shared and approved things.** A page's change to a translation file only adds entries. A manifest or
  lockfile in a page's diff passes only when an `approved:` line names the package. A scenario that was cut
  back after a suggestion passes only with the `approved:` line for that suggestion.
- **`target: foundation`.** Judged from the code alone: no demo content left from the scaffold; the
  dependencies are the agreed ones ("New stack" in the conventions); tokens come from the design file; one
  API client; the session uses the old app's storage keys and value formats ("Carry over"); every language of
  the old app is there with the same texts; every route path in `.makeover/state.json` has a route; the spec
  has `## Cut-over notes`. Under "Not looked at": everything visual, since no page exists yet.
- **`job: sweep`.** A page whose `status` in `.makeover/state.json` is not `done` was not rebuilt (parked or
  left out). Its placeholder makes the comparison report everything on it as gone: list the page under "Not
  looked at" as not rebuilt, and leave those findings out of your verdict.

## Cut-over

Not done by the skill: replacing the old app is a deployment decision. The branch ends with both apps side by
side and the old one untouched. At Gate 6, collect every `## Cut-over notes` section from `.makeover/specs/`
and give the user one list. It usually covers: the build and deploy configuration; how the backend serves or
proxies the frontend; CORS and cookie settings for the final address; CI scripts that still point at the old
folder; environment variables; and removing the old folder once the new app is live.
