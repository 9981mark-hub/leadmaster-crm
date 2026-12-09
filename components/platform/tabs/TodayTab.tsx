// 2026-12-09 [KIRO]: 플랫폼 운영자 화면 '오늘' 탭 — 지금 처리할 일 모음
import React, { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, ArrowRight, CheckCircle2, ListTodo, RefreshCw } from 'lucide-react';
import { PlatformOrg, OrgFeaturePermissions } from '../../../services/platform';
import { OrgApplication } from '../../../services/orgApplicationService';
import { SeatExpansionRequest } from '../../../services/seatExpansionService';
import { SupportInquiry } from '../../../services/supportInquiryService';
import { HQ_ORG_ID } from '../../../services/org';
import { fetchPlatformBilling, InvoiceRecord, thisMonthKey, monthLabel, won } from '../../../services/billingLedger';
import { fetchAppPolicy, fetchPlatformDeviceStatus, AppPolicy, DeviceStatusRow } from '../../../services/opsMonitor';

export type PlatformTabKey = 'today' | 'tenants' | 'ops' | 'devices' | 'billing' | 'reports' | 'support';

export interface OpsBadge { critical: number; warn: number; errors: number }

interface Props {
  orgs: PlatformOrg[];
  permissionsMap: Record<string, OrgFeaturePermissions>;
  applications: OrgApplication[];
  seatRequests: SeatExpansionRequest[];
  inquiries: SupportInquiry[];
  onGoTab: (tab: PlatformTabKey) => void;
  /** 페이지가 이미 받아 둔 운영 상태 숫자 (없으면 장애 줄을 '확인 못 함'으로 표시) */
  opsBadge?: OpsBadge | null;
  opsBadgeError?: string | null;
  /** 처리할 일 합계를 탭 숫자로 쓰기 위해 위로 알림 */
  onCount?: (n: number) => void;
}

interface Row {
  key: string;
  icon: string;
  title: string;
  count: number;
  detail: React.ReactNode;
  tab: PlatformTabKey;
  tone: 'red' | 'amber' | 'blue';
}

const isHq = (o: PlatformOrg) => o.id === HQ_ORG_ID || o.slug === 'hq';

const errText = (e: any) => e?.message || String(e);

export function TodayTab({
  orgs, permissionsMap, applications, seatRequests, inquiries, onGoTab, opsBadge, opsBadgeError, onCount,
}: Props) {
  const [loading, setLoading] = useState(true);
  const [invoices, setInvoices] = useState<InvoiceRecord[] | null>(null);
  const [policy, setPolicy] = useState<AppPolicy | null>(null);
  const [devices, setDevices] = useState<DeviceStatusRow[] | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    let alive = true;
    (async () => {
      setLoading(true);
      const warns: string[] = [];
      const [billingRes, policyRes] = await Promise.allSettled([fetchPlatformBilling(), fetchAppPolicy()]);
      if (!alive) return;
      if (billingRes.status === 'fulfilled') setInvoices(billingRes.value?.invoices || []);
      else { setInvoices(null); warns.push(`청구 기록을 못 불러왔습니다 (${errText(billingRes.reason)})`); }

      let pol: AppPolicy | null = null;
      if (policyRes.status === 'fulfilled') pol = policyRes.value;
      else warns.push(`앱 최소 버전을 못 불러왔습니다 (${errText(policyRes.reason)})`);
      setPolicy(pol);

      if (pol && Number(pol.min_version_code) > 0) {
        try {
          const rows = await fetchPlatformDeviceStatus();
          if (alive) setDevices(rows);
        } catch (e) {
          if (alive) { setDevices(null); warns.push(`폰 상태를 못 불러왔습니다 (${errText(e)})`); }
        }
      } else {
        setDevices(null);
      }
      if (alive) { setWarnings(warns); setLoading(false); }
    })();
    return () => { alive = false; };
  }, [tick]);

  const rows = useMemo<Row[]>(() => {
    const list: Row[] = [];
    const orgName = (id: string, fallback?: string | null) => fallback || orgs.find(o => o.id === id)?.name || '알 수 없는 회사';

    // 1. 열린 장애
    if (opsBadge) {
      if (opsBadge.critical > 0) {
        list.push({
          key: 'ops-critical', icon: '🔴', title: '심각한 장애', count: opsBadge.critical, tab: 'ops', tone: 'red',
          detail: '지금 고객이 기능을 못 쓰고 있을 수 있습니다. 바로 확인하세요.',
        });
      }
      if (opsBadge.warn > 0) {
        list.push({
          key: 'ops-warn', icon: '🟠', title: '주의 알림', count: opsBadge.warn, tab: 'ops', tone: 'amber',
          detail: '아직 큰 문제는 아니지만 살펴봐야 할 항목입니다.',
        });
      }
    }

    // 2. 가입 신청·좌석 증설
    const pendingApps = applications.filter(a => a.status === 'pending');
    if (pendingApps.length > 0) {
      list.push({
        key: 'apps', icon: '🏢', title: '가입 신청 대기', count: pendingApps.length, tab: 'tenants', tone: 'amber',
        detail: pendingApps.slice(0, 3).map(a => a.companyName).join(', ') + (pendingApps.length > 3 ? ` 외 ${pendingApps.length - 3}곳` : ''),
      });
    }
    const pendingSeats = seatRequests.filter(r => r.status === 'pending');
    if (pendingSeats.length > 0) {
      list.push({
        key: 'seats', icon: '🪑', title: '좌석 증설 대기', count: pendingSeats.length, tab: 'tenants', tone: 'amber',
        detail: pendingSeats.slice(0, 3).map(r => `${r.orgName} ${r.currentSeats}→${r.requestedSeats}석`).join(', '),
      });
    }

    // 3. 미답변 문의
    const openInq = inquiries.filter(i => i.status === 'open' || i.status === 'in_progress');
    if (openInq.length > 0) {
      list.push({
        key: 'inquiries', icon: '💬', title: '미답변 1:1 문의', count: openInq.length, tab: 'support', tone: 'blue',
        detail: '고객사가 답을 기다리고 있습니다.',
      });
    }

    // 4. 이용료 미납
    if (invoices) {
      const overdue = invoices
        .filter(i => (i.status === 'issued' || i.status === 'partial') && Number(i.overdue_days) > 0)
        .sort((a, b) => b.overdue_days - a.overdue_days);
      if (overdue.length > 0) {
        list.push({
          key: 'unpaid', icon: '💸', title: '이용료 미납', count: overdue.length, tab: 'billing',
          tone: overdue.some(i => i.overdue_days >= 7) ? 'red' : 'amber',
          detail: (
            <span className="flex flex-wrap gap-x-3 gap-y-1">
              {overdue.slice(0, 6).map(i => (
                <span key={i.id} className={i.overdue_days >= 7 ? 'text-red-600 dark:text-red-400 font-semibold' : ''}>
                  {orgName(i.org_id, i.org_name)} {monthLabel(i.billing_month)} {won(i.total - (i.paid_amount || 0))} D+{i.overdue_days}
                  {i.overdue_days >= 7 && ' (사용 중지 대상)'}
                </span>
              ))}
              {overdue.length > 6 && <span>외 {overdue.length - 6}건</span>}
            </span>
          ),
        });
      }

      // 5. 이번 달 청구서 안 만든 회사 (정기 구독만)
      const month = thisMonthKey();
      const missing = orgs.filter(o =>
        o.status === 'active' && !isHq(o) && !permissionsMap[o.id]?.trialExpiresAt &&
        !invoices.some(i => i.org_id === o.id && i.billing_month === month && i.status !== 'void'),
      );
      if (missing.length > 0) {
        list.push({
          key: 'no-invoice', icon: '🧾', title: `${monthLabel(month)} 청구서 안 만든 회사`, count: missing.length, tab: 'billing', tone: 'amber',
          detail: missing.slice(0, 5).map(o => o.name).join(', ') + (missing.length > 5 ? ` 외 ${missing.length - 5}곳` : ''),
        });
      }
    }

    // 6. 체험 3일 안에 끝나는 회사
    const now = Date.now();
    const ending = orgs
      .filter(o => !isHq(o))
      .map(o => ({ o, at: permissionsMap[o.id]?.trialExpiresAt ? new Date(permissionsMap[o.id].trialExpiresAt!).getTime() : NaN }))
      .filter(x => !Number.isNaN(x.at) && x.at > now && x.at - now <= 3 * 86400000)
      .sort((a, b) => a.at - b.at);
    if (ending.length > 0) {
      list.push({
        key: 'trial', icon: '⏳', title: '체험 3일 안에 끝나는 회사', count: ending.length, tab: 'tenants', tone: 'amber',
        detail: ending.map(({ o, at }) => {
          const h = Math.round((at - now) / 3600000);
          return `${o.name} (${h < 24 ? `${h}시간` : `${Math.ceil(h / 24)}일`} 남음)`;
        }).join(', '),
      });
    }

    // 7. 최소 버전보다 낮은 폰
    const minCode = Number(policy?.min_version_code || 0);
    if (minCode > 0 && devices) {
      const low = devices.filter(d => d.app_version_code != null && d.app_version_code < minCode);
      if (low.length > 0) {
        list.push({
          key: 'low-version', icon: '📱', title: '최소 버전보다 낮은 폰', count: low.length, tab: 'devices', tone: 'amber',
          detail: `업데이트 전까지 앱을 못 씁니다. ${low.slice(0, 4).map(d => `${d.org_name || ''} ${d.display_name}`.trim()).join(', ')}${low.length > 4 ? ` 외 ${low.length - 4}명` : ''}`,
        });
      }
    }
    return list;
  }, [orgs, permissionsMap, applications, seatRequests, inquiries, opsBadge, invoices, policy, devices]);

  const total = rows.reduce((s, r) => s + r.count, 0);
  useEffect(() => { onCount?.(total); }, [total, onCount]);

  const toneCls: Record<Row['tone'], string> = {
    red: 'border-red-300/70 dark:border-red-900/60 bg-red-50/70 dark:bg-red-950/25',
    amber: 'border-amber-300/60 dark:border-amber-900/50 bg-amber-50/60 dark:bg-amber-950/20',
    blue: 'border-blue-200 dark:border-blue-900/50 bg-blue-50/60 dark:bg-blue-950/20',
  };
  const countCls: Record<Row['tone'], string> = {
    red: 'bg-red-600 text-white',
    amber: 'bg-amber-500 text-white',
    blue: 'bg-blue-600 text-white',
  };

  const allWarnings = [...(opsBadgeError ? [`장애 숫자를 못 불러왔습니다 (${opsBadgeError})`] : []), ...warnings];

  return (
    <section className="bg-card rounded-xl border border-border p-4 space-y-3 shadow-xs">
      <div className="flex items-center justify-between gap-2">
        <h2 className="font-bold text-foreground flex items-center gap-2 text-sm sm:text-base">
          <ListTodo size={18} className="text-primary shrink-0" />
          <span>처리할 일</span>
          {total > 0 && (
            <span className="px-2 py-0.5 rounded-full text-xs font-bold bg-destructive text-white font-mono">{total}</span>
          )}
        </h2>
        <button
          type="button"
          onClick={() => setTick(t => t + 1)}
          disabled={loading}
          className="text-xs text-muted-foreground hover:text-foreground flex items-center gap-1 cursor-pointer whitespace-nowrap"
        >
          <RefreshCw size={12} className={loading ? 'animate-spin' : ''} /> 다시 확인
        </button>
      </div>

      {allWarnings.length > 0 && (
        <div className="space-y-1">
          {allWarnings.map((w, i) => (
            <div key={i} className="text-2xs text-amber-700 dark:text-amber-400 flex items-center gap-1.5">
              <AlertTriangle size={12} className="shrink-0" /> <span className="break-keep">{w}</span>
            </div>
          ))}
        </div>
      )}

      {rows.length === 0 ? (
        <div className="p-6 text-center text-sm text-muted-foreground border border-dashed border-border rounded-xl flex items-center justify-center gap-2">
          {loading ? (
            <><RefreshCw size={14} className="animate-spin" /> 확인하는 중…</>
          ) : (
            <><CheckCircle2 size={16} className="text-emerald-500" /> 지금 처리할 일이 없습니다 ✅</>
          )}
        </div>
      ) : (
        <div className="space-y-2">
          {rows.map(r => (
            <div key={r.key} className={`p-3 rounded-xl border flex flex-col sm:flex-row sm:items-center gap-3 ${toneCls[r.tone]}`}>
              <div className="flex items-start gap-2.5 flex-1 min-w-0">
                <span className="text-lg leading-none mt-0.5 shrink-0">{r.icon}</span>
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-sm font-bold text-foreground">{r.title}</span>
                    <span className={`px-2 py-0.5 rounded-full text-2xs font-bold font-mono ${countCls[r.tone]}`}>{r.count}</span>
                  </div>
                  <div className="text-xs text-muted-foreground mt-0.5 break-keep leading-relaxed">{r.detail}</div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => onGoTab(r.tab)}
                className="self-end sm:self-auto px-3 py-1.5 rounded-lg text-xs font-semibold bg-card border border-border hover:bg-muted text-foreground inline-flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
              >
                보러 가기 <ArrowRight size={12} />
              </button>
            </div>
          ))}
          {loading && (
            <div className="text-2xs text-muted-foreground flex items-center gap-1.5">
              <RefreshCw size={11} className="animate-spin" /> 청구·폰 상태를 확인하는 중…
            </div>
          )}
        </div>
      )}
    </section>
  );
}

export default TodayTab;
