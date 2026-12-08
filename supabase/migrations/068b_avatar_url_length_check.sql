-- 068b (2026-12-08 [KIRO]): 기존 base64 사진을 저장소로 옮긴 뒤 적용.
-- org_members.avatar_url에 큰 값(사진 원본)이 다시 들어가지 못하게 막는다 (저장소 주소·SVG 그림은 8,000자 이하).
ALTER TABLE public.org_members DROP CONSTRAINT IF EXISTS org_members_avatar_url_len;
ALTER TABLE public.org_members
  ADD CONSTRAINT org_members_avatar_url_len CHECK (avatar_url IS NULL OR char_length(avatar_url) <= 8000);
