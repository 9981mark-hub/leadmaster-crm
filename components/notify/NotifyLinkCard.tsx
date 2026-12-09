// 2026-12-09 [KIRO]: 마이페이지 → 텔레그램 알림 연결 (리드마스터 공용 알림봇, 일일 보고 받기)
// 서버: notify-bot 함수(link/test/info), DB 072 my_notify_links·revoke_my_notify_link
import React, { useCallback, useEffect, useState } from 'react';
import { Send, Link2, Unlink, RefreshCw, CheckCircle2, Loader2 } from 'lucide-react';
import { useToast } from '../../contexts/ToastContext';
import { useConfirmDialog } from '../../contexts/ConfirmDialogContext';
import { Card } from '../ui';
import {
  NotifyLink, createNotifyLink, fetchMyNotifyLinks, fetchNotifyBotInfo, revokeMyNotifyLink, sendNotifyTest,
} from '../../services/notifyBot';

/** 서버 오류 → 쉬운 말 (DailyReportSettingsCard 에서도 씀) */
export const notifyErrorText = (raw?: string | null): string => {
  const s = String(raw || '').trim();
  if (!s) return '잠시 뒤 다시 시도해 주세요.';
  if (s.includes('받을 권한이 없습니다') || s === 'not_eligible') return "대표님이 '일일 보고 받기'를 켜 줘야 연결할 수 있습니다.";
  if (s === 'bot_not_configured') return '알림봇이 아직 준비되지 않았습니다 (플랫폼 관리자가 설정 중).';
  if (s === 'unauthorized' || s.includes('로그인이 필요')) return '로그인이 풀렸습니다. 다시 로그인해 주세요.';
  if (s.includes('1시간에 10번')) return '연결 요청이 너무 많습니다. 1시간 뒤 다시 시도해 주세요.';
  if (s === 'code_failed') return '연결 코드를 만들지 못했습니다. 잠시 뒤 다시 시도해 주세요.';
  if (s === 'forbidden') return '이 기능을 쓸 권한이 없습니다.';
  if (/non-2xx|Failed to send a request|fetch/i.test(s)) return '서버에 연결하지 못했습니다. 잠시 뒤 다시 시도해 주세요.';
  return s;
};

/** supabase functions.invoke 오류에서 서버가 보낸 error 글 꺼내기 */
export const readInvokeError = async (e: any): Promise<string> => {
  try {
    const res = e?.context;
    if (res && typeof res.json === 'function') {
      const body = await res.clone().json().catch(() => null);
      if (body?.error) return String(body.error);
    }
  } catch { /* ignore */ }
  return String(e?.message || '');
};

const isAndroidApp = () => {
  try { return !!(window as any).AndroidBridge?.isAndroidApp?.(); } catch { return false; }
};

/** 텔레그램 주소 열기: 앱 안에서는 같은 창으로 넘겨야 텔레그램 앱이 열린다 */
export const openTelegramLink = (url: string) => {
  if (isAndroidApp()) window.location.href = url;
  else window.open(url, '_blank', 'noopener,noreferrer');
};

const fmtDate = (iso?: string | null) => {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString('ko-KR', { year: 'numeric', month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit' });
};

export default function NotifyLinkCard() {
  const { showToast } = useToast();
  const { confirm } = useConfirmDialog();
  const [botInfo, setBotInfo] = useState<{ configured: boolean; botUsername: string } | null>(null);
  const [links, setLinks] = useState<NotifyLink[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<'' | 'link' | 'test' | 'check' | string>('');
  const [waiting, setWaiting] = useState(false);
  const [waitSince, setWaitSince] = useState(0);
  const [loadError, setLoadError] = useState('');

  const loadLinks = useCallback(async (): Promise<NotifyLink[]> => {
    const all = await fetchMyNotifyLinks();
    const mine = all.filter((l) => l.purpose === 'daily_report');
    setLinks(mine);
    return mine;
  }, []);

  const reload = useCallback(async () => {
    setLoading(true);
    setLoadError('');
    try {
      const info = await fetchNotifyBotInfo();
      setBotInfo(info);
      if (info.configured) await loadLinks();
    } catch (e: any) {
      setLoadError(notifyErrorText(await readInvokeError(e)));
    } finally {
      setLoading(false);
    }
  }, [loadLinks]);

  useEffect(() => { void reload(); }, [reload]);

  const checkLinked = useCallback(async (silent = false) => {
    setBusy('check');
    try {
      const now = await loadLinks();
      const since = waitSince - 60_000; // 서버·폰 시계 차이 여유
      if (now.some((l) => new Date(l.linked_at).getTime() >= since)) {
        setWaiting(false);
        showToast('텔레그램이 연결되었습니다.', 'success');
      } else if (!silent) {
        showToast('아직 연결되지 않았습니다. 텔레그램에서 [시작]을 눌렀는지 확인해 주세요.', 'error');
      }
    } catch (e: any) {
      if (!silent) showToast(notifyErrorText(e?.message), 'error');
    } finally {
      setBusy('');
    }
  }, [loadLinks, showToast, waitSince]);

  // 텔레그램에 다녀오면 자동으로 한 번 확인
  useEffect(() => {
    if (!waiting) return;
    const onVisible = () => { if (document.visibilityState === 'visible') void checkLinked(true); };
    document.addEventListener('visibilitychange', onVisible);
    const stop = window.setTimeout(() => setWaiting(false), 10 * 60 * 1000);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      window.clearTimeout(stop);
    };
  }, [waiting, checkLinked]);

  const startLink = async () => {
    setBusy('link');
    try {
      const r = await createNotifyLink('daily_report', 'private');
      if (!r?.ok || !r.deepLink) {
        showToast(notifyErrorText(r?.error), 'error');
        return;
      }
      setWaitSince(Date.now());
      setWaiting(true);
      openTelegramLink(r.deepLink);
    } catch (e: any) {
      showToast(notifyErrorText(await readInvokeError(e)), 'error');
    } finally {
      setBusy('');
    }
  };

  const revoke = async (l: NotifyLink) => {
    const ok = await confirm({
      title: '텔레그램 연결 끊기',
      message: '이 텔레그램으로는 더 이상 일일 보고가 오지 않습니다. 끊을까요?',
      variant: 'destructive',
      confirmText: '연결 끊기',
    });
    if (!ok) return;
    setBusy(l.id);
    try {
      await revokeMyNotifyLink(l.id);
      await loadLinks();
      showToast('연결을 끊었습니다.', 'success');
    } catch (e: any) {
      showToast(notifyErrorText(e?.message), 'error');
    } finally {
      setBusy('');
    }
  };

  const test = async () => {
    setBusy('test');
    try {
      const r = await sendNotifyTest();
      if (r?.sent > 0) showToast(`시험 메시지를 보냈습니다 (${r.sent}곳). 텔레그램을 확인하세요.`, 'success');
      else showToast('보내지 못했습니다. 텔레그램에서 봇을 차단했다면 다시 연결해 주세요.', 'error');
      await loadLinks().catch(() => {});
    } catch (e: any) {
      showToast(notifyErrorText(await readInvokeError(e)), 'error');
    } finally {
      setBusy('');
    }
  };

  const btn = 'btn-tactile inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed';

  return (
    <Card className="card-interactive">
      <div className="flex items-center justify-between pb-3 border-b border-border mb-4">
        <div>
          <h3 className="text-sm font-bold text-foreground flex items-center gap-2">
            <Send size={16} className="text-sky-500" /> 텔레그램 알림 연결
          </h3>
          <p className="text-xs text-muted-foreground mt-0.5">
            매일 아침 회사 실적 보고를 내 텔레그램으로 받습니다.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void reload()}
          className="text-xs text-muted-foreground hover:text-foreground flex items-center gap-1 cursor-pointer"
          title="새로고침"
        >
          <RefreshCw size={12} className={loading ? 'animate-spin' : ''} />
        </button>
      </div>

      {loading && !botInfo ? (
        <div className="flex items-center gap-2 text-xs text-muted-foreground py-2">
          <Loader2 size={14} className="animate-spin" /> 불러오는 중...
        </div>
      ) : loadError ? (
        <p className="text-xs text-destructive">{loadError}</p>
      ) : !botInfo?.configured ? (
        <p className="text-xs text-muted-foreground p-3 bg-muted/50 border border-border rounded-xl">
          알림봇이 아직 준비되지 않았습니다 (플랫폼 관리자가 설정 중).
        </p>
      ) : (
        <div className="space-y-3">
          {links.length > 0 ? (
            <div className="space-y-1.5">
              {links.map((l) => (
                <div key={l.id} className="flex items-center justify-between gap-2 p-2.5 bg-muted/50 border border-border rounded-xl">
                  <div className="min-w-0 flex items-center gap-2">
                    <CheckCircle2 size={15} className="text-emerald-600 shrink-0" />
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-foreground truncate">
                        {l.telegram_username ? `@${l.telegram_username}` : l.chat_title || '텔레그램 1:1 대화'}
                        {l.chat_type !== 'private' && <span className="ml-1 text-2xs text-muted-foreground">(그룹방)</span>}
                      </p>
                      <p className="text-2xs text-muted-foreground">연결: {fmtDate(l.linked_at)}</p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void revoke(l)}
                    disabled={!!busy}
                    className={`${btn} bg-card border border-border text-muted-foreground hover:text-destructive hover:border-destructive/40 shrink-0`}
                  >
                    <Unlink size={12} /> 연결 끊기
                  </button>
                </div>
              ))}
            </div>
          ) : (
            <p className="text-xs text-muted-foreground">아직 연결한 텔레그램이 없습니다.</p>
          )}

          {waiting && (
            <div className="p-3 rounded-xl bg-sky-50 dark:bg-sky-950/30 border border-sky-200 dark:border-sky-800 text-xs text-sky-900 dark:text-sky-200 space-y-2">
              <p className="font-semibold">텔레그램에서 [시작]을 누르세요 (10분 안에)</p>
              <p className="text-2xs opacity-80">텔레그램이 안 열리면 휴대폰에 텔레그램 앱이 있는지 확인하고 다시 눌러 주세요.</p>
              <button
                type="button"
                onClick={() => void checkLinked(false)}
                disabled={busy === 'check'}
                className={`${btn} bg-sky-600 text-white hover:bg-sky-700`}
              >
                {busy === 'check' ? <Loader2 size={12} className="animate-spin" /> : <CheckCircle2 size={12} />} 연결 확인
              </button>
            </div>
          )}

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => void startLink()}
              disabled={!!busy}
              className={`${btn} bg-primary text-primary-foreground hover:bg-primary/90`}
            >
              {busy === 'link' ? <Loader2 size={12} className="animate-spin" /> : <Link2 size={12} />}
              {links.length > 0 ? '다른 텔레그램으로 다시 연결' : '텔레그램 연결'}
            </button>
            {links.length > 0 && (
              <button
                type="button"
                onClick={() => void test()}
                disabled={!!busy}
                className={`${btn} bg-card border border-border text-foreground hover:bg-muted`}
              >
                {busy === 'test' ? <Loader2 size={12} className="animate-spin" /> : <Send size={12} />} 시험 보내기
              </button>
            )}
          </div>
          <p className="text-2xs text-muted-foreground leading-relaxed break-keep">
            보고에는 고객 이름·전화번호가 들어가지 않습니다. 보내는 시간과 내용은 대표·총괄이 팀 관리에서 정합니다.
          </p>
        </div>
      )}
    </Card>
  );
}
