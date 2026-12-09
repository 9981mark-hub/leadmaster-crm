-- =============================================
-- Migration: 074_daily_report
-- 작성: 2026-12-09 [KIRO]  (기획서 docs/private/기획서_운영안정_4종_v1_2026-12-09.md 9장)
-- 목적: 고객사 대표 일일 보고 · 대표님(HOST) 전체 보고
--   1) lm_daily_report_stats(회사, 시작일, 끝일, 일정 날짜) — 숫자만 (고객 이름·번호 없음)
--   2) lm_platform_daily_summary(날짜) — 회사별 한 줄 요약
--   3) org_report_logs — 같은 날 두 번 안 보냄, 실패 기록
--   4) lm_report_due_orgs(시, 분) — 지금 보낼 회사 목록
--   5) cron lm-daily-report: 30분마다 daily-report 함수 호출
-- 설정 표(org_report_settings)·받는 사람(notify_recipients)은 072.
-- 여러 번 실행해도 된다.
-- =============================================

BEGIN;

CREATE TABLE IF NOT EXISTS public.org_report_logs (
  id           BIGSERIAL PRIMARY KEY,
  org_id       UUID,                        -- HOST 전체 보고는 NULL
  report_date  DATE NOT NULL,
  kind         TEXT NOT NULL CHECK (kind IN ('daily', 'host_daily')),
  sent_count   INT NOT NULL DEFAULT 0,
  mailed_count INT NOT NULL DEFAULT 0,
  ok           BOOLEAN NOT NULL DEFAULT false,
  error        TEXT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_org_report_once
  ON public.org_report_logs (COALESCE(org_id, '00000000-0000-0000-0000-000000000000'::uuid), report_date, kind);
ALTER TABLE public.org_report_logs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.org_report_logs FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------
-- 1. 회사 보고 숫자 (p_from ~ p_to, 한국 날짜, 양끝 포함)
-- ---------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.lm_daily_report_stats(p_org UUID, p_from DATE, p_to DATE, p_schedule_date DATE DEFAULT NULL)
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_from TIMESTAMPTZ := (p_from::timestamp AT TIME ZONE 'Asia/Seoul');
  v_to   TIMESTAMPTZ := ((p_to + 1)::timestamp AT TIME ZONE 'Asia/Seoul');
  v_done TEXT[] := ARRAY['계약 완료', '계약완료', '수임', '1차 입금완료', '2차 입금완료'];
  v_rec public.org_recording_settings;
  v JSONB;
  v_calls JSONB; v_agents JSONB;
BEGIN
  SELECT * INTO v_rec FROM public.org_recording_settings WHERE org_id = p_org;

  SELECT jsonb_build_object(
    'out', count(*) FILTER (WHERE type = 'CALL_OUT'),
    'connected', count(*) FILTER (WHERE type = 'CALL_OUT' AND COALESCE(duration, 0) > 0),
    'in', count(*) FILTER (WHERE type = 'CALL_IN'),
    'missed', count(*) FILTER (WHERE type = 'CALL_MISSED'),
    'talk_sec', COALESCE(sum(duration) FILTER (WHERE type IN ('CALL_OUT', 'CALL_IN')), 0))
  INTO v_calls
  FROM public.communication_logs
  WHERE org_id = p_org AND timestamp >= v_from AND timestamp < v_to;

  -- 상담원별 (활성 멤버)
  WITH m AS (
    SELECT m.user_id, m.role, COALESCE(NULLIF(m.display_name, ''), split_part(u.email::TEXT, '@', 1)) AS name
    FROM public.org_members m JOIN auth.users u ON u.id = m.user_id
    WHERE m.org_id = p_org AND m.status = 'active'
  ), c AS (
    SELECT user_id,
           count(*) FILTER (WHERE type = 'CALL_OUT') AS calls_out,
           count(*) FILTER (WHERE type = 'CALL_OUT' AND COALESCE(duration, 0) > 0) AS connected,
           count(*) FILTER (WHERE type = 'CALL_OUT' AND COALESCE(duration, 0) >= COALESCE(v_rec.min_duration_sec, 40)) AS long_calls,
           COALESCE(sum(duration) FILTER (WHERE type IN ('CALL_OUT', 'CALL_IN')), 0) AS talk_sec
    FROM public.communication_logs
    WHERE org_id = p_org AND timestamp >= v_from AND timestamp < v_to AND user_id IS NOT NULL
    GROUP BY user_id
  ), r AS (
    SELECT user_id, count(*) AS recs FROM public.call_recordings
    WHERE org_id = p_org AND created_at >= v_from AND created_at < v_to GROUP BY user_id
  ), s AS (
    SELECT user_id, max(updated_at) AS seen FROM public.user_active_sessions GROUP BY user_id
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'name', m.name, 'role', m.role,
           'calls_out', COALESCE(c.calls_out, 0), 'connected', COALESCE(c.connected, 0), 'talk_sec', COALESCE(c.talk_sec, 0),
           'long_calls', COALESCE(c.long_calls, 0), 'recordings', COALESCE(r.recs, 0),
           'active', s.seen IS NOT NULL AND s.seen >= v_from)
         ORDER BY COALESCE(c.calls_out, 0) DESC, m.name), '[]'::jsonb)
  INTO v_agents
  FROM m LEFT JOIN c ON c.user_id = m.user_id LEFT JOIN r ON r.user_id = m.user_id LEFT JOIN s ON s.user_id = m.user_id;

  SELECT jsonb_build_object(
    'org_name', (SELECT name FROM public.organizations WHERE id = p_org),
    'from', p_from, 'to', p_to,
    'calls', v_calls,
    'leads_new', (SELECT count(*) FROM public.cases WHERE org_id = p_org AND deleted_at IS NULL AND created_at >= v_from AND created_at < v_to),
    'assigned', (SELECT count(DISTINCT case_id) FROM public.case_assignment_logs WHERE org_id = p_org AND to_user IS NOT NULL AND created_at >= v_from AND created_at < v_to),
    'unassigned_now', (SELECT count(*) FROM public.cases WHERE org_id = p_org AND deleted_at IS NULL AND COALESCE(is_archived, false) = false
                        AND assigned_user_id IS NULL AND status = '신규접수'),
    'untouched_24h', (SELECT count(*) FROM public.cases c
                       WHERE c.org_id = p_org AND c.deleted_at IS NULL AND COALESCE(c.is_archived, false) = false
                         AND c.assigned_user_id IS NOT NULL AND c.status = '신규접수'
                         AND c.assigned_at < now() - interval '24 hours'
                         AND NOT EXISTS (SELECT 1 FROM public.communication_logs l
                                         WHERE l.org_id = p_org AND l.phone_number = regexp_replace(COALESCE(c.phone, ''), '[^0-9]', '', 'g')
                                           AND l.timestamp >= c.assigned_at)),
    'delivered', (SELECT count(DISTINCT case_id) FROM public.case_deliveries WHERE org_id = p_org AND sent_at >= v_from AND sent_at < v_to),
    'office_received', (SELECT count(*) FROM public.cases c, jsonb_array_elements(CASE WHEN jsonb_typeof(c.status_logs) = 'array' THEN c.status_logs ELSE '[]'::jsonb END) e
                         WHERE c.org_id = p_org AND c.updated_at >= v_from AND e->>'toStatus' = '사무장 접수'
                           AND (e->>'changedAt') >= to_char(v_from AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS')
                           AND (e->>'changedAt') <  to_char(v_to AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS')),
    'contracts', (SELECT count(*) FROM public.cases c, jsonb_array_elements(CASE WHEN jsonb_typeof(c.status_logs) = 'array' THEN c.status_logs ELSE '[]'::jsonb END) e
                   WHERE c.org_id = p_org AND c.updated_at >= v_from AND e->>'toStatus' = ANY (v_done)
                     AND (e->>'changedAt') >= to_char(v_from AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS')
                     AND (e->>'changedAt') <  to_char(v_to AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS')),
    'dnc_added', (SELECT count(*) FROM public.org_dnc_numbers WHERE org_id = p_org AND created_at >= v_from AND created_at < v_to),
    'recordings', jsonb_build_object(
        'auto_upload', COALESCE(v_rec.auto_upload, false),
        'uploaded', (SELECT count(*) FROM public.call_recordings WHERE org_id = p_org AND created_at >= v_from AND created_at < v_to),
        'done', (SELECT count(*) FROM public.call_recordings WHERE org_id = p_org AND status = 'done' AND analyzed_at >= v_from AND analyzed_at < v_to),
        'failed', (SELECT count(*) FROM public.call_recordings WHERE org_id = p_org AND status = 'failed' AND updated_at >= v_from AND updated_at < v_to)),
    'agents', v_agents,
    'schedule_date', p_schedule_date,
    'schedules', CASE WHEN p_schedule_date IS NULL THEN NULL ELSE (
        SELECT count(*) FROM public.cases c, jsonb_array_elements(CASE WHEN jsonb_typeof(c.reminders) = 'array' THEN c.reminders ELSE '[]'::jsonb END) r
        WHERE c.org_id = p_org AND c.deleted_at IS NULL
          AND left(r->>'datetime', 10) = to_char(p_schedule_date, 'YYYY-MM-DD')
          AND NOT COALESCE((r->>'isCompleted')::BOOLEAN, false)) END
  ) INTO v;
  RETURN v;
END;
$$;
REVOKE ALL ON FUNCTION public.lm_daily_report_stats(UUID, DATE, DATE, DATE) FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------
-- 2. HOST 전체 보고
-- ---------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.lm_platform_daily_summary(p_date DATE)
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_from TIMESTAMPTZ := (p_date::timestamp AT TIME ZONE 'Asia/Seoul');
  v_to   TIMESTAMPTZ := ((p_date + 1)::timestamp AT TIME ZONE 'Asia/Seoul');
  v_max INT;
BEGIN
  SELECT max(app_version_code) INTO v_max FROM public.org_device_status;
  RETURN jsonb_build_object(
    'date', p_date,
    'orgs', COALESCE((SELECT jsonb_agg(x ORDER BY x->>'name') FROM (
      SELECT jsonb_build_object(
        'name', o.name, 'status', o.status,
        'suspended_reason', public.lm_org_permissions(o.id)->>'suspendedReason',
        'members', (SELECT count(*) FROM public.org_members m WHERE m.org_id = o.id AND m.status = 'active'),
        'seats', NULLIF(public.lm_org_permissions(o.id)->>'maxSeats', '')::INT,
        'calls_out', (SELECT count(*) FROM public.communication_logs l WHERE l.org_id = o.id AND l.type = 'CALL_OUT' AND l.timestamp >= v_from AND l.timestamp < v_to),
        'delivered', (SELECT count(DISTINCT case_id) FROM public.case_deliveries d WHERE d.org_id = o.id AND d.sent_at >= v_from AND d.sent_at < v_to),
        'trial_days_left', CASE WHEN public.lm_trial_expires_at(public.lm_org_permissions(o.id)) IS NULL THEN NULL
                                ELSE GREATEST(0, ceil(extract(epoch FROM public.lm_trial_expires_at(public.lm_org_permissions(o.id)) - now()) / 86400))::INT END,
        'unpaid', (SELECT jsonb_build_object('amount', sum(i.total - i.paid_amount), 'overdue_days', max(GREATEST(public.lm_kst_today() - i.due_date, 0)))
                   FROM public.org_invoices i WHERE i.org_id = o.id AND i.status IN ('issued', 'partial')
                   HAVING count(*) > 0)
      ) AS x
      FROM public.organizations o) t), '[]'::jsonb),
    'alerts', (SELECT count(*) FROM public.ops_alert_state WHERE first_at >= v_from AND first_at < v_to),
    'alerts_open', (SELECT count(*) FROM public.ops_alert_state WHERE active),
    'latest_app', v_max,
    'app_latest_share', (SELECT CASE WHEN count(*) = 0 THEN NULL ELSE round(100.0 * count(*) FILTER (WHERE d.app_version_code >= v_max) / count(*)) END
                         FROM public.org_device_status d
                         JOIN public.org_members m ON m.user_id = d.user_id AND m.status = 'active'
                         WHERE d.updated_at > now() - interval '7 days')
  );
END;
$$;
REVOKE ALL ON FUNCTION public.lm_platform_daily_summary(DATE) FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------
-- 3. 지금 보낼 회사 (설정이 없는 회사는 텔레그램을 연결한 사람이 있을 때만, 08:30 전날 보고)
-- ---------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.lm_report_due_orgs(p_hour INT, p_minute INT)
RETURNS TABLE (org_id UUID, report_day TEXT, weekly BOOLEAN, email_fallback BOOLEAN)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT o.id,
         COALESCE(s.report_day, 'yesterday'),
         COALESCE(s.weekly, true),
         COALESCE(s.email_fallback, false) AND s.org_id IS NOT NULL
  FROM public.organizations o
  LEFT JOIN public.org_report_settings s ON s.org_id = o.id
  WHERE o.status = 'active'
    AND COALESCE(s.enabled, true)
    AND COALESCE(s.send_hour, 8) = p_hour AND COALESCE(s.send_minute, 30) = p_minute
    AND (s.org_id IS NOT NULL OR EXISTS (SELECT 1 FROM public.notify_recipients r
                                         WHERE r.org_id = o.id AND r.purpose = 'daily_report' AND r.revoked_at IS NULL))
$$;
REVOKE ALL ON FUNCTION public.lm_report_due_orgs(INT, INT) FROM PUBLIC, anon, authenticated;

-- 대표 메일 (메일 대체용)
CREATE OR REPLACE FUNCTION public.lm_org_owner_emails(p_org UUID)
RETURNS TABLE (email TEXT) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT u.email::TEXT FROM public.org_members m JOIN auth.users u ON u.id = m.user_id
  WHERE m.org_id = p_org AND m.role = 'owner' AND m.status = 'active' AND u.email IS NOT NULL
$$;
REVOKE ALL ON FUNCTION public.lm_org_owner_emails(UUID) FROM PUBLIC, anon, authenticated;

-- 화면 [미리보기] 권한 확인용: 내 회사 id (대표·Tier3만)
CREATE OR REPLACE FUNCTION public.my_report_org()
RETURNS UUID LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF public.current_org_id() IS NULL OR NOT public.lm_is_owner_or_tier3() THEN
    RAISE EXCEPTION '대표·총괄만 볼 수 있습니다' USING ERRCODE = '42501';
  END IF;
  RETURN public.current_org_id();
END;
$$;
REVOKE ALL ON FUNCTION public.my_report_org() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.my_report_org() TO authenticated;

-- HOST 화면: 최근 보고 발송 기록
CREATE OR REPLACE FUNCTION public.platform_report_logs(p_days INT DEFAULT 7)
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT public.is_platform_admin() THEN RAISE EXCEPTION '플랫폼 관리자만 볼 수 있습니다' USING ERRCODE = '42501'; END IF;
  RETURN jsonb_build_object(
    'logs', COALESCE((SELECT jsonb_agg(to_jsonb(l) || jsonb_build_object('org_name', o.name) ORDER BY l.created_at DESC)
                      FROM public.org_report_logs l LEFT JOIN public.organizations o ON o.id = l.org_id
                      WHERE l.created_at > now() - make_interval(days => LEAST(GREATEST(p_days, 1), 60))), '[]'::jsonb),
    'orgs', COALESCE((SELECT jsonb_agg(jsonb_build_object(
                'org_id', o.id, 'name', o.name,
                'enabled', COALESCE(s.enabled, true), 'configured', s.org_id IS NOT NULL,
                'send_hour', COALESCE(s.send_hour, 8), 'send_minute', COALESCE(s.send_minute, 30),
                'recipients', (SELECT count(*) FROM public.notify_recipients r WHERE r.org_id = o.id AND r.purpose = 'daily_report' AND r.revoked_at IS NULL))
              ORDER BY o.name)
              FROM public.organizations o LEFT JOIN public.org_report_settings s ON s.org_id = o.id
              WHERE o.status = 'active'), '[]'::jsonb),
    'host_recipients', (SELECT count(*) FROM public.notify_recipients WHERE purpose = 'ops_alert' AND revoked_at IS NULL)
  );
END;
$$;
REVOKE ALL ON FUNCTION public.platform_report_logs(INT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.platform_report_logs(INT) TO authenticated;

-- 보고 기록 정리 (90일)
CREATE OR REPLACE FUNCTION public.lm_ops_retention()
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  DELETE FROM public.client_error_logs WHERE last_seen < now() - interval '30 days';
  DELETE FROM public.notify_link_codes WHERE expires_at < now() - interval '1 day';
  DELETE FROM public.ops_alert_state WHERE NOT active AND resolved_at < now() - interval '30 days';
  DELETE FROM public.notify_recipients WHERE revoked_at < now() - interval '90 days';
  DELETE FROM public.org_report_logs WHERE created_at < now() - interval '90 days';
  PERFORM public.lm_notify_cleanup();
END;
$$;
REVOKE ALL ON FUNCTION public.lm_ops_retention() FROM PUBLIC, anon, authenticated;

DO $$
BEGIN
  PERFORM cron.unschedule(jobid) FROM cron.job WHERE jobname = 'lm-daily-report';
  PERFORM cron.schedule('lm-daily-report', '0,30 * * * *', $cmd$
    SELECT net.http_post(
      url := 'https://cenksfblktflfurxjmtv.supabase.co/functions/v1/daily-report',
      headers := jsonb_build_object('Content-Type', 'application/json',
        'x-ops-secret', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'ops_cron_secret')),
      body := '{"action":"cron"}'::jsonb,
      timeout_milliseconds := 60000)
  $cmd$);
END
$$;

COMMIT;
