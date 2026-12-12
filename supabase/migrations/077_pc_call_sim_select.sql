-- ==============================================================================
-- 077_pc_call_sim_select.sql (2026-12-12 [KIRO])
-- PC에서 폰으로 보내는 전화 요청에 "어느 유심으로 걸지"를 담는다 (대표님 요청: 듀얼 유심 폰)
--   - pending_calls.sim_slot      : PC가 고른 유심 (0 = SIM 1, 1 = SIM 2, NULL = 폰 기본 설정)
--   - pending_calls.sim_slot_used : 폰 앱(1.9.3+)이 실제로 그 유심을 지정해 걸었으면 그 값 (NULL = 폰 기본/확인 안 됨)
--   - org_device_status.sim_cards : 폰 앱이 알려 주는 유심 목록 [{slot, carrier, label}] (전화번호는 저장하지 않음)
--   - get_my_sim_cards()          : 내 폰의 유심 목록 (마이페이지·전화 확인 창에서 통신사 이름 표시용)
-- 옛 앱은 sim_slot을 읽지 않으므로 지금처럼 폰 기본 유심으로 건다 (깨지는 것 없음).
-- ==============================================================================

ALTER TABLE public.pending_calls
  ADD COLUMN IF NOT EXISTS sim_slot SMALLINT,
  ADD COLUMN IF NOT EXISTS sim_slot_used SMALLINT;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'pending_calls_sim_slot_chk') THEN
    ALTER TABLE public.pending_calls
      ADD CONSTRAINT pending_calls_sim_slot_chk CHECK (sim_slot IS NULL OR sim_slot IN (0, 1));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'pending_calls_sim_slot_used_chk') THEN
    ALTER TABLE public.pending_calls
      ADD CONSTRAINT pending_calls_sim_slot_used_chk CHECK (sim_slot_used IS NULL OR sim_slot_used IN (0, 1));
  END IF;
END $$;

ALTER TABLE public.org_device_status
  ADD COLUMN IF NOT EXISTS sim_cards JSONB NOT NULL DEFAULT '[]'::jsonb;

-- 폰 상태 보고: sim_cards 추가 (예전 앱은 보내지 않으므로 기존 값 유지)
CREATE OR REPLACE FUNCTION public.report_device_status(p JSONB)
RETURNS BOOLEAN LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_perm JSONB := COALESCE(p->'permissions', '{}'::jsonb);
  v_sims JSONB := p->'simCards';
BEGIN
  IF v_uid IS NULL OR p IS NULL THEN RETURN false; END IF;
  IF jsonb_typeof(v_perm) <> 'object' OR length(v_perm::text) > 2000 THEN v_perm := '{}'::jsonb; END IF;
  IF v_sims IS NOT NULL AND (jsonb_typeof(v_sims) <> 'array' OR jsonb_array_length(v_sims) > 4 OR length(v_sims::text) > 1000) THEN
    v_sims := NULL;
  END IF;
  INSERT INTO public.org_device_status AS d
    (user_id, org_id, app_version_code, app_version_name, android_sdk, model, permissions,
     recording_folder_ok, last_recording_upload_at, sim_cards, updated_at)
  VALUES (
    v_uid, public.current_org_id(),
    NULLIF(p->>'versionCode', '')::INT,
    left(p->>'versionName', 20),
    NULLIF(p->>'sdk', '')::INT,
    left(p->>'model', 60),
    v_perm,
    CASE WHEN p ? 'recordingFolderOk' THEN (p->>'recordingFolderOk')::BOOLEAN END,
    CASE WHEN NULLIF(p->>'lastRecordingUploadAt', '') IS NOT NULL THEN (p->>'lastRecordingUploadAt')::TIMESTAMPTZ END,
    COALESCE(v_sims, '[]'::jsonb),
    now()
  )
  ON CONFLICT (user_id) DO UPDATE SET
    org_id = COALESCE(EXCLUDED.org_id, d.org_id),
    app_version_code = EXCLUDED.app_version_code,
    app_version_name = EXCLUDED.app_version_name,
    android_sdk = EXCLUDED.android_sdk,
    model = EXCLUDED.model,
    permissions = EXCLUDED.permissions,
    recording_folder_ok = COALESCE(EXCLUDED.recording_folder_ok, d.recording_folder_ok),
    last_recording_upload_at = COALESCE(EXCLUDED.last_recording_upload_at, d.last_recording_upload_at),
    sim_cards = CASE WHEN v_sims IS NULL THEN d.sim_cards ELSE EXCLUDED.sim_cards END,
    updated_at = now();
  RETURN true;
EXCEPTION WHEN invalid_text_representation OR datetime_field_overflow OR invalid_datetime_format THEN
  RETURN false;
END;
$$;
REVOKE ALL ON FUNCTION public.report_device_status(JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.report_device_status(JSONB) TO authenticated;

-- 내 폰 유심 목록 + 앱 버전 (본인 것만)
CREATE OR REPLACE FUNCTION public.get_my_sim_cards()
RETURNS JSONB LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT COALESCE(
    (SELECT jsonb_build_object(
        'sims', d.sim_cards,
        'appVersionCode', d.app_version_code,
        'updatedAt', d.updated_at)
       FROM public.org_device_status d
      WHERE d.user_id = auth.uid()),
    jsonb_build_object('sims', '[]'::jsonb, 'appVersionCode', NULL, 'updatedAt', NULL));
$$;
REVOKE ALL ON FUNCTION public.get_my_sim_cards() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_sim_cards() TO authenticated;
