import React, { useState, useEffect } from 'react';
import { X, AlertTriangle, PauseCircle, UserX, ArrowRightLeft } from 'lucide-react';
import {
  TeamMember,
  HrEmploymentStatus,
  MemberHrStatusRecord,
  updateTeamMember,
  saveMemberHrStatus,
  assignCases,
} from '../../services/team';
import { applyLocalAssignment } from '../../services/api';
import { Case } from '../../types';
import { LeadSelect } from '../common/LeadSelect';
import { useToast } from '../../contexts/ToastContext';

interface MemberStatusActionModalProps {
  isOpen: boolean;
  onClose: () => void;
  member: TeamMember | null;
  currentRecord?: MemberHrStatusRecord;
  activeMembers: TeamMember[];
  cases: Case[];
  onCompleted: () => void;
}

type LeadHandlingMode = 'keep' | 'unassign' | 'transfer';

const getTodayKst = (): string => {
  const now = new Date();
  const kst = new Date(now.getTime() + 9 * 60 * 60 * 1000);
  return kst.toISOString().slice(0, 10);
};

export const MemberStatusActionModal: React.FC<MemberStatusActionModalProps> = ({
  isOpen,
  onClose,
  member,
  currentRecord,
  activeMembers,
  cases,
  onCompleted,
}) => {
  const { showToast } = useToast();
  const [hrType, setHrType] = useState<'leave' | 'resigned'>('leave');
  const [effectiveDate, setEffectiveDate] = useState<string>(getTodayKst());
  const [returnDate, setReturnDate] = useState<string>('');
  const [reason, setReason] = useState<string>('');
  const [leadMode, setLeadMode] = useState<LeadHandlingMode>('keep');
  const [transferUserId, setTransferUserId] = useState<string>('');
  const [busy, setBusy] = useState(false);

  const transferCandidates = activeMembers.filter(m => m.userId !== member?.userId);

  useEffect(() => {
    if (!isOpen || !member) return;
    const initialType: 'leave' | 'resigned' =
      currentRecord?.status === 'resigned' ? 'resigned' : 'leave';
    setHrType(initialType);
    setEffectiveDate(currentRecord?.effectiveDate || getTodayKst());
    setReturnDate(currentRecord?.returnDate || '');
    setReason(currentRecord?.reason || '');
    setLeadMode(initialType === 'resigned' && member.assignedCases > 0 ? 'unassign' : 'keep');
    setTransferUserId(transferCandidates[0]?.userId || '');
  }, [isOpen, member]);

  if (!isOpen || !member) return null;

  const assignedCount = member.assignedCases;

  const handleSelectType = (nextType: 'leave' | 'resigned') => {
    setHrType(nextType);
    if (assignedCount > 0) {
      setLeadMode(nextType === 'resigned' ? 'unassign' : 'keep');
    }
  };

  const handleSubmit = async () => {
    if (assignedCount > 0 && leadMode === 'transfer' && !transferUserId) {
      showToast('리드를 이관받을 상담원을 선택해 주세요.', 'error');
      return;
    }

    setBusy(true);
    try {
      // 1. 담당 리드 인계/회수 처리
      let movedCount = 0;
      if (assignedCount > 0 && leadMode !== 'keep') {
        const targetIds = cases
          .filter(c => c.assignedUserId === member.userId && c.status !== '휴지통')
          .map(c => c.id);

        if (targetIds.length > 0) {
          const nextAssignee = leadMode === 'unassign' ? null : transferUserId;
          movedCount = await assignCases(targetIds, nextAssignee);
          applyLocalAssignment(targetIds, nextAssignee || undefined);
        }
      }

      // 2. 계정 사용 중지(로그인 차단 + 좌석 즉시 반환)
      if (member.status === 'active') {
        await updateTeamMember(member.userId, { status: 'disabled' });
      }

      // 3. 휴직/퇴직 인사 상태 저장
      const statusToSave: HrEmploymentStatus = hrType;
      await saveMemberHrStatus(member.userId, {
        status: statusToSave,
        effectiveDate: effectiveDate || getTodayKst(),
        returnDate: hrType === 'leave' && returnDate ? returnDate : undefined,
        reason: reason.trim() || undefined,
      });

      const label = hrType === 'leave' ? '휴직' : '퇴직';
      const leadMsg =
        movedCount > 0
          ? leadMode === 'unassign'
            ? ` (담당 리드 ${movedCount}건 미배정 회수)`
            : ` (담당 리드 ${movedCount}건 이관 완료)`
          : '';

      showToast(`${member.displayName}님이 ${label} 처리되었습니다.${leadMsg}`, 'success');
      onCompleted();
      onClose();
    } catch (err: any) {
      showToast(err?.message || '상태 변경 처리에 실패했습니다.', 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center p-3 sm:p-4 bg-background/80 backdrop-blur-xs">
      <div className="w-full max-w-md max-h-[90dvh] flex flex-col rounded-2xl bg-card border border-border shadow-2xl overflow-hidden text-card-foreground">
        {/* 헤더 */}
        <div className="px-5 py-4 border-b border-border flex items-center justify-between shrink-0">
          <div>
            <h3 className="text-sm font-bold text-foreground">
              {member.displayName}님 휴직 · 퇴직 처리
            </h3>
            <p className="text-2xs text-muted-foreground mt-0.5">
              처리 즉시 로그인이 차단되고 라이선스 좌석이 반환됩니다. (과거 이력은 보존)
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted transition-colors cursor-pointer"
          >
            <X size={16} />
          </button>
        </div>

        {/* 본문 */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4 text-xs">
          {/* 상태 선택 */}
          <div className="grid grid-cols-2 gap-2.5">
            <button
              type="button"
              onClick={() => handleSelectType('leave')}
              disabled={busy}
              className={`p-3 rounded-xl border text-left transition-all cursor-pointer ${
                hrType === 'leave'
                  ? 'border-amber-500 bg-amber-500/10 text-amber-700 dark:text-amber-300 ring-1 ring-amber-500/40'
                  : 'border-border bg-muted/30 text-foreground hover:bg-muted/60'
              }`}
            >
              <div className="flex items-center gap-1.5 font-bold text-xs">
                <PauseCircle size={15} className="text-amber-500 shrink-0" />
                <span>휴직 처리</span>
              </div>
              <p className="text-[11px] text-muted-foreground mt-1">
                일시 정지 · 추후 복직 가능
              </p>
            </button>

            <button
              type="button"
              onClick={() => handleSelectType('resigned')}
              disabled={busy}
              className={`p-3 rounded-xl border text-left transition-all cursor-pointer ${
                hrType === 'resigned'
                  ? 'border-slate-500 bg-slate-500/15 text-foreground ring-1 ring-slate-500/40'
                  : 'border-border bg-muted/30 text-foreground hover:bg-muted/60'
              }`}
            >
              <div className="flex items-center gap-1.5 font-bold text-xs">
                <UserX size={15} className="text-slate-500 shrink-0" />
                <span>퇴직 처리</span>
              </div>
              <p className="text-[11px] text-muted-foreground mt-1">
                퇴사 완료 · 하단 보관함 이동
              </p>
            </button>
          </div>

          {/* 일자 입력 */}
          <div className={`grid gap-3 ${hrType === 'leave' ? 'grid-cols-2' : 'grid-cols-1'}`}>
            <div>
              <label className="block text-[11px] font-semibold text-muted-foreground mb-1">
                {hrType === 'leave' ? '휴직 시작일' : '퇴직일'}
              </label>
              <input
                type="date"
                value={effectiveDate}
                onChange={(e) => setEffectiveDate(e.target.value)}
                disabled={busy}
                className="w-full px-3 py-1.5 rounded-lg border border-border bg-muted/40 text-foreground text-xs outline-none focus:ring-1 focus:ring-primary"
              />
            </div>

            {hrType === 'leave' && (
              <div>
                <label className="block text-[11px] font-semibold text-muted-foreground mb-1">
                  복귀 예정일 (선택)
                </label>
                <input
                  type="date"
                  value={returnDate}
                  onChange={(e) => setReturnDate(e.target.value)}
                  disabled={busy}
                  className="w-full px-3 py-1.5 rounded-lg border border-border bg-muted/40 text-foreground text-xs outline-none focus:ring-1 focus:ring-primary"
                />
              </div>
            )}
          </div>

          {/* 사유 */}
          <div>
            <label className="block text-[11px] font-semibold text-muted-foreground mb-1">
              사유 / 메모 (선택)
            </label>
            <input
              type="text"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder={hrType === 'leave' ? '예: 개인 사정, 육아 휴직 등' : '예: 계약 만료, 자진 퇴사 등'}
              maxLength={60}
              disabled={busy}
              className="w-full px-3 py-2 rounded-lg border border-border bg-muted/40 text-foreground text-xs outline-none focus:ring-1 focus:ring-primary"
            />
          </div>

          {/* 담당 리드 인계 체크 */}
          {assignedCount > 0 && (
            <div className="p-3.5 rounded-xl bg-amber-500/10 border border-amber-500/30 space-y-2.5">
              <div className="flex items-start gap-2">
                <AlertTriangle size={15} className="text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                <div>
                  <div className="font-bold text-amber-800 dark:text-amber-300">
                    현재 담당 리드 {assignedCount.toLocaleString()}건 보유 중
                  </div>
                  <p className="text-[11px] text-amber-700/90 dark:text-amber-300/80 mt-0.5">
                    {hrType === 'resigned'
                      ? '퇴직 시 미처리 리드가 방치되지 않도록 회수 또는 이관을 권장합니다.'
                      : '휴직 기간 중 고객 응대가 끊기지 않도록 처리 방식을 선택하세요.'}
                  </p>
                </div>
              </div>

              <div className="space-y-1.5">
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="radio"
                    name="leadMode"
                    checked={leadMode === 'unassign'}
                    onChange={() => setLeadMode('unassign')}
                    disabled={busy}
                  />
                  <span className="font-medium text-foreground">미배정으로 일괄 회수</span>
                </label>

                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="radio"
                    name="leadMode"
                    checked={leadMode === 'transfer'}
                    onChange={() => setLeadMode('transfer')}
                    disabled={busy || transferCandidates.length === 0}
                  />
                  <span className="font-medium text-foreground flex items-center gap-1">
                    <ArrowRightLeft size={12} /> 다른 재직 상담원에게 일괄 이관
                  </span>
                </label>

                {leadMode === 'transfer' && transferCandidates.length > 0 && (
                  <div className="pl-5 pt-1">
                    <LeadSelect
                      value={transferUserId}
                      onChange={(e) => setTransferUserId(e.target.value)}
                      disabled={busy}
                      className="w-full px-2.5 py-1.5 rounded-lg border border-border bg-card text-foreground text-xs"
                    >
                      {transferCandidates.map(c => (
                        <option key={c.userId} value={c.userId}>
                          {c.displayName} ({c.teamName || '1팀'})
                        </option>
                      ))}
                    </LeadSelect>
                  </div>
                )}

                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="radio"
                    name="leadMode"
                    checked={leadMode === 'keep'}
                    onChange={() => setLeadMode('keep')}
                    disabled={busy}
                  />
                  <span className="text-muted-foreground">기존 담당 유지 (나중에 수동 배정)</span>
                </label>
              </div>
            </div>
          )}
        </div>

        {/* 푸터 */}
        <div className="px-5 py-3 border-t border-border bg-muted/20 flex justify-end gap-2 shrink-0">
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            className="px-3.5 py-1.5 rounded-lg border border-border bg-card text-xs font-semibold text-foreground hover:bg-muted cursor-pointer"
          >
            취소
          </button>
          <button
            type="button"
            onClick={handleSubmit}
            disabled={busy}
            className="px-4 py-1.5 rounded-lg bg-destructive text-destructive-foreground text-xs font-bold hover:bg-destructive/90 disabled:opacity-50 cursor-pointer"
          >
            {busy ? '처리 중...' : hrType === 'leave' ? '휴직 처리 확정' : '퇴직 처리 확정'}
          </button>
        </div>
      </div>
    </div>
  );
};
