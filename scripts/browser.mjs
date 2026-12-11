// browser.mjs — everything that needs a browser: login, capture, compare, report, scenario.
// Only mk.mjs calls it. Before and after must come from the same pinned browser build, so the system
// browser is never a fallback. Capture loads a page and looks. It clicks, types or scrolls only where the
// profile declares steps (a language switch, a page state), on a fresh page each time, with the request guard on.
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { glob } from './wiring.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PW = JSON.parse(fs.readFileSync(path.join(HERE, 'node_modules/playwright-core/package.json'), 'utf8')).version;
const RAW_KEY = '^[a-z][a-z0-9_]*(\\.[a-z0-9_]+)+$';
const bad = (verdict, msg) => Object.assign(new Error(msg), { verdict });
const readJson = (f, d = null) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
const writeJson = (f, o) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(o, null, 1)); };
const safe = s => String(s).replace(/[^\w-]/g, '_');
const url = u => { try { return new URL(u); } catch { return null; } };
const first = e => String(e?.message || e).split('\n')[0];
const trimSlash = p => p.replace(/\/+$/, '') || '/';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const quietly = p => p.catch(() => {});

/** /orders/123 and /orders/456 are the same place: ids become :id. */
export const normPath = p => p.split('/').map(s => (/^\d+$/.test(s) || /^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(s) || (s.length >= 16 && /\d/.test(s) && /^[\w-]+$/.test(s)) ? ':id' : s)).join('/');
// First line only: stack traces carry chunk names and line numbers that change with every build.
const normMsg = m => String(m).split('\n')[0].replace(/https?:\/\/[^\s'")]+/g, u => { const x = url(u); return x ? x.origin + normPath(x.pathname) : u; }).replace(/\d{4,}/g, '#').replace(/\s+/g, ' ').trim().slice(0, 300);
const hrefKey = (h, origin) => {
  const u = url(h); if (!u) return String(h).slice(0, 60);
  if (!/^https?:$/.test(u.protocol)) return u.protocol;
  const q = [...new Set(u.searchParams.keys())].sort().join('&');
  return (u.origin === origin ? '' : u.origin) + normPath(u.pathname) + (q ? '?' + q : '');
};

async function launch(headed = false) {
  const { chromium } = await import('playwright-core');
  const args = headed && process.env.WAYLAND_DISPLAY && !process.env.DISPLAY ? ['--ozone-platform=wayland'] : [];
  try { return await chromium.launch({ headless: !headed, args }); } catch (e) {
    throw bad('NO_BROWSER', /Executable doesn't exist/.test(e.message)
      ? "the pinned Chromium build is missing. From the skill's scripts folder run: npx playwright-core install chromium"
      : `the browser did not start: ${first(e)}`);
  }
}

async function pool(items, n, fn) {
  const out = []; let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (i < items.length) { const k = i++; out[k] = await fn(items[k]); } }));
  return out;
}

/** "METHOD /path/glob": "allow" | "block" | "ignore" → lookup by method and pathname. */
function policyOf(map = {}) {
  const rules = Object.entries(map).map(([k, action]) => { const m = /^(\S+)\s+(\S+)$/.exec(k.trim()); return m && { method: m[1].toUpperCase(), re: glob(m[2]), action }; }).filter(Boolean);
  return (method, pathname) => rules.find(r => (r.method === '*' || r.method === method) && r.re.test(pathname))?.action;
}

/**
 * A fresh, pinned context with one page and every recorder attached.
 * Requests: GET goes through. A non-GET to the app goes through only when the policy says "allow" (a read done with POST);
 * "block" is a known write at load; "ignore" is a poll or stream (not awaited, not recorded); anything unclassified is
 * blocked AND makes the capture invalid, so a page that needs it can never look like a pass.
 */
async function open(browser, { profile = {}, base, variant = {}, route = {}, auth, onWrite }) {
  const origin = new URL(base).origin, own = new Set([origin, ...(profile.apiOrigins || [])]), policy = policyOf(profile.requests);
  const [width, height] = variant.viewport || [1440, 900];
  const context = await browser.newContext({
    viewport: { width, height }, deviceScaleFactor: 1, colorScheme: variant.colorScheme || 'light', reducedMotion: 'reduce',
    serviceWorkers: 'block', ...(auth ? { storageState: auth } : {}), ...(variant.locale ? { locale: variant.locale } : {}),
  });
  // Every capture starts at the same pinned instant and time then runs normally. Not setFixedTime: a frozen Date
  // stalls every Date-based delay (lodash debounce, RxJS debounceTime), and a debounced first load would never happen.
  if (profile.clock) await context.clock.install({ time: new Date(profile.clock) });
  await context.addInitScript(({ origin, storage }) => {
    if (location.origin === origin) for (const [k, v] of Object.entries(storage)) try { localStorage.setItem(k, String(v)); } catch {}
    window.__mkMut = 0;
    new MutationObserver(m => { window.__mkMut += m.length; }).observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
  }, { origin, storage: { ...variant.storage, ...route.storage } });

  const snap = { api: [], blocked: [], websockets: [], dialogs: [], errors: { console: [], page: [], requests: [] }, invalid: [], auth: false };
  const pending = new Map(), mode = { dialog: 'dismiss' };
  const where = u => (u.origin === origin ? '' : u.origin) + normPath(u.pathname);
  await context.route('**/*', rt => {
    const rq = rt.request(), method = rq.method(), u = url(rq.url());
    if (!u || !/^https?:$/.test(u.protocol) || /^(GET|HEAD|OPTIONS)$/.test(method)) return quietly(rt.continue());
    const mine = own.has(u.origin), act = mine ? policy(method, u.pathname) : undefined, key = `${method} ${where(u)}`;
    if (onWrite) return onWrite(rt, { rq, method, u, mine, act, key });
    if (mine && act === 'allow') return quietly(rt.continue());
    if (!mine) snap.blocked.push({ key, cls: 'other-origin' });
    else if (act !== 'ignore') {
      snap.blocked.push({ key, cls: act === 'block' ? 'block' : 'unclassified' });
      if (act !== 'block') snap.invalid.push(`unclassified ${key} during the capture: add it to profile.requests as "allow" (it only reads) or "block" (it writes)`);
    }
    return quietly(rt.abort('blockedbyclient'));
  });

  const page = await context.newPage();
  const ignored = (rq, u) => own.has(u.origin) && policy(rq.method(), u.pathname) === 'ignore';
  page.on('request', rq => {
    const u = url(rq.url());
    if (!u || !own.has(u.origin) || !/^(fetch|xhr)$/.test(rq.resourceType()) || ignored(rq, u)) return;
    if (/^(GET|HEAD)$/.test(rq.method()) || policy(rq.method(), u.pathname) === 'allow') { const key = `${rq.method()} ${where(u)}`; snap.api.push(key); pending.set(rq, { key, at: Date.now() }); }
  });
  page.on('requestfinished', rq => pending.delete(rq));
  page.on('requestfailed', rq => {
    pending.delete(rq);
    const err = rq.failure()?.errorText || '', u = url(rq.url());
    if (!u || /ERR_BLOCKED_BY_CLIENT|ERR_ABORTED/.test(err) || ignored(rq, u)) return;
    snap.errors.requests.push(`${rq.method()} ${where(u)} failed (${err})`);
  });
  page.on('response', rs => {
    const st = rs.status(), rq = rs.request(), u = url(rs.url());
    if (st < 400 || !u || ignored(rq, u)) return;
    if (own.has(u.origin) && (st === 401 || st === 403)) {
      snap.auth = true;
      snap.invalid.push(`${rq.method()} ${where(u)} was answered ${st}: the login has expired, or (if this page always gets it) classify the request as "ignore"`);
    }
    snap.errors.requests.push(`${rq.method()} ${where(u)} → ${st}`);
  });
  page.on('console', m => { if (m.type() === 'error' && !/ERR_BLOCKED_BY_CLIENT/.test(m.text())) snap.errors.console.push(normMsg(m.text())); });
  page.on('pageerror', e => snap.errors.page.push(normMsg(e?.message || e)));
  page.on('websocket', ws => { const u = url(ws.url()); snap.websockets.push(u ? u.host + normPath(u.pathname) : 'websocket'); });
  page.on('dialog', d => { snap.dialogs.push(`${d.type()}: ${normMsg(d.message())}`); quietly(mode.dialog === 'accept' ? d.accept() : d.dismiss()); });
  return { context, page, snap, pending, origin, mode, size: [width, height] };
}

/**
 * Settled = two quiet polls in a row: no request in flight and no DOM change. Never `networkidle` (polling apps never idle).
 * ponytail: a page whose DOM never goes quiet is invalid → mark it capture: "manual"; add a per-page settle option when one needs it.
 */
async function settle(page, pending, cap = 10000) {
  const t0 = Date.now(); let last = -2, quiet = 0;
  while (quiet < 2 && Date.now() - t0 < cap) {
    await sleep(250);
    const mut = await page.evaluate(() => window.__mkMut ?? -1).catch(() => -1);            // a navigation in flight is not quiet
    const busy = [...pending.values()].some(p => Date.now() - p.at < 8000);                  // older than 8 s = a long poll; reported as pending instead
    quiet = !busy && mut >= 0 && mut === last ? quiet + 1 : 0; last = mut;
  }
  await page.evaluate(() => Promise.race([document.fonts.ready, new Promise(r => setTimeout(r, 3000))]).then(() => 1)).catch(() => {});
  return quiet >= 2;
}

// ---------- functions that run inside the page (self-contained: they are sent as text) ----------

function measure() {
  const d = document.documentElement; let grow = 0;
  for (const el of (document.body || d).querySelectorAll('*')) {                             // fullPage does not expand inner scrollers (h-dvh shells)
    const extra = el.scrollHeight - el.clientHeight;
    if (extra > 40 && !/^(TEXTAREA|SELECT)$/.test(el.tagName) && /auto|scroll/.test(getComputedStyle(el).overflowY)) grow = Math.max(grow, extra);
  }
  // ponytail: sideways overflow is measured on the document only; inside a clipped shell it shows up as an unreachable control instead.
  return { path: location.pathname, title: document.title, dir: d.getAttribute('dir') || getComputedStyle(d).direction, lang: d.lang || '', overflowX: Math.max(0, d.scrollWidth - d.clientWidth), grow };
}

function probe({ rawKey, max }) {
  const SEL = 'a[href],button,input:not([type=hidden]),select,textarea,summary,[role=button],[role=link],[role=tab],[role=menuitem],[role=menuitemcheckbox],[role=menuitemradio],[role=option],[role=checkbox],[role=radio],[role=switch],[role=combobox],[role=slider],[role=spinbutton],[role=textbox],[role=searchbox],[role=treeitem],[contenteditable=""],[contenteditable=true],[tabindex]:not([tabindex="-1"]),[onclick]';
  const EV = ['click', 'dblclick', 'mousedown', 'mouseup', 'pointerdown', 'pointerup', 'touchstart', 'touchend', 'contextmenu', 'keydown', 'keyup', 'keypress', 'input', 'change', 'submit', 'focus', 'blur', 'focusin', 'focusout', 'drop', 'dragstart', 'paste'];
  const CLICK = new Set(EV.slice(0, 9)), src = new Set(), txt = s => (s || '').replace(/\s+/g, ' ').trim();
  const vis = el => el.checkVisibility({ checkVisibilityCSS: true, visibilityProperty: true });
  const ngL = window.ng && typeof window.ng.getListeners === 'function' ? window.ng.getListeners : null;
  if (ngL) src.add('angular');
  // ponytail: only listeners a framework or an on* property exposes are seen; plain addEventListener is invisible.
  // Upgrade path: CDP DOMDebugger.getEventListeners per candidate.
  const listeners = el => {
    const ev = new Set(); let out = false;
    for (const e of EV) { if (typeof el['on' + e] === 'function') ev.add(e); if (el['__' + e]) { ev.add(e); src.add('svelte'); } }
    for (const k of Object.keys(el)) if (k.startsWith('__reactProps$')) { src.add('react'); const p = el[k] || {}; for (const n in p) if (/^on[A-Z]/.test(n) && typeof p[n] === 'function') ev.add(n.slice(2).toLowerCase()); }
    if (el._vei) { src.add('vue'); for (const n in el._vei) if (el._vei[n]) ev.add(n.replace(/^on/, '').toLowerCase()); }
    if (ngL) try { for (const l of ngL(el)) { ev.add(l.name); if (l.type === 'output') out = true; } } catch {}
    return { ev: [...ev].sort(), out };
  };
  // A label must survive a restyle: text, aria, field names. Never class names (except icon classes, as a last resort).
  const label = el => {
    const tag = el.tagName.toLowerCase(), g = n => txt(el.getAttribute(n));
    let s = g('aria-label'); if (s) return s.slice(0, 60);
    s = txt(g('aria-labelledby').split(' ').map(i => document.getElementById(i)?.innerText || '').join(' ')); if (s) return s.slice(0, 60);
    if (el.labels?.length) { s = txt(el.labels[0].innerText); if (s) return s.slice(0, 60); }
    if (/^(input|select|textarea)$/.test(tag)) {
      if (/^(submit|button|reset)$/.test(el.type) && el.value) return txt(el.value).slice(0, 60);
      return g('placeholder') || g('name') || g('formcontrolname') || (el.id && !/\d/.test(el.id) ? el.id : '') || `${tag}:${el.type || ''}`;
    }
    s = txt(el.innerText);
    if (s && s.length <= 60) return s;
    if (!s) {
      const img = el.querySelector('img[alt]:not([alt=""])'); if (img) return txt(img.alt).slice(0, 60);
      if (g('title')) return g('title').slice(0, 60);
      const ic = [el, ...el.querySelectorAll('i,svg,span')].map(n => [...n.classList].filter(c => /^(pi|fa|fas|far|fab|bi|mdi|icon|lucide|material)/.test(c)).join(' ')).find(Boolean);
      if (ic) return 'icon:' + ic.slice(0, 50);
    }
    return `<${tag}${g('role') ? ' role=' + g('role') : ''}>`;                               // long or empty content: rows and cards share one label and are counted
  };
  // Reach = what a click at the control's centre would hit. Opacity is not checked: a styled checkbox's real input is often transparent.
  const reach = el => {
    if (!vis(el)) return { reach: 'hidden' };
    el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    const r = el.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
    if (r.width < 1 || r.height < 1) return { reach: 'hidden' };
    const top = x >= 0 && y >= 0 && x < innerWidth && y < innerHeight ? document.elementFromPoint(x, y) : null;
    if (!top) return { reach: 'offscreen' };
    const lab = top.closest('label');
    if (top === el || el.contains(top) || (lab && (lab.contains(el) || (el.id && lab.htmlFor === el.id)))) return { reach: 'ok' };
    return { reach: 'covered', by: (top.tagName.toLowerCase() + (top.id ? '#' + top.id : top.classList[0] ? '.' + top.classList[0] : '')).slice(0, 40) };
  };

  // ponytail: shadow roots and iframes are not walked (the aria snapshot does see shadow DOM).
  const cand = [];
  for (const el of document.querySelectorAll('body *')) {
    const sem = el.matches(SEL), L = listeners(el);
    if (sem || L.out || L.ev.some(e => CLICK.has(e))) cand.push({ el, sem, ev: L.ev });
    if (cand.length >= max) break;
  }
  const controls = cand.map(({ el, sem, ev }) => ({
    tag: el.tagName.toLowerCase(), type: el.getAttribute('type') || '', label: label(el), field: el.getAttribute('name') || el.getAttribute('formcontrolname') || '',
    href: el.tagName === 'A' && el.hasAttribute('href') ? el.href : '', disabled: el.matches(':disabled') || el.getAttribute('aria-disabled') === 'true', events: ev, semantic: sem,
  }));
  const re = new RegExp(rawKey), raw = new Set(), walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n; (n = walker.nextNode());) {
    const t = txt(n.nodeValue), p = n.parentElement;
    if (t && t.length < 80 && re.test(t) && p && !/^(SCRIPT|STYLE|NOSCRIPT|CODE|PRE|TEXTAREA)$/.test(p.tagName) && vis(p)) raw.add(t);
  }
  for (const el of document.querySelectorAll('[placeholder],[title],[aria-label]')) for (const a of ['placeholder', 'title', 'aria-label']) { const t = txt(el.getAttribute(a)); if (t && re.test(t)) raw.add(t); }
  cand.forEach(({ el }, i) => Object.assign(controls[i], reach(el)));                        // last: it scrolls, and scrolling can load more
  return { controls, rawKeys: [...raw].sort(), listenerSource: [...src].sort().join('+') || 'none', truncated: cand.length >= max };
}

/**
 * What a user cannot read, worked out from computed styles (never from pixels):
 *   cut     text that its own box cuts off: an ellipsis, a clipped single line, a line clamp;
 *   low     text too close in colour to what is behind it (WCAG contrast under `min`; large text needs 3);
 *   unsure  how many texts have a backdrop that styles cannot tell (an image, or a strong layer behind or over them).
 * A text is reported only when it fails against every colour its background can have. A gradient used as the colour of the
 * letters themselves is judged by its weakest stop. `min` 0 turns the contrast part off.
 * ponytail: styles only. Not judged: text over images, layers stacked by grid or transforms, blend modes, filters, input values
 * and placeholders, `currentcolor` gradient stops, shadow DOM. Upgrade path: sample the screenshot's pixels around each text.
 */
function legible({ min }) {
  const txt = s => (s || '').replace(/\s+/g, ' ').trim(), LETTER = /[\p{L}\p{N}]/u, all = [...document.body.querySelectorAll('*')], range = document.createRange();
  const textNode = el => [...el.childNodes].find(n => n.nodeType === 3 && LETTER.test(n.nodeValue));
  const lineOf = n => { range.selectNodeContents(n); return range.getClientRects()[0]; };
  const holds = (r, x, y) => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
  const shown = el => el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true, opacityProperty: true, visibilityProperty: true, contentVisibilityAuto: true });

  // 1. Cut-off text. No visibility test: a bar that only shows after scrolling is laid out all the same.
  const cut = new Map();
  for (const el of all) {
    if (el instanceof SVGElement || /^(INPUT|TEXTAREA|SELECT|SCRIPT|STYLE)$/.test(el.tagName) || el.clientWidth <= 8) continue;   // ≤ 8px: screen-reader-only boxes
    const cs = getComputedStyle(el), dx = el.scrollWidth - el.clientWidth, dy = el.scrollHeight - el.clientHeight;
    let by = 0;
    if (dx > 1 && /hidden|clip/.test(cs.overflowX)) {
      if (cs.textOverflow === 'ellipsis') by = dx;
      else if (/^(nowrap|pre)$/.test(cs.whiteSpace) && textNode(el)) {                         // no ellipsis: make sure it is the text that sticks out, not a decoration
        range.selectNodeContents(textNode(el));
        const t = range.getBoundingClientRect(), box = el.getBoundingClientRect();
        if (t.right > box.right + 1 || t.left < box.left - 1) by = dx;
      }
    }
    if (!by && dy > 1 && cs.webkitLineClamp && cs.webkitLineClamp !== 'none') by = dy;
    const text = by ? txt(el.textContent).slice(0, 80) : '';
    if (LETTER.test(text) && !(cut.get(text)?.by >= by)) cut.set(text, { text, by, w: el.clientWidth });
  }
  const done = (low = [], unsure = 0) => ({ cut: [...cut.values()].slice(0, 200), low, unsure });

  // 2. Contrast. Chromium keeps oklch() and color() as written in computed styles, so the browser converts: paint one pixel, read it back.
  const g = min > 0 && Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d', { willReadFrequently: true }), memo = new Map();
  if (!g) return done();
  const rgba = s => {                                                                          // any CSS colour → [r, g, b, a] in 0..1; null when it is not one
    if (!memo.has(s)) {
      g.fillStyle = '#010203'; g.fillStyle = s;                                                // a string the canvas rejects leaves the first colour in place
      let c = null;
      if (g.fillStyle !== '#010203' || s === 'rgb(1, 2, 3)') { g.clearRect(0, 0, 1, 1); g.fillRect(0, 0, 1, 1); c = [...g.getImageData(0, 0, 1, 1).data].map(v => v / 255); }
      memo.set(s, c);
    }
    return memo.get(s);
  };
  // Colours are premultiplied from here on, so "over" is exact for see-through layers and for an element's opacity.
  const pre = c => [c[0] * c[3], c[1] * c[3], c[2] * c[3], c[3]], over = (top, under) => top.map((v, i) => v + (1 - top[3]) * under[i]), CLEAR = [0, 0, 0, 0];
  const STOP = /(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\([^()]*\)/g;
  /** What a box's own background can look like: one colour per gradient stop, or its plain colour. */
  const paint = cs => {
    const img = cs.backgroundImage, bg = pre(rgba(cs.backgroundColor) || CLEAR), stops = img === 'none' ? [] : (img.match(STOP) || []).map(rgba).filter(Boolean).map(c => over(pre(c), bg));
    const layers = stops.length ? stops : [bg];
    // A sized gradient that does not repeat (an underline, a stripe) leaves the rest of the box plain.
    const spare = stops.length && /\d/.test(cs.backgroundSize) && /no-repeat|repeat-[xy]/.test(cs.backgroundRepeat) ? [bg] : [];
    return { layers, spare, url: img.includes('url('), alpha: Math.max(...layers.map(l => l[3])) * Number(cs.opacity) };
  };
  const strong = p => p.url || p.alpha >= 0.5, seen = new Map();
  const info = el => {
    let i = seen.get(el);
    if (!i) { const cs = getComputedStyle(el); seen.set(el, i = { ...paint(cs), op: Number(cs.opacity), clip: `${cs.backgroundClip} ${cs.webkitBackgroundClip}`.includes('text'), abs: /absolute|fixed/.test(cs.position) }); }
    return i;
  };
  const pseudo = (el, i) => (i.pseudo ??= ['::before', '::after'].some(p => {                 // a strong positioned ::before / ::after covering at least half of its element (not a bullet or an underline)
    const cs = getComputedStyle(el, p), r = el.getBoundingClientRect();
    return !/^(none|normal)$/.test(cs.content) && /absolute|fixed/.test(cs.position) && strong(paint(cs)) && parseFloat(cs.width) >= r.width / 2 && parseFloat(cs.height) >= r.height / 2;
  }));
  // Strong layers: what can sit over or under text it is not the parent of. Faint decoration (a glow, grid lines) is not one.
  const layers = all.filter(el => {
    if (/^(IMG|VIDEO|CANVAS|IFRAME|OBJECT|EMBED)$/.test(el.tagName)) return shown(el);
    if (el instanceof SVGElement) return el.tagName === 'svg' && /absolute|fixed/.test(getComputedStyle(el).position) && shown(el);
    const i = info(el); return i.abs && strong(i) && shown(el);
  }).map(el => ({ el, r: el.getBoundingClientRect() })).filter(l => l.r.width > 1 && l.r.height > 1);

  const lum = c => { const f = v => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4); return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]); };
  const hex = c => '#' + c.slice(0, 3).map(v => Math.round(v * 255).toString(16).padStart(2, '0')).join('');
  // ponytail: the bare canvas is white, or Chromium's #121212 when the page opts into a dark colour scheme; another browser's dark canvas differs a little.
  const scheme = (v => (v && v !== 'normal' ? v : document.querySelector('meta[name="color-scheme"]')?.content || ''))(getComputedStyle(document.documentElement).colorScheme);
  const canvas = /dark/.test(scheme) && (!/light/.test(scheme) || matchMedia('(prefers-color-scheme: dark)').matches) ? [0.07, 0.07, 0.07, 1] : [1, 1, 1, 1];
  const W = document.documentElement.scrollWidth, sx = scrollX, sy = scrollY, texts = []; let unsure = 0;
  for (const el of all) {
    if (el instanceof SVGElement || /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|OPTION|TEXTAREA|SELECT|TITLE)$/.test(el.tagName)) continue;
    const node = textNode(el); if (!node || !shown(el) || el.closest(':disabled, [aria-disabled="true"]')) continue;
    const box = lineOf(node), cs = getComputedStyle(el), px = parseFloat(cs.fontSize), fill = rgba(cs.webkitTextFillColor) || rgba(cs.color);
    const own = el.getBoundingClientRect();                                                    // a 1px box holds text meant for screen readers only
    if (!fill || !box || box.width < 2 || box.height < 2 || own.width <= 2 || own.height <= 2 || box.right + sx <= 0 || box.left + sx >= W || box.bottom + sy <= 0 || px < 6) continue;
    // Walk up from the text. f = the colour at a pixel of a letter so far, b = at a pixel beside it; each ancestor's
    // background goes behind both, then its opacity thins both. One entry per colour path a gradient opens.
    let combos = [{ f: pre(fill), b: CLEAR, k: '' }], vis = 1, clipped = false, unknown = false;
    for (let p = el; p && !unknown; p = p.parentElement) {
      const i = info(p), open = combos.some(c => c.b[3] < 0.99), openF = combos.some(c => c.f[3] < 0.99);   // open: what lies further back still shows through
      if (((i.clip ? openF : open) && i.url) || (open && pseudo(p, i))) unknown = true;
      else if (i.clip) { if (openF) { clipped = true; combos = combos.flatMap(c => i.layers.map((l, n) => ({ f: over(c.f, l), b: c.b, k: `${c.k}/${n}` }))); } }   // a background clipped to the text paints the letters only
      else if (open) combos = combos.flatMap(c => [...i.layers, ...i.spare].map(l => ({ f: over(c.f, l), b: over(c.b, l), k: c.k })));
      combos = combos.slice(0, 64);                                                            // ponytail: nested gradients are cut at 64 colour paths
      if (i.op < 1) { vis *= i.op; for (const c of combos) { c.f = c.f.map(v => v * i.op); c.b = c.b.map(v => v * i.op); } }
    }
    if (vis < 0.05 || (fill[3] < 0.05 && !clipped)) continue;                                  // invisible on purpose
    if (unknown) { unsure++; continue; }
    const best = new Map();                                                                    // for each colour the letters can have: the background it reads best on
    for (const c of combos) { const F = over(c.f, canvas), B = over(c.b, canvas), x = lum(F), y = lum(B), r = (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); if (!(best.get(c.k)?.r >= r)) best.set(c.k, { r, F, B }); }
    const worst = [...best.values()].sort((x, y) => x.r - y.r)[0], ratio = Math.round(worst.r * 100) / 100;
    const need = px >= 24 || (px >= 18.66 && Number(cs.fontWeight) >= 700) ? Math.min(3, min) : min;
    const cx = box.left + box.width / 2, cy = box.top + box.height / 2, covers = layers.filter(l => holds(l.r, cx, cy) && !l.el.contains(el));
    if (ratio >= need && !covers.length) continue;
    const text = txt([...el.childNodes].filter(n => n.nodeType === 3).map(n => n.nodeValue).join(' ')).slice(0, 80);
    texts.push({ el, node, covers, low: ratio < need ? { text, ratio, need, fg: hex(worst.F), bg: hex(worst.B), ...(clipped ? { approx: true } : {}) } : null });
  }
  // A text whose centre lies inside a strong layer: the stack at that point decides. The layer does not count when the text
  // scrolls out from under it (a fixed bar), or when the text sits on an opaque box above it (a dialog card over its backdrop).
  const solid = e => { for (let p = e; p; p = p.parentElement) if (info(p).op < 1) return false; const i = info(e); return !i.clip && i.layers.every(l => l[3] >= 0.99); };
  let budget = 300;                                                                            // ponytail: past 300 such texts the rest count as unsure
  for (const t of texts.filter(t => t.covers.length).sort((x, y) => !!y.low - !!x.low)) {
    let clear = budget-- > 0;
    if (clear) {
      t.el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });       // elementsFromPoint only sees the window
      const q = lineOf(t.node), x = q ? q.left + q.width / 2 : -1, y = q ? q.top + q.height / 2 : -1, stack = document.elementsFromPoint(x, y), top = stack.findIndex(e => e.contains(t.el));
      clear = top >= 0 && t.covers.every(l => {
        const at = stack.indexOf(l.el);
        return at < 0 ? !holds(l.el.getBoundingClientRect(), x, y) : top < at && stack.slice(top, at).some(e => e.contains(t.el) && solid(e));
      });
    }
    if (!clear) { t.low = null; unsure++; }
  }
  scrollTo(sx, sy);
  const low = new Map();
  for (const { low: l } of texts) if (l) { const k = `${l.text}\t${l.fg}\t${l.bg}`, e = low.get(k); if (e) { e.n++; e.ratio = Math.min(e.ratio, l.ratio); } else low.set(k, { ...l, n: 1 }); }
  return done([...low.values()].sort((x, y) => x.ratio - y.ratio).slice(0, 400), unsure);
}

// ---------- aria snapshot → the lines worth comparing ----------

const KEEP = new Set('button link checkbox radio switch textbox searchbox combobox listbox option slider spinbutton tab menuitem menuitemcheckbox menuitemradio treeitem heading'.split(' '));
/** Playwright's aria snapshot (YAML-ish text) → [{ role, name, url?, attrs? }] for interactive roles and headings, in document order. */
export function ariaLines(yaml) {
  const out = []; let link = null;
  for (let line of String(yaml).split('\n')) {
    line = line.trim(); if (!line.startsWith('- ')) continue;
    let s = line.slice(2);
    if (s.startsWith('/url:')) { if (link) link.url = s.slice(5).trim().replace(/^(["'])(.*)\1$/, '$2'); link = null; continue; }
    if (s[0] === "'") { const q = /^'((?:[^']|'')*)'/.exec(s); if (q) s = q[1].replace(/''/g, "'"); }   // YAML-quoted key: - 'link "a: b"':
    const m = /^([a-z]+)(?:\s+"((?:[^"\\]|\\.)*)")?((?:\s+\[[^\]]*\])*)/.exec(s);
    link = null; if (!m || !KEEP.has(m[1])) continue;
    const rec = { role: m[1], name: m[2] ? m[2].replace(/\\(.)/g, '$1') : '' };
    if (m[3]) rec.attrs = m[3].trim();
    out.push(rec); if (rec.role === 'link') link = rec;
  }
  return out;
}

// ---------- capture ----------

const variantsOf = s => (s.profile?.variants?.length ? s.profile.variants : [{ name: 'default' }]);
const isState = route => !!route.steps?.length;                                              // a page state: reached by declared steps, pictured at window size
// sweep: the in-between widths are measured once per URL, in its first variant, and never for a state.
const shotsOf = (s, id) => (s.pages[id].routes || []).flatMap((route, i) => variantsOf(s).filter(v => !route.variants || route.variants.includes(v.name)).map((variant, n) => ({ route, variant, key: `${i}-${safe(variant.name)}`, sweep: !n && !isState(route) })));
const snapFile = (dir, into, id, key, ext = 'json') => path.join(dir, 'captures', into, safe(id), `${key}.${ext}`);
const pngSize = f => { const b = fs.readFileSync(f); return [b.readUInt32BE(16), b.readUInt32BE(20)]; };   // width and height, from the PNG header

/**
 * A tall full-page picture is scaled down a lot when an agent reads it. Slices of about 1.3 megapixels stay readable.
 * ponytail: at most 12 slices, so a very long page gets taller, less sharp ones.
 */
async function slices(page, png) {
  const [W, H] = pngSize(png), n = Math.min(12, Math.ceil(H / Math.min(1560, Math.round(1.3e6 / W)))), h = Math.ceil(H / n), files = [];
  for (let i = 0; n > 1 && i < n; i++) {
    const f = png.replace(/\.png$/, `.s${i + 1}.png`);
    try { await page.screenshot({ path: f, fullPage: true, clip: { x: 0, y: i * h, width: W, height: Math.min(h, H - i * h) }, animations: 'disabled', caret: 'hide', timeout: 30000 }); }
    catch { break; }                                                                           // the full picture exists: a missing slice is no reason to fail the capture
    files.push(path.basename(f));
  }
  return files;
}

const WIDTHS = [320, 360, 480, 600, 768, 820, 1024, 1280];
/** Sideways overflow at in-between widths. The window is resized in place, with no reload, so a language reached by a click stays. */
async function sweep(page, profile, [w0, h]) {
  const out = {}, over = () => page.evaluate(() => Math.max(0, document.documentElement.scrollWidth - document.documentElement.clientWidth));
  for (const w of (Array.isArray(profile.widths) ? profile.widths : WIDTHS).filter(w => Number.isInteger(w) && w >= 200 && w <= 4000 && w !== w0)) {
    await page.setViewportSize({ width: w, height: h }); await sleep(100);
    let x = await over();
    if (x) { await sleep(300); x = Math.min(x, await over()); }                               // a layout still reacting to the resize is not an overflow
    out[w] = x;
  }
  return out;
}

async function shoot(browser, job) {
  const { profile, base, variant, route, png, json, meta } = job, o = await open(browser, job), { page, snap, pending } = o;
  const out = { meta, page: {}, aria: [], controls: [], api: [], blocked: snap.blocked, websockets: snap.websockets, dialogs: snap.dialogs, rawKeys: [], cut: [], low: [], slices: [], errors: snap.errors, invalid: [] };
  try {
    const target = new URL(route.path || '/', base), steps = [...(variant.steps || []), ...(route.steps || [])], state = isState(route);
    if (target.origin !== o.origin) throw new Error(`route ${route.path} leaves the app's origin`);
    await page.goto(target.href, { waitUntil: 'domcontentloaded', timeout: 30000 });
    const settled = await settle(page, pending);
    // Declared steps, on this fresh page: the variant's own first (a language switch), then the ones that make this page state.
    await runSteps(o, steps, { base }).catch(e => { throw new Error(`step ${e.step} of ${steps.length} failed (${JSON.stringify(steps[e.step - 1], (k, v) => (k === 'value' ? undefined : v))}): ${first(e)}`); });
    const m = await page.evaluate(measure);
    out.aria = ariaLines(await page.locator('body').ariaSnapshot({ timeout: 10000 }));      // before anything scrolls or grows
    out.api = snap.api.slice();                                                             // calls made while loading and by the declared steps; later ones come from our own scrolling
    const hung = [...new Set([...pending.values()].map(p => p.key))], [w, h] = o.size;
    if (m.grow && !state) { await page.setViewportSize({ width: w, height: Math.min(h + m.grow, 12000) }); await settle(page, pending, 3000); }
    fs.mkdirSync(path.dirname(png), { recursive: true });
    await page.screenshot({ path: png, fullPage: !state, animations: 'disabled', caret: 'hide', timeout: 30000 });   // a state is what the window shows: a dialog, a bar that appears after scrolling
    if (job.slice && !state) out.slices = await slices(page, png);
    const contrast = Number(profile.contrast ?? 4.5), lg = await page.evaluate(legible, { min: Number.isFinite(contrast) ? contrast : 4.5 });   // before probe: it puts the scroll position back, probe does not
    out.cut = lg.cut; out.low = lg.low;
    const pr = await page.evaluate(probe, { rawKey: profile.rawKeyPattern || RAW_KEY, max: 1500 });
    out.controls = pr.controls.map(c => (c.href ? { ...c, href: hrefKey(c.href, o.origin) } : c));
    out.rawKeys = pr.rawKeys;
    out.page = { finalPath: m.path, title: m.title, dir: m.dir, lang: m.lang, overflowX: m.overflowX, settled, listenerSource: pr.listenerSource, grown: m.grow, truncated: pr.truncated, unsure: lg.unsure };
    // Validity: a capture that could not really look is invalid, never a pass.
    const want = route.expect || {}, wantPath = want.path || target.pathname, wantDir = want.dir || variant.dir, wantLang = want.lang || variant.lang, inv = snap.invalid;
    if (!glob(trimSlash(wantPath)).test(trimSlash(m.path))) inv.push(`ended on ${m.path}, expected ${wantPath}`);
    if (wantDir && m.dir !== wantDir) inv.push(`direction is "${m.dir}", expected "${wantDir}" (variant not applied?)`);
    if (wantLang && m.lang !== wantLang) inv.push(`language is "${m.lang}", expected "${wantLang}" (variant not applied?)`);
    if (!settled) inv.push('the page never settled within 10 s: classify its polling request as "ignore", or mark the page capture: "manual"');
    if (hung.length) inv.push(`still waiting for ${hung.join(', ')}: classify it as "ignore" if it is a long poll or a stream`);
    if (!out.controls.length) inv.push('no controls found on the page');
    if (job.sweep) out.page.widths = await sweep(page, profile, o.size);                    // last: it resizes the window
  } catch (e) { snap.invalid.push(`capture failed: ${first(e)}`); } finally { await quietly(o.context.close()); }
  out.invalid = [...new Set(snap.invalid)];
  writeJson(json, out);
  return { key: job.key, invalid: out.invalid, auth: snap.auth, slices: out.slices };
}

/** Readiness: a logged-in page that shows real data, checked before any page is captured. */
async function canary(browser, { profile, base, auth, variant }) {
  const c = profile.canary; if (!c?.url) return;
  const o = await open(browser, { profile, base, variant, auth });
  try {
    const target = new URL(c.url, base); if (target.origin !== o.origin) throw new Error('it leaves the app');
    await o.page.goto(target.href, { waitUntil: 'domcontentloaded', timeout: 30000 });
    if (c.selector) await o.page.waitForSelector(c.selector, { timeout: 15000 }); else await settle(o.page, o.pending);
  } catch (e) { if (!o.snap.auth) throw bad('INVALID', `readiness check on ${c.url} failed: ${first(e)}`); } finally { await quietly(o.context.close()); }
  if (o.snap.auth) throw bad('AUTH_EXPIRED', `the readiness page ${c.url} was answered 401/403`);
}

/** Capture every route × variant of the given pages into captures/<into>/. Up to four at once. */
export async function capture({ dir, state, pages, into, base, auth, sha = '', treeHash = '' }) {
  const profile = state.profile || {}, browser = await launch();
  try {
    await canary(browser, { profile, base, auth, variant: variantsOf(state)[0] });
    const jobs = [], version = browser.version();
    for (const id of pages) {
      fs.rmSync(path.join(dir, 'captures', into, safe(id)), { recursive: true, force: true });
      for (const s of shotsOf(state, id)) jobs.push({
        ...s, key: `${id}/${s.key}`, slice: into !== 'baseline2', profile, base, auth, png: snapFile(dir, into, id, s.key, 'png'), json: snapFile(dir, into, id, s.key),   // nobody reads the second baseline's pictures
        meta: { page: id, route: s.route, variant: s.variant.name, viewport: s.variant.viewport || [1440, 900], playwright: PW, browser: version, at: new Date().toISOString(), sha, treeHash, clock: profile.clock || null },
      });
    }
    const res = await pool(jobs, 4, j => shoot(browser, j));
    const sliced = r => (r.slices.length ? ` (+ ${r.slices.length} readable slices: ${r.slices[0]} to ${r.slices.at(-1)})` : '');
    return { shots: res.length, invalid: res.filter(r => r.invalid.length), auth: res.some(r => r.auth), files: jobs.map((j, i) => `.makeover/${path.relative(dir, j.png)}${sliced(res[i])}`) };
  } finally { await quietly(browser.close()); }
}

// ---------- compare ----------

/** Everything comparable in a snapshot, as "family⇥key" → count. */
function facts(s) {
  const f = new Map(), add = (k, n = 1) => f.set(k, (f.get(k) || 0) + n);
  for (const a of s.aria || []) add(`aria\t${a.role}\t${a.name}`);
  for (const c of s.controls || []) {
    if (c.href) add(`href\t${c.href}`);
    add(`reach\t${c.label}`, c.reach === 'ok' && !c.disabled ? 1 : 0);
    for (const e of c.events || []) add(`listen\t${c.label}\t${e}`);
  }
  for (const k of s.api || []) add(`api\t${k}`);
  for (const b of s.blocked || []) add(`blocked\t${b.cls}\t${b.key}`);
  for (const w of s.websockets || []) add(`ws\t${w}`);
  for (const d of s.dialogs || []) add(`dialog\t${d}`);
  for (const k of s.rawKeys || []) add(`rawkey\t${k}`);
  for (const [t, list] of Object.entries(s.errors || {})) for (const m of list) add(`err\t${t}\t${m}`);
  for (const c of s.cut || []) add(`cut\t${c.text}`);
  for (const l of s.low || []) add(`low\t${l.text}`);
  for (const [w, x] of Object.entries(s.page?.widths || {})) add(`wide\t${w}`, x ? 1 : 0);
  return f;
}

/** Whatever differs between two captures of the untouched app (clocks, random ids) is noise: remember those keys. */
export function volatile({ dir, state, pages }) {
  const file = path.join(dir, 'captures/volatile.json'), vol = readJson(file, {}), unstable = [];
  for (const id of pages) {
    let all = 0, moving = 0;
    for (const { key } of shotsOf(state, id)) {
      const a = readJson(snapFile(dir, 'baseline', id, key)), b = readJson(snapFile(dir, 'baseline2', id, key)); if (!a || !b) continue;
      const fa = facts(a), fb = facts(b), keys = [...new Set([...fa.keys(), ...fb.keys()])], v = keys.filter(k => fa.get(k) !== fb.get(k));
      vol[`${id}/${key}`] = v; all += keys.length; moving += v.length;
    }
    if (all && moving / all > 0.25) unstable.push(id);
  }
  writeJson(file, vol);
  return unstable;
}

const WORSE = 0.3;   // a text that was already too pale counts as new again once its contrast dropped by more than this

/**
 * One shot, before against after. `findings` is what changed. `already` is what a user could see wrong before the change and
 * still can (cut-off text, low contrast, sideways scroll, raw keys): never a finding, but never lost either.
 * solo: there is no "before" for this shot, so everything is a review note.
 */
function diffSnap(b, a, vol = [], { listeners = true, solo = false } = {}) {
  const fb = facts(b), fa = facts(a), V = new Set(vol), per = new Map(), L = new Map(); let ignored = 0;
  const F = (tier, kind, subject, what) => {
    if (solo) { tier = 'review'; what += ' (no before capture: cannot tell whether it is new)'; }
    const e = per.get(subject) || per.set(subject, { tier, kinds: new Set(), what: [] }).get(subject); if (tier === 'hard') e.tier = 'hard'; e.kinds.add(kind); e.what.push(what);
  };
  // A value that differed between the two baselines can come back under a new name. Forgive that many new ones,
  // but only in families where "new" is a review note; new errors, raw keys and writes are never forgiven.
  const group = k => k.split('\t', k.startsWith('aria') ? 2 : 1).join('\t'), budget = {};
  for (const k of V) if (fb.get(k) > 0 && !(fa.get(k) > 0)) budget[group(k)] = (budget[group(k)] || 0) + 1;
  const forgiven = k => budget[group(k)] > 0 && (budget[group(k)]--, ignored++, true);
  const why = label => { const st = [...new Set(a.controls.filter(c => c.label === label && (c.reach !== 'ok' || c.disabled)).map(c => (c.disabled ? 'disabled' : c.reach === 'covered' ? `covered by ${c.by}` : c.reach)))]; return st.length ? `now ${st.join(', ')}` : 'not on the page'; };
  const fresh = { cut: new Set(), low: new Set() }, old = { cut: new Set(), low: new Set() }, wide = [], stillWide = [], staleKeys = [];
  const worst = (s, t) => Math.min(...(s.low || []).filter(l => l.text === t).map(l => l.ratio));   // Infinity when the text is not listed

  for (const k of new Set([...fb.keys(), ...fa.keys()])) {
    const [fam, p1, p2] = k.split('\t'), x = fb.get(k) || 0, y = fa.get(k) || 0, isNew = !fb.has(k);
    if (V.has(k)) { ignored++; continue; }
    if (fam === 'listen') { const e = L.get(p1) || L.set(p1, { b: [], a: [], drift: false }).get(p1); const n = c => (c > 1 ? `${p2} ×${c}` : p2); if (x) e.b.push(n(x)); if (y) e.a.push(n(y)); if (x !== y) e.drift = true; continue; }
    if (fam === 'cut' || fam === 'low') {                                                        // sorted into new and already there; worded after the loop
      if (y && x && !(fam === 'low' && worst(a, p1) < worst(b, p1) - WORSE)) old[fam].add(p1);
      else if (y && (x || !forgiven(k))) fresh[fam].add(p1);
      continue;
    }
    if (fam === 'wide') { if (y > x) wide.push(p1); else if (y) stillWide.push(p1); continue; }
    if (fam === 'rawkey' && x && y) staleKeys.push(p1);
    if (x === y) continue;
    if (fam === 'aria') {
      if (!y) F('hard', 'gone', p2, `${p1} "${p2}" is gone (was there ${x}×)`);
      else if (isNew) { if (!forgiven(k)) F('review', 'new', p2, `${p1} "${p2}" is new (${y}×)`); }
      else F('review', 'count', p2, `${p1} "${p2}": ${x} → ${y}`);
    } else if (fam === 'href') {
      if (!y) F('hard', 'link-gone', p1, `no link points to ${p1} any more (was ${x})`);
      else if (isNew) { if (!forgiven(k)) F('review', 'link-new', p1, `new link target ${p1}`); }
      else F('review', 'count', p1, `links to ${p1}: ${x} → ${y}`);
    } else if (fam === 'reach') {
      if (y < x) F('hard', 'unreachable', p1, `${x - y} of ${x} "${p1}" control(s) can no longer be used (${why(p1)})`);
      else if (isNew) { if (!forgiven(k)) F('review', 'new', p1, `new control "${p1}"`); }
      else F('review', 'count', p1, `usable "${p1}" controls: ${x} → ${y}`);
    } else if (fam === 'api') {
      if (!y) F('hard', 'api-gone', p1, `${p1} is no longer called on load`);
      else if (isNew) F(/^(GET|HEAD) /.test(p1) ? 'review' : 'hard', 'api-new', p1, `${p1} is newly called on load`);
      else F('review', 'count', p1, `${p1} called ${x} → ${y} times on load`);
    } else if (fam === 'blocked') { if (y > x) F(p1 === 'other-origin' ? 'review' : 'hard', 'write-at-load', p2, `the page now sends ${p2} while loading (blocked)`); }
    else if (fam === 'ws') F('review', 'websocket', p1, `websocket ${p1}: ${x} → ${y}`);
    else if (fam === 'dialog') { if (y > x) F('hard', 'dialog', p1, `a dialog now opens on load (${p1})`); }
    else if (fam === 'rawkey') { if (y > x) F('hard', 'raw-key', p1, `untranslated key on screen: ${p1}`); }
    else if (fam === 'err' && y > x) F(x ? 'review' : 'hard', 'error', p2, x ? `${p1} error ${x}× → ${y}×: ${p2}` : `new ${p1} error: ${p2}`);
  }
  if (listeners && b.page.listenerSource !== a.page.listenerSource) F('review', 'listener-source', '(page)', `handlers could not be compared (seen through ${b.page.listenerSource} before, ${a.page.listenerSource} after)`);
  else if (listeners) for (const [label, e] of L) {
    if (e.b.length && !e.a.length) F('hard', 'handler-lost', label, `"${label}" lost its handlers (${e.b.join(', ')})`);
    else if (e.drift) F('review', 'handlers', label, `handlers on "${label}": ${e.b.join(', ') || 'none'} → ${e.a.join(', ') || 'none'}`);
  }
  if (b.page.dir !== a.page.dir) F('hard', 'direction', '(page)', `text direction changed: ${b.page.dir} → ${a.page.dir}`);
  if (b.page.lang !== a.page.lang) F('hard', 'language', '(page)', `language changed: ${b.page.lang} → ${a.page.lang}`);
  if (!b.page.overflowX && a.page.overflowX) F('hard', 'overflow', '(page)', `the page now scrolls sideways by ${a.page.overflowX}px`);
  if (b.page.truncated || a.page.truncated) F('review', 'truncated', '(page)', 'more than 1,500 controls: only the first 1,500 were checked');
  if (![...per.values()].some(e => ['gone', 'new', 'count'].some(k => e.kinds.has(k)))) {  // same elements: is the order the same too?
    const seq = s => s.aria.map(x => `aria\t${x.role}\t${x.name}`).filter(k => !V.has(k) && fb.has(k) && fa.has(k)).join('\n');
    if (seq(b) !== seq(a)) F('review', 'order', '(page)', 'the same elements appear in a different order');
  }

  // What a user can no longer read or reach. Review notes: they come from styles, so the verifier confirms them in the pictures.
  const lst = (xs, n = 6) => xs.slice(0, n).join(', ') + (xs.length > n ? ` and ${xs.length - n} more` : '');
  const NOTE = ' (not recorded before the change: judge from the screenshots whether it is new)', note = rec => (rec === undefined ? NOTE : '');
  const cuts = (a.cut || []).filter(c => fresh.cut.has(c.text));
  if (cuts.length) F('review', 'cut-off', '(cut-off text)', `${cuts.length} text(s) cut off by their own box: ${lst(cuts.map(c => `"${c.text}" (${c.by}px hidden)`))}${note(b.cut)}`);
  const pairs = ls => { const m = new Map(); for (const l of ls) { const k = `${l.fg} on ${l.bg}, needs ${l.need}:1`; (m.get(k) || m.set(k, []).get(k)).push(l); } return [...m]; };
  const was = l => { const w = worst(b, l.text); return Number.isFinite(w) && w !== l.ratio ? ` (was ${w}:1)` : ''; };   // said only when it changed
  const said = (k, ls) => `${ls.reduce((n, l) => n + l.n, 0)} text(s) at ${Math.min(...ls.map(l => l.ratio))}:1 (${k}${ls.some(l => l.approx) ? ', gradient text: its weakest colour' : ''}): ${lst(ls.map(l => `"${l.text}"${was(l)}`))}`;
  for (const [k, ls] of pairs((a.low || []).filter(l => fresh.low.has(l.text)))) F('review', 'low-contrast', k, `${said(k, ls)}${note(b.low)}`);
  const px = ws => lst(ws.sort((x, y) => x - y).map(w => `${w}px wide (by ${a.page.widths[w]}px)`), 8), measured = w => b.page.widths?.[w] !== undefined;
  if (wide.some(measured)) F('hard', 'overflow', '(widths)', `the page now scrolls sideways at ${px(wide.filter(measured))}`);
  if (!wide.every(measured)) F('review', 'overflow', '(widths)', `the page scrolls sideways at ${px(wide.filter(w => !measured(w)))}${NOTE}`);
  // ponytail: a text that was already cut off is not checked for being cut off more.
  const already = [
    ...(a.cut || []).filter(c => old.cut.has(c.text)).map(c => `cut off: "${c.text}" (${c.by}px hidden)`),
    ...pairs((a.low || []).filter(l => old.low.has(l.text))).map(([k, ls]) => `low contrast: ${said(k, ls)}`),
    ...(stillWide.length ? [`scrolls sideways at ${px(stillWide)}`] : []),
    ...(b.page.overflowX && a.page.overflowX ? [`scrolls sideways by ${a.page.overflowX}px`] : []),
    ...staleKeys.map(k => `untranslated key on screen: ${k}`),
  ];
  return { findings: [...per].map(([subject, e]) => ({ tier: e.tier, kind: [...e.kinds].join('+'), subject, what: e.what.join('; ') })), ignored, already };
}

/**
 * Baseline vs after for the given pages. Identical findings in several variants are merged (`where`).
 * A shot declared after the baseline was taken (a new page state, a new variant) has no "before": it is checked on its own,
 * as long as the page has a baseline at all.
 */
export function compare({ dir, state, pages, treeHash, rebuild = false }) {
  const vol = readJson(path.join(dir, 'captures/volatile.json'), {}), invalid = [], merged = new Map(), known = new Map(), shots = []; let ignored = 0, controls = 0;
  const rel = (into, id, f) => `.makeover/captures/${into}/${safe(id)}/${f}`;
  for (const id of pages) {
    const list = shotsOf(state, id), had = list.some(s => fs.existsSync(snapFile(dir, 'baseline', id, s.key)));
    const add = (f, key) => { const k = `${id}\t${f.subject}\t${f.what}`, e = merged.get(k) || merged.set(k, { tool: 'browser', tier: f.tier, kind: f.kind, page: id, what: f.what, where: [] }).get(k); e.where.push(key); };
    for (const { key, route, variant } of list) {
      const at = `${id}/${key}`, b = readJson(snapFile(dir, 'baseline', id, key)), a = readJson(snapFile(dir, 'after', id, key));
      const parts = (into, s) => (s?.slices || []).map(f => rel(into, id, f));
      shots.push({                                                                               // exact paths for the verifier
        page: id, key, path: route.path, ...(route.name ? { name: route.name } : {}), ...(isState(route) ? { steps: route.steps } : {}),
        before: b ? rel('baseline', id, `${key}.png`) : null, after: rel('after', id, `${key}.png`),
        ...(a?.slices?.length ? { slices: { before: parts('baseline', b), after: parts('after', a) } } : {}),
      });
      if (!b && !had) { invalid.push(`${at}: no baseline capture`); continue; }
      if (!a) { invalid.push(`${at}: no after capture`); continue; }
      if (b?.invalid.length) invalid.push(`${at}: the baseline capture is invalid (${b.invalid[0]})`);
      if (a.invalid.length) invalid.push(`${at}: ${a.invalid.join('; ')}`);
      else if (treeHash && a.meta.treeHash !== treeHash) invalid.push(`${at}: captured before the latest change; capture again`);
      if (b && (b.meta.playwright !== a.meta.playwright || b.meta.browser !== a.meta.browser)) invalid.push(`${at}: before and after were taken with different browser builds`);
      if (b?.invalid.length || a.invalid.length) continue;
      controls += a.controls.length;
      if (!b) {
        add({ tier: 'review', kind: 'no-before', subject: '(shot)', what: 'no before picture exists for this shot: only the after capture was checked' }, key);
        // Against a copy of itself with nothing wrong in it: what is left over is every defect the shot shows.
        // A page state is its page plus the declared steps: what the page already shows as it loads is reported there, not again here.
        const same = r => r.path === route.path && JSON.stringify(r.storage || {}) === JSON.stringify(route.storage || {});
        const home = isState(route) ? readJson(snapFile(dir, 'after', id, list.find(s => s.variant.name === variant.name && !isState(s.route) && same(s.route))?.key)) : null;
        const kept = (xs, ys, k = x => x) => (xs || []).filter(x => (ys || []).some(y => k(y) === k(x)));
        const clean = {
          ...a, rawKeys: kept(a.rawKeys, home?.rawKeys), errors: Object.fromEntries(Object.entries(a.errors || {}).map(([t, l]) => [t, kept(l, home?.errors?.[t])])),
          blocked: kept(a.blocked, home?.blocked, x => `${x.cls} ${x.key}`), dialogs: kept(a.dialogs, home?.dialogs), cut: kept(a.cut, home?.cut, c => c.text), low: kept(a.low, home?.low, l => l.text),
          page: { ...a.page, overflowX: home?.page?.overflowX ? a.page.overflowX : 0, widths: Object.fromEntries(Object.keys(a.page.widths || {}).map(w => [w, 0])) },
        };
        for (const f of diffSnap(clean, a, [], { solo: true }).findings) add(f, key);
        continue;
      }
      const d = diffSnap(b, a, vol[at], { listeners: !rebuild }); ignored += d.ignored;        // rebuild: another framework, other listeners
      for (const f of d.findings) add(f, key);
      for (const what of d.already) { const k = `${id}\t${what}`; (known.get(k) || known.set(k, { page: id, what, where: [] }).get(k)).where.push(key); }
    }
  }
  const findings = [...merged.values()].sort((x, y) => (x.tier === y.tier ? 0 : x.tier === 'hard' ? -1 : 1));
  findings.forEach((f, i) => { f.id = `b${i + 1}`; });
  return { tool: 'browser', invalid, findings, ignored, controls, shots, already: [...known.values()] };
}

// ---------- login ----------

/**
 * A real window: the user logs in by hand, once. With authKeys the session is saved as soon as those localStorage keys
 * exist; without, when the user closes the window. Saved: cookies + the named keys only, readable by the user alone.
 */
export async function login({ appUrl, authKeys = [], out, headless = false, timeout = 300000, poke }) {
  const browser = await launch(!headless), origin = new URL(appUrl).origin;
  try {
    const context = await browser.newContext({ viewport: null }), page = await context.newPage();
    let closed = false, last = null;
    page.on('close', () => { closed = true; }); browser.on('disconnected', () => { closed = true; });
    await page.goto(appUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
    if (poke) await poke(page);                                                             // selftest only: stands in for the user
    const has = () => page.evaluate(([o, keys]) => location.origin === o && keys.every(k => localStorage.getItem(k) !== null), [origin, authKeys]).catch(() => false);
    for (const t0 = Date.now(); ; await sleep(500)) {
      if (Date.now() - t0 > timeout) throw bad('LOGIN_TIMEOUT', 'nobody logged in within the time limit');
      if (!closed) last = await context.storageState().catch(() => last);
      if (authKeys.length ? !closed && await has() : closed) break;
      if (closed) throw bad('LOGIN_CANCELLED', 'the window was closed before the login finished');
    }
    if (authKeys.length) { await sleep(700); last = await context.storageState().catch(() => last); }   // let the app finish writing
    if (!last) throw bad('LOGIN_FAILED', 'no session could be read from the window');
    const keep = new Set(authKeys), state = {
      cookies: last.cookies || [],
      origins: (last.origins || []).filter(o => o.origin === origin).map(o => ({ origin, localStorage: o.localStorage.filter(e => keep.has(e.name)) })).filter(o => o.localStorage.length),
    };
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, JSON.stringify(state), { mode: 0o600 }); fs.chmodSync(out, 0o600);
    return { cookies: state.cookies.length, keys: state.origins[0]?.localStorage.length || 0 };
  } finally { await quietly(browser.close()); }
}

// ---------- report ----------

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
/**
 * The text under the "## <title>…" heading of a spec or verdict file, its sub-headings included.
 * ponytail: a line that starts with "#" inside a code block reads as a heading and can end the section early.
 */
const section = (md, title) => {
  const lines = String(md || '').split('\n'), depth = l => /^#+(?=\s)/.exec(l)?.[0].length || 0;
  const i = lines.findIndex(l => depth(l) >= 2 && l.replace(/^#+\s*/, '').toLowerCase().startsWith(title));
  if (i < 0) return '';
  const j = lines.findIndex((l, k) => k > i && depth(l) && depth(l) <= depth(lines[i]));
  return lines.slice(i + 1, j < 0 ? undefined : j).join('\n').trim();
};
const LIMITS = 'A browser check sees what a page shows when it loads, plus the page states and steps the profile declares (a language switch, a tab, an open dialog). Never exercised: keyboard navigation, drag and drop, uploads, camera and microphone pages, hover unless a step declares it, and every state nobody declared. Those are covered by the static wiring check only. Contrast and cut-off text are worked out from the styles, not from the pixels: text over an image or under an overlapping layer is not judged.';

/**
 * One static page. First what the shared styling brought (its suggestions and the verifier's notes), then every page: status,
 * layout changes, new texts, suggestions, the verifier's notes, what was already wrong before the change, before/after pictures.
 */
export function report({ dir, state }) {
  const text = f => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } }, has = f => fs.existsSync(path.join(dir, f));
  const spec = id => text(path.join(dir, 'specs', `${safe(id)}.md`)), verdict = id => text(path.join(dir, 'findings', `${safe(id)}.verdict.md`)), found = id => readJson(path.join(dir, 'findings', `${safe(id)}.json`));
  const part = (title, md, key) => { const s = section(md, key); return s && !/^\W*(none|nothing|n\/a)\W*$/i.test(s) ? `<h3>${title}</h3><pre>${esc(s)}</pre>` : ''; };
  const judged = id => part('Verifier’s notes', verdict(id), 'notes') + part('Not looked at by the verifier', verdict(id), 'not looked at');
  const known = (list, named) => (!list.length ? '' : `<h3>Already there before the change</h3><p class="note">Not caused by the makeover, and still there. Worked out by a script from the styles: it can be wrong where text sits on an image.</p><pre>${esc(list.slice(0, 40).map(x => `${named ? x.page + ': ' : ''}${x.what} [${x.where.join(', ')}]`).join('\n'))}${list.length > 40 ? `\n… and ${list.length - 40} more in the findings file` : ''}</pre>`);
  const pages = Object.entries(state.pages || {}), count = st => pages.filter(([, p]) => (p.status || 'pending') === st).length;
  const last = found('all');                                                                 // the final check compared every page again: the freshest list
  const body = pages.map(([id, p]) => {
    const f = found(id), sp = spec(id);
    const pairs = p.capture === 'manual' ? '<p class="note">Marked “check by hand”: not captured.</p>' : shotsOf(state, id).map(({ key, route }) => {
      const img = into => { const rel = `captures/${into}/${safe(id)}/${key}.png`; return has(rel) ? `<a href="${esc(rel)}"><img loading="lazy" src="${esc(rel)}" alt="${esc(`${id} ${key} ${into}`)}"></a>` : '<p class="note">not captured</p>'; };
      return `<figure><figcaption>${esc(key)} · ${esc(route.path)}${route.name ? ' · ' + esc(route.name) : ''}</figcaption><div class="pair"><div><b>Before</b>${img('baseline')}</div><div><b>After</b>${img('after')}</div></div></figure>`;
    }).join('');
    const v = p.verdicts || {};
    return `<section id="${esc(id)}"><h2>${esc(id)} <small>${esc(p.type || '')} · ${esc(p.status || 'pending')}${p.commit ? ' · ' + esc(String(p.commit).slice(0, 8)) : ''}</small></h2>
<p>Checks: compare ${esc(v.compare || 'not run')}${f?.summary ? ` (hard ${f.summary.hard}, review ${f.summary.review}, ignored ${f.summary.ignored})` : ''}${v.judge ? ` · verifier ${esc(v.judge)}` : ''}</p>
${part('Deliberate layout changes', sp, 'deliberate layout')}${part('New strings', sp, 'new strings')}${part('Suggestions needing a yes', sp, 'suggestions')}${judged(id)}${known(((last || f)?.already || []).filter(x => x.page === id))}${pairs}</section>`;
  }).join('\n');
  // The shared styling touches every page, so what it suggests and what its verifier noted come first.
  const fsp = spec('foundation'), shared = part('Deliberate layout changes', fsp, 'deliberate layout') + part('Suggestions needing a yes', fsp, 'suggestions') + judged('foundation')
    + known(last ? [] : (found('foundation')?.already || []).filter(x => !has(`findings/${safe(x.page)}.json`)), true);   // pages compared since then carry their own list
  const list = st => pages.filter(([, p]) => p.status === st || (st === 'manual' && p.capture === 'manual')).map(([id]) => `<a href="#${esc(id)}">${esc(id)}</a>`).join(', ') || 'none';
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>UI makeover report</title>
<style>body{font:15px/1.5 system-ui,sans-serif;margin:2rem auto;max-width:1500px;padding:0 1rem;color:#1a1a1a;background:#fafafa}h2{margin-top:3rem;border-top:1px solid #ccc;padding-top:1rem}small{font-weight:400;color:#666}
.pair{display:grid;grid-template-columns:1fr 1fr;gap:1rem}.pair img{max-width:100%;border:1px solid #ccc;display:block}figure{margin:1.5rem 0}figcaption{font-weight:600;margin-bottom:.4rem}
pre{white-space:pre-wrap;background:#fff;border:1px solid #ddd;padding:.75rem;border-radius:6px}.note{color:#8a4b00}nav a{margin-right:.6rem}</style></head><body>
<h1>UI makeover: ${esc(state.design || state.name || '')}</h1>
<p>Branch <code>${esc(state.branch || '(none yet)')}</code>, from <code>${esc(state.baseBranch || '')}</code>. Mode: ${esc(state.mode || 'restyle')}. Layout freedom: ${esc(state.freedom || 'layout')}.</p>
<p>${pages.length} pages: ${count('done')} done, ${count('parked')} parked, ${pages.length - count('done') - count('parked')} not finished.</p>
<p><b>Needs attention (parked):</b> ${list('parked')}<br><b>Check by hand:</b> ${list('manual')}</p>
<p class="note"><b>Honest limits.</b> ${esc(LIMITS)}</p>
<nav>${shared ? '<a href="#foundation">shared styling</a>' : ''}${pages.map(([id]) => `<a href="#${esc(id)}">${esc(id)}</a>`).join('')}</nav>
${shared ? `<section id="foundation"><h2>Shared styling <small>tokens, shell and shared components: it shows on every page</small></h2>${shared}</section>` : ''}
${body}</body></html>`;
  const out = path.join(dir, 'report.html'); fs.writeFileSync(out, html);
  return out;
}

// ---------- declared steps (capture states and rebuild scenarios) ----------

async function expectStep(page, e, requests) {
  if (e.text !== undefined) return page.getByText(String(e.text)).first().waitFor({ timeout: 5000 });
  if (e.role) return page.getByRole(e.role, { name: e.name, exact: true }).first().waitFor({ timeout: 5000 });
  const ok = () => (e.url !== undefined ? glob(trimSlash(String(e.url))).test(trimSlash(new URL(page.url()).pathname)) : requests.some(r => r.startsWith(`${e.request} {`)));
  for (const t0 = Date.now(); Date.now() - t0 < 5000; await sleep(100)) if (ok()) return;
  throw new Error(`expected ${e.url !== undefined ? 'url ' + e.url : 'request ' + e.request}`);
}

/**
 * Declared steps, shared by captures (profile.variants[].steps, routes[].steps) and scenario files. Data, never code.
 *   { goto } { click: T } { hover: T } { fill: T + value } { select: T + value } { press } { scroll: px | "bottom" | T }
 *   { dialog: accept|dismiss } { expect: { text | url | role+name | request } }
 * T = { role, name } or { text }, matched exactly. Never a CSS selector: class names are what a restyle changes.
 * ponytail: a number scrolls the window only (for an inner scroller, scroll to a target inside it); `expect: { request }` only
 * works in a scenario, where writes are recorded.
 */
async function runSteps(o, steps, { base, requests = [] } = {}) {
  const { page } = o;
  const by = t => {
    if (!t?.role && t?.text === undefined) throw new Error('a step target needs { role, name } or { text }');
    return (t.role ? page.getByRole(t.role, { name: t.name, exact: true }) : page.getByText(String(t.text), { exact: true })).first();
  };
  for (const [i, st] of steps.entries()) {
    try {
      if (st.goto !== undefined) { const t = new URL(String(st.goto), base); if (t.origin !== o.origin) throw new Error('goto leaves the app'); await page.goto(t.href, { waitUntil: 'domcontentloaded', timeout: 30000 }); }
      else if (st.click) await by(st.click).click({ timeout: 5000 });
      else if (st.hover) await by(st.hover).hover({ timeout: 5000 });
      else if (st.fill) await by(st.fill).fill(String(st.fill.value ?? ''), { timeout: 5000 });
      else if (st.select) await by(st.select).selectOption(String(st.select.value ?? ''), { timeout: 5000 });
      else if (st.press) await page.keyboard.press(String(st.press));
      else if (st.scroll !== undefined) {
        if (typeof st.scroll === 'object') await by(st.scroll).scrollIntoViewIfNeeded({ timeout: 5000 });
        else await page.evaluate(y => window.scrollTo({ top: y === 'bottom' ? document.documentElement.scrollHeight : Number(y) || 0, behavior: 'instant' }), st.scroll);
      }
      else if (st.dialog) o.mode.dialog = st.dialog === 'accept' ? 'accept' : 'dismiss';
      else if (st.expect) await expectStep(page, st.expect, requests);
      else throw new Error('unknown step');
      if (!st.expect && !st.dialog) await settle(page, o.pending, 5000);
    } catch (e) { throw Object.assign(e instanceof Error ? e : new Error(String(e)), { step: i + 1 }); }
  }
}

// ---------- scenario (rebuild mode): the same declared steps on the old app and on the new one ----------

/**
 * .makeover/scenarios/<page>.json = { variant?, steps: [...], respond?: { "POST /api/x": { status, json } } }: data, never code.
 * The steps are the ones `runSteps` knows. A variant's own steps (a language switch) are not run here: put them in the scenario.
 * Writes never reach the server: they are answered from `respond` (default 200 {}) and recorded as "METHOD path {body keys}".
 * A request classified "allow" goes to the server and is recorded too; one classified "ignore" is dropped, as in a capture.
 * ponytail: no per-scenario "let this write through"; add it (behind the user's yes) when a flow cannot be faked.
 */
export async function scenario({ dir, state, page: id, on, base, auth }) {
  const sc = readJson(path.join(dir, 'scenarios', `${safe(id)}.json`));
  if (!sc || !Array.isArray(sc.steps)) return { verdict: 'INVALID', lines: [`no scenario file .makeover/scenarios/${safe(id)}.json`] };
  const profile = state.profile || {}, variant = variantsOf(state).find(v => v.name === sc.variant) || variantsOf(state)[0];
  const respond = Object.entries(sc.respond || {}).map(([k, v]) => { const m = /^(\S+)\s+(\S+)$/.exec(k.trim()); return m && { method: m[1].toUpperCase(), re: glob(m[2]), v }; }).filter(Boolean);
  const requests = [], fakesAuth = respond.some(r => r.v?.status === 401 || r.v?.status === 403);
  const onWrite = (rt, { rq, method, u, mine, act, key }) => {
    if (!mine || act === 'ignore') return quietly(rt.abort('blockedbyclient'));   // "ignore" = a poll or stream: it fires when it likes, so recording it would make two runs differ
    let body = null; try { body = JSON.parse(rq.postData() || 'null'); } catch {}
    requests.push(`${key} {${body && typeof body === 'object' ? Object.keys(body).sort().join(',') : ''}}`);
    if (act === 'allow') return quietly(rt.continue());
    const r = respond.find(r => r.method === method && r.re.test(u.pathname))?.v || {};
    return quietly(rt.fulfill({ status: r.status || 200, contentType: 'application/json', body: JSON.stringify(r.json ?? {}) }));
  };
  const browser = await launch();
  try {
    const o = await open(browser, { profile, base, variant, auth, onWrite });
    try { await runSteps(o, sc.steps, { base, requests }); } catch (e) {
      // A 401/403 that the scenario did not fake itself means the login was not accepted: that is not the scenario failing.
      if (o.snap.auth && !fakesAuth) throw bad('AUTH_EXPIRED', `a request was answered 401 or 403 (step ${e.step} then failed)`);
      return { verdict: 'SCENARIO_FAIL', lines: [`step ${e.step}: ${first(e)}`] };
    } finally { await quietly(o.context.close()); }
  } finally { await quietly(browser.close()); }
  writeJson(path.join(dir, 'scenarios', `${safe(id)}.${on}.json`), { on, at: new Date().toISOString(), scenario: sc, requests });
  if (on === 'old') return { verdict: 'SCENARIO_OK', lines: [`${sc.steps.length} steps passed on the old app; ${requests.length} data requests recorded`] };
  const old = readJson(path.join(dir, 'scenarios', `${safe(id)}.old.json`));
  if (!old) return { verdict: 'INVALID', lines: ['run it on the old app first (--on old): the old app is the reference'] };
  // The reference only counts for the scenario that produced it: otherwise a scenario edited to suit the new app would pass.
  if (JSON.stringify(old.scenario) !== JSON.stringify(sc)) return { verdict: 'INVALID', lines: ['the scenario changed since it ran on the old app: run it there again (--on old)'] };
  const diff = [...old.requests.filter(x => !requests.includes(x)).map(x => `missing on the new app: ${x}`), ...requests.filter(x => !old.requests.includes(x)).map(x => `only on the new app: ${x}`)];
  return diff.length ? { verdict: 'SCENARIO_DIFF', lines: diff } : { verdict: 'SCENARIO_OK', lines: [`${sc.steps.length} steps passed; same ${requests.length} data requests as the old app`] };
}

// ---------- selftest: plant one fault at a time in a built-in page; each must be caught ----------

function serve(fixed) {
  const html = f => {
    const on = x => f.split(',').includes(x);                                                  // f names the planted faults, comma-separated
    return `<!doctype html><html lang="en" dir="${on('dir') ? 'rtl' : 'ltr'}"><head><meta charset="utf-8"><title>mk selftest</title></head><body>
<h1>Orders</h1><h2 id="y"></h2>
<input type="search" placeholder="Search orders">
${on('nosave') ? '' : '<button id="save" onclick="save()">Save</button>'}
<a href="/orders/123${on('link') ? '/edit' : ''}">Open</a>
<div id="row"${on('noclick') ? '' : ' onclick="void 0"'}>Row action</div>
<button id="rnd"></button>
<button onclick="${on('nodetails') ? 'void 0' : "document.getElementById('more').hidden = false"}">More</button>
<div id="more" hidden><h3>Details</h3><button>Archive</button></div>
${on('rawkey') ? '<p>orders.empty_title</p>' : ''}${on('overflow') ? '<div style="width:3000px;height:4px"></div>' : ''}${on('overlay') ? '<div style="position:fixed;inset:0;z-index:99"></div>' : ''}
${on('cut') ? '<p style="width:60px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis">A sentence far too long for its box</p>' : ''}${on('low') ? '<p style="color:#bbb">Pale grey words</p>' : ''}
${on('wide') ? '<div style="min-width:700px;height:4px"></div>' : ''}${on('tall') ? '<div style="height:4000px"></div>' : ''}
<script>
const t0 = Date.now();   // a Date-based delay, like a debounce: it must still finish under the pinned clock
(function wait() { if (Date.now() - t0 < 40) return setTimeout(wait, 10); document.getElementById('y').textContent = 'year ' + new Date().getFullYear(); })();
document.getElementById('rnd').textContent = 'r' + Math.random().toString(36).slice(2, 9);
function save() { fetch('/api/save', { method: 'POST', body: JSON.stringify(${on('keys') ? '{ a: 1, c: 3 }' : '{ a: 1, b: 2 }'}) }).catch(() => {}); }
fetch('/api/list', { method: 'POST', body: '{}' }); fetch('/api/me${on('401') ? '?deny=1' : ''}');
${on('console') ? "console.error('boom');" : ''}${on('post') ? 'save();' : ''}
</script></body></html>`;
  };
  const srv = http.createServer((q, s) => {
    const u = new URL(q.url, 'http://x');
    if (u.pathname.startsWith('/api/')) { s.writeHead(u.searchParams.has('deny') ? 401 : 200, { 'content-type': 'application/json' }); return s.end('{}'); }
    s.writeHead(200, { 'content-type': 'text/html' }); s.end(html(fixed || u.searchParams.get('fault') || 'none'));
  });
  return new Promise(r => srv.listen(0, '127.0.0.1', () => r(srv)));
}

export async function selftest() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mk-browser-')), failed = [], seen = []; let ran = 0;
  const srv = await serve(), base = `http://127.0.0.1:${srv.address().port}`;
  // Every run takes two shots: the page as it loads, and one page state reached by a declared click.
  const st = (fault, clock = false, more = []) => ({ profile: { requests: { 'POST /api/list': 'allow' }, clock, widths: [600] }, pages: { t: { status: 'done', routes: [
    { path: `/?fault=${fault}` }, { path: `/?fault=${fault}`, name: 'details', steps: [{ click: { role: 'button', name: 'More' } }] }, ...more] } } });
  const t = (name, ok, got = '') => { ran++; seen.push(`${name}: ${got || (ok ? 'ok' : 'failed')}`); if (!ok) failed.push(`${name}${got ? ` (got ${got})` : ''}`); };
  const snap = (into, key) => readJson(snapFile(tmp, into, 't', key)), put = (key, o) => writeJson(snapFile(tmp, 'baseline', 't', key), o), pic = key => snapFile(tmp, 'clock', 't', key, 'png');
  const plant = (f, s) => { fs.mkdirSync(path.dirname(path.join(tmp, f)), { recursive: true }); fs.writeFileSync(path.join(tmp, f), s); };
  const says = r => r.findings.map(f => `[${f.tier}] ${f.kind} @${f.where}: ${f.what}`).join(' | ') || r.invalid[0] || 'nothing';
  try {
    for (const into of ['baseline', 'baseline2']) await capture({ dir: tmp, state: st('none'), pages: ['t'], into, base });
    volatile({ dir: tmp, state: st('none'), pages: ['t'] });
    // fault → the verdict it must give, and (for the newer checks) what one of its findings must say
    const cases = {
      none: 'pass', nosave: 'hard', overlay: 'hard', link: 'hard', console: 'hard', noclick: 'hard', dir: 'hard', rawkey: 'hard', overflow: 'hard', post: 'invalid', 401: 'auth',
      cut: ['review', /cut off by their own box: "A sentence far too long/], low: ['review', /at 1\.9\d?:1 \(#bbbbbb on #ffffff/], wide: ['hard', /sideways at 600px wide/], nodetails: ['hard', /heading "Details" is gone/],
    };
    for (const [fault, want] of Object.entries(cases)) {
      const c = await capture({ dir: tmp, state: st(fault), pages: ['t'], into: 'after', base }), r = compare({ dir: tmp, state: st(fault), pages: ['t'] }), [tier, re] = [].concat(want);
      // hard before invalid: under the overlay the state's click fails (invalid) while the first shot shows why (hard)
      const got = c.auth ? 'auth' : r.findings.some(f => f.tier === 'hard') ? 'hard' : r.invalid.length ? 'invalid' : r.findings.length ? 'review' : 'pass';
      const only = fault !== 'nodetails' || r.findings.every(f => f.where.join() === '1-default');   // a fault that only the page state shows is reported for that shot alone
      t(`browser:${fault}`, got === tier && (!re || r.findings.some(f => re.test(f.what))) && only, `${got}${r.findings[0] ? ': ' + r.findings[0].what : r.invalid[0] ? ': ' + r.invalid[0] : ''}`);
    }

    // A pinned clock, a page taller than one readable picture, and a declared click that must still work under that clock.
    await capture({ dir: tmp, state: st('tall', '2031-05-05T00:00:00Z'), pages: ['t'], into: 'clock', base });
    const k0 = snap('clock', '0-default'), k1 = snap('clock', '1-default'), parts = (k0?.slices || []).map(f => pic(f.replace(/\.png$/, ''))), sizes = parts.map(pngSize);
    t('browser:fixed-clock', k0?.aria.some(a => a.name === 'year 2031'));
    t('browser:slices', parts.length >= 2 && sizes.every(([, h]) => h <= 1560) && sizes.reduce((n, [, h]) => n + h, 0) === pngSize(pic('0-default'))[1] && !fs.readFileSync(parts[0]).equals(fs.readFileSync(parts[1])), `${parts.length} slices, heights ${sizes.map(s => s[1])}`);
    t('browser:state', k1?.aria.some(a => a.role === 'heading' && a.name === 'Details') && !k1.slices.length && pngSize(pic('1-default'))[1] === 900, k1?.invalid[0]);

    // One capture, four comparisons.
    const both = 'low,cut,wide', S = st(both), S3 = st(both, false, [{ path: `/?fault=${both}` }, { path: `/?fault=${both}`, name: 'late state', steps: [{ click: { role: 'button', name: 'More' } }] }]);
    await capture({ dir: tmp, state: S3, pages: ['t'], into: 'after', base });
    // 1. A shot declared after the baseline was taken: checked on its own, and nothing it shows is a hard finding.
    const r1 = compare({ dir: tmp, state: S3, pages: ['t'] }), solo = r1.findings.filter(f => f.where.includes('2-default'));
    t('browser:after-only', !r1.invalid.length && solo.some(f => f.kind === 'no-before') && solo.every(f => f.tier === 'review') && solo.some(f => f.kind === 'overflow' && /cannot tell/.test(f.what))
      && r1.findings.filter(f => f.where.includes('3-default')).map(f => f.kind).join() === 'no-before', says({ ...r1, findings: r1.findings.filter(f => f.where.some(w => /^[23]-/.test(w))) }));   // the late state repeats nothing its page already shows
    // 2. A baseline taken before these checks existed: the same defects are review notes that say so, never hard.
    const older = ({ cut, low, page: { widths, ...page }, ...rest }) => ({ ...rest, page });
    for (const key of ['0-default', '1-default']) put(key, older(snap('baseline', key)));
    const r2 = compare({ dir: tmp, state: S, pages: ['t'] });
    t('browser:old-baseline', !r2.invalid.length && !r2.findings.some(f => f.tier === 'hard') && ['cut-off', 'low-contrast', 'overflow'].every(k => r2.findings.some(f => f.kind === k && /not recorded before/.test(f.what))), says(r2));
    // 3. Defects that were there before and still are: not findings, but listed.
    for (const key of ['0-default', '1-default']) put(key, snap('after', key));
    const r3 = compare({ dir: tmp, state: S, pages: ['t'] });
    t('browser:already-there', !r3.invalid.length && !r3.findings.length && ['cut off', 'low contrast', 'scrolls sideways at 600px'].every(w => r3.already.some(x => x.what.startsWith(w))), `${says(r3)}; already: ${r3.already.map(x => x.what).join(' | ')}`);
    // 4. ...unless one of them got clearly worse.
    const paler = snap('baseline', '0-default'); for (const l of paler.low) l.ratio = 3; put('0-default', paler);
    const r4 = compare({ dir: tmp, state: S, pages: ['t'] });
    t('browser:got-worse', r4.findings.length === 1 && r4.findings[0].kind === 'low-contrast' && /was 3:1/.test(r4.findings[0].what) && r4.findings[0].where.join() === '0-default', says(r4));

    // The report carries what the verifier noted, what the shared styling suggested, and what was already wrong.
    plant('findings/t.verdict.md', '# t: PASS\n\n## Findings\n\nnone\n\n## Notes\n\n- planted note\n\n## Not looked at\n\nnothing\n');
    plant('specs/foundation.md', '# foundation\n\n## Suggestions needing a yes\n\n1. planted suggestion\n\n### detail\n\nstill inside\n\n## Foundation requests\n\nnot shown\n');
    writeJson(path.join(tmp, 'findings/t.json'), { already: r3.already });
    const html = fs.readFileSync(report({ dir: tmp, state: st('none') }), 'utf8');
    t('browser:report', ['<img', 'planted note', 'planted suggestion', 'still inside', 'Already there before the change', 'cut off: ', '· details</figcaption>', 'href="#foundation"'].every(s => html.includes(s)) && !html.includes('not shown') && !html.includes('Not looked at by'));

    const authFile = path.join(tmp, 'auth.json');
    const lg = await login({ appUrl: base, authKeys: ['tok'], out: authFile, headless: true, timeout: 15000, poke: p => p.evaluate(() => { localStorage.setItem('tok', 'abc'); localStorage.setItem('other', 'x'); }) });
    t('browser:login', lg.keys === 1 && readJson(authFile).origins[0].localStorage.length === 1 && (fs.statSync(authFile).mode & 0o777) === 0o600);
    writeJson(path.join(tmp, 'scenarios/t.json'), { steps: [{ goto: '/' }, { scroll: 'bottom' }, { hover: { text: 'Row action' } }, { click: { role: 'button', name: 'Save' } }, { expect: { request: 'POST /api/save' } }] });
    const run = (on, b) => scenario({ dir: tmp, state: st('none'), page: 't', on, base: b });
    const s1 = await run('old', base), s2 = await run('new', base);
    const srv2 = await serve('keys'), s3 = await run('new', `http://127.0.0.1:${srv2.address().port}`); srv2.close();
    t('browser:scenario-old', s1.verdict === 'SCENARIO_OK', `${s1.verdict} ${s1.lines[0]}`);
    t('browser:scenario-same', s2.verdict === 'SCENARIO_OK', `${s2.verdict} ${s2.lines[0]}`);
    t('browser:scenario-changed', s3.verdict === 'SCENARIO_DIFF', `${s3.verdict} ${s3.lines[0]}`);
    writeJson(path.join(tmp, 'scenarios/t.json'), { steps: [{ goto: '/' }, { expect: { text: 'Orders' } }] });
    const s5 = await run('new', base);
    t('browser:scenario-edited-after-old', s5.verdict === 'INVALID' && /scenario changed/.test(s5.lines[0]), `${s5.verdict} ${s5.lines[0]}`);
    writeJson(path.join(tmp, 'scenarios/u.json'), { steps: [{ goto: '/' }, { expect: { text: 'never on the page' } }] });
    const srv3 = await serve('401'), s4 = await scenario({ dir: tmp, state: st('none'), page: 'u', on: 'old', base: `http://127.0.0.1:${srv3.address().port}` }).catch(e => e); srv3.close();
    t('browser:scenario-login-rejected', s4.verdict === 'AUTH_EXPIRED', `${s4.verdict} ${s4.message || s4.lines?.[0]}`);
  } finally { srv.close(); fs.rmSync(tmp, { recursive: true, force: true }); }
  return { ran, failed, seen };
}
