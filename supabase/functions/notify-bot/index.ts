/**
 * Supabase Edge Function: notify-bot  (2026-12-09 [KIRO], 기획서 운영안정 4종 9-2·9-3장)
 *
 * "리드마스터 공용 알림봇" 하나로 대표님 운영 알림(ops_alert)과 고객사 일일 보고(daily_report)를 보낸다.
 * 회사별 봇(telegram-webhook·telegram-deliver, 변호사 전달·답장)과는 완전히 따로다.
 *
 * 1) 텔레그램 웹훅 (머리글 X-Telegram-Bot-Api-Secret-Token 확인)
 *    - "/start 코드"  (1:1)  · "/link 코드" (관리자 그룹방) → 계정 연결
 *    - "/stop" → 이 대화 연결 끊기 · "/status" → 연결 상태
 *    - 봇 차단·방에서 내보냄(my_chat_member) → 자동 해지
 *    - 그 밖의 글은 저장하지 않는다 (1:1에서는 "알림 전용" 안내만)
 * 2) 화면 요청 (로그인 토큰)
 *    - info  : 봇 설정 여부·봇 아이디
 *    - link  : 연결 코드 발급 → t.me 주소 (purpose: ops_alert | daily_report, chatKind: private | group)
 *    - test  : 내 연결된 대화로 시험 메시지
 *    - setup : (HOST) 웹훅 등록
 *
 * 비밀값: LM_NOTIFY_BOT_TOKEN (대표님이 Supabase Secrets에 직접 등록). 웹훅 비밀 머리글은 토큰에서 만든다.
 * 배포: --no-verify-jwt (텔레그램 요청에는 JWT가 없음, 화면 요청은 직접 확인)
 */
import { createClient } from 'npm:@supabase/supabase-js@2';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY')!;
const BOT_TOKEN = Deno.env.get('LM_NOTIFY_BOT_TOKEN') || '';
const FN_URL = `${SUPABASE_URL}/functions/v1/notify-bot`;

const admin = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false } });

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });

async function webhookSecret(): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`lm-notify:${BOT_TOKEN}`));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 48);
}

async function tg(method: string, payload: Record<string, unknown>) {
  const res = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  let data: any = null;
  try { data = await res.json(); } catch { /* ignore */ }
  return { ok: res.ok && data?.ok !== false, status: res.status, data };
}
const reply = (chatId: number, text: string) => tg('sendMessage', { chat_id: chatId, text, disable_web_page_preview: true });

let cachedUsername = '';
async function botUsername(): Promise<string> {
  if (cachedUsername || !BOT_TOKEN) return cachedUsername;
  const r = await tg('getMe', {});
  cachedUsername = r.data?.result?.username || '';
  return cachedUsername;
}

const PURPOSE_LABEL: Record<string, string> = { ops_alert: '운영 장애 알림', daily_report: '일일 보고' };

// ---------------- 텔레그램 웹훅 ----------------
async function handleUpdate(update: any) {
  // 봇 차단 / 방에서 내보냄
  const mcm = update?.my_chat_member;
  if (mcm) {
    const st = mcm?.new_chat_member?.status;
    if (st === 'kicked' || st === 'left') {
      await admin.rpc('lm_notify_revoke_chat', { p_chat_id: mcm.chat.id, p_reason: st === 'kicked' ? 'blocked' : 'left' });
    }
    return;
  }
  const msg = update?.message;
  if (!msg?.chat?.id || typeof msg.text !== 'string') return;
  const chatId = Number(msg.chat.id);
  const chatType = String(msg.chat.type || 'private');
  const isPrivate = chatType === 'private';
  const text = msg.text.trim();
  const m = text.match(/^\/(start|link|stop|status)(?:@[A-Za-z0-9_]+)?(?:\s+([A-Za-z0-9_-]{8,64}))?\s*$/);

  if (!m) {
    if (isPrivate) await reply(chatId, '이 봇은 리드마스터 알림 전용입니다. 연결은 리드마스터 화면의 [텔레그램 연결] 버튼으로 해 주세요.');
    return;
  }
  const [, cmd, code] = m;

  if (cmd === 'stop') {
    const { data } = await admin.rpc('lm_notify_revoke_chat', { p_chat_id: chatId, p_reason: 'stop' });
    await reply(chatId, Number(data) > 0 ? '🔕 이 대화의 리드마스터 알림 연결을 끊었습니다.' : '연결된 알림이 없습니다.');
    return;
  }
  if (cmd === 'status') {
    const { data } = await admin.from('notify_recipients').select('purpose, org_id').eq('chat_id', chatId).is('revoked_at', null);
    const rows = (data || []) as Array<{ purpose: string; org_id: string | null }>;
    if (!rows.length) { await reply(chatId, '연결된 알림이 없습니다.'); return; }
    const orgIds = rows.map((r) => r.org_id).filter(Boolean) as string[];
    const names = new Map<string, string>();
    if (orgIds.length) {
      const { data: orgs } = await admin.from('organizations').select('id, name').in('id', orgIds);
      for (const o of orgs || []) names.set(o.id, o.name);
    }
    await reply(chatId, '✅ 연결된 알림\n' + rows.map((r) => `· ${PURPOSE_LABEL[r.purpose] || r.purpose}${r.org_id ? ` (${names.get(r.org_id) || '회사'})` : ''}`).join('\n'));
    return;
  }
  // start / link
  if (!code) {
    if (isPrivate) await reply(chatId, '안녕하세요. 리드마스터 알림봇입니다.\n리드마스터 화면의 [텔레그램 연결] 버튼을 눌러 연결해 주세요.');
    return;
  }
  if (cmd === 'link' && isPrivate) {
    await reply(chatId, '이 코드는 관리자 그룹방에서 입력하는 코드입니다. 1:1 연결은 화면의 [텔레그램 연결] 버튼을 눌러 주세요.');
    return;
  }
  const { data: r } = await admin.rpc('lm_notify_consume_code', {
    p_code: code, p_chat_id: chatId, p_chat_type: chatType,
    p_chat_title: isPrivate ? null : String(msg.chat.title || '').slice(0, 120),
    p_username: msg.from?.username ? String(msg.from.username) : null,
  });
  const res = (r || {}) as any;
  if (res.ok) {
    const who = res.org_name ? `${res.org_name} · ${res.name || ''}` : (res.name || '');
    await reply(chatId, `✅ 연결되었습니다 (${PURPOSE_LABEL[res.purpose] || res.purpose})\n${who}\n\n알림을 그만 받으려면 /stop 을 보내세요.${isPrivate ? '' : '\n⚠️ 변호사 사무실이 있는 방에는 연결하지 마세요.'}`);
  } else {
    const why: Record<string, string> = {
      not_found: '코드를 찾을 수 없습니다.',
      used: '이미 사용한 코드입니다.',
      expired: '코드가 만료되었습니다 (10분).',
      not_eligible: '이 알림을 받을 권한이 없습니다.',
      wrong_chat_kind: res.expected === 'group' ? '이 코드는 그룹방용입니다.' : '이 코드는 1:1 대화용입니다.',
    };
    await reply(chatId, `❌ 연결하지 못했습니다: ${why[res.error] || '알 수 없는 오류'}\n리드마스터 화면에서 [텔레그램 연결]을 다시 눌러 주세요.`);
  }
}

// ---------------- 화면 요청 ----------------
async function handleApp(req: Request, body: any) {
  const token = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  if (!token) return json({ ok: false, error: 'unauthorized' }, 401);
  const { data: u } = await admin.auth.getUser(token);
  const uid = u?.user?.id;
  if (!uid) return json({ ok: false, error: 'unauthorized' }, 401);
  const action = String(body?.action || 'info');

  if (action === 'info') {
    return json({ ok: true, configured: !!BOT_TOKEN, botUsername: await botUsername() });
  }
  if (!BOT_TOKEN) return json({ ok: false, error: 'bot_not_configured' });

  if (action === 'link') {
    const purpose = body?.purpose === 'ops_alert' ? 'ops_alert' : 'daily_report';
    const chatKind = body?.chatKind === 'group' ? 'group' : 'private';
    // 사용자 권한으로 코드 발급 (자격 확인은 DB 함수가 한다)
    const userClient = createClient(SUPABASE_URL, ANON_KEY, {
      auth: { persistSession: false },
      global: { headers: { Authorization: `Bearer ${token}` } },
    });
    const { data: code, error } = await userClient.rpc('create_notify_link_code', { p_purpose: purpose, p_chat_kind: chatKind });
    if (error || !code) return json({ ok: false, error: error?.message || 'code_failed' });
    const name = await botUsername();
    return json({
      ok: true,
      botUsername: name,
      code,
      deepLink: chatKind === 'private' ? `https://t.me/${name}?start=${code}` : null,
      groupLink: chatKind === 'group' ? `https://t.me/${name}?startgroup=${code}` : null,
      groupCommand: `/link ${code}`,
      expiresInSec: 600,
    });
  }

  if (action === 'test') {
    const { data: rows } = await admin.from('notify_recipients').select('chat_id, purpose').eq('user_id', uid).is('revoked_at', null);
    let sent = 0;
    for (const r of (rows || []) as Array<{ chat_id: number; purpose: string }>) {
      const res = await reply(r.chat_id, `🧪 리드마스터 ${PURPOSE_LABEL[r.purpose] || ''} 시험 메시지입니다.`);
      if (res.ok) sent++;
      else if (res.status === 403) await admin.rpc('lm_notify_revoke_chat', { p_chat_id: r.chat_id, p_reason: 'blocked' });
    }
    return json({ ok: sent > 0, sent });
  }

  if (action === 'setup') {
    const { data: p } = await admin.from('user_profiles').select('is_platform_admin').eq('user_id', uid).maybeSingle();
    if (!p?.is_platform_admin) return json({ ok: false, error: 'forbidden' }, 403);
    const set = await tg('setWebhook', {
      url: FN_URL,
      secret_token: await webhookSecret(),
      allowed_updates: ['message', 'my_chat_member'],
      drop_pending_updates: true,
    });
    await tg('setMyCommands', {
      commands: [
        { command: 'status', description: '연결된 알림 보기' },
        { command: 'stop', description: '이 대화 알림 끊기' },
      ],
    });
    const info = await tg('getWebhookInfo', {});
    return json({ ok: set.ok, botUsername: await botUsername(), webhook: info.data?.result || null, error: set.ok ? undefined : set.data?.description });
  }

  if (action === 'status') {
    const { data: p } = await admin.from('user_profiles').select('is_platform_admin').eq('user_id', uid).maybeSingle();
    if (!p?.is_platform_admin) return json({ ok: false, error: 'forbidden' }, 403);
    const info = await tg('getWebhookInfo', {});
    const r = info.data?.result || {};
    return json({
      ok: true, botUsername: await botUsername(),
      webhookOk: r.url === FN_URL, pending: r.pending_update_count ?? 0,
      lastError: r.last_error_message || null, lastErrorAt: r.last_error_date ? new Date(r.last_error_date * 1000).toISOString() : null,
    });
  }

  return json({ ok: false, error: 'unknown_action' }, 400);
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);

  const tgSecret = req.headers.get('x-telegram-bot-api-secret-token');
  if (tgSecret !== null) {
    if (!BOT_TOKEN || tgSecret !== (await webhookSecret())) return new Response('forbidden', { status: 403 });
    try {
      await handleUpdate(await req.json());
    } catch (e) {
      console.error('[notify-bot] update error', e);
    }
    return new Response('ok'); // 텔레그램 재전송을 막기 위해 항상 200
  }

  let body: any = {};
  try { body = await req.json(); } catch { /* empty */ }
  try {
    return await handleApp(req, body);
  } catch (e) {
    console.error('[notify-bot] app error', e);
    return json({ ok: false, error: String((e as Error)?.message || e) }, 500);
  }
});
