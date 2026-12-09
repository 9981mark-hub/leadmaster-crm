-- =============================================
-- Migration: 072_ops_monitoring_devices_notify
-- 작성: 2026-12-09 [KIRO]  (기획서 docs/private/기획서_운영안정_4종_v1_2026-12-09.md 1·7·9장)
-- 목적:
--   1) 웹·앱 오류 수집          client_error_logs + report_client_error()
--   2) 폰 상태(버전·권한) 보고   org_device_status + report_device_status() / list_org_device_status()
--   3) 앱 최소 버전              platform_app_policy + get_app_policy() / platform_set_app_policy()
--   4) 운영 자체 점검            lm_ops_health_snapshot() + ops_alert_state + platform_ops_settings
--   5) 공용 알림봇 연결          notify_link_codes / notify_recipients (+ 자격 확인·자동 해지)
--   6) 일일 보고 설정            org_report_settings (보고 발송은 074)
--   7) cron: lm-ops-health(10분, ops-health 함수 호출), lm-ops-retention(매일)
-- 개인정보: 오류 글은 전화번호·이메일 모양을 서버에서 한 번 더 가린다. 고객 데이터는 어느 표에도 넣지 않는다.
-- 여러 번 실행해도 된다.
-- =============================================

BEGIN;

-- ---------------------------------------------------------------
-- 0. 공용: 개인정보 모양 가리기
-- ---------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.lm_mask_pii(p TEXT)
RETURNS TEXT LANGUAGE sql IMMUTABLE AS $$
  SELECT regexp_replace(
           regexp_replace(
             regexp_replace(COALESCE(p, ''), '[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}', '***@***', 'g'),
             '0[0-9]{1,2}[-. ]?[0-9]{3,4}[-. ]?[0-9]{4}', '***-****-****', 'g'),
           '[0-9]{9,}', '*********', 'g')
$$;

-- ---------------------------------------------------------------
-- 1. 웹·앱 오류 기록
-- ---------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.client_error_logs (
  id              BIGSERIAL PRIMARY KEY,
  org_id          UUID,
  user_id         UUID NOT NULL,
  source          TEXT NOT NULL CHECK (source IN ('web', 'app')),
  level           TEXT NOT NULL DEFAULT 'error' CHECK (level IN ('error', 'warn')),
  fingerprint     TEXT NOT NULL,
  message         TEXT NOT NULL DEFAULT '',
  stack           TEXT,
  route           TEXT,
  web_version     TEXT,
  app_version     TEXT,
  device          TEXT,
  count           INT NOT NULL DEFAULT 1,
  first_seen      TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen       TIMESTAMPTZ NOT NULL DEFAULT now(),
  acknowledged_at TIMESTAMPTZ,
  CONSTRAINT uq_client_error UNIQUE (fingerprint, user_id)
);
CREATE INDEX IF NOT EXISTS idx_client_error_last ON public.client_error_logs (last_seen DESC);
CREATE INDEX IF NOT EXISTS idx_client_error_fp ON public.client_error_logs (fingerprint);
ALTER TABLE public.client_error_logs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.client_error_logs FROM PUBLIC, anon, authenticated;

-- 여러 건을 한 번에 받는다: [{source, level, fingerprint, message, stack, route, webVersion, appVersion, device, count}]
CREATE OR REPLACE FUNCTION public.report_client_error(p_items JSONB)
RETURNS INT LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_org UUID := public.current_org_id();
  v_item JSONB;
  v_n INT := 0;
  v_recent INT;
  v_fp TEXT;
BEGIN
  IF v_uid IS NULL OR p_items IS NULL OR jsonb_typeof(p_items) <> 'array' THEN RETURN 0; END IF;
  -- 한 사용자가 하루에 만들 수 있는 서로 다른 오류는 200개까지 (같은 오류는 횟수만 올림)
  SELECT count(*) INTO v_recent FROM public.client_error_logs
   WHERE user_id = v_uid AND first_seen > now() - interval '1 day';

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items) LIMIT 20 LOOP
    v_fp := left(COALESCE(v_item->>'fingerprint', ''), 120);
    CONTINUE WHEN v_fp = '';
    IF v_recent >= 200 AND NOT EXISTS (SELECT 1 FROM public.client_error_logs WHERE fingerprint = v_fp AND user_id = v_uid) THEN
      CONTINUE;
    END IF;
    INSERT INTO public.client_error_logs AS e
      (org_id, user_id, source, level, fingerprint, message, stack, route, web_version, app_version, device, count)
    VALUES (
      v_org, v_uid,
      CASE WHEN v_item->>'source' = 'app' THEN 'app' ELSE 'web' END,
      CASE WHEN v_item->>'level' = 'warn' THEN 'warn' ELSE 'error' END,
      v_fp,
      left(public.lm_mask_pii(v_item->>'message'), 500),
      left(public.lm_mask_pii(v_item->>'stack'), 4000),
      left(public.lm_mask_pii(v_item->>'route'), 200),
      left(v_item->>'webVersion', 20),
      left(v_item->>'appVersion', 40),
      left(v_item->>'device', 120),
      LEAST(GREATEST(COALESCE((v_item->>'count')::INT, 1), 1), 1000)
    )
    ON CONFLICT (fingerprint, user_id) DO UPDATE SET
      count = LEAST(e.count + EXCLUDED.count, 1000000),
      last_seen = now(),
      message = EXCLUDED.message,
      stack = COALESCE(EXCLUDED.stack, e.stack),
      route = EXCLUDED.route,
      org_id = COALESCE(EXCLUDED.org_id, e.org_id),
      -- [확인함] 뒤에 다른 버전에서 다시 나면 다시 알린다
      acknowledged_at = CASE
        WHEN e.acknowledged_at IS NOT NULL
             AND (COALESCE(EXCLUDED.web_version, '') <> COALESCE(e.web_version, '')
                  OR COALESCE(EXCLUDED.app_version, '') <> COALESCE(e.app_version, ''))
        THEN NULL ELSE e.acknowledged_at END,
      web_version = EXCLUDED.web_version,
      app_version = EXCLUDED.app_version,
      device = EXCLUDED.device;
    v_n := v_n + 1;
  END LOOP;
  RETURN v_n;
END;
$$;
REVOKE ALL ON FUNCTION public.report_client_error(JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.report_client_error(JSONB) TO authenticated;

-- ---------------------------------------------------------------
-- 2. 폰 상태 (사용자당 1줄, 덮어씀)
-- ---------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.org_device_status (
  user_id                  UUID PRIMARY KEY,
  org_id                   UUID,
  app_version_code         INT,
  app_version_name         TEXT,
  android_sdk              INT,
  model                    TEXT,
  permissions              JSONB NOT NULL DEFAULT '{}'::jsonb,
  recording_folder_ok      BOOLEAN,
  last_recording_upload_at TIMESTAMPTZ,
  updated_at               TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_device_status_org ON public.org_device_status (org_id);
ALTER TABLE public.org_device_status ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.org_device_status FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.report_device_status(p JSONB)
RETURNS BOOLEAN LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_perm JSONB := COALESCE(p->'permissions', '{}'::jsonb);
BEGIN
  IF v_uid IS NULL OR p IS NULL THEN RETURN false; END IF;
  IF jsonb_typeof(v_perm) <> 'object' OR length(v_perm::text) > 2000 THEN v_perm := '{}'::jsonb; END IF;
  INSERT INTO public.org_device_status AS d
    (user_id, org_id, app_version_code, app_version_name, android_sdk, model, permissions,
     recording_folder_ok, last_recording_upload_at, updated_at)
  VALUES (
    v_uid, public.current_org_id(),
    NULLIF(p->>'versionCode', '')::INT,
    left(p->>'versionName', 20),
    NULLIF(p->>'sdk', '')::INT,
    left(p->>'model', 60),
    v_perm,
    CASE WHEN p ? 'recordingFolderOk' THEN (p->>'recordingFolderOk')::BOOLEAN END,
    CASE WHEN NULLIF(p->>'lastRecordingUploadAt', '') IS NOT NULL THEN (p->>'lastRecordingUploadAt')::TIMESTAMPTZ END,
    now()
  )
  ON CONFLICT (user_id) DO UPDATE SET
    org_id = COALESCE(EXCLUDED.org_id, d.org_id),
    app_version_code = EXCLUDED.app_version_code,
    app_version_name = EXCLUDED.app_version_name,
    android_sdk = EXCLUDED.android_sdk,
    model = EXCLUDED.model,
    permissions = EXCLUDED.permissions,
    recording_folder_ok = COALESCE(EXCLUDED.recording_folder_ok, d.recording_folder_ok),
    last_recording_upload_at = COALESCE(EXCLUDED.last_recording_upload_at, d.last_recording_upload_at),
    updated_at = now();
  RETURN true;
EXCEPTION WHEN invalid_text_representation OR datetime_field_overflow OR invalid_datetime_format THEN
  RETURN false;
END;
$$;
REVOKE ALL ON FUNCTION public.report_device_status(JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.report_device_status(JSONB) TO authenticated;

-- 회사 관리자: 자기 회사 전원 / 상담원: 본인만
CREATE OR REPLACE FUNCTION public.list_org_device_status()
RETURNS TABLE (
  user_id UUID, display_name TEXT, role TEXT, member_status TEXT,
  app_version_code INT, app_version_name TEXT, android_sdk INT, model TEXT,
  permissions JSONB, recording_folder_ok BOOLEAN, last_recording_upload_at TIMESTAMPTZ, updated_at TIMESTAMPTZ
) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT m.user_id,
         COALESCE(NULLIF(m.display_name, ''), split_part(u.email::TEXT, '@', 1)),
         m.role, m.status,
         d.app_version_code, d.app_version_name, d.android_sdk, d.model,
         COALESCE(d.permissions, '{}'::jsonb), d.recording_folder_ok, d.last_recording_upload_at, d.updated_at
  FROM public.org_members m
  JOIN auth.users u ON u.id = m.user_id
  LEFT JOIN public.org_device_status d ON d.user_id = m.user_id
  WHERE m.org_id = public.current_org_id()
    AND m.status = 'active'
    AND (public.is_org_admin() OR m.user_id = auth.uid())
  ORDER BY CASE m.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END, 2;
$$;
REVOKE ALL ON FUNCTION public.list_org_device_status() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.list_org_device_status() TO authenticated;

-- HOST: 전 회사
CREATE OR REPLACE FUNCTION public.platform_list_device_status()
RETURNS TABLE (
  org_id UUID, org_name TEXT, user_id UUID, display_name TEXT, role TEXT,
  app_version_code INT, app_version_name TEXT, android_sdk INT, model TEXT,
  permissions JSONB, recording_folder_ok BOOLEAN, last_recording_upload_at TIMESTAMPTZ, updated_at TIMESTAMPTZ
) LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT public.is_platform_admin() THEN RAISE EXCEPTION '플랫폼 관리자만 볼 수 있습니다' USING ERRCODE = '42501'; END IF;
  RETURN QUERY
  SELECT m.org_id, o.name, m.user_id,
         COALESCE(NULLIF(m.display_name, ''), split_part(u.email::TEXT, '@', 1)),
         m.role, d.app_version_code, d.app_version_name, d.android_sdk, d.model,
         COALESCE(d.permissions, '{}'::jsonb), d.recording_folder_ok, d.last_recording_upload_at, d.updated_at
  FROM public.org_members m
  JOIN public.organizations o ON o.id = m.org_id
  JOIN auth.users u ON u.id = m.user_id
  LEFT JOIN public.org_device_status d ON d.user_id = m.user_id
  WHERE m.status = 'active' AND o.status = 'active'
  ORDER BY o.name, CASE m.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END, 4;
END;
$$;
REVOKE ALL ON FUNCTION public.platform_list_device_status() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.platform_list_device_status() TO authenticated;

-- ---------------------------------------------------------------
-- 3. 앱 최소 버전 (한 줄)
-- ---------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.platform_app_policy (
  id               INT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  min_version_code INT NOT NULL DEFAULT 0,
  message          TEXT NOT NULL DEFAULT '',
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by       UUID
);
INSERT INTO public.platform_app_policy (id) VALUES (1) ON CONFLICT (id) DO NOTHING;
ALTER TABLE public.platform_app_policy ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.platform_app_policy FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.get_app_policy()
RETURNS TABLE (min_version_code INT, message TEXT, updated_at TIMESTAMPTZ)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT p.min_version_code, p.message, p.updated_at FROM public.platform_app_policy p WHERE p.id = 1
$$;
REVOKE ALL ON FUNCTION public.get_app_policy() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_app_policy() TO authenticated;

CREATE OR REPLACE FUNCTION public.platform_set_app_policy(p_min_version_code INT, p_message TEXT DEFAULT '')
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT public.is_platform_admin() THEN RAISE EXCEPTION '플랫폼 관리자만 바꿀 수 있습니다' USING ERRCODE = '42501'; END IF;
  IF p_min_version_code IS NULL OR p_min_version_code < 0 OR p_min_version_code > 100000 THEN
    RAISE EXCEPTION '잘못된 버전 번호입니다';
  END IF;
  UPDATE public.platform_app_policy
     SET min_version_code = p_min_version_code, message = left(COALESCE(p_message, ''), 300),
         updated_at = now(), updated_by = auth.uid()
   WHERE id = 1;
END;
$$;
REVOKE ALL ON FUNCTION public.platform_set_app_policy(INT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.platform_set_app_policy(INT, TEXT) TO authenticated;

-- ---------------------------------------------------------------
-- 4. 운영 점검 설정·알림 상태
-- ---------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.platform_ops_settings (
  id                   INT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  quiet_enabled        BOOLEAN NOT NULL DEFAULT true,   -- 🟠 주의 알림은 조용한 시간에 안 보냄 (🔴 긴급은 항상)
  quiet_start_hour     INT NOT NULL DEFAULT 22 CHECK (quiet_start_hour BETWEEN 0 AND 23),
  quiet_end_hour       INT NOT NULL DEFAULT 8 CHECK (quiet_end_hour BETWEEN 0 AND 23),
  repeat_minutes       INT NOT NULL DEFAULT 60 CHECK (repeat_minutes BETWEEN 10 AND 1440),
  db_limit_bytes       BIGINT NOT NULL DEFAULT 524288000,      -- 무료 플랜 500MB (Pro 전환 후 8GB로)
  storage_limit_bytes  BIGINT NOT NULL DEFAULT 1073741824,     -- 무료 플랜 1GB (Pro 전환 후 100GB로)
  email_fallback       BOOLEAN NOT NULL DEFAULT true,          -- 알림봇 연결 전에는 HOST 메일로
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT now()
);
INSERT INTO public.platform_ops_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;
ALTER TABLE public.platform_ops_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.platform_ops_settings FROM PUBLIC, anon, authenticated;

CREATE TABLE IF NOT EXISTS public.ops_alert_state (
  alert_key     TEXT PRIMARY KEY,
  category      TEXT NOT NULL,
  severity      TEXT NOT NULL CHECK (severity IN ('critical', 'warn')),
  org_id        UUID,
  title         TEXT NOT NULL,
  detail        TEXT,
  active        BOOLEAN NOT NULL DEFAULT true,
  first_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_sent_at  TIMESTAMPTZ,
  resolved_at   TIMESTAMPTZ,
  occurrences   INT NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS idx_ops_alert_active ON public.ops_alert_state (active, last_seen_at DESC);
ALTER TABLE public.ops_alert_state ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ops_alert_state FROM PUBLIC, anon, authenticated;

-- 점검 한 번: {"at", "categories": {cron: true, ...}, "problems": [{key, category, severity, org_id, title, detail}]}
-- 그 밖의 점검(073 미납 등)은 lm_ops_extra_checks()가 있으면 합친다.
CREATE OR REPLACE FUNCTION public.lm_ops_health_snapshot()
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_now TIMESTAMPTZ := now();
  v_kst TIMESTAMP := now() AT TIME ZONE 'Asia/Seoul';
  v_p JSONB := '[]'::jsonb;
  v_cat JSONB := '{}'::jsonb;
  r RECORD;
  v_n INT; v_f INT;
  v_set public.platform_ops_settings;
  v_db BIGINT; v_st BIGINT;
  v_extra JSONB;
  v_before INT;
BEGIN
  SELECT * INTO v_set FROM public.platform_ops_settings WHERE id = 1;

  -- (1) 예약 작업 실패 (최근 30분)
  v_before := jsonb_array_length(v_p);
  FOR r IN
    SELECT j.jobname, count(*) AS n, max(left(d.return_message, 160)) AS msg
    FROM cron.job_run_details d JOIN cron.job j ON j.jobid = d.jobid
    WHERE d.start_time > v_now - interval '30 minutes' AND d.status = 'failed'
    GROUP BY j.jobname
  LOOP
    v_p := v_p || jsonb_build_object('key', 'cron_fail:' || r.jobname, 'category', 'cron', 'severity', 'critical',
      'title', '예약 작업 실패: ' || r.jobname, 'detail', format('최근 30분 %s번 실패 · %s', r.n, COALESCE(r.msg, '')));
  END LOOP;
  v_cat := v_cat || jsonb_build_object('cron', jsonb_array_length(v_p) = v_before);

  -- (2) 녹음 AI 실패 비율 (최근 1시간, 5건 이상일 때 30% 초과)
  v_before := jsonb_array_length(v_p);
  SELECT count(*) FILTER (WHERE status IN ('done', 'failed')), count(*) FILTER (WHERE status = 'failed')
    INTO v_n, v_f
  FROM public.call_recordings WHERE updated_at > v_now - interval '1 hour';
  IF v_n >= 5 AND v_f::numeric / v_n > 0.3 THEN
    v_p := v_p || jsonb_build_object('key', 'rec_ai_fail', 'category', 'recording', 'severity', 'critical',
      'title', '녹음 AI 정리 실패가 많습니다', 'detail', format('최근 1시간 %s건 중 %s건 실패', v_n, v_f));
  END IF;
  -- (3) 정리 중 상태로 30분 넘게 멈춘 녹음
  SELECT count(*) INTO v_n FROM public.call_recordings
   WHERE status IN ('queued', 'processing') AND updated_at < v_now - interval '30 minutes'
     AND created_at > v_now - interval '2 days';
  IF v_n >= 3 THEN
    v_p := v_p || jsonb_build_object('key', 'rec_ai_stuck', 'category', 'recording', 'severity', 'warn',
      'title', '녹음 AI 정리가 멈춰 있습니다', 'detail', format('30분 넘게 정리 중인 녹음 %s건', v_n));
  END IF;
  -- (4) 전화는 하는데 녹음이 안 올라옴 (평일 10~19시, 자동 업로드 켠 회사, 최근 3시간 발신 20통 이상인데 업로드 0)
  IF extract(isodow FROM v_kst) BETWEEN 1 AND 5 AND extract(hour FROM v_kst) BETWEEN 10 AND 19 THEN
    FOR r IN
      SELECT o.id, o.name,
             (SELECT count(*) FROM public.communication_logs l
               WHERE l.org_id = o.id AND l.type = 'CALL_OUT' AND l.timestamp > v_now - interval '3 hours'
                 AND COALESCE(l.duration, 0) >= COALESCE(s.min_duration_sec, 40)) AS calls,
             (SELECT count(*) FROM public.call_recordings c
               WHERE c.org_id = o.id AND c.created_at > v_now - interval '3 hours') AS recs
      FROM public.organizations o
      JOIN public.org_recording_settings s ON s.org_id = o.id AND s.auto_upload = true
      WHERE o.status = 'active'
    LOOP
      IF r.calls >= 20 AND r.recs = 0 THEN
        v_p := v_p || jsonb_build_object('key', 'rec_upload_zero:' || r.id, 'category', 'recording', 'severity', 'critical',
          'org_id', r.id, 'title', '전화는 하는데 녹음이 안 올라옵니다: ' || r.name,
          'detail', format('최근 3시간 발신 %s통 · 녹음 업로드 0건 → 상담원 폰 앱 버전·녹음 권한 확인', r.calls));
      END IF;
    END LOOP;
  END IF;
  v_cat := v_cat || jsonb_build_object('recording', jsonb_array_length(v_p) = v_before);

  -- (5) PC → 폰 전화·문자 요청이 쌓임
  v_before := jsonb_array_length(v_p);
  SELECT count(*) INTO v_n FROM public.pending_calls
   WHERE status = 'pending' AND created_at < v_now - interval '5 minutes' AND created_at > v_now - interval '2 hours';
  IF v_n >= 10 THEN
    v_p := v_p || jsonb_build_object('key', 'pending_calls', 'category', 'phone', 'severity', 'warn',
      'title', 'PC→폰 전화 요청이 처리되지 않고 쌓였습니다', 'detail', format('5분 넘게 대기 %s건', v_n));
  END IF;
  SELECT count(*) INTO v_n FROM public.pending_sms
   WHERE status = 'pending' AND created_at < v_now - interval '10 minutes' AND created_at > v_now - interval '2 hours';
  IF v_n >= 5 THEN
    v_p := v_p || jsonb_build_object('key', 'pending_sms', 'category', 'phone', 'severity', 'warn',
      'title', 'PC→폰 문자 요청이 처리되지 않고 쌓였습니다', 'detail', format('10분 넘게 대기 %s건', v_n));
  END IF;
  v_cat := v_cat || jsonb_build_object('phone', jsonb_array_length(v_p) = v_before);

  -- (6) AI 호출 실패 비율 (최근 1시간) · 회사별 하루 상한 90%
  v_before := jsonb_array_length(v_p);
  SELECT count(*), count(*) FILTER (WHERE NOT ok) INTO v_n, v_f
  FROM public.ai_usage_logs WHERE created_at > v_now - interval '1 hour';
  IF v_n >= 5 AND v_f::numeric / v_n > 0.3 THEN
    v_p := v_p || jsonb_build_object('key', 'ai_fail', 'category', 'ai', 'severity', 'critical',
      'title', 'AI 호출 실패가 많습니다', 'detail', format('최근 1시간 %s건 중 %s건 실패', v_n, v_f));
  END IF;
  FOR r IN
    SELECT o.id, o.name, COALESCE(a.daily_cap, 300) AS cap,
           (SELECT count(*) FROM public.ai_usage_logs u
             WHERE u.org_id = o.id AND u.ok
               AND u.created_at >= (date_trunc('day', v_kst) AT TIME ZONE 'Asia/Seoul')) AS used
    FROM public.organizations o
    LEFT JOIN public.org_ai_settings a ON a.org_id = o.id
    WHERE o.status = 'active'
  LOOP
    IF r.cap > 0 AND r.used >= r.cap * 0.9 THEN
      v_p := v_p || jsonb_build_object('key', 'ai_cap:' || r.id, 'category', 'ai', 'severity', 'warn', 'org_id', r.id,
        'title', 'AI 하루 상한에 가까움: ' || r.name, 'detail', format('오늘 %s / %s', r.used, r.cap));
    END IF;
  END LOOP;
  v_cat := v_cat || jsonb_build_object('ai', jsonb_array_length(v_p) = v_before);

  -- (7) 웹·앱 오류 급증 · 새 오류가 여러 사람에게
  v_before := jsonb_array_length(v_p);
  SELECT count(*) INTO v_n FROM public.client_error_logs WHERE last_seen > v_now - interval '10 minutes';
  IF v_n >= 20 THEN
    v_p := v_p || jsonb_build_object('key', 'client_err_spike', 'category', 'errors', 'severity', 'warn',
      'title', '웹·앱 오류가 갑자기 늘었습니다', 'detail', format('최근 10분 오류 기록 %s건', v_n));
  END IF;
  FOR r IN
    SELECT fingerprint, max(message) AS msg, count(DISTINCT user_id) AS users, max(source) AS src
    FROM public.client_error_logs
    WHERE acknowledged_at IS NULL AND level = 'error' AND first_seen > v_now - interval '1 hour'
    GROUP BY fingerprint HAVING count(DISTINCT user_id) >= 3
    ORDER BY 3 DESC LIMIT 3
  LOOP
    v_p := v_p || jsonb_build_object('key', 'client_err_new:' || r.fingerprint, 'category', 'errors', 'severity', 'warn',
      'title', CASE WHEN r.src = 'app' THEN '새 앱 오류' ELSE '새 웹 오류' END || format(' (%s명)', r.users),
      'detail', left(r.msg, 160));
  END LOOP;
  v_cat := v_cat || jsonb_build_object('errors', jsonb_array_length(v_p) = v_before);

  -- (8) 저장 용량 80%
  v_before := jsonb_array_length(v_p);
  v_db := pg_database_size(current_database());
  SELECT COALESCE(sum((metadata->>'size')::BIGINT), 0) INTO v_st FROM storage.objects;
  IF v_db >= v_set.db_limit_bytes * 0.8 THEN
    v_p := v_p || jsonb_build_object('key', 'db_size', 'category', 'storage', 'severity', 'warn',
      'title', 'DB 용량 80% 넘음', 'detail', format('%s MB / %s MB', v_db / 1048576, v_set.db_limit_bytes / 1048576));
  END IF;
  IF v_st >= v_set.storage_limit_bytes * 0.8 THEN
    v_p := v_p || jsonb_build_object('key', 'storage_size', 'category', 'storage', 'severity', 'warn',
      'title', '파일 저장소(녹음·사진) 용량 80% 넘음', 'detail', format('%s MB / %s MB', v_st / 1048576, v_set.storage_limit_bytes / 1048576));
  END IF;
  v_cat := v_cat || jsonb_build_object('storage', jsonb_array_length(v_p) = v_before);

  -- (9) 추가 점검 (073 미납 등)
  IF to_regprocedure('public.lm_ops_extra_checks()') IS NOT NULL THEN
    EXECUTE 'SELECT public.lm_ops_extra_checks()' INTO v_extra;
    IF v_extra IS NOT NULL THEN
      v_p := v_p || COALESCE(v_extra->'problems', '[]'::jsonb);
      v_cat := v_cat || COALESCE(v_extra->'categories', '{}'::jsonb);
    END IF;
  END IF;

  RETURN jsonb_build_object('at', v_now, 'categories', v_cat, 'problems', v_p,
    'db_bytes', v_db, 'storage_bytes', v_st,
    'db_limit_bytes', v_set.db_limit_bytes, 'storage_limit_bytes', v_set.storage_limit_bytes);
END;
$$;
REVOKE ALL ON FUNCTION public.lm_ops_health_snapshot() FROM PUBLIC, anon, authenticated;

-- 서버 함수(ops-health·daily-report)가 cron 비밀 머리글을 확인할 때 쓴다 (service_role 전용)
CREATE OR REPLACE FUNCTION public.lm_verify_cron_secret(p_name TEXT, p_value TEXT)
RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT COALESCE(p_value, '') <> '' AND EXISTS (
    SELECT 1 FROM vault.decrypted_secrets WHERE name = p_name AND decrypted_secret = p_value)
$$;
REVOKE ALL ON FUNCTION public.lm_verify_cron_secret(TEXT, TEXT) FROM PUBLIC, anon, authenticated;

-- HOST 메일 주소 (알림봇 연결 전 메일 대체용, service_role 전용)
CREATE OR REPLACE FUNCTION public.lm_platform_admin_emails()
RETURNS TABLE (email TEXT) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT u.email::TEXT FROM public.user_profiles p JOIN auth.users u ON u.id = p.user_id
  WHERE p.is_platform_admin = true AND u.email IS NOT NULL
$$;
REVOKE ALL ON FUNCTION public.lm_platform_admin_emails() FROM PUBLIC, anon, authenticated;

-- HOST 화면: 점검 결과 + 알림 이력 + 오류 TOP + 버전 분포
CREATE OR REPLACE FUNCTION public.platform_ops_overview()
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v JSONB;
BEGIN
  IF NOT public.is_platform_admin() THEN RAISE EXCEPTION '플랫폼 관리자만 볼 수 있습니다' USING ERRCODE = '42501'; END IF;
  SELECT jsonb_build_object(
    'snapshot', public.lm_ops_health_snapshot(),
    'alerts', COALESCE((SELECT jsonb_agg(to_jsonb(a) ORDER BY a.last_seen_at DESC) FROM (
        SELECT alert_key, category, severity, org_id, title, detail, active, first_at, last_seen_at, last_sent_at, resolved_at, occurrences
        FROM public.ops_alert_state
        WHERE active OR resolved_at > now() - interval '7 days'
        ORDER BY last_seen_at DESC LIMIT 100) a), '[]'::jsonb),
    'errors', COALESCE((SELECT jsonb_agg(to_jsonb(e) ORDER BY e.total DESC) FROM (
        SELECT fingerprint, max(source) AS source, max(level) AS level, max(message) AS message, max(stack) AS stack,
               max(route) AS route, sum(count)::BIGINT AS total, count(DISTINCT user_id) AS users,
               min(first_seen) AS first_seen, max(last_seen) AS last_seen,
               string_agg(DISTINCT COALESCE(web_version, ''), ',') AS web_versions,
               string_agg(DISTINCT COALESCE(app_version, ''), ',') AS app_versions,
               bool_and(acknowledged_at IS NOT NULL) AS acknowledged
        FROM public.client_error_logs
        WHERE last_seen > now() - interval '7 days'
        GROUP BY fingerprint ORDER BY sum(count) DESC LIMIT 20) e), '[]'::jsonb),
    'versions', COALESCE((SELECT jsonb_agg(to_jsonb(x) ORDER BY x.app_version_code DESC NULLS LAST) FROM (
        SELECT d.app_version_code, max(d.app_version_name) AS app_version_name, count(*) AS users
        FROM public.org_members m
        JOIN public.organizations o ON o.id = m.org_id AND o.status = 'active'
        LEFT JOIN public.org_device_status d ON d.user_id = m.user_id
        WHERE m.status = 'active'
        GROUP BY d.app_version_code) x), '[]'::jsonb),
    'settings', (SELECT to_jsonb(s) FROM public.platform_ops_settings s WHERE id = 1),
    'app_policy', (SELECT to_jsonb(p) FROM public.platform_app_policy p WHERE id = 1),
    'crons', COALESCE((SELECT jsonb_agg(to_jsonb(c) ORDER BY c.jobname) FROM (
        SELECT j.jobname, j.schedule, j.active,
               (SELECT d.status FROM cron.job_run_details d WHERE d.jobid = j.jobid ORDER BY d.start_time DESC LIMIT 1) AS last_status,
               (SELECT d.start_time FROM cron.job_run_details d WHERE d.jobid = j.jobid ORDER BY d.start_time DESC LIMIT 1) AS last_run
        FROM cron.job j) c), '[]'::jsonb)
  ) INTO v;
  RETURN v;
END;
$$;
REVOKE ALL ON FUNCTION public.platform_ops_overview() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.platform_ops_overview() TO authenticated;

-- 사이드바 빨간 점·오늘 탭 숫자 (아주 작은 조회)
CREATE OR REPLACE FUNCTION public.platform_ops_badge()
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT public.is_platform_admin() THEN RETURN jsonb_build_object('critical', 0, 'warn', 0, 'errors', 0); END IF;
  RETURN jsonb_build_object(
    'critical', (SELECT count(*) FROM public.ops_alert_state WHERE active AND severity = 'critical'),
    'warn', (SELECT count(*) FROM public.ops_alert_state WHERE active AND severity = 'warn'),
    'errors', (SELECT count(DISTINCT fingerprint) FROM public.client_error_logs
               WHERE acknowledged_at IS NULL AND level = 'error' AND last_seen > now() - interval '1 day'));
END;
$$;
REVOKE ALL ON FUNCTION public.platform_ops_badge() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.platform_ops_badge() TO authenticated;

CREATE OR REPLACE FUNCTION public.platform_ack_client_error(p_fingerprint TEXT)
RETURNS INT LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_n INT;
BEGIN
  IF NOT public.is_platform_admin() THEN RAISE EXCEPTION '플랫폼 관리자만 할 수 있습니다' USING ERRCODE = '42501'; END IF;
  UPDATE public.client_error_logs SET acknowledged_at = now() WHERE fingerprint = p_fingerprint AND acknowledged_at IS NULL;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END;
$$;
REVOKE ALL ON FUNCTION public.platform_ack_client_error(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.platform_ack_client_error(TEXT) TO authenticated;

CREATE OR REPLACE FUNCTION public.platform_set_ops_settings(p JSONB)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT public.is_platform_admin() THEN RAISE EXCEPTION '플랫폼 관리자만 바꿀 수 있습니다' USING ERRCODE = '42501'; END IF;
  UPDATE public.platform_ops_settings SET
    quiet_enabled = COALESCE((p->>'quiet_enabled')::BOOLEAN, quiet_enabled),
    quiet_start_hour = COALESCE((p->>'quiet_start_hour')::INT, quiet_start_hour),
    quiet_end_hour = COALESCE((p->>'quiet_end_hour')::INT, quiet_end_hour),
    repeat_minutes = COALESCE((p->>'repeat_minutes')::INT, repeat_minutes),
    db_limit_bytes = COALESCE((p->>'db_limit_bytes')::BIGINT, db_limit_bytes),
    storage_limit_bytes = COALESCE((p->>'storage_limit_bytes')::BIGINT, storage_limit_bytes),
    email_fallback = COALESCE((p->>'email_fallback')::BOOLEAN, email_fallback),
    updated_at = now()
  WHERE id = 1;
END;
$$;
REVOKE ALL ON FUNCTION public.platform_set_ops_settings(JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.platform_set_ops_settings(JSONB) TO authenticated;

-- ---------------------------------------------------------------
-- 5. 일일 보고 설정 (회사당 1줄)
-- ---------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.org_report_settings (
  org_id            UUID PRIMARY KEY REFERENCES public.organizations(id) ON DELETE CASCADE,
  enabled           BOOLEAN NOT NULL DEFAULT true,
  send_hour         INT NOT NULL DEFAULT 8 CHECK (send_hour BETWEEN 0 AND 23),
  send_minute       INT NOT NULL DEFAULT 30 CHECK (send_minute IN (0, 30)),
  report_day        TEXT NOT NULL DEFAULT 'yesterday' CHECK (report_day IN ('yesterday', 'today')),
  weekly            BOOLEAN NOT NULL DEFAULT true,
  items             JSONB NOT NULL DEFAULT '{}'::jsonb,
  allowed_user_ids  UUID[] NOT NULL DEFAULT '{}',   -- 대표가 "일일 보고 받기"를 켜 준 관리자(총괄·팀장)
  email_fallback    BOOLEAN NOT NULL DEFAULT true,   -- 텔레그램 연결한 사람이 없으면 대표 메일로
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by        UUID
);
ALTER TABLE public.org_report_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.org_report_settings FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------
-- 6. 공용 알림봇 연결
-- ---------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.notify_link_codes (
  code        TEXT PRIMARY KEY,
  user_id     UUID NOT NULL,
  org_id      UUID,
  purpose     TEXT NOT NULL CHECK (purpose IN ('ops_alert', 'daily_report')),
  chat_kind   TEXT NOT NULL DEFAULT 'private' CHECK (chat_kind IN ('private', 'group')),
  expires_at  TIMESTAMPTZ NOT NULL,
  used_at     TIMESTAMPTZ,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_notify_codes_user ON public.notify_link_codes (user_id, created_at DESC);
ALTER TABLE public.notify_link_codes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.notify_link_codes FROM PUBLIC, anon, authenticated;

CREATE TABLE IF NOT EXISTS public.notify_recipients (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  purpose           TEXT NOT NULL CHECK (purpose IN ('ops_alert', 'daily_report')),
  org_id            UUID,          -- ops_alert 는 NULL
  user_id           UUID,          -- 그룹방이면 연결한 사람
  chat_id           BIGINT NOT NULL,
  chat_type         TEXT NOT NULL DEFAULT 'private',
  chat_title        TEXT,
  telegram_username TEXT,
  linked_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  revoked_at        TIMESTAMPTZ,
  revoked_reason    TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_notify_recipient_active
  ON public.notify_recipients (purpose, COALESCE(org_id, '00000000-0000-0000-0000-000000000000'::uuid), chat_id)
  WHERE revoked_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_notify_recipient_user ON public.notify_recipients (user_id) WHERE revoked_at IS NULL;
ALTER TABLE public.notify_recipients ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.notify_recipients FROM PUBLIC, anon, authenticated;

-- 받을 자격: ops_alert = HOST / daily_report = 그 회사 활성 대표, 또는 대표가 켜 준 활성 관리자 (회사도 활성)
CREATE OR REPLACE FUNCTION public.lm_notify_eligible(p_user UUID, p_org UUID, p_purpose TEXT)
RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT CASE
    WHEN p_purpose = 'ops_alert' THEN
      COALESCE((SELECT is_platform_admin FROM public.user_profiles WHERE user_id = p_user), false)
    WHEN p_purpose = 'daily_report' THEN EXISTS (
      SELECT 1 FROM public.org_members m
      JOIN public.organizations o ON o.id = m.org_id AND o.status = 'active'
      LEFT JOIN public.org_report_settings s ON s.org_id = m.org_id
      WHERE m.org_id = p_org AND m.user_id = p_user AND m.status = 'active'
        AND (m.role = 'owner' OR (m.role = 'admin' AND p_user = ANY (COALESCE(s.allowed_user_ids, '{}')))))
    ELSE false END
$$;
REVOKE ALL ON FUNCTION public.lm_notify_eligible(UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated;

-- 연결 코드 발급 (로그인 사용자 본인)
CREATE OR REPLACE FUNCTION public.create_notify_link_code(p_purpose TEXT, p_chat_kind TEXT DEFAULT 'private')
RETURNS TEXT LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_org UUID := CASE WHEN p_purpose = 'daily_report' THEN public.current_org_id() END;
  v_code TEXT;
  v_recent INT;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION '로그인이 필요합니다' USING ERRCODE = '42501'; END IF;
  IF p_purpose NOT IN ('ops_alert', 'daily_report') OR COALESCE(p_chat_kind, 'private') NOT IN ('private', 'group') THEN
    RAISE EXCEPTION '잘못된 요청입니다';
  END IF;
  IF NOT public.lm_notify_eligible(v_uid, v_org, p_purpose) THEN
    RAISE EXCEPTION '이 알림을 받을 권한이 없습니다' USING ERRCODE = '42501';
  END IF;
  SELECT count(*) INTO v_recent FROM public.notify_link_codes WHERE user_id = v_uid AND created_at > now() - interval '1 hour';
  IF v_recent >= 10 THEN RAISE EXCEPTION '잠시 뒤 다시 시도해 주세요 (1시간에 10번까지)'; END IF;
  DELETE FROM public.notify_link_codes WHERE expires_at < now() - interval '1 day';
  v_code := encode(extensions.gen_random_bytes(16), 'hex');
  INSERT INTO public.notify_link_codes (code, user_id, org_id, purpose, chat_kind, expires_at)
  VALUES (v_code, v_uid, v_org, p_purpose, COALESCE(p_chat_kind, 'private'), now() + interval '10 minutes');
  RETURN v_code;
END;
$$;
REVOKE ALL ON FUNCTION public.create_notify_link_code(TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_notify_link_code(TEXT, TEXT) TO authenticated;

-- 봇이 /start 코드 를 받았을 때 (service_role 전용)
CREATE OR REPLACE FUNCTION public.lm_notify_consume_code(
  p_code TEXT, p_chat_id BIGINT, p_chat_type TEXT, p_chat_title TEXT DEFAULT NULL, p_username TEXT DEFAULT NULL)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  c public.notify_link_codes;
  v_name TEXT; v_org_name TEXT;
  v_kind TEXT := CASE WHEN p_chat_type = 'private' THEN 'private' ELSE 'group' END;
BEGIN
  SELECT * INTO c FROM public.notify_link_codes WHERE code = left(COALESCE(p_code, ''), 64) FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'error', 'not_found'); END IF;
  IF c.used_at IS NOT NULL THEN RETURN jsonb_build_object('ok', false, 'error', 'used'); END IF;
  IF c.expires_at < now() THEN RETURN jsonb_build_object('ok', false, 'error', 'expired'); END IF;
  IF c.chat_kind <> v_kind THEN RETURN jsonb_build_object('ok', false, 'error', 'wrong_chat_kind', 'expected', c.chat_kind); END IF;
  IF NOT public.lm_notify_eligible(c.user_id, c.org_id, c.purpose) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_eligible');
  END IF;
  UPDATE public.notify_link_codes SET used_at = now() WHERE code = c.code;
  -- 같은 사람의 같은 목적 개인 연결은 하나만 (다른 텔레그램으로 다시 연결하면 예전 것은 끊음)
  IF v_kind = 'private' THEN
    UPDATE public.notify_recipients SET revoked_at = now(), revoked_reason = 'relinked'
     WHERE revoked_at IS NULL AND purpose = c.purpose AND user_id = c.user_id AND chat_type = 'private'
       AND COALESCE(org_id, '00000000-0000-0000-0000-000000000000'::uuid) = COALESCE(c.org_id, '00000000-0000-0000-0000-000000000000'::uuid);
  END IF;
  INSERT INTO public.notify_recipients (purpose, org_id, user_id, chat_id, chat_type, chat_title, telegram_username)
  VALUES (c.purpose, c.org_id, c.user_id, p_chat_id, left(COALESCE(p_chat_type, 'private'), 20), left(p_chat_title, 120), left(p_username, 64))
  ON CONFLICT (purpose, COALESCE(org_id, '00000000-0000-0000-0000-000000000000'::uuid), chat_id) WHERE revoked_at IS NULL
  DO UPDATE SET user_id = EXCLUDED.user_id, telegram_username = EXCLUDED.telegram_username,
                chat_title = EXCLUDED.chat_title, linked_at = now();
  SELECT COALESCE(NULLIF(m.display_name, ''), split_part(u.email::TEXT, '@', 1)) INTO v_name
    FROM auth.users u LEFT JOIN public.org_members m ON m.user_id = u.id AND m.org_id = c.org_id
   WHERE u.id = c.user_id;
  SELECT name INTO v_org_name FROM public.organizations WHERE id = c.org_id;
  RETURN jsonb_build_object('ok', true, 'purpose', c.purpose, 'name', v_name, 'org_name', v_org_name);
END;
$$;
REVOKE ALL ON FUNCTION public.lm_notify_consume_code(TEXT, BIGINT, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;

-- 봇에서 /stop · 봇 차단 · 방에서 내보냄 (service_role 전용)
CREATE OR REPLACE FUNCTION public.lm_notify_revoke_chat(p_chat_id BIGINT, p_reason TEXT)
RETURNS INT LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_n INT;
BEGIN
  UPDATE public.notify_recipients SET revoked_at = now(), revoked_reason = left(p_reason, 40)
   WHERE chat_id = p_chat_id AND revoked_at IS NULL;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END;
$$;
REVOKE ALL ON FUNCTION public.lm_notify_revoke_chat(BIGINT, TEXT) FROM PUBLIC, anon, authenticated;

-- 보낼 대상 (자격을 다시 확인해서 남은 것만, service_role 전용)
CREATE OR REPLACE FUNCTION public.lm_notify_targets(p_purpose TEXT, p_org UUID DEFAULT NULL)
RETURNS TABLE (recipient_id UUID, chat_id BIGINT, user_id UUID, chat_type TEXT)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT r.id, r.chat_id, r.user_id, r.chat_type
  FROM public.notify_recipients r
  WHERE r.revoked_at IS NULL AND r.purpose = p_purpose
    AND COALESCE(r.org_id, '00000000-0000-0000-0000-000000000000'::uuid) = COALESCE(p_org, '00000000-0000-0000-0000-000000000000'::uuid)
    AND public.lm_notify_eligible(r.user_id, r.org_id, r.purpose)
$$;
REVOKE ALL ON FUNCTION public.lm_notify_targets(TEXT, UUID) FROM PUBLIC, anon, authenticated;

-- 자격이 없어진 연결 정리 (트리거·cron에서)
CREATE OR REPLACE FUNCTION public.lm_notify_cleanup()
RETURNS INT LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_n INT;
BEGIN
  UPDATE public.notify_recipients r SET revoked_at = now(), revoked_reason = 'not_eligible'
   WHERE r.revoked_at IS NULL AND NOT public.lm_notify_eligible(r.user_id, r.org_id, r.purpose);
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END;
$$;
REVOKE ALL ON FUNCTION public.lm_notify_cleanup() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.lm_trg_notify_recheck()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM public.lm_notify_cleanup();
  RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS trg_notify_recheck_members ON public.org_members;
CREATE TRIGGER trg_notify_recheck_members
  AFTER UPDATE OF status, role OR DELETE ON public.org_members
  FOR EACH STATEMENT EXECUTE FUNCTION public.lm_trg_notify_recheck();
DROP TRIGGER IF EXISTS trg_notify_recheck_orgs ON public.organizations;
CREATE TRIGGER trg_notify_recheck_orgs
  AFTER UPDATE OF status ON public.organizations
  FOR EACH STATEMENT EXECUTE FUNCTION public.lm_trg_notify_recheck();
DROP TRIGGER IF EXISTS trg_notify_recheck_report ON public.org_report_settings;
CREATE TRIGGER trg_notify_recheck_report
  AFTER UPDATE OF allowed_user_ids ON public.org_report_settings
  FOR EACH STATEMENT EXECUTE FUNCTION public.lm_trg_notify_recheck();

-- 내 연결 목록 (chat_id는 내려주지 않음)
CREATE OR REPLACE FUNCTION public.my_notify_links()
RETURNS TABLE (id UUID, purpose TEXT, org_id UUID, chat_type TEXT, chat_title TEXT, telegram_username TEXT, linked_at TIMESTAMPTZ)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT r.id, r.purpose, r.org_id, r.chat_type, r.chat_title, r.telegram_username, r.linked_at
  FROM public.notify_recipients r
  WHERE r.revoked_at IS NULL AND r.user_id = auth.uid()
  ORDER BY r.linked_at DESC
$$;
REVOKE ALL ON FUNCTION public.my_notify_links() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.my_notify_links() TO authenticated;

CREATE OR REPLACE FUNCTION public.revoke_my_notify_link(p_id UUID)
RETURNS BOOLEAN LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  UPDATE public.notify_recipients SET revoked_at = now(), revoked_reason = 'user'
   WHERE id = p_id AND user_id = auth.uid() AND revoked_at IS NULL;
  RETURN FOUND;
END;
$$;
REVOKE ALL ON FUNCTION public.revoke_my_notify_link(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.revoke_my_notify_link(UUID) TO authenticated;

-- 일일 보고 설정 읽기·저장 (대표·Tier3)
CREATE OR REPLACE FUNCTION public.get_org_report_settings()
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_org UUID := public.current_org_id();
  v JSONB;
BEGIN
  IF v_org IS NULL OR NOT public.lm_is_owner_or_tier3() THEN
    RAISE EXCEPTION '대표·총괄만 볼 수 있습니다' USING ERRCODE = '42501';
  END IF;
  SELECT to_jsonb(s) - 'org_id' INTO v FROM public.org_report_settings s WHERE s.org_id = v_org;
  RETURN jsonb_build_object(
    'settings', COALESCE(v, jsonb_build_object('enabled', true, 'send_hour', 8, 'send_minute', 30,
      'report_day', 'yesterday', 'weekly', true, 'items', '{}'::jsonb, 'allowed_user_ids', '[]'::jsonb, 'email_fallback', true)),
    'recipients', COALESCE((SELECT jsonb_agg(jsonb_build_object(
        'user_id', m.user_id,
        'name', COALESCE(NULLIF(m.display_name, ''), split_part(u.email::TEXT, '@', 1)),
        'role', m.role,
        'allowed', m.role = 'owner' OR m.user_id = ANY (COALESCE(s2.allowed_user_ids, '{}')),
        'linked', EXISTS (SELECT 1 FROM public.notify_recipients r WHERE r.revoked_at IS NULL AND r.purpose = 'daily_report'
                          AND r.org_id = v_org AND r.user_id = m.user_id AND r.chat_type = 'private'))
        ORDER BY CASE m.role WHEN 'owner' THEN 0 ELSE 1 END)
      FROM public.org_members m
      JOIN auth.users u ON u.id = m.user_id
      LEFT JOIN public.org_report_settings s2 ON s2.org_id = v_org
      WHERE m.org_id = v_org AND m.status = 'active' AND m.role IN ('owner', 'admin')), '[]'::jsonb),
    'groups', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', r.id, 'title', r.chat_title, 'linked_at', r.linked_at))
      FROM public.notify_recipients r WHERE r.revoked_at IS NULL AND r.purpose = 'daily_report'
        AND r.org_id = v_org AND r.chat_type <> 'private'), '[]'::jsonb)
  );
END;
$$;
REVOKE ALL ON FUNCTION public.get_org_report_settings() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_org_report_settings() TO authenticated;

CREATE OR REPLACE FUNCTION public.save_org_report_settings(p JSONB)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_org UUID := public.current_org_id();
  v_allowed UUID[];
BEGIN
  IF v_org IS NULL OR NOT public.lm_is_owner_or_tier3() THEN
    RAISE EXCEPTION '대표·총괄만 바꿀 수 있습니다' USING ERRCODE = '42501';
  END IF;
  -- 받는 사람 권한은 대표만 바꿀 수 있다 (같은 회사 활성 관리자만 남김)
  IF p ? 'allowed_user_ids' THEN
    IF NOT EXISTS (SELECT 1 FROM public.org_members WHERE org_id = v_org AND user_id = auth.uid() AND role = 'owner' AND status = 'active')
       AND NOT public.is_platform_admin() THEN
      RAISE EXCEPTION '받는 사람은 대표만 정할 수 있습니다' USING ERRCODE = '42501';
    END IF;
    SELECT COALESCE(array_agg(m.user_id), '{}') INTO v_allowed
    FROM public.org_members m
    WHERE m.org_id = v_org AND m.role = 'admin' AND m.status = 'active'
      AND m.user_id::text IN (SELECT jsonb_array_elements_text(COALESCE(p->'allowed_user_ids', '[]'::jsonb)));
  END IF;
  INSERT INTO public.org_report_settings AS s (org_id, enabled, send_hour, send_minute, report_day, weekly, items, allowed_user_ids, email_fallback, updated_at, updated_by)
  VALUES (v_org,
    COALESCE((p->>'enabled')::BOOLEAN, true),
    COALESCE((p->>'send_hour')::INT, 8),
    COALESCE((p->>'send_minute')::INT, 30),
    COALESCE(p->>'report_day', 'yesterday'),
    COALESCE((p->>'weekly')::BOOLEAN, true),
    COALESCE(CASE WHEN jsonb_typeof(p->'items') = 'object' THEN p->'items' END, '{}'::jsonb),
    COALESCE(v_allowed, '{}'),
    COALESCE((p->>'email_fallback')::BOOLEAN, true),
    now(), auth.uid())
  ON CONFLICT (org_id) DO UPDATE SET
    enabled = COALESCE((p->>'enabled')::BOOLEAN, s.enabled),
    send_hour = COALESCE((p->>'send_hour')::INT, s.send_hour),
    send_minute = COALESCE((p->>'send_minute')::INT, s.send_minute),
    report_day = COALESCE(p->>'report_day', s.report_day),
    weekly = COALESCE((p->>'weekly')::BOOLEAN, s.weekly),
    items = COALESCE(CASE WHEN jsonb_typeof(p->'items') = 'object' THEN p->'items' END, s.items),
    allowed_user_ids = COALESCE(v_allowed, s.allowed_user_ids),
    email_fallback = COALESCE((p->>'email_fallback')::BOOLEAN, s.email_fallback),
    updated_at = now(), updated_by = auth.uid();
END;
$$;
REVOKE ALL ON FUNCTION public.save_org_report_settings(JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_org_report_settings(JSONB) TO authenticated;

-- 회사 그룹방 연결 끊기 (대표·Tier3)
CREATE OR REPLACE FUNCTION public.revoke_org_report_group(p_id UUID)
RETURNS BOOLEAN LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT public.lm_is_owner_or_tier3() THEN RAISE EXCEPTION '대표·총괄만 할 수 있습니다' USING ERRCODE = '42501'; END IF;
  UPDATE public.notify_recipients SET revoked_at = now(), revoked_reason = 'admin'
   WHERE id = p_id AND org_id = public.current_org_id() AND purpose = 'daily_report' AND revoked_at IS NULL;
  RETURN FOUND;
END;
$$;
REVOKE ALL ON FUNCTION public.revoke_org_report_group(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.revoke_org_report_group(UUID) TO authenticated;

-- ---------------------------------------------------------------
-- 7. cron: 10분 점검 · 매일 정리
-- ---------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM vault.secrets WHERE name = 'ops_cron_secret') THEN
    PERFORM vault.create_secret(encode(extensions.gen_random_bytes(24), 'hex'), 'ops_cron_secret', 'LeadMaster ops-health / daily-report cron header');
  END IF;
END
$$;

CREATE OR REPLACE FUNCTION public.lm_ops_retention()
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  DELETE FROM public.client_error_logs WHERE last_seen < now() - interval '30 days';
  DELETE FROM public.notify_link_codes WHERE expires_at < now() - interval '1 day';
  DELETE FROM public.ops_alert_state WHERE NOT active AND resolved_at < now() - interval '30 days';
  DELETE FROM public.notify_recipients WHERE revoked_at < now() - interval '90 days';
  PERFORM public.lm_notify_cleanup();
END;
$$;
REVOKE ALL ON FUNCTION public.lm_ops_retention() FROM PUBLIC, anon, authenticated;

DO $$
BEGIN
  PERFORM cron.unschedule(jobid) FROM cron.job WHERE jobname IN ('lm-ops-health', 'lm-ops-retention');
  PERFORM cron.schedule('lm-ops-health', '*/10 * * * *', $cmd$
    SELECT net.http_post(
      url := 'https://cenksfblktflfurxjmtv.supabase.co/functions/v1/ops-health',
      headers := jsonb_build_object('Content-Type', 'application/json',
        'x-ops-secret', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'ops_cron_secret')),
      body := '{"action":"cron"}'::jsonb,
      timeout_milliseconds := 30000)
  $cmd$);
  PERFORM cron.schedule('lm-ops-retention', '40 18 * * *', 'SELECT public.lm_ops_retention()');  -- 매일 03:40 KST
END
$$;

COMMIT;
