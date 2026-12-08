-- ==============================================================================
-- Migration: 069_prevent_duplicate_org_application
-- 작성: 2026-12-08 [AGY]
-- 목적:
--   1) 같은 이메일(owner_email)로 승인 대기(pending) 또는 이미 승인 완료(approved)된
--      신규 회사 가입 신청이 중복 접수되지 않도록 DB 트리거 + 부분 유니크 인덱스로 차단
--   2) 기존 중복 pending 행이 있을 경우 최신 1건만 남기고 자동 정리 후 인덱스 생성
-- ==============================================================================

BEGIN;

-- 1. 기존 중복 pending 행 정리 (가장 최근 1건 제외하고 rejected 처리)
WITH ranked AS (
  SELECT id,
         ROW_NUMBER() OVER (PARTITION BY lower(owner_email) ORDER BY created_at DESC, id DESC) AS rn
  FROM public.org_applications
  WHERE status = 'pending'
)
UPDATE public.org_applications a
SET status = 'rejected',
    memo = COALESCE(NULLIF(a.memo, ''), '') || CASE WHEN COALESCE(a.memo, '') <> '' THEN ' / ' ELSE '' END || '[시스템] 동일 이메일 중복 신청 자동 정리'
FROM ranked r
WHERE a.id = r.id
  AND r.rn > 1;

-- 2. 동일 이메일 pending 중복 방지 부분 유니크 인덱스
CREATE UNIQUE INDEX IF NOT EXISTS uq_org_applications_pending_email
  ON public.org_applications (lower(owner_email))
  WHERE status = 'pending';

-- 3. 가입 신청 INSERT 가드 트리거 함수 보강
CREATE OR REPLACE FUNCTION public.lm_guard_org_application_insert()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF char_length(COALESCE(NEW.company_name, '')) NOT BETWEEN 1 AND 100
     OR char_length(COALESCE(NEW.owner_email, '')) NOT BETWEEN 3 AND 200
     OR char_length(COALESCE(NEW.memo, '')) > 2000
     OR char_length(COALESCE(NEW.terms_agreed_user_agent, '')) > 500 THEN
    RAISE EXCEPTION '입력값이 너무 깁니다' USING ERRCODE = '22001';
  END IF;

  -- 동일 이메일 승인 대기(pending) 중복 차단
  IF EXISTS (
    SELECT 1 FROM public.org_applications a
    WHERE lower(a.owner_email) = lower(NEW.owner_email)
      AND a.status = 'pending'
  ) THEN
    RAISE EXCEPTION '이미 해당 이메일로 가입 신청이 접수되어 승인 대기 중입니다.' USING ERRCODE = 'P0001';
  END IF;

  -- 동일 이메일 이미 승인 완료(approved) 차단
  IF EXISTS (
    SELECT 1 FROM public.org_applications a
    WHERE lower(a.owner_email) = lower(NEW.owner_email)
      AND a.status = 'approved'
  ) THEN
    RAISE EXCEPTION '이미 가입 승인이 완료된 이메일입니다. 로그인 후 이용해 주세요.' USING ERRCODE = 'P0001';
  END IF;

  -- 하루 최대 신청 횟수(반려 후 재신청 포함) 제한 (스팸 방지)
  IF NOT public.is_platform_admin() AND (
    SELECT count(*) FROM public.org_applications a
    WHERE lower(a.owner_email) = lower(NEW.owner_email)
      AND a.created_at > now() - interval '1 day'
  ) >= 5 THEN
    RAISE EXCEPTION '같은 이메일로 하루에 신청할 수 있는 횟수를 넘었습니다' USING ERRCODE = 'P0001';
  END IF;

  NEW.status := 'pending';
  NEW.payment_status := 'pending';
  NEW.approved_at := NULL;
  NEW.approved_by := NULL;
  NEW.created_org_id := NULL;
  NEW.paid_amount := 0;
  NEW.paid_at := NULL;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_org_application_insert ON public.org_applications;
CREATE TRIGGER trg_guard_org_application_insert
  BEFORE INSERT ON public.org_applications
  FOR EACH ROW EXECUTE FUNCTION public.lm_guard_org_application_insert();

COMMIT;
