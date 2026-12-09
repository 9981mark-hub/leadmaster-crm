// 2026-12-09 [KIRO]: 플랫폼 운영자 관리 → 💳 청구·입금 탭 (HOST 전용, DB 073)
// 규칙: 매달 1일 청구서 발행 · 입금 기한 그 달 10일 · 청구 좌석 = 지금 사용 중인 활성 계정 수 (고객사 /billing 과 같은 기준)
//       부가세 = floor(공급가 × 0.1) · 계좌 입금만 · 입금은 HOST가 직접 기록
//       미납 사용 중지는 HOST 버튼으로만 (D+7부터 권장) · 세금계산서는 홈택스에서 직접 발행 후 승인번호 입력
// 금액 계산은 services/platform.ts calculateOrgMonthlyBill 한 곳만 쓴다.
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  RefreshCw, ChevronLeft, ChevronRight, Plus, Trash2, X, Mail, FileText,
  Wallet, Ban, Pencil, AlertTriangle, ChevronDown, ChevronUp,
} from 'lucide-react';
import type { PlatformOrg, OrgFeaturePermissions } from '../../../services/platform';
import { calculateOrgMonthlyBill } from '../../../services/platform';
import { HQ_ORG_ID } from '../../../services/org';
import {
  fetchPlatformBilling, issueInvoice, updateInvoice, voidInvoice, recordPayment, deletePayment,
  setTaxInvoiceNo, suspendUnpaid, sendInvoiceEmail,
  InvoiceRecord, InvoiceLine, BillingEvent, PaymentRecord, IssueInvoiceInput,
  BILLING_EVENT_LABELS, INVOICE_STATUS_LABELS, thisMonthKey, monthLabel, won,
} from '../../../services/billingLedger';
import { describeBillingEvent, formatKstDateTime } from '../../../services/billingService';
import { fetchOrgApplications, OrgApplication } from '../../../services/orgApplicationService';
import { useToast } from '../../../contexts/ToastContext';
import { useConfirmDialog } from '../../../contexts/ConfirmDialogContext';

export interface BillingLedgerTabProps {
  orgs: PlatformOrg[];
  permissionsMap: Record<string, OrgFeaturePermissions>;
  onChanged?: () => void;
}

// ---------- 작은 도우미 ----------
const errMsg = (e: any): string => e?.message || e?.error_description || (typeof e === 'string' ? e : '알 수 없는 오류');
const kstToday = () => new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10);
const ymd = (v?: string | null) => (v ? String(v).slice(0, 10) : '-');
const shiftMonth = (key: string, diff: number) => {
  const [y, m] = key.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + diff, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
};
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * 청구 좌석 = 지금 사용 중인 활성 계정 수 (최소 1).
 * 2026-12-09 [KIRO]: maxSeats 는 "좌석 한도"(기본 20)일 뿐 계약 좌석이 아니다.
 * 고객사 /billing 화면·플랫폼 매출 카드와 같은 기준으로 맞춘다 (테스트 tm 3명인데 20석으로 청구된 문제 수정).
 */
const billedSeats = (org: PlatformOrg, _perm?: OrgFeaturePermissions) =>
  Math.max(1, Number(org.activeMembers || 0));

const trialInfo = (perm?: OrgFeaturePermissions): { onTrial: boolean; daysLeft: number } => {
  if (!perm?.trialExpiresAt) return { onTrial: false, daysLeft: 0 };
  const t = new Date(perm.trialExpiresAt).getTime();
  if (Number.isNaN(t)) return { onTrial: false, daysLeft: 0 };
  return { onTrial: true, daysLeft: Math.ceil((t - Date.now()) / 86400000) };
};

const baseLineFor = (seats: number, perm?: OrgFeaturePermissions) => {
  const bill = calculateOrgMonthlyBill(seats, perm);
  const line: InvoiceLine = {
    label: `기본 좌석 ${seats}석`,
    amount: bill.totalPrice,
    detail: perm?.pricingModel === 'flat_fee' && perm?.flatMonthlyFee ? bill.tierName : `${bill.tierName} · 좌석당 ${won(bill.unitPrice)}`,
  };
  return { bill, line };
};

const statusBadgeClass = (inv: InvoiceRecord) => {
  if (inv.status === 'paid') return 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/50';
  if (inv.status === 'void') return 'bg-muted text-muted-foreground border-border';
  if (inv.overdue_days >= 7) return 'bg-red-50 dark:bg-red-950/40 text-red-700 dark:text-red-300 border-red-200 dark:border-red-800/50';
  if (inv.overdue_days > 0) return 'bg-orange-50 dark:bg-orange-950/40 text-orange-700 dark:text-orange-300 border-orange-200 dark:border-orange-800/50';
  return 'bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300 border-blue-200 dark:border-blue-800/50';
};

const btn = 'px-2 py-1 text-[11px] font-semibold rounded-md border transition-colors disabled:opacity-50 cursor-pointer whitespace-nowrap inline-flex items-center gap-1';
const btnPlain = `${btn} bg-card border-border text-foreground hover:bg-muted`;
const inputCls = 'w-full px-2.5 py-1.5 text-sm rounded-lg bg-background border border-input text-foreground focus:outline-none focus:ring-1 focus:ring-primary';

// ---------- 공통 창 ----------
const Modal: React.FC<{ title: string; onClose: () => void; children: React.ReactNode; footer: React.ReactNode }> = ({ title, onClose, children, footer }) => (
  <div className="fixed inset-0 z-[60] flex items-center justify-center p-3 bg-black/50 backdrop-blur-xs overflow-y-auto">
    <div className="w-full max-w-xl max-h-[92dvh] flex flex-col bg-card text-card-foreground rounded-2xl border border-border shadow-2xl">
      <div className="px-5 py-3.5 border-b border-border flex items-center justify-between shrink-0">
        <h3 className="text-sm font-bold text-foreground">{title}</h3>
        <button type="button" onClick={onClose} className="p-1 rounded-lg text-muted-foreground hover:bg-muted cursor-pointer" title="닫기">
          <X size={16} />
        </button>
      </div>
      <div className="p-5 overflow-y-auto space-y-4 text-sm">{children}</div>
      <div className="px-5 py-3 border-t border-border flex justify-end gap-2 shrink-0">{footer}</div>
    </div>
  </div>
);

// ---------- 청구서 만들기 / 수정 창 ----------
interface EditorProps {
  mode: 'issue' | 'edit';
  org: PlatformOrg;
  perm?: OrgFeaturePermissions;
  month: string;
  invoice?: InvoiceRecord;
  busy: boolean;
  onClose: () => void;
  onSubmit: (input: IssueInvoiceInput) => void;
}

const InvoiceEditor: React.FC<EditorProps> = ({ mode, org, perm, month, invoice, busy, onClose, onSubmit }) => {
  const initialSeats = invoice ? Math.max(1, invoice.seats) : billedSeats(org, perm);
  const [seats, setSeats] = useState<number>(initialSeats);
  // 첫 줄(기본 좌석)은 좌석 수로 자동 계산, 나머지는 직접 넣는 줄 (중도 증설 일할·할인 등)
  const [extras, setExtras] = useState<{ label: string; amount: string }[]>(() =>
    invoice ? (invoice.lines || []).slice(1).map((l) => ({ label: l.label, amount: String(l.amount) })) : []
  );
  const [dueDate, setDueDate] = useState<string>(invoice ? ymd(invoice.due_date) : `${month}-10`);
  const [memo, setMemo] = useState<string>(invoice?.memo || '');
  const trial = trialInfo(perm);
  // 수정할 때 좌석 수를 그대로 두면 처음 발행한 기본 줄 금액을 유지 (요금제가 그 사이에 바뀌었어도)
  const keepOriginalBase = mode === 'edit' && !!invoice && seats === invoice.seats && (invoice.lines || []).length > 0;

  const { bill, line: autoBase } = baseLineFor(seats, perm);
  const baseLine: InvoiceLine = keepOriginalBase ? invoice!.lines[0] : autoBase;
  const tierName = keepOriginalBase ? (invoice!.tier_name || bill.tierName) : bill.tierName;
  const unitPrice = keepOriginalBase ? invoice!.unit_price : bill.unitPrice;

  const extraLines: InvoiceLine[] = extras
    .filter((e) => e.label.trim() || e.amount.trim())
    .map((e) => ({ label: e.label.trim() || '추가 항목', amount: Math.trunc(Number(e.amount.replace(/,/g, '')) || 0) }));
  const lines = [baseLine, ...extraLines];
  const supply = lines.reduce((s, l) => s + l.amount, 0);
  const vat = Math.floor(supply * 0.1);
  const total = supply + vat;
  const badExtra = extras.some((e) => e.amount.trim() && !Number.isFinite(Number(e.amount.replace(/,/g, ''))));
  const invalid = supply < 0 || badExtra || !/^\d{4}-\d{2}-\d{2}$/.test(dueDate) || seats < 1;

  const submit = () => {
    if (invalid) return;
    onSubmit({
      org_id: org.id,
      billing_month: invoice?.billing_month || month,
      tier_name: tierName,
      seats,
      unit_price: unitPrice,
      lines,
      supply,
      vat,
      total,
      due_date: dueDate,
      memo: memo.trim(),
    });
  };

  return (
    <Modal
      title={`${org.name} · ${monthLabel(invoice?.billing_month || month)} 청구서 ${mode === 'issue' ? '만들기' : '수정'}`}
      onClose={onClose}
      footer={
        <>
          <button type="button" onClick={onClose} className="px-4 py-2 text-xs font-semibold rounded-lg border border-border bg-card hover:bg-muted cursor-pointer">취소</button>
          <button
            type="button"
            onClick={submit}
            disabled={busy || invalid}
            className="px-4 py-2 text-xs font-bold rounded-lg bg-primary text-primary-foreground hover:bg-primary/90 disabled:opacity-50 cursor-pointer"
          >
            {busy ? '저장 중…' : mode === 'issue' ? `${won(total)} 청구서 발행` : '수정 저장'}
          </button>
        </>
      }
    >
      {trial.onTrial && (
        <div className="p-3 rounded-lg bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/50 text-xs text-amber-800 dark:text-amber-200 flex gap-2">
          <AlertTriangle size={14} className="shrink-0 mt-0.5" />
          <span>
            이 회사는 아직 무료 체험 중입니다 ({trial.daysLeft > 0 ? `${trial.daysLeft}일 남음` : '체험 기간 끝남'}).
            완납이 기록되면 정기 구독으로 바뀝니다.
          </span>
        </div>
      )}

      <div className="grid grid-cols-3 gap-3 text-xs">
        <div>
          <div className="text-muted-foreground mb-1">청구 좌석</div>
          <input
            type="number"
            min={1}
            value={seats}
            onChange={(e) => setSeats(Math.max(1, Math.floor(Number(e.target.value) || 1)))}
            className={inputCls}
          />
          <div className="text-[11px] text-muted-foreground mt-1">
            지금 사용 {org.activeMembers}명 (청구 기준) · 좌석 한도 {perm?.maxSeats ? `${perm.maxSeats}석` : '무제한'}
          </div>
        </div>
        <div>
          <div className="text-muted-foreground mb-1">요금제</div>
          <div className="font-semibold text-foreground py-1.5">{tierName}</div>
        </div>
        <div>
          <div className="text-muted-foreground mb-1">좌석당 월 단가</div>
          <div className="font-semibold font-mono text-foreground py-1.5">{won(unitPrice)}</div>
        </div>
      </div>

      <div className="space-y-2">
        <div className="text-xs font-semibold text-foreground">청구 항목 (공급가)</div>
        <div className="border border-border rounded-lg divide-y divide-border/60 text-xs">
          <div className="p-2.5 flex items-center justify-between gap-2 bg-muted/30">
            <div className="min-w-0">
              <div className="font-semibold text-foreground">{baseLine.label}</div>
              {baseLine.detail && <div className="text-[11px] text-muted-foreground">{baseLine.detail}</div>}
            </div>
            <span className="font-mono font-semibold text-foreground whitespace-nowrap">{won(baseLine.amount)}</span>
          </div>
          {extras.map((e, idx) => (
            <div key={idx} className="p-2 flex items-center gap-2">
              <input
                value={e.label}
                onChange={(ev) => setExtras((p) => p.map((x, i) => (i === idx ? { ...x, label: ev.target.value } : x)))}
                placeholder="항목 이름 (예: 중도 증설 일할 2석 12/31일)"
                className={`${inputCls} text-xs flex-1`}
              />
              <input
                value={e.amount}
                onChange={(ev) => setExtras((p) => p.map((x, i) => (i === idx ? { ...x, amount: ev.target.value } : x)))}
                placeholder="금액 (할인은 -)"
                inputMode="numeric"
                className={`${inputCls} text-xs w-32 text-right font-mono`}
              />
              <button
                type="button"
                onClick={() => setExtras((p) => p.filter((_, i) => i !== idx))}
                className="p-1.5 rounded-md text-muted-foreground hover:text-destructive hover:bg-muted cursor-pointer"
                title="이 줄 지우기"
              >
                <Trash2 size={13} />
              </button>
            </div>
          ))}
        </div>
        <button
          type="button"
          onClick={() => setExtras((p) => [...p, { label: '', amount: '' }])}
          className={`${btnPlain}`}
        >
          <Plus size={12} /> 항목 추가
        </button>
      </div>

      <div className="p-3 rounded-lg bg-muted/40 border border-border text-xs space-y-1 font-mono">
        <div className="flex justify-between"><span className="font-sans text-muted-foreground">공급가</span><span>{won(supply)}</span></div>
        <div className="flex justify-between"><span className="font-sans text-muted-foreground">부가세 (10%, 원 단위 버림)</span><span>{won(vat)}</span></div>
        <div className="flex justify-between pt-1 border-t border-border font-bold text-sm"><span className="font-sans">합계</span><span className="text-primary">{won(total)}</span></div>
        {supply < 0 && <div className="font-sans text-destructive">공급가가 0원보다 작을 수 없습니다.</div>}
        {badExtra && <div className="font-sans text-destructive">금액은 숫자로 넣어 주세요.</div>}
        {mode === 'edit' && invoice && invoice.paid_amount > 0 && (
          <div className="font-sans text-muted-foreground">이미 입금된 {won(invoice.paid_amount)}보다 작게 바꿀 수 없습니다.</div>
        )}
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
        <label className="space-y-1">
          <span className="text-muted-foreground">입금 기한</span>
          <input type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} className={inputCls} />
        </label>
        <label className="space-y-1 sm:col-span-2">
          <span className="text-muted-foreground">메모 (고객사 청구서에도 보임)</span>
          <textarea value={memo} onChange={(e) => setMemo(e.target.value)} rows={2} maxLength={500} className={inputCls} />
        </label>
      </div>
    </Modal>
  );
};

// ---------- 입금 기록 창 ----------
const PaymentEditor: React.FC<{
  invoice: InvoiceRecord;
  busy: boolean;
  onClose: () => void;
  onSubmit: (amount: number, paidAt: string, depositor: string, note: string) => void;
}> = ({ invoice, busy, onClose, onSubmit }) => {
  const remain = Math.max(0, invoice.total - (invoice.paid_amount || 0));
  const [amount, setAmount] = useState<string>(String(remain));
  const [paidAt, setPaidAt] = useState<string>(kstToday());
  const [depositor, setDepositor] = useState('');
  const [note, setNote] = useState('');
  const n = Math.trunc(Number(amount.replace(/,/g, '')));
  const invalid = !Number.isFinite(n) || n <= 0 || !/^\d{4}-\d{2}-\d{2}$/.test(paidAt);

  return (
    <Modal
      title={`${invoice.org_name || '회사'} · ${monthLabel(invoice.billing_month)} 입금 기록`}
      onClose={onClose}
      footer={
        <>
          <button type="button" onClick={onClose} className="px-4 py-2 text-xs font-semibold rounded-lg border border-border bg-card hover:bg-muted cursor-pointer">취소</button>
          <button
            type="button"
            disabled={busy || invalid}
            onClick={() => onSubmit(n, paidAt, depositor.trim(), note.trim())}
            className="px-4 py-2 text-xs font-bold rounded-lg bg-primary text-primary-foreground hover:bg-primary/90 disabled:opacity-50 cursor-pointer"
          >
            {busy ? '저장 중…' : '입금 기록'}
          </button>
        </>
      }
    >
      <div className="text-xs text-muted-foreground">
        합계 {won(invoice.total)} · 이미 입금 {won(invoice.paid_amount)} · <strong className="text-foreground">남은 금액 {won(remain)}</strong>
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
        <label className="space-y-1">
          <span className="text-muted-foreground">입금액 (원)</span>
          <input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="numeric" className={`${inputCls} font-mono`} />
          {n > remain && remain > 0 && <span className="text-[11px] text-amber-600">남은 금액보다 많습니다.</span>}
        </label>
        <label className="space-y-1">
          <span className="text-muted-foreground">입금일</span>
          <input type="date" value={paidAt} onChange={(e) => setPaidAt(e.target.value)} className={inputCls} />
        </label>
        <label className="space-y-1">
          <span className="text-muted-foreground">입금자명</span>
          <input value={depositor} onChange={(e) => setDepositor(e.target.value)} maxLength={60} className={inputCls} />
        </label>
        <label className="space-y-1">
          <span className="text-muted-foreground">메모</span>
          <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={200} className={inputCls} />
        </label>
      </div>
      <p className="text-[11px] text-muted-foreground">
        완납이 되면 미납으로 중지된 회사는 바로 다시 쓸 수 있게 되고, 체험 중인 회사는 정기 구독으로 바뀝니다.
      </p>
    </Modal>
  );
};

// ---------- 본 화면 ----------
export const BillingLedgerTab: React.FC<BillingLedgerTabProps> = ({ orgs, permissionsMap, onChanged }) => {
  const { showToast } = useToast();
  const { confirm, prompt } = useConfirmDialog();

  const [month, setMonth] = useState<string>(thisMonthKey());
  const [invoices, setInvoices] = useState<InvoiceRecord[]>([]);
  const [events, setEvents] = useState<BillingEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [apps, setApps] = useState<OrgApplication[] | null>(null);

  const [issueOrg, setIssueOrg] = useState<PlatformOrg | null>(null);
  const [editInv, setEditInv] = useState<InvoiceRecord | null>(null);
  const [payInv, setPayInv] = useState<InvoiceRecord | null>(null);
  const [openPays, setOpenPays] = useState<string | null>(null);
  const [openMails, setOpenMails] = useState<string | null>(null);
  const [showAllEvents, setShowAllEvents] = useState(false);

  const load = useCallback(async (m: string) => {
    setLoading(true);
    setLoadError(null);
    try {
      const r = await fetchPlatformBilling(m);
      setInvoices(Array.isArray(r?.invoices) ? r.invoices : []);
      setEvents(Array.isArray(r?.events) ? r.events : []);
    } catch (e) {
      setLoadError(errMsg(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(month); }, [load, month]);

  // 청구서 메일 기본 주소용 (가입 신청서의 세금계산서 메일). 실패해도 화면은 그대로
  useEffect(() => {
    let alive = true;
    fetchOrgApplications().then((a) => { if (alive) setApps(a); }).catch(() => { if (alive) setApps([]); });
    return () => { alive = false; };
  }, []);

  const clientOrgs = useMemo(
    () => orgs.filter((o) => o.id !== HQ_ORG_ID && o.slug !== 'hq').sort((a, b) => a.name.localeCompare(b.name, 'ko')),
    [orgs]
  );
  const orgById = useMemo(() => new Map(orgs.map((o) => [o.id, o])), [orgs]);
  const permOf = useCallback((orgId: string) => permissionsMap[orgId] || orgById.get(orgId)?.permissions, [permissionsMap, orgById]);

  const monthInvoiceOf = useCallback(
    (orgId: string) => invoices.find((i) => i.org_id === orgId && i.billing_month === month && i.status !== 'void') || null,
    [invoices, month]
  );

  const unpaid = useMemo(
    () => invoices
      .filter((i) => (i.status === 'issued' || i.status === 'partial') && i.overdue_days > 0)
      .sort((a, b) => b.overdue_days - a.overdue_days),
    [invoices]
  );

  const summary = useMemo(() => {
    const list = invoices.filter((i) => i.billing_month === month && i.status !== 'void');
    return {
      count: list.length,
      total: list.reduce((s, i) => s + i.total, 0),
      paid: list.reduce((s, i) => s + (i.paid_amount || 0), 0),
      notIssued: clientOrgs.filter((o) => !list.some((i) => i.org_id === o.id)).length,
    };
  }, [invoices, month, clientOrgs]);

  const afterChange = async () => {
    await load(month);
    onChanged?.();
  };

  const run = async (fn: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      showToast(errMsg(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  // ----- 동작 -----
  const handleIssue = (input: IssueInvoiceInput) => run(async () => {
    await issueInvoice(input);
    showToast(`${issueOrg?.name || '회사'} ${monthLabel(input.billing_month)} 청구서를 발행했습니다 (${won(input.total)}).`, 'success');
    setIssueOrg(null);
    await afterChange();
  });

  const handleUpdate = (input: IssueInvoiceInput) => run(async () => {
    if (!editInv) return;
    const { org_id: _o, billing_month: _m, ...patch } = input;
    await updateInvoice(editInv.id, patch);
    showToast('청구서를 고쳤습니다.', 'success');
    setEditInv(null);
    await afterChange();
  });

  const handlePayment = (amount: number, paidAt: string, depositor: string, note: string) => run(async () => {
    if (!payInv) return;
    const r = await recordPayment(payInv.id, amount, paidAt, depositor, note);
    const parts = [`${won(amount)} 입금을 기록했습니다 (${INVOICE_STATUS_LABELS[r.status] || r.status})`];
    if (r.reactivated) parts.push('사용 재개됨');
    if (r.trial_converted) parts.push('정기 구독으로 전환됨');
    showToast(parts.join(' · '), 'success');
    setPayInv(null);
    await afterChange();
  });

  const handleDeletePayment = async (inv: InvoiceRecord, p: PaymentRecord) => {
    const ok = await confirm({
      title: '입금 기록 지우기',
      message: `${inv.org_name || '회사'} ${monthLabel(inv.billing_month)} 청구서의 입금 기록 ${won(p.amount)} (${ymd(p.paid_at)})을 지울까요?\n완납 상태였다면 다시 입금 대기로 돌아갑니다.`,
      variant: 'destructive',
      confirmText: '지우기',
    });
    if (!ok) return;
    await run(async () => {
      await deletePayment(p.id);
      showToast('입금 기록을 지웠습니다.', 'success');
      await afterChange();
    });
  };

  const handleTaxNo = async (inv: InvoiceRecord) => {
    const v = await prompt({
      title: '세금계산서 승인번호',
      message: `홈택스에서 발행한 ${inv.org_name || '회사'} ${monthLabel(inv.billing_month)}분 세금계산서 승인번호를 넣어 주세요. 고객사 청구서 화면에 보입니다.`,
      defaultValue: inv.tax_invoice_no || '',
      placeholder: '예: 20261210-41000000-00000000',
      confirmText: '저장',
    });
    if (v === null) return;
    const no = v.trim();
    if (!no) { showToast('승인번호를 넣어 주세요.', 'error'); return; }
    await run(async () => {
      await setTaxInvoiceNo(inv.id, no);
      showToast('세금계산서 승인번호를 저장했습니다.', 'success');
      await afterChange();
    });
  };

  const defaultEmailFor = (orgId: string): string => {
    const app = (apps || []).find((a) => a.createdOrgId === orgId);
    return app?.taxInvoiceEmail || app?.ownerEmail || orgById.get(orgId)?.ownerInviteEmail || '';
  };

  const handleEmail = async (inv: InvoiceRecord) => {
    const sentBefore = (inv.mail_count || 0) > 0;
    const v = await prompt({
      title: sentBefore ? '청구서 메일 다시 보내기' : '청구서 메일 보내기',
      message:
        `${inv.org_name || '회사'} ${monthLabel(inv.billing_month)} 청구서 (${won(inv.total)})를 아래 주소로 보냅니다. 주소를 확인해 주세요.` +
        (sentBefore
          ? `\n\n이미 ${inv.mail_count}번 보냈습니다 (마지막 ${formatKstDateTime(inv.last_mailed_at)} · ${inv.last_mailed_to || '-'}).` +
            (inv.changed_after_mail ? '\n보낸 뒤 청구서를 수정했으니 다시 보내는 것이 맞습니다.' : '')
          : ''),
      defaultValue: inv.last_mailed_to || defaultEmailFor(inv.org_id),
      placeholder: 'tax@example.com',
      confirmText: sentBefore ? '다시 보내기' : '보내기',
    });
    if (v === null) return;
    const to = v.trim().toLowerCase();
    if (!EMAIL_RE.test(to)) { showToast('메일 주소를 확인해 주세요.', 'error'); return; }
    await run(async () => {
      try {
        const r = await sendInvoiceEmail(inv.id, to);
        if (r && r.ok === false) throw new Error(r.error || '메일을 보내지 못했습니다');
        showToast(`${to}로 청구서 메일을 보냈습니다.`, 'success');
      } finally {
        // 성공·실패 모두 서버에 기록되므로 다시 불러와 "메일 기록"을 갱신한다
        await load(month);
      }
    });
  };

  const handleVoid = async (inv: InvoiceRecord) => {
    const v = await prompt({
      title: '청구서 취소',
      message: `${inv.org_name || '회사'} ${monthLabel(inv.billing_month)} 청구서 (${won(inv.total)})를 취소합니다. 취소 사유를 적어 주세요. 취소한 뒤 같은 달 청구서를 다시 만들 수 있습니다.`,
      placeholder: '예: 좌석 수 잘못 넣음',
      confirmText: '청구서 취소',
    });
    if (v === null) return;
    const reason = v.trim();
    if (!reason) { showToast('취소 사유를 적어 주세요.', 'error'); return; }
    await run(async () => {
      await voidInvoice(inv.id, reason);
      showToast('청구서를 취소했습니다.', 'success');
      await afterChange();
    });
  };

  const handleSuspend = async (inv: InvoiceRecord) => {
    const remain = Math.max(0, inv.total - (inv.paid_amount || 0));
    const ok = await confirm({
      title: '미납으로 사용 중지',
      message:
        `${inv.org_name || '회사'}의 사용을 중지합니다.\n` +
        `· ${monthLabel(inv.billing_month)} 남은 금액 ${won(remain)}${inv.overdue_days > 0 ? ` (기한 지나고 ${inv.overdue_days}일)` : ' (아직 기한 전)'}\n` +
        `· 그 회사 사람들은 로그인할 때 '이용료 미납' 안내를 봅니다.\n` +
        `· 데이터는 그대로 보관됩니다.\n` +
        `· 완납을 기록하면 자동으로 다시 쓸 수 있게 됩니다.`,
      variant: 'destructive',
      confirmText: '사용 중지',
    });
    if (!ok) return;
    await run(async () => {
      await suspendUnpaid(inv.org_id, `${monthLabel(inv.billing_month)} 미납${inv.overdue_days > 0 ? ` D+${inv.overdue_days}` : ''}`);
      showToast(`${inv.org_name || '회사'} 사용을 중지했습니다.`, 'success');
      await afterChange();
    });
  };

  // ----- 청구서 한 장의 버튼 묶음 -----
  // 아래 세 개는 화면 조각을 돌려주는 함수 (컴포넌트로 만들면 그릴 때마다 새로 붙었다 떨어짐)
  const renderActions = (inv: InvoiceRecord) => {
    const open = inv.status === 'issued' || inv.status === 'partial';
    const org = orgById.get(inv.org_id);
    const suspended = org?.status === 'suspended';
    const pays = inv.payments || [];
    return (
      <div className="flex flex-wrap items-center gap-1">
        {open && (
          <button type="button" disabled={busy} onClick={() => setPayInv(inv)} className={`${btn} bg-primary text-primary-foreground border-primary hover:bg-primary/90`}>
            <Wallet size={11} /> 입금 기록
          </button>
        )}
        {pays.length > 0 && (
          <button type="button" onClick={() => setOpenPays(openPays === inv.id ? null : inv.id)} className={btnPlain}>
            입금 {pays.length}건 {openPays === inv.id ? <ChevronUp size={11} /> : <ChevronDown size={11} />}
          </button>
        )}
        <button type="button" disabled={busy} onClick={() => handleTaxNo(inv)} className={btnPlain} title="홈택스 승인번호 넣기">
          <FileText size={11} /> {inv.tax_invoice_no ? '세금계산서 번호 수정' : '세금계산서 번호'}
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => handleEmail(inv)}
          className={inv.changed_after_mail
            ? `${btn} bg-amber-500 text-white border-amber-500 hover:bg-amber-600`
            : btnPlain}
          title={inv.changed_after_mail ? '보낸 뒤 청구서를 수정했습니다. 다시 보내 주세요.' : undefined}
        >
          <Mail size={11} /> {(inv.mail_count || 0) > 0 ? '메일 다시 보내기' : '청구서 메일'}
        </button>
        {(inv.mail_log || []).length > 0 && (
          <button type="button" onClick={() => setOpenMails(openMails === inv.id ? null : inv.id)} className={btnPlain}>
            메일 기록 {(inv.mail_log || []).length}건 {openMails === inv.id ? <ChevronUp size={11} /> : <ChevronDown size={11} />}
          </button>
        )}
        <button type="button" disabled={busy} onClick={() => setEditInv(inv)} className={btnPlain}>
          <Pencil size={11} /> 수정
        </button>
        {pays.length === 0 && (
          <button type="button" disabled={busy} onClick={() => handleVoid(inv)} className={`${btnPlain} hover:text-destructive`}>
            취소
          </button>
        )}
        {open && !suspended && (
          <button
            type="button"
            disabled={busy}
            onClick={() => handleSuspend(inv)}
            className={`${btn} ${inv.overdue_days >= 7
              ? 'bg-red-600 text-white border-red-600 hover:bg-red-700'
              : 'bg-card border-border text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40'}`}
            title={inv.overdue_days >= 7 ? '기한이 7일 넘게 지났습니다' : '보통은 기한 7일 뒤(D+7)에 중지합니다'}
          >
            <Ban size={11} /> 미납으로 사용 중지
          </button>
        )}
        {open && suspended && (
          <span className="text-[11px] font-semibold text-red-600 dark:text-red-400">사용 중지됨</span>
        )}
      </div>
    );
  };

  const renderPayments = (inv: InvoiceRecord) => (
    <div className="mt-2 border border-border rounded-lg divide-y divide-border/60 bg-muted/20">
      {(inv.payments || []).map((p) => (
        <div key={p.id} className="px-2.5 py-1.5 flex items-center gap-3 text-[11px]">
          <span className="font-mono text-muted-foreground">{ymd(p.paid_at)}</span>
          <span className="font-mono font-semibold text-foreground">{won(p.amount)}</span>
          {p.depositor_name && <span className="text-muted-foreground">입금자 {p.depositor_name}</span>}
          {p.note && <span className="text-muted-foreground truncate">{p.note}</span>}
          <button
            type="button"
            disabled={busy}
            onClick={() => handleDeletePayment(inv, p)}
            className="ml-auto p-1 rounded text-muted-foreground hover:text-destructive hover:bg-muted cursor-pointer disabled:opacity-50"
            title="입금 기록 지우기"
          >
            <Trash2 size={12} />
          </button>
        </div>
      ))}
    </div>
  );

  const renderInvoiceCell = (inv: InvoiceRecord) => {
    const remain = Math.max(0, inv.total - (inv.paid_amount || 0));
    return (
      <div className="space-y-0.5 text-xs">
        <div className="flex items-center gap-1.5 flex-wrap">
          <span className="font-mono font-bold text-foreground">{won(inv.total)}</span>
          <span className={`px-1.5 py-0.5 rounded-md border text-[10px] font-bold ${statusBadgeClass(inv)}`}>
            {INVOICE_STATUS_LABELS[inv.status]}{inv.overdue_days > 0 ? ` · D+${inv.overdue_days}` : ''}
          </span>
        </div>
        <div className="text-[11px] text-muted-foreground">
          기한 {ymd(inv.due_date)} · 입금 {won(inv.paid_amount)}{inv.status === 'partial' ? ` · 남은 ${won(remain)}` : ''}
          {inv.tax_invoice_no ? ` · 세금계산서 ${inv.tax_invoice_no}` : ''}
        </div>
        <div className="text-[11px] text-muted-foreground">{inv.tier_name || '-'} · {inv.seats}석</div>
        {renderMailLine(inv)}
      </div>
    );
  };

  // 메일 보냈는지 한 줄 (DB 075 mail_log)
  const renderMailLine = (inv: InvoiceRecord) => {
    const last = (inv.mail_log || [])[0];
    if (!inv.mail_count && !last) {
      return <div className="text-[11px] text-muted-foreground">✉️ 메일 아직 안 보냄</div>;
    }
    return (
      <div className="text-[11px] space-y-0.5">
        {(inv.mail_count || 0) > 0 && (
          <div className="text-emerald-600 dark:text-emerald-400 font-semibold">
            ✅ 메일 보냄 {formatKstDateTime(inv.last_mailed_at)} · {inv.last_mailed_to || '-'}
            {(inv.mail_count || 0) > 1 ? ` (총 ${inv.mail_count}번)` : ''}
          </div>
        )}
        {inv.changed_after_mail && (
          <div className="text-amber-600 dark:text-amber-400 font-semibold">⚠️ 보낸 뒤 청구서를 수정했습니다 → [메일 다시 보내기]</div>
        )}
        {last && !last.ok && (
          <div className="text-red-600 dark:text-red-400 font-semibold">
            ❌ 마지막 발송 실패 {formatKstDateTime(last.at)} · {last.to || '-'}{last.error ? ` · ${last.error}` : ''}
          </div>
        )}
      </div>
    );
  };

  const renderMails = (inv: InvoiceRecord) => (
    <div className="mt-2 border border-border rounded-lg divide-y divide-border/60 bg-muted/20">
      {(inv.mail_log || []).map((m, idx) => (
        <div key={`${m.at}-${idx}`} className="px-2.5 py-1.5 flex items-center gap-3 text-[11px]">
          <span className="font-mono text-muted-foreground">{formatKstDateTime(m.at)}</span>
          <span className={m.ok ? 'text-emerald-600 dark:text-emerald-400 font-semibold' : 'text-red-600 dark:text-red-400 font-semibold'}>
            {m.ok ? '보냄' : '실패'}
          </span>
          <span className="text-foreground">{m.to || '-'}</span>
          {m.error && <span className="text-muted-foreground truncate">{m.error}</span>}
        </div>
      ))}
    </div>
  );

  const editOrg = editInv ? orgById.get(editInv.org_id) : null;
  const shownEvents = showAllEvents ? events : events.slice(0, 20);

  return (
    <div className="space-y-6">
      {/* 달 고르기 · 요약 */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <button type="button" onClick={() => setMonth((m) => shiftMonth(m, -1))} className="p-1.5 rounded-lg border border-border bg-card hover:bg-muted cursor-pointer" title="이전 달">
            <ChevronLeft size={15} />
          </button>
          <input
            type="month"
            value={month}
            onChange={(e) => e.target.value && setMonth(e.target.value)}
            className="px-2.5 py-1.5 text-sm rounded-lg bg-background border border-input text-foreground"
          />
          <button type="button" onClick={() => setMonth((m) => shiftMonth(m, 1))} className="p-1.5 rounded-lg border border-border bg-card hover:bg-muted cursor-pointer" title="다음 달">
            <ChevronRight size={15} />
          </button>
          {month !== thisMonthKey() && (
            <button type="button" onClick={() => setMonth(thisMonthKey())} className={btnPlain}>이번 달</button>
          )}
          <button type="button" onClick={() => load(month)} disabled={loading} className="p-1.5 rounded-lg border border-border bg-card hover:bg-muted cursor-pointer disabled:opacity-50" title="새로고침">
            <RefreshCw size={15} className={loading ? 'animate-spin' : ''} />
          </button>
        </div>
        <div className="flex flex-wrap gap-2 text-xs">
          <span className="px-2.5 py-1 rounded-lg bg-muted/50 border border-border">{monthLabel(month)} 청구 {summary.count}건 · {won(summary.total)}</span>
          <span className="px-2.5 py-1 rounded-lg bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200/70 dark:border-emerald-800/40 text-emerald-700 dark:text-emerald-300">입금 {won(summary.paid)}</span>
          {summary.notIssued > 0 && (
            <span className="px-2.5 py-1 rounded-lg bg-amber-50 dark:bg-amber-950/30 border border-amber-200/70 dark:border-amber-800/40 text-amber-700 dark:text-amber-300">청구서 없는 회사 {summary.notIssued}곳</span>
          )}
          {unpaid.length > 0 && (
            <span className="px-2.5 py-1 rounded-lg bg-red-50 dark:bg-red-950/30 border border-red-200/70 dark:border-red-800/40 text-red-700 dark:text-red-300">미납 {unpaid.length}건</span>
          )}
        </div>
      </div>

      {loadError && (
        <div className="p-3 rounded-lg bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-800/50 text-xs text-red-700 dark:text-red-300">
          청구 내역을 불러오지 못했습니다: {loadError}
        </div>
      )}

      {/* 회사별 이 달 청구서 */}
      <div className="bg-card rounded-xl border border-border overflow-hidden">
        <div className="px-4 py-3 border-b border-border text-sm font-bold text-foreground">회사별 {monthLabel(month)} 청구서</div>
        {clientOrgs.length === 0 ? (
          <div className="p-6 text-center text-xs text-muted-foreground">고객사가 없습니다.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs min-w-[900px]">
              <thead className="bg-muted/50 border-b border-border text-muted-foreground font-semibold">
                <tr>
                  <th className="p-3 whitespace-nowrap">회사</th>
                  <th className="p-3 whitespace-nowrap">구분</th>
                  <th className="p-3 whitespace-nowrap">이 달 청구서</th>
                  <th className="p-3 whitespace-nowrap">할 일</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/60">
                {clientOrgs.map((o) => {
                  const perm = permOf(o.id);
                  const trial = trialInfo(perm);
                  const inv = monthInvoiceOf(o.id);
                  const seats = billedSeats(o, perm);
                  const preview = calculateOrgMonthlyBill(seats, perm);
                  return (
                    <tr key={o.id} className="align-top hover:bg-muted/20">
                      <td className="p-3">
                        <div className="font-semibold text-foreground">{o.name}</div>
                        <div className="text-[11px] text-muted-foreground">
                          사용 {o.activeMembers}명 · 좌석 한도 {perm?.maxSeats ? `${perm.maxSeats}석` : '무제한'}
                          {o.status === 'suspended' && <span className="ml-1 text-red-600 dark:text-red-400 font-semibold">· 사용 중지</span>}
                        </div>
                      </td>
                      <td className="p-3 whitespace-nowrap">
                        {trial.onTrial ? (
                          <span className={`font-semibold ${trial.daysLeft > 3 ? 'text-amber-600' : 'text-red-600'}`}>
                            {trial.daysLeft > 0 ? `체험 중 ${trial.daysLeft}일 남음` : '체험 기간 끝남'}
                          </span>
                        ) : (
                          <span className="font-semibold text-foreground">정기 구독</span>
                        )}
                      </td>
                      <td className="p-3">
                        {inv ? (
                          <>
                            {renderInvoiceCell(inv)}
                            {openPays === inv.id && (inv.payments || []).length > 0 && renderPayments(inv)}
                            {openMails === inv.id && (inv.mail_log || []).length > 0 && renderMails(inv)}
                          </>
                        ) : (
                          <span className="text-muted-foreground">
                            없음 <span className="text-[11px]">(예상 {seats}석 · 공급가 {won(preview.totalPrice)})</span>
                          </span>
                        )}
                      </td>
                      <td className="p-3">
                        {inv ? (
                          renderActions(inv)
                        ) : (
                          <button type="button" disabled={busy || loading} onClick={() => setIssueOrg(o)} className={`${btn} bg-primary text-primary-foreground border-primary hover:bg-primary/90`}>
                            <Plus size={11} /> 청구서 만들기
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* 미납 목록 (모든 달) */}
      <div className="bg-card rounded-xl border border-border overflow-hidden">
        <div className="px-4 py-3 border-b border-border text-sm font-bold text-foreground flex items-center gap-2">
          미납 목록 <span className="text-xs font-normal text-muted-foreground">입금 기한이 지난 청구서 (모든 달) · 보통 D+7에 사용 중지</span>
        </div>
        {unpaid.length === 0 ? (
          <div className="p-6 text-center text-xs text-muted-foreground">기한이 지난 미납 청구서가 없습니다.</div>
        ) : (
          <div className="divide-y divide-border/60">
            {unpaid.map((inv) => (
              <div key={inv.id} className="p-3 flex flex-col lg:flex-row lg:items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-foreground">
                    {inv.org_name || orgById.get(inv.org_id)?.name || '회사'} · {monthLabel(inv.billing_month)}
                  </div>
                  {renderInvoiceCell(inv)}
                  {openPays === inv.id && (inv.payments || []).length > 0 && renderPayments(inv)}
                  {openMails === inv.id && (inv.mail_log || []).length > 0 && renderMails(inv)}
                </div>
                {renderActions(inv)}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* 최근 청구 이력 */}
      <div className="bg-card rounded-xl border border-border overflow-hidden">
        <div className="px-4 py-3 border-b border-border text-sm font-bold text-foreground">최근 청구 이력</div>
        {events.length === 0 ? (
          <div className="p-6 text-center text-xs text-muted-foreground">아직 이력이 없습니다.</div>
        ) : (
          <>
            <div className="divide-y divide-border/60">
              {shownEvents.map((e, i) => {
                const desc = describeBillingEvent(e);
                return (
                  <div key={e.id ?? `${e.created_at}-${i}`} className="px-4 py-2 flex flex-col sm:flex-row sm:items-center justify-between gap-1 text-xs">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="font-semibold text-foreground whitespace-nowrap">{e.org_name || '-'}</span>
                      <span className="text-foreground whitespace-nowrap">{BILLING_EVENT_LABELS[e.event] || e.event}</span>
                      {desc && <span className="text-muted-foreground truncate">{desc}</span>}
                    </div>
                    <span className="font-mono text-muted-foreground whitespace-nowrap">{formatKstDateTime(e.created_at)}</span>
                  </div>
                );
              })}
            </div>
            {events.length > 20 && (
              <div className="p-2 text-center border-t border-border">
                <button type="button" onClick={() => setShowAllEvents((v) => !v)} className="text-xs font-semibold text-primary hover:underline cursor-pointer">
                  {showAllEvents ? '줄이기' : `더 보기 (${events.length}건)`}
                </button>
              </div>
            )}
          </>
        )}
      </div>

      {issueOrg && (
        <InvoiceEditor
          mode="issue"
          org={issueOrg}
          perm={permOf(issueOrg.id)}
          month={month}
          busy={busy}
          onClose={() => setIssueOrg(null)}
          onSubmit={handleIssue}
        />
      )}
      {editInv && editOrg && (
        <InvoiceEditor
          mode="edit"
          org={editOrg}
          perm={permOf(editOrg.id)}
          month={editInv.billing_month}
          invoice={editInv}
          busy={busy}
          onClose={() => setEditInv(null)}
          onSubmit={handleUpdate}
        />
      )}
      {payInv && (
        <PaymentEditor invoice={payInv} busy={busy} onClose={() => setPayInv(null)} onSubmit={handlePayment} />
      )}
    </div>
  );
};

export default BillingLedgerTab;
