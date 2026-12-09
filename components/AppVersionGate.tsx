// 2026-12-09 [KIRO]: 안드로이드 앱 최소 버전 막기 (DB 072 get_app_policy, HOST가 운영 상태 화면에서 정함)
// - 앱 안에서만 동작 (PC·일반 브라우저는 아무것도 안 함)
// - 정책을 못 불러오면 막지 않는다
import React, { useCallback, useEffect, useState } from 'react';
import { Download, Smartphone } from 'lucide-react';
import { AppPolicy, fetchAppPolicy } from '../services/opsMonitor';

const CACHE_KEY = 'lm_app_policy_cache_v1';
const CACHE_MS = 10 * 60 * 1000;
const VISIBLE_REFETCH_MIN_MS = 30 * 1000;

const isAndroidApp = (): boolean => {
  try {
    return !!(window as any).AndroidBridge?.isAndroidApp?.();
  } catch {
    return false;
  }
};

/** "1.9.1(43)" → { name: '1.9.1', code: 43 } */
const readAppVersion = (): { name: string; code: number | null } => {
  const bridge = (window as any).AndroidBridge;
  let name = '';
  let code: number | null = null;
  try {
    name = String(bridge?.getAppVersion?.() || '');
  } catch { /* ignore */ }
  try {
    const raw = bridge?.getAppVersionCode?.();
    const n = parseInt(String(raw ?? ''), 10);
    if (Number.isFinite(n) && n > 0) code = n;
  } catch { /* ignore */ }
  if (code == null) {
    const m = name.match(/\((\d+)\)/);
    if (m) code = parseInt(m[1], 10);
  }
  return { name: name.replace(/\s*\(\d+\)\s*$/, ''), code };
};

const readCache = (): { at: number; policy: AppPolicy | null } | null => {
  try {
    const raw = sessionStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    const v = JSON.parse(raw);
    if (typeof v?.at !== 'number') return null;
    return v;
  } catch {
    return null;
  }
};

const writeCache = (policy: AppPolicy | null) => {
  try {
    sessionStorage.setItem(CACHE_KEY, JSON.stringify({ at: Date.now(), policy }));
  } catch { /* ignore */ }
};

export default function AppVersionGate() {
  const [inApp] = useState(isAndroidApp);
  const [policy, setPolicy] = useState<AppPolicy | null>(() => (inApp ? readCache()?.policy || null : null));
  const [version] = useState(() => (inApp ? readAppVersion() : { name: '', code: null }));

  const load = useCallback(async (force: boolean) => {
    const cached = readCache();
    if (!force && cached && Date.now() - cached.at < CACHE_MS) {
      setPolicy(cached.policy);
      return;
    }
    if (force && cached && Date.now() - cached.at < VISIBLE_REFETCH_MIN_MS) return;
    try {
      const p = await fetchAppPolicy();
      writeCache(p);
      setPolicy(p);
    } catch {
      // 못 불러오면 그대로 둔다 (처음이면 막지 않음)
    }
  }, []);

  useEffect(() => {
    if (!inApp) return;
    void load(false);
    const onVisible = () => {
      if (document.visibilityState === 'visible') void load(true);
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [inApp, load]);

  if (!inApp || !policy) return null;
  const min = Number(policy.min_version_code) || 0;
  if (min <= 0 || version.code == null || version.code >= min) return null;

  const update = () => {
    try {
      const bridge = (window as any).AndroidBridge;
      if (typeof bridge?.checkForUpdate === 'function') {
        bridge.checkForUpdate();
        return;
      }
    } catch { /* 아래 다운로드로 */ }
    window.location.href = `${window.location.origin}/app/LeadMaster.apk`;
  };

  return (
    <div
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="lm-app-update-title"
      className="fixed inset-0 z-[2147483000] bg-slate-950/85 backdrop-blur-sm flex items-center justify-center p-5"
    >
      <div className="w-full max-w-sm bg-card text-card-foreground rounded-2xl border border-border shadow-2xl p-6 text-center">
        <div className="w-14 h-14 mx-auto mb-4 rounded-full bg-primary/10 text-primary flex items-center justify-center">
          <Smartphone size={28} />
        </div>
        <h2 id="lm-app-update-title" className="text-lg font-black text-foreground mb-2">
          앱 업데이트가 필요합니다
        </h2>
        <p className="text-sm text-muted-foreground leading-relaxed whitespace-pre-line break-keep mb-4">
          {policy.message?.trim() || '지금 쓰시는 앱은 더 이상 지원하지 않습니다. 최신 앱으로 업데이트해 주세요.'}
        </p>
        <div className="rounded-xl bg-muted/50 border border-border p-3 text-xs grid grid-cols-2 gap-1 mb-5 text-left">
          <span className="text-muted-foreground">지금 버전</span>
          <b className="text-destructive font-mono text-right">{version.name || '-'} (번호 {version.code})</b>
          <span className="text-muted-foreground">필요한 버전</span>
          <b className="text-foreground font-mono text-right">번호 {min} 이상</b>
        </div>
        <button
          type="button"
          onClick={update}
          className="w-full py-3 rounded-xl bg-primary text-primary-foreground font-bold text-sm flex items-center justify-center gap-2 shadow-sm hover:bg-primary/90 cursor-pointer"
        >
          <Download size={16} /> 지금 업데이트
        </button>
        <p className="text-2xs text-muted-foreground mt-3 break-keep">
          설치 화면이 뜨면 [업데이트]를 누르세요. 저장된 데이터는 그대로 남습니다.
        </p>
      </div>
    </div>
  );
}
