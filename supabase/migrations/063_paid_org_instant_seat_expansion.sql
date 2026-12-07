-- ==============================================================================
-- Migration: 063_paid_org_instant_seat_expansion
-- 작성: 2026-12-07 [AGY]
-- 목적: 기존 유료 구독 고객사(체험 기간이 아닌 활성 조직)의 좌석 증설 즉시 개통
--   - 대표 또는 총괄(Tier 3)이 좌석 증설 요청 시 즉시 maxSeats 상향 + 승인 이력 기록
--   - 무료 체험 중인 조직은 즉시 개통 대상에서 제외(기존 승인 대기 절차 유지)
-- ==============================================================================

BEGIN;

CREATE OR REPLACE FUNCTION public.expand_paid_org_seats(
  p_requested_seats INT,
  p_memo TEXT DEFAULT ''
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_org UUID := public.current_org_id();
  v_user UUID := auth.uid();
  v_org_name TEXT;
  v_org_status TEXT;
  v_perm JSONB;
  v_trial_exp TIMESTAMPTZ;
  v_cur_max INT;
  v_active_seats INT;
  v_email TEXT;
  v_name TEXT;
  v_req_id UUID := gen_random_uuid();
BEGIN
  IF v_org IS NULL OR v_user IS NULL THEN
    RAISE EXCEPTION '소속 회사 또는 로그인 정보를 확인할 수 없습니다.' USING ERRCODE = '42501';
  END IF;

  IF NOT public.lm_is_owner_or_tier3() THEN
    RAISE EXCEPTION '좌석 증설은 대표이사 또는 총괄 관리자(Tier 3)만 요청할 수 있습니다.' USING ERRCODE = '42501';
  END IF;

  SELECT name, status INTO v_org_name, v_org_status
  FROM public.organizations
  WHERE id = v_org;

  IF v_org_status IS NULL OR v_org_status <> 'active' THEN
    RETURN jsonb_build_object('auto_approved', false, 'reason', 'org_not_active');
  END IF;

  v_perm := public.lm_org_permissions(v_org);
  v_trial_exp := public.lm_trial_expires_at(v_perm);

  -- 무료 체험 중인 조직은 즉시 개통 대상 아님 (플랫폼 운영팀 승인 절차 유지)
  IF v_trial_exp IS NOT NULL AND v_trial_exp > now() THEN
    RETURN jsonb_build_object('auto_approved', false, 'reason', 'trial_active');
  END IF;

  v_cur_max := COALESCE((v_perm->>'maxSeats')::INT, 20);
  IF p_requested_seats IS NULL OR p_requested_seats <= v_cur_max OR p_requested_seats > 500 THEN
    RAISE EXCEPTION '요청 좌석 수(%)는 현재 최대 좌석(%석)보다 크고 500석 이하여야 합니다.', p_requested_seats, v_cur_max;
  END IF;

  SELECT COUNT(*) INTO v_active_seats
  FROM public.org_members
  WHERE org_id = v_org AND status = 'active';

  SELECT email INTO v_email FROM auth.users WHERE id = v_user;
  SELECT COALESCE(NULLIF(display_name, ''), split_part(COALESCE(v_email, ''), '@', 1))
  INTO v_name
  FROM public.org_members
  WHERE org_id = v_org AND user_id = v_user;

  -- 1. maxSeats 즉시 상향
  v_perm := v_perm || jsonb_build_object('maxSeats', p_requested_seats);
  PERFORM public.lm_write_org_permissions(v_org, v_perm);

  -- 2. 승인된 좌석 증설 이력 기록
  INSERT INTO public.seat_expansion_requests (
    id, org_id, org_name, requester_email, requester_name,
    current_seats, requested_seats, memo, status, approved_by, approved_at
  ) VALUES (
    v_req_id, v_org, COALESCE(v_org_name, '조직'), COALESCE(v_email, ''), COALESCE(v_name, ''),
    COALESCE(v_active_seats, 0), p_requested_seats, COALESCE(p_memo, ''), 'approved',
    '기존 유료 고객사 자동 즉시 개통', now()
  );

  RETURN jsonb_build_object(
    'auto_approved', true,
    'request_id', v_req_id,
    'previous_max_seats', v_cur_max,
    'new_max_seats', p_requested_seats
  );
END;
$$;

REVOKE ALL ON FUNCTION public.expand_paid_org_seats(INT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.expand_paid_org_seats(INT, TEXT) TO authenticated;

COMMIT;
