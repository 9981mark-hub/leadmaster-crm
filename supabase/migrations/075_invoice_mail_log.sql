-- =============================================
-- Migration: 075_invoice_mail_log
-- 작성: 2026-12-09 [KIRO]  (대표님 요청: 청구서 메일을 보냈는지 알 수 있게 + 다시 보내기)
-- 목적: 청구서 JSON(lm_invoice_json)에 메일 발송 기록을 붙인다.
--   - mail_log: [{at, to, ok, error}] 최신순 (org_billing_events 의 invoice_mailed / invoice_mail_failed)
--   - mail_count: 성공한 발송 횟수, last_mailed_at / last_mailed_to: 마지막 성공
--   - changed_after_mail: 마지막으로 보낸 뒤 청구서를 수정했으면 true (다시 보내야 함)
-- 발송 기록은 서버 함수 send-invite-email(action 'invoice')이 남긴다. 표 변경 없음.
-- 여러 번 실행해도 된다.
-- =============================================

BEGIN;

CREATE INDEX IF NOT EXISTS idx_org_billing_events_invoice
  ON public.org_billing_events ((detail->>'invoice_id'), created_at DESC)
  WHERE event IN ('invoice_mailed', 'invoice_mail_failed', 'invoice_updated');

CREATE OR REPLACE FUNCTION public.lm_invoice_json(i public.org_invoices)
RETURNS JSONB LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  WITH m AS (
    SELECT e.created_at, e.event, e.detail
    FROM public.org_billing_events e
    WHERE e.org_id = i.org_id AND e.detail->>'invoice_id' = i.id::text
      AND e.event IN ('invoice_mailed', 'invoice_mail_failed')
  ), last_ok AS (
    SELECT max(created_at) AS at FROM m WHERE event = 'invoice_mailed'
  )
  SELECT to_jsonb(i) || jsonb_build_object(
    'org_name', (SELECT name FROM public.organizations WHERE id = i.org_id),
    'overdue_days', CASE WHEN i.status IN ('issued', 'partial') AND i.due_date < public.lm_kst_today()
                         THEN public.lm_kst_today() - i.due_date ELSE 0 END,
    'payments', COALESCE((SELECT jsonb_agg(to_jsonb(p) - 'recorded_by' ORDER BY p.paid_at, p.created_at)
                          FROM public.org_payments p WHERE p.invoice_id = i.id), '[]'::jsonb),
    'mail_log', COALESCE((SELECT jsonb_agg(jsonb_build_object(
                            'at', m.created_at, 'to', m.detail->>'to', 'ok', m.event = 'invoice_mailed',
                            'error', m.detail->>'error') ORDER BY m.created_at DESC) FROM m), '[]'::jsonb),
    'mail_count', (SELECT count(*) FROM m WHERE event = 'invoice_mailed'),
    'last_mailed_at', (SELECT at FROM last_ok),
    'last_mailed_to', (SELECT m.detail->>'to' FROM m WHERE event = 'invoice_mailed' ORDER BY created_at DESC LIMIT 1),
    'changed_after_mail', COALESCE((SELECT EXISTS (
        SELECT 1 FROM public.org_billing_events u
        WHERE u.org_id = i.org_id AND u.event = 'invoice_updated' AND u.detail->>'invoice_id' = i.id::text
          AND u.created_at > (SELECT at FROM last_ok))
      FROM last_ok WHERE last_ok.at IS NOT NULL), false))
$$;
REVOKE ALL ON FUNCTION public.lm_invoice_json(public.org_invoices) FROM PUBLIC, anon, authenticated;

COMMIT;
