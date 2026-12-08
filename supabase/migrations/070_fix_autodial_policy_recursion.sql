-- ==============================================================================
-- 070_fix_autodial_policy_recursion.sql (2026-12-08 [KIRO])
-- 067 이후 오토콜 캠페인 생성이 "infinite recursion detected in policy for relation
-- auto_dial_agent_allocations"로 실패 (대표님 테스트 D4).
--   배정(allocations) INSERT 검사 → 캠페인 표 조회 → 캠페인 SELECT 정책(adc_read)이 배정 표 조회 → 다시 배정 정책 …
--   대기열(queue) INSERT도 같은 고리(adc_read가 queue를 조회).
-- 해결: 정책 안에서 다른 표를 직접 읽지 않고, RLS를 거치지 않는 SECURITY DEFINER 판별 함수를 쓴다.
--   보이는 범위는 067과 같다 (관리자 = 회사 전체, 상담원 = 자기 배정·자기 대기열이 있는 캠페인).
-- ==============================================================================

-- 이 캠페인이 내 회사 것인지
CREATE OR REPLACE FUNCTION public.lm_autodial_campaign_in_my_org(p_campaign UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.auto_dial_campaigns cp
    WHERE cp.id = p_campaign AND cp.org_id = public.current_org_id()
  )
$$;

-- 이 캠페인에 내 배정 또는 내 대기열 항목이 있는지 (내 회사 안에서만)
CREATE OR REPLACE FUNCTION public.lm_autodial_campaign_has_me(p_campaign UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.auto_dial_agent_allocations a
    WHERE a.campaign_id = p_campaign AND a.org_id = public.current_org_id()
      AND public.lm_is_current_user_ref(a.agent_id::text)
  ) OR EXISTS (
    SELECT 1 FROM public.auto_dial_queue q
    WHERE q.campaign_id = p_campaign AND q.org_id = public.current_org_id()
      AND public.lm_is_current_user_ref(q.assigned_agent_id::text)
  )
$$;

REVOKE ALL ON FUNCTION public.lm_autodial_campaign_in_my_org(UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.lm_autodial_campaign_has_me(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.lm_autodial_campaign_in_my_org(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.lm_autodial_campaign_has_me(UUID) TO authenticated;

-- 캠페인 보기·수정
DROP POLICY IF EXISTS adc_read ON public.auto_dial_campaigns;
CREATE POLICY adc_read ON public.auto_dial_campaigns
  FOR SELECT TO authenticated
  USING (
    org_id = (SELECT public.current_org_id())
    AND ((SELECT public.is_org_admin()) OR public.lm_autodial_campaign_has_me(id))
  );

DROP POLICY IF EXISTS adc_update ON public.auto_dial_campaigns;
CREATE POLICY adc_update ON public.auto_dial_campaigns
  FOR UPDATE TO authenticated
  USING (
    org_id = (SELECT public.current_org_id())
    AND ((SELECT public.is_org_admin()) OR public.lm_autodial_campaign_has_me(id))
  )
  WITH CHECK (org_id = (SELECT public.current_org_id()));

-- 배정·대기열 넣기 (관리자, 내 회사 캠페인에만)
DROP POLICY IF EXISTS ada_admin_insert ON public.auto_dial_agent_allocations;
CREATE POLICY ada_admin_insert ON public.auto_dial_agent_allocations
  FOR INSERT TO authenticated
  WITH CHECK (
    org_id = (SELECT public.current_org_id())
    AND (SELECT public.is_org_admin())
    AND public.lm_autodial_campaign_in_my_org(campaign_id)
  );

DROP POLICY IF EXISTS adq_admin_insert ON public.auto_dial_queue;
CREATE POLICY adq_admin_insert ON public.auto_dial_queue
  FOR INSERT TO authenticated
  WITH CHECK (
    org_id = (SELECT public.current_org_id())
    AND (SELECT public.is_org_admin())
    AND public.lm_autodial_campaign_in_my_org(campaign_id)
  );
