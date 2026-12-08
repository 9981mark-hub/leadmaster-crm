-- ==============================================================================
-- 068_avatar_storage.sql (2026-12-08 [KIRO]) — 체크리스트 X-16
-- 직원 프로필 사진을 org_members.avatar_url 안의 base64(최대 250KB) 대신
-- 공개 저장소(avatars 버킷)의 96px JPEG 파일로 두고 주소만 저장한다.
--   - 멤버 목록(list_org_members)을 부를 때마다 사진 전체가 내려가던 전송량 문제 해결
--   - 파일 경로: avatars/{org_id}/{user_id}/{무작위}.jpg  (추측 불가, 목록 조회 불가)
--   - 본인 폴더에만 올릴 수 있음, 한 장 30KB 이하, jpeg/png/webp만
--   - 사진을 바꾸면 이전 파일은 storage_purge_queue(062)로 → recording-purge가 매일 삭제
-- ==============================================================================

-- 1) 공개 버킷 (공개 = 주소를 아는 사람만 열람. 목록 조회 정책은 만들지 않는다)
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('avatars', 'avatars', true, 30720, ARRAY['image/jpeg', 'image/png', 'image/webp'])
ON CONFLICT (id) DO UPDATE
  SET public = true,
      file_size_limit = 30720,
      allowed_mime_types = ARRAY['image/jpeg', 'image/png', 'image/webp'];

-- 2) 올리기: 로그인한 본인이 자기 회사/자기 폴더에만
DROP POLICY IF EXISTS lm_avatars_insert_own ON storage.objects;
CREATE POLICY lm_avatars_insert_own ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'avatars'
    AND (storage.foldername(name))[1] = (SELECT public.current_org_id())::text
    AND (storage.foldername(name))[2] = (SELECT auth.uid())::text
  );

-- 3) 사진 저장 RPC: 저장소 주소·짧은 외부 주소·기본 제공 그림(SVG)만 허용, base64 사진은 거부
CREATE OR REPLACE FUNCTION public.update_my_avatar(p_avatar_url TEXT)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_org    UUID := public.current_org_id();
  v_user   UUID := auth.uid();
  v_clean  TEXT := NULLIF(TRIM(COALESCE(p_avatar_url, '')), '');
  v_prefix TEXT := 'https://cenksfblktflfurxjmtv.supabase.co/storage/v1/object/public/avatars/';
  v_old    TEXT;
BEGIN
  IF v_org IS NULL OR v_user IS NULL THEN
    RAISE EXCEPTION '소속 회사 또는 로그인 정보를 확인할 수 없습니다.' USING ERRCODE = '42501';
  END IF;

  IF v_clean IS NOT NULL AND v_clean <> 'NONE' THEN
    IF v_clean LIKE v_prefix || '%' THEN
      -- 우리 저장소 사진은 본인 폴더 것만
      IF v_clean NOT LIKE v_prefix || v_org::text || '/' || v_user::text || '/%' THEN
        RAISE EXCEPTION '본인 사진만 등록할 수 있습니다.' USING ERRCODE = '42501';
      END IF;
    ELSIF v_clean ~* '^data:image/svg\+xml' THEN
      -- 기본 제공 그림(프리셋)
      IF char_length(v_clean) > 8000 THEN
        RAISE EXCEPTION '이미지가 너무 큽니다.';
      END IF;
    ELSIF v_clean ~* '^data:' THEN
      RAISE EXCEPTION '사진은 파일로 올려 주세요 (화면을 새로 고친 뒤 다시 시도).';
    ELSIF v_clean ~* '^https://' THEN
      IF char_length(v_clean) > 500 THEN
        RAISE EXCEPTION '이미지 주소가 너무 깁니다 (500자 이하).';
      END IF;
    ELSE
      RAISE EXCEPTION '유효한 이미지 주소가 아닙니다 (https:// 로 시작).';
    END IF;
  END IF;

  SELECT avatar_url INTO v_old FROM public.org_members WHERE org_id = v_org AND user_id = v_user;

  UPDATE public.org_members
  SET avatar_url = v_clean
  WHERE org_id = v_org AND user_id = v_user;

  -- 이전에 올린 저장소 사진은 삭제 대기열로
  IF v_old IS DISTINCT FROM v_clean AND v_old LIKE v_prefix || '%' THEN
    INSERT INTO public.storage_purge_queue (org_id, bucket, path, reason)
    VALUES (v_org, 'avatars', substr(v_old, char_length(v_prefix) + 1), 'avatar_replaced');
  END IF;

  RETURN v_clean;
END;
$$;

REVOKE ALL ON FUNCTION public.update_my_avatar(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_my_avatar(TEXT) TO authenticated;
