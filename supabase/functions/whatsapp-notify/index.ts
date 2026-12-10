// أوتو زد — إشعارات واتساب للمالك (CallMeBot)
// ------------------------------------------------------------------
// الفكرة:
//   التطبيق بيقرأ الإشعارات اللي لسه ما اتبعتتش (inst_wa_pending)،
//   وبيبعتهم هنا، والدالة بتبعتهم واتساب وبتسجل النتيجة في inst_wa_log.
//   لو الإرسال فشل، الإشعار الداخلي بيفضل زي ما هو في مركز الإشعارات —
//   الواتساب طبقة إضافية مش بديل.
//
// ⚠️ كل الإرسال بيتحصل في دالة واحدة بس: sendWhatsApp() تحت.
//   لو حبينا ننقل لميتا كلاود أو Twilio بعدين، بنغيّر الدالة دي لوحدها
//   ومش بنلمس باقي الكود ولا التطبيق.
//
// الأسرار المطلوبة (Project Settings > Edge Functions > Secrets):
//   CALLMEBOT_PHONE   — رقم واتساب المالك، مثال: 201500011120
//   CALLMEBOT_APIKEY  — المفتاح اللي بيجي من بوت CallMeBot بعد التفعيل
// اختياري:
//   WA_TEST_KEY       — مفتاح إضافي يسمح بنداء الاختبار من غير توكن جلسة
// ------------------------------------------------------------------

const CB_PHONE = Deno.env.get("CALLMEBOT_PHONE") || "";
const CB_KEY = Deno.env.get("CALLMEBOT_APIKEY") || "";
const TEST_KEY = Deno.env.get("WA_TEST_KEY") || "";

const SUPA_URL = Deno.env.get("SUPABASE_URL") || "";
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
const ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY") ||
  Deno.env.get("SUPABASE_PUBLISHABLE_KEY") || "";

const CORS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, "Content-Type": "application/json" },
  });
}

const configured = () => !!(CB_PHONE && CB_KEY);

// ==================================================================
//  طبقة الإرسال — المكان الوحيد اللي بيتكلم مع مزوّد الواتساب
// ==================================================================
type SendResult = { ok: boolean; sid?: string; code?: unknown; error?: string };

async function sendWhatsApp(text: string): Promise<SendResult> {
  // CallMeBot بيطلب الرقم بكود الدولة، وبيشتغل بالحالتين
  const phone = CB_PHONE.trim().startsWith("+") ? CB_PHONE.trim() : "+" + CB_PHONE.trim();
  const url = "https://api.callmebot.com/whatsapp.php" +
    `?phone=${encodeURIComponent(phone)}` +
    `&text=${encodeURIComponent(text)}` +
    `&apikey=${encodeURIComponent(CB_KEY)}`;
  try {
    const r = await fetch(url, { method: "GET" });
    const txt = (await r.text()).trim();
    const low = txt.toLowerCase();
    const bad = !r.ok ||
      /error|invalid|not activated|limit|blocked|denied|expired/i.test(low);
    if (bad) {
      return {
        ok: false,
        code: r.status,
        error: txt.slice(0, 300) || `HTTP ${r.status}`,
      };
    }
    return { ok: true, sid: "callmebot" };
  } catch (e) {
    return { ok: false, error: `شبكة: ${String((e as Error).message || e)}` };
  }
}
// ==================================================================

const ICON: Record<string, string> = {
  sale: "🚗",
  discount: "✂️",
  cancel: "⛔",
  void: "🧾",
  shift: "💰",
};

function money(n: unknown): string {
  const v = Math.round(Number(n) || 0);
  return new Intl.NumberFormat("en-US").format(v);
}

function when(ts: unknown): string {
  try {
    const d = new Date(String(ts));
    if (isNaN(d.getTime())) return "";
    return d
      .toLocaleString("en-GB", {
        timeZone: "Africa/Cairo",
        day: "2-digit",
        month: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      })
      .replace(",", "");
  } catch (_) {
    return "";
  }
}

function buildText(n: Record<string, unknown>): string {
  const lines: string[] = [`${ICON[String(n.kind)] || "🔔"} ${n.title || "إشعار"}`];
  if (n.body) lines.push(String(n.body));
  if (Number(n.amount)) lines.push(`المبلغ: ${money(n.amount)} ج.م`);
  const meta: string[] = [];
  if (n.actor) meta.push(`بواسطة ${n.actor}`);
  if (n.branch) meta.push(String(n.branch));
  const w = when(n.ts);
  if (w) meta.push(w);
  if (meta.length) lines.push(meta.join(" · "));
  lines.push("— أوتو زد");
  return lines.join("\n");
}

function hint(code: unknown, msg: string): string {
  const s = `${code || ""} ${msg}`.toLowerCase();
  if (/invalid|apikey/i.test(s)) return "مفتاح CallMeBot غلط أو اتغيّر.";
  if (/not activated|activate/i.test(s)) {
    return "الرقم مش مفعّل على CallMeBot — لازم يبعت رسالة التفعيل للبوت الأول.";
  }
  if (/limit|too many/i.test(s)) return "CallMeBot رافض بسبب حد الإرسال — جرّب بعد شوية.";
  return msg.slice(0, 300);
}

async function verifyToken(token: string): Promise<Record<string, unknown> | null> {
  if (!token || token.length < 20) return null;
  const r = await fetch(`${SUPA_URL}/rest/v1/rpc/inst_me`, {
    method: "POST",
    headers: {
      apikey: ANON_KEY,
      Authorization: `Bearer ${ANON_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ p_token: token }),
  });
  if (!r.ok) return null;
  const j = await r.json().catch(() => null);
  if (!j || !j.id) return null;
  return j as Record<string, unknown>;
}

async function logRow(row: Record<string, unknown>): Promise<void> {
  try {
    await fetch(`${SUPA_URL}/rest/v1/inst_wa_log`, {
      method: "POST",
      headers: {
        apikey: SERVICE_KEY,
        Authorization: `Bearer ${SERVICE_KEY}`,
        "Content-Type": "application/json",
        Prefer: "return=minimal",
      },
      body: JSON.stringify(row),
    });
  } catch (_) {
    // لو اللوج نفسه فشل، مش بنوقف الإرسال
  }
}

async function recentSends(): Promise<number> {
  try {
    const since = new Date(Date.now() - 60_000).toISOString();
    const r = await fetch(
      `${SUPA_URL}/rest/v1/inst_wa_log?select=id&created_at=gte.${since}`,
      { headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}` } },
    );
    if (!r.ok) return 0;
    const j = await r.json();
    return Array.isArray(j) ? j.length : 0;
  } catch (_) {
    return 0;
  }
}

const TEST_TEXT =
  "✅ أوتو زد\nالواتساب متوصل صح. من هنا ورايح هيوصلك إشعار على كل بيعة، وكل خصم أو إلغاء فوق الحد، وفرق الخزنة.";

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "POST only" }, 405);

  let payload: Record<string, unknown> = {};
  try {
    payload = await req.json();
  } catch (_) {
    return json({ error: "JSON غير صالح" }, 400);
  }

  // فحص الحالة — من غير توكن، بيرجّع بس متظبط ولا لأ
  if (payload.ping && !payload.token) {
    return json({
      ok: true,
      configured: configured(),
      to: CB_PHONE ? CB_PHONE.replace(/\d{4}$/, "••••") : null,
      provider: "callmebot",
    });
  }

  const token = String(payload.token || "");
  const keyOk = !!TEST_KEY && String(payload.testkey || "") === TEST_KEY;
  const me = token ? await verifyToken(token) : null;
  if (!me && !keyOk) {
    return json({ error: "الجلسة انتهت، سجّل الدخول تاني", code: "auth" }, 401);
  }

  if (payload.ping) {
    return json({
      ok: true,
      configured: configured(),
      to: CB_PHONE ? CB_PHONE.replace(/\d{4}$/, "••••") : null,
      provider: "callmebot",
    });
  }

  // رسالة اختبار — تنادى يدويًا للتأكد إن الإرسال شغال
  if (payload.test) {
    if (!configured()) {
      return json({
        ok: false,
        configured: false,
        reason: "not_configured",
        error: "CALLMEBOT_PHONE أو CALLMEBOT_APIKEY مش متظبطين على Supabase لسه.",
      });
    }
    const t = await sendWhatsApp(TEST_TEXT);
    return json({
      ok: t.ok,
      provider: "callmebot",
      to: CB_PHONE.replace(/\d{4}$/, "••••"),
      error: t.ok ? null : hint(t.code, String(t.error || "")),
      raw: t.ok ? null : String(t.error || "").slice(0, 300),
    });
  }

  if (!configured()) {
    return json({
      ok: false,
      configured: false,
      reason: "not_configured",
      message: "CALLMEBOT_PHONE أو CALLMEBOT_APIKEY مش متظبطين على Supabase لسه.",
    });
  }

  const items = Array.isArray(payload.items) ? payload.items.slice(0, 25) : [];
  if (!items.length) return json({ ok: true, sent: 0, failed: 0, results: [] });

  if ((await recentSends()) > 30) {
    return json({ ok: false, reason: "rate_limited", message: "بعته كتير في دقيقة" }, 429);
  }

  const results: unknown[] = [];
  let sent = 0;
  let failed = 0;

  for (const raw of items) {
    const n = (raw || {}) as Record<string, unknown>;
    const id = String(n.id || "");
    if (!id) continue;
    const res = await sendWhatsApp(buildText(n));
    if (res.ok) {
      sent++;
      await logRow({
        notif_id: id,
        status: "sent",
        detail: null,
        provider_id: "callmebot",
        to_number: CB_PHONE,
      });
    } else {
      failed++;
      await logRow({
        notif_id: id,
        status: "failed",
        detail: hint(res.code, String(res.error || "")),
        provider_id: null,
        to_number: CB_PHONE,
      });
    }
    results.push({
      id,
      ok: res.ok,
      detail: res.ok ? null : hint(res.code, String(res.error || "")),
    });
    await new Promise((r) => setTimeout(r, 1200));
  }

  return json({ ok: true, sent, failed, results });
});
