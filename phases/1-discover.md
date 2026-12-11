# Phase 1: Discover

Nothing in the app changes in this phase. Its product is a set of files in `.makeover/` and a "before" capture
of every page, confirmed by the user at Gate 1. Every later verdict is a comparison with that capture, and it
can only be taken from the untouched app, so getting it right matters more than getting it fast.

**mk** is the `script:` line followed by a command, run alone (SKILL.md, "Start here every time"). `<skill>` is
the folder on the `skill:` line. Each step below has a step word. When you start a step, record its word with
`mk set '{"step":"<word>"}'`, folded into another `mk set` of that moment when there is one; after a resume,
`mk status` prints the word and you continue there.

Until Gate 1 is passed, create nothing outside `.makeover/`. A new file that git does not ignore counts as a
change, and the "before" capture is refused once anything has changed.

## 1. `discover`: scope, state, mode

1. **Scope.** The skill drives a browser, so it covers web apps that run in one. A Flutter, Expo / React Native
   or Tauri-only app has no browser page to capture: say so and stop.
2. **State.** Find the frontend's folder (the one with its `package.json`). Run `mk init`, or
   `mk init --app <folder>` when the frontend is not at the repository root; `<folder>` is relative to that root.

   | mk prints | What to do |
   |---|---|
   | `INIT_OK` | Go on. `untracked files left alone: n` counts files that were untracked before the run. They are the user's, and changing one later fails every ownership check. |
   | `INIT_OK`, `already started here` | A run exists. `mk status`, and continue where it says. |
   | `DIRTY` and paths | Tracked files have uncommitted changes. That is the user's work: ask them to commit or stash it (never do it for them), then `mk init` again. |
   | `NO_COMMITS`, `DETACHED` | Tell the user what the line says and stop. |

3. **Mode.** SKILL.md's "Mode asked for" line holds what the user typed. When it is empty, ask with
   AskUserQuestion: "Restyle the existing code (Recommended)", lower risk because the logic stays where it is
   and scripts can show that it did; or "Rebuild the frontend page by page", a new frontend beside the old one
   with the old app as the reference. Record it: `mk set '{"mode":"restyle","step":"conventions"}'`. For a
   rebuild write `"mode":"rebuild"` (the target is chosen at Gate 1) and read `<skill>/references/rebuild.md`
   now: it says what changes in this phase.

## 2. `conventions`: how this codebase writes code

Write `.makeover/conventions.md`. Every agent reads it before touching a file, and it is the only way the
app's rules reach them, so quote rather than paraphrase, and keep it to about 150 lines. It holds:

- **Rules**: what the rule files say about writing UI code, quoted with their paths (`CLAUDE.md`, `AGENTS.md`,
  `.cursor/rules`, `CONTRIBUTING`, the lint and format configuration).
- **Stack**: framework and versions; how components are written (inline or separate templates, signals, hooks);
  how state is held and data is fetched.
- **Styling**: the mechanism (utility classes, CSS modules, a component library's theme); where tokens live; how
  dark mode is switched; how right-to-left is handled.
- **Component library**: which one, how it is themed, which of its components the app uses.
- **Naming and layout**: file names, folder structure, component or selector names.
- **Translations**: the mechanism, how a key is added in every language, and what a missing key looks like on
  screen.
- **Excerpts**: a typical list page, a form and a shared component, 10 to 20 real lines each, with paths.
- **Commands**: typecheck, lint, format check, tests and build, in their non-fixing variants.
- **Shared files**: every file more than one page uses for its look, with paths: tokens, global styles, the
  shell or shells, shared components, the theme preset. This list becomes `foundation.files` in phase 3.

Do not read `.env*` files. Start scripts and seed files sometimes hold credentials: keep them out of this file,
out of the state and out of every prompt.

## 3. `pages`: the page list

A page is one component file together with every URL that shows it. Find the pages from the router and write
`.makeover/pages.json`:

```json
{ "pages": {
  "orders": { "type": "list", "owns": ["web/src/app/orders/orders.ts"],
    "routes": [{ "path": "/orders" }, { "path": "/orders", "storage": { "orders_view": "cards" } },
      { "path": "/orders", "name": "filters open",
        "steps": [{ "click": { "role": "button", "name": "Filters" } }, { "expect": { "role": "dialog" } }] }] },
  "order-detail": { "type": "detail", "owns": ["web/src/app/orders/detail/"], "routes": [{ "path": "/orders/1042" }] },
  "checkout": { "type": "form", "owns": ["web/src/app/checkout.ts"], "routes": [{ "path": "/checkout" }],
    "capture": "manual" }
} }
```

- **The id**: letters, digits, `-` and `_`. Not `foundation`, `all` or `sweep`.
- **`type`**: `list`, `detail`, `form`, `dashboard`, `auth`, `settings`, or another word that fits. Pages of one
  type follow one example page later, so type a page by what it looks like, not by where it sits in the menu.
- **`routes`**: real URLs, with a sample value in place of every parameter; a query string is fine. A view the
  app remembers (table or cards) is a second entry with the `storage` keys that select it. `"variants": [names]`
  limits an entry to some variants. `"expect": { "path", "dir", "lang" }` says where a route is meant to end
  when that is not its own path (a deliberate redirect), or that the page forces its own direction or language.
  When you have no real value for a parameter yet, give the page an empty `routes` list and fill it in step 4.
- **Page states**: a `routes` entry with a `name` and `steps` is a page state: something a user meets on this
  page that is not on screen when it loads. A dialog or drawer with a form in it, each tab of a tab set, an open
  menu, a bar that appears after scrolling, the empty result of a search. Loading alone never shows these, so
  without an entry they are restyled unseen and compared in the code only. The steps run on the freshly loaded
  page, and the state is pictured at window size: what the window shows, not the whole page.
  - Declare them now, from the page's code. A state gets a "before" only in this phase; one declared later is
    checked without one (`references/loop.md`, "A state or a variant declared later").
  - Put state entries after the page's other entries. A shot is named after its entry's place in the list, so
    an entry inserted in the middle renames every shot behind it.
  - Steps: `{ "click": T }`, `{ "hover": T }`, `{ "scroll": 600 }` (pixels from the top, `"bottom"`, or a `T`),
    `{ "press": "Escape" }`, `{ "fill": { "role": "searchbox", "name": "Search", "value": "zzz" } }` for a
    search or filter box, and `{ "expect": … }` with `{ "text" }`, `{ "role", "name" }` or `{ "url" }`. `T` is
    `{ "role", "name" }` or `{ "text" }`: the control's role and accessible name, or its text, matched exactly.
    Never a CSS selector: class names are what a restyle changes. No `goto`: another URL is another entry.
  - Steps only open or reveal. Never one that saves, sends, deletes or confirms, and never one that logs out or
    follows a link whose loading alone does something: a write is stopped by `requests` (step 4), but a GET
    always reaches the server.
  - End with an `expect` that holds only once the state is there (a dialog, a heading, a text). A click that
    did nothing then makes the capture `INVALID` instead of picturing the wrong thing.
  - Names differ per language. Limit an entry to one language's variants with `variants`, and give the other
    language its own entry when the state matters there too.
  - Keep to what a user would miss: about five states a page. Not every accordion row, no tooltips. The rest go
    into the page's spec under "States" and are checked in the code.
- **`owns`**: the files only this page uses, relative to the repository root; an entry ending in `/` is a whole
  folder. Decide by imports: a file imported by one page's component tree belongs to that page (a dialog only
  one page opens is that page's); a file imported by two or more is shared and belongs to the foundation. Two
  routed components in one file are one page, because a file has one owner. No path may be on two lists.
- **`"capture": "manual"`** marks a page "check by hand": one that cannot be captured safely or meaningfully. A
  page that acts when it is opened (a payment callback, a one-time link, a logout URL), a camera or microphone
  page, a view that neither a URL nor declared steps reach. Such a page is still restyled and its code is still
  compared; the scripts just never open it, and the report lists it for the user's eyes.

Every capture runs with the saved login. A page meant for logged-out visitors that redirects when a login
exists can be tried with a route `storage` entry that blanks the login key (`"storage": { "app_token": "" }`
works when the app only tests the token for truth). When that does not hold it, mark the page check by hand.

Load the list with `mk set @.makeover/pages.json` (it prints `SET_OK pages`). Loading again merges, so a page
taken out of the file stays in the state: remove it with `mk set '{"pages":{"<id>":null}}'`.

## 4. `profile`: how the app is run and captured

Write `.makeover/profile.json` and load it with `mk set @.makeover/profile.json`. Take key names and values
from the code: a guessed storage key gives captures in the wrong language that look fine.

```json
{ "profile": {
  "start": { "by": "user", "command": "npm run dev" },
  "appUrl": "http://localhost:4200",
  "authKeys": ["app_token"],
  "check": { "devLog": ".makeover/dev.log" },
  "canary": { "url": "/orders", "selector": "table tbody tr" },
  "variants": [
    { "name": "en-light-desktop", "viewport": [1440, 900], "colorScheme": "light",
      "storage": { "lang": "en", "theme": "light" }, "dir": "ltr", "lang": "en" },
    { "name": "ar-dark-phone", "viewport": [390, 844], "colorScheme": "dark",
      "storage": { "lang": "ar", "theme": "dark" }, "dir": "rtl", "lang": "ar" }
  ],
  "requests": { "POST /api/**/search": "allow", "POST /api/orders/*/view": "block", "GET /api/notifications/poll": "ignore" },
  "appendOnly": ["web/src/app/core/i18n.ts"],
  "wiring": { "review": ["**/app.config.ts"] },
  "finalChecks": ["npm --prefix web run typecheck", "npm --prefix web run lint", "npm --prefix web run build"]
} }
```

| Key | What it holds |
|---|---|
| `start` | The command the user runs to start the app. It is shown to them when nothing answers; the skill never runs it. |
| `appUrl` | Where the app answers. This computer only (`localhost`, `127.0.0.1`): the scripts refuse to drive anything else. |
| `apiOrigins` | Only when the API answers on another origin than the page (another port): those origins, also on this computer. Their requests then count as the app's. |
| `authKeys` | The localStorage keys whose presence means "logged in"; `mk login` saves the session as soon as they exist. An app that logs in with cookies leaves this out, and the user closes the login window once they are in. |
| `check` | How to tell that the app built after an edit. See below. |
| `canary` | A logged-in page that shows real data, and a `selector` that exists only once the data arrived. It is tested before every capture run: that is what tells a working app from thirty screenshots of an error. |
| `variants` | At most four. A variant is one width, one language, and light or dark. Choose them so that every value appears and the pairs are mixed: two languages, dark mode and two widths give A light desktop, B dark desktop, A dark phone, B light phone. `storage` holds the keys that select language and theme; `colorScheme` is what the browser reports as the system's preference. A language or theme that no stored key selects (the page keeps it in memory and only a click sets it) gets `steps` instead, which run after every load of that variant, on every page: `"steps": [{ "click": { "role": "button", "name": "Switch language" } }]`. An app with two languages always has both among its variants: a layout that holds left-to-right says nothing about right-to-left. `dir` and `lang` are what `<html>` must end up with, so a variant that did not apply makes the capture invalid instead of passing; always give them for a language reached by steps. One language and no dark mode: desktop, phone, and a tablet width (`[820, 1180]`) in a spare slot, because the `widths` check below measures and takes no pictures. Names use letters, digits, `-` and `_`. |
| `requests` | What a page may send during a capture. See below. |
| `appendOnly` | Exact paths of files every page agent may add lines to but never change: usually the translation dictionary. |
| `wiring.review` | Globs, relative to the repository root (`**/name` works), of files where a restyle legitimately changes code, such as a component library's theme preset. Their hard findings reach the verifier as review findings. `wiring.presentational` lists extra attribute names that only style, when the component library has its own. |
| `finalChecks` | The project's typecheck, lint, tests and build, in non-fixing variants, for phase 5. |
| `rawKeyPattern` | Only when translation keys do not look like `word.word`: a pattern for what an untranslated key looks like on screen. |
| `clock` | Leave it out: every capture then starts at one pinned instant, so dates and "3 minutes ago" do not differ between before and after. Set it to `false` before the first capture only when the app misbehaves under a pinned clock (a token-expiry check in the browser, a countdown). |
| `widths` | Leave it out: every URL is then also measured for sideways scrolling at 320, 360, 480, 600, 768, 820, 1024 and 1280 px, once, in its first variant. It only measures: no pictures are taken at those widths. A list replaces these widths; `[]` turns the check off. |
| `contrast` | Leave it out: every text is then checked against 4.5:1 (3:1 for large text), worked out from the styles. A number sets another minimum and `0` turns the check off; change it only with the user's yes. |

**`check`.** There are two kinds of dev server:

- One that rebuilds the whole app on every save and prints a line when it has finished (Angular CLI, webpack in
  watch mode). Give `check.devLog`, the file its output is written to; mk reads it and answers `BUILD_GREEN`,
  `BUILD_RED` or `BUILD_STALE`. The defaults fit the Angular CLI; for another server set `check.ok`,
  `check.fail` and `check.busy` to patterns for its "finished", "failed" and "rebuilding" lines. The log must be
  a `.log`, `.out` or `.txt` file inside the repository, at a path git ignores (`.makeover/dev.log`, or a folder
  the repository already ignores): a log git can see reads as a changed file and fails every check. When the
  user's start command writes no log, ask them to start the dev server with its output also written to such
  a file.
- One that compiles each page on demand (Vite, Next.js, SvelteKit). There is no finished line to trust. Leave
  `devLog` out and give `check.cmd`, the project's own typecheck or build command. mk never runs it: `mk check`
  prints `NO_CHECK`, and whoever asked runs the command.

Write `check.cmd` and every `finalChecks` entry so that it runs from the repository root without `cd`
(`npm --prefix web run check`). A command joined to `cd` is covered by no permission rule and stops the run
for a prompt each time.

**`requests`.** GET requests always pass. Every other request a page sends during a capture (while it loads,
and through the declared steps) has to be classified, because blocking them all blanks any page that loads its
data with POST, and letting them all through changes the user's data on every capture:

- `allow`: it only reads (a search or a list done with POST). It reaches the server.
- `block`: it writes something, however small: a view counter, "mark as read", an audit row. It is stopped, the
  same before and after, so the comparison stays fair.
- `ignore`: a poll or a stream that never finishes. It is not waited for and not compared.

A rule is `"METHOD /path": "action"`. `*` stands for one path segment, `**` for anything, and the method may be
`*`. Rules are tried in the order written and the first match wins, so put the specific ones first. A request
no rule covers makes the capture `INVALID` instead of being guessed at. Start from what the code shows, and
let the test capture below find the rest.

Then, in this order:

1. **The user starts the app.** Show them `start.command`. Never run it: a stack's start script may kill
   whatever holds its ports.
2. **Login.** `mk login` opens a browser window at `appUrl`. The user logs in by hand, with an account that can
   see every page. Never ask for credentials, type them, or take them from a script or a seed file. `LOGIN_OK`
   means the session is saved in `.makeover/auth.json`, which you never read. `NO_BROWSER` names a command that
   downloads the pinned browser: run it only with the user's yes. An app without a login skips this step.
3. **A test capture.** `mk capture <a list page> --into baseline`. The first try usually prints `INVALID` with
   reasons, and each reason says what the profile or the page list lacks:

   | Reason | What to do |
   |---|---|
   | `unclassified METHOD /path during the capture` | Read the code that sends it, and the backend handler when it is in the repository, then classify it. In doubt, `block`, and tell the user at Gate 1. Backend not in the repository: ask the user. The reason shows ids as `:id`, but rules match the real path: write `*` there (`POST /api/orders/*/view`). When a declared step sent it, the step does more than reveal: change the step. |
   | `capture failed: step N of M failed (…)` | The control that step names is not there under exactly that role and name in that variant's language, or something covers it. Read the screenshot and the code, then correct the step, or limit the entry to the variants it fits. |
   | `ended on <path>, expected <path>` | A wrong sample id, an account without the role, a page for logged-out visitors, or a deliberate redirect (then set the route's `expect.path`). |
   | `direction is …`, `language is …` | The variant's `storage` keys or values are wrong, or the page forces its own (then set the route's `expect.dir` or `expect.lang`). |
   | `the page never settled`, `still waiting for …` | A poll or a stream. Classify it `ignore`, or mark the page check by hand. |
   | `… was answered 401` or `403` | The login expired (`mk login` again), or the account may not see this page. |
   | `no controls found on the page` | Read the screenshot. An error page or an empty shell means the app or its data is not ready. |
   | `readiness check on <url> failed` | The canary's URL or selector is wrong, or the app has no data. |

   After each fix, load the changed file again and capture again. `STACK_DOWN`, `AUTH_MISSING` and `BUILD_STALE`
   are the user's to fix: ask and wait.
4. **Sample ids.** The facts file beside each screenshot (same name, ending `.json`) lists every link with its
   `url`. Search a list page's facts file for the URLs of its detail pages and take a real id from there; when
   none is to be found, ask the user. Complete the page list and load it again.

## 5. `baseline`: every page, twice

1. With no dev log configured, nothing checks the build before a capture: run `profile.check.cmd` once yourself,
   so that the "before" is not taken from a broken build.
2. `mk capture --all --into baseline`. It prints `CAPTURED <n>`.
3. `mk capture --all --into baseline2`: the untouched app a second time. Whatever differs between the two
   (clocks, random ids, rotating content) is noise and is never reported later. `UNSTABLE <pages>` means more
   than a quarter of what those pages show differs between two captures: find the poll or the random content,
   classify its request `ignore` or mark the page check by hand, then capture that page again into `baseline`
   and after it into `baseline2`.
4. Look at a sample yourself (Read the `.png` files under `.makeover/captures/baseline/<page>/`): every type and
   every variant at least once, and every page state once. The right page, real data, the right language,
   direction and theme; not a login page, a spinner or an error; and for a state, the dialog, tab or bar its
   name promises. A tall page also has readable slices beside it (`<n>-<variant>.s1.png`, `.s2.png`, …): read
   those, because the full picture is scaled down too far to read. A wrong "before" is a wrong verdict on
   every later page.
5. `mk report` prints the path of `.makeover/report.html`: the "before" gallery for the user.

Once code has changed or a makeover commit exists, a "before" capture is refused (`REFUSED the "before" is only
captured from the untouched base commit`). So the page list has to be complete now: a page found later can only
be check by hand. A state or a variant can still be declared later for a page that has a "before", but it is
then checked without one: nothing shows what it looked like or did before the change.

## 6. `gate1`: the user confirms

Put in chat: a table of the pages (id, type, URLs, the page states declared for it, check by hand or not), the
variants, which requests are blocked and which of those you blocked in doubt, and what could not be captured
and why: a page, and also a state or a language you left out. A page that needs a blocked request's answer
looks emptier than in real use: say so where it applies.

Then one AskUserQuestion call. The user may see only the dialog, so each question stands on its own and names
the full path of `.makeover/report.html`:

1. Are the page list and the "before" screenshots right: the right pages, with real data? "Yes, they are right"
   or "No, something is wrong".
2. Which page is done first, as the pilot? Offer two to four candidates, each typical of a common type and
   none of them check by hand. A list page is usually the best pilot, because it exercises the shell, a table
   or cards, filters and buttons.
3. Rebuild mode only: what the frontend is rebuilt in. "A new SvelteKit app" or "The same framework, clean
   rebuild".

Record the answer before acting on it (`<date>` is today's date):

```
mk set '{"gates":{"1":{"at":"<date>","answer":"<their words, short>"}},"pilot":"<id>","phase":2,"step":"shortlist"}'
```

In rebuild mode add `"mode":"rebuild-sveltekit"` or `"mode":"rebuild-same"`. An answer with an apostrophe goes
through a file: write the JSON to `.makeover/gate.json` and load it with `mk set @.makeover/gate.json`.

"No, something is wrong": fix the list or the profile, capture the affected pages again into `baseline` and
then into `baseline2`, and ask again. Only a yes passes the gate.
