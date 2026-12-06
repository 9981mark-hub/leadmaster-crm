-- 062 되돌리기 (권한·정책 부분). 긴급 파기 함수는 새 버전(DNC 보존)을 유지하는 것을 권장.
-- 4) organizations 전체 조회 권한 복구
GRANT SELECT ON public.organizations TO authenticated;

-- 3) 좌석 증설 요청 정책 원래대로 (회사 멤버 누구나)
DROP POLICY IF EXISTS seat_requests_select ON public.seat_expansion_requests;
DROP POLICY IF EXISTS seat_requests_insert ON public.seat_expansion_requests;
DROP POLICY IF EXISTS seat_requests_update ON public.seat_expansion_requests;
CREATE POLICY seat_requests_select ON public.seat_expansion_requests FOR SELECT
  USING ((org_id IN (SELECT org_members.org_id FROM org_members WHERE org_members.user_id = auth.uid() AND org_members.status = 'active')) OR is_platform_admin() OR (auth.role() = 'service_role'));
CREATE POLICY seat_requests_insert ON public.seat_expansion_requests FOR INSERT
  WITH CHECK ((org_id IN (SELECT org_members.org_id FROM org_members WHERE org_members.user_id = auth.uid() AND org_members.status = 'active')) OR is_platform_admin() OR (auth.role() = 'service_role'));
CREATE POLICY seat_requests_update ON public.seat_expansion_requests FOR UPDATE
  USING (is_platform_admin() OR (auth.role() = 'service_role'));

-- 2) 봇 토큰 유일 인덱스
DROP INDEX IF EXISTS public.uq_org_telegram_bots_token;

-- 1) 파기 대상에 DNC 다시 포함 (권장하지 않음)
-- CREATE OR REPLACE FUNCTION public.lm_purge_tables() ... 'org_dnc_numbers' 추가
-- storage_purge_queue 표는 남겨 둔다 (recording-purge 함수가 읽음)
