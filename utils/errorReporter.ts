// 2026-12-09 [KIRO]: 웹 오류 자동 보고 (DB 072 report_client_error → HOST 운영 상태 화면)
// - 개인정보(메일·전화번호·긴 숫자)는 보내기 전에 가린다 (서버도 한 번 더 가림)
// - 같은 오류는 횟수만 올리고, 10초마다·화면을 떠날 때 모아서 보낸다
// - 로그인 세션이 있을 때만, 탭 하나당 1시간에 30번까지 보낸다
// - 어떤 경우에도 예외를 던지지 않는다
import { supabase } from '../services/supabase';
import { APP_VERSION } from './appVersion';

interface ErrorItem {
  source: 'web';
  level: 'error';
  fingerprint: string;
  message: string;
  stack: string;
  route: string;
  webVersion: string;
  appVersion: string;
  device: string;
  count: number;
}

const FLUSH_MS = 10_000;
const MAX_ITEMS_PER_SEND = 20;
const MAX_SENDS_PER_HOUR = 30;
const MAX_QUEUE = 100;

const queue = new Map<string, ErrorItem>();
const sendTimes: number[] = [];
let installed = false;
let flushing = false;

export const maskPii = (s: string): string =>
  String(s || '')
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '***@***')
    .replace(/0\d{1,2}[-. ]?\d{3,4}[-. ]?\d{4}/g, '***-****-****')
    .replace(/\d{9,}/g, '*********');

/** FNV-1a 32bit → 8자리 hex */
const fnv1a = (s: string): string => {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
};

const firstStackFrame = (stack: string): string => {
  const lines = stack.split('\n').map((l) => l.trim()).filter(Boolean);
  // 크롬은 첫 줄이 "Error: 메시지", 파이어폭스·사파리는 바로 프레임
  const frame = lines.find((l) => l.startsWith('at ') || l.includes('@')) || '';
  // 배포마다 바뀌는 파일 이름 해시·줄 번호는 빼서 같은 오류로 묶는다
  return frame.replace(/-[A-Za-z0-9_]{6,}\.js/g, '.js').replace(/:\d+:\d+/g, '');
};

const deviceSummary = (): string => {
  try {
    if ((window as any).AndroidBridge?.isAndroidApp?.()) return 'Android 앱';
    const ua = navigator.userAgent || '';
    const browser = /Edg\//.test(ua) ? 'Edge'
      : /SamsungBrowser/.test(ua) ? 'Samsung'
      : /Whale/.test(ua) ? 'Whale'
      : /Firefox\//.test(ua) ? 'Firefox'
      : /Chrome\//.test(ua) ? 'Chrome'
      : /Safari\//.test(ua) ? 'Safari'
      : '브라우저';
    const os = /Android/.test(ua) ? 'Android'
      : /iPhone|iPad|iPod/.test(ua) ? 'iOS'
      : /Windows/.test(ua) ? 'Windows'
      : /Mac OS X/.test(ua) ? 'Mac'
      : /Linux/.test(ua) ? 'Linux'
      : '';
    return `${browser} ${os}`.trim();
  } catch {
    return '';
  }
};

const appVersionText = (): string => {
  try {
    return String((window as any).AndroidBridge?.getAppVersion?.() || '');
  } catch {
    return '';
  }
};

const isNoise = (message: string, stack: string, source?: string): boolean => {
  const m = message || '';
  if (!m.trim()) return true;
  if (/ResizeObserver loop/i.test(m)) return true;
  if (/ChunkLoadError|Loading chunk|Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module|Unable to preload CSS/i.test(m)) return true;
  if (/AbortError|The user aborted|signal is aborted|operation was aborted|Fetch is aborted|request aborted|aborted a request/i.test(m)) return true;
  if (/^Script error\.?$/i.test(m.trim())) return true; // 다른 도메인 스크립트(내용 없음)
  const ext = /(chrome|moz|safari|safari-web)-extension:\/\//i;
  if (ext.test(stack || '') || ext.test(source || '')) return true;
  return false;
};

const toParts = (err: unknown): { message: string; stack: string; name: string } => {
  try {
    if (err instanceof Error) return { message: err.message || String(err), stack: err.stack || '', name: err.name || '' };
    if (typeof err === 'string') return { message: err, stack: '', name: '' };
    if (err && typeof err === 'object') {
      const o = err as any;
      const message = o.message || o.error_description || o.error || (() => { try { return JSON.stringify(o); } catch { return ''; } })();
      return { message: String(message || ''), stack: String(o.stack || ''), name: String(o.name || '') };
    }
    return { message: err == null ? '' : String(err), stack: '', name: '' };
  } catch {
    return { message: '', stack: '', name: '' };
  }
};

const enqueue = (err: unknown, extra?: { componentStack?: string; source?: string; [k: string]: any }) => {
  try {
    const { message: rawMsg, stack: rawStack, name } = toParts(err);
    if (name === 'AbortError' || name === 'ChunkLoadError') return;
    if (isNoise(rawMsg, rawStack, extra?.source)) return;

    const componentStack = extra?.componentStack ? `\n--- component ---\n${extra.componentStack}` : '';
    const message = maskPii(name && !rawMsg.startsWith(name) && name !== 'Error' ? `${name}: ${rawMsg}` : rawMsg).slice(0, 500);
    const stack = maskPii(`${rawStack}${componentStack}`).slice(0, 4000);
    const fingerprint = fnv1a(`${message.replace(/\d+/g, '#')}|${firstStackFrame(rawStack)}`);

    const prev = queue.get(fingerprint);
    if (prev) {
      prev.count = Math.min(prev.count + 1, 1000);
      return;
    }
    if (queue.size >= MAX_QUEUE) return;
    queue.set(fingerprint, {
      source: 'web',
      level: 'error',
      fingerprint,
      message,
      stack,
      route: maskPii(window.location.pathname || '/').slice(0, 200),
      webVersion: APP_VERSION,
      appVersion: appVersionText(),
      device: deviceSummary(),
      count: 1,
    });
  } catch {
    /* 보고 중 오류는 무시 */
  }
};

const canSendNow = (): boolean => {
  const now = Date.now();
  while (sendTimes.length && now - sendTimes[0] > 3_600_000) sendTimes.shift();
  return sendTimes.length < MAX_SENDS_PER_HOUR;
};

const flush = async (): Promise<void> => {
  if (flushing || queue.size === 0 || !supabase) return;
  if (!canSendNow()) return;
  flushing = true;
  try {
    const { data } = await supabase.auth.getSession();
    if (!data?.session) return; // 로그인 전: 큐에 두고 다음에 보낸다
    const items = Array.from(queue.values()).slice(0, MAX_ITEMS_PER_SEND);
    items.forEach((it) => queue.delete(it.fingerprint));
    sendTimes.push(Date.now());
    const { error } = await supabase.rpc('report_client_error', { p_items: items });
    if (error) {
      // 서버가 아직 준비 안 됐거나 일시 오류: 다시 넣지 않는다 (오류 보고가 오류를 부르지 않게)
      console.warn('[errorReporter] 보고 실패', error.message);
    }
  } catch {
    /* 무시 */
  } finally {
    flushing = false;
  }
};

/** 수동 보고 (try/catch 안에서 사용자에게는 안 보이지만 알아야 하는 오류) */
export const reportError = (err: unknown, extra?: { componentStack?: string; [k: string]: any }): void => {
  try {
    enqueue(err, extra);
  } catch {
    /* 무시 */
  }
};

/** index.tsx 에서 렌더 전에 한 번 호출 */
export const initErrorReporter = (): void => {
  if (installed || typeof window === 'undefined') return;
  installed = true;
  try {
    window.addEventListener('error', (ev: ErrorEvent) => {
      try {
        // 이미지·스크립트 로드 실패(리소스 오류)는 ErrorEvent 가 아니고 message 도 없다
        if (!(ev instanceof ErrorEvent)) return;
        const err = ev.error || ev.message;
        enqueue(err, { source: ev.filename || '' });
      } catch {
        /* 무시 */
      }
    });
    window.addEventListener('unhandledrejection', (ev: PromiseRejectionEvent) => {
      try {
        enqueue(ev.reason);
      } catch {
        /* 무시 */
      }
    });
    window.setInterval(() => { void flush(); }, FLUSH_MS);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') void flush();
    });
  } catch {
    /* 무시 */
  }
};
