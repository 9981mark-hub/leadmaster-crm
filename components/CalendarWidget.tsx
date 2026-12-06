import React, { useState, useEffect, useMemo } from 'react';
import {
  format, addMonths, subMonths, startOfMonth, endOfMonth,
  startOfWeek, endOfWeek, isSameMonth, isSameDay, addDays,
  eachDayOfInterval, parse, isToday, addWeeks, subWeeks,
  isBefore, isAfter, parseISO
} from 'date-fns';
import { ko } from 'date-fns/locale';
import {
  ChevronLeft, ChevronRight, Phone, Briefcase, MapPin, MoreHorizontal,
  Calendar, List, Clock, Plus, Filter, DollarSign, FileText, Edit, Download, Gift,
  X, ArrowRight
} from 'lucide-react';
import { Case, SettlementBatch, CalendarMemo, CalendarEventType, Partner, CommissionRule, SettlementConfig } from '../types';
import { canonicalReminderType } from '../utils/reminderType';
import { Link, useNavigate } from 'react-router-dom';
import { fetchCalendarMemos, createCalendarMemo, updateCalendarMemo, deleteCalendarMemo } from '../services/calendarMemoService';
import { fetchKoreanHolidays, HolidayEvent, downloadICS } from '../services/icsService';
import CalendarMemoModal from './CalendarMemoModal';
import KoreanLunarCalendar from 'korean-lunar-calendar';

interface CalendarWidgetProps {
  cases: Case[];
  batches?: SettlementBatch[];
  partners?: Partner[];
  onDateSelect?: (date: Date) => void;
  selectedDate?: Date;
  showFilters?: boolean;
}

// 수수료 규칙 찾기
const getCommission = (contractFee: number, rules: CommissionRule[]): CommissionRule | null => {
  const activeRules = rules.filter(r => r.active).sort((a, b) => a.priority - b.priority);
  for (const rule of activeRules) {
    const maxFee = rule.maxFee || Infinity;
    if (contractFee >= rule.minFee && contractFee <= maxFee) {
      return rule;
    }
  }
  return null;
};

// 지급일 계산: 입금이 속한 주차 마감 후 다음 주 화요일
const calculatePayoutDate = (depositDate: string, config: SettlementConfig): string => {
  const date = parseISO(depositDate);
  const weekEnd = endOfWeek(date, { weekStartsOn: 1 });
  const nextMonday = addDays(weekEnd, 1);
  const payoutDayOffset = config.payoutDay === 0 ? 6 : config.payoutDay - 1;
  let payoutDate = addDays(nextMonday, payoutDayOffset);
  if (config.payoutWeekDelay === 1) {
    payoutDate = addDays(payoutDate, 7);
  }
  return format(payoutDate, 'yyyy-MM-dd');
};

type ViewMode = 'month' | 'week' | 'list';
type ExtendedEventType = CalendarEventType | 'holiday';

interface UnifiedEvent {
  id: string;
  type: ExtendedEventType;
  date: string;
  time?: string;
  title: string;
  subtitle?: string;
  color: string;
  icon?: React.ReactNode;
  link?: string;
}

// 세무 일정 데이터
const TAX_SCHEDULES = [
  { month: 1, day: 25, name: '부가세 확정신고', desc: '7~12월분', type: '부가세' },
  { month: 2, day: 10, name: '원천세 납부', desc: '1월분', type: '원천세' },
  { month: 3, day: 10, name: '원천세 납부', desc: '2월분', type: '원천세' },
  { month: 4, day: 10, name: '원천세 납부', desc: '3월분', type: '원천세' },
  { month: 4, day: 25, name: '부가세 예정신고', desc: '1~3월분', type: '부가세' },
  { month: 5, day: 10, name: '원천세 납부', desc: '4월분', type: '원천세' },
  { month: 5, day: 31, name: '종합소득세 신고', desc: '전년도분', type: '소득세' },
  { month: 6, day: 10, name: '원천세 납부', desc: '5월분', type: '원천세' },
  { month: 7, day: 10, name: '원천세 납부', desc: '6월분', type: '원천세' },
  { month: 7, day: 25, name: '부가세 확정신고', desc: '1~6월분', type: '부가세' },
  { month: 8, day: 10, name: '원천세 납부', desc: '7월분', type: '원천세' },
  { month: 9, day: 10, name: '원천세 납부', desc: '8월분', type: '원천세' },
  { month: 10, day: 10, name: '원천세 납부', desc: '9월분', type: '원천세' },
  { month: 10, day: 25, name: '부가세 예정신고', desc: '7~9월분', type: '부가세' },
  { month: 11, day: 10, name: '원천세 납부', desc: '10월분', type: '원천세' },
  { month: 12, day: 10, name: '원천세 납부', desc: '11월분', type: '원천세' },
];

export default function CalendarWidget({
  cases,
  batches = [],
  partners = [],
  onDateSelect,
  selectedDate,
  showFilters = true
}: CalendarWidgetProps) {
  const navigate = useNavigate();
  const [currentDate, setCurrentDate] = useState(new Date());
  const [internalSelectedDate, setInternalSelectedDate] = useState<Date>(() => selectedDate || new Date());
  const activeSelectedDate = selectedDate || internalSelectedDate;
  const handleSelectDate = (day: Date) => {
    setInternalSelectedDate(day);
    onDateSelect?.(day);
  };
  const [hoveredDate, setHoveredDate] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<ViewMode>('month');
  const [memos, setMemos] = useState<CalendarMemo[]>([]);
  const [holidays, setHolidays] = useState<HolidayEvent[]>([]);
  const [isMemoModalOpen, setIsMemoModalOpen] = useState(false);
  const [memoModalDate, setMemoModalDate] = useState<string | undefined>();
  const [editingMemo, setEditingMemo] = useState<CalendarMemo | null>(null);
  const [previewEvent, setPreviewEvent] = useState<UnifiedEvent | null>(null);
  const [dayModalDate, setDayModalDate] = useState<Date | null>(null);

  // Filters (including holiday)
  const [filters, setFilters] = useState<Record<ExtendedEventType, boolean>>({
    reminder: true,
    settlement: true,
    tax: true,
    memo: true,
    holiday: true
  });

  // Load memos and holidays
  useEffect(() => {
    const loadData = async () => {
      try {
        const [loadedMemos, loadedHolidays] = await Promise.all([
          fetchCalendarMemos(),
          fetchKoreanHolidays()
        ]);
        setMemos(loadedMemos);
        setHolidays(loadedHolidays);
      } catch (e) {
        console.error('Failed to load calendar data:', e);
      }
    };
    loadData();
  }, []);

  const prevMonth = () => setCurrentDate(viewMode === 'week' ? subWeeks(currentDate, 1) : subMonths(currentDate, 1));
  const nextMonth = () => setCurrentDate(viewMode === 'week' ? addWeeks(currentDate, 1) : addMonths(currentDate, 1));
  const goToday = () => setCurrentDate(new Date());

  const monthStart = startOfMonth(currentDate);
  const monthEnd = endOfMonth(monthStart);
  const startDate = startOfWeek(viewMode === 'week' ? currentDate : monthStart);
  const endDate = viewMode === 'week' ? endOfWeek(currentDate) : endOfWeek(monthEnd);
  const calendarDays = eachDayOfInterval({ start: startDate, end: endDate });

  // Build unified events
  const unifiedEvents = useMemo(() => {
    const events: UnifiedEvent[] = [];
    const currentYear = currentDate.getFullYear();

    // 1. Reminders from cases
    if (filters.reminder) {
      cases.forEach(c => {
        (c.reminders || []).forEach(r => {
          if (!r.datetime) return;
          const [dateStr, timeStr] = r.datetime.split(' ');
          events.push({
            id: `reminder-${c.caseId}-${r.id}`,
            type: 'reminder',
            date: dateStr,
            time: timeStr,
            title: c.customerName,
            subtitle: r.type || '통화',
            color: canonicalReminderType(r.type) === '방문미팅' ? 'purple' : canonicalReminderType(r.type) === '출장미팅' ? 'green' : 'blue',
            icon: canonicalReminderType(r.type) === '방문미팅' ? <MapPin size={12} /> :
              canonicalReminderType(r.type) === '출장미팅' ? <Briefcase size={12} /> : <Phone size={12} />,
            link: `/case/${c.caseId}`
          });
        });
      });
    }

    // 2. Settlement events from batches
    if (filters.settlement) {
      batches.forEach(b => {
        // Collection date (수금일)
        if (b.collectionInfo?.collectedAt) {
          events.push({
            id: `settlement-collection-${b.batchId}`,
            type: 'settlement',
            date: b.collectionInfo.collectedAt.split('T')[0],
            title: `수금 ${b.collectionInfo.amount?.toLocaleString() || b.totalCommission.toLocaleString()}만원`,
            subtitle: b.weekLabel,
            color: 'green',
            icon: <DollarSign size={12} />
          });
        }

        // Payout dates (지급일)
        (b.payoutItems || []).forEach(p => {
          if (p.paidAt) {
            events.push({
              id: `settlement-payout-${b.batchId}-${p.id}`,
              type: 'settlement',
              date: p.paidAt.split('T')[0],
              title: `지급 ${p.amount.toLocaleString()}만원`,
              subtitle: p.partnerName,
              color: 'orange',
              icon: <DollarSign size={12} />
            });
          }
        });
      });

      // Deposit history from cases (입금 내역)
      const today = new Date();
      today.setHours(0, 0, 0, 0);

      cases.forEach(c => {
        // 입금 내역 (depositHistory)
        (c.depositHistory || []).forEach((d, idx) => {
          if (d.date) {
            const depositDate = parseISO(d.date);
            const isFuture = isAfter(depositDate, today);
            events.push({
              id: `deposit-${c.caseId}-${idx}`,
              type: 'settlement',
              date: d.date,
              title: isFuture ? `${idx + 1}차 입금(예정) ${d.amount}만원` : `${idx + 1}차 입금 ${d.amount}만원`,
              subtitle: c.customerName,
              color: isFuture ? 'cyan' : 'blue',
              icon: <DollarSign size={12} />
            });
          }
        });

        // 수수료 지급 내역 (commissionPayments)
        (c.commissionPayments || []).forEach((p, idx) => {
          if (p.date) {
            events.push({
              id: `commission-${c.caseId}-${idx}`,
              type: 'settlement',
              date: p.date,
              title: p.isExpected ? `${idx + 1}차 수수료(예정) ${p.amount}만원` : `${idx + 1}차 수수료 ${p.amount}만원`,
              subtitle: c.customerName,
              color: p.isExpected ? 'lime' : 'emerald',
              icon: <DollarSign size={12} />
            });
          }
        });
      });

      // Expected deposits from cases (예상 입금)
      cases.forEach(c => {
        (c.expectedDeposits || []).forEach((ed, idx) => {
          if (ed.date) {
            const depositNum = (c.depositHistory?.length || 0) + idx + 1;
            events.push({
              id: `expected-deposit-${c.caseId}-${idx}`,
              type: 'settlement',
              date: ed.date,
              title: `${depositNum}차 입금(예정) ${ed.amount}만원`,
              subtitle: c.customerName,
              color: 'cyan',
              icon: <DollarSign size={12} />
            });
          }
        });
      });

      // Auto-calculated commission payouts (same logic as SettlementCalendar)
      // [FIX] Skip cases that already have commissionPayments to avoid duplicate/split display
      const safePartners = Array.isArray(partners) ? partners : [];
      cases.forEach(caseItem => {
        if (!caseItem.contractFee || caseItem.contractFee <= 0) return;
        // If this case already has commissionPayments recorded, skip auto-calculation
        if (caseItem.commissionPayments && caseItem.commissionPayments.length > 0) return;

        // Find partner for this case
        const partner = safePartners.find(p =>
          p.partnerId === (caseItem as any).partnerId ||
          p.name === (caseItem as any).partnerName ||
          p.name === (caseItem as any).lawFirm
        );
        if (!partner || !partner.commissionRules || !partner.settlementConfig) return;

        const rule = getCommission(caseItem.contractFee, partner.commissionRules);
        if (!rule) return;

        const config = partner.settlementConfig;
        const totalCommission = rule.commission;
        // [FIX] 구간 최저값(rule.minFee) 기준으로 계약금 비율 적용
        const downPaymentThreshold = rule.minFee * (config.downPaymentPercentage / 100);
        const fullPayoutThreshold = rule.fullPayoutThreshold || totalCommission;
        const firstPayoutAmount = totalCommission * (config.firstPayoutPercentage / 100);
        const secondPayoutAmount = totalCommission - firstPayoutAmount;

        // Combine all deposits
        const allDeposits = [
          ...(caseItem.depositHistory || []).map(d => ({
            ...d,
            isExpected: isAfter(parseISO(d.date), today)
          })),
          ...(caseItem.expectedDeposits || []).map(d => ({ ...d, isExpected: true }))
        ].sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')));

        let cumulativeDeposit = 0;
        let firstPayoutTriggered = false;
        let secondPayoutTriggered = false;

        allDeposits.forEach((deposit) => {
          cumulativeDeposit += deposit.amount;

          let firstTriggeredThisDeposit = false;
          let secondTriggeredThisDeposit = false;

          // 1st payout: cumulative >= downPaymentThreshold
          if (!firstPayoutTriggered && cumulativeDeposit >= downPaymentThreshold) {
            firstPayoutTriggered = true;
            firstTriggeredThisDeposit = true;
          }

          // 2nd payout: cumulative >= fullPayoutThreshold
          if (!secondPayoutTriggered && cumulativeDeposit >= fullPayoutThreshold) {
            secondPayoutTriggered = true;
            secondTriggeredThisDeposit = true;
          }

          const payoutDate = (firstTriggeredThisDeposit || secondTriggeredThisDeposit)
            ? calculatePayoutDate(deposit.date, config)
            : '';

          // [FIX] 같은 입금에서 1차와 2차가 동시에 발생하면 (완납) 합산하여 한 건으로 표시
          if (firstTriggeredThisDeposit && secondTriggeredThisDeposit) {
            events.push({
              id: `auto-commission-full-${caseItem.caseId}`,
              type: 'settlement',
              date: payoutDate,
              title: deposit.isExpected ? `수수료 전액(예정) ${totalCommission}만원` : `수수료 전액 ${totalCommission}만원`,
              subtitle: caseItem.customerName,
              color: deposit.isExpected ? 'lime' : 'emerald',
              icon: <DollarSign size={12} />
            });
          } else {
            if (firstTriggeredThisDeposit) {
              events.push({
                id: `auto-commission-1st-${caseItem.caseId}`,
                type: 'settlement',
                date: payoutDate,
                title: deposit.isExpected ? `1차 수수료(예정) ${firstPayoutAmount}만원` : `1차 수수료 ${firstPayoutAmount}만원`,
                subtitle: caseItem.customerName,
                color: deposit.isExpected ? 'lime' : 'emerald',
                icon: <DollarSign size={12} />
              });
            }
            if (secondTriggeredThisDeposit) {
              events.push({
                id: `auto-commission-2nd-${caseItem.caseId}`,
                type: 'settlement',
                date: payoutDate,
                title: deposit.isExpected ? `잔금 수수료(예정) ${secondPayoutAmount}만원` : `잔금 수수료 ${secondPayoutAmount}만원`,
                subtitle: caseItem.customerName,
                color: deposit.isExpected ? 'lime' : 'emerald',
                icon: <DollarSign size={12} />
              });
            }
          }
        });
      });
    }

    // 3. Tax schedules
    if (filters.tax) {
      TAX_SCHEDULES.forEach((s, idx) => {
        let scheduleDate = new Date(currentYear, s.month - 1, s.day);
        if (isBefore(scheduleDate, new Date())) {
          scheduleDate = new Date(currentYear + 1, s.month - 1, s.day);
        }
        const dateStr = format(scheduleDate, 'yyyy-MM-dd');

        events.push({
          id: `tax-${idx}-${s.name}`,
          type: 'tax',
          date: dateStr,
          title: s.name,
          subtitle: s.desc,
          color: s.type === '부가세' ? 'teal' : s.type === '소득세' ? 'purple' : 'orange',
          icon: <FileText size={12} />
        });
      });
    }

    // 4. User memos
    if (filters.memo) {
      const startYear = currentDate.getFullYear() - 1;
      const endYear = currentDate.getFullYear() + 2;
      const viewStart = new Date(startYear, 0, 1);
      const viewEnd = new Date(endYear, 11, 31);

      memos.forEach(m => {
        if (!m.repeatType || m.repeatType === 'none') {
          events.push({
            id: `memo-${m.id}`,
            type: 'memo',
            date: m.date,
            time: m.time,
            title: m.title,
            subtitle: m.content?.substring(0, 20),
            color: m.color || 'purple',
            icon: <Edit size={12} />
          });
        } else {
          const memoDateObj = parseISO(m.date);
          const memoYear = memoDateObj.getFullYear();
          const memoMonth = memoDateObj.getMonth();
          const memoDay = memoDateObj.getDate();
          let occurrences: string[] = [];

          if (m.repeatType === 'weekly') {
            let cur = memoDateObj;
            if (isBefore(cur, viewStart)) {
                const diffWeeks = Math.floor((viewStart.getTime() - cur.getTime()) / (7 * 24 * 60 * 60 * 1000));
                cur = addWeeks(cur, diffWeeks);
                while (isBefore(cur, viewStart)) cur = addWeeks(cur, 1);
            }
            while (isBefore(cur, viewEnd) || isSameDay(cur, viewEnd)) {
                occurrences.push(format(cur, 'yyyy-MM-dd'));
                cur = addWeeks(cur, 1);
            }
          } else if (m.repeatType === 'monthly') {
            const startY = Math.max(memoYear, startYear);
            for (let y = startY; y <= endYear; y++) {
                for (let mo = (y === memoYear ? memoMonth : 0); mo < 12; mo++) {
                    const d = new Date(y, mo, memoDay);
                    if (d.getMonth() === mo) {
                        occurrences.push(format(d, 'yyyy-MM-dd'));
                    }
                }
            }
          } else if (m.repeatType === 'yearly') {
            const startY = Math.max(memoYear, startYear);
            for (let y = startY; y <= endYear; y++) {
                const d = new Date(y, memoMonth, memoDay);
                if (d.getMonth() === memoMonth) {
                    occurrences.push(format(d, 'yyyy-MM-dd'));
                }
            }
          } else if (m.repeatType === 'lunar_yearly') {
            const startY = Math.max(memoYear, startYear);
            const lunarMonth = memoMonth + 1;
            const lunarDay = memoDay;
            const calendar = new KoreanLunarCalendar();
            for (let y = startY; y <= endYear; y++) {
                calendar.setLunarDate(y, lunarMonth, lunarDay, false);
                const solar = calendar.getSolarCalendar();
                if (solar && solar.year && solar.month && solar.day) {
                    const d = new Date(solar.year, solar.month - 1, solar.day);
                    occurrences.push(format(d, 'yyyy-MM-dd'));
                }
            }
          }

          occurrences.forEach((occDate, idx) => {
            events.push({
              id: `memo-${m.id}-${idx}`,
              type: 'memo',
              date: occDate,
              time: m.time,
              title: m.title + (m.repeatType === 'lunar_yearly' ? ' (음력)' : ''),
              subtitle: m.content?.substring(0, 20),
              color: m.color || 'purple',
              icon: <Edit size={12} />
            });
          });
        }
      });
    }

    // 5. Korean holidays
    if (filters.holiday) {
      holidays.forEach(h => {
        events.push({
          id: `holiday-${h.id}`,
          type: 'holiday',
          date: h.date,
          title: h.name,
          color: 'red',
          icon: <Gift size={12} />
        });
      });
    }

    return events;
  }, [cases, batches, partners, memos, holidays, filters, currentDate]);

  const getEventsForDay = (date: Date): UnifiedEvent[] => {
    const dateStr = format(date, 'yyyy-MM-dd');
    return unifiedEvents.filter(ev => ev.date === dateStr)
      .sort((a, b) => String(a.time || '').localeCompare(String(b.time || '')));
  };

  const getColorClass = (color: string, type: 'bg' | 'text' | 'border' = 'bg') => {
    const colors: Record<string, Record<string, string>> = {
      blue: { bg: 'bg-primary/10', text: 'text-primary', border: 'border-primary/20' },
      green: { bg: 'bg-primary/15', text: 'text-primary', border: 'border-primary/25' },
      orange: { bg: 'bg-amber-500/10', text: 'text-amber-400', border: 'border-amber-500/20' },
      red: { bg: 'bg-destructive/10', text: 'text-destructive', border: 'border-destructive/20' },
      purple: { bg: 'bg-muted/70', text: 'text-foreground', border: 'border-border' },
      teal: { bg: 'bg-primary/10', text: 'text-primary', border: 'border-primary/20' },
      gray: { bg: 'bg-muted/50', text: 'text-foreground', border: 'border-border' },
      cyan: { bg: 'bg-primary/10', text: 'text-primary', border: 'border-primary/20' },
      lime: { bg: 'bg-primary/10', text: 'text-primary', border: 'border-primary/20' },
      emerald: { bg: 'bg-primary/15', text: 'text-primary', border: 'border-primary/25' },
    };
    return colors[color]?.[type] || colors.gray[type];
  };

  const toggleFilter = (type: ExtendedEventType) => {
    setFilters(prev => ({ ...prev, [type]: !prev[type] }));
  };

  // Export handler
  const handleExport = () => {
    const exportEvents = unifiedEvents
      .filter(ev => ev.type !== 'holiday') // Don't export holidays (they're public)
      .map(ev => ({
        id: ev.id,
        title: ev.title,
        description: ev.subtitle,
        startDate: ev.date,
        startTime: ev.time,
        isAllDay: !ev.time
      }));

    downloadICS(exportEvents, `leadmaster-calendar-${format(new Date(), 'yyyy-MM')}.ics`);
  };

  const handleAddMemo = (date: Date) => {
    setMemoModalDate(format(date, 'yyyy-MM-dd'));
    setEditingMemo(null);
    setIsMemoModalOpen(true);
  };

  const handleEditMemo = (memoId: string) => {
    const memo = memos.find(m => m.id === memoId);
    if (memo) {
      setEditingMemo(memo);
      setMemoModalDate(memo.date);
      setIsMemoModalOpen(true);
    }
  };

  const handleSaveMemo = async (memoData: Omit<CalendarMemo, 'id' | 'createdAt' | 'updatedAt'>) => {
    try {
      if (editingMemo) {
        await updateCalendarMemo(editingMemo.id, memoData);
      } else {
        await createCalendarMemo(memoData);
      }
      const updated = await fetchCalendarMemos();
      setMemos(updated);
      setIsMemoModalOpen(false);
      setEditingMemo(null);
    } catch (e) {
      console.error('Failed to save memo:', e);
    }
  };

  const handleDeleteMemo = async () => {
    if (!editingMemo) return;
    try {
      await deleteCalendarMemo(editingMemo.id);
      const updated = await fetchCalendarMemos();
      setMemos(updated);
      setIsMemoModalOpen(false);
      setEditingMemo(null);
    } catch (e) {
      console.error('Failed to delete memo:', e);
    }
  };

  // 일정 칩 클릭 공통 핸들러: 메모는 즉시 편집, 나머지는 퀵 뷰 팝업 오픈
  const handleEventClick = (ev: UnifiedEvent) => {
    if (ev.type === 'memo' && ev.id.startsWith('memo-')) {
      const memoId = ev.id.replace('memo-', '').replace(/-\d+$/, '');
      handleEditMemo(memoId);
      return;
    }
    setPreviewEvent(ev);
  };

  // List view: Get upcoming events
  const upcomingEvents = useMemo(() => {
    const today = format(new Date(), 'yyyy-MM-dd');
    return unifiedEvents
      .filter(ev => ev.date >= today)
      .sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')) || String(a.time || '').localeCompare(String(b.time || '')))
      .slice(0, 20);
  }, [unifiedEvents]);

  return (
    <div className="bg-card rounded-xl shadow-2xs border border-border text-foreground">
      {/* Header */}
      <div className="p-4 border-b border-border">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
          <h3 className="font-bold text-foreground flex items-center gap-2 shrink-0">
            <span className="text-base sm:text-xl font-mono whitespace-nowrap">
              {viewMode === 'week'
                ? `${format(startDate, 'M/d', { locale: ko })} ~ ${format(endDate, 'M/d', { locale: ko })}`
                : format(currentDate, 'yyyy년 M월')
              }
            </span>
          </h3>
          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            {/* View Mode Toggle */}
            <div className="flex bg-muted/50 rounded-lg p-0.5 border border-border">
              <button
                onClick={() => setViewMode('month')}
                className={`px-2 py-1 text-xs rounded transition-colors ${viewMode === 'month' ? 'bg-card shadow-2xs text-primary font-bold' : 'text-muted-foreground hover:text-foreground'}`}
                title="월간"
              >
                <Calendar size={14} />
              </button>
              <button
                onClick={() => setViewMode('week')}
                className={`px-2 py-1 text-xs rounded transition-colors ${viewMode === 'week' ? 'bg-card shadow-2xs text-primary font-bold' : 'text-muted-foreground hover:text-foreground'}`}
                title="주간"
              >
                <Clock size={14} />
              </button>
              <button
                onClick={() => setViewMode('list')}
                className={`px-2 py-1 text-xs rounded transition-colors ${viewMode === 'list' ? 'bg-card shadow-2xs text-primary font-bold' : 'text-muted-foreground hover:text-foreground'}`}
                title="리스트"
              >
                <List size={14} />
              </button>
            </div>

            <button onClick={goToday} className="px-2.5 sm:px-3 py-1 text-xs font-semibold bg-muted/50 border border-border hover:bg-muted text-foreground rounded transition-colors font-mono whitespace-nowrap shrink-0">
              오늘
            </button>
            <div className="flex rounded-md border border-border bg-card">
              <button onClick={prevMonth} className="p-1 hover:bg-muted text-muted-foreground hover:text-foreground border-r border-border transition-colors">
                <ChevronLeft size={18} />
              </button>
              <button onClick={nextMonth} className="p-1 hover:bg-muted text-muted-foreground hover:text-foreground transition-colors">
                <ChevronRight size={18} />
              </button>
            </div>
          </div>
        </div>

        {/* Filter Buttons (모바일 1줄 가로 스크롤) */}
        {showFilters && (
          <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-1 md:flex-wrap md:overflow-visible md:pb-0">
            <button
              onClick={() => toggleFilter('reminder')}
              className={`shrink-0 whitespace-nowrap px-2.5 md:px-3 py-1 text-xs rounded-lg font-semibold transition-colors ${filters.reminder 
                ? 'bg-primary/10 text-primary border border-primary/30' 
                : 'bg-muted/50 border border-border text-muted-foreground hover:bg-muted hover:text-foreground'}`}
            >
              📞 리마인더
            </button>
            <button
              onClick={() => toggleFilter('settlement')}
              className={`shrink-0 whitespace-nowrap px-2.5 md:px-3 py-1 text-xs rounded-lg font-semibold transition-colors ${filters.settlement 
                ? 'bg-primary/10 text-primary border border-primary/30' 
                : 'bg-muted/50 border border-border text-muted-foreground hover:bg-muted hover:text-foreground'}`}
            >
              💰 정산
            </button>
            <button
              onClick={() => toggleFilter('tax')}
              className={`shrink-0 whitespace-nowrap px-2.5 md:px-3 py-1 text-xs rounded-lg font-semibold transition-colors ${filters.tax 
                ? 'bg-primary/10 text-primary border border-primary/30' 
                : 'bg-muted/50 border border-border text-muted-foreground hover:bg-muted hover:text-foreground'}`}
            >
              📅 세금
            </button>
            <button
              onClick={() => toggleFilter('memo')}
              className={`shrink-0 whitespace-nowrap px-2.5 md:px-3 py-1 text-xs rounded-lg font-semibold transition-colors ${filters.memo 
                ? 'bg-primary/10 text-primary border border-primary/30' 
                : 'bg-muted/50 border border-border text-muted-foreground hover:bg-muted hover:text-foreground'}`}
            >
              📝 메모
            </button>
            <button
              onClick={() => toggleFilter('holiday')}
              className={`shrink-0 whitespace-nowrap px-2.5 md:px-3 py-1 text-xs rounded-lg font-semibold transition-colors ${filters.holiday 
                ? 'bg-destructive/10 text-destructive border border-destructive/30' 
                : 'bg-muted/50 border border-border text-muted-foreground hover:bg-muted hover:text-foreground'}`}
            >
              🎌 공휴일
            </button>
            <div className="hidden md:block flex-1" />
            <button
              onClick={() => handleAddMemo(new Date())}
              className="shrink-0 whitespace-nowrap px-2.5 md:px-3 py-1 text-xs rounded-lg font-semibold bg-primary text-primary-foreground hover:bg-primary/90 flex items-center gap-1 shadow-xs transition-colors cursor-pointer"
            >
              <Plus size={12} strokeWidth={1.75} /> 메모 추가
            </button>
            <button
              onClick={handleExport}
              className="shrink-0 whitespace-nowrap px-2.5 md:px-3 py-1 text-xs rounded-lg font-semibold bg-card border border-border text-foreground hover:bg-muted flex items-center gap-1 shadow-xs transition-colors cursor-pointer"
              title="ICS 파일로 내보내기"
            >
              <Download size={12} strokeWidth={1.75} /> 내보내기
            </button>
          </div>
        )}
      </div>

      {/* List View */}
      {viewMode === 'list' && (
        <div className="p-4 max-h-[500px] overflow-y-auto">
          {upcomingEvents.length === 0 ? (
            <div className="text-center py-8 text-gray-500 dark:text-gray-400">
              예정된 일정이 없습니다
            </div>
          ) : (
            <div className="space-y-2">
              {upcomingEvents.map(ev => (
                <div
                  key={ev.id}
                  className={`flex items-center gap-3 p-3 rounded-lg border ${getColorClass(ev.color, 'border')} ${getColorClass(ev.color, 'bg')} cursor-pointer hover:opacity-80`}
                  onClick={() => handleEventClick(ev)}
                >
                  <div className={`p-2 rounded-lg bg-white ${getColorClass(ev.color, 'text')}`}>
                    {ev.icon}
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="font-medium text-gray-800 truncate">{ev.title}</span>
                      {ev.time && <span className="text-xs text-gray-500">{ev.time}</span>}
                    </div>
                    <div className="text-xs text-gray-500 flex items-center gap-2">
                      <span>{format(parseISO(ev.date), 'M/d (E)', { locale: ko })}</span>
                      {ev.subtitle && <span>• {ev.subtitle}</span>}
                    </div>
                  </div>
                  {ev.link && (
                    <Link to={ev.link} className="text-blue-500 hover:text-blue-600 text-xs">
                      보기
                    </Link>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Calendar Grid (Month/Week View) */}
      {viewMode !== 'list' && (
        <>
          {/* Days Header */}
          <div className="grid grid-cols-7 border-b border-border bg-muted/40 font-mono">
            {['일', '월', '화', '수', '목', '금', '토'].map((day, idx) => (
              <div key={day} className={`text-center py-2 text-xs font-semibold ${idx === 0 ? 'text-destructive' : idx === 6 ? 'text-muted-foreground' : 'text-foreground'}`}>
                {day}
              </div>
            ))}
          </div>

          {/* Calendar Grid */}
          <div className="grid grid-cols-7 bg-border gap-px">
            {calendarDays.map((day) => {
              const dayEvents = getEventsForDay(day);
              const isCurrentMonth = isSameMonth(day, monthStart);
              const isTodayDate = isToday(day);
              const isSelected = isSameDay(day, activeSelectedDate);

              return (
                <div
                  key={day.toISOString()}
                  onClick={() => handleSelectDate(day)}
                  onMouseEnter={() => dayEvents.length > 0 && setHoveredDate(day.toISOString())}
                  onMouseLeave={() => setHoveredDate(null)}
                  className={`p-1 md:p-2 flex flex-col gap-0.5 md:gap-1 cursor-pointer transition-colors ${viewMode === 'week' ? 'h-[92px] md:h-[260px]' : 'h-[64px] md:h-[156px]'} border border-border/40 relative
                    ${isSelected 
                      ? 'bg-primary/5 ring-1 ring-primary/40 ring-inset z-10' 
                      : (!isCurrentMonth && viewMode === 'month' 
                          ? 'bg-card/40 opacity-50 hover:bg-card/70' 
                          : 'bg-card hover:bg-muted/40')
                    }
                  `}
                >
                  {/* Tooltip (데스크톱 전용) */}
                  {hoveredDate === day.toISOString() && dayEvents.length > 0 && (
                    <div
                      className="hidden md:block absolute left-1/2 -translate-x-1/2 bottom-full mb-2 z-50 w-64 bg-card text-foreground border border-border rounded-lg shadow-xl p-3 animate-fade-in"
                    >
                      <div className="text-xs font-semibold text-primary mb-2 border-b border-border pb-1 font-mono">
                        {format(day, 'M월 d일')} 일정 ({dayEvents.length}건)
                      </div>
                      <div className="space-y-2 max-h-48 overflow-y-auto">
                        {dayEvents.map((ev) => (
                          <div key={ev.id} className={`text-xs border-l-2 ${getColorClass(ev.color, 'border')} pl-2`}>
                            <div className="flex items-center gap-1">
                              {ev.time && <span className="font-mono font-semibold text-primary">{ev.time}</span>}
                              <span className="font-medium text-foreground">{ev.title}</span>
                            </div>
                            {ev.subtitle && <div className="text-muted-foreground">{ev.subtitle}</div>}
                          </div>
                        ))}
                      </div>
                      <div className="absolute left-1/2 -translate-x-1/2 top-full w-0 h-0 border-l-8 border-r-8 border-t-8 border-l-transparent border-r-transparent border-t-border" />
                    </div>
                  )}

                  <div className="flex justify-between items-start gap-0.5">
                    <span
                      className={`text-[11px] md:text-xs font-mono w-5 h-5 md:w-6 md:h-6 flex items-center justify-center rounded-full shrink-0
                        ${isTodayDate 
                          ? 'bg-primary text-primary-foreground font-semibold shadow-2xs' 
                          : (isSelected 
                              ? 'text-primary font-bold' 
                              : (isCurrentMonth || viewMode === 'week' 
                                  ? 'text-foreground font-medium' 
                                  : 'text-muted-foreground/60')
                            )}`}
                    >
                      {format(day, 'd')}
                    </span>
                    <div className="flex items-center gap-1">
                      {dayEvents.length > 0 && (
                        <span className="text-[10px] md:text-2xs bg-primary/10 text-primary border border-primary/20 px-1 md:px-1.5 rounded font-mono font-semibold leading-tight">
                          {dayEvents.length}
                        </span>
                      )}
                      <button
                        onClick={(e) => { e.stopPropagation(); handleAddMemo(day); }}
                        className="hidden md:inline-flex opacity-0 hover:opacity-100 p-0.5 hover:bg-muted rounded text-muted-foreground hover:text-foreground transition-colors"
                      >
                        <Plus size={12} />
                      </button>
                    </div>
                  </div>

                  {/* Mobile: Compact Dot View */}
                  <div className="md:hidden flex items-center gap-0.5 mt-auto px-0.5 pb-0.5">
                    {dayEvents.slice(0, 4).map((ev, i) => (
                      <div key={i} className={`w-1.5 h-1.5 rounded-full ${getColorClass(ev.color, 'bg').replace('100', '500')}`} />
                    ))}
                    {dayEvents.length > 4 && <span className="text-[9px] leading-none text-muted-foreground font-mono">+</span>}
                  </div>

                  {/* Desktop: Event List */}
                  <div className="hidden md:block flex-1 overflow-y-auto no-scrollbar space-y-0.5 mt-1">
                    {dayEvents.slice(0, viewMode === 'week' ? 8 : 3).map((ev) => {
                      // Settlement events get special styling
                      const isSettlement = ev.type === 'settlement';
                      const isHoliday = ev.type === 'holiday';
                      const isTax = ev.type === 'tax';

                      // Get icon based on content/type
                      const getEventIcon = () => {
                        if (isHoliday) return '🎌';
                        if (isTax) return '📋';
                        if (isSettlement) {
                          if (ev.title.includes('입금')) return '💵';
                          if (ev.title.includes('수수료')) return '💸';
                          if (ev.title.includes('수금')) return '💰';
                          if (ev.title.includes('지급')) return '💳';
                          return '💰';
                        }
                        return '';
                      };

                      return (
                        <div
                          key={ev.id}
                          onClick={(e) => {
                            e.stopPropagation();
                            handleEventClick(ev);
                          }}
                          className={`text-2xs px-1.5 py-0.5 rounded truncate cursor-pointer hover:opacity-80 flex items-center gap-1 font-mono
                            ${isSettlement
                              ? (ev.title.includes('예정')
                                ? 'bg-primary/10 text-primary border border-dashed border-primary/30'
                                : 'bg-primary/15 text-primary font-medium border border-primary/30')
                              : isHoliday
                                ? 'bg-destructive/10 text-destructive font-medium border border-destructive/20'
                                : `${getColorClass(ev.color, 'bg')} ${getColorClass(ev.color, 'text')} border ${getColorClass(ev.color, 'border')}`
                            }`}
                          title={`${ev.time || ''} ${ev.title} - ${ev.subtitle || ''}`}
                        >
                          {(isSettlement || isHoliday || isTax) && (
                            <span className="flex-shrink-0">{getEventIcon()}</span>
                          )}
                          {ev.time && <span className="font-mono text-muted-foreground">{ev.time}</span>}
                          <span className="truncate">{ev.title}</span>
                        </div>
                      );
                    })}
                    {dayEvents.length > (viewMode === 'week' ? 8 : 3) && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setDayModalDate(day);
                        }}
                        className="w-full text-2xs text-primary hover:underline text-center font-mono cursor-pointer py-0.5"
                      >
                        +{dayEvents.length - (viewMode === 'week' ? 8 : 3)}개 더
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          {/* 모바일 전용: 선택한 날짜 하단 일정 피드 (Agenda Panel) */}
          {(() => {
            const mobileDayEvents = getEventsForDay(activeSelectedDate);
            return (
              <div className="md:hidden border-t border-border bg-muted/15 p-3.5 space-y-2.5">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-bold text-foreground">
                      {format(activeSelectedDate, 'M월 d일 (E)', { locale: ko })}
                    </span>
                    <span className="text-[11px] font-mono font-semibold px-2 py-0.5 rounded-full bg-primary/10 text-primary border border-primary/20">
                      {mobileDayEvents.length}건
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleAddMemo(activeSelectedDate)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-primary text-primary-foreground text-xs font-semibold shadow-2xs active:scale-95 transition-transform"
                  >
                    <Plus size={12} /> 메모
                  </button>
                </div>

                {mobileDayEvents.length === 0 ? (
                  <div className="py-6 text-center space-y-2 bg-card/60 rounded-xl border border-dashed border-border">
                    <p className="text-xs text-muted-foreground">예정된 일정이 없습니다.</p>
                    <button
                      type="button"
                      onClick={() => handleAddMemo(activeSelectedDate)}
                      className="inline-flex items-center gap-1 text-xs font-semibold text-primary hover:underline"
                    >
                      <Plus size={12} /> 이 날짜에 메모 추가하기
                    </button>
                  </div>
                ) : (
                  <div className="space-y-2 max-h-[320px] overflow-y-auto pr-0.5">
                    {mobileDayEvents.map((ev) => {
                      const typeLabel =
                        ev.type === 'reminder'
                          ? '리마인더'
                          : ev.type === 'settlement'
                            ? '정산'
                            : ev.type === 'tax'
                              ? '세금'
                              : ev.type === 'memo'
                                ? '메모'
                                : '공휴일';
                      return (
                        <button
                          type="button"
                          key={ev.id}
                          onClick={() => handleEventClick(ev)}
                          className="w-full text-left p-3 rounded-xl bg-card border border-border hover:border-primary/40 active:scale-[0.99] transition-all flex items-center justify-between gap-3 shadow-2xs"
                        >
                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <span
                                className={`text-[10px] font-bold px-1.5 py-0.5 rounded ${getColorClass(ev.color, 'bg')} ${getColorClass(ev.color, 'text')} border ${getColorClass(ev.color, 'border')}`}
                              >
                                {typeLabel}
                              </span>
                              {ev.time && (
                                <span className="text-xs font-mono font-semibold text-primary">
                                  {ev.time}
                                </span>
                              )}
                              <span className="text-xs font-bold text-foreground truncate">
                                {ev.title}
                              </span>
                            </div>
                            {ev.subtitle && (
                              <p className="text-xs text-muted-foreground truncate">
                                {ev.subtitle}
                              </p>
                            )}
                          </div>
                          <ArrowRight size={14} className="text-muted-foreground shrink-0" />
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })()}
        </>
      )}

      {/* 일정 퀵 뷰 팝업 (1차 미리보기 + 2차 상세페이지 이동) */}
      {previewEvent && (
        <div
          className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4 animate-in fade-in duration-150"
          onClick={() => setPreviewEvent(null)}
        >
          <div
            className="bg-card text-card-foreground border border-border rounded-2xl max-w-md w-full p-5 shadow-2xl space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3 border-b border-border pb-3">
              <div className="space-y-1.5 min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="px-2 py-0.5 rounded-md text-2xs font-bold bg-primary/10 text-primary border border-primary/20">
                    {previewEvent.type === 'reminder'
                      ? '고객 리마인더'
                      : previewEvent.type === 'settlement'
                        ? '정산 일정'
                        : previewEvent.type === 'tax'
                          ? '세무 일정'
                          : '공휴일'}
                  </span>
                  <span className="text-xs text-muted-foreground font-mono">
                    {format(parseISO(previewEvent.date), 'yyyy년 M월 d일 (E)', { locale: ko })}
                    {previewEvent.time ? ` · ${previewEvent.time}` : ''}
                  </span>
                </div>
                <h4 className="text-base font-bold text-foreground break-keep">
                  {previewEvent.title}
                </h4>
              </div>
              <button
                type="button"
                onClick={() => setPreviewEvent(null)}
                className="p-1 rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted transition-colors cursor-pointer"
              >
                <X size={16} />
              </button>
            </div>

            <div className="p-3.5 rounded-xl bg-muted/40 border border-border text-xs text-foreground leading-relaxed break-keep">
              {previewEvent.subtitle || '등록된 상세 메모가 없습니다.'}
            </div>

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setPreviewEvent(null)}
                className="px-3.5 py-2 rounded-lg border border-border text-xs font-medium text-muted-foreground hover:bg-muted hover:text-foreground transition-colors cursor-pointer"
              >
                닫기
              </button>
              {(previewEvent.link || previewEvent.type === 'settlement' || previewEvent.type === 'tax') && (
                <button
                  type="button"
                  onClick={() => {
                    const target =
                      previewEvent.link ||
                      (previewEvent.type === 'settlement' || previewEvent.type === 'tax' ? '/settlement' : '');
                    setPreviewEvent(null);
                    if (target) navigate(target);
                  }}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-primary hover:bg-primary/90 text-primary-foreground text-xs font-bold transition-colors shadow-xs cursor-pointer"
                >
                  <span>
                    {previewEvent.link
                      ? '고객 상세페이지로 이동'
                      : previewEvent.type === 'tax'
                        ? '세무·정산 관리 보기'
                        : '정산·손익 센터로 이동'}
                  </span>
                  <ArrowRight size={13} />
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* 특정 날짜 전체 일정 모달 (+N개 더 클릭 시) */}
      {dayModalDate && (() => {
        const allDayEvents = getEventsForDay(dayModalDate);
        return (
          <div
            className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4 animate-in fade-in duration-150"
            onClick={() => setDayModalDate(null)}
          >
            <div
              className="bg-card text-card-foreground border border-border rounded-2xl max-w-lg w-full p-5 shadow-2xl space-y-4 max-h-[82vh] flex flex-col"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center justify-between border-b border-border pb-3">
                <div>
                  <h4 className="text-base font-bold text-foreground">
                    {format(dayModalDate, 'yyyy년 M월 d일 (EEEE)', { locale: ko })}
                  </h4>
                  <p className="text-xs text-muted-foreground mt-0.5">
                    총 {allDayEvents.length}건의 일정이 있습니다. 항목을 누르면 상세 내용을 확인합니다.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setDayModalDate(null)}
                  className="p-1 rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted transition-colors cursor-pointer"
                >
                  <X size={16} />
                </button>
              </div>

              <div className="flex-1 overflow-y-auto space-y-2 pr-1">
                {allDayEvents.length === 0 ? (
                  <div className="py-10 text-center text-xs text-muted-foreground">
                    등록된 일정이 없습니다.
                  </div>
                ) : (
                  allDayEvents.map(ev => (
                    <button
                      type="button"
                      key={ev.id}
                      onClick={() => {
                        setDayModalDate(null);
                        handleEventClick(ev);
                      }}
                      className="w-full text-left p-3 rounded-xl bg-muted/40 hover:bg-muted border border-border hover:border-primary/40 transition-all flex items-center justify-between gap-3 cursor-pointer group"
                    >
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="flex items-center gap-2">
                          {ev.time && (
                            <span className="text-xs font-mono font-semibold text-primary">
                              {ev.time}
                            </span>
                          )}
                          <span className="text-sm font-semibold text-foreground truncate group-hover:text-primary transition-colors">
                            {ev.title}
                          </span>
                        </div>
                        {ev.subtitle && (
                          <p className="text-xs text-muted-foreground truncate">
                            {ev.subtitle}
                          </p>
                        )}
                      </div>
                      <ArrowRight size={14} className="text-muted-foreground group-hover:text-primary shrink-0 transition-colors" />
                    </button>
                  ))
                )}
              </div>

              <div className="flex items-center justify-between pt-2 border-t border-border">
                <button
                  type="button"
                  onClick={() => {
                    const d = dayModalDate;
                    setDayModalDate(null);
                    handleAddMemo(d);
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-primary/10 hover:bg-primary/20 text-primary text-xs font-semibold transition-colors cursor-pointer"
                >
                  <Plus size={13} /> 이 날짜에 메모 추가
                </button>
                <button
                  type="button"
                  onClick={() => setDayModalDate(null)}
                  className="px-3.5 py-1.5 rounded-lg border border-border text-xs font-medium text-muted-foreground hover:bg-muted transition-colors cursor-pointer"
                >
                  닫기
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Memo Modal */}
      <CalendarMemoModal
        isOpen={isMemoModalOpen}
        onClose={() => { setIsMemoModalOpen(false); setEditingMemo(null); }}
        onSave={handleSaveMemo}
        onDelete={editingMemo ? handleDeleteMemo : undefined}
        initialDate={memoModalDate}
        editingMemo={editingMemo}
      />
    </div>
  );
}