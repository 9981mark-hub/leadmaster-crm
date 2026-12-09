-- =============================================
-- Migration: 073_billing_ledger
-- 작성: 2026-12-09 [KIRO]  (기획서 docs/private/기획서_운영안정_4종_v1_2026-12-09.md 8장, 체크리스트 X-17)
-- 목적: 지어낸 빌링 내역 대신 실제 청구서·입금 기록. 자동결제 없음(계좌이체 + HOST가 입금 확인).
--   1) org_invoices (회사·달마다 1장) · org_payments (입금 기록) · org_billing_events (이력)
--   2) HOST RPC: 발행·수정·취소·입금 기록·입금 삭제·세금계산서 번호·미납 사용 중지·전체 현황
--   3) 고객사 RPC: 내 청구서·입금·이력 / 미납 배너용 현재 청구서 (대표·Tier3만)
--   4) 미납 사용 중지 사유 'unpaid' → get_my_org_block_reason 에 추가, 완납 기록 시 자동 재개
--   5) 운영 점검(072)에 "납부 기한 지난 청구서" 추가 (lm_ops_extra_checks)
-- 금액 계산은 웹 services/platform.ts calculateOrgMonthlyBill 한 곳. 서버는 받은 금액을 검사·저장만 한다.
-- 여러 번 실행해도 된다.
-- =============================================

BEGIN;

CREATE TABLE IF NOT EXISTS public.org_invoices (
  id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id                UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  billing_month         TEXT NOT NULL CHECK (billing_month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  status                TEXT NOT NULL DEFAULT 'issued' CHECK (status IN ('issued', 'partial', 'paid', 'void')),
  tier_name             TEXT,
  seats                 INT NOT NULL CHECK (seats >= 0),
  unit_price            INT NOT NULL CHECK (unit_price >= 0),
  lines                 JSONB NOT NULL DEFAULT '[]'::jsonb,
  supply                INT NOT NULL CHECK (supply >= 0),
  vat                   INT NOT NULL CHECK (vat >= 0),
  total                 INT NOT NULL CHECK (total >= 0),
  due_date              DATE NOT NULL,
  issued_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  paid_amount           INT NOT NULL DEFAULT 0,
  paid_at               TIMESTAMPTZ,
  tax_invoice_no        TEXT,
  tax_invoice_issued_at DATE,
  memo                  TEXT,
  void_reason           TEXT,
  created_by            UUID,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_org_invoice_month ON public.org_invoices (org_id, billing_month) WHERE status <> 'void';
CREATE INDEX IF NOT EXISTS idx_org_invoice_due ON public.org_invoices (status, due_date);
ALTER TABLE public.org_invoices ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.org_invoices FROM PUBLIC, anon, authenticated;

CREATE TABLE IF NOT EXISTS public.org_payments (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id      UUID NOT NULL REFERENCES public.org_invoices(id) ON DELETE CASCADE,
  org_id          UUID NOT NULL,
  amount          INT NOT NULL CHECK (amount > 0),
  paid_at         DATE NOT NULL,
  depositor_name  TEXT,
  note            TEXT,
  recorded_by     UUID,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_org_payments_invoice ON public.org_payments (invoice_id);
ALTER TABLE public.org_payments ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.org_payments FROM PUBLIC, anon, authenticated;

CREATE TABLE IF NOT EXISTS public.org_billing_events (
  id          BIGSERIAL PRIMARY KEY,
  org_id      UUID NOT NULL,
  event       TEXT NOT NULL,
  detail      JSONB NOT NULL DEFAULT '{}'::jsonb,
  by_user     UUID,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_org_billing_events ON public.org_billing_events (org_id, created_at DESC);
ALTER TABLE public.org_billing_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.org_billing_events FROM PUBLIC, anon, authenticated;

-- 한국 날짜
CREATE OR REPLACE FUNCTION public.lm_kst_today()
RETURNS DATE LANGUAGE sql STABLE AS $$ SELECT (now() AT TIME ZONE 'Asia/Seoul')::date $$;

-- 청구서 한 장 → 화면용 JSON (기한 지남 여부 계산 포함)
CREATE OR REPLACE FUNCTION public.lm_invoice_json(i public.org_invoices)
RETURNS JSONB LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT to_jsonb(i) || jsonb_build_object(
    'org_name', (SELECT name FROM public.organizations WHERE id = i.org_id),
    'overdue_days', CASE WHEN i.status IN ('issued', 'partial') AND i.due_date < public.lm_kst_today()
                         THEN public.lm_kst_today() - i.due_date ELSE 0 END,
    'payments', COALESCE((SELECT jsonb_agg(to_jsonb(p) - 'recorded_by' ORDER BY p.paid_at, p.created_at)
                          FROM public.org_payments p WHERE p.invoice_id = i.id), '[]'::jsonb))
$$;
REVOKE ALL ON FUNCTION public.lm_invoice_json(public.org_invoices) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.lm_billing_event(p_org UUID, p_event TEXT, p_detail JSONB)
RETURNS VOID LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  INSERT INTO public.org_billing_events (org_id, event, detail, by_user) VALUES (p_org, p_event, COALESCE(p_detail, '{}'::jsonb), auth.uid())
$$;
REVOKE ALL ON FUNCTION public.lm_billing_event(UUID, TEXT, JSONB) FROM PUBLIC, anon, authenticated;

-- 회사 라이선스 값을 두 곳(organizations + settings 사본)에 쓴다 (059 lm_write_org_permissions 와 같은 저장 위치)
CREATE OR REPLACE FUNCTION public.lm_billing_write_perm(p_org UUID, p_perm JSONB, p_status TEXT)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  UPDATE public.organizations SET feature_permissions = p_perm, status = COALESCE(p_status, status) WHERE id = p_org;
  INSERT INTO public.settings (org_id, key, value) VALUES (p_org, 'feature_permissions', p_perm)
  ON CONFLICT (org_id, key) DO UPDATE SET value = EXCLUDED.value, updated_at = now();
END;
$$;
REVOKE ALL ON FUNCTION public.lm_billing_write_perm(UUID, JSONB, TEXT) FROM PUBLIC, anon, authenticated;

-- 입금 합계 다시 계산 → 상태 · 완납이면 미납 중지 자동 재개 · 첫 입금이면 체험 → 정기 구독
CREATE OR REPLACE FUNCTION public.lm_recalc_invoice(p_id UUID)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  i public.org_invoices;
  v_sum INT; v_last DATE;
  v_status TEXT;
  v_perm JSONB; v_org_status TEXT;
  v_react BOOLEAN := false; v_conv BOOLEAN := false;
BEGIN
  SELECT * INTO i FROM public.org_invoices WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION '청구서를 찾을 수 없습니다'; END IF;
  SELECT COALESCE(sum(amount), 0), max(paid_at) INTO v_sum, v_last FROM public.org_payments WHERE invoice_id = p_id;
  v_status := CASE WHEN i.status = 'void' THEN 'void'
                   WHEN v_sum >= i.total THEN 'paid'
                   WHEN v_sum > 0 THEN 'partial' ELSE 'issued' END;
  UPDATE public.org_invoices SET paid_amount = v_sum, status = v_status,
         paid_at = CASE WHEN v_status = 'paid' THEN COALESCE(v_last::timestamptz, now()) END, updated_at = now()
   WHERE id = p_id;

  SELECT status INTO v_org_status FROM public.organizations WHERE id = i.org_id;
  v_perm := public.lm_org_permissions(i.org_id);
  IF v_sum > 0 AND v_perm ? 'trialExpiresAt' THEN
    v_perm := v_perm - 'trialExpiresAt';
    v_conv := true;
  END IF;
  IF v_status = 'paid' AND v_org_status = 'suspended' AND v_perm->>'suspendedReason' = 'unpaid'
     AND NOT EXISTS (SELECT 1 FROM public.org_invoices x WHERE x.org_id = i.org_id AND x.id <> i.id
                     AND x.status IN ('issued', 'partial') AND x.due_date < public.lm_kst_today()) THEN
    v_perm := v_perm - 'suspendedReason' - 'suspendedAt';
    v_react := true;
  END IF;
  IF v_conv OR v_react THEN
    PERFORM public.lm_billing_write_perm(i.org_id, v_perm, CASE WHEN v_react THEN 'active' END);
    IF v_react THEN PERFORM public.lm_billing_event(i.org_id, 'reactivated', jsonb_build_object('invoice_id', i.id, 'reason', 'paid')); END IF;
    IF v_conv THEN PERFORM public.lm_billing_event(i.org_id, 'trial_converted', jsonb_build_object('invoice_id', i.id)); END IF;
  END IF;
  RETURN jsonb_build_object('status', v_status, 'paid_amount', v_sum, 'reactivated', v_react, 'trial_converted', v_conv);
END;
$$;
REVOKE ALL ON FUNCTION public.lm_recalc_invoice(UUID) FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------
-- HOST 전용
-- ---------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.lm_require_host()
RETURNS VOID LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT public.is_platform_admin() THEN RAISE EXCEPTION '플랫폼 관리자만 할 수 있습니다' USING ERRCODE = '42501'; END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.lm_require_host() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.lm_require_host() TO authenticated;

-- 전체 현황: 회사별 최근 청구서 + 이 달 청구서 여부 + 미납
CREATE OR REPLACE FUNCTION public.platform_billing_overview(p_month TEXT DEFAULT NULL)
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_month TEXT := COALESCE(p_month, to_char(public.lm_kst_today(), 'YYYY-MM'));
BEGIN
  PERFORM public.lm_require_host();
  RETURN jsonb_build_object(
    'month', v_month,
    'invoices', COALESCE((SELECT jsonb_agg(public.lm_invoice_json(i) ORDER BY i.billing_month DESC, i.issued_at DESC)
                          FROM public.org_invoices i
                          WHERE i.billing_month = v_month
                             OR (i.status IN ('issued', 'partial'))
                             OR i.issued_at > now() - interval '120 days'), '[]'::jsonb),
    'events', COALESCE((SELECT jsonb_agg(to_jsonb(e) || jsonb_build_object('org_name', o.name) ORDER BY e.created_at DESC)
                        FROM (SELECT * FROM public.org_billing_events ORDER BY created_at DESC LIMIT 100) e
                        JOIN public.organizations o ON o.id = e.org_id), '[]'::jsonb)
  );
END;
$$;
REVOKE ALL ON FUNCTION public.platform_billing_overview(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.platform_billing_overview(TEXT) TO authenticated;

-- 발행: {org_id, billing_month, tier_name, seats, unit_price, lines, supply, vat, total, due_date, memo}
CREATE OR REPLACE FUNCTION public.platform_issue_invoice(p JSONB)
RETURNS UUID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_id UUID;
  v_org UUID := (p->>'org_id')::UUID;
  v_supply INT := (p->>'supply')::INT;
  v_vat INT := (p->>'vat')::INT;
  v_total INT := (p->>'total')::INT;
BEGIN
  PERFORM public.lm_require_host();
  IF v_org IS NULL OR NOT EXISTS (SELECT 1 FROM public.organizations WHERE id = v_org) THEN RAISE EXCEPTION '회사를 찾을 수 없습니다'; END IF;
  IF v_org = '00000000-0000-0000-0000-000000000001'::uuid THEN RAISE EXCEPTION '본사에는 청구서를 만들지 않습니다'; END IF;
  IF v_total IS NULL OR v_supply IS NULL OR v_vat IS NULL OR v_total <> v_supply + v_vat THEN
    RAISE EXCEPTION '금액이 맞지 않습니다 (공급가 + 부가세 = 합계)';
  END IF;
  IF EXISTS (SELECT 1 FROM public.org_invoices WHERE org_id = v_org AND billing_month = p->>'billing_month' AND status <> 'void') THEN
    RAISE EXCEPTION '이 회사의 % 청구서가 이미 있습니다 (수정하거나 취소 후 다시 발행)', p->>'billing_month';
  END IF;
  INSERT INTO public.org_invoices (org_id, billing_month, tier_name, seats, unit_price, lines, supply, vat, total, due_date, memo, created_by)
  VALUES (v_org, p->>'billing_month', left(p->>'tier_name', 60), COALESCE((p->>'seats')::INT, 0), COALESCE((p->>'unit_price')::INT, 0),
          COALESCE(CASE WHEN jsonb_typeof(p->'lines') = 'array' THEN p->'lines' END, '[]'::jsonb),
          v_supply, v_vat, v_total, (p->>'due_date')::DATE, left(p->>'memo', 500), auth.uid())
  RETURNING id INTO v_id;
  PERFORM public.lm_billing_event(v_org, 'invoice_issued', jsonb_build_object('invoice_id', v_id, 'month', p->>'billing_month', 'total', v_total));
  RETURN v_id;
END;
$$;
REVOKE ALL ON FUNCTION public.platform_issue_invoice(JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.platform_issue_invoice(JSONB) TO authenticated;

-- 수정 (금액·기한·메모). 입금이 있으면 합계를 입금액보다 작게 못 바꿈
CREATE OR REPLACE FUNCTION public.platform_update_invoice(p_id UUID, p JSONB)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  i public.org_invoices;
  v_supply INT; v_vat INT; v_total INT;
BEGIN
  PERFORM public.lm_require_host();
  SELECT * INTO i FROM public.org_invoices WHERE id = p_id FOR UPDATE;
  IF NOT FOUND OR i.status = 'void' THEN RAISE EXCEPTION '수정할 수 없는 청구서입니다'; END IF;
  v_supply := COALESCE((p->>'supply')::INT, i.supply);
  v_vat := COALESCE((p->>'vat')::INT, i.vat);
  v_total := COALESCE((p->>'total')::INT, i.total);
  IF v_total <> v_supply + v_vat THEN RAISE EXCEPTION '금액이 맞지 않습니다 (공급가 + 부가세 = 합계)'; END IF;
  UPDATE public.org_invoices SET
    supply = v_supply, vat = v_vat, total = v_total,
    seats = COALESCE((p->>'seats')::INT, seats),
    unit_price = COALESCE((p->>'unit_price')::INT, unit_price),
    tier_name = COALESCE(left(p->>'tier_name', 60), tier_name),
    lines = COALESCE(CASE WHEN jsonb_typeof(p->'lines') = 'array' THEN p->'lines' END, lines),
    due_date = COALESCE((p->>'due_date')::DATE, due_date),
    memo = CASE WHEN p ? 'memo' THEN left(p->>'memo', 500) ELSE memo END,
    updated_at = now()
  WHERE id = p_id;
  PERFORM public.lm_billing_event(i.org_id, 'invoice_updated', jsonb_build_object('invoice_id', p_id, 'total', v_total));
  RETURN public.lm_recalc_invoice(p_id);
END;
$$;
REVOKE ALL ON FUNCTION public.platform_update_invoice(UUID, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.platform_update_invoice(UUID, JSONB) TO authenticated;

CREATE OR REPLACE FUNCTION public.platform_void_invoice(p_id UUID, p_reason TEXT)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE i public.org_invoices;
BEGIN
  PERFORM public.lm_require_host();
  SELECT * INTO i FROM public.org_invoices WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION '청구서를 찾을 수 없습니다'; END IF;
  IF EXISTS (SELECT 1 FROM public.org_payments WHERE invoice_id = p_id) THEN
    RAISE EXCEPTION '입금 기록이 있는 청구서는 취소할 수 없습니다 (입금 기록을 먼저 지우세요)';
  END IF;
  UPDATE public.org_invoices SET status = 'void', void_reason = left(COALESCE(p_reason, ''), 300), updated_at = now() WHERE id = p_id;
  PERFORM public.lm_billing_event(i.org_id, 'invoice_void', jsonb_build_object('invoice_id', p_id, 'reason', p_reason));
END;
$$;
REVOKE ALL ON FUNCTION public.platform_void_invoice(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.platform_void_invoice(UUID, TEXT) TO authenticated;

CREATE OR REPLACE FUNCTION public.platform_record_payment(p_invoice UUID, p_amount INT, p_paid_at DATE, p_depositor TEXT DEFAULT NULL, p_note TEXT DEFAULT NULL)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE i public.org_invoices; v_r JSONB;
BEGIN
  PERFORM public.lm_require_host();
  SELECT * INTO i FROM public.org_invoices WHERE id = p_invoice;
  IF NOT FOUND OR i.status = 'void' THEN RAISE EXCEPTION '입금을 기록할 수 없는 청구서입니다'; END IF;
  IF p_amount IS NULL OR p_amount <= 0 OR p_amount > 100000000 THEN RAISE EXCEPTION '입금액을 확인해 주세요'; END IF;
  INSERT INTO public.org_payments (invoice_id, org_id, amount, paid_at, depositor_name, note, recorded_by)
  VALUES (p_invoice, i.org_id, p_amount, COALESCE(p_paid_at, public.lm_kst_today()), left(p_depositor, 60), left(p_note, 300), auth.uid());
  v_r := public.lm_recalc_invoice(p_invoice);
  PERFORM public.lm_billing_event(i.org_id, 'payment_recorded', jsonb_build_object('invoice_id', p_invoice, 'amount', p_amount, 'status', v_r->>'status'));
  RETURN v_r;
END;
$$;
REVOKE ALL ON FUNCTION public.platform_record_payment(UUID, INT, DATE, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.platform_record_payment(UUID, INT, DATE, TEXT, TEXT) TO authenticated;

CREATE OR REPLACE FUNCTION public.platform_delete_payment(p_payment UUID)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_inv UUID; v_org UUID; v_amt INT;
BEGIN
  PERFORM public.lm_require_host();
  DELETE FROM public.org_payments WHERE id = p_payment RETURNING invoice_id, org_id, amount INTO v_inv, v_org, v_amt;
  IF v_inv IS NULL THEN RAISE EXCEPTION '입금 기록을 찾을 수 없습니다'; END IF;
  PERFORM public.lm_billing_event(v_org, 'payment_deleted', jsonb_build_object('invoice_id', v_inv, 'amount', v_amt));
  RETURN public.lm_recalc_invoice(v_inv);
END;
$$;
REVOKE ALL ON FUNCTION public.platform_delete_payment(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.platform_delete_payment(UUID) TO authenticated;

CREATE OR REPLACE FUNCTION public.platform_set_tax_invoice(p_invoice UUID, p_no TEXT, p_issued_at DATE DEFAULT NULL)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_org UUID;
BEGIN
  PERFORM public.lm_require_host();
  UPDATE public.org_invoices SET tax_invoice_no = NULLIF(left(trim(COALESCE(p_no, '')), 40), ''),
         tax_invoice_issued_at = CASE WHEN NULLIF(trim(COALESCE(p_no, '')), '') IS NULL THEN NULL ELSE COALESCE(p_issued_at, public.lm_kst_today()) END,
         updated_at = now()
   WHERE id = p_invoice RETURNING org_id INTO v_org;
  IF v_org IS NULL THEN RAISE EXCEPTION '청구서를 찾을 수 없습니다'; END IF;
  PERFORM public.lm_billing_event(v_org, 'tax_invoice_set', jsonb_build_object('invoice_id', p_invoice));
END;
$$;
REVOKE ALL ON FUNCTION public.platform_set_tax_invoice(UUID, TEXT, DATE) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.platform_set_tax_invoice(UUID, TEXT, DATE) TO authenticated;

-- 미납으로 사용 중지 (자동 아님, HOST 버튼)
CREATE OR REPLACE FUNCTION public.platform_suspend_unpaid(p_org UUID, p_note TEXT DEFAULT NULL)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_perm JSONB;
BEGIN
  PERFORM public.lm_require_host();
  IF p_org = '00000000-0000-0000-0000-000000000001'::uuid THEN RAISE EXCEPTION '본사는 중지할 수 없습니다'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.org_invoices WHERE org_id = p_org AND status IN ('issued', 'partial')) THEN
    RAISE EXCEPTION '미납 청구서가 없는 회사입니다';
  END IF;
  v_perm := public.lm_org_permissions(p_org) || jsonb_build_object('suspendedReason', 'unpaid', 'suspendedAt', now());
  PERFORM public.lm_billing_write_perm(p_org, v_perm, 'suspended');
  PERFORM public.lm_billing_event(p_org, 'suspended_unpaid', jsonb_build_object('note', p_note));
END;
$$;
REVOKE ALL ON FUNCTION public.platform_suspend_unpaid(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.platform_suspend_unpaid(UUID, TEXT) TO authenticated;

-- ---------------------------------------------------------------
-- 고객사 (대표·Tier3)
-- ---------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_my_billing()
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE v_org UUID := public.current_org_id();
BEGIN
  IF v_org IS NULL OR NOT public.lm_is_owner_or_tier3() THEN
    RAISE EXCEPTION '대표·총괄만 볼 수 있습니다' USING ERRCODE = '42501';
  END IF;
  RETURN jsonb_build_object(
    'invoices', COALESCE((SELECT jsonb_agg(public.lm_invoice_json(i) - 'created_by' - 'void_reason' ORDER BY i.billing_month DESC)
                          FROM public.org_invoices i WHERE i.org_id = v_org AND i.status <> 'void'), '[]'::jsonb),
    'events', COALESCE((SELECT jsonb_agg(jsonb_build_object('event', e.event, 'detail', e.detail, 'created_at', e.created_at) ORDER BY e.created_at DESC)
                        FROM (SELECT * FROM public.org_billing_events WHERE org_id = v_org
                              AND event IN ('invoice_issued', 'payment_recorded', 'suspended_unpaid', 'reactivated', 'trial_converted', 'tax_invoice_set')
                              ORDER BY created_at DESC LIMIT 50) e), '[]'::jsonb)
  );
END;
$$;
REVOKE ALL ON FUNCTION public.get_my_billing() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_billing() TO authenticated;

-- 배너용: 아직 다 안 낸 청구서 중 가장 오래된 것 (없으면 null)
CREATE OR REPLACE FUNCTION public.get_my_billing_notice()
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE v_org UUID := public.current_org_id(); v JSONB;
BEGIN
  IF v_org IS NULL OR NOT public.lm_is_owner_or_tier3() THEN RETURN NULL; END IF;
  SELECT jsonb_build_object('invoice_id', i.id, 'billing_month', i.billing_month, 'total', i.total, 'paid_amount', i.paid_amount,
           'due_date', i.due_date, 'status', i.status,
           'overdue_days', GREATEST(public.lm_kst_today() - i.due_date, 0))
    INTO v
  FROM public.org_invoices i
  WHERE i.org_id = v_org AND i.status IN ('issued', 'partial')
  ORDER BY i.due_date LIMIT 1;
  RETURN v;
END;
$$;
REVOKE ALL ON FUNCTION public.get_my_billing_notice() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_billing_notice() TO authenticated;

-- 로그인 막힌 이유에 'unpaid' 추가 (059 함수 교체, 반환 모양 같음)
CREATE OR REPLACE FUNCTION public.get_my_org_block_reason()
RETURNS TABLE (org_name TEXT, org_status TEXT, member_status TEXT, reason TEXT, trial_expires_at TIMESTAMPTZ)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT o.name, o.status, m.status,
         CASE
           WHEN m.status <> 'active' THEN 'member_disabled'
           WHEN o.status <> 'active' AND public.lm_org_permissions(o.id)->>'suspendedReason' = 'trial_expired' THEN 'trial_expired'
           WHEN o.status <> 'active' AND public.lm_org_permissions(o.id)->>'suspendedReason' = 'unpaid' THEN 'unpaid'
           WHEN o.status <> 'active' THEN 'org_suspended'
         END,
         public.lm_trial_expires_at(public.lm_org_permissions(o.id))
  FROM public.org_members m
  JOIN public.organizations o ON o.id = m.org_id
  WHERE m.user_id = auth.uid()
    AND (m.status <> 'active' OR o.status <> 'active')
  ORDER BY m.created_at
  LIMIT 1
$$;
REVOKE ALL ON FUNCTION public.get_my_org_block_reason() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_org_block_reason() TO authenticated;

-- HOST가 [재개]를 누르면 미납 사유도 지운다 (안 지우면 화면에 '미납 중지'로 남음)
CREATE OR REPLACE FUNCTION public.set_organization_status(p_org_id UUID, p_status TEXT)
RETURNS BOOLEAN LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_perm JSONB;
BEGIN
  IF NOT public.is_platform_admin() THEN RAISE EXCEPTION '플랫폼 관리자만 바꿀 수 있습니다'; END IF;
  IF p_status NOT IN ('active', 'suspended') THEN RAISE EXCEPTION '잘못된 상태'; END IF;
  IF p_org_id = '00000000-0000-0000-0000-000000000001'::uuid THEN RAISE EXCEPTION '본사는 중지할 수 없습니다'; END IF;
  IF p_status = 'active' THEN
    v_perm := public.lm_org_permissions(p_org_id);
    IF v_perm->>'suspendedReason' = 'unpaid' THEN
      PERFORM public.lm_billing_write_perm(p_org_id, v_perm - 'suspendedReason' - 'suspendedAt', NULL);
      PERFORM public.lm_billing_event(p_org_id, 'reactivated', jsonb_build_object('reason', 'host'));
    END IF;
  END IF;
  UPDATE public.organizations SET status = p_status WHERE id = p_org_id;
  RETURN FOUND;
END;
$$;

-- 운영 점검(072)에 합쳐지는 추가 점검: 납부 기한 지난 청구서
CREATE OR REPLACE FUNCTION public.lm_ops_extra_checks()
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE v_p JSONB := '[]'::jsonb; r RECORD;
BEGIN
  FOR r IN
    SELECT i.id, i.org_id, o.name, i.billing_month, i.total - i.paid_amount AS due, public.lm_kst_today() - i.due_date AS days
    FROM public.org_invoices i JOIN public.organizations o ON o.id = i.org_id
    WHERE i.status IN ('issued', 'partial') AND i.due_date < public.lm_kst_today()
  LOOP
    v_p := v_p || jsonb_build_object('key', 'invoice_overdue:' || r.id, 'category', 'billing', 'severity', 'warn', 'org_id', r.org_id,
      'title', '이용료 미납: ' || r.name,
      'detail', format('%s분 ₩%s · 기한 %s일 지남%s', r.billing_month, to_char(r.due, 'FM999,999,999'), r.days,
                       CASE WHEN r.days >= 7 THEN ' → 사용 중지 대상' ELSE '' END));
  END LOOP;
  RETURN jsonb_build_object('problems', v_p, 'categories', jsonb_build_object('billing', jsonb_array_length(v_p) = 0));
END;
$$;
REVOKE ALL ON FUNCTION public.lm_ops_extra_checks() FROM PUBLIC, anon, authenticated;

COMMIT;
