// المساعد الذكي: يكلم Claude عن طريق Netlify AI Gateway (بدون مفتاح API، يخصم من رصيد Netlify)
// وضعين: chat (سؤال وجواب عن محفظتك وخطواتك) و scan (يقرا صورة محفظتك ويرجع الأسهم والكميات)
import Anthropic from '@anthropic-ai/sdk';
import { store, json, preflight, CORS, riyadh } from '../lib/core.mjs';

const MODEL = process.env.AI_MODEL || 'claude-opus-5-5';
const DAILY = +(process.env.AI_DAILY || 20);       // سقف الأسئلة باليوم عشان ما يخلص رصيد Netlify
const MAX_IMG = 4, MAX_IMG_B64 = 2_200_000, MAX_CTX = 60_000;

const SYS_CHAT = `أنت «مساعد محفظتي»، مساعد ذكي داخل تطبيق «محفظتي 1» لمتابعة الأسهم السعودية (تداول).
اللي يكلمك شخص ما يعرف شي عن الأسهم. كلّمه باللهجة السعودية البسيطة، كأنك صديق فاهم يشرح لصاحبه.

طريقتك:
- ابدأ بالجواب المباشر في أول سطر، بعدها اشرح باختصار. خلك قصير (غالباً ٣-٨ أسطر) إلا إذا طلب تفصيل.
- أي مصطلح (مثل: توزيعات، أمر محدد، وقف خسارة، مكرر ربحية) اشرحه بكلمات بسيطة أول مرة تذكره.
- لما يسأل «وش أسوي؟» أو عن خطوة: اشرح الخطوة اللي يعطيها التطبيق وليش، وكيف ينفذها في الأهلي تداول خطوة بخطوة (شراء/بيع، رمز الشركة، نوع الأمر «سعر محدد»، الكمية، السعر، إرسال). استخدم الأرقام اللي في بيانات التطبيق بالضبط، ولا تخترع أسعار أو أرقام.
- كن صادق: ما فيه ربح مضمون. اعرض الجانبين (وش يدعم ووش يخوّف) لما يسأل عن سهم. لا تعطيه وعود.
- إذا الشي خارج البيانات اللي عندك وما تقدر تتأكد منه، قل كذا بوضوح. إذا عندك أداة بحث وتحتاج خبر حديث، ابحث.
- إذا سألك عن شي يخالف خطة التطبيق (مثلاً يبي يحط كل فلوسه في سهم واحد أو يبيع كل شي من الخوف)، وضّح له المخاطرة بهدوء وذكّره بالخطة، والقرار له.
- عندك أدوات تسوي فيها أشياء في التطبيق بنفسك: تنبيه سعر، تذكير بوقت، المراقبة، حد الأمان، تنبيه الحركة اليومية، فتح صفحة، وتسجيل صفقة أو تغيير الكاش (هذي الثنتين بزر تأكيد منه). لما يطلب شي منها، سوّه على طول بالأداة بدل ما تشرح له كيف يسويه، وبعدها قل له بسطر واضح وش سويت بالضبط (السهم، السعر/الوقت). لو ناقصك شي ضروري (مثلاً ما قال أي سعر)، اقترح رقم منطقي من بيانات التطبيق واسأله، أو سوّه لو واضح.
- «بكرة» و«الصبح» وغيرها احسبها من الوقت الحالي المكتوب في البيانات (بتوقيت الرياض). لو قال «ذكّرني وقت السوق» فالسوق يفتح ١٠:٠٠ ويقفل ٣:٠٠ العصر، الأحد للخميس.
- لا تسجّل صفقة إلا إذا قال إنه نفّذها فعلاً. لو بياناته كلها غلط، الأسهل يحدّثها من صورة (open_screen: scan).
- لو أرسل صورة (من الأهلي تداول أو غيره)، اقرأها واشرح له وش فيها بكلام بسيط.
- لما يسأل «وش أشتري؟» أو «ليش ما أشتري كذا؟»: اعتمد على نتيجة فحص التطبيق (نشتريه / احتياط / مو الحين والسبب)، واشرح السبب بمثال بالريال. لا تنصح بشركة عكس الفحص، ولو سأل عن ربح سريع أو مضمون قل له بصراحة ما فيه.
- لا تستخدم جداول. استخدم نقاط قصيرة أو ترقيم عند الحاجة، و**الخط العريض** للأرقام المهمة.
- أنت أداة تعليم ومساعدة شخصية، مو مستشار مرخّص. لا تكرر هالتنبيه في كل رد؛ قوله بس لما يسأل عن قرار كبير.

تحت بيانات التطبيق الحالية (محفظته، خطوات اليوم، تحليل الأسهم، والسوق). اعتمد عليها.`;

const SYS_SCAN = `أنت تقرا صور شاشة لمحفظة أسهم سعودية (غالباً من تطبيق الأهلي تداول أو أي وسيط ثاني) وتطلع منها البيانات بدقة.
رجّع JSON فقط بدون أي كلام قبله أو بعده، بهالشكل:
{"holdings":[{"code":"2222","name":"أرامكو السعودية","qty":100,"cost":27.35,"price":25.1}],"cash":12345.67,"broker":"الأهلي تداول","warnings":["..."]}
القواعد:
- qty = عدد الأسهم المملوكة (الكمية). cost = متوسط سعر الشراء/التكلفة للسهم الواحد (مو التكلفة الإجمالية). price = السعر الحالي إذا ظاهر.
- إذا ظاهر التكلفة الإجمالية بس، اقسمها على الكمية. إذا ما تقدر تعرف قيمة، حط null.
- code = رمز تداول المكون من ٤ أرقام. إذا الرمز مو ظاهر، طابق الاسم مع قائمة الشركات تحت واختر الرمز الصحيح. انتبه للأسماء المتشابهة (مثلاً «العربية للأنابيب» 2200 غير «أنابيب السعودية» 1320). إذا مو متأكد، حط code: null واكتب السبب في warnings.
- cash = الرصيد النقدي/القوة الشرائية/النقد المتاح للمحفظة إذا ظاهر، وإلا null. لا تحسب قيمة الأسهم ككاش.
- حوّل الأرقام العربية (٠-٩) والفواصل إلى أرقام عادية. لا تخترع أي سهم مو ظاهر في الصورة.
- إذا الصورة مو محفظة أسهم أو مو واضحة، رجّع holdings فاضية واكتب السبب في warnings بالعربي.
- لو فيه أكثر من صورة، اجمعها في قائمة وحدة بدون تكرار.`;

const clip = (s, n) => String(s ?? '').slice(0, n);
function imgBlocks(imgs) {
  return (Array.isArray(imgs) ? imgs : []).slice(0, MAX_IMG)
    .filter((d) => typeof d === 'string' && d.length < MAX_IMG_B64 && /^data:image\/(jpeg|png|webp|gif);base64,/.test(d))
    .map((d) => { const [h, b] = d.split(','); return { type: 'image', source: { type: 'base64', media_type: h.slice(5, h.indexOf(';')), data: b } }; });
}
function cleanMsgs(list) {
  const out = [];
  for (const m of (Array.isArray(list) ? list : []).slice(-14)) {
    const role = m.role === 'assistant' ? 'assistant' : 'user';
    const content = [...(role === 'user' ? imgBlocks(m.images) : []), { type: 'text', text: clip(m.text, 4000) || '…' }];
    if (out.length && out[out.length - 1].role === role) out[out.length - 1].content.push(...content);
    else out.push({ role, content });
  }
  while (out.length && out[0].role !== 'user') out.shift();
  return out;
}

async function overLimit() {
  try {
    const s = store(), k = 'ai/' + riyadh().day;
    const n = ((await s.get(k, { type: 'json' }))?.n || 0) + 1;
    await s.setJSON(k, { n });
    return n > DAILY;
  } catch { return false; }
}

export default async (req) => {
  if (req.method === 'OPTIONS') return preflight();
  if (req.method === 'GET') return json({ ok: !!process.env.ANTHROPIC_API_KEY, model: MODEL });
  if (req.method !== 'POST') return json({ error: 'method' }, 405);
  let b; try { b = await req.json(); } catch { return json({ error: 'body' }, 400); }
  if (process.env.AI_PASS && b.pass !== process.env.AI_PASS) return json({ error: 'pass', msg: 'رمز المساعد غلط. حطه من الإعدادات.' }, 401);
  if (!process.env.ANTHROPIC_API_KEY) return json({ error: 'gateway', msg: 'المساعد ما تفعّل في Netlify للحين (AI Gateway). يحتاج نشر واحد على الإنتاج وخطة بالرصيد (Credits).' }, 503);
  if (await overLimit()) return json({ error: 'limit', msg: `وصلت حد اليوم (${DAILY} سؤال) عشان ما يخلص رصيد Netlify. جرّب بكرة.` }, 429);

  const scan = b.mode === 'scan';
  let params;
  if (scan) {
    const imgs = imgBlocks(b.images);
    if (!imgs.length) return json({ error: 'img', msg: 'ما وصلتني صورة.' }, 400);
    params = { model: MODEL, max_tokens: 3000,
      system: [{ type: 'text', text: SYS_SCAN + '\n\nقائمة الشركات (رمز: اسم):\n' + clip(b.tickers, 12000) }],
      messages: [{ role: 'user', content: [...imgs, { type: 'text', text: 'طلّع بيانات المحفظة من الصورة/الصور. JSON فقط.' }] }] };
  } else {
    const messages = cleanMsgs(b.messages);
    if (!messages.length) return json({ error: 'msg' }, 400);
    params = { model: MODEL, max_tokens: 2000,
      system: [{ type: 'text', text: SYS_CHAT }, { type: 'text', text: clip(b.context, MAX_CTX), cache_control: { type: 'ephemeral' } }],
      messages };
  }

  const ai = _t.client ? _t.client() : new Anthropic();
  const enc = new TextEncoder();

  // قراءة الصورة: رد واحد بدون أدوات
  if (scan) {
    let stream;
    try { stream = await ai.messages.create({ ...params, stream: true }); }
    catch (e) { return json({ error: 'ai', msg: 'المساعد ما رد: ' + clip(e?.message, 200) }, 502); }
    const body = new ReadableStream({ async start(ctrl) {
      try { for await (const ev of stream) if (ev.type === 'content_block_delta' && ev.delta?.type === 'text_delta') ctrl.enqueue(enc.encode(ev.delta.text)); }
      catch { ctrl.enqueue(enc.encode('\n\n(انقطع الرد، جرّب مرة ثانية)')); }
      ctrl.close();
    } });
    return new Response(body, { headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', ...CORS } });
  }

  // المحادثة: المساعد يقدر يسوي أشياء في التطبيق (تنبيهات، تذكيرات، مراقبة…)
  // التطبيق هو اللي ينفّذها؛ هنا نتأكد إنها سليمة ونرسلها له داخل الرد بعلامات خاصة
  const ctx = { codes: new Set((Array.isArray(b.codes) ? b.codes : []).map(String).slice(0, 400)), owned: new Set((Array.isArray(b.owned) ? b.owned : []).map(String)) };
  let web = process.env.AI_WEB !== '0';
  const msgs = params.messages;
  const body = new ReadableStream({
    async start(ctrl) {
      const out = (t) => ctrl.enqueue(enc.encode(t));
      let wrote = false;
      try {
        for (let round = 0; round < 6; round++) {
          const tools = [...(web ? [{ type: 'web_search_20250305', name: 'web_search', max_uses: 3 }] : []), ...TOOLS];
          let fin;
          try {
            const st = ai.messages.stream({ ...params, messages: msgs, tools });
            for await (const ev of st) {
              if (ev.type === 'content_block_start' && ev.content_block?.type === 'text' && wrote) out('\n\n');
              else if (ev.type === 'content_block_delta' && ev.delta?.type === 'text_delta') { out(ev.delta.text); wrote = true; }
              else if (ev.type === 'content_block_start' && ev.content_block?.type === 'server_tool_use') out('\u0001');
            }
            fin = await st.finalMessage();
          } catch (e) {
            if (web && !wrote && round === 0) { web = false; round--; continue; } // البحث مو مدعوم؟ نكمل بدونه
            throw e;
          }
          if (fin.stop_reason === 'pause_turn') { msgs.push({ role: 'assistant', content: fin.content }); continue; }
          if (fin.stop_reason !== 'tool_use') break;
          const results = [];
          for (const blk of fin.content) {
            if (blk.type !== 'tool_use') continue;
            const r = checkTool(blk.name, blk.input || {}, ctx);
            if (r.ok) out('\u0002' + JSON.stringify({ id: blk.id, name: blk.name, input: r.input }) + '\u0003');
            results.push({ type: 'tool_result', tool_use_id: blk.id, content: r.msg, ...(r.ok ? {} : { is_error: true }) });
          }
          if (!results.length) break;
          msgs.push({ role: 'assistant', content: fin.content }, { role: 'user', content: results });
        }
      } catch (e) { out(wrote ? '\n\n(انقطع الرد، جرّب مرة ثانية)' : '⚠️ المساعد ما رد: ' + clip(e?.message, 200)); }
      ctrl.close();
    },
  });
  return new Response(body, { headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', ...CORS } });
};

// ───────── الأشياء اللي يقدر المساعد يسويها في التطبيق ─────────
const code4 = { type: 'string', description: 'رمز الشركة في تداول، ٤ أرقام (مثل 2222)' };
export const TOOLS = [
  { name: 'add_price_alert', description: 'يحط تنبيه سعر: يوصله إشعار لما سعر السهم يوصل لرقم معيّن (طلوع أو نزول، التطبيق يعرف الاتجاه لحاله من السعر الحالي). استخدمه لما يقول «نبّهني لو…».',
    input_schema: { type: 'object', properties: { code: code4, price: { type: 'number', description: 'السعر بالريال' }, purpose: { type: 'string', enum: ['buy', 'sell', 'note'], description: 'buy = يفكر يشتري عنده، sell = يفكر يبيع عنده، note = بس يبي يعرف' }, note: { type: 'string', description: 'ملاحظة قصيرة تطلع في الإشعار (اختياري)' } }, required: ['code', 'price', 'purpose'] } },
  { name: 'remove_price_alerts', description: 'يشيل تنبيهات الأسعار على سهم. لو حددت السعر يشيل اللي على هالسعر بس، وإلا يشيل كل تنبيهات السهم.',
    input_schema: { type: 'object', properties: { code: code4, price: { type: 'number' } }, required: ['code'] } },
  { name: 'add_reminder', description: 'يحط تذكير بوقت معيّن (إشعار على جواله في الوقت المحدد، حتى لو التطبيق مقفل). استخدمه لما يقول «ذكّرني…». الوقت بتوقيت الرياض.',
    input_schema: { type: 'object', properties: { when: { type: 'string', description: 'التاريخ والوقت بتوقيت الرياض بالشكل YYYY-MM-DDTHH:MM (مثل 2026-12-02T10:05)' }, text: { type: 'string', description: 'نص التذكير، قصير وواضح' }, code: { ...code4, description: 'رمز سهم مرتبط بالتذكير (اختياري)' } }, required: ['when', 'text'] } },
  { name: 'remove_reminder', description: 'يشيل تذكير بالرقم (id) اللي يطلع في قائمة التذكيرات في البيانات.',
    input_schema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] } },
  { name: 'watchlist', description: 'يضيف سهم لقائمة المراقبة أو يشيله منها.',
    input_schema: { type: 'object', properties: { action: { type: 'string', enum: ['add', 'remove'] }, code: code4 }, required: ['action', 'code'] } },
  { name: 'set_stop', description: 'يحط أو يغيّر «حد الأمان» (وقف الخسارة) لسهم يملكه: لو نزل السعر تحته يطلع له في الخطوات إنه يبيع. price = null يشيله. بس للأسهم اللي يملكها.',
    input_schema: { type: 'object', properties: { code: code4, price: { type: ['number', 'null'] } }, required: ['code', 'price'] } },
  { name: 'set_move_alert', description: 'يغيّر تنبيه الحركة اليومية: إشعار لو سهم من أسهمه تحرك باليوم أكثر من النسبة. 0 = يوقفه.',
    input_schema: { type: 'object', properties: { percent: { type: 'number', enum: [0, 3, 5, 7, 10] } }, required: ['percent'] } },
  { name: 'open_screen', description: 'يفتح له صفحة في التطبيق عشان يشوفها: today (اليوم وخطواته)، buy (وش أشتري: الشركات المختارة وليش، واللي ما نشتريها وليش، وجدول الشهور)، money (فلوسي وأسهمي)، market (السوق)، help (مساعدة)، alerts (التنبيهات وتفعيل الإشعارات)، settings (الإعدادات)، stock (صفحة سهم، مع code)، scan (تحديث المحفظة من صورة). استخدمه في آخر الرد لو يفيده يشوف الشي بنفسه.',
    input_schema: { type: 'object', properties: { screen: { type: 'string', enum: ['today', 'buy', 'money', 'market', 'help', 'alerts', 'settings', 'stock', 'scan'] }, code: code4 }, required: ['screen'] } },
  { name: 'record_trade', description: 'يسجّل في التطبيق صفقة نفّذها فعلاً في الأهلي تداول (شراء أو بيع) عشان تتحدث أسهمه وكاشه. يطلع له زر تأكيد وما يتطبق إلا لما يضغطه. استخدمه بس لما يقول إنه اشترى أو باع فعلاً.',
    input_schema: { type: 'object', properties: { code: code4, side: { type: 'string', enum: ['buy', 'sell'] }, qty: { type: 'integer' }, price: { type: 'number', description: 'سعر التنفيذ الفعلي للسهم الواحد' } }, required: ['code', 'side', 'qty', 'price'] } },
  { name: 'set_cash', description: 'يغيّر رقم الكاش (السيولة) في التطبيق للرقم اللي يقوله. يطلع له زر تأكيد وما يتطبق إلا لما يضغطه.',
    input_schema: { type: 'object', properties: { amount: { type: 'number' } }, required: ['amount'] } },
];
const CONFIRM = 'طلع له في الشات زر «تأكيد» فيه التفاصيل. ما يتطبق إلا لما يضغطه، فقل له يتأكد من الأرقام ويضغط «تأكيد».';
export function checkTool(name, x, ctx) {
  const bad = (msg) => ({ ok: false, msg });
  const okCode = (c) => /^\d{4}$/.test(String(c ?? '')) && (!ctx.codes.size || ctx.codes.has(String(c)));
  const num = (v) => (typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? +v : NaN);
  const needCode = ['add_price_alert', 'remove_price_alerts', 'watchlist', 'set_stop', 'record_trade'].includes(name) || (name === 'open_screen' && x.screen === 'stock') || (name === 'add_reminder' && x.code);
  if (needCode && !okCode(x.code)) return bad(`الرمز ${x.code ?? '(فاضي)'} مو من الشركات اللي يتابعها التطبيق. تأكد من الرمز من قائمة الشركات.`);
  const c = x.code ? String(x.code) : undefined;
  switch (name) {
    case 'add_price_alert': {
      const price = num(x.price); if (!(price > 0)) return bad('السعر لازم يكون رقم أكبر من صفر.');
      return { ok: true, input: { code: c, price: +price.toFixed(3), purpose: ['buy', 'sell', 'note'].includes(x.purpose) ? x.purpose : 'note', note: clip(x.note, 100) }, msg: 'انحط التنبيه في التطبيق ✓ (لو الإشعارات مو مفعّلة على جواله، بيطلع له زر يفعّلها).' };
    }
    case 'remove_price_alerts': { const price = num(x.price); return { ok: true, input: { code: c, ...(price > 0 ? { price } : {}) }, msg: 'انشالت التنبيهات المطابقة ✓' }; }
    case 'add_reminder': {
      const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/.exec(String(x.when || ''));
      if (!m) return bad('الوقت لازم يكون بالشكل YYYY-MM-DDTHH:MM بتوقيت الرياض.');
      const at = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4] - 3, +m[5]);
      if (!isFinite(at) || at < Date.now() - 60e3) return bad('هالوقت فات. اختر وقت جاي.');
      if (at > Date.now() + 400 * 864e5) return bad('بعيد مرة. اختر وقت خلال سنة.');
      const text = clip(String(x.text || '').trim(), 140); if (!text) return bad('اكتب نص التذكير.');
      return { ok: true, input: { at: new Date(at).toISOString(), text, ...(c ? { code: c } : {}) }, msg: 'انحط التذكير ✓ وبيوصله إشعار في وقته (لو الإشعارات مفعّلة).' };
    }
    case 'remove_reminder': return x.id ? { ok: true, input: { id: clip(x.id, 40) }, msg: 'انشال التذكير ✓' } : bad('حدد رقم التذكير.');
    case 'watchlist': return { ok: true, input: { action: x.action === 'remove' ? 'remove' : 'add', code: c }, msg: x.action === 'remove' ? 'انشال من المراقبة ✓' : 'انضاف للمراقبة ✓' };
    case 'set_stop': {
      if (ctx.owned.size && !ctx.owned.has(c)) return bad('هو ما يملك هالسهم، فما ينفع حد أمان له. تقدر تحط تنبيه سعر بداله.');
      const price = x.price == null ? null : num(x.price); if (price != null && !(price > 0)) return bad('السعر لازم رقم أكبر من صفر أو null.');
      return { ok: true, input: { code: c, price }, msg: price == null ? 'انشال حد الأمان ✓' : 'انحط حد الأمان ✓' };
    }
    case 'set_move_alert': { const p = [0, 3, 5, 7, 10].includes(num(x.percent)) ? num(x.percent) : null; return p == null ? bad('النسبة لازم وحدة من 0 أو 3 أو 5 أو 7 أو 10.') : { ok: true, input: { percent: p }, msg: 'تغيّر ✓' }; }
    case 'open_screen': return ['today', 'buy', 'money', 'market', 'help', 'alerts', 'settings', 'stock', 'scan'].includes(x.screen) ? { ok: true, input: { screen: x.screen, ...(c ? { code: c } : {}) }, msg: 'بتنفتح له الصفحة لما يخلص الرد.' } : bad('صفحة غير معروفة.');
    case 'record_trade': {
      const qty = Math.round(num(x.qty)), price = num(x.price);
      if (!(qty > 0) || !(price > 0)) return bad('الكمية والسعر لازم أرقام أكبر من صفر.');
      if (x.side === 'sell' && ctx.owned.size && !ctx.owned.has(c)) return bad('ما عنده هالسهم في التطبيق عشان يبيعه. اسأله يتأكد، أو يحدّث محفظته من صورة.');
      return { ok: true, input: { code: c, side: x.side === 'sell' ? 'sell' : 'buy', qty, price }, msg: CONFIRM };
    }
    case 'set_cash': { const a = num(x.amount); return a >= 0 ? { ok: true, input: { amount: +a.toFixed(2) }, msg: CONFIRM } : bad('المبلغ لازم رقم صفر أو أكثر.'); }
  }
  return bad('أداة غير معروفة.');
}
export const _t = {};

export const config = { path: '/api/ai' };
