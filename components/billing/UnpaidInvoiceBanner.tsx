// 2026-12-09 [KIRO]: 이용료 청구·미납 안내 배너 (대표·총괄). 서버 get_my_billing_notice (DB 073).
// 입금 전 = 파란 안내(청구서마다 이번 접속 동안 닫기 가능), 미납 1~6일 = 주황, 7일 이상 = 빨강(닫기 없음).
import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, Receipt, X } from 'lucide-react';
import { fetchMyBillingNotice, BillingNotice, BANK_ACCOUNT, won } from '../../services/billingLedger';

export interface UnpaidInvoiceBannerProps {
  canSee: boolean;
}

const DISMISS_KEY = 'lm_invoice_banner_dismissed_';
const REFRESH_MS = 30 * 60 * 1000;

const dueText = (due: string) => {
  const [, m, d] = String(due).slice(0, 10).split('-');
  return m && d ? `${Number(m)}월 ${Number(d)}일` : due;
};

const UnpaidInvoiceBanner: React.FC<UnpaidInvoiceBannerProps> = ({ canSee }) => {
  const [notice, setNotice] = useState<BillingNotice | null>(null);
  const [dismissedId, setDismissedId] = useState<string | null>(null);

  useEffect(() => {
    if (!canSee) { setNotice(null); return; }
    let alive = true;
    let lastLoad = 0;
    const load = () => {
      lastLoad = Date.now();
      fetchMyBillingNotice()
        .then((n) => { if (alive) setNotice(n && n.invoice_id ? n : null); })
        .catch(() => {});
    };
    load();
    // 화면이 보일 때만 30분마다 다시 확인. 오래 숨겨졌다 돌아오면 그때 한 번 확인
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') load();
    }, REFRESH_MS);
    const onVisible = () => {
      if (document.visibilityState === 'visible' && Date.now() - lastLoad > REFRESH_MS) load();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      alive = false;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [canSee]);

  useEffect(() => {
    if (!notice) return;
    try {
      if (sessionStorage.getItem(DISMISS_KEY + notice.invoice_id) === '1') setDismissedId(notice.invoice_id);
    } catch { /* ignore */ }
  }, [notice]);

  if (!canSee || !notice) return null;

  const remain = Math.max(0, Number(notice.total || 0) - Number(notice.paid_amount || 0));
  if (remain <= 0) return null;
  const overdue = Number(notice.overdue_days || 0);
  const level: 'calm' | 'warn' | 'danger' = overdue >= 7 ? 'danger' : overdue >= 1 ? 'warn' : 'calm';
  if (level === 'calm' && dismissedId === notice.invoice_id) return null;

  const dismiss = () => {
    setDismissedId(notice.invoice_id);
    try { sessionStorage.setItem(DISMISS_KEY + notice.invoice_id, '1'); } catch { /* ignore */ }
  };

  const bg = level === 'danger'
    ? 'from-red-600 to-rose-600'
    : level === 'warn'
    ? 'from-orange-500 to-amber-500'
    : 'from-indigo-600 to-blue-600';
  const account = `${BANK_ACCOUNT.bank} ${BANK_ACCOUNT.number} (${BANK_ACCOUNT.holder})`;

  return (
    <div className={`bg-gradient-to-r ${bg} text-white px-4 py-2.5 shadow-md flex items-center justify-between gap-3 text-xs sm:text-sm`}>
      <div className="flex items-center gap-2.5 min-w-0">
        <div className="w-7 h-7 rounded-lg bg-white/20 flex items-center justify-center shrink-0">
          {level === 'calm' ? <Receipt size={16} className="text-white" /> : <AlertTriangle size={16} className="text-white" />}
        </div>
        <div className="min-w-0">
          {level === 'calm' ? (
            <>
              <span className="font-bold mr-1.5">이번 달 이용료 {won(remain)}</span>
              <span>· {dueText(notice.due_date)}까지 · 입금 계좌 {account}</span>
            </>
          ) : level === 'warn' ? (
            <>
              <span className="font-bold mr-1.5">[이용료 미납 D+{overdue}]</span>
              <span>남은 금액 {won(remain)} · 입금 계좌 {account}</span>
            </>
          ) : (
            <>
              <span className="font-bold mr-1.5">[D+{overdue} 미납 · 곧 사용이 중지될 수 있습니다]</span>
              <span>남은 금액 {won(remain)} · 입금 계좌 {account}</span>
            </>
          )}
        </div>
      </div>
      <div className="flex items-center gap-1.5 shrink-0">
        <Link
          to="/billing"
          className="px-2.5 py-1 rounded-lg bg-white/20 hover:bg-white/30 font-semibold whitespace-nowrap"
        >
          청구서 보기
        </Link>
        {level === 'calm' && (
          <button
            type="button"
            onClick={dismiss}
            className="p-1 rounded-lg hover:bg-white/20"
            title="닫기 (다시 접속하면 다시 보입니다)"
          >
            <X size={15} />
          </button>
        )}
      </div>
    </div>
  );
};

export default UnpaidInvoiceBanner;
