-- ==============================================================================
-- 061_night_autodial_block.sql (2026-12-07 [KIRO])
-- 야간(한국 시간 21:00~08:00) 오토콜 차단 — 정보통신망법 제50조 대응
--
-- - 회사 설정: organizations.feature_permissions.nightAutodialBlock (없으면 켜짐).
--   feature_permissions는 055 보호 칸 → HOST만 set_org_feature_permissions로 바꿀 수 있다.
-- - 막는 지점 (서버 시계 기준이라 기기 시계를 바꿔도 소용없음):
--   1) 오토콜 v4: auto_dial_queue 'pending' → 'locked' (claim_next_autodial_item·폴백 둘 다)
--   2) 오토콜 v3: auto_dial_items 'pending' → 'dialing'/'calling'
--   3) 오토콜 v3 PC 경로: pending_calls INSERT 중 auto_dial_item_id 있는 것
--   직접 거는 전화(pending_calls, auto_dial_item_id 없음)는 막지 않는다 (웹에서 경고만).
-- - 진행 중이던 통화는 끝까지, 다음 건 선점부터 막힌다 → 21시에 자동으로 멈춤.
-- ==============================================================================

CREATE OR REPLACE FUNCTION public.lm_is_night_kst(p_at TIMESTAMPTZ DEFAULT now())
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT EXTRACT(HOUR FROM (p_at AT TIME ZONE 'Asia/Seoul'))::int >= 21
      OR EXTRACT(HOUR FROM (p_at AT TIME ZONE 'Asia/Seoul'))::int < 8
$$;

CREATE OR REPLACE FUNCTION public.lm_night_autodial_enabled(p_org UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT lower(COALESCE(public.lm_org_permissions(p_org)->>'nightAutodialBlock', 'true')) <> 'false'
$$;

CREATE OR REPLACE FUNCTION public.lm_night_autodial_blocked(p_org UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT public.lm_is_night_kst() AND public.lm_night_autodial_enabled(p_org)
$$;

-- 로그인한 사용자 회사 기준 상태 (상담원도 조회 가능, 다른 회사 값은 못 봄)
CREATE OR REPLACE FUNCTION public.get_night_call_status()
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_org UUID := public.current_org_id();
  v_night BOOLEAN := public.lm_is_night_kst();
  v_enabled BOOLEAN;
BEGIN
  IF v_org IS NULL OR auth.uid() IS NULL THEN
    RETURN jsonb_build_object('night', v_night, 'enabled', true, 'blocked', v_night);
  END IF;
  v_enabled := public.lm_night_autodial_enabled(v_org);
  RETURN jsonb_build_object('night', v_night, 'enabled', v_enabled, 'blocked', v_night AND v_enabled);
END;
$$;

CREATE OR REPLACE FUNCTION public.lm_guard_night_autodial()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_hit BOOLEAN := false;
BEGIN
  IF TG_TABLE_NAME = 'auto_dial_queue' THEN
    v_hit := TG_OP = 'UPDATE' AND OLD.status = 'pending' AND NEW.status = 'locked';
  ELSIF TG_TABLE_NAME = 'auto_dial_items' THEN
    v_hit := TG_OP = 'UPDATE' AND COALESCE(OLD.status, 'pending') = 'pending' AND NEW.status IN ('dialing', 'calling');
  ELSIF TG_TABLE_NAME = 'pending_calls' THEN
    v_hit := TG_OP = 'INSERT' AND NEW.auto_dial_item_id IS NOT NULL;
  END IF;

  IF v_hit AND public.lm_night_autodial_blocked(NEW.org_id) THEN
    RAISE EXCEPTION 'NIGHT_CALL_BLOCKED: 야간(오후 9시~오전 8시)에는 오토콜 발신이 막혀 있습니다'
      USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS lm_night_autodial_guard ON public.auto_dial_queue;
CREATE TRIGGER lm_night_autodial_guard
  BEFORE UPDATE OF status ON public.auto_dial_queue
  FOR EACH ROW EXECUTE FUNCTION public.lm_guard_night_autodial();

DROP TRIGGER IF EXISTS lm_night_autodial_guard ON public.auto_dial_items;
CREATE TRIGGER lm_night_autodial_guard
  BEFORE UPDATE OF status ON public.auto_dial_items
  FOR EACH ROW EXECUTE FUNCTION public.lm_guard_night_autodial();

DROP TRIGGER IF EXISTS lm_night_autodial_guard ON public.pending_calls;
CREATE TRIGGER lm_night_autodial_guard
  BEFORE INSERT ON public.pending_calls
  FOR EACH ROW EXECUTE FUNCTION public.lm_guard_night_autodial();

REVOKE ALL ON FUNCTION public.lm_guard_night_autodial() FROM PUBLIC, anon, authenticated;
-- 회사 id를 받는 함수는 다른 회사 설정을 엿볼 수 있으므로 사용자에게 열지 않는다 (트리거·RPC 내부 전용)
REVOKE ALL ON FUNCTION public.lm_night_autodial_enabled(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.lm_night_autodial_blocked(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.get_night_call_status() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_night_call_status() TO authenticated;
