// 2026-12-09 [KIRO]: 플랫폼 운영자 화면 '운영 상태' 탭 — 장애 알림·오류·용량·예약 작업·알림 설정 (DB 072, 서버 함수 ops-health)
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity, AlertTriangle, Bell, CheckCircle2, ChevronDown, ChevronRight, Clock, Database, HardDrive,
  RefreshCw, Save, Send, Settings, Bug,
} from 'lucide-react';
import { useToast } from '../../../contexts/ToastContext';
import { PlatformOrg } from '../../../services/platform';
import {
  fetchOpsOverview, runOpsCheckNow, sendOpsTestAlert, acknowledgeClientError, saveOpsSettings,
  OpsOverview, OpsSettings, OPS_CATEGORY_LABELS, fmtBytes, fmtAgo,
} from '../../../services/opsMonitor';

interface Props {
  orgs?: PlatformOrg[];
  /** 점검·확인 후 위쪽 탭 숫자를 다시 받게 알림 */
  onChanged?: () => void;
}

const GB = 1073741824;
const MB = 1048576;
const PLAN_PRESETS = [
  { label: '무료 플랜(500MB/1GB)', db: 500 * MB, storage: 1 * GB },
  { label: 'Pro 플랜(8GB/100GB)', db: 8 * GB, storage: 100 * GB },
];
const REPEAT_OPTIONS = [30, 60, 120, 240];
const HOURS = Array.from({ length: 24 }, (_, i) => i);

const errText = (e: any) => e?.message || String(e);
const fmtTime = (iso?: string | null) => (iso ? new Date(iso).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '-');

function UsageBar({ icon, label, used, limit }: { icon: React.ReactNode; label: string; used: number; limit: number }) {
  const pct = limit > 0 ? Math.min(100, Math.round((used / limit) * 100)) : 0;
  const color = pct >= 90 ? 'bg-red-500' : pct >= 75 ? 'bg-amber-500' : 'bg-emerald-500';
  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between text-xs">
        <span className="font-semibold text-foreground flex items-center gap-1.5">{icon} {label}</span>
        <span className="font-mono text-muted-foreground">
          {fmtBytes(used)} / {limit > 0 ? fmtBytes(limit) : '상한 없음'} {limit > 0 && <b className="text-foreground">({pct}%)</b>}
        </span>
      </div>
      <div className="h-2.5 rounded-full bg-muted overflow-hidden border border-border">
        <div className={`h-full ${color} transition-all`} style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

export function OpsTab({ orgs = [], onChanged }: Props) {
  const { showToast } = useToast();
  const [data, setData] = useState<OpsOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [openStack, setOpenStack] = useState<Record<string, boolean>>({});
  const [form, setForm] = useState<OpsSettings | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const d = await fetchOpsOverview();
      setData(d);
      setForm(d?.settings ? { ...d.settings } : null);
    } catch (e) {
      setLoadError(errText(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const orgName = useCallback((id?: string | null) => (id ? orgs.find(o => o.id === id)?.name || '' : ''), [orgs]);

  const handleRun = async () => {
    setChecking(true);
    try {
      const r = await runOpsCheckNow();
      const parts = [`점검 끝: 문제 ${Number(r?.problems || 0)}건`];
      const sent = Number(r?.delivery?.sent || 0);
      const mailed = Number(r?.delivery?.mailed || 0);
      if (sent > 0) parts.push(`텔레그램 ${sent}곳에 알림 보냄`);
      if (mailed > 0) parts.push(`메일 ${mailed}통 보냄`);
      if (r?.quiet) parts.push('조용한 시간이라 일부 알림은 미룸');
      if (r?.botConfigured === false) parts.push('알림봇 미설정');
      showToast(parts.join(' · '), r?.ok === false ? 'error' : 'success');
      await load();
      onChanged?.();
    } catch (e) {
      showToast(`점검 실패: ${errText(e)}`, 'error');
    } finally {
      setChecking(false);
    }
  };

  const handleTest = async () => {
    setTesting(true);
    try {
      const r = await sendOpsTestAlert();
      if (!r?.botConfigured && !r?.mailed) {
        showToast('알림봇이 아직 연결되지 않았습니다 → 📨 보고·알림 탭', 'error');
      } else if (r?.sent > 0 || r?.mailed > 0) {
        showToast(`시험 알림 보냄: 텔레그램 ${r.sent || 0}곳 / 메일 ${r.mailed || 0}통`, 'success');
      } else {
        showToast('보낼 곳이 없습니다. 📨 보고·알림 탭에서 텔레그램을 연결하세요.', 'error');
      }
    } catch (e) {
      showToast(`시험 알림 실패: ${errText(e)}`, 'error');
    } finally {
      setTesting(false);
    }
  };

  const handleAck = async (fp: string) => {
    try {
      await acknowledgeClientError(fp);
      setData(prev => prev ? { ...prev, errors: prev.errors.map(e => e.fingerprint === fp ? { ...e, acknowledged: true } : e) } : prev);
      showToast('확인함으로 표시했습니다.', 'success');
      onChanged?.();
    } catch (e) {
      showToast(`처리 실패: ${errText(e)}`, 'error');
    }
  };

  const handleSave = async () => {
    if (!form) return;
    setSaving(true);
    try {
      await saveOpsSettings({
        quiet_enabled: form.quiet_enabled,
        quiet_start_hour: Number(form.quiet_start_hour),
        quiet_end_hour: Number(form.quiet_end_hour),
        repeat_minutes: Number(form.repeat_minutes),
        email_fallback: form.email_fallback,
        db_limit_bytes: Number(form.db_limit_bytes),
        storage_limit_bytes: Number(form.storage_limit_bytes),
      });
      showToast('알림 설정을 저장했습니다.', 'success');
      await load();
    } catch (e) {
      showToast(`저장 실패: ${errText(e)}`, 'error');
    } finally {
      setSaving(false);
    }
  };

  const alerts = useMemo(() => {
    const list = [...(data?.alerts || [])];
    list.sort((a, b) => (a.active === b.active ? new Date(b.last_seen_at).getTime() - new Date(a.last_seen_at).getTime() : a.active ? -1 : 1));
    return list;
  }, [data]);

  const errors = useMemo(() => {
    const list = [...(data?.errors || [])];
    list.sort((a, b) => (a.acknowledged === b.acknowledged ? b.total - a.total : a.acknowledged ? 1 : -1));
    return list;
  }, [data]);

  const snap = data?.snapshot;
  const categories = snap?.categories || {};
  const catKeys = Array.from(new Set([...Object.keys(OPS_CATEGORY_LABELS), ...Object.keys(categories)]));
  const problems = snap?.problems || [];

  const card = 'bg-card rounded-xl border border-border p-4 space-y-3 shadow-xs';
  const h2 = 'font-bold text-foreground flex items-center gap-2 text-sm sm:text-base';
  const btn = 'px-3 py-2 rounded-lg text-xs font-semibold border border-border bg-card hover:bg-muted text-foreground inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 whitespace-nowrap';

  return (
    <div className="space-y-4">
      {/* 현재 상태 */}
      <section className={card}>
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <h2 className={h2}>
            <Activity size={18} className="text-primary shrink-0" />
            <span>지금 상태</span>
            {snap?.at && <span className="text-2xs font-normal text-muted-foreground">마지막 점검 {fmtAgo(snap.at)}</span>}
          </h2>
          <div className="flex items-center gap-2 flex-wrap">
            <button type="button" onClick={handleRun} disabled={checking} className={`${btn} bg-primary text-primary-foreground border-primary hover:bg-primary/90`}>
              <RefreshCw size={13} className={checking ? 'animate-spin' : ''} /> 지금 점검
            </button>
            <button type="button" onClick={handleTest} disabled={testing} className={btn}>
              <Send size={13} /> 시험 알림 보내기
            </button>
            <button type="button" onClick={load} disabled={loading} className={btn}>
              <RefreshCw size={13} className={loading ? 'animate-spin' : ''} /> 새로고침
            </button>
          </div>
        </div>

        {loadError && (
          <div className="text-xs text-amber-700 dark:text-amber-400 flex items-center gap-1.5">
            <AlertTriangle size={13} /> 운영 상태를 못 불러왔습니다 ({loadError})
          </div>
        )}
        {loading && !data && <div className="text-xs text-muted-foreground">불러오는 중…</div>}

        {data && (
          <>
            <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2">
              {catKeys.map(k => {
                const ok = categories[k] !== false;
                return (
                  <div
                    key={k}
                    className={`p-2.5 rounded-lg border text-xs font-semibold flex items-center gap-1.5 ${
                      ok
                        ? 'bg-emerald-50 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-900/50 text-emerald-700 dark:text-emerald-300'
                        : 'bg-red-50 dark:bg-red-950/30 border-red-300 dark:border-red-900/60 text-red-700 dark:text-red-300'
                    }`}
                  >
                    {ok ? <CheckCircle2 size={13} className="shrink-0" /> : <AlertTriangle size={13} className="shrink-0" />}
                    <span className="break-keep">{OPS_CATEGORY_LABELS[k] || k}</span>
                    <span className="ml-auto text-2xs font-bold">{ok ? '정상' : '문제'}</span>
                  </div>
                );
              })}
            </div>

            {problems.length === 0 ? (
              <div className="text-xs text-emerald-700 dark:text-emerald-400 flex items-center gap-1.5">
                <CheckCircle2 size={13} /> 지금 문제 없음
              </div>
            ) : (
              <div className="space-y-1.5">
                {problems.map(p => (
                  <div
                    key={p.key}
                    className={`p-2.5 rounded-lg border text-xs ${
                      p.severity === 'critical'
                        ? 'border-red-300 dark:border-red-900/60 bg-red-50/70 dark:bg-red-950/25'
                        : 'border-amber-300 dark:border-amber-900/50 bg-amber-50/60 dark:bg-amber-950/20'
                    }`}
                  >
                    <div className="font-bold text-foreground">
                      {p.severity === 'critical' ? '🔴' : '🟠'} {p.title}
                      {p.org_id && orgName(p.org_id) && <span className="ml-1.5 font-normal text-muted-foreground">({orgName(p.org_id)})</span>}
                      <span className="ml-1.5 font-normal text-2xs text-muted-foreground">{OPS_CATEGORY_LABELS[p.category] || p.category}</span>
                    </div>
                    {p.detail && <div className="text-muted-foreground mt-0.5 break-keep">{p.detail}</div>}
                  </div>
                ))}
              </div>
            )}
          </>
        )}
      </section>

      {data && (
        <>
          {/* 알림 이력 */}
          <section className={card}>
            <h2 className={h2}><Bell size={18} className="text-amber-500 shrink-0" /> 알림 이력</h2>
            {alerts.length === 0 ? (
              <div className="text-xs text-muted-foreground">알림 이력이 없습니다.</div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead className="text-muted-foreground text-left border-b border-border text-2xs">
                    <tr>
                      <th className="px-2 py-2 whitespace-nowrap">상태</th>
                      <th className="px-2 py-2">내용</th>
                      <th className="px-2 py-2 whitespace-nowrap">처음</th>
                      <th className="px-2 py-2 whitespace-nowrap">복구</th>
                      <th className="px-2 py-2 text-right whitespace-nowrap">횟수</th>
                      <th className="px-2 py-2 whitespace-nowrap">마지막 알림</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {alerts.map(a => (
                      <tr key={a.alert_key} className={a.active ? '' : 'opacity-60'}>
                        <td className="px-2 py-2 whitespace-nowrap font-semibold">
                          {a.active ? (a.severity === 'critical' ? '🔴 계속됨' : '🟠 계속됨') : '🟢 복구됨'}
                        </td>
                        <td className="px-2 py-2">
                          <div className="font-semibold text-foreground">
                            {a.title}
                            {a.org_id && orgName(a.org_id) && <span className="ml-1 font-normal text-muted-foreground">({orgName(a.org_id)})</span>}
                          </div>
                          {a.detail && <div className="text-muted-foreground break-keep">{a.detail}</div>}
                        </td>
                        <td className="px-2 py-2 whitespace-nowrap" title={fmtTime(a.first_at)}>{fmtAgo(a.first_at)}</td>
                        <td className="px-2 py-2 whitespace-nowrap" title={fmtTime(a.resolved_at)}>{a.resolved_at ? fmtAgo(a.resolved_at) : '-'}</td>
                        <td className="px-2 py-2 text-right font-mono">{a.occurrences}</td>
                        <td className="px-2 py-2 whitespace-nowrap" title={fmtTime(a.last_sent_at)}>{a.last_sent_at ? fmtAgo(a.last_sent_at) : '안 보냄'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {/* 웹·앱 오류 */}
          <section className={card}>
            <h2 className={h2}><Bug size={18} className="text-red-500 shrink-0" /> 웹·앱 오류 TOP</h2>
            {errors.length === 0 ? (
              <div className="text-xs text-muted-foreground">모인 오류가 없습니다.</div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead className="text-muted-foreground text-left border-b border-border text-2xs">
                    <tr>
                      <th className="px-2 py-2 whitespace-nowrap">어디</th>
                      <th className="px-2 py-2">오류 내용</th>
                      <th className="px-2 py-2 text-right whitespace-nowrap">횟수</th>
                      <th className="px-2 py-2 text-right whitespace-nowrap">사람</th>
                      <th className="px-2 py-2 whitespace-nowrap">버전</th>
                      <th className="px-2 py-2 whitespace-nowrap">마지막</th>
                      <th className="px-2 py-2" />
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {errors.map(er => {
                      const open = !!openStack[er.fingerprint];
                      const versions = er.source === 'app' ? er.app_versions : er.web_versions;
                      return (
                        <React.Fragment key={er.fingerprint}>
                          <tr className={er.acknowledged ? 'opacity-50' : ''}>
                            <td className="px-2 py-2 whitespace-nowrap">
                              <span className={`px-1.5 py-0.5 rounded text-2xs font-bold ${er.source === 'app' ? 'bg-violet-100 dark:bg-violet-950/40 text-violet-700 dark:text-violet-300' : 'bg-sky-100 dark:bg-sky-950/40 text-sky-700 dark:text-sky-300'}`}>
                                {er.source === 'app' ? '앱' : '웹'}
                              </span>
                              {er.level === 'warn' && <span className="ml-1 text-2xs text-amber-600">주의</span>}
                            </td>
                            <td className="px-2 py-2 max-w-[420px]">
                              <button
                                type="button"
                                onClick={() => setOpenStack(prev => ({ ...prev, [er.fingerprint]: !open }))}
                                className="text-left flex items-start gap-1 cursor-pointer hover:text-primary"
                                title="자세히 보기"
                              >
                                {open ? <ChevronDown size={12} className="mt-0.5 shrink-0" /> : <ChevronRight size={12} className="mt-0.5 shrink-0" />}
                                <span className="break-all font-mono">{er.message}</span>
                              </button>
                              {er.route && <div className="text-2xs text-muted-foreground ml-4 font-mono">{er.route}</div>}
                            </td>
                            <td className="px-2 py-2 text-right font-mono">{er.total}</td>
                            <td className="px-2 py-2 text-right font-mono">{er.users}</td>
                            <td className="px-2 py-2 font-mono text-2xs max-w-[140px] truncate" title={versions || ''}>{versions || '-'}</td>
                            <td className="px-2 py-2 whitespace-nowrap" title={fmtTime(er.last_seen)}>{fmtAgo(er.last_seen)}</td>
                            <td className="px-2 py-2 text-right">
                              {er.acknowledged ? (
                                <span className="text-2xs text-muted-foreground whitespace-nowrap">확인됨</span>
                              ) : (
                                <button type="button" onClick={() => handleAck(er.fingerprint)} className="px-2 py-1 rounded-md text-2xs font-semibold border border-border hover:bg-muted cursor-pointer whitespace-nowrap">
                                  확인함
                                </button>
                              )}
                            </td>
                          </tr>
                          {open && (
                            <tr>
                              <td colSpan={7} className="px-2 pb-3">
                                <div className="text-2xs text-muted-foreground mb-1">처음 {fmtTime(er.first_seen)} · 마지막 {fmtTime(er.last_seen)}</div>
                                <pre className="whitespace-pre-wrap break-all text-2xs font-mono bg-muted/60 border border-border rounded-lg p-2.5 max-h-64 overflow-auto">
                                  {er.stack || '자세한 기록이 없습니다.'}
                                </pre>
                              </td>
                            </tr>
                          )}
                        </React.Fragment>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {/* 저장 용량 + 예약 작업 */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <section className={card}>
              <h2 className={h2}><HardDrive size={18} className="text-primary shrink-0" /> 저장 용량</h2>
              {snap && (
                <div className="space-y-3">
                  <UsageBar icon={<Database size={13} />} label="DB" used={Number(snap.db_bytes || 0)} limit={Number(snap.db_limit_bytes || 0)} />
                  <UsageBar icon={<HardDrive size={13} />} label="파일 저장소 (녹음 등)" used={Number(snap.storage_bytes || 0)} limit={Number(snap.storage_limit_bytes || 0)} />
                  <p className="text-2xs text-muted-foreground">상한은 아래 알림 설정의 플랜 값입니다. 90%가 넘으면 알림이 갑니다.</p>
                </div>
              )}
            </section>

            <section className={card}>
              <h2 className={h2}><Clock size={18} className="text-primary shrink-0" /> 예약 작업</h2>
              {(data.crons || []).length === 0 ? (
                <div className="text-xs text-muted-foreground">예약 작업 기록이 없습니다.</div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead className="text-muted-foreground text-left border-b border-border text-2xs">
                      <tr>
                        <th className="px-2 py-1.5">이름</th>
                        <th className="px-2 py-1.5 whitespace-nowrap">주기</th>
                        <th className="px-2 py-1.5 whitespace-nowrap">결과</th>
                        <th className="px-2 py-1.5 whitespace-nowrap">마지막 실행</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                      {data.crons.map(c => {
                        const failed = c.last_status && c.last_status !== 'succeeded';
                        return (
                          <tr key={c.jobname} className={c.active ? '' : 'opacity-50'}>
                            <td className="px-2 py-1.5 font-mono break-all">
                              {c.jobname}
                              {!c.active && <span className="ml-1 text-2xs text-muted-foreground font-sans">(꺼짐)</span>}
                            </td>
                            <td className="px-2 py-1.5 font-mono whitespace-nowrap">{c.schedule}</td>
                            <td className={`px-2 py-1.5 whitespace-nowrap font-semibold ${failed ? 'text-red-600 dark:text-red-400' : 'text-emerald-600 dark:text-emerald-400'}`}>
                              {!c.last_status ? <span className="text-muted-foreground font-normal">-</span> : failed ? `실패 (${c.last_status})` : '성공'}
                            </td>
                            <td className="px-2 py-1.5 whitespace-nowrap" title={fmtTime(c.last_run)}>{fmtAgo(c.last_run)}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          </div>

          {/* 알림 설정 */}
          {form && (
            <section className={card}>
              <h2 className={h2}><Settings size={18} className="text-primary shrink-0" /> 알림 설정</h2>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
                <div className="space-y-2">
                  <label className="flex items-center gap-2 cursor-pointer font-semibold text-foreground">
                    <input
                      type="checkbox"
                      checked={!!form.quiet_enabled}
                      onChange={e => setForm({ ...form, quiet_enabled: e.target.checked })}
                      className="rounded border-gray-300"
                    />
                    조용한 시간 (주의 알림은 미루고, 심각한 장애만 보냄)
                  </label>
                  <div className={`flex items-center gap-2 ${form.quiet_enabled ? '' : 'opacity-50'}`}>
                    <select
                      value={form.quiet_start_hour}
                      disabled={!form.quiet_enabled}
                      onChange={e => setForm({ ...form, quiet_start_hour: Number(e.target.value) })}
                      className="p-1.5 border border-border rounded-lg bg-card text-foreground"
                    >
                      {HOURS.map(h => <option key={h} value={h}>{h}시</option>)}
                    </select>
                    <span>부터</span>
                    <select
                      value={form.quiet_end_hour}
                      disabled={!form.quiet_enabled}
                      onChange={e => setForm({ ...form, quiet_end_hour: Number(e.target.value) })}
                      className="p-1.5 border border-border rounded-lg bg-card text-foreground"
                    >
                      {HOURS.map(h => <option key={h} value={h}>{h}시</option>)}
                    </select>
                    <span>까지</span>
                  </div>
                </div>

                <div className="space-y-2">
                  <div className="font-semibold text-foreground">문제가 계속되면 다시 알림</div>
                  <select
                    value={form.repeat_minutes}
                    onChange={e => setForm({ ...form, repeat_minutes: Number(e.target.value) })}
                    className="p-1.5 border border-border rounded-lg bg-card text-foreground"
                  >
                    {Array.from(new Set([...REPEAT_OPTIONS, Number(form.repeat_minutes)])).sort((a, b) => a - b).map(m => (
                      <option key={m} value={m}>{m >= 60 ? `${m / 60}시간마다` : `${m}분마다`}</option>
                    ))}
                  </select>
                </div>

                <label className="flex items-center gap-2 cursor-pointer font-semibold text-foreground">
                  <input
                    type="checkbox"
                    checked={!!form.email_fallback}
                    onChange={e => setForm({ ...form, email_fallback: e.target.checked })}
                    className="rounded border-gray-300"
                  />
                  텔레그램으로 못 보내면 메일로 보내기
                </label>

                <div className="space-y-2">
                  <div className="font-semibold text-foreground">
                    용량 상한 <span className="font-normal text-muted-foreground">(지금: DB {fmtBytes(Number(form.db_limit_bytes || 0))} / 파일 {fmtBytes(Number(form.storage_limit_bytes || 0))})</span>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {PLAN_PRESETS.map(p => {
                      const on = Number(form.db_limit_bytes) === p.db && Number(form.storage_limit_bytes) === p.storage;
                      return (
                        <button
                          key={p.label}
                          type="button"
                          onClick={() => setForm({ ...form, db_limit_bytes: p.db, storage_limit_bytes: p.storage })}
                          className={`px-3 py-1.5 rounded-lg border text-xs font-semibold cursor-pointer ${on ? 'bg-primary/15 border-primary/40 text-primary' : 'bg-card border-border hover:bg-muted text-foreground'}`}
                        >
                          {p.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>
              <div className="flex justify-end pt-2 border-t border-border">
                <button type="button" onClick={handleSave} disabled={saving} className={`${btn} bg-primary text-primary-foreground border-primary hover:bg-primary/90`}>
                  <Save size={13} /> {saving ? '저장 중…' : '저장'}
                </button>
              </div>
            </section>
          )}
        </>
      )}
    </div>
  );
}

export default OpsTab;
