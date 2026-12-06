// 2026-12-07 [KIRO]: 무료 체험 종료 3일 전부터 대표·총괄에게 보이는 안내 배너.
// 체험이 끝나면 매시 정각 서버(cron lm-trial-expiry, DB 059)가 회사를 자동 사용 중지한다.
import React, { useEffect, useState } from 'react';
import { Clock, X } from 'lucide-react';
import { getOrgFeaturePermissions } from '../../services/platform';
import { HQ_ORG_ID } from '../../services/org';

interface Props {
  orgId: string;
  canSee: boolean;
}

const DISMISS_KEY = 'lm_trial_banner_dismissed_';
const SHOW_WITHIN_MS = 3 * 24 * 60 * 60 * 1000;

export default function TrialEndingBanner({ orgId, canSee }: Props) {
  const [expiresAt, setExpiresAt] = useState<Date | null>(null);
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    if (!orgId || !canSee || orgId === HQ_ORG_ID) return;
    const today = new Date().toISOString().slice(0, 10);
    try {
      if (localStorage.getItem(DISMISS_KEY + orgId) === today) { setDismissed(true); return; }
    } catch { /* ignore */ }
    let alive = true;
    getOrgFeaturePermissions(orgId)
      .then((p) => {
        if (!alive || !p?.trialExpiresAt) return;
        const d = new Date(p.trialExpiresAt);
        if (!Number.isNaN(d.getTime())) setExpiresAt(d);
      })
      .catch(() => {});
    return () => { alive = false; };
  }, [orgId, canSee]);

  if (!canSee || dismissed || !expiresAt) return null;
  const left = expiresAt.getTime() - Date.now();
  if (left <= 0 || left > SHOW_WITHIN_MS) return null;

  const days = Math.floor(left / (24 * 60 * 60 * 1000));
  const hours = Math.floor((left % (24 * 60 * 60 * 1000)) / (60 * 60 * 1000));
  const leftText = days > 0 ? `${days}일 ${hours}시간` : `${Math.max(1, hours)}시간`;
  const when = expiresAt.toLocaleString('ko-KR', { month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit' });

  const dismiss = () => {
    setDismissed(true);
    try { localStorage.setItem(DISMISS_KEY + orgId, new Date().toISOString().slice(0, 10)); } catch { /* ignore */ }
  };

  return (
    <div className="bg-gradient-to-r from-indigo-600 to-blue-600 text-white px-4 py-2.5 shadow-md flex items-center justify-between gap-3 text-xs sm:text-sm">
      <div className="flex items-center gap-2.5 min-w-0">
        <div className="w-7 h-7 rounded-lg bg-white/20 flex items-center justify-center shrink-0">
          <Clock size={16} className="text-white" />
        </div>
        <div className="min-w-0">
          <span className="font-bold mr-1.5">[무료 체험 종료 예정]</span>
          <span>
            {leftText} 뒤({when}) 무료 체험이 끝나면 회사 계정이 자동으로 사용 중지됩니다.
            계속 쓰시려면 요금 입금 후 <a href="mailto:support@lmaster.xyz" className="underline font-semibold">support@lmaster.xyz</a>로 알려 주세요.
          </span>
        </div>
      </div>
      <button
        type="button"
        onClick={dismiss}
        className="p-1 rounded-lg hover:bg-white/20 shrink-0"
        title="오늘은 그만 보기"
      >
        <X size={15} />
      </button>
    </div>
  );
}
