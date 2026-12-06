-- =============================================
-- Migration: 060_autodial_assign
-- 작성: 2026-12-07 [KIRO] (대표님 결정 D4: 기본 = 담당을 발신 상담원으로 변경, 옵션 = 다른 상담원 담당 리드 제외)
-- 배경: 상담원은 자기 담당 리드만 보고 고칠 수 있다(RLS). 오토콜 캠페인이 담당자를 바꾸지 않고 리드를 나눠서
--   다른 상담원 담당·미배정 리드를 받은 상담원은 고객 정보가 안 보이고, 통화 결과·메모 저장이 소리 없이 실패했고,
--   앱도 그 번호의 통화 기록·녹음을 올리지 않았다.
-- 이 함수: 캠페인을 만들 때 관리자가 리드 담당을 발신 상담원으로 바꾼다. 배정 기록 사유 'autodial', 메모에 캠페인 이름.
-- 권한: 회사 관리자(is_org_admin) — 오토콜 캠페인·발신 대기열을 만들 수 있는 권한(adq_admin_insert)과 같은 수준
-- =============================================
BEGIN;

CREATE OR REPLACE FUNCTION public.autodial_assign_cases(p_case_ids TEXT[], p_user_id UUID, p_note TEXT DEFAULT NULL)
RETURNS INTEGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_org UUID := public.current_org_id();
  v_count INTEGER;
BEGIN
  IF v_org IS NULL OR NOT public.is_org_admin() THEN
    RAISE EXCEPTION '관리자만 오토콜 캠페인을 배정할 수 있습니다' USING ERRCODE = '42501';
  END IF;
  IF p_user_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.org_members WHERE org_id = v_org AND user_id = p_user_id AND status = 'active'
  ) THEN
    RAISE EXCEPTION '같은 회사의 사용 중인 멤버에게만 배정할 수 있습니다';
  END IF;
  IF COALESCE(array_length(p_case_ids, 1), 0) > 5000 THEN
    RAISE EXCEPTION '한 번에 5,000건까지 배정할 수 있습니다';
  END IF;

  PERFORM public.lm_set_assign_reason('autodial', left(COALESCE(p_note, ''), 200));
  UPDATE public.cases
  SET assigned_user_id = p_user_id
  WHERE org_id = v_org
    AND case_id = ANY (COALESCE(p_case_ids, ARRAY[]::TEXT[]))
    AND deleted_at IS NULL
    AND assigned_user_id IS DISTINCT FROM p_user_id;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  PERFORM public.lm_set_assign_reason(NULL, NULL);
  RETURN v_count;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.autodial_assign_cases(TEXT[], UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.autodial_assign_cases(TEXT[], UUID, TEXT) TO authenticated;

COMMIT;
