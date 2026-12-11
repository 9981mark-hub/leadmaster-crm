-- =============================================
-- Migration: 076_lifecycle_cron_and_hq_ads_sheet
-- 작성: 2026-12-11 [KIRO]
-- 1) 리드 수명주기 자동 정리를 매일 새벽 자동 실행 (cron lm-lifecycle-cleanup, 04:30 KST)
--    - "정책 저장"을 한 회사(org_lifecycle_policies 줄이 있는 회사)만. 저장 안 한 회사는 지금처럼 수동 실행만.
--      (기본값으로 모든 회사에 돌리면 본사 리드 952건이 한꺼번에 보관됨 → 하지 않음)
--    - 기존 run_auto_lifecycle_cleanup()(관리자 [지금 즉시 실행])과 같은 규칙. 상태 '계약 완료' + 단계 확장 이름도 포함.
-- 2) X-18: 웹 기본 토스 광고 시트 주소를 없앤 대신, 본사 settings 에 본사 시트 주소를 저장 (본사 자동 동기화 유지)
-- 여러 번 실행해도 된다.
-- =============================================

BEGIN;

CREATE OR REPLACE FUNCTION public.lm_lifecycle_cleanup_org(p_org UUID)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_policy public.org_lifecycle_policies;
  v_c INT := 0; v_s INT := 0; v_t INT := 0;
BEGIN
  SELECT * INTO v_policy FROM public.org_lifecycle_policies WHERE org_id = p_org;
  IF NOT FOUND THEN RETURN jsonb_build_object('org_id', p_org, 'skipped', 'no_policy'); END IF;

  IF v_policy.auto_archive_contract THEN
    UPDATE public.cases SET is_archived = true, archived_at = now(), archived_reason = 'auto_contract', archived_by = NULL, updated_at = now()
     WHERE org_id = p_org AND is_archived = false AND deleted_at IS NULL AND status = '계약 완료'
       AND updated_at < now() - make_interval(days => GREATEST(COALESCE(v_policy.contract_grace_days, 7), 1));
    GET DIAGNOSTICS v_c = ROW_COUNT;
  END IF;
  IF v_policy.auto_archive_stale THEN
    UPDATE public.cases SET is_archived = true, archived_at = now(), archived_reason = 'auto_stale', archived_by = NULL, updated_at = now()
     WHERE org_id = p_org AND is_archived = false AND deleted_at IS NULL AND status NOT IN ('계약 완료')
       AND updated_at < now() - make_interval(days => GREATEST(COALESCE(v_policy.stale_days, 45), 7));
    GET DIAGNOSTICS v_s = ROW_COUNT;
  END IF;
  IF v_policy.auto_trash_invalid THEN
    UPDATE public.cases SET deleted_at = now(), updated_at = now()
     WHERE org_id = p_org AND deleted_at IS NULL AND status IN ('결번', '수신거부', '잘못걸린전화');
    GET DIAGNOSTICS v_t = ROW_COUNT;
  END IF;
  RETURN jsonb_build_object('org_id', p_org, 'archived_contracts', v_c, 'archived_stale', v_s, 'trashed_invalid', v_t);
END;
$$;
REVOKE ALL ON FUNCTION public.lm_lifecycle_cleanup_org(UUID) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.lm_lifecycle_cleanup_all()
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE r RECORD; v JSONB := '[]'::jsonb;
BEGIN
  FOR r IN
    SELECT p.org_id FROM public.org_lifecycle_policies p
    JOIN public.organizations o ON o.id = p.org_id AND o.status = 'active'
  LOOP
    v := v || public.lm_lifecycle_cleanup_org(r.org_id);
  END LOOP;
  RETURN v;
END;
$$;
REVOKE ALL ON FUNCTION public.lm_lifecycle_cleanup_all() FROM PUBLIC, anon, authenticated;

DO $$
BEGIN
  PERFORM cron.unschedule(jobid) FROM cron.job WHERE jobname = 'lm-lifecycle-cleanup';
  PERFORM cron.schedule('lm-lifecycle-cleanup', '30 19 * * *', 'SELECT public.lm_lifecycle_cleanup_all()');  -- 04:30 KST
END
$$;

-- 본사 토스 광고 시트 주소 (웹 기본값을 없앴으므로 본사 설정에 저장)
INSERT INTO public.settings (org_id, key, value)
VALUES ('00000000-0000-0000-0000-000000000001', 'tossAdsSheetUrl',
        to_jsonb('https://docs.google.com/spreadsheets/d/1jk6fBnxqdgMHiM7B_3Ohld-1TdD022fJSQkmMRAQ1wo/edit?usp=sharing'::text))
ON CONFLICT (org_id, key) DO NOTHING;

COMMIT;
