-- ==============================================================================
-- Migration: 065_member_avatar_url
-- 작성: 2026-12-08 [AGY]
-- 목적:
--   1) org_members 테이블에 avatar_url 컬럼 추가 (JWT user_metadata 비대화/520 방지)
--   2) 로그인한 사용자 본인이 마이페이지에서 대표 사진을 변경/복원/삭제할 때
--      org_members.avatar_url을 안전하게 갱신하는 update_my_avatar RPC 신설
--   3) list_org_members() RPC가 각 멤버의 avatar_url(구글 기본 사진 폴백 포함)을
--      반환하여 팀 관리·HR 근태/급여 등 전사 화면에 직원 사진이 보이도록 함
-- ==============================================================================

BEGIN;

-- 1. org_members 테이블에 avatar_url 컬럼 추가
ALTER TABLE public.org_members
ADD COLUMN IF NOT EXISTS avatar_url TEXT DEFAULT NULL;

COMMENT ON COLUMN public.org_members.avatar_url IS '직원 대표 프로필 사진 (압축 Data URL, 외부 https URL, 또는 NONE=사진없음)';

-- 2. 본인 대표 프로필 사진 갱신 RPC (SECURITY DEFINER)
CREATE OR REPLACE FUNCTION public.update_my_avatar(
  p_avatar_url TEXT
)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_org UUID := public.current_org_id();
  v_user UUID := auth.uid();
  v_clean TEXT := NULLIF(TRIM(COALESCE(p_avatar_url, '')), '');
BEGIN
  IF v_org IS NULL OR v_user IS NULL THEN
    RAISE EXCEPTION '소속 회사 또는 로그인 정보를 확인할 수 없습니다.' USING ERRCODE = '42501';
  END IF;

  IF v_clean IS NOT NULL AND v_clean <> 'NONE' THEN
    -- 400x400 JPEG Data URL(약 40~60KB) 또는 URL만 허용, 과도한 페이로드 차단 (최대 250KB)
    IF char_length(v_clean) > 250000 THEN
      RAISE EXCEPTION '이미지 크기가 너무 큽니다. 250KB 이하의 이미지를 사용해 주세요.';
    END IF;
    IF v_clean !~* '^(https?://|data:image/)' THEN
      RAISE EXCEPTION '유효한 이미지 URL 또는 데이터 형식이 아닙니다.';
    END IF;
  END IF;

  UPDATE public.org_members
  SET avatar_url = v_clean
  WHERE org_id = v_org AND user_id = v_user;

  RETURN v_clean;
END;
$$;

REVOKE ALL ON FUNCTION public.update_my_avatar(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_my_avatar(TEXT) TO authenticated;

-- 3. list_org_members() RPC 갱신 (avatar_url 반환 포함)
DROP FUNCTION IF EXISTS public.list_org_members();

CREATE OR REPLACE FUNCTION public.list_org_members()
RETURNS TABLE(
  user_id uuid,
  email text,
  display_name text,
  role text,
  status text,
  joined_at timestamp with time zone,
  last_sign_in_at timestamp with time zone,
  assigned_cases bigint,
  ui_mode text,
  security_profile jsonb,
  session_revoked_at timestamp with time zone,
  admin_permissions jsonb,
  team_name text,
  avatar_url text
)
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $$
  SELECT m.user_id,
         u.email::TEXT,
         COALESCE(NULLIF(m.display_name, ''), u.raw_user_meta_data ->> 'full_name', u.raw_user_meta_data ->> 'name', split_part(u.email::TEXT, '@', 1)),
         m.role,
         m.status,
         m.created_at,
         u.last_sign_in_at,
         (SELECT count(*) FROM public.cases c
          WHERE c.org_id = m.org_id AND c.assigned_user_id = m.user_id AND COALESCE(c.status, '') <> '휴지통'),
         COALESCE(m.ui_mode, 'standard'),
         COALESCE(m.security_profile, '{"watermark":true,"appCaptureBlock":true,"masking":true,"anomalyAlert":true}'::jsonb),
         m.session_revoked_at,
         COALESCE(m.admin_permissions, '{
           "tier": 1,
           "team": {
             "canInviteMembers": false,
             "canDisableMembers": false,
             "canModifySecurity": false,
             "canModifyRules": false,
             "canViewPerformance": false
           },
           "settlement": {
             "allowReceivables": true,
             "allowAgentCommission": false,
             "allowPartnerSettlement": false,
             "allowDbCost": false,
             "allowIntegratedPnL": false
           },
           "telegram": {
             "allowAccess": true,
             "viewScope": "team",
             "canManageRules": false,
             "canBulkApprove": false,
             "canPurgeHistory": false
           }
         }'::jsonb),
         COALESCE(m.team_name, '1팀'),
         CASE
           WHEN m.avatar_url = 'NONE' THEN NULL
           ELSE COALESCE(
             NULLIF(m.avatar_url, ''),
             u.raw_user_meta_data ->> 'avatar_url',
             u.raw_user_meta_data ->> 'picture'
           )
         END
  FROM public.org_members m
  JOIN auth.users u ON u.id = m.user_id
  WHERE m.org_id = public.current_org_id()
    AND (public.is_org_admin() OR m.user_id = auth.uid())
  ORDER BY CASE m.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END, 3;
$$;

REVOKE ALL ON FUNCTION public.list_org_members() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.list_org_members() TO authenticated;

COMMIT;
