/**
 * Supabase Edge Function: ops-health  (2026-12-09 [KIRO], 기획서 운영안정 4종 1장)
 *
 * 10분마다 pg_cron(lm-ops-health)이 부른다. DB 점검 한 번(lm_ops_health_snapshot)으로 문제를 모으고,
 *  - 새 문제 / 60분 넘게 계속된 문제 → 대표님(HOST)에게 알림 (리드마스터 공용 알림봇 1:1, 없으면 메일)
 *  - 사라진 문제 → "🟢 복구됨"
 * 🟠 주의는 조용한 시간(기본 22~08시)에 보내지 않는다. 🔴 긴급은 항상.
 *
 * 인증: cron 비밀 머리글 x-ops-secret (vault 'ops_cron_secret') 또는 HOST 로그인 토큰(화면 [지금 점검]·[시험 알림]).
 * 배포: --no-verify-jwt (cron 요청에는 JWT가 없음, 직접 확인)
 */
import { createClient } from 'npm:@supabase/supabase-js@2';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const BOT_TOKEN = Deno.env.get('LM_NOTIFY_BOT_TOKEN') || '';
const BREVO_API_KEY = Deno.env.get('BREVO_API_KEY') || '';
const SITE = 'https://www.lmaster.xyz';

const admin = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false } });

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-ops-secret',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });

type Problem = { key: string; category: string; severity: 'critical' | 'warn'; org_id?: string; title: string; detail?: string };
type State = {
  alert_key: string; category: string; severity: string; org_id: string | null; title: string; detail: string | null;
  active: boolean; first_at: string; last_seen_at: string; last_sent_at: string | null; occurrences: number;
};

const esc = (s: string) => String(s ?? '').replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]!));
const kstHour = () => Number(new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Seoul', hour: '2-digit', hour12: false }).format(new Date())) % 24;
const inQuiet = (start: number, end: number) => {
  const h = kstHour();
  return start > end ? h >= start || h < end : h >= start && h < end;
};

async function tgSend(chatId: number | string, html: string): Promise<{ ok: boolean; blocked?: boolean; error?: string }> {
  if (!BOT_TOKEN) return { ok: false, error: 'bot_not_configured' };
  const res = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: chatId, text: html.slice(0, 4000), parse_mode: 'HTML', disable_web_page_preview: true }),
  });
  if (res.ok) return { ok: true };
  let desc = `HTTP ${res.status}`;
  try { desc = (await res.json())?.description || desc; } catch { /* ignore */ }
  return { ok: false, blocked: res.status === 403, error: desc };
}

async function mailHosts(subject: string, text: string): Promise<number> {
  if (!BREVO_API_KEY) return 0;
  const { data } = await admin.rpc('lm_platform_admin_emails');
  const emails = ((data || []) as Array<{ email: string }>).map((r) => r.email).filter(Boolean);
  let n = 0;
  for (const email of emails) {
    const res = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: { accept: 'application/json', 'api-key': BREVO_API_KEY, 'content-type': 'application/json' },
      body: JSON.stringify({
        sender: { name: '리드마스터 운영 알림', email: 'support@lmaster.xyz' },
        to: [{ email }],
        subject,
        textContent: text,
      }),
    });
    if (res.ok) n++;
  }
  return n;
}

/** HOST에게 보내기: 알림봇 연결된 곳 → 없거나 실패하면 메일(설정 켜졌을 때) */
async function notifyHosts(html: string, plainSubject: string, emailFallback: boolean) {
  const { data: targets } = await admin.rpc('lm_notify_targets', { p_purpose: 'ops_alert', p_org: null });
  let sent = 0;
  for (const t of (targets || []) as Array<{ chat_id: number }>) {
    const r = await tgSend(t.chat_id, html);
    if (r.ok) sent++;
    else if (r.blocked) await admin.rpc('lm_notify_revoke_chat', { p_chat_id: t.chat_id, p_reason: 'blocked' });
  }
  let mailed = 0;
  if (sent === 0 && emailFallback) {
    const text = html.replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
    mailed = await mailHosts(plainSubject, text);
  }
  return { sent, mailed };
}

async function isHost(req: Request): Promise<boolean> {
  const token = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  if (!token || token === SERVICE_KEY) return false;
  const { data } = await admin.auth.getUser(token);
  const uid = data?.user?.id;
  if (!uid) return false;
  const { data: p } = await admin.from('user_profiles').select('is_platform_admin').eq('user_id', uid).maybeSingle();
  return !!p?.is_platform_admin;
}

async function runCheck(force: boolean) {
  const [{ data: snap, error: snapErr }, { data: settings }, { data: states }] = await Promise.all([
    admin.rpc('lm_ops_health_snapshot'),
    admin.from('platform_ops_settings').select('*').eq('id', 1).maybeSingle(),
    admin.from('ops_alert_state').select('*').eq('active', true),
  ]);
  if (snapErr) throw snapErr;
  const problems = ((snap?.problems || []) as Problem[]);
  const active = new Map<string, State>(((states || []) as State[]).map((s) => [s.alert_key, s]));
  const repeatMs = (settings?.repeat_minutes ?? 60) * 60_000;
  const quiet = settings?.quiet_enabled !== false && inQuiet(settings?.quiet_start_hour ?? 22, settings?.quiet_end_hour ?? 8);
  const now = Date.now();
  const nowIso = new Date().toISOString();

  const toSendNew: Problem[] = [];
  const toSendRepeat: Array<{ p: Problem; since: string }> = [];
  const sentKeys: string[] = [];

  for (const p of problems) {
    const s = active.get(p.key);
    const canSend = p.severity === 'critical' || !quiet;
    if (!s) {
      await admin.from('ops_alert_state').upsert({
        alert_key: p.key, category: p.category, severity: p.severity, org_id: p.org_id || null,
        title: p.title, detail: p.detail || null, active: true, first_at: nowIso, last_seen_at: nowIso,
        last_sent_at: null, resolved_at: null, occurrences: 1,
      });
      if (canSend) { toSendNew.push(p); sentKeys.push(p.key); }
    } else {
      await admin.from('ops_alert_state').update({
        title: p.title, detail: p.detail || null, severity: p.severity, last_seen_at: nowIso, occurrences: (s.occurrences || 1) + 1,
      }).eq('alert_key', p.key);
      const last = s.last_sent_at ? Date.parse(s.last_sent_at) : 0;
      // 2026-12-11 [KIRO] 대표님 결정: 이용료 미납 알림은 하루 한 번만 다시 보낸다 (다른 알림은 설정 간격)
      const everyMs = p.category === 'billing' ? 24 * 60 * 60_000 - 5 * 60_000 : repeatMs;
      if (canSend && (force || !last || now - last >= everyMs)) {
        if (!last) toSendNew.push(p); else toSendRepeat.push({ p, since: s.first_at });
        sentKeys.push(p.key);
      }
    }
    active.delete(p.key);
  }

  // 남은 active = 이번에 사라진 문제 → 복구
  const recovered: State[] = [];
  for (const s of active.values()) {
    await admin.from('ops_alert_state').update({ active: false, resolved_at: nowIso }).eq('alert_key', s.alert_key);
    if (s.last_sent_at) recovered.push(s);
  }

  let delivery = { sent: 0, mailed: 0 };
  if (toSendNew.length || toSendRepeat.length || recovered.length) {
    const lines: string[] = [];
    const icon = (sev: string) => (sev === 'critical' ? '🔴' : '🟠');
    for (const p of toSendNew) lines.push(`${icon(p.severity)} <b>${esc(p.title)}</b>${p.detail ? `\n   ${esc(p.detail)}` : ''}`);
    for (const { p, since } of toSendRepeat) {
      const mins = Math.round((now - Date.parse(since)) / 60000);
      lines.push(`${icon(p.severity)} <b>계속됨 (${mins}분째)</b> ${esc(p.title)}${p.detail ? `\n   ${esc(p.detail)}` : ''}`);
    }
    for (const s of recovered) lines.push(`🟢 <b>복구됨</b> ${esc(s.title)}`);
    const hasCritical = toSendNew.some((p) => p.severity === 'critical') || toSendRepeat.some(({ p }) => p.severity === 'critical');
    const head = hasCritical ? '🚨 [리드마스터 장애 알림]' : toSendNew.length || toSendRepeat.length ? '⚠️ [리드마스터 운영 알림]' : '✅ [리드마스터 복구 알림]';
    const html = `${head}\n\n${lines.join('\n\n')}\n\n👉 <a href="${SITE}/platform?tab=ops">운영 상태 열기</a>`;
    delivery = await notifyHosts(html, head.replace(/[^\p{L}\p{N}\s\[\]]/gu, '').trim(), settings?.email_fallback !== false);
    if (sentKeys.length && (delivery.sent > 0 || delivery.mailed > 0)) {
      await admin.from('ops_alert_state').update({ last_sent_at: nowIso }).in('alert_key', sentKeys);
    }
  }

  return {
    ok: true,
    problems: problems.length,
    newSent: toSendNew.length,
    repeated: toSendRepeat.length,
    recovered: recovered.length,
    quiet,
    delivery,
    botConfigured: !!BOT_TOKEN,
  };
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);

  let body: any = {};
  try { body = await req.json(); } catch { /* empty */ }
  const action = String(body?.action || 'cron');

  const secret = req.headers.get('x-ops-secret') || '';
  let authorized = false;
  if (secret) {
    const { data } = await admin.rpc('lm_verify_cron_secret', { p_name: 'ops_cron_secret', p_value: secret });
    authorized = data === true;
  }
  const host = !authorized && (await isHost(req));
  if (!authorized && !host) return json({ ok: false, error: 'unauthorized' }, 401);

  try {
    if (action === 'test' && host) {
      const { data: settings } = await admin.from('platform_ops_settings').select('email_fallback').eq('id', 1).maybeSingle();
      const r = await notifyHosts('🧪 [리드마스터 운영 알림] 시험 메시지입니다.\n장애가 생기면 이렇게 알려 드립니다.', '[리드마스터 운영 알림] 시험 메시지', settings?.email_fallback !== false);
      return json({ ok: r.sent > 0 || r.mailed > 0, ...r, botConfigured: !!BOT_TOKEN });
    }
    const result = await runCheck(action === 'run' && host);
    return json(result);
  } catch (e) {
    console.error('[ops-health]', e);
    return json({ ok: false, error: String((e as Error)?.message || e) }, 500);
  }
});
