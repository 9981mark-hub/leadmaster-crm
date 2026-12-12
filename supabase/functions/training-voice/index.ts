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

const HQ_ORG_ID = '00000000-0000-0000-0000-000000000001';
const VOICE_KEY = 'platformClonedVoices';
const MAX_AUDIO_B64 = 11_000_000; // 디코딩 약 8MB
interface ClonedVoice { voice: string; label: string; gender: string; ageBand: string; createdAt: string; createdBy: string }

async function loadVoices(): Promise<ClonedVoice[]> {
  const { data } = await admin.from('settings').select('value').eq('org_id', HQ_ORG_ID).eq('key', VOICE_KEY).maybeSingle();
  const v = (data as any)?.value;
  const arr = typeof v === 'string' ? (() => { try { return JSON.parse(v); } catch { return []; } })() : v;
  return Array.isArray(arr) ? arr : [];
}
async function saveVoices(list: ClonedVoice[]) {
  const { error } = await admin.from('settings').upsert({ org_id: HQ_ORG_ID, key: VOICE_KEY, value: list }, { onConflict: 'org_id,key' });
  if (error) throw new Error(`목소리 등록부 저장 실패: ${error.message}`);
}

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

  // ── 목소리 복제 (2026-12-12) ─────────────────────────────────────────────
  // 등록부: 본사 settings 'platformClonedVoices' (플랫폼 공용, 서버만 씀). 대화·녹음 파일은 저장하지 않음.
  if (action === 'voice_list') {
    return json({ voices: await loadVoices() });
  }
  if (action === 'voice_create') {
    if (!DASHSCOPE_API_KEY || !DASHSCOPE_WORKSPACE_ID) return fail(500, '서버에 Qwen 키가 등록되지 않았습니다');
    const mime = String(body?.mime || '');
    const data = String(body?.data || '');
    const label = String(body?.label || '').trim().slice(0, 30);
    const gender = body?.gender === 'female' ? 'female' : body?.gender === 'male' ? 'male' : '';
    const ageBand = ['20', '30', '40', '50', '60', '70'].includes(String(body?.ageBand)) ? String(body.ageBand) : '';
    if (body?.consent !== true) return fail(400, '목소리 주인의 동의 확인이 필요합니다');
    if (!label || !gender || !ageBand) return fail(400, '이름표·성별·나이대를 모두 골라 주세요');
    if (!/^audio\/(mpeg|mp3|wav|x-wav|wave|mp4|x-m4a|m4a|aac)$/.test(mime)) return fail(400, 'MP3·WAV·M4A 파일만 됩니다');
    if (!/^[A-Za-z0-9+/=]+$/.test(data.slice(0, 200)) || data.length > MAX_AUDIO_B64) return fail(400, '파일이 너무 크거나 형식이 이상합니다 (최대 약 8MB)');
    const voices = await loadVoices();
    if (voices.length >= 300) return fail(400, '등록 목소리가 너무 많습니다 (최대 300개)');
    const preferred = `lm${ageBand}${gender === 'female' ? 'f' : 'm'}${Math.random().toString(36).slice(2, 8)}`;
    const audioMime = mime === 'audio/mp3' ? 'audio/mpeg' : mime === 'audio/x-wav' || mime === 'audio/wave' ? 'audio/wav' : mime === 'audio/x-m4a' || mime === 'audio/m4a' ? 'audio/mp4' : mime;
    let res: Response;
    try {
      res = await fetch(`https://${DASHSCOPE_WORKSPACE_ID}.ap-southeast-1.maas.aliyuncs.com/api/v1/services/audio/tts/customization`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${DASHSCOPE_API_KEY}` },
        body: JSON.stringify({
          model: 'qwen-voice-enrollment',
          parameters: { voice_clone_mode: 'normal' },
          input: { action: 'create', target_model: QWEN_MODEL, preferred_name: preferred, audio: { data: `data:${audioMime};base64,${data}` } },
        }),
        signal: AbortSignal.timeout(60_000),
      });
    } catch (e) {
      return fail(502, `목소리 만들기 실패: ${(e as Error)?.name === 'TimeoutError' ? '업체 응답 시간 초과' : scrub(String(e))}`);
    }
    const txt = await res.text();
    let voiceId = '';
    try { voiceId = String(JSON.parse(txt)?.output?.voice || ''); } catch { /* 아래에서 처리 */ }
    if (!res.ok || !voiceId) return fail(502, `목소리 만들기 거절: HTTP ${res.status} ${scrub(txt)}`);
    const entry = { voice: voiceId, label, gender, ageBand, createdAt: new Date().toISOString(), createdBy: user.email || user.id };
    await saveVoices([...voices, entry]);
    await admin.from('ai_usage_logs').insert({ org_id: orgId, user_id: user.id, task: 'training_voice_clone', model: 'qwen-voice-enrollment', ok: true, bytes_in: Math.round(data.length * 0.75) });
    return json({ voice: entry });
  }
  if (action === 'voice_delete') {
    const voiceId = String(body?.voice || '');
    const voices = await loadVoices();
    if (!voices.some((v) => v.voice === voiceId)) return fail(404, '등록된 목소리가 아닙니다');
    await saveVoices(voices.filter((v) => v.voice !== voiceId));
    // 업체 쪽 삭제는 시도만 (실패해도 1년 안 쓰면 업체가 자동 삭제)
    if (DASHSCOPE_API_KEY && DASHSCOPE_WORKSPACE_ID) {
      fetch(`https://${DASHSCOPE_WORKSPACE_ID}.ap-southeast-1.maas.aliyuncs.com/api/v1/services/audio/tts/customization`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${DASHSCOPE_API_KEY}` },
        body: JSON.stringify({ model: 'qwen-voice-enrollment', input: { action: 'delete', voice: voiceId } }),
        signal: AbortSignal.timeout(15_000),
      }).catch(() => undefined);
    }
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
