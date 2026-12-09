// 2026-12-09 [KIRO]: 팀 관리 → 일일 보고 (텔레그램) 설정 — 대표·총괄(Tier 3)만
// 서버: DB 072 get/save_org_report_settings·revoke_org_report_group, 함수 daily-report(preview/send_me), notify-bot(link)
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { FileText, RefreshCw, Save, Eye, Send, Users, Unlink, Link2, AlertTriangle, Loader2, Copy } from 'lucide-react';
import { useToast } from '../../contexts/ToastContext';
import { useConfirmDialog } from '../../contexts/ConfirmDialogContext';
import { useAuth } from '../../contexts/AuthContext';
import {
  ReportGroup, ReportRecipient, ReportSettings, createNotifyLink, fetchOrgReportSettings, previewDailyReport,
  revokeOrgReportGroup, saveOrgReportSettings, sendDailyReportToMe, telegramHtmlToText,
} from '../../services/notifyBot';
import { notifyErrorText, openTelegramLink, readInvokeError } from '../notify/NotifyLinkCard';

type ReportDay = 'yesterday' | 'today';

interface FormState {
  enabled: boolean;
  time: string; // 'HH:MM'
  reportDay: ReportDay;
  weekly: boolean;
  emailFallback: boolean;
}

const TIME_OPTIONS: string[] = (() => {
  const out: string[] = [];
  for (let h = 6; h <= 22; h++) {
    const hh = String(h).padStart(2, '0');
    out.push(`${hh}:00`, `${hh}:30`);
  }
  return out;
})();

const toForm = (s?: Partial<ReportSettings> | null): FormState => {
  const hour = Number.isFinite(Number(s?.send_hour)) ? Number(s?.send_hour) : 8;
  const minute = Number(s?.send_minute) === 0 ? 0 : 30;
  let time = `${String(hour).padStart(2, '0')}:${minute === 0 ? '00' : '30'}`;
  if (!TIME_OPTIONS.includes(time)) time = '08:30';
  return {
    enabled: s?.enabled ?? true,
    time,
    reportDay: s?.report_day === 'today' ? 'today' : 'yesterday',
    weekly: s?.weekly ?? true,
    emailFallback: s?.email_fallback ?? true,
  };
};

const fmtDate = (iso?: string | null) => {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString('ko-KR', { month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit' });
};

export default function DailyReportSettingsCard() {
  const { showToast } = useToast();
  const { confirm } = useConfirmDialog();
  const { org, isPlatformAdmin } = useAuth();
  const canEditRecipients = org?.role === 'owner' || isPlatformAdmin;

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [form, setForm] = useState<FormState>(toForm(null));
  const [savedForm, setSavedForm] = useState<FormState>(toForm(null));
  const [recipients, setRecipients] = useState<ReportRecipient[]>([]);
  const [groups, setGroups] = useState<ReportGroup[]>([]);
  const [allowed, setAllowed] = useState<string[]>([]);
  const [savedAllowed, setSavedAllowed] = useState<string[]>([]);
  const [busy, setBusy] = useState('');
  const [preview, setPreview] = useState<string | null>(null);
  const [groupLink, setGroupLink] = useState<{ link: string | null; command: string } | null>(null);

  const reload = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const r = await fetchOrgReportSettings();
      const f = toForm(r?.settings);
      setForm(f);
      setSavedForm(f);
      const recs = Array.isArray(r?.recipients) ? r.recipients : [];
      setRecipients(recs);
      setGroups(Array.isArray(r?.groups) ? r.groups : []);
      const al = recs.filter((x) => x.role === 'admin' && x.allowed).map((x) => x.user_id);
      setAllowed(al);
      setSavedAllowed(al);
    } catch (e: any) {
      const msg = String(e?.message || '');
      setError(/does not exist|Could not find the function|PGRST202/i.test(msg)
        ? '서버 업데이트 후 사용할 수 있습니다.'
        : `일일 보고 설정을 불러오지 못했습니다: ${msg || '알 수 없는 오류'}`);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void reload(); }, [reload]);

  const allowedDirty = useMemo(
    () => [...allowed].sort().join(',') !== [...savedAllowed].sort().join(','),
    [allowed, savedAllowed],
  );
  const dirty = JSON.stringify(form) !== JSON.stringify(savedForm) || (canEditRecipients && allowedDirty);

  const save = async () => {
    setBusy('save');
    try {
      const [hh, mm] = form.time.split(':');
      const patch: Partial<ReportSettings> = {
        enabled: form.enabled,
        send_hour: parseInt(hh, 10),
        send_minute: mm === '00' ? 0 : 30,
        report_day: form.reportDay,
        weekly: form.weekly,
        email_fallback: form.emailFallback,
      };
      if (canEditRecipients) patch.allowed_user_ids = allowed;
      await saveOrgReportSettings(patch);
      showToast('일일 보고 설정을 저장했습니다.', 'success');
      await reload();
    } catch (e: any) {
      showToast(`저장하지 못했습니다: ${e?.message || '알 수 없는 오류'}`, 'error');
    } finally {
      setBusy('');
    }
  };

  const doPreview = async () => {
    setBusy('preview');
    try {
      const r = await previewDailyReport(form.reportDay);
      if (!r?.ok) {
        showToast(notifyErrorText(r?.error), 'error');
        return;
      }
      setPreview(r.html ? telegramHtmlToText(r.html) : r.empty ? '보고할 내용이 없습니다 (그날 실적이 없음).' : '');
    } catch (e: any) {
      showToast(notifyErrorText(await readInvokeError(e)), 'error');
    } finally {
      setBusy('');
    }
  };

  const sendToMe = async () => {
    setBusy('send');
    try {
      const r = await sendDailyReportToMe(form.reportDay);
      if (r?.botConfigured === false) showToast('알림봇이 아직 준비되지 않았습니다 (플랫폼 관리자가 설정 중).', 'error');
      else if ((r?.sent || 0) > 0) showToast(`내 텔레그램으로 보냈습니다 (${r.sent}곳).`, 'success');
      else showToast('먼저 마이페이지에서 텔레그램을 연결하세요.', 'error');
    } catch (e: any) {
      showToast(notifyErrorText(await readInvokeError(e)), 'error');
    } finally {
      setBusy('');
    }
  };

  const revokeGroup = async (g: ReportGroup) => {
    const ok = await confirm({
      title: '그룹방 연결 끊기',
      message: `"${g.title || '그룹방'}"으로는 더 이상 일일 보고가 가지 않습니다. 끊을까요?`,
      variant: 'destructive',
      confirmText: '연결 끊기',
    });
    if (!ok) return;
    setBusy(`g:${g.id}`);
    try {
      await revokeOrgReportGroup(g.id);
      showToast('그룹방 연결을 끊었습니다.', 'success');
      await reload();
    } catch (e: any) {
      showToast(`끊지 못했습니다: ${e?.message || '알 수 없는 오류'}`, 'error');
    } finally {
      setBusy('');
    }
  };

  const linkGroup = async () => {
    const ok = await confirm({
      title: '관리자 그룹방 연결',
      message: '변호사 사무실이 있는 방에는 연결하지 마세요 (상담원 이름이 갑니다). 관리자끼리만 있는 방에 연결하세요.',
      confirmText: '계속',
    });
    if (!ok) return;
    setBusy('group');
    try {
      const r = await createNotifyLink('daily_report', 'group');
      if (!r?.ok) {
        showToast(notifyErrorText(r?.error), 'error');
        return;
      }
      setGroupLink({ link: r.groupLink || null, command: r.groupCommand || '' });
    } catch (e: any) {
      showToast(notifyErrorText(await readInvokeError(e)), 'error');
    } finally {
      setBusy('');
    }
  };

  const copyCommand = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      showToast('복사했습니다. 그룹방에 붙여 넣어 보내세요.', 'success');
    } catch {
      showToast('복사하지 못했습니다. 직접 골라서 복사해 주세요.', 'error');
    }
  };

  const toggleAllowed = (uid: string) => {
    if (!canEditRecipients) return;
    setAllowed((prev) => (prev.includes(uid) ? prev.filter((x) => x !== uid) : [...prev, uid]));
  };

  const input = 'border border-input rounded-lg px-2.5 py-1 text-xs bg-background text-foreground focus:ring-1 focus:ring-primary outline-none shadow-2xs';
  const btn = 'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed shadow-2xs';
  const seg = (active: boolean) =>
    `px-2.5 py-1 rounded-lg text-xs font-semibold border cursor-pointer transition-colors ${active ? 'bg-primary text-primary-foreground border-primary' : 'bg-card text-foreground border-border hover:bg-muted'}`;

  if (error) {
    return (
      <section className="bg-card text-card-foreground rounded-xl border border-border shadow-xs px-5 py-4 flex items-center gap-2 text-sm text-muted-foreground">
        <FileText size={18} className="text-muted-foreground" /><b className="text-foreground">일일 보고</b> {error}
        <button type="button" onClick={() => void reload()} className="ml-auto text-xs hover:text-foreground flex items-center gap-1 cursor-pointer"><RefreshCw size={12} /> 다시 시도</button>
      </section>
    );
  }

  return (
    <section className="bg-card text-card-foreground rounded-xl border border-border shadow-xs">
      <div className="px-5 py-4 border-b border-border flex flex-wrap items-center gap-2">
        <FileText size={18} className="text-primary" />
        <h2 className="font-bold text-foreground">일일 보고 (텔레그램)</h2>
        <span className="text-xs text-muted-foreground">매일 정한 시간에 회사 실적을 대표·관리자 텔레그램으로 보냅니다</span>
        <button
          type="button"
          onClick={() => void reload()}
          className="ml-auto text-xs text-muted-foreground hover:text-foreground flex items-center gap-1 cursor-pointer transition-colors"
        >
          <RefreshCw size={12} className={loading ? 'animate-spin' : ''} /> 새로고침
        </button>
      </div>

      <div className="p-5 grid lg:grid-cols-2 gap-5">
        {/* 왼쪽: 보내는 방법 */}
        <div className="space-y-3 text-xs">
          <label className="flex items-center gap-2 font-semibold text-foreground cursor-pointer">
            <input type="checkbox" checked={form.enabled} onChange={(e) => setForm({ ...form, enabled: e.target.checked })} className="accent-primary" />
            일일 보고 보내기 {form.enabled ? '(켜짐)' : '(꺼짐)'}
          </label>
          <div className="flex flex-wrap items-center gap-2">
            <span className="w-28 text-muted-foreground">보내는 시간</span>
            <select
              value={form.time}
              onChange={(e) => setForm({ ...form, time: e.target.value })}
              disabled={!form.enabled}
              className={`${input} font-mono`}
            >
              {TIME_OPTIONS.map((t) => <option key={t} value={t}>{t}</option>)}
            </select>
            <span className="text-2xs text-muted-foreground">한국 시간</span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="w-28 text-muted-foreground">보고 종류</span>
            <button type="button" onClick={() => setForm({ ...form, reportDay: 'yesterday' })} className={seg(form.reportDay === 'yesterday')}>전날 보고</button>
            <button type="button" onClick={() => setForm({ ...form, reportDay: 'today' })} className={seg(form.reportDay === 'today')}>오늘 보고</button>
          </div>
          <p className="text-2xs text-muted-foreground -mt-1 pl-[7.5rem]">
            {form.reportDay === 'yesterday' ? '아침에 어제 하루 실적을 보냅니다.' : '저녁에 오늘 실적을 보냅니다 (보내는 시간을 늦게 잡으세요).'}
          </p>
          <label className="flex items-center gap-2 text-foreground cursor-pointer">
            <input type="checkbox" checked={form.weekly} onChange={(e) => setForm({ ...form, weekly: e.target.checked })} className="accent-primary" />
            월요일에는 지난주 합계도 같이 보내기
          </label>
          <label className="flex items-center gap-2 text-foreground cursor-pointer">
            <input type="checkbox" checked={form.emailFallback} onChange={(e) => setForm({ ...form, emailFallback: e.target.checked })} className="accent-primary" />
            텔레그램 연결한 사람이 없으면 대표 메일로 보내기
          </label>
          <div className="p-2.5 rounded-lg bg-muted/40 border border-border text-2xs text-muted-foreground">
            고객 이름·전화번호는 보고에 들어가지 않습니다. 상담원 이름과 건수만 들어갑니다.
          </div>
          <div className="flex flex-wrap gap-2 pt-1">
            <button type="button" onClick={() => void save()} disabled={!!busy || !dirty} className={`${btn} bg-primary text-primary-foreground hover:bg-primary/90`}>
              {busy === 'save' ? <Loader2 size={13} className="animate-spin" /> : <Save size={13} />} 저장
            </button>
            <button type="button" onClick={() => void doPreview()} disabled={!!busy} className={`${btn} bg-card border border-border text-foreground hover:bg-muted`}>
              {busy === 'preview' ? <Loader2 size={13} className="animate-spin" /> : <Eye size={13} />} 미리보기
            </button>
            <button type="button" onClick={() => void sendToMe()} disabled={!!busy} className={`${btn} bg-card border border-border text-foreground hover:bg-muted`}>
              {busy === 'send' ? <Loader2 size={13} className="animate-spin" /> : <Send size={13} />} 나에게 한 번 보내기
            </button>
          </div>
          {dirty && <p className="text-2xs text-amber-600">바꾼 내용이 아직 저장되지 않았습니다.</p>}
        </div>

        {/* 오른쪽: 받는 사람·그룹방 */}
        <div className="space-y-3 text-xs">
          <div>
            <p className="font-semibold text-foreground flex items-center gap-1.5 mb-1.5"><Users size={13} /> 받는 사람</p>
            {!canEditRecipients && (
              <p className="text-2xs text-muted-foreground mb-1.5">관리자가 받을지는 대표만 정할 수 있습니다.</p>
            )}
            <div className="space-y-1.5">
              {recipients.length === 0 && !loading && <p className="text-muted-foreground">대표·관리자가 없습니다.</p>}
              {recipients.map((r) => {
                const isOwnerRow = r.role === 'owner';
                const on = isOwnerRow || allowed.includes(r.user_id);
                return (
                  <div key={r.user_id} className="flex flex-wrap items-center gap-2 p-2 rounded-lg bg-muted/40 border border-border">
                    <span className="font-semibold text-foreground">{r.name}</span>
                    <span className="text-2xs text-muted-foreground">{isOwnerRow ? '대표' : '관리자'}</span>
                    <span className={`text-2xs ${r.linked ? 'text-emerald-600 font-semibold' : 'text-muted-foreground'}`}>
                      {r.linked ? '텔레그램 연결됨' : '아직 연결 안 함 (마이페이지에서 연결)'}
                    </span>
                    <span className="ml-auto">
                      {isOwnerRow ? (
                        <span className="text-2xs text-muted-foreground">항상 받음</span>
                      ) : (
                        <label className={`flex items-center gap-1.5 ${canEditRecipients ? 'cursor-pointer' : 'cursor-default opacity-70'}`}>
                          <input
                            type="checkbox"
                            checked={on}
                            disabled={!canEditRecipients}
                            onChange={() => toggleAllowed(r.user_id)}
                            className="accent-primary"
                          />
                          일일 보고 받기
                        </label>
                      )}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>

          <div>
            <p className="font-semibold text-foreground mb-1.5">연결된 관리자 그룹방</p>
            {groups.length === 0 ? (
              <p className="text-muted-foreground text-2xs">연결된 그룹방이 없습니다.</p>
            ) : (
              <div className="space-y-1.5">
                {groups.map((g) => (
                  <div key={g.id} className="flex items-center gap-2 p-2 rounded-lg bg-muted/40 border border-border">
                    <span className="font-semibold text-foreground truncate">{g.title || '그룹방'}</span>
                    <span className="text-2xs text-muted-foreground">{fmtDate(g.linked_at)}</span>
                    <button
                      type="button"
                      onClick={() => void revokeGroup(g)}
                      disabled={!!busy}
                      className={`${btn} ml-auto bg-card border border-border text-muted-foreground hover:text-destructive`}
                    >
                      <Unlink size={12} /> 연결 끊기
                    </button>
                  </div>
                ))}
              </div>
            )}
            <button type="button" onClick={() => void linkGroup()} disabled={!!busy} className={`${btn} mt-2 bg-card border border-border text-foreground hover:bg-muted`}>
              {busy === 'group' ? <Loader2 size={12} className="animate-spin" /> : <Link2 size={12} />} 관리자 그룹방 연결
            </button>
            <p className="mt-1.5 text-2xs text-destructive flex items-start gap-1">
              <AlertTriangle size={12} className="shrink-0 mt-px" /> 변호사 사무실이 있는 방에는 연결하지 마세요 (상담원 이름이 갑니다).
            </p>
            {groupLink && (
              <div className="mt-2 p-3 rounded-lg bg-sky-50 dark:bg-sky-950/30 border border-sky-200 dark:border-sky-800 text-sky-900 dark:text-sky-200 space-y-2">
                <p className="font-semibold">10분 안에 아래 중 하나로 연결하세요</p>
                {groupLink.link && (
                  <div>
                    <p className="text-2xs mb-1">① 버튼을 눌러 봇을 그룹방에 넣기</p>
                    <button type="button" onClick={() => openTelegramLink(groupLink.link as string)} className={`${btn} bg-sky-600 text-white hover:bg-sky-700`}>
                      <Link2 size={12} /> 텔레그램에서 그룹방 고르기
                    </button>
                  </div>
                )}
                {groupLink.command && (
                  <div>
                    <p className="text-2xs mb-1">② 봇이 이미 들어 있는 방이면 이 글을 그룹방에 보내기</p>
                    <div className="flex items-center gap-2">
                      <code className="px-2 py-1 rounded bg-white/70 dark:bg-black/30 font-mono text-2xs break-all select-all">{groupLink.command}</code>
                      <button type="button" onClick={() => void copyCommand(groupLink.command)} className={`${btn} bg-card border border-border text-foreground hover:bg-muted`}>
                        <Copy size={12} /> 복사
                      </button>
                    </div>
                  </div>
                )}
                <button type="button" onClick={() => { setGroupLink(null); void reload(); }} className="text-2xs underline cursor-pointer">
                  연결했으면 눌러서 목록 새로고침
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      {preview !== null && (
        <div className="px-5 pb-5">
          <div className="rounded-lg border border-border bg-muted/30 p-3">
            <div className="flex items-center mb-2">
              <p className="text-xs font-semibold text-foreground">미리보기 ({form.reportDay === 'yesterday' ? '전날 보고' : '오늘 보고'})</p>
              <button type="button" onClick={() => setPreview(null)} className="ml-auto text-2xs text-muted-foreground hover:text-foreground cursor-pointer">닫기</button>
            </div>
            <pre className="whitespace-pre-wrap text-xs text-foreground font-sans leading-relaxed max-h-96 overflow-y-auto">{preview}</pre>
          </div>
        </div>
      )}
    </section>
  );
}
