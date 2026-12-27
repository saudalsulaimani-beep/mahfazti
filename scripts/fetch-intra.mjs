// رسم اليوم (كل ٥ دقائق) وآخر ٥ جلسات (كل ساعة) لكل الأسهم ← data/intra.json
// Yahoo يرفض الطلبات اللي تجي من Netlify، فنجيبها من هنا والتطبيق يقراها جاهزة.
import fs from 'node:fs/promises';

const TICKERS = JSON.parse(await fs.readFile('data/tickers.json', 'utf8'));
const OUT = 'data/intra.json';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const riy = (s) => new Date((s + 3 * 3600) * 1000);
const day = (s) => riy(s).toISOString().slice(0, 10);
const MAP = Object.fromEntries([...TICKERS.map((t) => [`${t.code}.SR`, t.code]), ['^TASI.SR', 'TASI']]);

let prev = { q: {} };
try { prev = JSON.parse(await fs.readFile(OUT, 'utf8')); } catch { /* أول مرة */ }

async function get(path) {
  for (const host of ['query1', 'query2']) for (let a = 0; a < 2; a++) {
    try {
      const r = await fetch(`https://${host}.finance.yahoo.com${path}`, { headers: { 'User-Agent': UA, Accept: 'application/json' } });
      if (r.status === 429 || r.status >= 500) { await sleep(1000 * (a + 1)); continue; }
      if (!r.ok) break;
      return await r.json();
    } catch { await sleep(400); }
  }
  return null;
}
// الوقت نخزنه كدقائق من أول نقطة عشان الملف يطلع صغير
const pack = (P) => ({ b: P[0][0], m: P.map((x) => Math.round((x[0] - P[0][0]) / 60)), c: P.map((x) => +x[1].toFixed(2)) });
function build(ts, close) {
  const P = []; for (let i = 0; i < (ts || []).length; i++) if (close?.[i] != null) P.push([ts[i], close[i]]);
  if (P.length < 2) return null;
  const D = day(P[P.length - 1][0]), one = P.filter((x) => day(x[0]) === D);
  const hr = new Map(); for (const x of P) hr.set(day(x[0]) + riy(x[0]).getUTCHours(), x); // آخر سعر في كل ساعة
  return { d: pack(one), w: pack([...hr.values()]) };
}

const q = {}; let viaSpark = 0, viaChart = 0;
const syms = Object.keys(MAP);
for (let i = 0; i < syms.length; i += 20) {
  const j = await get(`/v8/finance/spark?symbols=${encodeURIComponent(syms.slice(i, i + 20).join(','))}&range=5d&interval=5m`);
  const list = j?.spark?.result?.map((r) => [r.symbol, r.response?.[0]?.timestamp, r.response?.[0]?.indicators?.quote?.[0]?.close])
    || Object.entries(j || {}).map(([s, r]) => [s, r?.timestamp, r?.close]);
  for (const [s, t, c] of list) { const b = MAP[s] && build(t, c); if (b) { q[MAP[s]] = b; viaSpark++; } }
  await sleep(200);
}
for (const s of syms) {
  if (q[MAP[s]]) continue;
  const r = (await get(`/v8/finance/chart/${encodeURIComponent(s)}?range=5d&interval=5m&includePrePost=false`))?.chart?.result?.[0];
  const b = r && build(r.timestamp, r.indicators?.quote?.[0]?.close);
  if (b) { q[MAP[s]] = b; viaChart++; } else if (prev.q?.[MAP[s]]) q[MAP[s]] = prev.q[MAP[s]];
  await sleep(80);
}
await fs.writeFile(OUT, JSON.stringify({ t: new Date().toISOString(), q }));
console.log(`intra spark=${viaSpark} chart=${viaChart} total=${Object.keys(q).length}`);
const x = q['2222']; if (x) console.log('sample', day(x.d.b), x.d.m.length, 'نقطة اليوم،', x.w.m.length, 'ساعة');
