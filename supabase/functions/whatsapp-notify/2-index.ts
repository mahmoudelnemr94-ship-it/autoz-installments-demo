// أوتو زد — إشعارات واتساب لكل حركة على النظام
// ------------------------------------------------------------------
// الفكرة:
//   كل حركة بتتسجل في سجل التعديلات (inst_audit) بيتعملها صف في
//   inst_wa_outbox عن طريق تريجر في الداتابيز. الحركة الكبيرة
//   (خصم/إلغاء فوق الحد، فرق خزنة) بتتعلم "instant" والباقي "digest".
//
//   المنبّه بتاع pg_cron بينادي الدالة دي كل دقيقة. الدالة بتسحب
//   الشغل من inst_wa_claim (اللحظي على طول، والمجمّع لما يحين وقته)،
//   وتبعت واتساب، وتسجل كل محاولة في inst_wa_log.
//
//   كل الإرسال بيتحصل في دالة واحدة بس: sendWhatsApp() تحت.
//   عشان نزوّد مستلمين أو نغيّر المزوّد، بنلمس الدالة دي والجدول بس.
//
// الأسرار (Project Settings > Edge Functions > Secrets):
//   CALLMEBOT_PHONE   — رقم احتياطي لو مفيش مستلمين في الجدول
//   CALLMEBOT_APIKEY  — مفتاح CallMeBot الأساسي
//   WA_TEST_KEY       — اختياري: يسمح بنداء الاختبار من غير توكن جلسة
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

type Target = {
  id?: string;
  name?: string;
  phone: string;
  apikey?: string | null;
  provider?: string;
};

async function sendWhatsApp(text: string, to: string, key: string): Promise<SendResult> {
  // CallMeBot بيطلب الرقم بكود الدولة من غير +
  const phone = to.trim().replace(/^\+/, "");
  const apiKey = (key || "").trim();
  if (!phone || !apiKey) {
    return { ok: false, error: "رقم أو مفتاح ناقص" };
  }
  const url = "https://api.callmebot.com/whatsapp.php" +
    `?phone=${encodeURIComponent(phone)}` +
    `&text=${encodeURIComponent(text)}` +
    `&apikey=${encodeURIComponent(apiKey)}`;
  try {
    const r = await fetch(url, { method: "GET" });
    const txt = (await r.text()).trim();
    const low = txt.toLowerCase();
    const bad = !r.ok ||
      /error|invalid|not activated|limit|blocked|denied|expired|forbidden/i.test(low);
    if (bad) {
      return { ok: false, code: r.status, error: txt.slice(0, 300) || `HTTP ${r.status}` };
    }
    // CallMeBot بيرجّع "Message queued" أو "Message sent"
    return { ok: true, sid: "callmebot" };
  } catch (e) {
    return { ok: false, error: `شبكة: ${String((e as Error).message || e)}` };
  }
}
// ==================================================================

// ---------------------------- تنسيق ----------------------------
const ICON: Record<string, string> = {
  add: "🚗",
  payment: "💵",
  receipt: "🧾",
  discount: "✂️",
  cancel: "⛔",
  void: "🚫",
  edit: "✏️",
  shift_open: "🔓",
  shift_close: "🔒",
  role: "🔑",
  pass: "🔑",
  login: "👤",
  logout: "🚪",
  sale: "🚗",
  shift: "💰",
};

const LABEL: Record<string, string> = {
  add: "بيعة / عقد جديد",
  payment: "تحصيل دفعة",
  receipt: "إيصال نقدية",
  discount: "خصم",
  cancel: "إلغاء عقد",
  void: "إلغاء إيصال",
  edit: "تعديل بيانات",
  shift_open: "فتح خزنة",
  shift_close: "تقفيل خزنة",
  role: "تغيير صلاحية",
  pass: "تغيير كلمة سر",
  login: "تسجيل دخول",
  logout: "تسجيل خروج",
  sale: "بيعة",
  shift: "خزنة",
};

const ROLE: Record<string, string> = {
  owner: "مالك",
  admin: "مالك",
  sales: "موظف بيع",
  collector: "محصل",
  staff: "مندوب",
};

const icon = (a: string) => ICON[a] || "🔔";
const label = (a: string) => LABEL[a] || a || "حركة";
const roleName = (r: string) => ROLE[r] || "";

function money(n: unknown): string {
  const v = Math.round(Number(n) || 0);
  return new Intl.NumberFormat("en-US").format(v);
}

function cairoParts(ts: unknown) {
  try {
    const d = new Date(String(ts));
    if (isNaN(d.getTime())) return null;
    const f = new Intl.DateTimeFormat("en-GB", {
      timeZone: "Africa/Cairo",
      day: "2-digit",
      month: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
    const p: Record<string, string> = {};
    for (const x of f.formatToParts(d)) p[x.type] = x.value;
    const h24 = Number(p.hour) % 24;
    const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
    return {
      day: p.day,
      month: p.month,
      hour: String(h12),
      minute: p.minute,
      ampm: h24 >= 12 ? "م" : "ص",
      h24: p.hour,
    };
  } catch (_) {
    return null;
  }
}

function clock(ts: unknown): string {
  const p = cairoParts(ts);
  return p ? `${p.hour}:${p.minute} ${p.ampm}` : "";
}

function stamp(ts: unknown): string {
  const p = cairoParts(ts);
  return p ? `${p.day}/${p.month} · ${p.hour}:${p.minute} ${p.ampm}` : "";
}

type Row = {
  id: number;
  audit_id?: number;
  ts: string;
  branch?: string;
  actor?: string;
  actor_role?: string;
  action?: string;
  title?: string;
  summary?: string;
  entity_name?: string;
  amount?: number;
};

// ------------------------- شكل الرسائل -------------------------
function buildInstant(r: Row): string {
  const L: string[] = [
    "🚨 حركة كبيرة — أوتو زد",
    `${icon(r.action || "")} ${label(r.action || "")}${r.entity_name ? " — " + r.entity_name : ""}`,
  ];
  if (r.branch) L.push(`الفرع: ${r.branch}`);
  const who = (r.actor || "غير معروف") +
    (roleName(r.actor_role || "") ? ` · ${roleName(r.actor_role || "")}` : "");
  L.push(`الموظف: ${who}`);
  if (Number(r.amount)) L.push(`المبلغ: ${money(r.amount)} ج.م`);
  if (r.summary) L.push(String(r.summary));
  const w = stamp(r.ts);
  if (w) L.push(`الوقت: ${w}`);
  L.push("— أوتو زد");
  return L.join("\n");
}

function buildDigest(rows: Row[], minutes: number): string {
  const byBranch = new Map<string, Row[]>();
  for (const r of rows) {
    const b = (r.branch || "").trim() || "من غير فرع";
    if (!byBranch.has(b)) byBranch.set(b, []);
    byBranch.get(b)!.push(r);
  }
  const L: string[] = [
    "🗂 ملخص حركات أوتو زد",
    `آخر ${minutes} دقيقة · ${rows.length} حركة`,
    "",
  ];
  for (const [branch, items] of byBranch) {
    L.push(`📍 ${branch} (${items.length})`);
    const byActor = new Map<string, Row[]>();
    for (const r of items) {
      const a = (r.actor || "").trim() || "غير معروف";
      if (!byActor.has(a)) byActor.set(a, []);
      byActor.get(a)!.push(r);
    }
    for (const [actor, acts] of byActor) {
      const rl = roleName(acts[0].actor_role || "");
      L.push(` ▪ ${actor}${rl ? " · " + rl : ""} — ${acts.length} حركة`);
      for (const r of acts.slice(0, 10)) {
        const bits = [`   • ${clock(r.ts)} · ${label(r.action || "")}`];
        if (Number(r.amount)) bits.push(` ${money(r.amount)} ج.م`);
        if (r.entity_name) bits.push(` — ${r.entity_name}`);
        L.push(bits.join(""));
      }
      if (acts.length > 10) L.push(`   • و${acts.length - 10} حركة كمان`);
    }
    L.push("");
  }
  L.push("— أوتو زد");
  return L.join("\n");
}

// تقسيم الرسالة الطويلة على أكتر من رسالة (CallMeBot بيبعت بـGET)
function splitText(text: string, max = 1100): string[] {
  if (text.length <= max) return [text];
  const lines = text.split("\n");
  const out: string[] = [];
  let cur = "";
  for (const ln of lines) {
    if ((cur + "\n" + ln).length > max && cur) {
      out.push(cur);
      cur = ln;
    } else {
      cur = cur ? cur + "\n" + ln : ln;
    }
  }
  if (cur) out.push(cur);
  return out.map((t, i) => (out.length > 1 ? `${t}\n(${i + 1}/${out.length})` : t));
}

function hint(code: unknown, msg: string): string {
  const s = `${code || ""} ${msg}`.toLowerCase();
  if (/invalid|apikey/i.test(s)) return "مفتاح CallMeBot غلط أو اتغيّر.";
  if (/not activated|activate/i.test(s)) {
    return "الرقم مش مفعّل على CallMeBot — لازم يبعت رسالة التفعيل للبوت الأول.";
  }
  if (/limit|too many|forbidden/i.test(s)) return "CallMeBot رافض بسبب حد الإرسال — جرّب بعد شوية.";
  return msg.slice(0, 300);
}

// --------------------------- الداتابيز ---------------------------
function svc(path: string, init: RequestInit = {}) {
  return fetch(`${SUPA_URL}/rest/v1/${path}`, {
    ...init,
    headers: {
      apikey: SERVICE_KEY,
      Authorization: `Bearer ${SERVICE_KEY}`,
      "Content-Type": "application/json",
      Prefer: "return=minimal",
      ...(init.headers || {}),
    },
  });
}

async function rpc<T = unknown>(fn: string, body: unknown): Promise<T | null> {
  try {
    const r = await svc(`rpc/${fn}`, { method: "POST", body: JSON.stringify(body ?? {}) });
    if (!r.ok) return null;
    return (await r.json()) as T;
  } catch (_) {
    return null;
  }
}

async function targets(): Promise<Target[]> {
  try {
    const r = await svc(
      "inst_wa_recipients?active=eq.true&select=id,name,phone,apikey,provider,branch,mode",
      { method: "GET", headers: { Prefer: "" } },
    );
    if (!r.ok) return [];
    const j = await r.json();
    if (!Array.isArray(j) || !j.length) return [];
    return j as Target[];
  } catch (_) {
    return [];
  }
}

async function logDirect(row: Record<string, unknown>): Promise<void> {
  try {
    await svc("inst_wa_log", { method: "POST", body: JSON.stringify(row) });
  } catch (_) {
    // لو اللوج نفسه فشل، مش بنوقف الإرسال
  }
}

async function verifyToken(token: string): Promise<Record<string, unknown> | null> {
  if (!token || token.length < 20) return null;
  try {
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
  } catch (_) {
    return null;
  }
}

async function cronKey(): Promise<string> {
  try {
    const r = await svc("inst_settings?key=eq.wa_cron_key&select=value", {
      method: "GET",
      headers: { Prefer: "" },
    });
    if (!r.ok) return "";
    const j = await r.json();
    const v = Array.isArray(j) && j[0] ? j[0].value : null;
    return typeof v === "string" ? v : "";
  } catch (_) {
    return "";
  }
}

// ----------------------------- الإرسال -----------------------------
type SendPlan = { outbox_id: number; kind: string; text: string; row: Row };

async function deliver(
  plans: SendPlan[],
  recipients: Target[],
): Promise<{ results: Record<string, unknown>[]; previews: string[] }> {
  const results: Record<string, unknown>[] = [];
  const previews: string[] = [];

  for (const plan of plans) {
    const parts = splitText(plan.text);
    previews.push(plan.text);
    for (const r of recipients) {
      // كل مستلم له فرع محدد؟ لو صف الحركة لفرع تاني، منبعتلوش
      const rb = (r as unknown as { branch?: string | null }).branch;
      if (rb && plan.row.branch && rb !== plan.row.branch) continue;
      const mode = (r as unknown as { mode?: string }).mode || "all";
      if (mode === "instant" && plan.kind !== "instant") continue;
      if (mode === "digest" && plan.kind !== "digest") continue;

      const key = (r.apikey && String(r.apikey).trim()) || CB_KEY;
      const phone = r.phone || CB_PHONE;
      for (const part of parts) {
        const res = await sendWhatsApp(part, phone, key);
        results.push({
          outbox_id: plan.outbox_id,
          recipient_id: r.id || "",
          recipient_name: r.name || "",
          phone,
          kind: plan.kind,
          provider: r.provider || "callmebot",
          ok: res.ok,
          provider_id: res.sid || "",
          detail: res.ok ? "" : hint(res.code, String(res.error || "")),
          preview: part.slice(0, 600),
        });
        await new Promise((res2) => setTimeout(res2, 1200));
      }
    }
  }
  return { results, previews };
}

const TEST_TEXT = "✅ أوتو زد\nالواتساب متوصل صح. من هنا ورايح هيوصلك على واتساب: كل بيعة، كل تحصيل، كل خصم أو إلغاء فوق الحد، وفرق الخزنة، وكل كام دقيقة ملخص بكل حركة باسم الفرع والموظف.";

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "POST only" }, 405);

  let payload: Record<string, unknown> = {};
  try {
    payload = await req.json();
  } catch (_) {
    return json({ error: "JSON غير صالح" }, 400);
  }

  // فحص الحالة — من غير توكن
  if (payload.ping && !payload.token && !payload.cron) {
    return json({
      ok: true,
      configured: configured(),
      to: CB_PHONE ? CB_PHONE.replace(/\d{4}$/, "••••") : null,
      provider: "callmebot",
      mode: "per-action + digest",
    });
  }

  const token = String(payload.token || "");
  const keyOk = !!TEST_KEY && String(payload.testkey || "") === TEST_KEY;
  const isCron = !!payload.cron && String(payload.key || "") !== "" &&
    String(payload.key) === (await cronKey());
  const me = token ? await verifyToken(token) : null;

  if (!me && !keyOk && !isCron) {
    return json({ error: "الجلسة انتهت، سجّل الدخول تاني", code: "auth" }, 401);
  }

  if (payload.ping) {
    return json({
      ok: true,
      configured: configured(),
      to: CB_PHONE ? CB_PHONE.replace(/\d{4}$/, "••••") : null,
      provider: "callmebot",
      recipients: (await targets()).length,
    });
  }

  // رسالة اختبار لكل المستلمين
  if (payload.test) {
    const list = await targets();
    const to = list.length ? list : (CB_PHONE ? [{ name: "المالك", phone: CB_PHONE }] : []);
    if (!to.length) {
      return json({
        ok: false,
        configured: configured(),
        reason: "no_recipients",
        error: "مفيش مستلمين ولا رقم احتياطي متظبط.",
      });
    }
    const out: Record<string, unknown>[] = [];
    let okAll = true;
    for (const r of to as Target[]) {
      const key = (r.apikey && String(r.apikey).trim()) || CB_KEY;
      const res = await sendWhatsApp(TEST_TEXT, r.phone, key);
      okAll = okAll && res.ok;
      await logDirect({
        notif_id: `test-${Date.now()}`,
        status: res.ok ? "sent" : "failed",
        detail: res.ok ? null : hint(res.code, String(res.error || "")),
        provider_id: res.sid || null,
        to_number: r.phone,
        recipient_name: r.name || "",
        kind: "test",
        mode: "test",
        provider: "callmebot",
        preview: TEST_TEXT.slice(0, 600),
      });
      out.push({
        ok: res.ok,
        to: String(r.phone).replace(/\d{4}$/, "••••"),
        name: r.name || "",
        error: res.ok ? null : hint(res.code, String(res.error || "")),
      });
      await new Promise((x) => setTimeout(x, 1500));
    }
    return json({ ok: okAll, provider: "callmebot", text: TEST_TEXT, results: out });
  }

  // المسار الأساسي: اسحب الشغل وابعته
  const claim = await rpc<{
    batch_id: string;
    instant: Row[];
    digest: Row[];
    recipients: Target[];
    digest_min: number;
    idle?: boolean;
    no_recipients?: boolean;
  }>("inst_wa_claim", { p_limit: 40 });

  if (!claim) return json({ ok: false, error: "تعذر قراءة قائمة الإرسال" }, 500);
  if (claim.idle) return json({ ok: true, sent: 0, note: "مفيش جديد" });
  if (claim.no_recipients) {
    return json({ ok: false, reason: "no_recipients", error: "مفيش مستلمين مفعّلين" });
  }

  const recipients = (claim.recipients || []).map((r) => ({
    ...r,
    phone: String(r.phone || "").trim(),
  })).filter((r) => r.phone);

  const plans: SendPlan[] = [];
  for (const r of claim.instant || []) {
    plans.push({ outbox_id: Number(r.id), kind: "instant", text: buildInstant(r), row: r });
  }
  if ((claim.digest || []).length) {
    plans.push({
      outbox_id: Number((claim.digest || [])[0].id),
      kind: "digest",
      text: buildDigest(claim.digest || [], Number(claim.digest_min) || 15),
      row: { ...(claim.digest || [])[0], branch: "" },
    });
  }

  // رسالة الملخص بتغطي كل صفوف الدفعة — لازم تتحسب لكل صف
  const digestIds = (claim.digest || []).map((r) => Number(r.id));
  const { results, previews } = await deliver(plans, recipients);

  // الملخص الواحد بيمثل كل صفوف الدفعة: ننسخ نتيجة الإرسال لكل صف
  const expanded = [...results];
  if (digestIds.length > 1) {
    const perRecipient = results.filter((r) => r.kind === "digest");
    for (const id of digestIds.slice(1)) {
      for (const r of perRecipient) {
        expanded.push({ ...r, outbox_id: id });
      }
    }
  }

  const done = await rpc<{ sent: number; failed: number }>("inst_wa_done", {
    p_batch_id: claim.batch_id,
    p_results: expanded,
    p_log: results,
  });

  const sentCount = expanded.filter((r) => r.ok).length;
  const failedCount = expanded.length - sentCount;
  return json({
    ok: failedCount === 0,
    batch: claim.batch_id,
    instant: (claim.instant || []).length,
    digest: digestIds.length,
    sent: sentCount,
    failed: failedCount,
    recipients: recipients.length,
    done,
    previews,
    errors: expanded.filter((r) => !r.ok).map((r) => ({ to: r.phone, detail: r.detail })).slice(0, 5),
  });
});
