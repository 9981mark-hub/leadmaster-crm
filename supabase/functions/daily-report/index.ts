/**
 * Supabase Edge Function: daily-report  (2026-12-09 [KIRO], 기획서 운영안정 4종 9장)
 *
 * 1) cron (30분마다, x-ops-secret): 보낼 시간이 된 회사에 일일 보고 → 리드마스터 공용 알림봇 1:1/그룹
 *    (연결한 사람이 없으면 설정에 따라 대표 메일). 08:30에는 대표님(HOST) 전체 보고도.
 *    같은 날 두 번 안 보냄(org_report_logs).
 * 2) 화면 (로그인 토큰)
 *    - preview  : 대표·총괄 — 우리 회사 보고 글 미리보기
 *    - send_me  : 대표·총괄 — 내 연결된 텔레그램으로 한 번 보내기
 *    - host_preview / host_send_me : HOST — 전체 보고
 * 보고 글에는 고객 이름·전화번호를 넣지 않는다 (숫자와 상담원 이름만).
 * 배포: --no-verify-jwt
 */
import { createClient } from 'npm:@supabase/supabase-js@2';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY')!;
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

// ---------- 날짜 (한국) ----------
const kstNow = () => new Date(Date.now() + 9 * 3600_000); // getUTC* 로 읽으면 한국 시각
const ymd = (d: Date) => d.toISOString().slice(0, 10);
const addDays = (s: string, n: number) => ymd(new Date(Date.parse(s + 'T00:00:00Z') + n * 86400_000));
const WEEK = ['일', '월', '화', '수', '목', '금', '토'];
const label = (s: string) => { const d = new Date(s + 'T00:00:00Z'); return `${d.getUTCMonth() + 1}월 ${d.getUTCDate()}일(${WEEK[d.getUTCDay()]})`; };
const esc = (s: unknown) => String(s ?? '').replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]!));
const n = (v: unknown) => Number(v || 0).toLocaleString('ko-KR');
const dur = (sec: number) => { const h = Math.floor(sec / 3600); const m = Math.round((sec % 3600) / 60); return h ? `${h}시간 ${m}분` : `${m}분`; };
const pct = (a: number, b: number) => (b > 0 ? `${Math.round((a / b) * 100)}%` : '-');
const diff = (cur: number, prev: number) => { const d = cur - prev; return d === 0 ? '' : d > 0 ? ` ▲${n(d)}` : ` ▼${n(-d)}`; };

type Stats = any;

function formatOrgReport(s: Stats, title: string, week?: { cur: Stats; prev: Stats }): string {
  const c = s.calls || {};
  const agents = (s.agents || []) as any[];
  const callers = agents.filter((a) => a.calls_out > 0).slice(0, 3);
  const zero = agents.filter((a) => a.role === 'agent' && a.active && a.calls_out === 0).map((a) => a.name);
  const noRec = s.recordings?.auto_upload
    ? agents.filter((a) => a.long_calls >= 5 && a.recordings === 0).map((a) => a.name)
    : [];
  const L: string[] = [];
  L.push(`📊 <b>[${esc(s.org_name)}] ${esc(title)}</b>`);
  L.push('');
  L.push(`📞 통화  발신 ${n(c.out)} · 연결 ${n(c.connected)} (${pct(c.connected, c.out)}) · 받은 전화 ${n(c.in)} · 총 통화 ${dur(Number(c.talk_sec || 0))}`);
  L.push(`📥 리드  신규 ${n(s.leads_new)} · 배정 ${n(s.assigned)} · 미배정 ${n(s.unassigned_now)} · 24시간 넘게 연락 안 한 리드 ${n(s.untouched_24h)}`);
  L.push(`📨 성과  사무실 전달 ${n(s.delivered)} · 사무장 접수 ${n(s.office_received)} · 계약 ${n(s.contracts)} · 수신정지 등록 ${n(s.dnc_added)}`);
  if (s.recordings?.auto_upload || s.recordings?.uploaded) {
    L.push(`🎙 녹음  업로드 ${n(s.recordings.uploaded)} · AI 정리 ${n(s.recordings.done)} · 실패 ${n(s.recordings.failed)}`);
  }
  if (callers.length || zero.length || noRec.length) {
    L.push('');
    L.push('👥 상담원');
    if (callers.length) L.push(`  통화 많은 순: ${callers.map((a) => `${esc(a.name)} ${n(a.calls_out)}`).join(' · ')}`);
    if (zero.length) L.push(`  ⚠️ 접속했는데 통화 0: ${zero.map(esc).join(', ')}`);
    if (noRec.length) L.push(`  ⚠️ 통화는 했는데 녹음 0: ${noRec.map(esc).join(', ')} (폰 설정 확인)`);
  }
  if (s.schedules !== null && s.schedules !== undefined) {
    L.push('');
    L.push(`📅 오늘 예정 일정 ${n(s.schedules)}건`);
  }
  if (week) {
    const a = week.cur, b = week.prev;
    L.push('');
    L.push('🗓 <b>지난주 합계</b> (전주 대비)');
    L.push(`  발신 ${n(a.calls?.out)}${diff(a.calls?.out || 0, b.calls?.out || 0)} · 연결 ${n(a.calls?.connected)}${diff(a.calls?.connected || 0, b.calls?.connected || 0)}`);
    L.push(`  신규 리드 ${n(a.leads_new)}${diff(a.leads_new || 0, b.leads_new || 0)} · 전달 ${n(a.delivered)}${diff(a.delivered || 0, b.delivered || 0)} · 계약 ${n(a.contracts)}${diff(a.contracts || 0, b.contracts || 0)}`);
  }
  L.push('');
  L.push(`👉 <a href="${SITE}/">대시보드 열기</a>`);
  return L.join('\n');
}

function formatHostSummary(sm: any): string {
  const L: string[] = [];
  L.push(`🧭 <b>[리드마스터 전체] ${label(sm.date)}</b>`);
  L.push('');
  for (const o of sm.orgs || []) {
    const parts = [`상담원 ${n(o.members)}${o.seats ? `/${n(o.seats)}` : ''}`, `발신 ${n(o.calls_out)}`, `전달 ${n(o.delivered)}`];
    if (o.status !== 'active') parts.push(o.suspended_reason === 'unpaid' ? '⛔ 미납 중지' : o.suspended_reason === 'trial_expired' ? '⛔ 체험 만료' : '⛔ 사용 중지');
    else if (o.unpaid) parts.push(`💳 미납 ₩${n(o.unpaid.amount)}${o.unpaid.overdue_days ? ` (${o.unpaid.overdue_days}일 지남)` : ''}`);
    else if (o.trial_days_left !== null && o.trial_days_left !== undefined) parts.push(`체험 ${o.trial_days_left}일 남음`);
    L.push(`<b>${esc(o.name)}</b>  ${parts.join(' · ')}`);
  }
  L.push('');
  L.push(`🚨 장애 알림 어제 ${n(sm.alerts)}건 · 지금 열린 문제 ${n(sm.alerts_open)}건`);
  if (sm.latest_app) L.push(`📱 최신 앱(${sm.latest_app}) 사용 ${sm.app_latest_share ?? '-'}%`);
  L.push('');
  L.push(`👉 <a href="${SITE}/platform">플랫폼 운영자 관리 열기</a>`);
  return L.join('\n');
}

async function tgSend(chatId: number, html: string) {
  if (!BOT_TOKEN) return { ok: false, status: 0 };
  const res = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: chatId, text: html.slice(0, 4000), parse_mode: 'HTML', disable_web_page_preview: true }),
  });
  return { ok: res.ok, status: res.status };
}
async function sendToTargets(targets: Array<{ chat_id: number }>, html: string) {
  let sent = 0;
  for (const t of targets) {
    const r = await tgSend(t.chat_id, html);
    if (r.ok) sent++;
    else if (r.status === 403) await admin.rpc('lm_notify_revoke_chat', { p_chat_id: t.chat_id, p_reason: 'blocked' });
    await new Promise((res) => setTimeout(res, 60)); // 텔레그램 한도 여유
  }
  return sent;
}
async function mail(to: string[], subject: string, html: string) {
  if (!BREVO_API_KEY || !to.length) return 0;
  const text = html.replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  let ok = 0;
  for (const email of to) {
    const res = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: { accept: 'application/json', 'api-key': BREVO_API_KEY, 'content-type': 'application/json' },
      body: JSON.stringify({ sender: { name: '리드마스터 일일 보고', email: 'support@lmaster.xyz' }, to: [{ email }], subject, textContent: text }),
    });
    if (res.ok) ok++;
  }
  return ok;
}

/** 회사 보고 글 만들기 */
async function buildOrgReport(orgId: string, reportDay: 'yesterday' | 'today', weekly: boolean) {
  const today = ymd(kstNow());
  const day = reportDay === 'today' ? today : addDays(today, -1);
  const schedDate = reportDay === 'today' ? addDays(today, 1) : today;
  const { data: s, error } = await admin.rpc('lm_daily_report_stats', { p_org: orgId, p_from: day, p_to: day, p_schedule_date: schedDate });
  if (error) throw error;
  let week: { cur: Stats; prev: Stats } | undefined;
  const isMonday = kstNow().getUTCDay() === 1;
  if (weekly && isMonday && reportDay === 'yesterday') {
    const [{ data: cur }, { data: prev }] = await Promise.all([
      admin.rpc('lm_daily_report_stats', { p_org: orgId, p_from: addDays(today, -7), p_to: addDays(today, -1) }),
      admin.rpc('lm_daily_report_stats', { p_org: orgId, p_from: addDays(today, -14), p_to: addDays(today, -8) }),
    ]);
    if (cur && prev) week = { cur, prev };
  }
  const title = reportDay === 'today' ? `${label(day)} 오늘 보고` : `${label(day)} 일일 보고`;
  const stats = s as Stats;
  const empty = !stats.calls?.out && !stats.calls?.in && !stats.leads_new && !stats.delivered && !week;
  return { html: formatOrgReport(stats, title, week), day, empty, subject: `[리드마스터] ${stats.org_name} ${title}` };
}

async function logOnce(orgId: string | null, day: string, kind: string): Promise<boolean> {
  // 먼저 줄을 넣어 같은 날 두 번 안 보내게 한다 (이미 있으면 false)
  const { error } = await admin.from('org_report_logs').insert({ org_id: orgId, report_date: day, kind, ok: false });
  return !error;
}
async function logResult(orgId: string | null, day: string, kind: string, sent: number, mailed: number, err?: string) {
  let q = admin.from('org_report_logs').update({ sent_count: sent, mailed_count: mailed, ok: sent + mailed > 0, error: err || null })
    .eq('report_date', day).eq('kind', kind);
  q = orgId ? q.eq('org_id', orgId) : q.is('org_id', null);
  await q;
}

async function runCron() {
  const now = kstNow();
  const hour = now.getUTCHours();
  const minute = now.getUTCMinutes() < 30 ? 0 : 30;
  const results: any[] = [];

  const { data: due, error } = await admin.rpc('lm_report_due_orgs', { p_hour: hour, p_minute: minute });
  if (error) throw error;
  for (const o of (due || []) as Array<{ org_id: string; report_day: string; weekly: boolean; email_fallback: boolean }>) {
    try {
      const rep = await buildOrgReport(o.org_id, o.report_day === 'today' ? 'today' : 'yesterday', o.weekly);
      if (!(await logOnce(o.org_id, rep.day, 'daily'))) continue;
      if (rep.empty) { await logResult(o.org_id, rep.day, 'daily', 0, 0, 'empty_day'); results.push({ org: o.org_id, skipped: 'empty' }); continue; }
      const { data: targets } = await admin.rpc('lm_notify_targets', { p_purpose: 'daily_report', p_org: o.org_id });
      const sent = await sendToTargets((targets || []) as any[], rep.html);
      let mailed = 0;
      if (sent === 0 && o.email_fallback) {
        const { data: emails } = await admin.rpc('lm_org_owner_emails', { p_org: o.org_id });
        mailed = await mail(((emails || []) as any[]).map((e) => e.email), rep.subject, rep.html);
      }
      await logResult(o.org_id, rep.day, 'daily', sent, mailed, sent + mailed === 0 ? (BOT_TOKEN ? 'no_recipient' : 'bot_not_configured') : undefined);
      results.push({ org: o.org_id, sent, mailed });
    } catch (e) {
      results.push({ org: o.org_id, error: String((e as Error)?.message || e) });
    }
  }

  // 대표님 전체 보고 (08:30)
  if (hour === 8 && minute === 30) {
    const day = addDays(ymd(now), -1);
    if (await logOnce(null, day, 'host_daily')) {
      const { data: sm } = await admin.rpc('lm_platform_daily_summary', { p_date: day });
      const html = formatHostSummary(sm);
      const { data: targets } = await admin.rpc('lm_notify_targets', { p_purpose: 'ops_alert', p_org: null });
      const sent = await sendToTargets((targets || []) as any[], html);
      let mailed = 0;
      if (sent === 0) {
        const { data: emails } = await admin.rpc('lm_platform_admin_emails');
        mailed = await mail(((emails || []) as any[]).map((e) => e.email), `[리드마스터 전체] ${label(day)} 보고`, html);
      }
      await logResult(null, day, 'host_daily', sent, mailed);
      results.push({ host: true, sent, mailed });
    }
  }
  return { ok: true, slot: `${hour}:${minute === 0 ? '00' : '30'}`, results };
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);
  let body: any = {};
  try { body = await req.json(); } catch { /* empty */ }
  const action = String(body?.action || 'cron');

  try {
    const secret = req.headers.get('x-ops-secret') || '';
    if (secret) {
      const { data } = await admin.rpc('lm_verify_cron_secret', { p_name: 'ops_cron_secret', p_value: secret });
      if (data !== true) return json({ ok: false, error: 'unauthorized' }, 401);
      return json(await runCron());
    }

    const token = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
    if (!token || token === ANON_KEY) return json({ ok: false, error: 'unauthorized' }, 401);
    const { data: u } = await admin.auth.getUser(token);
    const uid = u?.user?.id;
    if (!uid) return json({ ok: false, error: 'unauthorized' }, 401);

    if (action === 'host_preview' || action === 'host_send_me') {
      const { data: p } = await admin.from('user_profiles').select('is_platform_admin').eq('user_id', uid).maybeSingle();
      if (!p?.is_platform_admin) return json({ ok: false, error: 'forbidden' }, 403);
      const day = addDays(ymd(kstNow()), -1);
      const { data: sm } = await admin.rpc('lm_platform_daily_summary', { p_date: day });
      const html = formatHostSummary(sm);
      if (action === 'host_preview') return json({ ok: true, html });
      const { data: rows } = await admin.from('notify_recipients').select('chat_id').eq('user_id', uid).eq('purpose', 'ops_alert').is('revoked_at', null);
      const sent = await sendToTargets((rows || []) as any[], html);
      return json({ ok: sent > 0, sent, botConfigured: !!BOT_TOKEN });
    }

    // 대표·총괄: 사용자 권한으로 회사 확인
    const userClient = createClient(SUPABASE_URL, ANON_KEY, { auth: { persistSession: false }, global: { headers: { Authorization: `Bearer ${token}` } } });
    const { data: orgId, error: orgErr } = await userClient.rpc('my_report_org');
    if (orgErr || !orgId) return json({ ok: false, error: orgErr?.message || 'forbidden' }, 403);
    const reportDay = body?.reportDay === 'today' ? 'today' : 'yesterday';
    const rep = await buildOrgReport(String(orgId), reportDay, body?.weekly !== false);
    if (action === 'preview') return json({ ok: true, html: rep.html, empty: rep.empty });
    if (action === 'send_me') {
      const { data: rows } = await admin.from('notify_recipients').select('chat_id')
        .eq('user_id', uid).eq('purpose', 'daily_report').eq('org_id', String(orgId)).is('revoked_at', null);
      const sent = await sendToTargets((rows || []) as any[], rep.html);
      return json({ ok: sent > 0, sent, botConfigured: !!BOT_TOKEN });
    }
    return json({ ok: false, error: 'unknown_action' }, 400);
  } catch (e) {
    console.error('[daily-report]', e);
    return json({ ok: false, error: String((e as Error)?.message || e) }, 500);
  }
});
