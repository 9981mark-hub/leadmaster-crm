// 2026-12-09 [KIRO]: 플랫폼 운영자 화면 '보고·알림' 탭 — 알림봇 상태·대표님 알림 연결·전체 보고·고객사 일일 보고 현황 (DB 072·074)
import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle, Bot, CheckCircle2, Eye, FileText, Link2, RefreshCw, Send, Unlink, ExternalLink, Webhook,
} from 'lucide-react';
import { useToast } from '../../../contexts/ToastContext';
import { useConfirmDialog } from '../../../contexts/ConfirmDialogContext';
import {
  fetchNotifyBotInfo, fetchNotifyBotStatus, setupNotifyBot, fetchMyNotifyLinks, createNotifyLink, revokeMyNotifyLink,
  sendNotifyTest, previewHostSummary, sendHostSummaryToMe, fetchPlatformReportLogs, telegramHtmlToText,
  NotifyLink, PlatformReportLogs,
} from '../../../services/notifyBot';
import { fmtAgo } from '../../../services/opsMonitor';

type BotStatus = Awaited<ReturnType<typeof fetchNotifyBotStatus>>;

const ERROR_LABELS: Record<string, string> = {
  no_recipient: '받는 사람 없음',
  bot_not_configured: '알림봇 미설정',
  empty_day: '보낼 내용 없음(통화 0)',
};
const KIND_LABELS: Record<string, string> = {
  daily: '일일 보고',
  weekly: '주간 보고',
  host_daily: '대표님 전체 보고',
};
const errText = (e: any) => {
  const m = e?.message || String(e);
  return ERROR_LABELS[m] || m;
};
const hhmm = (h: number, m: number) => `${String(h ?? 0).padStart(2, '0')}:${String(m ?? 0).padStart(2, '0')}`;

export function ReportsTab() {
  const { showToast } = useToast();
  const { confirm } = useConfirmDialog();

  const [botInfo, setBotInfo] = useState<{ configured: boolean; botUsername: string } | null>(null);
  const [botStatus, setBotStatus] = useState<BotStatus | null>(null);
  const [botError, setBotError] = useState<string | null>(null);
  const [botLoading, setBotLoading] = useState(true);
  const [settingUp, setSettingUp] = useState(false);

  const [links, setLinks] = useState<NotifyLink[]>([]);
  const [linksError, setLinksError] = useState<string | null>(null);
  const [linking, setLinking] = useState(false);
  const [pendingLink, setPendingLink] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);

  const [preview, setPreview] = useState<string | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [sendingSummary, setSendingSummary] = useState(false);

  const [logs, setLogs] = useState<PlatformReportLogs | null>(null);
  const [logsError, setLogsError] = useState<string | null>(null);
  const [logsLoading, setLogsLoading] = useState(true);

  const loadBot = useCallback(async () => {
    setBotLoading(true);
    setBotError(null);
    try {
      const info = await fetchNotifyBotInfo();
      setBotInfo(info);
      if (info.configured) {
        try { setBotStatus(await fetchNotifyBotStatus()); } catch (e) { setBotStatus(null); setBotError(errText(e)); }
      } else {
        setBotStatus(null);
      }
    } catch (e) {
      setBotInfo(null);
      setBotError(errText(e));
    } finally {
      setBotLoading(false);
    }
  }, []);

  const loadLinks = useCallback(async () => {
    setLinksError(null);
    try {
      const all = await fetchMyNotifyLinks();
      setLinks(all.filter(l => l.purpose === 'ops_alert'));
      return all.filter(l => l.purpose === 'ops_alert');
    } catch (e) {
      setLinksError(errText(e));
      return null;
    }
  }, []);

  const loadLogs = useCallback(async () => {
    setLogsLoading(true);
    setLogsError(null);
    try { setLogs(await fetchPlatformReportLogs(7)); } catch (e) { setLogsError(errText(e)); } finally { setLogsLoading(false); }
  }, []);

  useEffect(() => { loadBot(); loadLinks(); loadLogs(); }, [loadBot, loadLinks, loadLogs]);

  const handleSetup = async () => {
    setSettingUp(true);
    try {
      const r = await setupNotifyBot();
      if (r?.ok) {
        showToast(`웹훅을 등록했습니다${r.botUsername ? ` (@${r.botUsername})` : ''}.`, 'success');
      } else {
        showToast(`웹훅 등록 실패: ${ERROR_LABELS[r?.error || ''] || r?.error || '알 수 없는 오류'}`, 'error');
      }
      await loadBot();
    } catch (e) {
      showToast(`웹훅 등록 실패: ${errText(e)}`, 'error');
    } finally {
      setSettingUp(false);
    }
  };

  const handleLink = async () => {
    // 팝업 차단을 피하려고 창을 먼저 연 뒤 주소를 넣는다
    const win = window.open('', '_blank');
    setLinking(true);
    try {
      const r = await createNotifyLink('ops_alert', 'private');
      if (!r?.ok || !r.deepLink) {
        win?.close();
        showToast(`연결 주소를 못 만들었습니다: ${ERROR_LABELS[r?.error || ''] || r?.error || '알 수 없는 오류'}`, 'error');
        return;
      }
      if (win) win.location.href = r.deepLink;
      else window.open(r.deepLink, '_blank');
      setPendingLink(r.deepLink);
    } catch (e) {
      win?.close();
      showToast(`연결 주소를 못 만들었습니다: ${errText(e)}`, 'error');
    } finally {
      setLinking(false);
    }
  };

  const handleCheckLink = async () => {
    const r = await loadLinks();
    if (r && r.length > 0) {
      setPendingLink(null);
      showToast('텔레그램 연결을 확인했습니다.', 'success');
    } else if (r) {
      showToast('아직 연결되지 않았습니다. 텔레그램에서 [시작]을 눌렀는지 확인하세요.', 'error');
    }
  };

  const handleRevoke = async (l: NotifyLink) => {
    const ok = await confirm({
      title: '운영 알림 연결 끊기',
      message: `${l.chat_title || l.telegram_username || '이 텔레그램'} 연결을 끊을까요?\n끊으면 장애 알림이 이 대화로 오지 않습니다.`,
      confirmText: '연결 끊기',
      cancelText: '취소',
      variant: 'destructive',
    });
    if (!ok) return;
    try {
      await revokeMyNotifyLink(l.id);
      showToast('연결을 끊었습니다.', 'success');
      await loadLinks();
    } catch (e) {
      showToast(`연결 끊기 실패: ${errText(e)}`, 'error');
    }
  };

  const handleTest = async () => {
    setTesting(true);
    try {
      const r = await sendNotifyTest();
      if (r?.sent > 0) showToast(`시험 메시지를 ${r.sent}곳에 보냈습니다.`, 'success');
      else showToast(`보내지 못했습니다${(r as any)?.error ? ` (${ERROR_LABELS[(r as any).error] || (r as any).error})` : ' (연결된 대화 없음)'}.`, 'error');
    } catch (e) {
      showToast(`시험 보내기 실패: ${errText(e)}`, 'error');
    } finally {
      setTesting(false);
    }
  };

  const handlePreview = async () => {
    setPreviewing(true);
    try {
      const r = await previewHostSummary();
      if (r?.ok && r.html) setPreview(telegramHtmlToText(r.html));
      else showToast('미리보기를 만들지 못했습니다.', 'error');
    } catch (e) {
      showToast(`미리보기 실패: ${errText(e)}`, 'error');
    } finally {
      setPreviewing(false);
    }
  };

  const handleSendSummary = async () => {
    setSendingSummary(true);
    try {
      const r = await sendHostSummaryToMe();
      if (r?.sent > 0) showToast(`전체 보고를 ${r.sent}곳에 보냈습니다.`, 'success');
      else if (r?.botConfigured === false) showToast('알림봇이 아직 연결되지 않았습니다.', 'error');
      else showToast('보내지 못했습니다. 위에서 텔레그램을 먼저 연결하세요.', 'error');
    } catch (e) {
      showToast(`보내기 실패: ${errText(e)}`, 'error');
    } finally {
      setSendingSummary(false);
    }
  };

  const card = 'bg-card rounded-xl border border-border p-4 space-y-3 shadow-xs';
  const h2 = 'font-bold text-foreground flex items-center gap-2 text-sm sm:text-base';
  const btn = 'px-3 py-2 rounded-lg text-xs font-semibold border border-border bg-card hover:bg-muted text-foreground inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 whitespace-nowrap';
  const btnPrimary = 'px-3 py-2 rounded-lg text-xs font-semibold bg-primary hover:bg-primary/90 text-primary-foreground inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 whitespace-nowrap';
  const warnLine = (t: string) => (
    <div className="text-xs text-amber-700 dark:text-amber-400 flex items-center gap-1.5">
      <AlertTriangle size={13} className="shrink-0" /> <span className="break-keep">{t}</span>
    </div>
  );

  const configured = !!botInfo?.configured;

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* 알림봇 상태 */}
        <section className={card}>
          <div className="flex items-center justify-between gap-2">
            <h2 className={h2}><Bot size={18} className="text-primary shrink-0" /> 알림봇 상태</h2>
            <button type="button" onClick={loadBot} disabled={botLoading} className="text-xs text-muted-foreground hover:text-foreground flex items-center gap-1 cursor-pointer">
              <RefreshCw size={12} className={botLoading ? 'animate-spin' : ''} /> 새로고침
            </button>
          </div>
          {botError && warnLine(`알림봇 정보를 못 불러왔습니다 (${botError})`)}
          {botLoading && !botInfo && <div className="text-xs text-muted-foreground">불러오는 중…</div>}

          {botInfo && !configured && (
            <div className="space-y-2 text-xs">
              <div className="font-semibold text-amber-700 dark:text-amber-400">알림봇이 아직 연결되지 않았습니다. 아래 순서대로 해 주세요.</div>
              <ol className="list-decimal pl-5 space-y-1.5 text-foreground leading-relaxed break-keep">
                <li>텔레그램에서 <b>@BotFather</b> → <code className="font-mono">/newbot</code> → 이름 <b>리드마스터 알림</b> → 아이디 예: <code className="font-mono">LeadMasterNotifyBot</code></li>
                <li>받은 토큰을 Supabase → Edge Functions → Secrets 에 <code className="font-mono font-bold">LM_NOTIFY_BOT_TOKEN</code> 이름으로 등록 (채팅에 붙여넣지 마세요)</li>
                <li>이 화면에서 [웹훅 등록]</li>
              </ol>
              <button type="button" onClick={handleSetup} disabled={settingUp} className={btnPrimary}>
                <Webhook size={13} /> {settingUp ? '등록 중…' : '웹훅 등록'}
              </button>
            </div>
          )}

          {configured && (
            <div className="space-y-2 text-xs">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-sm font-bold text-foreground font-mono">@{botInfo?.botUsername || botStatus?.botUsername || '?'}</span>
                {botStatus && (
                  botStatus.webhookOk ? (
                    <span className="px-2 py-0.5 rounded-full text-2xs font-bold bg-emerald-100 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 inline-flex items-center gap-1">
                      <CheckCircle2 size={11} /> 웹훅 정상
                    </span>
                  ) : (
                    <span className="px-2 py-0.5 rounded-full text-2xs font-bold bg-red-100 dark:bg-red-950/40 text-red-700 dark:text-red-300">웹훅 안 됨</span>
                  )
                )}
              </div>
              {botStatus && (
                <div className="text-muted-foreground space-y-0.5">
                  <div>밀린 메시지: <b className="font-mono text-foreground">{botStatus.pending ?? 0}</b>건</div>
                  {botStatus.lastError && (
                    <div className="text-red-600 dark:text-red-400 break-all">
                      마지막 오류: {botStatus.lastError}{botStatus.lastErrorAt && ` (${fmtAgo(botStatus.lastErrorAt)})`}
                    </div>
                  )}
                </div>
              )}
              <button type="button" onClick={handleSetup} disabled={settingUp} className={btn}>
                <Webhook size={13} /> {settingUp ? '등록 중…' : botStatus?.webhookOk ? '웹훅 다시 등록' : '웹훅 등록'}
              </button>
            </div>
          )}
        </section>

        {/* 대표님 운영 알림 연결 */}
        <section className={card}>
          <h2 className={h2}><Link2 size={18} className="text-primary shrink-0" /> 대표님 운영 알림 연결</h2>
          <p className="text-2xs text-muted-foreground">장애·복구 알림을 받을 텔레그램 대화입니다.</p>
          {linksError && warnLine(`연결 목록을 못 불러왔습니다 (${linksError})`)}
          {links.length === 0 ? (
            <div className="text-xs text-muted-foreground">연결된 텔레그램이 없습니다.</div>
          ) : (
            <div className="space-y-1.5">
              {links.map(l => (
                <div key={l.id} className="p-2.5 rounded-lg border border-border bg-muted/30 flex items-center justify-between gap-2 text-xs">
                  <div className="min-w-0">
                    <div className="font-semibold text-foreground truncate">
                      {l.chat_title || (l.telegram_username ? `@${l.telegram_username}` : '텔레그램 1:1')}
                      <span className="ml-1.5 text-2xs font-normal text-muted-foreground">{l.chat_type === 'private' ? '1:1' : '단체방'}</span>
                    </div>
                    <div className="text-2xs text-muted-foreground">연결 {fmtAgo(l.linked_at)}</div>
                  </div>
                  <button type="button" onClick={() => handleRevoke(l)} className="px-2 py-1 rounded-md text-2xs font-semibold border border-red-200 dark:border-red-900 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 inline-flex items-center gap-1 cursor-pointer shrink-0">
                    <Unlink size={11} /> 연결 끊기
                  </button>
                </div>
              ))}
            </div>
          )}

          {pendingLink && (
            <div className="p-2.5 rounded-lg border border-blue-200 dark:border-blue-900/50 bg-blue-50/60 dark:bg-blue-950/20 text-xs space-y-1.5">
              <div className="font-semibold text-foreground">텔레그램에서 [시작]을 누르세요 (10분 안)</div>
              <div className="flex items-center gap-2 flex-wrap">
                <a href={pendingLink} target="_blank" rel="noreferrer" className="text-primary underline inline-flex items-center gap-1">
                  <ExternalLink size={11} /> 텔레그램 다시 열기
                </a>
                <button type="button" onClick={handleCheckLink} className={btn}>
                  <RefreshCw size={12} /> 연결 확인
                </button>
              </div>
            </div>
          )}

          <div className="flex items-center gap-2 flex-wrap">
            <button type="button" onClick={handleLink} disabled={linking || !configured} className={btnPrimary} title={configured ? '' : '알림봇을 먼저 연결하세요'}>
              <Link2 size={13} /> {linking ? '여는 중…' : '텔레그램 연결'}
            </button>
            <button type="button" onClick={handleTest} disabled={testing || links.length === 0} className={btn}>
              <Send size={13} /> {testing ? '보내는 중…' : '시험 보내기'}
            </button>
          </div>
        </section>
      </div>

      {/* 대표님 전체 보고 */}
      <section className={card}>
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <h2 className={h2}>
            <FileText size={18} className="text-primary shrink-0" /> 대표님 전체 보고
            <span className="text-2xs font-normal text-muted-foreground">매일 08:30에 자동 발송</span>
          </h2>
          <div className="flex items-center gap-2">
            <button type="button" onClick={handlePreview} disabled={previewing} className={btn}>
              <Eye size={13} /> {previewing ? '만드는 중…' : '미리보기'}
            </button>
            <button type="button" onClick={handleSendSummary} disabled={sendingSummary} className={btnPrimary}>
              <Send size={13} /> {sendingSummary ? '보내는 중…' : '나에게 보내기'}
            </button>
          </div>
        </div>
        {preview != null && (
          <pre className="whitespace-pre-wrap break-words text-xs bg-muted/50 border border-border rounded-lg p-3 max-h-[480px] overflow-auto font-sans text-foreground">
            {preview || '내용이 없습니다.'}
          </pre>
        )}
      </section>

      {/* 고객사 일일 보고 현황 */}
      <section className={card}>
        <div className="flex items-center justify-between gap-2">
          <h2 className={h2}>
            <FileText size={18} className="text-emerald-500 shrink-0" /> 고객사 일일 보고 현황
            {logs && <span className="text-2xs font-normal text-muted-foreground">대표님 보고 받는 곳 {logs.host_recipients}곳</span>}
          </h2>
          <button type="button" onClick={loadLogs} disabled={logsLoading} className="text-xs text-muted-foreground hover:text-foreground flex items-center gap-1 cursor-pointer">
            <RefreshCw size={12} className={logsLoading ? 'animate-spin' : ''} /> 새로고침
          </button>
        </div>
        {logsError && warnLine(`보고 현황을 못 불러왔습니다 (${logsError})`)}
        {logsLoading && !logs && <div className="text-xs text-muted-foreground">불러오는 중…</div>}

        {logs && (
          <div className="space-y-4">
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="text-muted-foreground text-left border-b border-border text-2xs">
                  <tr>
                    <th className="px-2 py-2">회사</th>
                    <th className="px-2 py-2 whitespace-nowrap">켜짐</th>
                    <th className="px-2 py-2 whitespace-nowrap">보내는 시간</th>
                    <th className="px-2 py-2 text-right whitespace-nowrap">받는 사람</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {logs.orgs.map(o => (
                    <tr key={o.org_id}>
                      <td className="px-2 py-2 font-semibold text-foreground">{o.name}</td>
                      <td className="px-2 py-2 whitespace-nowrap">
                        {!o.configured ? (
                          <span className="text-muted-foreground break-keep">설정 전 (텔레그램 연결한 사람이 있으면 08:30 자동)</span>
                        ) : o.enabled ? (
                          <span className="text-emerald-600 dark:text-emerald-400 font-semibold">켜짐</span>
                        ) : (
                          <span className="text-muted-foreground">꺼짐</span>
                        )}
                      </td>
                      <td className="px-2 py-2 font-mono whitespace-nowrap">{hhmm(o.send_hour, o.send_minute)}</td>
                      <td className={`px-2 py-2 text-right font-mono ${o.recipients === 0 ? 'text-amber-600 dark:text-amber-400 font-semibold' : ''}`}>{o.recipients}명</td>
                    </tr>
                  ))}
                  {logs.orgs.length === 0 && (
                    <tr><td colSpan={4} className="p-4 text-center text-muted-foreground">고객사가 없습니다.</td></tr>
                  )}
                </tbody>
              </table>
            </div>

            <div>
              <div className="text-xs font-semibold text-foreground mb-1.5">최근 7일 보낸 기록</div>
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead className="text-muted-foreground text-left border-b border-border text-2xs">
                    <tr>
                      <th className="px-2 py-2 whitespace-nowrap">날짜</th>
                      <th className="px-2 py-2">회사</th>
                      <th className="px-2 py-2 whitespace-nowrap">종류</th>
                      <th className="px-2 py-2 text-right whitespace-nowrap">텔레그램</th>
                      <th className="px-2 py-2 text-right whitespace-nowrap">메일</th>
                      <th className="px-2 py-2 whitespace-nowrap">결과</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {logs.logs.map(l => (
                      <tr key={l.id}>
                        <td className="px-2 py-2 font-mono whitespace-nowrap">{l.report_date}</td>
                        <td className="px-2 py-2">{l.org_name || (l.org_id ? '-' : '대표님')}</td>
                        <td className="px-2 py-2 whitespace-nowrap">{KIND_LABELS[l.kind] || l.kind}</td>
                        <td className="px-2 py-2 text-right font-mono">{l.sent_count}</td>
                        <td className="px-2 py-2 text-right font-mono">{l.mailed_count}</td>
                        <td className="px-2 py-2 whitespace-nowrap">
                          {l.ok ? (
                            <span className="text-emerald-600 dark:text-emerald-400 font-semibold">보냄</span>
                          ) : (
                            <span className={l.error === 'empty_day' ? 'text-muted-foreground' : 'text-red-600 dark:text-red-400 font-semibold'}>
                              {l.error ? (ERROR_LABELS[l.error] || l.error) : '보내는 중이거나 실패'}
                            </span>
                          )}
                        </td>
                      </tr>
                    ))}
                    {logs.logs.length === 0 && (
                      <tr><td colSpan={6} className="p-4 text-center text-muted-foreground">최근 7일 기록이 없습니다.</td></tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}

export default ReportsTab;
