import React, { useState, useEffect, useMemo } from 'react';
import {
  Award, BarChart3, Calendar, Clock, Download, Eye,
  PhoneCall, RefreshCw, TrendingUp, Users, X, CheckCircle2, PhoneMissed
} from 'lucide-react';
import { TeamMember } from '../../services/team';
import { getStandardRoleInfo } from '../../services/org';
import {
  AutoDialAgentAnalyticsRow,
  AutoDialCampaign,
  AutoDialHourlyStatRow,
  AutoDialQueueItem,
  fetchAutoDialAnalytics,
  fetchCampaignQueueItems,
} from '../../services/autoDialV4Service';
import { MemberAvatar } from '../common/MemberAvatar';
import { exportToExcel } from '../../utils/xlsxExport';
import { useToast } from '../../contexts/ToastContext';

interface AutoDialAnalyticsPanelProps {
  teamMembers: TeamMember[];
}

type DatePreset = 'today' | 'week' | 'month' | 'custom';

const getKstDateString = (d: Date) => {
  const kst = new Date(d.getTime() + 9 * 3600 * 1000);
  return kst.toISOString().slice(0, 10);
};

const fmtSec = (sec: number) => {
  if (!sec || sec <= 0) return '0초';
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  if (h > 0) return `${h}시간 ${m}분`;
  if (m > 0) return `${m}분 ${s}초`;
  return `${s}초`;
};

const RESULT_LABELS: Record<string, string> = {
  connected: '연결 성공',
  no_answer: '부재',
  busy: '통화중',
  callback: '재통화 예약',
  rejected: '진행불가',
  invalid: '결번/오류',
};

export const AutoDialAnalyticsPanel: React.FC<AutoDialAnalyticsPanelProps> = ({ teamMembers }) => {
  const { showToast } = useToast();
  const [preset, setPreset] = useState<DatePreset>('month');
  const todayStr = useMemo(() => getKstDateString(new Date()), []);
  const [fromDate, setFromDate] = useState<string>(() => `${todayStr.slice(0, 7)}-01`);
  const [toDate, setToDate] = useState<string>(todayStr);

  const [loading, setLoading] = useState(true);
  const [agentStats, setAgentStats] = useState<AutoDialAgentAnalyticsRow[]>([]);
  const [hourlyStats, setHourlyStats] = useState<AutoDialHourlyStatRow[]>([]);
  const [campaigns, setCampaigns] = useState<AutoDialCampaign[]>([]);

  // 캠페인 건별 드릴다운 모달
  const [detailCampaign, setDetailCampaign] = useState<AutoDialCampaign | null>(null);
  const [detailItems, setDetailItems] = useState<AutoDialQueueItem[]>([]);
  const [detailLoading, setDetailLoading] = useState(false);

  const applyPreset = (p: DatePreset) => {
    setPreset(p);
    const now = new Date();
    const end = getKstDateString(now);
    if (p === 'today') {
      setFromDate(end);
      setToDate(end);
    } else if (p === 'week') {
      const start = new Date(now.getTime() - 6 * 86400000);
      setFromDate(getKstDateString(start));
      setToDate(end);
    } else if (p === 'month') {
      setFromDate(`${end.slice(0, 7)}-01`);
      setToDate(end);
    }
  };

  const loadAnalytics = async () => {
    setLoading(true);
    try {
      const fromIso = new Date(`${fromDate}T00:00:00+09:00`).toISOString();
      const toIso = new Date(`${toDate}T23:59:59+09:00`).toISOString();
      const res = await fetchAutoDialAnalytics(fromIso, toIso);
      setAgentStats(res.agentStats);
      setHourlyStats(res.hourlyStats);
      setCampaigns(res.campaigns);
    } catch (err: any) {
      showToast(err?.message || '성과 분석 데이터를 불러오지 못했습니다.', 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadAnalytics();
  }, [fromDate, toDate]);

  const memberByEmail = useMemo(() => {
    const map = new Map<string, TeamMember>();
    teamMembers.forEach(m => {
      if (m.email) map.set(m.email.trim().toLowerCase(), m);
    });
    return map;
  }, [teamMembers]);

  const summary = useMemo(() => {
    return agentStats.reduce(
      (acc, r) => ({
        assigned: acc.assigned + r.total_assigned,
        completed: acc.completed + r.completed_count,
        connected: acc.connected + r.connected_count,
        converted: acc.converted + r.converted_count,
        duration: acc.duration + r.total_duration_seconds,
      }),
      { assigned: 0, completed: 0, connected: 0, converted: 0, duration: 0 }
    );
  }, [agentStats]);

  const overallCompletionRate = summary.assigned > 0 ? Math.round((summary.completed / summary.assigned) * 100) : 0;
  const overallConnectRate = summary.completed > 0 ? Math.round((summary.connected / summary.completed) * 100) : 0;

  const openCampaignDetail = async (camp: AutoDialCampaign) => {
    setDetailCampaign(camp);
    setDetailLoading(true);
    try {
      const items = await fetchCampaignQueueItems(camp.id);
      setDetailItems(items);
    } catch {
      setDetailItems([]);
    } finally {
      setDetailLoading(false);
    }
  };

  const handleExportAgentExcel = () => {
    if (agentStats.length === 0) {
      showToast('내보낼 자동 전화 평가 데이터가 없습니다.', 'warning');
      return;
    }
    const rows = agentStats.map(r => {
      const m = memberByEmail.get(r.agent_id.toLowerCase());
      const completionRate = r.total_assigned > 0 ? Math.round((r.completed_count / r.total_assigned) * 100) : 0;
      const connectRate = r.completed_count > 0 ? Math.round((r.connected_count / r.completed_count) * 100) : 0;
      const convertRate = r.connected_count > 0 ? Math.round((r.converted_count / r.connected_count) * 100) : 0;
      return {
        상담원명: m?.displayName || r.agent_id.split('@')[0],
        이메일: r.agent_id,
        배정건수: r.total_assigned,
        완료건수: r.completed_count,
        '목표완료율(%)': completionRate,
        연결성공: r.connected_count,
        '통화연결률(%)': connectRate,
        수임전환: r.converted_count,
        '전환율(%)': convertRate,
        부재: r.no_answer_count,
        통화중: r.busy_count,
        재통화예약: r.callback_count,
        진행불가: r.rejected_count,
        결번오류: r.invalid_count,
        이월마감: r.skipped_count,
        총통화시간: fmtSec(r.total_duration_seconds),
        평균연결시간: fmtSec(r.avg_connected_seconds),
      };
    });
    exportToExcel(`자동 전화_직원성과평가_${fromDate}_${toDate}`, rows, '직원평가');
    showToast('직원 자동 전화 평가 엑셀이 다운로드되었습니다.', 'success');
  };

  const hourlyMap = useMemo(() => {
    const m = new Map<number, AutoDialHourlyStatRow>();
    hourlyStats.forEach(h => m.set(h.hour_kst, h));
    return m;
  }, [hourlyStats]);

  const hoursRange = [9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20];

  return (
    <div className="space-y-6">
      {/* 기간 필터 & 액션 바 */}
      <div className="bg-card border border-border rounded-xl p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-semibold text-foreground flex items-center gap-1.5 mr-1">
            <Calendar size={14} className="text-primary" />
            조회 기간
          </span>
          {([
            { id: 'today', label: '오늘' },
            { id: 'week', label: '최근 7일' },
            { id: 'month', label: '이번 달' },
          ] as const).map(p => (
            <button
              key={p.id}
              type="button"
              onClick={() => applyPreset(p.id)}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition-all cursor-pointer ${
                preset === p.id
                  ? 'bg-primary text-primary-foreground border-primary'
                  : 'bg-background text-muted-foreground border-border hover:text-foreground'
              }`}
            >
              {p.label}
            </button>
          ))}
          <div className="flex items-center gap-1.5 ml-1">
            <input
              type="date"
              value={fromDate}
              onChange={e => { setPreset('custom'); setFromDate(e.target.value); }}
              className="px-2.5 py-1 rounded-lg border border-border bg-background text-xs font-mono text-foreground"
            />
            <span className="text-xs text-muted-foreground">~</span>
            <input
              type="date"
              value={toDate}
              onChange={e => { setPreset('custom'); setToDate(e.target.value); }}
              className="px-2.5 py-1 rounded-lg border border-border bg-background text-xs font-mono text-foreground"
            />
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleExportAgentExcel}
            className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
          >
            <Download size={13} />
            평가 리포트 엑셀
          </button>
          <button
            type="button"
            onClick={loadAnalytics}
            disabled={loading}
            className="p-2 rounded-lg border border-border bg-background hover:bg-muted text-foreground cursor-pointer"
            title="새로고침"
          >
            <RefreshCw size={13} className={loading ? 'animate-spin' : ''} />
          </button>
        </div>
      </div>

      {/* 핵심 요약 KPI 4종 */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="bg-card border border-border rounded-xl p-4">
          <div className="text-xs text-muted-foreground flex items-center gap-1.5">
            <PhoneCall size={13} className="text-primary" /> 누적 배정 / 완료
          </div>
          <div className="mt-1.5 text-xl font-bold font-mono text-foreground">
            {summary.completed.toLocaleString()} <span className="text-xs font-normal text-muted-foreground">/ {summary.assigned.toLocaleString()}건</span>
          </div>
          <div className="text-xs text-primary font-semibold mt-0.5">목표 완료율 {overallCompletionRate}%</div>
        </div>

        <div className="bg-card border border-border rounded-xl p-4">
          <div className="text-xs text-muted-foreground flex items-center gap-1.5">
            <CheckCircle2 size={13} className="text-emerald-500" /> 통화 연결 성공
          </div>
          <div className="mt-1.5 text-xl font-bold font-mono text-emerald-600 dark:text-emerald-400">
            {summary.connected.toLocaleString()}건
          </div>
          <div className="text-xs text-muted-foreground mt-0.5">평균 연결률 {overallConnectRate}%</div>
        </div>

        <div className="bg-card border border-border rounded-xl p-4">
          <div className="text-xs text-muted-foreground flex items-center gap-1.5">
            <Award size={13} className="text-indigo-500" /> 수임(계약) 전환
          </div>
          <div className="mt-1.5 text-xl font-bold font-mono text-indigo-600 dark:text-indigo-400">
            {summary.converted.toLocaleString()}건
          </div>
          <div className="text-xs text-muted-foreground mt-0.5">
            연결 대비 {summary.connected > 0 ? Math.round((summary.converted / summary.connected) * 100) : 0}% 전환
          </div>
        </div>

        <div className="bg-card border border-border rounded-xl p-4">
          <div className="text-xs text-muted-foreground flex items-center gap-1.5">
            <Clock size={13} className="text-amber-500" /> 누적 통화 시간
          </div>
          <div className="mt-1.5 text-xl font-bold font-mono text-foreground">
            {fmtSec(summary.duration)}
          </div>
          <div className="text-xs text-muted-foreground mt-0.5">기간 내 캠페인 {campaigns.length}건</div>
        </div>
      </div>

      {/* 직원별 누적 자동 전화 성과 및 평가 테이블 */}
      <div className="bg-card border border-border rounded-xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-border flex items-center justify-between">
          <div className="flex items-center gap-2 text-sm font-bold text-foreground">
            <Users size={16} className="text-primary" />
            <span>직원별 자동 전화 누적 성과 & 평가 ({agentStats.length}명)</span>
          </div>
          <span className="text-xs text-muted-foreground">완료율 · 연결률 · 수임 전환 기준</span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-muted/50 text-muted-foreground border-b border-border">
              <tr>
                <th className="py-3 px-4">상담원</th>
                <th className="py-3 px-3 text-right">배정</th>
                <th className="py-3 px-3 text-right">완료 (소화율)</th>
                <th className="py-3 px-3 text-right">연결 성공 (연결률)</th>
                <th className="py-3 px-3 text-right">수임 전환</th>
                <th className="py-3 px-3 text-center">부재 / 통화중 / 재통화</th>
                <th className="py-3 px-3 text-center">불가 / 결번</th>
                <th className="py-3 px-4 text-right">평균 연결 / 총 통화</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {agentStats.map(r => {
                const member = memberByEmail.get(r.agent_id.toLowerCase());
                const displayName = member?.displayName || r.agent_id.split('@')[0];
                const roleInfo = member ? getStandardRoleInfo(member.role, member.adminPermissions?.tier) : null;
                const compRate = r.total_assigned > 0 ? Math.round((r.completed_count / r.total_assigned) * 100) : 0;
                const connRate = r.completed_count > 0 ? Math.round((r.connected_count / r.completed_count) * 100) : 0;

                return (
                  <tr key={r.agent_id} className="hover:bg-muted/30 transition-colors">
                    <td className="py-3 px-4">
                      <div className="flex items-center gap-2.5">
                        <MemberAvatar src={member?.avatarUrl} name={displayName} size="sm" />
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="font-bold text-foreground">{displayName}</span>
                            {roleInfo && (
                              <span className={`px-1.5 py-0.2 rounded text-[10px] font-semibold ${roleInfo.colorClass}`}>
                                {roleInfo.badgeText}
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] text-muted-foreground font-mono truncate">{r.agent_id}</div>
                        </div>
                      </div>
                    </td>
                    <td className="py-3 px-3 text-right font-mono">{r.total_assigned.toLocaleString()}건</td>
                    <td className="py-3 px-3 text-right font-mono">
                      <span className="font-bold text-foreground">{r.completed_count.toLocaleString()}건</span>
                      <span className="ml-1.5 px-1.5 py-0.5 rounded bg-primary/10 text-primary font-semibold text-[11px]">
                        {compRate}%
                      </span>
                    </td>
                    <td className="py-3 px-3 text-right font-mono">
                      <span className="font-bold text-emerald-600 dark:text-emerald-400">{r.connected_count.toLocaleString()}건</span>
                      <span className="ml-1 text-muted-foreground">({connRate}%)</span>
                    </td>
                    <td className="py-3 px-3 text-right font-mono font-bold text-indigo-600 dark:text-indigo-400">
                      {r.converted_count.toLocaleString()}건
                    </td>
                    <td className="py-3 px-3 text-center font-mono text-muted-foreground">
                      <span className="text-amber-600 dark:text-amber-400 font-semibold">{r.no_answer_count}</span>
                      {' / '}
                      <span className="text-orange-600 dark:text-orange-400">{r.busy_count}</span>
                      {' / '}
                      <span className="text-indigo-500">{r.callback_count}</span>
                    </td>
                    <td className="py-3 px-3 text-center font-mono text-muted-foreground">
                      {r.rejected_count} / <span className="text-rose-500">{r.invalid_count}</span>
                    </td>
                    <td className="py-3 px-4 text-right font-mono">
                      <div className="text-foreground font-semibold">{fmtSec(r.avg_connected_seconds)}</div>
                      <div className="text-[11px] text-muted-foreground">총 {fmtSec(r.total_duration_seconds)}</div>
                    </td>
                  </tr>
                );
              })}
              {!loading && agentStats.length === 0 && (
                <tr>
                  <td colSpan={8} className="py-10 text-center text-muted-foreground">
                    선택한 기간에 누적된 자동 전화 평가 데이터가 없습니다.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* 하단 2단: 시간대별 골든타임 + 캠페인 히스토리 아카이브 */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* 시간대별 골든타임 연결률 */}
        <div className="bg-card border border-border rounded-xl p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold text-foreground flex items-center gap-2">
              <TrendingUp size={15} className="text-primary" />
              시간대별 발신 · 연결률 분석 (골든타임)
            </h3>
            <span className="text-[11px] text-muted-foreground">09시 ~ 20시 (KST)</span>
          </div>
          <div className="space-y-2">
            {hoursRange.map(hr => {
              const row = hourlyMap.get(hr);
              const total = row?.total_calls || 0;
              const conn = row?.connected_calls || 0;
              const rate = total > 0 ? Math.round((conn / total) * 100) : 0;
              return (
                <div key={hr} className="flex items-center gap-3 text-xs">
                  <span className="w-11 font-mono text-muted-foreground shrink-0">{String(hr).padStart(2, '0')}시</span>
                  <div className="flex-1 bg-muted h-2.5 rounded-full overflow-hidden">
                    <div
                      className="bg-gradient-to-r from-emerald-500 to-primary h-2.5 rounded-full transition-all"
                      style={{ width: `${Math.min(100, rate)}%` }}
                    />
                  </div>
                  <span className="w-24 text-right font-mono text-muted-foreground shrink-0">
                    {conn}/{total}건 ({rate}%)
                  </span>
                </div>
              );
            })}
          </div>
        </div>

        {/* 캠페인 히스토리 아카이브 */}
        <div className="bg-card border border-border rounded-xl p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold text-foreground flex items-center gap-2">
              <BarChart3 size={15} className="text-primary" />
              캠페인 히스토리 아카이브 ({campaigns.length}건)
            </h3>
            <span className="text-[11px] text-muted-foreground">클릭 시 건별 통화 내역 확인</span>
          </div>
          <div className="space-y-2 max-h-80 overflow-y-auto pr-1">
            {campaigns.map(c => {
              const rate = c.totalLeads > 0 ? Math.round((c.completedLeads / c.totalLeads) * 100) : 0;
              return (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => openCampaignDetail(c)}
                  className="w-full text-left p-3 rounded-xl border border-border bg-background hover:bg-muted/40 transition-all flex items-center justify-between gap-3 cursor-pointer"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                        c.status === 'completed'
                          ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
                          : c.status === 'running'
                            ? 'bg-primary/10 text-primary'
                            : 'bg-muted text-muted-foreground'
                      }`}>
                        {c.status === 'completed' ? '완료' : c.status === 'running' ? '진행중' : c.status === 'paused' ? '일시정지' : '대기'}
                      </span>
                      <span className="text-xs font-bold text-foreground truncate">{c.name}</span>
                    </div>
                    <div className="text-[11px] text-muted-foreground font-mono mt-1">
                      {new Date(c.createdAt).toLocaleString('ko-KR')} · 완료 {c.completedLeads}/{c.totalLeads}건 ({rate}%) · 연결 {c.connectedLeads}건
                    </div>
                  </div>
                  <Eye size={15} className="text-muted-foreground shrink-0" />
                </button>
              );
            })}
            {!loading && campaigns.length === 0 && (
              <div className="py-10 text-center text-xs text-muted-foreground">
                해당 기간에 생성된 캠페인이 없습니다.
              </div>
            )}
          </div>
        </div>
      </div>

      {/* 캠페인 건별 상세 드릴다운 모달 */}
      {detailCampaign && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-background/80 backdrop-blur-xs">
          <div className="w-full max-w-4xl max-h-[85vh] bg-card border border-border rounded-2xl shadow-2xl flex flex-col overflow-hidden">
            <div className="p-4 border-b border-border flex items-center justify-between">
              <div>
                <h3 className="text-sm font-bold text-foreground">{detailCampaign.name} — 건별 발신 이력</h3>
                <p className="text-xs text-muted-foreground mt-0.5">
                  총 {detailItems.length}건 · 발신 상담원, 결과, 통화 시간, 메모 내역
                </p>
              </div>
              <button
                type="button"
                onClick={() => setDetailCampaign(null)}
                className="p-1.5 rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted cursor-pointer"
              >
                <X size={18} />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto">
              {detailLoading ? (
                <div className="py-12 text-center text-xs text-muted-foreground">이력을 불러오는 중...</div>
              ) : (
                <table className="w-full text-left text-xs">
                  <thead className="bg-muted/50 text-muted-foreground border-b border-border sticky top-0">
                    <tr>
                      <th className="py-2.5 px-4">고객명</th>
                      <th className="py-2.5 px-3">전화번호</th>
                      <th className="py-2.5 px-3">발신 상담원</th>
                      <th className="py-2.5 px-3">상태/결과</th>
                      <th className="py-2.5 px-3 text-right">통화시간</th>
                      <th className="py-2.5 px-4">메모</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {detailItems.map(item => {
                      const m = memberByEmail.get((item.assignedAgentId || '').toLowerCase());
                      const agentName = m?.displayName || item.assignedAgentId?.split('@')[0] || '-';
                      return (
                        <tr key={item.id} className="hover:bg-muted/30">
                          <td className="py-2.5 px-4 font-semibold text-foreground">{item.customerName}</td>
                          <td className="py-2.5 px-3 font-mono text-muted-foreground">{item.phone}</td>
                          <td className="py-2.5 px-3">
                            <div className="inline-flex items-center gap-1.5">
                              <MemberAvatar src={m?.avatarUrl} name={agentName} size="sm" />
                              <span>{agentName}</span>
                            </div>
                          </td>
                          <td className="py-2.5 px-3">
                            <span className="px-2 py-0.5 rounded bg-muted text-foreground font-semibold text-[11px]">
                              {item.result ? (RESULT_LABELS[item.result] || item.result) : item.status}
                            </span>
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono">{fmtSec(item.callDurationSeconds)}</td>
                          <td className="py-2.5 px-4 text-muted-foreground max-w-xs truncate">{item.resultMemo || '-'}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default AutoDialAnalyticsPanel;
