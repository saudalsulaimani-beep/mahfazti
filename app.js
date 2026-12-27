/* محفظتي — منطق التطبيق
   البيانات الشخصية (الكميات، السيولة، المستويات) تنحفظ في جهازك فقط (localStorage).
   الأسعار تجي من data/market.json اللي يتحدث تلقائياً كل ~5 دقائق وقت التداول عبر GitHub Actions. */
(() => {
'use strict';

/* ───────── أدوات ───────── */
const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const N = (v) => (v === '' || v == null || isNaN(+v) ? null : +v);
const fmt = (n, d = 2) => (n == null || !isFinite(n) ? '—' : Number(n).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d }));
const sgnRaw = (n, d = 2) => (n == null || !isFinite(n) ? '—' : (n > 0 ? '+' : n < 0 ? '−' : '') + fmt(Math.abs(n), d));
const sgn = (n, d = 2) => `<bdi class="num">${sgnRaw(n, d)}</bdi>`;
const pct = (n, d = 1) => `<bdi class="num">${n == null || !isFinite(n) ? '—' : sgnRaw(n, d) + '%'}</bdi>`;
const num = (s) => `<bdi class="num">${s}</bdi>`;
const dir = (n) => (n == null || Math.abs(n) < 0.005 ? 'flat' : n > 0 ? 'up' : 'down');
// نص فيه أرقام بإشارة (‎-٥٠٪ أو +16%): نثبّت الإشارة قبل الرقم عشان ما تنقلب في الكلام العربي
const escN = (t) => esc(t).replace(/(^|[^\d٠-٩#&])\u200e?([+\-−][\d٠-٩][\d٠-٩.,٫٬]*[%٪]?)/g, '$1<bdi dir="ltr">$2</bdi>');
const uid = () => Math.random().toString(36).slice(2, 9);
const COLORS = ['#E2B95E', '#7FD3B4', '#8FB8E8', '#E59A8C', '#C3A6E6', '#B9D77A', '#F0D9A2'];
const KEY = 'mahfazti.v1';
// التطبيق ينفتح من Netlify، وملفات البيانات (الأسعار والتحليل) تتحدث تلقائياً على GitHub ونقراها من هناك
const ON_GH = location.hostname.endsWith('.github.io');
const DATA = ON_GH || location.hostname === 'localhost' ? 'data/' : 'https://saudalsulaimani-beep.github.io/mahfazti/data/';
// الرابط الجديد للتطبيق على Netlify (لما ينحط، النسخة القديمة على GitHub تعرض زر «انقل بياناتي»)
const NEW_HOME = '';

/* ───────── الحالة ───────── */
let S = load();            // {cash, holdings:[{id,code,name,qty,cost,stop,target,manual}], watch:[{id,code,name,buyBelow,note}]}
let M = null;              // market.json
let TICK = [];             // data/tickers.json
let NOTES = {};            // data/notes.json — ملاحظات المحلل المكتوبة
let FUND = {};             // data/fundamentals.json — بيانات مالية يومية
let view = 'today';
let mktSort = 'best';
let mktQuery = '';
let mktSector = '';
let sheetState = null;
let lastFetch = 0;
let deferredInstall = null;

function planDefaults() { return { approved: null, months: 4, buffer: 0.10, basket: [], basketAt: null, month: null, exits: {}, steps: {}, journal: [] }; }
function blank() { return { cash: 0, holdings: [], watch: [], setAt: null, plan: planDefaults(), alerts: [], reminders: [], moveAlert: 5, api: '' }; }
function load() {
  try { const s = JSON.parse(localStorage.getItem(KEY)); if (s && Array.isArray(s.holdings)) { const o = Object.assign(blank(), s); o.plan = Object.assign(planDefaults(), s.plan || {}); return o; } } catch {}
  return blank();
}
function save() { try { localStorage.setItem(KEY, JSON.stringify(S)); } catch { toast('تعذّر الحفظ على هذا الجهاز'); } }

/* ───────── بيانات السوق ───────── */
const Q = (code) => M?.quotes?.[code] || null;
const nameOf = (x) => Q(x.code)?.n || x.name || x.code || '—';
function priceOf(h) { return Q(h.code)?.p ?? h.manual ?? h.cost ?? null; }
function dayChg(q) { return q && q.p != null && q.pc ? { abs: q.p - q.pc, pct: (q.p - q.pc) / q.pc * 100 } : null; }
function perf(q, bars) { if (!q?.c || q.c.length <= bars) return null; const a = q.c[q.c.length - 1 - bars]; return (q.p - a) / a * 100; }
function rsi(c, p = 14) {
  if (!c || c.length < p + 1) return null;
  let g = 0, l = 0;
  for (let i = c.length - p; i < c.length; i++) { const d = c[i] - c[i - 1]; if (d > 0) g += d; else l -= d; }
  if (l === 0) return 100; return 100 - 100 / (1 + (g / p) / (l / p));
}
function sma(c, p) { if (!c || c.length < p) return null; return c.slice(-p).reduce((a, b) => a + b, 0) / p; }

async function fetchMarket(manual) {
  const btn = $('#refreshBtn'); btn.classList.add('spinning');
  try {
    const r = await fetch(DATA + 'market.json?t=' + Date.now(), { cache: 'no-store' });
    if (!r.ok) throw new Error(r.status);
    M = await r.json(); lastFetch = Date.now(); liveAt = null;
    if (Date.now() - sigAt > 3 * 3600e3) await fetchSignals();
    buildMarketTrend();
    if (manual) toast('الأسعار محدّثة');
  } catch {
    if (manual) toast('ما قدرت أجيب الأسعار. تأكد من النت');
  } finally { btn.classList.remove('spinning'); render(); }
}

/* الأسعار الحية: ملف صغير يتحدث كل دقيقة وقت التداول (فرع live)، نقراه عن طريق GitHub API
   الحد المجاني ~٦٠ طلب بالساعة، فنقراه كل ٧٠ ثانية، ولو انرفض نرجع لنسخة الموقع (كل ٥ دقائق) */
const GH_OWNER = location.hostname.endsWith('.github.io') ? location.hostname.split('.')[0] : 'saudalsulaimani-beep';
const GH_REPO = location.hostname.endsWith('.github.io') ? (location.pathname.split('/')[1] || 'mahfazti') : 'mahfazti';
const LIVE_URL = `https://api.github.com/repos/${GH_OWNER}/${GH_REPO}/contents/live.json?ref=live`;
let liveBlockedUntil = 0, liveAt = null;
async function fetchLive() {
  if (!M || Date.now() < liveBlockedUntil) return;
  try {
    const r = await fetch(LIVE_URL, { headers: { Accept: 'application/vnd.github.raw' }, cache: 'no-cache' });
    if (r.status === 403 || r.status === 429) { liveBlockedUntil = Date.now() + 15 * 60e3; return; }
    if (!r.ok) return;
    const L = await r.json(); if (!L?.q) return;
    if (liveAt && L.t <= liveAt) return;
    liveAt = L.t; let maxT = M.marketTime || 0;
    for (const [code, a] of Object.entries(L.q)) {
      const q = M.quotes[code]; if (!q) continue;
      const [p, pc, dh, dl, v, t] = a; if (!t || (q.t && t < q.t)) continue;
      const day = new Date((t + 3 * 3600) * 1000).toISOString().slice(0, 10);
      if (Array.isArray(q.c) && q.c.length && code !== 'TASI') {
        if (q.cl && day > q.cl) pushDay(q, day, +p.toFixed(2)); else q.c[q.c.length - 1] = +p.toFixed(2);
      }
      Object.assign(q, { p: +p.toFixed(2), pc: pc ?? q.pc, dh: dh ?? q.dh, dl: dl ?? q.dl, v: v ?? q.v, t, stale: false });
      if (t > maxT) maxT = t;
    }
    M.marketTime = maxT; checkLocal(); render();
  } catch { /* نكمل على نسخة الموقع */ }
}

/* Yahoo ما يعطي تاريخ تاسي، فنرسم اتجاه السوق من متوسط حركة كل الأسهم (وزن متساوي) ونطابقه مع آخر قيمة لتاسي */
function buildMarketTrend() {
  const t = M?.quotes?.TASI; if (!t || (t.c && t.c.length >= 20)) return;
  const series = Object.entries(M.quotes).filter(([k, q]) => k !== 'TASI' && q.c && q.c.length >= 60).map(([, q]) => q.c);
  if (series.length < 10) return;
  const n = Math.min(130, ...series.map((c) => c.length));
  const idx = [];
  for (let i = 0; i < n; i++) {
    let sum = 0; for (const c of series) { const a = c.slice(-n); sum += a[i] / a[n - 1]; }
    idx.push(sum / series.length);
  }
  const scale = t.p / idx[n - 1];
  t.c = idx.map((v) => +(v * scale).toFixed(2)); t.synthetic = true;
}

/* سجل قيمة المحفظة يومياً (على جهازك) */
const HKEY = 'mahfazti.hist';
function histLoad() { try { return JSON.parse(localStorage.getItem(HKEY)) || []; } catch { return []; } }
function histRecord(c) {
  if (!M?.marketTime || !S.holdings.length) return;
  const d = new Date((M.marketTime + 3 * 3600) * 1000).toISOString().slice(0, 10);
  const H = histLoad(); const last = H[H.length - 1];
  const rec = { d, v: +c.total.toFixed(2), s: +c.stocks.toFixed(2), k: +c.cost.toFixed(2) };
  if (last && last.d === d) H[H.length - 1] = rec; else H.push(rec);
  try { localStorage.setItem(HKEY, JSON.stringify(H.slice(-400))); } catch {}
}
function histCard() {
  const H = histLoad();
  if (H.length < 2) return `<div class="note">📈 من اليوم يبدأ التطبيق يسجل قيمة محفظتك كل يوم تداول، وبعد كم يوم يطلع لك رسم أدائك هنا.</div>`;
  const vals = H.map((h) => h.v); const first = vals[0], last = vals[vals.length - 1];
  const ch = (last - first) / first * 100;
  return `<section class="card"><div class="sec-h"><h2>أداء محفظتك</h2><span class="meta">من ${num(H[0].d)}</span></div>
    ${spark(vals, 600, 60, last >= first ? 'var(--gain)' : 'var(--loss)').replace('<svg', '<svg class="spark-lg"')}
    <div class="whyline">من ${num(fmt(first))} إلى ${num(fmt(last))} ريال (${pct(ch)}). يشمل السيولة، فأي إيداع أو سحب يبان في الرسم.</div></section>`;
}

/* ───────── وقت السوق (الرياض) ───────── */
function riyadhNow() { const d = new Date(Date.now() + 3 * 3600e3); return { day: d.getUTCDay(), min: d.getUTCHours() * 60 + d.getUTCMinutes() }; }
function marketOpen() { const { day, min } = riyadhNow(); return day <= 4 && min >= 600 && min < 910; }
function ago(sec) {
  if (!sec) return '—';
  const m = Math.round((Date.now() / 1000 - sec) / 60);
  if (m < 1) return 'الحين'; if (m < 60) return `قبل ${num(m)} دقيقة`;
  const h = Math.round(m / 60); if (h < 24) return `قبل ${num(h)} ساعة`;
  return `قبل ${num(Math.round(h / 24))} يوم`;
}
function renderStatus() {
  const el = $('#mktStatus'); const open = marketOpen();
  el.className = 'mkt' + (open ? ' open' : '');
  const t = M?.marketTime;
  el.innerHTML = `<span class="led"></span><span>${open ? 'السوق مفتوح' : 'السوق مغلق'} · آخر سعر ${ago(t)}</span>`;
}

/* ───────── رسومات ───────── */
function spark(c, w = 72, h = 28, color) {
  if (!c || c.length < 2) return `<svg viewBox="0 0 ${w} ${h}"></svg>`;
  const pts = c.slice(-60), lo = Math.min(...pts), hi = Math.max(...pts), rg = hi - lo || 1;
  const xy = pts.map((v, i) => [(i / (pts.length - 1)) * w, h - 3 - ((v - lo) / rg) * (h - 6)]);
  const col = color || (pts[pts.length - 1] >= pts[0] ? 'var(--gain)' : 'var(--loss)');
  const d = xy.map((p, i) => (i ? 'L' : 'M') + p[0].toFixed(1) + ' ' + p[1].toFixed(1)).join('');
  const last = xy[xy.length - 1];
  return `<svg viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" aria-hidden="true"><path d="${d}" fill="none" stroke="${col}" stroke-width="1.6" stroke-linejoin="round" vector-effect="non-scaling-stroke"/><circle cx="${last[0]}" cy="${last[1]}" r="2" fill="${col}"/></svg>`;
}

/* ───────── التواريخ ───────── */
const AR_D = '٠١٢٣٤٥٦٧٨٩';
const arNum = (s) => String(s).replace(/\d/g, (d) => AR_D[d]);
const gapCh = (n) => Math.min(35, Math.max(1, n)).toString(36);
function addDays(day, n) { const d = new Date(day + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
function daysBetween(a, b) { return Math.round((new Date(b + 'T12:00:00Z') - new Date(a + 'T12:00:00Z')) / 864e5); }
const riyDay = (sec) => new Date((sec + 3 * 3600) * 1000).toISOString().slice(0, 10);
// تاريخ كل نقطة في سلسلة الإغلاقات: من ملف الأسعار (فروق الأيام)، ولو ما توفر نحسبها تقريباً من أيام التداول
function datesOf(q) {
  const c = q?.c || []; if (!c.length) return [];
  const key = c.length + '|' + q.cl + '|' + (q.g || '').length + '|' + q.c0;
  if (q._dk === key) return q._d;
  let D = null;
  if (q.g && q.c0 && q.g.length === c.length - 1) {
    D = [q.c0]; for (const ch of q.g) D.push(addDays(D[D.length - 1], parseInt(ch, 36)));
    if (q.cl && D[D.length - 1] !== q.cl) D = null;
  }
  if (!D) {
    D = []; let d = q.cl || riyDay(Date.now() / 1000);
    while (D.length < c.length) { const w = new Date(d + 'T12:00:00Z').getUTCDay(); if (w !== 5 && w !== 6) D.unshift(d); d = addDays(d, -1); }
  }
  q._d = D; q._dk = key; return D;
}
// يوم جديد ينضاف للسلسلة (من الأسعار الحية)
function pushDay(q, day, p) {
  if (q.g != null && q.cl) q.g += gapCh(daysBetween(q.cl, day));
  q.c = q.c.concat(p); q.cl = day;
  if (q.c.length > 250) { q.c = q.c.slice(-250); if (q.g) { q.c0 = addDays(q.c0, parseInt(q.g[0], 36)); q.g = q.g.slice(1); } }
}
function dayLabel(day) {
  const d = new Date(day + 'T12:00:00Z'), y = d.getUTCFullYear(), now = new Date().getUTCFullYear();
  return `${AR_DAYS[d.getUTCDay()]} ${arNum(d.getUTCDate())} ${AR_MONTHS[d.getUTCMonth()]}${y !== now ? ' ' + arNum(y) : ''}`;
}
function clock(sec) {
  const d = new Date((sec + 3 * 3600) * 1000), h = d.getUTCHours(), m = d.getUTCMinutes();
  return `${arNum((h % 12) || 12)}:${arNum(String(m).padStart(2, '0'))} ${h < 12 ? 'ص' : 'م'}`;
}

/* ───────── الرسم التفاعلي: اسحب إصبعك وتشوف السعر في كل نقطة ───────── */
const CH = {}; let chN = 0;
function drawChart({ vals, labels, ma = null, levels = [], startText = '', endText = '', cmp = 'prev', base = null }) {
  const c = vals; if (!c || c.length < 2) return '<div class="explain">ما فيه بيانات كافية للرسم.</div>';
  const W = 600, H = 220, padT = 16, padB = 24, padR = 8;
  const padL = Math.max(46, fmt(Math.max(...c)).length * 7 + 12);
  const all = [...c, ...(ma || []).filter((x) => x != null), ...levels.map((l) => l.v), ...(base != null ? [base] : [])];
  let lo = Math.min(...all), hi = Math.max(...all); const pad = (hi - lo) * 0.08 || 1; lo -= pad; hi += pad;
  // مثل تطبيقات الوسطاء: الأقدم يسار والأحدث يمين
  const X = (i) => padL + (i / (c.length - 1)) * (W - padL - padR);
  const Y = (v) => padT + (1 - (v - lo) / (hi - lo)) * (H - padT - padB);
  const ref = base ?? c[0];
  const up = c[c.length - 1] >= ref; const col = up ? 'var(--gain)' : 'var(--loss)';
  const line = c.map((v, i) => (i ? 'L' : 'M') + X(i).toFixed(1) + ' ' + Y(v).toFixed(1)).join('');
  const area = line + `L${X(c.length - 1).toFixed(1)} ${H - padB}L${X(0).toFixed(1)} ${H - padB}Z`;
  let maPath = '', started = false;
  (ma || []).forEach((v, i) => { if (v == null) return; maPath += (started ? 'L' : 'M') + X(i).toFixed(1) + ' ' + Y(v).toFixed(1); started = true; });
  const lv = [...levels, ...(base != null ? [{ v: base, col: 'var(--faint)' }] : [])];
  const ticks = [lo + (hi - lo) * 0.15, (lo + hi) / 2, hi - (hi - lo) * 0.15].filter((t) => lv.every((l) => Math.abs(Y(t) - Y(l.v)) > 14));
  const id = 'ch' + (++chN); const gid = 'g' + id;
  CH[id] = { vals: c, labels, X, Y, W, padL, padR, cmp, base };
  const old = Object.keys(CH); if (old.length > 40) old.slice(0, old.length - 40).forEach((k) => delete CH[k]);
  const lvSvg = lv.map((l) => `<line x1="${padL}" x2="${W - padR}" y1="${Y(l.v)}" y2="${Y(l.v)}" stroke="${l.col}" stroke-dasharray="4 4" stroke-width="1.2"/><text x="${padL - 4}" y="${Y(l.v) + 4}" text-anchor="end" style="fill:${l.col}">${fmt(l.v)}</text>`).join('');
  const lx = X(c.length - 1), ly = Y(c[c.length - 1]);
  return `<div class="ch-tip" id="tip-${id}">${tipHtml(id, c.length - 1, true)}</div>
  <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="رسم السعر" direction="ltr" data-ch="${id}">
    <defs><linearGradient id="${gid}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${col}" stop-opacity=".22"/><stop offset="1" stop-color="${col}" stop-opacity="0"/></linearGradient></defs>
    ${ticks.map((t) => `<line x1="${padL}" x2="${W - padR}" y1="${Y(t)}" y2="${Y(t)}" stroke="var(--line)" stroke-width="1"/><text x="${padL - 6}" y="${Y(t) + 4}" text-anchor="end">${fmt(t)}</text>`).join('')}
    <path d="${area}" fill="url(#${gid})"/>
    ${maPath ? `<path d="${maPath}" fill="none" stroke="var(--gold)" stroke-width="1.4" stroke-dasharray="5 4"/>` : ''}
    <path d="${line}" fill="none" stroke="${col}" stroke-width="2" stroke-linejoin="round"/>
    ${lvSvg}
    <circle cx="${lx}" cy="${ly}" r="4" fill="${col}" stroke="var(--surface)" stroke-width="2"/>
    <g class="xh" visibility="hidden"><line x1="0" x2="0" y1="${padT}" y2="${H - padB}" stroke="var(--fg)" stroke-width="1" stroke-dasharray="3 3" opacity=".6"/><circle r="5.5" fill="var(--surface)" stroke="var(--fg)" stroke-width="2.2"/></g>
    <text x="${padL}" y="${H - 6}" text-anchor="end" direction="rtl">${startText}</text>
    <text x="${W - padR}" y="${H - 6}" text-anchor="start" direction="rtl">${endText}</text>
    <rect x="0" y="0" width="${W}" height="${H}" fill="transparent"/>
  </svg>`;
}
function tipHtml(id, i, idle) {
  const C = CH[id]; if (!C) return ''; const v = C.vals[i];
  const ref = C.cmp === 'base' ? C.base : i > 0 ? C.vals[i - 1] : null;
  const what = C.cmp === 'base' ? 'عن إغلاق أمس' : C.cmp === 'hour' ? 'عن الساعة اللي قبلها' : 'عن اليوم اللي قبله';
  const ch = ref ? (v - ref) / ref * 100 : null;
  return `<div class="t-top"><b>${num(fmt(v))}</b>${ch != null ? `<span class="chg ${dir(ch)}">${pct(ch, 2)}</span><small>${what}</small>` : ''}</div>
    <div class="t-l">${idle ? 'آخر سعر: ' : ''}<bdi>${esc(C.labels?.[i] || '')}</bdi></div>
    ${idle ? '<div class="t-h">👆 حط إصبعك على الرسم واسحب، يطلع لك سعر كل نقطة</div>' : ''}`;
}
function chMove(svg, clientX) {
  const id = svg.dataset.ch, C = CH[id]; if (!C) return;
  const r = svg.getBoundingClientRect(); const vx = (clientX - r.left) / r.width * C.W;
  const n = C.vals.length; let i = Math.round((vx - C.padL) / (C.W - C.padL - C.padR) * (n - 1));
  i = Math.max(0, Math.min(n - 1, i)); if (svg._i === i) return; svg._i = i;
  const g = svg.querySelector('.xh'), x = C.X(i), y = C.Y(C.vals[i]);
  g.setAttribute('visibility', 'visible');
  const ln = g.querySelector('line'); ln.setAttribute('x1', x); ln.setAttribute('x2', x);
  const dt = g.querySelector('circle'); dt.setAttribute('cx', x); dt.setAttribute('cy', y);
  const tip = document.getElementById('tip-' + id); if (tip) tip.innerHTML = tipHtml(id, i, false);
}
document.addEventListener('pointerdown', (e) => { const s = e.target.closest?.('svg[data-ch]'); if (s) chMove(s, e.clientX); });
document.addEventListener('pointermove', (e) => { const s = e.target.closest?.('svg[data-ch]'); if (s && (e.pointerType === 'mouse' || e.buttons)) chMove(s, e.clientX); });

function bigChart(q, bars, levels = []) {
  const all = q.c || []; const c = all.slice(-bars);
  const D = datesOf(q).slice(-bars);
  const ma = all.map((_, i) => (i >= 49 ? all.slice(i - 49, i + 1).reduce((a, b) => a + b, 0) / 50 : null)).slice(-bars);
  return drawChart({ vals: c, labels: D.map(dayLabel), ma, levels, startText: D[0] ? dayLabel(D[0]) : `قبل ${c.length} جلسة`, endText: 'اليوم', cmp: 'prev' });
}

/* رسم اليوم (كل ٥ دقائق) وآخر ٥ أيام (كل ساعة) — يجي من المحرك (Netlify) */
const INTRA = {};
let intraP = null, intraAt = 0;
function intraFile() {
  if (!intraP || Date.now() - intraAt > (marketOpen() ? 90e3 : 1800e3)) {
    intraAt = Date.now();
    intraP = fetch(DATA + 'intra.json?t=' + Date.now(), { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)).catch(() => null)
      .then((j) => { if (!j) intraP = null; return j; });
  }
  return intraP;
}
async function loadIntra(code, r) {
  const k = code + '|' + r; if (INTRA[k]?.loading) return;
  INTRA[k] = { ...(INTRA[k] || {}), loading: true };
  const pre = await intraFile(), I = pre?.q?.[code]?.[r === '1d' ? 'd' : 'w'];
  if (I?.m?.length > 1) {
    const q = Q(code), t = I.m.map((m) => I.b + m * 60);
    INTRA[k] = { t, c: I.c, p: q?.p ?? null, pc: q?.pc ?? null, at: Date.now() };
  } else try {
    if (!apiBase()) throw 0;
    const res = await fetch(`${apiBase()}/api/chart?code=${encodeURIComponent(code)}&r=${r}`, { cache: 'no-store' });
    if (!res.ok) throw 0; const d = await res.json(); if (!d.t) throw 0;
    INTRA[k] = { ...d, at: Date.now() };
  } catch { INTRA[k] = { err: true, at: Date.now() }; }
  if (sheetState?.code === code && (sheetState.rng === r)) refreshSheet();
}
const RNG = [['1d', 'اليوم'], ['5d', '٥ أيام'], [22, 'شهر'], [65, '٣ أشهر'], [130, '٦ أشهر'], [250, 'سنة']];
function chartBlock(code, st, levels = []) {
  const q = Q(code); const r = st.rng ?? st.bars ?? 130;
  let body = '', extra = '';
  if (r === '1d' || r === '5d') {
    const I = INTRA[code + '|' + r];
    {
      if (!I || (!I.loading && (I.err ? Date.now() - I.at > 60e3 : marketOpen() && Date.now() - I.at > 60e3))) loadIntra(code, r);
      if (!I?.t?.length) body = I?.err ? '<div class="explain">ما قدرت أجيب أسعار اليوم الحين. جرّب بعد شوي.</div>' : '<div class="loading"><span class="spin"></span> أجيب أسعار اليوم…</div>';
      else {
        const one = r === '1d';
        // خطوط بعيدة (مثل متوسط شرايك) تضغط رسم اليوم، فنخلي القريبة بس
        const lo = Math.min(...I.c), hi = Math.max(...I.c);
        levels = levels.filter((l) => l.v >= lo * 0.97 && l.v <= hi * 1.03);
        body = drawChart({ vals: I.c, labels: I.t.map((s) => (one ? clock(s) : `${AR_DAYS[new Date((s + 3 * 3600) * 1000).getUTCDay()]} ${clock(s)}`)),
          levels, base: one ? I.pc : null, cmp: one ? 'base' : 'hour',
          startText: one ? dayLabel(riyDay(I.t[0])) : 'قبل ٥ جلسات', endText: 'آخر سعر' });
        if (one) extra = hourTable(I);
      }
    }
  } else body = q?.c ? bigChart(q, r, levels) : '<div class="explain">ما فيه بيانات كافية للرسم.</div>';
  return `<div class="chart">${body}
    <div class="ranges">${RNG.map(([n, l]) => `<button class="chip" data-act="rng" data-n="${n}" aria-pressed="${String(r) === String(n)}">${l}</button>`).join('')}</div></div>${extra}`;
}
// سعره عند كل ساعة في جلسة اليوم
function hourTable(I) {
  const t = I.t, c = I.c; if (!t?.length) return '';
  const mins = (s) => { const d = new Date((s + 3 * 3600) * 1000); return d.getUTCHours() * 60 + d.getUTCMinutes(); };
  const day = riyDay(t[t.length - 1]), lastMin = mins(t[t.length - 1]) + 5;
  const rows = [[`الافتتاح ${clock(t[0])}`, c[0]]];
  for (let h = 11; h <= 15; h++) {
    if (lastMin < h * 60) break;
    let idx = -1; for (let i = 0; i < t.length; i++) if (mins(t[i]) + 5 <= h * 60) idx = i;
    if (idx >= 0) rows.push([`الساعة ${arNum((h % 12) || 12)}:٠٠ ${h < 12 ? 'ص' : 'م'}`, c[idx]]);
  }
  const live = marketOpen() && day === riyDay(Date.now() / 1000);
  rows.push([live ? `آخر سعر (${clock(t[t.length - 1])})` : 'الإغلاق', I.p ?? c[c.length - 1]]);
  const pc = I.pc;
  return `<section class="card hours"><div class="sec-h"><h2>⏱️ سعره كل ساعة</h2><span class="meta">${dayLabel(day)}</span></div>
    <table class="htab"><thead><tr><th>الوقت</th><th>السعر</th><th>عن إغلاق أمس${pc ? ` (${num(fmt(pc))})` : ''}</th></tr></thead><tbody>
    ${rows.map(([k, v], i) => { const prev = i ? rows[i - 1][1] : null; const ch = pc ? (v - pc) / pc * 100 : null;
      return `<tr><td>${k}</td><td>${num(fmt(v))}${prev != null && Math.abs(v - prev) >= 0.005 ? ` <small class="${dir(v - prev)}-t">${v > prev ? '▲' : '▼'}</small>` : ''}</td><td class="${dir(ch)}-t">${pct(ch, 2)}</td></tr>`; }).join('')}
    </tbody></table>
    <div class="whyline">▲▼ يعني طلع أو نزل عن الساعة اللي قبلها.</div></section>`;
}

/* ───────── المحرك (Netlify): التنبيهات والأسعار الحية ───────── */
const DEFAULT_API = location.hostname.endsWith('.netlify.app') ? location.origin : '';
function apiBase() { return (S.api || DEFAULT_API || '').trim().replace(/\/+$/, ''); }
function devId() {
  let id = null; try { id = localStorage.getItem('mahfazti.dev'); } catch {}
  if (!id) { const a = new Uint8Array(18); crypto.getRandomValues(a); id = btoa(String.fromCharCode(...a)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); try { localStorage.setItem('mahfazti.dev', id); } catch {} }
  return id;
}
const pushOn = () => { try { return localStorage.getItem('mahfazti.push') === '1'; } catch { return false; } };
const ACTS = { buy: ['🟢', 'أبي أشتري'], sell: ['🔴', 'أبي أبيع'], note: ['🔔', 'بس نبّهني'] };
let apiOk = null;
async function pingApi() {
  if (!apiBase()) { apiOk = null; return; }
  try { const r = await fetch(apiBase() + '/api/ping', { cache: 'no-store' }); apiOk = r.ok; } catch { apiOk = false; }
}
async function currentSub() {
  try { if (!pushOn() || !('serviceWorker' in navigator)) return undefined; const reg = await navigator.serviceWorker.ready; const s = await reg.pushManager.getSubscription(); return s ? s.toJSON() : undefined; } catch { return undefined; }
}
let syncT = null;
function syncSoon() { clearTimeout(syncT); syncT = setTimeout(() => syncAlerts(), 600); }
async function syncAlerts(opt = {}) {
  if (!apiBase()) return null;
  const names = {}; for (const a of S.alerts || []) names[a.code] = Q(a.code)?.n || a.code;
  const body = { id: devId(), alerts: S.alerts || [], rem: (S.reminders || []).filter((r) => !r.firedAt), move: S.moveAlert ?? 5, names,
    hold: S.holdings.map((h) => ({ code: h.code, n: Q(h.code)?.n || h.name || h.code })),
    sub: opt.sub !== undefined ? opt.sub : await currentSub(), test: !!opt.test };
  try {
    const r = await fetch(apiBase() + '/api/sync', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (!r.ok) throw 0; const d = await r.json(); apiOk = true; mergeFired(d.alerts, d.rem); return d;
  } catch { apiOk = false; return null; }
}
async function pullAlerts() {
  if (!apiBase() || !((S.alerts || []).length || (S.reminders || []).length)) return;
  try { const d = await (await fetch(`${apiBase()}/api/sync?id=${devId()}`, { cache: 'no-store' })).json(); mergeFired(d.alerts, d.rem); } catch {}
}
function mergeFired(list, rem) {
  let ch = false;
  for (const r of rem || []) { const x = (S.reminders || []).find((y) => y.id === r.id); if (x && r.sentAt && !x.firedAt) { x.firedAt = r.sentAt; ch = true; } }
  for (const s of list || []) {
    const a = (S.alerts || []).find((x) => x.id === s.id);
    if (a && s.firedAt && !a.firedAt && a.rev === s.rev) { a.firedAt = s.firedAt; a.firedP = s.firedP; ch = true; }
  }
  if (ch) { save(); render(); }
}
// والتطبيق مفتوح: نفحص التنبيهات بأنفسنا كمان (حتى بدون المحرك)
function checkLocal() {
  let ch = false;
  for (const r of S.reminders || []) if (!r.firedAt && Date.parse(r.at) <= Date.now()) { r.firedAt = new Date().toISOString(); ch = true; toast('⏰ ' + r.text); }
  for (const a of S.alerts || []) {
    if (!a.on || a.firedAt) continue; const q = Q(a.code); if (!q?.p || q.stale) continue;
    if (q.t && riyDay(q.t) !== riyDay(Date.now() / 1000)) continue;
    if (a.op === '>=' ? q.p >= a.price : q.p <= a.price) { a.firedAt = new Date().toISOString(); a.firedP = q.p; ch = true; toast(`${ACTS[a.act][0]} ${Q(a.code)?.n || a.code} وصل ${fmt(q.p)}`); }
  }
  if (ch) { save(); syncSoon(); }
}
function b64u(s) { const p = '='.repeat((4 - (s.length % 4)) % 4); const b = atob((s + p).replace(/-/g, '+').replace(/_/g, '/')); return Uint8Array.from(b, (c) => c.charCodeAt(0)); }
async function enablePush() {
  if (!apiBase()) { toast('اربط المحرك أول (الخطوة ١)'); return; }
  const standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
    toast(/iphone|ipad/i.test(navigator.userAgent) && !standalone ? 'افتح التطبيق من أيقونته في الشاشة الرئيسية وجرب' : 'هذا المتصفح ما يدعم الإشعارات'); return;
  }
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') { toast('ما انسمح بالإشعارات. فعّلها من الإعدادات ← الإشعارات ← محفظتي 1'); return; }
  try {
    const { key } = await (await fetch(apiBase() + '/api/sync?vapid=1')).json();
    const reg = await navigator.serviceWorker.ready;
    let sub = await reg.pushManager.getSubscription();
    const opts = { userVisibleOnly: true, applicationServerKey: b64u(key) };
    if (sub) { try { await sub.unsubscribe(); } catch {} }
    sub = await reg.pushManager.subscribe(opts);
    try { localStorage.setItem('mahfazti.push', '1'); } catch {}
    const d = await syncAlerts({ sub: sub.toJSON(), test: true });
    toast(d?.test === 'ok' ? 'تم! بيجيك إشعار تجربة الحين' : 'فعّلتها، بس ما قدرت أرسل التجربة');
  } catch (e) { toast('ما قدرت أفعّل الإشعارات: ' + (e?.message || '').slice(0, 40)); }
  if (sheetState) renderSheet();
}
async function disablePush() {
  try { const reg = await navigator.serviceWorker.ready; const s = await reg.pushManager.getSubscription(); if (s) await s.unsubscribe(); } catch {}
  try { localStorage.removeItem('mahfazti.push'); } catch {}
  await syncAlerts({ sub: null }); toast('وقفت الإشعارات'); if (sheetState) renderSheet();
}
// أسعار حية أسرع من المحرك لأسهمك ومراقبتك (كل ٣٠ ثانية وقت السوق)
async function fetchApiQuotes() {
  if (!apiBase() || !M) return false;
  const codes = new Set(['TASI', ...S.holdings.map((h) => h.code), ...S.watch.map((w) => w.code), ...(S.plan?.basket || []), ...(S.alerts || []).filter((a) => a.on && !a.firedAt).map((a) => a.code)]);
  if (sheetState?.code) codes.add(sheetState.code);
  try {
    const r = await fetch(`${apiBase()}/api/quotes?codes=${[...codes].filter((c) => M.quotes[c]).join(',')}`, { cache: 'no-store' });
    if (!r.ok) return false; const L = await r.json(); let maxT = M.marketTime || 0, n = 0;
    for (const [code, x] of Object.entries(L.q || {})) {
      const q = M.quotes[code]; if (!q || !x?.p || !x.t || (q.t && x.t < q.t)) continue;
      const day = riyDay(x.t);
      if (Array.isArray(q.c) && q.c.length && code !== 'TASI') { if (q.cl && day > q.cl) pushDay(q, day, +x.p.toFixed(2)); else q.c[q.c.length - 1] = +x.p.toFixed(2); }
      Object.assign(q, { p: +x.p.toFixed(2), pc: x.pc ?? q.pc, dh: x.dh ?? q.dh, dl: x.dl ?? q.dl, v: x.v ?? q.v, t: x.t, stale: false });
      if (x.t > maxT) maxT = x.t; n++;
    }
    M.marketTime = maxT; if (n) { checkLocal(); render(); }
    return n > 0;
  } catch { return false; }
}

/* شاشة تنبيهات سهم واحد */
function alertSuggest(code) {
  const q = Q(code), h = S.holdings.find((x) => x.code === code), w = S.watch.find((x) => x.code === code), E = S.plan?.exits?.[code], L = levels(q);
  const out = [];
  if (h) out.push(['متوسط شرايك', h.cost, 'note']);
  if (h?.stop) out.push(['وقف خسارتك', h.stop, 'sell']);
  if (h?.target) out.push(['هدفك', h.target, 'sell']);
  if (E) { out.push(['سعر البيع في الخطة', E.sellAt, 'sell']); out.push(['حد الحماية', E.floor, 'sell']); }
  if (w?.buyBelow) out.push(['سعر الشراء اللي حددته', w.buyBelow, 'buy']);
  if (!h && L?.entry) out.push(['سعر شراء مقترح', L.entry, 'buy']);
  if (q?.p) { out.push(['لو طلع ٥٪', rnd(q.p * 1.05, true), h ? 'sell' : 'note']); out.push(['لو نزل ٥٪', rnd(q.p * 0.95), h ? 'note' : 'buy']); }
  const seen = new Set(); return out.filter(([, v]) => v > 0 && !seen.has(v.toFixed(2)) && seen.add(v.toFixed(2)));
}
function alertLine(a, withName) {
  const p = Q(a.code)?.p; const dist = p ? (a.price - p) / p * 100 : null;
  return `<div class="al-row ${a.firedAt ? 'fired' : ''}">
    <div class="al-main"><b>${ACTS[a.act][0]} ${withName ? esc(Q(a.code)?.n || a.code) + ' · ' : ''}${a.op === '>=' ? 'لو طلع لـ' : 'لو نزل لـ'} ${num(fmt(a.price))}</b>
      <div class="s-sub">${a.firedAt ? `✅ وصل ${num(fmt(a.firedP))} · ${dayLabel(a.firedAt.slice(0, 10))}` : !a.on ? '⏸ موقف' : dist != null ? `⏳ ينتظر · باقي ${num(Math.abs(dist).toFixed(1) + '%')} ${dist > 0 ? 'صعود' : 'نزول'}` : '⏳ ينتظر'}${a.note ? ' · ' + esc(a.note) : ''} · ${ACTS[a.act][1]}</div></div>
    <div class="al-btns">${a.firedAt ? `<button class="btn" data-act="al-rearm" data-id="${a.id}">شغّله ثاني</button>` : ''}<button class="btn ghost" data-act="al-del" data-id="${a.id}" aria-label="حذف">🗑</button></div>
  </div>`;
}
function pushBox() {
  if (!apiBase()) return `<div class="s-warn">⚠️ التنبيهات تشتغل الحين بس والتطبيق مفتوح. عشان توصلك وهو مقفول، اربط المحرك من <button class="linkbtn" data-act="alerts">التنبيهات والمحرك ←</button></div>`;
  if (!pushOn()) return `<div class="s-warn">🔕 الإشعارات مو مفعّلة على هذا الجوال.<button class="btn pri block" data-act="push-on" style="margin-top:8px">فعّل الإشعارات</button></div>`;
  return '';
}
function shAlert(st) {
  const code = st.code, q = Q(code), mine = (S.alerts || []).filter((a) => a.code === code);
  const pr = N(st.price), op = pr != null && q?.p ? (pr >= q.p ? '>=' : '<=') : null;
  return `<div class="sh-h"><div><h2>🔔 نبّهني على ${esc(q?.n || code)}</h2><div class="code">${code}</div></div>
      <div style="text-align:left"><div class="p">${fmt(q?.p)}</div><div class="s-sub">السعر الحين</div></div></div>
    ${pushBox()}
    <form class="form" id="alertForm" autocomplete="off">
      <label class="field">نبّهني لما يوصل السعر لـ<input id="al-price" class="n" inputmode="decimal" placeholder="مثلاً ${q?.p ? fmt(rnd(q.p * 1.05, true)) : ''}" value="${st.price ?? ''}"></label>
      <div class="whyline" id="al-hint">${op ? `${op === '>=' ? '⬆️ يعني لو طلع لـ' : '⬇️ يعني لو نزل لـ'} ${num(fmt(pr))} أو ${op === '>=' ? 'فوق' : 'تحت'} (${pct((pr - q.p) / q.p * 100)} عن الحين)` : 'اكتب السعر، وأنا أعرف لحالي إذا تقصد طلوع أو نزول.'}</div>
      <div class="chips wrap">${alertSuggest(code).map(([l, v, act]) => `<button type="button" class="chip" data-act="al-fill" data-v="${v}" data-a="${act}">${l} <bdi class="num">${fmt(v)}</bdi></button>`).join('')}</div>
      <div class="field">ليش تبي التنبيه؟<div class="seg">${Object.entries(ACTS).map(([k, [ic, l]]) => `<button type="button" class="chip" data-act="al-act" data-a="${k}" aria-pressed="${(st.act || 'note') === k}">${ic} ${l}</button>`).join('')}</div></div>
      <label class="field">ملاحظة لنفسك <small>اختياري</small><input id="al-note" maxlength="100" value="${esc(st.note || '')}" placeholder="مثلاً: أبيع نصها"></label>
      <button class="btn pri block" type="submit">حفظ التنبيه</button>
    </form>
    ${mine.length ? `<div class="sec-h"><h2>تنبيهاتك على هذا السهم</h2></div>${mine.map((a) => alertLine(a, false)).join('')}` : ''}
    <button class="btn ghost block" data-act="close">إغلاق</button>`;
}
/* شاشة كل التنبيهات + ربط المحرك + الودجيت */
function shAlerts(st) {
  const A = S.alerts || [], wait = A.filter((a) => !a.firedAt), done = A.filter((a) => a.firedAt);
  const ios = /iphone|ipad/i.test(navigator.userAgent);
  return `<div class="sh-h"><h2>🔔 التنبيهات والمحرك</h2><button class="btn ghost" data-act="close">إغلاق</button></div>
    <section class="s-card"><b>١. المحرك ${apiBase() ? (apiOk === false ? '<span class="vchip loss">ما يرد</span>' : '<span class="vchip gain">مربوط ✓</span>') : '<span class="vchip warn">مو مربوط</span>'}</b>
      <div class="s-sub">هو اللي يراقب الأسعار كل دقيقة وأنت جوالك مقفول، ويرسل لك الإشعار. ويعطيك رسم اليوم وسعر كل ساعة.</div>
      ${DEFAULT_API && !S.api ? '<div class="s-sub">✓ مربوط تلقائياً لأن التطبيق نفسه على Netlify.</div>' : ''}
      <form class="form" id="apiForm" autocomplete="off" ${DEFAULT_API && !S.api ? 'hidden' : ''}><label class="field">رابط المحرك<input id="f-api" dir="ltr" autocapitalize="off" autocorrect="off" spellcheck="false" placeholder="https://xxxx.netlify.app" value="${esc(S.api || '')}"></label>
      <button class="btn block" type="submit">${apiBase() ? 'حفظ وفحص' : 'ربط'}</button></form></section>
    <section class="s-card"><b>٢. الإشعارات على جوالك ${pushOn() ? '<span class="vchip gain">مفعّلة ✓</span>' : '<span class="vchip warn">مقفلة</span>'}</b>
      ${pushOn() ? `<div class="two"><button class="btn" data-act="push-test">أرسل تجربة</button><button class="btn ghost" data-act="push-off">أوقفها</button></div>`
        : `<div class="s-sub">${ios ? 'لازم تكون فاتح التطبيق من أيقونته في الشاشة الرئيسية (مو من Safari).' : ''}</div><button class="btn pri block" data-act="push-on" ${apiBase() ? '' : 'disabled'}>فعّل الإشعارات</button>`}
      <label class="field" style="margin-top:10px">نبّهني لو سهم من أسهمي تحرك باليوم أكثر من
        <select id="f-move">${[[0, 'لا تنبهني'], [3, '٣٪'], [5, '٥٪'], [7, '٧٪'], [10, '١٠٪']].map(([v, l]) => `<option value="${v}" ${(S.moveAlert ?? 5) === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label></section>
    <section class="s-card"><b>٣. تنبيهات الأسعار (${num(A.length)})</b>
      <div class="s-sub">تضيف تنبيه من صفحة أي سهم: اضغط السهم ← «🔔 نبّهني».</div>
      ${wait.length ? wait.map((a) => alertLine(a, true)).join('') : '<div class="s-sub">ما عندك تنبيهات تنتظر.</div>'}
      ${done.length ? `<div class="sec-h"><h2>وصلت ✅</h2></div>${done.map((a) => alertLine(a, true)).join('')}` : ''}
      <div class="two"><button class="btn" data-act="al-pick">+ تنبيه لسهم</button></div></section>
    <section class="s-card"><b>⏰ التذكيرات (${num((S.reminders || []).filter((r) => !r.firedAt).length)})</b>
      <div class="s-sub">قل للمساعد مثلاً «ذكّرني بكرة الساعة ١٠ أشيك على خطواتي» ويحطه لك.</div>
      ${(S.reminders || []).filter((r) => !r.firedAt).map((r) => `<div class="al-row"><div class="al-main"><b>${esc(r.text)}</b><div class="s-sub">${remWhen(r.at)}</div></div><div class="al-btns"><button class="btn ghost" data-act="rem-del" data-id="${r.id}" aria-label="حذف">🗑</button></div></div>`).join('') || '<div class="s-sub">ما عندك تذكيرات.</div>'}
      <button class="btn block" data-act="ai-q" data-q="ذكّرني بكرة الساعة ١٠ الصبح أشيك على خطواتي">🤖 حط تذكير مع المساعد</button></section>
    <section class="s-card"><b>📱 ودجيت للشاشة الرئيسية</b>
      <div class="s-sub">يوريك قيمة محفظتك وحركة أسهمك اليوم بدون ما تفتح التطبيق.</div>
      <button class="btn block" data-act="widget">طريقة إضافته</button></section>`;
}
function shPickAlert(st) {
  const res = TICK.filter((t) => !st.q || t.name.includes(st.q) || t.code.startsWith(st.q)).slice(0, 40);
  const mine = [...new Set([...S.holdings.map((h) => h.code), ...S.watch.map((w) => w.code)])];
  return `<div class="sh-h"><h2>تنبيه لأي سهم؟</h2><button class="btn ghost" data-act="close">إغلاق</button></div>
    ${!st.q && mine.length ? `<div class="s-sub">أسهمك ومراقبتك:</div><div class="picker">${mine.map((c) => `<button type="button" data-act="alert" data-code="${c}"><span>${esc(Q(c)?.n || c)}</span><span class="code">${c}</span></button>`).join('')}</div>` : ''}
    <label class="field">أو دوّر<input id="pickQ" type="search" placeholder="اسم الشركة أو الرمز" value="${esc(st.q || '')}"></label>
    <div class="picker">${res.map((t) => `<button type="button" data-act="alert" data-code="${t.code}"><span>${esc(t.name)}</span><span class="code">${t.code}</span></button>`).join('')}</div>`;
}
function firedCard() {
  const F = (S.alerts || []).filter((a) => a.firedAt && !a.seen);
  const RF = (S.reminders || []).filter((r) => r.firedAt && !r.seen);
  const rem = RF.length ? `<section class="s-card al-fired"><b>⏰ تذكيراتك</b>${RF.map((r) => `<div class="al-row fired"><div class="al-main" ${r.code ? `data-act="shold" data-code="${r.code}" role="button"` : ''}><b>${esc(r.text)}</b><div class="s-sub">${remWhen(r.at)}</div></div><div class="al-btns"><button class="btn" data-act="rem-seen" data-id="${r.id}">تمام</button></div></div>`).join('')}</section>` : '';
  if (!F.length) return rem;
  return `<section class="s-card al-fired"><b>🔔 تنبيهاتك اللي وصلت</b>
    ${F.map((a) => `<div class="al-row fired"><div class="al-main" data-act="shold" data-code="${a.code}" role="button"><b>${ACTS[a.act][0]} ${esc(Q(a.code)?.n || a.code)} وصل ${num(fmt(a.firedP))}</b>
      <div class="s-sub">${a.op === '>=' ? 'طلع فوق' : 'نزل تحت'} ${num(fmt(a.price))} اللي حددته · ${ACTS[a.act][1]}${a.note ? ' · ' + esc(a.note) : ''}</div></div>
      <div class="al-btns"><button class="btn" data-act="al-seen" data-id="${a.id}">شفته</button></div></div>`).join('')}
  </section>` + rem;
}
function moveCard() {
  if (!ON_GH || !NEW_HOME) return '';
  return `<section class="s-card al-fired"><b>🏠 التطبيق انتقل لبيت جديد</b>
    <div class="s-sub">صار على Netlify وفيه الإشعارات. اضغط الزر وتنتقل أسهمك وخطتك وتنبيهاتك كلها، وبعدها أضف الأيقونة الجديدة للشاشة الرئيسية واحذف القديمة.</div>
    <button class="btn pri block" data-act="move-home">انقل بياناتي للتطبيق الجديد</button></section>`;
}
function alertsEntry() {
  const n = (S.alerts || []).filter((a) => a.on && !a.firedAt).length;
  return `<button class="s-card al-entry" data-act="alerts"><span>🔔 تنبيهاتك ${n ? `<span class="vchip gain">${num(n)} تنتظر</span>` : ''}</span><span class="s-sub">${apiBase() && pushOn() ? 'توصلك على جوالك' : 'اضغط وفعّلها'} ←</span></button>`;
}

/* ───────── الودجيت (تطبيق Scriptable المجاني) ───────── */
function widgetScript() {
  const H = S.holdings.filter((h) => Q(h.code)).map((h) => ({ code: h.code, name: Q(h.code)?.n || h.code, qty: h.qty, cost: h.cost }));
  return `// محفظتي 1 — ودجيت للشاشة الرئيسية (Scriptable)
// انسخه من جديد من التطبيق كل ما تغيّرت أسهمك أو سيولتك. آخر نسخ: ${new Date().toISOString().slice(0, 10)}
const APP = ${JSON.stringify(location.origin + location.pathname)};
const CASH = ${+(S.cash || 0)};
const HOLD = ${JSON.stringify(H)};
const C = { bg1: "#0A1714", bg2: "#14302A", fg: "#E6EFEB", mute: "#93A9A1", gain: "#55CF89", loss: "#F27C70", gold: "#E2B95E" };
const fm = FileManager.local(), cacheF = fm.joinPath(fm.documentsDirectory(), "mahfazti-widget.json");
async function quote(code) {
  const sym = code === "TASI" ? "%5ETASI.SR" : code + ".SR";
  for (const h of ["query1", "query2"]) {
    try {
      const r = new Request("https://" + h + ".finance.yahoo.com/v8/finance/chart/" + sym + "?range=1d&interval=5m");
      r.headers = { "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)" }; r.timeoutInterval = 12;
      const m = (await r.loadJSON()).chart.result[0].meta;
      if (m.regularMarketPrice != null) return { p: m.regularMarketPrice, pc: m.chartPreviousClose ?? m.previousClose, t: m.regularMarketTime };
    } catch (e) {}
  }
  return null;
}
let cache = {}; try { if (fm.fileExists(cacheF)) cache = JSON.parse(fm.readString(cacheF)); } catch (e) {}
const Q = {};
await Promise.all([...HOLD.map((h) => h.code), "TASI"].map(async (c) => { Q[c] = (await quote(c)) || cache[c] || null; }));
try { fm.writeString(cacheF, JSON.stringify(Q)); } catch (e) {}
let total = CASH, day = 0, pnl = 0, lastT = 0;
const rows = HOLD.map((h) => {
  const q = Q[h.code]; const p = q?.p ?? h.cost;
  total += h.qty * p; pnl += h.qty * (p - h.cost);
  if (q?.pc) day += h.qty * (p - q.pc); if (q?.t > lastT) lastT = q.t;
  return { ...h, p, ch: q?.pc ? (p - q.pc) / q.pc * 100 : 0 };
});
const base = total - day; const dayPct = base ? day / base * 100 : 0;
const n2 = (x) => x.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const n0 = (x) => x.toLocaleString("en-US", { maximumFractionDigits: 0 });
const sg = (x) => (x > 0 ? "+" : x < 0 ? "−" : "") ;
const colr = (x) => new Color(x > 0.004 ? C.gain : x < -0.004 ? C.loss : C.mute);
const now = new Date(Date.now() + 3 * 3600e3), dow = now.getUTCDay(), hm = now.getUTCHours() * 60 + now.getUTCMinutes();
const open = dow <= 4 && hm >= 600 && hm < 910;
const fam = config.widgetFamily || "medium";
const w = new ListWidget(); w.url = APP; w.setPadding(14, 14, 12, 14);
const g = new LinearGradient(); g.colors = [new Color(C.bg1), new Color(C.bg2)]; g.locations = [0, 1]; w.backgroundGradient = g;
function txt(stack, s, size, color, bold) { const t = stack.addText(s); t.font = bold ? Font.boldSystemFont(size) : Font.mediumSystemFont(size); t.textColor = new Color(color || C.fg); t.lineLimit = 1; t.minimumScaleFactor = 0.6; return t; }
const top = w.addStack(); top.centerAlignContent();
txt(top, open ? "● السوق مفتوح" : "○ السوق مغلق", 10, open ? C.gain : C.mute); top.addSpacer(); txt(top, "محفظتي 1", 12, C.gold, true);
w.addSpacer(6);
const tv = w.addStack(); tv.addSpacer(); txt(tv, n2(total) + " ريال", fam === "small" ? 20 : 24, C.fg, true);
const dv = w.addStack(); dv.addSpacer(); const dt = txt(dv, "اليوم " + sg(day) + n0(Math.abs(day)) + " (" + sg(day) + Math.abs(dayPct).toFixed(2) + "٪)", 12, null, true); dt.textColor = colr(day);
if (fam !== "small") {
  const pv = w.addStack(); pv.addSpacer(); const pt = txt(pv, "ربحك/خسارتك الكلية " + sg(pnl) + n0(Math.abs(pnl)) + " ريال", 11); pt.textColor = colr(pnl);
  w.addSpacer(8);
  const max = fam === "large" ? 8 : 3;
  for (const r of rows.slice(0, max)) {
    const s = w.addStack(); s.centerAlignContent();
    const c = txt(s, sg(r.ch) + Math.abs(r.ch).toFixed(2) + "٪", 12, null, true); c.textColor = colr(r.ch);
    s.addSpacer(); txt(s, n2(r.p), 12, C.fg, true); s.addSpacer(8); txt(s, r.name, 12, C.mute);
    w.addSpacer(3);
  }
  if (fam === "large" && Q.TASI) {
    w.addSpacer(6); const s = w.addStack(); const tc = Q.TASI.pc ? (Q.TASI.p - Q.TASI.pc) / Q.TASI.pc * 100 : 0;
    const c = txt(s, sg(tc) + Math.abs(tc).toFixed(2) + "٪", 12, null, true); c.textColor = colr(tc); s.addSpacer(); txt(s, n0(Q.TASI.p), 12, C.fg, true); s.addSpacer(8); txt(s, "تاسي", 12, C.mute);
  }
}
w.addSpacer();
const ft = w.addStack(); ft.addSpacer();
const lt = lastT ? new Date((lastT + 3 * 3600) * 1000) : null;
txt(ft, lt ? "آخر سعر " + String(lt.getUTCHours()).padStart(2, "0") + ":" + String(lt.getUTCMinutes()).padStart(2, "0") : "ما قدرت أجيب الأسعار", 9, C.mute);
w.refreshAfterDate = new Date(Date.now() + (open ? 5 : 60) * 60000);
if (config.runsInWidget) Script.setWidget(w); else await w.presentMedium();
Script.complete();
`;
}
function shWidget() {
  return `<div class="sh-h"><h2>📱 ودجيت محفظتي</h2><button class="btn ghost" data-act="close">إغلاق</button></div>
    <div class="note">آيفون ما يسمح لتطبيقات المواقع تحط ودجيت، فنستخدم تطبيق <b>Scriptable</b> المجاني يشغّله لنا. تسويها مرة وحدة:</div>
    <ol class="steps-ol">
      <li>نزّل <b>Scriptable</b> من App Store (مجاني).</li>
      <li>اضغط الزر تحت <b>«انسخ سكربت الودجيت»</b>.</li>
      <li>افتح Scriptable ← اضغط <b>+</b> فوق ← الصق ← سمّه «محفظتي» ← Done.</li>
      <li>اضغط على السكربت مرة عشان تشوف الشكل وتتأكد إنه شغال.</li>
      <li>ارجع للشاشة الرئيسية ← اضغط مطوّل على مكان فاضي ← <b>+</b> (أو «تعديل» ← «إضافة أداة») ← <b>Scriptable</b> ← اختر الحجم المتوسط ← إضافة.</li>
      <li>اضغط مطوّل على الودجيت ← «تعديل الأداة»:<br>• في خانة <bdi dir="ltr">Script</bdi> اختر <b>محفظتي</b><br>• في خانة <bdi dir="ltr">When Interacting</bdi> اختر <b><bdi dir="ltr">Open URL</bdi></b></li>
    </ol>
    <button class="btn pri block" data-act="widget-copy">انسخ سكربت الودجيت</button>
    <div class="whyline">الأسعار تتحدث كل ~٥ دقائق وقت السوق (آيفون هو اللي يحدد الوقت بالضبط). أسهمك وسيولتك تنحفظ داخل السكربت، فلو بعت أو اشتريت انسخه من جديد والصقه مكان القديم.</div>`;
}

/* ───────── الحسابات ───────── */
function calc() {
  const H = S.holdings.map((h) => {
    const q = Q(h.code); const p = priceOf(h);
    const value = (p ?? 0) * (h.qty || 0), costV = (h.cost || 0) * (h.qty || 0);
    const dc = dayChg(q);
    return { ...h, q, p, value, costV, pnl: value - costV, pnlPct: costV ? (value - costV) / costV * 100 : null,
      day: dc ? dc.abs * (h.qty || 0) : 0, dayPct: dc?.pct ?? null, income: (q?.div || 0) * (h.qty || 0) };
  });
  const stocks = H.reduce((a, h) => a + h.value, 0), cost = H.reduce((a, h) => a + h.costV, 0);
  const total = stocks + (S.cash || 0), day = H.reduce((a, h) => a + h.day, 0);
  H.forEach((h) => (h.weight = total ? h.value / total * 100 : 0));
  return { H, stocks, cost, total, day, dayPct: stocks - day ? day / (stocks - day) * 100 : null,
    pnl: stocks - cost, pnlPct: cost ? (stocks - cost) / cost * 100 : null, income: H.reduce((a, h) => a + h.income, 0) };
}

function alerts(c) {
  const out = [];
  for (const h of c.H) {
    const p = h.p, nm = esc(nameOf(h)); if (p == null) continue;
    if (h.stop != null && p <= h.stop) out.push({ t: 'loss', i: '!', tag: 'خطتك تقول بيع', code: h.code,
      title: `${nm} نزل تحت وقف الخسارة ${num(fmt(h.stop))}`,
      why: `السعر ${num(fmt(p))}. أنت حددت هذا المستوى وأنت هادي، والالتزام فيه هو فايدته.` });
    else if (h.stop != null && p <= h.stop * 1.03) out.push({ t: 'warn', i: '↓', tag: 'قريب من الوقف', code: h.code,
      title: `${nm} يبعد ${num(((p - h.stop) / p * 100).toFixed(1) + '%')} عن وقف الخسارة`,
      why: `السعر ${num(fmt(p))} والوقف ${num(fmt(h.stop))}. جهّز قرارك من الحين.` });
    out.push(...xpAlerts(h, nm));
    if (h.target != null && p >= h.target && !h.xp) out.push({ t: 'gain', i: '✓', tag: 'وصل هدفك', code: h.code,
      title: `${nm} وصل الهدف ${num(fmt(h.target))}`,
      why: `رابح ${num(pct(h.pnlPct))}. الخيارات المعتادة: تبيع، أو تبيع جزء وترفع الوقف عشان تحمي الربح.` });
    if (h.dayPct != null && Math.abs(h.dayPct) >= 5) out.push({ t: 'info', i: h.dayPct > 0 ? '↑' : '↓', tag: 'حركة قوية اليوم', code: h.code,
      title: `${nm} ${h.dayPct > 0 ? 'طالع' : 'نازل'} ${num(pct(h.dayPct))} اليوم`,
      why: `الحركات الكبيرة غالباً وراها خبر. شوف إعلانات الشركة في موقع تداول قبل أي قرار.` });
    if (h.pnlPct != null && h.pnlPct <= -30) out.push({ t: 'warn', i: '?', tag: 'راجع السبب', code: h.code,
      title: `${nm} خسران ${num(pct(h.pnlPct))}`,
      why: `اسأل نفسك: لو ما كنت أملكه، أشتريه اليوم بهذا السعر؟ سعر شرائك ما يهم السوق.` });
    if (h.weight > 40 && c.H.length > 1) out.push({ t: 'warn', i: '%', tag: 'تركيز', code: h.code,
      title: `${nm} صار ${num(h.weight.toFixed(0) + '%')} من محفظتك`,
      why: `أي خبر سيء عن الشركة يضرب جزء كبير من فلوسك مرة وحدة.` });
    if (h.stop == null) out.push({ t: 'info', i: '+', tag: 'ناقص', code: h.code, edit: true,
      title: `ما حددت وقف خسارة لـ ${nm}`, why: `اضغط هنا وحدد: لو نزل لكم أطلع؟` });
    if (!h.q) out.push({ t: 'info', i: 'i', tag: 'سعر يدوي', code: h.code, edit: true,
      title: `${nm} مو ضمن الأسهم المتابعة تلقائياً`, why: `سعره يدوي. قل لـ Claude يضيف رمزه ${num(esc(h.code || ''))} للقائمة.` });
  }
  for (const w of S.watch) {
    const q = Q(w.code); if (!q || w.buyBelow == null) continue;
    if (q.p <= w.buyBelow) {
      const can = Math.floor((S.cash || 0) / q.p);
      out.push({ t: 'gain', i: '★', tag: 'وصل سعرك', code: w.code,
        title: `${esc(nameOf(w))} عند ${num(fmt(q.p))}، تحت سعرك ${num(fmt(w.buyBelow))}`,
        why: `سيولتك تشتري ${num(can)} سهم${q.div ? `، توزيعاتها ~${num(fmt(can * q.div, 0))} ريال بالسنة` : ''}. تأكد من آخر نتائج الشركة قبل الشراء.` });
    }
  }
  if (M && marketOpen() && M.marketTime && Date.now() / 1000 - M.marketTime > 3600) {
    out.unshift({ t: 'info', i: '⏱', tag: 'تأخير', title: 'الأسعار متأخرة أكثر من ساعة', why: 'التحديث التلقائي ممكن يكون متعطل. اسحب للتحديث أو جرّب بعد شوي.' });
  }
  const order = { loss: 0, gain: 1, warn: 2, info: 3 };
  return out.sort((a, b) => order[a.t] - order[b.t]);
}

/* ───────── قائمة فحص المحلل ─────────
   ٧ فحوصات ثابتة لكل سهم، نفس المعيار للكل */
const isBank = (code) => TICK.find((t) => t.code === code)?.sector === 'بنوك ومالية';
let _secPE = null;
function sectorPE(code) {
  if (!_secPE || _secPE.k !== FUND.updatedAt) {
    const by = {};
    TICK.forEach((t) => { const pe = FUND.f?.[t.code]?.pe; if (pe > 0 && pe < 80) (by[t.sector] ||= []).push(pe); });
    const med = {}; Object.entries(by).forEach(([k, a]) => { a.sort((x, y) => x - y); med[k] = a[Math.floor(a.length / 2)]; });
    _secPE = { k: FUND.updatedAt, med };
  }
  return _secPE.med[TICK.find((t) => t.code === code)?.sector] ?? null;
}
function checklist(code) {
  const q = Q(code), f = FUND.f?.[code]; if (!q || code === 'TASI') return null;
  const C = []; const pc = (x) => (x * 100).toFixed(1) + '%';
  const add = (k, ok, val, why) => C.push({ k, ok, val, why });
  // ١. التقييم
  const med = sectorPE(code);
  if (f?.pe > 0) add('التقييم (مكرر الربحية)', med ? (f.pe <= med ? 1 : f.pe > med * 1.3 ? -1 : 0) : 0, `${f.pe.toFixed(1)}${med ? ` · قطاعه ${med.toFixed(1)}` : ''}`, 'كم ريال تدفع مقابل كل ريال ربح، مقارنة بشركات قطاعه.');
  else if (f && f.margin != null && f.margin < 0) add('التقييم (مكرر الربحية)', -1, 'خسرانة', 'الشركة ما تربح، فما لها مكرر.');
  else add('التقييم (مكرر الربحية)', null, '—', 'ما فيه بيانات.');
  // ٢. الربحية
  const roe = f?.roe ?? (f?.pb && f?.pe > 0 ? f.pb / f.pe : null);
  add('الربحية (العائد على حقوق المساهمين)', roe == null ? null : roe >= 0.12 ? 1 : roe < 0.05 ? -1 : 0, roe == null ? '—' : pc(roe), 'كم تربح الشركة من كل ريال يملكه المساهمين. فوق ١٢٪ ممتاز.');
  // ٣. نمو الأرباح
  add('نمو الأرباح (آخر ربع)', f?.eg == null ? null : f.eg > 0.05 ? 1 : f.eg < -0.1 ? -1 : 0, f?.eg == null ? '—' : (f.eg > 0 ? '+' : '') + pc(f.eg), 'مقارنة بنفس الربع من السنة اللي قبل.' + (f?.eg != null && Math.abs(f.eg) > 1 ? ' نسبة كبيرة جداً، غالباً بسبب ربع ضعيف السنة الماضية أو بند استثنائي، فلا تبني عليها لحالها.' : ''));
  // ٤. الديون
  if (isBank(code)) add('الديون', null, 'بنك', 'البنوك ديونها جزء من شغلها، فما تنقاس بنفس الطريقة.');
  else add('الديون (دين ÷ حقوق ملكية)', f?.de == null ? null : f.de < 100 ? 1 : f.de > 200 ? -1 : 0, f?.de == null ? '—' : (f.de / 100).toFixed(2) + ' مرة', 'أقل من مرة وحدة مريح. فوق مرتين خطر لو ضعفت الأرباح.');
  // ٥. التوزيعات
  const yl = q.div && q.p ? q.div / q.p : 0;
  add('التوزيعات واستدامتها', !yl ? -1 : (yl >= 0.03 && (f?.payout == null || f.payout <= 0.8)) ? 1 : (f?.payout > 1 ? -1 : 0), yl ? `${pc(yl)}${f?.payout ? ` · توزع ${(f.payout * 100).toFixed(0)}% من أرباحها` : ''}` : 'ما توزع', 'عائد جيد ونسبة توزيع أقل من ٨٠٪ من الأرباح = توزيع قابل يستمر.');
  // ٦. الاتجاه الطويل
  const m200 = sma(q.c, 200);
  add('الاتجاه الطويل (متوسط ٢٠٠ يوم)', m200 == null ? null : q.p > m200 ? 1 : -1, m200 == null ? '—' : `${q.p > m200 ? 'فوق' : 'تحت'} ${fmt(m200)}`, 'أشهر خط عند المحترفين: فوق متوسط ٢٠٠ يوم = الاتجاه الكبير صاعد.');
  // ٧. المحللين
  const up = f?.tgt && f.nA >= 3 ? (f.tgt - q.p) / q.p : null;
  add('أهداف المحللين', up == null ? null : up >= 0.1 ? 1 : up < 0 ? -1 : 0, up == null ? '—' : `${fmt(f.tgt)} (${up >= 0 ? '+' : ''}${pc(up)}) من ${f.nA} محلل`, 'متوسط السعر اللي يتوقعه المحللين خلال سنة. يخطون كثير، بس يعطيك صورة.');
  const pass = C.filter((c) => c.ok === 1).length, fail = C.filter((c) => c.ok === -1).length, known = C.filter((c) => c.ok != null).length;
  return { C, pass, fail, known, net: pass - fail, f, up };
}

/* ───────── المحلل ─────────
   يجمع: الأرباح (من ملاحظات مكتوبة بتاريخها) + الاتجاه + التوزيعات + خطتك أنت.
   كل عامل ظاهر بسببه، والخلاصة ميزان مو توقع. */
function analyze(code) {
  const q = Q(code); if (!q || code === 'TASI') return null;
  const own = S.holdings.find((h) => h.code === code);
  const note = NOTES.notes?.[code];
  const F = [];
  if (note) {
    const sc = { 'إيجابي': 2, 'سلبي': -2, 'مختلط': 0 }[note.fund] ?? 0;
    F.push({ k: 'الأرباح والأخبار', s: sc, t: note.fund === 'إيجابي' ? 'أرباح تنمو' : note.fund === 'سلبي' ? 'أرباح نازلة أو خسائر' : 'صورة مختلطة' });
  } else {
    const eg = FUND.f?.[code]?.eg;
    if (eg != null) F.push({ k: 'الأرباح', s: eg > 0.05 ? 2 : eg < -0.1 ? -2 : 0, t: Math.abs(eg) > 1 ? (eg > 0 ? 'أرباح آخر ربع تضاعفت' : 'أرباح آخر ربع انهارت') : `أرباح آخر ربع ${eg > 0 ? '+' : ''}${(eg * 100).toFixed(0)}%` });
    else F.push({ k: 'الأرباح والأخبار', s: 0, t: 'ما فيه بيانات أرباح', na: true });
  }
  const CL = checklist(code);
  if (CL) {
    const val = CL.C[0], an = CL.C[6], lt = CL.C[5];
    if (val.ok != null) F.push({ k: 'التقييم', s: val.ok, t: `مكرر ${val.val}` });
    if (an.ok != null) F.push({ k: 'المحللين', s: an.ok, t: `هدفهم ${an.val}` });
    if (lt.ok != null) F.push({ k: 'الاتجاه الطويل', s: lt.ok, t: `${lt.ok > 0 ? 'فوق' : 'تحت'} متوسط ٢٠٠ يوم` });
  }
  const m50 = sma(q.c, 50), p3 = perf(q, 63);
  if (m50 && p3 != null) {
    const s = q.p > m50 && p3 > 0 ? 1 : q.p < m50 && p3 < 0 ? -1 : 0;
    F.push({ k: 'الاتجاه', s, t: s > 0 ? `صاعد: فوق متوسط ٥٠ يوم و${pct(p3)} بثلاث أشهر` : s < 0 ? `هابط: تحت متوسط ٥٠ يوم و${pct(p3)} بثلاث أشهر` : `متذبذب: ${pct(p3)} بثلاث أشهر` });
  }
  const yl = q.div && q.p ? q.div / q.p * 100 : 0;
  F.push({ k: 'التوزيعات', s: yl >= 4.5 ? 1 : yl === 0 ? -1 : 0, t: yl ? `عائد ${num(yl.toFixed(1) + '%')} بالسنة` : 'ما توزع أرباح' });
  const pos = q.h52 > q.l52 ? (q.p - q.l52) / (q.h52 - q.l52) * 100 : null;
  if (pos != null) F.push({ k: 'السعر من مدى السنة', s: 0, t: pos < 15 ? `قريب من أدنى سعر بالسنة (${num(pos.toFixed(0) + '%')}): رخيص نسبياً، أو فيه سبب للنزول` : pos > 85 ? `قريب من أعلى سعر بالسنة (${num(pos.toFixed(0) + '%')})` : `في نص المدى (${num(pos.toFixed(0) + '%')})` });
  const score = F.reduce((a, f) => a + f.s, 0);
  // عتبات الحكم بعد ما صارت العوامل أكثر
  const HI = 3, LO = -3;
  let v, tone, why;
  const p = q.p;
  const hh = own ? calc().H.find((x) => x.id === own.id) : null;
  const nearLow = pos != null && pos < 15;
  if (own && own.stop != null && p <= own.stop) { v = 'خطتك تقول بيع'; tone = 'loss'; why = `السعر ${num(fmt(p))} كسر الوقف اللي حددته ${num(fmt(own.stop))}. الوقف قرار اتخذته وأنت هادي. إذا قررت تحتفظ، غيّر الوقف بقرار واعي بدل ما تتجاهله.`; }
  else if (own) {
    if (score >= HI) { v = 'احتفاظ'; tone = 'gain'; why = 'الأرقام تدعم السهم. احتفظ وخل وقف خسارة يحمي ربحك.'; }
    else if (score <= LO && nearLow) { v = 'احتفظ بدون تعزيز'; tone = 'warn'; why = `الأرقام ضعيفة، بس السعر قريب من أدنى سعر بالسنة، والبيع هنا يثبّت الخسارة عند أسوأ نقطة. لا تزيد فيه، وخل قاع السنة (${num(fmt(q.l52))}) خط الخروج.`; }
    else if (score <= LO) { v = 'الميزان يميل للتخفيف'; tone = 'loss'; why = 'أغلب العوامل سلبية. خيار وسط: بيع جزء وخل الباقي بوقف، بدل كل شي أو لا شي.'; }
    else { v = 'احتفاظ بحذر'; tone = 'warn'; why = 'الصورة مختلطة. حدد وقف خسارة وراقب النتائج الجاية.'; }
    if (own.stop == null && tone !== 'gain') why += ' ما حددت وقف خسارة لهذا السهم.';
  } else {
    if (score >= HI) { v = 'مرشح للشراء'; tone = 'gain'; why = 'الأرقام قوية. حدد سعر دخول في المراقبة وادخل بجزء من السيولة مو كلها.'; }
    else if (score <= LO) { v = 'ابتعد حالياً'; tone = 'loss'; why = 'أغلب العوامل سلبية في الوقت الحالي.'; }
    else { v = 'راقب'; tone = 'warn'; why = 'مو واضح. انتظر نتائج أو إشارة أوضح.'; }
  }
  if (hh && hh.weight < 5) why += ` مركزه صغير (${num(hh.weight.toFixed(0) + '%')} من محفظتك)، فتأثير أي قرار فيه محدود.`;
  const nz = F.filter((f) => f.s !== 0);
  const agree = nz.length >= 2 && (nz.every((f) => f.s > 0) || nz.every((f) => f.s < 0));
  const conf = (note || (CL && CL.known >= 5)) && agree ? 'متوسطة' : 'منخفضة';
  const r = rsi(q.c);
  const bull = [...(note?.bull || [])], bear = [...(note?.bear || [])];
  if (!note?.bull) {
    if (nearLow) bull.push('قريب من أدنى سعر بالسنة');
    if (yl >= 4.5) bull.push(`توزيعات ${yl.toFixed(1)}% بالسنة تدفع لك وأنت منتظر`);
    if (m50 && q.p > m50) bull.push('فوق متوسط ٥٠ يوم (اتجاه صاعد)');
    if (r != null && r < 30) bull.push('نزل بسرعة مؤخراً، وهذا أحياناً يجيب ارتداد');
  }
  if (!note?.bear) {
    if (m50 && q.p < m50) bear.push('تحت متوسط ٥٠ يوم (اتجاه هابط)');
    if (!yl) bear.push('ما يوزع أرباح');
    if (r != null && r > 70) bear.push('صعد بسرعة مؤخراً، وممكن يصحح');
    if (pos != null && pos > 85) bear.push('قريب من أعلى سعر بالسنة');
  }
  if (CL?.up != null && CL.up >= 0.15 && !note?.bull) bull.push(`المحللين يتوقعون ${(CL.up * 100).toFixed(0)}% صعود خلال سنة`);
  if (CL?.f?.pe > 0 && sectorPE(code) && CL.f.pe < sectorPE(code) * 0.8 && !note?.bull) bull.push('أرخص من قطاعه بمكرر الربحية');
  if (CL?.f?.eg != null && CL.f.eg < -0.1 && !note?.bear) bear.push(`أرباح آخر ربع نزلت ${Math.abs(CL.f.eg * 100).toFixed(0)}%`);
  if (CL?.f?.de > 200 && !isBank(code) && !note?.bear) bear.push('ديونها عالية مقارنة بحقوق المساهمين');
  return { F, score, v, tone, why, note, pos, code, conf, bull, bear, own: hh, CL };
}
/* مستويات الشراء: منطقة دخول، وقف، هدف — كلها من حركة السعر الفعلية
   صاعد (فوق متوسط ٥٠): الدخول عند الرجوع لمتوسط ٢٠ يوم
   هابط: الدخول قرب أدنى سعر بآخر ٢٠ جلسة (دعم) — ولا تلحق السهم */
/* أصغر حركة سعر مسموحة في السوق (نظام تداول من ٢٩ يونيو ٢٠٢٥). أي سعر أمر برا هالخطوات ينرفض */
function tick(p) { return p < 25 ? 0.01 : p < 50 ? 0.02 : p < 100 ? 0.05 : p < 250 ? 0.1 : p < 500 ? 0.2 : 0.5; }
function rnd(v, up) { const t = tick(v), k = v / t; return +((up ? Math.ceil(k - 1e-6) : Math.floor(k + 1e-6)) * t).toFixed(2); }
function levels(q) {
  const c = q?.c; if (!c || c.length < 25 || !q.p) return null;
  const p = q.p, l20 = Math.min(...c.slice(-20)), h20 = Math.max(...c.slice(-20)), m20 = sma(c, 20), m50 = sma(c, 50) ?? m20;
  const up = p > m50;
  let entry = up ? Math.min(p, Math.max(m20, l20)) : Math.min(p, l20 * 1.01);
  entry = rnd(entry);
  const stop = rnd(Math.min(l20, entry) * 0.97);
  let target = Math.max(h20, m50);
  if (q.h52 && target > q.h52) target = q.h52;
  if (target < entry * 1.07) target = entry * 1.07;
  target = rnd(target);
  const rr = (target - entry) / Math.max(entry - stop, 0.01);
  return { entry, stop, target, rr, up, near: p <= entry * 1.02, l20, m20, m50 };
}
function buyView(code) {
  const q = Q(code); const a = analyze(code); if (!a) return null;
  const own = S.holdings.find((h) => h.code === code);
  const L = levels(q);
  if (own) return { a, L, label: a.v, tone: a.tone, why: a.why, own: true };
  const plus = a.F.filter((f) => f.s > 0).map((f) => f.t.replace(/<[^>]+>/g, '').split(':')[0]);
  const minus = a.F.filter((f) => f.s < 0).map((f) => f.t.replace(/<[^>]+>/g, '').split(':')[0]);
  let label, tone, why;
  const m150 = sma(q.c, 150);
  if (a.v === 'مرشح للشراء' && m150 && q.p < m150) {
    tone = 'warn'; label = 'راقب';
    why = 'الأرقام كويسة بس الاتجاه الطويل هابط (تحت متوسط ١٥٠ يوم). اختبرت هالقاعدة على سنة كاملة: الشراء والسهم هابط خسر.';
  } else if (a.v === 'مرشح للشراء' && L && L.rr >= 1.2) {
    tone = 'gain';
    label = L.near ? 'كويس للشراء الحين' : 'كويس للشراء عند ' + fmt(L.entry);
    why = `ليش: ${plus.join(' + ')}. ` + (L.near ? `السعر قريب من منطقة الدخول ${num(fmt(L.entry))}.` : `انتظر يرجع لـ ${num(fmt(L.entry))} بدل ما تلحقه.`);
  } else if (a.v === 'ابتعد حالياً') {
    tone = 'loss'; label = 'مو كويس حالياً'; why = `ليش: ${minus.join(' + ') || 'أغلب العوامل سلبية'}.`;
  } else {
    tone = 'warn'; label = 'راقب'; 
    why = (a.v === 'مرشح للشراء' && L) ? 'الأرقام جيدة بس المكسب المتوقع قليل مقابل المخاطرة من السعر الحالي.' :
      `${plus.length ? 'له: ' + plus.join(' + ') + '. ' : ''}${minus.length ? 'عليه: ' + minus.join(' + ') + '.' : ''}${a.F[0].na ? ' ما راجعت نتائجه.' : ''}`;
  }
  return { a, L, label, tone, why };
}
function lvlLine(L) {
  if (!L) return '';
  return `دخول ${num(fmt(L.entry))} · وقف ${num(fmt(L.stop))} · هدف ${num(fmt(L.target))}`;
}
/* ═════════ آلة الزمن + مخطط الخروج ═════════
   فكرتها من حزمة Trader Skill (Time Machine و Exit Planner)، ومعدّلة للسوق السعودي ولخطتك:
   ١) «اللي صار فعلاً»: من data/signals.json — ٥ سنين أسعار يومية لكل سهم، تتحسب كل يوم بعد الإغلاق
   ٢) «لو الحركة عشوائية»: ١٠٬٠٠٠ مسار من حركات السهم اليومية آخر سنة (قطع ٥ أيام)، بدون افتراض اتجاه
   الأرقام احتمالات من الماضي، مو توقع. ما فيه أحد يعرف القمة والقاع مسبقاً. */
let SIG = {}, sigAt = 0;
const SG = (code) => SIG.s?.[code] || null;
async function fetchSignals() {
  try { const r = await fetch(DATA + 'signals.json?t=' + Date.now(), { cache: 'no-store' }); if (r.ok) { SIG = await r.json(); sigAt = Date.now(); _mc.clear(); } } catch { /* بدونها التطبيق يشتغل عادي */ }
}
const pc0 = (x) => num(x == null ? '—' : Math.round(x) + '%');
function seeded(seed) { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const _mc = new Map();
/* وش يصير أول خلال horizon جلسة: يوصل target ولا ينزل لـ stop؟ (على أسعار الإغلاق) */
function mcOdds(code, p, stop, target, horizon = 60) {
  const c = Q(code)?.c; if (!c || c.length < 120 || !p) return null;
  const key = `${code}|${p}|${stop}|${target}|${horizon}`; if (_mc.has(key)) return _mc.get(key);
  const R = []; for (let i = 1; i < c.length; i++) if (c[i] > 0 && c[i - 1] > 0) R.push(Math.log(c[i] / c[i - 1]));
  if (R.length < 60) return null;
  const mu = R.reduce((a, b) => a + b, 0) / R.length, Z = R.map((r) => r - mu);
  const ls = stop ? Math.log(stop / p) : -Infinity, lt = target ? Math.log(target / p) : Infinity;
  const rand = seeded([...code].reduce((a, ch) => (a * 31 + ch.charCodeAt(0)) | 0, 7) + horizon);
  const PATHS = 10000, BL = 5; let w = 0, l = 0;
  for (let s = 0; s < PATHS; s++) {
    let x = 0, k = 0, res = 0;
    while (k < horizon && !res) {
      const st = Math.floor(rand() * (Z.length - BL));
      for (let b = 0; b < BL && k < horizon; b++, k++) { x += Z[st + b]; if (x <= ls) { res = -1; break; } if (x >= lt) { res = 1; break; } }
    }
    if (res > 0) w++; else if (res < 0) l++;
  }
  const out = { w: w / PATHS * 100, l: l / PATHS * 100, o: (PATHS - w - l) / PATHS * 100 };
  if (_mc.size > 300) _mc.clear(); _mc.set(key, out); return out;
}
/* كم يتحرك السهم عادةً باليوم (ATR ١٤ يوم) */
function atrOf(code) {
  const g = SG(code); if (g?.atr) return g.atr;
  const c = Q(code)?.c; if (!c || c.length < 20) return null;
  let s = 0; for (let i = c.length - 14; i < c.length; i++) s += Math.abs(c[i] - c[i - 1]); return s / 14 * 1.3;
}
const yrsOf = (g) => num(Math.round(g?.yrs || 5));

/* مخطط الخروج: وقف تحت أقرب دعم، هدف أول (بيع الثلث) عند أقرب مقاومة، هدف ثاني (الثلث الثاني) عند اللي بعدها،
   والثلث الأخير يمشي مع وقف متحرك (أعلى سعر − ٢٫٥ × الحركة اليومية) */
const TRAIL_K = 2.5;
function exitPlanFor(code, p) {
  const A = atrOf(code), g = SG(code); if (!p || !A) return null;
  const sup = (g?.sr?.s || []).map((x) => x.v).filter((v) => v <= p - A).sort((a, b) => b - a);
  const res = (g?.sr?.r || []).map((x) => x.v).filter((v) => v >= p + A).sort((a, b) => a - b);
  let stop = sup.length ? sup[0] - 0.5 * A : p - TRAIL_K * A;
  if (stop < p * 0.85) stop = Math.max(p - TRAIL_K * A, p * 0.85);
  stop = rnd(stop);
  let t1 = res.length ? res[0] * 0.995 : p + 2 * A; t1 = rnd(Math.max(t1, p + A));
  const r2nd = res.find((v) => v * 0.995 >= t1 * 1.03);
  const t2 = rnd(r2nd ? r2nd * 0.995 : Math.max(t1 + 2 * A, t1 * 1.05));
  return { p, A, stop, t1, t2, o1: mcOdds(code, p, stop, t1, 60), o2: mcOdds(code, p, stop, t2, 60), fromSR: !!(sup.length || res.length) };
}
function xpTrail(h) { const A = atrOf(h.code); const p = Q(h.code)?.p; if (!h.xp || !A || !p) return null; return rnd(Math.max(h.xp.hi || 0, p) - TRAIL_K * A); }
/* يحدّث أعلى سعر من اعتماد الخطة، ويرفع الوقف (ما ينزل أبداً) بعد ما يتحقق الهدف الأول */
function xpSync() {
  let ch = false;
  for (const h of S.holdings) {
    if (!h.xp) continue; const p = Q(h.code)?.p; if (!p) continue;
    if (p > (h.xp.hi || 0)) { h.xp.hi = p; ch = true; }
    if (h.xp.t1done) { const tr = xpTrail(h); if (tr && tr > (h.stop ?? 0) && tr < p) { h.stop = tr; ch = true; } }
  }
  if (ch) save();
}
function xpAlerts(h, nm) {
  const out = [], x = h.xp, p = h.p; if (!x || p == null) return out;
  const n1 = Math.max(1, Math.ceil(h.qty / 3));
  if (!x.t1done && p >= x.t1) out.push({ t: 'gain', i: '✓', tag: 'الهدف الأول', code: h.code,
    title: `${nm} وصل الهدف الأول ${num(fmt(x.t1))}`, why: `مخطط الخروج يقول: بيع الثلث (${num(n1)} سهم) وخل الباقي. بعدها الوقف يرتفع مع السعر ويحمي ربحك.` });
  else if (x.t1done && !x.t2done && p >= x.t2) out.push({ t: 'gain', i: '✓', tag: 'الهدف الثاني', code: h.code,
    title: `${nm} وصل الهدف الثاني ${num(fmt(x.t2))}`, why: `مخطط الخروج يقول: بيع نص الباقي (${num(Math.max(1, Math.ceil(h.qty / 2)))} سهم)، والأخير يمشي مع الوقف المتحرك ${num(fmt(h.stop))}.` });
  return out;
}

/* جدول «وش صار في ٥ سنين»: كم مرة وصل السهم سعر أعلى/أقل خلال أسبوعين، شهر، ٣ أشهر */
function reachTable(code, p, owned) {
  const g = SG(code); if (!g?.reach) return '';
  const row = (k, up) => { const arr = g.reach[up ? 'u' : 'd'][k] || []; const px = p * (1 + (up ? k : -k) / 100);
    return `<tr class="${up ? 'up' : 'down'}"><th><bdi class="num">${up ? '+' : '−'}${k}%</bdi><small>${fmt(px)}</small></th>${arr.map((v) => `<td>${pc0(v)}</td>`).join('')}</tr>`; };
  const u5 = g.reach.u['5']?.[1], d3 = g.reach.d['3']?.[0];
  return `<table class="tm-t"><thead><tr><th>لو وصل</th><th>خلال أسبوعين</th><th>شهر</th><th>٣ أشهر</th></tr></thead>
    <tbody>${['10', '5', '3'].map((k) => row(k, true)).join('')}${['3', '5', '10'].map((k) => row(k, false)).join('')}</tbody></table>
    <div class="whyline">${owned
      ? `يعني: لو حطيت طلب بيع أعلى من سعر اليوم بـ ٥٪ (${num(fmt(p * 1.05))})، في آخر ${yrsOf(g)} سنين وصله السهم خلال شهر في ${pc0(u5)} من المرات، وفي الباقي ما وصله.`
      : `يعني: لو تنتظر ينزل ٣٪ (${num(fmt(p * 0.97))}) عشان تشتري أرخص، في آخر ${yrsOf(g)} سنين صار خلال أسبوعين في ${pc0(d3)} من المرات بس، وفي الباقي فاتك.`}</div>`;
}
function srLine(code, p) {
  const g = SG(code), A = atrOf(code); if (!g) return '';
  const s = (g.sr?.s || []).filter((x) => x.v < p).slice(0, 2), r = (g.sr?.r || []).filter((x) => x.v > p).slice(0, 2);
  return `<div class="whyline">${A ? `يتحرك عادةً حوالي ${num(fmt(A))} ريال باليوم (${num((A / p * 100).toFixed(1) + '%')}). ` : ''}${s.length ? `أسعار ارتد منها قبل (دعم): ${s.map((x) => num(fmt(x.v))).join(' و')}. ` : ''}${r.length ? `أسعار رجع منها نازل قبل (مقاومة): ${r.map((x) => num(fmt(x.v))).join(' و')}.` : ''}</div>`;
}
/* قاعدة «كويس للشراء» في التطبيق: وش صار لما تكررت على نفس السهم */
function buySetupLine(code, L) {
  const g = SG(code); if (!g?.buy || !L) return '';
  const b = g.buy[L.up ? 'up' : 'dn']; const mc = mcOdds(code, L.entry, L.stop, L.target, 40);
  return `<div class="whyline">⏳ <b>آلة الزمن:</b> ${b?.n >= 5 ? `قاعدة الدخول هذي (${L.up ? 'والاتجاه صاعد' : 'والاتجاه هابط'} مثل الحين)، لما طبقناها على نفس السهم في آخر ${yrsOf(g)} سنين، تكررت ${num(b.n)} مرة: وصل الهدف ${pc0(b.w)}، ضرب الوقف ${pc0(b.l)}، ومتوسط النتيجة ${pct(b.avg)} بعد العمولة.` : 'ما تكرر هالوضع كفاية في آخر ٥ سنين عشان نحكم.'}${mc ? ` ولو الحركة عشوائية بنفس تذبذبه: الهدف أول ${pc0(mc.w)} · الوقف أول ${pc0(mc.l)} خلال ٤٠ جلسة.` : ''}</div>`;
}
/* سطر للخروج المنظم (الأسهم برا السلة) */
function tmExitLine(code, E, p, left) {
  const g = SG(code), ex = g?.ex, mc = mcOdds(code, p, E.floor, E.sellAt, Math.max(1, left));
  if (!ex?.n && !mc) return '';
  return `⏳ آلة الزمن: ${mc ? `من سعر اليوم، احتمال يوصل ${num(fmt(E.sellAt))} قبل ما ينزل تحت ${num(fmt(E.floor))} خلال ${num(Math.max(1, left))} جلسات تقريباً ${pc0(mc.w)}. ` : ''}${ex?.n ? `وفي آخر ${yrsOf(g)} سنين، نفس طريقة البيع هذي على نفس السهم: انباع بالسعر الأعلى ${pc0(ex.w)} من المرات، نزل لحد الحماية ${pc0(ex.l)}، والباقي انتهت المهلة وبعناه بسعر السوق.` : ''}`;
}
function tmBuyLine(code) {
  const d3 = SG(code)?.reach?.d?.['3']?.[0]; if (d3 == null) return '';
  return `⏳ تقدر تنتظر سعر أرخص؟ في آخر ٥ سنين، نزل ٣٪ تحت سعره خلال أسبوعين في ${pc0(d3)} من المرات بس. عشان كذا نشتري حصة الشهر بدون ما نحاول نصيد القاع.`;
}

/* بطاقة «متى أبيع؟ متى أشتري؟» — في صفحة كل سهم */
function timingCard(code) {
  const q = Q(code), g = SG(code); if (!q?.p || !g || code === 'TASI') return '';
  const held = S.holdings.some((h) => h.code === code), inB = !!(S.plan?.approved && S.plan.basket?.includes(code));
  const owned = held && !inB, b = held ? null : buyView(code);
  return `<section class="s-card tm"><b>⏳ آلة الزمن: ${owned ? 'متى أبيع؟' : inB ? 'وش صار في حركته؟' : 'متى أشتري؟'}</b>
    <div class="s-sub">من كل يوم في آخر ${yrsOf(g)} سنين: كم مرة وصل السهم لسعر أعلى أو أقل من سعره خلال المدة.</div>
    ${reachTable(code, q.p, owned)}
    ${srLine(code, q.p)}
    ${b?.L ? buySetupLine(code, b.L) : ''}
    <div class="an-date">احتمالات من اللي صار، مو توقع. ما فيه أحد يعرف القمة والقاع مسبقاً. محسوبة ${num(g.d || '')}.</div>
  </section>`;
}
/* بطاقة «مخطط الخروج» — للأسهم اللي تملكها */
function exitCard(code) {
  const h = calc().H.find((x) => x.code === code); if (!h || h.p == null) return '';
  const P = S.plan, E = P?.exits?.[code];
  const head = '<b>🚪 مخطط الخروج</b>';
  if (P?.approved && h.spec) return `<section class="s-card tm">${head}<div class="s-sub">هذي صفقة مضاربة، ولها هدف وحد أمان خاصين فيها في خطواتك.</div></section>`;
  if (P?.approved && P.basket.includes(code)) return `<section class="s-card tm">${head}<div class="s-sub">هذا من سلّتك، والخطة ما تبيعه عشان سعره تحرك. يطلع بس إذا فشلت الشركة في الفحص (خسائر، أرباح تنهار، توزيعات توقف). جدول آلة الزمن تحت للمعلومة.</div></section>`;
  if (P?.approved && E) {
    const ses = session(), left = Math.max(1, 10 - sessionsBetween(E.start, ses.date));
    return `<section class="s-card tm">${head}<div class="s-sub">الخطة تبيعه بهدوء: طلب بيع عند ${num(fmt(E.sellAt))}، ونطلع فوراً لو نزل تحت ${num(fmt(E.floor))}.</div><div class="whyline">${tmExitLine(code, E, h.p, left)}</div></section>`;
  }
  const x = h.xp;
  if (x) {
    const n1 = Math.max(1, Math.ceil(h.qty / 3));
    return `<section class="s-card tm">${head}<div class="s-sub">اعتمدته بتاريخ ${num(x.at)}. التطبيق ينبهك عند كل مستوى.</div>
      <div class="lv-grid xp-grid"><div><span>الوقف ${x.t1done ? '(متحرك)' : ''}</span><b class="down-t">${num(fmt(h.stop))}</b></div>
        <div><span>هدف ١: بيع الثلث</span><b class="up-t">${num(fmt(x.t1))}${x.t1done ? ' ✓' : ''}</b></div>
        <div><span>هدف ٢: الثلث الثاني</span><b class="up-t">${num(fmt(x.t2))}${x.t2done ? ' ✓' : ''}</b></div></div>
      <div class="whyline">${x.t1done ? `بعد الهدف الأول، الوقف يرتفع مع السعر: أعلى سعر (${num(fmt(Math.max(x.hi || 0, h.p)))}) ناقص ${num(TRAIL_K)} × حركته اليومية. ما ينزل أبداً.` : `لو وصل ${num(fmt(x.t1))}: بيع ${num(n1)} سهم، وبعدها الوقف يصير متحرك ويحمي ربحك.`}</div>
      <div class="two">${!x.t1done ? `<button class="btn" data-act="xp-done" data-code="${code}" data-k="1">✓ بعت الثلث الأول</button>` : !x.t2done ? `<button class="btn" data-act="xp-done" data-code="${code}" data-k="2">✓ بعت الثلث الثاني</button>` : '<span></span>'}<button class="btn ghost" data-act="xp-off" data-code="${code}">ألغِ المخطط</button></div>
    </section>`;
  }
  const X = exitPlanFor(code, h.p); if (!X) return '';
  const n1 = Math.max(1, Math.ceil(h.qty / 3)), n2 = Math.max(0, Math.ceil((h.qty - n1) / 2));
  return `<section class="s-card tm">${head}
    <div class="s-sub">خطة بيع على ٣ دفعات بدل ما تبيع كله مرة وحدة وتندم على التوقيت. المستويات من حركة السهم نفسه${X.fromSR ? ' (أسعار ارتد منها أو رجع منها قبل)' : ''}.</div>
    <div class="lv-grid xp-grid"><div><span>وقف خسارة</span><b class="down-t">${num(fmt(X.stop))}</b></div><div><span>هدف ١: بيع ${num(n1)}</span><b class="up-t">${num(fmt(X.t1))}</b></div><div><span>هدف ٢: بيع ${num(n2)}</span><b class="up-t">${num(fmt(X.t2))}</b></div></div>
    <div class="whyline">الباقي (${num(Math.max(0, h.qty - n1 - n2))} سهم) يمشي مع وقف متحرك: أعلى سعر يوصله ناقص ${num(TRAIL_K)} × حركته اليومية (${num(fmt(X.A))}).</div>
    <div class="kv"><div class="cell"><div class="k">لو ضرب الوقف</div><div class="v down-t">${sgn((X.stop - h.p) * h.qty, 0)} ريال</div></div><div class="cell"><div class="k">ربح الدفعة الأولى</div><div class="v up-t">${sgn((X.t1 - h.p) * n1, 0)} ريال</div></div></div>
    ${X.o1 ? `<div class="whyline">⏳ لو الحركة عشوائية بنفس تذبذبه، خلال ٣ أشهر: يوصل الهدف الأول قبل الوقف ${pc0(X.o1.w)}، الوقف قبل الهدف ${pc0(X.o1.l)}، ولا هذا ولا هذا ${pc0(X.o1.o)}. والهدف الثاني قبل الوقف ${pc0(X.o2?.w)}.</div>` : ''}
    <button class="btn pri block" data-act="xp-apply" data-code="${code}" data-stop="${X.stop}" data-t1="${X.t1}" data-t2="${X.t2}">اعتمد المخطط</button>
    <div class="an-date">مستويات محسوبة، مو توصية. القرار لك.</div>
  </section>`;
}
function ownerBox(a) {
  const h = a.own; const q = Q(a.code); const L = levels(q); if (!h || !q) return '';
  const stop = h.stop ?? L?.stop, target = h.target ?? L?.target;
  let out = `<div class="lv-box"><b>لو صار كذا، وش يصير بفلوسك؟</b><div class="kv">
    ${target ? `<div class="cell"><div class="k">لو طلع لـ ${fmt(target)}</div><div class="v up-t">${sgn((target - h.p) * h.qty)} ريال</div></div>` : ''}
    ${stop ? `<div class="cell"><div class="k">لو نزل لـ ${fmt(stop)}</div><div class="v down-t">${sgn((stop - h.p) * h.qty)} ريال</div></div>` : ''}
  </div>`;
  if (h.pnl < 0) {
    const pick = bestPicks(1)[0]; const myDiv = (q.div || 0) * h.qty; const pq = pick ? Q(pick.a.code) : null;
    out += `<div class="whyline"><b>عن الخسارة:</b> خسارتك ${num(fmt(Math.abs(h.pnl)))} ريال صارت، والبيع ما يزيدها ولا يرجعها. السؤال الوحيد: وين الـ ${num(fmt(h.value))} ريال تشتغل أحسن من اليوم وطالع؟</div>`;
    if (pick && pq) out += `<div class="whyline">للمقارنة: نفس المبلغ في ${esc(pq.n)} (أقوى فرصة اليوم) يعطي توزيعات ~${num(fmt(h.value / pq.p * (pq.div || 0), 0))} ريال بالسنة، مقابل ${num(fmt(myDiv, 0))} هنا. التوزيعات وحدها ما تحسم، بس تعطيك صورة.</div>`;
  }
  return out + '</div>';
}
function verdictChip(a) { return a ? `<span class="vchip ${a.tone}">${a.v}</span>` : ''; }
function analysisBlock(a) {
  if (!a) return '';
  return `<section class="analyst ${a.tone}">
    <div class="an-h"><span class="an-l">رأي المحلل</span>${verdictChip(a)}</div>
    <div class="an-why">${a.why}</div>
    <div class="conf">ثقة التحليل: <b>${a.conf}</b> <span>· ${a.conf === 'متوسطة' ? 'العوامل متفقة والأخبار مراجعة' : 'العوامل مختلفة أو الأخبار ناقصة'}. ما فيه تحليل يضمن الحركة الجاية.</span></div>
    <div class="bb">
      <div class="bb-col up"><b>↑ ليش ممكن يطلع</b><ul>${a.bull.map((x) => `<li>${esc(x)}</li>`).join('') || '<li>ما فيه سبب واضح حالياً</li>'}</ul></div>
      <div class="bb-col down"><b>↓ ليش ممكن ينزل</b><ul>${a.bear.map((x) => `<li>${esc(x)}</li>`).join('') || '<li>ما فيه سبب واضح حالياً</li>'}</ul></div>
    </div>
    ${a.CL ? `<details class="cl"><summary>قائمة فحص المحلل: <b>${num(a.CL.pass)} ✓</b> · <b>${num(a.CL.fail)} ✗</b> من ${num(a.CL.known)} <span class="explain">(اضغط للتفاصيل)</span></summary>
      <div class="cl-list">${a.CL.C.map((c) => `<div class="cl-row"><span class="ck ${c.ok === 1 ? 'up' : c.ok === -1 ? 'down' : 'flat'}">${c.ok === 1 ? '✓' : c.ok === -1 ? '✗' : '–'}</span><div class="cl-main"><div class="cl-top"><b>${c.k}</b><bdi class="clv">${esc(c.val)}</bdi></div><div class="whyline">${c.why}</div></div></div>`).join('')}</div>
      <div class="an-date" style="margin-top:6px">بيانات مالية من Yahoo Finance · ${num((FUND.updatedAt || '').slice(0, 10))}</div></details>` : ''}
    ${a.note?.watch ? `<div class="watchbox"><b>وش يحسم:</b> ${escN(a.note.watch)}</div>` : ''}
    ${a.own ? ownerBox(a) : ''}
    <ul class="factors">${a.F.map((f) => `<li><span class="fs ${f.s > 0 ? 'up' : f.s < 0 ? 'down' : 'flat'}">${f.s > 0 ? '+' : f.s < 0 ? '−' : '•'}</span><b>${f.k}:</b> ${f.t}</li>`).join('')}</ul>
    ${(() => { const b = buyView(a.code); const L = b?.L; if (!L) return '';
      return b.own ? `<div class="lv-box"><b>وقف خسارة مقترح:</b> ${num(fmt(L.stop))} <span class="explain">(تحت أدنى سعر بآخر ٢٠ جلسة بـ ٣٪)</span></div>`
        : `<div class="lv-box"><div><span class="vchip ${b.tone}">${b.label}</span></div>
          <div class="lv-grid"><div><span>ادخل عند</span><b>${num(fmt(L.entry))}</b></div><div><span>وقف خسارة</span><b class="down-t">${num(fmt(L.stop))}</b></div><div><span>هدف أول</span><b class="up-t">${num(fmt(L.target))}</b></div></div>
          <div class="explain">${b.why} المكسب المتوقع ${num(((L.target - L.entry) / L.entry * 100).toFixed(1) + '%')} مقابل مخاطرة ${num(((L.entry - L.stop) / L.entry * 100).toFixed(1) + '%')}.</div>${buySetupLine(a.code, L)}</div>`; })()}
    ${a.note ? `<div class="an-note">${escN(a.note.text)}<div class="an-date">ملاحظة مكتوبة بتاريخ ${num(NOTES.updated || '')}</div></div>` : ''}
    <div class="an-date">تحليل آلي من الأرقام، مو توصية مرخصة. القرار لك.</div>
  </section>`;
}

/* ───────── الصفحات ───────── */
function render() {
  renderStatus();
  const v = $('#view');
  if (!M && !TICK.length) return;
  if (M) xpSync();
  if (simple && !SIMPLE_VIEWS.includes(view)) view = 'today';
  if (!simple && SIMPLE_VIEWS.includes(view)) view = 'steps';
  document.body.classList.toggle('simple', simple);
  const ae = document.activeElement, fid = v.contains(ae) && ae.id && lastView === view ? ae.id : null, sel = fid ? [ae.selectionStart, ae.selectionEnd] : null;
  const keepFocus = () => { const el = fid && document.getElementById(fid); if (el) { el.focus({ preventScroll: true }); try { el.setSelectionRange(...sel); } catch {} } };
  const keepOpen = openState(v, lastView === view); lastView = view;
  v.innerHTML = ({ today: vToday, buy: vBuy, money: vMoney, smarket: vSMarket, help: vHelp, steps: vSteps, home: vHome, holdings: vHoldings, market: vMarket, watch: vWatch, learn: vLearn }[view] || vToday)();
  document.querySelectorAll('#tabbar button').forEach((b) => { if (b.dataset.v === view) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); });
  keepOpen(); keepFocus();
  refreshSheet();
  glossify(v);
}
let lastView = null;
// نتذكر أي «تفاصيل» فاتحها، ونرجعها مثل ما كانت بعد إعادة الرسم
function openState(root, same) {
  const key = (d, i) => (d.closest('[data-key]')?.dataset.key || i) + '|' + (d.querySelector('summary')?.textContent || '').slice(0, 30);
  const map = new Map(); if (same) root.querySelectorAll('details').forEach((d, i) => map.set(key(d, i), d.open));
  return () => root.querySelectorAll('details').forEach((d, i) => { const k = key(d, i); if (map.has(k)) d.open = map.get(k); });
}
// تحديث الأسعار يعيد رسم النافذة المفتوحة، إلا الشات وقراءة الصورة وأي خانة تكتب فيها (عشان ما ينمسح كلامك)
function refreshSheet() {
  if (!sheetState || ['ai', 'scan', 'fill', 'holding', 'watch', 'import'].includes(sheetState.type)) return;
  if (document.querySelector('#sheet input:focus, #sheet textarea:focus, #sheet select:focus')) return;
  const sh = $('#sheet'), y = sh.scrollTop, back = openState(sh, true);
  renderSheet(); back(); sh.scrollTop = y;
}

function vHome() {
  const c = calc(); const A = alerts(c);
  const tasi = Q('TASI'); const td = dayChg(tasi);
  if (!S.holdings.length && !S.watch.length) {
    return `${heroEmpty()}${tasiCard(tasi, td)}
${vaultCard()}
      <div class="empty"><b>أو ابدأ من الصفر</b>من تبويب «أسهمي» أضف كل سهم تملكه بالكمية ومتوسط سعرك.</div>
      <button class="btn block" data-act="add-holding">أضف أول سهم</button>${foot()}`;
  }
  histRecord(c);
  const segs = c.H.filter((h) => h.value > 0).sort((a, b) => b.value - a.value);
  return `
  <section class="hero">
    <div class="lbl">إجمالي المحفظة</div>
    <div class="total">${fmt(c.total)} <span class="cur">ريال</span></div>
    <div class="hero-row">
      <span class="hchip ${dir(c.day)}">اليوم ${num(sgn(c.day))} · ${num(pct(c.dayPct, 2))}</span>
      ${c.cost ? `<span class="hchip ${dir(c.pnl)}">الإجمالي ${num(sgn(c.pnl))} · ${num(pct(c.pnlPct))}</span>` : ''}
    </div>
    <div class="alloc">${segs.map((h, i) => `<span style="width:${h.weight}%;background:${COLORS[i % COLORS.length]}"></span>`).join('')}<span style="flex:1;background:rgba(255,255,255,.28)"></span></div>
    <div class="alloc-lg">${segs.map((h, i) => `<span><i style="background:${COLORS[i % COLORS.length]}"></i>${esc(nameOf(h))} ${num(h.weight.toFixed(0) + '%')}</span>`).join('')}<span><i style="background:rgba(255,255,255,.4)"></i>نقد ${num((c.total ? S.cash / c.total * 100 : 0).toFixed(0) + '%')}</span></div>
  </section>
  <div class="stats">
    <div class="stat"><div class="k">السيولة</div><button class="v num" data-act="settings">${fmt(S.cash, 0)}</button></div>
    <div class="stat"><div class="k">توزيعات/سنة</div><div class="v num">${fmt(c.income, 0)}</div></div>
    <div class="stat"><div class="k">قيمة الأسهم</div><div class="v num">${fmt(c.stocks, 0)}</div></div>
  </div>
  ${S.plan?.approved ? (() => { syncPlan(); const n = planSteps(c).filter((x) => x.kind !== 'wait').length; return `<button class="steps-banner ${n ? 'on' : ''}" data-v="steps"><b>${n ? `عندك ${num(n)} ${n === 1 ? 'خطوة' : 'خطوات'} لجلسة ${session().label}` : 'ما عليك شي الجلسة الجاية ✓'}</b><span>افتح «خطواتي» ←</span></button>`; })()
    : `<button class="steps-banner on" data-v="steps"><b>ودك تنفّذ بس بدون تفكير؟</b><span>افتح «خطواتي» ←</span></button>`}
  ${dailyPlan(c)}
  ${histCard()}
  ${tasiCard(tasi, td)}
  <section class="sec">
    <div class="sec-h"><h2>يحتاج انتباهك</h2><span class="meta">${num(A.length)} تنبيه</span></div>
    ${A.length ? A.map((a) => `<div class="alert ${a.t}" ${a.code ? `data-act="${a.edit ? 'edit-holding-code' : 'detail'}" data-code="${esc(a.code)}" role="button" tabindex="0"` : ''}>
        <span class="ic">${a.i}</span><div><b>${a.title}<span class="tg">${a.tag}</span></b><div class="why">${a.why}</div></div></div>`).join('')
      : `<div class="calm">ما فيه شي يحتاج قرار. لا إشارة = لا حركة.</div>`}
  </section>
  <section class="sec">
    <div class="sec-h"><h2>أسهمك اليوم</h2><span class="meta">اضغط على السهم للتفاصيل</span></div>
    <div class="list">${c.H.map((h) => row(h.code, nameOf(h), h.q, h.p)).join('')}</div>
  </section>
  ${foot()}`;
}
function veteranRules(c, weak) {
  const R = [];
  const losers = c.H.filter((h) => h.pnlPct < -15 && (analyze(h.code)?.score ?? 0) < 0);
  if (losers.length) R.push(`لا تعدّل متوسطك (تشتري زيادة) في ${losers.map((h) => esc(nameOf(h))).join(' و')}. التعديل يصلح بس لسهم أرقامه قوية نزل مع السوق، مو لسهم أرباحه نازلة.`);
  const cashPct = c.total ? S.cash / c.total * 100 : 0;
  if (cashPct > 50) R.push(`سيولتك ${num(cashPct.toFixed(0) + '%')} من محفظتك. هذي قوة مو ضعف. ادخل على ٣ دفعات على أسابيع، بدل ما تحطها كلها مرة وحدة.`);
  if (weak) R.push('في السوق النازل، الصبر ربح. لا تحاول تصيد القاع بالضبط، ادخل لما يثبت السعر فوق منطقة الدخول.');
  const big = c.H.find((h) => h.weight > 25); if (big) R.push(`${esc(nameOf(big))} صار ${num(big.weight.toFixed(0) + '%')} من محفظتك. المحترفين نادراً يخلون سهم واحد فوق ٢٠-٢٥٪.`);
  R.push('كل صفقة تبدأ بسؤالين: وين أطلع لو غلطت (الوقف)؟ وكم أقصى خسارة أتحملها بالريال؟');
  return `<ul class="rules">${R.map((r) => `<li>${r}</li>`).join('')}</ul>`;
}
function bestPicks(n) {
  const pool = [...new Set([...S.watch.map((w) => w.code), ...TICK.map((t) => t.code)])].filter((code) => !S.holdings.some((h) => h.code === code));
  return pool.map((code) => buyView(code)).filter((b) => b && b.tone === 'gain')
    .sort((x, y) => (y.a.score - x.a.score) || ((y.L?.near ? 1 : 0) - (x.L?.near ? 1 : 0)) || ((y.L?.rr || 0) - (x.L?.rr || 0))).slice(0, n);
}
/* خطة اليوم: تنبني من جديد مع كل تحديث للأسعار */
function dailyPlan(c) {
  const all = TICK.map((t) => Q(t.code)).filter(Boolean);
  const ups = all.filter((q) => (dayChg(q)?.pct ?? 0) > 0).length, downs = all.filter((q) => (dayChg(q)?.pct ?? 0) < 0).length;
  const avg = all.length ? all.reduce((a, q) => a + (dayChg(q)?.pct ?? 0), 0) / all.length : 0;
  const tasi = Q('TASI'); const td = dayChg(tasi);
  const weak = downs > ups * 1.5, strong = ups > downs * 1.5;
  const mood = weak ? { t: 'loss', s: 'السوق ضعيف', d: 'أغلب الأسهم نازلة. لا تستعجل الشراء، ادخل بالتدريج وخل جزء كبير من سيولتك كاش.' }
    : strong ? { t: 'gain', s: 'السوق قوي', d: 'أغلب الأسهم طالعة. لا تلحق الأسهم اللي طارت، اشتر عند مناطق الدخول.' }
    : { t: 'warn', s: 'السوق متوازن', d: 'ما فيه اتجاه واضح. اشتغل على الأسهم اللي أرقامها قوية بس.' };
  const today = new Date(Date.now() + 3 * 3600e3);
  const dayName = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'][today.getUTCDay()];
  const own = c.H.map((h) => {
    const a = analyze(h.code); const L = levels(h.q); if (!a) return '';
    let act;
    if (a.v === 'خطتك تقول بيع') act = `السعر ${num(fmt(h.p))} تحت وقفك ${num(fmt(h.stop))}. قرر اليوم: تبيع، أو تنقل الوقف بوعي${L ? ` (المقترح من آخر ٢٠ جلسة: ${num(fmt(L.stop))})` : ''}.`;
    else if (a.v === 'احتفظ بدون تعزيز') act = `لا تزيد فيه. اخرج لو كسر ${num(fmt(Q(h.code)?.l52))}.`;
    else if (a.tone === 'loss') act = `فكّر تبيع جزء. وقف للباقي عند ${num(fmt(h.stop ?? L?.stop))}.`;
    else act = `احتفظ. وقف عند ${num(fmt(h.stop ?? L?.stop))}${h.target ? ` وهدف ${num(fmt(h.target))}` : L ? ` وهدف ${num(fmt(L.target))}` : ''}.`;
    return `<button class="pl-row" data-act="detail" data-code="${esc(h.code)}"><span class="vchip ${a.tone}">${a.v}</span><div><b>${esc(nameOf(h))}</b><div class="whyline">${act}</div></div></button>`;
  }).join('');
  const picks = bestPicks(4);
  const budget = Math.min(S.cash * (weak ? 0.25 : 0.34), (c.total || S.cash) * 0.25);
  const buys = picks.map((b) => { const n = Math.floor(budget / b.L.entry);
    return `<button class="pl-row" data-act="detail" data-code="${esc(b.a.code)}"><span class="vchip gain">${b.L.near ? 'اشتر الحين' : 'اشتر عند ' + fmt(b.L.entry)}</span><div><b>${esc(Q(b.a.code)?.n || b.a.code)}</b><div class="whyline">${lvlLine(b.L)}${n ? ` · حوالي ${num(n)} سهم` : ''}</div><div class="whyline">${b.why}</div></div></button>`; }).join('');
  return `<section class="plan">
    <div class="pl-h"><h2>خطة اليوم</h2><span class="meta">${dayName} · تتحدث مع كل سعر جديد</span></div>
    <div class="pl-mood ${mood.t}"><b>${mood.s}</b> · تاسي ${pct(td?.pct, 2)} · ${num(ups)} سهم طالع و${num(downs)} نازل<div class="whyline">${mood.d}</div></div>
    ${NOTES.market ? `<div class="an-note">${escN(NOTES.market)}<div class="an-date">أخبار السوق · ${num(NOTES.updated || '')}</div></div>` : ''}
    <h3 class="pl-sub">١. أسهمك</h3>${own || '<div class="whyline">ما عندك أسهم.</div>'}
    <h3 class="pl-sub">٢. فرص الشراء</h3>${S.plan?.approved ? '<div class="whyline">خطتك شغالة: الشراء من سلة الجودة بس، وتلقاه في «خطواتي». الفرص في تبويب «السوق» للتعلّم، مو جزء من خطتك.</div>' : (buys || '<div class="whyline">ما فيه فرصة قوية اليوم. خلك كاش، وهذا قرار بحد ذاته.</div>')}
    <h3 class="pl-sub">قواعد المحلل لليوم</h3>${veteranRules(c, weak)}
    <h3 class="pl-sub">٣. السيولة</h3><div class="whyline">عندك ${num(fmt(S.cash, 0))} ريال. القاعدة: لا تحط أكثر من ${num(fmt(budget, 0))} ريال في سهم واحد${weak ? '، وخل نصف سيولتك على الأقل كاش لين يهدأ السوق' : ''}.</div>
    <div class="an-date">مبنية آلياً من الأرقام وملاحظات الأخبار، مو توصية مرخصة. القرار لك.</div>
  </section>`;
}
/* ═════════ الوضع البسيط (الأساسي) ═════════
   ٣ تبويبات: اليوم، فلوسي، مساعدة — بدون مصطلحات. التفاصيل كلها في «الوضع المتقدم». */
let simple = (() => { try { return localStorage.getItem('mahfazti.mode') !== 'advanced'; } catch { return true; } })();
const SIMPLE_VIEWS = ['today', 'buy', 'money', 'smarket', 'help'];
let smSort = 'best', smLimit = 15;
const ICONS = {
  buy: '<path d="M4 5h16l-6 7.5V19l-4 2v-8.5z"/>',
  ai: '<path d="M21 11.5a8 8 0 0 1-11.6 7.1L4 20l1.4-4.6A8 8 0 1 1 21 11.5z"/><path d="M9 11.5h.01M13 11.5h.01M17 11.5h.01"/>',
  today: '<circle cx="12" cy="12" r="9"/><path d="M8 12.5l2.5 2.5L16 9.5"/>',
  money: '<path d="M3 7a2 2 0 0 1 2-2h13v2"/><rect x="3" y="7" width="18" height="13" rx="2"/><path d="M16 13.5h2"/>',
  help: '<circle cx="12" cy="12" r="9"/><path d="M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.6V14"/><path d="M12 17.5h.01"/>',
  steps: '<path d="M9 6h11M9 12h11M9 18h11"/><path d="M4 6l1 1 2-2M4 12l1 1 2-2M4 18l1 1 2-2"/>',
  home: '<path d="M3 11l9-7 9 7v9a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1z"/>',
  holdings: '<rect x="3" y="7" width="18" height="13" rx="2"/><path d="M8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M3 13h18"/>',
  market: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>',
  smarket: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>',
  watch: '<path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
  learn: '<path d="M4 5a2 2 0 0 1 2-2h13v16H6a2 2 0 0 0-2 2z"/><path d="M4 19V5M8 7h7"/>',
};
function renderTabs() {
  const T = simple ? [['today', 'اليوم'], ['buy', 'وش أشتري'], ['ai', 'اسأل'], ['money', 'فلوسي'], ['smarket', 'السوق']]
    : [['steps', 'خطواتي'], ['home', 'الرئيسية'], ['holdings', 'أسهمي'], ['market', 'السوق'], ['watch', 'المراقبة'], ['learn', 'تعلّم']];
  $('#tabbar').className = 'tabbar' + (simple ? ' simple' : '');
  $('#tabbar').innerHTML = T.map(([v, l]) => `<button ${v === 'ai' ? 'class="tab-ask" data-act="ai"' : `data-v="${v}"`}${v === view ? ' aria-current="page"' : ''}><svg viewBox="0 0 24 24">${ICONS[v]}</svg><span>${l}</span></button>`).join('');
}
function setMode(adv) {
  simple = !adv; try { localStorage.setItem('mahfazti.mode', adv ? 'advanced' : 'simple'); } catch {}
  view = simple ? 'today' : 'steps'; closeSheet(); renderTabs(); render(); window.scrollTo({ top: 0 });
  toast(simple ? 'رجعنا للوضع البسيط' : 'فتحت الوضع المتقدم');
}
/* ═════════ وش أشتري: يدوّر في كل الشركات ويقول اشتر وليش، ولا تشتري وليش ═════════ */
const ABOUT = {
  1010: 'بنك سعودي كبير', 1020: 'بنك سعودي متوسط الحجم', 1050: 'بنك سعودي قوي مع الشركات', 1060: 'من أكبر بنوك السعودية', 1080: 'بنك سعودي قديم', 1120: 'أكبر بنك إسلامي، وأغلب الناس رواتبهم فيه', 1140: 'بنك إسلامي متوسط الحجم', 1150: 'بنك إسلامي كبير', 1180: 'أكبر بنك في السعودية', 1111: 'الشركة اللي تدير سوق الأسهم نفسه', 4084: 'تطبيق وخدمات تداول واستثمار',
  2222: 'أكبر شركة نفط في العالم', 2223: 'تنتج زيوت المحركات', 2010: 'من أكبر شركات البلاستيك والكيماويات', 2020: 'تصنع الأسمدة الزراعية', 2290: 'كيماويات وبلاستيك في ينبع', 2310: 'كيماويات وبلاستيك', 2330: 'كيماويات وبلاستيك', 2350: 'كيماويات وبلاستيك', 2380: 'مصفاة نفط وكيماويات في رابغ', 2060: 'كيماويات وصناعة', 4200: 'محطات بنزين ونقل', 2080: 'توصل غاز الطبخ للبيوت', 2381: 'تحفر آبار النفط والغاز', 2382: 'منصات حفر نفط في البحر', 1211: 'تستخرج الذهب والفوسفات والألمنيوم', 1322: 'تستخرج النحاس والزنك', 2200: 'تصنع أنابيب النفط والغاز', 1320: 'تصنع أنابيب حديد', 1301: 'تصنع أسلاك الحديد', 1304: 'حديد للبناء', 2240: 'مكيفات وهياكل حديد',
  4002: 'مستشفيات', 4004: 'مستشفيات', 4005: 'مستشفيات', 4007: 'مستشفيات', 4009: 'مستشفيات السعودي الألماني', 4013: 'مستشفيات الحبيب', 4163: 'صيدليات الدواء', 4164: 'صيدليات النهدي', 4001: 'سوبرماركت العثيم', 4161: 'سوبرماركت بن داود والدانوب', 4190: 'مكتبات جرير للإلكترونيات والكتب', 4003: 'معارض إكسترا للأجهزة', 4008: 'معارض أدوات منزلية', 4011: 'ذهب ومجوهرات',
  2280: 'ألبان ومخبوزات ودجاج', 2050: 'زيوت وسكر وأغذية', 2270: 'حليب السعودية والآيسكريم', 6010: 'ألبان وزراعة', 6001: 'حلاوة ولحوم ومعمول', 6002: 'مطاعم هرفي', 6004: 'أكل الطائرات والتموين', 6015: 'مطاعم مثل كنتاكي وبيتزا هت', 6050: 'أسماك وروبيان', 6070: 'زيت زيتون وزراعة',
  7010: 'أكبر شركة اتصالات في السعودية', 7020: 'ثاني أكبر شركة اتصالات', 7030: 'شركة اتصالات', 7040: 'اتصالات وإنترنت للشركات', 7200: 'أنظمة تقنية للجهات الحكومية', 7202: 'خدمات تقنية تابعة لاس تي سي', 7203: 'تشغّل أنظمة حكومية مثل أبشر',
  2082: 'محطات كهرباء وتحلية', 2083: 'كهرباء وماء للمدن الصناعية', 5110: 'شركة الكهرباء', 1810: 'سفر وحجوزات', 1820: 'فنادق وترفيه', 1830: 'نوادي وقت اللياقة', 4030: 'سفن تنقل النفط والبضائع', 4031: 'خدمات الطائرات في المطارات', 4040: 'باصات نقل', 4050: 'محطات بنزين', 4263: 'شحن البضائع في المطارات',
  4300: 'تطوير عقاري', 4250: 'فنادق وأبراج جنب الحرم المكي', 4325: 'مشروع مسار في مكة', 4310: 'مشروع عقاري في المدينة المنورة', 4220: 'مدينة الملك عبدالله الاقتصادية', 4321: 'مولات سينومي', 4080: 'محلات ماركات ملابس', 4020: 'عقارات في الرياض', 4090: 'فنادق وعقارات في مكة والمدينة', 4100: 'عقارات في مكة', 4330: 'صندوق يملك عقارات ويوزع إيجارها',
  4280: 'استثمارات الأمير الوليد', 4210: 'صحف وإعلام', 4070: 'إعلانات', 4071: 'لوحات إعلانات الشوارع', 1212: 'أدوية وصناعات', 1213: 'سجاد ومنسوجات', 1214: 'أجهزة منزلية ومكيفات', 2100: 'زراعة وأغذية', 2040: 'سيراميك وأدوات صحية', 2150: 'زجاج', 2190: 'موانئ ومياه', 4142: 'كابلات كهرباء', 1831: 'توفير عمالة وموظفين',
};
function aboutOf(code) { return ABOUT[code] || (/^30/.test(code) ? 'تصنع الإسمنت' : TICK.find((t) => t.code === code)?.sector || ''); }

let scrMemo = null;
function scr() { // نتيجة البحث في كل الشركات، نحسبها مرة لكل تحديث أسعار
  const k = `${M?.updatedAt}|${M?.marketTime}|${liveAt}|${NOTES.updated}|${Object.keys(FUND.f || {}).length}|${S.plan?.basketAt}|${S.plan?.basket}`;
  if (scrMemo?.k === k) return scrMemo;
  const L = coreScreen(), by = Object.fromEntries(L.map((x) => [x.code, x]));
  const basket = S.plan?.approved && S.plan.basket.length ? S.plan.basket : pickBasket(L);
  return (scrMemo = { k, L, by, basket, ok: L.filter((x) => !x.fails.length) });
}
// buy = من الخمسة · spare = نجح بس مو من الخمسة · no = ما نجح · na = بياناته ناقصة
function pickOf(code) { const R = scr(), x = R.by[code]; return R.basket.includes(code) ? 'buy' : !x ? 'na' : x.fails.length ? 'no' : 'spare'; }
const PICK = { buy: ['gain', 'نشتريه'], spare: ['info', 'احتياط'], no: ['loss', 'مو الحين'], na: ['flat', 'بياناته ناقصة'] };
const FAIL_SHORT = { 'توزع أكثر من أرباحها': 'توزع تقريباً كل أرباحها', 'أرباحها أو أخبارها سلبية': 'أرباحها أو أخبارها مو زينة', 'غالية (مكرر فوق ٢٥)': 'سعرها غالي', 'توزيعاتها أقل من ٣٪': 'توزع عليك قليل', 'ما توزع أرباح': 'ما توزع عليك أرباح', 'ما تربح': 'خسرانة', 'متقلبة': 'سعرها متقلب' };
const failShort = (f) => FAIL_SHORT[f] || f;
const bdiN = (v, d = 0) => num(fmt(v, d));

function noWhy(code) {
  const x = scr().by[code], f = FUND.f?.[code], q = Q(code), n = NOTES.notes?.[code]; if (!x) return ['ما عندي أرقام كافية عنها، وما نشتري شي ما نعرفه.'];
  const T = {
    'أرباحها أو أخبارها سلبية': n?.bear?.[0] ? escN(n.bear[0]) : 'أرباحها أو أخبارها الأخيرة مو زينة',
    'أرباحها نازلة بقوة': `أرباحها نقصت ${num(Math.abs((f?.eg || 0) * 100).toFixed(0) + '%')} عن نفس الفترة السنة اللي فاتت`,
    'ما تربح': 'الشركة خسرانة حالياً، يعني ما فيه أرباح تنتظرها',
    'غالية (مكرر فوق ٢٥)': `غالية: تدفع ${bdiN(f?.pe)} ريال مقابل كل ريال تربحه بالسنة`,
    'توزيعاتها أقل من ٣٪': `كل ألف ريال فيها تعطيك ${bdiN((q?.div || 0) / q.p * 1000)} ريال بس بالسنة`,
    'ما توزع أرباح': 'ما توزع عليك أرباح، فما تكسب إلا لو طلع سعرها',
    'توزع أكثر من أرباحها': 'توزع تقريباً كل أرباحها أو أكثر، فممكن تقلل التوزيع',
    'ربحيتها ضعيفة': 'أرباحها قليلة مقارنة بحجم فلوسها',
    'ديونها عالية': 'عليها ديون كثيرة، وهذا يضغط أرباحها',
    'شركة صغيرة': 'شركة صغيرة، وأي خبر يهز سهمها',
    'متقلبة': 'سعرها يطلع وينزل بقوة، ومحفظتك صغيرة ما تتحمل',
  };
  // خسرانة حسب آخر النتائج؟ مكرر الربح القديم ما له معنى
  const losing = /خسار|خسائر/.test(n?.bear?.[0] || '');
  return x.fails.filter((k) => !(losing && k.startsWith('غالية'))).map((k) => T[k] || esc(k));
}
function yesWhy(code) {
  const x = scr().by[code], f = FUND.f?.[code], out = []; if (!x) return out;
  out.push(`تعطيك فلوس وأنت جالس: كل ألف ريال فيها توزع عليك حوالي ${bdiN(x.yl * 1000)} ريال بالسنة`);
  if (f?.eg > 0.05) out.push(`أرباحها زادت ${num((f.eg * 100).toFixed(0) + '%')} عن نفس الفترة السنة اللي فاتت`);
  if (f?.pe > 0) { const s = sectorPE(code); out.push(`سعرها ${s && f.pe <= s ? 'أرخص من شبيهاتها' : 'معقول'}: تدفع ${bdiN(f.pe)} ريال مقابل كل ريال تربحه بالسنة`); }
  if (x.vol < 0.2) out.push('سعرها أهدى من أغلب الأسهم، ما يطلع وينزل بقوة');
  return out.slice(0, 4);
}
function buyRisk(code) {
  const f = FUND.f?.[code], q = Q(code), n = NOTES.notes?.[code], out = [], m = sma(q?.c, 200);
  if (m && q.p < m) out.push('سعرها نازل من شهور وممكن ينزل زيادة، عشان كذا نشتري بالتدريج');
  if (f?.eg < -0.05) out.push(`أرباح آخر فترة نقصت ${num(Math.abs(f.eg * 100).toFixed(0) + '%')}`);
  if (n?.bear?.[0]) out.push(escN(n.bear[0]));
  return out.slice(0, 2);
}
const li = (L, k) => L.map((t) => `<li class="${k}">${t}</li>`).join('');
function whyBlock(code) {
  const v = pickOf(code);
  if (v === 'buy') return `<ul class="wl">${li(yesWhy(code), 'y')}${li(buyRisk(code), 'r')}</ul>`;
  if (v === 'spare') return `<ul class="wl">${li(yesWhy(code).slice(0, 2), 'y')}</ul><div class="s-sub">نجحت في كل الفحوصات، بس الخمس اللي اخترناها أقوى منها، أو عندنا كفاية من نفس قطاعها.</div>`;
  return `<ul class="wl">${li(noWhy(code).slice(0, 4), 'n')}</ul>`;
}

// خطة الشهور الجاية: نفس حساب الخطة، ومعه فلوس الأسهم اللي بنبيعها
function monthsPlan(c) {
  const P = S.plan, R = scr(), ses = session(), on = !!P.approved, buf = (P.buffer ?? 0.1) * c.total + specReserve();
  const left = on && P.month ? P.month.left : P.months || 4; if (!R.basket.length) return { rows: [], sells: 0 };
  const sells = c.H.filter((h) => !R.basket.includes(h.code) && !h.keep && !h.spec).reduce((a, h) => a + (h.value || 0) * (1 - FEE), 0);
  const held = Object.fromEntries(R.basket.map((k) => [k, c.H.find((h) => h.code === k)?.value || 0]));
  let cash = S.cash; const rows = [], m0 = +ses.key.slice(5, 7) - 1;
  for (let i = 0; i < Math.min(left, 6); i++) {
    let items;
    if (i === 0 && on && P.month) items = P.month.picks.map((p) => ({ code: p.code, budget: p.budget, done: p.done }));
    else {
      const amt = Math.max(0, cash - buf) / (left - i), n = amt >= 900 ? 2 : amt >= 250 ? 1 : 0;
      items = [...R.basket].sort((a, b) => held[a] - held[b]).slice(0, n).map((code) => ({ code, budget: amt / n }));
    }
    items.forEach((x) => { x.price = rnd(Q(x.code).p * 1.01, true); x.qty = Math.floor(x.budget / x.price); if (!x.done) { cash -= x.budget; held[x.code] += x.budget; } });
    rows.push({ name: AR_MONTHS[(m0 + i) % 12], now: i === 0, items });
    if (i === 0) cash += sells;
  }
  return { rows, sells };
}

let growAdd = 0, growY = 5, chkQ = '', openPick = null;
const GROW = [['لو السوق ضعيف', -0.04, 'loss'], ['لو السوق عادي', 0.06, 'gold'], ['لو السوق زين', 0.11, 'gain']];
const growTo = (p0, add, r, y) => { const m = Math.pow(1 + r, 1 / 12) - 1; let v = p0; for (let i = 0; i < y * 12; i++) v = v * (1 + m) + add; return v; };
function growCard(c) {
  const p0 = c.total, put = p0 + growAdd * 12 * growY, W = 340, H = 150, n = growY * 4;
  const S3 = GROW.map(([, r]) => Array.from({ length: n + 1 }, (_, i) => growTo(p0, growAdd, r, i / 4)));
  const hi = S3[2][n], lo = Math.min(p0, S3[0][n]) * 0.9, X = (i) => (i / n) * W, Y = (v) => H - 6 - ((v - lo) / (hi - lo)) * (H - 16);
  const path = (a) => a.map((v, i) => (i ? 'L' : 'M') + X(i).toFixed(1) + ' ' + Y(v).toFixed(1)).join('');
  const back = S3[0].map((v, i) => 'L' + X(n - i).toFixed(1) + ' ' + Y(S3[0][n - i]).toFixed(1)).join('');
  return `<section class="grow"><h2>كيف تكبر فلوسك؟</h2>
    <div class="s-sub">جرّب بنفسك: كم تقدر تضيف كل شهر من عندك؟</div>
    <div class="seg">${[0, 100, 300, 500].map((v) => `<button data-act="grow-add" data-n="${v}" aria-pressed="${growAdd === v}">${v ? num(v) : 'ولا شي'}</button>`).join('')}</div>
    <div class="s-sub">وكم سنة تصبر؟</div>
    <div class="seg">${[1, 3, 5, 10].map((v) => `<button data-act="grow-y" data-n="${v}" aria-pressed="${growY === v}">${v === 1 ? 'سنة' : num(v) + (v < 11 ? ' سنين' : ' سنة')}</button>`).join('')}</div>
    <svg viewBox="0 0 ${W} ${H}" direction="ltr" role="img" aria-label="نمو الفلوس حسب حال السوق"><path d="${path(S3[2])}${back}Z" fill="var(--gold)" opacity=".14"/>
      ${S3.map((a, k) => `<path d="${path(a)}" fill="none" stroke="var(--${GROW[k][2]})" stroke-width="${k === 1 ? 3 : 2}" stroke-linecap="round"/>`).join('')}</svg>
    <div class="grow-t">${GROW.map(([l, r, k]) => `<div><span><i style="background:var(--${k})"></i>${l}</span><b>${bdiN(growTo(p0, growAdd, r, growY))} ريال</b></div>`).join('')}
      <div class="put"><span>فلوسك اللي حطيتها أنت</span><b>${bdiN(put)} ريال</b></div></div>
    <div class="s-sub">${growAdd ? 'لاحظ: في السوق العادي، أغلب الزيادة من اللي تضيفه كل شهر، مو من السوق. هذا أقوى شي بيدك.' : 'المبلغ صغير، فالسوق لحاله يكبّره ببطء. لو أضفت ولو ١٠٠ ريال كل شهر يفرق كثير.'} الأرقام افتراض (ينزل ${num('4%')} أو يطلع ${num('6%')} أو ${num('11%')} كل سنة) مو وعد، وفيه سنين السوق ينزل فيها بقوة.</div></section>`;
}

function dotWall(R) {
  return `<div class="wall" role="img" aria-label="من ${TICK.length} شركة اخترنا ${R.basket.length}">${TICK.map((t) => `<i class="${pickOf(t.code)}"></i>`).join('')}</div>
    <div class="wall-k"><span><i class="buy"></i>نشتريها ${num(R.basket.length)}</span><span><i class="spare"></i>احتياط ${num(R.ok.filter((x) => !R.basket.includes(x.code)).length)}</span><span><i class="no"></i>مو الحين ${num(TICK.length - R.ok.length)}</span></div>`;
}
function sieve(R) {
  const G = [['خسرانة، أو أرباحها وأخبارها نازلة', ['ما تربح', 'أرباحها أو أخبارها سلبية', 'أرباحها نازلة بقوة']], ['سعرها غالي', ['غالية (مكرر فوق ٢٥)']], ['ما توزع عليك أرباح كفاية', ['ما توزع أرباح', 'توزيعاتها أقل من ٣٪', 'توزع أكثر من أرباحها']], ['ربحها ضعيف أو ديونها كثيرة', ['ربحيتها ضعيفة', 'ديونها عالية']], ['صغيرة أو سعرها متقلب', ['شركة صغيرة', 'متقلبة']]];
  let L = R.L.slice(); const na = TICK.length - L.length, rows = [];
  for (const [t, F] of G) { const k = L.length; L = L.filter((x) => !x.fails.some((f) => F.includes(f))); rows.push([t, k - L.length]); }
  if (na) rows.push(['ما عندي أرقام كافية عنها', na]);
  return `<details class="s-more" data-key="sieve"><summary>كيف اخترتها؟</summary><div>بدأت بـ ${num(TICK.length)} شركة، وشلت كل شركة:</div>
    ${rows.map(([t, n]) => `<div class="sv"><span>${t}</span><b>${num('−' + n)}</b></div>`).join('')}
    <div class="sv end"><span>اللي نجحت في كل الفحوصات</span><b>${num(R.ok.length)}</b></div>
    <div class="s-sub">وأخذنا أقوى ${num(R.basket.length)} منها، وما نحط أكثر من شركتين من نفس القطاع. أعيد الفحص كل يوم، بس أغيّر الخمس بداية كل شهر عشان ما تضيع فلوسك في عمولات.</div></details>`;
}
function pickRow(code, i, MP, c) {
  const q = Q(code), k = MP.rows.findIndex((r) => r.items.some((x) => x.code === code)), it = MP.rows[k]?.items.find((x) => x.code === code), h = c.H.find((x) => x.code === code);
  const open = (openPick ?? MP.rows[0]?.items[0]?.code ?? scr().basket[0]) === code;
  const when = k === 0 && !it.done ? ['gain', 'هالشهر'] : k > 0 ? ['flat', MP.rows[k].name] : h ? ['flat', 'عندك'] : ['flat', 'بعدين'];
  return `<div class="pk ${open ? 'on' : ''}"><button class="pk-h" data-act="pick-open" data-code="${code}" aria-expanded="${open}"><span class="pk-n"><b>${esc(q.n)}</b><small>${esc(aboutOf(code))}</small></span><span class="vchip ${when[0]}">${when[1]}</span></button>
    ${open ? `<div class="pk-b">
      ${it && it.qty ? `<div class="pk-do"><span>${k === 0 ? (S.plan.approved ? 'اشتر هالشهر' : 'أول شراء') : 'شراء ' + MP.rows[k].name + ' (تقريباً)'}</span><b>${num(it.qty)} سهم بحوالي ${bdiN(it.qty * it.price)} ريال</b></div>` : ''}
      <h4>ليش نشتريها؟</h4><ul class="wl">${li(yesWhy(code), 'y')}</ul>
      <h4>وش ممكن يخرب؟</h4><ul class="wl">${li(buyRisk(code).length ? buyRisk(code) : ['أي سهم ممكن ينزل، حتى القوي'], 'r')}</ul>
      <div class="two">${k === 0 && S.plan.approved && !it.done ? `<button class="btn pri" data-act="go-buy" data-code="${code}">ودني لخطوة الشراء</button>` : `<button class="btn" data-act="alert" data-code="${code}">نبّهني على سعرها</button>`}<button class="btn" data-act="shold" data-code="${code}">الرسم والتفاصيل</button></div></div>` : ''}</div>`;
}
function avoidList(c) {
  const R = scr(), out = new Map(), add = (code, tag) => { if (code && ['no', 'na'].includes(pickOf(code)) && !out.has(code)) out.set(code, tag); };
  c.H.forEach((h) => !h.spec && add(h.code, 'عندك'));
  [...R.L].filter((x) => x.fails.length).sort((a, b) => (dayChg(Q(b.code))?.pct ?? -99) - (dayChg(Q(a.code))?.pct ?? -99)).slice(0, 2).forEach((x) => { const d = dayChg(Q(x.code))?.pct; if (d > 1) add(x.code, `طالع ${num(d.toFixed(1) + '%')}`); });
  S.watch.forEach((w) => add(w.code, 'تراقبه'));
  ['2010', '7203', '1211', '4013', '2280', '5110'].forEach((x) => add(x, 'مشهورة'));
  return [...out].slice(0, 7);
}
function noRow([code, tag]) {
  return `<button class="no-r" data-act="shold" data-code="${code}"><span class="no-t"><b>${esc(Q(code)?.n || code)}</b><small>${tag}</small></span><ul class="wl">${li(noWhy(code).slice(0, 2), 'n')}</ul></button>`;
}
function chkOut() {
  const x = chkQ.trim(); if (!x) return '';
  const L = TICK.filter((t) => t.name.includes(x) || t.code.startsWith(x)).slice(0, 4);
  return L.map((t) => { const v = PICK[pickOf(t.code)]; return `<div class="chk"><div class="chk-h"><b>${esc(t.name)}</b><span class="vchip ${v[0]}">${v[1]}</span></div><div class="s-sub">${esc(aboutOf(t.code))}</div>${whyBlock(t.code)}<button class="linkbtn" data-act="shold" data-code="${t.code}">كل التفاصيل</button></div>`; }).join('')
    || '<div class="s-sub">ما لقيتها. جرّب جزء من اسمها أو رمزها.</div>';
}
function vBuy() {
  if (!FUND.f || !M) return '<div class="loading"><span class="spin"></span> أدوّر في الشركات…</div>';
  const c = calc(), R = scr(), on = !!S.plan?.approved; if (on) syncPlan(); const MP = monthsPlan(c);
  const yl = R.basket.reduce((a, k) => a + (R.by[k]?.yl || 0), 0) / (R.basket.length || 1);
  return `<section class="find"><h2>دوّرت لك في ${num(TICK.length)} شركة، واخترت ${num(R.basket.length)}</h2>${dotWall(R)}</section>
    <section class="blk"><h2>اشتر هذي</h2><div class="s-sub">شركات تربح وتوزع عليك أرباح. مع بعض توزع حوالي ${num((yl * 100).toFixed(1) + '%')} بالسنة.</div>
      <div class="panel">${R.basket.map((k, i) => pickRow(k, i, MP, c)).join('')}</div>${sieve(R)}</section>
    <section class="blk"><h2>متى تشتري وبكم؟</h2>
      <ol class="tl">${MP.rows.map((r) => `<li class="${r.now ? 'now' : ''}"><b>${r.name}</b><div>${r.items.length ? r.items.map((x) => `${esc(Q(x.code).n)} ${x.done ? '<span class="up-t">اشتريتها ✓</span>' : `بحوالي ${bdiN(x.budget)} ريال`}`).join('<br>') : 'نوفر، المبلغ ما يكفي'}</div></li>`).join('')}</ol>
      <div class="s-sub">نشتري شهر شهر عشان لو نزل السوق نشتري أرخص. ونخلي ${bdiN((S.plan.buffer ?? 0.1) * c.total)} ريال كاش احتياط.${MP.sells > 50 ? ` وحسبت معها حوالي ${bdiN(MP.sells)} ريال من بيع أسهمك الضعيفة.` : ''} الشهور الجاية تقريبية وتتحدث مع الأسعار.</div>
      ${on ? '' : '<button class="btn pri block big" data-act="approve-plan">تمام، ابدأ الخطة</button>'}</section>
    <section class="blk"><h2>لا تشتري هذي الحين</h2><div class="s-sub">مو معناها شركات سيئة، بس مو مناسبة لفلوسك الحين.</div>
      <div class="panel">${avoidList(c).map(noRow).join('')}</div></section>
    <section class="blk"><h2>في بالك شركة ثانية؟</h2><input id="chkQ" class="big-in" type="search" placeholder="اكتب اسمها وأقول لك تشتريها أو لا" value="${esc(chkQ)}" autocomplete="off"><div id="chkOut">${chkOut()}</div></section>
    ${growCard(c)}${foot()}`;
}

const KIND = { 'بنوك ومالية': 'بنك', 'اتصالات وتقنية': 'شركة اتصالات', 'طاقة ومواد': 'شركة طاقة', 'إسمنت': 'شركة إسمنت' };
function plainKind(code) { const k = KIND[TICK.find((t) => t.code === code)?.sector] || 'شركة'; return k === 'بنك' ? 'بنك كبير ومستقر' : k + ' كبيرة ومستقرة'; }
function dayWord(p, live) { if (p == null || Math.abs(p) < 0.05) return 'ما تحرك'; return `${p > 0 ? 'طلع' : 'نزل'} ${live ? 'اليوم' : 'آخر جلسة'} ${num(Math.abs(p).toFixed(1) + '%')}`; }
function moneyCard(c, label) {
  const ses = session(); const when = ses.live ? 'اليوم' : 'آخر جلسة';
  const d = c.day;
  return `<section class="s-money"><div class="s-lbl">${label}</div>
    <div class="s-total">${fmt(c.total, 0)} <span class="cur">ريال</span></div>
    <div class="s-line">${Math.abs(d) < 0.5 ? `${when}: ما تغيّرت تقريباً` : d > 0 ? `<span class="up-t">${when}: زادت ${num(fmt(d, 0))} ريال ▲</span>` : `<span class="down-t">${when}: نقصت ${num(fmt(-d, 0))} ريال ▼</span>`}</div>
    <div class="s-line s-muted">منها ${num(fmt(S.cash, 0))} ريال كاش جاهز${c.income ? ` · توزيعات متوقعة ~${num(fmt(c.income, 0))} ريال بالسنة` : ''}</div></section>`;
}
function orderForm(s) {
  return `<div class="oform">
    <div class="of-h">انقلها كذا في نموذج الأمر بالأهلي تداول</div>
    <div class="of-row"><span>شراء أو بيع</span><b class="of-side ${s.side}">${s.side === 'buy' ? 'شراء' : 'بيع'}</b></div>
    <div class="of-row"><span>اسم الشركة</span><b>${esc(Q(s.code)?.n || s.code)} <button class="of-copy sm" data-act="copy-val" data-val="${s.code}">${s.code}<i>نسخ</i></button></b></div>
    <div class="of-row"><span>نوع الأمر</span><b>سعر محدد</b></div>
    <div class="of-row"><span>الكمية</span><button class="of-copy" data-act="copy-val" data-val="${s.qty}">${s.qty}<i>نسخ</i></button></div>
    <div class="of-row"><span>السعر</span><button class="of-copy" data-act="copy-val" data-val="${s.price}">${fmt(s.price)}<i>نسخ</i></button></div>
    <div class="of-send">وبعدها اضغط «إرسال» وأكّد ✓</div>
  </div>`;
}
let openStep = null; // الخطوة المفتوحة: إذا ما اختار، أول خطوة باقية
function simpleStep(s, i, open = true) {
  const P = s.plain || { title: s.title, why: s.why };
  let btns = '';
  if (s.kind === 'check') btns = `<button class="btn pri big" data-act="step-ok" data-id="${s.id}">✓ تأكدت</button>`;
  else if (s.kind === 'confirm') btns = `<button class="btn pri big" data-act="s-done" data-id="${s.id}">✓ إيه انباعت</button><button class="btn" data-act="step-skip" data-id="${s.id}">لا، للحين</button>`;
  else if (s.resting) btns = `<button class="btn pri big" data-act="step-placed" data-id="${s.id}">✓ حطيت الطلب</button><button class="btn" data-act="s-done" data-id="${s.id}">انباعت على طول</button>`;
  else if (s.kind === 'order') btns = `<button class="btn pri big" data-act="s-done" data-id="${s.id}">✓ سويتها</button><button class="btn" data-act="step-skip" data-id="${s.id}">ما قدرت اليوم</button>`;
  const n = s.kind === 'wait' ? '⏳' : num(i + 1);
  if (!open && s.kind === 'wait') return `<div class="s-step s-fold"><span class="s-step-n">⏳</span><span class="s-fold-t"><b>${P.title}</b><small>${P.why}</small></span></div>`;
  if (!open) return `<button class="s-step s-fold ${s.tone}" data-act="step-open" data-id="${s.id}" aria-expanded="false">
    <span class="s-step-n">${n}</span><span class="s-fold-t"><b>${P.title}</b>${s.kind === 'order' ? `<small>${num(s.qty)} سهم بسعر ${num(fmt(s.price))}</small>` : ''}</span><span class="s-fold-a">افتح</span></button>`;
  return `<article class="s-step ${s.tone}" data-key="${s.id}">
    <div class="s-step-top"><span class="s-step-n">${n}</span><h3>${P.title}</h3></div>
    <div class="s-why">${P.why}</div>
    ${s.kind === 'order' ? orderForm(s) + `<div class="s-tip">💡 ${s.side === 'buy' ? 'هذا أغلى سعر نقبله، وغالباً بتشتري بأرخص منه.' : 'هذا أرخص سعر نقبله، وغالباً بتبيع بأغلى منه.'} حط الطلب بعد الساعة ١٠:١٥ الصبح.</div>` : ''}
    ${s.tm ? `<div class="s-tip tm-line">${s.tm}</div>` : ''}
    ${stepDetails(s)}
    ${btns ? `<div class="s-btns">${btns}</div>` : ''}
    ${s.exit ? `<button class="linkbtn" data-act="keep-holding" data-code="${s.code}">ما أبي أبيعه</button>` : ''}
    ${askBtn(`اشرح لي الخطوة رقم ${i + 1} («${strip(P.title)}») بكلام بسيط: ليش أسويها، وكيف أنفذها بالضبط في الأهلي تداول؟`)}
  </article>`;
}
const PLAIN_CL = ['سعرها معقول مقارنة بشبيهاتها', 'تربح كويس من فلوس مساهمينها', 'أرباحها تزيد', 'ديونها قليلة', 'توزع أرباح وتقدر تستمر فيها', 'سعرها صاعد على المدى الطويل', 'المحللين يتوقعون لها صعود'];
const PLAIN_NO = ['سعرها غالي مقارنة بشبيهاتها', 'ربحها ضعيف مقارنة بفلوس مساهمينها', 'أرباحها تنقص', 'ديونها عالية', 'توزيعاتها ضعيفة أو ما تقدر تستمر فيها', 'سعرها نازل على المدى الطويل', 'المحللين يتوقعون سعرها ينزل'];
// سبب التقييم بكلام بسيط: أهم شي لها وأهم شي عليها
function plainWhy(b) {
  const C = b?.a?.CL?.C; if (!C) return '';
  const pick = (ok, T, n) => [5, 2, 0, 3, 4, 1, 6].filter((i) => C[i]?.ok === ok).slice(0, n).map((i) => (i === 0 && C[0].val === 'خسرانة' ? 'الشركة خسرانة حالياً' : T[i]));
  const g = pick(1, PLAIN_CL, 2), r = pick(-1, PLAIN_NO, 2);
  return `${g.length ? `<div class="pw"><i class="up-t">✓</i> ${g.join('، ')}</div>` : ''}${r.length ? `<div class="pw"><i class="down-t">✗</i> ${r.join('، ')}</div>` : ''}`;
}
function rowWhy(code, b) {
  const x = scr().by[code], v = pickOf(code); if (v === 'na') return 'أرقامها ناقصة';
  if (v === 'no') return `<div class="pw"><i class="down-t">✗</i> ${x.fails.slice(0, 2).map(failShort).join('، ')}</div>`;
  return plainWhy(b);
}
function plainVerdict(b) { return !b || b.own ? null : PICK[pickOf(b.a.code)]; }
function planRole(code) {
  const P = S.plan, h = S.holdings.find((x) => x.code === code); if (!P?.approved) return null;
  if (h?.spec) return ['warn', 'مضاربة'];
  if (P.basket.includes(code)) return ['gain', h ? 'من سلّتك: نجمع فيه' : 'من سلّتك'];
  if (h?.keep) return ['warn', 'تركته برا الخطة'];
  if (h) return ['loss', 'بنبيعه'];
  return null;
}
function breadth() {
  const all = TICK.map((t) => Q(t.code)).filter(Boolean);
  return { ups: all.filter((q) => (dayChg(q)?.pct ?? 0) > 0).length, downs: all.filter((q) => (dayChg(q)?.pct ?? 0) < 0).length };
}
function marketMini(ses) {
  const { ups, downs } = breadth(), t = Q('TASI'), d = dayChg(t)?.pct ?? 0;
  const w = Math.abs(d) < 0.15 ? 'شبه ثابت' : `${d > 0 ? 'طالع' : 'نازل'} ${Math.abs(d) < 0.8 ? 'شوي' : 'بقوة'}`;
  return `<details class="panel mini" data-key="mkt"><summary><span><b>السوق ${ses.live ? 'اليوم' : 'آخر جلسة'} ${w}</b><small>${num(ups)} سهم طلع و${num(downs)} نزل. ${d < -0.15 ? 'عادي، ما نغيّر الخطة' : 'خطتك ماشية زي ما هي'}</small></span>${pct(d, 2)}</summary>
    ${NOTES.market ? `<div>${escN(NOTES.market)}</div><div class="an-date">أخبار ${num(NOTES.updated || '')}</div>` : ''}<button class="linkbtn" data-v="smarket">شوف السوق كامل</button></details>`;
}
function marketCard(full) {
  const { ups, downs } = breadth(); const t = Q('TASI'), td = dayChg(t), ses = session();
  const weak = downs > ups * 1.5, strong = ups > downs * 1.5;
  const mood = weak ? 'أغلب الأسهم نازلة. عادي، خطتك ما تتأثر: نشتري شوي كل شهر، وما نبيع شركات السلة عشان نزلت.' : strong ? 'أغلب الأسهم طالعة. لا تتحمس وتشتري برا الخطة.' : 'السوق هادي، لا طلوع قوي ولا نزول قوي.';
  return `<section class="s-card s-mkt"><div class="s-mkt-top"><b>📊 السوق ${ses.live ? 'اليوم' : 'آخر جلسة'}</b>${t ? `<span class="chg ${dir(td?.pct)}">${pct(td?.pct, 2)}</span>` : ''}</div>
    <div>المؤشر العام (تاسي): <b>${num(fmt(t?.p, 0))}</b> · ${num(ups)} سهم طلع و${num(downs)} نزل</div>
    <div class="s-sub">${mood}</div>
    ${NOTES.market ? `<div class="s-news">📰 ${escN(NOTES.market)}<div class="an-date">أخبار ${num(NOTES.updated || '')}</div></div>` : ''}
    ${full ? '' : '<button class="linkbtn" data-v="smarket">شوف السوق كامل ←</button>'}
  </section>`;
}
function plainAnalysis(code, compact) {
  const a = analyze(code); if (!a) return '';
  const b = buyView(code), pv = plainVerdict(b), CL = a.CL;
  const li = (L) => L.map((x) => `<li>${escN(x)}</li>`).join('') || '<li>ما فيه سبب واضح حالياً</li>';
  return `<div class="pa">
    ${!compact && pv ? `<div class="pa-v"><span class="vchip ${pv[0]}">${pv[1]}</span>${whyBlock(code)}<details class="s-nums"><summary>بالأرقام</summary><div class="s-sub">${b.why}</div></details></div>` : ''}
    <div class="bb"><div class="bb-col up"><b>↑ ليش ممكن يطلع</b><ul>${li(a.bull.slice(0, compact ? 2 : 4))}</ul></div>
      <div class="bb-col down"><b>↓ ليش ممكن ينزل</b><ul>${li(a.bear.slice(0, compact ? 2 : 4))}</ul></div></div>
    ${CL ? (compact ? `<div class="s-sub">فحص الشركة: نجحت في ${num(CL.pass)} من ${num(CL.known)} فحوصات</div>`
      : `<div class="pa-cl"><b>فحص الشركة: نجحت في ${num(CL.pass)} من ${num(CL.known)}</b>${CL.C.map((c, i) => `<div class="pa-row"><span class="ck ${c.ok === 1 ? 'up' : c.ok === -1 ? 'down' : 'flat'}">${c.ok === 1 ? '✓' : c.ok === -1 ? '✗' : '–'}</span><span>${PLAIN_CL[i]}</span><small>${escN(c.val)}</small></div>`).join('')}</div>`) : ''}
    ${a.note?.watch ? `<div class="watchbox"><b>وش يحسم:</b> ${escN(a.note.watch)}</div>` : ''}
    ${a.note && !compact ? `<div class="an-note">📰 ${escN(a.note.text)}<div class="an-date">${num(NOTES.updated || '')}</div></div>` : ''}
  </div>`;
}
function chartLines(code) {
  const h = S.holdings.find((x) => x.code === code), E = S.plan?.exits?.[code], L = [];
  if (h) L.push({ v: h.cost, col: 'var(--faint)' });
  if (E) { L.push({ v: E.sellAt, col: 'var(--gain)' }); L.push({ v: E.floor, col: 'var(--loss)' }); }
  if (h?.stop) L.push({ v: h.stop, col: 'var(--loss)' });
  return L;
}
function stepDetails(s) {
  if (!['order', 'confirm'].includes(s.kind)) return '';
  const q = Q(s.code), h = calc().H.find((x) => x.code === s.code), E = S.plan.exits?.[s.code];
  const rows = [];
  if (q) rows.push(['سعرها آخر شي', fmt(q.p)]);
  if (h) { rows.push(['متوسط شرايك', fmt(h.cost)]); rows.push([h.pnl >= 0 ? 'ربحك الحين' : 'خسارتك الحين', fmt(Math.abs(h.pnl), 0) + ' ريال']); }
  if (E && s.exit) { rows.push(['سعر البيع اللي نبيه', fmt(E.sellAt)]); rows.push(['نطلع فوراً لو نزل تحت', fmt(E.floor)]); }
  if (s.side === 'buy' && q?.div) rows.push(['توزيعاتها لك بالسنة', '~' + fmt(s.qty * q.div, 0) + ' ريال']);
  return `<details class="s-more"><summary>ليش؟ التفاصيل</summary>
    <div class="kv">${rows.map(([k, v]) => `<div class="cell"><div class="k">${k}</div><div class="v">${v}</div></div>`).join('')}</div>
    ${plainAnalysis(s.code, true)}
    ${q?.c ? `<div class="chart">${bigChart(q, 130, chartLines(s.code))}</div>` : ''}
    <button class="linkbtn" data-act="shold" data-code="${s.code}">كل التحليل ←</button>
  </details>`;
}
function vSMarket() {
  const sectors = [...new Set(TICK.map((t) => t.sector))];
  let L = TICK.map((t) => ({ ...t, q: Q(t.code) })).filter((t) => t.q);
  if (mktSector) L = L.filter((t) => t.sector === mktSector);
  if (mktQuery) { const x = mktQuery.trim(); L = L.filter((t) => t.name.includes(x) || t.code.startsWith(x)); }
  const BV = {}; L.forEach((t) => (BV[t.code] = buyView(t.code)));
  const rank = (t) => ({ buy: 0, spare: 100, no: 200, na: 300 }[pickOf(t.code)] - (scr().by[t.code]?.sc || 0));
  const key = { best: rank, up: (t) => -(dayChg(t.q)?.pct ?? -999), down: (t) => (dayChg(t.q)?.pct ?? 999), yld: (t) => -((t.q.div || 0) / t.q.p) }[smSort];
  L.sort((a, b) => key(a) - key(b));
  const secStats = sectors.map((sec) => { const qs = TICK.filter((t) => t.sector === sec).map((t) => Q(t.code)).filter(Boolean);
    return { sec, ch: qs.length ? qs.reduce((a, q) => a + (dayChg(q)?.pct ?? 0), 0) / qs.length : 0, n: qs.length }; });
  const heat = (ch) => { const k = Math.round((Math.min(Math.abs(ch) / 3, 1) * 0.85 + 0.15) * 60); return `background:color-mix(in srgb,var(--${ch >= 0 ? 'gain' : 'loss'}) ${k}%,var(--surface))`; };
  const line = (t) => { const b = BV[t.code] || buyView(t.code), pv = plainVerdict(b), r = planRole(t.code);
    const chip = r ? `<span class="vchip ${r[0]}">${r[1]}</span>` : pv ? `<span class="vchip ${pv[0]}">${pv[1]}</span>` : '';
    return `<div class="buyline">${chip}</div>${b ? `<div class="whyline">${rowWhy(t.code, b)}</div>` : ''}`; };
  const W = S.watch.map((w) => ({ code: w.code, name: Q(w.code)?.n || w.name || w.code, q: Q(w.code) })).filter((w) => w.q);
  return `${marketCard(true)}
    ${S.plan?.approved ? '<div class="s-sub" style="padding:0 4px">خطتك تشتري من سلّتك بس. هذي الصفحة عشان تعرف وش يصير في السوق.</div>' : ''}
    <section class="sec"><div class="sec-h"><h2>القطاعات</h2><span class="meta">اضغط على قطاع</span></div>
      <div class="heat">${secStats.map((x) => `<button class="tile" data-act="sector" data-k="${esc(x.sec)}" style="${heat(x.ch)}" aria-pressed="${mktSector === x.sec}"><span>${esc(x.sec)}</span><b>${pct(x.ch, 2)}</b><small>${num(x.n)} سهم</small></button>`).join('')}</div></section>
    ${W.length ? `<section class="sec"><div class="sec-h"><h2>👀 اللي تراقبها</h2></div><div class="list">${W.map((w) => row(w.code, w.name, w.q, null, line(w)).replace('data-act="detail"', 'data-act="shold"')).join('')}</div></section>` : ''}
    <section class="sec"><div class="sec-h"><h2>كل الأسهم</h2><span class="meta">${num(L.length)} سهم</span></div>
      <label class="search"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg><input id="mktSearch" type="search" placeholder="ابحث باسم الشركة أو الرمز" value="${esc(mktQuery)}" autocomplete="off"></label>
      <div class="chips">${[['best', 'الأفضل'], ['up', 'الطالعة اليوم'], ['down', 'النازلة اليوم'], ['yld', 'أعلى توزيعات']].map(([k, l]) => `<button class="chip" data-act="smsort" data-k="${k}" aria-pressed="${smSort === k}">${l}</button>`).join('')}${mktSector ? `<button class="chip" data-act="sector" data-k="" aria-pressed="true">✕ ${esc(mktSector)}</button>` : ''}</div>
      <div class="list">${L.slice(0, smLimit).map((t) => row(t.code, t.name, t.q, null, line(t)).replace('data-act="detail"', 'data-act="shold"')).join('') || '<div class="calm">ما فيه نتائج</div>'}</div>
      ${L.length > smLimit ? `<button class="btn block" data-act="smmore">اعرض أكثر (باقي ${num(L.length - smLimit)})</button>` : ''}
    </section>
    <div class="note">«نشتريه» من شركاتنا الخمس. «احتياط» نجح بس مو من الخمس. «مو الحين» ما نجح في الفحص. قراءة آلية من الأرقام والأخبار، مو وعد بربح.</div>${foot()}`;
}
function simpleIntro(c) {
  const B = pickBasket(coreScreen()); const deploy = Math.max(0, S.cash - 0.1 * c.total);
  return `<section class="s-card s-intro">
    <h2>خلني أمسك عنك 🤝</h2>
    <div class="s-sub">كل يوم أقول لك وش تسوي بالضبط، وأنت بس تنفّذ في الأهلي تداول.</div>
    <div class="s-points">
      <div><span>🧺</span><div><b>نجمع فلوسك في ٥ شركات كبيرة ومستقرة</b><br>${B.map((code) => esc(Q(code)?.n || code)).join('، ')}. كلها توزع أرباح كل سنة.</div></div>
      <div><span>📅</span><div><b>نشتري مرة كل شهر بمبلغ ثابت</b><br>حوالي ${num(fmt(deploy / 4, 0))} ريال بالشهر. ما نحاول نخمّن متى السوق يطلع أو ينزل.</div></div>
      <div><span>🧹</span><div><b>أسهمك الضعيفة نبيعها بهدوء</b><br>خلال أسبوعين، وبسعر أعلى من سعرها اليوم إذا قدرنا.</div></div>
      <div><span>🛡️</span><div><b>نخلي ١٠٪ من فلوسك كاش دايم</b><br>ولا تحط فلوس تحتاجها خلال سنة.</div></div>
    </div>
    <div class="s-warn">⚠️ ما فيه ربح مضمون. فيه شهور بتشوف فلوسك نازلة، وهذا طبيعي. هذي خطة سنين.</div>
    <button class="btn pri block big" data-act="approve-plan">تمام، ابدأ</button>
    <button class="linkbtn" data-act="rules-full">اقرأ القواعد كاملة</button>
  </section>`;
}
function vToday() {
  const c = calc(), P = S.plan, ses = session();
  if (!S.holdings.length && !S.cash) return `<section class="s-head"><h2>أهلاً 👋</h2><div class="s-sub">أول شي نحمّل محفظتك. أسهل طريقة: صوّرها.</div></section>${scanCard()}<div class="s-sub or">أو</div>${vaultCard()}<button class="btn block" data-act="ai">🤖 عندي سؤال قبل</button>`;
  const hr = new Date(Date.now() + 3 * 3600e3).getUTCHours();
  const top = moneyCard(c, `${hr < 12 ? 'صباح الخير' : 'مساء الخير'} · فلوسك كلها`);
  if (!P.approved) return moveCard() + top + firedCard() + simpleIntro(c) + marketMini(session()) + alertsEntry();
  syncPlan();
  const steps = planSteps(c), act = steps.filter((x) => x.kind !== 'wait');
  const cur = act.some((x) => x.id === openStep) ? openStep : act[0]?.id;
  const stale = M?.marketTime && Date.now() / 1000 - M.marketTime > 4 * 86400;
  const curS = act.find((x) => x.id === cur), rest = steps.filter((x) => x !== curS);
  const wait = act.length ? '' : `<div class="s-calm"><b>ارتاح، ما عليك شي اليوم</b><div>${rest.length ? 'طلباتك محطوطة وننتظرها تتنفذ.' : 'إذا صار شي بقول لك الساعة ١٠ الصبح.'}</div></div>`;
  return `${moveCard()}${top}
    ${stale ? '<div class="s-warn">⚠️ الأسعار عندي قديمة. لا تنفّذ شي لين تتحدث (اضغط ↻ فوق).</div>' : ''}
    ${firedCard()}
    <section class="blk"><div class="do-h"><h2>${act.length ? 'وش تسوي الحين؟' : 'خلصت خطواتك ✓'}</h2>${act.length > 1 ? `<span>باقي ${num(act.length)} خطوات</span>` : ''}</div>
      <div class="s-sub">${ses.live ? 'السوق مفتوح الحين' : `تسويها ${ses.label} بعد الساعة ١٠:١٥ الصبح`}</div>
      ${curS ? simpleStep(curS, act.indexOf(curS)) : wait}
      ${rest.length ? `<div class="panel later">${act.length > 1 ? '<div class="later-h">وبعدها</div>' : ''}${rest.map((x) => simpleStep(x, act.indexOf(x), false)).join('')}</div>` : ''}</section>
    <button class="panel ask-why" data-v="buy"><span><b>ليش هذي الشركات بالذات؟</b><small>دوّرت لك في ${num(TICK.length)} شركة. شوف وش نشتري ووش لا، وليش</small></span></button>
    ${marketMini(ses)}
    ${specCard(c)}
    ${alertsEntry()}
    ${foot()}`;
}
function vMoney() {
  const c = calc(), P = S.plan;
  if (!S.holdings.length && !S.cash) return scanCard() + vaultCard();
  const role = (h) => !P.approved ? null : h.spec ? ['warn', 'مضاربة'] : P.basket.includes(h.code) ? ['gain', 'نجمع فيه'] : h.keep ? ['warn', 'تركته'] : ['loss', 'بنبيعه'];
  const live = session().live; const scr = P.approved ? coreScreen() : [];
  return `${moneyCard(c, 'فلوسك كلها')}
    ${scanCard()}
    <div class="s-cards">
      <div class="s-card s-cash"><div><b>💵 كاش جاهز</b><div class="s-sub">فلوس في حسابك ما استخدمناها للحين</div></div><div class="s-amt">${fmt(S.cash, 0)}</div></div>
      ${c.H.sort((a, b) => b.value - a.value).map((h) => { const r = role(h); const E = P.exits?.[h.code];
        const tr = h.spec ? (P.spec?.trades || []).find((x) => x.code === h.code && x.status === 'open') : null;
        const plan = !P.approved ? '' : h.stop != null && h.p <= h.stop && !h.spec ? `نزل تحت حد الأمان ${num(fmt(h.stop))}، فنبيعه الجلسة الجاية. الخطوة جاهزة في «اليوم».` : tr ? `مضاربة: الهدف ${num(fmt(tr.target))} · نبيع لو نزل تحت ${num(fmt(tr.stop))}.` : P.basket.includes(h.code) ? 'ما نبيعه عشان نزل. نجمع فيه كل شهر على المدى الطويل.'
          : h.keep ? 'تركته برا الخطة، فما بطلب منك تبيعه.' : E ? `نبيعه بهدوء: معروض بـ ${num(fmt(E.sellAt))}، ونطلع فوراً لو نزل تحت ${num(fmt(E.floor))}.` : h.stop != null ? `حد الأمان: لو نزل تحت ${num(fmt(h.stop))} نبيعه.` : '';
        return `<button class="s-card s-hold" data-act="shold" data-code="${h.code}">
        <div class="s-hold-top"><b>${esc(nameOf(h))}</b>${r ? `<span class="vchip ${r[0]}">${r[1]}</span>` : ''}</div>
        <div class="s-hold-grid">
          <div><span>عندك</span><b>${num(h.qty)} سهم</b></div><div><span>سعره الحين</span><b>${num(fmt(h.p))}</b></div>
          <div><span>متوسط شرايك</span><b>${num(fmt(h.cost))}</b></div><div><span>قيمتها</span><b>${num(fmt(h.value, 0))} ريال</b></div>
        </div>
        <div class="s-hold-row">${h.pnl >= 0 ? `<span class="up-t">ربحان ${num(fmt(h.pnl, 0))} ريال (${pct(h.pnlPct)})</span>` : `<span class="down-t">خسران ${num(fmt(-h.pnl, 0))} ريال (${pct(h.pnlPct)})</span>`}<span class="s-sub">${dayWord(h.dayPct, live)}</span></div>
        ${h.income ? `<div class="s-sub">💰 توزيعاته لك: حوالي ${num(fmt(h.income, 0))} ريال بالسنة</div>` : ''}
        ${plan ? `<div class="s-plan">📌 ${plan}</div>` : ''}
        <div class="s-tapmore">اضغط للتحليل والرسم ←</div>
      </button>`; }).join('')}
    </div>
    ${P.approved ? `<section class="s-card"><h2>🧺 سلّتك: الشركات الخمس</h2><div class="s-sub">هذي اللي نشتري منها شوي كل شهر.</div>
      ${P.basket.map((code) => { const x = scr.find((o) => o.code === code); const h = c.H.find((y) => y.code === code);
        return `<div class="s-bask"><div><b>${esc(Q(code)?.n || code)}</b><div class="s-sub">${plainKind(code)} · توزع ${num(((x?.yl || 0) * 100).toFixed(1) + '%')} بالسنة</div></div><span class="vchip ${h ? 'gain' : 'warn'}">${h ? 'عندك' : 'بالدور'}</span></div>`; }).join('')}
    </section>` : ''}
    ${histCard()}${foot()}`;
}
function shHold(st) {
  const code = st.code, q = Q(code), h = calc().H.find((x) => x.code === code), P = S.plan, E = P.exits?.[code];
  if (!q) return `<div class="sh-h"><h2>${esc(code)}</h2><button class="btn ghost" data-act="close">إغلاق</button></div><div class="s-sub">ما عندي أسعار لهذا السهم.</div>`;
  const inB = P.basket?.includes(code), r = planRole(code), d = dayChg(q), watched = S.watch.some((w) => w.code === code);
  const say = !P.approved ? 'لما تبدأ الخطة بقول لك وش نسوي فيه.' : inB ? 'هذا من سلّتك. نجمع فيه على المدى الطويل، وما نبيعه عشان نزل.'
    : h?.stop != null && h.p <= h.stop ? `نزل تحت حد الأمان ${num(fmt(h.stop))}، فنبيعه الجلسة الجاية. الخطوة جاهزة في «اليوم».` : h?.keep ? 'طلّعته من الخطة، فما راح أطلب منك تبيعه.' : h ? `أرقام هالشركة ضعيفة (${esc(failsOf(code)[0] || '')})، فالخطة تبيعه بهدوء.${E ? ` معروض بـ ${num(fmt(E.sellAt))}، ونطلع فوراً لو نزل تحت ${num(fmt(E.floor))}.` : ''}` : 'مو من سلّتك، فالخطة ما تشتريه.';
  const bars = st.bars || 130; const yl = q.div && q.p ? q.div / q.p * 100 : null;
  return `<div class="sh-h"><div><h2>${esc(q.n || code)}</h2><div class="code">${code} · ${esc(TICK.find((t) => t.code === code)?.sector || '')}</div></div>
      <div style="text-align:left"><div class="p">${fmt(q.p)}</div><span class="chg ${dir(d?.pct)}">${pct(d?.pct, 2)}</span></div></div>
    ${h ? `<div class="kv"><div class="cell"><div class="k">عندك</div><div class="v">${num(h.qty)} سهم</div></div><div class="cell"><div class="k">متوسط شرايك</div><div class="v">${fmt(h.cost)}</div></div>
      <div class="cell"><div class="k">قيمتها</div><div class="v">${fmt(h.value, 0)} ريال</div></div><div class="cell"><div class="k">${h.pnl >= 0 ? 'ربحك' : 'خسارتك'}</div><div class="v ${h.pnl >= 0 ? 'up' : 'down'}-t">${fmt(Math.abs(h.pnl), 0)} ريال (${pct(h.pnlPct)})</div></div></div>` : ''}
    ${P.approved ? `<div class="s-card"><div class="s-mkt-top"><b>📌 وش الخطة فيه؟</b>${r ? `<span class="vchip ${r[0]}">${r[1]}</span>` : ''}</div><div>${say}</div></div>` : ''}
    ${chartBlock(code, st, chartLines(code))}
    <div class="s-sub">${h ? '┅ رمادي: متوسط شرايك · ' : ''}${E ? '┅ أخضر: سعر البيع اللي نبيه · ┅ أحمر: نطلع لو نزل تحته · ' : ''}┅ ذهبي: متوسط سعره آخر ٥٠ يوم</div>
    <div class="kv">
      <div class="cell"><div class="k">أعلى سعر بالسنة</div><div class="v">${fmt(q.h52)}</div></div><div class="cell"><div class="k">أدنى سعر بالسنة</div><div class="v">${fmt(q.l52)}</div></div>
      <div class="cell"><div class="k">آخر شهر / ٣ أشهر</div><div class="v"><span class="${dir(perf(q, 21))}-t">${pct(perf(q, 21))}</span> / <span class="${dir(perf(q, 63))}-t">${pct(perf(q, 63))}</span></div></div>
      <div class="cell"><div class="k">توزيعات بالسنة</div><div class="v">${yl ? `${fmt(q.div)} ريال (${yl.toFixed(1)}%)` : 'ما توزع'}</div></div>
    </div>
    <div class="s-card"><b>🧠 رأيي فيه</b>${plainAnalysis(code, false)}</div>
    ${exitCard(code)}${timingCard(code)}
    <button class="btn pri block" data-act="ai-q" data-q="${esc(`حدثني عن ${q.n || code} (${code}) بكلام بسيط: وش وضعها، وش الإيجابي والسلبي فيها، ووش الخطة فيها بالنسبة لي؟`)}">🤖 اسأل المساعد عن ${esc(q.n || code)}</button>
    <button class="btn block" data-act="alert" data-code="${code}">🔔 نبّهني على سعر ${(S.alerts || []).filter((a) => a.code === code && !a.firedAt).length ? `(${num((S.alerts || []).filter((a) => a.code === code && !a.firedAt).length)})` : ''}</button>
    <div class="two">${watched ? `<button class="btn" data-act="watch-del" data-code="${code}">شيله من المراقبة</button>` : `<button class="btn" data-act="watch-add" data-code="${code}">👀 راقبه</button>`}<button class="btn ghost" data-act="close">إغلاق</button></div>`;
}
function vHelp() {
  const ex = { side: 'buy', code: '7020', qty: 11, price: 56.90 };
  const qa = [
    ['هل الربح مضمون؟', 'لا. ما أحد يقدر يضمن ربح في الأسهم. الخطة تحاول تقلل المخاطرة: شركات كبيرة، شراء بالتدريج، وكاش احتياط. بس فيه شهور بتشوف فلوسك نازلة.'],
    ['ليش ما نشتري بكل الفلوس مرة وحدة؟', 'لأن ما أحد يعرف إذا السوق بينزل بكرة. لما نشتري شوي كل شهر، نشتري أرخص لما السوق نازل، وما نندم لو نزل بعد ما اشترينا كل شي.'],
    ['ليش نبيع سهم وأنا خسران فيه؟', 'الخسارة صارت خلاص، والبيع ما يزيدها. السؤال: وين فلوسك تشتغل أحسن من اليوم؟ في شركة أرقامها ضعيفة، ولا في شركة قوية توزع أرباح؟'],
    ['وش يصير لو السوق نزل كثير؟', 'ولا شي يتغير. الخطة ما تبيع شركات السلة عشان نزلت، وتكمل الشراء الشهري، فتشتري أرخص.'],
    ['ما قدرت أنفّذ الخطوة اليوم؟', 'عادي. اضغط «ما قدرت اليوم» وترجع لك الجلسة الجاية بسعر جديد.'],
    ['ما ودي أبيع سهم معيّن؟', 'تحت خطوة البيع فيه «ما أبي أبيعه». تضغطه وأطلّعه من الخطة.'],
    ['متى يجيني التنبيه؟', 'كل يوم تداول (الأحد إلى الخميس) الساعة ١٠ الصبح.'],
    ['كيف تشتغل المضاربة؟', 'مبلغ منفصل (١٠٪ من فلوسك). نشتري سهم اتجاهه العام صاعد لما ينزل شوي، ونحط هدف ربح وحد أمان. أقصى خسارة بالصفقة حوالي ١.٥٪ من محفظتك، وصفقتين بالكثير، ولو خسر المبلغ ٢٥٪ نوقف. في الاختبار، أغلب الصفقات خسرت شوي، وقليل منها ربح زين.'],
  ];
  const words = [
    ['سهم', 'جزء صغير من شركة. لما تشتري سهم، تصير شريك صغير فيها.'],
    ['محفظة', 'كل الأسهم اللي عندك مع الكاش.'],
    ['كاش', 'فلوس في حسابك الاستثماري ما اشتريت فيها شي.'],
    ['توزيعات', 'جزء من أرباح الشركة تعطيك إياه كل كم شهر، بدون ما تبيع.'],
    ['أمر «سعر محدد»', 'تقول للأهلي تداول: اشتر بهالسعر أو أرخص، أو بيع بهالسعر أو أغلى.'],
    ['حد الأمان', 'سعر لو نزل له السهم نبيعه، عشان ما تكبر الخسارة.'],
    ['تنفّذ', 'يعني طلبك صار فعلاً والصفقة تمت.'],
    ['معلّق', 'طلب ما تنفّذ للحين. الأسهم اللي فيه محجوزة لين تلغيه أو يتنفّذ.'],
    ['السلة', 'الشركات الخمس اللي نجمع فيها فلوسك شوي شوي.'],
  ];
  return `<section class="s-head"><h2>مساعدة</h2><div class="s-sub">كل اللي تحتاجه بكلام بسيط.</div></section>
    <button class="s-card scan-cta" data-act="ai">🤖 <div><b>اسأل المساعد أي سؤال</b><div class="s-sub">يعرف محفظتك وخطواتك، ويشرح لك كأنك أول مرة تسمع عن الأسهم</div></div></button>
    <details class="s-acc" open><summary>كيف أحط طلب في الأهلي تداول؟</summary>
      <ol class="s-ol"><li>افتح تطبيق الأهلي تداول وادخل «منصة التداول».</li><li>انزل لنموذج الأمر تحت الشاشة.</li><li>انقل الأرقام من «محفظتي 1» زي المثال تحت بالضبط.</li><li>اضغط «إرسال» وأكّد.</li><li>ارجع لـ«محفظتي 1» واضغط «✓ سويتها».</li></ol>
      <div class="s-sub">مثال:</div>${orderForm(ex)}</details>
    <details class="s-acc"><summary>قاموس الكلمات</summary><dl class="s-dict">${words.map(([w, d]) => `<dt>${w}</dt><dd>${d}</dd>`).join('')}</dl></details>
    ${qa.map(([q, a]) => `<details class="s-acc"><summary>${q}</summary><p>${a}</p></details>`).join('')}
    <section class="s-card"><b>الوضع المتقدم</b><div class="s-sub">فيه التحليل الكامل والرسومات وكل أسهم السوق. للي يعرف أسهم.</div><button class="btn block" data-act="mode-adv">افتح الوضع المتقدم</button></section>
    ${foot()}`;
}
function likelyPx(s) { const p = Q(s.code)?.p; if (!p) return s.price; return s.side === 'buy' ? Math.min(s.price, p) : Math.max(s.price, p); }
function shSDone(st) {
  const s = st.step;
  if (st.edit) return shFill(st);
  const px = likelyPx(s);
  return `<div class="sh-h"><h2>${s.side === 'buy' ? 'اشتريت' : 'بعت'} ${esc(Q(s.code)?.n || s.code)}؟</h2><button class="btn ghost" data-act="close">إغلاق</button></div>
    <div class="s-sub">تأكد إنه طلع في «موجودات المحفظة» بالأهلي تداول.</div>
    <button class="btn pri block big" data-act="sdone-same">✓ إيه، ${num(s.qty)} سهم بسعر ${num(fmt(px))} تقريباً</button>
    <button class="btn block" data-act="sdone-edit">الكمية أو السعر كان غير</button>`;
}

/* ═════════ خطة الطيار الآلي ═════════
   ١) سلة جودة: ٥ شركات كبيرة هادئة توزع أرباح، تختارها قواعد ثابتة
   ٢) شراء شهري منتظم (السيولة تنقسم على عدد أشهر)
   ٣) الأسهم برا السلة تطلع خلال أسبوعين على ارتداد، مع حد حماية
   ٤) وقفك اللي حددته ينفّذ بدون نقاش
   كل يوم تنحسب خطوات الجلسة الجاية من آخر الأسعار */
const AR_DAYS = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
const AR_MONTHS = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];
const rDate = (d) => d.toISOString().slice(0, 10);
function session() {
  const now = new Date(Date.now() + 3 * 3600e3); const w = now.getUTCDay(), min = now.getUTCHours() * 60 + now.getUTCMinutes();
  let d = now, live = false;
  if (w <= 4 && min < 910) live = min >= 600; else { do { d = new Date(d.getTime() + 864e5); } while (d.getUTCDay() > 4); }
  return { date: rDate(d), key: rDate(d).slice(0, 7), live, label: `${AR_DAYS[d.getUTCDay()]} ${d.getUTCDate()} ${AR_MONTHS[d.getUTCMonth()]}`, monthName: AR_MONTHS[d.getUTCMonth()] };
}
function monthsBetween(a, b) { const [y1, m1] = a.split('-').map(Number), [y2, m2] = b.split('-').map(Number); return (y2 - y1) * 12 + (m2 - m1); }
function sessionsBetween(a, b) { let n = 0, d = new Date(a + 'T12:00:00Z'); const e = new Date(b + 'T12:00:00Z'); while (d < e) { d = new Date(d.getTime() + 864e5); if (d.getUTCDay() <= 4) n++; } return n; }
function annVol(c) { const n = Math.min(c.length - 1, 250); let s1 = 0, s2 = 0; for (let i = c.length - n; i < c.length; i++) { const r = Math.log(c[i] / c[i - 1]); s1 += r; s2 += r * r; } const m = s1 / n; return Math.sqrt(Math.max(s2 / n - m * m, 0)) * Math.sqrt(250); }

function coreScreen() {
  const out = [];
  for (const t of TICK) {
    const q = Q(t.code), f = FUND.f?.[t.code]; if (!q || !f || !q.c || q.c.length < 60) continue;
    const p = q.p, yl = (q.div || 0) / p, pe = f.pe, roe = f.roe ?? (f.pb && pe > 0 ? f.pb / pe : null), mcap = (f.mcap || 0) / 1e9, bank = t.sector === 'بنوك ومالية';
    const vol = annVol(q.c); const fails = [];
    if (NOTES.notes?.[t.code]?.fund === 'سلبي') fails.push('أرباحها أو أخبارها سلبية');
    else if (f.eg != null && f.eg < -0.15) fails.push('أرباحها نازلة بقوة');
    if (!(pe > 0)) fails.push('ما تربح');
    else if (pe > 25) fails.push('غالية (مكرر فوق ٢٥)');
    if (yl < 0.03) fails.push(yl ? 'توزيعاتها أقل من ٣٪' : 'ما توزع أرباح');
    if (f.payout != null && f.payout > 0.9) fails.push('توزع أكثر من أرباحها');
    if (roe == null || roe < 0.10) fails.push('ربحيتها ضعيفة');
    if (!bank && f.de != null && f.de > 150) fails.push('ديونها عالية');
    if (mcap < 20) fails.push('شركة صغيرة');
    if (vol > 0.25) fails.push('متقلبة');
    const up = f.tgt && f.nA >= 3 ? (f.tgt - p) / p : 0;
    out.push({ code: t.code, name: t.name, sector: t.sector, p, yl, roe, vol, up, fails,
      sc: yl * 100 + Math.min(roe || 0, 0.3) * 20 + Math.min(Math.max(up, 0), 0.4) * 10 - vol * 10 });
  }
  return out.sort((a, b) => b.sc - a.sc);
}
function pickBasket(scr, keep = []) {
  const ok = scr.filter((x) => !x.fails.length); const B = [], cnt = {};
  for (const code of keep) { const x = ok.find((o) => o.code === code); if (x && B.length < 5) { B.push(x.code); cnt[x.sector] = (cnt[x.sector] || 0) + 1; } }
  for (const x of ok) { if (B.length >= 5) break; if (B.includes(x.code) || (cnt[x.sector] || 0) >= 2) continue; B.push(x.code); cnt[x.sector] = (cnt[x.sector] || 0) + 1; }
  return B;
}
function failsOf(code) { return coreScreen().find((x) => x.code === code)?.fails || ['ما فيه بيانات كافية']; }

/* يتزامن مع آخر الأسعار: السلة، خطة الشهر، خطط الخروج — بدون ما يغيّر شي اتفقنا عليه */
function syncPlan() {
  const P = S.plan; if (!P?.approved || !M || !FUND.f) return;
  const ses = session(); let changed = false;
  if (!P.basket.length || P.basketAt !== ses.key) {
    const scr = coreScreen();
    const keep = P.basket.filter((code) => { const x = scr.find((o) => o.code === code); return x && !x.fails.length; });
    const nb = pickBasket(scr, keep);
    if (nb.length) { P.basket = nb; P.basketAt = ses.key; changed = true; }
  }
  if (!P.month || P.month.key !== ses.key) {
    const c = calc();
    const elapsed = Math.max(0, monthsBetween(P.approved.slice(0, 7), ses.key));
    const left = Math.max(1, P.months - elapsed);
    const deploy = Math.max(0, S.cash - P.buffer * c.total - specReserve());
    const amount = deploy / left;
    const held = (code) => c.H.find((h) => h.code === code)?.value || 0;
    const order = [...P.basket].sort((a, b) => held(a) - held(b));
    const n = amount >= 900 ? 2 : amount >= 250 ? 1 : 0;
    P.month = { key: ses.key, amount: Math.round(amount), left, picks: order.slice(0, n).map((code) => ({ code, budget: Math.round(amount / n), done: false })) };
    changed = true;
  }
  for (const h of S.holdings) {
    if (P.basket.includes(h.code) || h.keep || h.spec) { if (P.exits[h.code]) { delete P.exits[h.code]; changed = true; } continue; }
    if (!P.exits[h.code]) {
      const q = Q(h.code), L = levels(q); if (!q || !L) continue;
      P.exits[h.code] = { start: ses.date, sellAt: rnd(Math.max(q.p * 1.03, Math.min(L.m20, q.p * 1.08)), true), floor: rnd(L.l20 * 0.97) };
      changed = true;
    }
  }
  for (const [code, E] of Object.entries(P.exits)) {
    const q = Q(code), placed = P.steps[`exit-${code}`]?.s === 'placed'; if (placed || !E.sellAt) continue;
    let v = rnd(E.sellAt, true); if (q?.pc && v > q.pc * 1.095) v = rnd(q.pc * 1.095);
    if (v !== E.sellAt) { E.sellAt = v; changed = true; }
  }
  Object.keys(P.exits).forEach((code) => { if (!S.holdings.find((h) => h.code === code)) { delete P.exits[code]; changed = true; } });
  if (changed) save();
}

/* ═════════ المضاربة (مبلغ منفصل بقواعد صارمة) ═════════
   الدخول: سهم رابح، اتجاهه العام صاعد (فوق متوسط ١٠٠ يوم)، ورجع قرب أدنى سعر بآخر ٢٠ جلسة
   الوقف ٣٪ تحت أدنى ٢٠ جلسة · الهدف ضعف المخاطرة · أقصى خسارة بالصفقة ١.٥٪ من المحفظة
   صفقتين بالكثير · لو خسر مبلغ المضاربة ٢٥٪ نوقف الدخول · ٤٠ جلسة بدون نتيجة = خروج */
function specOn() { return !!(S.plan?.approved && S.plan.spec?.on); }
function specState(c) {
  const sp = S.plan.spec || { budget: 0, trades: [] }, T = sp.trades || [];
  const realized = T.filter((t) => t.status === 'closed').reduce((a, t) => a + (t.pnl || 0), 0);
  const open = T.filter((t) => t.status === 'open');
  const openCost = open.reduce((a, t) => a + t.qty * t.entry * (1 + FEE), 0);
  const openVal = open.reduce((a, t) => a + t.qty * (Q(t.code)?.p ?? t.entry), 0);
  const cash = sp.budget + realized - openCost, value = cash + openVal;
  const closed = T.filter((t) => t.status === 'closed');
  return { realized, open, cash, value, pnl: value - sp.budget, halted: sp.budget > 0 && value <= sp.budget * 0.75, closed, wins: closed.filter((t) => t.pnl > 0).length };
}
function specReserve() { return S.plan?.spec ? Math.max(0, specState(calc()).cash) : 0; }
function specCandidates(c) {
  if (!specOn()) return [];
  const st = specState(c); if (st.halted || st.open.length >= 2) return [];
  const alloc = Math.min(st.cash, S.plan.spec.budget / 2); if (alloc < 80) return [];
  const riskCap = 0.015 * c.total, out = [];
  for (const t of TICK) {
    const code = t.code;
    if (S.plan.basket.includes(code) || S.holdings.some((h) => h.code === code)) continue;
    const q = Q(code), f = FUND.f?.[code]; if (!q?.c || q.c.length < 120 || !q.p) continue;
    if (NOTES.notes?.[code]?.fund === 'سلبي' || !(f?.pe > 0)) continue;
    const p = q.p, m100 = sma(q.c, 100), l20 = Math.min(...q.c.slice(-20));
    if (!(p > m100 && p <= l20 * 1.01)) continue;
    const entry = rnd(p), stop = rnd(Math.min(l20, p) * 0.97), R = entry - stop; if (R <= 0) continue;
    const target = rnd(entry + 2 * R, true);
    const qty = Math.min(Math.floor(riskCap / R), Math.floor(alloc / (entry * (1 + FEE)))); if (qty < 1) continue;
    out.push({ code, entry, stop, target, qty, score: analyze(code)?.score ?? 0 });
  }
  return out.sort((x, y) => y.score - x.score).slice(0, 1);
}
function specCard(c) {
  const P = S.plan; if (!P?.approved) return '';
  if (!P.spec) return `<details class="panel mini" data-key="spec"><summary><span><b>المضاربة</b><small>مبلغ صغير لصفقات سريعة. مخاطرتها أعلى، وما هي مفعّلة</small></span></summary>
    <div class="s-sub">اخترت تضارب بـ ١٠٪ من فلوسك (حوالي ${num(fmt(c.total * 0.1, 0))} ريال)، والباقي يكمل على خطة السلة.</div>
    <ul class="s-rules"><li>نشتري سهم اتجاهه العام صاعد، لما ينزل شوي.</li><li>أقصى خسارة في الصفقة حوالي ${num(fmt(c.total * 0.015, 0))} ريال، والهدف ضعفها.</li><li>صفقتين مفتوحة بالكثير.</li><li>لو خسر مبلغ المضاربة ٢٥٪، نوقف.</li></ul>
    <div class="s-warn">في اختبار سنة كاملة، ٣٠٪ بس من الصفقات ربحت، والنتيجة قريبة من التعادل. يعني بتشوف خسائر صغيرة كثير.</div>
    <button class="btn pri block" data-act="spec-on" data-pct="0.1">فعّل المضاربة بـ ١٠٪</button></details>`;
  const st = specState(c), sp = P.spec;
  const status = st.halted ? '<div class="s-warn">خسر مبلغ المضاربة ٢٥٪، فوقفنا الدخول في صفقات جديدة. القاعدة هذي تحميك.</div>'
    : !sp.on ? '<div class="s-sub">المضاربة موقفة. الصفقات المفتوحة بتكمل لين تقفل.</div>'
    : st.open.length >= 2 ? '<div class="s-sub">عندك صفقتين مفتوحة، فما ندخل جديد لين تقفل وحدة.</div>'
    : specCandidates(c).length ? '<div class="s-sub">فيه فرصة اليوم، تلقاها في الخطوات فوق.</div>'
    : '<div class="s-sub">ما فيه فرصة مضاربة اليوم حسب القواعد. القاعدة ما تشتري إلا سهم اتجاهه العام صاعد، والسوق حالياً نازل. أول ما تطلع فرصة بتلقاها هنا.</div>';
  return `<section class="s-card s-spec"><div class="s-mkt-top"><b>🎲 مبلغ المضاربة</b><span class="vchip ${st.pnl >= 0 ? 'gain' : 'loss'}">${st.pnl >= 0 ? 'ربح' : 'خسارة'} ${num(fmt(Math.abs(st.pnl), 0))} ريال</span></div>
    <div>قيمته الحين ${num(fmt(st.value, 0))} ريال من ${num(fmt(sp.budget, 0))} · مفتوحة: ${num(st.open.length)} · مقفلة: ${num(st.closed.length)}${st.closed.length ? ` (ربحت ${num(st.wins)})` : ''}</div>
    ${status}</section>`;
}

function planSteps(c) {
  const P = S.plan, ses = session(), out = [];
  const st = (id) => P.steps[id];
  const hidden = (id) => st(id)?.s === 'done' || st(id + '#skip')?.d === ses.date;
  const nm = (code) => Q(code)?.n || S.holdings.find((h) => h.code === code)?.name || code;
  let dirty = false;
  const px = (id, v) => { const k = id + '#px', r = P.steps[k]; if (r && r.d === ses.date) return rnd(r.v); P.steps[k] = { d: ses.date, v }; dirty = true; return v; };
  if (!st('check-orders')) out.push({ id: 'check-orders', kind: 'check', tone: 'warn', title: 'افتح «الأوامر» في الأهلي تداول وتأكد ما فيه أوامر قديمة معلقة',
    why: 'أي سهم كميته «معلقة» ما تقدر تبيعه لين تلغي أمره القديم. إذا لقيت أمر ما تعرفه أو ما تبيه، ألغه. هذي خطوة مرة وحدة بس.',
    plain: { title: 'قبل كل شي: تأكد ما عندك طلبات قديمة', why: 'افتح «الأوامر» في الأهلي تداول. لو لقيت طلب قديم ما تعرفه، ألغه. تسويها مرة وحدة بس.' } });
  // ١. الوقف المكسور
  for (const h of c.H) {
    if (h.stop == null || h.p == null || h.p > h.stop) continue;
    const id = `stop-${h.code}-${h.stop}`; if (hidden(id)) continue;
    const price = px(id, rnd(h.p * 0.995));
    out.push({ id, kind: 'order', side: 'sell', code: h.code, qty: h.qty, price, tone: 'loss',
      title: `بيع كل أسهمك في ${esc(nm(h.code))}: ${num(h.qty)} سهم`,
      why: `السعر ${num(fmt(h.p))} تحت وقف الخسارة اللي حددته ${num(fmt(h.stop))}. القاعدة: الوقف ينفّذ بدون نقاش.`,
      result: `يرجع لك تقريباً ${num(fmt(h.qty * price * (1 - FEE), 0))} ريال (${h.pnl >= 0 ? 'ربح' : 'خسارة'} ${num(fmt(Math.abs(h.pnl), 0))} ريال).`,
      plain: { title: `بيع أسهمك في ${esc(nm(h.code))}`, why: h.pnl >= 0 ? `سعرها نزل تحت حد الأمان اللي حددناه، فنبيع وأنت للحين ربحان ${num(fmt(h.pnl, 0))} ريال.` : 'سعرها نزل تحت حد الأمان اللي حددناه، فنبيع قبل ما تكبر الخسارة.' } });
  }
  // ٢. الخروج المنظم للأسهم برا السلة
  for (const h of c.H) {
    const E = P.exits[h.code]; if (!E || h.p == null || (h.stop != null && h.p <= h.stop)) continue;
    const id = `exit-${h.code}`; const placed = st(id)?.s === 'placed';
    const days = sessionsBetween(E.start, ses.date), left = Math.max(0, 10 - days);
    const reason = failsOf(h.code).slice(0, 2).join('، ');
    if (h.p <= E.floor || days >= 10) {
      if (hidden(id + '-now')) continue;
      const price = px(id + '-now', rnd(h.p * 0.99));
      out.push({ id: id + '-now', kind: 'order', side: 'sell', code: h.code, qty: h.qty, price, tone: 'loss', exit: true,
        title: `بيع ${num(h.qty)} سهم من ${esc(nm(h.code))} اليوم`,
        why: (h.p <= E.floor ? `نزل تحت حد الحماية ${num(fmt(E.floor))}، فنطلع قبل ما يزيد النزول.` : 'خلصت مهلة الأسبوعين بدون ما يوصل سعر البيع، فنطلع ونحوّل الفلوس للسلة.') + (placed ? ' ألغِ أمر البيع القديم أول.' : ''),
        result: `يرجع لك تقريباً ${num(fmt(h.qty * price * (1 - FEE), 0))} ريال.`,
        plain: { title: `بيع أسهمك في ${esc(nm(h.code))} اليوم`, why: (h.p <= E.floor ? 'سعرها نزل أكثر من الحد اللي حطيناه، فنطلع الحين.' : 'مرّ أسبوعين وما انباعت بالسعر اللي نبيه، فنبيعها بسعر اليوم ونحط الفلوس في سلتك.') + (placed ? ' وقبلها ألغِ أمر البيع القديم من «الأوامر».' : '') } });
    } else if (placed && h.p >= E.sellAt) {
      if (hidden(id)) continue;
      out.push({ id, kind: 'confirm', side: 'sell', code: h.code, qty: h.qty, price: E.sellAt, tone: 'gain',
        title: `غالباً أمر بيع ${esc(nm(h.code))} تنفّذ عند ${num(fmt(E.sellAt))}`, why: 'السعر وصل سعر البيع اللي حطيناه. افتح محفظتك في الأهلي تداول وتأكد.',
        plain: { title: `غالباً انباعت أسهمك في ${esc(nm(h.code))}`, why: `سعرها وصل ${num(fmt(E.sellAt))}، السعر اللي عرضناها فيه. افتح «موجودات المحفظة» في الأهلي تداول وتأكد.` } });
    } else if (placed) {
      out.push({ id: id + '-wait', kind: 'wait', tone: 'info', title: `أمر بيع ${esc(nm(h.code))} قائم عند ${num(fmt(E.sellAt))}`,
        why: `ما عليك شي اليوم. باقي ${num(left)} جلسات من المهلة. إذا الأهلي تداول ألغى الأمر آخر اليوم، حطه من جديد بنفس السعر. ولو نزل تحت ${num(fmt(E.floor))} بقول لك تطلع.`,
        plain: { title: `أسهمك في ${esc(nm(h.code))} معروضة للبيع`, why: `ما عليك شي. ننتظر سعرها يوصل ${num(fmt(E.sellAt))}، وباقي ${num(left)} أيام. لو اختفى طلبك من «الأوامر» آخر اليوم، حطه من جديد بنفس الأرقام.` } });
    } else {
      out.push({ id, kind: 'order', resting: true, side: 'sell', code: h.code, qty: h.qty, price: E.sellAt, tone: 'warn', exit: true,
        title: `حط أمر بيع ${num(h.qty)} سهم من ${esc(nm(h.code))} بسعر ${num(fmt(E.sellAt))}`,
        why: `السهم برا سلة الجودة (${reason}). ما نبيعه عند القاع: نحط أمر بيع أعلى من سعره الحالي ${num(fmt(h.p))} ونعطيه أسبوعين يرتد. وإذا نزل تحت ${num(fmt(E.floor))} نطلع فوراً.`,
        result: `لو تنفّذ: يرجع لك تقريباً ${num(fmt(h.qty * E.sellAt * (1 - FEE), 0))} ريال.`, tm: tmExitLine(h.code, E, h.p, left),
        plain: { title: `اعرض أسهمك في ${esc(nm(h.code))} للبيع`, why: `أرقام هالشركة ضعيفة، فبنطلع منها بهدوء. نعرضها بسعر أعلى شوي من سعرها اليوم (${num(fmt(h.p))}) وننتظر أسبوعين. لو نزلت كثير بقول لك تبيع على طول.` } });
    }
  }
  // ٢ب. مخطط الخروج (للأسهم اللي تركتها برا الخطة واعتمدت لها مخطط)
  for (const h of c.H) {
    const x = h.xp; if (!x || h.p == null || P.exits[h.code] || h.spec || P.basket.includes(h.code) || (h.stop != null && h.p <= h.stop)) continue;
    const k = !x.t1done && h.p >= x.t1 ? 1 : x.t1done && !x.t2done && h.p >= x.t2 ? 2 : 0; if (!k) continue;
    const id = `xp${k}-${h.code}-${x.at}`; if (hidden(id)) continue;
    const qty = k === 1 ? Math.max(1, Math.ceil(h.qty / 3)) : Math.max(1, Math.ceil(h.qty / 2));
    const price = px(id, rnd(h.p * 0.995));
    out.push({ id, kind: 'order', side: 'sell', code: h.code, qty, price, tone: 'gain', xp: k,
      title: `بيع ${num(qty)} سهم من ${esc(nm(h.code))} (الهدف ${k === 1 ? 'الأول' : 'الثاني'})`,
      why: `وصل ${num(fmt(k === 1 ? x.t1 : x.t2))} حسب مخطط الخروج اللي اعتمدته. نبيع دفعة ونخلي الباقي${k === 1 ? '، وبعدها الوقف يرتفع مع السعر' : ' مع الوقف المتحرك'}.`,
      result: `يرجع لك تقريباً ${num(fmt(qty * price * (1 - FEE), 0))} ريال.`,
      plain: { title: `بيع ${num(qty)} سهم من ${esc(nm(h.code))} 🎯`, why: `وصل الهدف ${k === 1 ? 'الأول' : 'الثاني'} في مخطط الخروج. نبيع دفعة ونخلي الباقي يكمل، والوقف يحمي ربحك.` } });
  }
  // ٣. المضاربة: إدارة المفتوح أول، بعدين الجديد
  if (P.spec) {
    const SS = specState(c);
    for (const t of SS.open) {
      const q = Q(t.code); if (!q) continue; const p = q.p, nmx = esc(nm(t.code)), days = sessionsBetween(t.opened, ses.date);
      if (p <= t.stop || days >= 40) {
        const id = `spec-out-${t.id}`; if (hidden(id)) continue;
        const price = px(id, rnd(p * 0.99));
        out.push({ id, kind: 'order', side: 'sell', code: t.code, qty: t.qty, price, tone: 'loss', spec: t.id,
          title: `مضاربة: بيع ${num(t.qty)} سهم من ${nmx}`,
          why: p <= t.stop ? `السعر ${num(fmt(p))} نزل تحت حد الأمان ${num(fmt(t.stop))}. نطلع بخسارة صغيرة بدل ما تكبر.` : 'مرت ٤٠ جلسة بدون ما يوصل الهدف، فنطلع ونفرّغ المبلغ لفرصة ثانية.',
          plain: { title: `مضاربة: بيع أسهمك في ${nmx}`, why: (p <= t.stop ? `نزل تحت حد الأمان (${num(fmt(t.stop))}). نطلع الحين بخسارة صغيرة بدل ما تكبر.` : 'مرّ وقت طويل وما وصل الهدف، فنطلع ونخلي المبلغ لفرصة ثانية.') + (t.tgtPlaced ? ' وقبلها ألغِ طلب البيع عند الهدف من «الأوامر».' : '') } });
      } else if (t.tgtPlaced && p >= t.target) {
        const id = `spec-hit-${t.id}`; if (hidden(id)) continue;
        out.push({ id, kind: 'confirm', side: 'sell', code: t.code, qty: t.qty, price: t.target, tone: 'gain', spec: t.id,
          title: `مضاربة: غالباً انباع ${nmx} عند الهدف ${num(fmt(t.target))}`, why: 'السعر وصل الهدف. تأكد في الأهلي تداول.',
          plain: { title: `مضاربة: غالباً انباعت ${nmx} عند الهدف 🎯`, why: `السعر وصل ${num(fmt(t.target))}. افتح «موجودات المحفظة» في الأهلي تداول وتأكد.` } });
      } else if (!t.tgtPlaced) {
        const id = `spec-tgt-${t.id}`; if (hidden(id)) continue;
        out.push({ id, kind: 'order', resting: true, side: 'sell', code: t.code, qty: t.qty, price: t.target, tone: 'gain', spec: t.id,
          title: `مضاربة: حط أمر بيع ${num(t.qty)} سهم من ${nmx} عند الهدف ${num(fmt(t.target))}`, why: `الهدف ضعف المخاطرة. ولو نزل تحت ${num(fmt(t.stop))} بقول لك تطلع.`,
          plain: { title: `مضاربة: اعرض ${nmx} للبيع عند الهدف`, why: `نحط طلب بيع عند ${num(fmt(t.target))}، يعني ربح حوالي ${num(fmt((t.target - t.entry) * t.qty, 0))} ريال لو وصله. ولو نزل تحت ${num(fmt(t.stop))} بقول لك تبيع.` } });
      } else {
        out.push({ id: `spec-wait-${t.id}`, kind: 'wait', tone: 'info', title: `مضاربة ${nmx} مفتوحة`, why: `الهدف ${num(fmt(t.target))} · حد الأمان ${num(fmt(t.stop))}`,
          plain: { title: `مضاربة ${nmx} مفتوحة`, why: `ننتظر يوصل الهدف ${num(fmt(t.target))}، ولو نزل تحت ${num(fmt(t.stop))} بقول لك تبيع. الحين: ${(p - t.entry) * t.qty >= 0 ? 'ربح' : 'خسارة'} ${num(fmt(Math.abs((p - t.entry) * t.qty), 0))} ريال.` } });
      }
    }
    for (const cnd of specCandidates(c)) {
      const id = `spec-in-${ses.date}-${cnd.code}`; if (hidden(id)) continue;
      const price = px(id, cnd.entry), nmx = esc(nm(cnd.code));
      out.push({ id, kind: 'order', side: 'buy', code: cnd.code, qty: cnd.qty, price, tone: 'warn', specNew: { stop: cnd.stop, target: cnd.target },
        title: `مضاربة: اشتر ${num(cnd.qty)} سهم من ${nmx}`,
        why: `اتجاهه العام صاعد ورجع قرب أدنى سعر له بآخر ٢٠ يوم. حد الأمان ${num(fmt(cnd.stop))}، والهدف ${num(fmt(cnd.target))}.`,
        result: `أقصى خسارة لو ضرب حد الأمان: حوالي ${num(fmt(cnd.qty * (price - cnd.stop), 0))} ريال. والربح لو وصل الهدف: حوالي ${num(fmt(cnd.qty * (cnd.target - price), 0))} ريال.`,
        plain: { title: `مضاربة: اشتر ${num(cnd.qty)} سهم من ${nmx}`, why: `سهم صاعد على المدى الطويل ونزل شوي هالأيام. لو وصل الهدف ${num(fmt(cnd.target))} تربح حوالي ${num(fmt(cnd.qty * (cnd.target - price), 0))} ريال، ولو نزل تحت ${num(fmt(cnd.stop))} نبيع وتخسر حوالي ${num(fmt(cnd.qty * (price - cnd.stop), 0))} ريال.` } });
    }
  }
  // ٤. شراء الشهر
  const mo = P.month;
  if (mo && mo.key === ses.key) {
    mo.picks.forEach((pk, i) => {
      if (pk.done) return; const q = Q(pk.code); if (!q) return;
      const id = `buy-${mo.key}-${pk.code}`; if (hidden(id)) return;
      const price = px(id, rnd(q.p * 1.01, true)), qty = Math.floor(pk.budget / price); if (qty < 1) return;
      const x = coreScreen().find((o) => o.code === pk.code);
      out.push({ id, kind: 'order', side: 'buy', code: pk.code, qty, price, tone: 'gain', pick: i,
        title: `اشتر ${num(qty)} سهم من ${esc(nm(pk.code))}`,
        why: `شراء ${ses.monthName} من سلة الجودة (${num(fmt(mo.amount, 0))} ريال هالشهر). ${esc(nm(pk.code))}: توزيعات ${num(((x?.yl || 0) * 100).toFixed(1) + '%')} وربحية ${num((((x?.roe) || 0) * 100).toFixed(0) + '%')}، ومن أهدى الأسهم حركة. نشتري كل شهر بانتظام بدون ما نحاول نصيد القاع.`,
        result: `المبلغ تقريباً ${num(fmt(qty * price * (1 + FEE), 0))} ريال كحد أعلى.`, tm: tmBuyLine(pk.code),
        plain: { title: `اشتر ${num(qty)} سهم من ${esc(nm(pk.code))}`, why: `هذا شراء ${ses.monthName} من سلّتك. ${esc(nm(pk.code))} ${plainKind(pk.code)}، ويوزع أرباح حوالي ${num(((x?.yl || 0) * 100).toFixed(1) + '%')} من سعره كل سنة.` } });
    });
  }
  if (dirty) save();
  return out;
}

function howTo(s) {
  const side = s.side === 'buy' ? 'شراء' : 'بيع';
  return `<details class="how"><summary>كيف أنفذها في الأهلي تداول؟</summary><ol>
    <li>افتح الأهلي تداول ← «منصة التداول»، ونزّل لنموذج الأمر تحت.</li>
    <li>اختر <b>«${side}»</b>.</li>
    <li>«اسم الشركة»: اكتب <b>${num(s.code)}</b> واختر <b>${esc(Q(s.code)?.n || s.code)}</b>.</li>
    <li>«نوع الأمر»: <b>«سعر محدد»</b>.</li>
    <li>«الكمية»: <b>${num(s.qty)}</b> — «السعر»: <b>${num(fmt(s.price))}</b>.</li>
    <li>«شرط التنفيذ»: خله على الافتراضي.${s.resting ? ' وإذا لقيت في «خيارات إضافية» صلاحية للأمر، خلها لأبعد تاريخ خلال أسبوعين.' : ''}</li>
    <li>اضغط «إرسال»، راجع الملخص وأكّد.</li>
    <li>${s.resting ? 'ارجع هنا واضغط «حطيت الأمر». ولما يتنفّذ اضغط «تنفّذ».' : 'لما يتنفّذ ويطلع في محفظتك، ارجع هنا واضغط «تنفّذ»: أحدّث أسهمك وسيولتك لحالي.'}</li>
  </ol><div class="whyline">${s.side === 'buy' ? 'السعر هذا أعلى سعر تقبله: الأمر يتنفذ بأرخص سعر متاح تحته.' : 'السعر هذا أقل سعر تقبله: الأمر يتنفذ بأعلى سعر متاح فوقه.'} الأفضل تحط الأمر بعد ١٠:١٥ الصبح، لأن أول ربع ساعة الأسعار تتقلب.</div></details>`;
}
function stepCard(s, i) {
  const badge = { order: s.side === 'buy' ? 'شراء' : 'بيع', confirm: 'تأكد', check: 'قبل كل شي', wait: 'انتظر' }[s.kind];
  const btns = s.kind === 'check' ? `<button class="btn pri" data-act="step-ok" data-id="${s.id}">تم</button>`
    : s.kind === 'wait' ? ''
    : s.kind === 'confirm' ? `<button class="btn pri" data-act="step-fill" data-id="${s.id}">✓ تنفّذ</button><button class="btn" data-act="step-skip" data-id="${s.id}">ما تنفّذ</button>`
    : s.resting ? `<button class="btn pri" data-act="step-placed" data-id="${s.id}">✓ حطيت الأمر</button><button class="btn" data-act="step-fill" data-id="${s.id}">تنفّذ على طول</button>`
    : `<button class="btn pri" data-act="step-fill" data-id="${s.id}">✓ تنفّذ</button><button class="btn" data-act="step-skip" data-id="${s.id}">ما تنفّذ اليوم</button>`;
  return `<article class="step ${s.tone}">
    <div class="step-h"><span class="step-n">${num(i + 1)}</span><span class="vchip ${s.tone === 'info' ? 'warn' : s.tone}">${badge}</span></div>
    <h3>${s.title}</h3>
    ${s.kind === 'order' || s.kind === 'confirm' ? `<div class="step-order"><div><span>الكمية</span><b>${num(s.qty)}</b></div><div><span>${s.side === 'buy' ? 'أعلى سعر' : 'أقل سعر'}</span><b>${num(fmt(s.price))}</b></div><div><span>القيمة</span><b>${num(fmt(s.qty * s.price, 0))}</b></div></div>` : ''}
    <div class="whyline"><b>ليش:</b> ${s.why}</div>
    ${s.result ? `<div class="whyline">${s.result}</div>` : ''}
    ${s.tm ? `<div class="whyline tm-line">${s.tm}</div>` : ''}
    ${s.kind === 'order' ? howTo(s) : ''}
    ${btns ? `<div class="actions">${btns}</div>` : ''}
    ${s.exit ? `<button class="linkbtn" data-act="keep-holding" data-code="${s.code}">ما أبي أبيعه، طلّعه من الخطة</button>` : ''}
    ${askBtn(`اشرح لي الخطوة رقم ${i + 1} («${strip(s.title)}»): ليش، وكيف أنفذها؟`)}
  </article>`;
}

function rulesCard(c) {
  const scr = coreScreen(); const B = pickBasket(scr);
  const deploy = Math.max(0, S.cash - 0.10 * c.total);
  const outs = c.H.filter((h) => !B.includes(h.code));
  return `<section class="card rules-card">
    <h2>خطتك: تفكر مرة وحدة، وبعدها تنفّذ بس</h2>
    <div class="whyline">اقرأ القواعد مرة. إذا وافقت، التطبيق يعطيك كل جلسة خطوات مرقّمة بالكمية والسعر وكيف تنفذها.</div>
    <ol class="rules-list">
      <li><b>سلة الجودة:</b> ٥ شركات كبيرة وهادئة الحركة، رابحة، توزع ٣٪ وأكثر، وأرباحها ما تنهار، وبحد أقصى شركتين من نفس القطاع. القواعد هي اللي تختار مو المزاج. حالياً:
        <div class="basket">${B.map((code) => { const x = scr.find((o) => o.code === code); return `<span class="bchip">${esc(x.name)} <small>${num((x.yl * 100).toFixed(1) + '%')}</small></span>`; }).join('')}</div></li>
      <li><b>الشراء:</b> مرة كل شهر من السلة، بمبلغ ثابت. سيولتك (بعد ما نخلي ١٠٪ احتياط) تنقسم على ٤ أشهر: حوالي <b>${num(fmt(deploy / 4, 0))} ريال</b> بالشهر. ما نحاول نصيد القاع.</li>
      <li><b>أسهم السلة ما تنباع عشان نزلت.</b> تطلع بس إذا الشركة فشلت في الفحص (خسارة، أو أرباح تنهار، أو توزيعات توقف).</li>
      <li><b>أسهمك الحالية برا السلة</b> (${outs.map((h) => esc(nameOf(h))).join('، ') || 'ما فيه'}): تطلع خلال أسبوعين على ارتداد، مو عند القاع، مع حد حماية. وتقدر تستثني أي سهم.</li>
      <li><b>وقف الخسارة اللي تحدده ينفّذ بدون نقاش.</b></li>
      <li><b>قواعد البيت:</b> ١٠٪ من المحفظة كاش دايم. لا تداول بالهامش أبداً. لا تحط فلوس تحتاجها خلال سنة.</li>
    </ol>
    <div class="note"><b>بصراحة:</b> اختبرت قواعد البيع والشراء السريع على سنة كاملة من أسعار ١٣٢ سهم، ونتائجها ما كانت ثابتة: ربحت في نص السنة وخسرت في النص الثاني. عشان كذا الخطة مبنية على الشراء الشهري المنتظم في شركات قوية، مو على توقيت السوق. فيه شهور بتشوف محفظتك نازلة، وهذا طبيعي. هذي خطة سنين مو أسابيع، وما فيه شي مضمون.</div>
    <button class="btn pri block" data-act="approve-plan">موافق، ابدأ الخطة</button>
    <div class="an-date">مو توصية مرخصة. القواعد قواعدك، وتقدر توقف الخطة أو تعدّلها من الإعدادات.</div>
  </section>`;
}

function vSteps() {
  const c = calc(), P = S.plan, ses = session();
  if (!S.holdings.length && !S.cash) return `${vaultCard()}${foot()}`;
  if (!P.approved) return rulesCard(c) + foot();
  syncPlan();
  const steps = planSteps(c);
  const actionable = steps.filter((x) => x.kind !== 'wait').length;
  const mo = P.month; const scr = coreScreen();
  const J = P.journal || []; const realized = J.reduce((a, j) => a + (j.pnl || 0), 0);
  const stale = M?.marketTime && Date.now() / 1000 - M.marketTime > 4 * 86400;
  return `${stale ? '<div class="alert loss"><span class="ic">!</span><div><b>الأسعار قديمة</b><div class="why">آخر سعر عندي من أكثر من ٤ أيام. لا تنفّذ أي خطوة لين تتحدث الأسعار (اضغط ↻ فوق).</div></div></div>' : ''}
  <section class="steps-head">
      <div class="lbl">${ses.live ? 'جلسة اليوم' : 'خطوات الجلسة الجاية'}</div>
      <h2>${ses.label}</h2>
      <div class="whyline">${actionable ? `عندك ${num(actionable)} ${actionable === 1 ? 'خطوة' : 'خطوات'}. نفّذها بالترتيب.` : 'ما عليك شي. لا خطوة = لا حركة، وهذا قرار بحد ذاته.'}</div>
      <div class="an-date">الخطة تنحسب من جديد مع كل سعر · آخر سعر ${ago(M?.marketTime)}${NOTES.updated ? ` · تحليل الأخبار ${num(NOTES.updated)}` : ''}${ses.live ? ' · الأسعار تتحدث كل دقيقة تقريباً' : ''}</div>
    </section>
    ${steps.map(stepCard).join('') || '<div class="calm">✓ كل شي تمام. افتح التطبيق الجلسة الجاية.</div>'}
    <section class="card">
      <div class="sec-h"><h2>سلة الجودة</h2><span class="meta">شهر ${num(Math.min(P.months, Math.max(0, monthsBetween(P.approved.slice(0, 7), ses.key)) + 1))} من ${num(P.months)}</span></div>
      <div class="list">${P.basket.map((code) => { const x = scr.find((o) => o.code === code); const h = c.H.find((y) => y.code === code); const q = Q(code);
        return `<button class="row arow" data-act="detail" data-code="${code}"><div style="min-width:0"><div class="nm">${esc(q?.n || code)}</div><div class="sub">${h ? `تملك ${num(h.qty)} سهم · ${num(fmt(h.value, 0))} ريال` : 'ما اشتريته للحين'}${x ? ` · توزيعات ${num((x.yl * 100).toFixed(1) + '%')}` : ''}</div></div><span class="vchip ${h ? 'gain' : 'warn'}">${h ? 'في محفظتك' : 'بالدور'}</span></button>`; }).join('')}</div>
      ${mo ? `<div class="whyline">مبلغ ${ses.monthName}: ${num(fmt(mo.amount, 0))} ريال${mo.picks.length ? ` على ${mo.picks.map((pk) => esc(Q(pk.code)?.n || pk.code) + (pk.done ? ' ✓' : '')).join(' و')}` : ' (السيولة ما تكفي هالشهر)'}. الشراء الجاي: أول جلسة في الشهر الجاي.</div>` : ''}
    </section>
    <section class="card">
      <div class="sec-h"><h2>سجل صفقاتك</h2><span class="meta">${J.length ? `ربح/خسارة محققة ${sgn(realized)} ريال` : ''}</span></div>
      ${J.length ? `<div class="journal">${J.slice().reverse().slice(0, 20).map((j) => `<div class="jrow"><span class="vchip ${j.side === 'buy' ? 'gain' : 'loss'}">${j.side === 'buy' ? 'شراء' : 'بيع'}</span><div><b>${esc(Q(j.code)?.n || j.code)}</b> · ${num(j.qty)} × ${num(fmt(j.price))}<div class="whyline">${num(j.d)}${j.pnl != null ? ` · ${j.pnl >= 0 ? 'ربح' : 'خسارة'} ${num(fmt(Math.abs(j.pnl)))}` : ''}</div></div></div>`).join('')}</div>` : '<div class="whyline">لما تضغط «تنفّذ» على أي خطوة، تنسجل هنا.</div>'}
    </section>
    ${foot()}`;
}

function applyFill(stp, qty, price) {
  const P = S.plan, ses = session();
  const gross = qty * price, fee = gross * FEE;
  let h = S.holdings.find((x) => x.code === stp.code);
  const rec = { d: ses.date, code: stp.code, side: stp.side, qty, price };
  if (stp.side === 'buy') {
    S.cash = +(S.cash - gross - fee).toFixed(2);
    if (h) { h.cost = +((h.qty * h.cost + gross + fee) / (h.qty + qty)).toFixed(4); h.qty += qty; }
    else S.holdings.push({ id: uid(), code: stp.code, qty, cost: +((gross + fee) / qty).toFixed(4) });
    if (stp.pick != null && P.month?.picks?.[stp.pick]) P.month.picks[stp.pick].done = true;
    if (stp.specNew && P.spec) {
      P.spec.trades = (P.spec.trades || []).concat({ id: uid(), code: stp.code, qty, entry: price, stop: stp.specNew.stop, target: stp.specNew.target, opened: ses.date, status: 'open' });
      const hh = S.holdings.find((x) => x.code === stp.code); if (hh) hh.spec = true;
    }
  } else if (h) {
    const q = Math.min(qty, h.qty);
    S.cash = +(S.cash + q * price - q * price * FEE).toFixed(2);
    rec.pnl = +((price - h.cost) * q - q * price * FEE).toFixed(2);
    if (stp.spec && P.spec) { const tr = P.spec.trades.find((x) => x.id === stp.spec); if (tr) Object.assign(tr, { status: 'closed', exit: price, closed: ses.date, pnl: +((price - tr.entry) * q - q * price * FEE - q * tr.entry * FEE).toFixed(2) }); }
    if (stp.xp && h.xp) { if (stp.xp === 1) { h.xp.t1done = true; h.target = h.xp.t2; } else { h.xp.t2done = true; h.target = null; } }
    h.qty -= q; if (h.qty <= 0) S.holdings = S.holdings.filter((x) => x !== h);
    delete P.exits[stp.code];
  }
  P.journal = (P.journal || []).concat(rec);
  P.steps[stp.id] = { s: 'done', d: ses.date };
  save();
}

function shFill(st) {
  const s = st.step;
  return `<div class="sh-h"><h2>${s.side === 'buy' ? 'تم الشراء' : 'تم البيع'}: ${esc(Q(s.code)?.n || s.code)}</h2><button class="btn ghost" data-act="close">إغلاق</button></div>
  <div class="whyline">اكتب الكمية والسعر اللي تنفّذ فيه فعلاً (تلقاه في «الأوامر» أو «موجودات المحفظة»). إذا ما تدري، خله مثل ما هو.</div>
  <form class="form" id="fillForm" autocomplete="off">
    <div class="two"><label class="field">الكمية<input id="fl-qty" class="n" inputmode="numeric" value="${s.qty}"></label>
    <label class="field">سعر التنفيذ<input id="fl-price" class="n" inputmode="decimal" value="${s.price}"></label></div>
    <button class="btn pri block" type="submit">حدّث محفظتي</button>
  </form>`;
}

function vaultCard() {
  return `<form class="card form" id="vaultForm" autocomplete="off">
    <h2 style="font-size:1.05rem">عندك رمز محفظة؟</h2>
    <label class="field">اكتب الرمز وتنحمّل أسهمك وسيولتك<input id="f-vault" class="n" autocapitalize="off" autocorrect="off" spellcheck="false" placeholder="الرمز"></label>
    <button class="btn pri block" type="submit">تحميل محفظتي</button>
  </form>`;
}
function heroEmpty() {
  return `<section class="hero"><div class="lbl">إجمالي المحفظة</div><div class="total">${fmt(S.cash)} <span class="cur">ريال</span></div>
    <div class="hero-row"><span class="hchip">نقد فقط</span></div></section>`;
}
function tasiCard(t, td) {
  if (!t) return '';
  return `<button class="index" data-act="detail" data-code="TASI">
    <div><div class="nm">تاسي</div><div class="code">${t.synthetic ? 'الاتجاه تقريبي' : 'المؤشر العام'}</div></div>
    ${spark(t.c, 160, 36)}
    <div style="text-align:left"><div class="px">${num(fmt(t.p))}</div><span class="chg ${dir(td?.pct)}">${pct(td?.pct, 2)}</span></div>
  </button>`;
}
function row(code, name, q, p, extra = '') {
  const d = dayChg(q);
  return `<button class="row" data-act="detail" data-code="${esc(code)}">
    <div style="min-width:0"><div class="nm">${esc(name)}</div><div class="sub"><span class="code">${esc(code)}</span>${q?.stale ? '<span class="stale">قديم</span>' : ''}</div>${extra}</div>
    ${spark(q?.c)}
    <div style="text-align:left"><div class="px">${fmt(p ?? q?.p)}</div><span class="chg ${dir(d?.pct)}">${pct(d?.pct, 2)}</span></div>
  </button>`;
}

function levelBar(h) {
  const pts = [h.stop, h.cost, h.p, h.target].filter((x) => x != null);
  if (pts.length < 2) return '';
  const lo = Math.min(...pts) * 0.97, hi = Math.max(...pts) * 1.03, X = (v) => ((v - lo) / (hi - lo)) * 100;
  const a = h.stop ?? lo, b = h.target ?? hi;
  const mk = (v, col) => (v == null ? '' : `<span class="m" style="left:${X(v)}%;background:${col}"></span>`);
  return `<div><div class="lvl" dir="ltr"><span class="zone" style="left:${X(a)}%;width:${X(b) - X(a)}%"></span>${mk(h.stop, 'var(--loss)')}${mk(h.cost, 'var(--faint)')}${mk(h.target, 'var(--gain)')}${mk(h.p, 'var(--fg)')}</div>
    <div class="lvl-lg"><span>${h.stop != null ? `<span class="down-t">●</span> وقف ${num(fmt(h.stop))}` : 'بدون وقف'}</span><span>● متوسطك ${num(fmt(h.cost))}</span><span>${h.target != null ? `<span class="up-t">●</span> هدف ${num(fmt(h.target))}` : 'بدون هدف'}</span></div></div>`;
}

function vHoldings() {
  const c = calc();
  return `<div class="sec-h"><h2>أسهمي</h2><span class="meta">${num(c.H.length)} سهم · ${num(fmt(c.stocks, 0))} ريال</span></div>
  ${c.H.length ? '' : `${vaultCard()}<div class="empty"><b>أو أضفها بنفسك</b>أضف السهم بالكمية ومتوسط سعرك من تطبيق وسيطك.</div>`}
  ${c.H.sort((a, b) => b.value - a.value).map((h) => `
  <article class="card">
    <div class="card-h">
      <div><button class="nm" data-act="detail" data-code="${esc(h.code)}">${esc(nameOf(h))}</button>
        <div class="sub"><span class="code">${esc(h.code)}</span> · ${num(h.qty)} سهم · ${num(h.weight.toFixed(0) + '%')} من المحفظة</div>
        <div style="margin-top:6px">${verdictChip(analyze(h.code))}</div></div>
      <div class="px"><div class="p">${fmt(h.p)}</div><span class="chg ${dir(h.dayPct)}">${pct(h.dayPct, 2)}</span></div>
    </div>
    ${h.q ? `<div data-act="detail" data-code="${esc(h.code)}">${spark(h.q.c, 600, 54).replace('<svg', '<svg class="spark-lg"')}</div>` : ''}
    <div class="grid4">
      <div class="cell"><div class="k">القيمة</div><div class="v">${fmt(h.value)}</div></div>
      <div class="cell"><div class="k">الربح/الخسارة</div><div class="v ${dir(h.pnl)}-t">${sgn(h.pnl)}</div></div>
      <div class="cell"><div class="k">النسبة</div><div class="v ${dir(h.pnl)}-t">${pct(h.pnlPct)}</div></div>
      <div class="cell"><div class="k">ربح/خسارة اليوم</div><div class="v ${dir(h.day)}-t">${sgn(h.day)}</div></div>
    </div>
    ${levelBar(h)}
    <div class="actions"><button class="btn" data-act="edit-holding" data-id="${h.id}">تعديل</button></div>
  </article>`).join('')}
  <button class="add-fab" data-act="add-holding">+ أضف سهم تملكه</button>${foot()}`;
}

function vMarket() {
  const sectors = [...new Set(TICK.map((t) => t.sector))];
  let L = TICK.map((t) => ({ ...t, q: Q(t.code) })).filter((t) => t.q);
  if (mktSector) L = L.filter((t) => t.sector === mktSector);
  if (mktQuery) { const s = mktQuery.trim(); L = L.filter((t) => t.name.includes(s) || t.code.startsWith(s)); }
  const BV = {}; L.forEach((t) => (BV[t.code] = buyView(t.code)));
  const rank = (t) => { const b = BV[t.code]; if (!b) return 99; return ({ gain: 0, warn: 1, loss: 2 }[b.tone] ?? 1) * 10 - (b.a.score || 0) - (b.L?.near ? 0.5 : 0); };
  const key = { best: rank, up: (t) => -(dayChg(t.q)?.pct ?? -999), down: (t) => (dayChg(t.q)?.pct ?? 999), yld: (t) => -((t.q.div || 0) / t.q.p),
    low: (t) => (t.q.l52 ? (t.q.p - t.q.l52) / t.q.l52 : 9), m3: (t) => -(perf(t.q, 63) ?? -999), az: null }[mktSort];
  if (key) L.sort((a, b) => key(a) - key(b)); else L.sort((a, b) => a.name.localeCompare(b.name, 'ar'));
  const extra = (t) => mktSort === 'yld' ? `<span class="code">عائد ${num(((t.q.div || 0) / t.q.p * 100).toFixed(1) + '%')}</span>`
    : mktSort === 'low' ? `<span class="code">فوق قاع السنة ${num(pct((t.q.p - t.q.l52) / t.q.l52 * 100))}</span>`
    : mktSort === 'm3' ? `<span class="code">٣ أشهر ${num(pct(perf(t.q, 63)))}</span>` : '';
  const chips = [['best', 'الأفضل للشراء'], ['up', 'الأكثر ارتفاعاً'], ['down', 'الأكثر انخفاضاً'], ['yld', 'أعلى توزيعات'], ['low', 'قرب قاع السنة'], ['m3', 'الأقوى ٣ أشهر'], ['az', 'أ-ي']];
  const secStats = sectors.map((sec) => { const qs = TICK.filter((t) => t.sector === sec).map((t) => Q(t.code)).filter(Boolean);
    const ch = qs.length ? qs.reduce((a, q) => a + (dayChg(q)?.pct ?? 0), 0) / qs.length : 0; return { sec, ch, n: qs.length }; });
  const heat = (ch) => { const a = Math.min(Math.abs(ch) / 3, 1) * 0.85 + 0.15; return ch >= 0 ? `background:color-mix(in srgb,var(--gain) ${Math.round(a * 60)}%,var(--surface))` : `background:color-mix(in srgb,var(--loss) ${Math.round(a * 60)}%,var(--surface))`; };
  return `<div class="sec-h"><h2>السوق</h2><span class="meta">${num(L.length)} سهم · ${ago(M?.marketTime)}</span></div>
  <div class="heat">${secStats.map((x) => `<button class="tile" data-act="sector" data-k="${esc(x.sec)}" style="${heat(x.ch)}" aria-pressed="${mktSector === x.sec}"><span>${esc(x.sec)}</span><b>${pct(x.ch, 2)}</b><small>${num(x.n)} سهم</small></button>`).join('')}</div>
  <label class="search"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg>
    <input id="mktSearch" type="search" placeholder="ابحث باسم الشركة أو الرمز" value="${esc(mktQuery)}" autocomplete="off"></label>
  <div class="chips">${chips.map(([k, l]) => `<button class="chip" data-act="sort" data-k="${k}" aria-pressed="${mktSort === k}">${l}</button>`).join('')}</div>
  <div class="chips"><button class="chip" data-act="sector" data-k="" aria-pressed="${!mktSector}">كل القطاعات</button>${sectors.map((s) => `<button class="chip" data-act="sector" data-k="${esc(s)}" aria-pressed="${mktSector === s}">${esc(s)}</button>`).join('')}</div>
  <div class="list">${L.slice(0, 150).map((t) => { const b = BV[t.code];
    const line = b ? `<div class="buyline"><span class="vchip ${b.tone}">${b.own ? 'تملكه: ' + b.label : b.label}</span>${!b.own && b.L && b.tone !== 'loss' ? `<span class="code">${lvlLine(b.L)}</span>` : ''}</div><div class="whyline">${b.why}</div>` : '';
    return row(t.code, t.name, t.q, null, line).replace('</div></div>', `${extra(t)}</div></div>`); }).join('') || '<div class="calm">ما فيه نتائج</div>'}</div>
  <div class="note">"قرب قاع السنة" و"أعلى توزيعات" فرز بالأرقام بس، مو توصية. السهم ممكن يكون رخيص لأن الشركة فيها مشكلة حقيقية، فاقرأ عنها قبل أي قرار.</div>${foot()}`;
}

function vWatch() {
  const W = S.watch.map((w) => ({ ...w, q: Q(w.code) })).map((w) => ({ ...w, gap: w.q && w.buyBelow != null ? (w.q.p - w.buyBelow) / w.buyBelow * 100 : null }))
    .sort((a, b) => (a.gap ?? 999) - (b.gap ?? 999));
  return `<div class="sec-h"><h2>المراقبة</h2><span class="meta">مرتبة: الأقرب لسعرك فوق</span></div>
  ${W.length ? '' : `${S.holdings.length ? '' : vaultCard()}<div class="empty"><b>قائمتك فاضية</b>أضف سهم تفكر فيه، وحدد السعر اللي يناسبك تشتري عنده.</div>`}
  ${W.map((w) => {
    const q = w.q; const d = dayChg(q); const yl = q?.div && q.p ? q.div / q.p * 100 : null; const can = q?.p ? Math.floor((S.cash || 0) / q.p) : null;
    return `<article class="card">
      <div class="card-h">
        <div><button class="nm" data-act="detail" data-code="${esc(w.code)}">${esc(nameOf(w))}</button>
          <div class="sub"><span class="code">${esc(w.code)}</span>${w.note ? ' · ' + esc(w.note) : ''}</div>
</div>
        <div class="px"><div class="p">${fmt(q?.p)}</div><span class="chg ${dir(d?.pct)}">${pct(d?.pct, 2)}</span></div>
      </div>
      ${(() => { const b = buyView(w.code); if (!b) return ''; const L = b.L; const n = L ? Math.floor(Math.min(S.cash * 0.34, (calc().total || S.cash) * 0.25) / L.entry) : null;
        return `<div class="buybox ${b.tone}"><div class="buyline"><span class="vchip ${b.tone}">${b.label}</span></div><div class="whyline">${b.why}</div>
        ${L ? `<div class="grid4">
          <div class="cell"><div class="k">ادخل عند</div><div class="v">${fmt(L.entry)}</div></div>
          <div class="cell"><div class="k">وقف خسارة</div><div class="v down-t">${fmt(L.stop)}</div></div>
          <div class="cell"><div class="k">هدف أول</div><div class="v up-t">${fmt(L.target)}</div></div>
          <div class="cell"><div class="k">عائد التوزيعات</div><div class="v">${yl != null ? yl.toFixed(1) + '%' : '—'}</div></div>
        </div>
        ${b.tone !== 'loss' && n ? `<div class="explain">لو دخلت: حوالي ${num(n)} سهم (${num(fmt(n * L.entry, 0))} ريال، ثلث سيولتك كحد أعلى). ${w.buyBelow != null ? `سعرك أنت: ${num(fmt(w.buyBelow))}${w.gap <= 0 ? ' ✓ وصل' : ''}` : ''}</div>` : ''}` : ''}</div>`; })()}
      <div class="actions"><button class="btn" data-act="edit-watch" data-id="${w.id}">تعديل</button></div>
    </article>`; }).join('')}
  <button class="add-fab" data-act="add-watch">+ أضف سهم للمراقبة</button>${foot()}`;
}

const LESSONS = [
  ['ليش سعر السهم لحاله ما يعني إنه غالي أو رخيص؟', 'سعر السهم مجرد قيمة الشركة مقسومة على عدد أسهمها. سهم بـ ١٢٠ ريال ممكن يكون أرخص فعلياً من سهم بـ ٥ ريالات. اللي يحدد الرخص: كم تدفع مقابل كل ريال ربح.', 'مكرر الربحية (P/E) = سعر السهم ÷ ربح السهم في السنة. مكرر ١٠ يعني تدفع ١٠ ريالات مقابل كل ريال ربح.'],
  ['وش هو عائد التوزيعات؟', 'بعض الشركات توزع جزء من أرباحها نقداً على المساهمين. العائد = مجموع توزيعات آخر سنة ÷ سعر السهم. التطبيق يحسبه لك من التوزيعات الفعلية في آخر ١٢ شهر.', 'سهم بـ ٢٠ ريال وزّع ريال واحد بالسنة: العائد ٥٪. لو عندك ١٠٠ سهم، يدخل حسابك ١٠٠ ريال بالسنة بدون ما تبيع.'],
  ['ليش السهم ينزل بعد تاريخ الأحقية؟', 'يوم الأحقية آخر يوم لازم تملك فيه السهم عشان تاخذ التوزيع. بعده السعر ينزل تقريباً بقيمة التوزيع، لأن الفلوس طلعت من الشركة.', 'الشراء قبل التوزيع بيوم عشان التوزيع بس ما يعطيك ربح سهل، لأن النزول بعده ياكله.'],
  ['وقف الخسارة: ليش تحدده من قبل؟', 'تقرره وأنت هادي: لو نزل السهم له، تطلع. يمنعك تقرر وأنت خايف أو متعلق بالسهم.', 'اشتريت بـ ٢٠ وما تقبل تخسر أكثر من ١٠٪: وقفك ١٨. ولو صعد لـ ٢٦، ارفع الوقف لـ ٢٣ عشان تحمي جزء من الربح.'],
  ['ليش ما أحط فلوسي في سهم واحد؟', 'الخبر السيء يجي فجأة. لو سهم واحد نص محفظتك، الضربة تجي على نص فلوسك.', 'توزيعها على ٤ أو ٥ شركات في قطاعات مختلفة (بنوك، أغذية، طاقة، اتصالات) يخفف أثر أي خبر.'],
  ['"متى يرجع لسعري؟" سؤال غلط', 'السوق ما يدري بكم اشتريت، والسهم الخسران ما عليه يرجع لسعرك.', 'السؤال الصحيح: لو معي قيمته كاش اليوم، بشتريه؟ إذا لا، فكّر وين الفلوس تشتغل أحسن.'],
  ['وش هو الخط الذهبي المتقطع في الرسم؟', 'متوسط سعر آخر ٥٠ جلسة. لما السعر فوقه، الاتجاه العام صاعد. لما يكون تحته، هابط.', 'يعطيك صورة عامة بس. ما يعرف الأخبار ولا نتائج الشركة، وأي تطبيق يعطيك "ثقة ٨٠٪" منه يعطيك رقم مخترع.'],
  ['كيف التطبيق يحسب "ادخل عند" والوقف والهدف؟', 'إذا السهم صاعد (فوق متوسط ٥٠ يوم): سعر الدخول عند رجوعه لمتوسط آخر ٢٠ يوم، بدل ما تلحقه وهو طاير. إذا هابط: الدخول قرب أدنى سعر بآخر ٢٠ جلسة (الدعم). الوقف تحت أدنى سعر بآخر ٢٠ جلسة بـ ٣٪. الهدف أعلى سعر بآخر ٢٠ جلسة أو متوسط ٥٠ يوم، وأقل شي ٧٪ فوق سعر الدخول.', '"كويس للشراء" يطلع بس لما الأرباح والاتجاه والتوزيعات إيجابية، والمكسب المتوقع أكبر من المخاطرة بـ ١.٢ مرة على الأقل.'],
  ['قائمة فحص المحلل: وش الـ ٧ فحوصات؟', 'كل سهم ينفحص بنفس القائمة: ١) مكرر الربحية مقارنة بقطاعه، ٢) العائد على حقوق المساهمين (فوق ١٢٪ ممتاز)، ٣) نمو أرباح آخر ربع، ٤) الديون، ٥) التوزيعات واستمراريتها، ٦) السعر فوق أو تحت متوسط ٢٠٠ يوم، ٧) متوسط أهداف المحللين.', 'السهم اللي ينجح في أغلبها ومع اتجاه صاعد هو اللي يطلع "كويس للشراء". ولا سهم ينجح في الكل، والقائمة تمنعك تشتري سهم بس لأنه نزل.'],
  ['أهداف المحللين: أصدقها؟', 'هي متوسط توقعات بنوك الاستثمار لسعر السهم بعد سنة. مفيدة كصورة عامة، بس المحللين عادة متفائلين ويعدلون أهدافهم بعد ما يتحرك السعر.', 'استخدمها كعامل واحد من سبعة، مو كوعد.'],
  ['ليش الخطة تشتري كل شهر بدل ما تنتظر القاع؟', 'لأن ما أحد يعرف وين القاع. لما تشتري بمبلغ ثابت كل شهر، تشتري أسهم أكثر لما السعر نازل وأقل لما يكون غالي، فمتوسط سعرك يطلع معقول بدون ما تحتاج تخمّن.', 'هذي الطريقة اسمها الشراء الدوري (Dollar-cost averaging)، وهي من أبسط الطرق اللي تشيل عنك ضغط التوقيت.'],
  ['اختبار قواعد التداول السريع على سنة كاملة', 'اختبرت قاعدة «اشتر قرب أدنى سعر بآخر ٢٠ جلسة، ووقف تحته بـ ٣٪، وهدف ضعف المخاطرة» على ١٣٢ سهم لسنة كاملة. بدون فلتر للاتجاه: ١,٢٧١ صفقة، ٣٣٪ منها رابحة، ومتوسط الصفقة ‎-١.١٪. مع شرط إن السهم فوق متوسط ١٠٠ يوم: ١٨٢ صفقة، ومتوسط الصفقة +٠.٧٪. بس النتيجة ما كانت ثابتة: +٢.٦٪ في النص الأول من السنة و‎-١.٥٪ في النص الثاني.', 'الخلاصة: التوقيت صعب حتى بالقواعد. عشان كذا خطتك مبنية على الشراء الشهري في شركات قوية، والتطبيق ما يقول «كويس للشراء» لسهم اتجاهه الطويل هابط.'],
  ['RSI وش يعني؟', 'مقياس من ٠ إلى ١٠٠ لسرعة حركة السعر في آخر ١٤ جلسة. فوق ٧٠: صعد بسرعة كبيرة. تحت ٣٠: نزل بسرعة كبيرة.', 'مو إشارة شراء أو بيع لحاله. سهم ممكن يظل فوق ٧٠ أسابيع وهو يصعد.'],
];
function vLearn() {
  return `<div class="sec-h"><h2>تعلّم</h2><button class="btn" data-act="mode-simple">الوضع البسيط</button></div>
  ${LESSONS.map((l, i) => `<details ${i === 0 ? 'open' : ''}><summary>${l[0]}</summary><p>${l[1]}</p><div class="eg">${l[2]}</div></details>`).join('')}
  <details><summary>من وين تجي الأسعار؟</summary><p>من Yahoo Finance. تتحدث تلقائياً كل ٥ دقائق تقريباً وقت التداول (الأحد إلى الخميس، ١٠ الصبح إلى ٣ العصر)، وفيها تأخير حوالي ١٥ دقيقة عن السوق.</p><div class="eg">للتنفيذ الفعلي اعتمد دايماً على السعر في تطبيق وسيطك.</div></details>
  ${foot()}`;
}
function foot() { return `<div class="foot">أداة متابعة وتعلّم شخصية، مو توصية استثمارية. بياناتك محفوظة على جهازك بس.<br>الأسعار من Yahoo Finance بتأخير ~١٥ دقيقة.</div>`; }

/* ───────── الورقة السفلية ───────── */
function openSheet(st) { sheetState = st; $('#scrim').hidden = false; $('#sheet').hidden = false; document.body.style.overflow = 'hidden'; renderSheet(); }
function closeSheet() { sheetState = null; $('#scrim').hidden = true; $('#sheet').hidden = true; $('#sheet').classList.remove('chatmode'); document.body.style.overflow = ''; }

function renderSheet() {
  const st = sheetState; const b = $('#sheetBody');
  $('#sheet').classList.toggle('chatmode', st.type === 'ai');
  if (st.type === 'detail') b.innerHTML = shDetail(st);
  else if (st.type === 'holding' || st.type === 'watch') b.innerHTML = shForm(st);
  else if (st.type === 'settings') b.innerHTML = shSettings(st);
  else if (st.type === 'import') b.innerHTML = shImport(st);
  else if (st.type === 'fill') b.innerHTML = shFill(st);
  else if (st.type === 'sdone') b.innerHTML = shSDone(st);
  else if (st.type === 'shold') b.innerHTML = shHold(st);
  else if (st.type === 'rules') b.innerHTML = rulesCard(calc());
  else if (st.type === 'alert') b.innerHTML = shAlert(st);
  else if (st.type === 'alerts') b.innerHTML = shAlerts(st);
  else if (st.type === 'al-pick') b.innerHTML = shPickAlert(st);
  else if (st.type === 'widget') b.innerHTML = shWidget(st);
  else if (st.type === 'ai') b.innerHTML = shAI(st);
  else if (st.type === 'scan') b.innerHTML = shScan(st);
}

function shDetail(st) {
  const code = st.code; const q = Q(code); const isIdx = code === 'TASI';
  const owned = S.holdings.find((h) => h.code === code); const watched = S.watch.find((w) => w.code === code);
  const name = q?.n || owned?.name || code;
  if (!q) return `<div class="sh-h"><h2>${esc(name)}</h2></div><div class="note">هذا السهم مو ضمن الأسهم اللي تتحدث تلقائياً.</div>
    ${owned ? `<button class="btn pri block" data-act="edit-holding" data-id="${owned.id}">تعديل</button>` : ''}`;
  const d = dayChg(q); const bars = st.bars || 130;
  const levels = []; if (owned?.stop != null) levels.push({ v: owned.stop, col: 'var(--loss)' }); if (owned?.target != null) levels.push({ v: owned.target, col: 'var(--gain)' });
  if (owned?.cost != null) levels.push({ v: owned.cost, col: 'var(--faint)' }); if (watched?.buyBelow != null) levels.push({ v: watched.buyBelow, col: 'var(--info)' });
  const r = rsi(q.c); const m50 = sma(q.c, 50); const yl = q.div && q.p ? q.div / q.p * 100 : null;
  const pos = q.h52 && q.l52 ? (q.p - q.l52) / (q.h52 - q.l52) * 100 : null;
  const lastDiv = q.divs?.length ? q.divs[q.divs.length - 1] : null;
  return `
  <div class="sh-h">
    <div><h2>${esc(name)}</h2><div class="code">${isIdx ? 'المؤشر العام للسوق السعودي' : esc(code) + ' · ' + esc(q.s || '')}</div></div>
    <div><div class="p">${fmt(q.p)}</div><span class="chg ${dir(d?.pct)}">${num(sgn(d?.abs))} · ${pct(d?.pct, 2)}</span></div>
  </div>
  ${analysisBlock(analyze(code))}
  ${chartBlock(code, st, levels)}
  ${levels.length ? `<div class="explain">${owned?.stop != null ? '<span class="down-t">┅</span> وقف خسارتك ' : ''}${owned?.target != null ? '<span class="up-t">┅</span> هدفك ' : ''}${owned ? '┅ متوسطك ' : ''}${watched?.buyBelow != null ? '<span style="color:var(--info)">┅</span> سعر الشراء اللي حددته ' : ''}<span style="color:var(--gold)">┅</span> متوسط ٥٠ جلسة</div>` : `<div class="explain"><span style="color:var(--gold)">┅</span> الخط الذهبي: متوسط سعر آخر ٥٠ جلسة</div>`}
  <div class="kv">
    <div class="cell"><div class="k">أعلى ٥٢ أسبوع</div><div class="v">${fmt(q.h52)}</div></div>
    <div class="cell"><div class="k">أدنى ٥٢ أسبوع</div><div class="v">${fmt(q.l52)}</div></div>
    <div class="cell"><div class="k">أداء شهر / ٣ أشهر</div><div class="v"><span class="${dir(perf(q, 21))}-t">${pct(perf(q, 21))}</span> / <span class="${dir(perf(q, 63))}-t">${pct(perf(q, 63))}</span></div></div>
    <div class="cell"><div class="k">مدى اليوم</div><div class="v">${fmt(q.dl)} – ${fmt(q.dh)}</div></div>
    ${isIdx ? '' : `<div class="cell"><div class="k">توزيعات آخر سنة</div><div class="v">${q.div ? fmt(q.div) + ' ريال' : 'ما وزّع'}</div></div>
    <div class="cell"><div class="k">عائد التوزيعات</div><div class="v">${yl != null ? yl.toFixed(1) + '%' : '—'}</div></div>`}
  </div>
  <div class="note">
    ${pos != null ? `• السعر عند ${num(pos.toFixed(0) + '%')} من مدى السنة (٠٪ = أدنى سعر، ١٠٠٪ = أعلى سعر).<br>` : ''}
    ${m50 ? `• السعر ${q.p >= m50 ? 'فوق' : 'تحت'} متوسط ٥٠ جلسة (${num(fmt(m50))})، يعني الاتجاه العام ${q.p >= m50 ? 'صاعد' : 'هابط'} حالياً.<br>` : ''}
    ${r != null ? `• RSI = ${num(r.toFixed(0))}: ${r >= 70 ? 'صعد بسرعة كبيرة مؤخراً.' : r <= 30 ? 'نزل بسرعة كبيرة مؤخراً.' : 'حركة عادية.'} هذا وصف للي صار، مو توقع.<br>` : ''}
    ${lastDiv ? `• آخر توزيع: ${num(fmt(lastDiv.a))} ريال بتاريخ ${num(lastDiv.d)}.` : ''}
    ${q.stale ? '<br><span class="stale">• تعذّر تحديث هذا السهم في آخر دورة، والسعر من تحديث سابق.</span>' : ''}
    ${q.synthetic ? '<br>• رسم تاسي تقريبي: محسوب من متوسط حركة ١٣٣ سهم، لأن مصدر الأسعار ما يعطي تاريخ المؤشر. القيمة الأخيرة والتغير اليومي حقيقية.' : ''}
  </div>
  ${owned ? (() => { const h = calc().H.find((x) => x.id === owned.id); return `<div class="kv">
      <div class="cell"><div class="k">تملك</div><div class="v">${num(owned.qty)} سهم بمتوسط ${fmt(owned.cost)}</div></div>
      <div class="cell"><div class="k">ربحك/خسارتك</div><div class="v ${dir(h.pnl)}-t">${sgn(h.pnl)} (${pct(h.pnlPct)})</div></div></div>`; })() : ''}
  ${isIdx ? '' : exitCard(code) + timingCard(code)}
  ${isIdx ? '' : `<button class="btn pri block" data-act="alert" data-code="${esc(code)}">🔔 نبّهني على سعر</button>`}
  ${isIdx ? '' : calcBox(q, owned)}
  ${isIdx ? '' : `<div class="two">
    ${owned ? `<button class="btn pri" data-act="edit-holding" data-id="${owned.id}">تعديل في أسهمي</button>` : `<button class="btn pri" data-act="add-holding" data-code="${esc(code)}">أضفه لأسهمي</button>`}
    ${watched ? `<button class="btn" data-act="edit-watch" data-id="${watched.id}">تعديل المراقبة</button>` : `<button class="btn" data-act="add-watch" data-code="${esc(code)}">راقبه</button>`}
  </div>`}
  <a class="btn ghost block" style="text-align:center;text-decoration:none" href="https://www.saudiexchange.sa/wps/portal/saudiexchange/hidden/company-profile-main/?companySymbol=${encodeURIComponent(code)}" target="_blank" rel="noopener">صفحة الشركة في موقع تداول ↗</a>`;
}

/* حاسبة الشراء: العمولة تقريبية (٠.١٥٥٪ + ضريبة ١٥٪ عليها) */
const FEE = 0.00155 * 1.15;
function calcBox(q, owned) {
  const L = levels(q); const price = L?.near || !L ? q.p : L.entry;
  const def = L ? Math.max(1, Math.floor(Math.min(S.cash * 0.34, (calc().total || S.cash) * 0.25) / price)) : 10;
  return `<section class="card calc" data-price="${price}" data-stop="${L?.stop ?? ''}" data-target="${L?.target ?? ''}" data-div="${q.div || 0}">
    <div class="sec-h"><h2>حاسبة الشراء</h2><span class="meta">بسعر ${num(fmt(price))}</span></div>
    <label class="field">كم سهم؟<input id="calcQty" class="n" inputmode="numeric" value="${def}"></label>
    <div id="calcOut">${calcOut(def, price, L, q.div || 0)}</div>
  </section>`;
}
function calcOut(n, price, L, div) {
  if (!n || n <= 0) return '';
  const cost = n * price, fee = cost * FEE, total = cost + fee;
  const left = (S.cash || 0) - total;
  return `<div class="kv">
    <div class="cell"><div class="k">المبلغ مع العمولة</div><div class="v">${fmt(total)}</div></div>
    <div class="cell"><div class="k">العمولة تقريباً</div><div class="v">${fmt(fee)}</div></div>
    ${L ? `<div class="cell"><div class="k">لو ضرب الوقف ${fmt(L.stop)}</div><div class="v down-t">${sgn(n * L.stop * (1 - FEE) - total)}</div></div>
    <div class="cell"><div class="k">لو وصل الهدف ${fmt(L.target)}</div><div class="v up-t">${sgn(n * L.target * (1 - FEE) - total)}</div></div>` : ''}
    <div class="cell"><div class="k">توزيعات بالسنة</div><div class="v">${fmt(n * div)}</div></div>
    <div class="cell"><div class="k">يبقى من سيولتك</div><div class="v ${left < 0 ? 'down-t' : ''}">${fmt(left)}</div></div>
  </div>${left < 0 ? '<div class="whyline down-t">المبلغ أكبر من سيولتك.</div>' : ''}`;
}
function shForm(st) {
  const H = st.type === 'holding';
  const rec = st.id ? (H ? S.holdings : S.watch).find((x) => x.id === st.id) : null;
  const code = st.code ?? rec?.code ?? '';
  const q = Q(code); const nm = q?.n || rec?.name || '';
  const v = (k) => (rec && rec[k] != null ? esc(rec[k]) : '');
  const picker = !code || st.picking;
  const res = picker ? TICK.filter((t) => !st.q || t.name.includes(st.q) || t.code.startsWith(st.q)).slice(0, 40) : [];
  return `<div class="sh-h"><h2>${rec ? 'تعديل' : H ? 'إضافة سهم تملكه' : 'إضافة للمراقبة'}</h2>
    <button class="btn ghost" data-act="close">إغلاق</button></div>
  <form class="form" id="recForm" autocomplete="off">
    ${picker ? `<label class="field">اختر السهم<input id="pickQ" type="search" placeholder="اكتب اسم الشركة أو الرمز" value="${esc(st.q || '')}"></label>
      <div class="picker">${res.map((t) => `<button type="button" data-act="pick" data-code="${t.code}"><span>${esc(t.name)}</span><span class="code">${t.code}</span></button>`).join('')}
      ${st.q && /^\d{4}$/.test(st.q) && !TICK.find((t) => t.code === st.q) ? `<button type="button" data-act="pick" data-code="${esc(st.q)}"><span>رمز ${esc(st.q)} (سعر يدوي)</span><span class="code">غير متابع</span></button>` : ''}</div>`
    : `<div class="picked"><span>${esc(nm || 'رمز ' + code)} <span class="code">${esc(code)}</span></span>${rec ? '' : `<button type="button" class="btn ghost" data-act="repick">تغيير</button>`}</div>
      ${q ? `<div class="explain">السعر الحالي ${num(fmt(q.p))}${q.div ? ` · توزيعات آخر سنة ${num(fmt(q.div))} ريال` : ''}</div>` : ''}
      ${!q ? `<label class="field">اسم الشركة<input id="f-name" value="${v('name')}" required></label>` : ''}
      ${H ? `<div class="two"><label class="field">الكمية<input id="f-qty" class="n" inputmode="decimal" required value="${v('qty')}"></label>
        <label class="field">متوسط سعر الشراء<input id="f-cost" class="n" inputmode="decimal" required value="${v('cost')}"></label></div>
        <div class="two"><label class="field">وقف الخسارة <small>اختياري</small><input id="f-stop" class="n" inputmode="decimal" value="${v('stop')}"></label>
        <label class="field">الهدف <small>اختياري</small><input id="f-target" class="n" inputmode="decimal" value="${v('target')}"></label></div>
        ${!q ? `<label class="field">السعر الحالي (يدوي)<input id="f-manual" class="n" inputmode="decimal" value="${v('manual')}"></label>` : ''}
        ${(() => { const L = levels(q); return L ? `<button type="button" class="btn block" data-act="use-levels" data-stop="${L.stop}" data-target="${L.target}">استخدم المقترح: وقف ${num(fmt(L.stop))} وهدف ${num(fmt(L.target))}</button>` : ''; })()}
        <div class="explain">وقف الخسارة: السعر اللي لو نزل له السهم تطلع منه. الهدف: السعر اللي لو وصله تفكر تبيع.</div>`
      : `<label class="field">أشتري إذا نزل تحت<input id="f-buy" class="n" inputmode="decimal" value="${v('buyBelow')}"></label>
        <label class="field">ملاحظتك <small>ليش تراقبه؟</small><input id="f-note" value="${v('note')}"></label>`}
      <button class="btn pri block" type="submit">حفظ</button>
      ${rec ? `<button class="btn ${st.confirmDel ? 'danger' : 'ghost'} block" type="button" data-act="del">${st.confirmDel ? 'اضغط مرة ثانية للتأكيد' : 'حذف'}</button>` : ''}`}
  </form>`;
}

function shSettings(st) {
  const json = JSON.stringify(S);
  const ios = /iphone|ipad|ipod/i.test(navigator.userAgent);
  return `<div class="sh-h"><h2>الإعدادات</h2><button class="btn ghost" data-act="close">إغلاق</button></div>
  <div class="s-card"><b>${simple ? 'أنت على الوضع البسيط' : 'أنت على الوضع المتقدم'}</b><div class="s-sub">${simple ? 'المتقدم فيه التحليل الكامل والرسومات وكل أسهم السوق.' : 'البسيط فيه خطواتك بس، بدون مصطلحات.'}</div>
    <button class="btn block" data-act="${simple ? 'mode-adv' : 'mode-simple'}">${simple ? 'افتح الوضع المتقدم' : 'ارجع للوضع البسيط'}</button></div>
  <button class="btn pri block" data-act="alerts">🔔 التنبيهات والمحرك والودجيت</button>
  <button class="btn block" data-act="scan">📷 حدّث محفظتي من صورة</button>
  <form class="form" id="aiPassForm" autocomplete="off"><label class="field">رمز المساعد (بس لو حطيت AI_PASS في Netlify)<input id="f-aipass" autocapitalize="off" autocorrect="off" spellcheck="false" value="${esc(aiPass())}"></label><button class="btn block" type="submit">حفظ الرمز</button></form>
  <form class="form" id="cashForm"><label class="field">السيولة النقدية (ريال)<input id="f-cash" class="n" inputmode="decimal" value="${S.cash ?? ''}"></label>
    <button class="btn pri block" type="submit">حفظ السيولة</button></form>
  ${S.plan?.approved ? `<div class="s-card"><b>🎲 المضاربة: ${S.plan.spec?.on ? `مفعّلة (${num(fmt(S.plan.spec.budget, 0))} ريال)` : 'موقفة'}</b>
    ${S.plan.spec?.on ? '<button class="btn block" data-act="spec-off">أوقف المضاربة (الصفقات المفتوحة تكمل)</button>' : '<button class="btn block" data-act="spec-on" data-pct="0.1">فعّل المضاربة بـ ١٠٪</button>'}</div>` : ''}
  ${S.plan?.approved ? `<form class="form" id="planForm"><b>إعدادات الخطة</b>
    <div class="two"><label class="field">تقسيم السيولة على كم شهر<input id="pl-months" class="n" inputmode="numeric" value="${S.plan.months}"></label>
    <label class="field">الاحتياط الكاش (%)<input id="pl-buffer" class="n" inputmode="decimal" value="${Math.round(S.plan.buffer * 100)}"></label></div>
    <button class="btn block" type="submit">حفظ إعدادات الخطة</button></form>
  <button class="btn ${st.confirmStop ? 'danger' : 'ghost'} block" data-act="stop-plan">${st.confirmStop ? 'متأكد؟ اضغط مرة ثانية' : 'إيقاف الخطة'}</button>` : ''}
  <div class="note"><b>إضافة التطبيق للشاشة الرئيسية</b><br>${ios ? 'في Safari: زر المشاركة (المربع والسهم) ← «إضافة إلى الشاشة الرئيسية».' : 'في Chrome: القائمة ⋮ ← «تثبيت التطبيق» أو «إضافة إلى الشاشة الرئيسية».'}</div>
  <form class="form" id="vaultForm" autocomplete="off"><label class="field">تحميل محفظة برمز<input id="f-vault" class="n" autocapitalize="off" autocorrect="off" spellcheck="false" placeholder="الرمز"></label>
    <button class="btn block" type="submit">تحميل (يستبدل بياناتك الحالية)</button></form>
  <div class="note"><b>نسخة احتياطية</b><br>بياناتك محفوظة في هذا الجهاز بس. انسخ النص وخزّنه في الملاحظات، أو استخدمه تنقل بياناتك لجهاز ثاني.</div>
  <label class="field">بياناتك<textarea id="f-backup" rows="3" readonly class="num" style="text-align:left">${esc(json)}</textarea></label>
  <button class="btn block" data-act="copy">نسخ</button>
  <label class="field">استرجاع من نسخة<textarea id="f-restore" rows="3" class="num" style="text-align:left" placeholder="الصق النسخة هنا"></textarea></label>
  <button class="btn block" data-act="restore">استرجاع</button>
  <button class="btn ${st.confirmWipe ? 'danger' : 'ghost'} block" data-act="wipe">${st.confirmWipe ? 'متأكد؟ اضغط مرة ثانية' : 'مسح كل بياناتي'}</button>`;
}

function shImport(st) {
  return `<div class="sh-h"><h2>استيراد محفظة</h2></div>
  <div class="note">الرابط فيه محفظة: ${num(st.data.holdings?.length || 0)} سهم مملوك، ${num(st.data.watch?.length || 0)} للمراقبة، وسيولة ${num(fmt(st.data.cash))} ريال.${S.holdings.length || S.watch.length ? '<br><b>تنبيه:</b> بتنستبدل بياناتك الحالية في هذا الجهاز.' : ''}</div>
  <button class="btn pri block" data-act="do-import">استيراد</button><button class="btn ghost block" data-act="close">إلغاء</button>`;
}

/* ───────── الأحداث ───────── */
function toast(t) { const el = $('#toast'); el.textContent = t; el.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => (el.hidden = true), 2200); }
function go(v) { view = v; render(); window.scrollTo({ top: 0 }); try { history.replaceState(null, '', '#' + v); } catch {} }

document.addEventListener('click', async (e) => {
  const t = e.target.closest('[data-act],[data-v]'); if (!t) return;
  if (t.dataset.v) return go(t.dataset.v);
  const a = t.dataset.act, st = sheetState;
  switch (a) {
    case 'detail': openSheet({ type: 'detail', code: t.dataset.code }); break;
    case 'bars': st.bars = +t.dataset.n; renderSheet(); break;
    case 'rng': st.rng = /^\d+$/.test(t.dataset.n) ? +t.dataset.n : t.dataset.n; renderSheet(); break;
    case 'use-levels': { const a = $('#f-stop'), b = $('#f-target'); if (a) a.value = t.dataset.stop; if (b) b.value = t.dataset.target; toast('حطيت المستويات المقترحة، اضغط حفظ'); break; }
    case 'close': closeSheet(); break;
    case 'alerts': openSheet({ type: 'alerts' }); pingApi().then(() => sheetState?.type === 'alerts' && renderSheet()); break;
    case 'alert': openSheet({ type: 'alert', code: t.dataset.code, act: S.holdings.some((h) => h.code === t.dataset.code) ? 'sell' : 'buy' }); break;
    case 'al-pick': openSheet({ type: 'al-pick' }); break;
    case 'al-fill': { st.price = t.dataset.v; st.act = t.dataset.a; st.note = $('#al-note')?.value || st.note; renderSheet(); break; }
    case 'al-act': { st.act = t.dataset.a; st.price = $('#al-price')?.value ?? st.price; st.note = $('#al-note')?.value || st.note; renderSheet(); break; }
    case 'al-del': { S.alerts = (S.alerts || []).filter((x) => x.id !== t.dataset.id); save(); syncSoon(); render(); if (st) renderSheet(); toast('انحذف التنبيه'); break; }
    case 'al-rearm': { const x = (S.alerts || []).find((y) => y.id === t.dataset.id); if (x) { delete x.firedAt; delete x.firedP; delete x.seen; x.on = true; x.rev = (x.rev || 0) + 1; save(); syncSoon(); render(); if (st) renderSheet(); toast('رجع يراقب'); } break; }
    case 'rem-seen': { const x = (S.reminders || []).find((y) => y.id === t.dataset.id); if (x) { x.seen = true; save(); render(); } break; }
    case 'rem-del': { S.reminders = (S.reminders || []).filter((y) => y.id !== t.dataset.id); save(); syncSoon(); render(); renderSheet(); toast('انشال التذكير'); break; }
    case 'al-seen': { const x = (S.alerts || []).find((y) => y.id === t.dataset.id); if (x) { x.seen = true; save(); render(); } break; }
    case 'push-on': enablePush(); break;
    case 'move-home': {
      let hist = []; try { hist = JSON.parse(localStorage.getItem('mahfazti.hist')) || []; } catch {}
      const bytes = new TextEncoder().encode(JSON.stringify({ ...S, _hist: hist }));
      let bin = ''; bytes.forEach((b) => (bin += String.fromCharCode(b)));
      location.href = NEW_HOME.replace(/\/?$/, '/') + '#import=' + btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
      break;
    }
    case 'push-off': disablePush(); break;
    case 'push-test': { const d = await syncAlerts({ test: true }); toast(d?.test === 'ok' ? 'أرسلت إشعار تجربة' : 'ما وصل. جرّب «أوقفها» ثم فعّلها من جديد'); break; }
    case 'widget': openSheet({ type: 'widget' }); break;
    case 'widget-copy': { const code = widgetScript(); try { await navigator.clipboard.writeText(code); toast('انسخ ✓ الحين الصقه في Scriptable'); } catch { toast('ما قدرت أنسخ تلقائياً'); } break; }
    case 'settings': openSheet({ type: 'settings' }); break;
    case 'add-holding': openSheet({ type: 'holding', code: t.dataset.code || null }); break;
    case 'add-watch': openSheet({ type: 'watch', code: t.dataset.code || null }); break;
    case 'edit-holding': openSheet({ type: 'holding', id: t.dataset.id }); break;
    case 'edit-watch': openSheet({ type: 'watch', id: t.dataset.id }); break;
    case 'edit-holding-code': { const h = S.holdings.find((x) => x.code === t.dataset.code); if (h) openSheet({ type: 'holding', id: h.id }); break; }
    case 'pick': st.code = t.dataset.code; st.picking = false; renderSheet(); break;
    case 'repick': st.picking = true; st.code = null; renderSheet(); break;
    case 'del': {
      if (!st.confirmDel) { st.confirmDel = true; renderSheet(); setTimeout(() => { if (sheetState === st) { st.confirmDel = false; renderSheet(); } }, 4000); break; }
      const k = st.type === 'holding' ? 'holdings' : 'watch'; S[k] = S[k].filter((x) => x.id !== st.id); save(); closeSheet(); render(); toast('انحذف'); break;
    }
    case 'approve-plan': {
      S.plan = Object.assign(planDefaults(), { approved: session().date }); save(); syncPlan(); closeSheet(); render(); window.scrollTo({ top: 0 }); toast(simple ? 'بدأنا! هذي خطواتك' : 'بدأت الخطة'); break;
    }
    case 'rules-full': openSheet({ type: 'rules' }); break;
    case 'mode-adv': setMode(true); break;
    case 'mode-simple': setMode(false); break;
    case 'shold': openSheet({ type: 'shold', code: t.dataset.code }); break;
    case 'smsort': smSort = t.dataset.k; smLimit = 15; render(); break;
    case 'smmore': smLimit += 30; render(); break;
    case 'watch-add': if (!S.watch.some((w) => w.code === t.dataset.code)) S.watch.push({ id: uid(), code: t.dataset.code }); save(); renderSheet(); render(); toast('أضفته للمراقبة 👀'); break;
    case 'watch-del': S.watch = S.watch.filter((w) => w.code !== t.dataset.code); save(); renderSheet(); render(); toast('شلته من المراقبة'); break;
    case 's-done': { const stp = planSteps(calc()).find((x) => x.id === t.dataset.id); if (stp) openSheet({ type: 'sdone', step: stp }); break; }
    case 'sdone-same': applyFill(st.step, st.step.qty, likelyPx(st.step)); closeSheet(); render(); toast('تمام! حدّثت فلوسك ✓'); break;
    case 'sdone-edit': st.edit = true; renderSheet(); break;
    case 'copy-val': { const val = t.dataset.val; try { await navigator.clipboard.writeText(val); toast('انسخ: ' + val); } catch { toast(val); } break; }
    case 'pick-open': openPick = (t.getAttribute('aria-expanded') === 'true') ? '' : t.dataset.code; render(); break;
    case 'grow-add': growAdd = +t.dataset.n; render(); break;
    case 'grow-y': growY = +t.dataset.n; render(); break;
    case 'go-buy': { const x = planSteps(calc()).find((y) => y.side === 'buy' && y.code === t.dataset.code && !y.spec); if (x) openStep = x.id; go('today'); if (!x) toast('خطوة الشراء خلصت أو أجّلتها اليوم'); else setTimeout(() => document.querySelector(`[data-key="${x.id}"]`)?.scrollIntoView({ block: 'start', behavior: 'smooth' }), 60); break; }
    case 'step-open': openStep = t.dataset.id; render(); document.querySelector(`[data-key="${openStep}"]`)?.scrollIntoView({ block: 'start', behavior: 'smooth' }); break;
    case 'step-ok': S.plan.steps[t.dataset.id] = { s: 'done', d: session().date }; save(); render(); break;
    case 'step-skip': S.plan.steps[t.dataset.id + '#skip'] = { s: 'skip', d: session().date }; save(); render(); toast('تمام، بنرجع لها الجلسة الجاية'); break;
    case 'step-placed': {
      const id = t.dataset.id;
      if (id.startsWith('spec-tgt-')) { const tr = S.plan.spec?.trades?.find((x) => x.id === id.slice(9)); if (tr) tr.tgtPlaced = true; }
      S.plan.steps[id] = { s: 'placed', d: session().date }; save(); render(); toast('ممتاز. بتابعه لك كل يوم'); break;
    }
    case 'spec-on': {
      const c = calc(), pc = +t.dataset.pct || 0.1;
      S.plan.spec = Object.assign({ trades: [] }, S.plan.spec || {}, { on: true, pct: pc, budget: S.plan.spec?.budget || Math.round(c.total * pc), started: S.plan.spec?.started || session().date });
      if (S.plan.month && !S.plan.month.picks.some((x) => x.done)) S.plan.month = null;
      save(); syncPlan(); render(); toast('فعّلت المضاربة'); break;
    }
    case 'spec-off': if (S.plan.spec) { S.plan.spec.on = false; save(); closeSheet(); render(); toast('وقفت المضاربة'); } break;
    case 'step-fill': { const stp = planSteps(calc()).find((x) => x.id === t.dataset.id); if (stp) openSheet({ type: 'fill', step: stp }); break; }
    case 'xp-apply': {
      const h = S.holdings.find((x) => x.code === t.dataset.code); if (!h) break;
      const d = t.dataset; h.stop = +d.stop; h.target = +d.t1;
      h.xp = { at: session().date, stop: +d.stop, t1: +d.t1, t2: +d.t2, hi: Q(h.code)?.p || 0 };
      save(); render(); toast('اعتمدت مخطط الخروج. بنبهك عند كل مستوى'); break;
    }
    case 'xp-done': {
      const h = S.holdings.find((x) => x.code === t.dataset.code); if (!h?.xp) break;
      if (t.dataset.k === '1') { h.xp.t1done = true; h.target = h.xp.t2; } else { h.xp.t2done = true; h.target = null; }
      save(); render(); toast('تمام. عدّل الكمية في أسهمك لو ما عدلتها'); break;
    }
    case 'xp-off': { const h = S.holdings.find((x) => x.code === t.dataset.code); if (h?.xp) { delete h.xp; save(); render(); toast('ألغيت المخطط. وقفك وهدفك باقيين، تقدر تعدلهم'); } break; }
    case 'keep-holding': { const h = S.holdings.find((x) => x.code === t.dataset.code); if (h) { h.keep = true; delete S.plan.exits[h.code]; save(); render(); toast('طلّعته من الخطة، ما راح أطلب منك تبيعه'); } break; }
    case 'stop-plan': if (!st.confirmStop) { st.confirmStop = true; renderSheet(); break; } S.plan = planDefaults(); save(); closeSheet(); render(); toast('وقفت الخطة'); break;
    case 'sort': mktSort = t.dataset.k; render(); break;
    case 'sector': smLimit = 15; mktSector = mktSector === t.dataset.k && t.classList.contains('tile') ? '' : t.dataset.k; render(); break;
    case 'copy': { const ta = $('#f-backup'); try { await navigator.clipboard.writeText(ta.value); toast('انسخت'); } catch { ta.select(); toast('حدد النص وانسخه'); } break; }
    case 'restore': {
      try { const d = JSON.parse($('#f-restore').value); if (!Array.isArray(d.holdings)) throw 0; S = Object.assign(blank(), d); save(); closeSheet(); render(); toast('تم الاسترجاع'); }
      catch { toast('النص مو نسخة صحيحة'); } break;
    }
    case 'wipe': if (!st.confirmWipe) { st.confirmWipe = true; renderSheet(); break; } S = blank(); save(); closeSheet(); render(); toast('انمسحت البيانات'); break;
    case 'do-import':
      if (st.data._hist) { try { localStorage.setItem('mahfazti.hist', JSON.stringify(st.data._hist)); } catch {} delete st.data._hist; }
      if (DEFAULT_API) delete st.data.api;
      S = Object.assign(blank(), { alerts: S.alerts, moveAlert: S.moveAlert, api: S.api }, st.data); save(); closeSheet(); render(); toast('تم استيراد محفظتك'); syncSoon(); break;
    case 'install': if (deferredInstall) { deferredInstall.prompt(); deferredInstall = null; $('#installBar').hidden = true; } break;
    case 'hide-install': $('#installBar').hidden = true; try { localStorage.setItem('mahfazti.noinstall', '1'); } catch {} break;
  }
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && sheetState) closeSheet();
  if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('.alert[role=button]')) { e.preventDefault(); e.target.click(); }
});
$('#scrim').addEventListener('click', closeSheet);
$('#settingsBtn').addEventListener('click', () => openSheet({ type: 'settings' }));
$('#refreshBtn').addEventListener('click', () => fetchMarket(true));

document.addEventListener('input', (e) => {
  if (e.target.id === 'calcQty') {
    const box = e.target.closest('.calc'); const n = parseInt(e.target.value, 10);
    const L = box.dataset.stop ? { stop: +box.dataset.stop, target: +box.dataset.target } : null;
    $('#calcOut').innerHTML = calcOut(n, +box.dataset.price, L, +box.dataset.div); return;
  }
  if (e.target.id === 'chkQ') { chkQ = e.target.value; $('#chkOut').innerHTML = chkOut(); return; }
  if (e.target.id === 'mktSearch') {
    mktQuery = e.target.value; smLimit = 15; const pos = e.target.selectionStart; render();
    const el = $('#mktSearch'); if (el) { el.focus(); el.setSelectionRange(pos, pos); }
  }
  if (e.target.id === 'al-price') {
    const q = Q(sheetState.code), pr = N(e.target.value), el = $('#al-hint'); if (!el) return;
    el.innerHTML = pr != null && q?.p ? `${pr >= q.p ? '⬆️ يعني لو طلع لـ' : '⬇️ يعني لو نزل لـ'} ${num(fmt(pr))} أو ${pr >= q.p ? 'فوق' : 'تحت'} (${pct((pr - q.p) / q.p * 100)} عن الحين)` : 'اكتب السعر، وأنا أعرف لحالي إذا تقصد طلوع أو نزول.';
    return;
  }
  if (e.target.id === 'f-move') { S.moveAlert = +e.target.value; save(); syncSoon(); toast('انحفظ'); return; }
  if (e.target.id === 'pickQ') {
    sheetState.q = e.target.value.trim(); const pos = e.target.selectionStart; renderSheet();
    const el = $('#pickQ'); if (el) { el.focus(); el.setSelectionRange(pos, pos); }
  }
});

document.addEventListener('submit', (e) => {
  e.preventDefault();
  const g = (id) => { const el = $('#' + id); return el ? el.value.trim() : ''; };
  if (e.target.id === 'vaultForm') { openVault(g('f-vault')); return; }
  if (e.target.id === 'fillForm') {
    const qty = parseInt(g('fl-qty'), 10), price = N(g('fl-price'));
    if (!qty || !price) return toast('اكتب الكمية والسعر');
    applyFill(sheetState.step, qty, price); closeSheet(); render(); toast('حدّثت أسهمك وسيولتك'); return;
  }
  if (e.target.id === 'planForm') {
    const m = parseInt(g('pl-months'), 10), b = N(g('pl-buffer'));
    if (m >= 1 && m <= 24) S.plan.months = m; if (b != null && b >= 0 && b <= 50) S.plan.buffer = b / 100;
    S.plan.month = null; save(); syncPlan(); render(); toast('انحفظت إعدادات الخطة'); return;
  }
  if (e.target.id === 'alertForm') {
    const st = sheetState, q = Q(st.code), pr = N(g('al-price'));
    if (!pr || pr <= 0) return toast('اكتب السعر');
    S.alerts = S.alerts || [];
    S.alerts.push({ id: uid(), code: st.code, op: q?.p && pr < q.p ? '<=' : '>=', price: pr, act: st.act || 'note', note: g('al-note'), on: true, rev: 1, at: new Date().toISOString() });
    save(); syncSoon(); st.price = ''; st.note = ''; renderSheet(); render();
    toast(apiBase() && pushOn() ? 'انحفظ ✓ بيوصلك إشعار خلال دقايق من وصوله' : 'انحفظ ✓ فعّل الإشعارات عشان يوصلك وهو مقفول'); return;
  }
  if (e.target.id === 'apiForm') {
    let v = g('f-api'); if (v && !/^https?:\/\//.test(v)) v = 'https://' + v;
    S.api = v.replace(/\/+$/, ''); save();
    pingApi().then(() => { toast(!S.api ? 'شلت الربط' : apiOk ? 'المحرك مربوط ✓' : 'الرابط ما يرد. تأكد منه'); if (apiOk) syncAlerts(); renderSheet(); });
    return;
  }
  if (e.target.id === 'cashForm') { const v = N(g('f-cash')); if (v != null) { S.cash = v; save(); render(); toast('انحفظت السيولة'); } return; }
  if (e.target.id !== 'recForm') return;
  const st = sheetState; const H = st.type === 'holding'; const list = H ? S.holdings : S.watch;
  const rec = st.id ? list.find((x) => x.id === st.id) : { id: uid() };
  rec.code = st.code ?? rec.code;
  if (!Q(rec.code)) rec.name = g('f-name') || rec.name || rec.code; else delete rec.name;
  if (H) {
    rec.qty = N(g('f-qty')); rec.cost = N(g('f-cost')); rec.stop = N(g('f-stop')); rec.target = N(g('f-target'));
    if (!Q(rec.code)) rec.manual = N(g('f-manual'));
    if (!rec.qty || rec.cost == null) return toast('اكتب الكمية ومتوسط السعر');
  } else { rec.buyBelow = N(g('f-buy')); rec.note = g('f-note'); }
  if (!st.id) list.push(rec);
  save(); closeSheet(); render(); toast('انحفظ');
});

async function openVault(code) {
  if (!code) return toast('اكتب الرمز');
  try {
    const v = await (await fetch(DATA + 'vault.json?t=' + Date.now())).json();
    const b = (x) => Uint8Array.from(atob(x), (c) => c.charCodeAt(0));
    const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(code.trim()), 'PBKDF2', false, ['deriveKey']);
    const key = await crypto.subtle.deriveKey({ name: 'PBKDF2', salt: b(v.salt), iterations: v.iter, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b(v.iv) }, key, b(v.ct));
    const d = JSON.parse(new TextDecoder().decode(pt));
    S = Object.assign(blank(), { alerts: S.alerts, moveAlert: S.moveAlert, api: S.api }, d); save(); render(); toast('انحمّلت محفظتك'); syncSoon();
  } catch { toast('الرمز غلط'); }
}

/* ───────── التثبيت ───────── */
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault(); deferredInstall = e;
  try { if (localStorage.getItem('mahfazti.noinstall')) return; } catch {}
  const b = $('#installBar'); b.hidden = false;
  b.innerHTML = `<span>ثبّت <b>محفظتي 1</b> على شاشتك الرئيسية</span><button class="btn pri" data-act="install">تثبيت</button><button class="x" data-act="hide-install" aria-label="إخفاء">×</button>`;
});
function iosHint() {
  const standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  if (standalone || !/iphone|ipad|ipod/i.test(navigator.userAgent)) return;
  try { if (localStorage.getItem('mahfazti.noinstall')) return; } catch {}
  const b = $('#installBar'); b.hidden = false;
  b.innerHTML = `<span>لإضافة <b>محفظتي 1</b> للشاشة: زر المشاركة <span aria-hidden="true">⬆︎</span> ← «إضافة إلى الشاشة الرئيسية»</span><button class="x" data-act="hide-install" aria-label="إخفاء">×</button>`;
}

/* ───────── استيراد من الرابط ───────── */
function readImportHash() {
  const m = location.hash.match(/^#import=([A-Za-z0-9_-]+)/); if (!m) return null;
  try {
    const b64 = m[1].replace(/-/g, '+').replace(/_/g, '/');
    const bin = atob(b64 + '==='.slice((b64.length + 3) % 4));
    const data = JSON.parse(new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0))));
    history.replaceState(null, '', location.pathname);
    return Array.isArray(data.holdings) ? data : null;
  } catch { return null; }
}

function openStock(code) { if (!code) return; openSheet({ type: simple ? 'shold' : 'detail', code }); }
function openFromHash() {
  const m = location.hash.match(/^#stock=(\w+)/); if (!m) return;
  try { history.replaceState(null, '', location.pathname); } catch {}
  const a = (S.alerts || []).find((x) => x.code === m[1] && x.firedAt && !x.seen);
  openStock(m[1]); if (a) pullAlerts();
}

/* ───────── التشغيل ───────── */
async function boot() {
  const h = location.hash.slice(1); if (['today', 'buy', 'money', 'smarket', 'help', 'steps', 'home', 'holdings', 'market', 'watch', 'learn'].includes(h)) view = h;
  if (simple && !SIMPLE_VIEWS.includes(view)) view = 'today';
  if (!simple && SIMPLE_VIEWS.includes(view)) view = 'steps';
  renderTabs();
  const imp = readImportHash();
  try { TICK = await (await fetch(DATA + 'tickers.json')).json(); } catch { TICK = []; }
  try { NOTES = await (await fetch(DATA + 'notes.json?t=' + Date.now())).json(); } catch { NOTES = {}; }
  try { FUND = await (await fetch(DATA + 'fundamentals.json?t=' + Date.now())).json(); } catch { FUND = {}; }
  await fetchSignals();
  await fetchMarket(false);
  syncPlan(); render();
  checkLocal();
  if (imp) openSheet({ type: 'import', data: imp });
  openFromHash();
  iosHint();
  if (apiBase()) { pingApi(); syncAlerts(); }
  // وقت التداول: أسهمك من المحرك كل ٣٠ ثانية، وكل السوق كل ~٧٠ ثانية، والبيانات الكاملة كل ٥ دقائق
  setInterval(() => { if (document.visibilityState === 'visible' && marketOpen() && apiBase()) fetchApiQuotes(); }, 30000);
  if (marketOpen() && apiBase()) fetchApiQuotes();
  setInterval(() => { if (document.visibilityState === 'visible' && marketOpen()) fetchLive(); }, 70000);
  setInterval(() => { if (document.visibilityState === 'visible' && marketOpen()) fetchMarket(false).then(fetchLive); }, 300000);
  if (marketOpen()) fetchLive();
  setInterval(renderStatus, 30000);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    pullAlerts();
    if (Date.now() - lastFetch > 60000) fetchMarket(false).then(() => { if (marketOpen()) { fetchLive(); fetchApiQuotes(); } });
  });
  window.addEventListener('hashchange', openFromHash);
  if ('serviceWorker' in navigator) {
    // لما ينزل تحديث للتطبيق، يعيد التحميل مرة وحدة عشان تشوف النسخة الجديدة فوراً
    let reloaded = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => { if (!reloaded) { reloaded = true; location.reload(); } });
    navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then((r) => r.update()).catch(() => {});
    // ضغطت على إشعار؟ نفتح السهم
    navigator.serviceWorker.addEventListener('message', (e) => { if (e.data?.open) openStock(e.data.open); });
  }
}
/* ───────── المساعد الذكي (Claude عن طريق Netlify) + قراءة صورة المحفظة ───────── */
const CHAT_KEY = 'mahfazti.chat';
let CHAT = (() => { try { return JSON.parse(localStorage.getItem(CHAT_KEY)) || []; } catch { return []; } })();
let chatDraft = (() => { try { return localStorage.getItem('mahfazti.draft') || ''; } catch { return ''; } })();
let chatBusy = false, chatImgs = [];
const saveChat = () => { try { localStorage.setItem(CHAT_KEY, JSON.stringify(CHAT.slice(-30).map((m) => ({ role: m.role, text: m.text, img: m.images?.length || m.img || 0, ...(m.acts?.length ? { acts: m.acts } : {}) })))); } catch {} };
const aiPass = () => { try { return localStorage.getItem('mahfazti.aipass') || ''; } catch { return ''; } };
const aiUrl = () => apiBase() ? apiBase() + '/api/ai' : '';

// نصغّر الصورة قبل الإرسال (أسرع وأرخص)
function shrinkImg(file, max = 1600) {
  return new Promise((res, rej) => {
    const url = URL.createObjectURL(file); const im = new Image();
    im.onload = () => { const k = Math.min(1, max / Math.max(im.width, im.height)); const c = document.createElement('canvas');
      c.width = Math.round(im.width * k); c.height = Math.round(im.height * k); c.getContext('2d').drawImage(im, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url); res(c.toDataURL('image/jpeg', 0.85)); };
    im.onerror = () => { URL.revokeObjectURL(url); rej(new Error('img')); }; im.src = url;
  });
}
function pickImages(multi) {
  return new Promise((res) => { const i = document.createElement('input'); i.type = 'file'; i.accept = 'image/*'; i.multiple = !!multi;
    i.onchange = async () => { const fs = [...(i.files || [])].slice(0, 4); const out = []; for (const f of fs) { try { out.push(await shrinkImg(f)); } catch {} } res(out); };
    i.click(); });
}

// كل اللي يعرفه التطبيق الحين، نرسله للمساعد عشان يجاوب على محفظتك أنت
function aiContext() {
  const c = calc(), P = S.plan, ses = session();
  const L = [];
  const now = new Date(Date.now() + 3 * 3600e3);
  L.push(`# الوقت: ${AR_DAYS[now.getUTCDay()]} ${now.toISOString().slice(0, 16).replace('T', ' ')} بتوقيت الرياض. السوق ${marketOpen() ? 'مفتوح الحين' : 'مقفل الحين'} (التداول الأحد-الخميس ١٠:٠٠-٣:٠٠). ${ses.live ? 'جلسة اليوم' : 'الجلسة الجاية'}: ${ses.label}.`);
  L.push(`# الشاشة اللي هو فيها: ${view}${sheetState?.code ? ' · فاتح سهم ' + sheetState.code : ''}. الوضع: ${simple ? 'بسيط' : 'متقدم'}.`);
  const t = Q('TASI'), td = dayChg(t);
  if (t) L.push(`# السوق: تاسي ${fmt(t.p)} (${td ? sgnRaw(td.pct) + '%' : '—'} آخر جلسة).`);
  if (NOTES.market) L.push(`ملخص المحلل (${NOTES.updated || ''}): ${NOTES.market}`);
  L.push(`\n# محفظته: الإجمالي ${fmt(c.total, 0)} ريال، منها كاش ${fmt(S.cash, 0)} ريال. ربح/خسارة الأسهم: ${fmt(c.pnl, 0)} ريال (${c.pnlPct == null ? '—' : sgnRaw(c.pnlPct, 1) + '%'}). توزيعات متوقعة بالسنة ~${fmt(c.income, 0)}.`);
  for (const h of c.H) {
    const role = !P.approved ? '' : h.spec ? 'مضاربة' : P.basket.includes(h.code) ? 'من السلة (نجمع فيه)' : h.keep ? 'تركه برا الخطة' : 'الخطة تبيعه بهدوء';
    const E = P.exits?.[h.code];
    L.push(`- ${nameOf(h)} (${h.code}): ${h.qty} سهم، متوسط شراه ${fmt(h.cost)}، السعر ${fmt(h.p)}، القيمة ${fmt(h.value, 0)}، ${h.pnl >= 0 ? 'ربح' : 'خسارة'} ${fmt(Math.abs(h.pnl), 0)} (${h.pnlPct == null ? '—' : sgnRaw(h.pnlPct, 1) + '%'})، اليوم ${h.dayPct == null ? '—' : sgnRaw(h.dayPct, 1) + '%'}${role ? '، دوره: ' + role : ''}${E ? `، معروض للبيع بـ ${fmt(E.sellAt)} ونطلع لو نزل تحت ${fmt(E.floor)}` : ''}${h.stop != null ? '، حد الأمان ' + fmt(h.stop) : ''}.`);
  }
  if (!c.H.length) L.push('- ما عنده أسهم مسجلة في التطبيق.');
  L.push(`\n# الخطة: ${P.approved ? `مفعّلة من ${P.approved}. السلة (يشتري منها كل شهر بالتدريج على ${P.months} أشهر ويخلي ${Math.round(P.buffer * 100)}٪ كاش): ${P.basket.map((x) => (Q(x)?.n || x) + ' ' + x).join('، ')}.` : 'ما وافق على الخطة للحين (يشوف شرحها في «اليوم» ويضغط «تمام، ابدأ»).'}${specOn() ? ` المضاربة مفعّلة بـ ${fmt(S.plan.spec.budget, 0)} ريال.` : ''}`);
  try { const MP = monthsPlan(c); L.push(`# صفحة «وش أشتري»: دوّر التطبيق في ${TICK.length} شركة. نجح ${scr().ok.length}، واختار: ${scr().basket.map((x) => Q(x)?.n || x).join('، ')}. جدول الشراء التقريبي: ${MP.rows.map((r) => r.name + ': ' + (r.items.map((x) => `${Q(x.code).n} بحوالي ${fmt(x.budget, 0)} ريال${x.done ? ' (اشتراها)' : ''}`).join(' و') || 'توفير')).join('، ')}. «مو الحين» = ما نجح في الفحص والسبب بين قوسين تحت.`); } catch {}
  if (P.approved) {
    let steps = []; try { steps = planSteps(c); } catch {}
    L.push(`# خطوات ${ses.live ? 'اليوم' : 'الجلسة الجاية'} في التطبيق (${steps.length}):`);
    steps.forEach((s, i) => { const p = s.plain || s; L.push(`${i + 1}. ${strip(p.title)}${s.kind === 'order' ? ` — ${s.side === 'buy' ? 'شراء' : 'بيع'} ${s.qty} سهم من ${Q(s.code)?.n || s.code} (${s.code}) بسعر محدد ${fmt(s.price)}` : ''}. ليش: ${strip(p.why)}`); });
  }
  if (S.watch.length) L.push(`# يراقب: ${S.watch.map((w) => (Q(w.code)?.n || w.code) + ' ' + w.code).join('، ')}`);
  const al = (S.alerts || []).filter((a) => !a.firedAt);
  if (al.length) L.push(`# تنبيهات أسعار: ${al.map((a) => `${Q(a.code)?.n || a.code} ${a.code} ${a.op === '>=' ? 'لو طلع لـ' : 'لو نزل لـ'} ${a.price}`).join('، ')}`);
  const rm = (S.reminders || []).filter((r) => !r.firedAt);
  L.push(`# تذكيرات بوقت: ${rm.length ? rm.map((r) => `[id=${r.id}] ${remWhen(r.at)}: ${r.text}`).join('، ') : 'ما فيه'}`);
  L.push(`# الإشعارات على جواله: ${apiBase() && pushOn() ? 'مفعّلة' : 'مو مفعّلة (التنبيهات والتذكيرات ما توصله والتطبيق مقفل لين يفعّلها: open_screen alerts)'}. تنبيه الحركة اليومية: ${S.moveAlert ?? 5 ? (S.moveAlert ?? 5) + '٪' : 'موقف'}.`);
  // تحليل الأسهم اللي تهمه
  // وأي شركة ذكرها في آخر كلامه يروح تحليلها الكامل للمساعد
  const said = CHAT.filter((m) => m.role === 'user').slice(-3).map((m) => m.text).join(' ');
  const asked = TICK.filter((t) => said.includes(t.code) || (t.name.length > 2 && said.includes(t.name.split(' ')[0].length > 3 ? t.name.split(' ')[0] : t.name))).map((t) => t.code).slice(0, 6);
  const codes = [...new Set([sheetState?.code, ...asked, ...c.H.map((h) => h.code), ...(P.basket || []), ...S.watch.map((w) => w.code)].filter(Boolean))];
  L.push('\n# تحليل الأسهم (من ملاحظات المحلل اليومية + أرقام السوق):');
  for (const code of codes.slice(0, 20)) {
    const q = Q(code), n = NOTES.notes?.[code];
    const parts = [`## ${q?.n || code} (${code}) — ${TICK.find((x) => x.code === code)?.sector || ''}`];
    if (q) parts.push(`السعر ${fmt(q.p)}، أعلى/أدنى سنة ${fmt(q.h52)}/${fmt(q.l52)}، شهر ${perf(q, 21) == null ? '—' : perf(q, 21).toFixed(1) + '%'}، ٣ أشهر ${perf(q, 63) == null ? '—' : perf(q, 63).toFixed(1) + '%'}${q.div ? `، توزيع سنوي ${fmt(q.div)} (${(q.div / q.p * 100).toFixed(1)}%)` : ''}${FUND.f?.[code]?.pe > 0 ? '، مكرر الربحية ' + fmt(FUND.f[code].pe, 1) : ''}.`);
    if (n) parts.push(`الأساسيات: ${n.fund}. ${n.text}${n.bull?.length ? ' | يدعمه: ' + n.bull.join('؛ ') : ''}${n.bear?.length ? ' | يخوّف: ' + n.bear.join('؛ ') : ''}${n.watch ? ' | نراقب: ' + n.watch : ''}`);
    L.push(parts.join('\n'));
  }
  L.push('\n# أسعار كل الشركات اللي يتابعها التطبيق (الرمز، الاسم، السعر، تغيّر آخر جلسة، تقييم التطبيق):');
  L.push(TICK.map((t) => { const q = Q(t.code); if (!q) return ''; const d = dayChg(q), v = plainVerdict(buyView(t.code)); return `${t.code} ${t.name} ${fmt(q.p)} ${d ? sgnRaw(d.pct, 1) + '%' : ''} ${v ? v[1] : ''}${pickOf(t.code) === 'no' ? ' (' + scr().by[t.code].fails.join('، ') + ')' : ''}`; }).filter(Boolean).join('\n'));
  return L.join('\n');
}
function strip(h) { const d = document.createElement('div'); d.innerHTML = String(h ?? ''); return d.textContent.replace(/\s+/g, ' ').trim(); }

// تنسيق بسيط للرد: **عريض**، نقاط، وأسطر
function mdLite(t) {
  return esc(t).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/^#{1,4}\s*(.+)$/gm, '<b>$1</b>')
    .replace(/^\s*[-•*]\s+/gm, '• ').replace(/\n/g, '<br>');
}
function chatChips() {
  const plan = S.plan?.approved;
  const own = S.holdings[0]; const on = own ? (Q(own.code)?.n || own.code) : 'أرامكو';
  return [
    plan ? 'وش أسوي اليوم بالضبط؟' : 'اشرح لي الخطة كأني ما أعرف شي',
    'كيف حال محفظتي؟ بكلام بسيط',
    `نبّهني لو ${on} نزل ٥٪`,
    'ذكّرني بكرة الساعة ١٠ الصبح أشيك على خطواتي',
    'وش يعني توزيعات؟',
    'كيف أشتري سهم في الأهلي تداول؟',
  ];
}
function shAI(st) {
  const off = !aiUrl();
  return `<div class="chat-top"><button class="icon-btn" data-act="close" aria-label="رجوع">→</button><div class="chat-ttl"><b>🤖 مساعدك</b><div class="s-sub">يشرح لك، ويحط لك تنبيهات وتذكيرات بنفسه</div></div>${CHAT.length ? '<button class="linkbtn" data-act="ai-clear">محادثة جديدة</button>' : ''}</div>
    ${off ? `<div class="s-warn">المساعد يشتغل من نسخة التطبيق على Netlify. افتح التطبيق من رابط Netlify، أو حط رابط المحرك من ⚙️ ← التنبيهات والمحرك.</div>` : ''}
    <div class="chat" id="chatLog">${CHAT.length ? CHAT.map(bubble).join('') : `<div class="chat-empty"><div class="chat-hi">👋</div><b>أهلاً! أنا مساعدك في الأسهم.</b><div>اسألني أي شي، حتى لو تحسه سؤال بسيط. وأقدر أسوي لك أشياء:</div>
      <ul><li>🔔 «نبّهني لو موبايلي نزل لـ ٥٥»</li><li>⏰ «ذكّرني الخميس الساعة ١٠ أبيع»</li><li>👀 «ضيف الراجحي للمراقبة»</li><li>✍️ «اشتريت ٩ موبايلي بـ ٥٦٫٩» وأسجلها لك</li></ul></div>`}</div>
    <div class="chat-foot">
      <div class="chips chat-chips ${CHAT.length ? '' : 'wrap'}">${chatChips().map((q) => `<button class="chip" data-act="ai-q" data-q="${esc(q)}">${esc(q)}</button>`).join('')}</div>
      <div class="chat-imgs" id="chatImgs">${chatImgs.map((d, i) => `<span><img src="${d}" alt=""><button data-act="ai-img-del" data-i="${i}" aria-label="شيل الصورة">×</button></span>`).join('')}</div>
      <form class="chat-in" id="chatForm" autocomplete="off">
        <button type="button" class="icon-btn" data-act="ai-attach" aria-label="أرفق صورة">📷</button>
        <textarea id="chatText" rows="1" placeholder="اكتب سؤالك أو اطلب شي…" ${off ? 'disabled' : ''}>${esc(chatDraft)}</textarea>
        <button class="btn pri send" type="submit" aria-label="إرسال" ${off || chatBusy ? 'disabled' : ''}>${chatBusy ? '<span class="spin"></span>' : 'إرسال'}</button>
      </form>
    </div>`;
}
function bubble(m, i) {
  const body = m.role === 'user' ? esc(m.text).replace(/\n/g, '<br>') : (mdLite(m.text) || (m.acts?.length ? '' : '<span class="spin"></span> أفكر…'));
  return `<div class="bub ${m.role === 'user' ? 'me' : 'ai'}" data-i="${i}">${m.img || m.images?.length ? `<div class="s-sub">📷 ${num(m.img || m.images.length)} صورة</div>` : ''}${body}${(m.acts || []).map((a, k) => actLine(a, i, k)).join('')}${(m.acts || []).some((a) => a.push && a.st === 'done') && !(apiBase() && pushOn()) ? `<div class="act-push">🔕 عشان يوصلك إشعار وجوالك مقفل، فعّل الإشعارات مرة وحدة: <button class="btn pri" data-act="${apiBase() ? 'push-on' : 'alerts'}">فعّل الإشعارات</button></div>` : ''}</div>`;
}
function openAI(q) {
  openSheet({ type: 'ai' });
  scrollChat();
  if (q) askAI(q);
  else if (!matchMedia('(pointer:coarse)').matches) $('#chatText')?.focus();
}
function scrollChat() { const l = $('#chatLog'); if (l) l.scrollTop = l.scrollHeight; }
function chatSet(busy) { chatBusy = busy; const b = $('#chatForm .send'); if (b) { b.disabled = busy; b.innerHTML = busy ? '<span class="spin"></span>' : 'إرسال'; } }

async function aiFetch(payload, onText) {
  const r = await fetch(aiUrl(), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...payload, pass: aiPass() }) });
  if (!r.ok) { let m = ''; try { m = (await r.json()).msg; } catch {} throw new Error(m || 'المساعد ما رد (' + r.status + ')'); }
  const rd = r.body.getReader(), dec = new TextDecoder(); let all = '';
  for (;;) { const { done, value } = await rd.read(); if (done) break; all += dec.decode(value, { stream: true }); onText && onText(all); }
  return all;
}
// اللي سواه المساعد يروح معه في المحادثة الجاية عشان يتذكره
const histText = (m) => m.text + (m.acts?.length ? `\n[سويت في التطبيق: ${m.acts.map((a) => a.text + (a.st === 'pending' ? ' (ينتظر تأكيده)' : a.st === 'undone' ? ' (تراجع عنها)' : a.st === 'no' ? ' (رفضها)' : '')).join('؛ ')}]` : '');
async function askAI(text) {
  text = String(text || '').trim();
  if (chatBusy || (!text && !chatImgs.length)) return;
  if (!aiUrl()) return toast('المساعد يحتاج نسخة Netlify');
  CHAT.push({ role: 'user', text: text || 'وش تشوف في الصورة؟', images: chatImgs }); chatImgs = [];
  const me = { role: 'assistant', text: '', acts: [] }; CHAT.push(me); const idx = CHAT.length - 1;
  chatBusy = true;
  if (sheetState?.type === 'ai') { const keep = $('#chatText')?.value; renderSheet(); if (keep != null) $('#chatText').value = keep; scrollChat(); }
  const send = CHAT.slice(0, -1).slice(-14).map((m) => ({ role: m.role, text: histText(m), images: m.images }));
  const done = new Set();
  const upd = () => { const el = document.querySelector(`#chatLog .bub[data-i="${idx}"]`); if (el && sheetState?.type === 'ai') { const near = $('#chatLog').scrollHeight - $('#chatLog').scrollTop - $('#chatLog').clientHeight < 120; el.outerHTML = bubble(me, idx); if (near) scrollChat(); } };
  try {
    await aiFetch({ mode: 'chat', messages: send, context: aiContext(), codes: TICK.map((t) => t.code), owned: S.holdings.map((h) => h.code) }, (all) => {
      for (const mm of all.matchAll(/\u0002(.*?)\u0003/g)) {
        let a; try { a = JSON.parse(mm[1]); } catch { continue; }
        if (done.has(a.id)) continue; done.add(a.id);
        try { me.acts.push(applyAction(a)); } catch (e) { me.acts.push({ name: a.name, st: 'fail', text: 'ما قدرت أسويها: ' + (e?.message || '') }); }
      }
      const searching = all.includes('\u0001');
      me.text = all.replace(/\u0002.*?\u0003/g, '').replace(/\u0002[^\u0003]*$/, '').replace(/\u0001/g, '');
      if (!me.text && searching) me.text = '🔎 أدوّر على آخر الأخبار…';
      upd();
    });
    if (!me.text.trim() && !me.acts.length) me.text = 'ما وصلني رد، جرّب مرة ثانية.';
  } catch (e) { me.text = '⚠️ ' + e.message; }
  chatSet(false); upd();
  CHAT.forEach((m) => { if (m.images) { m.img = m.images.length; delete m.images; } }); // ما نخزن الصور
  saveChat();
}

/* ───────── أشياء يسويها المساعد في التطبيق ───────── */
const ad = (v) => String(v).replace(/\d/g, (d) => AR_D[d]);
const WDAYS = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
function remWhen(iso) {
  const t = Date.parse(iso); if (!isFinite(t)) return '';
  const d = new Date(t + 3 * 3600e3), today = new Date(Date.now() + 3 * 3600e3);
  const dd = Math.round((Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) - Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate())) / 864e5);
  const day = dd === 0 ? 'اليوم' : dd === 1 ? 'بكرة' : dd === -1 ? 'أمس' : dd > 1 && dd < 7 ? WDAYS[d.getUTCDay()] : `${WDAYS[d.getUTCDay()]} ${ad(d.getUTCDate())}/${ad(d.getUTCMonth() + 1)}`;
  let h = d.getUTCHours(); const mi = d.getUTCMinutes(); const pm = h >= 12; h = h % 12 || 12;
  return `${day} الساعة ${ad(h)}${mi ? ':' + ad(String(mi).padStart(2, '0')) : ''} ${h === 12 && !pm ? 'بالليل' : pm ? (d.getUTCHours() < 15 ? 'الظهر' : d.getUTCHours() < 18 ? 'العصر' : 'المساء') : 'الصبح'}`;
}
const cname = (c) => Q(c)?.n || TICK.find((t) => t.code === c)?.name || c;
const SCREENS = { today: 'صفحة اليوم', buy: 'وش أشتري', money: 'فلوسي', market: 'السوق', help: 'المساعدة', alerts: 'التنبيهات', settings: 'الإعدادات', stock: 'صفحة السهم', scan: 'تحديث المحفظة من صورة' };
function applyAction(a) {
  const x = a.input || {};
  const needPush = () => !(apiBase() && pushOn());
  switch (a.name) {
    case 'add_price_alert': {
      const q = Q(x.code); const op = q?.p && x.price < q.p ? '<=' : '>=';
      const al = { id: uid(), code: x.code, op, price: x.price, act: x.purpose || 'note', note: x.note || '', on: true, rev: 1, at: new Date().toISOString() };
      S.alerts = [...(S.alerts || []), al]; save(); syncSoon(); render();
      return { name: a.name, st: 'done', icon: '🔔', text: `تنبيه: ${cname(x.code)} ${op === '>=' ? 'لو طلع لـ' : 'لو نزل لـ'} ${fmt(x.price)}`, u: { alert: al.id }, push: needPush() };
    }
    case 'remove_price_alerts': {
      const rm = (S.alerts || []).filter((y) => y.code === x.code && (x.price == null || Math.abs(y.price - x.price) < 0.005));
      S.alerts = (S.alerts || []).filter((y) => !rm.includes(y)); save(); syncSoon(); render();
      return { name: a.name, st: 'done', icon: '🗑', text: rm.length ? `شلت ${ad(rm.length)} تنبيه على ${cname(x.code)}` : `ما لقيت تنبيه على ${cname(x.code)}`, u: rm.length ? { alerts: rm } : null };
    }
    case 'add_reminder': {
      const r = { id: uid(), at: x.at, text: x.text, ...(x.code ? { code: x.code } : {}) };
      S.reminders = [...(S.reminders || []), r]; save(); syncSoon(); render();
      return { name: a.name, st: 'done', icon: '⏰', text: `تذكير ${remWhen(r.at)}: ${r.text}`, u: { rem: r.id }, push: needPush() };
    }
    case 'remove_reminder': {
      const r = (S.reminders || []).find((y) => y.id === x.id);
      S.reminders = (S.reminders || []).filter((y) => y.id !== x.id); save(); syncSoon(); render();
      return { name: a.name, st: 'done', icon: '🗑', text: r ? `شلت التذكير: ${r.text}` : 'ما لقيت التذكير', u: r ? { remBack: r } : null };
    }
    case 'watchlist': {
      const has = S.watch.some((w) => w.code === x.code);
      if (x.action === 'add') { if (!has) S.watch.push({ id: uid(), code: x.code }); }
      else S.watch = S.watch.filter((w) => w.code !== x.code);
      save(); render();
      return { name: a.name, st: 'done', icon: '👀', text: x.action === 'add' ? `ضفت ${cname(x.code)} للمراقبة` : `شلت ${cname(x.code)} من المراقبة`, u: (x.action === 'add') !== has ? { watch: x.code, was: has } : null };
    }
    case 'set_stop': {
      const h = S.holdings.find((y) => y.code === x.code); if (!h) throw new Error('ما عندك هالسهم');
      const prev = h.stop ?? null; if (x.price == null) delete h.stop; else h.stop = x.price; save(); render();
      return { name: a.name, st: 'done', icon: '🛡️', text: x.price == null ? `شلت حد الأمان عن ${cname(x.code)}` : `حد الأمان لـ ${cname(x.code)}: ${fmt(x.price)}`, u: { stop: x.code, prev } };
    }
    case 'set_move_alert': {
      const prev = S.moveAlert ?? 5; S.moveAlert = x.percent; save(); syncSoon();
      return { name: a.name, st: 'done', icon: '📈', text: x.percent ? `أنبهك لو سهم من أسهمك تحرك أكثر من ${ad(x.percent)}٪ باليوم` : 'وقفت تنبيه الحركة اليومية', u: { move: prev } };
    }
    case 'open_screen': return { name: a.name, st: 'link', icon: '📂', text: x.screen === 'stock' ? `صفحة ${cname(x.code)}` : SCREENS[x.screen] || x.screen, go: x };
    case 'record_trade': return { name: a.name, st: 'pending', icon: x.side === 'buy' ? '🟢' : '🔴', text: `سجّل ${x.side === 'buy' ? 'شراء' : 'بيع'} ${ad(x.qty)} سهم ${cname(x.code)} بسعر ${fmt(x.price)}`, c: x };
    case 'set_cash': return { name: a.name, st: 'pending', icon: '💵', text: `غيّر الكاش من ${fmt(S.cash, 0)} إلى ${fmt(x.amount, 0)} ريال`, c: x };
  }
  throw new Error('شي ما أعرفه');
}
function actLine(a, i, k) {
  const ref = `data-m="${i}" data-k="${k}"`;
  const tail = a.st === 'done' ? (a.u ? `<button class="linkbtn" data-act="ai-undo" ${ref}>تراجع</button>` : '')
    : a.st === 'pending' ? `<div class="two"><button class="btn pri" data-act="ai-ok" ${ref}>✓ تأكيد</button><button class="btn ghost" data-act="ai-no" ${ref}>لا</button></div>`
    : a.st === 'link' ? `<button class="btn" data-act="ai-go" ${ref}>افتح ←</button>` : '';
  const lead = a.st === 'done' ? '✅' : a.st === 'undone' ? '↩️' : a.st === 'no' ? '✖️' : a.st === 'fail' ? '⚠️' : a.icon;
  return `<div class="act ${a.st}"><div class="act-t">${lead} ${esc(a.text)}${a.st === 'undone' ? ' <small>(تراجعت)</small>' : a.st === 'no' ? ' <small>(ما سجلتها)</small>' : ''}</div>${tail}
    </div>`;
}
function undoAction(a) {
  const u = a.u || {};
  if (u.alert) S.alerts = (S.alerts || []).filter((y) => y.id !== u.alert);
  if (u.alerts) S.alerts = [...(S.alerts || []), ...u.alerts];
  if (u.rem) S.reminders = (S.reminders || []).filter((y) => y.id !== u.rem);
  if (u.remBack) S.reminders = [...(S.reminders || []), u.remBack];
  if (u.watch) { if (u.was) { if (!S.watch.some((w) => w.code === u.watch)) S.watch.push({ id: uid(), code: u.watch }); } else S.watch = S.watch.filter((w) => w.code !== u.watch); }
  if (u.stop) { const h = S.holdings.find((y) => y.code === u.stop); if (h) { if (u.prev == null) delete h.stop; else h.stop = u.prev; } }
  if ('move' in u) S.moveAlert = u.move;
  a.st = 'undone'; save(); syncSoon(); render();
}
function confirmAction(a) {
  const x = a.c;
  if (a.name === 'set_cash') S.cash = x.amount;
  else if (a.name === 'record_trade') {
    let stp = null; try { stp = S.plan?.approved ? planSteps(calc()).find((s) => s.kind === 'order' && s.code === x.code && s.side === x.side) : null; } catch {}
    if (x.side === 'sell' && !S.holdings.some((h) => h.code === x.code)) throw new Error('ما عندك هالسهم');
    applyFill(stp || { id: 'ai-' + uid(), code: x.code, side: x.side }, x.qty, x.price);
    try { syncPlan(); } catch {}
  }
  a.st = 'done'; a.u = null; save(); syncSoon(); render();
}
function goAction(g) {
  closeSheet();
  if (g.screen === 'stock') return openStock(g.code);
  if (g.screen === 'alerts') return openSheet({ type: 'alerts' });
  if (g.screen === 'settings') return openSheet({ type: 'settings' });
  if (g.screen === 'scan') return openSheet({ type: 'scan' });
  const map = simple ? { today: 'today', buy: 'buy', money: 'money', market: 'smarket', help: 'help' } : { today: 'steps', buy: 'steps', money: 'holdings', market: 'market', help: 'learn' };
  go(map[g.screen] || (simple ? 'today' : 'steps'));
}

/* ───────── كلمات تحيّر؟ اضغط عليها وتنشرح ───────── */
const GLOSS = {
  'التوزيعات': 'فلوس تعطيها الشركة للي عندهم أسهمها من أرباحها، غالباً كل ٣ أو ٦ أشهر. تنزل في حسابك لحالها.',
  'توزيعات': 'فلوس تعطيها الشركة للي عندهم أسهمها من أرباحها، غالباً كل ٣ أو ٦ أشهر. تنزل في حسابك لحالها.',
  'السيولة': 'الكاش: فلوس في حسابك عند الأهلي تداول ما اشتريت فيها شي للحين.',
  'حد الأمان': 'سعر تحدده مقدماً: لو نزل السهم تحته نبيع، عشان الخسارة ما تكبر.',
  'وقف الخسارة': 'سعر تحدده مقدماً: لو نزل السهم تحته نبيع، عشان الخسارة ما تكبر.',
  'سعر محدد': 'نوع أمر تقول فيه للتطبيق: لا تشتري (أو تبيع) إلا بهالسعر أو أحسن منه. يحميك من سعر غريب.',
  'تاسي': 'رقم واحد يلخص حركة السوق السعودي كله. لو طلع، أغلب الأسهم طالعة، ولو نزل أغلبها نازلة.',
  'المؤشر العام': 'رقم واحد يلخص حركة السوق السعودي كله. لو طلع، أغلب الأسهم طالعة، ولو نزل أغلبها نازلة.',
  'مكرر الربحية': 'كم سنة تحتاج أرباح الشركة الحالية عشان تساوي سعر السهم. كل ما كان أقل، غالباً السهم أرخص.',
  'متوسط شرائك': 'كم دفعت على السهم الواحد بالمتوسط. لو السعر الحين أعلى منه، أنت رابح.',
  'متوسط سعر الشراء': 'كم دفعت على السهم الواحد بالمتوسط. لو السعر الحين أعلى منه، أنت رابح.',
  'السلة': 'الشركات الخمس الكبيرة اللي نجمع فيها فلوسك شوي شوي كل شهر.',
  'المضاربة': 'شراء وبيع خلال أيام أو أسابيع عشان ربح أسرع. مخاطرتها أعلى، عشان كذا حطينا لها مبلغ صغير.',
  'القيمة السوقية': 'قيمة الشركة كلها في السوق = سعر السهم × عدد أسهمها.',
  'معلقة': 'أمر أرسلته للبنك وللحين ما تنفذ، لأن ما فيه أحد باع (أو اشترى) بالسعر اللي حددته.',
  'جلسة': 'يوم تداول: الأحد للخميس من ١٠ الصبح لين ٣ العصر.',
};
const GLOSS_RE = new RegExp(Object.keys(GLOSS).sort((a, b) => b.length - a.length).join('|'), 'g');
function glossify(root) {
  if (!root || !simple) return;
  const seen = new Set(), nodes = [];
  const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, { acceptNode: (n) => n.parentElement.closest('button,a,input,textarea,select,[data-act],.num,.term,script,style,.oform') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT });
  while (w.nextNode()) nodes.push(w.currentNode);
  for (const n of nodes) {
    const t = n.nodeValue; GLOSS_RE.lastIndex = 0; let m, last = 0; const frag = document.createDocumentFragment(); let hit = false;
    while ((m = GLOSS_RE.exec(t))) {
      const key = GLOSS[m[0]]; if (seen.has(key)) continue; seen.add(key); hit = true;
      frag.append(t.slice(last, m.index)); const sp = document.createElement('span'); sp.className = 'term'; sp.dataset.act = 'term'; sp.dataset.t = m[0]; sp.textContent = m[0]; frag.append(sp); last = m.index + m[0].length;
    }
    if (hit) { frag.append(t.slice(last)); n.replaceWith(frag); }
  }
}
function showTerm(t) {
  let el = $('#tip'); if (!el) { el = document.createElement('div'); el.id = 'tip'; el.className = 'tip'; document.body.append(el); }
  el.innerHTML = `<b>${esc(t)}</b><div>${esc(GLOSS[t] || '')}</div><div class="two"><button class="btn" data-act="ai-q" data-q="${esc(`اشرح لي «${t}» بمثال من محفظتي`)}">🤖 اشرح أكثر</button><button class="btn ghost" data-act="tip-x">فهمت</button></div>`;
  el.hidden = false;
}

/* قراءة صورة المحفظة */
function shScan(st) {
  if (st.stage === 'busy') return `<div class="sh-h"><h2>📷 أقرا صورتك…</h2></div><div class="s-calm"><div class="s-big"><span class="spin"></span></div><b>لحظات</b><div>المساعد يقرا أسهمك وكمياتها من الصورة.</div></div>`;
  if (st.stage === 'review') {
    const rows = st.rows;
    return `<div class="sh-h"><div><h2>تأكد من اللي قريته</h2><div class="s-sub">صحّح أي رقم غلط، وبعدها اضغط «حدّث محفظتي»</div></div></div>
      ${st.warnings?.length ? `<div class="s-warn">${st.warnings.map(esc).join('<br>')}</div>` : ''}
      ${rows.length ? rows.map((r, i) => `<div class="s-card scan-row ${r.on ? '' : 'off'}">
        <label class="scan-top"><input type="checkbox" data-i="${i}" class="scan-on" ${r.on ? 'checked' : ''}><b>${esc(Q(r.code)?.n || r.name || 'ما عرفته')}</b><span class="code">${r.code || '؟'}</span>
          <span class="vchip ${r.tag[0]}">${r.tag[1]}</span></label>
        <div class="two">
          <label class="field">الكمية<input class="n scan-qty" data-i="${i}" inputmode="decimal" value="${r.qty ?? ''}"></label>
          <label class="field">متوسط سعر الشراء<input class="n scan-cost" data-i="${i}" inputmode="decimal" value="${r.cost ?? ''}"></label>
        </div>
        ${!r.code ? `<label class="field">رمز الشركة (٤ أرقام)<input class="n scan-code" data-i="${i}" inputmode="numeric" value=""></label>` : ''}
      </div>`).join('') : '<div class="s-warn">ما لقيت أسهم في الصورة. جرّب صورة أوضح لصفحة «المحفظة» أو «موجودات المحفظة».</div>'}
      ${st.gone.length ? `<label class="s-card scan-top"><input type="checkbox" id="scanDrop" ${st.drop ? 'checked' : ''}> بعت هذي؟ علّم هنا وأشيلها (مو ظاهرة في الصورة): ${st.gone.map((h) => esc(nameOf(h))).join('، ')}</label>` : ''}
      <label class="field">الكاش (السيولة) بالريال${st.cashSeen ? ' — قريته من الصورة' : ' — ما لقيته، اتركه زي ما هو أو اكتبه'}<input id="scanCash" class="n" inputmode="decimal" value="${st.cash ?? S.cash ?? ''}"></label>
      <button class="btn pri block big" data-act="scan-apply">✓ حدّث محفظتي</button>
      <div class="two"><button class="btn" data-act="scan-start">صورة ثانية</button><button class="btn ghost" data-act="close">إلغاء</button></div>`;
  }
  return `<div class="sh-h"><h2>📷 حدّث محفظتك من صورة</h2><button class="btn ghost" data-act="close">إغلاق</button></div>
    <ol class="s-ol"><li>افتح تطبيق الأهلي تداول ← «المحفظة» (أو «موجودات المحفظة»).</li><li>خذ لقطة شاشة (سكرين شوت) تبين أسماء الأسهم والكمية ومتوسط التكلفة. لو ما تكفي وحدة، خذ أكثر من صورة.</li><li>ارجع هنا واضغط الزر تحت واختر الصور.</li></ol>
    <div class="s-sub">المساعد يقرا الأرقام، وأنت تتأكد منها قبل ما تتحدث محفظتك. الصورة ما تنحفظ في أي مكان.</div>
    ${st.err ? `<div class="s-warn">⚠️ ${esc(st.err)}</div>` : ''}
    ${aiUrl() ? '<button class="btn pri block big" data-act="scan-start">اختر الصور</button>' : '<div class="s-warn">قراءة الصور تشتغل من نسخة التطبيق على Netlify.</div>'}`;
}
async function scanStart() {
  const imgs = await pickImages(true); if (!imgs.length) return;
  openSheet({ type: 'scan', stage: 'busy' });
  try {
    const raw = await aiFetch({ mode: 'scan', images: imgs, tickers: TICK.map((t) => t.code + ': ' + t.name).join('\n') });
    const m = raw.match(/\{[\s\S]*\}/); if (!m) throw new Error('ما قدرت أقرا الصورة. جرّب صورة أوضح.');
    const d = JSON.parse(m[0]);
    const seen = new Set();
    const rows = (d.holdings || []).map((x) => {
      const code = /^\d{4}$/.test(String(x.code || '')) ? String(x.code) : null;
      const old = code && S.holdings.find((h) => h.code === code); if (code) seen.add(code);
      const qty = N(x.qty), cost = N(x.cost);
      const tag = !code ? ['loss', 'تأكد من الرمز'] : !old ? ['gain', 'جديد'] : old.qty !== qty || Math.abs((old.cost || 0) - (cost || 0)) > 0.005 ? ['warn', 'تغيّر'] : ['flat', 'نفسه'];
      return { code, name: x.name, qty, cost, on: !!code && qty > 0, tag };
    });
    const gone = S.holdings.filter((h) => !seen.has(h.code));
    openSheet({ type: 'scan', stage: 'review', rows, gone, drop: false, cash: N(d.cash), cashSeen: N(d.cash) != null, warnings: d.warnings || [] });
  } catch (e) { openSheet({ type: 'scan', err: e.message }); }
}
function scanApply() {
  const st = sheetState;
  document.querySelectorAll('.scan-qty').forEach((el) => (st.rows[+el.dataset.i].qty = N(el.value)));
  document.querySelectorAll('.scan-cost').forEach((el) => (st.rows[+el.dataset.i].cost = N(el.value)));
  document.querySelectorAll('.scan-code').forEach((el) => { const v = el.value.trim(); if (/^\d{4}$/.test(v)) { st.rows[+el.dataset.i].code = v; st.rows[+el.dataset.i].on = true; } });
  document.querySelectorAll('.scan-on').forEach((el) => (st.rows[+el.dataset.i].on = el.checked));
  const drop = $('#scanDrop')?.checked;
  const use = st.rows.filter((r) => r.on && r.code && r.qty > 0);
  if (use.some((r) => r.cost == null)) return toast('اكتب متوسط سعر الشراء لكل سهم');
  for (const r of use) {
    const h = S.holdings.find((x) => x.code === r.code);
    if (h) { h.qty = r.qty; h.cost = r.cost; } else S.holdings.push({ id: uid(), code: r.code, qty: r.qty, cost: r.cost, ...(Q(r.code) ? {} : { name: r.name }) });
  }
  if (drop) { const keep = new Set(use.map((r) => r.code)); S.holdings = S.holdings.filter((h) => keep.has(h.code) || !st.gone.some((g) => g.code === h.code)); }
  const cash = N($('#scanCash')?.value); if (cash != null) S.cash = cash;
  S.setAt = S.setAt || new Date().toISOString().slice(0, 10);
  save(); closeSheet(); syncPlan(); render(); syncSoon(); toast(`تحدّثت محفظتك ✓ (${use.length} سهم)`);
}
function scanCard() {
  return `<button class="s-card scan-cta" data-act="scan">📷 <div><b>حدّث محفظتك من صورة</b><div class="s-sub">صوّر محفظتك من الأهلي تداول، والمساعد يعبّي الأسهم والكميات عنك</div></div></button>`;
}
function askBtn(q, label = '🤖 ما فهمت؟ اسأل المساعد') { return `<button class="linkbtn ask-btn" data-act="ai-q" data-q="${esc(q)}">${label}</button>`; }

document.addEventListener('click', (e) => {
  const t = e.target.closest('[data-act]'); if (!t) return;
  const a = t.dataset.act;
  if (a === 'ai') { e.stopImmediatePropagation(); openAI(); }
  else if (a === 'ai-q') { e.stopImmediatePropagation(); $('#tip') && ($('#tip').hidden = true); if (sheetState?.type !== 'ai') openSheet({ type: 'ai' }); askAI(t.dataset.q); }
  else if (a === 'term') { e.stopImmediatePropagation(); showTerm(t.dataset.t); }
  else if (a === 'tip-x') { e.stopImmediatePropagation(); $('#tip').hidden = true; }
  else if (['ai-undo', 'ai-ok', 'ai-no', 'ai-go'].includes(a)) {
    e.stopImmediatePropagation();
    const m = CHAT[+t.dataset.m], x = m?.acts?.[+t.dataset.k]; if (!x) return;
    try {
      if (a === 'ai-undo' && x.st === 'done') { undoAction(x); toast('تراجعت ✓'); }
      else if (a === 'ai-ok' && x.st === 'pending') { confirmAction(x); toast('تم ✓'); }
      else if (a === 'ai-no' && x.st === 'pending') x.st = 'no';
      else if (a === 'ai-go') { saveChat(); return goAction(x.go); }
    } catch (err) { toast('ما قدرت: ' + (err?.message || '')); }
    saveChat(); const el = document.querySelector(`#chatLog .bub[data-i="${t.dataset.m}"]`); if (el) el.outerHTML = bubble(m, +t.dataset.m);
  }
  else if (a === 'ai-attach') { pickImages(true).then((im) => { chatImgs = [...chatImgs, ...im].slice(0, 4); renderSheet(); scrollChat(); }); }
  else if (a === 'ai-img-del') { chatImgs.splice(+t.dataset.i, 1); renderSheet(); }
  else if (a === 'ai-clear') { if (chatBusy) return; CHAT = []; saveChat(); renderSheet(); }
  else if (a === 'scan') openSheet({ type: 'scan' });
  else if (a === 'scan-start') scanStart();
  else if (a === 'scan-apply') scanApply();
}, true);
document.addEventListener('submit', (e) => {
  if (e.target.id === 'aiPassForm') { e.preventDefault(); e.stopImmediatePropagation(); try { localStorage.setItem('mahfazti.aipass', $('#f-aipass').value.trim()); } catch {} return toast('انحفظ رمز المساعد'); }
  if (e.target.id !== 'chatForm') return; e.preventDefault(); e.stopImmediatePropagation();
  const el = $('#chatText'); const v = el.value; if (chatBusy || (!v.trim() && !chatImgs.length)) return;
  el.value = ''; chatDraft = ''; try { localStorage.removeItem('mahfazti.draft'); } catch {} el.style.height = 'auto'; askAI(v);
}, true);
document.addEventListener('keydown', (e) => {
  if (e.target.id === 'chatText' && e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); $('#chatForm').requestSubmit(); }
});
document.addEventListener('input', (e) => { if (e.target.id === 'chatText') { chatDraft = e.target.value; try { localStorage.setItem('mahfazti.draft', chatDraft); } catch {} e.target.style.height = 'auto'; e.target.style.height = Math.min(140, e.target.scrollHeight) + 'px'; } });
document.addEventListener('change', (e) => { if (e.target.classList.contains('scan-on')) e.target.closest('.scan-row')?.classList.toggle('off', !e.target.checked); });


boot();
})();
