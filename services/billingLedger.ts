// 2026-12-09 [KIRO]: 실제 청구서·입금 기록 (DB 073). 지어낸 빌링 내역(X-17) 대신 쓴다.
// 금액 계산은 services/platform.ts calculateOrgMonthlyBill 한 곳. 서버는 받은 금액을 검사·저장만 한다.
import { supabase } from './supabase';

const need = () => {
  if (!supabase) throw new Error('서버 연결이 없습니다');
  return supabase;
};

export type InvoiceStatus = 'issued' | 'partial' | 'paid' | 'void';

export interface InvoiceLine { label: string; amount: number; detail?: string }
export interface PaymentRecord {
  id: string; invoice_id: string; org_id: string; amount: number; paid_at: string;
  depositor_name: string | null; note: string | null; created_at: string;
}
export interface InvoiceRecord {
  id: string; org_id: string; org_name?: string; billing_month: string; status: InvoiceStatus;
  tier_name: string | null; seats: number; unit_price: number; lines: InvoiceLine[];
  supply: number; vat: number; total: number; due_date: string; issued_at: string;
  paid_amount: number; paid_at: string | null; tax_invoice_no: string | null; tax_invoice_issued_at: string | null;
  memo: string | null; overdue_days: number; payments: PaymentRecord[];
  /** 메일 발송 기록 (DB 075). 최신순 */
  mail_log?: Array<{ at: string; to: string | null; ok: boolean; error: string | null }>;
  mail_count?: number;
  last_mailed_at?: string | null;
  last_mailed_to?: string | null;
  /** 마지막으로 보낸 뒤 청구서를 수정함 → 다시 보내야 함 */
  changed_after_mail?: boolean;
}
export interface BillingEvent {
  id?: number; org_id?: string; org_name?: string; event: string; detail: Record<string, any>; created_at: string;
}

export const BILLING_EVENT_LABELS: Record<string, string> = {
  invoice_issued: '청구서 발행',
  invoice_updated: '청구서 수정',
  invoice_void: '청구서 취소',
  payment_recorded: '입금 확인',
  payment_deleted: '입금 기록 삭제',
  tax_invoice_set: '세금계산서 발행',
  invoice_mailed: '청구서 메일 발송',
  invoice_mail_failed: '청구서 메일 실패',
  suspended_unpaid: '미납으로 사용 중지',
  reactivated: '사용 재개',
  trial_converted: '무료 체험 → 정기 구독 전환',
};

export const INVOICE_STATUS_LABELS: Record<InvoiceStatus, string> = {
  issued: '입금 대기',
  partial: '일부 입금',
  paid: '완납',
  void: '취소',
};

/** 입금 계좌 (D7 결정 12-07) */
export const BANK_ACCOUNT = { bank: '카카오뱅크', number: '3333-35-6862273', holder: '진성호(몬스터랩)' };

export const thisMonthKey = () => {
  const d = new Date(Date.now() + 9 * 3600_000);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
};
export const monthLabel = (key: string) => {
  const [y, m] = key.split('-');
  return `${y}년 ${Number(m)}월`;
};
export const won = (v: number) => `₩${Number(v || 0).toLocaleString('ko-KR')}`;

// ---------------- HOST ----------------
export const fetchPlatformBilling = async (month?: string): Promise<{ month: string; invoices: InvoiceRecord[]; events: BillingEvent[] }> => {
  const { data, error } = await need().rpc('platform_billing_overview', { p_month: month || null });
  if (error) throw error;
  return data as any;
};

export interface IssueInvoiceInput {
  org_id: string; billing_month: string; tier_name: string; seats: number; unit_price: number;
  lines: InvoiceLine[]; supply: number; vat: number; total: number; due_date: string; memo?: string;
}
export const issueInvoice = async (input: IssueInvoiceInput): Promise<string> => {
  const { data, error } = await need().rpc('platform_issue_invoice', { p: input });
  if (error) throw error;
  return data as string;
};
export const updateInvoice = async (id: string, patch: Partial<IssueInvoiceInput>): Promise<void> => {
  const { error } = await need().rpc('platform_update_invoice', { p_id: id, p: patch });
  if (error) throw error;
};
export const voidInvoice = async (id: string, reason: string): Promise<void> => {
  const { error } = await need().rpc('platform_void_invoice', { p_id: id, p_reason: reason });
  if (error) throw error;
};
export const recordPayment = async (invoiceId: string, amount: number, paidAt: string, depositor?: string, note?: string):
  Promise<{ status: InvoiceStatus; paid_amount: number; reactivated: boolean; trial_converted: boolean }> => {
  const { data, error } = await need().rpc('platform_record_payment', {
    p_invoice: invoiceId, p_amount: amount, p_paid_at: paidAt, p_depositor: depositor || null, p_note: note || null,
  });
  if (error) throw error;
  return data as any;
};
export const deletePayment = async (paymentId: string): Promise<void> => {
  const { error } = await need().rpc('platform_delete_payment', { p_payment: paymentId });
  if (error) throw error;
};
export const setTaxInvoiceNo = async (invoiceId: string, no: string, issuedAt?: string): Promise<void> => {
  const { error } = await need().rpc('platform_set_tax_invoice', { p_invoice: invoiceId, p_no: no, p_issued_at: issuedAt || null });
  if (error) throw error;
};
export const suspendUnpaid = async (orgId: string, note?: string): Promise<void> => {
  const { error } = await need().rpc('platform_suspend_unpaid', { p_org: orgId, p_note: note || null });
  if (error) throw error;
};

/** 청구서 메일 발송: 서버 함수 send-invite-email 의 action 'invoice' (Brevo, HOST만) */
export const sendInvoiceEmail = async (invoiceId: string, toEmail: string): Promise<{ ok: boolean; error?: string }> => {
  const { data, error } = await need().functions.invoke('send-invite-email', { body: { action: 'invoice', invoiceId, toEmail } });
  if (error) throw error;
  return data;
};

// ---------------- 고객사 (대표·Tier3) ----------------
export const fetchMyBilling = async (): Promise<{ invoices: InvoiceRecord[]; events: BillingEvent[] }> => {
  const { data, error } = await need().rpc('get_my_billing');
  if (error) throw error;
  return data as any;
};

export interface BillingNotice {
  invoice_id: string; billing_month: string; total: number; paid_amount: number; due_date: string;
  status: InvoiceStatus; overdue_days: number;
}
export const fetchMyBillingNotice = async (): Promise<BillingNotice | null> => {
  if (!supabase) return null;
  const { data, error } = await supabase.rpc('get_my_billing_notice');
  if (error) return null;
  return (data || null) as BillingNotice | null;
};
