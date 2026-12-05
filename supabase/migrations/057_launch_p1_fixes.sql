-- =============================================
-- Migration: 057_launch_p1_fixes
-- 작성: 2026-12-06 [KIRO]
-- 목적 (오픈 체크리스트 v2 남은 P1):
--   1) 녹음 만료일을 회사 보관 기간 설정(org_recording_settings.retention_days)으로 계산 (예전: 무조건 통화일+180일)
--      + 회사가 보관 기간을 바꾸면 아직 지워지지 않은 녹음의 만료일도 다시 계산
--   2) 15분 넘게 'processing'으로 굳은 녹음 AI 정리를 'failed'로 돌려 다시 시도할 수 있게 (pg_cron 10분마다)
--   3) 리드 메모 동시 저장: 상담원 화면이 오래된 메모 목록으로 저장해 막 들어온 AI 통화 메모(rec-…)가 지워지지 않게 보존
--   4) 월간 근태 집계 RPC 오류 수정 (없는 칸 a.status → 출근 기록 clock_in_at, 기간 끝은 미포함)
--   5) 가입 신청 2단계(사업자번호·세금계산서 메일) 저장 RPC (비로그인 신청자도 신청 ID + 이메일로만)
-- 선행: 055, 056. 재실행 안전.
-- =============================================
BEGIN;

-- ---------------------------------------------
-- 1. 녹음 만료일 = 통화일 + 회사 보관 기간
-- ---------------------------------------------
CREATE OR REPLACE FUNCTION public.set_recording_expiration()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_days INT;
BEGIN
  IF NEW.expires_at IS NULL THEN
    SELECT s.retention_days INTO v_days FROM public.org_recording_settings s WHERE s.org_id = NEW.org_id;
    NEW.expires_at := COALESCE(NEW.call_started_at, now()) + make_interval(days => COALESCE(v_days, 180));
  END IF;
  IF NEW.storage_kind IS NULL THEN
    NEW.storage_kind := 'supabase';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.lm_recalc_recording_expiry()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.retention_days IS DISTINCT FROM OLD.retention_days THEN
    UPDATE public.call_recordings r
    SET expires_at = COALESCE(r.call_started_at, r.created_at) + make_interval(days => NEW.retention_days)
    WHERE r.org_id = NEW.org_id
      AND r.audio_deleted_at IS NULL
      AND r.storage_kind = 'supabase';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_recalc_recording_expiry ON public.org_recording_settings;
CREATE TRIGGER trg_recalc_recording_expiry AFTER UPDATE OF retention_days ON public.org_recording_settings
  FOR EACH ROW EXECUTE FUNCTION public.lm_recalc_recording_expiry();

-- ---------------------------------------------
-- 2. 굳은 AI 정리 복구 함수 (cron은 아래에서 등록)
-- ---------------------------------------------
CREATE OR REPLACE FUNCTION public.lm_reset_stale_recording_analysis()
RETURNS INT LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_n INT;
BEGIN
  UPDATE public.call_recordings
  SET status = 'failed',
      error = 'AI 정리 시간 초과 — 리드 상세 "통화 녹음·AI"에서 다시 정리할 수 있습니다'
  WHERE status = 'processing'
    AND updated_at < now() - interval '15 minutes';
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.lm_reset_stale_recording_analysis() FROM PUBLIC, anon, authenticated;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.unschedule(jobid) FROM cron.job WHERE jobname = 'lm-recording-stale-reset';
    PERFORM cron.schedule('lm-recording-stale-reset', '*/10 * * * *', 'SELECT public.lm_reset_stale_recording_analysis()');
  END IF;
END $$;

-- ---------------------------------------------
-- 3. AI 통화 메모 보존 (사용자 저장이 최근 15분 안에 생긴 rec-… 메모를 빠뜨리면 다시 붙인다)
--    서버(서비스 키, recording-analyze)는 항상 최신 목록을 읽고 쓰므로 검사하지 않는다.
--    한계: 상담원이 AI 메모를 생긴 지 15분 안에 직접 지우면 다시 나타난다 (15분 뒤에는 지워진다).
-- ---------------------------------------------
CREATE OR REPLACE FUNCTION public.lm_preserve_ai_memos()
RETURNS TRIGGER LANGUAGE plpgsql SET search_path = public AS $$
DECLARE
  v_missing JSONB;
BEGIN
  IF auth.uid() IS NULL THEN RETURN NEW; END IF;
  IF NEW.special_memo IS NOT DISTINCT FROM OLD.special_memo THEN RETURN NEW; END IF;
  IF jsonb_typeof(OLD.special_memo) IS DISTINCT FROM 'array' OR jsonb_typeof(NEW.special_memo) IS DISTINCT FROM 'array' THEN
    RETURN NEW;
  END IF;
  SELECT COALESCE(jsonb_agg(o), '[]'::jsonb) INTO v_missing
  FROM jsonb_array_elements(OLD.special_memo) o
  WHERE COALESCE(o->>'id', '') LIKE 'rec-%'
    AND COALESCE(o->>'createdAt', '') ~ '^\d{4}-\d{2}-\d{2}T'
    AND (o->>'createdAt')::timestamptz > now() - interval '15 minutes'
    AND NOT EXISTS (
      SELECT 1 FROM jsonb_array_elements(NEW.special_memo) x WHERE x->>'id' = o->>'id'
    );
  IF jsonb_array_length(v_missing) > 0 THEN
    NEW.special_memo := v_missing || NEW.special_memo;
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_preserve_ai_memos ON public.cases;
CREATE TRIGGER trg_preserve_ai_memos BEFORE UPDATE OF special_memo ON public.cases
  FOR EACH ROW EXECUTE FUNCTION public.lm_preserve_ai_memos();

-- ---------------------------------------------
-- 4. 월간 근태 집계 (054 함수가 없는 칸 a.status를 써서 항상 실패 → 웹이 폴백으로 1,000건씩 조회하던 것)
--    웹(hr.ts)은 p_end에 다음 달 1일을 넘긴다 → 미포함(<)
-- ---------------------------------------------
CREATE OR REPLACE FUNCTION public.get_monthly_attendance_summary(p_start DATE, p_end DATE)
RETURNS TABLE(user_id UUID, attended_days BIGINT)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_org UUID := public.current_org_id();
  v_me UUID := auth.uid();
  v_admin BOOLEAN := public.is_org_admin();
BEGIN
  IF v_org IS NULL OR v_me IS NULL THEN
    RETURN;
  END IF;
  RETURN QUERY
  SELECT a.user_id, COUNT(DISTINCT a.work_date)::BIGINT
  FROM public.agent_attendance_logs a
  WHERE a.org_id = v_org
    AND a.work_date >= p_start
    AND a.work_date < p_end
    AND a.clock_in_at IS NOT NULL
    AND (v_admin OR a.user_id = v_me)
  GROUP BY a.user_id;
END;
$$;

-- ---------------------------------------------
-- 5. 가입 신청 2단계: 세금계산서 정보 저장 (신청 후 하루 안, 대기 상태, 신청 ID + 대표 이메일 일치)
-- ---------------------------------------------
CREATE OR REPLACE FUNCTION public.update_org_application_tax_info(
  p_application_id UUID, p_owner_email TEXT, p_business_number TEXT, p_tax_invoice_email TEXT, p_business_address TEXT DEFAULT NULL
) RETURNS BOOLEAN LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  UPDATE public.org_applications
  SET business_number = NULLIF(left(regexp_replace(COALESCE(p_business_number, ''), '[^0-9-]', '', 'g'), 20), ''),
      tax_invoice_email = NULLIF(left(lower(trim(COALESCE(p_tax_invoice_email, ''))), 200), ''),
      business_address = COALESCE(NULLIF(left(trim(COALESCE(p_business_address, '')), 300), ''), business_address)
  WHERE id = p_application_id
    AND lower(owner_email) = lower(trim(COALESCE(p_owner_email, '')))
    AND status = 'pending'
    AND created_at > now() - interval '1 day';
  RETURN FOUND;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.update_org_application_tax_info(UUID, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.update_org_application_tax_info(UUID, TEXT, TEXT, TEXT, TEXT) TO anon, authenticated;

COMMIT;
