-- 074 되돌리기 (2026-12-09 [KIRO]). 보고 발송 기록이 지워진다.
BEGIN;
DO $$ BEGIN PERFORM cron.unschedule(jobid) FROM cron.job WHERE jobname = 'lm-daily-report'; END $$;
DROP FUNCTION IF EXISTS public.platform_report_logs(INT);
DROP FUNCTION IF EXISTS public.my_report_org();
DROP FUNCTION IF EXISTS public.lm_org_owner_emails(UUID);
DROP FUNCTION IF EXISTS public.lm_report_due_orgs(INT, INT);
DROP FUNCTION IF EXISTS public.lm_platform_daily_summary(DATE);
DROP FUNCTION IF EXISTS public.lm_daily_report_stats(UUID, DATE, DATE, DATE);
DROP TABLE IF EXISTS public.org_report_logs;
-- lm_ops_retention 은 072 원본으로 다시 만든다 (072 파일의 해당 함수 부분 실행)
COMMIT;
