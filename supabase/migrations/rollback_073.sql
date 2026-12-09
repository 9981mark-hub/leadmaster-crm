-- 073 되돌리기 (2026-12-09 [KIRO]). 청구서·입금 기록이 모두 지워진다. 미납 중지된 회사가 있으면 먼저 [재개]할 것.
BEGIN;
DROP FUNCTION IF EXISTS public.lm_ops_extra_checks();
DROP FUNCTION IF EXISTS public.get_my_billing_notice();
DROP FUNCTION IF EXISTS public.get_my_billing();
DROP FUNCTION IF EXISTS public.platform_suspend_unpaid(UUID, TEXT);
DROP FUNCTION IF EXISTS public.platform_set_tax_invoice(UUID, TEXT, DATE);
DROP FUNCTION IF EXISTS public.platform_delete_payment(UUID);
DROP FUNCTION IF EXISTS public.platform_record_payment(UUID, INT, DATE, TEXT, TEXT);
DROP FUNCTION IF EXISTS public.platform_void_invoice(UUID, TEXT);
DROP FUNCTION IF EXISTS public.platform_update_invoice(UUID, JSONB);
DROP FUNCTION IF EXISTS public.platform_issue_invoice(JSONB);
DROP FUNCTION IF EXISTS public.platform_billing_overview(TEXT);
DROP FUNCTION IF EXISTS public.lm_require_host();
DROP FUNCTION IF EXISTS public.lm_recalc_invoice(UUID);
DROP FUNCTION IF EXISTS public.lm_billing_write_perm(UUID, JSONB, TEXT);
DROP FUNCTION IF EXISTS public.lm_billing_event(UUID, TEXT, JSONB);
DROP FUNCTION IF EXISTS public.lm_invoice_json(public.org_invoices);
DROP TABLE IF EXISTS public.org_billing_events;
DROP TABLE IF EXISTS public.org_payments;
DROP TABLE IF EXISTS public.org_invoices;
DROP FUNCTION IF EXISTS public.lm_kst_today();
-- get_my_org_block_reason · set_organization_status 는 059 · 012 원본으로 다시 만든다 (해당 파일의 함수 부분 실행)
COMMIT;
