-- =============================================
-- Migration: 059_trial_14d_auto_suspend
-- 작성: 2026-12-07 [KIRO] (대표님 결정 D5: 체험 14일 · 만료 시 자동 사용 중지 · HOST가 1주씩 연장)
-- 규칙:
--   - 체험 = organizations.feature_permissions.trialExpiresAt 이 있는 회사. 값이 없으면 정기 구독(만료 없음).
--   - trialExpiresAt 이 지나면 매시 정각(pg_cron) 회사 status='suspended', 사유 suspendedReason='trial_expired' 기록.
--     → current_org_id() 가 null 이 되어 그 회사 사용자는 데이터 접근이 막힌다 (데이터는 그대로 보존).
--   - 본사(HQ)는 대상 아님. HOST가 직접 중지한 회사(사유 없음)는 체험 연장으로 다시 켜지지 않는다.
--   - HOST(플랫폼 관리자)만 platform_extend_trial(회사, 주 수)로 1주씩 연장 → 체험 만료로 중지된 회사는 즉시 다시 사용 가능.
--   - HOST가 권한 설정에서 정기 구독으로 바꾸거나(trialExpiresAt 삭제) 만료일을 미래로 바꿔도 같은 방식으로 다시 사용 가능.
--   - 로그인 때 막힌 이유를 보여주기 위한 get_my_org_block_reason().
-- 선행: 054(set_org_feature_permissions), 055(organizations 보호 칸 트리거).
-- =============================================
BEGIN;

-- 체험 만료일 읽기 (없거나 잘못된 값이면 NULL)
CREATE OR REPLACE FUNCTION public.lm_trial_expires_at(p_perm JSONB)
RETURNS TIMESTAMPTZ LANGUAGE plpgsql IMMUTABLE SET search_path = public AS $$
BEGIN
  IF p_perm IS NULL OR COALESCE(p_perm->>'trialExpiresAt', '') = '' THEN RETURN NULL; END IF;
  RETURN (p_perm->>'trialExpiresAt')::timestamptz;
EXCEPTION WHEN others THEN
  RETURN NULL;
END;
$$;

-- 회사 라이선스 현재값 (organizations 칸 + settings 사본 합침)
CREATE OR REPLACE FUNCTION public.lm_org_permissions(p_org_id UUID)
RETURNS JSONB LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT COALESCE(o.feature_permissions, '{}'::jsonb)
         || CASE WHEN jsonb_typeof(s.value) = 'object' THEN s.value ELSE '{}'::jsonb END
  FROM public.organizations o
  LEFT JOIN public.settings s ON s.org_id = o.id AND s.key = 'feature_permissions'
  WHERE o.id = p_org_id
$$;
REVOKE EXECUTE ON FUNCTION public.lm_org_permissions(UUID) FROM PUBLIC, anon, authenticated;

-- 회사 라이선스 저장 (두 곳) + 체험 상태에 맞춰 사용 상태 정리
--  - 체험 만료로 중지된 회사인데 이제 체험이 유효(미래)하거나 정기 구독이면 → active, 사유 삭제
CREATE OR REPLACE FUNCTION public.lm_write_org_permissions(p_org_id UUID, p_perm JSONB)
RETURNS BOOLEAN LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_old JSONB := public.lm_org_permissions(p_org_id);
  v_status TEXT;
  v_perm JSONB := COALESCE(p_perm, '{}'::jsonb);
  v_exp TIMESTAMPTZ := public.lm_trial_expires_at(v_perm);
  v_reactivate BOOLEAN := false;
BEGIN
  SELECT status INTO v_status FROM public.organizations WHERE id = p_org_id;
  IF v_status IS NULL THEN RAISE EXCEPTION '회사를 찾을 수 없습니다'; END IF;

  -- 화면에서 저장할 때 사유 칸이 빠져도 기존 사유는 유지 (HOST 직접 중지와 체험 만료 중지를 구분하기 위해)
  IF NOT (v_perm ? 'suspendedReason') AND (v_old ? 'suspendedReason') THEN
    v_perm := v_perm || jsonb_build_object('suspendedReason', v_old->'suspendedReason', 'suspendedAt', v_old->'suspendedAt');
  END IF;

  IF v_status = 'suspended' AND v_perm->>'suspendedReason' = 'trial_expired' AND (v_exp IS NULL OR v_exp > now()) THEN
    v_perm := v_perm - 'suspendedReason' - 'suspendedAt';
    v_reactivate := true;
  END IF;

  UPDATE public.organizations
  SET feature_permissions = v_perm,
      status = CASE WHEN v_reactivate THEN 'active' ELSE status END
  WHERE id = p_org_id;
  INSERT INTO public.settings (org_id, key, value)
  VALUES (p_org_id, 'feature_permissions', v_perm)
  ON CONFLICT (org_id, key) DO UPDATE SET value = EXCLUDED.value, updated_at = now();
  RETURN v_reactivate;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.lm_write_org_permissions(UUID, JSONB) FROM PUBLIC, anon, authenticated;

-- 054의 HOST 권한 저장 RPC: 위 공용 함수를 쓰도록 (권한 모달에서 "정기 구독 전환"·만료일 변경 시 자동 재개)
CREATE OR REPLACE FUNCTION public.set_org_feature_permissions(p_org_id UUID, p_permissions JSONB)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT public.is_platform_admin() THEN
    RAISE EXCEPTION '플랫폼 관리자만 권한을 변경할 수 있습니다' USING ERRCODE = '42501';
  END IF;
  PERFORM public.lm_write_org_permissions(p_org_id, p_permissions);
END;
$$;

-- ---------------------------------------------
-- 1. 체험 만료 회사 자동 사용 중지 (cron 매시 정각)
-- ---------------------------------------------
CREATE OR REPLACE FUNCTION public.lm_suspend_expired_trials()
RETURNS INT LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  r RECORD;
  v_perm JSONB;
  v_n INT := 0;
BEGIN
  FOR r IN
    SELECT o.id FROM public.organizations o
    WHERE o.id <> '00000000-0000-0000-0000-000000000001' AND o.status = 'active'
  LOOP
    v_perm := public.lm_org_permissions(r.id);
    IF public.lm_trial_expires_at(v_perm) IS NOT NULL AND public.lm_trial_expires_at(v_perm) <= now() THEN
      v_perm := v_perm || jsonb_build_object('suspendedReason', 'trial_expired', 'suspendedAt', now());
      UPDATE public.organizations SET feature_permissions = v_perm, status = 'suspended' WHERE id = r.id;
      INSERT INTO public.settings (org_id, key, value) VALUES (r.id, 'feature_permissions', v_perm)
      ON CONFLICT (org_id, key) DO UPDATE SET value = EXCLUDED.value, updated_at = now();
      v_n := v_n + 1;
    END IF;
  END LOOP;
  RETURN v_n;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.lm_suspend_expired_trials() FROM PUBLIC, anon, authenticated;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.unschedule(jobid) FROM cron.job WHERE jobname = 'lm-trial-expiry';
    PERFORM cron.schedule('lm-trial-expiry', '0 * * * *', 'SELECT public.lm_suspend_expired_trials()');
  END IF;
END $$;

-- ---------------------------------------------
-- 2. HOST 전용: 체험 N주 연장 (기본 1주). 이미 만료됐으면 "지금"부터 연장.
-- ---------------------------------------------
CREATE OR REPLACE FUNCTION public.platform_extend_trial(p_org_id UUID, p_weeks INT DEFAULT 1)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_perm JSONB;
  v_new TIMESTAMPTZ;
  v_reactivated BOOLEAN;
BEGIN
  IF NOT public.is_platform_admin() THEN
    RAISE EXCEPTION '플랫폼 관리자만 체험 기간을 연장할 수 있습니다' USING ERRCODE = '42501';
  END IF;
  IF p_weeks IS NULL OR p_weeks < 1 OR p_weeks > 12 THEN
    RAISE EXCEPTION '연장은 1~12주 단위로 할 수 있습니다';
  END IF;
  v_perm := public.lm_org_permissions(p_org_id);
  IF v_perm IS NULL THEN RAISE EXCEPTION '회사를 찾을 수 없습니다'; END IF;

  v_new := GREATEST(COALESCE(public.lm_trial_expires_at(v_perm), now()), now()) + make_interval(days => 7 * p_weeks);
  v_perm := v_perm || jsonb_build_object('trialExpiresAt', to_char(v_new AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'));
  v_reactivated := public.lm_write_org_permissions(p_org_id, v_perm);
  RETURN jsonb_build_object('trialExpiresAt', v_new, 'reactivated', v_reactivated);
END;
$$;
REVOKE EXECUTE ON FUNCTION public.platform_extend_trial(UUID, INT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.platform_extend_trial(UUID, INT) TO authenticated;

-- ---------------------------------------------
-- 3. 로그인 사용자: 내 회사가 막힌 이유 (막힌 경우에만 행 반환)
-- ---------------------------------------------
CREATE OR REPLACE FUNCTION public.get_my_org_block_reason()
RETURNS TABLE (org_name TEXT, org_status TEXT, member_status TEXT, reason TEXT, trial_expires_at TIMESTAMPTZ)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT o.name, o.status, m.status,
         CASE
           WHEN m.status <> 'active' THEN 'member_disabled'
           WHEN o.status <> 'active' AND public.lm_org_permissions(o.id)->>'suspendedReason' = 'trial_expired' THEN 'trial_expired'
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
REVOKE EXECUTE ON FUNCTION public.get_my_org_block_reason() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_org_block_reason() TO authenticated;

COMMIT;
