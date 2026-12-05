// ==============================================================================
// services/sessionGuard.ts
// 1계정당 [PC 웹 1대] + [안드로이드 폰 1대] 단일 세션 강제화 및 중복 로그인 킥아웃
// 조직 라이선스 좌석 수 (maxSeats) 하드 리밋 검증
// ==============================================================================
import { supabase } from './supabase';
import { RealtimeChannel } from '@supabase/supabase-js';

export type SessionPlatform = 'web' | 'android';

export interface KickoutEvent {
  reason: 'duplicate_login' | 'seat_limit_exceeded' | 'admin_forced';
  platform: SessionPlatform;
  timestamp: number;
  message?: string;
}

export interface OrgSeatStatus {
  maxSeats: number;
  activeMembers: number;
  pendingInvites: number;
  totalOccupied: number;
  remainingSeats: number;
  isLimitReached: boolean;
}

/** 현재 실행 환경이 안드로이드 전용 앱인지 판별 */
export const detectCurrentPlatform = (): SessionPlatform => {
  if (typeof window === 'undefined') return 'web';
  const bridge = (window as any).AndroidBridge;
  if (bridge?.isAndroidApp?.() || bridge?.supportsAppSession?.()) {
    return 'android';
  }
  return 'web';
};

/**
 * 브라우저(기기)당 고유 ID 생성/유지.
 * 같은 브라우저의 여러 탭은 같은 ID를 써서 서로 끊지 않는다 (2026-12-05 [KIRO]: 탭 단위 sessionStorage였을 때
 * 새 탭을 열면 기존 탭이 킥아웃되고 공용 로그인 정보까지 지워져 두 탭이 모두 로그아웃됐다).
 * 다른 PC·다른 브라우저·다른 폰은 다른 ID → 같은 플랫폼 중복 로그인으로 킥아웃.
 */
const SESSION_ID_KEY = 'leadmaster_device_session_id';
export const getOrCreateSessionId = (): string => {
  if (typeof window === 'undefined') return 'server-session';
  let sid: string | null = null;
  try { sid = localStorage.getItem(SESSION_ID_KEY); } catch { /* 저장소 차단 */ }
  if (!sid) {
    // 이전 버전(탭 단위) ID가 있으면 이어서 쓴다 → 업데이트 직후 불필요한 킥아웃 방지
    try { sid = sessionStorage.getItem('leadmaster_session_id'); } catch { /* noop */ }
  }
  if (!sid) {
    sid = 'sess_' + Math.random().toString(36).substring(2, 11) + '_' + Date.now().toString(36);
  }
  try { localStorage.setItem(SESSION_ID_KEY, sid); } catch { /* noop */ }
  return sid;
};

/** 킥아웃 신호를 받았을 때 서버 기록으로 정말 교체됐는지 확인 (위조 신호로 로그아웃되지 않도록) */
const confirmSessionReplaced = async (platform: SessionPlatform, sessionId: string): Promise<boolean> => {
  if (!supabase) return false;
  // 새 기기가 등록 RPC를 마친 직후 신호를 보내지만, 순서가 어긋날 수 있어 잠깐 기다렸다 한 번 더 본다
  for (const waitMs of [0, 1500]) {
    if (waitMs) await new Promise(r => setTimeout(r, waitMs));
    try {
      const { data, error } = await supabase.rpc('check_user_session_valid', {
        p_platform: platform,
        p_session_id: sessionId,
      });
      if (!error && data === false) return true;
    } catch { /* 네트워크 오류면 이번에는 끊지 않는다 (하트비트가 다시 확인) */ }
  }
  return false;
};

let activeChannel: RealtimeChannel | null = null;
let heartbeatTimer: any = null;
let currentEmail: string | null = null;
let kickoutCallback: ((event: KickoutEvent) => void) | null = null;

/**
 * 실시간 세션 가드 초기화 및 중복 로그인 감시 시작
 */
export const startSessionGuard = async (
  email: string,
  userId?: string,
  onKickout?: (event: KickoutEvent) => void
): Promise<void> => {
  if (!email || !supabase) return;

  const cleanEmail = email.trim().toLowerCase();
  const platform = detectCurrentPlatform();
  const sessionId = getOrCreateSessionId();

  currentEmail = cleanEmail;
  if (onKickout) kickoutCallback = onKickout;

  // 1. 기존 채널 및 타이머 정리
  stopSessionGuard();

  // 2. DB에 현재 세션 등록 (RPC)
  try {
    const { data, error } = await supabase.rpc('register_user_session', {
      p_platform: platform,
      p_session_id: sessionId,
      p_user_agent: typeof navigator !== 'undefined' ? navigator.userAgent : null,
    });
    if (error) {
      console.warn('[SessionGuard] RPC register session warning:', error.message);
    } else {
      console.log('[SessionGuard] Registered active session:', platform, sessionId, data);
    }
  } catch (err) {
    console.warn('[SessionGuard] Failed to register session in DB:', err);
  }

  // 3. Supabase Realtime Broadcast 채널 구독 (0.1초 실시간 킥아웃 통지)
  const channelName = `session_guard_${cleanEmail.replace(/[^a-zA-Z0-9_-]/g, '_')}`;
  activeChannel = supabase.channel(channelName, {
    config: { broadcast: { self: false } },
  });

  activeChannel
    .on('broadcast', { event: 'kickout' }, ({ payload }) => {
      // 나에게 온 킥아웃 메시지인지 확인:
      // 동일 플랫폼(web이면 web, android면 android)이고 세션 ID가 나와 다르면 중복 로그인 발생!
      if (payload && payload.platform === platform && payload.newSessionId !== sessionId) {
        void confirmSessionReplaced(platform, sessionId).then((replaced) => {
          if (!replaced) {
            console.warn('[SessionGuard] Kickout signal ignored: server says this session is still valid.');
            return;
          }
          console.warn('[SessionGuard] Duplicate login detected! Triggering kickout.');
          if (kickoutCallback) {
            kickoutCallback({
              reason: 'duplicate_login',
              platform,
              timestamp: Date.now(),
              message: '동일한 계정으로 다른 기기(브라우저)에서 새로 로그인되었습니다.',
            });
          }
        });
      }
    })
    .subscribe((status) => {
      if (status === 'SUBSCRIBED') {
        // 구독 완료 시 다른 기기에 새 세션 시작 알림(브로드캐스트)을 보내어 이전 세션을 종료시킴
        activeChannel?.send({
          type: 'broadcast',
          event: 'kickout',
          payload: {
            platform,
            newSessionId: sessionId,
            timestamp: Date.now(),
            message: '동일한 계정으로 다른 기기(브라우저)에서 새로 로그인되었습니다.',
          },
        });
      }
    });

  // 4. 주기적 하트비트 검증 (45초 주기: 네트워크 복귀나 Realtime 미수신 시 안전망)
  heartbeatTimer = setInterval(async () => {
    if (!supabase || !currentEmail) return;
    try {
      const { data: isValid, error } = await supabase.rpc('check_user_session_valid', {
        p_platform: platform,
        p_session_id: sessionId,
      });

      if (!error && isValid === false) {
        console.warn('[SessionGuard] Heartbeat check failed! Session was replaced by another device.');
        if (kickoutCallback) {
          kickoutCallback({
            reason: 'duplicate_login',
            platform,
            timestamp: Date.now(),
            message: '동일한 계정으로 다른 기기(브라우저)에서 새로 로그인되었습니다.',
          });
        }
      }
    } catch (err) {
      // 네트워크 일시 오류 무시
    }
  }, 45000);
};

/**
 * 세션 가드 감시 중단
 */
export const stopSessionGuard = () => {
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
  if (activeChannel) {
    supabase?.removeChannel(activeChannel);
    activeChannel = null;
  }
  currentEmail = null;
};

/**
 * 조직 라이선스 좌석 수 (maxSeats) 및 잔여 좌석 상태 조회
 */
export const checkOrgSeatLimit = async (orgId: string): Promise<OrgSeatStatus> => {
  if (!supabase || !orgId) {
    return {
      maxSeats: 20,
      activeMembers: 0,
      pendingInvites: 0,
      totalOccupied: 0,
      remainingSeats: 20,
      isLimitReached: false,
    };
  }

  try {
    const { data, error } = await supabase.rpc('check_org_seat_availability', {
      p_org_id: orgId,
    });

    if (error || !data) {
      console.warn('[SessionGuard] check_org_seat_availability error:', error?.message);
      return {
        maxSeats: 0,
        activeMembers: 0,
        pendingInvites: 0,
        totalOccupied: 0,
        remainingSeats: 0,
        isLimitReached: true,
      };
    }

    return {
      maxSeats: Number(data.max_seats ?? 20),
      activeMembers: Number(data.active_members ?? 0),
      pendingInvites: Number(data.pending_invites ?? 0),
      totalOccupied: Number(data.total_occupied ?? 0),
      remainingSeats: Number(data.remaining_seats ?? 0),
      isLimitReached: Boolean(data.is_limit_reached),
    };
  } catch (err) {
    console.warn('[SessionGuard] Error checking seat availability:', err);
    return {
      maxSeats: 0,
      activeMembers: 0,
      pendingInvites: 0,
      totalOccupied: 0,
      remainingSeats: 0,
      isLimitReached: true,
    };
  }
};
