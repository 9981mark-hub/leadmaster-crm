-- ==============================================================================
-- 062_prelaunch_role_purge_fixes.sql (2026-12-07 [KIRO])
--  1) X-8  긴급 데이터 파기: 수신거부(DNC) 목록은 남기고(재발신 방지), 저장소 녹음 파일은 삭제 대기열로
--  2) X-3  텔레그램 봇 토큰 한 개를 두 회사가 등록하지 못하게
--  3) X-9  좌석 증설 요청은 대표·총괄(Tier 3)·플랫폼 관리자만 (상담원·팀장 불가)
--  4) X-11 회사 feature_permissions(좌석·체험·요금 정보)를 사용자가 직접 SELECT 못 하게
--          (화면은 get_org_feature_permissions RPC만 씀, 서버 함수는 모두 SECURITY DEFINER)
-- ==============================================================================

-- ── 1) 긴급 파기 ────────────────────────────────────────────────────────────
-- Supabase는 SQL로 storage.objects를 지울 수 없다(protect_objects_delete) → 파일 경로를 대기열에 넣고
-- recording-purge 함수(서비스 키, Storage API)가 지운다. 매일 04:10 KST cron + 파기 직후 즉시 호출.
CREATE TABLE IF NOT EXISTS public.storage_purge_queue (
  id          BIGSERIAL PRIMARY KEY,
  org_id      UUID NOT NULL,
  bucket      TEXT NOT NULL DEFAULT 'call-recordings',
  path        TEXT NOT NULL,
  reason      TEXT NOT NULL DEFAULT 'emergency_purge',
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  done_at     TIMESTAMPTZ,
  error       TEXT
);
CREATE INDEX IF NOT EXISTS idx_storage_purge_queue_pending ON public.storage_purge_queue (created_at) WHERE done_at IS NULL;
ALTER TABLE public.storage_purge_queue ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.storage_purge_queue FROM PUBLIC, anon, authenticated;
REVOKE ALL ON SEQUENCE public.storage_purge_queue_id_seq FROM PUBLIC, anon, authenticated;

-- DNC 목록(org_dnc_numbers)은 파기 대상에서 뺀다
CREATE OR REPLACE FUNCTION public.lm_purge_tables()
RETURNS TEXT[]
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT ARRAY[
    'pending_calls', 'pending_sms',
    'auto_dial_queue', 'auto_dial_agent_allocations', 'auto_dial_campaigns',
    'auto_dial_items', 'auto_dial_batches',
    'call_recordings', 'case_assignment_logs', 'case_deliveries',
    'communication_logs', 'telegram_feedbacks', 'tax_invoices',
    'cases',
    'lead_import_batches'
  ]::TEXT[];
$$;

CREATE OR REPLACE FUNCTION public.emergency_purge_company_data(p_confirm_text TEXT, p_reason TEXT DEFAULT 'Emergency Purge Requested by Owner')
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_org_id     UUID := public.current_org_id();
  v_role       TEXT := public.current_org_role();
  v_org_name   TEXT;
  v_user_email TEXT;
  v_expected   TEXT;
  v_n          BIGINT;
  v_detail     JSONB := '{}'::jsonb;
  v_kept_new   BIGINT := 0;
  v_kept_total BIGINT := 0;
  v_files      BIGINT := 0;
  t            TEXT;
BEGIN
  IF v_org_id IS NULL THEN
    RAISE EXCEPTION '소속 회사를 확인할 수 없습니다.';
  END IF;
  IF v_role IS DISTINCT FROM 'owner' THEN
    RAISE EXCEPTION '긴급 데이터 파기는 회사 최고 대표(Owner)만 실행할 수 있습니다.';
  END IF;
  IF v_org_id = '00000000-0000-0000-0000-000000000001'::uuid AND NOT public.is_platform_admin() THEN
    RAISE EXCEPTION '리드마스터 본사(HQ) 데이터는 플랫폼 최고 관리자만 파기할 수 있습니다.';
  END IF;
  SELECT name INTO v_org_name FROM public.organizations WHERE id = v_org_id;
  v_expected := v_org_name || ' / 모든 데이터를 영구 파기합니다';
  IF p_confirm_text IS NULL OR trim(p_confirm_text) <> v_expected THEN
    RAISE EXCEPTION '확인 문구가 일치하지 않습니다. 올바른 형식: "%"', v_expected;
  END IF;
  SELECT email INTO v_user_email FROM auth.users WHERE id = auth.uid();
  PERFORM pg_advisory_xact_lock(hashtext('lm_purge:' || v_org_id::text));

  -- (a) 수신거부 상태 리드 번호를 DNC 목록에 옮겨 남긴다 (파기 후 같은 DB를 다시 올려도 오토콜에서 빠지게)
  INSERT INTO public.org_dnc_numbers (org_id, phone_number, reason, registered_by, note)
  SELECT DISTINCT v_org_id, regexp_replace(c.phone, '[^0-9]', '', 'g'), 'refusal', auth.uid(), '긴급 파기 전 수신거부 상태 보존'
  FROM public.cases c
  WHERE c.org_id = v_org_id
    AND length(regexp_replace(COALESCE(c.phone, ''), '[^0-9]', '', 'g')) >= 9
    AND (COALESCE(c.status, '') LIKE '%수신정지%' OR COALESCE(c.status, '') LIKE '%수신거부%' OR upper(COALESCE(c.status, '')) LIKE '%DNC%')
  ON CONFLICT (org_id, phone_number) DO NOTHING;
  GET DIAGNOSTICS v_kept_new = ROW_COUNT;

  -- (b) 저장소 녹음 파일 경로를 삭제 대기열로
  INSERT INTO public.storage_purge_queue (org_id, bucket, path, reason)
  SELECT v_org_id, 'call-recordings', r.storage_path, 'emergency_purge'
  FROM public.call_recordings r
  WHERE r.org_id = v_org_id
    AND r.storage_path IS NOT NULL AND r.storage_path <> ''
    AND COALESCE(r.storage_kind, 'supabase') = 'supabase'
    AND r.audio_deleted_at IS NULL;
  GET DIAGNOSTICS v_files = ROW_COUNT;

  -- (c) 데이터 삭제 (DNC 목록 제외)
  FOREACH t IN ARRAY public.lm_purge_tables() LOOP
    IF to_regclass('public.' || t) IS NOT NULL THEN
      EXECUTE format('DELETE FROM public.%I WHERE org_id = $1', t) USING v_org_id;
      GET DIAGNOSTICS v_n = ROW_COUNT;
      v_detail := v_detail || jsonb_build_object(t, v_n);
    END IF;
  END LOOP;
  SELECT count(*) INTO v_kept_total FROM public.org_dnc_numbers WHERE org_id = v_org_id;
  v_detail := v_detail || jsonb_build_object(
    'org_dnc_numbers_kept', v_kept_total, 'org_dnc_numbers_added', v_kept_new, 'storage_files_queued', v_files);

  INSERT INTO public.org_purge_audit_logs (
    org_id, org_name, executed_by_user_id, executed_by_email, reason,
    purged_cases_count, purged_recordings_count, purged_dnc_count, purged_detail, executed_at
  ) VALUES (
    v_org_id, v_org_name, auth.uid(), v_user_email, p_reason,
    COALESCE((v_detail->>'cases')::INT, 0),
    COALESCE((v_detail->>'call_recordings')::INT, 0),
    0,
    v_detail, now()
  );

  -- (d) 파일 삭제 함수를 바로 한 번 부른다 (실패해도 매일 cron이 처리)
  IF v_files > 0 THEN
    BEGIN
      PERFORM net.http_post(
        url := 'https://cenksfblktflfurxjmtv.supabase.co/functions/v1/recording-purge',
        headers := jsonb_build_object(
          'Content-Type', 'application/json',
          'x-purge-secret', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'recording_purge_secret')
        ),
        body := '{}'::jsonb,
        timeout_milliseconds := 60000
      );
    EXCEPTION WHEN OTHERS THEN
      NULL;
    END;
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'org_id', v_org_id,
    'org_name', v_org_name,
    'purged_cases', COALESCE((v_detail->>'cases')::INT, 0),
    'purged_recordings', COALESCE((v_detail->>'call_recordings')::INT, 0),
    'purged_dnc', 0,
    'kept_dnc', v_kept_total,
    'storage_files_queued', v_files,
    'deleted', v_detail,
    'executed_at', now()
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.get_emergency_purge_summary()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_org_id   UUID := public.current_org_id();
  v_role     TEXT := public.current_org_role();
  v_org_name TEXT;
  v_n        BIGINT;
  v_dnc      BIGINT;
  v_detail   JSONB := '{}'::jsonb;
  t          TEXT;
BEGIN
  IF v_org_id IS NULL THEN
    RAISE EXCEPTION '소속 회사를 확인할 수 없습니다.';
  END IF;
  IF v_role IS DISTINCT FROM 'owner' THEN
    RAISE EXCEPTION '긴급 파기 요약은 회사 대표(Owner)만 볼 수 있습니다.';
  END IF;
  SELECT name INTO v_org_name FROM public.organizations WHERE id = v_org_id;
  FOREACH t IN ARRAY public.lm_purge_tables() LOOP
    IF to_regclass('public.' || t) IS NOT NULL THEN
      EXECUTE format('SELECT count(*) FROM public.%I WHERE org_id = $1', t) INTO v_n USING v_org_id;
      v_detail := v_detail || jsonb_build_object(t, v_n);
    END IF;
  END LOOP;
  SELECT count(*) INTO v_dnc FROM public.org_dnc_numbers WHERE org_id = v_org_id;
  RETURN jsonb_build_object(
    'org_id', v_org_id,
    'org_name', COALESCE(v_org_name, '회사'),
    'role', v_role,
    'is_owner', TRUE,
    'cases_count', COALESCE((v_detail->>'cases')::INT, 0),
    'recordings_count', COALESCE((v_detail->>'call_recordings')::INT, 0),
    'dnc_count', v_dnc,
    'dnc_kept', TRUE,
    'batches_count', COALESCE((v_detail->>'lead_import_batches')::INT, 0),
    'detail', v_detail
  );
END;
$$;

-- ── 2) 텔레그램 봇 토큰 중복 등록 방지 ─────────────────────────────────────
CREATE UNIQUE INDEX IF NOT EXISTS uq_org_telegram_bots_token
  ON public.org_telegram_bots (bot_token) WHERE bot_token IS NOT NULL;

CREATE OR REPLACE FUNCTION public.set_org_telegram_bot(p_bot_token TEXT, p_own_sender_names TEXT[] DEFAULT NULL)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_org UUID := public.current_org_id();
BEGIN
  IF v_org IS NULL OR NOT public.is_org_admin() THEN RAISE EXCEPTION '관리자만 등록할 수 있습니다'; END IF;
  IF p_bot_token IS NOT NULL AND p_bot_token !~ '^[0-9]{5,}:[A-Za-z0-9_-]{20,}$' THEN
    RAISE EXCEPTION '봇 토큰 형식이 올바르지 않습니다 (BotFather가 준 123456:ABC... 형태)';
  END IF;
  -- 같은 봇을 두 회사가 쓰면 웹훅이 한 회사로만 가서 다른 회사 메시지가 섞이거나 사라진다
  IF p_bot_token IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.org_telegram_bots b WHERE b.bot_token = p_bot_token AND b.org_id <> v_org
  ) THEN
    RAISE EXCEPTION '이 봇은 이미 다른 회사에 등록되어 있습니다. BotFather에서 회사 전용 봇을 새로 만들어 주세요';
  END IF;

  INSERT INTO public.org_telegram_bots AS b (org_id, bot_token, own_sender_names)
  VALUES (v_org, p_bot_token, COALESCE(p_own_sender_names, '{}'))
  ON CONFLICT (org_id) DO UPDATE SET
    bot_token        = COALESCE(EXCLUDED.bot_token, b.bot_token),
    webhook_secret   = CASE WHEN EXCLUDED.bot_token IS DISTINCT FROM b.bot_token
                            THEN replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '')
                            ELSE b.webhook_secret END,
    webhook_set_at   = CASE WHEN EXCLUDED.bot_token IS DISTINCT FROM b.bot_token THEN NULL ELSE b.webhook_set_at END,
    bot_username     = CASE WHEN EXCLUDED.bot_token IS DISTINCT FROM b.bot_token THEN NULL ELSE b.bot_username END,
    own_sender_names = COALESCE(p_own_sender_names, b.own_sender_names),
    updated_at       = now();
  RETURN true;
END;
$$;

-- ── 3) 좌석 증설 요청: 대표·총괄·플랫폼 관리자만 ────────────────────────────
DROP POLICY IF EXISTS seat_requests_select ON public.seat_expansion_requests;
DROP POLICY IF EXISTS seat_requests_insert ON public.seat_expansion_requests;
DROP POLICY IF EXISTS seat_requests_update ON public.seat_expansion_requests;
CREATE POLICY seat_requests_select ON public.seat_expansion_requests
  FOR SELECT TO authenticated
  USING (public.is_platform_admin() OR (org_id = (SELECT public.current_org_id()) AND public.lm_is_owner_or_tier3()));
CREATE POLICY seat_requests_insert ON public.seat_expansion_requests
  FOR INSERT TO authenticated
  WITH CHECK (public.is_platform_admin() OR (org_id = (SELECT public.current_org_id()) AND public.lm_is_owner_or_tier3()));
CREATE POLICY seat_requests_update ON public.seat_expansion_requests
  FOR UPDATE TO authenticated
  USING (public.is_platform_admin())
  WITH CHECK (public.is_platform_admin());
REVOKE ALL ON public.seat_expansion_requests FROM anon;

-- ── 4) organizations.feature_permissions 직접 조회 차단 ────────────────────
REVOKE SELECT ON public.organizations FROM anon, authenticated;
GRANT SELECT (id, name, slug, status, created_at, access_log_retention_days) ON public.organizations TO authenticated;
