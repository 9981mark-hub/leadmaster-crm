// 2026-12-09 [KIRO]: 실제 청구서(DB 073 InvoiceRecord) 보기·인쇄·복사. 지어낸 청구서 대신 쓴다.
import React, { useState } from 'react';
import { X, Printer, Copy, Check, Download, FileText } from 'lucide-react';
import {
  OrgTaxInfo, generateOfficialInvoiceMarkdown, invoiceDocNo,
  PROVIDER_NAME, PROVIDER_REPRESENTATIVE, PROVIDER_EMAIL, PROVIDER_BUSINESS_NO,
} from '../../services/billingService';
import {
  InvoiceRecord, InvoiceLine, BANK_ACCOUNT, INVOICE_STATUS_LABELS, monthLabel, won,
} from '../../services/billingLedger';
import { useToast } from '../../contexts/ToastContext';

interface OrgInvoiceModalProps {
  invoice: InvoiceRecord | null;
  taxInfo: OrgTaxInfo;
  ownerEmail?: string;
  isOpen?: boolean;
  onClose: () => void;
  showToast?: (msg: string, type?: 'success' | 'error') => void;
}

const ymd = (v?: string | null) => (v ? String(v).slice(0, 10) : '-');

const statusClass = (s: InvoiceRecord['status']) =>
  s === 'paid'
    ? 'bg-emerald-100 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300'
    : s === 'partial'
    ? 'bg-amber-100 dark:bg-amber-950 text-amber-700 dark:text-amber-300'
    : s === 'void'
    ? 'bg-muted text-muted-foreground'
    : 'bg-blue-100 dark:bg-blue-950 text-blue-700 dark:text-blue-300';

export const OrgInvoiceModal: React.FC<OrgInvoiceModalProps> = ({
  invoice,
  taxInfo,
  ownerEmail,
  onClose,
  showToast: propShowToast,
}) => {
  const { showToast: ctxShowToast } = useToast();
  const triggerToast = propShowToast || ctxShowToast;
  const [copied, setCopied] = useState(false);

  if (!invoice) return null;
  const safeTax: Partial<OrgTaxInfo> = taxInfo || {};
  const docNo = invoiceDocNo(invoice);
  const remain = Math.max(0, invoice.total - (invoice.paid_amount || 0));
  const lines: InvoiceLine[] = invoice.lines && invoice.lines.length > 0
    ? invoice.lines
    : [{ label: `기본 이용료 (${invoice.seats}석 × ${won(invoice.unit_price)})`, amount: invoice.supply }];

  const text = () => generateOfficialInvoiceMarkdown(invoice, safeTax, ownerEmail);

  const handleCopy = () => {
    navigator.clipboard.writeText(text()).then(() => {
      setCopied(true);
      triggerToast('청구서 내용을 복사했습니다.', 'success');
      setTimeout(() => setCopied(false), 2000);
    }).catch(() => triggerToast('복사하지 못했습니다.', 'error'));
  };

  const handleDownloadTxt = () => {
    const blob = new Blob([text()], { type: 'text/plain;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `청구서_${docNo}.txt`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-2.5 sm:p-5 bg-background/80 backdrop-blur-xs animate-in fade-in duration-200 overflow-y-auto">
      <div className="relative w-full max-w-3xl max-h-[90dvh] sm:max-h-[88vh] my-auto flex flex-col rounded-2xl bg-card border border-border shadow-2xl overflow-hidden text-card-foreground">
        {/* 위 버튼 줄 (인쇄 안 됨) */}
        <div className="p-4 sm:p-5 border-b border-border flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 bg-card shrink-0 print:hidden">
          <div className="flex items-start sm:items-center justify-between gap-2.5 min-w-0">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-8 h-8 rounded-lg bg-primary/10 border border-primary/20 text-primary flex items-center justify-center shrink-0">
                <FileText size={18} strokeWidth={1.75} />
              </div>
              <div className="min-w-0">
                <h3 className="text-sm sm:text-base font-bold text-foreground truncate">
                  {monthLabel(invoice.billing_month)} 이용료 청구서
                </h3>
                <p className="text-xs text-muted-foreground font-mono truncate">청구서 번호: {docNo}</p>
              </div>
            </div>
            <button
              onClick={onClose}
              className="sm:hidden p-1.5 rounded-xl text-muted-foreground hover:text-foreground hover:bg-muted transition-colors shrink-0 cursor-pointer"
              title="닫기"
            >
              <X size={18} />
            </button>
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            <button
              onClick={() => window.print()}
              className="px-2.5 sm:px-3 py-1.5 text-xs font-semibold text-foreground bg-secondary border border-border hover:bg-muted rounded-xl transition-colors flex items-center gap-1.5 cursor-pointer shadow-2xs whitespace-nowrap shrink-0"
            >
              <Printer size={13} strokeWidth={1.75} className="shrink-0" /> 인쇄
            </button>
            <button
              onClick={handleCopy}
              className="px-2.5 sm:px-3 py-1.5 text-xs font-semibold text-foreground bg-secondary border border-border hover:bg-muted rounded-xl transition-colors flex items-center gap-1.5 cursor-pointer shadow-2xs whitespace-nowrap shrink-0"
            >
              {copied ? <Check size={13} className="text-primary shrink-0" strokeWidth={2} /> : <Copy size={13} strokeWidth={1.75} className="shrink-0" />}
              {copied ? '복사됨' : '글 복사'}
            </button>
            <button
              onClick={handleDownloadTxt}
              className="hidden sm:flex px-3 py-1.5 text-xs font-semibold text-foreground bg-secondary border border-border hover:bg-muted rounded-xl transition-colors items-center gap-1.5 cursor-pointer shadow-2xs whitespace-nowrap shrink-0"
            >
              <Download size={13} strokeWidth={1.75} /> 파일 저장
            </button>
            <button
              onClick={onClose}
              className="hidden sm:inline-flex p-1.5 rounded-xl text-muted-foreground hover:text-foreground hover:bg-muted transition-colors ml-1 cursor-pointer"
              title="닫기"
            >
              <X size={18} />
            </button>
          </div>
        </div>

        {/* 인쇄되는 본문 */}
        <div id="printable-invoice" className="flex-1 overflow-y-auto p-6 sm:p-10 space-y-8 bg-card text-card-foreground custom-scrollbar">
          <div className="border-b border-border pb-6 flex flex-col sm:flex-row sm:items-end justify-between gap-4">
            <div>
              <div className="text-primary font-bold text-xs tracking-wider">리드마스터 CRM</div>
              <h1 className="text-2xl sm:text-3xl font-black text-foreground mt-1">월 이용료 청구서</h1>
              <span className={`inline-flex mt-2 px-2.5 py-0.5 rounded-full text-[11px] font-bold ${statusClass(invoice.status)}`}>
                {INVOICE_STATUS_LABELS[invoice.status]}
              </span>
            </div>
            <div className="text-xs font-mono text-muted-foreground space-y-1 sm:text-right">
              <div><strong>청구서 번호:</strong> {docNo}</div>
              <div><strong>발행일:</strong> {ymd(invoice.issued_at)}</div>
              <div><strong>청구 기간:</strong> {monthLabel(invoice.billing_month)} (1개월)</div>
              <div><strong>입금 기한:</strong> <span className="text-destructive font-bold">{ymd(invoice.due_date)}까지</span></div>
            </div>
          </div>

          {/* 공급자 · 공급받는 자 */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6 text-xs">
            <div className="p-4 rounded-xl border border-border bg-muted/30 space-y-2">
              <div className="font-bold text-foreground pb-2 border-b border-border">[공급자]</div>
              <Row label="상호" value={PROVIDER_NAME} bold />
              <Row label="대표자" value={PROVIDER_REPRESENTATIVE} />
              {PROVIDER_BUSINESS_NO && <Row label="사업자등록번호" value={PROVIDER_BUSINESS_NO} mono />}
              <Row label="문의" value={PROVIDER_EMAIL} mono />
            </div>
            <div className="p-4 rounded-xl border border-border bg-muted/30 space-y-2">
              <div className="font-bold text-foreground pb-2 border-b border-border">[공급받는 자]</div>
              <Row label="상호" value={safeTax.companyName || invoice.org_name || '미등록'} bold />
              <Row label="대표자" value={safeTax.representativeName || '미등록'} />
              <Row label="사업자등록번호" value={safeTax.businessNumber || '미등록'} mono />
              <Row label="세금계산서 받을 메일" value={safeTax.taxInvoiceEmail || ownerEmail || '미등록'} mono />
            </div>
          </div>

          {/* 청구 내역 */}
          <div className="space-y-3">
            <h4 className="text-xs font-bold text-muted-foreground">청구 내역</h4>
            <div className="border border-border rounded-xl overflow-hidden text-xs">
              <div className="p-3 bg-muted/40 border-b border-border text-muted-foreground flex flex-wrap gap-x-4 gap-y-1">
                <span>요금제: <strong className="text-foreground">{invoice.tier_name || '-'}</strong></span>
                <span>청구 좌석: <strong className="text-foreground">{invoice.seats}석</strong></span>
                <span>좌석당 월 단가: <strong className="text-foreground font-mono">{won(invoice.unit_price)}</strong></span>
              </div>
              <table className="w-full text-left">
                <thead className="bg-muted/50 border-b border-border text-muted-foreground font-semibold">
                  <tr>
                    <th className="py-2.5 px-3">항목</th>
                    <th className="py-2.5 px-3 text-right whitespace-nowrap">금액 (공급가)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/60">
                  {lines.map((l, i) => (
                    <tr key={i}>
                      <td className="py-2.5 px-3 text-foreground">
                        {l.label}
                        {l.detail && <span className="text-muted-foreground"> · {l.detail}</span>}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono font-semibold text-foreground whitespace-nowrap">{won(l.amount)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <div className="p-4 bg-muted/40 border-t border-border space-y-1.5">
                <div className="flex justify-between font-mono">
                  <span className="font-sans text-muted-foreground">공급가액</span>
                  <span className="font-semibold text-foreground">{won(invoice.supply)}</span>
                </div>
                <div className="flex justify-between font-mono">
                  <span className="font-sans text-muted-foreground">부가세 (10%)</span>
                  <span className="text-muted-foreground">{won(invoice.vat)}</span>
                </div>
                <div className="flex justify-between items-baseline pt-2 border-t border-border">
                  <span className="font-bold text-foreground text-sm">합계 (부가세 포함)</span>
                  <span className="text-xl sm:text-2xl font-black text-primary font-mono">{won(invoice.total)}</span>
                </div>
                {invoice.paid_amount > 0 && (
                  <div className="flex justify-between font-mono pt-1">
                    <span className="font-sans text-muted-foreground">입금 확인 {invoice.paid_at ? `(${ymd(invoice.paid_at)})` : ''}</span>
                    <span className="text-emerald-600 dark:text-emerald-400 font-semibold">{won(invoice.paid_amount)}</span>
                  </div>
                )}
                {invoice.status !== 'paid' && invoice.status !== 'void' && (
                  <div className="flex justify-between font-mono">
                    <span className="font-sans text-muted-foreground">남은 금액</span>
                    <span className="text-destructive font-bold">{won(remain)}</span>
                  </div>
                )}
              </div>
            </div>
            {invoice.memo && <p className="text-xs text-muted-foreground">메모: {invoice.memo}</p>}
          </div>

          {/* 입금 안내 */}
          <div className="p-5 rounded-xl border border-border bg-muted/30 text-xs space-y-2">
            <div className="font-bold text-foreground">입금 안내</div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-muted-foreground">
              <div>• <strong className="text-foreground">은행:</strong> {BANK_ACCOUNT.bank}</div>
              <div>• <strong className="text-foreground">계좌번호:</strong> <span className="font-mono font-bold text-foreground">{BANK_ACCOUNT.number}</span></div>
              <div>• <strong className="text-foreground">예금주:</strong> {BANK_ACCOUNT.holder}</div>
              <div>• <strong className="text-foreground">입금자명:</strong> {[safeTax.companyName, safeTax.representativeName].filter(Boolean).join('_') || '회사명'}</div>
            </div>
            <p className="text-muted-foreground pt-1">입금 확인 후 세금계산서(영수)를 발행해 드립니다. 문의: {PROVIDER_EMAIL}</p>
            {invoice.tax_invoice_no && (
              <p className="text-foreground">
                세금계산서 승인번호: <span className="font-mono font-semibold">{invoice.tax_invoice_no}</span>
                {invoice.tax_invoice_issued_at ? ` (${ymd(invoice.tax_invoice_issued_at)} 발행)` : ''}
              </p>
            )}
          </div>

          {invoice.payments && invoice.payments.length > 0 && (
            <div className="space-y-2 text-xs">
              <div className="font-bold text-foreground">입금 기록</div>
              <div className="border border-border rounded-xl divide-y divide-border/60">
                {invoice.payments.map((p) => (
                  <div key={p.id} className="p-2.5 flex items-center justify-between gap-2">
                    <span className="text-muted-foreground font-mono">{ymd(p.paid_at)}{p.depositor_name ? ` · ${p.depositor_name}` : ''}</span>
                    <span className="font-mono font-semibold text-foreground">{won(p.amount)}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* 아래 버튼 줄 (인쇄 안 됨) */}
        <div className="p-4 border-t border-border bg-card flex items-center justify-end gap-2 shrink-0 print:hidden">
          <button
            onClick={() => window.print()}
            className="px-4 py-2.5 rounded-xl border border-border bg-secondary hover:bg-muted text-foreground text-xs font-bold flex items-center gap-1.5 transition-colors cursor-pointer"
          >
            <Printer size={14} /> 인쇄
          </button>
          <button
            onClick={onClose}
            className="px-5 py-2.5 rounded-xl bg-secondary hover:bg-muted text-foreground border border-border text-xs font-bold transition-colors cursor-pointer shadow-2xs"
          >
            닫기
          </button>
        </div>
      </div>
    </div>
  );
};

const Row: React.FC<{ label: string; value: string; bold?: boolean; mono?: boolean }> = ({ label, value, bold, mono }) => (
  <div className="flex justify-between gap-3">
    <span className="text-muted-foreground shrink-0">{label}</span>
    <span className={`text-foreground text-right break-all ${bold ? 'font-bold' : ''} ${mono ? 'font-mono' : ''}`}>{value}</span>
  </div>
);

export default OrgInvoiceModal;
