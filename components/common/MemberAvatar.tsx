import React, { useState, useEffect } from 'react';

interface MemberAvatarProps {
  src?: string | null;
  name: string;
  size?: 'sm' | 'md' | 'lg';
  className?: string;
}

const SIZE_CLASSES: Record<'sm' | 'md' | 'lg', string> = {
  sm: 'w-7 h-7 text-xs rounded-lg',
  md: 'w-8 h-8 text-xs rounded-lg',
  lg: 'w-10 h-10 text-base rounded-xl',
};

/**
 * 직원 프로필 사진 공용 아바타
 * - 사진 URL/Data URI가 있으면 둥근 사각 썸네일로 표시
 * - 미설정이거나 로드 실패 시 이름 첫 글자 이니셜 아바타로 자동 폴백
 */
export const MemberAvatar: React.FC<MemberAvatarProps> = ({
  src,
  name,
  size = 'md',
  className = '',
}) => {
  const [imgError, setImgError] = useState(false);

  useEffect(() => {
    setImgError(false);
  }, [src]);

  const cleanSrc = src && src !== 'NONE' ? src : undefined;
  const initial = (name || '?').trim().slice(0, 1).toUpperCase();
  const sizeCls = SIZE_CLASSES[size];

  if (cleanSrc && !imgError) {
    return (
      <img
        src={cleanSrc}
        alt={name}
        onError={() => setImgError(true)}
        className={`${sizeCls} object-cover border border-border shadow-2xs shrink-0 bg-muted ${className}`}
      />
    );
  }

  return (
    <div
      className={`${sizeCls} bg-primary/10 text-primary border border-primary/20 font-bold flex items-center justify-center shrink-0 select-none ${className}`}
      aria-label={name}
    >
      {initial}
    </div>
  );
};
