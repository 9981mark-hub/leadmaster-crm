/**
 * Supabase Edge Function: training-voice (2026-12-11 [KIRO])
 *
 * 모의콜 실시간 음성 엔진 시범용 서버 함수. 업체 키는 서버에만 두고, 브라우저는 이 함수를 거쳐 연결한다.
 *
 * 지금 되는 것 (시범 단계: HOST 계정만)
 *   POST { action: 'qwen_sdp', sdp }   브라우저 WebRTC 연결 요청(Offer SDP)을 Alibaba Qwen 실시간 모델에 대신 보내고
 *                                       Answer SDP를 돌려준다. 이후 소리는 브라우저 ↔ Alibaba가 직접 주고받는다.
 *   POST { action: 'log_end', logId, durationSec, inputTokens, outputTokens }
 *                                       통화가 끝나면 사용 기록에 통화 시간(bytes_in 칸 = 초)과 토큰(업체가 알려 준 값)을 남긴다.
 *
 * 응답
 *   200 { sdp, logId, model }  /  { ok: true }
 *   오류 { error }  401 로그인 없음 · 403 HOST 아님/회사 없음 · 400 잘못된 요청 · 502 업체 오류 · 500 서버 설정 없음
 *
 * 비밀값: DASHSCOPE_API_KEY, DASHSCOPE_WORKSPACE_ID (Model Studio 싱가포르 지역)
 * 기록: ai_usage_logs 한 줄 (task 'training_voice', model, ok, error, bytes_in = 통화 초). 대화 내용은 저장하지 않는다.
 *       시범 동안은 회사 하루 상한 계산(ai_usage_begin)을 거치지 않는다 → 정식 적용 전 DB에서 training 묶음에 넣을 것.
 *
 * Deploy: npx --yes supabase@latest functions deploy training-voice --use-api --yes --project-ref cenksfblktflfurxjmtv  (JWT 검증 켬)
 */
import { createClient } from 'npm:@supabase/supabase-js@2';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SUPABASE_ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY')!;
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const DASHSCOPE_API_KEY = (Deno.env.get('DASHSCOPE_API_KEY') || '').trim();
const DASHSCOPE_WORKSPACE_ID = (Deno.env.get('DASHSCOPE_WORKSPACE_ID') || '').trim();
const QWEN_MODEL = 'qwen3.8-omni-flash-realtime';
const MAX_SDP_CHARS = 30_000;

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });
const fail = (status: number, error: string) => json({ error }, status);

const admin = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });

/** 업체 오류 문구에서 키처럼 보이는 값을 가린다 */
function scrub(s: string): string {
  return s.replace(/sk-[A-Za-z0-9_-]{6,}/g, 'sk-***').slice(0, 300);
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return fail(405, 'POST만 받습니다');
  const authHeader = req.headers.get('Authorization') || '';
  if (!authHeader.startsWith('Bearer ')) return fail(401, '로그인이 필요합니다');

  const userClient = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    global: { headers: { Authorization: authHeader } }, auth: { persistSession: false },
  });
  const { data: userData, error: userError } = await userClient.auth.getUser();
  const user = userData?.user;
  if (userError || !user) return fail(401, '로그인 정보를 확인할 수 없습니다. 다시 로그인해 주세요');
  const [{ data: orgId }, { data: isHost }] = await Promise.all([
    userClient.rpc('current_org_id'),
    userClient.rpc('is_platform_admin'),
  ]);
  if (!orgId) return fail(403, '소속 회사가 없거나 사용 중지된 계정입니다');
  if (isHost !== true) return fail(403, '실시간 음성 시범은 지금 플랫폼 운영자 계정만 쓸 수 있습니다');

  let body: any;
  try { body = await req.json(); } catch { return fail(400, '요청 형식이 올바르지 않습니다 (JSON)'); }
  const action = String(body?.action || '');

  if (action === 'log_end') {
    const logId = String(body?.logId || '');
    const sec = Math.max(0, Math.min(3600, Math.round(Number(body?.durationSec) || 0)));
    const tok = (v: unknown) => Math.max(0, Math.min(50_000_000, Math.round(Number(v) || 0)));
    if (!/^[0-9a-f-]{36}$/i.test(logId)) return fail(400, '기록 번호가 올바르지 않습니다');
    const { error } = await admin.from('ai_usage_logs')
      .update({
        bytes_in: sec, input_tokens: tok(body?.inputTokens), output_tokens: tok(body?.outputTokens),
        // 시범 진단(끊김 원인·끼어들기 횟수 등). 대화 내용은 없음
        error: typeof body?.diag === 'string'
          ? `diag ${body.diag.replace(/sk-[A-Za-z0-9_-]{6,}/g, 'sk-***')}`.slice(0, 1500) : null,
      })
      .eq('id', logId).eq('user_id', user.id).eq('task', 'training_voice');
    if (error) console.error('[training-voice] log_end', error.message);
    return json({ ok: true });
  }

  if (action !== 'qwen_sdp') return fail(400, '알 수 없는 작업입니다');
  if (!DASHSCOPE_API_KEY || !DASHSCOPE_WORKSPACE_ID) {
    return fail(500, '서버에 Qwen 키(DASHSCOPE_API_KEY·DASHSCOPE_WORKSPACE_ID)가 등록되지 않았습니다');
  }
  if (!/^[A-Za-z0-9-]{3,64}$/.test(DASHSCOPE_WORKSPACE_ID)) {
    return fail(500, 'DASHSCOPE_WORKSPACE_ID 값 형식이 이상합니다. Model Studio의 Workspace ID를 다시 확인해 주세요');
  }
  const sdp = typeof body?.sdp === 'string' ? body.sdp : '';
  if (!sdp.startsWith('v=0') || sdp.length > MAX_SDP_CHARS) return fail(400, '연결 요청(SDP)이 올바르지 않습니다');

  const { data: logRow } = await admin.from('ai_usage_logs')
    .insert({ org_id: orgId, user_id: user.id, task: 'training_voice', model: QWEN_MODEL, ok: null, bytes_in: 0 })
    .select('id').single();
  const logId: string | null = logRow?.id || null;

  const url = `https://${DASHSCOPE_WORKSPACE_ID}.ap-southeast-1.maas.aliyuncs.com/api/v1/webrtc/realtime?model=${encodeURIComponent(QWEN_MODEL)}`;
  let status = 0;
  let text = '';
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/sdp', Authorization: `Bearer ${DASHSCOPE_API_KEY}` },
      body: sdp,
      signal: AbortSignal.timeout(15_000),
    });
    status = res.status;
    text = await res.text();
  } catch (e) {
    const msg = (e as Error)?.name === 'TimeoutError' ? '업체 응답 시간 초과(15초)' : scrub(String((e as Error)?.message || e));
    if (logId) await admin.from('ai_usage_logs').update({ ok: false, error: msg }).eq('id', logId);
    return fail(502, `Qwen 연결 실패: ${msg}`);
  }
  if (status !== 200 || !text.trim().startsWith('v=0')) {
    const detail = scrub(text);
    if (logId) await admin.from('ai_usage_logs').update({ ok: false, error: `HTTP ${status} ${detail}` }).eq('id', logId);
    const hint = status === 401 || status === 403
      ? ' (키가 틀렸거나 싱가포르 지역 키가 아님)'
      : status === 404 ? ' (Workspace ID 또는 모델 이름 확인 필요)' : '';
    return fail(502, `Qwen 연결 거절: HTTP ${status}${hint} ${detail}`);
  }
  if (logId) await admin.from('ai_usage_logs').update({ ok: true }).eq('id', logId);
  return json({ sdp: text, logId, model: QWEN_MODEL });
});
