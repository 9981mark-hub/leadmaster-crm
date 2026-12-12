import React, { useEffect, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import {
  Home, Users, Zap, Calculator, Grid3X3,
  X, PhoneCall, Calendar, UserCog, Smartphone, Megaphone,
  GraduationCap, Building2, Settings, User, LogOut, CreditCard,
  HelpCircle, MessageSquareHeart, Search, Moon, Sun
} from 'lucide-react';
import { motion, AnimatePresence } from 'framer-motion';
import { useAuth } from '../../contexts/AuthContext';
import { useTheme } from '../../contexts/ThemeContext';
import { getStandardRoleInfo, isOwnerOrTier3 } from '../../services/org';
import { useTypingOnPhone } from '../../utils/useTypingOnPhone';

interface MobileBottomBarProps {
  pendingTgCount?: number;
  /** 더보기 시트의 [검색] (앱 안에서는 웹 상단바를 숨기므로 여기서 검색을 연다) */
  onOpenSearch?: () => void;
}

/**
 * 폰 하단 메뉴 (2026-12-12 [KIRO] 대표님 결정)
 * - 상담원: [홈][리드][간편 통화][일정][더보기]  (교육은 더보기 안)
 * - 관리자: [홈][리드][간편 통화][정산][더보기]
 * - 색은 화면 토큰(bg-card·text-primary)만 사용 → 라이트·다크 모두 같은 파랑
 */
export const MobileBottomBar: React.FC<MobileBottomBarProps> = ({
  pendingTgCount = 0,
  onOpenSearch,
}) => {
  const location = useLocation();
  const path = location.pathname;
  const { org, user, isAdmin, isPlatformAdmin, logout } = useAuth();
  const { theme, toggleTheme } = useTheme();
  const isOwner = org?.role === 'owner' || user?.email === (org as any)?.ownerEmail;
  const [isDrawerOpen, setIsDrawerOpen] = useState(false);
  const typing = useTypingOnPhone();

  const roleInfo = getStandardRoleInfo(org?.role, org?.adminPermissions?.tier);

  // 시트는 Esc로 닫힌다 (폰 뒤로 가기는 페이지 이동 → 아래 path 변경으로 닫힘)
  useEffect(() => {
    if (!isDrawerOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setIsDrawerOpen(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isDrawerOpen]);

  // 페이지가 바뀌면 시트를 닫는다
  useEffect(() => { setIsDrawerOpen(false); }, [path]);

  const primaryTabs = [
    { to: '/', icon: Home, label: '홈' },
    { to: '/cases', icon: Users, label: '리드' },
    { to: '/lite', icon: Zap, label: '간편 통화' },
    isAdmin
      ? { to: '/settlement', icon: Calculator, label: '정산' }
      : { to: '/schedule', icon: Calendar, label: '일정' },
  ];

  const fullGroups = [
    {
      label: '📞 상담',
      items: [
        { to: '/', icon: Home, label: '홈' },
        { to: '/cases', icon: Users, label: '리드 관리' },
        { to: '/lite', icon: Zap, label: '간편 통화' },
        { to: '/schedule', icon: Calendar, label: '일정' },
        ...(isAdmin ? [{ to: '/auto-dial', icon: PhoneCall, label: '자동 전화' }] : []),
      ],
    },
    ...(isAdmin ? [{
      label: '💰 정산 · 경영',
      items: [
        ...(isOwnerOrTier3(org, isPlatformAdmin) ? [{ to: '/billing', icon: CreditCard, label: '요금 · 결제 · 광고비' }] : []),
        { to: '/settlement', icon: Calculator, label: '정산' },
        { to: '/team', icon: UserCog, label: '팀 관리' },
      ],
    }] : []),
    {
      label: '💬 연결 · 소통',
      items: [
        { to: '/telegram', icon: Smartphone, label: '텔레그램', badge: pendingTgCount },
        { to: '/notices', icon: Megaphone, label: '공지사항' },
        { to: '/training', icon: GraduationCap, label: '신입 교육 · 모의콜' },
      ],
    },
    {
      label: '⚙️ 설정 · 내 정보',
      items: [
        ...(isPlatformAdmin ? [{ to: '/platform', icon: Building2, label: '👑 플랫폼 운영자 관리' }] : []),
        ...(isOwner || isPlatformAdmin || (isAdmin && org?.adminPermissions?.settings?.allowAccess)
          ? [{ to: '/settings', icon: Settings, label: '설정' }]
          : []),
        { to: '/mypage', icon: User, label: '마이페이지' },
      ],
    },
    {
      label: '❓ 도움말',
      items: [
        { to: '/faq', icon: HelpCircle, label: '사용 안내' },
        { to: '/inquiry', icon: MessageSquareHeart, label: '1:1 문의' },
      ],
    },
  ];

  const isActive = (to: string) => path === to || (to === '/cases' && path.startsWith('/case/'));

  return (
    <>
      {/* 1. 하단 메뉴 (탭 5개) */}
      <nav
        aria-label="하단 메뉴"
        className={`md:hidden fixed bottom-0 left-0 right-0 z-30 bg-card/95 backdrop-blur-md border-t border-border pb-safe shadow-lg ${typing ? 'hidden' : ''}`}
      >
        <div className="flex items-center justify-around h-14 px-1">
          {primaryTabs.map(tab => {
            const active = isActive(tab.to);
            const Icon = tab.icon;
            return (
              <Link
                key={tab.to}
                to={tab.to}
                aria-current={active ? 'page' : undefined}
                className={`flex-1 h-full flex flex-col items-center justify-center min-w-[56px] transition-colors ${
                  active ? 'text-primary font-bold' : 'text-muted-foreground'
                }`}
              >
                <Icon size={21} strokeWidth={active ? 2.2 : 1.8} aria-hidden="true" />
                <span className="text-xs mt-0.5 tracking-tight whitespace-nowrap">{tab.label}</span>
              </Link>
            );
          })}

          <button
            type="button"
            onClick={() => setIsDrawerOpen(true)}
            aria-label={pendingTgCount > 0 ? `더보기 (확인할 텔레그램 ${pendingTgCount}건)` : '더보기'}
            aria-expanded={isDrawerOpen}
            className={`flex-1 h-full flex flex-col items-center justify-center min-w-[56px] transition-colors ${
              isDrawerOpen ? 'text-primary font-bold' : 'text-muted-foreground'
            }`}
          >
            <span className="relative">
              <Grid3X3 size={21} strokeWidth={1.8} aria-hidden="true" />
              {pendingTgCount > 0 && (
                <span className="absolute -top-1 -right-1 w-2 h-2 rounded-full bg-rose-500" />
              )}
            </span>
            <span className="text-xs mt-0.5 tracking-tight">더보기</span>
          </button>
        </div>
      </nav>

      {/* 2. 더보기 시트 */}
      <AnimatePresence>
        {isDrawerOpen && (
          <div
            className="fixed inset-0 z-[100] bg-black/60 flex items-end md:hidden overscroll-contain"
            onClick={() => setIsDrawerOpen(false)}
          >
            <motion.div
              role="dialog"
              aria-modal="true"
              aria-label="전체 메뉴"
              initial={{ y: '100%' }}
              animate={{ y: 0 }}
              exit={{ y: '100%' }}
              transition={{ type: 'spring', damping: 28, stiffness: 350 }}
              className="w-full max-h-[88vh] bg-card text-card-foreground rounded-t-3xl shadow-2xl flex flex-col overflow-hidden pb-safe"
              onClick={e => e.stopPropagation()}
            >
              <div className="pt-2 flex justify-center" aria-hidden="true">
                <span className="w-10 h-1.5 rounded-full bg-muted-foreground/30" />
              </div>
              <div className="px-4 pt-2 pb-3 border-b border-border flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <h3 className="text-base font-bold text-foreground">전체 메뉴</h3>
                  <p className="text-xs text-muted-foreground mt-0.5 flex items-center gap-1.5 flex-wrap">
                    <span className="truncate">{org?.orgName}</span>
                    <span className={`px-2 py-0.5 rounded-full text-xs font-bold ${roleInfo.colorClass}`}>
                      {roleInfo.badgeText}
                    </span>
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setIsDrawerOpen(false)}
                  aria-label="메뉴 닫기"
                  className="w-10 h-10 flex items-center justify-center rounded-full text-muted-foreground hover:bg-muted transition-colors shrink-0"
                >
                  <X size={20} aria-hidden="true" />
                </button>
              </div>

              <div className="flex-1 overflow-y-auto overscroll-contain p-4 space-y-5">
                {/* 빠른 기능: 검색 · 화면 모드 (앱 안에서는 웹 상단바가 없으므로 여기서) */}
                <div className="grid grid-cols-2 gap-2">
                  {onOpenSearch && (
                    <button
                      type="button"
                      onClick={() => { setIsDrawerOpen(false); onOpenSearch(); }}
                      className="h-12 flex items-center justify-center gap-2 rounded-2xl border border-border bg-muted/50 text-sm font-semibold text-foreground"
                    >
                      <Search size={17} aria-hidden="true" /> 검색
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={toggleTheme}
                    className="h-12 flex items-center justify-center gap-2 rounded-2xl border border-border bg-muted/50 text-sm font-semibold text-foreground"
                  >
                    {theme === 'dark'
                      ? <><Sun size={17} aria-hidden="true" /> 밝은 화면</>
                      : <><Moon size={17} aria-hidden="true" /> 어두운 화면</>}
                  </button>
                </div>

                {fullGroups.map(group => (
                  <div key={group.label} className="space-y-2">
                    <p className="text-sm font-bold text-muted-foreground px-1">{group.label}</p>
                    <div className="grid grid-cols-2 gap-2">
                      {group.items.map(item => {
                        const active = isActive(item.to);
                        const Icon = item.icon;
                        const badge = 'badge' in item && typeof item.badge === 'number' ? item.badge : 0;
                        return (
                          <Link
                            key={item.to}
                            to={item.to}
                            onClick={() => setIsDrawerOpen(false)}
                            aria-current={active ? 'page' : undefined}
                            className={`min-h-[52px] flex items-center gap-2.5 px-3 py-2.5 rounded-2xl border transition-colors ${
                              active
                                ? 'bg-primary/10 border-primary/30 text-primary font-bold'
                                : 'bg-muted/40 border-border text-foreground font-medium'
                            }`}
                          >
                            <span className={`p-2 rounded-xl shrink-0 ${active ? 'bg-primary/15 text-primary' : 'bg-card text-muted-foreground shadow-2xs'}`}>
                              <Icon size={18} aria-hidden="true" />
                            </span>
                            <span className="min-w-0 flex-1 text-sm leading-tight line-clamp-2 break-keep">{item.label}</span>
                            {badge > 0 && (
                              <span className="px-1.5 py-0.5 rounded-full text-xs font-bold bg-rose-500 text-white shrink-0">
                                {badge}
                              </span>
                            )}
                          </Link>
                        );
                      })}
                    </div>
                  </div>
                ))}

                <div className="pt-2">
                  <button
                    type="button"
                    onClick={() => { setIsDrawerOpen(false); logout(); }}
                    className="w-full h-12 rounded-2xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200/80 dark:border-rose-900/60 text-rose-600 dark:text-rose-400 font-bold text-sm flex items-center justify-center gap-2 transition-colors"
                  >
                    <LogOut size={16} aria-hidden="true" />
                    <span>로그아웃</span>
                  </button>
                </div>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </>
  );
};
