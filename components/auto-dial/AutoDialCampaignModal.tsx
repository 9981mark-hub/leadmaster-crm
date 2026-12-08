/**
 * components/auto-dial/AutoDialCampaignModal.tsx
 * 관리자 전용 오토콜 캠페인 생성 및 상담원별 목표 콜수 일일 자동 배정 모달
 */
import React, { useState, useMemo, useEffect } from 'react';
import {
  X, PhoneCall, Users, Settings2, Filter,
  CheckCircle2, AlertCircle, RefreshCw, Smartphone,
  Clock, Zap, Check, ChevronRight, Shield
} from 'lucide-react';
import { useToast } from '../../contexts/ToastContext';
import { Case } from '../../types';
import { TeamMember } from '../../services/team';
import {
  createAutoDialCampaign,
  AutoDialCampaign,
  AutoDialCampaignFilter,
  AutoDialCampaignPacing,
  ActiveLockedLeadInfo,
  RecentCallHistoryInfo,
  fetchOrgDncPhoneSet,
  fetchActiveLockedLeads,
  fetchRecentCallHistory,
  fetchAutoDialCampaigns,
  rolloverCampaign,
  isDncStatus,
  planAutoDialAllocation
} from '../../services/autoDialV4Service';
import { LeadSelect } from '../common/LeadSelect';
import { MemberAvatar } from '../common/MemberAvatar';

interface AutoDialCampaignModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess: () => void;
  orgId: string;
  cases: Case[];
  teamMembers: TeamMember[];
  currentUserEmail?: string;
}

export const AutoDialCampaignModal: React.FC<AutoDialCampaignModalProps> = ({
  isOpen,
  onClose,
  onSuccess,
  orgId,
  cases,
  teamMembers,
  currentUserEmail,
}) => {
  const { showToast } = useToast();
  const [isSubmitting, setIsSubmitting] = useState(false);

  // 기본 정보 (KST 오늘 날짜)
  const kstNow = new Date(Date.now() + 9 * 3600 * 1000);
  const todayStr = kstNow.toISOString().slice(0, 10).replace(/-/g, '.');
  const [name, setName] = useState(`[${todayStr}] 오토콜 1차 집중 캠페인`);

  // 타깃 DB 필터
  const [selectedBatches, setSelectedBatches] = useState<string[]>([]);
  const [selectedStatuses, setSelectedStatuses] = useState<string[]>([
    '신규 접수', '신규', '부재 1차', '부재1차', '부재 2차', '부재2차'
  ]);
  const [excludeRecentHours, setExcludeRecentHours] = useState<number>(2);
  const [cooldownPolicy, setCooldownPolicy] = useState<'standard' | 'strict' | 'free'>('standard');
  const [excludeDnc, setExcludeDnc] = useState<boolean>(true);
  // 다른 상담원 담당 리드: 기본 = 담당을 발신 상담원으로 변경, 체크 시 = 캠페인에서 제외 (2026-12-07 대표님 결정 D4)
  const [excludeOthersLeads, setExcludeOthersLeads] = useState<boolean>(false);
  // 미완료 캠페인 이월 처리 방식: 'rollover' = 기존 마감 + 잔여 이월 통합 | 'separate' = 기존 유지 + 비중복 분리 생성
  const [rolloverMode, setRolloverMode] = useState<'rollover' | 'separate'>('rollover');

  // 서버 실시간 보호 데이터 (DNC + 타 캠페인 잠금 + 최근 발신 이력 + 미종료 캠페인)
  const [dncPhones, setDncPhones] = useState<Set<string>>(() => new Set());
  const [activeLockedLeads, setActiveLockedLeads] = useState<ActiveLockedLeadInfo[]>([]);
  const [recentHistory, setRecentHistory] = useState<RecentCallHistoryInfo[]>([]);
  const [unfinishedCampaigns, setUnfinishedCampaigns] = useState<AutoDialCampaign[]>([]);

  useEffect(() => {
    if (!isOpen) return;
    let alive = true;
    Promise.all([
      fetchOrgDncPhoneSet().catch(() => new Set<string>()),
      fetchActiveLockedLeads(orgId).catch(() => [] as ActiveLockedLeadInfo[]),
      fetchRecentCallHistory(orgId, 48).catch(() => [] as RecentCallHistoryInfo[]),
      fetchAutoDialCampaigns(orgId).catch(() => [] as AutoDialCampaign[]),
    ]).then(([dnc, locked, history, camps]) => {
      if (!alive) return;
      setDncPhones(dnc);
      setActiveLockedLeads(locked);
      setRecentHistory(history);
      const activeCamps = camps.filter(c => c.status === 'ready' || c.status === 'running' || c.status === 'paused');
      setUnfinishedCampaigns(activeCamps);
      // 오늘 이미 생성된 캠페인이 있으면 기본 캠페인명에 순번 자동 제안
      const todayCampsCount = camps.filter(c => c.name.includes(todayStr)).length;
      if (todayCampsCount > 0) {
        setName(`[${todayStr}] 오토콜 ${todayCampsCount + 1}차 집중 캠페인`);
      }
    });
    return () => { alive = false; };
  }, [isOpen, orgId, todayStr]);

  // 상담원 배정
  const activeMembers = useMemo(() => {
    return teamMembers.filter(m => m.status === 'active');
  }, [teamMembers]);

  const [selectedAgentIds, setSelectedAgentIds] = useState<string[]>(() => 
    activeMembers.map(m => m.email)
  );
  const [isRoundRobin, setIsRoundRobin] = useState<boolean>(true);
  const [customQuotas, setCustomQuotas] = useState<Record<string, number>>({});

  // 발신 파라미터
  const [pacing, setPacing] = useState<AutoDialCampaignPacing>({
    ringTimeoutSeconds: 20,
    gapSeconds: 4,
    wrapUpLimitSeconds: 10,
    maxRetry: 3,
    retryIntervalMinutes: 120,
    dualSimRotation: true,
    autoSkipWrapUp: true,
    validCallProtectSeconds: 40,
  });

  // 사용 가능한 고유 회차 목록
  const availableBatches = useMemo(() => {
    const set = new Set<string>();
    cases.forEach(c => {
      if ((c as any).batchName) set.add((c as any).batchName);
      else if (c.inflowPath) set.add(c.inflowPath);
    });
    return Array.from(set).filter(Boolean);
  }, [cases]);

  // 실시간 타깃 후보 리드 필터링 (중복 잠금 + 실데이터 쿨타임 + 당일 교차발신 차단)
  const { candidateCases, filterStats } = useMemo(() => {
    const now = Date.now();
    const recentLimitMs = excludeRecentHours * 3600 * 1000;

    // 1) 타 캠페인 잠금 맵 (이월 통합 모드면 기존 미완료 캠페인의 잠금은 해제)
    const lockedCaseIds = new Set<string>();
    const lockedPhones = new Set<string>();
    if (!(unfinishedCampaigns.length > 0 && rolloverMode === 'rollover')) {
      activeLockedLeads.forEach(l => {
        if (l.caseId) lockedCaseIds.add(l.caseId);
        if (l.phoneDigits) lockedPhones.add(l.phoneDigits);
      });
    }

    // 2) 실데이터 최근 발신 이력 맵 (case_id + phone_digits 모두 체크)
    const historyByCase = new Map<string, RecentCallHistoryInfo>();
    const historyByPhone = new Map<string, RecentCallHistoryInfo>();
    recentHistory.forEach(h => {
      if (h.caseId) {
        const prev = historyByCase.get(h.caseId);
        if (!prev || new Date(h.lastCalledAt).getTime() > new Date(prev.lastCalledAt).getTime()) {
          historyByCase.set(h.caseId, h);
        }
      }
      if (h.phoneDigits) {
        const prevP = historyByPhone.get(h.phoneDigits);
        if (!prevP || new Date(h.lastCalledAt).getTime() > new Date(prevP.lastCalledAt).getTime()) {
          historyByPhone.set(h.phoneDigits, h);
        }
      }
    });

    const stats = { dnc: 0, locked: 0, cooldown: 0, crossAgent: 0 };
    const selectedSet = new Set(selectedAgentIds.map(e => e.trim().toLowerCase()));

    const filtered = cases.filter(c => {
      const digits = (c.phone || '').replace(/[^0-9]/g, '');
      if (digits.length < 9) return false;

      // 1. 수신거부/종결 제외
      if (dncPhones.has(digits) || isDncStatus(c.status)) {
        stats.dnc++;
        return false;
      }
      if (excludeDnc && (c.status?.includes('거절') || c.status?.includes('진행불가') || c.status?.includes('종결') || c.status?.includes('결번'))) {
        stats.dnc++;
        return false;
      }

      // 2. 회차/상태 필터
      if (selectedBatches.length > 0) {
        const bName = (c as any).batchName || c.inflowPath || '';
        if (!selectedBatches.includes(bName)) return false;
      }
      if (selectedStatuses.length > 0) {
        const cStatus = c.status || '신규';
        const matches = selectedStatuses.some(st => cStatus.includes(st));
        if (!matches) return false;
      }

      // 3. 타 활성 캠페인 중복 잠금(Queue Lock)
      if (lockedCaseIds.has(c.caseId) || lockedPhones.has(digits)) {
        stats.locked++;
        return false;
      }

      // 4. 실데이터 스팸 방지 쿨타임 & 당일 타 상담원 교차 발신 차단
      const hist = historyByCase.get(c.caseId) || historyByPhone.get(digits);
      if (hist) {
        if (cooldownPolicy === 'strict' && hist.todayCallCount > 0) {
          stats.cooldown++;
          return false;
        }
        if (excludeRecentHours > 0 && hist.lastCalledAt) {
          const lastMs = new Date(hist.lastCalledAt).getTime();
          if (now - lastMs < recentLimitMs) {
            stats.cooldown++;
            return false;
          }
        }
        if (cooldownPolicy === 'standard' && hist.todayCallCount > 0 && hist.calledTodayByAgent) {
          // 오늘 이미 다른 상담원이 발신한 건은: 동일 상담원이 이번 캠페인에 없으면 제외,
          // 있고 여러 명일 때도 타 상담원에게 넘어가지 않도록 아래 배정 시 제어(단, 1명 이상 다른 상담원이 섞이면 교차방지를 위해 본인만 허용)
          const callerEmail = hist.calledTodayByAgent.toLowerCase();
          if (!selectedSet.has(callerEmail)) {
            stats.crossAgent++;
            return false;
          }
          // 오늘 발신자와 리드 현재 담당자가 다른 경우 교차 발신 위험이 있으므로, 선택 인원이 2명 이상이면 제외해 안전 보장
          if (selectedSet.size > 1) {
            const ownerMember = activeMembers.find(m => m.userId === c.assignedUserId);
            if (!ownerMember || ownerMember.email.toLowerCase() !== callerEmail) {
              stats.crossAgent++;
              return false;
            }
          }
        }
      }

      return true;
    });

    return { candidateCases: filtered, filterStats: stats };
  }, [cases, selectedBatches, selectedStatuses, excludeRecentHours, cooldownPolicy, excludeDnc, dncPhones, activeLockedLeads, recentHistory, unfinishedCampaigns.length, rolloverMode, selectedAgentIds, activeMembers]);

  // 상담원별 배정 건수 계산
  const agentQuotas = useMemo(() => {
    const total = candidateCases.length;
    const agentCount = selectedAgentIds.length;
    if (agentCount === 0 || total === 0) return {};

    const result: Record<string, number> = {};
    if (isRoundRobin) {
      const perAgent = Math.floor(total / agentCount);
      const remainder = total % agentCount;
      selectedAgentIds.forEach((id, idx) => {
        result[id] = perAgent + (idx < remainder ? 1 : 0);
      });
    } else {
      selectedAgentIds.forEach(id => {
        result[id] = customQuotas[id] !== undefined ? customQuotas[id] : Math.floor(total / agentCount);
      });
    }
    return result;
  }, [candidateCases.length, selectedAgentIds, isRoundRobin, customQuotas]);

  // 실제 생성과 같은 계산으로 담당 변경·제외 건수 미리보기
  const allocationPreview = useMemo(() => {
    if (selectedAgentIds.length === 0 || candidateCases.length === 0) return null;
    const allocs = selectedAgentIds.map(email => {
      const m = activeMembers.find(x => x.email === email);
      return { agentId: email, agentName: m?.displayName || email, targetCount: agentQuotas[email] || 0, agentUserId: m?.userId };
    });
    return planAutoDialAllocation(candidateCases, allocs, (i) => allocs[i].targetCount, excludeOthersLeads ? 'exclude_others' : 'reassign');
  }, [candidateCases, selectedAgentIds, activeMembers, agentQuotas, excludeOthersLeads]);

  if (!isOpen) return null;

  const handleToggleAgent = (email: string) => {
    setSelectedAgentIds(prev =>
      prev.includes(email) ? prev.filter(e => e !== email) : [...prev, email]
    );
  };

  const handleBatchToggle = (bName: string) => {
    setSelectedBatches(prev =>
      prev.includes(bName) ? prev.filter(b => b !== bName) : [...prev, bName]
    );
  };

  const handleStatusToggle = (status: string) => {
    setSelectedStatuses(prev =>
      prev.includes(status) ? prev.filter(s => s !== status) : [...prev, status]
    );
  };

  const handleSubmit = async () => {
    if (!name.trim()) {
      showToast('캠페인 이름을 입력해주세요.', 'warning');
      return;
    }
    if (selectedAgentIds.length === 0) {
      showToast('최소 1명 이상의 상담원을 배정해야 합니다.', 'warning');
      return;
    }
    if (candidateCases.length === 0) {
      showToast('선택한 조건에 일치하는 대상 리드가 없습니다.', 'warning');
      return;
    }

    setIsSubmitting(true);
    try {
      // 미완료 캠페인 이월 통합 선택 시 기존 미완료 캠페인들을 먼저 마감 처리
      let rolledOverCount = 0;
      if (unfinishedCampaigns.length > 0 && rolloverMode === 'rollover') {
        for (const oldCamp of unfinishedCampaigns) {
          const ids = await rolloverCampaign(oldCamp.id);
          rolledOverCount += ids.length;
        }
      }

      const allocations = selectedAgentIds.map(email => {
        const member = activeMembers.find(m => m.email === email);
        return {
          agentId: email,
          agentName: member?.displayName || email.split('@')[0],
          targetCount: agentQuotas[email] || 0,
          agentUserId: member?.userId,
        };
      });

      const res = await createAutoDialCampaign({
        orgId,
        name: name.trim(),
        createdBy: currentUserEmail || 'admin',
        filter: {
          batchIds: selectedBatches,
          statuses: selectedStatuses,
          excludeRecentHours,
          excludeDnc,
          cooldownPolicy,
        },
        pacing,
        allocations,
        candidateCases,
        assignMode: excludeOthersLeads ? 'exclude_others' : 'reassign',
      });

      showToast(
        `캠페인이 생성되었습니다! (총 ${res.totalAssigned}건 배정` +
        (rolledOverCount > 0 ? ` · 기존 미발신 ${rolledOverCount}건 이월 통합` : '') +
        (res.reassignedCount > 0 ? ` · ${res.reassignedCount}건 담당을 발신 상담원으로 변경` : '') +
        (res.excludedCount > 0 ? ` · 다른 상담원 담당 ${res.excludedCount}건 제외` : '') + ')',
        'success'
      );
      onSuccess();
      onClose();
    } catch (err: any) {
      console.error('[AutoDialCampaignModal] Creation error:', err);
      showToast(err.message || '캠페인 생성에 실패했습니다.', 'error');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-5 bg-background/80 backdrop-blur-xs animate-in fade-in duration-200 overflow-y-auto">
      <div className="relative w-full max-w-4xl max-h-[88vh] my-auto flex flex-col rounded-2xl bg-card border border-border shadow-2xl overflow-hidden text-card-foreground">
        {/* 헤더 */}
        <div className="flex items-center justify-between p-4 sm:p-5 border-b border-border bg-card shrink-0">
          <div className="flex items-center gap-3">
            <div className="p-2.5 bg-primary/10 text-primary border border-primary/20 rounded-xl shadow-2xs shrink-0">
              <PhoneCall size={20} />
            </div>
            <div>
              <h2 className="text-base font-bold text-foreground flex items-center gap-2">
                차세대 오토콜 캠페인 생성 & 일일 자동 배정
                <span className="text-2xs px-2.5 py-0.5 rounded-full font-semibold font-mono bg-primary/10 text-primary border border-primary/20">
                  v4.0
                </span>
              </h2>
              <p className="text-xs text-muted-foreground mt-0.5">
                상담원의 고민 없는 연속 발신을 위해 관리자가 오늘 투입할 DB와 목표 콜수를 일괄 배정합니다.
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 text-muted-foreground hover:text-foreground rounded-lg hover:bg-muted transition-colors cursor-pointer"
            title="창 닫기"
          >
            <X size={18} />
          </button>
        </div>

        {/* 본문 스크롤 영역 */}
        <div className="flex-1 overflow-y-auto p-5 sm:p-6 space-y-6 custom-scrollbar text-xs">
          {/* 0. 미완료 캠페인 감지 & 이월 안내 배너 */}
          {unfinishedCampaigns.length > 0 && (
            <div className="p-4 rounded-2xl bg-amber-50/80 dark:bg-amber-950/30 border border-amber-300/60 dark:border-amber-700/50 space-y-2.5">
              <div className="flex items-start gap-2.5">
                <AlertCircle size={16} className="text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                <div className="space-y-1">
                  <p className="text-xs font-bold text-foreground">
                    아직 완료되지 않은 기존 캠페인이 {unfinishedCampaigns.length}건 있습니다
                    <span className="ml-1.5 font-normal text-muted-foreground">
                      ({unfinishedCampaigns.map(c => `${c.name} ${c.completedLeads}/${c.totalLeads}`).join(', ')})
                    </span>
                  </p>
                  <div className="flex flex-wrap gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => setRolloverMode('rollover')}
                      className={`px-3 py-1.5 rounded-lg border text-xs font-semibold transition-all cursor-pointer ${
                        rolloverMode === 'rollover'
                          ? 'bg-primary text-primary-foreground border-primary shadow-2xs'
                          : 'bg-card text-muted-foreground border-border hover:text-foreground'
                      }`}
                    >
                      ✓ 기존 캠페인 마감 + 잔여 DB 이월 통합 (추천)
                    </button>
                    <button
                      type="button"
                      onClick={() => setRolloverMode('separate')}
                      className={`px-3 py-1.5 rounded-lg border text-xs font-semibold transition-all cursor-pointer ${
                        rolloverMode === 'separate'
                          ? 'bg-primary text-primary-foreground border-primary shadow-2xs'
                          : 'bg-card text-muted-foreground border-border hover:text-foreground'
                      }`}
                    >
                      기존 유지 + 겹치지 않는 DB로 별도 생성
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* 1. 캠페인 기본명 */}
          <div>
            <label className="block text-xs font-semibold text-foreground uppercase tracking-wider mb-2">
              1. 캠페인 명칭
            </label>
            <input
              type="text"
              value={name}
              onChange={e => setName(e.target.value)}
              placeholder="예: [2026.11.12 오전] 신규 개인회생 1차 콜 캠페인"
              className="w-full px-4 py-2.5 bg-card border border-border rounded-xl text-sm font-semibold text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-primary font-mono"
            />
          </div>

          {/* 2. 대상 리드 필터링 & 추출 미리보기 */}
          <div className="p-5 sm:p-6 bg-muted/30 rounded-2xl border border-border space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-1">
              <span className="text-xs font-semibold text-foreground uppercase tracking-wider flex items-center gap-1.5">
                <Filter size={14} className="text-primary" />
                2. 타깃 리드 필터링 (Target DB)
              </span>
              <div className="flex items-center gap-2 flex-wrap">
                {(filterStats.locked > 0 || filterStats.cooldown > 0 || filterStats.crossAgent > 0 || filterStats.dnc > 0) && (
                  <span className="text-[11px] font-mono text-muted-foreground">
                    제외: 타캠페인 {filterStats.locked} · 쿨타임 {filterStats.cooldown} · 교차발신 {filterStats.crossAgent} · DNC/종결 {filterStats.dnc}
                  </span>
                )}
                <span className="text-xs font-semibold font-mono px-3 py-1 bg-primary/10 text-primary border border-primary/20 rounded-full shadow-2xs">
                  추출 대상: 총 {candidateCases.length.toLocaleString()}건
                </span>
              </div>
            </div>

            {/* 상태 선택 */}
            <div className="space-y-2.5">
              <span className="text-xs font-medium text-muted-foreground block">
                포함할 고객 상태:
              </span>
              <div className="flex flex-wrap gap-2">
                {[
                  { id: '신규 접수', label: '신규 접수 (미처리)' },
                  { id: '부재 1차', label: '부재 1차' },
                  { id: '부재 2차', label: '부재 2차' },
                  { id: '재통화', label: '재통화 요망' },
                  { id: '간편콜', label: '간편콜 인입' },
                ].map(st => {
                  const active = selectedStatuses.includes(st.id);
                  return (
                    <button
                      key={st.id}
                      type="button"
                      onClick={() => handleStatusToggle(st.id)}
                      className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition-all cursor-pointer ${
                        active
                          ? 'bg-primary text-primary-foreground border-primary shadow-2xs'
                          : 'bg-card text-muted-foreground border-border hover:text-foreground hover:bg-muted'
                      }`}
                    >
                      {active && <Check size={12} className="inline mr-1" />}
                      {st.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* 회차 선택 */}
            {availableBatches.length > 0 && (
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-medium text-muted-foreground">
                    대상 회차 (선택 안 할 시 전체 회차):
                  </span>
                  {selectedBatches.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setSelectedBatches([])}
                      className="text-xs text-primary hover:underline font-mono cursor-pointer"
                    >
                      전체 회차로 초기화
                    </button>
                  )}
                </div>
                <div className="flex flex-wrap gap-1.5 max-h-28 overflow-y-auto p-1 custom-scrollbar">
                  {availableBatches.map(bName => {
                    const active = selectedBatches.includes(bName);
                    return (
                      <button
                        key={bName}
                        type="button"
                        onClick={() => handleBatchToggle(bName)}
                        className={`px-2.5 py-1 rounded-md text-xs border transition-all font-mono cursor-pointer ${
                          active
                            ? 'bg-primary text-primary-foreground border-primary font-bold shadow-2xs'
                            : 'bg-card text-muted-foreground border-border hover:text-foreground hover:bg-muted'
                        }`}
                      >
                        {bName}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* 스팸 방지 쿨타임 & 제외 조건 */}
            <div className="pt-4 mt-1 border-t border-border space-y-3 text-xs text-muted-foreground">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-semibold text-foreground mr-1">스팸 방지 보호:</span>
                {([
                  { id: 'standard', label: '표준 (당일 타 상담원 교차 차단 + 쿨타임)' },
                  { id: 'strict', label: '엄격 (오늘 발신 건 전부 제외)' },
                  { id: 'free', label: '자유 (시간 쿨타임만 적용)' },
                ] as const).map(opt => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setCooldownPolicy(opt.id)}
                    className={`px-2.5 py-1 rounded-md border text-[11px] font-semibold transition-all cursor-pointer ${
                      cooldownPolicy === opt.id
                        ? 'bg-primary text-primary-foreground border-primary'
                        : 'bg-card text-muted-foreground border-border hover:text-foreground'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
              <div className="flex flex-wrap items-center gap-6">
              <label className="flex items-center gap-2 cursor-pointer select-none hover:text-foreground transition-colors py-0.5">
                <input
                  type="checkbox"
                  checked={excludeRecentHours > 0}
                  onChange={e => setExcludeRecentHours(e.target.checked ? 2 : 0)}
                  className="rounded text-primary accent-primary cursor-pointer"
                />
                <span>최근 2시간 이내 통화 시도 건 제외</span>
              </label>

              <label className="flex items-center gap-2 cursor-pointer select-none hover:text-foreground transition-colors py-0.5">
                <input
                  type="checkbox"
                  checked={excludeDnc}
                  onChange={e => setExcludeDnc(e.target.checked)}
                  className="rounded text-primary accent-primary cursor-pointer"
                />
                <span>수신거부(DNC) 및 종결 리드 제외</span>
              </label>

              <label className="flex items-center gap-2 cursor-pointer select-none hover:text-foreground transition-colors py-0.5">
                <input
                  type="checkbox"
                  checked={excludeOthersLeads}
                  onChange={e => setExcludeOthersLeads(e.target.checked)}
                  className="rounded text-primary accent-primary cursor-pointer"
                />
                <span>다른 상담원 담당 리드 제외 (본인 담당 + 미배정 리드만)</span>
              </label>
              </div>
            </div>
          </div>

          {/* 3. 상담원별 배정 & 목표 콜수 (Allocation Engine) */}
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-foreground uppercase tracking-wider flex items-center gap-1.5">
                <Users size={14} className="text-primary" />
                3. 상담원 배정 & 일일 목표 콜수 (Agent Allocation)
              </span>
              <div className="flex items-center gap-1 bg-muted/50 p-1 rounded-lg border border-border text-xs">
                <button
                  type="button"
                  onClick={() => setIsRoundRobin(true)}
                  className={`px-3 py-1 rounded-md font-semibold transition-all ${
                    isRoundRobin ? 'bg-card text-primary shadow-2xs' : 'text-muted-foreground hover:text-foreground'
                  }`}
                >
                  🔄 균등 분배 (Round-Robin)
                </button>
                <button
                  type="button"
                  onClick={() => setIsRoundRobin(false)}
                  className={`px-3 py-1 rounded-md font-semibold transition-all ${
                    !isRoundRobin ? 'bg-card text-primary shadow-2xs' : 'text-muted-foreground hover:text-foreground'
                  }`}
                >
                  🎯 차등 목표 지정
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3">
              {activeMembers.map(member => {
                const isSelected = selectedAgentIds.includes(member.email);
                const quota = agentQuotas[member.email] || 0;

                return (
                  <div
                    key={member.userId}
                    onClick={() => handleToggleAgent(member.email)}
                    className={`p-3.5 rounded-xl border cursor-pointer transition-all ${
                      isSelected
                        ? 'bg-card border-primary/50 ring-1 ring-primary/20 text-foreground shadow-2xs'
                        : 'bg-card border-border opacity-50 text-muted-foreground hover:opacity-80'
                    }`}
                  >
                    <div className="flex items-center justify-between mb-2">
                      <div className="flex items-center gap-2">
                        <div
                          className={`w-4 h-4 rounded border flex items-center justify-center ${
                            isSelected
                              ? 'bg-primary border-primary text-primary-foreground'
                              : 'border-border'
                          }`}
                        >
                          {isSelected && <Check size={12} />}
                        </div>
                        <MemberAvatar src={member.avatarUrl} name={member.displayName} size="sm" />
                        <span className="font-semibold text-sm text-foreground">
                          {member.displayName}
                        </span>
                      </div>
                      <span className="text-xs text-muted-foreground font-mono">
                        {member.role}
                      </span>
                    </div>

                    <div className="flex items-center justify-between text-xs mt-2 pt-2 border-t border-border">
                      <span className="text-muted-foreground">배정 예정 콜수:</span>
                      {isRoundRobin ? (
                        <span className="font-semibold text-primary font-mono text-sm">
                          {isSelected ? `${quota} 콜` : '-'}
                        </span>
                      ) : (
                        <input
                          type="number"
                          value={customQuotas[member.email] ?? quota}
                          onClick={e => e.stopPropagation()}
                          onChange={e => {
                            const val = parseInt(e.target.value, 10) || 0;
                            setCustomQuotas(prev => ({ ...prev, [member.email]: val }));
                          }}
                          disabled={!isSelected}
                          className="w-20 px-2 py-1 text-right font-mono font-semibold bg-muted/40 border border-border rounded text-xs text-foreground"
                        />
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* 4. 오토콜 발신 속도 및 강제성 파라미터 (Pacing & Wrap-up) */}
          <div className="p-5 sm:p-6 bg-muted/30 rounded-2xl border border-border space-y-5">
            <span className="text-xs font-semibold text-foreground uppercase tracking-wider flex items-center gap-1.5 pb-1">
              <Zap size={14} className="text-primary" />
              4. 발신 속도 및 강제성 통제 (Pacing & Zero-Click Settings)
            </span>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              {/* 링 타임아웃 */}
              <div className="bg-card p-3.5 rounded-xl border border-border">
                <span className="text-xs font-semibold text-muted-foreground flex items-center gap-1 mb-1.5">
                  <Clock size={13} className="text-primary" />
                  신호 대기 (Ring Limit)
                </span>
                <LeadSelect
                  value={pacing.ringTimeoutSeconds}
                  onChange={e => setPacing(prev => ({ ...prev, ringTimeoutSeconds: parseInt(e.target.value, 10) }))}
                  className="w-full text-xs font-bold p-2 bg-muted/40 border border-border rounded-lg text-foreground font-mono"
                >
                  <option value={15}>15초 (초고속 부재 판정)</option>
                  <option value={20}>20초 (추천 표준)</option>
                  <option value={25}>25초 (여유 대기)</option>
                  <option value={30}>30초</option>
                </LeadSelect>
                <p className="text-xs text-muted-foreground mt-1">20초 경과 시 자동 부재 처리</p>
              </div>

              {/* 휴식 갭 */}
              <div className="bg-card p-3.5 rounded-xl border border-border">
                <span className="text-xs font-semibold text-muted-foreground flex items-center gap-1 mb-1.5">
                  <Clock size={13} className="text-primary" />
                  콜 간격 휴식 (Gap)
                </span>
                <LeadSelect
                  value={pacing.gapSeconds}
                  onChange={e => setPacing(prev => ({ ...prev, gapSeconds: parseInt(e.target.value, 10) }))}
                  className="w-full text-xs font-bold p-2 bg-muted/40 border border-border rounded-lg text-foreground font-mono"
                >
                  <option value={3}>3초 (초밀착 연속)</option>
                  <option value={4}>4초 (추천 표준)</option>
                  <option value={6}>6초</option>
                  <option value={10}>10초</option>
                </LeadSelect>
                <p className="text-xs text-muted-foreground mt-1">결과 저장 후 다음 발신 대기</p>
              </div>

              {/* 후처리 제한시간 */}
              <div className="bg-card p-3.5 rounded-xl border border-border">
                <span className="text-xs font-semibold text-muted-foreground flex items-center gap-1 mb-1.5">
                  <Clock size={13} className="text-primary" />
                  후처리 제한 (Wrap-up)
                </span>
                <LeadSelect
                  value={pacing.wrapUpLimitSeconds}
                  onChange={e => setPacing(prev => ({ ...prev, wrapUpLimitSeconds: parseInt(e.target.value, 10) }))}
                  className="w-full text-xs font-bold p-2 bg-muted/40 border border-border rounded-lg text-foreground font-mono"
                >
                  <option value={7}>7초 (초단축)</option>
                  <option value={10}>10초 (추천 표준)</option>
                  <option value={15}>15초</option>
                  <option value={20}>20초</option>
                </LeadSelect>
                <p className="text-xs text-muted-foreground mt-1">통화 종료 후 카운트다운</p>
              </div>
            </div>

            {/* 유효 상담 자동 보호 기준 시간 (회사별 20초 ~ 120초 설정) */}
            <div className="bg-card p-3.5 rounded-xl border border-border flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <span className="text-xs font-semibold text-foreground flex items-center gap-1.5">
                  <Shield size={13} className="text-primary" />
                  유효 상담 자동 보호 (카운트다운 일시정지 기준)
                </span>
                <p className="text-xs text-muted-foreground mt-0.5">
                  설정한 시간 이상 통화한 경우, AI 요약 확인·로펌 전달 중 다음 번호로 넘어가지 않도록 자동 일시정지합니다.
                </p>
              </div>
              <LeadSelect
                value={pacing.validCallProtectSeconds ?? 40}
                onChange={e => setPacing(prev => ({ ...prev, validCallProtectSeconds: parseInt(e.target.value, 10) }))}
                className="w-full sm:w-44 text-xs font-bold p-2 bg-muted/40 border border-border rounded-lg text-foreground font-mono shrink-0"
              >
                {[20, 30, 40, 50, 60, 70, 80, 90, 100, 110, 120].map(sec => (
                  <option key={sec} value={sec}>
                    {sec}초 이상 통화 시 보호{sec === 40 ? ' (기본)' : ''}
                  </option>
                ))}
                <option value={0}>사용 안 함 (항상 카운트다운)</option>
              </LeadSelect>
            </div>

            {/* 핵심 스위치: 듀얼 SIM & 강제 발신 */}
            <div className="pt-4 mt-1 border-t border-border grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
              <label className="flex items-start gap-2.5 cursor-pointer select-none bg-card p-3 rounded-xl border border-border">
                <input
                  type="checkbox"
                  checked={pacing.dualSimRotation}
                  onChange={e => setPacing(prev => ({ ...prev, dualSimRotation: e.target.checked }))}
                  className="rounded text-primary accent-primary mt-0.5"
                />
                <div>
                  <span className="font-semibold text-foreground flex items-center gap-1">
                    <Smartphone size={13} className="text-primary" />
                    듀얼 SIM 스마트 교차 발신 (SIM1 ↔ SIM2)
                  </span>
                  <p className="text-xs text-muted-foreground mt-0.5">
                    통신사 일일 발신 한도(500콜) 및 스팸 제재를 방어하기 위해 2개 유심으로 번갈아 발신합니다.
                  </p>
                </div>
              </label>

              <label className="flex items-start gap-2.5 cursor-pointer select-none bg-card p-3 rounded-xl border border-border">
                <input
                  type="checkbox"
                  checked={pacing.autoSkipWrapUp}
                  onChange={e => setPacing(prev => ({ ...prev, autoSkipWrapUp: e.target.checked }))}
                  className="rounded text-primary accent-primary mt-0.5"
                />
                <div>
                  <span className="font-semibold text-foreground flex items-center gap-1">
                    <Zap size={13} className="text-primary" />
                    후처리 제한시간 만료 시 강제 다음 콜 발신
                  </span>
                  <p className="text-xs text-muted-foreground mt-0.5">
                    상담원이 멍때리거나 자리를 비우지 않도록 카운트다운 종료 시 기본값 저장 후 다음 콜로 강제 진행합니다.
                  </p>
                </div>
              </label>
            </div>
          </div>
        </div>

        {/* 푸터 액션 버튼 */}
        <div className="p-4 bg-card border-t border-border flex items-center justify-between shrink-0">
          <div className="text-xs text-muted-foreground font-mono">
            총 <span className="font-bold text-primary">{candidateCases.length}건</span>의 리드를{' '}
            <span className="font-bold text-foreground">{selectedAgentIds.length}명</span>의 상담원에게
            배정합니다.
            {allocationPreview && (allocationPreview.reassignCount > 0 || allocationPreview.excludedCount > 0 || allocationPreview.overflowCount > 0) && (
              <div className="mt-1 font-sans text-2xs leading-relaxed">
                {allocationPreview.reassignCount > 0 && (
                  <span className="text-amber-600 dark:text-amber-400 font-semibold">
                    {allocationPreview.reassignCount}건은 담당이 발신 상담원으로 바뀝니다
                    {allocationPreview.fromOthersCount > 0 ? ` (다른 상담원 담당 ${allocationPreview.fromOthersCount}건 포함)` : ' (미배정 리드)'}.{' '}
                  </span>
                )}
                {allocationPreview.excludedCount > 0 && <span>다른 상담원 담당 {allocationPreview.excludedCount}건은 제외됩니다. </span>}
                {allocationPreview.overflowCount > 0 && <span>목표 콜수를 넘는 {allocationPreview.overflowCount}건은 이번 캠페인에서 빠집니다.</span>}
              </div>
            )}
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              disabled={isSubmitting}
              className="px-4 py-2.5 text-xs font-bold text-foreground bg-secondary hover:bg-muted border border-border rounded-xl transition-colors cursor-pointer shadow-2xs"
            >
              취소 / 닫기
            </button>
            <button
              type="button"
              onClick={handleSubmit}
              disabled={isSubmitting || candidateCases.length === 0 || selectedAgentIds.length === 0}
              className="px-5 py-2.5 bg-primary hover:bg-primary/90 text-primary-foreground rounded-xl text-xs font-bold shadow-2xs flex items-center gap-2 disabled:opacity-50 transition-all cursor-pointer"
            >
              {isSubmitting ? (
                <>
                  <RefreshCw size={14} className="animate-spin" />
                  캠페인 배정 생성중...
                </>
              ) : (
                <>
                  <PhoneCall size={14} />
                  캠페인 생성 & 오토콜 큐 일괄 배정
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

export default AutoDialCampaignModal;
