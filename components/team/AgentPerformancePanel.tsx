import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  Award, PhoneCall, Clock, Send, Calendar, DollarSign, Settings,
  RefreshCw, Trophy, Download, Plus, Trash2, CheckCircle2,
  HelpCircle, Layers, Info, Check, Sparkles, X
} from 'lucide-react';
import { useToast } from '../../contexts/ToastContext';
import {
  fetchAgentPerformanceKPI, saveIncentiveSettings, AgentPerformanceKPI,
  IncentiveSettings, DEFAULT_INCENTIVE_SETTINGS, IncentiveContractType,
  PayoutSchedule, formatPayoutSchedule, getCurrentPayoutPeriod,
  DEFAULT_CONTRACT_TYPES, DEFAULT_PAYOUT_SCHEDULE, DEFAULT_SLIDING_TIERS,
  DEFAULT_MANAGER_OVERRIDING, DEFAULT_MILESTONES,
  fetchAgentCustomIncentives, AgentCustomIncentiveRule
} from '../../services/performance';
import { exportToExcel } from '../../utils/xlsxExport';
import { useQuery } from '@tanstack/react-query';
import { fetchCases } from '../../services/api';
import { fetchTeamMembers, TeamMember } from '../../services/team';
import { AgentCustomIncentiveModal } from './AgentCustomIncentiveModal';
import { LeadSelect } from '../common/LeadSelect';
import { MemberAvatar } from '../common/MemberAvatar';

const fmtSec = (sec: number) => {
  if (sec <= 0) return '0초';
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  if (h > 0) return `${h}시간 ${m}분`;
  if (m > 0) return `${m}분 ${s}초`;
  return `${s}초`;
};

const WEEKDAYS = [
  { val: 1, label: '월요일' },
  { val: 2, label: '화요일' },
  { val: 3, label: '수요일' },
  { val: 4, label: '목요일' },
  { val: 5, label: '금요일' },
  { val: 6, label: '토요일' },
  { val: 7, label: '일요일' },
];

export default function AgentPerformancePanel() {
  const { showToast } = useToast();
  const [period, setPeriod] = useState<'payout' | 'today' | 'week' | 'month' | 'last30'>('payout');
  const [kpis, setKpis] = useState<AgentPerformanceKPI[]>([]);
  const [settings, setSettings] = useState<IncentiveSettings>(DEFAULT_INCENTIVE_SETTINGS);
  const [loading, setLoading] = useState(true);

  // 모달 상태
  const [showSettingsModal, setShowSettingsModal] = useState(false);
  const [activeModalTab, setActiveModalTab] = useState<'types' | 'overriding' | 'sliding' | 'schedule'>('types');
  const [draftSettings, setDraftSettings] = useState<IncentiveSettings>(DEFAULT_INCENTIVE_SETTINGS);

  // 팀 멤버 목록 (관리자 매핑용)
  const [teamMembers, setTeamMembers] = useState<TeamMember[]>([]);

  // 상담원 개인별 맞춤 인센티브 모달
  const [selectedAgentForCustom, setSelectedAgentForCustom] = useState<AgentPerformanceKPI | null>(null);
  const [customIncentivesMap, setCustomIncentivesMap] = useState<Record<string, AgentCustomIncentiveRule>>({});

  // 상세 보기 모달 (특정 상담원의 계약 종류별 인센티브 내역)
  const [selectedAgentBreakdown, setSelectedAgentBreakdown] = useState<AgentPerformanceKPI | null>(null);

  // 전체 케이스 데이터 (정밀 계약 종류별 집계용)
  const { data: allCases = [] } = useQuery({ queryKey: ['cases'], queryFn: fetchCases });

  // 현재 정산 회차 정보 계산
  const payoutInfo = useMemo(() => {
    return getCurrentPayoutPeriod(settings.payoutSchedule);
  }, [settings.payoutSchedule]);

  const getDateRange = useCallback((p: typeof period, curPayout: typeof payoutInfo) => {
    const now = new Date();

    if (p === 'payout') {
      return {
        startDate: curPayout.startDate,
        endDate: curPayout.endDate,
      };
    }
    if (p === 'today') {
      const start = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0);
      return { startDate: start.toISOString(), endDate: now.toISOString() };
    }
    if (p === 'week') {
      const day = now.getDay() || 7;
      const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - day + 1, 0, 0, 0);
      return { startDate: start.toISOString(), endDate: now.toISOString() };
    }
    if (p === 'month') {
      const start = new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0);
      return { startDate: start.toISOString(), endDate: now.toISOString() };
    }
    // last30
    const start = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
    return { startDate: start.toISOString(), endDate: now.toISOString() };
  }, []);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const { startDate, endDate } = getDateRange(period, payoutInfo);
      const [res, members] = await Promise.all([
        fetchAgentPerformanceKPI(startDate, endDate, allCases),
        fetchTeamMembers().catch(() => []),
      ]);
      setKpis(res.kpis);
      setSettings(res.settings);
      setTeamMembers(members);
      setCustomIncentivesMap(fetchAgentCustomIncentives());
    } catch (e: any) {
      showToast(`성과 데이터 조회 실패: ${e.message}`, 'error');
    } finally {
      setLoading(false);
    }
  }, [period, payoutInfo, allCases, getDateRange, showToast]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  // 설정 모달 열기
  const openSettingsModal = () => {
    setDraftSettings(JSON.parse(JSON.stringify(settings)));
    setActiveModalTab('types');
    setShowSettingsModal(true);
  };

  // 새 계약 종류 추가 (최대 10개)
  const handleAddContractType = () => {
    if (draftSettings.contractTypes.length >= 10) {
      showToast('인센티브 종류는 최대 10개까지 등록할 수 있습니다.', 'error');
      return;
    }
    const newId = `type_${Date.now()}`;
    const newType: IncentiveContractType = {
      id: newId,
      name: `신규 계약 종류 ${draftSettings.contractTypes.length + 1}`,
      calcType: 'fixed',
      amount: 50000,
      rate: 0,
      isDefault: false,
      description: '',
    };
    setDraftSettings({
      ...draftSettings,
      contractTypes: [...draftSettings.contractTypes, newType],
    });
  };

  // 계약 종류 삭제 (최소 1개 유지)
  const handleRemoveContractType = (id: string) => {
    if (draftSettings.contractTypes.length <= 1) {
      showToast('최소 1개 이상의 계약 종류가 유지되어야 합니다.', 'error');
      return;
    }
    const filtered = draftSettings.contractTypes.filter(t => t.id !== id);
    if (!filtered.some(t => t.isDefault)) {
      filtered[0].isDefault = true;
    }
    setDraftSettings({
      ...draftSettings,
      contractTypes: filtered,
    });
  };

  // 기본 계약 종류 지정
  const handleSetDefaultType = (id: string) => {
    const updated = draftSettings.contractTypes.map(t => ({
      ...t,
      isDefault: t.id === id,
    }));
    setDraftSettings({
      ...draftSettings,
      contractTypes: updated,
    });
  };

  // 특정 계약 종류 필드 업데이트
  const handleUpdateTypeField = (id: string, field: keyof IncentiveContractType, value: any) => {
    const updated = draftSettings.contractTypes.map(t => {
      if (t.id === id) {
        return { ...t, [field]: value };
      }
      return t;
    });
    setDraftSettings({
      ...draftSettings,
      contractTypes: updated,
    });
  };

  // 설정 저장
  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();

    // 유효성 검사
    for (const t of draftSettings.contractTypes) {
      if (!t.name.trim()) {
        showToast('모든 인센티브 종류의 이름을 입력해 주세요.', 'error');
        return;
      }
    }

    try {
      await saveIncentiveSettings(draftSettings);
      setSettings(draftSettings);
      setShowSettingsModal(false);
      showToast('인센티브 종류 및 정산 지급일 규칙이 저장되었습니다.', 'success');
      loadData();
    } catch (err: any) {
      showToast(`저장 실패: ${err.message}`, 'error');
    }
  };

  const handleExportExcel = () => {
    if (kpis.length === 0) return;
    const scheduleText = formatPayoutSchedule(settings.payoutSchedule);

    const rows = kpis.map((k, idx) => ({
      순위: idx + 1,
      팀원명: k.displayName,
      역할: k.role === 'owner' ? '대표' : k.role === 'admin' ? '관리자' : '상담원',
      담당리드: k.assignedCases,
      발신콜수: k.totalCalls,
      연결콜수: k.connectedCalls,
      통화연결률: `${k.connectRate}%`,
      총통화시간: fmtSec(k.totalDurationSeconds),
      평균통화시간: fmtSec(k.avgDurationSeconds),
      재통화예약: k.remindersCount,
      사무장전달: k.transferredCount,
      사무장전달률: `${k.transferRate}%`,
      계약체결: k.contractCount,
      계약전환율: `${k.contractRate}%`,
      총수임료: k.totalFeeRevenue,
      기본계약수당: k.baseIncentive,
      고성과구간보너스: k.slidingBonus,
      마일스톤보너스: k.milestoneBonus,
      관리자오버라이드수당: k.managerOverridingBonus,
      최종예상인센티브: k.estimatedIncentive,
      맞춤단가적용: k.isCustomApplied ? 'Y' : 'N',
      세부계약내역: k.contractBreakdown.map(b => `${b.typeName}: ${b.count}건 (₩${b.incentiveAmount.toLocaleString()})`).join(' / ') || '없음',
      정산규칙: scheduleText,
    }));
    exportToExcel(`팀원_성과_인센티브_${period}`, rows);
  };

  // 총계 집계
  const totals = useMemo(() => {
    const totalCalls = kpis.reduce((acc, k) => acc + k.totalCalls, 0);
    const totalConnected = kpis.reduce((acc, k) => acc + k.connectedCalls, 0);
    const totalDuration = kpis.reduce((acc, k) => acc + k.totalDurationSeconds, 0);
    const totalReminders = kpis.reduce((acc, k) => acc + k.remindersCount, 0);
    const totalTransferred = kpis.reduce((acc, k) => acc + k.transferredCount, 0);
    const totalContracts = kpis.reduce((acc, k) => acc + k.contractCount, 0);
    const totalRevenue = kpis.reduce((acc, k) => acc + k.totalFeeRevenue, 0);
    const totalIncentive = kpis.reduce((acc, k) => acc + k.estimatedIncentive, 0);

    const overallConnectRate = totalCalls > 0 ? Number(((totalConnected / totalCalls) * 100).toFixed(1)) : 0;
    const overallAvgDuration = totalConnected > 0 ? Math.round(totalDuration / totalConnected) : 0;

    return {
      totalCalls,
      totalConnected,
      overallConnectRate,
      totalDuration,
      overallAvgDuration,
      totalReminders,
      totalTransferred,
      totalContracts,
      totalRevenue,
      totalIncentive,
    };
  }, [kpis]);

  const scheduleSentence = formatPayoutSchedule(settings.payoutSchedule);

  return (
    <div className="bg-card rounded-xl border border-border shadow-xs overflow-hidden space-y-0">
      {/* 1. Header */}
      <div className="p-4 border-b border-border flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="p-2 rounded-lg bg-primary/10 text-primary border border-primary/20 shadow-2xs">
            <Trophy size={20} strokeWidth={1.75} />
          </div>
          <div>
            <h2 className="text-base font-semibold text-foreground flex items-center gap-2">
              팀원 활동 성과 & 다원화 인센티브 대시보드
            </h2>
            <p className="text-xs text-muted-foreground mt-0.5">
              계약 종류별 차등 성과급 산정 및 회사 맞춤 지급일 스케줄 관리
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* 기간 선택 토글 */}
          <div className="bg-muted/60 p-0.5 rounded-lg border border-border/80 flex text-2xs font-mono">
            <button
              onClick={() => setPeriod('payout')}
              className={`px-2.5 py-1 rounded-md transition-all flex items-center gap-1 ${
                period === 'payout'
                  ? 'bg-background text-foreground shadow-2xs font-semibold'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              <Sparkles size={12} strokeWidth={1.75} />
              이번 정산 회차
            </button>
            <button
              onClick={() => setPeriod('month')}
              className={`px-2.5 py-1 rounded-md transition-all ${
                period === 'month' ? 'bg-background text-foreground shadow-2xs font-semibold' : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              이번 달
            </button>
            <button
              onClick={() => setPeriod('week')}
              className={`px-2.5 py-1 rounded-md transition-all ${
                period === 'week' ? 'bg-background text-foreground shadow-2xs font-semibold' : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              이번 주
            </button>
            <button
              onClick={() => setPeriod('today')}
              className={`px-2.5 py-1 rounded-md transition-all ${
                period === 'today' ? 'bg-background text-foreground shadow-2xs font-semibold' : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              오늘
            </button>
            <button
              onClick={() => setPeriod('last30')}
              className={`px-2.5 py-1 rounded-md transition-all ${
                period === 'last30' ? 'bg-background text-foreground shadow-2xs font-semibold' : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              최근 30일
            </button>
          </div>

          <button
            onClick={openSettingsModal}
            className="flex items-center gap-1.5 px-2.5 py-1 text-2xs font-mono font-medium rounded-md border border-border bg-muted/50 text-foreground hover:bg-muted transition-colors shadow-2xs"
          >
            <Settings size={13} strokeWidth={1.75} />
            인센티브 & 지급일 설정
          </button>

          <button
            onClick={handleExportExcel}
            className="flex items-center gap-1.5 px-2.5 py-1 text-2xs font-mono font-medium rounded-md bg-primary hover:bg-primary/90 text-primary-foreground shadow-2xs transition-colors"
          >
            <Download size={13} strokeWidth={1.75} />
            정산 엑셀
          </button>

          <button
            onClick={loadData}
            disabled={loading}
            className="p-1 rounded-md border border-border text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
            title="새로고침"
          >
            <RefreshCw size={13} className={loading ? 'animate-spin' : ''} />
          </button>
        </div>
      </div>

      {/* 2. 회사 맞춤 인센티브 정산 회차 & 지급일 정보 배너 */}
      <div className="px-4 py-2.5 bg-muted/30 border-b border-border flex flex-wrap items-center justify-between gap-3 text-xs">
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-1.5 font-medium text-foreground">
            <Calendar size={14} strokeWidth={1.75} className="text-primary" />
            <span>현재 정산 회차:</span>
            <span className="px-2 py-0.5 rounded text-2xs font-mono font-medium bg-primary/10 text-primary border border-primary/20">
              {payoutInfo.label} ({payoutInfo.startDate.slice(5, 10)} ~ {payoutInfo.endDate.slice(5, 10)})
            </span>
          </div>

          <div className="flex items-center gap-1.5 text-foreground font-mono">
            <DollarSign size={14} strokeWidth={1.75} className="text-primary" />
            <span>지급 예정일:</span>
            <span className="font-semibold text-foreground">
              {payoutInfo.payoutDate}
            </span>
            <span className={`px-1.5 py-0.5 rounded text-2xs font-mono font-medium border ${
              payoutInfo.dDay > 0
                ? 'bg-destructive/10 text-destructive border-destructive/20'
                : 'bg-primary/10 text-primary border border-primary/20'
            }`}>
              {payoutInfo.dDay > 0 ? `D-${payoutInfo.dDay}` : payoutInfo.dDay === 0 ? 'D-Day (오늘)' : '정산 완료'}
            </span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-muted-foreground text-2xs font-mono">
          <span className="truncate max-w-full sm:max-w-[420px]" title={scheduleSentence}>
            📌 <b>지급 규칙</b>: {scheduleSentence}
          </span>
          <span className="hidden sm:inline">·</span>
          <span className="text-primary font-medium whitespace-nowrap">
            계약 종류 {settings.contractTypes.length}개 적용 중
          </span>
        </div>
      </div>

      {/* 3. 상단 4대 핵심 요약 카드 */}
      <div className="p-4 grid grid-cols-2 md:grid-cols-4 gap-3 border-b border-border bg-card">
        <div className="p-4 rounded-xl bg-card border border-border shadow-xs">
          <div className="flex items-center justify-between text-muted-foreground text-xs font-medium">
            <span>총 발신 / 연결 콜</span>
            <PhoneCall size={15} strokeWidth={1.75} className="text-primary" />
          </div>
          <div className="mt-2 text-2xl font-semibold tracking-tight text-foreground tabular-nums font-mono">
            {totals.totalCalls.toLocaleString()} <span className="text-xs font-medium text-muted-foreground">콜</span>
          </div>
          <div className="mt-1 text-2xs text-primary font-mono font-medium">
            연결 {totals.totalConnected.toLocaleString()}건 ({totals.overallConnectRate}%)
          </div>
        </div>

        <div className="p-4 rounded-xl bg-card border border-border shadow-xs">
          <div className="flex items-center justify-between text-muted-foreground text-xs font-medium">
            <span>총 통화 시간</span>
            <Clock size={15} strokeWidth={1.75} className="text-primary" />
          </div>
          <div className="mt-2 text-2xl font-semibold tracking-tight text-foreground tabular-nums font-mono">
            {fmtSec(totals.totalDuration)}
          </div>
          <div className="mt-1 text-2xs text-muted-foreground font-mono">
            콜당 평균 {fmtSec(totals.overallAvgDuration)}
          </div>
        </div>

        <div className="p-4 rounded-xl bg-card border border-border shadow-xs">
          <div className="flex items-center justify-between text-muted-foreground text-xs font-medium">
            <span>계약 완료 건수</span>
            <Award size={15} strokeWidth={1.75} className="text-primary" />
          </div>
          <div className="mt-2 text-2xl font-semibold tracking-tight text-foreground tabular-nums font-mono">
            {totals.totalContracts.toLocaleString()} <span className="text-xs font-medium text-muted-foreground">건</span>
          </div>
          <div className="mt-1 text-2xs text-muted-foreground font-mono tabular-nums">
            총 수임료 ₩ {totals.totalRevenue.toLocaleString()}원
          </div>
        </div>

        <div className="p-4 rounded-xl bg-card border border-border shadow-xs">
          <div className="flex items-center justify-between text-primary text-xs font-medium">
            <span>예상 인센티브 합계</span>
            <DollarSign size={15} strokeWidth={1.75} className="text-primary" />
          </div>
          <div className="flex items-baseline gap-1 mt-2">
            <span className="text-2xl font-semibold tracking-tight text-primary tabular-nums font-mono">
              ₩ {totals.totalIncentive.toLocaleString()}
            </span>
            <span className="text-xs text-primary font-medium">원</span>
          </div>
          <div className="mt-1 text-2xs text-muted-foreground font-mono">
            {period === 'payout' ? '이번 회차 지급 예정' : '선택 기간 발생분'}
          </div>
        </div>
      </div>

      {/* 4. 팀원 랭킹 및 세부 활동 테이블 */}
      <div className="overflow-x-auto">
        <table className="w-full min-w-[820px] text-sm">
          <thead className="bg-muted/40 text-muted-foreground text-2xs font-mono border-b border-border whitespace-nowrap">
            <tr>
              <th className="text-center px-4 py-2.5 w-12">순위</th>
              <th className="text-left px-4 py-2.5">팀원명 / 역할</th>
              <th className="text-right px-3 py-2.5">담당 리드</th>
              <th className="text-right px-3 py-2.5">발신 / 연결 (연결률)</th>
              <th className="text-right px-3 py-2.5">총 통화시간 (평균)</th>
              <th className="text-right px-3 py-2.5">재통화 예약</th>
              <th className="text-right px-3 py-2.5">사무장 전달 (전달률)</th>
              <th className="text-right px-3 py-2.5">계약 체결</th>
              <th className="text-right px-3 py-2.5">수임료 매출</th>
              <th className="text-right px-5 py-2.5">인센티브(성과급)</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {kpis.map((k, idx) => {
              const isTop = idx === 0 && k.contractCount > 0;
              return (
                <tr
                  key={k.userId}
                  className={`hover:bg-gray-50/80 dark:hover:bg-gray-700/40 transition-colors ${
                    isTop ? 'bg-amber-50/40 dark:bg-amber-950/20' : ''
                  }`}
                >
                  <td className="px-4 py-3 text-center">
                    {idx === 0 ? (
                      <span className="inline-flex items-center justify-center w-6 h-6 rounded-full bg-amber-500 text-white font-black text-xs shadow-xs">
                        1
                      </span>
                    ) : idx === 1 ? (
                      <span className="inline-flex items-center justify-center w-6 h-6 rounded-full bg-slate-400 text-white font-black text-xs">
                        2
                      </span>
                    ) : idx === 2 ? (
                      <span className="inline-flex items-center justify-center w-6 h-6 rounded-full bg-amber-700 text-white font-black text-xs">
                        3
                      </span>
                    ) : (
                      <span className="text-xs font-semibold text-gray-500 dark:text-gray-400">{idx + 1}</span>
                    )}
                  </td>

                  <td className="px-4 py-3">
                    <div className="flex items-center gap-2.5">
                      <MemberAvatar src={teamMembers.find(tm => tm.userId === k.userId)?.avatarUrl} name={k.displayName} size="sm" />
                      <div className="min-w-0">
                    <div className="font-bold text-gray-800 dark:text-gray-100 flex items-center gap-1.5 flex-wrap">
                      <span>{k.displayName}</span>
                      {k.isCustomApplied && (
                        <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-indigo-100 text-indigo-700 dark:bg-indigo-900/60 dark:text-indigo-300" title="개인 맞춤 인센티브 적용 중">
                          ★ 맞춤단가
                        </span>
                      )}
                      {k.managerOverridingBonus > 0 && (
                        <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-blue-100 text-blue-700 dark:bg-blue-900/60 dark:text-blue-300" title="소속 팀원 계약 오버라이딩 수령 중">
                          👔 팀장 오버라이드
                        </span>
                      )}
                      {k.status === 'disabled' && (
                        <span className="px-1.5 py-0.5 rounded text-xs bg-red-100 text-red-600">중지</span>
                      )}
                    </div>
                    <div className="text-xs text-gray-500 dark:text-gray-400">{k.email || '이메일 없음'}</div>
                                        </div>
                    </div>
                  </td>

                  <td className="px-3 py-3 text-right tabular-nums text-gray-700 dark:text-gray-300">
                    {k.assignedCases.toLocaleString()}건
                  </td>

                  <td className="px-3 py-3 text-right tabular-nums">
                    <div className="font-semibold text-gray-800 dark:text-gray-200">
                      {k.totalCalls.toLocaleString()} <span className="text-xs text-gray-500 dark:text-gray-400">/</span> {k.connectedCalls.toLocaleString()}
                    </div>
                    <div className="text-xs text-blue-600 dark:text-blue-400 font-medium">
                      {k.connectRate}%
                    </div>
                  </td>

                  <td className="px-3 py-3 text-right tabular-nums">
                    <div className="font-semibold text-gray-800 dark:text-gray-200">
                      {fmtSec(k.totalDurationSeconds)}
                    </div>
                    <div className="text-xs text-gray-500 dark:text-gray-400">
                      평균 {fmtSec(k.avgDurationSeconds)}
                    </div>
                  </td>

                  <td className="px-3 py-3 text-right tabular-nums text-gray-700 dark:text-gray-300">
                    {k.remindersCount}건
                  </td>

                  <td className="px-3 py-3 text-right tabular-nums">
                    <div className="font-semibold text-indigo-600 dark:text-indigo-400">
                      {k.transferredCount}건
                    </div>
                    <div className="text-xs text-gray-500 dark:text-gray-400">
                      {k.transferRate}%
                    </div>
                  </td>

                  <td className="px-3 py-3 text-right tabular-nums">
                    <span className="px-2 py-1 rounded-md bg-purple-50 dark:bg-purple-950/50 text-purple-700 dark:text-purple-300 font-extrabold text-sm">
                      {k.contractCount}건
                    </span>
                  </td>

                  <td className="px-3 py-3 text-right tabular-nums font-semibold text-gray-700 dark:text-gray-300 font-mono">
                    ₩ {k.totalFeeRevenue.toLocaleString()}
                  </td>

                  <td className="px-5 py-3 text-right tabular-nums">
                    <div className="font-black text-indigo-600 dark:text-indigo-400 text-base font-mono">
                      ₩ {k.estimatedIncentive.toLocaleString()}
                    </div>

                    {/* 세부 보너스 내역 뱃지 */}
                    <div className="flex flex-col items-end gap-0.5 mt-1 text-[11px] font-mono">
                      {k.slidingBonus > 0 && (
                        <span className="text-emerald-600 dark:text-emerald-400 font-semibold">
                          구간 보너스 +₩ {k.slidingBonus.toLocaleString()}
                        </span>
                      )}
                      {k.milestoneBonus > 0 && (
                        <span className="text-amber-600 dark:text-amber-400 font-semibold">
                          마일스톤 +₩ {k.milestoneBonus.toLocaleString()}
                        </span>
                      )}
                      {k.managerOverridingBonus > 0 && (
                        <span className="text-blue-600 dark:text-blue-400 font-bold" title={k.overridingDetails}>
                          팀장 수당 +₩ {k.managerOverridingBonus.toLocaleString()}
                        </span>
                      )}
                    </div>

                    <div className="flex items-center justify-end gap-2 mt-1.5 flex-wrap">
                      {k.contractBreakdown && k.contractBreakdown.length > 0 && (
                        <button
                          type="button"
                          onClick={() => setSelectedAgentBreakdown(k)}
                          className="text-xs text-blue-600 hover:underline inline-flex items-center gap-0.5 cursor-pointer"
                        >
                          종류별 내역 ({k.contractBreakdown.length})
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setSelectedAgentForCustom(k)}
                        className="px-2 py-0.5 rounded-md text-[11px] font-bold bg-slate-100 dark:bg-slate-700 text-slate-700 dark:text-slate-200 hover:bg-indigo-50 hover:text-indigo-600 border border-slate-200 dark:border-slate-600 transition-colors cursor-pointer"
                        title="이 상담원 맞춤 인센티브 개별 설정"
                      >
                        ⚙️ 맞춤설정
                      </button>
                    </div>
                  </td>
                </tr>
              );
            })}

            {!loading && kpis.length === 0 && (
              <tr>
                <td colSpan={10} className="px-5 py-12 text-center text-gray-500 dark:text-gray-400">
                  해당 기간에 집계된 팀원 성과 데이터가 없습니다.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {/* 5. 인센티브(성과급) 종류 및 정산 지급일 설정 모달 */}
      {showSettingsModal && (
        <div className="fixed inset-0 bg-black/60 z-50 flex items-center justify-center p-4 backdrop-blur-xs">
          <div className="bg-card border border-border text-card-foreground rounded-2xl max-w-3xl w-full shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
            {/* Modal Header */}
            <div className="px-6 py-5 border-b border-border bg-muted/30 space-y-4">
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-3">
                  <div className="p-2.5 rounded-xl bg-primary/10 border border-primary/20 text-primary shadow-2xs">
                    <Settings size={18} strokeWidth={1.75} />
                  </div>
                  <div>
                    <h3 className="font-bold text-base text-foreground whitespace-nowrap">
                      인센티브 및 정산 설정
                    </h3>
                    <p className="text-2xs text-muted-foreground mt-0.5">
                      계약 종류별 금액/비율(최대 10개)과 회사 맞춤 정산 주기를 지정합니다.
                    </p>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => setShowSettingsModal(false)}
                  className="p-1.5 text-muted-foreground hover:text-foreground hover:bg-muted rounded-lg transition-colors cursor-pointer"
                  title="닫기"
                >
                  <X size={18} />
                </button>
              </div>

              {/* Tab Selector (4개 탭 수평 균등 그리드 배치) */}
              <div className="grid grid-cols-2 sm:grid-cols-4 bg-muted/60 border border-border p-1 rounded-xl text-xs font-semibold gap-1">
                <button
                  type="button"
                  onClick={() => setActiveModalTab('types')}
                  className={`px-3 py-2 rounded-lg text-2xs transition-all cursor-pointer text-center whitespace-nowrap ${
                    activeModalTab === 'types'
                      ? 'bg-primary text-primary-foreground font-bold shadow-2xs'
                      : 'text-muted-foreground hover:text-foreground hover:bg-card/50'
                  }`}
                >
                  1. 계약별 기본 인센티브
                </button>
                <button
                  type="button"
                  onClick={() => setActiveModalTab('overriding')}
                  className={`px-3 py-2 rounded-lg text-2xs transition-all cursor-pointer text-center whitespace-nowrap ${
                    activeModalTab === 'overriding'
                      ? 'bg-primary text-primary-foreground font-bold shadow-2xs'
                      : 'text-muted-foreground hover:text-foreground hover:bg-card/50'
                  }`}
                >
                  2. 👔 관리자 오버라이딩
                </button>
                <button
                  type="button"
                  onClick={() => setActiveModalTab('sliding')}
                  className={`px-3 py-2 rounded-lg text-2xs transition-all cursor-pointer text-center whitespace-nowrap ${
                    activeModalTab === 'sliding'
                      ? 'bg-primary text-primary-foreground font-bold shadow-2xs'
                      : 'text-muted-foreground hover:text-foreground hover:bg-card/50'
                  }`}
                >
                  3. 🚀 성과구간 추가보너스
                </button>
                <button
                  type="button"
                  onClick={() => setActiveModalTab('schedule')}
                  className={`px-3 py-2 rounded-lg text-2xs transition-all cursor-pointer text-center whitespace-nowrap ${
                    activeModalTab === 'schedule'
                      ? 'bg-primary text-primary-foreground font-bold shadow-2xs'
                      : 'text-muted-foreground hover:text-foreground hover:bg-card/50'
                  }`}
                >
                  4. 📅 정산일 & 지급주기
                </button>
              </div>
            </div>

            {/* Modal Body */}
            <form onSubmit={handleSaveSettings} className="p-6 overflow-y-auto space-y-5 flex-1">
              {/* TAB 1: 계약 종류별 인센티브 (최대 10개) */}
              {activeModalTab === 'types' && (
                <div className="space-y-4">
                  <div className="flex items-center justify-between">
                    <div>
                      <h4 className="text-sm font-bold text-foreground flex items-center gap-1.5">
                        <Layers size={16} className="text-primary" /> 
                        <span>계약 종류 등록 및 금액 설정</span>
                      </h4>
                      <p className="text-2xs text-muted-foreground mt-0.5">
                        계약 종류마다 고정 성과급(원) 또는 수임료 비율(%)을 다르게 책정할 수 있습니다.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={handleAddContractType}
                      disabled={draftSettings.contractTypes.length >= 10}
                      className="px-3 py-1.5 text-xs font-bold rounded-lg bg-primary text-primary-foreground hover:bg-primary/90 disabled:opacity-40 flex items-center gap-1 shadow-2xs transition-colors cursor-pointer"
                    >
                      <Plus size={14} /> 새 종류 추가 ({draftSettings.contractTypes.length}/10)
                    </button>
                  </div>

                  <div className="space-y-3">
                    {draftSettings.contractTypes.map((type, idx) => (
                      <div
                        key={type.id}
                        className={`p-4 rounded-xl border transition-all ${
                          type.isDefault
                            ? 'border-primary/40 bg-primary/5 shadow-2xs'
                            : 'border-border bg-card shadow-2xs'
                        }`}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2 mb-2.5">
                          <div className="flex items-center gap-2 flex-1 min-w-[200px]">
                            <span className="w-5 h-5 rounded-full bg-muted text-muted-foreground border border-border text-2xs font-mono font-bold flex items-center justify-center">
                              {idx + 1}
                            </span>
                            <input
                              type="text"
                              value={type.name}
                              onChange={e => handleUpdateTypeField(type.id, 'name', e.target.value)}
                              placeholder="계약 종류 이름 (예: 개인회생 계약)"
                              className="font-bold text-xs px-3 py-1.5 border border-input rounded-lg flex-1 bg-background text-foreground outline-none focus:ring-1 focus:ring-primary shadow-2xs"
                            />
                          </div>

                          <div className="flex items-center gap-3">
                            <label className="flex items-center gap-1.5 text-xs cursor-pointer text-muted-foreground hover:text-foreground">
                              <input
                                type="radio"
                                name="defaultContractType"
                                checked={!!type.isDefault}
                                onChange={() => handleSetDefaultType(type.id)}
                                className="accent-primary"
                              />
                              <span className="text-2xs font-medium">기본 계약</span>
                            </label>

                            <button
                              type="button"
                              onClick={() => handleRemoveContractType(type.id)}
                              disabled={draftSettings.contractTypes.length <= 1}
                              className="p-1.5 text-muted-foreground hover:text-destructive disabled:opacity-30 rounded-lg transition-colors cursor-pointer"
                              title="삭제"
                            >
                              <Trash2 size={15} />
                            </button>
                          </div>
                        </div>

                        {/* 산정 방식 및 금액 */}
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-3 border-t border-border">
                          <div>
                            <label className="block text-2xs font-mono font-semibold text-muted-foreground mb-1">
                              인센티브 지급 방식
                            </label>
                            <LeadSelect
                              value={type.calcType}
                              onChange={e => handleUpdateTypeField(type.id, 'calcType', e.target.value as any)}
                              className="w-full text-xs p-2 border border-input rounded-lg bg-background text-foreground outline-none focus:ring-1 focus:ring-primary cursor-pointer shadow-2xs"
                            >
                              <option value="fixed">건당 고정 금액 지급 (원)</option>
                              <option value="percent">수임료 대비 일정 비율 지급 (%)</option>
                            </LeadSelect>
                          </div>

                          <div>
                            {type.calcType === 'fixed' ? (
                              <div>
                                <label className="block text-2xs font-mono font-semibold text-muted-foreground mb-1">
                                  건당 인센티브 금액 (원)
                                </label>
                                <div className="relative">
                                  <input
                                    type="number"
                                    min={0}
                                    step={5000}
                                    value={type.amount}
                                    onChange={e => handleUpdateTypeField(type.id, 'amount', parseInt(e.target.value, 10) || 0)}
                                    className="w-full text-xs p-2 pr-8 border border-input rounded-lg font-mono font-bold bg-background text-foreground outline-none focus:ring-1 focus:ring-primary shadow-2xs"
                                  />
                                  <span className="absolute right-2.5 top-2 text-2xs text-muted-foreground">원</span>
                                </div>
                              </div>
                            ) : (
                              <div>
                                <label className="block text-2xs font-mono font-semibold text-muted-foreground mb-1">
                                  수임료 지급 비율 (%)
                                </label>
                                <div className="relative">
                                  <input
                                    type="number"
                                    min={0.1}
                                    max={100}
                                    step={0.5}
                                    value={type.rate}
                                    onChange={e => handleUpdateTypeField(type.id, 'rate', parseFloat(e.target.value) || 0)}
                                    className="w-full text-xs p-2 pr-8 border border-input rounded-lg font-mono font-bold bg-background text-foreground outline-none focus:ring-1 focus:ring-primary shadow-2xs"
                                  />
                                  <span className="absolute right-2.5 top-2 text-2xs text-muted-foreground">%</span>
                                </div>
                              </div>
                            )}
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* TAB 2: 👔 관리자(팀장) 오버라이딩 수당 설정 */}
              {activeModalTab === 'overriding' && (
                <div className="space-y-5 text-xs animate-fadeIn">
                  <div className="flex items-center justify-between pb-3 border-b border-border">
                    <div>
                      <h4 className="text-sm font-bold text-foreground flex items-center gap-1.5">
                        <Award size={16} className="text-primary" /> 관리자(팀장) 오버라이딩(Overriding) 수당 체계
                      </h4>
                      <p className="text-2xs text-muted-foreground mt-0.5">
                        소속 팀원이 계약을 1건 성사시킬 때마다 담당 관리자(팀장)에게 지급할 관리 수당을 설정합니다.
                      </p>
                    </div>

                    <label className="flex items-center gap-2 cursor-pointer font-bold">
                      <span className="text-xs text-foreground">오버라이딩 활성화</span>
                      <input
                        type="checkbox"
                        checked={draftSettings.managerOverriding?.enabled ?? true}
                        onChange={e => setDraftSettings({
                          ...draftSettings,
                          managerOverriding: {
                            ...(draftSettings.managerOverriding || { type: 'fixed_per_case', amountPerCase: 10000, feeRatePercent: 1.5 }),
                            enabled: e.target.checked,
                          },
                        })}
                        className="w-4 h-4 text-primary rounded-sm border-input focus:ring-primary accent-emerald-500"
                      />
                    </label>
                  </div>

                  {draftSettings.managerOverriding?.enabled && (
                    <div className="space-y-4">
                      {/* 방식 선택 */}
                      <div className="p-4 rounded-xl border border-border bg-card/60 space-y-3">
                        <label className="font-bold text-foreground block text-xs">
                          팀원 1건당 관리 수당 산정 방식
                        </label>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          <label className={`p-3 rounded-xl border flex items-start gap-2.5 cursor-pointer transition-all ${
                            draftSettings.managerOverriding.type === 'fixed_per_case'
                              ? 'border-primary bg-primary/10 ring-1 ring-primary/40'
                              : 'border-border bg-muted/30 hover:border-border/80'
                          }`}>
                            <input
                              type="radio"
                              name="overridingType"
                              checked={draftSettings.managerOverriding.type === 'fixed_per_case'}
                              onChange={() => setDraftSettings({
                                ...draftSettings,
                                managerOverriding: { ...draftSettings.managerOverriding, type: 'fixed_per_case' },
                              })}
                              className="mt-0.5 text-primary accent-emerald-500"
                            />
                            <div>
                              <div className="font-bold text-foreground">건당 고정 관리수당 (추천)</div>
                              <div className="text-2xs text-muted-foreground mt-0.5">
                                팀원이 계약할 때마다 정액 건당 수당을 팀장에게 자동 적립합니다.
                              </div>
                            </div>
                          </label>

                          <label className={`p-3 rounded-xl border flex items-start gap-2.5 cursor-pointer transition-all ${
                            draftSettings.managerOverriding.type === 'percent_of_fee'
                              ? 'border-primary bg-primary/10 ring-1 ring-primary/40'
                              : 'border-border bg-muted/30 hover:border-border/80'
                          }`}>
                            <input
                              type="radio"
                              name="overridingType"
                              checked={draftSettings.managerOverriding.type === 'percent_of_fee'}
                              onChange={() => setDraftSettings({
                                ...draftSettings,
                                managerOverriding: { ...draftSettings.managerOverriding, type: 'percent_of_fee' },
                              })}
                              className="mt-0.5 text-primary accent-emerald-500"
                            />
                            <div>
                              <div className="font-bold text-foreground">팀원 수임료의 N% 비례</div>
                              <div className="text-2xs text-muted-foreground mt-0.5">
                                팀원이 유치한 계약 수임료 매출의 일정 비율을 팀장에게 적립합니다.
                              </div>
                            </div>
                          </label>
                        </div>

                        {/* 입력 인풋 */}
                        <div className="pt-2">
                          {draftSettings.managerOverriding.type === 'fixed_per_case' ? (
                            <div className="flex items-center gap-2">
                              <span className="font-semibold text-muted-foreground">소속 팀원 계약 1건당 지급액:</span>
                              <input
                                type="number"
                                step="1000"
                                value={draftSettings.managerOverriding.amountPerCase}
                                onChange={e => setDraftSettings({
                                  ...draftSettings,
                                  managerOverriding: {
                                    ...draftSettings.managerOverriding,
                                    amountPerCase: Math.max(0, parseInt(e.target.value, 10) || 0),
                                  },
                                })}
                                className="w-32 px-3 py-1.5 font-bold font-mono text-right border border-input rounded-lg bg-background text-foreground outline-none focus:ring-1 focus:ring-primary shadow-2xs"
                              />
                              <span className="font-bold text-muted-foreground">원 / 건</span>
                            </div>
                          ) : (
                            <div className="flex items-center gap-2">
                              <span className="font-semibold text-muted-foreground">소속 팀원 수임료 매출의:</span>
                              <input
                                type="number"
                                step="0.5"
                                value={draftSettings.managerOverriding.feeRatePercent}
                                onChange={e => setDraftSettings({
                                  ...draftSettings,
                                  managerOverriding: {
                                    ...draftSettings.managerOverriding,
                                    feeRatePercent: Math.max(0, parseFloat(e.target.value) || 0),
                                  },
                                })}
                                className="w-24 px-3 py-1.5 font-bold font-mono text-right border border-input rounded-lg bg-background text-foreground outline-none focus:ring-1 focus:ring-primary shadow-2xs"
                              />
                              <span className="font-bold text-muted-foreground">%</span>
                            </div>
                          )}
                        </div>
                      </div>

                      {/* 팀 목표 달성 팀장 보너스 */}
                      <div className="p-4 rounded-xl border border-border bg-card/60 space-y-2">
                        <div className="font-bold text-gray-800 dark:text-white flex items-center gap-1.5">
                          <Trophy size={14} className="text-amber-500" /> 팀 목표 초과 달성 보너스 (Team Target Bonus)
                        </div>
                        <p className="text-[11px] text-gray-500">
                          소속 팀원들의 당월 합산 계약이 목표를 초과할 경우 팀장에게 일시금 성과급을 지급합니다.
                        </p>
                        <div className="flex items-center gap-2 pt-1 flex-wrap">
                          <span>소속 팀원 합산</span>
                          <span className="font-bold text-blue-600">20건</span>
                          <span>돌파 시:</span>
                          <strong className="text-slate-900 dark:text-white font-mono">+ ₩ 300,000 원</strong>
                          <span className="text-gray-400">/</span>
                          <span>합산</span>
                          <span className="font-bold text-blue-600">30건</span>
                          <span>돌파 시:</span>
                          <strong className="text-slate-900 dark:text-white font-mono">+ ₩ 500,000 원</strong>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* TAB 3: 🚀 성과 우수 상담원 구간별 추가 인센티브 (슬라이딩 스케일) */}
              {activeModalTab === 'sliding' && (
                <div className="space-y-5 text-xs animate-fadeIn">
                  <div className="pb-3 border-b border-border">
                    <h4 className="text-sm font-bold text-foreground flex items-center gap-1.5">
                      <Sparkles size={16} className="text-primary" /> 고성과 상담원 슬라이딩 스케일 & 마일스톤
                    </h4>
                    <p className="text-2xs text-muted-foreground mt-0.5">
                      계약 건수가 많아질수록 건당 성과급이 계단식으로 상승하여 에이스 상담원의 동기부여를 극대화합니다.
                    </p>
                  </div>

                  {/* 구간별 계단식 단가 인상 테이블 */}
                  <div className="border border-border rounded-xl overflow-hidden bg-card">
                    <div className="p-3 bg-muted/40 border-b border-border font-bold text-foreground text-xs">
                      월간 계약 건수별 건당 추가 지급액 (Sliding Scale)
                    </div>
                    <div className="divide-y divide-border">
                      {(draftSettings.slidingTiers || DEFAULT_SLIDING_TIERS).map((tier, tIdx) => (
                        <div key={tIdx} className="p-3 flex items-center justify-between gap-3 hover:bg-muted/20">
                          <div>
                            <div className="font-bold text-foreground">
                              {tier.tierName}
                            </div>
                            <div className="text-2xs text-muted-foreground">
                              기준: 당월 {tier.minCases}건 {tier.maxCases ? `~ ${tier.maxCases}건` : '이상'}
                            </div>
                          </div>

                          <div className="flex items-center gap-1.5">
                            <span className="text-muted-foreground text-2xs">건당 추가:</span>
                            <input
                              type="number"
                              step="5000"
                              value={tier.extraAmountPerCase}
                              onChange={e => {
                                const val = Math.max(0, parseInt(e.target.value, 10) || 0);
                                const updated = [...(draftSettings.slidingTiers || DEFAULT_SLIDING_TIERS)];
                                updated[tIdx] = { ...updated[tIdx], extraAmountPerCase: val };
                                setDraftSettings({ ...draftSettings, slidingTiers: updated });
                              }}
                              className="w-28 px-2.5 py-1 text-right font-mono font-bold border border-input rounded-lg bg-background text-foreground outline-none focus:ring-1 focus:ring-primary shadow-2xs"
                            />
                            <span className="font-bold text-foreground text-2xs">원</span>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>

                  {/* 마일스톤 달성 축하금 */}
                  <div className="p-4 rounded-xl border border-border bg-card/60 space-y-2">
                    <div className="font-bold text-gray-800 dark:text-white flex items-center gap-1.5">
                      <Trophy size={14} className="text-amber-500" /> 마일스톤 달성 일시 축하금
                    </div>
                    <p className="text-[11px] text-gray-500">
                      특정 계약 건수를 달성할 때마다 일시금 보너스를 추가 지급합니다.
                    </p>
                    <div className="grid grid-cols-2 gap-3 pt-2">
                      <div className="p-3 bg-background rounded-lg border border-border flex justify-between items-center shadow-2xs">
                        <span className="font-semibold text-gray-700 dark:text-gray-300">당월 10건 최초 돌파:</span>
                        <strong className="text-primary font-mono">+ ₩ 200,000 원</strong>
                      </div>
                      <div className="p-3 bg-background rounded-lg border border-border flex justify-between items-center shadow-2xs">
                        <span className="font-semibold text-gray-700 dark:text-gray-300">당월 20건 최초 돌파:</span>
                        <strong className="text-primary font-mono">+ ₩ 500,000 원</strong>
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {/* TAB 4: 정산 기간 & 지급일 설정 */}
              {activeModalTab === 'schedule' && (
                <div className="space-y-5">
                  <div>
                    <h4 className="text-sm font-bold text-foreground flex items-center gap-1.5">
                      <Calendar size={16} className="text-primary" /> 인센티브 정산 주기 및 지급일 지정
                    </h4>
                    <p className="text-xs text-gray-500 mt-0.5">
                      "매월 언제부터 언제까지 발생한 인센티브는 다음 달 언제 지급한다" 등의 지급 주기를 설정합니다.
                    </p>
                  </div>

                  {/* 주기 선택 */}
                  <div className="grid grid-cols-3 gap-2 p-1 bg-muted/60 border border-border rounded-xl">
                    <label className={`flex items-center justify-center gap-1.5 p-2.5 rounded-lg text-xs font-bold cursor-pointer transition-all ${
                      draftSettings.payoutSchedule.cycle === 'monthly'
                        ? 'bg-primary text-primary-foreground shadow-2xs'
                        : 'text-muted-foreground hover:text-foreground'
                    }`}>
                      <input
                        type="radio"
                        name="scheduleCycle"
                        checked={draftSettings.payoutSchedule.cycle === 'monthly'}
                        onChange={() => setDraftSettings({
                          ...draftSettings,
                          payoutSchedule: { ...draftSettings.payoutSchedule, cycle: 'monthly' },
                        })}
                        className="hidden"
                      />
                      <span>월간 정산 (매월)</span>
                    </label>

                    <label className={`flex items-center justify-center gap-1.5 p-2.5 rounded-lg text-xs font-bold cursor-pointer transition-all ${
                      draftSettings.payoutSchedule.cycle === 'weekly'
                        ? 'bg-primary text-primary-foreground shadow-2xs'
                        : 'text-muted-foreground hover:text-foreground'
                    }`}>
                      <input
                        type="radio"
                        name="scheduleCycle"
                        checked={draftSettings.payoutSchedule.cycle === 'weekly'}
                        onChange={() => setDraftSettings({
                          ...draftSettings,
                          payoutSchedule: { ...draftSettings.payoutSchedule, cycle: 'weekly' },
                        })}
                        className="hidden"
                      />
                      <span>주간 정산 (매주)</span>
                    </label>

                    <label className={`flex items-center justify-center gap-1.5 p-2.5 rounded-lg text-xs font-bold cursor-pointer transition-all ${
                      draftSettings.payoutSchedule.cycle === 'instant'
                        ? 'bg-primary text-primary-foreground shadow-2xs'
                        : 'text-muted-foreground hover:text-foreground'
                    }`}>
                      <input
                        type="radio"
                        name="scheduleCycle"
                        checked={draftSettings.payoutSchedule.cycle === 'instant'}
                        onChange={() => setDraftSettings({
                          ...draftSettings,
                          payoutSchedule: { ...draftSettings.payoutSchedule, cycle: 'instant' },
                        })}
                        className="hidden"
                      />
                      <span>건별 즉시 지급</span>
                    </label>
                  </div>

                  {/* 월간 정산 상세 옵션 */}
                  {draftSettings.payoutSchedule.cycle === 'monthly' && (
                    <div className="p-4 rounded-xl border border-border bg-card/60 space-y-4">
                      <div className="text-xs font-bold text-gray-700 dark:text-gray-200">
                        월간 정산 상세 규칙
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
                        {/* 산정 시작/종료일 */}
                        <div>
                          <label className="block text-xs font-semibold text-gray-500 mb-1">
                            산정 시작일
                          </label>
                          <LeadSelect
                            value={draftSettings.payoutSchedule.monthlyStartDay}
                            onChange={e => setDraftSettings({
                              ...draftSettings,
                              payoutSchedule: { ...draftSettings.payoutSchedule, monthlyStartDay: parseInt(e.target.value, 10) },
                            })}
                            className="w-full p-2 border border-input rounded-lg bg-background text-foreground outline-none focus:ring-1 focus:ring-primary shadow-2xs cursor-pointer"
                          >
                            {Array.from({ length: 31 }, (_, i) => i + 1).map(d => (
                              <option key={d} value={d}>매월 {d}일</option>
                            ))}
                          </LeadSelect>
                        </div>

                        <div>
                          <label className="block text-xs font-semibold text-gray-500 mb-1">
                            산정 종료일
                          </label>
                          <LeadSelect
                            value={draftSettings.payoutSchedule.monthlyEndDay}
                            onChange={e => setDraftSettings({
                              ...draftSettings,
                              payoutSchedule: { ...draftSettings.payoutSchedule, monthlyEndDay: parseInt(e.target.value, 10) },
                            })}
                            className="w-full p-2 border border-input rounded-lg bg-background text-foreground outline-none focus:ring-1 focus:ring-primary shadow-2xs cursor-pointer"
                          >
                            <option value={0}>매월 말일</option>
                            {Array.from({ length: 31 }, (_, i) => i + 1).map(d => (
                              <option key={d} value={d}>매월 {d}일</option>
                            ))}
                          </LeadSelect>
                        </div>

                        {/* 지급 시점 및 지급일 */}
                        <div>
                          <label className="block text-xs font-semibold text-gray-500 mb-1">
                            지급 시점
                          </label>
                          <LeadSelect
                            value={draftSettings.payoutSchedule.monthlyPayoutOffset}
                            onChange={e => setDraftSettings({
                              ...draftSettings,
                              payoutSchedule: { ...draftSettings.payoutSchedule, monthlyPayoutOffset: parseInt(e.target.value, 10) },
                            })}
                            className="w-full p-2 border border-input rounded-lg bg-background text-foreground outline-none focus:ring-1 focus:ring-primary shadow-2xs cursor-pointer"
                          >
                            <option value={0}>당월 (이번 달)</option>
                            <option value={1}>익월 (다음 달)</option>
                            <option value={2}>익익월 (다다음 달)</option>
                          </LeadSelect>
                        </div>

                        <div>
                          <label className="block text-xs font-semibold text-gray-500 mb-1">
                            지급 일자
                          </label>
                          <LeadSelect
                            value={draftSettings.payoutSchedule.monthlyPayoutDay}
                            onChange={e => setDraftSettings({
                              ...draftSettings,
                              payoutSchedule: { ...draftSettings.payoutSchedule, monthlyPayoutDay: parseInt(e.target.value, 10) },
                            })}
                            className="w-full p-2 border border-input rounded-lg bg-background text-foreground outline-none focus:ring-1 focus:ring-primary shadow-2xs cursor-pointer"
                          >
                            <option value={5}>5일</option>
                            <option value={10}>10일 (권장)</option>
                            <option value={15}>15일</option>
                            <option value={20}>20일</option>
                            <option value={25}>25일</option>
                            <option value={0}>말일</option>
                            {Array.from({ length: 31 }, (_, i) => i + 1).map(d => (
                              <option key={d} value={d}>{d}일</option>
                            ))}
                          </LeadSelect>
                        </div>
                      </div>
                    </div>
                  )}

                  {/* 주간 정산 상세 옵션 */}
                  {draftSettings.payoutSchedule.cycle === 'weekly' && (
                    <div className="p-4 rounded-xl border border-border bg-card/60 space-y-4">
                      <div className="text-xs font-bold text-gray-700 dark:text-gray-200">
                        주간 정산 상세 규칙
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
                        <div>
                          <label className="block text-xs font-semibold text-gray-500 mb-1">
                            산정 시작 요일
                          </label>
                          <LeadSelect
                            value={draftSettings.payoutSchedule.weeklyStartDay}
                            onChange={e => setDraftSettings({
                              ...draftSettings,
                              payoutSchedule: { ...draftSettings.payoutSchedule, weeklyStartDay: parseInt(e.target.value, 10) },
                            })}
                            className="w-full p-2 border border-input rounded-lg bg-background text-foreground outline-none focus:ring-1 focus:ring-primary shadow-2xs cursor-pointer"
                          >
                            {WEEKDAYS.map(w => (
                              <option key={w.val} value={w.val}>매주 {w.label}</option>
                            ))}
                          </LeadSelect>
                        </div>

                        <div>
                          <label className="block text-xs font-semibold text-gray-500 mb-1">
                            산정 종료 요일
                          </label>
                          <LeadSelect
                            value={draftSettings.payoutSchedule.weeklyEndDay}
                            onChange={e => setDraftSettings({
                              ...draftSettings,
                              payoutSchedule: { ...draftSettings.payoutSchedule, weeklyEndDay: parseInt(e.target.value, 10) },
                            })}
                            className="w-full p-2 border border-input rounded-lg bg-background text-foreground outline-none focus:ring-1 focus:ring-primary shadow-2xs cursor-pointer"
                          >
                            {WEEKDAYS.map(w => (
                              <option key={w.val} value={w.val}>매주 {w.label}</option>
                            ))}
                          </LeadSelect>
                        </div>

                        <div>
                          <label className="block text-xs font-semibold text-gray-500 mb-1">
                            지급 주차
                          </label>
                          <LeadSelect
                            value={draftSettings.payoutSchedule.weeklyPayoutOffset}
                            onChange={e => setDraftSettings({
                              ...draftSettings,
                              payoutSchedule: { ...draftSettings.payoutSchedule, weeklyPayoutOffset: parseInt(e.target.value, 10) },
                            })}
                            className="w-full p-2 border border-input rounded-lg bg-background text-foreground outline-none focus:ring-1 focus:ring-primary shadow-2xs cursor-pointer"
                          >
                            <option value={0}>당주 (이번 주)</option>
                            <option value={1}>차주 (다음 주 - 권장)</option>
                          </LeadSelect>
                        </div>

                        <div>
                          <label className="block text-xs font-semibold text-gray-500 mb-1">
                            지급 요일
                          </label>
                          <LeadSelect
                            value={draftSettings.payoutSchedule.weeklyPayoutDay}
                            onChange={e => setDraftSettings({
                              ...draftSettings,
                              payoutSchedule: { ...draftSettings.payoutSchedule, weeklyPayoutDay: parseInt(e.target.value, 10) },
                            })}
                            className="w-full p-2 border border-input rounded-lg bg-background text-foreground outline-none focus:ring-1 focus:ring-primary shadow-2xs cursor-pointer"
                          >
                            {WEEKDAYS.map(w => (
                              <option key={w.val} value={w.val}>{w.label}</option>
                            ))}
                          </LeadSelect>
                        </div>
                      </div>
                    </div>
                  )}

                  {/* 실시간 규칙 프리뷰 배너 */}
                  <div className="p-4 rounded-xl bg-primary/10 border border-primary/20 text-xs text-foreground flex items-start gap-2.5">
                    <Info size={18} className="text-primary shrink-0 mt-0.5" />
                    <div>
                      <div className="font-bold text-primary">설정된 지급 규칙 미리보기:</div>
                      <div className="text-sm font-extrabold text-foreground mt-1">
                        "{formatPayoutSchedule(draftSettings.payoutSchedule)}"
                      </div>
                      <div className="text-xs text-gray-500 dark:text-gray-400 mt-1">
                        설정 저장 즉시 모든 대시보드와 성과표에 이번 정산 회차가 동기화됩니다.
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {/* Modal Footer */}
              <div className="flex items-center justify-between pt-4 border-t border-gray-100 dark:border-gray-700">
                <div className="text-xs text-gray-500 dark:text-gray-400">
                  {activeModalTab === 'types' ? (
                    <span>계약 종류 {draftSettings.contractTypes.length}개 / 최대 10개</span>
                  ) : (
                    <span>지급 주기: {draftSettings.payoutSchedule.cycle}</span>
                  )}
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setShowSettingsModal(false)}
                    className="px-4 py-2 text-xs font-semibold text-muted-foreground hover:text-foreground hover:bg-muted border border-border rounded-xl transition-colors cursor-pointer"
                  >
                    취소
                  </button>
                  <button
                    type="submit"
                    className="px-5 py-2 text-xs font-bold bg-primary text-primary-foreground hover:bg-primary/90 rounded-xl shadow-2xs transition-colors cursor-pointer"
                  >
                    규칙 저장
                  </button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* 6. 특정 상담원 계약 종류별 상세 팝업 */}
      {selectedAgentBreakdown && (
        <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4">
          <div className="bg-white dark:bg-gray-800 rounded-2xl max-w-md w-full p-6 shadow-xl space-y-4">
            <div className="flex items-center justify-between border-b pb-3 border-gray-100 dark:border-gray-700">
              <h3 className="font-bold text-base text-gray-800 dark:text-white flex items-center gap-2">
                <Layers size={18} className="text-blue-600" />
                {selectedAgentBreakdown.displayName}님의 인센티브 내역
              </h3>
              <button
                onClick={() => setSelectedAgentBreakdown(null)}
                className="text-gray-500 dark:text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 text-sm font-bold"
              >
                ✕
              </button>
            </div>

            <div className="space-y-2 text-xs">
              <div className="flex justify-between text-gray-500 font-semibold px-1">
                <span>계약 종류</span>
                <span>체결 건수 / 인센티브</span>
              </div>
              <div className="divide-y divide-border border border-gray-200 dark:border-gray-700 rounded-xl overflow-hidden">
                {selectedAgentBreakdown.contractBreakdown.map(b => (
                  <div key={b.typeId} className="p-3 flex justify-between items-center bg-gray-50/50 dark:bg-gray-750">
                    <div>
                      <div className="font-bold text-gray-800 dark:text-gray-200">{b.typeName}</div>
                      <div className="text-xs text-gray-500 dark:text-gray-400">수임료 합계: {b.feeRevenueManwon}만원</div>
                    </div>
                    <div className="text-right">
                      <div className="font-extrabold text-indigo-600 dark:text-indigo-400 text-sm font-mono">
                        ₩ {b.incentiveAmount.toLocaleString()}
                      </div>
                      <div className="text-xs text-gray-500">{b.count}건 체결</div>
                    </div>
                  </div>
                ))}
                {selectedAgentBreakdown.contractBreakdown.length === 0 && (
                  <div className="p-6 text-center text-gray-500 dark:text-gray-400">체결된 계약 내역이 없습니다.</div>
                )}
              </div>
            </div>

            {/* 보너스 구성 안내 */}
            {(selectedAgentBreakdown.slidingBonus > 0 || selectedAgentBreakdown.managerOverridingBonus > 0 || selectedAgentBreakdown.milestoneBonus > 0) && (
              <div className="p-3 bg-gray-50 dark:bg-gray-750 rounded-xl space-y-1.5 text-xs border border-gray-200 dark:border-gray-700">
                <div className="font-bold text-gray-700 dark:text-gray-200 mb-1">수당 상세 구성</div>
                <div className="flex justify-between">
                  <span className="text-gray-500">기본 계약 인센티브:</span>
                  <span className="font-mono font-bold">₩ {selectedAgentBreakdown.baseIncentive.toLocaleString()}원</span>
                </div>
                {selectedAgentBreakdown.slidingBonus > 0 && (
                  <div className="flex justify-between text-emerald-600 dark:text-emerald-400">
                    <span>고성과 구간 추가 보너스:</span>
                    <span className="font-mono font-bold">+₩ {selectedAgentBreakdown.slidingBonus.toLocaleString()}원</span>
                  </div>
                )}
                {selectedAgentBreakdown.milestoneBonus > 0 && (
                  <div className="flex justify-between text-amber-600 dark:text-amber-400">
                    <span>마일스톤 달성 축하금:</span>
                    <span className="font-mono font-bold">+₩ {selectedAgentBreakdown.milestoneBonus.toLocaleString()}원</span>
                  </div>
                )}
                {selectedAgentBreakdown.managerOverridingBonus > 0 && (
                  <div className="flex justify-between text-blue-600 dark:text-blue-400">
                    <span>관리자 팀원 오버라이딩:</span>
                    <span className="font-mono font-bold">+₩ {selectedAgentBreakdown.managerOverridingBonus.toLocaleString()}원</span>
                  </div>
                )}
              </div>
            )}

            <div className="p-3 bg-indigo-50/50 dark:bg-indigo-950/30 rounded-xl flex justify-between items-center font-bold text-sm">
              <span className="text-gray-700 dark:text-gray-300">최종 인센티브 합계</span>
              <span className="text-indigo-600 dark:text-indigo-400 text-base font-black font-mono">
                ₩ {selectedAgentBreakdown.estimatedIncentive.toLocaleString()}
              </span>
            </div>

            <button
              onClick={() => setSelectedAgentBreakdown(null)}
              className="w-full py-2 bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-200 rounded-xl font-bold text-xs cursor-pointer"
            >
              닫기
            </button>
          </div>
        </div>
      )}

      {/* 6. 상담원 개인별 맞춤 인센티브 모달 */}
      {selectedAgentForCustom && (
        <AgentCustomIncentiveModal
          isOpen={Boolean(selectedAgentForCustom)}
          onClose={() => setSelectedAgentForCustom(null)}
          agent={{
            userId: selectedAgentForCustom.userId,
            displayName: selectedAgentForCustom.displayName,
            email: selectedAgentForCustom.email,
            role: selectedAgentForCustom.role,
          }}
          contractTypes={settings.contractTypes}
          teamMembers={teamMembers}
          initialRule={customIncentivesMap[selectedAgentForCustom.userId]}
          onSaved={loadData}
          showToast={showToast}
        />
      )}
    </div>
  );
}
