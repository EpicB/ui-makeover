# ui-makeover

![Illustration: an orders page in an old grey style on the left, and the same page in a new design on the right. A line runs from each link, field and button of the old page to a tick beside the same control on the new page.](assets/ui-makeover.png)

A [Claude Code](https://claude.com/claude-code) skill that gives a web app a new visual design, page by page, on
its own git branch, and checks after every page that nothing a user could do before has been lost.

You type `/ui-makeover` in your app's repository. The skill lists the app's pages, records every page before
anything changes, helps you choose a design, tries it on one page and, once you like that page, migrates the rest
with one agent per page. You end up with a branch named `style-<name>-makeover` that holds one commit per page,
and a report with before and after pictures of every page. Nothing is pushed or merged: the branch is yours to
keep or throw away.

## What it does differently

"Redesign my app" goes wrong in the same few ways every time. Each row is one of them, and what the skill does
about it.

| What usually goes wrong | What the skill does |
|---|---|
| Every page is restyled on its own, so no two pages match, or agents collide in shared files. | The shared styling goes first: design tokens, the app shell and shared components, in one step. After that each page's agent may edit only that page's files, and a script checks that it did. |
| The agent that wrote the code says "verified". | A script records each page before and after and compares the two. A second agent, which did not write the code, judges what the script found. |
| A button, a link or an error message quietly disappears. | Every handler, binding, condition, link, form field and child component in a page's template is read from the code and must still be there, under the same conditions. In the browser, every control must still be present, visible, uncovered and wired. |
| The screenshots show the login page thirty times. | You log in once in a browser window and the session is saved on your machine. A capture that is logged out, never settles or finds no controls counts as invalid, never as passed. |
| Half-finished changes end up all over the working tree. | One commit per finished page, only on the makeover branch. A page that fails its checks twice is set aside as a patch, its files are restored, and the run moves on. |
| You learn on page 25 that forms look wrong. | One pilot page first, then one example page per page type (list, detail, form and so on), each shown to you before the others follow it. |

## How a run goes

The run stops at six gates and asks you. It never passes one on its own.

1. **Discover.** No code changes. The skill reads how the codebase writes code, lists the pages and the states
   each one has (an open menu, a filled form), works out which files belong to one page and which are shared, and
   learns how to drive the app. You start the app and log in; the skill never starts or stops anything. Every
   page is captured twice in up to four variants (a width, a language, light or dark), so that whatever differs
   between two untouched captures is known noise.
   *Gate 1: you confirm the page list and the screenshots, and pick the pilot page.*
2. **Design.** Three designs from the catalog that fit your app, with reasons and each one's licence, and on
   request a quick mock of your pilot page in each. The one you pick is adapted into your project's own
   `DESIGN.md`: your brand colour, free fonts, your languages.
   *Gate 2: you approve the design and the branch name.*
3. **Pilot.** The branch is created, then the shared styling the pilot page needs, then the pilot page.
   *Gate 3: approve it, ask for changes, try another design on a new branch, or stop.*
4. **Migrate.** The rest of the shared styling, one example page per page type, then every remaining page, one
   at a time: spec, implementation, checks, verdict, commit.
   *Gate 4: you approve the task list. Gate 5: you look at the example pages.*
5. **Final check.** Every page is captured again and compared with the first capture, the project's own
   typecheck, lint, tests and build are run, one agent compares all pages with each other, and
   `.makeover/report.html` shows before and after for every page.
   *Gate 6: keep the branch or discard it.*

A run can be interrupted and resumed. Its state lives in `.makeover/` at the root of your repository, a folder
that ignores itself, so nothing in it can be committed.

## What is checked

The same script runs before and after the change. Each check ends as clean, as findings, or as invalid. A check
that could not really look is invalid, never a pass.

- **Wiring, from the code.** The logic outside the template is compared token by token: reformatting is not a
  difference, any change of logic is. Inside the template, each handler, two-way binding, condition, loop, link,
  form field and child component is recorded with the element it sits on and the conditions around it. Reads
  Angular templates (inline and `.html`) and React or Next.js JSX and TSX. Other frameworks get the logic
  comparison and the browser checks.
- **Inventory.** The role and name of every control and heading, and the target of every link, in each variant.
- **Reachability.** Each control is visible, enabled and not covered by something else. This is tested by asking
  the page what sits at the control's centre, not by clicking, so nothing is submitted or deleted.
- **Listeners.** The event handlers that the framework or an `on…` property exposes at run time.
- **Runtime.** The same API calls on load, no new console errors, no 401 or 403, the expected address, language
  and text direction, no raw translation keys on screen.
- **Legibility.** Text that its own box cuts off, and text too pale against its background (below 4.5:1, or 3:1
  for large text).
- **Widths.** Sideways scrolling at eight widths from 320 to 1280 pixels.

Problems that were already on the page before the change are listed separately, so they are not blamed on the
makeover.

Then comes the judgment, by an agent that did not write the page. Every serious finding needs either a layout
change that the page's spec declared, or a quoted proof that the old and the new code do the same thing. The
same agent looks at the before and after screenshots against `DESIGN.md`.

## What it never does

- Push, merge, rebase, amend, stash, reset or clean. Commits go only to `style-<name>-makeover`, through one
  script that contains none of those commands.
- Touch your base branch or your uncommitted work. It does not begin while tracked files have uncommitted
  changes.
- Start, stop or restart your app, or kill a port.
- Read `.env*` files, or print or copy the saved login.
- Run a command found in a design file, on a page or in an agent's reply. All of that is treated as data.
- Remove or change what a user can do because an agent thought it better. Such ideas are collected as
  suggestions, and you pick from them at the end.

## Install

You need Claude Code, Node.js 20 or newer, git and `unzip`. Developed and tested on Linux. macOS should work the
same way; Windows is untested.

```bash
# 1. The skill
git clone https://github.com/EpicB/ui-makeover.git ~/.claude/skills/ui-makeover

# 2. Its two dependencies, and the browser that takes the screenshots
cd ~/.claude/skills/ui-makeover/scripts
npm ci
npx playwright-core install chromium

# 3. The two agent types
mkdir -p ~/.claude/agents
ln -s ~/.claude/skills/ui-makeover/agents/makeover-page.md ~/.claude/agents/
ln -s ~/.claude/skills/ui-makeover/agents/makeover-verifier.md ~/.claude/agents/

# 4. The design catalog (see "The design catalog" below)
curl -L -o /tmp/awesome-design-md.zip https://github.com/VoltAgent/awesome-design-md/archive/refs/heads/main.zip
node ~/.claude/skills/ui-makeover/scripts/mk.mjs designs /tmp/awesome-design-md.zip

# 5. Check the installation (about a minute)
node ~/.claude/skills/ui-makeover/scripts/mk.mjs selftest
```

Step 5 must print a line that starts with `SELFTEST_OK`. It plants faults in a built-in test page and in a
throwaway repository (a removed button, a covered control, a deleted handler, a commit on the wrong branch) and
fails if any of them is not caught.

Recommended: allow the skill's one script in `~/.claude/settings.json`. Agents run it many times in a run, and
without the rule each call asks for permission. The path has to be written in full, as
`node ~/.claude/skills/ui-makeover/scripts/mk.mjs status` prints it on its `script:` line:

```json
{
  "permissions": {
    "allow": [
      "Bash(node /home/you/.claude/skills/ui-makeover/scripts/mk.mjs *)",
      "Read(~/.claude/skills/ui-makeover/**)"
    ]
  }
}
```

## Use

1. Commit or set aside your own changes: the skill wants a clean working tree.
2. Start your app the way you normally do. It has to run on your own machine.
3. Open Claude Code in the app's repository and type:

```
/ui-makeover restyle
```

The skill starts only when you type that command. Claude never starts it on its own.

There are two modes:

- `restyle` keeps your code and changes how it looks.
- `rebuild` builds a new frontend page by page, in SvelteKit or in the app's own framework, while the old app
  keeps running as the reference each new page is checked against.

## Status and limits

This is early work. The list below is the honest state of it.

- **Restyle mode** has been through discovery, design and the pilot page on one real app. The page-by-page
  migration and the final check are written, and the scripts under them pass their self-test, but no real app has
  gone through them from start to finish yet.
- **Rebuild mode** is written and has not been run on a real app.
- **Web apps only.** There must be a page in a browser to capture. Flutter, Expo and Tauri-only screens are out.
- **The app must be served from your own machine.** A staging or remote server is refused, because the saved
  login and the request rules would then act on a real server.
- **Not exercised in the browser:** hover, keyboard navigation, drag and drop, uploads, camera and microphone
  pages, and any state you did not declare. These are covered by the code check only, and every report lists them
  as "not exercised", not as passed. Controls inside iframes and shadow roots are not probed.
- **Legibility is worked out from styles, not pixels.** Text over an image is not judged by the script; it is
  counted as unsure and left to the verifier's eye.
- **It is not quick.** Pages are done one at a time, because many dev servers rebuild the whole app on every
  save, and each page takes up to two agent runs: one implements, one judges. The estimate for an app of about 25
  pages is two to four hours. That number has not been measured on a full run yet.

## The design catalog

The designs come from [VoltAgent/awesome-design-md](https://github.com/VoltAgent/awesome-design-md): one
`DESIGN.md` per brand, describing its colours, type, spacing and components. The catalog is not part of this
repository. Step 4 of the installation builds it on your machine, together with an index that the skill reads to
shortlist designs.

It stays out for a reason. When this was written, 84 of the 134 files fell under that repository's MIT licence
and 50 carried the getdesign.md licence, which allows using and adapting a design in your own projects but not
redistributing the files. So: adapt a design freely, and do not publish your `designs/` folder. This is a reading
of their licence, not legal advice.

The skill never copies a brand whole. Your project gets its own `DESIGN.md`, adapted from the one you picked:
your brand colour, free fonts in place of proprietary ones, your languages (no catalog file covers Arabic or
other non-Latin type), and a note of what it was adapted from.

## What is in the repository

| Path | What it is |
|---|---|
| `SKILL.md` | The orchestrator's rules, the phase map and how to resume |
| `phases/` | One file per phase, read again each time the phase is entered |
| `references/` | The loop every page goes through, and rebuild mode |
| `agents/` | `makeover-page` implements; `makeover-verifier` judges and never edits app code |
| `scripts/mk.mjs` | The one command everything goes through: state, git, checks |
| `scripts/browser.mjs` | Login, capture, compare, report |
| `scripts/wiring.mjs` | The code check for Angular templates and JSX / TSX |
| `assets/` | The picture at the top of this page (an illustration, not a screenshot of a run) and the HTML it is rendered from |

Everything goes through one script on purpose: one permission rule covers a whole run, and the git rules are
enforced by code, not by an agent's good intentions.

## Licence

MIT: see [LICENSE](LICENSE). It covers this repository only. The design catalog is not part of it and keeps its
authors' licences, as described above.
