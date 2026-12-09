// 2026-12-09 [KIRO]: 실제 청구서·입금·청구 이력 (DB 073 get_my_billing). 예전 지어낸 카드 결제·감사 로그는 지웠다.
import React, { useState } from 'react';
import {
  CreditCard, Download, CheckCircle2, Clock, AlertCircle, Building2,
  Copy, Check, History, Receipt, ChevronDown, ChevronUp, RefreshCw,
} from 'lucide-react';
import { OrgTaxInfo, describeBillingEvent, formatKstDateTime } from '../../services/billingService';
import {
  InvoiceRecord, BillingEvent, BANK_ACCOUNT, BILLING_EVENT_LABELS, INVOICE_STATUS_LABELS, monthLabel, won,
} from '../../services/billingLedger';
import { exportToExcel } from '../../utils/xlsxExport';

interface BillingHistorySectionProps {
  invoices: InvoiceRecord[];
  events: BillingEvent[];
  loading?: boolean;
  error?: string | null;
  onReload?: () => void;
  taxInfo: OrgTaxInfo;
  onOpenInvoiceModal: (inv: InvoiceRecord) => void;
  onOpenTaxInfoModal: () => void;
  showToast: (msg: string, type?: 'success' | 'error') => void;
}

const ymd = (v?: string | null) => (v ? String(v).slice(0, 10) : '-');

const StatusBadge: React.FC<{ inv: InvoiceRecord }> = ({ inv }) => {
  if (inv.status === 'paid') {
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-100 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300 font-bold text-[11px] whitespace-nowrap">
        <CheckCircle2 size={11} /> {INVOICE_STATUS_LABELS.paid}
      </span>
    );
  }
  if (inv.overdue_days > 0) {
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-red-100 dark:bg-red-950 text-red-700 dark:text-red-300 font-bold text-[11px] whitespace-nowrap">
        <AlertCircle size={11} /> 미납 D+{inv.overdue_days}
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-100 dark:bg-amber-950 text-amber-700 dark:text-amber-300 font-bold text-[11px] whitespace-nowrap">
      <Clock size={11} /> {INVOICE_STATUS_LABELS[inv.status]}
    </span>
  );
};

export const BillingHistorySection: React.FC<BillingHistorySectionProps> = ({
  invoices,
  events,
  loading,
  error,
  onReload,
  taxInfo,
  onOpenInvoiceModal,
  onOpenTaxInfoModal,
  showToast,
}) => {
  const [activeTab, setActiveTab] = useState<'invoices' | 'events'>('invoices');
  const [copiedAccount, setCopiedAccount] = useState(false);
  const [openPayments, setOpenPayments] = useState<string | null>(null);

  const handleCopyAccount = () => {
    navigator.clipboard.writeText(BANK_ACCOUNT.number).then(() => {
      setCopiedAccount(true);
      showToast(`입금 계좌(${BANK_ACCOUNT.bank} ${BANK_ACCOUNT.number})를 복사했습니다.`, 'success');
      setTimeout(() => setCopiedAccount(false), 2000);
    }).catch(() => showToast('복사하지 못했습니다.', 'error'));
  };

  const handleExportExcel = () => {
    if (invoices.length === 0) {
      showToast('내려받을 청구서가 없습니다.', 'error');
      return;
    }
    const rows = invoices.map((inv) => ({
      '청구 월': monthLabel(inv.billing_month),
      '요금제': inv.tier_name || '',
      '좌석': inv.seats,
      '공급가액(원)': inv.supply,
      '부가세(원)': inv.vat,
      '합계(원)': inv.total,
      '입금액(원)': inv.paid_amount,
      '상태': INVOICE_STATUS_LABELS[inv.status],
      '입금 기한': ymd(inv.due_date),
      '입금일': inv.paid_at ? ymd(inv.paid_at) : '',
      '세금계산서 승인번호': inv.tax_invoice_no || '',
    }));
    const ok = exportToExcel(`리드마스터_이용료_청구내역_${new Date().toISOString().slice(0, 10)}`, rows);
    if (ok) showToast('청구 내역 엑셀 파일을 내려받았습니다.', 'success');
  };

  return (
    <div className="bg-card rounded-xl border border-border shadow-xs overflow-hidden transition-colors">
      {/* 제목 */}
      <div className="p-5 sm:p-6 border-b border-border bg-card flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <span className="text-xs font-semibold px-2 py-0.5 rounded-md bg-primary/10 text-primary border border-primary/20 flex items-center gap-1">
              <History size={12} strokeWidth={1.75} /> 청구·입금
            </span>
            <span className="text-xs text-muted-foreground">매달 1일 청구서 발행 · 10일까지 계좌 입금</span>
          </div>
          <h3 className="text-lg sm:text-xl font-bold text-foreground mt-1 tracking-tight">청구서와 입금 내역</h3>
        </div>

        <div className="flex items-center self-start sm:self-auto bg-muted/60 p-1 rounded-lg border border-border">
          <button
            type="button"
            onClick={() => setActiveTab('invoices')}
            className={`px-3.5 py-1.5 text-xs font-semibold rounded-md transition-all flex items-center gap-1.5 cursor-pointer ${
              activeTab === 'invoices' ? 'bg-background text-foreground shadow-2xs' : 'text-muted-foreground hover:text-foreground'
            }`}
          >
            <Receipt size={14} strokeWidth={1.75} /> 청구서
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('events')}
            className={`px-3.5 py-1.5 text-xs font-semibold rounded-md transition-all flex items-center gap-1.5 cursor-pointer ${
              activeTab === 'events' ? 'bg-background text-foreground shadow-2xs' : 'text-muted-foreground hover:text-foreground'
            }`}
          >
            <History size={14} strokeWidth={1.75} /> 청구 이력
          </button>
        </div>
      </div>

      {/* 입금 계좌 · 세금계산서 정보 */}
      <div className="p-5 sm:p-6 border-b border-border grid grid-cols-1 lg:grid-cols-2 gap-6 bg-muted/20">
        <div className="p-5 rounded-xl bg-card border border-border shadow-2xs">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-foreground flex items-center gap-1.5">
              <CreditCard size={15} strokeWidth={1.75} className="text-primary" /> 결제 방법: 계좌 입금
            </span>
          </div>
          <div className="mt-3 space-y-1 text-xs text-muted-foreground">
            <div className="flex items-center justify-between gap-2">
              <span>입금 계좌</span>
              <div className="flex items-center gap-1.5 font-mono font-semibold text-foreground">
                <span>{BANK_ACCOUNT.bank} {BANK_ACCOUNT.number}</span>
                <button
                  onClick={handleCopyAccount}
                  className="p-1 rounded hover:bg-muted text-muted-foreground cursor-pointer"
                  title="계좌번호 복사"
                >
                  {copiedAccount ? <Check size={12} className="text-emerald-500" /> : <Copy size={12} />}
                </button>
              </div>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span>예금주</span>
              <span className="font-semibold text-foreground">{BANK_ACCOUNT.holder}</span>
            </div>
            <p className="pt-2 border-t border-border mt-2">
              입금이 확인되면 운영팀이 직접 완납으로 처리합니다. 입금자명은 회사명으로 적어 주세요.
            </p>
          </div>
        </div>

        <div className="p-5 rounded-xl bg-card border border-border shadow-2xs">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-foreground flex items-center gap-1.5">
              <Building2 size={15} className="text-primary" /> 세금계산서 발행 정보
            </span>
            <button type="button" onClick={onOpenTaxInfoModal} className="text-xs font-semibold text-primary hover:underline cursor-pointer">
              정보 수정
            </button>
          </div>
          <div className="mt-3 grid grid-cols-2 gap-3 text-xs">
            <div>
              <span className="text-muted-foreground">상호</span>
              <div className="font-semibold text-foreground mt-0.5">{taxInfo?.companyName || '미등록'}</div>
            </div>
            <div>
              <span className="text-muted-foreground">사업자등록번호</span>
              <div className="font-semibold font-mono text-foreground mt-0.5">{taxInfo?.businessNumber || '미등록'}</div>
            </div>
            <div>
              <span className="text-muted-foreground">대표자</span>
              <div className="font-semibold text-foreground mt-0.5">{taxInfo?.representativeName || '미등록'}</div>
            </div>
            <div>
              <span className="text-muted-foreground">받을 메일</span>
              <div className="font-semibold text-foreground truncate mt-0.5">{taxInfo?.taxInvoiceEmail || '미등록'}</div>
            </div>
          </div>
          <p className="mt-4 pt-3 border-t border-border text-[11px] text-muted-foreground">
            입금 확인 후 세금계산서(영수)를 발행해 드립니다. 발행되면 아래 표에 승인번호가 나옵니다.
          </p>
        </div>
      </div>

      {loading ? (
        <div className="p-10 flex items-center justify-center gap-2 text-sm text-muted-foreground">
          <RefreshCw size={16} className="animate-spin" /> 청구서를 불러오는 중…
        </div>
      ) : error ? (
        <div className="p-8 text-center space-y-3">
          <p className="text-sm text-destructive">청구 내역을 불러오지 못했습니다: {error}</p>
          {onReload && (
            <button
              type="button"
              onClick={onReload}
              className="px-3 py-1.5 text-xs font-semibold rounded-lg border border-border bg-card hover:bg-muted cursor-pointer"
            >
              다시 불러오기
            </button>
          )}
        </div>
      ) : activeTab === 'invoices' ? (
        <div className="p-5 sm:p-6 space-y-4">
          {invoices.length === 0 ? (
            <div className="p-8 text-center text-sm text-muted-foreground border border-dashed border-border rounded-xl">
              아직 발행된 청구서가 없습니다 (무료 체험 중이거나 첫 청구 전)
            </div>
          ) : (
            <>
              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={handleExportExcel}
                  className="px-3 py-1.5 text-xs font-semibold text-foreground bg-card border border-border hover:bg-muted rounded-xl transition-all shadow-2xs flex items-center gap-1.5 cursor-pointer"
                >
                  <Download size={13} className="text-primary" /> 엑셀로 내려받기
                </button>
              </div>

              <div className="border border-border rounded-xl overflow-x-auto shadow-2xs">
                <table className="w-full text-left text-xs min-w-[860px]">
                  <thead className="bg-muted/50 border-b border-border text-muted-foreground font-bold">
                    <tr>
                      <th className="p-3 whitespace-nowrap">청구 월</th>
                      <th className="p-3 whitespace-nowrap">요금제 · 좌석</th>
                      <th className="p-3 whitespace-nowrap text-right">합계 (부가세 포함)</th>
                      <th className="p-3 whitespace-nowrap text-center">상태</th>
                      <th className="p-3 whitespace-nowrap">입금 기한</th>
                      <th className="p-3 whitespace-nowrap">입금일</th>
                      <th className="p-3 whitespace-nowrap">세금계산서 승인번호</th>
                      <th className="p-3 whitespace-nowrap text-center">보기</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border/60">
                    {invoices.map((inv) => {
                      const remain = Math.max(0, inv.total - (inv.paid_amount || 0));
                      const pays = inv.payments || [];
                      const open = openPayments === inv.id;
                      return (
                        <React.Fragment key={inv.id}>
                          <tr className="hover:bg-muted/30 transition-colors">
                            <td className="p-3 font-semibold text-foreground whitespace-nowrap">{monthLabel(inv.billing_month)}</td>
                            <td className="p-3 text-muted-foreground whitespace-nowrap">
                              {inv.tier_name || '-'} · {inv.seats}석
                            </td>
                            <td className="p-3 text-right font-mono whitespace-nowrap">
                              <div className="font-extrabold text-foreground">{won(inv.total)}</div>
                              {inv.status === 'partial' && (
                                <div className="text-[11px] text-muted-foreground">입금 {won(inv.paid_amount)} · 남은 {won(remain)}</div>
                              )}
                            </td>
                            <td className="p-3 text-center whitespace-nowrap"><StatusBadge inv={inv} /></td>
                            <td className="p-3 font-mono text-muted-foreground whitespace-nowrap">{ymd(inv.due_date)}</td>
                            <td className="p-3 font-mono text-muted-foreground whitespace-nowrap">{inv.paid_at ? ymd(inv.paid_at) : '-'}</td>
                            <td className="p-3 font-mono text-muted-foreground whitespace-nowrap">
                              {inv.tax_invoice_no || (inv.status === 'paid' ? '발행 준비 중' : '-')}
                            </td>
                            <td className="p-3 text-center whitespace-nowrap">
                              <div className="flex items-center justify-center gap-1.5">
                                {pays.length > 0 && (
                                  <button
                                    type="button"
                                    onClick={() => setOpenPayments(open ? null : inv.id)}
                                    className="px-2 py-1 rounded-md bg-card border border-border text-foreground hover:bg-muted font-medium text-[11px] inline-flex items-center gap-0.5 cursor-pointer"
                                  >
                                    입금 {pays.length}건 {open ? <ChevronUp size={11} /> : <ChevronDown size={11} />}
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={() => onOpenInvoiceModal(inv)}
                                  className="px-2.5 py-1 rounded-md bg-primary/10 text-primary border border-primary/20 hover:bg-primary/20 font-medium text-[11px] cursor-pointer"
                                >
                                  청구서
                                </button>
                              </div>
                            </td>
                          </tr>
                          {open && pays.length > 0 && (
                            <tr className="bg-muted/20">
                              <td colSpan={8} className="px-6 py-2.5">
                                <div className="space-y-1">
                                  {pays.map((p) => (
                                    <div key={p.id} className="flex items-center gap-4 text-[11px] text-muted-foreground">
                                      <span className="font-mono">{ymd(p.paid_at)}</span>
                                      <span className="font-mono font-semibold text-foreground">{won(p.amount)}</span>
                                      {p.depositor_name && <span>입금자 {p.depositor_name}</span>}
                                    </div>
                                  ))}
                                </div>
                              </td>
                            </tr>
                          )}
                        </React.Fragment>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      ) : (
        <div className="p-5 sm:p-6">
          {events.length === 0 ? (
            <div className="p-8 text-center text-sm text-muted-foreground border border-dashed border-border rounded-xl">
              아직 청구 이력이 없습니다
            </div>
          ) : (
            <div className="border border-border rounded-xl divide-y divide-border/60">
              {events.map((e, i) => {
                const desc = describeBillingEvent(e);
                return (
                  <div key={e.id ?? `${e.created_at}-${i}`} className="p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-1 text-xs">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="font-semibold text-foreground">{BILLING_EVENT_LABELS[e.event] || e.event}</span>
                      {desc && <span className="text-muted-foreground truncate">{desc}</span>}
                    </div>
                    <span className="font-mono text-muted-foreground whitespace-nowrap">{formatKstDateTime(e.created_at)}</span>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export default BillingHistorySection;
