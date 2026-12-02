/**
 * components/settlement/PartnerSettlementOverviewTab.tsx
 * 거래처(법무법인/법률사무소)별 정산 관제 탭
 * - 거래처마다 정산 받을 금액, 정산 주기/시기(D-Day), 건수 실시간 표시
 * - 미수금 및 입금 지연(연체) 경고
 * - 텔레그램/카톡 전송용 정산서 텍스트 원클릭 복사 및 엑셀 내보내기
 */
import React, { useState, useMemo } from 'react';
import {
  Building, Calendar, Clock, DollarSign, AlertTriangle,
  CheckCircle2, Copy, Check, Download, Search, ChevronRight,
  Filter, FileText, ArrowUpRight, PlayCircle
} from 'lucide-react';
import { useToast } from '../../contexts/ToastContext';
import { PartnerSettlementCardItem, computePartnerSettlementCards } from '../../services/settlementMasterService';
import { exportToExcel } from '../../utils/xlsxExport';
import { Partner, Case, SettlementBatch } from '../../types';
import { Collection } from '../../utils/settlement';
import SettlementPipelineModal from './SettlementPipelineModal';

interface PartnerSettlementOverviewTabProps {
  partnerCards?: PartnerSettlementCardItem[];
  partners?: Partner[];
  cases?: Case[];
  collections?: Collection[];
  batches?: SettlementBatch[];
  onSelectPartner?: (partnerId: string) => void;
  onOpenPolicyModal?: () => void;
  onUpdateBatch?: (batchId: string, updates: Partial<SettlementBatch>) => Promise<void>;
  onGenerateBatch?: (partnerId: string, startDate: Date) => Promise<SettlementBatch | void>;
  onRefreshBatch?: (batchId: string) => Promise<void>;
}

export const PartnerSettlementOverviewTab: React.FC<PartnerSettlementOverviewTabProps> = ({
  partnerCards = [],
  partners = [],
  cases = [],
  collections,
  batches = [],
  onSelectPartner,
  onOpenPolicyModal,
  onUpdateBatch,
  onGenerateBatch,
  onRefreshBatch,
}) => {
  const { showToast } = useToast();
  const [searchTerm, setSearchTerm] = useState('');
  const [cycleFilter, setCycleFilter] = useState<'all' | 'weekly' | 'monthly'>('all');
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // 파이프라인 모달용 선택 거래처 state
  const [pipelinePartner, setPipelinePartner] = useState<Partner | null>(null);

  // partnerCards가 직접 주어지지 않고 partners/cases가 주어진 경우 자동 계산
  const effectiveCards = useMemo(() => {
    if (Array.isArray(partnerCards) && partnerCards.length > 0) return partnerCards;
    if (Array.isArray(partners) && Array.isArray(cases) && partners.length > 0) {
      return computePartnerSettlementCards(partners, cases, collections || []);
    }
    return Array.isArray(partnerCards) ? partnerCards : [];
  }, [partnerCards, partners, cases, collections]);

  // 상단 집계 지표
  const totals = useMemo(() => {
    const cards = effectiveCards || [];
    return {
      partnerCount: cards.length,
      billedWon: cards.reduce((s, c) => s + (c.billedCommissionWon || 0), 0),
      collectedWon: cards.reduce((s, c) => s + (c.collectedCommissionWon || 0), 0),
      outstandingWon: cards.reduce((s, c) => s + (c.outstandingWon || 0), 0),
      overdueWon: cards.reduce((s, c) => s + (c.overdueWon || 0), 0),
      dueSoonWon: cards.reduce((s, c) => s + (c.dueSoonWon || 0), 0),
      totalCases: cards.reduce((s, c) => s + (c.caseCount || 0), 0),
    };
  }, [effectiveCards]);

  const collectionRate = totals.billedWon > 0
    ? Math.round((totals.collectedWon / totals.billedWon) * 100)
    : 0;

  // 필터링된 카드 목록
  const filteredCards = useMemo(() => {
    const cards = effectiveCards || [];
    return cards.filter(c => {
      if (searchTerm && !c.partnerName.toLowerCase().includes(searchTerm.toLowerCase())) {
        return false;
      }
      if (cycleFilter === 'weekly' && !c.settlementCycleDisplay.includes('매주')) return false;
      if (cycleFilter === 'monthly' && c.settlementCycleDisplay.includes('매주')) return false;
      return true;
    });
  }, [effectiveCards, searchTerm, cycleFilter]);

  // 텔레그램 / 카카오톡 전송용 포맷 텍스트 복사
  const handleCopyStatement = (card: PartnerSettlementCardItem) => {
    const today = new Date().toLocaleDateString('ko-KR');
    const text = `[리드마스터 정산 청구서]
■ 거래처: ${card.partnerName}
■ 기준일: ${today}
■ 정산 주기: ${card.settlementCycleDisplay} (다음 정산일: ${card.nextSettlementDate})
-----------------------------
- 총 수임 완료: ${card.caseCount}건
- 총 수임금액: ₩${(card.totalContractFeeWon / 10000).toLocaleString()}만원
- 청구 수수료: ₩${(card.billedCommissionWon / 10000).toLocaleString()}만원
- 입금 확인액: ₩${(card.collectedCommissionWon / 10000).toLocaleString()}만원
- 미수 잔액: ₩${(card.outstandingWon / 10000).toLocaleString()}만원
-----------------------------
확인 후 입금 부탁드립니다. 감사합니다.`;

    navigator.clipboard.writeText(text);
    setCopiedId(card.partnerId);
    showToast(`${card.partnerName} 정산서가 클립보드에 복사되었습니다!`, 'success');
    setTimeout(() => setCopiedId(null), 2000);
  };

  // 엑셀 다운로드
  const handleExportExcel = () => {
    const cards = effectiveCards || [];
    const rows = cards.map(c => ({
      '거래처명': c.partnerName,
      '정산 주기': c.settlementCycleDisplay,
      '다음 정산일': c.nextSettlementDate,
      'D-Day': c.dDay === 0 ? '당일' : c.dDay > 0 ? `D-${c.dDay}` : `연체 ${Math.abs(c.dDay)}일`,
      '대상 건수': c.caseCount,
      '총 수임금액(원)': c.totalContractFeeWon,
      '청구 수수료(원)': c.billedCommissionWon,
      '입금 확인액(원)': c.collectedCommissionWon,
      '미수금 잔액(원)': c.outstandingWon,
      '연체 금액(원)': c.overdueWon,
    }));
    exportToExcel(`거래처별_수수료_정산현황_${new Date().toISOString().slice(0, 10)}`, rows);
    showToast('엑셀 다운로드가 완료되었습니다.', 'success');
  };

  return (
    <div className="space-y-6">
      {/* 1. 상단 총괄 지표 카드 */}
      <div className="grid grid-cols-2 md:grid-cols-5 gap-3.5">
        {/* 총 청구 수수료 */}
        <div className="bg-card text-card-foreground p-5 rounded-xl border border-border shadow-xs flex flex-col justify-between card-interactive hover:border-primary/40 transition-all">
          <div className="flex items-center justify-between text-xs text-muted-foreground font-medium mb-1.5">
            <span>총 청구 수수료 (매출)</span>
            <span className="text-[11px] px-2 py-0.5 rounded-full font-semibold bg-muted text-muted-foreground border border-border">매출</span>
          </div>
          <div className="flex items-baseline gap-1.5">
            <span className="text-2xl font-bold text-foreground font-mono tabular-nums">
              ₩ {(totals.billedWon / 10000).toLocaleString()}
            </span>
            <span className="text-xs font-semibold text-muted-foreground">만원</span>
          </div>
          <div className="mt-2.5 text-xs text-muted-foreground font-normal">
            총 {totals.totalCases.toLocaleString()}건 수임 분배
          </div>
        </div>

        {/* 입금 확인액 */}
        <div className="bg-card text-card-foreground p-5 rounded-xl border border-border shadow-xs flex flex-col justify-between card-interactive hover:border-primary/40 transition-all">
          <div className="flex items-center justify-between text-xs text-muted-foreground font-medium mb-1.5">
            <span>입금 확인 (완료)</span>
            <span className="text-[11px] px-2 py-0.5 rounded-full font-semibold bg-primary/10 text-primary border border-primary/20 flex items-center gap-1">
              <CheckCircle2 size={12} strokeWidth={1.75} /> 완료
            </span>
          </div>
          <div className="flex items-baseline gap-1.5">
            <span className="text-2xl font-bold text-foreground font-mono tabular-nums">
              ₩ {(totals.collectedWon / 10000).toLocaleString()}
            </span>
            <span className="text-xs font-semibold text-muted-foreground">만원</span>
          </div>
          <div className="w-full bg-muted h-1.5 rounded-full mt-2.5 overflow-hidden">
            <div
              className="bg-primary h-1.5 rounded-full meter-smooth"
              style={{ width: `${collectionRate}%` }}
            />
          </div>
        </div>

        {/* 남은 미수금 */}
        <div className="bg-card text-card-foreground p-4 sm:p-5 rounded-xl border border-border shadow-xs flex flex-col justify-between card-interactive hover:border-primary/40 transition-all">
          <div className="flex items-center justify-between gap-1 text-xs text-muted-foreground font-medium mb-1.5">
            <span className="truncate">
              <span className="sm:hidden">남은 미수금</span>
              <span className="hidden sm:inline">남은 미수금 (받을 돈)</span>
            </span>
            <span className="text-[11px] px-2 py-0.5 rounded-full font-semibold bg-muted text-muted-foreground border border-border flex items-center gap-1 whitespace-nowrap shrink-0">
              <Clock size={12} strokeWidth={1.75} /> 미수
            </span>
          </div>
          <div className="flex items-baseline gap-1.5">
            <span className="text-xl sm:text-2xl font-bold text-foreground font-mono tabular-nums whitespace-nowrap">
              ₩ {(totals.outstandingWon / 10000).toLocaleString()}
            </span>
            <span className="text-xs font-semibold text-muted-foreground whitespace-nowrap">만원</span>
          </div>
          <div className="mt-2.5 text-xs text-muted-foreground font-normal whitespace-nowrap">
            7일 내 도래: ₩ {(totals.dueSoonWon / 10000).toLocaleString()} 만원
          </div>
        </div>

        {/* 기한 초과 연체금 */}
        <div className="bg-card text-card-foreground p-4 sm:p-5 rounded-xl border border-border shadow-xs flex flex-col justify-between card-interactive hover:border-primary/40 transition-all">
          <div className="flex items-center justify-between gap-1 text-xs text-muted-foreground font-medium mb-1.5">
            <span className="truncate">
              <span className="sm:hidden">기한 초과 연체</span>
              <span className="hidden sm:inline">입금 기한 지난 연체</span>
            </span>
            <span className={`text-[11px] px-2 py-0.5 rounded-full font-semibold flex items-center gap-1 whitespace-nowrap shrink-0 ${totals.overdueWon > 0 ? 'bg-red-500/15 text-red-600 dark:text-red-300 border border-red-500/30' : 'bg-muted text-muted-foreground border border-border'}`}>
              <AlertTriangle size={12} strokeWidth={1.75} /> {totals.overdueWon > 0 ? '연체' : '정상'}
            </span>
          </div>
          <div className="flex items-baseline gap-1.5">
            <span className={`text-xl sm:text-2xl font-bold font-mono tabular-nums whitespace-nowrap ${totals.overdueWon > 0 ? 'text-red-500 dark:text-red-400' : 'text-foreground'}`}>
              ₩ {(totals.overdueWon / 10000).toLocaleString()}
            </span>
            <span className="text-xs font-semibold text-muted-foreground whitespace-nowrap">만원</span>
          </div>
          <div className="mt-2.5 text-xs text-muted-foreground font-normal whitespace-nowrap">
            {totals.overdueWon > 0 ? '⚠️ 즉시 확인 필요' : '정상 수금 관리중'}
          </div>
        </div>

        {/* 총 파트너 거래처 */}
        <div className="bg-card text-card-foreground p-4 sm:p-5 rounded-xl border border-border shadow-xs flex flex-col justify-between card-interactive hover:border-primary/40 transition-all">
          <div className="flex items-center justify-between gap-1 text-xs text-muted-foreground font-medium mb-1.5">
            <span className="truncate">제휴 법무법인</span>
            <span className="text-[11px] px-2 py-0.5 rounded-full font-semibold bg-primary/10 text-primary border border-primary/20 whitespace-nowrap shrink-0">제휴처</span>
          </div>
          <div className="flex items-baseline gap-1.5">
            <span className="text-xl sm:text-2xl font-bold text-foreground font-mono tabular-nums whitespace-nowrap">
              {totals.partnerCount.toLocaleString()}
            </span>
            <span className="text-xs font-semibold text-muted-foreground whitespace-nowrap">개 사무소</span>
          </div>
          <div className="mt-2.5 text-xs text-muted-foreground font-normal whitespace-nowrap">
            정산 회수율: {collectionRate}%
          </div>
        </div>
      </div>

      {/* 2. 검색 & 필터 & 엑셀 액션 바 */}
      <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-2.5 sm:gap-3 bg-card p-3.5 sm:p-4 rounded-xl border border-border shadow-2xs">
        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 w-full sm:w-auto">
          {/* 검색창 */}
          <div className="relative flex-1 sm:w-64">
            <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" strokeWidth={1.75} />
            <input
              type="text"
              value={searchTerm}
              onChange={e => setSearchTerm(e.target.value)}
              placeholder="거래처명 검색..."
              className="w-full pl-9 pr-3 py-2 bg-muted/40 border border-border rounded-lg text-xs font-mono text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-primary"
            />
          </div>

          {/* 주기 필터 */}
          <div className="flex items-center bg-muted/70 p-1 rounded-lg border border-border/60 text-xs overflow-x-auto no-scrollbar">
            <button
              type="button"
              onClick={() => setCycleFilter('all')}
              className={`shrink-0 whitespace-nowrap px-3 py-1.5 rounded-md font-medium transition-all cursor-pointer ${
                cycleFilter === 'all' ? 'bg-background text-foreground shadow-2xs border border-border font-semibold' : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              전체
            </button>
            <button
              type="button"
              onClick={() => setCycleFilter('weekly')}
              className={`shrink-0 whitespace-nowrap px-3 py-1.5 rounded-md font-medium transition-all cursor-pointer ${
                cycleFilter === 'weekly' ? 'bg-background text-foreground shadow-2xs border border-border font-semibold' : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              주간 정산
            </button>
            <button
              type="button"
              onClick={() => setCycleFilter('monthly')}
              className={`shrink-0 whitespace-nowrap px-3 py-1.5 rounded-md font-medium transition-all cursor-pointer ${
                cycleFilter === 'monthly' ? 'bg-background text-foreground shadow-2xs border border-border font-semibold' : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              월말/월간 정산
            </button>
          </div>
        </div>

        <button
          type="button"
          onClick={handleExportExcel}
          className="px-3.5 py-2 bg-primary hover:bg-primary/90 text-primary-foreground rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 shadow-2xs transition-colors cursor-pointer whitespace-nowrap shrink-0"
        >
          <Download size={14} strokeWidth={1.75} />
          정산 현황 엑셀 다운로드
        </button>
      </div>

      {/* 3. 거래처별 정산 관제 카드 그리드 */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
        {filteredCards.map(card => {
          const isCopied = copiedId === card.partnerId;
          const progress = card.billedCommissionWon > 0
            ? Math.round((card.collectedCommissionWon / card.billedCommissionWon) * 100)
            : 0;

          return (
            <div
              key={card.partnerId}
              className={`bg-card text-card-foreground rounded-xl border p-5 shadow-2xs flex flex-col justify-between transition-all hover:border-primary/40 card-interactive ${
                card.isOverdue
                  ? 'border-destructive/40 ring-1 ring-destructive/20'
                  : 'border-border'
              }`}
            >
              <div>
                {/* 상단 거래처명 & 정산 주기 뱃지 */}
                <div className="flex items-start justify-between gap-2 mb-3">
                  <div>
                    <h3 className="font-bold text-base text-foreground flex items-center gap-2">
                      <Building size={16} className="text-primary shrink-0" strokeWidth={1.75} />
                      {card.partnerName}
                    </h3>
                    <div className="flex items-center gap-1.5 mt-1">
                      <span className="text-2xs px-2 py-0.5 rounded font-medium bg-muted text-muted-foreground border border-border tracking-tight">
                        {card.settlementCycleDisplay}
                      </span>
                      <span className={`text-2xs px-2 py-0.5 rounded font-semibold border tracking-tight ${
                        card.dDay < 0
                          ? 'bg-red-500/15 text-red-600 dark:text-red-300 border-red-500/30'
                          : card.dDay === 0
                          ? 'bg-primary/15 text-primary border border-primary/30'
                          : 'bg-muted/60 text-muted-foreground border border-border'
                      }`}>
                        {card.dDay === 0 ? '오늘 입금 예정' : card.dDay > 0 ? `D-${card.dDay}` : `연체 ${Math.abs(card.dDay)}일`}
                      </span>
                    </div>
                  </div>

                  <span className="text-2xs font-semibold px-2 py-0.5 bg-muted/60 text-muted-foreground rounded border border-border tracking-tight">
                    <span className="tabular-nums">{card.caseCount}</span>건 수임
                  </span>
                </div>

                {/* 금액 상세 */}
                <div className="space-y-2 py-3 border-y border-border/60 text-xs">
                  <div className="flex justify-between items-center">
                    <span className="text-muted-foreground">총 수임료 규모:</span>
                    <span className="font-mono text-muted-foreground">
                      ₩ {(card.totalContractFeeWon / 10000).toLocaleString()} 만원
                    </span>
                  </div>

                  <div className="flex justify-between items-center">
                    <span className="text-foreground font-semibold">청구 수수료액:</span>
                    <span className="font-mono font-bold text-foreground text-sm tabular-nums">
                      ₩ {(card.billedCommissionWon / 10000).toLocaleString()} 만원
                    </span>
                  </div>

                  <div className="flex justify-between items-center text-muted-foreground">
                    <span>입금 확인액:</span>
                    <span className="font-mono tabular-nums text-foreground">
                      ₩ {(card.collectedCommissionWon / 10000).toLocaleString()} 만원 ({progress}%)
                    </span>
                  </div>

                  <div className="flex justify-between items-center text-muted-foreground">
                    <span>미수 잔액:</span>
                    <span className="font-mono tabular-nums text-foreground">
                      ₩ {(card.outstandingWon / 10000).toLocaleString()} 만원
                    </span>
                  </div>

                  {card.overdueWon > 0 && (
                    <div className="flex justify-between items-center bg-red-500/10 border border-red-500/30 p-2.5 rounded-lg text-xs shadow-2xs">
                      <span className="font-semibold text-red-600 dark:text-red-300 flex items-center gap-1.5">
                        <AlertTriangle size={13} strokeWidth={2} className="text-red-500 shrink-0" />
                        <span>연체 경고:</span>
                      </span>
                      <span className="font-bold text-red-600 dark:text-red-400 tabular-nums">
                        ₩ {(card.overdueWon / 10000).toLocaleString()} 만원 연체중
                      </span>
                    </div>
                  )}

                  {/* 수금 진척도 바 */}
                  <div className="w-full bg-muted h-1 rounded-full overflow-hidden mt-1">
                    <div
                      className="bg-primary h-1 rounded-full meter-smooth"
                      style={{ width: `${Math.min(100, progress)}%` }}
                    />
                  </div>
                </div>
              </div>

              {/* 하단 액션 버튼 */}
              <div className="mt-4 space-y-2 pt-1">
                {/* 1. 상태 기반 3단계 정산 마감 파이프라인 실행 버튼 */}
                <button
                  type="button"
                  onClick={() => {
                    const matched = partners.find(p => p.partnerId === card.partnerId) || ({
                      partnerId: card.partnerId,
                      name: card.partnerName,
                      settlementCycleDisplay: card.settlementCycleDisplay,
                    } as unknown as Partner);
                    setPipelinePartner(matched);
                  }}
                  className="w-full py-2 px-3 bg-primary hover:bg-primary/90 text-primary-foreground rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 shadow-2xs transition-colors cursor-pointer"
                >
                  <PlayCircle size={14} className="shrink-0" strokeWidth={1.75} />
                  정산 마감 파이프라인 (대사·청구·지급)
                </button>

                {/* 2. 보조 액션 (정산서 복사 & 원장 보기) */}
                <div className="flex items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => handleCopyStatement(card)}
                    className={`flex-1 py-1.5 px-3 rounded-lg text-xs font-semibold border flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${
                      isCopied
                        ? 'bg-primary/10 text-primary border-primary/20'
                        : 'bg-card border-border hover:bg-muted text-foreground'
                    }`}
                    title="텔레그램/카톡에 붙여넣을 수 있는 정산서 텍스트를 복사합니다."
                  >
                    {isCopied ? <Check size={13} /> : <Copy size={13} />}
                    {isCopied ? '복사 완료' : '정산서 복사'}
                  </button>

                  {onSelectPartner && (
                    <button
                      type="button"
                      onClick={() => onSelectPartner(card.partnerId)}
                      className="px-3 py-1.5 text-muted-foreground hover:text-foreground hover:bg-muted rounded-lg text-xs font-medium border border-border transition-colors flex items-center gap-1 cursor-pointer"
                      title="상세 정산 원장 보기"
                    >
                      <span>원장</span>
                      <ArrowUpRight size={13} />
                    </button>
                  )}
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {/* 상태 기반 3단계 정산 마감 파이프라인 모달 */}
      {pipelinePartner && (
        <SettlementPipelineModal
          isOpen={Boolean(pipelinePartner)}
          onClose={() => setPipelinePartner(null)}
          partner={pipelinePartner}
          cases={cases}
          batches={batches}
          onUpdateBatch={onUpdateBatch || (async () => {})}
          onGenerateBatch={onGenerateBatch}
          onRefreshBatch={onRefreshBatch}
        />
      )}
    </div>
  );
};

export default PartnerSettlementOverviewTab;
