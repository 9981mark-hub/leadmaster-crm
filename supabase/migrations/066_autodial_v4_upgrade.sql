-- ==============================================================================
-- Migration: 066_autodial_v4_upgrade
-- 작성: 2026-12-08 [AGY]
-- 목적: 오토콜 v4.0 종합 업그레이드
--   1) get_autodial_active_locked_cases: 미종료 캠페인 큐에 이미 배정된 리드/번호 조회
--   2) get_autodial_recent_call_history: 실데이터(communication_logs + auto_dial_queue) 기반
--      최근 발신 이력 및 당일 발신 상담원 조회 (스팸 쿨타임 + 당일 교차발신 차단)
--   3) rollover_autodial_campaign: 미완료 캠페인 마감 + 잔여 pending 리드 이월 목록 반환
--   4) requeue_autodial_busy_to_end: 통화중(busy) 건을 현재 캠페인 큐 맨 뒤로 자동 이동
--   5) get_autodial_analytics: 기간별 직원 오토콜 누적 성과/완료율/시간대별 골든타임 집계
-- ==============================================================================

BEGIN;

-- 1. 진행 중/대기/일시정지 캠페인에 이미 잠겨 있는 리드(case_id, 정규화 phone) 조회
CREATE OR REPLACE FUNCTION public.get_autodial_active_locked_cases(
  p_org_id UUID DEFAULT public.current_org_id()
)
RETURNS TABLE(
  case_id TEXT,
  phone_digits TEXT,
  campaign_id UUID,
  campaign_name TEXT,
  assigned_agent_id TEXT
)
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT q.case_id,
         regexp_replace(COALESCE(q.phone, ''), '[^0-9]', '', 'g') AS phone_digits,
         q.campaign_id,
         c.name AS campaign_name,
         q.assigned_agent_id::TEXT
  FROM public.auto_dial_queue q
  JOIN public.auto_dial_campaigns c ON c.id = q.campaign_id
  WHERE q.org_id = COALESCE(p_org_id, public.current_org_id())
    AND c.status IN ('ready', 'running', 'paused')
    AND q.status IN ('pending', 'locked', 'dialing', 'ringing', 'talking', 'wrapup');
$$;

REVOKE ALL ON FUNCTION public.get_autodial_active_locked_cases(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_autodial_active_locked_cases(UUID) TO authenticated;

-- 2. 실데이터 기반 최근 발신 이력 조회 (KST 오늘 자정 기준 당일 발신자 + 최근 N시간)
CREATE OR REPLACE FUNCTION public.get_autodial_recent_call_history(
  p_org_id UUID DEFAULT public.current_org_id(),
  p_lookback_hours INT DEFAULT 48
)
RETURNS TABLE(
  case_id TEXT,
  phone_digits TEXT,
  last_called_at TIMESTAMPTZ,
  called_today_by_agent TEXT,
  today_call_count BIGINT
)
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = public
AS $$
  WITH org_ctx AS (
    SELECT COALESCE(p_org_id, public.current_org_id()) AS oid,
           date_trunc('day', now() AT TIME ZONE 'Asia/Seoul') AT TIME ZONE 'Asia/Seoul' AS kst_today_start,
           now() - make_interval(hours => GREATEST(1, COALESCE(p_lookback_hours, 48))) AS since_ts
  ),
  raw_events AS (
    -- 오토콜 큐 시도 이력
    SELECT q.case_id,
           regexp_replace(COALESCE(q.phone, ''), '[^0-9]', '', 'g') AS phone_digits,
           COALESCE(q.last_attempt_at, q.updated_at) AS called_at,
           LOWER(TRIM(COALESCE(q.assigned_agent_id, ''))) AS agent_email
    FROM public.auto_dial_queue q, org_ctx
    WHERE q.org_id = org_ctx.oid
      AND COALESCE(q.last_attempt_at, q.updated_at) >= LEAST(org_ctx.kst_today_start, org_ctx.since_ts)
      AND (q.attempt_count > 0 OR q.status IN ('completed', 'dialing', 'ringing', 'talking', 'wrapup'))

    UNION ALL

    -- 앱/웹 실제 통화 기록 (communication_logs)
    SELECT l.case_id,
           regexp_replace(COALESCE(l.phone_number, ''), '[^0-9]', '', 'g') AS phone_digits,
           l.created_at AS called_at,
           LOWER(TRIM(COALESCE(u.email::TEXT, ''))) AS agent_email
    FROM public.communication_logs l
    CROSS JOIN org_ctx
    LEFT JOIN auth.users u ON u.id = l.user_id
    WHERE l.org_id = org_ctx.oid
      AND l.type IN ('CALL_OUT', 'CALL_IN')
      AND l.created_at >= LEAST(org_ctx.kst_today_start, org_ctx.since_ts)
  ),
  ranked AS (
    SELECT e.case_id,
           e.phone_digits,
           MAX(e.called_at) AS last_called_at,
           (ARRAY_AGG(NULLIF(e.agent_email, '') ORDER BY e.called_at DESC)
             FILTER (WHERE e.called_at >= org_ctx.kst_today_start AND NULLIF(e.agent_email, '') IS NOT NULL))[1] AS called_today_by_agent,
           COUNT(*) FILTER (WHERE e.called_at >= org_ctx.kst_today_start) AS today_call_count
    FROM raw_events e, org_ctx
    WHERE COALESCE(e.case_id, '') <> '' OR COALESCE(e.phone_digits, '') <> ''
    GROUP BY e.case_id, e.phone_digits
  )
  SELECT case_id, phone_digits, last_called_at, called_today_by_agent, today_call_count
  FROM ranked;
$$;

REVOKE ALL ON FUNCTION public.get_autodial_recent_call_history(UUID, INT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_autodial_recent_call_history(UUID, INT) TO authenticated;

-- 3. 미완료 캠페인 이월 마감 RPC (잔여 pending 건 skipped 처리 후 case_id 목록 반환)
CREATE OR REPLACE FUNCTION public.rollover_autodial_campaign(
  p_campaign_id UUID
)
RETURNS TABLE(
  rolled_over_case_id TEXT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_org UUID := public.current_org_id();
BEGIN
  IF v_org IS NULL OR NOT public.is_org_admin() THEN
    RAISE EXCEPTION '관리자 권한이 필요합니다.' USING ERRCODE = '42501';
  END IF;

  -- 잔여 pending/locked 큐를 skipped(이월 마감) 처리하면서 case_id 반환
  RETURN QUERY
  WITH skipped AS (
    UPDATE public.auto_dial_queue
    SET status = 'skipped',
        result_memo = COALESCE(NULLIF(result_memo, ''), '신규 캠페인으로 이월 마감'),
        updated_at = now()
    WHERE campaign_id = p_campaign_id
      AND org_id = v_org
      AND status IN ('pending', 'locked')
    RETURNING case_id
  )
  SELECT DISTINCT s.case_id FROM skipped s;

  UPDATE public.auto_dial_agent_allocations
  SET is_active = false,
      current_status = 'offline',
      updated_at = now()
  WHERE campaign_id = p_campaign_id
    AND org_id = v_org;

  UPDATE public.auto_dial_campaigns
  SET status = 'completed',
      updated_at = now()
  WHERE id = p_campaign_id
    AND org_id = v_org;
END;
$$;

REVOKE ALL ON FUNCTION public.rollover_autodial_campaign(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rollover_autodial_campaign(UUID) TO authenticated;

-- 4. 통화중(busy) 큐 아이템을 현재 캠페인 맨 뒤로 자동 재배치
CREATE OR REPLACE FUNCTION public.requeue_autodial_busy_to_end(
  p_queue_item_id UUID,
  p_result_memo TEXT DEFAULT '',
  p_duration_seconds INT DEFAULT 0
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_org UUID := public.current_org_id();
  v_item RECORD;
  v_max_order INT;
  v_next_attempt INT;
  v_requeued BOOLEAN := false;
BEGIN
  IF v_org IS NULL THEN
    RAISE EXCEPTION '소속 회사 정보를 확인할 수 없습니다.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_item
  FROM public.auto_dial_queue
  WHERE id = p_queue_item_id AND org_id = v_org
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN false;
  END IF;

  v_next_attempt := COALESCE(v_item.attempt_count, 0) + 1;

  SELECT COALESCE(MAX(sort_order), 0) INTO v_max_order
  FROM public.auto_dial_queue
  WHERE campaign_id = v_item.campaign_id AND org_id = v_org;

  IF v_next_attempt < COALESCE(v_item.max_attempts, 3) THEN
    UPDATE public.auto_dial_queue
    SET status = 'pending',
        result = 'busy',
        result_memo = NULLIF(TRIM(COALESCE(p_result_memo, '')), ''),
        attempt_count = v_next_attempt,
        sort_order = v_max_order + 1,
        priority_score = 40,
        sim_slot = CASE WHEN COALESCE(sim_slot, 0) = 0 THEN 1 ELSE 0 END,
        last_attempt_at = now(),
        call_duration_seconds = COALESCE(call_duration_seconds, 0) + GREATEST(0, COALESCE(p_duration_seconds, 0)),
        updated_at = now()
    WHERE id = p_queue_item_id;
    v_requeued := true;
  ELSE
    UPDATE public.auto_dial_queue
    SET status = 'completed',
        result = 'busy',
        result_memo = NULLIF(TRIM(COALESCE(p_result_memo, '')), ''),
        attempt_count = v_next_attempt,
        last_attempt_at = now(),
        call_duration_seconds = COALESCE(call_duration_seconds, 0) + GREATEST(0, COALESCE(p_duration_seconds, 0)),
        updated_at = now()
    WHERE id = p_queue_item_id;
    v_requeued := false;
  END IF;

  -- 상담원 통화중 카운트 증가 (재투입 시에는 completed_count는 올리지 않음)
  UPDATE public.auto_dial_agent_allocations
  SET busy_count = COALESCE(busy_count, 0) + 1,
      completed_count = CASE WHEN v_requeued THEN completed_count ELSE COALESCE(completed_count, 0) + 1 END,
      updated_at = now()
  WHERE campaign_id = v_item.campaign_id
    AND LOWER(agent_id) = LOWER(v_item.assigned_agent_id)
    AND org_id = v_org;

  IF NOT v_requeued THEN
    UPDATE public.auto_dial_campaigns
    SET completed_leads = COALESCE(completed_leads, 0) + 1,
        updated_at = now()
    WHERE id = v_item.campaign_id AND org_id = v_org;
  END IF;

  RETURN v_requeued;
END;
$$;

REVOKE ALL ON FUNCTION public.requeue_autodial_busy_to_end(UUID, TEXT, INT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.requeue_autodial_busy_to_end(UUID, TEXT, INT) TO authenticated;

-- 5. 기간별 직원 오토콜 누적 성과/완료율/시간대별 골든타임 집계 RPC
CREATE OR REPLACE FUNCTION public.get_autodial_analytics(
  p_from TIMESTAMPTZ,
  p_to TIMESTAMPTZ
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_org UUID := public.current_org_id();
  v_agent_stats JSONB;
  v_hourly_stats JSONB;
  v_campaigns JSONB;
BEGIN
  IF v_org IS NULL OR NOT public.is_org_admin() THEN
    RAISE EXCEPTION '관리자 권한이 필요합니다.' USING ERRCODE = '42501';
  END IF;

  -- 상담원별 누적 통계
  SELECT COALESCE(jsonb_agg(row_to_json(t)), '[]'::jsonb) INTO v_agent_stats
  FROM (
    SELECT LOWER(TRIM(q.assigned_agent_id)) AS agent_id,
           COUNT(*) AS total_assigned,
           COUNT(*) FILTER (WHERE q.status = 'completed') AS completed_count,
           COUNT(*) FILTER (WHERE q.status = 'skipped') AS skipped_count,
           COUNT(*) FILTER (WHERE q.status IN ('pending', 'locked', 'dialing', 'ringing', 'talking', 'wrapup')) AS remaining_count,
           COUNT(*) FILTER (WHERE q.result = 'connected') AS connected_count,
           COUNT(*) FILTER (WHERE q.result = 'no_answer') AS no_answer_count,
           COUNT(*) FILTER (WHERE q.result = 'busy') AS busy_count,
           COUNT(*) FILTER (WHERE q.result = 'callback') AS callback_count,
           COUNT(*) FILTER (WHERE q.result = 'rejected') AS rejected_count,
           COUNT(*) FILTER (WHERE q.result = 'invalid') AS invalid_count,
           COALESCE(SUM(q.call_duration_seconds), 0) AS total_duration_seconds,
           ROUND(COALESCE(AVG(q.call_duration_seconds) FILTER (WHERE q.result = 'connected' AND q.call_duration_seconds > 0), 0))::INT AS avg_connected_seconds,
           COUNT(DISTINCT q.case_id) FILTER (
             WHERE q.result = 'connected'
               AND EXISTS (
                 SELECT 1 FROM public.cases cs
                 WHERE cs.org_id = v_org AND cs.case_id = q.case_id
                   AND (cs.status LIKE '%수임%' OR cs.status LIKE '%계약%' OR cs.status LIKE '%완료%')
               )
           ) AS converted_count
    FROM public.auto_dial_queue q
    WHERE q.org_id = v_org
      AND q.created_at >= p_from
      AND q.created_at <= p_to
    GROUP BY LOWER(TRIM(q.assigned_agent_id))
    ORDER BY COUNT(*) FILTER (WHERE q.result = 'connected') DESC, COUNT(*) DESC
  ) t;

  -- 시간대별(KST) 발신 & 연결률 골든타임 통계
  SELECT COALESCE(jsonb_agg(row_to_json(h) ORDER BY h.hour_kst), '[]'::jsonb) INTO v_hourly_stats
  FROM (
    SELECT EXTRACT(HOUR FROM (COALESCE(q.last_attempt_at, q.updated_at) AT TIME ZONE 'Asia/Seoul'))::INT AS hour_kst,
           COUNT(*) FILTER (WHERE q.status = 'completed' OR q.attempt_count > 0) AS total_calls,
           COUNT(*) FILTER (WHERE q.result = 'connected') AS connected_calls
    FROM public.auto_dial_queue q
    WHERE q.org_id = v_org
      AND COALESCE(q.last_attempt_at, q.updated_at) >= p_from
      AND COALESCE(q.last_attempt_at, q.updated_at) <= p_to
      AND (q.status = 'completed' OR q.attempt_count > 0)
    GROUP BY 1
  ) h;

  -- 기간 내 캠페인 목록 (진행중 + 종료 포함)
  SELECT COALESCE(jsonb_agg(row_to_json(c) ORDER BY c.created_at DESC), '[]'::jsonb) INTO v_campaigns
  FROM (
    SELECT cp.id,
           cp.name,
           cp.status,
           cp.total_leads,
           cp.completed_leads,
           cp.connected_leads,
           cp.no_answer_leads,
           cp.created_at,
           cp.updated_at
    FROM public.auto_dial_campaigns cp
    WHERE cp.org_id = v_org
      AND cp.created_at >= p_from
      AND cp.created_at <= p_to
    ORDER BY cp.created_at DESC
    LIMIT 100
  ) c;

  RETURN jsonb_build_object(
    'agentStats', v_agent_stats,
    'hourlyStats', v_hourly_stats,
    'campaigns', v_campaigns
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_autodial_analytics(TIMESTAMPTZ, TIMESTAMPTZ) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_autodial_analytics(TIMESTAMPTZ, TIMESTAMPTZ) TO authenticated;

COMMIT;
