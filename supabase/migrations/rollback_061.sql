-- 061 되돌리기 (야간 오토콜 차단 해제)
DROP TRIGGER IF EXISTS lm_night_autodial_guard ON public.auto_dial_queue;
DROP TRIGGER IF EXISTS lm_night_autodial_guard ON public.auto_dial_items;
DROP TRIGGER IF EXISTS lm_night_autodial_guard ON public.pending_calls;
DROP FUNCTION IF EXISTS public.lm_guard_night_autodial();
DROP FUNCTION IF EXISTS public.get_night_call_status();
DROP FUNCTION IF EXISTS public.lm_night_autodial_blocked(UUID);
DROP FUNCTION IF EXISTS public.lm_night_autodial_enabled(UUID);
DROP FUNCTION IF EXISTS public.lm_is_night_kst(TIMESTAMPTZ);
