-- ==============================================================================
-- Migration: 054_prelaunch_security_and_scale_fixes.sql
-- 작성: 2026-12-03 [AGY]
-- 목적: 3개 회사 · 70명 동시 정식 오픈 대비 P0 보안·RLS·동시성·1000건 절삭·트레이닝 서버 저장 일괄 패치
--   1) call_recordings 만료/다운로드/파기 RPC 타사 IDOR 차단 (org_id + admin 검증)
--   2) org_invites 좌석 상한(maxSeats) DB 트리거 강제 & settings.feature_permissions 변조 차단
--   3) 일반 상담원의 settings 재무/시크릿 키 직접 조회 차단
--   4) training_sessions & training_exam_results 테이블 + RLS 신설 (상담원 모의통화/시험 관리자 열람)
--   5) ai_usage_begin 트레이닝 쿼터(training_daily_cap) 분리로 실전 CRM AI 차단 방지
--   6) get_agent_performance_kpi 상태명('계약 완료'/'계약완료'/'수임') 통일
--   7) 1,000건 절삭 방지용 get_monthly_attendance_summary & 오토콜 원자적 큐 락 RPC 신설
--   8) 대용량(15,000건+) 조회용 복합 인덱스 보강
-- ==============================================================================

BEGIN;

-- ------------------------------------------------------------------------------
-- 1. Call Recording RPC IDOR 방지 (044 / 050 보안 보강)
-- ------------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.get_expiring_recordings(UUID, INT);
CREATE OR REPLACE FUNCTION public.get_expiring_recordings(
  p_org_id UUID,
  p_days_threshold INT DEFAULT 30
)
RETURNS TABLE (
  id UUID,
  case_id TEXT,
  phone TEXT,
  call_started_at TIMESTAMPTZ,
  duration_sec INT,
  size_bytes BIGINT,
  storage_path TEXT,
  file_name TEXT,
  expires_at TIMESTAMPTZ,
  days_left INT,
  summary TEXT,
  download_count INT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT (
    public.is_platform_admin()
    OR (p_org_id = public.current_org_id() AND public.is_org_admin())
  ) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT
    r.id,
    r.case_id,
    r.phone,
    r.call_started_at,
    r.duration_sec,
    r.size_bytes,
    r.storage_path,
    r.file_name,
    r.expires_at,
    EXTRACT(DAY FROM (r.expires_at - now()))::INT AS days_left,
    r.summary,
    COALESCE(r.download_count, 0)
  FROM public.call_recordings r
  WHERE r.org_id = p_org_id
    AND r.audio_deleted_at IS NULL
    AND r.expires_at IS NOT NULL
    AND r.expires_at <= (now() + (p_days_threshold || ' days')::INTERVAL)
  ORDER BY r.expires_at ASC;
END;
$$;
REVOKE ALL ON FUNCTION public.get_expiring_recordings(UUID, INT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_expiring_recordings(UUID, INT) TO authenticated;

DROP FUNCTION IF EXISTS public.record_recording_download(UUID);
CREATE OR REPLACE FUNCTION public.record_recording_download(
  p_recording_id UUID
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_org UUID := public.current_org_id();
BEGIN
  IF v_org IS NULL AND NOT public.is_platform_admin() THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;

  UPDATE public.call_recordings r
  SET
    download_count = COALESCE(r.download_count, 0) + 1,
    last_downloaded_at = now(),
    last_downloaded_by = auth.uid()
  WHERE r.id = p_recording_id
    AND (
      public.is_platform_admin()
      OR (
        r.org_id = v_org
        AND (public.is_org_admin() OR public.can_access_case(r.case_id))
      )
    );
END;
$$;
REVOKE ALL ON FUNCTION public.record_recording_download(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_recording_download(UUID) TO authenticated;

DROP FUNCTION IF EXISTS public.mark_expired_recordings_purged(UUID[]);
CREATE OR REPLACE FUNCTION public.mark_expired_recordings_purged(
  p_recording_ids UUID[]
)
RETURNS INT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_count INT;
  v_org UUID := public.current_org_id();
BEGIN
  IF NOT (public.is_platform_admin() OR (v_org IS NOT NULL AND public.is_org_admin())) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;

  UPDATE public.call_recordings
  SET audio_deleted_at = now()
  WHERE id = ANY(p_recording_ids)
    AND audio_deleted_at IS NULL
    AND (public.is_platform_admin() OR org_id = v_org);
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;
REVOKE ALL ON FUNCTION public.mark_expired_recordings_purged(UUID[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.mark_expired_recordings_purged(UUID[]) TO authenticated;

-- ------------------------------------------------------------------------------
-- 2. 좌석 상한 DB 강제 (org_invites INSERT 시점 검증) & 플랫폼 권한 보호
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.lm_enforce_invite_seat_limit()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_avail JSONB;
  v_is_reached BOOLEAN;
BEGIN
  -- 이미 수락됐거나 플랫폼 관리자가 생성하는 경우 패스 가능 여부 체크
  IF NEW.org_id IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT feature_permissions INTO v_avail FROM public.organizations WHERE id = NEW.org_id;
  IF v_avail IS NULL OR (v_avail->>'maxSeats') IS NULL THEN
    SELECT value INTO v_avail FROM public.settings WHERE org_id = NEW.org_id AND key = 'feature_permissions' LIMIT 1;
  END IF;

  IF v_avail IS NOT NULL AND (v_avail->>'maxSeats') IS NOT NULL AND (v_avail->>'maxSeats')::INT > 0 THEN
    IF (
      (SELECT count(*) FROM public.org_members WHERE org_id = NEW.org_id AND status = 'active') +
      (SELECT count(*) FROM public.org_invites WHERE org_id = NEW.org_id AND accepted_at IS NULL AND (expires_at IS NULL OR expires_at > now()))
    ) >= (v_avail->>'maxSeats')::INT THEN
      RAISE EXCEPTION '조직 라이선스 좌석 한도를 초과하여 초대할 수 없습니다' USING ERRCODE = 'P0001';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_enforce_invite_seat_limit ON public.org_invites;
CREATE TRIGGER trg_enforce_invite_seat_limit
  BEFORE INSERT ON public.org_invites
  FOR EACH ROW
  EXECUTE FUNCTION public.lm_enforce_invite_seat_limit();

-- 플랫폼 관리자 전용 feature_permissions 업데이트 RPC (고객사 자체 상향 차단)
CREATE OR REPLACE FUNCTION public.set_org_feature_permissions(
  p_org_id UUID,
  p_permissions JSONB
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT public.is_platform_admin() THEN
    RAISE EXCEPTION '플랫폼 관리자만 권한을 변경할 수 있습니다' USING ERRCODE = '42501';
  END IF;

  UPDATE public.organizations
  SET feature_permissions = COALESCE(p_permissions, '{}'::jsonb)
  WHERE id = p_org_id;

  INSERT INTO public.settings (org_id, key, value)
  VALUES (p_org_id, 'feature_permissions', COALESCE(p_permissions, '{}'::jsonb))
  ON CONFLICT (org_id, key) DO UPDATE SET value = EXCLUDED.value, updated_at = now();
END;
$$;
REVOKE ALL ON FUNCTION public.set_org_feature_permissions(UUID, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_org_feature_permissions(UUID, JSONB) TO authenticated;

CREATE OR REPLACE FUNCTION public.lm_guard_settings_platform_keys()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.key = 'feature_permissions' AND auth.uid() IS NOT NULL AND NOT public.is_platform_admin() THEN
    RAISE EXCEPTION '플랫폼 라이선스 설정은 플랫폼 관리자만 변경할 수 있습니다' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_settings_platform_keys ON public.settings;
CREATE TRIGGER trg_guard_settings_platform_keys
  BEFORE INSERT OR UPDATE ON public.settings
  FOR EACH ROW
  EXECUTE FUNCTION public.lm_guard_settings_platform_keys();

-- ------------------------------------------------------------------------------
-- 3. 일반 상담원의 settings 재무/비밀 키 직접 조회 차단
-- ------------------------------------------------------------------------------
DROP POLICY IF EXISTS lm_settings_member_read ON public.settings;
CREATE POLICY lm_settings_member_read ON public.settings
  FOR SELECT TO authenticated
  USING (
    org_id = (SELECT public.current_org_id())
    AND (
      (SELECT public.is_org_admin())
      OR (SELECT public.is_platform_admin())
      OR key NOT IN (
        'expenses',
        'fixedCosts',
        'budgets',
        'withholdingRecords',
        'bankTransactions',
        'partnerCollections',
        'settlementBatches',
        'tossAdsRecords',
        'adMetrics',
        'brevo_api_key',
        'orgTaxInfo',
        'seatExpansionRequests',
        'feature_permissions'
      )
    )
  );

-- ------------------------------------------------------------------------------
-- 4. 트레이닝 모의통화 & 300제 시험 결과 서버 저장 테이블 신설
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.training_sessions (
  id TEXT PRIMARY KEY,
  org_id UUID NOT NULL DEFAULT public.current_org_id() REFERENCES public.organizations(id) ON DELETE CASCADE,
  user_id UUID NOT NULL DEFAULT auth.uid(),
  agent_name TEXT NOT NULL DEFAULT '',
  team_name TEXT,
  persona_id TEXT NOT NULL DEFAULT '',
  persona_name TEXT NOT NULL DEFAULT '',
  persona_type TEXT NOT NULL DEFAULT '',
  mode TEXT NOT NULL DEFAULT 'cold_call',
  duration_sec INT NOT NULL DEFAULT 0,
  total_score INT NOT NULL DEFAULT 0,
  passed BOOLEAN NOT NULL DEFAULT false,
  record_json JSONB NOT NULL,
  admin_feedback JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_training_sessions_org_created
  ON public.training_sessions (org_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_training_sessions_org_user
  ON public.training_sessions (org_id, user_id, created_at DESC);

ALTER TABLE public.training_sessions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS training_sessions_select ON public.training_sessions;
CREATE POLICY training_sessions_select ON public.training_sessions
  FOR SELECT TO authenticated
  USING (
    public.is_platform_admin()
    OR (
      org_id = (SELECT public.current_org_id())
      AND ((SELECT public.is_org_admin()) OR user_id = auth.uid())
    )
  );

DROP POLICY IF EXISTS training_sessions_insert ON public.training_sessions;
CREATE POLICY training_sessions_insert ON public.training_sessions
  FOR INSERT TO authenticated
  WITH CHECK (
    org_id = (SELECT public.current_org_id())
    AND user_id = auth.uid()
  );

DROP POLICY IF EXISTS training_sessions_update_admin ON public.training_sessions;
CREATE POLICY training_sessions_update_admin ON public.training_sessions
  FOR UPDATE TO authenticated
  USING (
    org_id = (SELECT public.current_org_id())
    AND ((SELECT public.is_org_admin()) OR user_id = auth.uid())
  )
  WITH CHECK (
    org_id = (SELECT public.current_org_id())
  );

REVOKE ALL ON public.training_sessions FROM anon;
GRANT SELECT, INSERT, UPDATE ON public.training_sessions TO authenticated;

CREATE TABLE IF NOT EXISTS public.training_exam_results (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL DEFAULT public.current_org_id() REFERENCES public.organizations(id) ON DELETE CASCADE,
  user_id UUID NOT NULL DEFAULT auth.uid(),
  user_email TEXT,
  agent_name TEXT,
  level TEXT NOT NULL,
  round INT NOT NULL,
  score INT NOT NULL DEFAULT 0,
  total_questions INT NOT NULL DEFAULT 25,
  passed BOOLEAN NOT NULL DEFAULT false,
  result_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_training_exam_user_round UNIQUE (org_id, user_id, level, round)
);

ALTER TABLE public.training_exam_results ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS training_exam_select ON public.training_exam_results;
CREATE POLICY training_exam_select ON public.training_exam_results
  FOR SELECT TO authenticated
  USING (
    public.is_platform_admin()
    OR (
      org_id = (SELECT public.current_org_id())
      AND ((SELECT public.is_org_admin()) OR user_id = auth.uid())
    )
  );

DROP POLICY IF EXISTS training_exam_upsert ON public.training_exam_results;
CREATE POLICY training_exam_upsert ON public.training_exam_results
  FOR INSERT TO authenticated
  WITH CHECK (org_id = (SELECT public.current_org_id()) AND user_id = auth.uid());

DROP POLICY IF EXISTS training_exam_update ON public.training_exam_results;
CREATE POLICY training_exam_update ON public.training_exam_results
  FOR UPDATE TO authenticated
  USING (org_id = (SELECT public.current_org_id()) AND user_id = auth.uid())
  WITH CHECK (org_id = (SELECT public.current_org_id()) AND user_id = auth.uid());

REVOKE ALL ON public.training_exam_results FROM anon;
GRANT SELECT, INSERT, UPDATE ON public.training_exam_results TO authenticated;

-- ------------------------------------------------------------------------------
-- 5. AI 일일 쿼터 분리 (트레이닝 전용 training_daily_cap 추가)
-- ------------------------------------------------------------------------------
ALTER TABLE public.org_ai_settings
  ADD COLUMN IF NOT EXISTS training_daily_cap INT NOT NULL DEFAULT 1500;

CREATE OR REPLACE FUNCTION public.ai_usage_begin(p_org_id UUID, p_user_id UUID, p_task TEXT, p_bytes_in BIGINT DEFAULT 0)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_day TIMESTAMPTZ := date_trunc('day', now() AT TIME ZONE 'Asia/Seoul') AT TIME ZONE 'Asia/Seoul';
  v_cap INT;
  v_training_cap INT;
  v_used INT;
  v_id UUID;
  v_is_training BOOLEAN := (p_task IN ('training_chat', 'training_eval'));
BEGIN
  IF p_org_id IS NULL OR COALESCE(btrim(p_task), '') = '' THEN
    RAISE EXCEPTION '회사와 작업이 필요합니다' USING ERRCODE = '22023';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('lm_ai_usage:' || p_org_id::text, 0));

  SELECT s.daily_cap, s.training_daily_cap
  INTO v_cap, v_training_cap
  FROM public.org_ai_settings s
  WHERE s.org_id = p_org_id;

  IF v_is_training THEN
    v_cap := COALESCE(v_training_cap, 1500);
    SELECT count(*)::int INTO v_used
    FROM public.ai_usage_logs l
    WHERE l.org_id = p_org_id
      AND l.created_at >= v_day
      AND l.task IN ('training_chat', 'training_eval');
  ELSE
    v_cap := COALESCE(v_cap, 300);
    SELECT count(*)::int INTO v_used
    FROM public.ai_usage_logs l
    WHERE l.org_id = p_org_id
      AND l.created_at >= v_day
      AND l.task NOT IN ('training_chat', 'training_eval');
  END IF;

  IF v_used >= v_cap THEN
    RETURN jsonb_build_object('allowed', false, 'cap', v_cap, 'used', v_used);
  END IF;

  INSERT INTO public.ai_usage_logs (org_id, user_id, task, bytes_in, ok)
  VALUES (p_org_id, p_user_id, p_task, GREATEST(0, COALESCE(p_bytes_in, 0)), NULL)
  RETURNING id INTO v_id;

  RETURN jsonb_build_object('allowed', true, 'cap', v_cap, 'used', v_used + 1, 'id', v_id);
END;
$$;

-- ------------------------------------------------------------------------------
-- 6. get_agent_performance_kpi 상태명 통일 ('계약 완료' / '계약완료' / '수임')
-- ------------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.get_agent_performance_kpi(TIMESTAMPTZ, TIMESTAMPTZ);
CREATE OR REPLACE FUNCTION public.get_agent_performance_kpi(
  p_start TIMESTAMPTZ DEFAULT NULL,
  p_end TIMESTAMPTZ DEFAULT NULL
)
RETURNS TABLE (
  user_id UUID,
  display_name TEXT,
  email TEXT,
  role TEXT,
  status TEXT,
  assigned_leads_count BIGINT,
  total_calls BIGINT,
  connected_calls BIGINT,
  total_duration_sec BIGINT,
  callback_or_missed_count BIGINT,
  transferred_count BIGINT,
  contracted_count BIGINT,
  total_contract_fee BIGINT
)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_org UUID := public.current_org_id();
  v_me UUID := auth.uid();
  v_admin BOOLEAN := public.is_org_admin();
  v_start TIMESTAMPTZ := COALESCE(p_start, date_trunc('month', now() AT TIME ZONE 'Asia/Seoul') AT TIME ZONE 'Asia/Seoul');
  v_end TIMESTAMPTZ := COALESCE(p_end, now());
BEGIN
  IF v_org IS NULL OR v_me IS NULL THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT
    m.user_id,
    COALESCE(NULLIF(m.display_name, ''), u.email::TEXT, '이름 없음')::TEXT,
    COALESCE(u.email::TEXT, '')::TEXT,
    m.role::TEXT,
    m.status::TEXT,
    (SELECT COUNT(c.case_id) FROM public.cases c
     WHERE c.org_id = v_org AND c.assigned_user_id = m.user_id AND c.deleted_at IS NULL),
    (SELECT COUNT(l.id) FROM public.communication_logs l
     WHERE l.org_id = v_org AND l.user_id = m.user_id AND l.type = 'CALL_OUT'
       AND l.timestamp >= v_start AND l.timestamp <= v_end),
    (SELECT COUNT(l.id) FROM public.communication_logs l
     WHERE l.org_id = v_org AND l.user_id = m.user_id AND l.type = 'CALL_OUT' AND l.duration > 0
       AND l.timestamp >= v_start AND l.timestamp <= v_end),
    (SELECT COALESCE(SUM(l.duration), 0)::BIGINT FROM public.communication_logs l
     WHERE l.org_id = v_org AND l.user_id = m.user_id AND l.type = 'CALL_OUT'
       AND l.timestamp >= v_start AND l.timestamp <= v_end),
    (SELECT COUNT(c.case_id) FROM public.cases c
     WHERE c.org_id = v_org AND c.assigned_user_id = m.user_id AND c.deleted_at IS NULL
       AND (c.status = '재통화' OR c.status = '부재')
       AND c.updated_at >= v_start AND c.updated_at <= v_end),
    (SELECT COUNT(c.case_id) FROM public.cases c
     WHERE c.org_id = v_org AND c.assigned_user_id = m.user_id AND c.deleted_at IS NULL
       AND c.partner_id IS NOT NULL AND c.partner_id <> ''
       AND c.updated_at >= v_start AND c.updated_at <= v_end),
    (SELECT COUNT(c.case_id) FROM public.cases c
     WHERE c.org_id = v_org AND c.assigned_user_id = m.user_id AND c.deleted_at IS NULL
       AND c.status IN ('계약 완료', '계약완료', '수임')
       AND COALESCE(public.lm_try_kst_timestamptz(c.contract_at), c.updated_at) >= v_start
       AND COALESCE(public.lm_try_kst_timestamptz(c.contract_at), c.updated_at) <= v_end),
    (SELECT COALESCE(SUM(c.contract_fee), 0)::BIGINT FROM public.cases c
     WHERE c.org_id = v_org AND c.assigned_user_id = m.user_id AND c.deleted_at IS NULL
       AND c.status IN ('계약 완료', '계약완료', '수임')
       AND COALESCE(public.lm_try_kst_timestamptz(c.contract_at), c.updated_at) >= v_start
       AND COALESCE(public.lm_try_kst_timestamptz(c.contract_at), c.updated_at) <= v_end)
  FROM public.org_members m
  JOIN auth.users u ON u.id = m.user_id
  WHERE m.org_id = v_org
    AND (v_admin OR m.user_id = v_me)
  ORDER BY 12 DESC, 13 DESC, 8 DESC;
END;
$$;
REVOKE ALL ON FUNCTION public.get_agent_performance_kpi(TIMESTAMPTZ, TIMESTAMPTZ) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_agent_performance_kpi(TIMESTAMPTZ, TIMESTAMPTZ) TO authenticated;

-- ------------------------------------------------------------------------------
-- 7. 1,000건 절삭 방지용 월간 근태 서버 집계 RPC & 오토콜 원자적 큐 RPC
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_monthly_attendance_summary(
  p_start DATE,
  p_end DATE
)
RETURNS TABLE (
  user_id UUID,
  attended_days BIGINT
)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_org UUID := public.current_org_id();
  v_me UUID := auth.uid();
  v_admin BOOLEAN := public.is_org_admin();
BEGIN
  IF v_org IS NULL OR v_me IS NULL THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT
    a.user_id,
    COUNT(DISTINCT a.work_date)::BIGINT AS attended_days
  FROM public.agent_attendance_logs a
  WHERE a.org_id = v_org
    AND a.work_date >= p_start
    AND a.work_date <= p_end
    AND a.status IN ('working', 'paused', 'clocked_out')
    AND (v_admin OR a.user_id = v_me)
  GROUP BY a.user_id;
END;
$$;
REVOKE ALL ON FUNCTION public.get_monthly_attendance_summary(DATE, DATE) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_monthly_attendance_summary(DATE, DATE) TO authenticated;

CREATE OR REPLACE FUNCTION public.claim_next_autodial_item(
  p_campaign_id UUID,
  p_agent_ref TEXT
)
RETURNS SETOF public.auto_dial_queue
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_org UUID := public.current_org_id();
  v_item_id UUID;
BEGIN
  IF v_org IS NULL OR auth.uid() IS NULL THEN
    RETURN;
  END IF;

  SELECT q.id INTO v_item_id
  FROM public.auto_dial_queue q
  WHERE q.org_id = v_org
    AND q.campaign_id = p_campaign_id
    AND (q.assigned_agent_id = p_agent_ref OR public.lm_is_current_user_ref(q.assigned_agent_id))
    AND q.status = 'pending'
    AND (q.next_retry_at IS NULL OR q.next_retry_at <= now())
  ORDER BY q.priority_score DESC, q.sort_order ASC, q.created_at ASC
  LIMIT 1
  FOR UPDATE SKIP LOCKED;

  IF v_item_id IS NULL THEN
    RETURN;
  END IF;

  RETURN QUERY
  UPDATE public.auto_dial_queue
  SET status = 'locked',
      attempt_count = COALESCE(attempt_count, 0) + 1,
      last_attempt_at = now(),
      updated_at = now()
  WHERE id = v_item_id
  RETURNING *;
END;
$$;
REVOKE ALL ON FUNCTION public.claim_next_autodial_item(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.claim_next_autodial_item(UUID, TEXT) TO authenticated;

CREATE OR REPLACE FUNCTION public.complete_autodial_call_atomic(
  p_campaign_id UUID,
  p_allocation_id UUID,
  p_is_connected BOOLEAN,
  p_is_no_answer BOOLEAN,
  p_is_busy BOOLEAN,
  p_is_rejected BOOLEAN
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_org UUID := public.current_org_id();
BEGIN
  IF v_org IS NULL OR auth.uid() IS NULL THEN
    RETURN;
  END IF;

  UPDATE public.auto_dial_agent_allocations
  SET completed_count = COALESCE(completed_count, 0) + 1,
      connected_count = COALESCE(connected_count, 0) + CASE WHEN p_is_connected THEN 1 ELSE 0 END,
      no_answer_count = COALESCE(no_answer_count, 0) + CASE WHEN p_is_no_answer THEN 1 ELSE 0 END,
      busy_count = COALESCE(busy_count, 0) + CASE WHEN p_is_busy THEN 1 ELSE 0 END,
      rejected_count = COALESCE(rejected_count, 0) + CASE WHEN p_is_rejected THEN 1 ELSE 0 END,
      current_status = 'wrapup',
      updated_at = now()
  WHERE id = p_allocation_id
    AND org_id = v_org;

  UPDATE public.auto_dial_campaigns
  SET completed_leads = COALESCE(completed_leads, 0) + 1,
      connected_leads = COALESCE(connected_leads, 0) + CASE WHEN p_is_connected THEN 1 ELSE 0 END,
      no_answer_leads = COALESCE(no_answer_leads, 0) + CASE WHEN p_is_no_answer THEN 1 ELSE 0 END,
      updated_at = now()
  WHERE id = p_campaign_id
    AND org_id = v_org;
END;
$$;
REVOKE ALL ON FUNCTION public.complete_autodial_call_atomic(UUID, UUID, BOOLEAN, BOOLEAN, BOOLEAN, BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.complete_autodial_call_atomic(UUID, UUID, BOOLEAN, BOOLEAN, BOOLEAN, BOOLEAN) TO authenticated;

-- ------------------------------------------------------------------------------
-- 8. 70명 · 15,000건+ 환경 성능 인덱스 보강
-- ------------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS idx_cases_org_assigned_deleted
  ON public.cases (org_id, assigned_user_id)
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_call_recordings_org_started
  ON public.call_recordings (org_id, call_started_at DESC);

CREATE INDEX IF NOT EXISTS idx_attendance_org_date
  ON public.agent_attendance_logs (org_id, work_date);

COMMIT;
