import React, { createContext, useState, useContext, useEffect, useCallback, useMemo, useRef, ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { jwtDecode } from 'jwt-decode';
import {
  fetchAllowedEmails,
  addAllowedEmail as addAllowedEmailApi,
  removeAllowedEmail as removeAllowedEmailApi,
  subscribe,
  resetInitState
} from '../services/api';
import { supabase } from '../services/supabase';
import { OrgInfo, resolveOrg, loadCachedOrg, saveCachedOrg, clearOrgCache, ensureCacheOwner, isAdminRole, HQ_ORG_ID, fetchMyBlockReason, blockReasonNotice } from '../services/org';
import { syncAppSession, clearAppSession, syncAppSecurityProfile } from '../services/appBridge';
import { isRasterDataUrl, prepareAvatarForServer } from '../services/avatarService';
import { startSessionGuard, stopSessionGuard, KickoutEvent, detectCurrentPlatform, getOrCreateSessionId } from '../services/sessionGuard';

/** 플랫폼 총괄 최고관리자(HOST) 이메일 풀 */
export const PLATFORM_HOST_EMAILS = [
  'beanhull@gmail.com',
  '9981mark@gmail.com',
];

export const isHostEmail = (email?: string | null): boolean => {
  if (!email) return false;
  return PLATFORM_HOST_EMAILS.includes(email.trim().toLowerCase());
};

export interface UserProfile {
  email: string;
  name: string;
  picture?: string;
  googlePicture?: string;
  customPicture?: string;
}

export interface AuthNotice {
  isOpen: boolean;
  title: string;
  message: string;
  type: 'uninvited' | 'error' | 'warning' | 'info';
  email?: string;
}

interface AuthContextType {
  isAuthenticated: boolean;
  user: UserProfile | null;
  /** 소속 회사·역할. 확인 전이거나 확인 실패 시 null (기존 화이트리스트 방식으로 동작) */
  org: OrgInfo | null;
  /** 관리자 메뉴 표시 여부. 회사 정보를 아직 모르면 true (본사 사용자 화면이 갑자기 줄지 않게) */
  isAdmin: boolean;
  /** 플랫폼 총괄 최고관리자(HOST) 여부. 고객사 대표/관리자가 아닌 플랫폼 운영자("나") 전용 */
  isPlatformAdmin: boolean;
  allowedEmails: string[];
  authNotice: AuthNotice | null;
  closeAuthNotice: () => void;
  openAuthNotice: (notice: Omit<AuthNotice, 'isOpen'>) => void;
  loginWithGoogle: (credential: string) => void;
  sendEmailOtp: (email: string) => Promise<void>;
  verifyEmailOtp: (email: string, code: string) => Promise<void>;

  logout: () => void;
  updateProfilePicture: (newPictureUrl: string | null) => Promise<void>;
  updateDisplayName: (newName: string) => Promise<void>;
  updateOrgProfile: (updates: { orgName?: string; orgLogo?: string | null }) => Promise<void>;
  addAllowedEmail: (email: string) => void;
  removeAllowedEmail: (email: string) => void;
  /** 중복 로그인으로 인한 세션 종료 이벤트 */
  kickoutEvent: KickoutEvent | null;
  confirmKickout: () => void;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
};

// [FIX 2026-11-01] 예전에는 이 컴포넌트 안에 AuthProviderInternal 컴포넌트를 "정의"해서 썼다.
// 그러면 상태가 바뀔 때마다 컴포넌트 종류 자체가 새로 만들어져 화면 전체가 언마운트·재마운트된다.
// 회사 정보(org) 저장이 추가되면서 "저장 → 전체 재마운트 → 다시 조회 → 다시 저장"이 무한 반복됐다
// (TG연동 배지가 계속 새로고침되고 버튼이 안 먹던 문제). AuthProvider는 HashRouter 안에 있으므로
// useNavigate를 여기서 바로 쓰고, 내부 컴포넌트를 없앴다.
export const AuthProvider = ({ children }: { children?: ReactNode }) => {
  const navigate = useNavigate();

  const [isAuthenticated, setIsAuthenticated] = useState<boolean>(() => {
    return !!localStorage.getItem('authToken') || !!localStorage.getItem('userProfile') || localStorage.getItem('leadmaster_persistent_auth') === 'true';
  });

  const [user, setUser] = useState<UserProfile | null>(() => {
    const storedUser = localStorage.getItem('userProfile');
    if (!storedUser) return null;
    try {
      const parsed: UserProfile = JSON.parse(storedUser);
      const cleanEmail = parsed.email?.trim().toLowerCase();
      const customPic = cleanEmail ? localStorage.getItem(`leadmaster_custom_avatar_${cleanEmail}`) : null;
      if (customPic === 'NONE') {
        if (!parsed.googlePicture && parsed.picture) {
          parsed.googlePicture = parsed.picture;
        }
        parsed.customPicture = 'NONE';
        parsed.picture = undefined;
      } else if (customPic) {
        if (!parsed.googlePicture && parsed.picture && parsed.picture !== customPic) {
          parsed.googlePicture = parsed.picture;
        }
        parsed.customPicture = customPic;
        parsed.picture = customPic;
      } else if (parsed.picture && !parsed.googlePicture) {
        parsed.googlePicture = parsed.picture;
      }
      return parsed;
    } catch {
      return null;
    }
  });

  // 동적 이메일 리스트 관리 (API 연동)
  const [allowedEmails, setAllowedEmails] = useState<string[]>([]);

  // 소속 회사·역할 (멀티테넌트)
  const [org, setOrgState] = useState<OrgInfo | null>(() => loadCachedOrg());
  // 내용이 같으면 상태를 바꾸지 않는다 (불필요한 전체 재렌더링 방지)
  const setOrg = useCallback((next: OrgInfo | null) => {
    setOrgState(prev => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
  }, []);

  // allowedEmails는 콜백 안에서 최신값을 읽기 위해 ref로도 보관
  const allowedEmailsRef = useRef<string[]>([]);
  const logoutRef = useRef<(() => Promise<void>) | null>(null);
  allowedEmailsRef.current = allowedEmails;

  // 톤앤매너 통일 커스텀 알림/경고 팝업 상태 (미초대 계정, 로그인 실패 등)
  const [authNotice, setAuthNotice] = useState<AuthNotice | null>(null);
  const closeAuthNotice = useCallback(() => setAuthNotice(null), []);
  const openAuthNotice = useCallback((notice: Omit<AuthNotice, 'isOpen'>) => {
    setAuthNotice({ ...notice, isOpen: true });
  }, []);

  // 중복 로그인 킥아웃 상태 관리
  const [kickoutEvent, setKickoutEvent] = useState<KickoutEvent | null>(null);

  useEffect(() => {
    // 초기 로드: 로컬 캐시 또는 API에서 가져오기
    fetchAllowedEmails().then(setAllowedEmails);

    // 실시간 업데이트 구독 (다른 탭/기기 동기화)
    // [Fix] Only update state if value actually changed to prevent unnecessary re-renders
    const unsubscribe = subscribe(async () => {
      const newEmails = await fetchAllowedEmails();
      setAllowedEmails(prev => {
        // Compare arrays - only update if different
        const prevStr = JSON.stringify([...prev].sort());
        const newStr = JSON.stringify([...newEmails].sort());
        if (prevStr !== newStr) {
          return newEmails;
        }
        return prev; // Return same reference to prevent re-render
      });
    });
    return () => unsubscribe();
  }, []);

  // [멀티테넌트] 로그인 권한은 이제 "회사 멤버" 기준이다.
  // 마이페이지에서 이메일을 추가하면 기존 목록에 더해 같은 회사 관리자 초대도 만든다 (정식 멤버 관리 화면 전까지 임시).
  const addAllowedEmail = useCallback(async (email: string) => {
    const newList = await addAllowedEmailApi(email);
    setAllowedEmails(newList);
    const currentOrg = loadCachedOrg();
    if (supabase && currentOrg) {
      const { error } = await supabase
        .from('org_invites')
        .upsert({ org_id: currentOrg.orgId, email: email.trim().toLowerCase(), role: 'admin' },
                { onConflict: 'org_id,email', ignoreDuplicates: true });
      if (error) console.warn('[Auth] org invite create failed:', error.message);
    }
  }, []);

  const removeAllowedEmail = useCallback(async (email: string) => {
    const newList = await removeAllowedEmailApi(email);
    setAllowedEmails(newList);
    const currentOrg = loadCachedOrg();
    if (supabase && currentOrg) {
      // 아직 수락 전인 초대만 취소 (이미 멤버가 된 계정은 멤버 관리에서 해제)
      await supabase.from('org_invites').delete()
        .eq('org_id', currentOrg.orgId).eq('email', email.trim().toLowerCase()).is('accepted_at', null);
    }
  }, []);

  const loginWithGoogle = useCallback(async (credential: string) => {
    try {
      // 1. Google ID Token 디코딩
      const decoded: any = jwtDecode(credential);
      const { email, name, picture } = decoded;
      const cleanEmail = email?.trim().toLowerCase();
      const customPic = cleanEmail ? localStorage.getItem(`leadmaster_custom_avatar_${cleanEmail}`) : null;
      let finalPicture: string | undefined = picture;
      if (customPic === 'NONE') {
        finalPicture = undefined;
      } else if (customPic) {
        finalPicture = customPic;
      }
      const userProfile: UserProfile = {
        email,
        name,
        googlePicture: picture,
        customPicture: customPic || undefined,
        picture: finalPicture,
      };

      // 2. Supabase 로그인 (회사 소속 확인을 위해 먼저 로그인한다. 데이터 권한은 DB(RLS)가 막는다)
      if (supabase) {
        const { error } = await supabase.auth.signInWithIdToken({
          provider: 'google',
          token: credential,
        });

        if (error) {
          console.error("Supabase Auth Failed:", error);
          setAuthNotice({
            isOpen: true,
            title: '로그인 실패',
            message: `로그인 처리에 실패했습니다.\n사유: ${error.message}\n(서버 일시적 오류일 수 있습니다)`,
            type: 'error',
            email,
          });
          return;
        }
      }

      // 3. 소속 회사 확인 (초대가 있으면 자동 수락)
      let orgInfo: OrgInfo | null = null;
      let orgChecked = false;
      try {
        orgInfo = await resolveOrg();
        orgChecked = true;
      } catch (e) {
        console.warn('[Auth] Org check failed, falling back to allowed email list:', e);
      }

      // 👑 플랫폼 호스트 프리패스: 소속 org가 없거나 미초대 상태라도 HQ 본사 마스터 권한 자동 부여
      if (isHostEmail(email)) {
        if (!orgInfo) {
          orgInfo = {
            userId: decoded.sub || 'host-user',
            orgId: HQ_ORG_ID,
            orgName: '리드마스터 HQ 관리국',
            role: 'owner',
            displayName: name || '플랫폼 호스트',
            isPlatformAdmin: true,
            uiMode: 'standard',
          };
        } else {
          orgInfo.isPlatformAdmin = true;
        }
      }

      if (!orgInfo) {
        // 회사 확인이 안 되면(네트워크 오류 등) 기존 허용 이메일 목록으로 판단 (본사 사용자 잠김 방지)
        const allowedByList = !orgChecked && allowedEmailsRef.current.includes(email);
        if (!allowedByList) {
          // [2026-12-07 KIRO] 회사 소속인데 막힌 경우(체험 만료·회사 중지·계정 중지)는 그 이유를 보여준다
          const block = orgChecked ? await fetchMyBlockReason() : null;
          // scope local: 이 브라우저만 로그아웃 (기본값 global은 폰 앱 세션까지 끊는다)
          if (supabase) await supabase.auth.signOut({ scope: 'local' });
          if (block) {
            const n = blockReasonNotice(block);
            setAuthNotice({ isOpen: true, title: n.title, message: n.message, type: 'warning', email });
            return;
          }
          setAuthNotice({
            isOpen: true,
            title: orgChecked ? '초대받지 않은 계정입니다' : '접근 권한 확인 실패',
            message: orgChecked
              ? '접속하신 구글 계정으로 등록된 회사가 없습니다.\n\n신규 도입을 원하시는 대표님이시라면 가입 신청서를 작성해 주시면 10분 내로 승인 및 전용 워크스페이스를 개설해 드립니다.\n(기존 회사 상담원/관리자이신 경우 소속 회사 관리자에게 초대를 요청하세요)'
              : '접근 권한을 확인하지 못했습니다.\n잠시 후 다시 시도해주세요.',
            type: orgChecked ? 'uninvited' : 'error',
            email,
          });
          return;
        }
      } else {
        // 같은 PC에서 다른 회사·계정으로 로그인한 경우 이전 캐시 삭제
        if (ensureCacheOwner(orgInfo)) resetInitState();
        setOrg(orgInfo);
        // 안드로이드 앱 안이면 앱 전용 세션 및 보안 설정 전달 (앱 밖이면 아무것도 안 함)
        syncAppSession(orgInfo.userId);
        syncAppSecurityProfile(orgInfo.securityProfile);
      }

      localStorage.setItem('authToken', credential);
      localStorage.setItem('userProfile', JSON.stringify(userProfile));
      localStorage.setItem('managerName', orgInfo?.displayName || name);
      localStorage.setItem('leadmaster_persistent_auth', 'true');

      setIsAuthenticated(true);
      setUser(userProfile);
      if (isHostEmail(email)) {
        navigate('/platform');
      } else {
        navigate('/');
      }

    } catch (error) {
      console.error('Login Failed', error);
      setAuthNotice({
        isOpen: true,
        title: '로그인 오류',
        message: '로그인 처리 중 오류가 발생했습니다. 잠시 후 다시 시도해주세요.',
        type: 'error',
      });
    }
  }, [navigate, setOrg]);

  const sendEmailOtp = useCallback(async (email: string) => {
    if (!supabase) throw new Error('Supabase 데이터베이스가 연결되지 않았습니다.');
    const cleanEmail = email.trim().toLowerCase();
    const { error } = await supabase.auth.signInWithOtp({
      email: cleanEmail,
      options: { shouldCreateUser: true }
    });
    if (error) throw error;
  }, []);

  const verifyEmailOtp = useCallback(async (email: string, code: string) => {
    if (!supabase) throw new Error('Supabase 데이터베이스가 연결되지 않았습니다.');
    const cleanEmail = email.trim().toLowerCase();
    const cleanCode = code.trim();
    const { data, error } = await supabase.auth.verifyOtp({
      email: cleanEmail,
      token: cleanCode,
      type: 'email'
    });
    if (error || !data.session) {
      throw error || new Error('인증번호가 일치하지 않거나 만료되었습니다.');
    }

    const authUser = data.session.user;
    const userEmail = authUser.email || cleanEmail;
    const name = authUser.user_metadata?.full_name || userEmail.split('@')[0];
    const googlePic = authUser.user_metadata?.avatar_url;
    const cleanMail = userEmail.trim().toLowerCase();
    const customPic = cleanMail ? localStorage.getItem(`leadmaster_custom_avatar_${cleanMail}`) : null;
    let finalPicture: string | undefined = googlePic;
    if (customPic === 'NONE') {
      finalPicture = undefined;
    } else if (customPic) {
      finalPicture = customPic;
    }
    const userProfile: UserProfile = {
      email: userEmail,
      name,
      googlePicture: googlePic,
      customPicture: customPic || undefined,
      picture: finalPicture,
    };

    // 소속 회사 확인 (초대가 있으면 자동 수락)
    let orgInfo: OrgInfo | null = null;
    let orgChecked = false;
    try {
      orgInfo = await resolveOrg();
      orgChecked = true;
    } catch (e) {
      console.warn('[Auth] Org check failed:', e);
    }

    // 👑 플랫폼 호스트 프리패스
    if (isHostEmail(userEmail)) {
      if (!orgInfo) {
        orgInfo = {
          userId: authUser.id,
          orgId: HQ_ORG_ID,
          orgName: '리드마스터 HQ 관리국',
          role: 'owner',
          displayName: name || '플랫폼 호스트',
          isPlatformAdmin: true,
          uiMode: 'standard',
        };
      } else {
        orgInfo.isPlatformAdmin = true;
      }
    }

    if (!orgInfo) {
      const allowedByList = !orgChecked && allowedEmailsRef.current.includes(userEmail);
      if (!allowedByList && !isHostEmail(userEmail)) {
        if (supabase) await supabase.auth.signOut({ scope: 'local' });
        throw new Error(orgChecked
          ? '초대받지 않은 계정입니다.\n회사 관리자에게 초대를 요청하세요.'
          : '접근 권한을 확인하지 못했습니다.\n잠시 후 다시 시도해주세요.');
      }
    } else {
      if (ensureCacheOwner(orgInfo)) resetInitState();
      setOrg(orgInfo);
      syncAppSession(orgInfo.userId);
      syncAppSecurityProfile(orgInfo.securityProfile);
    }

    localStorage.setItem('userProfile', JSON.stringify(userProfile));
    localStorage.setItem('managerName', orgInfo?.displayName || name);
    localStorage.setItem('leadmaster_persistent_auth', 'true');

    setIsAuthenticated(true);
    setUser(userProfile);
    if (isHostEmail(userEmail)) {
      navigate('/platform');
    } else {
      navigate('/');
    }
  }, [navigate, setOrg]);

  // [Session Recovery] - Non-destructive with Supabase refreshSession
  useEffect(() => {
    let cancelled = false;

    const restoreSupabaseSession = async () => {
      if (!isAuthenticated || !supabase) return;

      try {
        // 1. 현재 세션 확인
        const { data: { session } } = await supabase.auth.getSession();
        if (session) return;

        // 2. Supabase 자체 refresh token으로 세션 복구 시도 (장기 지속)
        const { data: refreshData } = await supabase.auth.refreshSession();
        if (refreshData?.session) {
          console.log('[Auth] Supabase session restored via refresh token');
          return;
        }

        // 3. 저장된 Google 토큰이 있으면 시도
        const token = localStorage.getItem('authToken');
        if (token) {
          const { data: signInData, error } = await supabase.auth.signInWithIdToken({
            provider: 'google',
            token: token,
          });
          if (signInData?.session && !error) {
            console.log('[Auth] Supabase session restored via Google token');
            return;
          }
        }

        // 세션 복구 실패 시에도 alert()나 강제 logout()을 호출하지 않음
        // 로컬 캐시로 계속 정상 사용 가능하며, 사용자를 강제로 튕겨내지 않음
        console.warn('[Auth] Background session restore unready; continuing with local state.');
      } catch (e) {
        console.warn('[Auth] Supabase session check error:', e);
      }
    };

    restoreSupabaseSession().then(async () => {
      // 로그인된 상태로 앱을 열었을 때 회사·역할을 한 번 다시 확인 (역할 변경·회사 정지 반영)
      if (!isAuthenticated || cancelled) return;
      try {
        const info = await resolveOrg();
        if (cancelled) return;
        if (info) {
          if (ensureCacheOwner(info)) {
            // 다른 회사·계정의 캐시였음 → 깨끗한 상태로 다시 로드 (한 번만 일어남)
            window.location.reload();
            return;
          }
          setOrg(info);
          syncAppSession(info.userId);
          syncAppSecurityProfile(info.securityProfile);
        } else {
          setOrg(null);
          // [2026-12-07 KIRO] 로그인해 있는 동안 회사가 막혔으면(체험 만료·회사 중지·계정 중지) 이유를 보여주고 로그아웃.
          // 예전엔 회사 정보만 비워져 이전 목록이 화면에 남았다 (체크리스트 S-10). 플랫폼 HOST는 제외.
          if (!isHostEmail(user?.email)) {
            const block = await fetchMyBlockReason();
            if (cancelled) return;
            if (block) {
              const n = blockReasonNotice(block);
              setAuthNotice({ isOpen: true, title: n.title, message: n.message, type: 'warning' });
              await logoutRef.current?.();
            }
          }
        }
      } catch (e) {
        console.warn('[Auth] Background org check failed (using cached org):', e);
      }
    });

    // [Mobile WebView / PC Tab Fix] 탭 복귀 시 조용히 세션 복구
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        restoreSupabaseSession();
      }
    };
    window.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('focus', restoreSupabaseSession);

    return () => {
      cancelled = true;
      window.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('focus', restoreSupabaseSession);
    };
  }, [isAuthenticated, setOrg]);

  // [2026-12-07 KIRO] S-10 보강: 계정 정지·회사 중지·체험 만료를 로그인 중에도 감지한다.
  // 예전엔 페이지를 완전히 새로 열 때(위 effect) 한 번만 확인해서, 앱으로 돌아오거나 탭을 바꾸는 것만으로는
  // 정지된 계정이 계속 화면을 쓰고 있었다 (대표님 테스트 12-07). 화면 복귀 때 + 1분마다 확인.
  useEffect(() => {
    if (!isAuthenticated || !supabase || isHostEmail(user?.email)) return;
    let stopped = false;
    let running = false;
    let lastAt = 0;
    const check = async (force = false) => {
      if (stopped || running) return;
      if (!force && Date.now() - lastAt < 20_000) return; // 포커스·복귀가 몰려도 20초에 한 번
      running = true;
      lastAt = Date.now();
      try {
        const block = await fetchMyBlockReason();
        if (stopped || !block) return;
        stopped = true;
        const n = blockReasonNotice(block);
        setAuthNotice({ isOpen: true, title: n.title, message: n.message, type: 'warning', email: user?.email });
        await logoutRef.current?.();
      } finally {
        running = false;
      }
    };
    const onVisible = () => { if (document.visibilityState === 'visible') check(); };
    const timer = setInterval(() => { if (document.visibilityState === 'visible') check(true); }, 60_000);
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);
    return () => {
      stopped = true;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onVisible);
    };
  }, [isAuthenticated, user?.email]);

  // [SessionGuard] 1계정당 PC 1대 + 폰 1대 단일 활성 세션 보장 및 중복 로그인 감시
  useEffect(() => {
    if (!isAuthenticated || !user?.email) {
      stopSessionGuard();
      return;
    }

    startSessionGuard(user.email, org?.userId, (event) => {
      console.warn('[AuthContext] Received duplicate login kickout event:', event);
      setKickoutEvent(event);
    });

    return () => {
      stopSessionGuard();
    };
  }, [isAuthenticated, user?.email, org?.userId]);

  const logout = useCallback(async () => {
    stopSessionGuard();
    clearAppSession();
    // scope local: 이 기기만 로그아웃. 기본값(global)은 같은 계정의 폰 앱 세션까지 폐기해서
    // 앱이 전화·문자 요청을 조용히 못 받게 된다 (2026-11-01 문자 미발송 원인)
    if (supabase) await supabase.auth.signOut({ scope: 'local' });
    resetInitState(); // [SYNC FIX] 재로그인 시 데이터 재초기화 및 로컬/세션 캐시 완전 소각
    localStorage.removeItem('authToken');
    localStorage.removeItem('userProfile');
    localStorage.removeItem('isAuthenticated');
    localStorage.removeItem('leadmaster_persistent_auth');
    try { sessionStorage.clear(); } catch {}
    clearOrgCache();
    setOrg(null);
    setIsAuthenticated(false);
    setUser(null);
    navigate('/login');
  }, [navigate, setOrg]);

  // 위쪽 effect(세션 복구 후 회사 재확인)에서 쓰기 위해 최신 logout을 ref로 보관
  logoutRef.current = logout;

  const confirmKickout = useCallback(() => {
    setKickoutEvent(null);
    logout();
  }, [logout]);

  /** 사용자 대표 프로필 사진 커스텀 변경 / 복원 */
  const updateProfilePicture = useCallback(async (newPictureUrl: string | null) => {
    if (!user) return;
    const cleanEmail = user.email.trim().toLowerCase();
    const emailKey = `leadmaster_custom_avatar_${cleanEmail}`;
    let updatedPicture: string | undefined;

    // [2026-12-08 KIRO] X-16: base64 사진은 먼저 96px로 줄여 저장소(avatars)에 올리고 주소로 바꾼다.
    // 기기 저장소·DB·화면 모두 그 주소만 쓴다. (업로드 실패면 여기서 멈추고 오류 표시)
    if (isRasterDataUrl(newPictureUrl)) {
      if (!org?.orgId || !org?.userId) throw new Error('회사 정보를 확인한 뒤 다시 시도해 주세요.');
      newPictureUrl = await prepareAvatarForServer(newPictureUrl, org.orgId, org.userId);
    }

    if (newPictureUrl === 'NONE') {
      localStorage.setItem(emailKey, 'NONE');
      updatedPicture = undefined;
    } else if (newPictureUrl) {
      localStorage.setItem(emailKey, newPictureUrl);
      updatedPicture = newPictureUrl;
    } else {
      localStorage.removeItem(emailKey);
      updatedPicture = user.googlePicture || undefined;
    }

    const updatedUser: UserProfile = {
      ...user,
      customPicture: newPictureUrl || undefined,
      picture: updatedPicture,
    };

    localStorage.setItem('userProfile', JSON.stringify(updatedUser));
    setUser(updatedUser);

    // [2026-12-07 KIRO] P0: 직접 올린 사진(data:image/... base64, 약 45KB)을 로그인 정보(user_metadata)에 넣으면
    // 그 내용이 로그인 토큰(JWT)에 통째로 들어가 모든 서버 요청 머리글이 100KB를 넘고 서버 앞단이 520으로 거부한다
    // → 그 계정은 데이터가 전혀 안 보이고 정지·로그아웃 확인도 못 한다 (테스트 tm 상담원 실제 발생).
    // 사진은 이 기기 저장소에만 두고(위 localStorage), 로그인 정보에는 짧은 주소(구글 사진 등)만 남긴다.
    if (supabase) {
      const { error: rpcErr } = await supabase.rpc('update_my_avatar', {
        p_avatar_url: newPictureUrl,
      });
      if (rpcErr) {
        console.error('[Auth] update_my_avatar RPC failed:', rpcErr.message);
        throw new Error(`프로필 사진 서버 저장 실패: ${rpcErr.message}`);
      }
      if (org?.orgId) {
        const syncKey = `leadmaster_avatar_synced_${org.orgId}_${cleanEmail}`;
        if (newPictureUrl) {
          localStorage.setItem(syncKey, `${newPictureUrl.length}:${newPictureUrl.slice(0, 64)}`);
        } else {
          localStorage.removeItem(syncKey);
        }
      }

      const isShortUrl = (v?: string | null) => !!v && /^https?:\/\//i.test(v) && v.length <= 500;
      try {
        await supabase.auth.updateUser({
          data: {
            avatar_url: isShortUrl(updatedPicture) ? updatedPicture : (isShortUrl(user.googlePicture) ? user.googlePicture : null),
            custom_avatar: null,
          }
        });
      } catch (err) {
        console.warn('[Auth] Supabase avatar sync failed (local updated):', err);
      }
    }
  }, [user, org?.orgId, org?.userId]);

  /** 활동명(표시 이름) 변경: AuthContext + org_members.display_name + Auth user_metadata 전사 동기화 */
  const updateDisplayName = useCallback(async (newName: string) => {
    const clean = newName.trim().slice(0, 40);
    if (!clean) throw new Error('표시할 이름을 입력해 주세요.');

    localStorage.setItem('leadmaster_manager_name', clean);
    localStorage.setItem('managerName', clean);

    if (user) {
      const updatedUser: UserProfile = { ...user, name: clean };
      localStorage.setItem('userProfile', JSON.stringify(updatedUser));
      setUser(updatedUser);
    }

    if (org) {
      const updatedOrg: OrgInfo = { ...org, displayName: clean };
      saveCachedOrg(updatedOrg);
      setOrg(updatedOrg);
    }

    if (supabase) {
      const { error: rpcErr } = await supabase.rpc('update_my_display_name', { p_display_name: clean });
      if (rpcErr) {
        console.warn('[Auth] update_my_display_name RPC warning:', rpcErr.message);
      }
      try {
        await supabase.auth.updateUser({
          data: { full_name: clean, name: clean },
        });
      } catch (err) {
        console.warn('[Auth] Supabase user_metadata name sync warning:', err);
      }
    }
  }, [user, org, setOrg]);

  /** TM대표 전용: 회사명 및 회사 대표 사진(로고) 변경 및 전사 동기화 */
  const updateOrgProfile = useCallback(async (updates: { orgName?: string; orgLogo?: string | null }) => {
    if (!org) return;

    const customKey = `leadmaster_org_custom_${org.orgId}`;
    let existingCustom: any = {};
    try {
      existingCustom = JSON.parse(localStorage.getItem(customKey) || '{}');
    } catch {}

    const newOrgName = updates.orgName !== undefined && updates.orgName.trim()
      ? updates.orgName.trim()
      : (existingCustom.orgName || org.orgName);
    const newOrgLogo = updates.orgLogo !== undefined
      ? (updates.orgLogo || undefined)
      : (existingCustom.orgLogo || org.orgLogo);

    const customToSave = {
      ...existingCustom,
      orgName: newOrgName,
      orgLogo: newOrgLogo || null,
    };
    localStorage.setItem(customKey, JSON.stringify(customToSave));

    const updatedOrg: OrgInfo = {
      ...org,
      orgName: newOrgName,
      orgLogo: newOrgLogo,
    };
    saveCachedOrg(updatedOrg);
    setOrg(updatedOrg);

    // Supabase DB organizations 이름 업데이트 시도
    if (supabase && updates.orgName?.trim()) {
      try {
        await supabase.from('organizations').update({ name: newOrgName }).eq('id', org.orgId);
      } catch (err) {
        console.warn('[Auth] Supabase organization name update failed (local updated):', err);
      }
    }
  }, [org, setOrg]);

  // [Security Feature 5] 관리자에 의한 원클릭 세션 즉시 강제 파기 (Instant Session Revoke) 실시간 수신
  useEffect(() => {
    if (!org || !supabase || !isAuthenticated) return;

    const channel = supabase.channel(`org-${org.orgId}-security`)
      .on('broadcast', { event: 'session_revoked' }, (payload: any) => {
        const targetUserId = payload.payload?.userId;
        if (targetUserId && targetUserId === org.userId) {
          // 위조 신호 방지: 서버 기록(session_revoked_at)으로 실제 강제 종료됐는지 확인한 뒤에만 로그아웃
          void (async () => {
            try {
              const { data, error } = await supabase!.rpc('check_user_session_valid', {
                p_platform: detectCurrentPlatform(),
                p_session_id: getOrCreateSessionId(),
              });
              if (error || data !== false) {
                console.warn('[Security] Revoke signal ignored: session still valid on server.');
                return;
              }
            } catch {
              return; // 네트워크 오류: 하트비트(45초)가 다시 확인한다
            }
            console.warn('[Security] Active session was revoked by administrator.');
            setAuthNotice({
              isOpen: true,
              title: '세션 강제 종료',
              message: '관리자에 의해 계정 세션이 강제 종료되었습니다.\n보안을 위해 다시 로그인해 주세요.',
              type: 'warning',
            });
            logout();
          })();
        }
      })
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [org, isAuthenticated, logout]);

  // [2026-12-08] 기존 localStorage에만 저장되어 있던 커스텀 대표 사진을 DB(org_members.avatar_url)로 1회 자동 동기화
  useEffect(() => {
    if (!isAuthenticated || !org?.orgId || !user?.email || !supabase) return;
    const cleanEmail = user.email.trim().toLowerCase();
    const customPic = localStorage.getItem(`leadmaster_custom_avatar_${cleanEmail}`);
    if (!customPic) return;

    const syncKey = `leadmaster_avatar_synced_${org.orgId}_${cleanEmail}`;
    const sig = `${customPic.length}:${customPic.slice(0, 64)}`;
    if (localStorage.getItem(syncKey) === sig) return;

    void (async () => {
      try {
        // [2026-12-08 KIRO] X-16: 예전 base64 사진은 96px로 줄여 저장소에 올린 주소로 바꿔 동기화
        let value: string | null = customPic;
        if (isRasterDataUrl(customPic)) {
          if (!org.userId) return;
          value = await prepareAvatarForServer(customPic, org.orgId, org.userId);
          if (value) {
            localStorage.setItem(`leadmaster_custom_avatar_${cleanEmail}`, value);
            setUser(prev => (prev ? { ...prev, picture: value || prev.picture, customPicture: value || undefined } : prev));
          }
        }
        const { error } = await supabase!.rpc('update_my_avatar', { p_avatar_url: value });
        if (!error) {
          localStorage.setItem(syncKey, value ? `${value.length}:${value.slice(0, 64)}` : sig);
        }
      } catch (err) {
        console.warn('[Auth] Auto-backfill avatar failed:', err);
      }
    })();
  }, [isAuthenticated, org?.orgId, org?.userId, user?.email]);

  // [권한 보안 강화] 관리자(owner·admin)만 관리자 권한 부여.
  // 시스템 호스트(beanhull@gmail.com, 9981mark@gmail.com)는 항상 관리자이며, 소속/역할이 확인되지 않은 일반 계정은 기본적으로 false (비관리자)
  const isAdmin = useMemo(() => {
    if (isHostEmail(user?.email)) return true;
    if (org) return isAdminRole(org.role);
    return false;
  }, [user?.email, org]);

  // [플랫폼 총괄 최고관리자] 플랫폼 HOST/슈퍼관리자 (고객사 대표·관리자가 아닌 플랫폼 마스터 "나")
  const isPlatformAdmin = useMemo(() => {
    return isHostEmail(user?.email) || !!org?.isPlatformAdmin;
  }, [user?.email, org?.isPlatformAdmin]);

  const value = useMemo(() => ({
    isAuthenticated, user, org, isAdmin, isPlatformAdmin, allowedEmails,
    authNotice, closeAuthNotice, openAuthNotice,
    loginWithGoogle, sendEmailOtp, verifyEmailOtp, logout, updateProfilePicture, updateDisplayName, updateOrgProfile, addAllowedEmail, removeAllowedEmail,
    kickoutEvent, confirmKickout,
  }), [isAuthenticated, user, org, isAdmin, isPlatformAdmin, allowedEmails, authNotice, closeAuthNotice, openAuthNotice, loginWithGoogle, sendEmailOtp, verifyEmailOtp, logout, updateProfilePicture, updateDisplayName, updateOrgProfile, addAllowedEmail, removeAllowedEmail, kickoutEvent, confirmKickout]);

  return (
    <AuthContext.Provider value={value}>
      {children}
    </AuthContext.Provider>
  );
};
