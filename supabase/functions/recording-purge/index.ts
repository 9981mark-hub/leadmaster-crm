/**
 * Supabase Edge Function: recording-purge
 *
 * 6개월(180일) 보존 기한 만료 후 3주(21일) 유예 기간이 경과한
 * call-recordings 버킷 오디오 파일을 Storage에서 실제 삭제하고 DB에 삭제 시각을 기록합니다.
 * (AI 요약문·대화록·메타데이터는 그대로 보존)
 *
 * 호출 방식: Supabase Cron / 스케줄러 또는 플랫폼 관리자 수동 POST 호출
 */
import { createClient } from 'npm:@supabase/supabase-js@2';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const CRON_SECRET = Deno.env.get('RECORDING_PURGE_SECRET') || '';

const admin = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false },
});

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-purge-secret',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, 'Content-Type': 'application/json' },
  });

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);

  // Cron 시크릿 또는 Service Role 인증 확인
  const authHeader = req.headers.get('authorization') || '';
  const secretHeader = req.headers.get('x-purge-secret') || '';
  const isServiceRole = authHeader === `Bearer ${SUPABASE_SERVICE_ROLE_KEY}`;
  const isValidSecret = Boolean(CRON_SECRET && secretHeader === CRON_SECRET);

  if (!isServiceRole && !isValidSecret) {
    return json({ error: 'Unauthorized' }, 401);
  }

  try {
    // 2026-12-07 [KIRO] X-8: 긴급 데이터 파기가 남긴 저장소 파일 삭제 대기열(storage_purge_queue, DB 062) 먼저 처리
    // (DB 행은 이미 지워졌고 SQL로는 storage.objects를 못 지우므로 Storage API로 지운다)
    let queuePurged = 0;
    const { data: queued, error: qErr } = await admin
      .from('storage_purge_queue')
      .select('id, bucket, path')
      .is('done_at', null)
      .order('created_at', { ascending: true })
      .limit(1000);
    if (qErr) console.error('[recording-purge] queue read error:', qErr);
    const qRows = (queued || []) as Array<{ id: number; bucket: string; path: string }>;
    for (let i = 0; i < qRows.length; i += 100) {
      const chunk = qRows.slice(i, i + 100);
      const byBucket = new Map<string, typeof chunk>();
      for (const r of chunk) byBucket.set(r.bucket, [...(byBucket.get(r.bucket) || []), r]);
      for (const [bucket, items] of byBucket) {
        const { error: rmErr } = await admin.storage.from(bucket).remove(items.map((r) => r.path));
        const ids = items.map((r) => r.id);
        if (rmErr) {
          await admin.from('storage_purge_queue').update({ error: String(rmErr.message || rmErr).slice(0, 500) }).in('id', ids);
        } else {
          await admin.from('storage_purge_queue').update({ done_at: new Date().toISOString(), error: null }).in('id', ids);
          queuePurged += ids.length;
        }
      }
    }

    const { data: targets, error: fetchErr } = await admin.rpc('get_recordings_to_purge', {
      p_limit: 200,
    });
    if (fetchErr) throw fetchErr;

    const rows = (targets || []) as Array<{ id: string; org_id: string; storage_path: string }>;
    if (rows.length === 0) {
      return json({ purgedCount: 0, queuePurged, message: '삭제 대상(만료+3주 유예 경과) 녹음이 없습니다.' });
    }

    const paths = rows.map((r) => r.storage_path).filter(Boolean);
    if (paths.length > 0) {
      const { error: removeErr } = await admin.storage
        .from('call-recordings')
        .remove(paths);
      if (removeErr) {
        console.error('[recording-purge] Storage remove error:', removeErr);
        throw removeErr;
      }
    }

    // 2026-12-05 [KIRO]: mark_expired_recordings_purged RPC는 054부터 관리자 로그인만 허용 →
    // 정기 실행(서비스 키)에서는 forbidden으로 실패해 파일만 지워지고 표시가 안 됐다. 서비스 키로 직접 표시한다.
    const ids = rows.map((r) => r.id);
    const { data: marked, error: markErr } = await admin
      .from('call_recordings')
      .update({ audio_deleted_at: new Date().toISOString() })
      .in('id', ids)
      .is('audio_deleted_at', null)
      .select('id');
    if (markErr) throw markErr;

    return json({
      purgedCount: (marked || []).length,
      deletedPaths: paths.length,
      queuePurged,
    });
  } catch (err: any) {
    console.error('[recording-purge] Failed:', err);
    return json({ error: err?.message || 'Purge failed' }, 500);
  }
});
