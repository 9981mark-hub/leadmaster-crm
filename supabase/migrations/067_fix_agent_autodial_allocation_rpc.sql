-- ==============================================================================
-- Migration: 067_fix_agent_autodial_allocation_rpc
-- 작성: 2026-12-08 [AGY]
-- 목적:
--   1) 상담원(예: 카리나)이 본인에게 배정된 오토콜을 조회할 때,
--      auto_dial_agent_allocations 행이 누락되었거나 RLS 조인(adc_read)에 막혀
--      "배정된 오토콜이 없다"고 뜨던 문제를 SECURITY DEFINER RPC로 근본 해결
--   2) adc_read 정책에 auto_dial_queue 기반 본인 배정 캠페인 읽기 권한 추가
-- ==============================================================================

BEGIN;

-- 1. adc_read 정책 보강: allocation 또는 queue에 본인 배정이 있으면 캠페인 조회 허용
DROP POLICY IF EXISTS adc_read ON public.auto_dial_campaigns;
CREATE POLICY adc_read ON public.auto_dial_campaigns
  FOR SELECT TO authenticated
  USING (
    org_id = (SELECT public.current_org_id())
    AND (
      (SELECT public.is_org_admin())
      OR EXISTS (
        SELECT 1 FROM public.auto_dial_agent_allocations a
        WHERE a.campaign_id = auto_dial_campaigns.id
          AND public.lm_is_current_user_ref(a.agent_id)
      )
      OR EXISTS (
        SELECT 1 FROM public.auto_dial_queue q
        WHERE q.campaign_id = auto_dial_campaigns.id
          AND public.lm_is_current_user_ref(q.assigned_agent_id)
      )
    )
  );

-- 2. 상담원 본인 활성 오토콜 배정 조회 + 누락 시 큐 기반 자동 복구 RPC
CREATE OR REPLACE FUNCTION public.get_my_active_autodial_allocation()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_org UUID := public.current_org_id();
  v_uid UUID := auth.uid();
  v_email TEXT := LOWER(TRIM(COALESCE(auth.jwt() ->> 'email', '')));
  v_camp RECORD;
  v_alloc RECORD;
  v_display_name TEXT;
  v_total INT := 0;
  v_completed INT := 0;
  v_connected INT := 0;
  v_no_answer INT := 0;
  v_busy INT := 0;
  v_rejected INT := 0;
BEGIN
  IF v_org IS NULL OR v_uid IS NULL THEN
    RETURN NULL;
  END IF;

  -- 본인 표시명 조회
  SELECT COALESCE(NULLIF(m.display_name, ''), split_part(v_email, '@', 1))
  INTO v_display_name
  FROM public.org_members m
  WHERE m.org_id = v_org AND m.user_id = v_uid
  LIMIT 1;

  -- 1순위: auto_dial_agent_allocations + 미종료 캠페인 (오늘 캠페인 & running/ready 우선)
  SELECT a.*, c.id AS c_id, c.status AS c_status, c.created_at AS c_created_at
  INTO v_alloc
  FROM public.auto_dial_agent_allocations a
  JOIN public.auto_dial_campaigns c ON c.id = a.campaign_id
  WHERE a.org_id = v_org
    AND c.org_id = v_org
    AND a.is_active = true
    AND c.status NOT IN ('completed', 'archived')
    AND (
      a.agent_id = v_uid::TEXT
      OR LOWER(TRIM(a.agent_id)) = v_email
    )
  ORDER BY
    CASE WHEN (c.created_at AT TIME ZONE 'Asia/Seoul')::date = (now() AT TIME ZONE 'Asia/Seoul')::date THEN 0 ELSE 1 END,
    CASE c.status WHEN 'running' THEN 0 WHEN 'ready' THEN 1 ELSE 2 END,
    c.created_at DESC
  LIMIT 1;

  IF FOUND THEN
    SELECT * INTO v_camp FROM public.auto_dial_campaigns WHERE id = v_alloc.campaign_id;
    RETURN jsonb_build_object(
      'allocation', to_jsonb(v_alloc),
      'campaign', to_jsonb(v_camp)
    );
  END IF;

  -- 2순위 폴백: allocations 누락 시 auto_dial_queue에서 본인 배정 캠페인 찾아 자동 복구
  SELECT c.*
  INTO v_camp
  FROM public.auto_dial_queue q
  JOIN public.auto_dial_campaigns c ON c.id = q.campaign_id
  WHERE q.org_id = v_org
    AND c.org_id = v_org
    AND c.status NOT IN ('completed', 'archived')
    AND (
      q.assigned_agent_id = v_uid::TEXT
      OR LOWER(TRIM(q.assigned_agent_id)) = v_email
    )
  GROUP BY c.id
  HAVING COUNT(*) FILTER (WHERE q.status IN ('pending', 'locked', 'dialing', 'ringing', 'talking', 'wrapup')) > 0
  ORDER BY
    CASE WHEN (c.created_at AT TIME ZONE 'Asia/Seoul')::date = (now() AT TIME ZONE 'Asia/Seoul')::date THEN 0 ELSE 1 END,
    CASE c.status WHEN 'running' THEN 0 WHEN 'ready' THEN 1 ELSE 2 END,
    c.created_at DESC
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  SELECT
    COUNT(*)::INT,
    COUNT(*) FILTER (WHERE status IN ('completed', 'skipped'))::INT,
    COUNT(*) FILTER (WHERE result = 'connected')::INT,
    COUNT(*) FILTER (WHERE result = 'no_answer')::INT,
    COUNT(*) FILTER (WHERE result = 'busy')::INT,
    COUNT(*) FILTER (WHERE result IN ('rejected', 'invalid'))::INT
  INTO v_total, v_completed, v_connected, v_no_answer, v_busy, v_rejected
  FROM public.auto_dial_queue
  WHERE campaign_id = v_camp.id
    AND org_id = v_org
    AND (assigned_agent_id = v_uid::TEXT OR LOWER(TRIM(assigned_agent_id)) = v_email);

  INSERT INTO public.auto_dial_agent_allocations (
    campaign_id, org_id, agent_id, agent_name,
    target_count, completed_count, connected_count, no_answer_count, busy_count, rejected_count,
    current_status, is_active
  )
  VALUES (
    v_camp.id, v_org, COALESCE(NULLIF(v_email, ''), v_uid::TEXT), COALESCE(v_display_name, '상담원'),
    v_total, v_completed, v_connected, v_no_answer, v_busy, v_rejected,
    'idle', true
  )
  ON CONFLICT (campaign_id, agent_id) DO UPDATE
  SET is_active = true,
      target_count = EXCLUDED.target_count,
      completed_count = EXCLUDED.completed_count,
      updated_at = now()
  RETURNING * INTO v_alloc;

  RETURN jsonb_build_object(
    'allocation', to_jsonb(v_alloc),
    'campaign', to_jsonb(v_camp)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_my_active_autodial_allocation() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_active_autodial_allocation() TO authenticated;

COMMIT;
