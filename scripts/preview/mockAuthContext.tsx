// 개발용: 화면 미리보기에서 진짜 AuthContext 대신 쓰는 가짜 로그인 정보.
// 배포 빌드에는 들어가지 않는다 (scripts/preview 전용 vite 설정에서만 별칭으로 바꿔 끼움).
// ?role=owner | admin | agent (기본 owner)
import React, { createContext, useContext, ReactNode } from 'react';
import { OWNER_FULL_PERMISSIONS, DEFAULT_TIER1_PERMISSIONS, HQ_ORG_ID } from '../../services/org';
import type { OrgInfo } from '../../services/org';

export const PLATFORM_HOST_EMAILS: string[] = [];
export const isHostEmail = (_email?: string | null): boolean => false;

export interface UserProfile { email: string; name: string; picture?: string; googlePicture?: string; customPicture?: string; }
export interface AuthNotice { isOpen: boolean; title: string; message: string; type: 'uninvited' | 'error' | 'warning' | 'info'; email?: string; }

const role = (new URLSearchParams(window.location.search).get('role') || 'owner') as OrgInfo['role'];

const org: OrgInfo = {
    userId: '11111111-1111-1111-1111-111111111111',
    orgId: HQ_ORG_ID,
    orgName: '미리보기 상담센터',
    role,
    displayName: role === 'agent' ? '김상담' : '박대표',
    isPlatformAdmin: false,
    uiMode: 'standard',
    adminPermissions: role === 'owner' ? OWNER_FULL_PERMISSIONS : role === 'admin' ? DEFAULT_TIER1_PERMISSIONS : undefined,
    teamName: '1팀',
};

const noop = () => { };
const noopAsync = async () => { };

const value = {
    isAuthenticated: true,
    user: { email: 'preview@example.com', name: org.displayName || '미리보기' } as UserProfile,
    org,
    isAdmin: role !== 'agent',
    isPlatformAdmin: false,
    allowedEmails: [] as string[],
    authNotice: null as AuthNotice | null,
    closeAuthNotice: noop,
    openAuthNotice: noop,
    loginWithGoogle: noop,
    sendEmailOtp: noopAsync,
    verifyEmailOtp: noopAsync,
    logout: noop,
    updateProfilePicture: noopAsync,
    updateDisplayName: noopAsync,
    updateOrgProfile: noopAsync,
    addAllowedEmail: noop,
    removeAllowedEmail: noop,
    kickoutEvent: null,
    confirmKickout: noop,
};

const Ctx = createContext(value);
export const useAuth = () => useContext(Ctx);
export const AuthProvider = ({ children }: { children?: ReactNode }) => <Ctx.Provider value={value}>{children}</Ctx.Provider>;
