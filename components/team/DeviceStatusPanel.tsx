// 2026-12-09 [KIRO]: 팀 관리 → 상담원 폰 상태 (앱 버전·빠진 권한·마지막 보고) — DB 072 list_org_device_status
// 폰 앱 1.9.2 이상이 하루 몇 번 보고한다. 기록이 없으면 PC만 쓰는 사람이거나 앱 1.9.1 이하.
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Smartphone, RefreshCw, AlertTriangle } from 'lucide-react';
import {
  DeviceStatusRow, fetchAppPolicy, fetchOrgDeviceStatus, fmtAgo, missingPermissions,
} from '../../services/opsMonitor';
import { ROLE_LABEL, OrgRole } from '../../services/org';

interface RowView {
  row: DeviceStatusRow;
  missing: string[];
  oldVersion: boolean;
  hasApp: boolean;
  problem: boolean;
}

export default function DeviceStatusPanel() {
  const [rows, setRows] = useState<DeviceStatusRow[]>([]);
  const [minCode, setMinCode] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const reload = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [list, policy] = await Promise.all([
        fetchOrgDeviceStatus(),
        fetchAppPolicy().catch(() => null),
      ]);
      setRows(list);
      setMinCode(Number(policy?.min_version_code) || 0);
    } catch (e: any) {
      const msg = String(e?.message || '');
      setError(/does not exist|Could not find the function|PGRST202/i.test(msg)
        ? '서버 업데이트 후 볼 수 있습니다.'
        : `폰 상태를 불러오지 못했습니다: ${msg || '알 수 없는 오류'}`);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void reload(); }, [reload]);

  const views: RowView[] = useMemo(() => {
    const latest = rows.reduce((mx, r) => Math.max(mx, r.app_version_code || 0), 0);
    return rows.map((row) => {
      const hasApp = !!row.updated_at;
      const code = row.app_version_code || 0;
      const oldVersion = hasApp && code > 0 && ((minCode > 0 && code < minCode) || (latest > 0 && code < latest));
      const missing = hasApp ? missingPermissions(row.permissions) : [];
      if (hasApp && row.recording_folder_ok === false) missing.push('녹음 폴더 못 찾음');
      return { row, missing, oldVersion, hasApp, problem: oldVersion || missing.length > 0 };
    });
  }, [rows, minCode]);

  const problemCount = views.filter((v) => v.problem).length;
  const roleText = (role: string) => ROLE_LABEL[role as OrgRole] || role;

  return (
    <section className="bg-card text-card-foreground rounded-xl border border-border shadow-xs">
      <div className="px-5 py-4 border-b border-border flex flex-wrap items-center gap-2">
        <Smartphone size={18} className="text-primary" />
        <h2 className="font-bold text-foreground">📱 상담원 폰 상태</h2>
        {!loading && !error && (
          problemCount > 0 ? (
            <span className="text-xs font-bold text-destructive flex items-center gap-1">
              <AlertTriangle size={13} /> 문제 있는 폰 {problemCount}대
            </span>
          ) : (
            <span className="text-xs text-emerald-600 font-semibold">문제 있는 폰 0대</span>
          )
        )}
        <button
          type="button"
          onClick={() => void reload()}
          className="ml-auto text-xs text-muted-foreground hover:text-foreground flex items-center gap-1 cursor-pointer transition-colors"
        >
          <RefreshCw size={12} className={loading ? 'animate-spin' : ''} /> 새로고침
        </button>
      </div>
      <div className="p-5 space-y-3">
        <p className="text-2xs text-muted-foreground leading-relaxed break-keep">
          권한이 빠지면 녹음 업로드·전화 팝업이 안 될 수 있습니다. 빨간 칸이 있는 상담원은 폰에서 리드마스터 앱을 열어 권한 안내대로 허용하게 해 주세요.
          {minCode > 0 && <> 앱은 버전 번호 <b className="text-foreground">{minCode}</b> 이상이어야 합니다.</>}
        </p>
        {error ? (
          <p className="text-xs text-muted-foreground">{error}</p>
        ) : loading && rows.length === 0 ? (
          <p className="text-xs text-muted-foreground">불러오는 중...</p>
        ) : rows.length === 0 ? (
          <p className="text-xs text-muted-foreground">표시할 직원이 없습니다.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="text-left text-muted-foreground border-b border-border">
                  <th className="py-2 pr-3 font-semibold whitespace-nowrap">이름</th>
                  <th className="py-2 pr-3 font-semibold whitespace-nowrap">직급</th>
                  <th className="py-2 pr-3 font-semibold whitespace-nowrap">앱 버전</th>
                  <th className="py-2 pr-3 font-semibold">빠진 권한</th>
                  <th className="py-2 pr-3 font-semibold whitespace-nowrap">마지막 보고</th>
                  <th className="py-2 font-semibold whitespace-nowrap">마지막 녹음 업로드</th>
                </tr>
              </thead>
              <tbody>
                {views.map(({ row, missing, oldVersion, hasApp, problem }) => (
                  <tr key={row.user_id} className={`border-b border-border/60 last:border-0 ${problem ? 'bg-destructive/5' : ''}`}>
                    <td className="py-2 pr-3 font-semibold text-foreground whitespace-nowrap">
                      {row.display_name}
                      {row.model && <span className="block text-2xs font-normal text-muted-foreground">{row.model}</span>}
                    </td>
                    <td className="py-2 pr-3 text-muted-foreground whitespace-nowrap">{roleText(row.role)}</td>
                    <td className={`py-2 pr-3 font-mono whitespace-nowrap ${oldVersion ? 'text-destructive font-bold' : 'text-foreground'}`}>
                      {hasApp ? (
                        <>
                          {row.app_version_name || '-'}
                          {row.app_version_code ? ` (${row.app_version_code})` : ''}
                          {oldVersion && <span className="block text-2xs font-sans">업데이트 필요</span>}
                        </>
                      ) : (
                        <span className="text-muted-foreground font-sans">-</span>
                      )}
                    </td>
                    <td className="py-2 pr-3">
                      {!hasApp ? (
                        <span className="text-muted-foreground">-</span>
                      ) : missing.length === 0 ? (
                        <span className="text-emerald-600 font-semibold">모두 허용</span>
                      ) : (
                        <div className="flex flex-wrap gap-1">
                          {missing.map((m) => (
                            <span key={m} className="px-1.5 py-0.5 rounded-md bg-destructive/10 text-destructive border border-destructive/20 text-2xs font-bold whitespace-nowrap">
                              {m}
                            </span>
                          ))}
                        </div>
                      )}
                    </td>
                    <td className="py-2 pr-3 whitespace-nowrap">
                      {hasApp ? (
                        <span className="text-foreground" title={new Date(row.updated_at as string).toLocaleString('ko-KR')}>{fmtAgo(row.updated_at)}</span>
                      ) : (
                        <span className="text-muted-foreground" title="PC만 쓰는 사람이거나 앱 1.9.1 이하">앱 기록 없음</span>
                      )}
                    </td>
                    <td className="py-2 whitespace-nowrap text-muted-foreground">
                      {row.last_recording_upload_at ? fmtAgo(row.last_recording_upload_at) : '-'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="text-2xs text-muted-foreground">"앱 기록 없음" = PC만 쓰는 직원이거나 폰 앱이 1.9.1 이하입니다.</p>
      </div>
    </section>
  );
}
