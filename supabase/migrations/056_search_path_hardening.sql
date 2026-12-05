-- =============================================
-- Migration: 056_search_path_hardening
-- 작성: 2026-12-05 [KIRO]
-- Supabase 보안 점검(Advisors) "function_search_path_mutable" 4건: search_path 고정 (동작 변화 없음)
-- 같은 날 운영 변경 기록(마이그레이션 아님): pg_net 확장 설치, vault 비밀값 recording_purge_secret,
--   pg_cron 'lm-recording-purge' 매일 19:10 UTC(04:10 KST) → Edge Function recording-purge 호출
-- =============================================
BEGIN;
ALTER FUNCTION public.update_updated_at() SET search_path = public;
ALTER FUNCTION public.call_recordings_touch() SET search_path = public;
DO $$
DECLARE r RECORD;
BEGIN
  FOR r IN SELECT p.oid::regprocedure AS sig FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
           WHERE n.nspname = 'public' AND p.proname IN ('lm_set_assign_reason', 'lm_is_app_account')
  LOOP
    EXECUTE format('ALTER FUNCTION %s SET search_path = public', r.sig);
  END LOOP;
END $$;
COMMIT;
