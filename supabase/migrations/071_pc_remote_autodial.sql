-- ==============================================================================
-- 071_pc_remote_autodial.sql (2026-12-08 [KIRO])
-- PC 오토콜 → 폰 앱이 발신 (원격 모드)
--   - pending_calls.auto_dial_queue_id: 이 전화 요청이 오토콜 v4 대기열 어느 건인지
--   - pending_calls.auto_place: 폰 앱(1.9.1+)이 통화 버튼 없이 바로 걸지 (false = 지금처럼 다이얼러만 열기)
--   - 바로 걸기는 "내 폰"에만: 요청자 = 대상(target_user_id = 본인), 오토콜 건에만
--   - 야간(21~08시) 차단(061)을 오토콜 전화 요청에도 적용
-- ==============================================================================

ALTER TABLE public.pending_calls
  ADD COLUMN IF NOT EXISTS auto_dial_queue_id UUID REFERENCES public.auto_dial_queue(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS auto_place BOOLEAN NOT NULL DEFAULT false;

CREATE INDEX IF NOT EXISTS idx_pending_calls_autodial_queue ON public.pending_calls (auto_dial_queue_id) WHERE auto_dial_queue_id IS NOT NULL;

CREATE OR REPLACE FUNCTION public.lm_guard_pending_call_autoplace()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.auto_place THEN
    IF NEW.auto_dial_queue_id IS NULL THEN
      RAISE EXCEPTION '바로 걸기는 오토콜 전화 요청에만 쓸 수 있습니다';
    END IF;
    -- 사용자 요청이면 본인 폰에만 (서버 키 작업은 auth.uid() 없음)
    IF auth.uid() IS NOT NULL AND NEW.target_user_id IS DISTINCT FROM auth.uid() THEN
      RAISE EXCEPTION '바로 걸기는 본인 폰에만 보낼 수 있습니다';
    END IF;
  END IF;
  IF NEW.auto_dial_queue_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.auto_dial_queue q WHERE q.id = NEW.auto_dial_queue_id AND q.org_id = NEW.org_id
  ) THEN
    RAISE EXCEPTION '다른 회사 오토콜 건입니다';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS lm_pending_call_autoplace_guard ON public.pending_calls;
CREATE TRIGGER lm_pending_call_autoplace_guard
  BEFORE INSERT OR UPDATE OF auto_place, target_user_id, auto_dial_queue_id ON public.pending_calls
  FOR EACH ROW EXECUTE FUNCTION public.lm_guard_pending_call_autoplace();
REVOKE ALL ON FUNCTION public.lm_guard_pending_call_autoplace() FROM PUBLIC, anon, authenticated;

-- 061 야간 차단: 오토콜 v4 전화 요청(auto_dial_queue_id)도 포함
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
    v_hit := TG_OP = 'INSERT' AND (NEW.auto_dial_item_id IS NOT NULL OR NEW.auto_dial_queue_id IS NOT NULL);
  END IF;

  IF v_hit AND public.lm_night_autodial_blocked(NEW.org_id) THEN
    RAISE EXCEPTION 'NIGHT_CALL_BLOCKED: 야간(오후 9시~오전 8시)에는 오토콜 발신이 막혀 있습니다'
      USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.lm_guard_night_autodial() FROM PUBLIC, anon, authenticated;
