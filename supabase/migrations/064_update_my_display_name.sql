-- ==============================================================================
-- Migration: 064_update_my_display_name
-- 작성: 2026-12-07 [AGY]
-- 목적: 로그인한 사용자 본인이 마이페이지에서 활동명(display_name)을 변경할 때
--       org_members.display_name을 안전하게 갱신하는 SECURITY DEFINER RPC
--       (팀원 목록, 배정, 근태, 급여명세서 등 전사 화면에 즉시 반영)
-- ==============================================================================

BEGIN;

CREATE OR REPLACE FUNCTION public.update_my_display_name(
  p_display_name TEXT
)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_org UUID := public.current_org_id();
  v_user UUID := auth.uid();
  v_clean TEXT := LEFT(TRIM(COALESCE(p_display_name, '')), 40);
BEGIN
  IF v_org IS NULL OR v_user IS NULL THEN
    RAISE EXCEPTION '소속 회사 또는 로그인 정보를 확인할 수 없습니다.' USING ERRCODE = '42501';
  END IF;

  IF v_clean = '' THEN
    RAISE EXCEPTION '표시할 이름을 입력해 주세요.';
  END IF;

  UPDATE public.org_members
  SET display_name = v_clean
  WHERE org_id = v_org AND user_id = v_user;

  RETURN v_clean;
END;
$$;

REVOKE ALL ON FUNCTION public.update_my_display_name(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_my_display_name(TEXT) TO authenticated;

COMMIT;
