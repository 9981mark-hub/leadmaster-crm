import React from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { 
    Scale, PhoneMissed, Briefcase, CheckCircle2, Clock, 
    ChevronRight, AlertTriangle, ArrowUpRight, Phone, ShieldAlert 
} from 'lucide-react';
import { Case } from '../../types';

interface ParalegalPipelineWidgetProps {
    cases: Case[];
    isAdmin: boolean;
}

export const ParalegalPipelineWidget: React.FC<ParalegalPipelineWidgetProps> = ({
    cases,
    isAdmin
}) => {
    const navigate = useNavigate();

    // 1. 인계 사건 및 활성 사건 추출
    const activeCases = cases.filter(c => c.status !== '휴지통' && !c.deletedAt && !c.isArchived);
    const paralegalCases = activeCases.filter(c => c.status === '사무장 접수');

    // 2. 카테고리별 집계
    const newCount = paralegalCases.filter(c => !c.secondaryStatus).length;
    const missedCases = paralegalCases.filter(c => c.secondaryStatus === '연락안받음');
    const inProgressCases = paralegalCases.filter(c => c.secondaryStatus && c.secondaryStatus !== '연락안받음');

    // 이번 달 계약 완료 건수 및 수임료 집계
    const now = new Date();
    const currentMonthPrefix = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    const contractedCases = activeCases.filter(c => {
        if (c.status !== '계약 완료') return false;
        const dt = c.contractAt || c.updatedAt;
        return dt && dt.startsWith(currentMonthPrefix);
    });
    const totalContractFee = contractedCases.reduce((sum, c) => sum + (Number(c.contractFee) || 0), 0);

    // 전환율 계산 (수임 완료 / (현재 인계건 + 수임완료))
    const totalHandoffs = paralegalCases.length + contractedCases.length;
    const conversionRate = totalHandoffs > 0 
        ? Math.round((contractedCases.length / totalHandoffs) * 100) 
        : 0;

    // 만원 단위 포맷팅
    const formatManwon = (val: number) => {
        if (!val || val <= 0) return '0원';
        if (val >= 10000) {
            const uk = Math.floor(val / 10000);
            const rem = val % 10000;
            return rem > 0 ? `${uk}억 ${rem.toLocaleString()}만` : `${uk}억원`;
        }
        return `${val.toLocaleString()}만원`;
    };

    // 3. 연락안받음 방치 건 중 고액 채무 리드 TOP 3
    const getDebt = (c: Case) => c.creditLoan?.reduce((acc, cur) => acc + (Number(cur.amount) || 0), 0) || 0;
    const urgentMissedCases = [...missedCases]
        .sort((a, b) => getDebt(b) - getDebt(a))
        .slice(0, 3);

    // 인계 큐로 바로가기 핸들러
    const handleGoToParalegalQueue = (secondaryFilter?: string) => {
        sessionStorage.setItem('lm_quickView', 'paralegal');
        if (secondaryFilter !== undefined) {
            sessionStorage.setItem('lm_secondaryStatusFilter', secondaryFilter);
        } else {
            sessionStorage.removeItem('lm_secondaryStatusFilter');
        }
        navigate('/cases');
    };

    return (
        <div className="bg-card rounded-xl border border-border shadow-xs overflow-hidden transition-all">
            {/* 상단 헤더 */}
            <div className="px-4 sm:px-5 py-3.5 bg-card border-b border-border text-foreground flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                    <div className="w-9 h-9 rounded-lg bg-primary/10 border border-primary/20 flex items-center justify-center text-primary shrink-0">
                        <Scale size={18} strokeWidth={1.75} />
                    </div>
                    <div className="min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                            <h3 className="font-semibold text-sm tracking-tight text-foreground break-keep">
                                <span className="sm:hidden">사무장 인계 · 수임 관제</span>
                                <span className="hidden sm:inline">사무장 인계 &amp; 수임 파이프라인 실시간 관제</span>
                            </h3>
                            <span className="px-2 py-0.5 rounded-full text-[11px] bg-primary/10 text-primary font-semibold whitespace-nowrap shrink-0">
                                <span className="sm:hidden">실시간</span>
                                <span className="hidden sm:inline">실시간 동기화</span>
                            </span>
                        </div>
                        <p className="text-xs text-muted-foreground mt-0.5 break-keep">
                            <span className="sm:hidden">인계 · 진행 · 부재 · 수임 현황 요약</span>
                            <span className="hidden sm:inline">1차 문진 완료 인계부터 사무장 직접 진행, 연락안받음 부재 방치, 최종 수임 실적까지 한눈에 파악합니다.</span>
                        </p>
                    </div>
                </div>

                <button
                    onClick={() => handleGoToParalegalQueue()}
                    className="px-3 py-1.5 rounded-lg text-xs font-medium bg-secondary hover:bg-secondary/80 text-foreground border border-border flex items-center gap-1 transition-all cursor-pointer shadow-2xs whitespace-nowrap shrink-0"
                >
                    <span className="sm:hidden">심사 대기 전체보기</span>
                    <span className="hidden sm:inline">사무장 심사 대기 전체보기</span>
                    <ArrowUpRight size={14} strokeWidth={1.75} />
                </button>
            </div>

            {/* 4대 핵심 관제 카드 */}
            <div className="p-3.5 sm:p-5 space-y-4 sm:space-y-5">
                <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-3.5">
                    {/* 카드 1: 미확인 신규 인계건 */}
                    <div 
                        onClick={() => handleGoToParalegalQueue('')}
                        className="bg-muted/30 p-3 sm:p-4 rounded-xl border border-border hover:border-primary/40 cursor-pointer transition-all hover:shadow-2xs group"
                    >
                        <div className="flex items-center justify-between gap-1 mb-1.5">
                            <span className="text-xs font-semibold text-muted-foreground whitespace-nowrap">
                                <span className="sm:hidden">1. 미확인 인계</span>
                                <span className="hidden sm:inline">1. 미확인 신규 인계</span>
                            </span>
                            <span className="w-2 h-2 rounded-full bg-amber-400 animate-ping shrink-0" />
                        </div>
                        <div className="flex items-baseline gap-1.5 sm:gap-2 flex-wrap">
                            <span className="text-xl sm:text-2xl font-bold font-mono tabular-nums text-foreground">{newCount}건</span>
                            <span className="text-[11px] font-semibold text-amber-600 dark:text-amber-400 whitespace-nowrap">첫 통화 대기</span>
                        </div>
                        <p className="text-xs text-muted-foreground mt-1 flex items-center gap-1 font-normal whitespace-nowrap">
                            <span className="sm:hidden">첫 접촉 필요</span>
                            <span className="hidden sm:inline">사무장 첫 접촉 필요</span>
                            <ChevronRight size={12} strokeWidth={1.75} className="group-hover:translate-x-0.5 transition-transform shrink-0" />
                        </p>
                    </div>

                    {/* 카드 2: 사무장 심층 진행 중 */}
                    <div 
                        onClick={() => handleGoToParalegalQueue('')}
                        className="bg-muted/30 p-3 sm:p-4 rounded-xl border border-border hover:border-primary/40 cursor-pointer transition-all hover:shadow-2xs group"
                    >
                        <div className="flex items-center justify-between gap-1 mb-1.5">
                            <span className="text-xs font-semibold text-muted-foreground whitespace-nowrap">
                                <span className="sm:hidden">2. 사무장 진행</span>
                                <span className="hidden sm:inline">2. 사무장 직접 진행</span>
                            </span>
                            <Briefcase size={14} strokeWidth={1.75} className="text-primary shrink-0" />
                        </div>
                        <div className="flex items-baseline gap-1.5 sm:gap-2 flex-wrap">
                            <span className="text-xl sm:text-2xl font-bold font-mono tabular-nums text-foreground">{inProgressCases.length}건</span>
                            <span className="text-[11px] font-semibold text-primary whitespace-nowrap">정상 진행중</span>
                        </div>
                        <p className="text-xs text-muted-foreground mt-1 flex items-center gap-1 font-normal whitespace-nowrap">
                            <span className="sm:hidden">방문·출장·계약</span>
                            <span className="hidden sm:inline">방문/출장/계약서작성</span>
                            <ChevronRight size={12} strokeWidth={1.75} className="group-hover:translate-x-0.5 transition-transform shrink-0" />
                        </p>
                    </div>

                    {/* 카드 3: 연락안받음 방치 경보 */}
                    <div 
                        onClick={() => handleGoToParalegalQueue('연락안받음')}
                        className={`bg-muted/30 p-3 sm:p-4 rounded-xl border cursor-pointer transition-all hover:shadow-2xs group ${
                            missedCases.length > 0 
                                ? 'border-amber-500/40 hover:border-amber-500/60' 
                                : 'border-border hover:border-primary/40'
                        }`}
                    >
                        <div className="flex items-center justify-between gap-1 mb-1.5">
                            <span className="text-xs font-semibold text-muted-foreground flex items-center gap-1 whitespace-nowrap min-w-0">
                                <PhoneMissed size={13} strokeWidth={1.75} className={`shrink-0 ${missedCases.length > 0 ? "text-amber-500" : "text-muted-foreground"}`} />
                                <span className="sm:hidden">3. 부재</span>
                                <span className="hidden sm:inline">3. 연락안받음 (부재)</span>
                            </span>
                            {missedCases.length > 0 && (
                                <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-amber-500/15 text-amber-500 border border-amber-500/30 whitespace-nowrap shrink-0">
                                    <span className="sm:hidden">재시도</span>
                                    <span className="hidden sm:inline">집중재시도</span>
                                </span>
                            )}
                        </div>
                        <div className="flex items-baseline gap-1.5 sm:gap-2 flex-wrap">
                            <span className="text-xl sm:text-2xl font-bold font-mono tabular-nums text-foreground">{missedCases.length}건</span>
                            <span className={`text-[11px] font-semibold whitespace-nowrap ${missedCases.length > 0 ? 'text-amber-500' : 'text-muted-foreground'}`}>
                                {missedCases.length > 0 ? '재통화 필요' : '정상 통화'}
                            </span>
                        </div>
                        <p className="text-xs text-muted-foreground mt-1 flex items-center gap-1 font-normal whitespace-nowrap">
                            <span className="sm:hidden">모아보기</span>
                            <span className="hidden sm:inline">클릭 시 해당 리드만 모아보기</span>
                            <ChevronRight size={12} strokeWidth={1.75} className="group-hover:translate-x-0.5 transition-transform shrink-0" />
                        </p>
                    </div>

                    {/* 카드 4: 이번달 최종 수임 체결 실적 */}
                    <div 
                        onClick={() => navigate('/cases')}
                        className="bg-muted/30 p-3 sm:p-4 rounded-xl border border-border hover:border-primary/40 cursor-pointer transition-all hover:shadow-2xs group"
                    >
                        <div className="flex items-center justify-between gap-1 mb-1.5">
                            <span className="text-xs font-semibold text-muted-foreground whitespace-nowrap">
                                <span className="sm:hidden">4. 당월 수임</span>
                                <span className="hidden sm:inline">4. 당월 수임 완료</span>
                            </span>
                            <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-emerald-500/15 text-emerald-500 border border-emerald-500/30 flex items-center gap-1 whitespace-nowrap shrink-0">
                                <CheckCircle2 size={11} strokeWidth={1.75} />
                                <span className="sm:hidden">달성</span>
                                <span className="hidden sm:inline">수임 달성</span>
                            </span>
                        </div>
                        <div className="flex items-baseline gap-1.5 sm:gap-2 flex-wrap">
                            <span className="text-xl sm:text-2xl font-bold font-mono tabular-nums text-foreground">{contractedCases.length}건</span>
                            <span className="text-xs font-semibold text-muted-foreground whitespace-nowrap">
                                {formatManwon(totalContractFee)}
                            </span>
                        </div>
                        <div className="mt-1 flex items-center justify-between text-xs text-muted-foreground font-normal whitespace-nowrap">
                            <span>
                                <span className="sm:hidden">전환율: </span>
                                <span className="hidden sm:inline">인계 전환율: </span>
                                <b className="font-semibold text-foreground">{conversionRate}%</b>
                            </span>
                            <ChevronRight size={12} strokeWidth={1.75} className="group-hover:translate-x-0.5 transition-transform shrink-0" />
                        </div>
                    </div>
                </div>

                {/* 파이프라인 단계별 실시간 퍼널 진행 바 */}
                <div className="bg-muted/30 p-4 rounded-xl border border-border">
                    <div className="flex items-center justify-between text-xs font-semibold text-foreground mb-2">
                        <span>사무장 인계 파이프라인 진행 퍼널</span>
                        <span className="text-muted-foreground font-normal">총 인계 접수: {totalHandoffs}건</span>
                    </div>

                    <div className="h-2.5 w-full bg-muted rounded-full overflow-hidden flex">
                        {/* 1. 미확인 */}
                        <div 
                            style={{ width: `${totalHandoffs > 0 ? (newCount / totalHandoffs) * 100 : 0}%` }}
                            className="bg-amber-400 h-full" 
                            title={`미확인 인계: ${newCount}건`}
                        />
                        {/* 2. 심층진행 */}
                        <div 
                            style={{ width: `${totalHandoffs > 0 ? (inProgressCases.length / totalHandoffs) * 100 : 0}%` }}
                            className="bg-primary h-full" 
                            title={`심층 진행: ${inProgressCases.length}건`}
                        />
                        {/* 3. 연락안받음 */}
                        <div 
                            style={{ width: `${totalHandoffs > 0 ? (missedCases.length / totalHandoffs) * 100 : 0}%` }}
                            className="bg-amber-600 h-full" 
                            title={`연락안받음/부재: ${missedCases.length}건`}
                        />
                        {/* 4. 수임완료 */}
                        <div 
                            style={{ width: `${totalHandoffs > 0 ? (contractedCases.length / totalHandoffs) * 100 : 0}%` }}
                            className="bg-emerald-500 h-full" 
                            title={`수임 체결: ${contractedCases.length}건`}
                        />
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 mt-2.5 text-xs text-muted-foreground">
                        <span className="flex items-center gap-1">
                            <span className="w-2 h-2 rounded-full bg-amber-400 inline-block" />
                            <span>미확인 대기: {newCount}건</span>
                        </span>
                        <span className="flex items-center gap-1">
                            <span className="w-2 h-2 rounded-full bg-primary inline-block" />
                            <span>사무장 직접진행: {inProgressCases.length}건</span>
                        </span>
                        <span className="flex items-center gap-1">
                            <span className="w-2 h-2 rounded-full bg-amber-600 inline-block" />
                            <span>연락안받음(부재): {missedCases.length}건</span>
                        </span>
                        <span className="flex items-center gap-1 font-semibold text-emerald-600 dark:text-emerald-400">
                            <span className="w-2 h-2 rounded-full bg-emerald-500 inline-block" />
                            <span>수임 체결: {contractedCases.length}건</span>
                        </span>
                    </div>
                </div>

                {/* 🚨 긴급 조치 요망: '사무장 전화를 안 받아 방치된 고액 채무 리드' (TOP 3) */}
                {urgentMissedCases.length > 0 && (
                    <div className="bg-amber-500/10 rounded-xl border border-amber-500/30 p-3.5 sm:p-4">
                        <div className="flex items-center justify-between gap-2 mb-3">
                            <div className="flex items-center gap-1.5 sm:gap-2 min-w-0">
                                <ShieldAlert size={16} strokeWidth={1.75} className="text-amber-600 dark:text-amber-400 shrink-0" />
                                <span className="text-xs font-semibold text-foreground truncate">
                                    <span className="sm:hidden">🚨 부재 고액 리드 (TOP {urgentMissedCases.length})</span>
                                    <span className="hidden sm:inline">🚨 긴급 재시도 요망: 사무장 전화 부재 고액 채무 리드 (TOP {urgentMissedCases.length})</span>
                                </span>
                            </div>
                            <button
                                onClick={() => handleGoToParalegalQueue('연락안받음')}
                                className="text-xs font-medium text-amber-600 dark:text-amber-400 hover:underline flex items-center gap-0.5 cursor-pointer whitespace-nowrap shrink-0"
                            >
                                <span className="sm:hidden">전체 ({missedCases.length})</span>
                                <span className="hidden sm:inline">부재 리드 전체보기 ({missedCases.length}건)</span>
                                <ChevronRight size={12} strokeWidth={1.75} />
                            </button>
                        </div>

                        <div className="space-y-2">
                            {urgentMissedCases.map((c) => {
                                const debt = getDebt(c);
                                return (
                                    <div
                                        key={c.caseId}
                                        className="bg-card p-3 rounded-lg border border-border flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 shadow-2xs"
                                    >
                                        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
                                            <span className="font-semibold text-xs text-foreground whitespace-nowrap">
                                                {c.customerName}
                                            </span>
                                            <span className="text-xs text-muted-foreground font-mono tabular-nums whitespace-nowrap">
                                                {c.phone}
                                            </span>
                                            <span className="px-1.5 py-0.5 rounded text-[11px] font-semibold bg-muted text-foreground whitespace-nowrap">
                                                총채무 {debt > 0 ? formatManwon(debt) : '미입력'}
                                            </span>
                                            <span className="text-xs text-muted-foreground whitespace-nowrap">
                                                담당: {c.managerName || '상담원'}
                                            </span>
                                        </div>

                                        <div className="flex items-center justify-between sm:justify-end gap-2 pt-2 sm:pt-0 border-t border-border/60 sm:border-0">
                                            <span className="text-xs text-amber-600 dark:text-amber-400 font-semibold whitespace-nowrap">
                                                부재 {c.missedCallCount || 1}회 시도
                                            </span>
                                            <Link
                                                to={`/case/${c.caseId}`}
                                                className="px-2.5 py-1 rounded-md text-xs font-semibold bg-amber-600 hover:bg-amber-700 text-white flex items-center gap-1 shadow-2xs transition-all active:scale-95 whitespace-nowrap"
                                            >
                                                <Phone size={12} strokeWidth={1.75} />
                                                <span>즉시 재발신</span>
                                            </Link>
                                        </div>
                                    </div>
                                );
                            })}
                        </div>
                    </div>
                )}
            </div>
        </div>
    );
};
