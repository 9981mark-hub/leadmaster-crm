// ==============================================================================
// utils/nightCall.ts — 야간(21:00~08:00, 한국 시간) 발신 규칙 (2026-12-07 [KIRO])
// 정보통신망법 제50조: 오후 9시~다음 날 오전 8시 영리 목적 광고성 연락은 별도 동의 필요.
// - 오토콜: 회사 설정 nightAutodialBlock(기본 켜짐, HOST만 변경)이면 서버(DB 트리거 061)가 막는다.
// - 직접 거는 전화: 막지 않고 경고만 (고객이 먼저 야간 연락을 요청하는 경우가 있음).
// ==============================================================================
import { supabase } from '../services/supabase';

export const NIGHT_START_HOUR = 21;
export const NIGHT_END_HOUR = 8;

export const NIGHT_AUTODIAL_MESSAGE =
  '야간(오후 9시~오전 8시)에는 오토콜이 자동으로 멈춥니다. 오전 8시 이후에 다시 시작해 주세요.';

/** 한국 시간 기준 시(0~23) */
export const kstHour = (now: Date = new Date()): number => {
  const h = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Seoul', hour: 'numeric', hourCycle: 'h23' }).format(now);
  const n = parseInt(h, 10);
  return Number.isFinite(n) ? n % 24 : now.getHours();
};

/** 지금이 야간 발신 시간(21~08시, 한국 시간)인지 */
export const isNightCallTime = (now: Date = new Date()): boolean => {
  const h = kstHour(now);
  return h >= NIGHT_START_HOUR || h < NIGHT_END_HOUR;
};

/** 서버가 돌려준 오류가 야간 오토콜 차단 때문인지 */
export const isNightCallBlockedError = (err: unknown): boolean => {
  const msg = typeof err === 'string' ? err : (err as any)?.message || (err as any)?.details || '';
  return String(msg).includes('NIGHT_CALL_BLOCKED');
};

export class NightCallBlockedError extends Error {
  constructor() {
    super(NIGHT_AUTODIAL_MESSAGE);
    this.name = 'NightCallBlockedError';
  }
}

export interface NightCallStatus {
  night: boolean;
  enabled: boolean;
  blocked: boolean;
}

/**
 * 내 회사 기준 오토콜 야간 차단 상태 (서버 시계 기준).
 * 서버(061) 적용 전이거나 조회 실패 시: 기기 시계 기준 + 차단 켜짐으로 판단 (안전 쪽).
 */
export const fetchNightCallStatus = async (): Promise<NightCallStatus> => {
  if (supabase) {
    try {
      const { data, error } = await supabase.rpc('get_night_call_status');
      if (!error && data && typeof data === 'object') {
        return { night: !!(data as any).night, enabled: (data as any).enabled !== false, blocked: !!(data as any).blocked };
      }
    } catch { /* 아래 기본값 */ }
  }
  const night = isNightCallTime();
  return { night, enabled: true, blocked: night };
};

const WARN_KEY = 'lm_night_manual_call_ok_until';

/**
 * 직접 거는 전화 전에 부르는 야간 경고. 낮이면 바로 true.
 * 야간이면 우리 스타일 커스텀 확인 모달(lm:system-confirm)을 띄우고, [전화 걸기]하면 10분 동안 다시 묻지 않는다.
 */
export const confirmNightManualCall = async (): Promise<boolean> => {
  if (!isNightCallTime()) return true;
  try {
    const until = Number(sessionStorage.getItem(WARN_KEY) || 0);
    if (until > Date.now()) return true;
  } catch { /* ignore */ }

  const message =
    '지금은 야간(오후 9시~오전 8시)입니다.\n\n' +
    '정보통신망법상 이 시간의 광고성 연락은 고객의 별도 동의가 필요합니다.\n' +
    '고객이 이 시간 통화를 먼저 요청한 경우에만 거세요.\n\n' +
    '전화를 거시겠습니까?';

  const ok = await new Promise<boolean>((resolve) => {
    if (typeof window === 'undefined') {
      resolve(true);
      return;
    }
    let handled = false;
    window.dispatchEvent(
      new CustomEvent('lm:system-confirm', {
        detail: {
          title: '야간 발신 안내 (오후 9시 ~ 오전 8시)',
          message,
          type: 'warning',
          confirmText: '전화 걸기',
          cancelText: '취소',
          resolve: (res: boolean) => {
            handled = true;
            resolve(res);
          },
        },
      })
    );
    // ConfirmDialogProvider 미마운트 예외 폴백
    setTimeout(() => {
      if (!handled && !document.querySelector('[role="dialog"]')) {
        resolve(window.confirm(message));
      }
    }, 80);
  });

  if (ok) {
    try { sessionStorage.setItem(WARN_KEY, String(Date.now() + 10 * 60 * 1000)); } catch { /* ignore */ }
  }
  return ok;
};
