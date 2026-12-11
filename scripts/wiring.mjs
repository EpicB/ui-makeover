// wiring.mjs — static before/after check of a restyle.
//   1. logic:    everything outside the template, compared token by token (formatting is not a difference)
//   2. template: every handler, binding, condition, loop, field and mounted component, with where it sits
// Fails closed: whatever cannot be parsed is reported as invalid, never as "no findings".
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const selfRequire = createRequire(import.meta.url);

// ---------- small shared helpers (also used by mk.mjs and browser.mjs) ----------
export const glob = g => new RegExp('^' + g.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*\*\/?/g, '\0').replace(/\*/g, '[^/]*').replace(/\0/g, '.*') + '$');

/** Paths that differ from HEAD (repo-relative), minus `skip`. Read-only. */
export function changedPaths(root, skip = []) {
  const out = execFileSync('git', ['status', '--porcelain=v1', '-z', '--untracked-files=all'], { cwd: root, encoding: 'utf8', maxBuffer: 64 << 20 });
  const parts = out.split('\0'), res = [], no = new Set(skip);
  for (let i = 0; i < parts.length; i++) {
    const e = parts[i]; if (!e) continue;
    const xy = e.slice(0, 2);
    res.push({ path: e.slice(3), untracked: xy === '??', deleted: xy.includes('D') });
    if (xy[0] === 'R' || xy[0] === 'C') { const from = parts[++i]; if (xy[0] === 'R') res.push({ path: from, untracked: false, deleted: true }); }
  }
  return res.filter(c => !no.has(c.path));
}

const squash = s => String(s ?? '').replace(/\s+/g, '');
const one = s => String(s ?? '').replace(/\s+/g, ' ').trim();
const clip = (s, n) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
/** The expression with the text of every string removed; a template literal keeps only its ${…} parts. */
function maskStr(src) {
  src = String(src); let out = '', i = 0;
  const code = end => {
    for (let depth = 0; i < src.length;) {
      const c = src[i];
      if (c === "'" || c === '"') { for (i++; i < src.length && src[i] !== c; i += src[i] === '\\' ? 2 : 1); i++; out += '""'; }
      else if (c === '`') {
        out += '""';
        for (i++; i < src.length && src[i] !== '`';) {
          if (src[i] === '$' && src[i + 1] === '{') { i += 2; out += '+('; code('}'); out += ')'; }
          else i += src[i] === '\\' ? 2 : 1;
        }
        i++;
      } else if (c === end && !depth) { i++; return; }
      else { depth += c === '{' ? 1 : c === '}' ? -1 : 0; out += c; i++; }
    }
  };
  code();
  return out;
}
const WORDS = new Set('true false null undefined typeof void new in of instanceof this as'.split(' '));
/** Does the expression read anything, or is it only literals? */
const reads = e => /[A-Za-z_$]/.test(maskStr(e).replace(/\b(?:true|false|null|undefined)\b/g, ''));
/** What a styling expression depends on: the names it reads — not its strings, object keys or class-joining helpers.
 *  A restyle may change every class in `cn('a', busy && 'b')`; it may not change that it depends on `busy`. */
const deps = (e, skip = () => false) => [...new Set((maskStr(e).replace(/(?<=[{,]\s*)[\w$]+(?=\s*:)/g, '').match(/[A-Za-z_$][\w$]*(?:\s*\??\.\s*[A-Za-z_$][\w$]*)*/g) ?? [])
  .map(squash).filter(w => !WORDS.has(w) && !PRES_CALL.has(w) && !/^JSX\d+$/.test(w) && !skip(w)))].sort().join(',');
const presName = n => n.replace(/^(class|style)\..*/, '$1.*');      // the class in [class.x] is styling; that it is bound is not

// ---------- what counts as styling ----------
const CODE = /\.(?:[cm]?[jt]s|[jt]sx)$/i;
const SKIP = /\.(?:css|scss|sass|less|styl|svg|png|jpe?g|webp|avif|gif|ico|woff2?|ttf|otf|eot|mp4|webm|md|txt|map)$/i;
// Attribute / input names that only carry styling. Ignored when the value is a literal.
const PRES = new Set('class className style styleClass inputStyleClass panelStyleClass ngClass ngStyle variant size severity icon iconPos outlined text rounded raised plain fluid width height shape borderRadius sizes quality priority fill'.split(' '));
const isPres = (name, extra) => PRES.has(name) || /^(?:class|style)\./.test(name) || extra.has(name);
// Adding one of these changes behaviour even though nothing was removed.
const HARD_ADD = new Set(['disabled', 'hidden', 'inert', 'aria-hidden', 'attr.aria-hidden', 'type', 'key']);
// A string literal is styling when the declaration it belongs to is named like styling …
const PRES_NAME = /(?:class(?:es|name|list)?|styles?|styleclass|variant|severity|icon|size|colou?r|theme)$/i;
// … or when it is an argument of a class-joining helper.
const PRES_CALL = new Set(['cn', 'clsx', 'cva', 'cx', 'twMerge', 'twJoin', 'classNames', 'classnames']);
// [removed / changed / moved, added]
const TIERS = {
  event: ['hard', 'review'], twoway: ['hard', 'review'], flow: ['hard', 'review'], ref: ['hard', 'review'],
  key: ['hard', 'hard'], spread: ['hard', 'hard'], order: ['hard', 'hard'],
  bind: ['hard', 'review'], attr: ['hard', 'review'], text: ['hard', 'review'], mount: ['hard', 'review'],
  tag: ['review', 'ignored'], stext: ['review', 'ignored'],
};
const tierOf = (i, added) => i.pres ? (added ? 'ignored' : 'review')
  : added && HARD_ADD.has(i.name) && (i.kind === 'bind' || i.kind === 'attr' || i.kind === 'key')
    ? (i.leaf && /aria-hidden$/.test(i.name) ? 'review' : 'hard')    // aria-hidden on a new empty element is decoration
    : TIERS[i.kind][added ? 1 : 0];

// ---------- parsers: the app's own TypeScript and Angular compiler when it has them ----------
const tools = new Map();
async function toolsFor(appDir) {
  if (tools.has(appDir)) return tools.get(appDir);
  let ts, ng = null, req = null;
  try { req = createRequire(path.join(path.resolve(appDir), 'package.json')); } catch { /* no app dir */ }
  try { ts = (appDir && req) ? req('typescript') : selfRequire('typescript'); } catch { ts = selfRequire('typescript'); }
  try { if (appDir && req) ng = await import(pathToFileURL(req.resolve('@angular/compiler')).href); } catch { /* not an Angular app */ }
  const t = { ts, ng }; tools.set(appDir, t); return t;
}

// ---------- 1. logic: token stream of everything that is not template ----------
function analyse(ts, file, text, P) {
  const K = ts.SyntaxKind;
  const kind = /\.tsx$/i.test(file) ? ts.ScriptKind.TSX : /\.[cm]?ts$/i.test(file) ? ts.ScriptKind.TS : ts.ScriptKind.JSX;
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind);
  const line = n => sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1;
  const X = { ts, sf, toks: [], imports: new Set(), locals: new Map(), comps: [], jsx: [], css: [], invalid: [] };
  for (const d of (sf.parseDiagnostics ?? []).slice(0, 3)) X.invalid.push(`syntax error at line ${sf.getLineAndCharacterOfPosition(d.start).line + 1}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`);
  if (X.invalid.length) return X;

  let unit = 'stmt';
  const roots = new Map();
  const emit = (t, n, s = 0) => { if (t !== '') X.toks.push({ t, s, u: unit, line: line(n) }); };
  const lit = n => ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n);

  // 2 = styling literal (a change is ignored) · 1 = any other literal (a change is "review" when nothing else differs)
  const strTier = node => {
    const p0 = node.parent;
    if (ts.isBinaryExpression(p0) && /^(?:===?|!==?|in|instanceof)$/.test(p0.operatorToken.getText(sf))) return 1;
    if (ts.isCaseClause(p0) || ts.isElementAccessExpression(p0) || (ts.isPropertyAssignment(p0) && p0.name === node)) return 1;
    let crossed = false;
    for (let p = p0; p; p = p.parent) {
      if (ts.isCallExpression(p) || ts.isNewExpression(p)) { if (PRES_CALL.has(p.expression.getText(sf))) return 2; if (!crossed) return 1; }
      const named = (ts.isPropertyAssignment(p) || ts.isVariableDeclaration(p) || ts.isPropertyDeclaration(p) || ts.isMethodDeclaration(p) || ts.isFunctionDeclaration(p) || ts.isGetAccessorDeclaration(p)) && p.name;
      if (named) return PRES_NAME.test(p.name.getText(sf)) || P.has(p.name.getText(sf)) ? 2 : 1;
      if (ts.isArrowFunction(p) || ts.isFunctionExpression(p)) crossed = true;
    }
    return 1;
  };

  const importOf = n => {
    const m = n.moduleSpecifier.text, c = n.importClause, cssMod = /\.module\.\w+$/.test(m);
    if (!c) return void X.imports.add(`"${m}" (side effect)`);
    if (c.name) { X.imports.add(`default from "${m}"`); X.locals.set(c.name.text, m); if (cssMod) X.css.push({ id: c.name.text, module: m }); }
    const nb = c.namedBindings;
    if (nb && ts.isNamespaceImport(nb)) { X.imports.add(`* from "${m}"`); X.locals.set(nb.name.text, m); if (cssMod) X.css.push({ id: nb.name.text, module: m }); }
    else nb?.elements.forEach(e => { X.imports.add(`${(e.propertyName ?? e.name).text} from "${m}"`); X.locals.set(e.name.text, m); });
  };

  const hostItems = (obj, C) => {
    for (const p of obj.properties) {
      if (!ts.isPropertyAssignment(p)) { walk(p); continue; }
      const k = p.name.getText(sf).replace(/^['"`]|['"`]$/g, ''), val = lit(p.initializer) ? p.initializer.text : p.initializer.getText(sf);
      const ev = /^\((.+)\)$/.exec(k), bd = /^\[(.+)\]$/.exec(k);
      const base = { host: ':host', label: '', labels: [], ctx: [], line: line(p), show: one(val), expr: squash(val) };
      if (ev) C.host.push({ ...base, kind: 'event', name: ev[1] });
      else if (bd) { const pr = isPres(bd[1], P), d = pr && deps(val); if (!pr) C.host.push({ ...base, kind: 'bind', name: bd[1] }); else if (d) C.host.push({ ...base, kind: 'bind', name: presName(bd[1]), pres: true, expr: d }); }
      else if (!isPres(k, P)) C.host.push({ ...base, kind: 'attr', name: k });
    }
  };

  // @Component({...}): the template, styles, imports and host are read separately; everything else stays logic.
  const component = d => {
    const call = d.expression;
    if (!ts.isCallExpression(call) || call.expression.getText(sf) !== 'Component') return false;
    const obj = call.arguments[0];
    if (!obj || !ts.isObjectLiteralExpression(obj)) return false;
    const C = { name: d.parent?.name?.text ?? 'default', line: line(d), template: null, imports: new Set(), host: [] };
    emit('@Component({', d);
    for (const p of obj.properties) {
      const name = ts.isPropertyAssignment(p) ? p.name.getText(sf).replace(/['"]/g, '') : '', v = p.initializer;
      if (name === 'template') {
        emit('template:«template»', p);
        if (lit(v)) C.template = { text: v.text, line: line(v) };
        else X.invalid.push(`template of ${C.name} is not a plain string literal (line ${line(p)})`);
      } else if (name === 'styles') emit('styles:«css»', p);
      else if (name === 'imports' && ts.isArrayLiteralExpression(v)) { emit('imports:«set»', p); v.elements.forEach(e => C.imports.add(squash(e.getText(sf)))); }
      else if (name === 'host' && ts.isObjectLiteralExpression(v)) { emit('host:«items»', p); hostItems(v, C); }
      else walk(p);
    }
    emit('})', d);
    X.comps.push(C);
    return true;
  };

  const walk = n => {
    if (n.kind >= K.FirstJSDocNode && n.kind <= K.LastJSDocNode) return;
    if (n.kind === K.EndOfFileToken || n.kind === K.SemicolonToken) return;
    if (ts.isImportDeclaration(n)) return importOf(n);
    if (ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n) || ts.isJsxFragment(n)) {
      const i = (roots.get(unit) ?? 0) + 1; roots.set(unit, i);
      emit('<JSX>', n); X.jsx.push({ node: n, ctx: `${unit}#${i}` }); return;
    }
    if (ts.isDecorator(n) && component(n)) return;
    if (lit(n)) return emit(JSON.stringify(n.text), n, strTier(n));
    if (n.kind === K.TemplateHead || n.kind === K.TemplateMiddle || n.kind === K.TemplateTail) return emit('`' + JSON.stringify(n.text), n, strTier(n.parent.kind === K.TemplateSpan ? n.parent.parent : n.parent));
    const kids = n.getChildren(sf);
    if (!kids.length) return emit(n.getText(sf), n);
    kids.forEach(walk);
  };

  // Units: top-level statements and class members, so a finding names what changed.
  const stmtName = st => ts.isFunctionDeclaration(st) ? `function ${st.name?.text ?? 'default'}`
    : ts.isVariableStatement(st) ? `const ${st.declarationList.declarations.map(d => d.name.getText(sf)).join(',')}`
    : ts.isInterfaceDeclaration(st) || ts.isTypeAliasDeclaration(st) || ts.isEnumDeclaration(st) ? `type ${st.name.text}`
    : ts.isExportAssignment(st) ? 'export default' : 'stmt';
  for (const st of sf.statements) {
    if (ts.isClassDeclaration(st)) {
      const cn = st.name?.text ?? 'default';
      for (const c of st.getChildren(sf)) {
        if (c.kind === K.SyntaxList && st.members.length && c.pos === st.members.pos) {
          for (const m of st.members) { unit = `${cn}.${m.name ? m.name.getText(sf) : ts.isConstructorDeclaration(m) ? 'constructor' : 'block'}`; walk(m); }
        } else { unit = `class ${cn}`; walk(c); }
      }
    } else { unit = stmtName(st); walk(st); }
  }
  // formatting noise: a comma before a closing bracket
  X.toks = X.toks.filter((t, i, a) => !(t.t === ',' && /^[)\]}]$/.test(a[i + 1]?.t ?? '')));
  return X;
}

function logicDiff(b, a) {
  const group = toks => { const m = new Map(); for (const t of toks) { if (!m.has(t.u)) m.set(t.u, []); m.get(t.u).push(t); } return m; };
  const B = group(b), A = group(a), F = [];
  const full = t => (t.s === 2 ? '"…"' : t.t), mask = t => (t.s ? '"…"' : t.t);
  const same = (x, y, f) => x.length === y.length && x.every((t, i) => f(t) === f(y[i]));
  const show = ts => clip(ts.map(t => t.t).join(' '), 220);
  for (const [u, bt] of B) {
    const at = A.get(u);
    if (!at) { F.push({ tier: 'hard', kind: 'logic-removed', what: `${u} was removed`, lineBefore: bt[0].line }); continue; }
    if (same(bt, at, full)) continue;
    const strings = same(bt, at, mask);
    let i = 0; while (i < bt.length && i < at.length && full(bt[i]) === full(at[i])) i++;
    let j = 0; while (j < bt.length - i && j < at.length - i && full(bt[bt.length - 1 - j]) === full(at[at.length - 1 - j])) j++;
    F.push({
      tier: strings ? 'review' : 'hard', kind: strings ? 'string-changed' : 'logic-changed',
      what: `${u}: ${strings ? 'a string value changed' : 'the code changed'}`,
      before: show(bt.slice(i, bt.length - j)), after: show(at.slice(i, at.length - j)),
      line: (at[i] ?? at[at.length - 1]).line, lineBefore: (bt[i] ?? bt[bt.length - 1]).line,
    });
  }
  for (const [u, at] of A) if (!B.has(u)) F.push({ tier: 'review', kind: 'logic-added', what: `${u} was added`, line: at[0].line });
  return F;
}

// ---------- 2a. Angular templates (through the app's own compiler) ----------
const ICON = /^(?:pi|fa[srbl]?|bi|ri|mdi|ti|lucide|icon|material-icons)(?:-[\w-]+)?$/;
function ngItems(ng, tpl, base, P) {
  let parsed;
  try { parsed = ng.parseTemplate(tpl, 'template.html', {}); } catch (e) { return { error: String(e.message).split('\n')[0] }; }
  if (parsed.errors?.length) return { error: String(parsed.errors[0].msg ?? parsed.errors[0]).split('\n')[0] };
  const items = [], seen = new Set(), is = (n, C) => !!C && n instanceof C;
  const src = sp => (!sp ? '' : typeof sp.start === 'number' ? tpl.slice(sp.start, sp.end) : tpl.slice(sp.start.offset, sp.end.offset));
  const add = (n, kind, name, expr, el, ctx, more) => items.push({
    kind, name, expr: squash(expr), show: one(expr), host: el?.tag ?? '', label: el?.labels[0] ?? '', labels: el?.labels ?? [],
    hint: el?.hint ?? '', leaf: !!el?.leaf, ctx, line: base + (n.sourceSpan?.start?.line ?? 0), ...more,
  });
  const kidsOf = n => is(n, ng.TmplAstIfBlock) ? n.branches.flatMap(b => b.children)
    : is(n, ng.TmplAstSwitchBlock) ? (n.cases ?? n.groups ?? []).flatMap(c => c.children ?? [])
    : is(n, ng.TmplAstForLoopBlock) ? [...n.children, ...(n.empty?.children ?? [])]
    : is(n, ng.TmplAstDeferredBlock) ? [...n.children, ...(n.placeholder?.children ?? []), ...(n.loading?.children ?? []), ...(n.error?.children ?? [])]
    : n.children ?? [];
  const inp = (n, name) => { const i = (n.inputs ?? []).find(x => x.name === name); return i ? src(i.valueSpan) : ''; };

  // Everything that can tell two sibling elements apart, strongest first. Two elements are "the same one" when any of it agrees.
  const labelsOf = n => {
    const A = {}, I = {};
    for (const a of n.attributes ?? []) A[a.name] = a.value;
    for (const i of n.inputs ?? []) I[src(i.keySpan) || i.name] = src(i.valueSpan);
    const exprs = [], texts = []; let icon;
    const dig = c => {
      if (exprs.length > 8) return;
      if (is(c, ng.TmplAstBoundText)) exprs.push(...(c.value.ast?.expressions ?? []).map(e => src(e.sourceSpan)));
      else if (is(c, ng.TmplAstText)) { const t = one(c.value); if (t) texts.push(t); }
      else {
        if (!icon && (c.name === 'i' || c.name === 'svg' || c.name === 'span')) icon = ((c.attributes ?? []).find(a => a.name === 'class')?.value ?? '').split(/\s+/).filter(t => ICON.test(t)).join('.');
        kidsOf(c).forEach(dig);
      }
    };
    kidsOf(n).forEach(dig);
    return {
      labels: [...new Set([A.id && '#' + A.id, A.name, A.formControlName, I.formControlName, I.formControl, I.ngModel, I.label, A.label,
        A['aria-label'], I['attr.aria-label'], I.ariaLabel, ...exprs.slice(0, 8), ...texts.slice(0, 4), A.icon, I.icon, icon && 'icon:' + icon,
        A.title, I.title, A.placeholder, I.placeholder, A.routerLink, I.routerLink, A.href, A.pTooltip, I.pTooltip].filter(Boolean).map(squash))],
      hint: squash(`${A.class ?? ''}|${I.class ?? ''}|${I.ngClass ?? ''}`),     // only a tie-breaker between otherwise identical elements
    };
  };

  const bindings = (n, el, ctx) => {
    const two = new Set();
    for (const a of n.attributes ?? []) if (!/^i18n/.test(a.name) && !isPres(a.name, P)) add(a, 'attr', a.name, a.value ?? '', el, ctx);
    for (const i of n.inputs ?? []) {
      const name = src(i.keySpan) || i.name, e = src(i.valueSpan) || i.value?.source || '';
      if (i.type === ng.BindingType?.TwoWay) { two.add(i.name + 'Change'); add(i, 'twoway', name, e, el, ctx); }
      else if (isPres(name, P)) { const d = deps(e); if (d) add(i, 'bind', presName(name), d, el, ctx, { pres: true, show: `${name} ← ${d}` }); }
      else add(i, 'bind', name, e, el, ctx);
    }
    for (const o of n.outputs ?? []) {
      if ((ng.ParsedEventType && o.type === ng.ParsedEventType.TwoWay) || two.has(o.name)) continue;      // the other half of [(x)]
      add(o, 'event', (o.target ? o.target + ':' : '') + o.name, src(o.handlerSpan) || o.handler?.source || '', el, ctx);
    }
    for (const r of n.references ?? []) add(r, 'ref', r.name, r.value ?? '', el, ctx);
  };

  const walk = (list, ctx) => { for (const n of list ?? []) visit(n, ctx); };
  const element = (n, ctx) => {
    const tag = n.name ?? n.componentName ?? n.tagName ?? '?', kids = n.children ?? [], el = { tag, ...labelsOf(n), leaf: !kids.length };
    el.labels.forEach(l => seen.add(l));
    bindings(n, el, ctx);
    if (tag.includes('-') || /^[A-Z]/.test(tag)) add(n, kids.length ? 'tag' : 'mount', tag, '', null, ctx);
    const form = tag === 'form' ? squash(inp(n, 'formGroup') || n.references?.[0]?.name || (n.outputs ?? []).map(o => src(o.handlerSpan))[0] || '') : null;
    walk(kids, form == null ? ctx : [...ctx, 'form:' + form]);
  };
  const template = (n, ctx) => {
    if (n.templateAttrs?.length) {                                   // *ngIf / *ngFor / *anything on an element
      let inner = ctx;
      for (const a of n.templateAttrs) {
        const raw = a.value?.source ?? (typeof a.value === 'string' ? a.value : '');
        if (!raw && a.name === 'ngFor') continue;
        const nm = { ngIf: 'if', ngForOf: 'for', ngForTrackBy: 'track' }[a.name] ?? '*' + a.name;
        add(a, 'flow', nm, raw, null, inner);
        if (nm === 'if' || nm === 'for') inner = [...inner, `${nm}:${squash(raw)}`];
        else if (a === n.templateAttrs[0]) inner = [...inner, `*${a.name}:${squash(raw)}`];
      }
      return walk(n.children, inner);
    }
    bindings(n, { tag: n.tagName ?? 'ng-template', labels: [] }, ctx);
    const name = n.references?.[0]?.name ?? (n.attributes ?? []).find(a => a.name === 'pTemplate')?.value ?? '';
    walk(n.children, [...ctx, 'tpl:' + name]);
  };
  const visit = (n, ctx) => {
    if (is(n, ng.TmplAstText)) { const t = one(n.value); if (t) add(n, 'stext', '', t, null, ctx); }
    else if (is(n, ng.TmplAstBoundText)) for (const e of n.value.ast?.expressions ?? []) add(n, 'text', '', src(e.sourceSpan), null, ctx);
    else if (is(n, ng.TmplAstIfBlock)) {
      const prior = [];
      for (const b of n.branches) {
        const raw = b.expression ? src(b.expression.sourceSpan) + (b.expressionAlias ? '; as ' + b.expressionAlias.name : '') : '';
        const mine = [...ctx, ...prior.map(p => 'else:' + p)];
        add(b, 'flow', raw ? 'if' : 'else', raw, null, mine);
        walk(b.children, raw ? [...mine, 'if:' + squash(raw)] : mine);
        if (raw) prior.push(squash(raw));
      }
    } else if (is(n, ng.TmplAstForLoopBlock)) {
      const raw = src(n.expression.sourceSpan), inner = [...ctx, 'for:' + squash(raw)];
      add(n, 'flow', 'for', raw, null, ctx);
      if (n.trackBy) add(n, 'flow', 'track', src(n.trackBy.sourceSpan), null, inner);
      walk(n.children, inner);
      if (n.empty) { add(n.empty, 'flow', 'empty', raw, null, ctx); walk(n.empty.children, [...ctx, 'empty:' + squash(raw)]); }
    } else if (is(n, ng.TmplAstSwitchBlock)) {
      const raw = src(n.expression.sourceSpan), sw = 'switch:' + squash(raw);
      add(n, 'flow', 'switch', raw, null, ctx);
      for (const c of n.cases ?? n.groups ?? []) {
        const v = (c.cases ?? [c]).map(k => (k.expression ? squash(src(k.expression.sourceSpan)) : 'default')).join('|');
        add(c, 'flow', 'case', v, null, [...ctx, sw]);
        walk(c.children, [...ctx, `${sw}/case:${v}`]);
      }
    } else if (is(n, ng.TmplAstDeferredBlock)) {
      add(n, 'flow', 'defer', src(n.startSourceSpan).replace(/^@defer|\{$/g, ''), null, ctx);
      walk(n.children, [...ctx, 'defer']);
      for (const k of ['placeholder', 'loading', 'error']) if (n[k]) { add(n[k], 'flow', 'defer ' + k, '', null, ctx); walk(n[k].children, [...ctx, 'defer:' + k]); }
    } else if (is(n, ng.TmplAstLetDeclaration)) add(n, 'flow', 'let ' + n.name, src(n.value.sourceSpan), null, ctx);
    else if (is(n, ng.TmplAstContent)) { add(n, 'mount', 'ng-content', n.selector ?? '', null, ctx); walk(n.children, ctx); }
    else if (is(n, ng.TmplAstTemplate)) template(n, ctx);
    else if (is(n, ng.TmplAstIcu)) add(n, 'flow', 'icu', src(n.sourceSpan), null, ctx);
    else if (n.children || n.name) element(n, ctx);                  // elements, and selectorless components
    else add(n, 'flow', n.constructor?.name ?? 'node', src(n.sourceSpan), null, ctx);   // unknown node kind: still compared, as text
  };
  walk(parsed.nodes, []);
  return { items, seen };
}

// ---------- 2b. JSX / TSX (through the TypeScript parser) ----------
function jsxItems(X, P) {
  const { ts, sf } = X, items = [], used = new Set(), seen = new Set();
  const line = n => sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1;
  const isJsx = n => ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n) || ts.isJsxFragment(n);
  // styles.foo from a CSS module is a class name: mask it (and remember it for the dangling-class check)
  const cssRe = X.css.length ? new RegExp(`\\b(${X.css.map(c => c.id.replace(/\$/g, '\\$')).join('|')})(?:\\.([A-Za-z_$][\\w$]*)|\\[\\s*['"]([^'"]+)['"]\\s*\\])`, 'g') : null;
  const css = code => (cssRe ? code.replace(cssRe, (_, id, a, b) => { used.add(`${id}.${a ?? b}`); return `${id}.§`; }) : code);
  // Source of an expression with each nested JSX root replaced by <JSXn>: the code around markup, without the markup.
  // ponytail: comments inside an expression count as code; strip them here if that ever produces noise.
  const mask = expr => {
    const found = []; let out = '', pos = expr.getStart(sf);
    const visit = n => { if (isJsx(n)) { out += sf.text.slice(pos, n.getStart(sf)) + `<JSX${found.push(n)}>`; pos = n.end; } else ts.forEachChild(n, visit); };
    visit(expr);
    return { code: css(out + sf.text.slice(pos, expr.end)), found };
  };
  const add = (n, kind, name, expr, el, ctx, more) => items.push({
    kind, name, expr: squash(expr), show: one(expr), host: el?.tag ?? '', label: el?.labels[0] ?? '', labels: el?.labels ?? [],
    hint: el?.hint ?? '', leaf: !!el?.leaf, ctx, line: line(n), ...more,
  });
  const cssIds = new Set(X.css.map(c => c.id));
  // Icon components are styling: swapping one for another is not a wiring change.
  const isIcon = tag => /Icon$/.test(tag) || P.has(tag) || /icon|lucide|feather|phosphor|fontawesome/i.test(X.locals.get(tag.split('.')[0]) ?? '');
  const attrVal = a => !a.initializer ? { code: 'true', found: [] }
    : ts.isStringLiteral(a.initializer) ? { code: JSON.stringify(a.initializer.text), found: [] }
    : ts.isJsxExpression(a.initializer) ? (a.initializer.expression ? mask(a.initializer.expression) : { code: '', found: [] })
    : mask(a.initializer);
  const labelsOf = n => {
    const open = ts.isJsxElement(n) ? n.openingElement : n, A = {};
    for (const a of open.attributes.properties) if (ts.isJsxAttribute(a)) A[a.name.getText(sf)] = squash(attrVal(a).code).replace(/^"|"$/g, '');
    const exprs = [], texts = []; let icon;
    const dig = c => {
      if (exprs.length > 8) return;
      if (ts.isJsxText(c)) { const t = one(c.text); if (t) texts.push(squash(t)); }
      else if (ts.isJsxExpression(c)) { if (c.expression) { const m = mask(c.expression); if (m.found.length) m.found.forEach(dig); else exprs.push(squash(m.code)); } }
      else if (ts.isJsxElement(c) || ts.isJsxFragment(c)) c.children.forEach(dig);
      else if (ts.isJsxSelfClosingElement(c) && !icon) icon = 'icon:' + c.tagName.getText(sf);
    };
    if (ts.isJsxElement(n)) n.children.forEach(dig);
    return {
      labels: [...new Set([A.id && '#' + A.id, A.name, A.label, A['aria-label'], ...exprs.slice(0, 8), ...texts.slice(0, 4), icon, A.title, A.placeholder, A.href, A.alt].filter(Boolean))],
      hint: squash(open.attributes.properties.find(a => ts.isJsxAttribute(a) && /^class(?:Name)?$/.test(a.name.getText(sf)))?.initializer?.getText(sf) ?? ''),   // tie-breaker only
    };
  };
  const el = (n, ctx) => {
    if (ts.isJsxFragment(n)) return kids(n.children, ctx);
    const open = ts.isJsxElement(n) ? n.openingElement : n, tag = open.tagName.getText(sf), names = [], icon = isIcon(tag);
    const children = ts.isJsxElement(n) ? n.children : [];
    const real = children.some(c => (ts.isJsxText(c) ? c.text.trim() : !ts.isJsxExpression(c) || c.expression));
    const info = { tag, ...labelsOf(n), leaf: !real };
    info.labels.forEach(l => seen.add(l));
    let spread = false, form = '';
    for (const a of open.attributes.properties) {
      if (ts.isJsxSpreadAttribute(a)) { spread = true; names.push('...'); add(a, 'spread', '...', css(a.expression.getText(sf)), info, ctx); continue; }
      const name = a.name.getText(sf), v = attrVal(a), literal = !v.found.length && !reads(v.code);
      names.push(name);
      v.found.forEach((r, i) => el(r, [...ctx, `${name}=${squash(v.code)}#${i + 1}`]));
      if (/^on[A-Z]/.test(name)) { add(a, 'event', name, v.code, info, ctx); if (name === 'onSubmit') form = squash(v.code); }
      else if (name === 'key' || name === 'ref') add(a, name, name, v.code, info, ctx);
      else if (isPres(name, P) || (icon && literal && !/^(?:aria-|role$)/.test(name))) {
        const d = deps(v.code, w => cssIds.has(w.split('.')[0]));
        if (d) add(a, 'bind', name, d, info, ctx, { pres: true, show: `${name} ← ${d}` });
      } else { add(a, literal ? 'attr' : 'bind', name, v.code, info, ctx); if (name === 'action') form ||= squash(v.code); }
    }
    if (spread) add(open, 'order', 'attributes', names.join(' '), info, ctx);       // later attributes override a spread: order is behaviour
    if (/^[A-Z]|\./.test(tag)) add(open, real ? 'tag' : 'mount', tag, '', null, ctx, icon ? { pres: true } : {});
    kids(children, tag === 'form' ? [...ctx, 'form:' + form] : ctx);
  };
  const kids = (list, ctx) => {
    for (const c of list) {
      if (ts.isJsxText(c)) { const t = one(c.text); if (t) add(c, 'stext', '', t, null, ctx); }
      else if (ts.isJsxExpression(c)) {
        if (!c.expression) continue;
        const m = mask(c.expression);
        if (!m.found.length) { add(c, 'text', '', m.code, null, ctx); continue; }
        add(c, 'flow', '{}', m.code, null, ctx);                                     // e.g.  open && <JSX1>   ·   items.map(i => <JSX1>)
        m.found.forEach((r, i) => el(r, [...ctx, `${squash(m.code)}#${i + 1}`]));    // which slot of that code the markup sits in
      } else el(c, ctx);
    }
  };
  for (const r of X.jsx) el(r.node, [r.ctx]);
  return { items, used: [...used], seen };
}

// ---------- matching two item lists ----------
const describe = i => `${i.kind}${i.name ? ' ' + i.name : ''}${i.show ? ' = ' + clip(i.show, 100) : ''}${i.host ? ` on <${i.host}>` : ''}${i.label ? ` "${clip(i.label, 40)}"` : ''}${i.ctx.length ? ` · inside ${clip(i.ctx.join(' › '), 90)}` : ''}`;
const BOUND = new Set(['event', 'twoway', 'bind', 'attr', 'ref']);

export function match(before, after, seen = new Set(after.flatMap(i => i.labels))) {
  const B = [...before], A = [...after], F = [];
  F.ignored = 0;
  const K = (i, f) => f.map(k => (k === 'ctx' ? i.ctx.join(' › ') : i[k] ?? '')).join('\x01');
  const compat = (b, a) => !b.labels.length || !a.labels.length || b.labels.some(l => a.labels.includes(l));
  const out = (kind, tier, b, a, what, more) => (tier === 'ignored' ? F.ignored++
    : F.push({ tier, kind, what, before: b && describe(b), after: a && describe(a), line: a?.line, lineBefore: b?.line, ...more }));
  // When several candidates share a key, pair the most alike first, so the leftover is the one that really changed.
  const LEVELS = [(b, a) => a.label === b.label && a.hint === b.hint, (b, a) => a.label === b.label, compat, () => true];
  const pass = (fields, when, on) => {
    const pool = new Map();
    A.forEach((a, i) => { if (a && when(a)) { const k = K(a, fields); if (!pool.has(k)) pool.set(k, []); pool.get(k).push(i); } });
    for (const alike of LEVELS) B.forEach((b, bi) => {
      if (!b || !when(b)) return;
      const c = pool.get(K(b, fields)), at = c ? c.findIndex(i => alike(b, A[i])) : -1;
      if (at < 0) return;
      const ai = c.splice(at, 1)[0], a = A[ai]; B[bi] = null; A[ai] = null; on?.(b, a);
    });
  };
  const any = () => true, hardIfLost = i => !i.pres && i.kind !== 'tag' && TIERS[i.kind][0] === 'hard';

  pass(['kind', 'name', 'expr', 'host', 'label', 'ctx'], any);                                       // unchanged
  // Same binding on the same tag in the same place, but the element around it looks different.
  // If the element it used to sit on still exists, the binding moved (hard); otherwise that element was relabelled (review).
  pass(['kind', 'name', 'expr', 'host', 'ctx'], any, (b, a) => {
    if (compat(b, a)) return;
    const still = b.labels.some(l => seen.has(l));
    out('rebound', b.pres || !still ? 'review' : 'hard', b, a, still
      ? `${b.kind} ${b.name} = ${clip(b.show, 80)} moved from "${clip(b.label, 30)}" to a different element ("${clip(a.label, 30)}")`
      : `${b.kind} ${b.name} = ${clip(b.show, 80)}: the element it sits on changed its content ("${clip(b.label, 30)}" → "${clip(a.label, 30)}")`);
  });
  // Same expression in the same place, under another name or on another tag. Hard when two were exchanged,
  // or when the kind of binding changed (two-way → one-way, event → attribute).
  const re = [];
  pass(['expr', 'ctx'], i => BOUND.has(i.kind) && i.expr && !i.pres, (b, a) => re.push({ b, a }));
  for (const p of re) {
    const swapped = re.some(q => q !== p && q.b.kind === p.b.kind && q.b.name === p.b.name && q.b.host === p.a.host && q.a.host === p.b.host);
    out('rebound', swapped || p.b.kind !== p.a.kind ? 'hard' : 'review', p.b, p.a,
      `${clip(p.b.show, 80)} ${swapped ? 'was swapped' : 'moved'} from ${p.b.kind} ${p.b.name} on <${p.b.host}> to ${p.a.kind} ${p.a.name} on <${p.a.host}>`);
  }

  // Same thing under another condition / loop / form. One changed condition moves everything inside it,
  // so these are reported once per changed condition, not once per item.
  const moved = new Map();
  pass(['kind', 'name', 'expr'], any, (b, a) => {
    if (b.kind === 'stext') return void F.ignored++;
    let i = 0; while (i < b.ctx.length && b.ctx[i] === a.ctx[i]) i++;
    const k = `${b.ctx[i] ?? ''}\x01${a.ctx[i] ?? ''}`;
    if (!moved.has(k)) moved.set(k, { n: 0, tier: 'review', ex: [], b, a, from: b.ctx[i], to: a.ctx[i] });
    const g = moved.get(k), hard = hardIfLost(b);
    g.n++;
    if (hard && g.tier !== 'hard') Object.assign(g, { tier: 'hard', b, a });
    g.ex[hard ? 'unshift' : 'push'](`${b.kind} ${b.name}${b.show ? ' = ' + clip(b.show, 50) : ''}`);
  });
  for (const g of moved.values()) {
    const where = !g.to ? `no longer inside [${clip(g.from, 90)}]` : !g.from ? `now inside [${clip(g.to, 90)}]` : `now under [${clip(g.to, 90)}] instead of [${clip(g.from, 90)}]`;
    out('context-changed', g.tier, g.b, g.a, `${g.n} thing${g.n > 1 ? 's' : ''} ${where}: ${g.ex.slice(0, 4).join('; ')}${g.n > 4 ? '; …' : ''}`, { count: g.n });
  }

  pass(['kind', 'name', 'host', 'label', 'ctx'], i => !['stext', 'tag', 'mount'].includes(i.kind), (b, a) =>   // same place, other expression
    out('changed', b.pres ? 'review' : TIERS[b.kind][0], b, a, `${b.kind} ${b.name}${b.host ? ` on <${b.host}>` : ''}: ${clip(b.show, 80)} → ${clip(a.show, 80)}`));
  for (const b of B) if (b) out('removed', tierOf(b, false), b, null, `removed: ${describe(b)}`);
  for (const a of A) if (a) out('added', tierOf(a, true), null, a, `added: ${describe(a)}`);
  return F;
}

// ---------- tripwires: cheap counts over the raw text ----------
const HIDE = ['hidden', 'invisible', 'sr-only', 'not-sr-only', 'pointer-events-none', 'opacity-0'];
const count = (text, re) => (text.match(re) ?? []).length;
const PHYS = /(?<![\w-])(?:[\w[\]&>~.=-]+:)*-?(?:(?:m[lr]|p[lr]|left|right|rounded-[lr]|rounded-[tb][lr]|border-[lr]|scroll-[mp][lr])-[\w[]|text-(?:left|right)\b|float-(?:left|right)\b)/g;
function tripwires(before, after, rtl, F) {
  for (const t of HIDE) {
    const re = new RegExp(`(?<![\\w-])(?:[\\w[\\]&>~.=-]+:)*${t}(?![\\w-])`, 'g'), b = count(before, re), a = count(after, re);
    if (a !== b) F('review', 'tripwire', `"${t}" appears ${b}× before and ${a}× after — check nothing became invisible or unclickable`);
  }
  if (rtl) { const b = count(before, PHYS), a = count(after, PHYS); if (a > b) F('review', 'tripwire', `${a - b} more physical-direction utilities (ml-, pr-, left-, text-left …) — use the logical ones (ms-, pe-, start-, text-start) for right-to-left`); }
  if (squash(before) !== squash(after) && /\.(?:querySelector(?:All)?|closest|children|firstElementChild|lastElementChild|nextElementSibling|previousElementSibling|parentElement)\b/.test(after)) F('review', 'dom-dependent', 'this file reaches into the DOM (querySelector / closest / children …) — check it against the new markup');
}

// ---------- one file ----------
export async function compareFile({ file, before, after, appDir = '', profile = {}, sibling }) {
  const R = { findings: [], invalid: [], ignored: 0, items: 0 };
  const F = (tier, kind, what, more = {}) => (tier === 'ignored' ? R.ignored++ : R.findings.push({ tier, kind, what, file, ...more }));
  const take = (list, more = {}) => { R.ignored += list.ignored ?? 0; for (const f of list) R.findings.push({ ...f, file, ...more }); };
  if (before === after) return R;
  if (before == null) { F(SKIP.test(file) ? 'ignored' : 'review', 'new-file', 'new file'); return R; }
  if (after == null) { F(SKIP.test(file) ? 'review' : 'hard', 'file-deleted', 'file deleted'); return R; }
  if (SKIP.test(file)) { R.ignored++; return R; }
  const { ts, ng } = await toolsFor(appDir);
  const P = new Set(profile.wiring?.presentational ?? []);
  const rtl = (profile.variants ?? []).some(v => v.dir === 'rtl');
  const setDiff = (b, a, gone, isNew) => { for (const k of b) if (!a.has(k)) gone(k); for (const k of a) if (!b.has(k)) isNew(k); };
  const parse = (name, bt, at) => {
    const b = analyse(ts, name, bt, P), a = analyse(ts, name, at, P);
    for (const d of b.invalid) R.invalid.push(`${file} (before): ${d}`);
    for (const d of a.invalid) R.invalid.push(`${file} (after): ${d}`);
    return R.invalid.length ? null : { b, a };
  };

  if (CODE.test(file)) {
    const p = parse(file, before, after); if (!p) return R;
    const { b, a } = p;
    take(logicDiff(b.toks, a.toks));
    setDiff(b.imports, a.imports, k => F('review', 'import-removed', `import removed: ${k}`), () => R.ignored++);
    for (const cb of b.comps) {
      const ca = a.comps.find(c => c.name === cb.name); if (!ca) continue;                 // a removed class is already a logic finding
      setDiff(cb.imports, ca.imports, k => F('hard', 'ng-import-removed', `${cb.name}: "${k}" was removed from the decorator's imports — directives and pipes from it stop working without an error`, { line: ca.line }), () => R.ignored++);
      const ib = [...cb.host], ia = [...ca.host]; let seen;
      if (cb.template || ca.template) {
        if (!ng) { R.invalid.push(`${file}: no Angular compiler found from "${appDir}" — cannot read the template of ${cb.name}`); return R; }
        const tb = ngItems(ng, cb.template?.text ?? '', cb.template?.line ?? ca.line, P), ta = ngItems(ng, ca.template?.text ?? '', ca.template?.line ?? ca.line, P);
        if (tb.error || ta.error) { R.invalid.push(`${file}: template of ${cb.name} does not parse (${tb.error ? 'before' : 'after'}): ${tb.error ?? ta.error}`); return R; }
        ib.push(...tb.items); ia.push(...ta.items); seen = ta.seen;
      }
      R.items += ib.length;
      take(match(ib, ia, seen), { component: cb.name });
    }
    if (b.jsx.length || a.jsx.length) {
      const jb = jsxItems(b, P), ja = jsxItems(a, P);
      R.items += jb.items.length;
      take(match(jb.items, ja.items, ja.seen));
      for (const u of ja.used) {                                                           // styles.x must exist in the CSS module
        const [id, cls] = u.split('.'), mod = a.css.find(c => c.id === id)?.module, text = mod && sibling?.(mod);
        const kebab = cls.replace(/[A-Z]/g, m => '-' + m.toLowerCase());
        if (text != null && !new RegExp(`\\.(?:${cls}|${kebab})(?![\\w-])`).test(text)) F('review', 'dangling-class', `${id}.${cls} is used but ${mod} has no .${cls} rule`);
      }
    }
    tripwires(before, after, rtl, F);
  } else if (/\.html?$/i.test(file)) {
    if (!ng || /<html[\s>]|<!doctype/i.test(before + after)) F('review', 'file-changed', 'HTML file changed (not read as a component template)');
    else {
      const tb = ngItems(ng, before, 1, P), ta = ngItems(ng, after, 1, P);
      if (tb.error || ta.error) { R.invalid.push(`${file}: template does not parse (${tb.error ? 'before' : 'after'}): ${tb.error ?? ta.error}`); return R; }
      R.items += tb.items.length;
      take(match(tb.items, ta.items, ta.seen));
      tripwires(before, after, rtl, F);
    }
  } else if (/\.(?:svelte|vue)$/i.test(file)) {
    const script = t => [...t.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)].map(m => m[1]).join('\n;\n');
    const p = parse(file + '.ts', script(before), script(after)); if (!p) return R;
    take(logicDiff(p.b.toks, p.a.toks));
    tripwires(before, after, rtl, F);
    // ponytail: no template reader for Svelte / Vue yet — add one with the first such app; until then the browser checks carry it.
    F('review', 'template-not-checked', 'markup in this file is not statically checked (script compared; the browser checks still apply)');
  } else F('review', 'file-changed', 'non-code file changed');

  if ((profile.wiring?.review ?? []).some(g => glob(g).test(file))) for (const f of R.findings) if (f.tier === 'hard') { f.tier = 'review'; f.downgraded = 'profile.wiring.review'; }
  return R;
}

// ---------- a repository: base commit versus working tree ----------
export async function repo({ root, appDir = '', paths, profile = {}, base = 'HEAD' }) {
  const R = { tool: 'wiring', invalid: [], findings: [], ignored: 0, files: 0, items: 0 };
  const abs = appDir ? path.resolve(root, appDir) : root;
  const show = p => { try { return execFileSync('git', ['show', `${base}:${p}`], { cwd: root, encoding: 'utf8', maxBuffer: 64 << 20, stdio: ['ignore', 'pipe', 'ignore'] }); } catch { return null; } };
  const read = p => { try { return fs.readFileSync(path.join(root, p), 'utf8'); } catch { return null; } };
  for (const c of paths ?? changedPaths(root)) {
    R.files++;
    if ((profile.appendOnly ?? []).includes(c.path)) {                                       // shared file that pages may only add lines to
      const num = execFileSync('git', ['diff', '--numstat', base, '--', c.path], { cwd: root, encoding: 'utf8' }).trim().split(/\s+/);
      if (num[1] !== '0' && num[1] !== undefined) R.findings.push({ tier: 'hard', kind: 'append-only', file: c.path, what: `${num[1]} line(s) were removed or rewritten in an append-only file` });
      continue;
    }
    const r = await compareFile({
      file: c.path, before: c.untracked ? null : show(c.path), after: c.deleted ? null : read(c.path), appDir: abs, profile,
      sibling: rel => read(path.join(path.dirname(c.path), rel)),
    });
    R.invalid.push(...r.invalid); R.findings.push(...r.findings); R.ignored += r.ignored; R.items += r.items;
  }
  R.findings.forEach((f, i) => { f.id = `w${i + 1}`; f.tool = 'wiring'; });
  return R;
}

// ---------- selftest: planted faults that must be caught ----------
const NG = `import { Component, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { ButtonModule } from 'primeng/button';

@Component({
  selector: 'app-jobs',
  imports: [RouterLink, ButtonModule],
  host: { class: 'block p-4', '(window:resize)': 'onResize()' },
  template: \`
    <h1 class="text-xl">{{ t('jobs.title') }}</h1>
    @if (canEdit()) {
      <button class="btn" type="button" [disabled]="busy()" (click)="save()">{{ t('save') }}</button>
    }
    <button class="btn ghost" type="button" (click)="cancel()">{{ t('cancel') }}</button>
    <button class="btn ghost" type="button" (click)="reset()">{{ t('reset') }}</button>
    @for (job of jobs(); track job.id) {
      <a class="row" [routerLink]="['/jobs', job.id]">{{ job.title }}</a>
    } @empty { <p class="muted">{{ t('none') }}</p> }
  \`,
})
export class Jobs {
  busy = signal(false);
  rowClass = 'px-2 py-1';
  save() { this.api.save(1); }
  cancel() {}
  reset() {}
}
`;
const JSX = `import styles from './card.module.css';
import { cn } from '@/lib/cn';
export function Card({ items, onPick, busy, ...rest }) {
  const [open, setOpen] = useState(false);
  if (!items) return <Spinner />;
  return (
    <section className="p-4" {...rest}>
      <h2 className={styles.title}>Orders</h2>
      {open && <button type="button" className={cn('btn', busy && 'dim')} disabled={busy} onClick={() => setOpen(false)}>Close</button>}
      <button type="button" onClick={() => onPick(null)}>Reset</button>
      <button type="button" onClick={() => setOpen(true)}>Open</button>
      <ul>{items.map(i => <li key={i.id} onClick={() => onPick(i)}>{i.name}</li>)}</ul>
    </section>
  );
}
`;
const swap = (s, a, b) => s.replace(a, '\0').replace(b, a).replace('\0', b);
const CASES = [
  // [name, source, mutate, expectation(result) → true when right]
  ['ng: class-only change is clean', NG, s => s.replace('class="btn"', 'class="rounded-lg px-4"').replace("'block p-4'", "'grid gap-6'").replace("'px-2 py-1'", "'px-4 py-3'").replace('class="row"', 'class="card"'), r => !r.invalid.length && !r.findings.length],
  ['ng: reformatting is clean', NG, s => s.replace('[disabled]="busy()" (click)="save()"', '\n        [disabled]="busy( )"\n        (click)="save()"\n      ').replace("{{ t('save') }}", "{{t('save')}}").replace('save() { this.api.save(1); }', 'save() {\n    this.api.save( 1 )\n  }'), r => !r.invalid.length && !r.findings.length],
  ['ng: removed handler is hard', NG, s => s.replace(' (click)="save()"', ''), r => r.findings.some(f => f.tier === 'hard' && f.kind === 'removed' && /event click/.test(f.what))],
  ['ng: button hoisted out of @if is context-changed', NG, s => s.replace(/@if \(canEdit\(\)\) \{\s*(<button[^\n]*)\s*\}/, '$1\n    @if (canEdit()) { <i></i> }'), r => r.findings.some(f => f.tier === 'hard' && f.kind === 'context-changed' && /event click/.test(f.what))],
  ['ng: swapped handlers are rebound', NG, s => swap(s, '(click)="cancel()"', '(click)="reset()"'), r => r.findings.filter(f => f.tier === 'hard' && f.kind === 'rebound').length === 2],
  ['ng: disabled expression change is hard, class change beside it ignored', NG, s => s.replace('class="btn" type="button" [disabled]="busy()"', 'class="x" type="button" [disabled]="busy() || locked()"'), r => r.findings.length === 1 && r.findings[0].tier === 'hard' && r.findings[0].kind === 'changed'],
  ['ng: removed decorator import is hard', NG, s => s.replace('imports: [RouterLink, ButtonModule]', 'imports: [ButtonModule]'), r => r.findings.some(f => f.tier === 'hard' && f.kind === 'ng-import-removed')],
  ['ng: non-literal template is invalid', NG, s => s.replace(/template: `[\s\S]*?`,/, 'template: TPL,'), r => r.invalid.length > 0],
  ['ng: logic change is hard', NG, s => s.replace('this.api.save(1)', 'this.api.save(2)'), r => r.findings.some(f => f.tier === 'hard' && f.kind === 'logic-changed' && /Jobs\.save/.test(f.what))],
  ['ng: added [hidden] is hard', NG, s => s.replace('<a class="row"', '<a class="row" [hidden]="true"'), r => r.findings.some(f => f.tier === 'hard' && f.kind === 'added')],
  ['jsx: class-only change is clean', JSX, s => s.replace('className="p-4"', 'className="p-8 grid"').replace('styles.title', 'styles.heading').replace("cn('btn', busy && 'dim')", "cn('button', busy && 'opacity-50')"), r => !r.invalid.length && !r.findings.length],
  ['jsx: reformatting is clean', JSX, s => s.replace('<button type="button" onClick={() => onPick(null)}>Reset</button>', '<button\n        type="button"\n        onClick={() => onPick(null)}\n      >\n        Reset\n      </button>').replace('const [open, setOpen] = useState(false);', 'const [open, setOpen] =\n    useState(false)'), r => !r.invalid.length && !r.findings.length],
  ['jsx: removed handler is hard', JSX, s => s.replace(' onClick={() => onPick(null)}', ''), r => r.findings.some(f => f.tier === 'hard' && f.kind === 'removed' && /event onClick/.test(f.what))],
  ['jsx: button hoisted out of a condition is context-changed', JSX, s => s.replace('{open && <button', '<button').replace('Close</button>}', 'Close</button>'), r => r.findings.some(f => f.tier === 'hard' && f.kind === 'context-changed' && /event onClick/.test(f.what))],
  ['jsx: swapped handlers are rebound', JSX, s => swap(s, 'onClick={() => onPick(null)}', 'onClick={() => setOpen(true)}'), r => r.findings.filter(f => f.tier === 'hard' && f.kind === 'rebound').length === 2],
  ['jsx: disabled expression change is hard', JSX, s => s.replace('disabled={busy}', 'disabled={busy || open}'), r => r.findings.length === 1 && r.findings[0].tier === 'hard' && r.findings[0].kind === 'changed'],
  ['jsx: attribute moved across a spread is hard', JSX, s => s.replace('<section className="p-4" {...rest}>', '<section {...rest} className="p-4">'), r => r.findings.some(f => f.tier === 'hard' && /order attributes/.test(f.what))],
  ['jsx: logic change is hard', JSX, s => s.replace('useState(false)', 'useState(true)'), r => r.findings.some(f => f.tier === 'hard' && f.kind === 'logic-changed')],
];
export async function selftest(appDir = '') {
  const { ng } = await toolsFor(appDir), failed = [], notes = [];
  let ran = 0;
  for (const [name, source, mutate, expect] of CASES) {
    const isNg = name.startsWith('ng:');
    if (isNg && !ng) continue;
    const after = mutate(source);
    if (after === source) { failed.push(`${name} (the mutation did not apply)`); continue; }
    const r = await compareFile({ file: isNg ? 'jobs.ts' : 'Card.tsx', before: source, after, appDir });
    ran++;
    if (!expect(r)) failed.push(`${name} → ${JSON.stringify({ invalid: r.invalid, findings: r.findings.map(f => `${f.tier} ${f.kind}: ${f.what}`) })}`);
  }
  if (!ng) notes.push('Angular cases skipped: no Angular compiler (pass --app <an Angular app folder>)');
  return { ran, failed, notes };
}

// ---------- debug entry (read-only):  node wiring.mjs repo <root> [--app dir]  |  node wiring.mjs pair <before> <after> [--app dir]
if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [mode, x, y] = process.argv.slice(2), at = process.argv.indexOf('--app'), app = at > 0 ? process.argv[at + 1] : '';
  const r = mode === 'pair'
    ? await compareFile({ file: y, before: fs.readFileSync(x, 'utf8'), after: fs.readFileSync(y, 'utf8'), appDir: app })
    : await repo({ root: x, appDir: app });
  for (const i of r.invalid) console.log('INVALID', i);
  for (const f of r.findings) console.log(f.tier.toUpperCase().padEnd(6), `${f.file}:${f.line ?? f.lineBefore ?? ''}`, f.kind, '—', f.what, (f.before || f.after) && /^(logic|string)/.test(f.kind) ? `\n         before: ${f.before}\n         after:  ${f.after}` : '');
  console.log(`${r.invalid.length} invalid · ${r.findings.filter(f => f.tier === 'hard').length} hard · ${r.findings.filter(f => f.tier === 'review').length} review · ${r.ignored} ignored`);
  process.exitCode = r.invalid.length ? 2 : r.findings.length ? 1 : 0;
}
