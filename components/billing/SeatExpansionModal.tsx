import React, { useState, useEffect } from 'react';
import { X, Users, Send, ShieldAlert, Sparkles, CheckCircle2, Zap } from 'lucide-react';
import { useAuth } from '../../contexts/AuthContext';
import { useToast } from '../../contexts/ToastContext';
import { submitSeatExpansionRequest, calculateProratedSeatBilling } from '../../services/seatExpansionService';
import { getOrgFeaturePermissions, calculateOrgMonthlyBill, OrgFeaturePermissions } from '../../services/platform';

interface SeatExpansionModalProps {
  isOpen: boolean;
  onClose: () => void;
  orgId?: string;
  orgName?: string;
  requesterEmail?: string;
  requesterName?: string;
  currentSeats?: number;
  maxSeats?: number;
  activeSeats?: number;
  currentMaxSeats?: number;
  isPaidOrg?: boolean;
  showToast?: (msg: string, type?: 'success' | 'error' | 'info') => void;
  onSuccess?: () => void;
}

export const SeatExpansionModal: React.FC<SeatExpansionModalProps> = ({
  isOpen,
  onClose,
  orgId: propOrgId,
  orgName: propOrgName,
  requesterEmail: propRequesterEmail,
  requesterName: propRequesterName,
  currentSeats,
  maxSeats,
  activeSeats,
  currentMaxSeats,
  isPaidOrg: propIsPaidOrg,
  showToast: propShowToast,
  onSuccess,
}) => {
  const { org, user } = useAuth();
  const { showToast: ctxShowToast } = useToast();
  const triggerToast = propShowToast || ctxShowToast;

  const resolvedOrgId = propOrgId || org?.orgId || '00000000-0000-0000-0000-000000000001';
  const resolvedOrgName = propOrgName || org?.orgName || '우리 조직';
  const resolvedEmail = propRequesterEmail || user?.email || (org as any)?.ownerEmail || '';
  const resolvedName = propRequesterName || user?.name || '';

  const safeCurrent = Number(currentSeats ?? activeSeats ?? 0) || 0;
  const safeMax = Number(maxSeats ?? currentMaxSeats ?? 20) || 20;
  const remaining = Math.max(0, safeMax - safeCurrent);

  const [requestedSeats, setRequestedSeats] = useState(String(Math.max(10, safeMax + 5)));
  const [requestMemo, setRequestMemo] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [orgPerms, setOrgPerms] = useState<OrgFeaturePermissions | null>(null);

  useEffect(() => {
    if (!isOpen || !resolvedOrgId) return;
    getOrgFeaturePermissions(resolvedOrgId).then(setOrgPerms).catch(() => {});
  }, [isOpen, resolvedOrgId]);

  if (!isOpen) return null;

  const isExistingPaidOrg =
    propIsPaidOrg !== undefined
      ? propIsPaidOrg
      : !orgPerms?.trialExpiresAt || new Date(orgPerms.trialExpiresAt).getTime() <= Date.now();

  const targetSeatsNum = Math.max(safeMax, Number(requestedSeats) || safeMax);
  const addedSeatsCount = Math.max(0, targetSeatsNum - safeMax);
  const effectiveUnitPrice = calculateOrgMonthlyBill(Math.max(1, targetSeatsNum), orgPerms || undefined).unitPrice;
  const prorationPreview = calculateProratedSeatBilling(addedSeatsCount, effectiveUnitPrice);

  const handleSendRequest = async () => {
    const seatsNum = Number(requestedSeats);
    if (!seatsNum || seatsNum <= safeMax) {
      triggerToast(`현재 최대 좌석(${safeMax}석)보다 큰 좌석 수를 입력해주세요.`, 'error');
      return;
    }

    setSubmitting(true);
    try {
      const res = await submitSeatExpansionRequest({
        orgId: resolvedOrgId,
        orgName: resolvedOrgName,
        requesterEmail: resolvedEmail,
        requesterName: resolvedName,
        currentSeats: safeCurrent,
        currentMaxSeats: safeMax,
        requestedSeats: seatsNum,
        memo: requestMemo,
        isExistingPaidOrg,
        unitPrice: effectiveUnitPrice,
      });

      if (res.status === 'approved') {
        triggerToast(
          `'${resolvedOrgName}' ${seatsNum}석 즉시 개통 완료! (일할 ₩${prorationPreview.supplyPrice.toLocaleString()}원은 ${prorationPreview.nextDueDate} 청구서에 합산됩니다)`,
          'success'
        );
      } else {
        triggerToast(`'${resolvedOrgName}' ${seatsNum}석 증설 신청이 플랫폼 총괄 운영팀에 접수되었습니다. (실시간 알림 발송됨)`, 'success');
      }
      if (onSuccess) onSuccess();
      onClose();
    } catch (err: any) {
      triggerToast(`증설 신청 실패: ${err.message || err}`, 'error');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-5 bg-background/80 backdrop-blur-xs animate-in fade-in duration-200 overflow-y-auto">
      <div className="relative w-full max-w-lg max-h-[88vh] my-auto flex flex-col rounded-2xl bg-card border border-border shadow-2xl overflow-hidden text-card-foreground">
        {/* Header */}
        <div className="p-4 sm:p-5 border-b border-border flex items-center justify-between bg-card shrink-0">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-primary/10 border border-primary/20 text-primary flex items-center justify-center shrink-0">
              <Users size={18} strokeWidth={1.75} />
            </div>
            <div>
              <h3 className="text-base font-bold text-foreground flex items-center gap-2">
                <span>라이선스 좌석(Seat) 증설 요청</span>
              </h3>
              <p className="text-xs text-muted-foreground mt-0.5">
                상담원 증원 시 최대 허용 좌석 한도를 유연하게 확장할 수 있습니다.
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted transition-colors cursor-pointer"
            title="창 닫기"
          >
            <X size={18} />
          </button>
        </div>

        {/* Content (Scrollable Body) */}
        <div className="flex-1 overflow-y-auto p-5 sm:p-6 space-y-4 custom-scrollbar text-xs">
          {/* Current Status Box */}
          <div className="p-4 rounded-xl bg-muted/40 border border-border flex items-center justify-between">
            <div>
              <span className="text-xs text-muted-foreground font-medium">현재 라이선스 좌석 현황</span>
              <div className="text-lg font-bold text-foreground mt-0.5">
                <span className="text-primary tabular-nums">{safeCurrent}석</span> 사용 중 / 최대 <span className="tabular-nums">{safeMax}석</span>
              </div>
            </div>
            <div className="text-right">
              <span className="text-xs text-muted-foreground">잔여 여유 좌석</span>
              <div className="text-base font-bold text-primary tabular-nums">
                {remaining}석 남음
              </div>
            </div>
          </div>

          {/* Volume Tiering Guide */}
          <div className="space-y-1.5">
            <span className="text-xs font-semibold text-foreground">
              규모별 볼륨 자동 할인 혜택
            </span>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
              <div className="p-3 rounded-xl border border-border bg-card">
                <div className="font-semibold text-muted-foreground">스타터 (1~5인)</div>
                <div className="text-primary font-bold tabular-nums mt-0.5 text-xs">₩ 58,000 / 석</div>
              </div>
              <div className="p-3 rounded-xl border border-border bg-card">
                <div className="font-semibold text-muted-foreground">비즈니스 (6~20인)</div>
                <div className="text-primary font-bold tabular-nums mt-0.5 text-xs">
                  ₩ 52,000 / 석 <span className="text-2xs font-semibold text-emerald-400">(-10%)</span>
                </div>
              </div>
              <div className="p-3 rounded-xl border border-border bg-card">
                <div className="font-semibold text-muted-foreground">프로 (21~50인)</div>
                <div className="text-primary font-bold tabular-nums mt-0.5 text-xs">
                  ₩ 46,000 / 석 <span className="text-2xs font-semibold text-emerald-400">(-20%)</span>
                </div>
              </div>
            </div>
            <p className="text-2xs text-muted-foreground">
              * 좌석 수가 증가할수록 단가가 자동으로 인하되어 전체 상담원 비용이 절감됩니다.
            </p>
          </div>

          {/* Input: 희망 증설 좌석 수 */}
          <div>
            <label className="block text-xs font-semibold text-foreground mb-1.5">
              희망 총 좌석 수 (한도 설정) <span className="text-primary">*</span>
            </label>
            <div className="relative">
              <input
                type="number"
                min={safeMax + 1}
                value={requestedSeats}
                onChange={e => setRequestedSeats(e.target.value)}
                className="w-full px-3 py-2 pr-12 rounded-lg border border-input bg-background text-foreground font-semibold text-xs tabular-nums focus:outline-none focus:ring-1 focus:ring-primary focus:border-primary transition-colors"
              />
              <span className="absolute right-3 top-1/2 -translate-y-1/2 font-semibold text-muted-foreground text-xs">
                석
              </span>
            </div>
          </div>

          {/* 일할 정산 & 개통 방식 안내 */}
          {addedSeatsCount > 0 && (
            <div className={`p-3.5 rounded-xl border text-xs space-y-1.5 ${
              isExistingPaidOrg
                ? 'bg-emerald-500/10 border-emerald-500/30 text-foreground'
                : 'bg-muted/40 border-border text-foreground'
            }`}>
              <div className="flex items-center justify-between gap-2">
                <span className="font-bold flex items-center gap-1.5">
                  <Zap size={14} className={isExistingPaidOrg ? 'text-emerald-500' : 'text-primary'} />
                  {isExistingPaidOrg ? '기존 유료 고객사 즉시 개통' : '일할 정산 예상 금액'}
                </span>
                <span className="font-mono font-bold text-primary">
                  +{addedSeatsCount}석 (익월 10일 합산 ₩{prorationPreview.supplyPrice.toLocaleString()}원)
                </span>
              </div>
              <p className="text-[11px] text-muted-foreground leading-relaxed">
                {isExistingPaidOrg
                  ? `신청 즉시 최대 좌석이 ${targetSeatsNum}석으로 열립니다. 추가 비용(석당 ₩${effectiveUnitPrice.toLocaleString()} × 당월 잔여 ${prorationPreview.daysRemaining}/${prorationPreview.daysInMonth}일, 100원 단위 절사)은 ${prorationPreview.nextDueDate} 정기 청구서에 합산 청구됩니다.`
                  : `무료 체험 중인 조직은 운영팀 승인 후 개통됩니다. (일할 기준: 잔여 ${prorationPreview.daysRemaining}/${prorationPreview.daysInMonth}일)`}
              </p>
            </div>
          )}

          {/* Input: 메모 / 증원 사유 */}
          <div>
            <label className="block text-xs font-semibold text-foreground mb-1.5">
              증원 사유 / 요청 사항 (선택)
            </label>
            <textarea
              rows={2}
              value={requestMemo}
              onChange={e => setRequestMemo(e.target.value)}
              placeholder="예: 신규 인입 캠페인으로 상담원 5명 추가 채용 예정"
              className="w-full px-3 py-2 rounded-lg border border-input bg-background text-foreground text-xs placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-primary focus:border-primary transition-colors resize-none"
            />
          </div>

          {/* Quick Contact Info */}
          <div className="pt-2 text-xs text-muted-foreground flex items-center justify-between border-t border-border">
            <span>긴급 문의: support@lmaster.xyz</span>
            <span className="text-primary font-semibold">운영팀 24시간 실시간 승인</span>
          </div>
        </div>

        {/* Footer (Fixed) */}
        <div className="p-4 border-t border-border bg-card flex items-center justify-end gap-2 shrink-0">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2.5 rounded-xl border border-border bg-secondary hover:bg-muted text-foreground text-xs font-bold transition-colors cursor-pointer shadow-2xs"
          >
            취소 / 닫기
          </button>
          <button
            type="button"
            onClick={handleSendRequest}
            disabled={submitting}
            className="px-5 py-2.5 rounded-xl bg-primary hover:bg-primary/90 text-primary-foreground font-bold transition-colors shadow-2xs flex items-center gap-1.5 cursor-pointer disabled:opacity-50 text-xs"
          >
            {isExistingPaidOrg ? <Zap size={13} /> : <Send size={13} />}
            {submitting ? '처리 중...' : isExistingPaidOrg ? '즉시 좌석 개통하기' : '증설 신청 접수'}
          </button>
        </div>
      </div>
    </div>
  );
};
