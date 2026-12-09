// 2026-12-09 [KIRO]: 플랫폼 운영자 화면 '앱·기기' 탭 — 게시된 앱·버전 분포·최소 버전·전 회사 폰 상태 (DB 072)
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Filter, Package, RefreshCw, Save, ShieldAlert, Smartphone, BarChart3 } from 'lucide-react';
import { useToast } from '../../../contexts/ToastContext';
import { useConfirmDialog } from '../../../contexts/ConfirmDialogContext';
import {
  fetchAppPolicy, saveAppPolicy, fetchPlatformDeviceStatus, missingPermissions, fmtAgo,
  AppPolicy, DeviceStatusRow,
} from '../../../services/opsMonitor';

interface PublishedApp { versionName?: string; versionCode?: number; releaseDate?: string }

const ROLE_LABELS: Record<string, string> = { owner: '대표', admin: '관리자', agent: '상담원' };
const ANDROID_BY_SDK: Record<number, string> = {
  26: '8', 27: '8.1', 28: '9', 29: '10', 30: '11', 31: '12', 32: '12L', 33: '13', 34: '14', 35: '15', 36: '16', 37: '17',
};
const DAY = 86400000;
const errText = (e: any) => e?.message || String(e);

export function DevicesTab() {
  const { showToast } = useToast();
  const { confirm } = useConfirmDialog();
  const [published, setPublished] = useState<PublishedApp | null>(null);
  const [publishedError, setPublishedError] = useState<string | null>(null);
  const [policy, setPolicy] = useState<AppPolicy | null>(null);
  const [devices, setDevices] = useState<DeviceStatusRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [minInput, setMinInput] = useState('0');
  const [msgInput, setMsgInput] = useState('');
  const [saving, setSaving] = useState(false);
  const [problemOnly, setProblemOnly] = useState(false);
  const [orgFilter, setOrgFilter] = useState('all');

  const load = useCallback(async () => {
    setLoading(true);
    const warns: string[] = [];
    const base = (import.meta.env.BASE_URL || '/').replace(/\/?$/, '/');
    const [pubRes, polRes, devRes] = await Promise.allSettled([
      fetch(`${base}app/version.json?t=${Date.now()}`, { cache: 'no-store' }).then(r => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json();
      }),
      fetchAppPolicy(),
      fetchPlatformDeviceStatus(),
    ]);
    if (pubRes.status === 'fulfilled') { setPublished(pubRes.value as PublishedApp); setPublishedError(null); }
    else { setPublished(null); setPublishedError(errText(pubRes.reason)); }
    if (polRes.status === 'fulfilled') {
      const p = polRes.value;
      setPolicy(p);
      setMinInput(String(p?.min_version_code ?? 0));
      setMsgInput(p?.message || '');
    } else warns.push(`최소 버전을 못 불러왔습니다 (${errText(polRes.reason)})`);
    if (devRes.status === 'fulfilled') setDevices(devRes.value || []);
    else warns.push(`폰 목록을 못 불러왔습니다 (${errText(devRes.reason)})`);
    setWarnings(warns);
    setLoading(false);
  }, []);

  useEffect(() => { load(); }, [load]);

  const minCode = Number(policy?.min_version_code || 0);

  // 버전 분포 (앱 기록 없는 사람 = 버전 null)
  const versions = useMemo(() => {
    const map = new Map<string, { code: number | null; name: string | null; users: number }>();
    for (const d of devices) {
      const k = d.app_version_code == null ? 'none' : String(d.app_version_code);
      const cur = map.get(k) || { code: d.app_version_code, name: d.app_version_name, users: 0 };
      cur.users += 1;
      if (!cur.name && d.app_version_name) cur.name = d.app_version_name;
      map.set(k, cur);
    }
    return Array.from(map.values()).sort((a, b) => (b.code ?? -1) - (a.code ?? -1));
  }, [devices]);
  const maxUsers = Math.max(1, ...versions.map(v => v.users));

  const inputCode = Math.max(0, Math.floor(Number(minInput) || 0));
  const blockedByInput = useMemo(
    () => (inputCode > 0 ? devices.filter(d => d.app_version_code != null && d.app_version_code < inputCode).length : 0),
    [devices, inputCode],
  );

  const handleSavePolicy = async () => {
    if (!Number.isFinite(Number(minInput)) || Number(minInput) < 0) {
      showToast('최소 버전은 0 이상의 숫자로 넣어 주세요.', 'error');
      return;
    }
    const ok = await confirm({
      title: inputCode > 0 ? '앱 최소 버전 바꾸기' : '앱 최소 버전 끄기',
      message: inputCode > 0
        ? `최소 버전을 ${inputCode}(으)로 합니다.\n지금 기준 ${blockedByInput}명이 업데이트 전까지 앱을 쓸 수 없습니다.`
        : '최소 버전 검사를 끕니다. 모든 버전의 앱을 쓸 수 있습니다.',
      confirmText: '저장',
      cancelText: '취소',
      variant: inputCode > 0 && blockedByInput > 0 ? 'destructive' : 'default',
    });
    if (!ok) return;
    setSaving(true);
    try {
      await saveAppPolicy(inputCode, msgInput.trim());
      showToast(inputCode > 0 ? `최소 버전을 ${inputCode}(으)로 저장했습니다.` : '최소 버전 검사를 껐습니다.', 'success');
      await load();
    } catch (e) {
      showToast(`저장 실패: ${errText(e)}`, 'error');
    } finally {
      setSaving(false);
    }
  };

  const orgOptions = useMemo(() => {
    const m = new Map<string, string>();
    for (const d of devices) if (d.org_id) m.set(d.org_id, d.org_name || d.org_id);
    return Array.from(m.entries()).sort((a, b) => a[1].localeCompare(b[1], 'ko'));
  }, [devices]);

  const problemsOf = useCallback((d: DeviceStatusRow) => {
    const list: string[] = [];
    const missing = missingPermissions(d.permissions);
    if (missing.length) list.push('권한 빠짐');
    if (minCode > 0 && d.app_version_code != null && d.app_version_code < minCode) list.push('버전 낮음');
    if (d.updated_at && Date.now() - new Date(d.updated_at).getTime() > DAY) list.push('보고 끊김');
    return list;
  }, [minCode]);

  const rows = useMemo(() => devices.filter(d =>
    (orgFilter === 'all' || d.org_id === orgFilter) && (!problemOnly || problemsOf(d).length > 0),
  ), [devices, orgFilter, problemOnly, problemsOf]);
  const problemCount = useMemo(() => devices.filter(d => problemsOf(d).length > 0).length, [devices, problemsOf]);

  const card = 'bg-card rounded-xl border border-border p-4 space-y-3 shadow-xs';
  const h2 = 'font-bold text-foreground flex items-center gap-2 text-sm sm:text-base';

  return (
    <div className="space-y-4">
      {warnings.length > 0 && (
        <div className="space-y-1">
          {warnings.map((w, i) => (
            <div key={i} className="text-xs text-amber-700 dark:text-amber-400 flex items-center gap-1.5">
              <AlertTriangle size={13} className="shrink-0" /> {w}
            </div>
          ))}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        {/* 게시된 앱 */}
        <section className={card}>
          <div className="flex items-center justify-between gap-2">
            <h2 className={h2}><Package size={18} className="text-primary shrink-0" /> 지금 게시된 앱</h2>
            <button type="button" onClick={load} disabled={loading} className="text-xs text-muted-foreground hover:text-foreground flex items-center gap-1 cursor-pointer">
              <RefreshCw size={12} className={loading ? 'animate-spin' : ''} /> 새로고침
            </button>
          </div>
          {published ? (
            <div className="space-y-1 text-sm">
              <div className="text-2xl font-bold font-mono text-foreground">{published.versionName || '-'}</div>
              <div className="text-xs text-muted-foreground">
                버전 번호 <b className="font-mono text-foreground">{published.versionCode ?? '-'}</b>
                {published.releaseDate && <> · 게시일 {published.releaseDate}</>}
              </div>
            </div>
          ) : (
            <div className="text-xs text-muted-foreground">
              {loading ? '불러오는 중…' : `게시 정보를 못 읽었습니다${publishedError ? ` (${publishedError})` : ''}`}
            </div>
          )}
        </section>

        {/* 버전 분포 */}
        <section className={`${card} lg:col-span-2`}>
          <h2 className={h2}><BarChart3 size={18} className="text-primary shrink-0" /> 버전별 사용자</h2>
          {versions.length === 0 ? (
            <div className="text-xs text-muted-foreground">{loading ? '불러오는 중…' : '사용자가 없습니다.'}</div>
          ) : (
            <div className="space-y-1.5">
              {versions.map(v => {
                const low = minCode > 0 && v.code != null && v.code < minCode;
                return (
                  <div key={String(v.code)} className="flex items-center gap-2 text-xs">
                    <span className={`w-56 shrink-0 truncate ${low ? 'text-red-600 dark:text-red-400 font-semibold' : 'text-foreground'}`}>
                      {v.code == null ? '앱 기록 없음 (PC만 쓰거나 1.9.1 이하)' : `${v.name || '?'} (${v.code})`}
                      {low && ' · 최소 버전 미만'}
                    </span>
                    <div className="flex-1 h-2.5 rounded-full bg-muted overflow-hidden border border-border">
                      <div
                        className={`h-full ${v.code == null ? 'bg-gray-400' : low ? 'bg-red-500' : 'bg-primary'}`}
                        style={{ width: `${Math.round((v.users / maxUsers) * 100)}%` }}
                      />
                    </div>
                    <span className="w-10 text-right font-mono shrink-0">{v.users}명</span>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>

      {/* 최소 버전 */}
      <section className={card}>
        <h2 className={h2}><ShieldAlert size={18} className="text-amber-500 shrink-0" /> 앱 최소 버전</h2>
        <div className="grid grid-cols-1 md:grid-cols-[220px_1fr] gap-3 text-xs">
          <div className="space-y-1.5">
            <label className="font-semibold text-foreground block">최소 버전 번호 (0 = 끔)</label>
            <input
              type="number"
              min={0}
              value={minInput}
              onChange={e => setMinInput(e.target.value)}
              className="w-full p-2 border border-border rounded-lg bg-card text-foreground font-mono"
            />
            <div className="text-2xs text-muted-foreground">
              지금 값: <b className="font-mono">{minCode || '끔'}</b>
              {published?.versionCode != null && (
                <button
                  type="button"
                  onClick={() => setMinInput(String(published.versionCode))}
                  className="ml-2 underline hover:text-foreground cursor-pointer"
                >
                  게시된 버전({published.versionCode})으로
                </button>
              )}
            </div>
          </div>
          <div className="space-y-1.5">
            <label className="font-semibold text-foreground block">막힐 때 보여줄 말</label>
            <textarea
              value={msgInput}
              onChange={e => setMsgInput(e.target.value.slice(0, 300))}
              rows={3}
              placeholder="예: 새 버전으로 업데이트해야 쓸 수 있습니다. [업데이트]를 눌러 주세요."
              className="w-full p-2 border border-border rounded-lg bg-card text-foreground"
            />
          </div>
        </div>
        {inputCode > 0 && (
          <div className={`text-xs font-semibold ${blockedByInput > 0 ? 'text-red-600 dark:text-red-400' : 'text-emerald-600 dark:text-emerald-400'}`}>
            이 값으로 하면 {blockedByInput}명이 업데이트 전까지 앱을 쓸 수 없습니다.
          </div>
        )}
        <p className="text-2xs text-muted-foreground break-keep">
          1.9.1 이하 앱은 버전을 보고하지 않아 위 숫자에 안 잡힙니다. 이런 앱은 웹 화면에서 막히고 [업데이트] 버튼으로 APK를 받습니다.
        </p>
        <div className="flex justify-end">
          <button
            type="button"
            onClick={handleSavePolicy}
            disabled={saving || loading}
            className="px-3 py-2 rounded-lg text-xs font-semibold bg-primary hover:bg-primary/90 text-primary-foreground inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <Save size={13} /> {saving ? '저장 중…' : '저장'}
          </button>
        </div>
      </section>

      {/* 폰 목록 */}
      <section className="bg-card rounded-xl border border-border shadow-xs overflow-hidden">
        <div className="px-4 py-3 border-b border-border flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <h2 className={h2}>
            <Smartphone size={18} className="text-primary shrink-0" /> 폰 목록
            <span className="text-2xs font-normal text-muted-foreground">{rows.length} / {devices.length}명 · 문제 {problemCount}명</span>
          </h2>
          <div className="flex items-center gap-2 flex-wrap">
            <select
              value={orgFilter}
              onChange={e => setOrgFilter(e.target.value)}
              className="p-1.5 border border-border rounded-lg bg-card text-foreground text-xs"
            >
              <option value="all">모든 회사</option>
              {orgOptions.map(([id, nm]) => <option key={id} value={id}>{nm}</option>)}
            </select>
            <button
              type="button"
              onClick={() => setProblemOnly(v => !v)}
              className={`px-2.5 py-1.5 rounded-lg text-xs font-semibold border inline-flex items-center gap-1 cursor-pointer whitespace-nowrap ${
                problemOnly ? 'bg-red-50 dark:bg-red-950/30 border-red-300 dark:border-red-900/60 text-red-700 dark:text-red-300' : 'bg-card border-border text-foreground hover:bg-muted'
              }`}
            >
              <Filter size={12} /> 문제 있는 폰만
            </button>
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="bg-muted/40 text-muted-foreground text-left border-b border-border text-2xs">
              <tr>
                <th className="px-3 py-2 whitespace-nowrap">회사</th>
                <th className="px-2 py-2 whitespace-nowrap">이름</th>
                <th className="px-2 py-2 whitespace-nowrap">직급</th>
                <th className="px-2 py-2 whitespace-nowrap">앱 버전</th>
                <th className="px-2 py-2 whitespace-nowrap">안드로이드</th>
                <th className="px-2 py-2 whitespace-nowrap">기종</th>
                <th className="px-2 py-2">빠진 권한</th>
                <th className="px-2 py-2 whitespace-nowrap">마지막 보고</th>
                <th className="px-3 py-2 whitespace-nowrap">마지막 녹음 업로드</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {rows.map(d => {
                const missing = missingPermissions(d.permissions);
                const low = minCode > 0 && d.app_version_code != null && d.app_version_code < minCode;
                const stale = !!d.updated_at && Date.now() - new Date(d.updated_at).getTime() > DAY;
                return (
                  <tr key={`${d.org_id}-${d.user_id}`} className="hover:bg-muted/30">
                    <td className="px-3 py-2 whitespace-nowrap">{d.org_name || '-'}</td>
                    <td className="px-2 py-2 whitespace-nowrap font-semibold text-foreground">{d.display_name}</td>
                    <td className="px-2 py-2 whitespace-nowrap">{ROLE_LABELS[d.role] || d.role}</td>
                    <td className={`px-2 py-2 whitespace-nowrap font-mono ${low ? 'text-red-600 dark:text-red-400 font-semibold' : ''}`}>
                      {d.app_version_code == null ? <span className="text-muted-foreground font-sans">기록 없음</span> : `${d.app_version_name || '?'} (${d.app_version_code})`}
                    </td>
                    <td className="px-2 py-2 whitespace-nowrap">
                      {d.android_sdk ? `${ANDROID_BY_SDK[d.android_sdk] || '?'} (${d.android_sdk})` : '-'}
                    </td>
                    <td className="px-2 py-2 whitespace-nowrap font-mono">{d.model || '-'}</td>
                    <td className="px-2 py-2">
                      {missing.length === 0 && d.recording_folder_ok !== false ? (
                        <span className="text-muted-foreground">{d.app_version_code == null ? '-' : '없음'}</span>
                      ) : (
                        <span className="text-red-600 dark:text-red-400 font-semibold break-keep">
                          {[...missing, ...(d.recording_folder_ok === false ? ['녹음 폴더 못 찾음'] : [])].join(', ')}
                        </span>
                      )}
                    </td>
                    <td className={`px-2 py-2 whitespace-nowrap ${stale ? 'text-amber-600 dark:text-amber-400 font-semibold' : ''}`}>
                      {fmtAgo(d.updated_at)}
                    </td>
                    <td className="px-3 py-2 whitespace-nowrap">{fmtAgo(d.last_recording_upload_at)}</td>
                  </tr>
                );
              })}
              {!loading && rows.length === 0 && (
                <tr>
                  <td colSpan={9} className="p-6 text-center text-muted-foreground">
                    {problemOnly ? '문제 있는 폰이 없습니다 ✅' : '표시할 폰이 없습니다.'}
                  </td>
                </tr>
              )}
              {loading && rows.length === 0 && (
                <tr><td colSpan={9} className="p-6 text-center text-muted-foreground">불러오는 중…</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

export default DevicesTab;
