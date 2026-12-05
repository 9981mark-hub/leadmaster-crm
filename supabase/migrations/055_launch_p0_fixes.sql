-- =============================================
-- Migration: 055_launch_p0_fixes
-- 작성: 2026-12-05 [KIRO]
-- 목적: 3개 회사·70명 오픈 전 P0/P1 결함 일괄 수정 (운영 실측 점검 결과, docs/private 체크리스트 v2)
--   1) 통화 녹음 업로드 복구: 버킷 상한 1바이트(018 잔존) → 50MB, storage INSERT 정책, call_recordings INSERT 권한·정책, md5 칼럼
--   2) 녹음 정리 RPC가 anon에게 열려 있던 것 차단 + SECURITY DEFINER search_path 고정
--   3) 가입 신청(anon) 상태값 위조 차단 + 입력 길이 제한
--   4) 직급 통제: 팀장이 대표 삭제 불가, Tier 권한을 DB에서도 적용(초대·정지·역할 변경·삭제)
--   5) 회사 관리자가 organizations.feature_permissions(좌석·체험)·status를 직접 바꾸지 못하게
--   6) 좌석 상한 우회(비활성 멤버 재활성화, 초대 행 되살리기) 차단
--   7) 오토콜: 수신거부(DNC) 번호 선점 제외, 30분 넘게 'locked'로 굳은 항목 복구, 다른 상담원 큐 선점 차단
--   8) 플랫폼 관리자용 회사 기본 설정 주입 RPC / 기능 권한 조회 RPC
--   9) 수동 회수용 "배정 후 연락 없음" 필터 RPC (자동 회수 cron과 같은 기준)
--  10) 실적·DB 품질 집계에 '1차/2차 입금완료' 포함 (constants.CONTRACT_COMPLETED_STATUSES와 일치)
--  11) 1:1 문의 작성자가 답변 칸을 고치지 못하게
-- 선행: 054. 재실행 안전(IF NOT EXISTS / CREATE OR REPLACE / DROP IF EXISTS).
-- =============================================
BEGIN;

-- ---------------------------------------------
-- 1. 통화 녹음 업로드 복구
-- ---------------------------------------------
UPDATE storage.buckets
SET public = false, file_size_limit = 52428800  -- 50MB (앱 get_recording_config.max_file_bytes와 같음)
WHERE id = 'call-recordings';

DROP POLICY IF EXISTS lm_call_rec_insert ON storage.objects;
CREATE POLICY lm_call_rec_insert ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'call-recordings'
    AND (storage.foldername(name))[1] = public.current_org_id()::text
    AND public.can_access_case((storage.foldername(name))[2])
  );

ALTER TABLE public.call_recordings ADD COLUMN IF NOT EXISTS md5 TEXT;  -- 앱이 원본 지문으로 보냄 (없으면 PGRST204)

GRANT INSERT ON public.call_recordings TO authenticated;
DROP POLICY IF EXISTS call_recordings_insert ON public.call_recordings;
CREATE POLICY call_recordings_insert ON public.call_recordings
  FOR INSERT TO authenticated
  WITH CHECK (
    org_id = public.current_org_id()
    AND user_id = auth.uid()
    AND public.can_access_case(case_id)
    AND storage_path LIKE (org_id::text || '/' || case_id || '/%')
    AND status IN ('uploaded', 'queued')
    AND summary IS NULL AND transcript IS NULL AND extracted IS NULL
  );

-- ---------------------------------------------
-- 2. 녹음 정리 RPC 잠금 + search_path 고정
-- ---------------------------------------------
REVOKE EXECUTE ON FUNCTION public.get_recordings_to_purge(INT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_recordings_to_purge(INT) TO service_role;
ALTER FUNCTION public.get_recordings_to_purge(INT) SET search_path = public;
ALTER FUNCTION public.set_recording_expiration() SET search_path = public;  -- 트리거 함수 (RPC로 호출 불가)

-- ---------------------------------------------
-- 3. 가입 신청: 상태값 위조 차단 + 길이 제한 + search_path
-- ---------------------------------------------
DROP POLICY IF EXISTS "Anyone can submit org applications" ON public.org_applications;
CREATE POLICY "Anyone can submit org applications" ON public.org_applications
  FOR INSERT TO anon, authenticated
  WITH CHECK (
    status = 'pending'
    AND COALESCE(payment_status, 'pending') = 'pending'
    AND COALESCE(paid_amount, 0) = 0
    AND approved_at IS NULL AND approved_by IS NULL AND created_org_id IS NULL AND paid_at IS NULL
    AND char_length(COALESCE(company_name, '')) BETWEEN 1 AND 100
    AND char_length(COALESCE(owner_email, '')) BETWEEN 3 AND 200
    AND char_length(COALESCE(memo, '')) <= 2000
  );

ALTER FUNCTION public.submit_org_application_with_terms(
  character varying, character varying, character varying, character varying, character varying, text,
  character varying, character varying, character varying, character varying, character varying, text
) SET search_path = public;

-- 같은 이메일로 하루 5건 넘게 신청하면 거부 (스팸 방지). 길이 제한은 위 정책과 같게
CREATE OR REPLACE FUNCTION public.lm_guard_org_application_insert()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF public.is_platform_admin() THEN RETURN NEW; END IF;
  IF char_length(COALESCE(NEW.company_name, '')) NOT BETWEEN 1 AND 100
     OR char_length(COALESCE(NEW.owner_email, '')) NOT BETWEEN 3 AND 200
     OR char_length(COALESCE(NEW.memo, '')) > 2000
     OR char_length(COALESCE(NEW.terms_agreed_user_agent, '')) > 500 THEN
    RAISE EXCEPTION '입력값이 너무 깁니다' USING ERRCODE = '22001';
  END IF;
  IF (SELECT count(*) FROM public.org_applications a
      WHERE lower(a.owner_email) = lower(NEW.owner_email) AND a.created_at > now() - interval '1 day') >= 5 THEN
    RAISE EXCEPTION '같은 이메일로 하루에 신청할 수 있는 횟수를 넘었습니다' USING ERRCODE = 'P0001';
  END IF;
  NEW.status := 'pending';
  NEW.payment_status := 'pending';
  NEW.approved_at := NULL; NEW.approved_by := NULL; NEW.created_org_id := NULL;
  NEW.paid_amount := 0; NEW.paid_at := NULL;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_guard_org_application_insert ON public.org_applications;
CREATE TRIGGER trg_guard_org_application_insert BEFORE INSERT ON public.org_applications
  FOR EACH ROW EXECUTE FUNCTION public.lm_guard_org_application_insert();

-- ---------------------------------------------
-- 4. 직급 통제
-- ---------------------------------------------
-- 지금 사용자가 관리자 권한 항목(team.<p_perm>)을 가졌는지. 대표·플랫폼 관리자·Tier 3 = 전부
CREATE OR REPLACE FUNCTION public.lm_admin_has(p_perm TEXT)
RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT public.is_platform_admin() OR COALESCE((
    SELECT m.role = 'owner' OR (
      m.role = 'admin' AND (
        (CASE WHEN (m.admin_permissions->>'tier') ~ '^[0-9]+$' THEN (m.admin_permissions->>'tier')::int ELSE 1 END) >= 3
        OR COALESCE(m.admin_permissions->'team'->>p_perm, 'false') = 'true'
      )
    )
    FROM public.org_members m
    WHERE m.user_id = auth.uid() AND m.org_id = public.current_org_id() AND m.status = 'active'
  ), false)
$$;
REVOKE EXECUTE ON FUNCTION public.lm_admin_has(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.lm_admin_has(TEXT) TO authenticated;

-- 지금 사용자가 대표이거나 Tier 3(총괄)인지
CREATE OR REPLACE FUNCTION public.lm_is_owner_or_tier3()
RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT public.is_platform_admin() OR COALESCE((
    SELECT m.role = 'owner' OR (m.role = 'admin' AND
      (CASE WHEN (m.admin_permissions->>'tier') ~ '^[0-9]+$' THEN (m.admin_permissions->>'tier')::int ELSE 1 END) >= 3)
    FROM public.org_members m
    WHERE m.user_id = auth.uid() AND m.org_id = public.current_org_id() AND m.status = 'active'
  ), false)
$$;
REVOKE EXECUTE ON FUNCTION public.lm_is_owner_or_tier3() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.lm_is_owner_or_tier3() TO authenticated;

-- 4-1. 멤버 삭제: 대표는 아무도 못 지움, 관리자 삭제는 대표·Tier3만, 상담원 삭제는 정지 권한(canDisableMembers) 필요
DROP POLICY IF EXISTS lm_org_members_admin_delete ON public.org_members;
CREATE POLICY lm_org_members_admin_delete ON public.org_members
  FOR DELETE TO authenticated
  USING (
    org_id = (SELECT public.current_org_id())
    AND (SELECT public.is_org_admin())
    AND user_id <> auth.uid()
    AND role <> 'owner'
    AND (
      (role = 'agent' AND public.lm_admin_has('canDisableMembers'))
      OR public.lm_is_owner_or_tier3()
    )
  );

-- 4-2. 초대: 초대 권한(canInviteMembers) 필요, 관리자 초대는 대표·Tier3만, 대표 초대는 대표만
DROP POLICY IF EXISTS lm_org_invites_admin_rw ON public.org_invites;
CREATE POLICY lm_org_invites_admin_rw ON public.org_invites
  FOR ALL TO authenticated
  USING (org_id = (SELECT public.current_org_id()) AND (SELECT public.is_org_admin()))
  WITH CHECK (
    org_id = (SELECT public.current_org_id())
    AND (SELECT public.is_org_admin())
    AND public.lm_admin_has('canInviteMembers')
    AND (role <> 'owner' OR (SELECT public.current_org_role()) = 'owner')
    AND (role <> 'admin' OR public.lm_is_owner_or_tier3())
  );

-- 4-3. 좌석 계산 공용 함수 (활성 멤버 + 유효한 대기 초대 >= maxSeats 이면 꽉 참)
CREATE OR REPLACE FUNCTION public.lm_org_seats_full(p_org UUID)
RETURNS BOOLEAN LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_perm JSONB;
  v_max INT;
BEGIN
  SELECT feature_permissions INTO v_perm FROM public.organizations WHERE id = p_org;
  IF v_perm IS NULL OR (v_perm->>'maxSeats') IS NULL THEN
    SELECT value INTO v_perm FROM public.settings WHERE org_id = p_org AND key = 'feature_permissions' LIMIT 1;
  END IF;
  IF v_perm IS NULL OR COALESCE(v_perm->>'maxSeats', '') !~ '^[0-9]+$' THEN RETURN false; END IF;
  v_max := (v_perm->>'maxSeats')::INT;
  IF v_max <= 0 THEN RETURN false; END IF;
  RETURN (
    (SELECT count(*) FROM public.org_members WHERE org_id = p_org AND status = 'active') +
    (SELECT count(*) FROM public.org_invites WHERE org_id = p_org AND accepted_at IS NULL AND expires_at > now())
  ) >= v_max;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.lm_org_seats_full(UUID) FROM PUBLIC, anon, authenticated;

-- 4-4. 초대 행 되살리기(accepted_at → NULL, 만료 초대 기간 연장)도 좌석 검사
CREATE OR REPLACE FUNCTION public.lm_enforce_invite_seat_limit_upd()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.org_id IS NULL OR NEW.accepted_at IS NOT NULL OR NEW.expires_at <= now() THEN RETURN NEW; END IF;
  -- 이미 유효한 대기 초대였으면(좌석에 이미 포함) 검사하지 않는다
  IF OLD.accepted_at IS NULL AND OLD.expires_at > now() THEN RETURN NEW; END IF;
  IF public.is_platform_admin() THEN RETURN NEW; END IF;
  IF public.lm_org_seats_full(NEW.org_id) THEN
    RAISE EXCEPTION '조직 라이선스 좌석 한도를 초과하여 초대할 수 없습니다' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_enforce_invite_seat_limit_upd ON public.org_invites;
CREATE TRIGGER trg_enforce_invite_seat_limit_upd BEFORE UPDATE OF accepted_at, expires_at ON public.org_invites
  FOR EACH ROW EXECUTE FUNCTION public.lm_enforce_invite_seat_limit_upd();

-- 4-5. update_org_member: Tier 권한 DB 적용 + 재활성화 시 좌석 검사
CREATE OR REPLACE FUNCTION public.update_org_member(
  p_user_id UUID, p_role TEXT DEFAULT NULL, p_status TEXT DEFAULT NULL, p_display_name TEXT DEFAULT NULL,
  p_ui_mode TEXT DEFAULT NULL, p_security_profile JSONB DEFAULT NULL
) RETURNS BOOLEAN LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_org UUID := public.current_org_id();
  v_my_role TEXT := public.current_org_role();
  v_target_role TEXT;
  v_target_status TEXT;
BEGIN
  IF v_org IS NULL THEN RAISE EXCEPTION '소속 회사가 없습니다'; END IF;

  SELECT role, status INTO v_target_role, v_target_status FROM public.org_members WHERE org_id = v_org AND user_id = p_user_id;
  IF v_target_role IS NULL THEN RAISE EXCEPTION '같은 회사 멤버가 아닙니다'; END IF;

  IF p_user_id = auth.uid() THEN
    IF p_role IS NOT NULL OR p_status IS NOT NULL OR p_ui_mode IS NOT NULL OR p_security_profile IS NOT NULL THEN
      RAISE EXCEPTION '본인의 역할·상태·보안설정은 바꿀 수 없습니다';
    END IF;
  ELSE
    IF v_my_role NOT IN ('owner', 'admin') THEN RAISE EXCEPTION '관리자만 변경할 수 있습니다'; END IF;
    IF (v_target_role = 'owner' OR p_role = 'owner') AND v_my_role <> 'owner' THEN
      RAISE EXCEPTION '대표 권한은 대표만 바꿀 수 있습니다';
    END IF;
    -- 관리자 계정을 건드리거나 누군가를 관리자로 올리는 것은 대표·총괄(Tier 3)만
    IF (v_target_role = 'admin' OR p_role = 'admin') AND (p_role IS NOT NULL OR p_status IS NOT NULL OR p_security_profile IS NOT NULL)
       AND NOT public.lm_is_owner_or_tier3() THEN
      RAISE EXCEPTION '관리자 계정의 역할·상태 변경은 대표 또는 총괄관리자만 할 수 있습니다';
    END IF;
    IF p_role IS NOT NULL AND p_role IS DISTINCT FROM v_target_role AND NOT public.lm_is_owner_or_tier3() THEN
      RAISE EXCEPTION '역할 변경은 대표 또는 총괄관리자만 할 수 있습니다';
    END IF;
    IF p_status IS NOT NULL AND p_status IS DISTINCT FROM v_target_status AND NOT public.lm_admin_has('canDisableMembers') THEN
      RAISE EXCEPTION '계정 정지·재활성화 권한이 없습니다';
    END IF;
    IF p_security_profile IS NOT NULL AND NOT public.lm_admin_has('canModifySecurity') THEN
      RAISE EXCEPTION '보안 설정 변경 권한이 없습니다';
    END IF;
  END IF;

  IF p_role IS NOT NULL AND p_role NOT IN ('owner', 'admin', 'agent') THEN RAISE EXCEPTION '잘못된 역할'; END IF;
  IF p_status IS NOT NULL AND p_status NOT IN ('active', 'disabled') THEN RAISE EXCEPTION '잘못된 상태'; END IF;
  IF p_ui_mode IS NOT NULL AND p_ui_mode NOT IN ('standard', 'lite_only') THEN RAISE EXCEPTION '잘못된 업무 모드'; END IF;

  -- 비활성 → 활성 재활성화는 좌석 검사
  IF p_status = 'active' AND v_target_status <> 'active' AND NOT public.is_platform_admin()
     AND public.lm_org_seats_full(v_org) THEN
    RAISE EXCEPTION '조직 라이선스 좌석 한도를 초과하여 다시 활성화할 수 없습니다' USING ERRCODE = 'P0001';
  END IF;

  UPDATE public.org_members
  SET role = COALESCE(p_role, role),
      status = COALESCE(p_status, status),
      display_name = CASE WHEN p_display_name IS NULL THEN display_name ELSE NULLIF(trim(p_display_name), '') END,
      ui_mode = COALESCE(p_ui_mode, ui_mode),
      security_profile = COALESCE(p_security_profile, security_profile)
  WHERE org_id = v_org AND user_id = p_user_id;

  IF NOT EXISTS (SELECT 1 FROM public.org_members WHERE org_id = v_org AND role = 'owner' AND status = 'active') THEN
    RAISE EXCEPTION '활성 대표가 최소 1명 있어야 합니다';
  END IF;
  RETURN true;
END;
$$;

-- ---------------------------------------------
-- 5. organizations 보호 칼럼 (좌석·체험·요금 = feature_permissions, 사용 상태 = status)
-- ---------------------------------------------
CREATE OR REPLACE FUNCTION public.lm_guard_org_protected_cols()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF auth.uid() IS NOT NULL AND NOT public.is_platform_admin() THEN
    IF NEW.feature_permissions IS DISTINCT FROM OLD.feature_permissions THEN
      RAISE EXCEPTION '플랫폼 라이선스 설정은 플랫폼 관리자만 변경할 수 있습니다' USING ERRCODE = '42501';
    END IF;
    IF NEW.status IS DISTINCT FROM OLD.status THEN
      RAISE EXCEPTION '회사 사용 상태는 플랫폼 관리자만 변경할 수 있습니다' USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_guard_org_protected_cols ON public.organizations;
CREATE TRIGGER trg_guard_org_protected_cols BEFORE UPDATE ON public.organizations
  FOR EACH ROW EXECUTE FUNCTION public.lm_guard_org_protected_cols();

-- ---------------------------------------------
-- 6. 오토콜 선점: DNC 제외 + 굳은 'locked' 복구 + 다른 상담원 큐 선점 차단
-- ---------------------------------------------
CREATE OR REPLACE FUNCTION public.claim_next_autodial_item(p_campaign_id UUID, p_agent_ref TEXT)
RETURNS SETOF public.auto_dial_queue LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_org UUID := public.current_org_id();
  v_admin BOOLEAN := public.is_org_admin();
  v_item_id UUID;
BEGIN
  IF v_org IS NULL OR auth.uid() IS NULL THEN
    RETURN;
  END IF;

  -- 발신 중 브라우저 종료·앱 종료로 30분 넘게 'locked'에 남은 항목은 다시 대기열로
  UPDATE public.auto_dial_queue q
  SET status = 'pending', updated_at = now()
  WHERE q.org_id = v_org
    AND q.campaign_id = p_campaign_id
    AND q.status = 'locked'
    AND q.updated_at < now() - interval '30 minutes'
    AND COALESCE(q.attempt_count, 0) < COALESCE(q.max_attempts, 3);

  SELECT q.id INTO v_item_id
  FROM public.auto_dial_queue q
  WHERE q.org_id = v_org
    AND q.campaign_id = p_campaign_id
    -- 상담원은 자기 큐만. 관리자는 지정한 상담원 큐를 대신 진행할 수 있다
    AND (public.lm_is_current_user_ref(q.assigned_agent_id) OR (v_admin AND q.assigned_agent_id = p_agent_ref))
    AND q.status = 'pending'
    AND (q.next_retry_at IS NULL OR q.next_retry_at <= now())
    -- 수신거부(DNC) 등록 번호는 절대 선점하지 않는다 (캠페인 생성 후 등록된 번호 포함)
    AND NOT EXISTS (
      SELECT 1 FROM public.org_dnc_numbers d
      WHERE d.org_id = v_org
        AND d.phone_number = regexp_replace(COALESCE(q.phone, ''), '[^0-9]', '', 'g')
    )
  ORDER BY q.priority_score DESC, q.sort_order ASC, q.created_at ASC
  LIMIT 1
  FOR UPDATE SKIP LOCKED;

  IF v_item_id IS NULL THEN
    RETURN;
  END IF;

  RETURN QUERY
  UPDATE public.auto_dial_queue
  SET status = 'locked',
      attempt_count = COALESCE(attempt_count, 0) + 1,
      last_attempt_at = now(),
      updated_at = now()
  WHERE id = v_item_id
  RETURNING *;
END;
$$;

-- ---------------------------------------------
-- 7. 플랫폼 관리자: 회사 기본 설정 주입 / 기능 권한 조회
-- ---------------------------------------------
CREATE OR REPLACE FUNCTION public.platform_init_org_presets(
  p_org_id UUID, p_settings JSONB DEFAULT '{}'::jsonb, p_recording JSONB DEFAULT NULL, p_ai JSONB DEFAULT NULL
) RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_key TEXT;
  v_val JSONB;
  v_settings INT := 0;
  v_rec INT := 0;
  v_ai INT := 0;
  v_n INT;
BEGIN
  IF NOT public.is_platform_admin() THEN
    RAISE EXCEPTION '플랫폼 관리자만 실행할 수 있습니다' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.organizations WHERE id = p_org_id) THEN
    RAISE EXCEPTION '회사를 찾을 수 없습니다';
  END IF;

  -- 이미 있는 키는 그대로 둔다 (회사가 바꾼 값 보호). 라이선스 키는 set_org_feature_permissions 전용
  FOR v_key, v_val IN SELECT key, value FROM jsonb_each(COALESCE(p_settings, '{}'::jsonb)) LOOP
    CONTINUE WHEN v_key = 'feature_permissions';
    INSERT INTO public.settings (org_id, key, value) VALUES (p_org_id, v_key, v_val)
    ON CONFLICT (org_id, key) DO NOTHING;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_settings := v_settings + v_n;
  END LOOP;

  IF p_recording IS NOT NULL THEN
    INSERT INTO public.org_recording_settings (org_id, auto_upload, auto_analyze, min_duration_sec, retention_days, daily_analyze_cap, wifi_only)
    VALUES (
      p_org_id,
      COALESCE((p_recording->>'auto_upload')::boolean, true),
      COALESCE((p_recording->>'auto_analyze')::boolean, true),
      LEAST(3600, GREATEST(0, COALESCE((p_recording->>'min_duration_sec')::int, 20))),
      LEAST(3650, GREATEST(1, COALESCE((p_recording->>'retention_days')::int, 180))),
      LEAST(100000, GREATEST(0, COALESCE((p_recording->>'daily_analyze_cap')::int, 300))),
      COALESCE((p_recording->>'wifi_only')::boolean, false)
    )
    ON CONFLICT (org_id) DO NOTHING;
    GET DIAGNOSTICS v_rec = ROW_COUNT;
  END IF;

  IF p_ai IS NOT NULL THEN
    INSERT INTO public.org_ai_settings (org_id, daily_cap, training_daily_cap)
    VALUES (
      p_org_id,
      LEAST(100000, GREATEST(0, COALESCE((p_ai->>'daily_cap')::int, 300))),
      GREATEST(0, COALESCE((p_ai->>'training_daily_cap')::int, 1500))
    )
    ON CONFLICT (org_id) DO NOTHING;
    GET DIAGNOSTICS v_ai = ROW_COUNT;
  END IF;

  RETURN jsonb_build_object('settings_inserted', v_settings, 'recording_inserted', v_rec, 'ai_inserted', v_ai);
END;
$$;
REVOKE EXECUTE ON FUNCTION public.platform_init_org_presets(UUID, JSONB, JSONB, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.platform_init_org_presets(UUID, JSONB, JSONB, JSONB) TO authenticated;

-- HOST = 모든 회사, 회사 관리자 = 자기 회사 (054의 "상담원에게 feature_permissions 숨김" 유지)
CREATE OR REPLACE FUNCTION public.get_org_feature_permissions(p_org_ids UUID[])
RETURNS TABLE (org_id UUID, feature_permissions JSONB)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT o.id,
         COALESCE(o.feature_permissions, '{}'::jsonb)
           || CASE WHEN jsonb_typeof(s.value) = 'object' THEN s.value ELSE '{}'::jsonb END
  FROM public.organizations o
  LEFT JOIN public.settings s ON s.org_id = o.id AND s.key = 'feature_permissions'
  WHERE o.id = ANY (COALESCE(p_org_ids, ARRAY[]::UUID[]))
    AND (public.is_platform_admin() OR (o.id = public.current_org_id() AND public.is_org_admin()))
$$;
REVOKE EXECUTE ON FUNCTION public.get_org_feature_permissions(UUID[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_org_feature_permissions(UUID[]) TO authenticated;

-- ---------------------------------------------
-- 8. 수동 회수 필터: 배정 이후 그 번호와 통화·문자 기록이 없는 리드만 (자동 회수 cron과 같은 기준)
-- ---------------------------------------------
CREATE OR REPLACE FUNCTION public.lm_filter_untouched_cases(p_case_ids TEXT[])
RETURNS SETOF TEXT LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT x.case_id
  FROM public.cases x
  WHERE public.is_org_admin()
    AND x.org_id = public.current_org_id()
    AND x.case_id = ANY (COALESCE(p_case_ids, ARRAY[]::TEXT[]))
    AND x.deleted_at IS NULL
    AND NOT EXISTS (
      SELECT 1 FROM public.communication_logs l
      WHERE l.org_id = x.org_id
        AND l.phone_number = regexp_replace(COALESCE(x.phone, ''), '[^0-9]', '', 'g')
        AND l.timestamp >= COALESCE(x.assigned_at, x.created_at)
    )
$$;
REVOKE EXECUTE ON FUNCTION public.lm_filter_untouched_cases(TEXT[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.lm_filter_untouched_cases(TEXT[]) TO authenticated;

-- ---------------------------------------------
-- 9. 실적·DB 품질 집계 계약 상태 통일 ('계약 완료' + 1차/2차 입금완료, 예전 표기 '계약완료'·'수임' 호환)
-- ---------------------------------------------
CREATE OR REPLACE FUNCTION public.get_agent_performance_kpi(p_start TIMESTAMPTZ DEFAULT NULL, p_end TIMESTAMPTZ DEFAULT NULL)
RETURNS TABLE(user_id UUID, display_name TEXT, email TEXT, role TEXT, status TEXT, assigned_leads_count BIGINT, total_calls BIGINT,
  connected_calls BIGINT, total_duration_sec BIGINT, callback_or_missed_count BIGINT, transferred_count BIGINT,
  contracted_count BIGINT, total_contract_fee BIGINT)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_org UUID := public.current_org_id();
  v_me UUID := auth.uid();
  v_admin BOOLEAN := public.is_org_admin();
  v_start TIMESTAMPTZ := COALESCE(p_start, date_trunc('month', now() AT TIME ZONE 'Asia/Seoul') AT TIME ZONE 'Asia/Seoul');
  v_end TIMESTAMPTZ := COALESCE(p_end, now());
  v_done TEXT[] := ARRAY['계약 완료', '계약완료', '수임', '1차 입금완료', '2차 입금완료'];
BEGIN
  IF v_org IS NULL OR v_me IS NULL THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT
    m.user_id,
    COALESCE(NULLIF(m.display_name, ''), u.email::TEXT, '이름 없음')::TEXT,
    COALESCE(u.email::TEXT, '')::TEXT,
    m.role::TEXT,
    m.status::TEXT,
    (SELECT COUNT(c.case_id) FROM public.cases c
     WHERE c.org_id = v_org AND c.assigned_user_id = m.user_id AND c.deleted_at IS NULL),
    (SELECT COUNT(l.id) FROM public.communication_logs l
     WHERE l.org_id = v_org AND l.user_id = m.user_id AND l.type = 'CALL_OUT'
       AND l.timestamp >= v_start AND l.timestamp <= v_end),
    (SELECT COUNT(l.id) FROM public.communication_logs l
     WHERE l.org_id = v_org AND l.user_id = m.user_id AND l.type = 'CALL_OUT' AND l.duration > 0
       AND l.timestamp >= v_start AND l.timestamp <= v_end),
    (SELECT COALESCE(SUM(l.duration), 0)::BIGINT FROM public.communication_logs l
     WHERE l.org_id = v_org AND l.user_id = m.user_id AND l.type = 'CALL_OUT'
       AND l.timestamp >= v_start AND l.timestamp <= v_end),
    (SELECT COUNT(c.case_id) FROM public.cases c
     WHERE c.org_id = v_org AND c.assigned_user_id = m.user_id AND c.deleted_at IS NULL
       AND (c.status = '재통화' OR c.status = '부재')
       AND c.updated_at >= v_start AND c.updated_at <= v_end),
    (SELECT COUNT(c.case_id) FROM public.cases c
     WHERE c.org_id = v_org AND c.assigned_user_id = m.user_id AND c.deleted_at IS NULL
       AND c.partner_id IS NOT NULL AND c.partner_id <> ''
       AND c.updated_at >= v_start AND c.updated_at <= v_end),
    (SELECT COUNT(c.case_id) FROM public.cases c
     WHERE c.org_id = v_org AND c.assigned_user_id = m.user_id AND c.deleted_at IS NULL
       AND c.status = ANY (v_done)
       AND COALESCE(public.lm_try_kst_timestamptz(c.contract_at), c.updated_at) >= v_start
       AND COALESCE(public.lm_try_kst_timestamptz(c.contract_at), c.updated_at) <= v_end),
    (SELECT COALESCE(SUM(c.contract_fee), 0)::BIGINT FROM public.cases c
     WHERE c.org_id = v_org AND c.assigned_user_id = m.user_id AND c.deleted_at IS NULL
       AND c.status = ANY (v_done)
       AND COALESCE(public.lm_try_kst_timestamptz(c.contract_at), c.updated_at) >= v_start
       AND COALESCE(public.lm_try_kst_timestamptz(c.contract_at), c.updated_at) <= v_end)
  FROM public.org_members m
  JOIN auth.users u ON u.id = m.user_id
  WHERE m.org_id = v_org
    AND (v_admin OR m.user_id = v_me)
  ORDER BY 12 DESC, 13 DESC, 8 DESC;
END;
$$;

CREATE OR REPLACE FUNCTION public.get_batch_quality_stats(p_limit INTEGER DEFAULT 100)
RETURNS TABLE(batch_id UUID, batch_name TEXT, source TEXT, vendor_name TEXT, file_name TEXT, created_at TIMESTAMPTZ,
  total_rows INTEGER, inserted INTEGER, duplicates INTEGER, invalid INTEGER, dnc_filtered INTEGER, unit_cost INTEGER,
  total_cost BIGINT, as_claimed_count INTEGER, as_refund_amount BIGINT, open_count BIGINT, contact_count BIGINT,
  transferred_count BIGINT, contracted_count BIGINT, total_revenue BIGINT)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
#variable_conflict use_column
DECLARE
  v_org UUID := public.current_org_id();
  v_done TEXT[] := ARRAY['계약 완료', '계약완료', '수임', '1차 입금완료', '2차 입금완료'];
BEGIN
  IF v_org IS NULL OR NOT public.is_org_admin() THEN
    RAISE EXCEPTION '관리자 권한이 필요합니다';
  END IF;

  RETURN QUERY
  SELECT
    b.id, b.name, b.source,
    COALESCE(b.vendor_name, b.source, '직접 등록/미지정'),
    b.file_name, b.created_at, b.total_rows, b.inserted, b.duplicates, b.invalid, b.dnc_filtered, b.unit_cost,
    CASE
      WHEN b.total_cost > 0 THEN b.total_cost
      WHEN b.unit_cost > 0 THEN (b.inserted::BIGINT * b.unit_cost)
      ELSE 0::BIGINT
    END,
    b.as_claimed_count, b.as_refund_amount,
    COUNT(c.case_id) FILTER (
      WHERE c.deleted_at IS NULL
        AND COALESCE(c.status, '') NOT IN ('진행불가','고객취소','계약 완료','계약완료','수임','1차 입금완료','2차 입금완료','수신정지','휴지통')
    ),
    COUNT(c.case_id) FILTER (
      WHERE c.deleted_at IS NULL AND EXISTS (
        SELECT 1 FROM public.communication_logs l
        WHERE l.org_id = v_org
          AND (l.case_id = c.case_id
               OR l.phone_number = regexp_replace(COALESCE(c.phone, ''), '[^0-9]', '', 'g'))
          AND l.type = 'CALL_OUT'
          AND l.duration > 0
      )
    ),
    COUNT(c.case_id) FILTER (
      WHERE c.deleted_at IS NULL AND c.partner_id IS NOT NULL AND c.partner_id <> ''
    ),
    COUNT(c.case_id) FILTER (
      WHERE c.deleted_at IS NULL AND c.status = ANY (v_done)
    ),
    COALESCE(SUM(c.contract_fee) FILTER (
      WHERE c.deleted_at IS NULL AND c.status = ANY (v_done)
    ), 0)::BIGINT
  FROM public.lead_import_batches b
  LEFT JOIN public.cases c ON c.org_id = v_org AND c.import_batch_id = b.id
  WHERE b.org_id = v_org
  GROUP BY
    b.id, b.name, b.source, b.vendor_name, b.file_name, b.created_at,
    b.total_rows, b.inserted, b.duplicates, b.invalid, b.dnc_filtered,
    b.unit_cost, b.total_cost, b.as_claimed_count, b.as_refund_amount
  ORDER BY b.created_at DESC
  LIMIT LEAST(GREATEST(COALESCE(p_limit, 100), 1), 1000);
END;
$$;

-- ---------------------------------------------
-- 10. 1:1 문의: 작성자는 답변 칸을 못 고친다 (닫기·읽음 표시만)
-- ---------------------------------------------
CREATE OR REPLACE FUNCTION public.lm_guard_support_inquiry_update()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF auth.uid() IS NULL OR public.is_platform_admin() THEN RETURN NEW; END IF;
  IF NEW.admin_reply IS DISTINCT FROM OLD.admin_reply
     OR NEW.replied_by IS DISTINCT FROM OLD.replied_by
     OR NEW.replied_at IS DISTINCT FROM OLD.replied_at
     OR NEW.user_id IS DISTINCT FROM OLD.user_id
     OR NEW.org_id IS DISTINCT FROM OLD.org_id THEN
    RAISE EXCEPTION '답변 내용은 플랫폼 관리자만 바꿀 수 있습니다' USING ERRCODE = '42501';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND NEW.status <> 'closed' THEN
    RAISE EXCEPTION '문의 상태는 "닫기"만 할 수 있습니다' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_guard_support_inquiry_update ON public.support_inquiries;
CREATE TRIGGER trg_guard_support_inquiry_update BEFORE UPDATE ON public.support_inquiries
  FOR EACH ROW EXECUTE FUNCTION public.lm_guard_support_inquiry_update();

COMMIT;
