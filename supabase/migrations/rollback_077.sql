-- rollback_077.sql: 077 되돌리기 (폰 앱 1.9.3을 게시했다면 먼저 1.9.2 이하로 되돌린 뒤 실행 — 1.9.3은 sim_slot을 읽음)
DROP FUNCTION IF EXISTS public.get_my_sim_cards();
ALTER TABLE public.pending_calls DROP CONSTRAINT IF EXISTS pending_calls_sim_slot_chk;
ALTER TABLE public.pending_calls DROP CONSTRAINT IF EXISTS pending_calls_sim_slot_used_chk;
ALTER TABLE public.pending_calls DROP COLUMN IF EXISTS sim_slot_used;
ALTER TABLE public.pending_calls DROP COLUMN IF EXISTS sim_slot;
ALTER TABLE public.org_device_status DROP COLUMN IF EXISTS sim_cards;
-- report_device_status는 072 정의를 다시 실행해 되돌린다 (072 파일의 해당 함수 부분).
