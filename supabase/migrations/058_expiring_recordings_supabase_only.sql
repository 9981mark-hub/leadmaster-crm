-- =============================================
-- Migration: 058_expiring_recordings_supabase_only
-- 작성: 2026-12-06 [KIRO]
-- 목적: 만료 예고 배너·백업 센터·알림이 "실제로 자동 파기될 녹음"만 세도록.
--   자동 파기(recording-purge → get_recordings_to_purge)는 Supabase 저장소(storage_kind='supabase') 파일만 지운다.
--   예전 구글 드라이브 녹음(storage_kind='gdrive')은 지우지 않는데도 만료 목록에 들어가
--   본사 화면에 "30일 이내 영구 삭제될 녹음 168건" 오경고가 떴다 (168건 전부 gdrive).
-- 054의 회사·권한 검사는 그대로 유지. 반환 형식 동일.
-- =============================================
BEGIN;

CREATE OR REPLACE FUNCTION public.get_expiring_recordings(p_org_id UUID, p_days_threshold INTEGER DEFAULT 30)
RETURNS TABLE(id UUID, case_id TEXT, phone TEXT, call_started_at TIMESTAMPTZ, duration_sec INTEGER, size_bytes BIGINT,
  storage_path TEXT, file_name TEXT, expires_at TIMESTAMPTZ, days_left INTEGER, summary TEXT, download_count INTEGER)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT (
    public.is_platform_admin()
    OR (p_org_id = public.current_org_id() AND public.is_org_admin())
  ) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT
    r.id, r.case_id, r.phone, r.call_started_at, r.duration_sec, r.size_bytes, r.storage_path, r.file_name, r.expires_at,
    EXTRACT(DAY FROM (r.expires_at - now()))::INT AS days_left,
    r.summary,
    COALESCE(r.download_count, 0)
  FROM public.call_recordings r
  WHERE r.org_id = p_org_id
    AND r.audio_deleted_at IS NULL
    AND r.storage_kind = 'supabase'
    AND r.storage_path IS NOT NULL
    AND r.expires_at IS NOT NULL
    AND r.expires_at <= (now() + make_interval(days => GREATEST(0, COALESCE(p_days_threshold, 30))))
  ORDER BY r.expires_at ASC;
END;
$$;

COMMIT;
