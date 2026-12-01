// كل ٥ دقائق: يرسل التذكيرات اللي جا وقتها (اللي يحطها المساعد أو أنت) كإشعار على جوالك
import { store, push } from '../lib/core.mjs';

export async function run(now = Date.now()) {
  const s = store();
  const { blobs } = await s.list({ prefix: 'u/' });
  let sent = 0, users = 0;
  for (const b of blobs) {
    const d = await s.get(b.key, { type: 'json' });
    const due = (d?.rem || []).filter((r) => !r.sentAt && Date.parse(r.at) <= now && now - Date.parse(r.at) < 36 * 3600e3);
    if (!due.length) continue;
    users++;
    for (const r of due) {
      r.sentAt = new Date(now).toISOString();
      if (!d.sub) continue;
      const res = await push(d.sub, { title: '⏰ تذكير من محفظتي', body: r.text, code: r.code, tag: 'r-' + r.id });
      if (res === 'gone') { d.sub = null; continue; }
      if (res === 'ok') sent++;
      d.log = [...(d.log || []), { t: r.sentAt, title: '⏰ ' + r.text.slice(0, 40), r: res }].slice(-30);
    }
    // نخلي آخر التذكيرات المرسلة أسبوع بس
    d.rem = d.rem.filter((r) => !r.sentAt || now - Date.parse(r.sentAt) < 7 * 864e5);
    await s.setJSON(b.key, d);
  }
  return { users, sent };
}

export default async () => { const r = await run(); console.log(JSON.stringify(r)); };
export const config = { schedule: '*/5 * * * *' };
