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
- ما تقدر تعدّل بياناته بنفسك. لو بياناته غلط أو يبي يحدّثها، قل له يضغط «📷 حدّث من صورة» في صفحة «فلوسي» ويرسل صورة محفظته من الأهلي تداول.
- لو أرسل صورة (من الأهلي تداول أو غيره)، اقرأها واشرح له وش فيها بكلام بسيط.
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

  const ai = new Anthropic();
  const web = !scan && process.env.AI_WEB !== '0';
  let stream;
  try {
    stream = await ai.messages.create({ ...params, stream: true, ...(web ? { tools: [{ type: 'web_search_20250305', name: 'web_search', max_uses: 3 }] } : {}) });
  } catch (e) {
    if (!web) return json({ error: 'ai', msg: 'المساعد ما رد: ' + clip(e?.message, 200) }, 502);
    try { stream = await ai.messages.create({ ...params, stream: true }); } // لو البحث مو مدعوم، نكمل بدونه
    catch (e2) { return json({ error: 'ai', msg: 'المساعد ما رد: ' + clip(e2?.message, 200) }, 502); }
  }

  const enc = new TextEncoder();
  const body = new ReadableStream({
    async start(ctrl) {
      try {
        for await (const ev of stream) {
          if (ev.type === 'content_block_delta' && ev.delta?.type === 'text_delta') ctrl.enqueue(enc.encode(ev.delta.text));
          else if (ev.type === 'content_block_start' && ev.content_block?.type === 'server_tool_use') ctrl.enqueue(enc.encode('\u0001'));
        }
      } catch { ctrl.enqueue(enc.encode('\n\n(انقطع الرد، جرّب مرة ثانية)')); }
      ctrl.close();
    },
  });
  return new Response(body, { headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', ...CORS } });
};

export const config = { path: '/api/ai' };
