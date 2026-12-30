/* =====================================================================
   Darvan Label Scanner — front-end (plain JavaScript, no build step)
   Views:  Login  ·  Worker (scan + own counters)  ·  Admin (dashboard + users)
   Demo:   open index.html?demo=worker  or  ?demo=admin  (no Supabase needed)
   ===================================================================== */
(() => {
  'use strict';

  const CFG = window.APP_CONFIG || {};
  const APP_NAME = CFG.APP_NAME || 'Label Scanner';
  const TZ = 'Asia/Baghdad'; // Erbil local time (UTC+3, no daylight saving)
  const EXCELJS_URL = 'https://cdn.jsdelivr.net/npm/exceljs@4.4.0/dist/exceljs.min.js';

  // Columns of every scan. Add a new column here (and in the database) to extend.
  const FIELDS = [
    { key: 'serial',       label: 'Serial No.' },
    { key: 'tag',          label: 'Tag No.' },
    { key: 'model',        label: 'Model' },
    { key: 'description',  label: 'Description' },
    { key: 'range',        label: 'Range' },
    { key: 'manufacturer', label: 'Manufacturer' },
    { key: 'size',         label: 'Size' },
    { key: 'location',     label: 'Location' }, // admin fills this in
  ];
  const AI_FIELDS = FIELDS.filter((f) => f.key !== 'location');
  // Why a worker typed an entry in instead of photographing the label (same list as the server).
  const MANUAL_REASONS = ['No label on the equipment', 'Label damaged or unreadable', "Can't reach the label", 'Camera or phone problem', 'Other'];

  const params = new URLSearchParams(location.search);
  const DEMO = params.get('demo');
  const isConfigured = !!CFG.SUPABASE_URL && !/YOUR-/.test(CFG.SUPABASE_URL)
    && !!CFG.SUPABASE_ANON_KEY && !/YOUR-/.test(CFG.SUPABASE_ANON_KEY);

  const $app = document.getElementById('app');
  document.title = APP_NAME;
  let api; // data layer (real Supabase or demo)

  /* ------------------------------------------------------------------
     Small helpers
     ------------------------------------------------------------------ */
  // h('div', {class:'x', onclick: fn}, child, child…) → DOM element (text is never parsed as HTML)
  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (v == null || v === false) continue;
        if (k === 'class') el.className = v;
        else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
        else if (k === 'value' || k === 'checked' || k === 'disabled' || k === 'selected') el[k] = v;
        else el.setAttribute(k, v === true ? '' : v);
      }
    }
    for (const c of kids.flat(Infinity)) {
      if (c == null || c === false) continue;
      el.append(c instanceof Node ? c : String(c));
    }
    return el;
  }
  function svg(markup, size = 22) {
    const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('width', size); s.setAttribute('height', size);
    s.setAttribute('fill', 'none'); s.setAttribute('stroke', 'currentColor'); s.setAttribute('stroke-width', '2');
    s.setAttribute('stroke-linecap', 'round'); s.setAttribute('stroke-linejoin', 'round'); s.setAttribute('aria-hidden', 'true');
    s.innerHTML = markup; // static icon markup only
    return s;
  }
  const ICON = {
    logo: '<path d="M4 8V5a1 1 0 0 1 1-1h3M16 4h3a1 1 0 0 1 1 1v3M20 16v3a1 1 0 0 1-1 1h-3M8 20H5a1 1 0 0 1-1-1v-3"/><rect x="7.5" y="9" width="9" height="6" rx="1"/>',
    camera: '<path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z"/><circle cx="12" cy="13" r="3.5"/>',
    excel: '<path d="M14 3v4a1 1 0 0 0 1 1h4"/><path d="M17 21H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h7l5 5v11a2 2 0 0 1-2 2z"/><path d="m9 12 4 5M13 12l-4 5"/>',
    refresh: '<path d="M21 12a9 9 0 1 1-3-6.7L21 8"/><path d="M21 3v5h-5"/>',
    filter: '<path d="M3 5h18l-7 8.5V19l-4 2v-7.5z"/>',
    pencil: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/>',
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
    moon: '<path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/>',
    rotL: '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/>',
    rotR: '<path d="M21 12a9 9 0 1 1-3-6.7L21 8"/><path d="M21 3v5h-5"/>',
    zoomIn: '<circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3M11 8v6M8 11h6"/>',
    zoomOut: '<circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3M8 11h6"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    lock: '<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
    gear: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    keyboard: '<rect x="2" y="6" width="20" height="12" rx="2"/><path d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01M7 14h10"/>',
    check: '<path d="M20 6 9 17l-5-5"/>',
  };
  function toast(msg, kind = 'info') {
    const t = h('div', { class: `toast toast-${kind}`, role: 'status' }, msg);
    document.body.append(t);
    requestAnimationFrame(() => t.classList.add('show'));
    setTimeout(() => { t.classList.remove('show'); setTimeout(() => t.remove(), 300); }, 3500);
  }
  const DTF = new Intl.DateTimeFormat('en-GB', {
    timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  });
  const parts = (d) => Object.fromEntries(DTF.formatToParts(d).map((p) => [p.type, p.value]));
  // "2026-11-26 14:05" in Erbil time
  function fmtDateTime(iso) { const p = parts(new Date(iso)); return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`; }
  // Erbil calendar date, optionally shifted by N days → "2026-11-26"
  function erbilDate(offsetDays = 0) { const p = parts(new Date(Date.now() + offsetDays * 864e5)); return `${p.year}-${p.month}-${p.day}`; }
  function loadScript(src, globalName) {
    if (window[globalName]) return Promise.resolve();
    return new Promise((res, rej) => {
      const s = document.createElement('script');
      s.src = src; s.onload = res; s.onerror = () => rej(new Error('Could not load ' + src));
      document.head.append(s);
    });
  }
  function loadImg(src) {
    return new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('Image failed to load')); i.src = src; });
  }
  // Shrink a camera photo to max 1600px and JPEG ~80% (≈200–350 KB) before upload.
  async function compressImage(file, maxSide = 1600, quality = 0.82) {
    const url = URL.createObjectURL(file);
    try {
      const img = await loadImg(url);
      const s = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
      const c = document.createElement('canvas');
      c.width = Math.round(img.naturalWidth * s); c.height = Math.round(img.naturalHeight * s);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      return c.toDataURL('image/jpeg', quality);
    } finally { URL.revokeObjectURL(url); }
  }
  function spinner(text) { return h('div', { class: 'spinner-box' }, h('div', { class: 'spinner' }), text); }
  // Wide tables: a second scrollbar on TOP, drag sideways with the mouse, and ‹ › buttons.
  function scrollableTable(table) {
    const wrap = h('div', { class: 'table-wrap' }, table);
    const topBar = h('div', { class: 'top-scroll', 'aria-hidden': 'true' }, h('div'));
    const step = (dir) => wrap.scrollBy({ left: dir * wrap.clientWidth * 0.7, behavior: 'smooth' });
    const box = h('div', { class: 'table-box' },
      topBar, wrap,
      h('button', { class: 'pan-btn left', title: 'Scroll left', 'aria-label': 'Scroll left', onclick: () => step(-1) }, '‹'),
      h('button', { class: 'pan-btn right', title: 'Scroll right', 'aria-label': 'Scroll right', onclick: () => step(1) }, '›'));
    function sync() {
      topBar.firstChild.style.width = wrap.scrollWidth + 'px';
      const max = wrap.scrollWidth - wrap.clientWidth;
      box.classList.toggle('can-pan', max > 2);
      box.classList.toggle('at-start', wrap.scrollLeft <= 2);
      box.classList.toggle('at-end', wrap.scrollLeft >= max - 2);
    }
    // Keep both scrollbars together; whichever one the user moves "leads" so they don't fight.
    let lead = null, leadTimer = 0;
    const follow = (who) => { lead = who; clearTimeout(leadTimer); leadTimer = setTimeout(() => { lead = null; }, 150); };
    wrap.addEventListener('scroll', () => {
      if (lead !== 'top') { follow('wrap'); topBar.scrollLeft = wrap.scrollLeft; }
      sync();
    });
    topBar.addEventListener('scroll', () => {
      if (lead !== 'wrap') { follow('top'); wrap.scrollLeft = topBar.scrollLeft; }
    });
    if (window.ResizeObserver) new ResizeObserver(sync).observe(table);
    // Rows slide in one after another when the table is (re)drawn.
    const body = table.tBodies[0];
    if (body) {
      new MutationObserver(() => {
        [...body.rows].forEach((tr, i) => tr.style.setProperty('--i', Math.min(i, 24)));
        sync();
      }).observe(body, { childList: true });
    }
    // Click-and-drag anywhere on the table (not on buttons, photos or text boxes) to move sideways.
    let drag = null;
    wrap.addEventListener('pointerdown', (e) => {
      if (e.pointerType !== 'mouse' || e.button !== 0) return;
      if (e.target.closest('button, a, input, textarea, select, img, .act-text')) return;
      drag = { x: e.clientX, left: wrap.scrollLeft, moved: false, id: e.pointerId };
    });
    wrap.addEventListener('pointermove', (e) => {
      if (!drag) return;
      const dx = e.clientX - drag.x;
      if (!drag.moved && Math.abs(dx) > 5) { drag.moved = true; wrap.classList.add('panning'); wrap.setPointerCapture(drag.id); }
      if (drag.moved) wrap.scrollLeft = drag.left - dx;
    });
    const end = () => {
      if (drag && drag.moved) wrap.dataset.panned = String(Date.now()); // so the drag doesn't count as a row click
      drag = null; wrap.classList.remove('panning');
    };
    wrap.addEventListener('pointerup', end);
    wrap.addEventListener('pointercancel', end);
    requestAnimationFrame(sync);
    return box;
  }

  // ----- "Add to home screen" banner (shown to everyone until the app is installed) -----
  const INSTALL_SNOOZE = 'darvan-install-later';
  let installPrompt = null; // Android / Chrome / Edge give us a real "Install" button
  const isInstalled = () => (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) || window.navigator.standalone === true;
  const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const redrawInstall = () => document.querySelectorAll('.install-banner').forEach((b) => b._draw && b._draw());
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installPrompt = e; redrawInstall(); });
  window.addEventListener('appinstalled', () => { installPrompt = null; document.querySelectorAll('.install-banner').forEach((b) => b.remove()); });

  function installBanner() {
    if (isInstalled()) return '';
    try { if (Date.now() < (+localStorage.getItem(INSTALL_SNOOZE) || 0)) return ''; } catch (_) { /* no storage */ }
    const el = h('section', { class: 'install-banner', role: 'region', 'aria-label': 'Install the app' });
    const shareIcon = svg('<path d="M12 3v12"/><path d="m7 8 5-5 5 5"/><path d="M5 12v7a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-7"/>', 16);
    function draw() {
      let how;
      if (installPrompt) {
        how = h('button', {
          class: 'btn btn-primary btn-sm',
          onclick: async () => {
            const p = installPrompt;
            installPrompt = null;
            p.prompt();
            const choice = await p.userChoice.catch(() => ({}));
            if (choice.outcome === 'accepted') el.remove(); else draw();
          },
        }, svg(ICON.plus, 14), 'Install app');
      } else if (isIOS) {
        how = h('div', { class: 'install-how' }, '1. Tap ', h('span', { class: 'ios-share' }, shareIcon), h('b', null, ' Share'),
          ' at the bottom of Safari   2. Choose ', h('b', null, 'Add to Home Screen'), '   3. Tap ', h('b', null, 'Add'));
      } else {
        how = h('div', { class: 'install-how' }, 'Open the browser menu ', h('b', null, '⋮'), ' and choose ',
          h('b', null, 'Install app'), ' or ', h('b', null, 'Add to Home screen'), '.');
      }
      el.replaceChildren(
        h('img', { class: 'install-icon', src: 'icons/icon-192.png', alt: '' }),
        h('div', { class: 'install-text' },
          h('div', { class: 'install-title' }, 'Add Darvan Scan to your home screen'),
          h('div', { class: 'sub' }, 'It opens full-screen like a normal app — one tap to check in and scan.'),
          how),
        h('button', {
          class: 'install-close', title: 'Remind me tomorrow', 'aria-label': 'Remind me tomorrow',
          onclick: () => { try { localStorage.setItem(INSTALL_SNOOZE, String(Date.now() + 864e5)); } catch (_) { /* ignore */ } el.remove(); },
        }, '×'));
    }
    el._draw = draw;
    draw();
    return el;
  }

  // Numbers count up smoothly (worker counters).
  function countUp(el, to) {
    const from = parseInt(el.textContent, 10) || 0;
    to = Number(to) || 0;
    if (from === to || window.matchMedia('(prefers-reduced-motion: reduce)').matches) { el.textContent = to; return; }
    const t0 = performance.now(), dur = 700;
    const tick = (t) => {
      const p = Math.min(1, (t - t0) / dur), e = 1 - Math.pow(1 - p, 3);
      el.textContent = Math.round(from + (to - from) * e);
      if (p < 1) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }

  // Soft "ripple" where a button is pressed.
  document.addEventListener('pointerdown', (e) => {
    const b = e.target.closest && e.target.closest('.btn, .tab');
    if (!b || b.disabled) return;
    const r = b.getBoundingClientRect(), size = Math.max(r.width, r.height);
    const s = document.createElement('span');
    s.className = 'ripple';
    s.style.cssText = `width:${size}px;height:${size}px;left:${e.clientX - r.left - size / 2}px;top:${e.clientY - r.top - size / 2}px`;
    b.prepend(s); // first child, so code that reads a button's last text node is unaffected
    setTimeout(() => s.remove(), 650);
  });

  function lightbox(src) {
    const lb = h('div', { class: 'lightbox', onclick: () => lb.remove() }, h('img', { src, alt: 'Label photo' }));
    const esc = (e) => { if (e.key === 'Escape') { lb.remove(); document.removeEventListener('keydown', esc); } };
    document.addEventListener('keydown', esc);
    document.body.append(lb);
  }

  /* ------------------------------------------------------------------
     How a scan was entered: photo (checked by the worker) or typed in
     ------------------------------------------------------------------ */
  const has = (o, k) => !!o && typeof o === 'object' && Object.prototype.hasOwnProperty.call(o, k);
  const aiOf = (r) => (r.ai_raw && typeof r.ai_raw === 'object' && !r.ai_raw.error ? r.ai_raw : null);
  const isUnchecked = (r) => r.confirmed_at === null; // draft: AI read it, worker has not checked & saved yet
  // Fields the worker corrected after the AI read the photo.
  function workerFixes(r) {
    const ai = aiOf(r), w = r.worker_values;
    if (!ai || !w || typeof w !== 'object') return [];
    return AI_FIELDS.filter((f) => has(ai, f.key) && has(w, f.key) && (ai[f.key] || '') !== (w[f.key] || ''));
  }
  // Text used by the admin's filter, search and Excel.
  function entryOf(r) {
    if (isUnchecked(r)) return 'Not checked yet';
    if (r.source === 'manual') return 'Typed in';
    return workerFixes(r).length ? 'Photo · fixed by worker' : 'Photo';
  }
  function entryBadge(r) {
    if (isUnchecked(r)) return h('span', { class: 'badge badge-dup', title: 'The worker has not checked and saved this scan yet' }, 'Not checked yet');
    if (r.source === 'manual') {
      return h('div', { class: 'entry' }, h('span', { class: 'badge badge-warn' }, '⌨ Typed in'),
        r.manual_reason ? h('div', { class: 'sub' }, r.manual_reason) : null);
    }
    const fx = workerFixes(r);
    return h('div', { class: 'entry' }, h('span', { class: 'badge badge-off' }, 'Photo'),
      fx.length ? h('span', { class: 'badge badge-info', title: 'Worker corrected: ' + fx.map((f) => f.label).join(', ') }, `Worker fixed ${fx.length}`) : null);
  }

  /* ------------------------------------------------------------------
     Attendance helpers (worker screen, admin tab and demo share these)
     ------------------------------------------------------------------ */
  const LEAVE_TYPES = ['Sick', 'Personal', 'Emergency', 'Work errand', 'Other'];
  const tmin = (t) => +String(t).slice(0, 2) * 60 + +String(t).slice(3, 5);     // "08:30" → 510
  const hm = (t) => String(t).slice(0, 5);                                         // "08:30:00" → "08:30"
  const hhmm = (iso) => fmtDateTime(iso).slice(11);                                // Erbil HH:MM
  const erbilMin = (iso) => tmin(hhmm(iso));
  const erbilDay = (iso) => fmtDateTime(iso).slice(0, 10);
  const dowOf = (date) => new Date(date + 'T12:00:00Z').getUTCDay();             // 0 = Sunday
  const weekday = (date) => new Date(date + 'T12:00:00Z').toLocaleDateString('en-GB', { weekday: 'short', timeZone: 'UTC' });
  const DAY_ORDER = [6, 0, 1, 2, 3, 4, 5];                                         // Sat … Fri
  const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  function daysText(days) { return DAY_ORDER.filter((d) => days.includes(d)).map((d) => DAY_NAMES[d]).join(', ') || 'none'; }
  function fmtDur(m) { m = Math.max(0, Math.round(m)); return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`; }
  function fmtClock(m) { m = Math.round(m); return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`; }
  function dateRange(from, to) {
    const out = [];
    for (let d = new Date(from + 'T00:00:00Z'); d <= new Date(to + 'T00:00:00Z') && out.length < 400; d = new Date(d.getTime() + 864e5)) {
      out.push(d.toISOString().slice(0, 10));
    }
    return out;
  }
  // Same rules as the database trigger (used by demo mode).
  function attCompute(a, s) {
    a.work_date = erbilDay(a.check_in);
    a.off_day = !s.work_days.includes(dowOf(a.work_date));
    const tin = erbilMin(a.check_in);
    a.late_minutes = !a.off_day && tin > tmin(s.checkin_end) ? tin - tmin(s.checkin_end) : 0;
    if (!a.check_out) { a.early_minutes = 0; a.overtime_minutes = 0; a.checkout_kind = null; return a; }
    const tout = erbilMin(a.check_out);
    a.early_minutes = !a.off_day && tout < tmin(s.checkout_start) ? tmin(s.checkout_start) - tout : 0;
    const otFrom = Math.max(tmin(s.checkout_end), tin); // only time actually present after check-out closes
    a.overtime_minutes = !a.off_day && tout > otFrom ? tout - otFrom : 0;
    a.checkout_kind = a.leave_type ? 'leave' : a.overtime_minutes > 0 ? 'overtime' : 'normal';
    return a;
  }
  // Small dialog window used by "Work hours" and "Edit attendance".
  function openModal({ title, sub, body, actions }) {
    const back = h('div', { class: 'modal-backdrop' },
      h('div', { class: 'modal small', role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
        h('div', { class: 'modal-head' },
          h('div', null, h('h2', null, title), sub ? h('div', { class: 'sub' }, sub) : null),
          h('div', { class: 'spacer' }),
          h('button', { class: 'btn btn-secondary btn-sm', onclick: () => close() }, 'Close')),
        h('div', { class: 'modal-pad' }, body),
        h('div', { class: 'modal-foot' }, actions)));
    const onKey = (e) => { if (e.key === 'Escape') close(); };
    function close() { back.remove(); document.removeEventListener('keydown', onKey); document.body.style.overflow = ''; }
    document.body.append(back);
    document.body.style.overflow = 'hidden';
    document.addEventListener('keydown', onKey);
    return { close };
  }
  function demoBar() {
    if (!DEMO) return null;
    return h('div', { class: 'demo-bar' }, 'DEMO MODE — sample data, nothing is saved.',
      h('a', { href: '?demo=worker' }, 'Worker view'), h('a', { href: '?demo=admin' }, 'Admin view'));
  }
  // ----- Day / night theme (remembered on this device) -----
  const THEME_KEY = 'darvan-theme';
  function currentTheme() {
    return document.documentElement.getAttribute('data-theme')
      || (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  }
  function themeBtn(style) {
    const b = h('button', { class: `btn btn-sm icon-btn ${style === 'light' ? 'btn-secondary' : 'btn-ghost'}` });
    const draw = () => {
      const dark = currentTheme() === 'dark';
      b.replaceChildren(svg(dark ? ICON.sun : ICON.moon, 16), dark ? 'Day' : 'Night');
      b.title = dark ? 'Switch to day mode' : 'Switch to night mode';
    };
    b.addEventListener('click', () => {
      const next = currentTheme() === 'dark' ? 'light' : 'dark';
      document.documentElement.setAttribute('data-theme', next);
      try { localStorage.setItem(THEME_KEY, next); } catch (_) { /* private mode: not remembered */ }
      draw();
    });
    draw();
    return b;
  }

  function topbar(me, middle) {
    return h('header', { class: 'topbar' },
      h('div', { class: 'brand' }, svg(ICON.logo, 24), APP_NAME),
      middle || null,
      h('div', { class: 'spacer' }),
      h('div', { class: 'me' },
        themeBtn(),
        h('span', { class: 'me-name' }, me.full_name || me.username),
        h('button', { class: 'btn btn-ghost btn-sm', onclick: async () => { await api.logout(); route(); } }, 'Log out')));
  }

  /* ------------------------------------------------------------------
     Data layer — real Supabase
     ------------------------------------------------------------------ */
  function realApi() {
    const sb = window.supabase.createClient(CFG.SUPABASE_URL, CFG.SUPABASE_ANON_KEY);
    const toEmail = (u) => (u.includes('@') ? u.trim() : `${u.trim().toLowerCase()}@${CFG.USERNAME_DOMAIN || 'darvan.local'}`);
    async function fn(name, body) {
      const { data, error } = await sb.functions.invoke(name, { body });
      if (error) {
        let msg = error.message;
        try { const j = await error.context.json(); msg = j.error || msg; } catch (_) { /* ignore */ }
        throw new Error(msg);
      }
      if (data && data.error) throw new Error(data.error);
      return data;
    }
    return {
      async session() { const { data } = await sb.auth.getSession(); return data.session; },
      async login(u, p) {
        const { error } = await sb.auth.signInWithPassword({ email: toEmail(u), password: p });
        if (error) throw new Error(/banned/i.test(error.message) ? 'This account is disabled.' : 'Wrong username or password.');
      },
      async logout() { await sb.auth.signOut(); },
      async profile() {
        const { data: { user } } = await sb.auth.getUser();
        if (!user) return null;
        const { data, error } = await sb.from('profiles').select('*').eq('id', user.id).single();
        if (error) throw error;
        return data;
      },
      async stats() { const { data, error } = await sb.rpc('my_scan_stats'); if (error) throw error; return data; },
      // Photo → server saves it + AI reads it → returns a draft the worker must check.
      scan: (imageB64) => fn('scan-label', { image: imageB64 }),
      // Typed in (no label photo); the photo is optional and is not read by the AI.
      manualScan: ({ fields, reason, image }) => fn('scan-label', { action: 'manual', fields, reason, image: image || undefined }),
      discardScan: (id) => fn('scan-label', { action: 'discard', id }),
      async confirmScan(id, fields) {
        const { data, error } = await sb.rpc('confirm_my_scan', { p_id: id, p_fields: fields });
        if (error) throw new Error(error.message);
        return data;
      },
      async myPending() {
        const { data, error } = await sb.rpc('my_pending_scans');
        if (error) throw new Error(error.message);
        return data || [];
      },
      async listScans(f) {
        let q = sb.from('scans')
          .select('*, user:profiles!scans_user_id_fkey(username, full_name)')
          .order('created_at', { ascending: false }).limit(2000);
        if (f.from) q = q.gte('scan_date', f.from);
        if (f.to) q = q.lte('scan_date', f.to);
        if (f.user) q = q.eq('user_id', f.user);
        if (f.dupOnly) q = q.eq('is_duplicate', true);
        const { data, error } = await q;
        if (error) throw error;
        return data;
      },
      async updateScan(id, patch) {
        const { data, error } = await sb.from('scans').update(patch).eq('id', id)
          .select('id, is_duplicate, duplicate_of').single();
        if (error) throw error;
        return data;
      },
      async signedUrls(paths) {
        const uniq = [...new Set(paths.filter(Boolean))];
        if (!uniq.length) return {};
        const { data, error } = await sb.storage.from('labels').createSignedUrls(uniq, 3600);
        if (error) throw error;
        const map = {};
        data.forEach((d) => { if (d.signedUrl) map[d.path] = d.signedUrl; });
        return map;
      },
      async listProfiles() {
        const { data, error } = await sb.from('profiles').select('id, username, full_name, role').order('username');
        if (error) throw error;
        return data;
      },
      listUsers: () => fn('admin-users', { action: 'list' }).then((d) => d.users),
      createUser: (u) => fn('admin-users', { action: 'create', ...u }),
      resetPassword: (user_id, password) => fn('admin-users', { action: 'reset_password', user_id, password }),
      setActive: (user_id, active) => fn('admin-users', { action: 'set_active', user_id, active }),
      // ----- attendance -----
      async myAttendance(from, to) {
        const { data: s } = await sb.auth.getSession();
        const uid = s.session && s.session.user.id;
        const { data, error } = await sb.from('attendance').select('*').eq('user_id', uid)
          .gte('work_date', from).lte('work_date', to).order('work_date', { ascending: false });
        if (error) throw new Error(error.message);
        return data;
      },
      async saveNotes(text) { const { error } = await sb.rpc('save_my_activities', { p_text: text }); if (error) throw new Error(error.message); },
      async myDay() { const { data, error } = await sb.rpc('my_day'); if (error) throw new Error(error.message); return data; },
      async checkIn() { const { data, error } = await sb.rpc('check_in'); if (error) throw new Error(error.message); return data; },
      async checkOut(activities, leaveType, reason) {
        const { data, error } = await sb.rpc('check_out', { p_activities: activities, p_leave_type: leaveType || null, p_reason: reason || null });
        if (error) throw new Error(error.message);
        return data;
      },
      async getSettings() {
        const { data, error } = await sb.from('work_settings').select('*').eq('id', 1).single();
        if (error) throw error;
        return data;
      },
      async saveSettings(s) { const { error } = await sb.from('work_settings').update(s).eq('id', 1); if (error) throw new Error(error.message); },
      async listAttendance(f) {
        let q = sb.from('attendance').select('*, user:profiles!attendance_user_id_fkey(username, full_name)')
          .order('work_date', { ascending: false }).limit(3000);
        if (f.from) q = q.gte('work_date', f.from);
        if (f.to) q = q.lte('work_date', f.to);
        if (f.user) q = q.eq('user_id', f.user);
        const { data, error } = await q;
        if (error) throw error;
        return data;
      },
      async saveAttendance(id, patch) {
        const { error } = id ? await sb.from('attendance').update(patch).eq('id', id) : await sb.from('attendance').insert(patch);
        if (error) throw new Error(/unique|duplicate/i.test(error.message) ? 'This worker already has a record for that day.' : error.message);
      },
    };
  }

  /* ------------------------------------------------------------------
     Data layer — demo (in memory, for trying the app without a backend)
     ------------------------------------------------------------------ */
  function demoApi(role) {
    const users = [
      { id: 'u0', username: 'admin', full_name: 'Site Admin', role: 'admin', active: true, created_at: '2026-11-01T08:00:00Z' },
      { id: 'u1', username: 'ahmed', full_name: 'Ahmed Karim', role: 'worker', active: true, created_at: '2026-11-01T08:00:00Z' },
      { id: 'u2', username: 'sara', full_name: 'Sara Omar', role: 'worker', active: true, created_at: '2026-11-02T08:00:00Z' },
      { id: 'u3', username: 'rebin', full_name: 'Rebin Aziz', role: 'worker', active: true, created_at: '2026-11-03T08:00:00Z' },
    ];
    let me = role === 'admin' ? users[0] : users[1];
    let loggedIn = true;
    // Values taken from the real example nameplates.
    const samples = [
      { serial: 'L400D12109C', model: 'PMP71-38DA0/101', description: 'Cerabar S pressure transmitter', range: '0...3.5 mH2O (sensor -4...4 mH2O)', manufacturer: 'Endress+Hauser', size: null },
      { serial: 'A7023F02000', model: '83F50-AFMWAAA1AAE', description: 'Promass F Coriolis flow meter', range: '-50°C...+200°C', manufacturer: 'Endress+Hauser', size: 'DN50 / 2"' },
      { serial: 'R5001416000', model: '91WA1-AA2B20ACB5AA', description: 'Prosonic Flow W ultrasonic sensor', range: '-20°C...+80°C', manufacturer: 'Endress+Hauser', size: 'DN100-DN4000' },
      { serial: null, tag: '1173', model: null, description: 'Differential pressure gauge', range: '0 - 0.3 kgf/cm2', manufacturer: 'WISE', size: null },
      { serial: null, model: 'P3000/b PN', description: 'Marking machine', range: '6 Bar / 87 PSI', manufacturer: 'PRO-PEN (Technifor)', size: null },
    ];
    const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    const labelSvg = (s) => 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(
      `<svg xmlns="http://www.w3.org/2000/svg" width="480" height="360"><rect width="480" height="360" fill="#5a8fc4"/>` +
      `<rect x="40" y="60" width="400" height="240" rx="8" fill="#1b1d1f"/>` +
      `<text x="64" y="104" fill="#fff" font-family="Arial" font-size="22" font-weight="bold">${esc(s.description).slice(0, 30)}</text>` +
      `<text x="64" y="144" fill="#ddd" font-family="Arial" font-size="17">Order code: ${esc(s.model || '-')}</text>` +
      `<text x="64" y="176" fill="#ddd" font-family="Arial" font-size="17">Ser. no.: ${esc(s.serial || '-')}</text>` +
      `<text x="64" y="208" fill="#ddd" font-family="Arial" font-size="17">${esc(s.range || '')}</text>` +
      `<text x="64" y="268" fill="#fff" font-family="Arial" font-size="20" font-weight="bold">${esc(s.manufacturer || '')}</text></svg>`);
    const photos = {};
    const dayOf = (iso) => { const p = parts(new Date(iso)); return `${p.year}-${p.month}-${p.day}`; };
    let nextId = 1;
    const scans = [];
    const now = Date.now();
    // Seed (last 6 days, work days only): each worker checks in 08:30–09:35, scans 2–4 labels,
    // checks out 16:00–17:20 — with some Late days, a Leave, a missed check-out and absences.
    let seed = 7;
    const rnd = () => { seed = (seed * 9301 + 49297) % 233280; return seed / 233280; };
    const settings = { checkin_start: '08:30:00', checkin_end: '09:30:00', checkout_start: '16:00:00', checkout_end: '17:00:00', work_days: [0, 1, 2, 3, 4, 6] };
    const attendance = [];
    let attId = 1;
    const DEMO_ACTS = [
      'Scanned nameplates in Warehouse A, rows 3–7. Two labels were too dirty, cleaned and re-scanned.',
      'Checked flow meters on line 2 (Promass, Prosonic). Helped unload the new delivery.',
      'Pressure transmitters in the pump room. Found one gauge with a broken glass — reported to supervisor.',
      'Inventory of spare parts in store B. Scanned all boxed instruments.',
    ];
    const at = (date, m) => new Date(`${date}T${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}:00+03:00`).toISOString();
    const nowIso = new Date().toISOString();
    const seedRows = [];
    for (let day = 5; day >= 0; day--) {
      const date = erbilDate(-day);
      if (!settings.work_days.includes(dowOf(date))) continue;
      users.slice(1).forEach((u, ui) => {
        if (day === 0 && u.id === 'u1') return;          // demo worker starts today NOT checked in
        if ((day + ui) % 5 === 4) return;                // absent now and then
        const k = day * 3 + ui;
        const ci = 8 * 60 + 30 + Math.floor(rnd() * 66);  // 08:30–09:35 (some late)
        const leave = k % 7 === 3;
        const forgot = k % 8 === 5 && day > 0;
        const co = leave ? 12 * 60 + Math.floor(rnd() * 120) : 16 * 60 + Math.floor(rnd() * 80);
        if (at(date, ci) > nowIso) return;
        const n = 2 + Math.floor(rnd() * 3);
        for (let j = 0; j < n; j++) {
          const iso = at(date, Math.round(ci + 10 + ((co - 30 - ci) * j) / (n - 1)));
          if (iso <= nowIso) seedRows.push({ u, iso });
        }
        const out = forgot || at(date, co) > nowIso ? null : at(date, co);
        attendance.push({ id: attId++, user_id: u.id, user: { username: u.username, full_name: u.full_name },
          check_in: at(date, ci), check_out: out, leave_type: out && leave ? 'Sick' : null,
          leave_reason: out && leave ? 'Fever — went to the doctor' : null, admin_note: null,
          activities: out ? DEMO_ACTS[k % DEMO_ACTS.length] : null });
      });
    }
    attendance.forEach((a) => attCompute(a, settings));
    seedRows.sort((a, b) => a.iso.localeCompare(b.iso)).forEach(({ u, iso }, i) => {
      const s = samples[i % samples.length];
      const vals = Object.fromEntries(AI_FIELDS.map((f) => [f.key, s[f.key] ?? null]));
      const manual = i % 9 === 4;                    // typed in: no label photo (some with an evidence photo)
      const path = manual && i % 2 ? null : `demo/${i}`;
      if (path) photos[path] = labelSvg(s);
      // On some photo scans the AI misread one character (0 → O) and the worker fixed it before saving.
      const ai_raw = manual ? null : { ...vals, serial: s.serial && i % 7 === 3 ? s.serial.replace('0', 'O') : s.serial };
      scans.unshift({ id: nextId++, user_id: u.id, user: { username: u.username, full_name: u.full_name },
        created_at: iso, scan_date: dayOf(iso), image_path: path, ...vals, ai_raw,
        source: manual ? 'manual' : 'photo', manual_reason: manual ? (i % 2 ? 'Label damaged or unreadable' : 'No label on the equipment') : null,
        worker_values: { ...vals }, confirmed_at: iso,
        location: i % 4 === 0 ? 'Warehouse A' : null, is_duplicate: false, duplicate_of: null });
    });
    // One scan from today that its worker has not checked yet (the admin sees "Not checked yet").
    const draft = scans.find((s) => s.scan_date === erbilDate() && s.user_id !== 'u1' && s.source === 'photo');
    if (draft) { draft.confirmed_at = null; draft.worker_values = null; }
    function recomputeDup(r) {
      const first = r.serial && scans.filter((x) => x.id !== r.id && x.id < r.id && x.scan_date === r.scan_date
        && (x.serial || '').trim().toUpperCase() === r.serial.trim().toUpperCase())[0];
      r.is_duplicate = !!first; r.duplicate_of = first ? first.id : null;
    }
    scans.slice().reverse().forEach(recomputeDup);
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    return {
      async session() { return loggedIn ? {} : null; },
      async login(u) { const f = users.find((x) => x.username === u.trim().toLowerCase()); me = f || me; loggedIn = true; },
      async logout() { loggedIn = false; },
      async profile() { return me; },
      async stats() {
        const mine = scans.filter((s) => s.user_id === me.id && s.confirmed_at); const t = erbilDate();
        return { today: mine.filter((s) => s.scan_date === t).length, month: mine.filter((s) => s.scan_date.slice(0, 7) === t.slice(0, 7)).length, total: mine.length };
      },
      async scan(imageB64) {
        const open = attendance.find((a) => a.user_id === me.id && a.work_date === erbilDate());
        if (!open) throw new Error('Please check in first.');
        if (open.check_out) throw new Error('You have already checked out today.');
        await wait(1600);
        const today = scans.filter((s) => s.scan_date === erbilDate() && s.serial && s.confirmed_at);
        const pick = today.length && Math.random() < 0.3 ? today[0] : samples[Math.floor(Math.random() * samples.length)];
        const fields = Object.fromEntries(AI_FIELDS.map((f) => [f.key, pick[f.key] ?? null]));
        if (fields.serial && Math.random() < 0.5) fields.serial = fields.serial.replace('0', 'O'); // AI sometimes misreads 0 as O
        const created = new Date().toISOString(); const path = `demo/new-${nextId}`;
        photos[path] = 'data:image/jpeg;base64,' + imageB64;
        const row = { id: nextId++, user_id: me.id, user: { username: me.username, full_name: me.full_name }, created_at: created,
          scan_date: dayOf(created), image_path: path, ...fields, location: null,
          source: 'photo', manual_reason: null, ai_raw: { ...fields }, worker_values: null, confirmed_at: null };
        scans.unshift(row); recomputeDup(row);
        return { scan: { ...row }, ai_ok: true, pending: true }; // a draft: the worker checks it next
      },
      async confirmScan(id, fields) {
        await wait(400);
        const r = scans.find((s) => s.id === id && s.user_id === me.id);
        if (!r) throw new Error('Scan not found.');
        if (r.confirmed_at) throw new Error('This scan is already saved. Only the admin can change it now.');
        const v = Object.fromEntries(AI_FIELDS.map((f) => [f.key, String(fields[f.key] || '').replace(/\s+/g, ' ').trim() || null]));
        Object.assign(r, v, { worker_values: v, confirmed_at: new Date().toISOString() });
        recomputeDup(r);
        return { ...r };
      },
      async discardScan(id) {
        await wait(250);
        const i = scans.findIndex((s) => s.id === id && s.user_id === me.id && !s.confirmed_at);
        if (i < 0) throw new Error('Scan not found.');
        scans.splice(i, 1);
      },
      async manualScan({ fields, reason, image }) {
        const open = attendance.find((a) => a.user_id === me.id && a.work_date === erbilDate());
        if (!open) throw new Error('Please check in first.');
        if (open.check_out) throw new Error('You have already checked out today.');
        await wait(700);
        const v = Object.fromEntries(AI_FIELDS.map((f) => [f.key, String(fields[f.key] || '').replace(/\s+/g, ' ').trim() || null]));
        if (!AI_FIELDS.some((f) => v[f.key])) throw new Error('Please fill in at least one field.');
        if (!MANUAL_REASONS.includes(reason)) throw new Error('Please choose why there is no label photo.');
        const created = new Date().toISOString();
        let path = null;
        if (image) { path = `demo/manual-${nextId}`; photos[path] = 'data:image/jpeg;base64,' + image; }
        const row = { id: nextId++, user_id: me.id, user: { username: me.username, full_name: me.full_name }, created_at: created,
          scan_date: dayOf(created), image_path: path, ...v, location: null,
          source: 'manual', manual_reason: reason, ai_raw: null, worker_values: { ...v }, confirmed_at: created };
        scans.unshift(row); recomputeDup(row);
        return { scan: { ...row }, ai_ok: false, pending: false };
      },
      async myPending() {
        const t = erbilDate();
        return scans.filter((s) => s.user_id === me.id && !s.confirmed_at && s.scan_date === t)
          .map((s) => ({ ...s, ai_ok: !!s.ai_raw && !s.ai_raw.error })).sort((a, b) => a.id - b.id);
      },
      async listScans(f) {
        await wait(250);
        return scans.filter((s) => (!f.from || s.scan_date >= f.from) && (!f.to || s.scan_date <= f.to)
          && (!f.user || s.user_id === f.user) && (!f.dupOnly || s.is_duplicate));
      },
      async updateScan(id, patch) {
        await wait(300); const r = scans.find((s) => s.id === id); Object.assign(r, patch);
        if ('serial' in patch) recomputeDup(r);
        return { id, is_duplicate: r.is_duplicate, duplicate_of: r.duplicate_of };
      },
      async signedUrls(paths) { const m = {}; paths.forEach((p) => { if (photos[p]) m[p] = photos[p]; }); return m; },
      async listProfiles() { return users; },
      async listUsers() { await wait(200); return users; },
      async createUser(u) {
        if (users.some((x) => x.username === u.username)) throw new Error('That username is already taken.');
        users.push({ id: 'u' + users.length, username: u.username, full_name: u.full_name, role: u.role, active: true, created_at: new Date().toISOString() });
      },
      async resetPassword() { await wait(200); },
      async setActive(id, active) { users.find((x) => x.id === id).active = active; },
      // ----- attendance (demo uses the device clock; the real app uses the server clock) -----
      async myAttendance(from, to) {
        await wait(200);
        return attendance.filter((a) => a.user_id === me.id && a.work_date >= from && a.work_date <= to).map((a) => ({ ...a }));
      },
      async saveNotes(text) {
        await wait(250);
        const a = attendance.find((x) => x.user_id === me.id && x.work_date === erbilDate() && !x.check_out);
        if (!a) throw new Error('Notes can only be written while you are checked in.');
        a.activities = text.trim() || null;
      },
      async myDay() {
        const t = erbilDate();
        return { now: new Date().toISOString(), settings: { ...settings }, today: attendance.find((a) => a.user_id === me.id && a.work_date === t) || null };
      },
      async checkIn() {
        await wait(300);
        const nowI = new Date().toISOString(); const t = erbilDay(nowI);
        if (attendance.some((a) => a.user_id === me.id && a.work_date === t)) throw new Error('You already checked in today.');
        const off = !settings.work_days.includes(dowOf(t));
        if (!off && erbilMin(nowI) < tmin(settings.checkin_start)) throw new Error(`Check-in opens at ${hm(settings.checkin_start)}.`);
        const a = attCompute({ id: attId++, user_id: me.id, user: { username: me.username, full_name: me.full_name },
          check_in: nowI, check_out: null, leave_type: null, leave_reason: null, admin_note: null }, settings);
        attendance.push(a);
        return a;
      },
      async checkOut(activities, leaveType, reason) {
        await wait(300);
        const nowI = new Date().toISOString();
        const a = attendance.find((x) => x.user_id === me.id && x.work_date === erbilDay(nowI));
        if (!a) throw new Error('You have not checked in today.');
        if (a.check_out) throw new Error('You already checked out today.');
        if (!activities || activities.trim().length < 10) throw new Error('Please write what you did today before checking out.');
        a.activities = activities.trim();
        if (!a.off_day && erbilMin(nowI) < tmin(settings.checkout_start)) {
          if (!LEAVE_TYPES.includes(leaveType)) throw new Error('Please choose a leave type.');
          if (!reason || reason.trim().length < 3) throw new Error('Please write a short reason for the leave.');
          a.leave_type = leaveType; a.leave_reason = reason.trim();
        }
        a.check_out = nowI;
        return attCompute(a, settings);
      },
      async getSettings() { return { ...settings, work_days: [...settings.work_days] }; },
      async saveSettings(s) { await wait(200); Object.assign(settings, s); },
      async listAttendance(f) {
        await wait(200);
        return attendance.filter((a) => (!f.from || a.work_date >= f.from) && (!f.to || a.work_date <= f.to) && (!f.user || a.user_id === f.user));
      },
      async saveAttendance(id, patch) {
        await wait(250);
        if (id) {
          const a = attendance.find((x) => x.id === id);
          Object.assign(a, patch, { edited_by: me.id });
          attCompute(a, settings);
        } else {
          const day = erbilDay(patch.check_in);
          if (attendance.some((x) => x.user_id === patch.user_id && x.work_date === day)) throw new Error('This worker already has a record for that day.');
          const u = users.find((x) => x.id === patch.user_id);
          attendance.push(attCompute({ id: attId++, user: { username: u.username, full_name: u.full_name }, check_out: null,
            leave_type: null, leave_reason: null, admin_note: null, ...patch, edited_by: me.id }, settings));
        }
      },
    };
  }

  /* ------------------------------------------------------------------
     Routing
     ------------------------------------------------------------------ */
  async function route() {
    try {
      const session = await api.session();
      if (!session) return viewLogin();
      const me = await api.profile();
      if (!me) return viewLogin();
      if (me.role === 'admin') viewAdmin(me); else viewWorker(me);
    } catch (e) {
      $app.replaceChildren(h('div', { class: 'login-wrap' }, h('div', { class: 'card login-card' },
        h('div', { class: 'alert alert-error' }, 'Could not load your account: ', e.message),
        h('button', { class: 'btn btn-primary btn-block', onclick: async () => { await api.logout(); route(); } }, 'Back to login'))));
    }
  }

  function viewNotConfigured() {
    $app.replaceChildren(h('div', { class: 'login-wrap' }, h('div', { class: 'card login-card' },
      h('h1', null, 'Almost ready'),
      h('p', null, 'Open ', h('code', null, 'web/config.js'), ' and paste your Supabase Project URL and anon key. See SETUP.md.'),
      h('p', null, 'Meanwhile you can try the demo:'),
      h('div', { class: 'row-btns' },
        h('a', { class: 'btn btn-secondary', href: '?demo=worker' }, 'Worker demo'),
        h('a', { class: 'btn btn-primary', href: '?demo=admin' }, 'Admin demo')))));
  }

  /* ------------------------------------------------------------------
     Login
     ------------------------------------------------------------------ */
  function viewLogin() {
    const user = h('input', { class: 'input', name: 'username', autocomplete: 'username', autocapitalize: 'none', spellcheck: 'false', required: true });
    const pass = h('input', { class: 'input', type: 'password', name: 'password', autocomplete: 'current-password', required: true });
    const msg = h('div');
    const btn = h('button', { class: 'btn btn-primary btn-block', type: 'submit' }, 'Log in');
    const form = h('form', {
      onsubmit: async (e) => {
        e.preventDefault(); msg.replaceChildren(); btn.disabled = true; btn.textContent = 'Logging in…';
        try { await api.login(user.value, pass.value); route(); }
        catch (err) { msg.replaceChildren(h('div', { class: 'alert alert-error' }, err.message)); btn.disabled = false; btn.textContent = 'Log in'; }
      },
    },
    h('label', { class: 'field' }, h('span', null, 'Username'), user),
    h('label', { class: 'field' }, h('span', null, 'Password'), pass),
    msg, btn);
    $app.replaceChildren(demoBar() || '', h('div', { class: 'login-wrap' },
      h('div', { class: 'login-theme' }, themeBtn('light')),
      installBanner(),
      h('div', { class: 'card login-card' },
      h('div', { class: 'login-logo' }, svg(ICON.logo, 32), h('span', { class: 'name' }, APP_NAME)),
      DEMO ? h('p', { class: 'sub' }, 'Demo: type admin, ahmed or sara — any password.') : null,
      form)));
    user.focus();
  }

  /* ------------------------------------------------------------------
     Worker: scan a label, see own counters (read-only)
     ------------------------------------------------------------------ */
  function viewWorker(me) {
    // ----- counters -----
    const nToday = h('div', { class: 'stat-num' }, '–');
    const nMonth = h('div', { class: 'stat-num' }, '–');
    const nTotal = h('div', { class: 'stat-num' }, '–');
    async function refreshStats() {
      try { const s = await api.stats(); countUp(nToday, s.today); countUp(nMonth, s.month); countUp(nTotal, s.total); } catch (_) { /* keep old */ }
    }

    // ----- check in / check out card -----
    const att = h('section', { class: 'card att-card', 'aria-live': 'polite' });
    let day = null;        // { now, settings, today }
    let offset = 0;        // server clock − phone clock (ms)
    let formMode = null;   // null | 'normal' | 'leave' (check-out form open)
    let busy = false;
    const nowIso = () => new Date(Date.now() + offset).toISOString();
    const status = () => (!day ? 'loading' : !day.today ? 'out' : !day.today.check_out ? 'in' : 'done');

    async function refreshDay() {
      try {
        day = await api.myDay();
        offset = new Date(day.now).getTime() - Date.now();
      } catch (e) {
        if (!day) { att.replaceChildren(h('div', { class: 'alert alert-error' }, 'Could not load check-in status: ', e.message)); return; }
      }
      drawAtt();
      syncNotes();
      if (stageIdle) idle();
    }
    const bigBtn = (text, onclick, kind, disabled) =>
      h('button', { class: `btn btn-block att-btn att-${kind}`, onclick, disabled: !!disabled }, text);

    // ----- Today's notes: open from check-in until check-out, saved automatically -----
    const notesArea = h('textarea', {
      class: 'input notes-area', rows: 5, maxlength: 4000,
      placeholder: 'Write what you do during the day, e.g.\n08:45 Scanned Warehouse A, rows 3–7\n11:30 Checked the flow meters on line 2',
    });
    const notesState = h('span', { class: 'notes-state' });
    const notesCount = h('span', { class: 'act-count' });
    const notesCard = h('section', { class: 'card notes-card hidden' },
      h('div', { class: 'notes-head' }, svg(ICON.pencil, 18), h('h2', null, "Today's notes")),
      h('p', { class: 'sub' }, 'Write what you do during the day — it saves by itself and is sent with your check-out. You can edit it until you check out.'),
      notesArea,
      h('div', { class: 'act-foot' }, notesCount, notesState));
    let notesTimer = 0;
    let notesDirty = false;
    const draftKey = () => `darvan-activities-${me.id}-${erbilDay(nowIso())}`;
    function notesCounter() {
      const n = notesArea.value.trim().length;
      notesCount.textContent = n < 10 ? `${10 - n} more characters needed to check out` : `✓ ${n} characters`;
      notesCount.classList.toggle('ok', n >= 10);
    }
    async function saveNotes() {
      clearTimeout(notesTimer);
      if (!notesDirty || status() !== 'in') return true;
      const text = notesArea.value;
      notesState.textContent = 'Saving…';
      notesState.className = 'notes-state';
      try {
        await api.saveNotes(text);
        if (notesArea.value === text) notesDirty = false;
        if (day && day.today) day.today.activities = text.trim() || null;
        notesState.textContent = `✓ Saved at ${hhmm(nowIso())}`;
        notesState.className = 'notes-state ok';
        return true;
      } catch (e) {
        notesState.textContent = `Not saved yet — ${e.message}`;
        notesState.className = 'notes-state err';
        return false;
      }
    }
    notesArea.addEventListener('input', () => {
      notesDirty = true;
      notesCounter();
      notesState.textContent = 'Typing…';
      notesState.className = 'notes-state';
      try { localStorage.setItem(draftKey(), notesArea.value); } catch (_) { /* ignore */ }
      clearTimeout(notesTimer);
      notesTimer = setTimeout(saveNotes, 1200);
    });
    notesArea.addEventListener('blur', () => { saveNotes(); });
    // Show the box only while checked in; fill it from the server (or an unsaved draft on this phone).
    function syncNotes() {
      const st = status();
      notesCard.classList.toggle('hidden', st !== 'in');
      if (st !== 'in' || notesDirty || document.activeElement === notesArea) return;
      const server = (day.today && day.today.activities) || '';
      let draft = '';
      try { draft = localStorage.getItem(draftKey()) || ''; } catch (_) { /* ignore */ }
      notesArea.value = draft.trim().length > server.trim().length ? draft : server;
      if (notesArea.value !== server) { notesDirty = true; notesTimer = setTimeout(saveNotes, 500); }
      else notesState.textContent = server ? 'Saved' : '';
      notesCounter();
    }
    // Before checking out the notes must say something.
    function requireNotes() {
      const text = notesArea.value.trim();
      if (text.length >= 10) return text;
      notesCard.scrollIntoView({ behavior: 'smooth', block: 'center' });
      notesArea.focus();
      notesCard.classList.remove('shake'); void notesCard.offsetWidth; notesCard.classList.add('shake');
      toast("Please write what you did today in Today's notes first.", 'error');
      return null;
    }

    function drawAtt() {
      if (!day) { att.replaceChildren(spinner('Loading…')); return; }
      const s = day.settings, t = day.today, nowI = nowIso(), nowM = erbilMin(nowI), today = erbilDay(nowI);
      const off = !s.work_days.includes(dowOf(today));
      const head = h('div', { class: 'att-head' },
        h('div', null,
          h('div', { class: 'att-clock' }, hhmm(nowI)),
          h('div', { class: 'sub' }, `${weekday(today)} ${today} · Erbil time`)),
        h('div', { class: 'att-rules' },
          h('div', null, 'Check in ', h('b', null, `${hm(s.checkin_start)}–${hm(s.checkin_end)}`)),
          h('div', null, 'Check out ', h('b', null, `${hm(s.checkout_start)}–${hm(s.checkout_end)}`))));
      let body = [];
      const st = status();
      if (st === 'out') {
        if (off) body = [h('div', { class: 'alert alert-info' }, 'Today is a day off. You can still check in if you are working.'), bigBtn('Check in', doCheckIn, 'ok')];
        else if (nowM < tmin(s.checkin_start)) body = [bigBtn(`🔒 Check-in opens at ${hm(s.checkin_start)}`, null, 'ok', true)];
        else if (nowM > tmin(s.checkin_end)) {
          body = [h('div', { class: 'alert alert-warn' }, `Check-in closed at ${hm(s.checkin_end)}. You are `, h('b', null, fmtDur(nowM - tmin(s.checkin_end))), ' late — it will be recorded as Late.'),
            bigBtn('Check in (late)', doCheckIn, 'warn')];
        } else body = [bigBtn('Check in', doCheckIn, 'ok')];
      } else if (st === 'in') {
        const info = h('div', { class: 'att-status' }, h('span', { class: 'dot on' }), `Checked in at ${hhmm(t.check_in)}`,
          t.late_minutes ? h('span', { class: 'badge badge-dup' }, `Late ${fmtDur(t.late_minutes)}`)
            : h('span', { class: 'badge badge-ok' }, t.off_day ? 'Day off' : 'On time'));
        const openLeave = () => { if (!requireNoOpenScan() || !requireNotes()) return; formMode = 'leave'; drawAtt(); const sel = att.querySelector('select'); if (sel) sel.focus(); };
        const normalOut = () => { const text = requireNotes(); if (text) doCheckOut(text); };
        if (formMode) body = [info, checkoutForm(formMode)];
        else if (!t.off_day && nowM < tmin(s.checkout_start)) {
          body = [info, bigBtn('Leave early', openLeave, 'warn'),
            h('p', { class: 'hint' }, `Check-out opens at ${hm(s.checkout_start)}. Leaving before that is recorded as Leave (you must give a reason).`)];
        } else {
          body = [info, bigBtn('Check out', normalOut, 'primary'),
            !t.off_day && nowM > tmin(s.checkout_end) ? h('p', { class: 'hint' }, `After ${hm(s.checkout_end)} — the extra time is recorded as overtime.`) : null];
        }
      } else if (st === 'done') {
        const tags = [];
        if (t.late_minutes) tags.push(h('span', { class: 'badge badge-dup' }, `Late ${fmtDur(t.late_minutes)}`));
        if (t.checkout_kind === 'leave') tags.push(h('span', { class: 'badge badge-warn' }, `Leave · ${t.leave_type}`));
        if (t.checkout_kind === 'overtime') tags.push(h('span', { class: 'badge badge-info' }, `Overtime ${fmtDur(t.overtime_minutes)}`));
        body = [h('div', { class: 'att-status' }, h('span', { class: 'dot' }), `In ${hhmm(t.check_in)} · Out ${hhmm(t.check_out)}`, ...tags),
          h('p', { class: 'hint' }, 'You have checked out for today. See you tomorrow!')];
      }
      att.replaceChildren(head, ...body.filter(Boolean));
    }

    // Leave-early form (the day's notes come from the "Today's notes" box).
    function checkoutForm() {
      const sel = h('select', { class: 'input' }, h('option', { value: '' }, 'Choose leave type…'), LEAVE_TYPES.map((x) => h('option', { value: x }, x)));
      const reason = h('textarea', { class: 'input', rows: 2, placeholder: 'Reason for leaving early (required)', maxlength: 500 });
      const go = h('button', {
        class: 'btn att-warn',
        onclick: () => {
          const text = requireNotes();
          if (!text) return;
          if (!sel.value) return toast('Please choose a leave type.', 'error');
          if (reason.value.trim().length < 3) return toast('Please write a short reason for leaving.', 'error');
          doCheckOut(text, sel.value, reason.value.trim());
        },
      }, 'Check out as leave');
      return h('div', { class: 'checkout-form leave-form' },
        h('label', { class: 'field' }, h('span', null, 'Leave type'), sel),
        h('label', { class: 'field' }, h('span', null, 'Reason'), reason),
        h('div', { class: 'row-btns' },
          h('button', { class: 'btn btn-secondary', onclick: () => { formMode = null; drawAtt(); } }, 'Cancel'), go));
    }

    async function doCheckIn() {
      if (busy) return;
      busy = true;
      try { await api.checkIn(); toast('Checked in. Have a good day!', 'ok'); }
      catch (e) { toast(e.message, 'error'); }
      finally { busy = false; await refreshDay(); loadHistory(); loadPending(); }
    }
    async function doCheckOut(activities, leaveType, reason) {
      if (busy || !requireNoOpenScan()) return;
      const q = leaveType
        ? `Check out now as LEAVE (${leaveType})?\n\nReason: ${reason}\n\nYour notes will be locked and you will not be able to scan again today.`
        : `Check out now at ${hhmm(nowIso())}?\n\nYour notes will be locked and you will not be able to scan again today.`;
      if (!window.confirm(q)) return;
      busy = true;
      try {
        await saveNotes();
        await api.checkOut(activities, leaveType, reason);
        formMode = null;
        notesDirty = false;
        stageIdle = true; // show the "checked out" lock instead of the last scan result
        try { localStorage.removeItem(draftKey()); } catch (_) { /* ignore */ }
        toast('Checked out. Thank you!', 'ok');
      } catch (e) { toast(e.message, 'error'); }
      finally { busy = false; await refreshDay(); loadHistory(); }
    }

    // ----- My check-ins: history per month + Excel -----
    const histMonth = h('input', { class: 'input', type: 'month', value: erbilDate().slice(0, 7), 'aria-label': 'Month', onchange: () => loadHistory() });
    const histSum = h('div', { class: 'summary' });
    const histList = h('div', { class: 'hist-list' });
    const histExport = h('button', { class: 'btn btn-accent btn-sm', onclick: () => exportMine() }, svg(ICON.excel, 16), 'Excel');
    const histCard = h('section', { class: 'card hist-card' },
      h('div', { class: 'hist-head' },
        h('div', { class: 'notes-head' }, svg(ICON.clock, 18), h('h2', null, 'My check-ins')),
        h('div', { class: 'hist-tools' }, histMonth, histExport)),
      histSum, histList);
    let histRows = [];
    const monthRange = () => {
      const m = histMonth.value || erbilDate().slice(0, 7);
      const [y, mo] = m.split('-').map(Number);
      return { m, from: `${m}-01`, to: new Date(Date.UTC(y, mo, 0)).toISOString().slice(0, 10) };
    };
    const workedMin = (r) => (r.check_in && r.check_out ? (new Date(r.check_out) - new Date(r.check_in)) / 60000 : 0);
    function myBadges(r) {
      const out = [];
      const today = erbilDate();
      if (r.off_day) out.push(h('span', { class: 'badge badge-off' }, 'Day off'));
      if (r.late_minutes > 0) out.push(h('span', { class: 'badge badge-dup' }, `Late ${fmtDur(r.late_minutes)}`));
      if (!r.check_out) out.push(r.work_date === today ? h('span', { class: 'badge badge-ok' }, 'At work now') : h('span', { class: 'badge badge-dup' }, 'No check-out'));
      else if (r.checkout_kind === 'leave') out.push(h('span', { class: 'badge badge-warn' }, `Leave · ${r.leave_type}`));
      else if (r.checkout_kind === 'overtime') out.push(h('span', { class: 'badge badge-info' }, `Overtime ${fmtDur(r.overtime_minutes)}`));
      else if (!r.late_minutes && !r.early_minutes && !r.off_day) out.push(h('span', { class: 'badge badge-ok' }, 'On time'));
      return out;
    }
    async function loadHistory() {
      const { from, to } = monthRange();
      histList.replaceChildren(spinner('Loading…'));
      try {
        histRows = (await api.myAttendance(from, to)).sort((a, b) => b.work_date.localeCompare(a.work_date));
        const total = histRows.reduce((s, r) => s + workedMin(r), 0);
        histSum.replaceChildren(
          h('span', { class: 'pill' }, h('b', null, histRows.length), ' days'),
          h('span', { class: 'pill' }, 'Total ', h('b', null, fmtDur(total))),
          h('span', { class: 'pill' + (histRows.some((r) => r.late_minutes) ? ' red' : '') }, h('b', null, histRows.filter((r) => r.late_minutes).length), ' late'),
          h('span', { class: 'pill' }, h('b', null, histRows.filter((r) => r.checkout_kind === 'leave').length), ' leave'));
        if (!histRows.length) { histList.replaceChildren(h('div', { class: 'empty-state' }, 'No check-ins in this month.')); return; }
        const today = erbilDate();
        histList.replaceChildren(...histRows.map((r) => {
          const d = r.work_date;
          const worked = r.check_out ? fmtDur(workedMin(r)) : d === today ? `${fmtDur((Date.now() - new Date(r.check_in)) / 60000)} so far` : '—';
          return h('div', { class: 'hist-item' },
            h('div', { class: 'hist-date' }, h('b', null, weekday(d)), h('span', null, `${d.slice(8)}/${d.slice(5, 7)}`)),
            h('div', { class: 'hist-main' },
              h('div', { class: 'hist-times' },
                h('span', null, 'In ', h('b', null, hhmm(r.check_in))),
                h('span', { class: 'arrow' }, '→'),
                h('span', null, 'Out ', h('b', null, r.check_out ? hhmm(r.check_out) : '—')),
                h('span', { class: 'att-dur' }, worked)),
              h('div', { class: 'badges' }, myBadges(r)),
              r.leave_reason ? h('div', { class: 'att-sub' }, `Leave reason: ${r.leave_reason}`) : null,
              r.activities
                ? h('div', { class: 'act-text', title: 'Tap to show all', onclick: (e) => e.currentTarget.classList.toggle('open') }, r.activities)
                : h('div', { class: 'att-sub' }, 'No notes')));
        }));
      } catch (e) {
        histList.replaceChildren(h('div', { class: 'alert alert-error' }, 'Could not load: ', e.message));
      }
    }
    async function exportMine() {
      if (!histRows.length) return toast('Nothing to export for this month.');
      const { m } = monthRange();
      histExport.disabled = true;
      try {
        await loadScript(EXCELJS_URL, 'ExcelJS');
        const wb = new window.ExcelJS.Workbook();
        const ws = wb.addWorksheet('My check-ins', { views: [{ state: 'frozen', ySplit: 1 }] });
        ws.columns = [
          { header: 'Date', key: 'date', width: 12 }, { header: 'Day', key: 'day', width: 7 },
          { header: 'Check in', key: 'in', width: 10 }, { header: 'Check out', key: 'out', width: 10 },
          { header: 'Time worked', key: 'dur', width: 12 }, { header: 'Hours (decimal)', key: 'hours', width: 14 },
          { header: 'Status', key: 'status', width: 24 }, { header: 'Leave type', key: 'lt', width: 12 },
          { header: 'Leave reason', key: 'lr', width: 28 }, { header: "Day's notes", key: 'notes', width: 60 },
        ];
        const head = ws.getRow(1);
        head.font = { bold: true, color: { argb: 'FFFFFFFF' } };
        head.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F766E' } };
        histRows.slice().reverse().forEach((r) => {
          const row = ws.addRow({
            date: r.work_date, day: weekday(r.work_date), in: hhmm(r.check_in), out: r.check_out ? hhmm(r.check_out) : '',
            dur: r.check_out ? fmtDur(workedMin(r)) : '', hours: r.check_out ? Math.round((workedMin(r) / 60) * 100) / 100 : '',
            status: myBadges(r).map((b) => b.textContent).join(', '), lt: r.leave_type || '', lr: r.leave_reason || '', notes: r.activities || '',
          });
          row.alignment = { vertical: 'top', wrapText: true };
        });
        const total = histRows.reduce((s, r) => s + workedMin(r), 0);
        const sumRow = ws.addRow({ date: 'TOTAL', dur: fmtDur(total), hours: Math.round((total / 60) * 100) / 100 });
        sumRow.font = { bold: true };
        const buf = await wb.xlsx.writeBuffer();
        const a = h('a', { href: URL.createObjectURL(new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })), download: `my-check-ins_${me.username}_${m}.xlsx` });
        document.body.append(a); a.click(); a.remove();
        toast('Excel downloaded', 'ok');
      } catch (e) {
        toast('Export failed: ' + e.message, 'error');
      } finally { histExport.disabled = false; }
    }

    // ----- scanning (locked unless checked in) -----
    //  Photo:    take photo → AI reads it → worker checks / fixes every field → confirms → saved (then locked).
    //  No photo: "Type it in" → worker types the details (+ optional photo) → confirms → saved (then locked).
    let photoFor = 'scan';       // where the next picked photo goes: 'scan' (label photo) or 'manual' (evidence photo)
    let onManualPhoto = null;    // set while the "Type it in" form is open
    const pickPhoto = (forWhat, input) => { photoFor = forWhat; input.click(); };
    const onPick = (e) => handleFile(e.target);
    const camInput = h('input', { type: 'file', accept: 'image/*', capture: 'environment', class: 'hidden', onchange: onPick });
    const galInput = h('input', { type: 'file', accept: 'image/*', class: 'hidden', onchange: onPick });
    const stage = h('div', { class: 'stage' });
    let stageIdle = true;
    let working = null;          // the scan being checked / typed right now (must be saved or cancelled before check-out)
    let pending = [];            // today's scans the worker has not checked yet (e.g. the phone locked half-way)

    async function loadPending() {
      try { pending = (await api.myPending()) || []; } catch (_) { pending = []; }
      if (stageIdle) idle();
    }
    // Before check-out: nothing may be left half-done.
    function requireNoOpenScan() {
      if (!working && !pending.length) return true;
      stage.scrollIntoView({ behavior: 'smooth', block: 'start' });
      toast(working ? 'Please save or cancel the scan you are working on first.'
        : 'You have a scan that is not saved yet. Check and save it (or discard it) first.', 'error');
      return false;
    }

    function idle() {
      stageIdle = true; working = null; onManualPhoto = null;
      const st = status();
      if (st !== 'in') {
        stage.replaceChildren(h('div', { class: 'locked' }, svg(ICON.lock, 36),
          h('div', { class: 'locked-title' }, st === 'done' ? 'You have checked out for today' : 'Check in to start scanning'),
          h('div', { class: 'sub' }, st === 'done' ? 'Scanning opens again after your next check-in.' : 'Press Check in above first.')));
        return;
      }
      stage.replaceChildren(
        pending.length ? h('div', { class: 'alert alert-warn pending-alert', role: 'alert' },
          h('strong', null, pending.length === 1 ? '⚠ 1 scan is not saved yet. ' : `⚠ ${pending.length} scans are not saved yet. `),
          'Check the details and save it.',
          h('div', { class: 'pending-list' }, pending.map((p) => h('button', {
            class: 'btn btn-secondary btn-sm',
            onclick: () => checkForm({ mode: 'photo', scan: p, aiOk: p.ai_ok, photo: null }),
          }, svg(ICON.check, 14), `Check scan #${p.id} (${hhmm(p.created_at)})`)))) : '',
        h('button', { class: 'btn btn-scan', onclick: () => pickPhoto('scan', camInput) }, svg(ICON.camera, 56), 'Scan a label'),
        h('button', { class: 'link-btn', onclick: () => pickPhoto('scan', galInput) }, 'or choose a photo from the gallery'),
        h('div', { class: 'or-line' }, h('span', null, 'No label photo?')),
        h('button', { class: 'btn btn-secondary btn-block btn-manual', onclick: () => checkForm({ mode: 'manual' }) },
          svg(ICON.keyboard, 22), 'Type it in'),
        h('p', { class: 'hint' }, 'Tip: fill the screen with the nameplate, hold steady, avoid glare and shadows.'));
    }
    async function handleFile(input) {
      const file = input.files && input.files[0];
      input.value = '';
      if (!file) return;
      if (photoFor === 'manual') { // evidence photo for the "Type it in" form
        if (!onManualPhoto) return;
        try { onManualPhoto(await compressImage(file)); } catch (_) { toast('Could not open this photo. Please try again.', 'error'); }
        return;
      }
      stageIdle = false;
      stage.replaceChildren(spinner('Preparing photo…'));
      try { preview(await compressImage(file)); }
      catch (_) { stage.replaceChildren(h('div', { class: 'alert alert-error' }, 'Could not open this photo. Please try again.')); setTimeout(idle, 2500); }
    }
    function preview(dataUrl) {
      stageIdle = false;
      stage.replaceChildren(
        h('img', { class: 'preview', src: dataUrl, alt: 'Photo preview' }),
        h('p', { class: 'hint' }, 'Is the text on the label sharp and readable?'),
        h('div', { class: 'row-btns' },
          h('button', { class: 'btn btn-secondary', onclick: () => pickPhoto('scan', camInput) }, 'Retake'),
          h('button', { class: 'btn btn-primary', onclick: () => send(dataUrl) }, 'Use this photo')));
    }
    async function send(dataUrl) {
      stageIdle = false;
      stage.replaceChildren(spinner('Reading the label… (a few seconds)'));
      try {
        const res = await api.scan(dataUrl.split(',')[1]);
        if (res.pending) checkForm({ mode: 'photo', scan: res.scan, aiOk: res.ai_ok, photo: dataUrl });
        else { showResult(res); refreshStats(); } // older server version: saved straight away
      } catch (e) {
        stage.replaceChildren(
          h('div', { class: 'alert alert-error' }, 'Not saved: ', e.message),
          h('div', { class: 'row-btns' },
            h('button', { class: 'btn btn-secondary', onclick: idle }, 'Cancel'),
            h('button', { class: 'btn btn-primary', onclick: () => send(dataUrl) }, 'Try again')));
      }
    }

    // Check (photo) or type in (manual) every field, then confirm. Nothing can be changed after saving.
    function checkForm({ mode, scan, aiOk, photo }) {
      stageIdle = false;
      const manual = mode === 'manual';
      working = { mode, id: scan ? scan.id : null };
      const orig = Object.fromEntries(AI_FIELDS.map((f) => [f.key, (!manual && scan[f.key]) || '']));
      const norm = (v) => v.replace(/\s+/g, ' ').trim();
      const inputs = {};

      const fieldEls = AI_FIELDS.map((f) => {
        const multi = f.key === 'description';
        const code = f.key === 'serial' || f.key === 'tag' || f.key === 'model';
        const el = h(multi ? 'textarea' : 'input', {
          class: 'input' + (code ? ' mono' : ''), value: orig[f.key], rows: multi ? 2 : null,
          autocomplete: 'off', spellcheck: 'false', autocapitalize: multi ? 'sentences' : 'off',
          placeholder: manual ? (f.key === 'serial' ? 'e.g. L400D12109C' : f.key === 'tag' ? 'e.g. 1173' : '') : 'Not on the label? Leave empty',
        });
        const note = h('span', { class: 'ai-note' });
        el.addEventListener('input', () => {
          const changed = !manual && norm(el.value) !== orig[f.key];
          el.classList.toggle('changed', changed);
          note.replaceChildren(...(changed ? ['AI read: ', h('b', null, orig[f.key] || '(blank)')] : []));
        });
        inputs[f.key] = el;
        return h('label', { class: 'field' }, h('span', null, f.label), el, note);
      });

      // "Type it in" only: why no label photo + an optional evidence photo (the AI does not read it)
      let manualPhoto = null;
      const reasonSel = manual ? h('select', { class: 'input' },
        h('option', { value: '' }, 'Choose a reason…'), MANUAL_REASONS.map((x) => h('option', { value: x }, x))) : null;
      const photoBox = h('div', { class: 'manual-photo' });
      function drawPhotoBox() {
        photoBox.replaceChildren(manualPhoto
          ? h('div', { class: 'mp-has' },
              h('img', { src: manualPhoto, alt: 'Attached photo — tap to enlarge', onclick: () => lightbox(manualPhoto) }),
              h('div', { class: 'mp-btns' }, h('span', { class: 'sub' }, '✓ Photo attached (the AI does not read it)'),
                h('button', { class: 'btn btn-secondary btn-sm', onclick: () => { manualPhoto = null; drawPhotoBox(); } }, 'Remove photo')))
          : h('div', { class: 'mp-empty' },
              h('button', { class: 'btn btn-secondary btn-sm', onclick: () => pickPhoto('manual', camInput) }, svg(ICON.camera, 16), 'Add a photo'),
              h('button', { class: 'link-btn', onclick: () => pickPhoto('manual', galInput) }, 'or from the gallery'),
              h('span', { class: 'sub' }, 'Optional — e.g. the equipment or the damaged label.')));
      }
      if (manual) { onManualPhoto = (d) => { manualPhoto = d; drawPhotoBox(); }; drawPhotoBox(); }

      const collect = () => Object.fromEntries(AI_FIELDS.map((f) => [f.key, norm(inputs[f.key].value)]));
      const typedSomething = () => Object.values(collect()).some(Boolean) || (reasonSel && reasonSel.value) || manualPhoto;

      function retake() { // throw this draft away and take a new photo straight away
        api.discardScan(scan.id).catch(() => { /* the admin will see it as "Not checked yet" */ });
        pending = pending.filter((p) => p.id !== scan.id);
        idle();
        pickPhoto('scan', camInput);
      }
      async function discard() {
        if (!window.confirm('Throw away this scan? It will not be saved.')) return;
        try { await api.discardScan(scan.id); } catch (e) { return toast(e.message, 'error'); }
        pending = pending.filter((p) => p.id !== scan.id);
        toast('Scan discarded');
        idle();
      }
      function cancelManual() {
        if (typedSomething() && !window.confirm('Throw away what you typed?')) return;
        idle();
      }

      // Step 2: show everything once more and ask "is this right?"
      function review() {
        const vals = collect();
        if (manual) {
          if (!reasonSel.value) { reasonSel.focus(); return toast('Please choose why there is no label photo.', 'error'); }
          if (!AI_FIELDS.some((f) => vals[f.key])) { inputs.serial.focus(); return toast('Please fill in at least one field.', 'error'); }
        }
        const changed = new Set(manual ? [] : AI_FIELDS.filter((f) => vals[f.key] !== orig[f.key]).map((f) => f.key));
        const yes = h('button', { class: 'btn btn-primary', onclick: () => doSave(vals, m, yes) }, svg(ICON.check, 18), 'Yes, save');
        const m = openModal({
          title: 'Check everything before saving',
          sub: manual ? 'Typed in — no label photo' : `Scan #${scan.id}`,
          body: [
            h('p', { class: 'confirm-lead' }, 'Is every value exactly as written on the equipment? ',
              h('b', null, 'After saving you cannot change it'), ' — only the admin can.'),
            !vals.serial && !vals.tag ? h('div', { class: 'alert alert-warn' },
              'There is no Serial No. and no Tag No. The admin cannot check it for duplicates. Save anyway?') : '',
            h('dl', { class: 'result-list confirm-list' }, AI_FIELDS.map((f) => [
              h('dt', null, f.label),
              h('dd', { class: vals[f.key] ? (changed.has(f.key) ? 'changed' : '') : 'muted' }, vals[f.key] || '—',
                changed.has(f.key) ? h('span', { class: 'chg-tag' }, 'you changed this') : ''),
            ])),
            manual ? h('p', { class: 'sub' }, 'Reason: ', h('b', null, reasonSel.value), manualPhoto ? ' · photo attached' : ' · no photo') : '',
            !manual && changed.size ? h('p', { class: 'sub' }, `You changed ${changed.size} field${changed.size > 1 ? 's' : ''} the AI read. The admin will see both.`) : '',
          ],
          actions: [h('button', { class: 'btn btn-secondary', onclick: () => m.close() }, 'Go back and fix'), yes],
        });
      }
      async function doSave(vals, m, btn) {
        btn.disabled = true; btn.lastChild.textContent = 'Saving…';
        try {
          const res = manual
            ? await api.manualScan({ fields: vals, reason: reasonSel.value, image: manualPhoto ? manualPhoto.split(',')[1] : null })
            : { scan: await api.confirmScan(scan.id, vals), ai_ok: aiOk };
          m.close();
          if (scan) pending = pending.filter((p) => p.id !== scan.id);
          showResult({ ...res, checked: true, manual });
          refreshStats();
        } catch (e) {
          btn.disabled = false; btn.lastChild.textContent = 'Yes, save';
          toast('Not saved: ' + e.message, 'error');
        }
      }

      const intro = manual
        ? h('div', { class: 'check-head' },
            h('h2', null, svg(ICON.keyboard, 20), 'Type in the details'),
            h('p', { class: 'sub' }, 'Copy each value exactly as written on the equipment. Leave a field empty if it is not there.'))
        : h('div', { class: 'check-head' },
            h('h2', null, svg(ICON.check, 20), 'Check what was read'),
            h('p', { class: 'sub' }, 'Compare every field with the label. Fix anything wrong and fill in anything missing.'));
      stage.replaceChildren(h('div', { class: 'check-card' + (manual ? ' manual' : '') },
        intro,
        manual ? '' : photo
          ? h('img', { class: 'check-photo', src: photo, alt: 'Your photo — tap to enlarge', onclick: () => lightbox(photo) })
          : h('div', { class: 'check-photo none' }, 'Photo saved — check against the label'),
        !manual && !aiOk ? h('div', { class: 'alert alert-info' }, 'The label could not be read automatically. Please type the details from the label.') : '',
        !manual && scan.is_duplicate ? h('div', { class: 'alert alert-warn' }, h('strong', null, '⚠ '), 'This serial looks like it was already scanned today. Check it carefully.') : '',
        manual ? h('label', { class: 'field' }, h('span', null, 'Why is there no label photo?'), reasonSel) : '',
        h('div', { class: 'check-fields' }, fieldEls),
        h('p', { class: 'hint left' }, 'Location is added later by the admin.'),
        manual ? h('div', { class: 'field' }, h('span', { class: 'field-title' }, 'Photo (optional)'), photoBox) : '',
        h('div', { class: 'row-btns' },
          manual ? h('button', { class: 'btn btn-secondary', onclick: cancelManual }, 'Cancel')
            : h('button', { class: 'btn btn-secondary', onclick: retake }, svg(ICON.camera, 16), 'Retake photo'),
          h('button', { class: 'btn btn-primary', onclick: review }, svg(ICON.check, 18), 'Check & save')),
        manual ? '' : h('button', { class: 'link-btn', onclick: discard }, 'Discard this scan')));
      stage.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }

    function showResult(res) {
      stageIdle = false; working = null; onManualPhoto = null;
      const s = res.scan;
      stage.replaceChildren(
        s.is_duplicate
          ? h('div', { class: 'alert alert-warn', role: 'alert' }, h('strong', null, '⚠ Already scanned today. '),
              `${s.serial ? `Serial ${s.serial}` : 'This one'} was already scanned today. It was saved and flagged for the admin.`)
          : h('div', { class: 'alert alert-ok' }, h('strong', null, '✓ Saved. '), `${res.manual ? 'Typed-in entry' : 'Scan'} #${s.id} at ${hhmm(s.created_at)}`),
        !res.checked && !res.ai_ok ? h('div', { class: 'alert alert-info' }, 'The label could not be read automatically. Your photo is saved — the admin will fill in the details.') : '',
        h('dl', { class: 'result-list' }, AI_FIELDS.map((f) => [
          h('dt', null, f.label),
          h('dd', { class: s[f.key] ? '' : 'muted' }, s[f.key] || '—'),
        ])),
        h('button', { class: 'btn btn-primary btn-block', style: 'padding:14px', onclick: () => pickPhoto('scan', camInput) }, svg(ICON.camera), 'Scan next label'),
        h('button', { class: 'btn btn-secondary btn-block btn-manual', style: 'margin-top:10px', onclick: () => checkForm({ mode: 'manual' }) }, svg(ICON.keyboard, 20), 'Type in another'),
        h('button', { class: 'link-btn', onclick: idle }, 'Done'));
      stage.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }

    $app.replaceChildren(demoBar() || '', topbar(me), h('main', { class: 'container' },
      h('div', { class: 'hello' }, h('h1', null, `Hello, ${(me.full_name || me.username).split(' ')[0]}`)),
      installBanner(),
      att,
      notesCard,
      h('div', { class: 'stats' },
        h('div', { class: 'stat' }, nToday, h('div', { class: 'stat-label' }, 'Scans today')),
        h('div', { class: 'stat' }, nMonth, h('div', { class: 'stat-label' }, 'This month')),
        h('div', { class: 'stat' }, nTotal, h('div', { class: 'stat-label' }, 'All time'))),
      stage, camInput, galInput,
      histCard));
    drawAtt();
    idle();
    refreshDay();
    refreshStats();
    loadHistory();
    loadPending();

    // Keep the clock and buttons current; re-check with the server every 5 minutes.
    let ticks = 0;
    const timer = setInterval(() => {
      if (!document.body.contains(att)) { clearInterval(timer); return; }
      ticks++;
      if (formMode) return;
      if (ticks % 15 === 0) refreshDay(); else drawAtt();
    }, 20000);
  }
  /* ------------------------------------------------------------------
     Admin: dashboard of all scans + user management
     ------------------------------------------------------------------ */
  function viewAdmin(me) {
    const main = h('main', { class: 'container wide' });
    const tabBtns = {
      scans: h('button', { class: 'tab', onclick: () => show('scans') }, 'Scans'),
      attendance: h('button', { class: 'tab', onclick: () => show('attendance') }, svg(ICON.clock, 15), 'Check in / out'),
      users: h('button', { class: 'tab', onclick: () => show('users') }, 'Users'),
    };
    function show(t) {
      Object.entries(tabBtns).forEach(([k, b]) => b.classList.toggle('active', k === t));
      main.replaceChildren();
      if (t === 'scans') scansTab(main);
      else if (t === 'attendance') attendanceTab(main);
      else usersTab(main, me);
    }
    $app.replaceChildren(demoBar() || '', topbar(me, h('nav', { class: 'tabs' }, tabBtns.scans, tabBtns.attendance, tabBtns.users)),
      h('div', { class: 'install-wrap' }, installBanner()), main);
    show('scans');
  }

  function scansTab(root) {
    const st = {
      from: erbilDate(-6), to: erbilDate(0), search: '', rows: [], urls: {},
      filters: {},                         // column key → Set of allowed values (Excel-style)
      sort: { key: '_date', dir: 'desc' }, // newest first by default
      editingId: null,                     // only one row can be edited at a time
    };
    const BLANK = '(Blanks)';
    const userName = (r) => (r.user && (r.user.full_name || r.user.username)) || '?';

    // Every column of the table. "get" = the value used for filtering / sorting.
    const COLS = [
      { key: '_date', label: 'Date & Time (Erbil)', get: (r) => fmtDateTime(r.created_at).slice(0, 10), sortVal: (r) => r.created_at },
      { key: '_photo', label: 'Photo', noFilter: true },
      { key: '_entry', label: 'Entry', get: entryOf },
      ...FIELDS.map((f) => ({ key: f.key, label: f.label, get: (r) => r[f.key] || '' })),
      { key: '_user', label: 'User', get: userName },
      { key: '_flag', label: 'Flag', get: (r) => (r.is_duplicate ? 'Duplicate' : '') },
      { key: '_edit', label: '', noFilter: true },
    ];
    const colByKey = Object.fromEntries(COLS.map((c) => [c.key, c]));

    // ----- toolbar (date range loads from the server; everything else filters in the browser) -----
    const fromIn = h('input', { class: 'input', type: 'date', value: st.from, onchange: (e) => { st.from = e.target.value; load(); } });
    const toIn = h('input', { class: 'input', type: 'date', value: st.to, onchange: (e) => { st.to = e.target.value; load(); } });
    const setRange = (days) => {
      st.from = days == null ? '' : erbilDate(-days); st.to = days == null ? '' : erbilDate(0);
      fromIn.value = st.from; toIn.value = st.to; load();
    };
    const search = h('input', { class: 'input search', type: 'search', placeholder: 'Search all columns…', oninput: (e) => { st.search = e.target.value; renderAll(); } });
    const clearBtn = h('button', {
      class: 'btn btn-secondary hidden',
      onclick: () => { st.filters = {}; st.search = ''; search.value = ''; renderAll(); },
    }, 'Clear filters');
    const exportBtn = h('button', { class: 'btn btn-accent', onclick: () => exportExcel(visibleRows(), st.urls, exportBtn) }, svg(ICON.excel, 18), 'Export Excel');

    const summary = h('div', { class: 'summary' });
    const headRow = h('tr');
    const tbody = h('tbody');
    root.append(
      h('div', { class: 'toolbar' },
        h('label', { class: 'grp' }, h('span', null, 'From'), fromIn),
        h('label', { class: 'grp' }, h('span', null, 'To'), toIn),
        h('div', { class: 'grp' }, h('span', null, 'Quick'), h('div', { class: 'quick' },
          h('button', { class: 'btn btn-secondary btn-sm', onclick: () => setRange(0) }, 'Today'),
          h('button', { class: 'btn btn-secondary btn-sm', onclick: () => setRange(6) }, '7 days'),
          h('button', { class: 'btn btn-secondary btn-sm', onclick: () => setRange(29) }, '30 days'),
          h('button', { class: 'btn btn-secondary btn-sm', onclick: () => setRange(null) }, 'All'))),
        h('label', { class: 'grp' }, h('span', null, 'Search'), search),
        h('div', { class: 'grow' }),
        clearBtn,
        h('button', { class: 'btn btn-secondary', onclick: load, title: 'Reload from server' }, svg(ICON.refresh, 18), 'Refresh'),
        exportBtn),
      h('p', { class: 'help' }, 'Tip: click a column title to filter or sort it, like Excel. ', h('b', null, 'Click any row'),
        ' to see its photo next to the details and fix them — use ‹ Prev / Next › to go through all scans.'),
      summary,
      scrollableTable(h('table', { class: 'grid' }, h('thead', null, headRow), tbody)));

    // ----- filtering & sorting -----
    function applyFilters(rows, exceptKey) {
      const q = st.search.trim().toLowerCase();
      return rows.filter((r) => {
        if (q && ![...FIELDS.map((f) => r[f.key]), userName(r), String(r.id), fmtDateTime(r.created_at), entryOf(r), r.manual_reason]
          .some((v) => v && String(v).toLowerCase().includes(q))) return false;
        for (const [k, allowed] of Object.entries(st.filters)) {
          if (k !== exceptKey && !allowed.has(colByKey[k].get(r) || BLANK)) return false;
        }
        return true;
      });
    }
    function visibleRows() {
      const rows = applyFilters(st.rows);
      const c = colByKey[st.sort.key];
      if (c) {
        const val = c.sortVal || c.get;
        const dir = st.sort.dir === 'asc' ? 1 : -1;
        rows.sort((a, b) => {
          const x = val(a) || '', y = val(b) || '';
          if (!x && y) return 1;   // blanks always at the bottom
          if (x && !y) return -1;
          return dir * String(x).localeCompare(String(y), undefined, { numeric: true, sensitivity: 'base' });
        });
      }
      return rows;
    }

    // ----- header with filter buttons -----
    function renderHead() {
      headRow.replaceChildren(...COLS.map((c) => {
        if (c.noFilter) return h('th', { class: c.key === '_edit' ? 'c-edit' : null }, c.label);
        const arrow = st.sort.key === c.key ? (st.sort.dir === 'asc' ? ' ▲' : ' ▼') : '';
        return h('th', null, h('button', {
          class: 'th-btn' + (st.filters[c.key] ? ' filtered' : ''),
          title: st.filters[c.key] ? 'Filtered — click to change' : 'Click to filter or sort',
          onclick: (e) => openFilter(c, e.currentTarget),
        }, h('span', null, c.label + arrow), svg(ICON.filter, 13)));
      }));
    }

    // ----- Excel-style filter menu -----
    let menu = null;
    function closeMenu() {
      if (!menu) return;
      menu.remove(); menu = null;
      document.removeEventListener('mousedown', onOutside, true);
      document.removeEventListener('keydown', onEsc);
    }
    function onOutside(e) { if (menu && !menu.contains(e.target)) closeMenu(); }
    function onEsc(e) { if (e.key === 'Escape') closeMenu(); }

    function openFilter(c, anchor) {
      const sameCol = menu && menu.dataset.key === c.key;
      closeMenu();
      if (sameCol) return; // second click on the same header closes it

      // Values offered = those left after the OTHER columns' filters (same as Excel).
      const counts = new Map();
      applyFilters(st.rows, c.key).forEach((r) => { const v = c.get(r) || BLANK; counts.set(v, (counts.get(v) || 0) + 1); });
      const values = [...counts.keys()].sort((a, b) => {
        if (a === BLANK) return 1;
        if (b === BLANK) return -1;
        return c.key === '_date' ? b.localeCompare(a) : a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
      });
      const current = st.filters[c.key];
      const checked = new Set(current ? values.filter((v) => current.has(v)) : values);

      const q = h('input', { class: 'input fm-search', type: 'search', placeholder: 'Search values…' });
      const allChk = h('input', { type: 'checkbox' });
      const listEl = h('div', { class: 'fm-list' });
      const shown = () => { const s = q.value.trim().toLowerCase(); return values.filter((v) => !s || v.toLowerCase().includes(s)); };
      function drawList() {
        const vs = shown();
        allChk.checked = vs.length > 0 && vs.every((v) => checked.has(v));
        allChk.indeterminate = !allChk.checked && vs.some((v) => checked.has(v));
        listEl.replaceChildren(...vs.map((v) => h('label', { class: 'fm-item' + (v === BLANK ? ' blank' : '') },
          h('input', { type: 'checkbox', checked: checked.has(v), onchange: (e) => { if (e.target.checked) checked.add(v); else checked.delete(v); drawList(); } }),
          h('span', { class: 'fm-val', title: v }, v),
          h('span', { class: 'fm-count' }, counts.get(v)))));
        if (!vs.length) listEl.append(h('div', { class: 'fm-empty muted' }, 'No matching values'));
      }
      allChk.addEventListener('change', () => { shown().forEach((v) => (allChk.checked ? checked.add(v) : checked.delete(v))); drawList(); });
      q.addEventListener('input', drawList);

      function apply() {
        const typed = q.value.trim();
        const sel = typed ? new Set(shown().filter((v) => checked.has(v))) : new Set(checked);
        if (!typed && sel.size === values.length) delete st.filters[c.key]; // everything ticked = no filter
        else st.filters[c.key] = sel;
        closeMenu(); renderAll();
      }
      q.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); apply(); } });
      const sortBtn = (dir, text) => h('button', {
        class: 'fm-sort' + (st.sort.key === c.key && st.sort.dir === dir ? ' on' : ''),
        onclick: () => { st.sort = { key: c.key, dir }; closeMenu(); renderAll(); },
      }, text);

      menu = h('div', { class: 'filter-menu', 'data-key': c.key, role: 'dialog', 'aria-label': `Filter ${c.label}` },
        h('div', { class: 'fm-title' }, c.label),
        sortBtn('asc', c.key === '_date' ? 'Sort oldest → newest' : 'Sort A → Z'),
        sortBtn('desc', c.key === '_date' ? 'Sort newest → oldest' : 'Sort Z → A'),
        h('hr'),
        q,
        h('label', { class: 'fm-item fm-all' }, allChk, h('span', null, '(Select all)')),
        listEl,
        h('div', { class: 'fm-actions' },
          h('button', { class: 'btn btn-secondary btn-sm', onclick: () => { delete st.filters[c.key]; closeMenu(); renderAll(); } }, 'Clear filter'),
          h('button', { class: 'btn btn-primary btn-sm', onclick: apply }, 'OK')));
      document.body.append(menu);
      drawList();
      const r = anchor.getBoundingClientRect();
      menu.style.left = Math.max(8, Math.min(r.left, window.innerWidth - menu.offsetWidth - 8)) + 'px';
      menu.style.top = Math.min(r.bottom + 4, window.innerHeight - menu.offsetHeight - 8) + 'px';
      q.focus();
      setTimeout(() => { document.addEventListener('mousedown', onOutside, true); document.addEventListener('keydown', onEsc); });
    }

    // ----- summary + rows -----
    function renderSummary(rows) {
      const dups = rows.filter((r) => r.is_duplicate).length;
      const noSerial = rows.filter((r) => !r.serial).length;
      const users = new Set(rows.map((r) => r.user_id)).size;
      const typed = rows.filter((r) => r.source === 'manual').length;
      const unchecked = rows.filter(isUnchecked).length;
      summary.replaceChildren(
        h('span', { class: 'pill' }, h('b', null, rows.length), rows.length === st.rows.length ? ' scans' : ` of ${st.rows.length} scans shown`),
        h('span', { class: 'pill' }, h('b', null, users), ' users'),
        h('span', { class: 'pill' + (dups ? ' red' : '') }, h('b', null, dups), ' duplicates'),
        h('span', { class: 'pill' }, h('b', null, noSerial), ' without serial'),
        h('span', { class: 'pill' }, h('b', null, typed), ' typed in'),
        unchecked ? h('span', { class: 'pill red', title: 'AI read the photo but the worker has not checked and saved it' }, h('b', null, unchecked), ' not checked yet') : '');
    }
    function renderAll() {
      renderHead();
      const rows = visibleRows();
      renderSummary(rows);
      st.editingId = null; // redrawing the table cancels any unsaved edit
      tbody.replaceChildren(...(rows.length ? rows.map((r, i) => rowEl(r, i, rows))
        : [h('tr', null, h('td', { colspan: COLS.length, class: 'empty-state' }, st.rows.length ? 'No scans match these filters.' : 'No scans for these dates.'))]));
      const n = Object.keys(st.filters).length + (st.search.trim() ? 1 : 0);
      clearBtn.classList.toggle('hidden', !n);
      clearBtn.textContent = `Clear filters (${n})`;
    }

    // Review window: big photo beside the fields, with ‹ Prev / Next › through the rows shown in the table.
    const redraw = new Map(); // scan id → function that redraws its row
    function openReview(list, i) {
      const r = list[i];
      openEditor(r, r.image_path ? st.urls[r.image_path] : null, () => {
        const d = redraw.get(r.id);
        if (d) d(true);
        renderSummary(visibleRows());
      }, { pos: i + 1, total: list.length, go: (step) => { const j = i + step; if (j >= 0 && j < list.length) openReview(list, j); } });
    }

    // One table row (read-only). Click the row (or "Review") to open the photo beside the fields.
    function rowEl(r, i, list) {
      const tr = h('tr', { class: 'clickable', title: 'Click to review this scan with its photo' });
      tr.addEventListener('click', (e) => {
        if (e.target.closest('button, img, a, .th-btn')) return;
        const wrap = tr.closest('.table-wrap');
        if (wrap && Date.now() - (+wrap.dataset.panned || 0) < 350) return; // that was a drag, not a click
        if (String(window.getSelection && window.getSelection()).length) return; // selecting text
        openReview(list, i);
      });
      redraw.set(r.id, (flash) => {
        draw();
        if (flash) { tr.classList.add('flash'); setTimeout(() => tr.classList.remove('flash'), 1500); }
      });
      function draw() {
        tr.classList.toggle('is-dup', !!r.is_duplicate);
        tr.classList.toggle('is-pending', isUnchecked(r));
        const url = r.image_path && st.urls[r.image_path];
        tr.replaceChildren(
          h('td', { class: 'c-date' }, fmtDateTime(r.created_at), h('div', { class: 'sub' }, '#' + r.id)),
          h('td', { class: 'c-photo' }, url
            ? h('img', { src: url, loading: 'lazy', alt: 'Label photo #' + r.id, onclick: () => lightbox(url) })
            : r.image_path ? h('span', { class: 'muted' }, '—')
              : h('div', { class: 'no-photo', title: 'Typed in — no label photo' }, svg(ICON.keyboard, 18), 'No photo')),
          h('td', { class: 'c-entry' }, entryBadge(r)),
          ...FIELDS.map((f) => h('td', { class: 'c-' + f.key },
            h('span', { class: 'val' + (r[f.key] ? '' : ' muted') }, r[f.key] || '—'))),
          h('td', { class: 'c-user' }, userName(r)),
          h('td', { class: 'c-dup' }, r.is_duplicate
            ? h('span', { class: 'badge badge-dup', title: r.duplicate_of ? `Same serial as scan #${r.duplicate_of} (same day)` : '' }, 'Duplicate')
            : ''),
          h('td', { class: 'c-edit' }, h('button', {
            class: 'btn btn-secondary btn-sm btn-edit', title: `Review / fix scan #${r.id}`,
            onclick: () => openReview(list, i),
          }, svg(ICON.pencil, 14), 'Review')));
      }
      draw();
      return tr;
    }

    async function load() {
      closeMenu();
      tbody.replaceChildren(h('tr', null, h('td', { colspan: COLS.length }, spinner('Loading scans…'))));
      try {
        st.rows = await api.listScans(st);
        st.urls = await api.signedUrls(st.rows.map((r) => r.image_path));
        renderAll();
      } catch (e) {
        tbody.replaceChildren(h('tr', null, h('td', { colspan: COLS.length, class: 'empty-state' }, 'Could not load scans: ' + e.message)));
      }
    }
    renderHead();
    load();
  }

  /* ----- Edit window: big photo (rotate / zoom / drag) beside the fields ----- */
  function openEditor(r, url, onSaved, nav) {
    const norm = (v) => v.replace(/\s+/g, ' ').trim();
    const who = (r.user && (r.user.full_name || r.user.username)) || '?';
    const ai = aiOf(r);
    const wv = r.worker_values && typeof r.worker_values === 'object' ? r.worker_values : null;
    const manual = r.source === 'manual';
    const inputs = {};

    // --- photo viewer ---
    const canvas = h('canvas', { 'aria-label': 'Label photo' });
    const scroll = h('div', { class: 'photo-scroll' }, url ? canvas : r.image_path
      ? h('div', { class: 'no-photo-big' }, 'Photo could not be loaded')
      : h('div', { class: 'no-photo-big' }, svg(ICON.keyboard, 44), h('div', { class: 'npb-title' }, 'No photo'),
          h('div', { class: 'sub' }, manual ? `Typed in by ${who}${r.manual_reason ? ` — ${r.manual_reason}` : ''}` : 'No photo for this scan')));
    const zoomLabel = h('span', { class: 'zoom-label' }, '100%');
    let img = null, rot = 0, zoom = 1;
    function render() {
      if (!img) return;
      const w = img.naturalWidth, ih = img.naturalHeight;
      const side = rot % 180 !== 0;
      const cw = side ? ih : w, ch = side ? w : ih;
      if (canvas.dataset.rot !== String(rot)) {
        canvas.width = cw; canvas.height = ch; canvas.dataset.rot = String(rot);
        const ctx = canvas.getContext('2d');
        ctx.save(); ctx.translate(cw / 2, ch / 2); ctx.rotate((rot * Math.PI) / 180);
        ctx.drawImage(img, -w / 2, -ih / 2); ctx.restore();
      }
      const fit = Math.min((scroll.clientWidth - 16) / cw, (scroll.clientHeight - 16) / ch);
      canvas.style.width = Math.max(40, Math.round(cw * fit * zoom)) + 'px';
      canvas.style.height = Math.max(40, Math.round(ch * fit * zoom)) + 'px';
      zoomLabel.textContent = Math.round(zoom * 100) + '%';
    }
    function setZoom(z) {
      const cx = (scroll.scrollLeft + scroll.clientWidth / 2) / Math.max(1, scroll.scrollWidth);
      const cy = (scroll.scrollTop + scroll.clientHeight / 2) / Math.max(1, scroll.scrollHeight);
      zoom = Math.max(1, Math.min(8, z));
      render();
      scroll.scrollLeft = cx * scroll.scrollWidth - scroll.clientWidth / 2;
      scroll.scrollTop = cy * scroll.scrollHeight - scroll.clientHeight / 2;
    }
    const rotate = (d) => { rot = (rot + d + 360) % 360; zoom = 1; render(); };
    let drag = null;
    scroll.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'touch' || !img) return;
      drag = { x: e.clientX, y: e.clientY, l: scroll.scrollLeft, t: scroll.scrollTop };
      scroll.classList.add('dragging'); scroll.setPointerCapture(e.pointerId);
    });
    scroll.addEventListener('pointermove', (e) => {
      if (!drag) return;
      scroll.scrollLeft = drag.l - (e.clientX - drag.x); scroll.scrollTop = drag.t - (e.clientY - drag.y);
    });
    const endDrag = () => { drag = null; scroll.classList.remove('dragging'); };
    scroll.addEventListener('pointerup', endDrag);
    scroll.addEventListener('pointercancel', endDrag);
    scroll.addEventListener('dblclick', () => setZoom(zoom >= 2.5 ? 1 : zoom * 2));
    scroll.addEventListener('wheel', (e) => { if (!img) return; e.preventDefault(); setZoom(zoom * (e.deltaY < 0 ? 1.2 : 1 / 1.2)); }, { passive: false });

    const tool = (icon, title, fn) => h('button', { class: 'btn btn-sm icon-btn', title, 'aria-label': title, onclick: fn }, svg(icon, 16));
    const photoPane = h('div', { class: 'photo-pane' },
      h('div', { class: 'photo-tools' },
        tool(ICON.rotL, 'Rotate left', () => rotate(-90)),
        tool(ICON.rotR, 'Rotate right', () => rotate(90)),
        tool(ICON.zoomOut, 'Zoom out', () => setZoom(zoom / 1.4)),
        zoomLabel,
        tool(ICON.zoomIn, 'Zoom in', () => setZoom(zoom * 1.4)),
        h('button', { class: 'btn btn-sm', onclick: () => setZoom(1) }, 'Fit'),
        h('div', { class: 'grow' }),
        url ? h('a', { class: 'btn btn-sm', href: url, target: '_blank', rel: 'noopener' }, 'Open full size') : null),
      scroll,
      h('div', { class: 'photo-hint' }, 'Scroll or double-click to zoom · drag to move · rotate if the label is sideways'));

    // --- fields ---
    const changedCount = h('span');
    function changes() {
      return FIELDS.filter((f) => norm(inputs[f.key].value) !== (r[f.key] ?? ''));
    }
    function updateFoot() {
      const n = changes().length;
      changedCount.textContent = n ? `${n} unsaved change${n > 1 ? 's' : ''}` : 'No changes yet';
      saveBtn.disabled = !n;
      if (saveNextBtn) saveNextBtn.disabled = !n;
    }
    const fieldEls = FIELDS.map((f) => {
      const multi = f.key === 'description';
      const el = h(multi ? 'textarea' : 'input', {
        class: 'input' + (f.key === 'serial' ? ' mono' : ''), value: r[f.key] ?? '', rows: multi ? 3 : null,
        placeholder: f.key === 'location' ? 'Add location' : '', autocomplete: 'off', spellcheck: 'false',
      });
      inputs[f.key] = el;
      el.addEventListener('input', () => { el.classList.toggle('changed', norm(el.value) !== (r[f.key] ?? '')); updateFoot(); });
      // What the AI read, what the worker confirmed, and what is saved now (after any admin fixes).
      const cur = r[f.key] ?? '';
      const aiVal = has(ai, f.key) ? (ai[f.key] || '') : null;
      const wVal = has(wv, f.key) ? (wv[f.key] || '') : null;
      let note = null;
      if (aiVal != null && wVal != null && aiVal !== wVal) {
        note = h('span', { class: 'ai-note worker' }, 'AI read ', h('b', null, aiVal || '(blank)'), ' → worker changed it to ', h('b', null, wVal || '(blank)'));
      } else if (aiVal != null && aiVal !== cur) {
        note = h('span', { class: 'ai-note' }, 'AI originally read: ', h('b', null, aiVal || '(blank)'));
      } else if (aiVal == null && wVal != null && wVal !== cur) {
        note = h('span', { class: 'ai-note' }, 'Worker typed: ', h('b', null, wVal || '(blank)'));
      }
      return h('label', { class: 'field' }, h('span', null, f.label), el, note);
    });
    const aiError = r.ai_raw && typeof r.ai_raw === 'object' && r.ai_raw.error;
    const fixes = workerFixes(r);
    const formPane = h('div', { class: 'form-pane' },
      isUnchecked(r) ? h('div', { class: 'alert alert-warn' }, h('b', null, 'Not checked yet. '),
        `${who} has not checked and saved this scan — these are the AI's values.`) : null,
      manual ? h('div', { class: 'alert alert-info' }, h('b', null, '⌨ Typed in by the worker. '),
        r.manual_reason ? `Reason: ${r.manual_reason}. ` : '', url ? 'They attached a photo (not read by the AI).' : 'No photo.') : null,
      fixes.length ? h('div', { class: 'alert alert-info' }, h('b', null, `${who} corrected ${fixes.length} field${fixes.length > 1 ? 's' : ''} `),
        `the AI read (${fixes.map((f) => f.label).join(', ')}).`) : null,
      aiError ? h('div', { class: 'alert alert-warn' }, h('b', null, 'The AI could not read this label. '),
        isUnchecked(r) ? 'Please type the details from the photo.' : `${who} typed the details from the label.`,
        h('span', { class: 'ai-note' }, `Reason: ${r.ai_raw.error}`)) : null,
      fieldEls);

    // --- window ---
    const hasNext = nav && nav.pos < nav.total;
    const saveBtn = h('button', { class: 'btn btn-primary', disabled: true, onclick: () => save(false) }, 'Save');
    const saveNextBtn = hasNext ? h('button', { class: 'btn btn-primary', disabled: true, onclick: () => save(true) }, 'Save & next ›') : null;
    function go(step) {
      if (!nav) return;
      if (changes().length && !window.confirm('Discard your unsaved changes?')) return;
      close(true);
      nav.go(step);
    }
    const navEls = nav ? h('div', { class: 'nav-btns' },
      h('button', { class: 'btn btn-secondary btn-sm', disabled: nav.pos <= 1, title: 'Previous scan (Alt + ←)', onclick: () => go(-1) }, '‹ Prev'),
      h('span', { class: 'nav-pos' }, `${nav.pos} / ${nav.total}`),
      h('button', { class: 'btn btn-secondary btn-sm', disabled: !hasNext, title: 'Next scan (Alt + →)', onclick: () => go(1) }, 'Next ›')) : null;
    const backdrop = h('div', { class: 'modal-backdrop' },
      h('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': `Review scan ${r.id}` },
        h('div', { class: 'modal-head' },
          h('div', null, h('h2', null, `Review scan #${r.id}`),
            h('div', { class: 'sub' }, `${fmtDateTime(r.created_at)} (Erbil) · ${manual ? 'typed in' : 'scanned'} by ${who}`)),
          r.is_duplicate ? h('span', { class: 'badge badge-dup' }, 'Duplicate') : null,
          entryBadge(r),
          h('div', { class: 'spacer' }),
          navEls,
          h('button', { class: 'btn btn-secondary btn-sm', onclick: () => close() }, 'Close')),
        h('div', { class: 'modal-body' }, photoPane, formPane),
        h('div', { class: 'modal-foot' },
          h('div', { class: 'grow' }, changedCount),
          h('button', { class: 'btn btn-secondary', onclick: () => close() }, 'Cancel'),
          saveBtn, saveNextBtn)));

    function onKey(e) {
      if (e.key === 'Escape') close();
      const typing = /^(INPUT|TEXTAREA|SELECT)$/.test((document.activeElement || {}).tagName || '');
      if (nav && (e.altKey || !typing) && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
        e.preventDefault();
        go(e.key === 'ArrowLeft' ? -1 : 1);
      }
    }
    function close(force) {
      if (!force && changes().length && !window.confirm('Discard your unsaved changes?')) return;
      backdrop.remove();
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', render);
      document.body.style.overflow = '';
    }
    async function save(thenNext) {
      const ch = changes();
      if (!ch.length) return;
      const patch = {};
      const lines = ch.map((f) => {
        const v = norm(inputs[f.key].value);
        patch[f.key] = v || null;
        return `• ${f.label}:  ${r[f.key] || '(blank)'}  →  ${v || '(blank)'}`;
      });
      if (!window.confirm(`Save these changes to scan #${r.id}?\n\n${lines.join('\n')}`)) return;
      saveBtn.disabled = true; saveBtn.textContent = 'Saving…';
      if (saveNextBtn) saveNextBtn.disabled = true;
      try {
        const res = await api.updateScan(r.id, patch);
        Object.assign(r, patch, { is_duplicate: res.is_duplicate, duplicate_of: res.duplicate_of });
        close(true);
        onSaved();
        toast(`Scan #${r.id} saved`, 'ok');
        if (thenNext && nav) nav.go(1);
      } catch (e) {
        saveBtn.disabled = false; saveBtn.textContent = 'Save';
        if (saveNextBtn) saveNextBtn.disabled = false;
        toast('Could not save: ' + e.message, 'error');
      }
    }

    document.body.append(backdrop);
    document.body.style.overflow = 'hidden';
    document.addEventListener('keydown', onKey);
    window.addEventListener('resize', render);
    updateFoot();
    if (!nav) inputs[FIELDS[0].key].focus(); // in review mode, keep ← → free for Prev / Next
    if (url) loadImg(url).then((i) => { img = i; render(); }).catch(() => scroll.replaceChildren(h('div', { class: 'photo-hint' }, 'Photo could not be loaded')));
  }

  /* ----- Check in / Check out: attendance records, work-hours locks, corrections ----- */
  function attendanceTab(root) {
    const st = { from: erbilDate(-6), to: erbilDate(0), user: '', showAbsent: false, rows: [], settings: null, profiles: [] };
    const toIso = (date, t) => new Date(`${date}T${t}:00+03:00`).toISOString();

    // ----- work-hours rule bar -----
    const rule = h('div', { class: 'rule-box' });
    function drawRule() {
      const s = st.settings;
      if (!s) return;
      rule.replaceChildren(
        svg(ICON.lock, 16),
        h('span', null, 'Check in ', h('b', null, `${hm(s.checkin_start)}–${hm(s.checkin_end)}`),
          ' · Check out ', h('b', null, `${hm(s.checkout_start)}–${hm(s.checkout_end)}`),
          ' · Work days ', h('b', null, daysText(s.work_days))),
        h('div', { class: 'grow' }),
        h('button', { class: 'btn btn-secondary btn-sm', onclick: openSettings }, svg(ICON.gear, 14), 'Work hours'));
    }

    // ----- toolbar -----
    const fromIn = h('input', { class: 'input', type: 'date', value: st.from, onchange: (e) => { st.from = e.target.value; load(); } });
    const toIn = h('input', { class: 'input', type: 'date', value: st.to, onchange: (e) => { st.to = e.target.value; load(); } });
    const setRange = (days) => { st.from = erbilDate(-days); st.to = erbilDate(0); fromIn.value = st.from; toIn.value = st.to; load(); };
    const userSel = h('select', { class: 'input', onchange: (e) => { st.user = e.target.value; load(); } }, h('option', { value: '' }, 'All users'));
    const absentChk = h('input', { type: 'checkbox', onchange: (e) => { st.showAbsent = e.target.checked; load(); } });
    const exportBtn = h('button', { class: 'btn btn-accent', onclick: () => exportAttendance(st.rows, exportBtn) }, svg(ICON.excel, 18), 'Export Excel');
    const summary = h('div', { class: 'summary' });
    const tbody = h('tbody');

    root.append(
      rule,
      h('div', { class: 'toolbar' },
        h('label', { class: 'grp' }, h('span', null, 'From'), fromIn),
        h('label', { class: 'grp' }, h('span', null, 'To'), toIn),
        h('div', { class: 'grp' }, h('span', null, 'Quick'), h('div', { class: 'quick' },
          h('button', { class: 'btn btn-secondary btn-sm', onclick: () => setRange(0) }, 'Today'),
          h('button', { class: 'btn btn-secondary btn-sm', onclick: () => setRange(6) }, '7 days'),
          h('button', { class: 'btn btn-secondary btn-sm', onclick: () => setRange(29) }, '30 days'))),
        h('label', { class: 'grp' }, h('span', null, 'User'), userSel),
        h('label', { class: 'chk' }, absentChk, 'Show absent days'),
        h('div', { class: 'grow' }),
        h('button', { class: 'btn btn-secondary', onclick: load }, svg(ICON.refresh, 18), 'Refresh'),
        exportBtn),
      summary,
      scrollableTable(h('table', { class: 'grid narrow' },
        h('thead', null, h('tr', null,
          h('th', null, 'Date'), h('th', null, 'User'), h('th', null, 'Check in'), h('th', null, 'Check out'),
          h('th', null, 'Status'), h('th', null, "Day's activities"), h('th', null, 'Time worked'), h('th', null, 'Scans'), h('th', { class: 'c-edit' }, ''))),
        tbody)));

    // ----- status badges for one record -----
    function badges(r) {
      if (r.absent) return [h('span', { class: 'badge badge-off' }, 'Absent')];
      const out = [];
      const today = erbilDate();
      if (r.off_day) out.push(h('span', { class: 'badge badge-off' }, 'Day off'));
      if (r.late_minutes > 0) out.push(h('span', { class: 'badge badge-dup' }, `Late ${fmtDur(r.late_minutes)}`));
      if (!r.check_out) {
        out.push(r.work_date === today ? h('span', { class: 'badge badge-ok' }, 'At work now') : h('span', { class: 'badge badge-dup' }, 'Missed check-out'));
      } else if (r.checkout_kind === 'leave') {
        out.push(h('span', { class: 'badge badge-warn' }, `Leave · ${r.leave_type}`));
      } else if (r.early_minutes > 0) {
        out.push(h('span', { class: 'badge badge-warn' }, `Left ${fmtDur(r.early_minutes)} early`));
      } else if (r.checkout_kind === 'overtime') {
        out.push(h('span', { class: 'badge badge-info' }, `Overtime ${fmtDur(r.overtime_minutes)}`));
      }
      if (r.check_out && !r.late_minutes && !r.early_minutes && r.checkout_kind !== 'leave' && !r.off_day && r.checkout_kind !== 'overtime') {
        out.push(h('span', { class: 'badge badge-ok' }, 'On time'));
      }
      return out;
    }
    function notes(r) {
      return [
        r.checkout_kind === 'leave' && r.leave_reason ? h('span', { class: 'att-sub' }, `Reason: ${r.leave_reason}`) : null,
        r.checkout_kind === 'leave' && r.early_minutes ? h('span', { class: 'att-sub' }, `Left ${fmtDur(r.early_minutes)} before check-out time`) : null,
        r.admin_note ? h('span', { class: 'att-sub' }, `Admin note: ${r.admin_note}`) : null,
        r.edited_by ? h('span', { class: 'att-sub' }, '✎ corrected by admin') : null,
      ];
    }

    function render() {
      const rec = st.rows.filter((r) => !r.absent);
      const late = rec.filter((r) => r.late_minutes > 0).length;
      const leave = rec.filter((r) => r.checkout_kind === 'leave').length;
      const missed = rec.filter((r) => !r.check_out && r.work_date !== erbilDate()).length;
      const absent = st.rows.filter((r) => r.absent).length;
      const total = rec.filter((r) => r.check_out).reduce((a, r) => a + (new Date(r.check_out) - new Date(r.check_in)) / 60000, 0);
      const avgIn = rec.length ? rec.reduce((a, r) => a + erbilMin(r.check_in), 0) / rec.length : null;
      summary.replaceChildren(
        h('span', { class: 'pill' }, h('b', null, rec.length), ' check-ins'),
        h('span', { class: 'pill' + (late ? ' red' : '') }, h('b', null, late), ' late'),
        h('span', { class: 'pill' }, h('b', null, leave), ' leave'),
        h('span', { class: 'pill' + (missed ? ' red' : '') }, h('b', null, missed), ' missed check-out'),
        st.showAbsent ? h('span', { class: 'pill' }, h('b', null, absent), ' absent') : '',
        h('span', { class: 'pill' }, 'Total ', h('b', null, fmtDur(total))),
        h('span', { class: 'pill' }, 'Avg check-in ', h('b', null, avgIn == null ? '—' : fmtClock(avgIn))));
      if (!st.rows.length) {
        tbody.replaceChildren(h('tr', null, h('td', { colspan: 9, class: 'empty-state' }, 'No check-ins in this period.')));
        return;
      }
      const today = erbilDate();
      const nowMs = Date.now();
      tbody.replaceChildren(...st.rows.map((r) => {
        const worked = r.check_in && r.check_out ? fmtDur((new Date(r.check_out) - new Date(r.check_in)) / 60000)
          : r.check_in && r.work_date === today ? `${fmtDur((nowMs - new Date(r.check_in)) / 60000)} so far` : '—';
        return h('tr', { class: r.absent ? 'absent' : (!r.check_out && r.work_date !== today ? 'is-dup' : '') },
          h('td', { class: 'c-date' }, r.work_date, h('span', { class: 'att-sub' }, weekday(r.work_date))),
          h('td', { class: 'c-user' }, r.name),
          h('td', null, r.check_in ? h('span', { class: 'att-time' }, hhmm(r.check_in)) : h('span', { class: 'muted' }, '—')),
          h('td', null, r.check_out ? h('span', { class: 'att-time' }, hhmm(r.check_out)) : h('span', { class: 'muted' }, '—')),
          h('td', { class: 'c-status' }, h('div', { class: 'badges' }, badges(r)), notes(r)),
          h('td', { class: 'c-act' }, r.activities
            ? h('div', { class: 'act-text', title: 'Click to show all', onclick: (e) => e.currentTarget.classList.toggle('open') }, r.activities)
            : h('span', { class: 'muted' }, r.check_out ? '(none)' : '—')),
          h('td', null, h('span', { class: 'att-dur' }, worked)),
          h('td', null, r.scans || 0),
          h('td', { class: 'c-edit' }, h('button', { class: 'btn btn-secondary btn-sm', onclick: () => openRecord(r) },
            svg(r.absent ? ICON.plus : ICON.pencil, 14), r.absent ? 'Add' : 'Edit')));
      }));
    }

    async function load() {
      tbody.replaceChildren(h('tr', null, h('td', { colspan: 9 }, spinner('Loading…'))));
      try {
        const [att, scans, profiles, settings] = await Promise.all([
          api.listAttendance(st), api.listScans({ from: st.from, to: st.to, user: st.user }), api.listProfiles(), api.getSettings()]);
        st.settings = settings; drawRule();
        if (!st.profiles.length) {
          st.profiles = profiles;
          profiles.filter((p) => p.role !== 'admin').forEach((p) => userSel.append(h('option', { value: p.id }, p.full_name || p.username)));
        }
        const scanCount = new Map();
        scans.forEach((s) => { const k = s.user_id + '|' + s.scan_date; scanCount.set(k, (scanCount.get(k) || 0) + 1); });
        const rows = att.map((a) => ({ ...a, name: (a.user && (a.user.full_name || a.user.username)) || '?', scans: scanCount.get(a.user_id + '|' + a.work_date) || 0 }));
        if (st.showAbsent && st.from && st.to) {
          const have = new Set(rows.map((r) => r.user_id + '|' + r.work_date));
          const today = erbilDate();
          const nowM = erbilMin(new Date().toISOString());
          const workers = profiles.filter((p) => p.role !== 'admin' && (!st.user || p.id === st.user));
          dateRange(st.from, st.to).forEach((d) => {
            if (d > today || !settings.work_days.includes(dowOf(d))) return;
            if (d === today && nowM <= tmin(settings.checkin_end)) return; // still time to check in
            workers.forEach((p) => {
              if (!have.has(p.id + '|' + d)) rows.push({ absent: true, work_date: d, user_id: p.id, name: p.full_name || p.username, scans: 0 });
            });
          });
        }
        rows.sort((x, y) => y.work_date.localeCompare(x.work_date)
          || (x.check_in ? erbilMin(x.check_in) : 9999) - (y.check_in ? erbilMin(y.check_in) : 9999)
          || x.name.localeCompare(y.name));
        st.rows = rows;
        render();
      } catch (e) {
        tbody.replaceChildren(h('tr', null, h('td', { colspan: 9, class: 'empty-state' }, 'Could not load: ' + e.message)));
      }
    }

    // ----- admin: set the time windows ("locks") -----
    function openSettings() {
      const s = st.settings;
      const ti = (v) => h('input', { class: 'input', type: 'time', value: hm(v), required: true });
      const a = ti(s.checkin_start), b = ti(s.checkin_end), c = ti(s.checkout_start), d = ti(s.checkout_end);
      const dayBoxes = DAY_ORDER.map((n) => ({ n, el: h('input', { type: 'checkbox', checked: s.work_days.includes(n) }) }));
      const err = h('div');
      const m = openModal({
        title: 'Work hours',
        sub: 'Applies to all workers from now on. Past days keep their status.',
        body: [
          h('div', { class: 'win-row' }, h('div', { class: 'win-label' }, 'Check-in window'), a, h('span', null, 'to'), b),
          h('div', { class: 'win-row' }, h('div', { class: 'win-label' }, 'Check-out window'), c, h('span', null, 'to'), d),
          h('div', { class: 'win-label', style: 'margin-top:14px' }, 'Work days'),
          h('div', { class: 'day-chks' }, dayBoxes.map(({ n, el }) => h('label', { class: 'chk' }, el, DAY_NAMES[n]))),
          h('ul', { class: 'rules-list' },
            h('li', null, h('b', null, 'Before check-in opens: '), 'the Check in button is locked.'),
            h('li', null, h('b', null, 'After check-in closes: '), 'they can still check in, recorded as Late.'),
            h('li', null, h('b', null, 'Before check-out opens: '), 'they can only leave as Leave (type + reason).'),
            h('li', null, h('b', null, 'After check-out closes: '), 'extra time is recorded as Overtime.'),
            h('li', null, h('b', null, 'Days not ticked: '), 'day off — no Late or Leave rules.')),
          err,
        ],
        actions: [
          h('button', { class: 'btn btn-secondary', onclick: () => m.close() }, 'Cancel'),
          h('button', {
            class: 'btn btn-primary',
            onclick: async () => {
              const days = dayBoxes.filter((x) => x.el.checked).map((x) => x.n);
              const bad = !a.value || !b.value || !c.value || !d.value ? 'Fill in all four times.'
                : a.value >= b.value ? 'Check-in: the start must be before the end.'
                  : c.value >= d.value ? 'Check-out: the start must be before the end.'
                    : b.value > c.value ? 'Check-in must close before check-out opens.'
                      : !days.length ? 'Tick at least one work day.' : '';
              if (bad) { err.replaceChildren(h('div', { class: 'alert alert-error' }, bad)); return; }
              if (!window.confirm(`Save work hours?\n\nCheck in ${a.value}–${b.value}\nCheck out ${c.value}–${d.value}\nWork days: ${daysText(days)}`)) return;
              try {
                await api.saveSettings({ checkin_start: a.value, checkin_end: b.value, checkout_start: c.value, checkout_end: d.value, work_days: days });
                m.close(); toast('Work hours saved', 'ok'); load();
              } catch (e) { err.replaceChildren(h('div', { class: 'alert alert-error' }, e.message)); }
            },
          }, 'Save work hours'),
        ],
      });
    }

    // ----- admin: fix a record (e.g. missed check-out) or add one for an absent day -----
    function openRecord(r) {
      const cin = h('input', { class: 'input', type: 'time', value: r.check_in ? hhmm(r.check_in) : '' });
      const cout = h('input', { class: 'input', type: 'time', value: r.check_out ? hhmm(r.check_out) : '' });
      const lt = h('select', { class: 'input' }, h('option', { value: '' }, 'No leave (normal day)'),
        LEAVE_TYPES.map((x) => h('option', { value: x, selected: r.leave_type === x }, x)));
      const reason = h('input', { class: 'input', value: r.leave_reason || '', placeholder: 'Leave reason' });
      const acts = h('textarea', { class: 'input', rows: 4, value: r.activities || '', placeholder: 'What the worker did that day' });
      const note = h('textarea', { class: 'input', rows: 2, value: r.admin_note || '', placeholder: 'e.g. Forgot to check out — confirmed by supervisor' });
      const err = h('div');
      const m = openModal({
        title: `${r.absent ? 'Add' : 'Edit'} check in / out`,
        sub: `${r.name} · ${weekday(r.work_date)} ${r.work_date} · Erbil time`,
        body: [
          h('div', { class: 'two-col' },
            h('label', { class: 'field' }, h('span', null, 'Check in'), cin),
            h('label', { class: 'field' }, h('span', null, 'Check out (leave empty if unknown)'), cout)),
          h('label', { class: 'field' }, h('span', null, 'Leave type'), lt),
          h('label', { class: 'field' }, h('span', null, 'Leave reason'), reason),
          h('label', { class: 'field' }, h('span', null, "Day's activities (written by the worker)"), acts),
          h('label', { class: 'field' }, h('span', null, 'Admin note'), note),
          h('p', { class: 'help' }, 'Late, Leave and Overtime are calculated again automatically from these times.'),
          err,
        ],
        actions: [
          h('button', { class: 'btn btn-secondary', onclick: () => m.close() }, 'Cancel'),
          h('button', {
            class: 'btn btn-primary',
            onclick: async () => {
              if (!cin.value) { err.replaceChildren(h('div', { class: 'alert alert-error' }, 'Check-in time is required.')); return; }
              if (cout.value && cout.value <= cin.value) { err.replaceChildren(h('div', { class: 'alert alert-error' }, 'Check-out must be after check-in.')); return; }
              const patch = {
                check_in: toIso(r.work_date, cin.value),
                check_out: cout.value ? toIso(r.work_date, cout.value) : null,
                leave_type: lt.value || null,
                leave_reason: lt.value ? (reason.value.trim() || null) : null,
                activities: acts.value.trim() || null,
                admin_note: note.value.trim() || null,
              };
              if (r.absent) patch.user_id = r.user_id;
              const summaryTxt = `${r.name} · ${r.work_date}\n\nCheck in: ${cin.value}\nCheck out: ${cout.value || '(none)'}\nLeave: ${lt.value || 'no'}`;
              if (!window.confirm(`Save this record?\n\n${summaryTxt}`)) return;
              try {
                await api.saveAttendance(r.absent ? null : r.id, patch);
                m.close(); toast('Saved', 'ok'); load();
              } catch (e) { err.replaceChildren(h('div', { class: 'alert alert-error' }, e.message)); }
            },
          }, 'Save'),
        ],
      });
      cin.focus();
    }

    async function exportAttendance(rows, btn) {
      if (!rows.length) return toast('Nothing to export.');
      btn.disabled = true;
      try {
        await loadScript(EXCELJS_URL, 'ExcelJS');
        const wb = new window.ExcelJS.Workbook();
        const ws = wb.addWorksheet('Check in - out', { views: [{ state: 'frozen', ySplit: 1 }] });
        ws.columns = [
          { header: 'Date', key: 'date', width: 12 }, { header: 'Day', key: 'day', width: 7 },
          { header: 'User', key: 'user', width: 20 }, { header: 'Check in', key: 'in', width: 10 },
          { header: 'Check out', key: 'out', width: 10 }, { header: 'Status', key: 'status', width: 26 },
          { header: 'Late (min)', key: 'late', width: 10 }, { header: 'Left early (min)', key: 'early', width: 15 },
          { header: 'Overtime (min)', key: 'ot', width: 14 }, { header: 'Leave type', key: 'lt', width: 13 },
          { header: 'Leave reason', key: 'lr', width: 30 }, { header: "Day's activities", key: 'act', width: 60 },
          { header: 'Hours worked', key: 'hours', width: 13 },
          { header: 'Scans', key: 'scans', width: 8 }, { header: 'Admin note', key: 'note', width: 30 },
        ];
        const head = ws.getRow(1);
        head.font = { bold: true, color: { argb: 'FFFFFFFF' } };
        head.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF123C3D' } };
        ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: ws.columns.length } };
        rows.forEach((r) => {
          const row = ws.addRow({
            date: r.work_date, day: weekday(r.work_date), user: r.name,
            in: r.check_in ? hhmm(r.check_in) : '', out: r.check_out ? hhmm(r.check_out) : '',
            status: badges(r).map((b) => b.textContent).join(', '),
            late: r.late_minutes || '', early: r.early_minutes || '', ot: r.overtime_minutes || '',
            lt: r.leave_type || '', lr: r.leave_reason || '', act: r.activities || '',
            hours: r.check_in && r.check_out ? Math.round(((new Date(r.check_out) - new Date(r.check_in)) / 36e5) * 100) / 100 : '',
            scans: r.scans || 0, note: r.admin_note || '',
          });
          row.alignment = { vertical: 'top', wrapText: true };
          if (r.absent || (!r.check_out && r.work_date !== erbilDate()) || r.late_minutes) {
            row.eachCell((c) => { c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFDE8E6' } }; });
          }
        });
        const buf = await wb.xlsx.writeBuffer();
        const a = h('a', { href: URL.createObjectURL(new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })), download: `check-in-out_${erbilDate()}.xlsx` });
        document.body.append(a); a.click(); a.remove();
        toast(`Exported ${rows.length} rows`, 'ok');
      } catch (e) {
        toast('Export failed: ' + e.message, 'error');
      } finally { btn.disabled = false; }
    }

    load();
  }
  /* ----- Excel export with the real photos embedded in the cells ----- */
  async function exportExcel(rows, urls, btn) {
    if (!rows.length) return toast('Nothing to export for these filters.');
    const label = btn.lastChild.textContent;
    btn.disabled = true;
    try {
      btn.lastChild.textContent = 'Preparing…';
      await loadScript(EXCELJS_URL, 'ExcelJS');
      const wb = new window.ExcelJS.Workbook();
      wb.creator = APP_NAME; wb.created = new Date();
      const ws = wb.addWorksheet('Scans', { views: [{ state: 'frozen', ySplit: 1 }] });
      ws.columns = [
        { header: 'Date & Time (Erbil)', key: 'dt', width: 18 },
        { header: 'Photo', key: 'photo', width: 22 },
        { header: 'Entry', key: 'entry', width: 24 },
        ...FIELDS.map((f) => ({ header: f.label, key: f.key, width: f.key === 'description' ? 34 : f.key === 'range' ? 26 : 20 })),
        { header: 'User', key: 'user', width: 18 },
        { header: 'Duplicate', key: 'dup', width: 11 },
        { header: 'Scan #', key: 'id', width: 8 },
      ];
      const head = ws.getRow(1);
      head.font = { bold: true, color: { argb: 'FFFFFFFF' } };
      head.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF123C3D' } };
      head.alignment = { vertical: 'middle' };
      head.height = 22;
      ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: ws.columns.length } };

      const PHOTO_W = 150, PHOTO_H = 105; // displayed size in px
      for (let i = 0; i < rows.length; i++) {
        const r = rows[i];
        btn.lastChild.textContent = `Exporting ${i + 1}/${rows.length}…`;
        const row = ws.addRow({
          dt: fmtDateTime(r.created_at), id: r.id,
          entry: entryOf(r) + (r.manual_reason ? ` — ${r.manual_reason}` : ''),
          ...Object.fromEntries(FIELDS.map((f) => [f.key, r[f.key] || ''])),
          user: (r.user && (r.user.full_name || r.user.username)) || '',
          dup: r.is_duplicate ? 'YES' : '',
        });
        row.height = 84; // points ≈ 112 px
        row.alignment = { vertical: 'middle', wrapText: true };
        if (r.is_duplicate) row.eachCell((c) => { c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFDE8E6' } }; });
        const url = r.image_path && urls[r.image_path];
        if (!url) { row.getCell('photo').value = r.source === 'manual' ? '(typed in — no photo)' : '(no photo)'; continue; }
        try {
          const t = await excelThumb(url, PHOTO_W, PHOTO_H);
          const imgId = wb.addImage({ base64: t.data, extension: 'jpeg' });
          ws.addImage(imgId, { tl: { col: 1.04, row: i + 1.04 }, ext: { width: t.w, height: t.h }, editAs: 'oneCell' });
        } catch (_) { row.getCell('photo').value = '(photo unavailable)'; }
      }
      const buf = await wb.xlsx.writeBuffer();
      const blob = new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
      const a = h('a', { href: URL.createObjectURL(blob), download: `label-scans_${erbilDate()}.xlsx` });
      document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
      toast(`Exported ${rows.length} scans`, 'ok');
    } catch (e) {
      toast('Export failed: ' + e.message, 'error');
    } finally {
      btn.disabled = false; btn.lastChild.textContent = label;
    }
  }
  // Fetch a photo and make a sharp, small JPEG thumbnail for the spreadsheet.
  async function excelThumb(url, maxW, maxH) {
    const blob = await (await fetch(url)).blob();
    const obj = URL.createObjectURL(blob);
    try {
      const img = await loadImg(obj);
      const iw = img.naturalWidth || 480, ih = img.naturalHeight || 360;
      const s = Math.min(maxW / iw, maxH / ih);
      const w = Math.round(iw * s), hh = Math.round(ih * s);
      const c = document.createElement('canvas');
      c.width = w * 2; c.height = hh * 2; // 2× pixels so it stays sharp when zoomed
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
      ctx.drawImage(img, 0, 0, c.width, c.height);
      return { data: c.toDataURL('image/jpeg', 0.85).split(',')[1], w, h: hh };
    } finally { URL.revokeObjectURL(obj); }
  }

  /* ----- Users tab ----- */
  function usersTab(root, me) {
    const list = h('div', null, spinner('Loading users…'));
    const msg = h('div');
    const f = {
      username: h('input', { class: 'input', autocapitalize: 'none', spellcheck: 'false', placeholder: 'e.g. ahmed', required: true }),
      full_name: h('input', { class: 'input', placeholder: 'e.g. Ahmed Karim' }),
      password: h('input', { class: 'input', type: 'text', placeholder: 'At least 8 characters', required: true, minlength: 8 }),
      role: h('select', { class: 'input' }, h('option', { value: 'worker' }, 'Worker'), h('option', { value: 'admin' }, 'Admin')),
    };
    const addBtn = h('button', { class: 'btn btn-primary btn-block', type: 'submit' }, 'Create user');
    const form = h('form', {
      class: 'card',
      onsubmit: async (e) => {
        e.preventDefault(); msg.replaceChildren(); addBtn.disabled = true;
        try {
          await api.createUser({ username: f.username.value.trim().toLowerCase(), full_name: f.full_name.value.trim(), password: f.password.value, role: f.role.value });
          msg.replaceChildren(h('div', { class: 'alert alert-ok' }, `User “${f.username.value.trim().toLowerCase()}” created. Give them their username and password.`));
          form.reset(); load();
        } catch (err) { msg.replaceChildren(h('div', { class: 'alert alert-error' }, err.message)); }
        finally { addBtn.disabled = false; }
      },
    },
    h('h2', null, 'Add a user'),
    h('label', { class: 'field' }, h('span', null, 'Username (used to log in)'), f.username),
    h('label', { class: 'field' }, h('span', null, 'Full name'), f.full_name),
    h('label', { class: 'field' }, h('span', null, 'Password'), f.password),
    h('label', { class: 'field' }, h('span', null, 'Role'), f.role),
    msg, addBtn);

    root.append(h('div', { class: 'users-grid' }, h('div', { class: 'card' }, h('h2', null, 'Users'), list), form));

    async function load() {
      try {
        const users = await api.listUsers();
        list.replaceChildren(h('table', { class: 'users-table' },
          h('thead', null, h('tr', null, h('th', null, 'Username'), h('th', null, 'Name'), h('th', null, 'Role'), h('th', null, 'Status'), h('th', null, ''))),
          h('tbody', null, users.map((u) => h('tr', null,
            h('td', null, h('b', null, u.username)),
            h('td', null, u.full_name || h('span', { class: 'muted' }, '—')),
            h('td', null, u.role === 'admin' ? 'Admin' : 'Worker'),
            h('td', null, h('span', { class: 'badge ' + (u.active === false ? 'badge-off' : 'badge-ok') }, u.active === false ? 'Disabled' : 'Active')),
            h('td', null, h('div', { class: 'actions' },
              h('button', {
                class: 'btn btn-secondary btn-sm',
                onclick: async () => {
                  const p = window.prompt(`New password for ${u.username} (at least 8 characters):`);
                  if (!p) return;
                  try { await api.resetPassword(u.id, p); toast('Password changed', 'ok'); } catch (e) { toast(e.message, 'error'); }
                },
              }, 'Reset password'),
              u.id === me.id ? null : h('button', {
                class: 'btn btn-secondary btn-sm',
                onclick: async () => {
                  const enable = u.active === false;
                  if (!enable && !window.confirm(`Disable ${u.username}? They will not be able to log in. Their scans are kept.`)) return;
                  try { await api.setActive(u.id, enable); toast(enable ? 'User enabled' : 'User disabled', 'ok'); load(); } catch (e) { toast(e.message, 'error'); }
                },
              }, u.active === false ? 'Enable' : 'Disable'))))))));
      } catch (e) {
        list.replaceChildren(h('div', { class: 'alert alert-error' }, 'Could not load users: ', e.message));
      }
    }
    load();
  }

  /* ------------------------------------------------------------------
     Start
     ------------------------------------------------------------------ */
  if (DEMO) { api = demoApi(DEMO === 'admin' ? 'admin' : 'worker'); route(); }
  else if (!isConfigured) viewNotConfigured();
  else if (!window.supabase) $app.replaceChildren(h('div', { class: 'boot' }, 'Could not load Supabase library. Check your internet connection and reload.'));
  else { api = realApi(); route(); }
})();
