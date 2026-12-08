// 2026-12-08 [KIRO]: 폰 앱 → 웹 "발신 시작" 신호를 여러 화면이 같이 받도록 이벤트로 바꿔 준다.
// 앱 1.9.1+는 실제 발신이 시작되면(OFFHOOK) window.onNativeCallStarted()를 부른다.
// 1.9.0 이하는 그 신호가 없으므로, 통화 화면이 앱을 덮는 순간(화면 숨김)을 발신 시작으로 본다.
export const NATIVE_CALL_STARTED_EVENT = 'lm-native-call-started';

export const installNativeCallStartedBridge = () => {
  if (typeof window === 'undefined') return;
  const w = window as any;
  if (w.__lmCallStartedBridge) return;
  w.__lmCallStartedBridge = true;
  w.onNativeCallStarted = () => window.dispatchEvent(new Event(NATIVE_CALL_STARTED_EVENT));
};

/** 앱이 발신 시작 신호를 보내 주는 버전인지 */
export const hasNativeCallStartSignal = (): boolean =>
  typeof window !== 'undefined' && typeof (window as any).AndroidBridge?.supportsCallStartSignal === 'function';

/**
 * 발신 시작을 기다린다. 신호(1.9.1+) 또는 화면 숨김(구버전)이 오면 onStart 한 번 호출.
 * 반환값 = 기다림 취소 함수.
 */
export const waitForNativeCallStart = (onStart: () => void): (() => void) => {
  installNativeCallStartedBridge();
  let done = false;
  const fire = () => {
    if (done) return;
    done = true;
    cleanup();
    onStart();
  };
  const onVis = () => { if (!hasNativeCallStartSignal() && document.visibilityState === 'hidden') fire(); };
  const cleanup = () => {
    window.removeEventListener(NATIVE_CALL_STARTED_EVENT, fire);
    document.removeEventListener('visibilitychange', onVis);
  };
  window.addEventListener(NATIVE_CALL_STARTED_EVENT, fire);
  document.addEventListener('visibilitychange', onVis);
  return () => { done = true; cleanup(); };
};
