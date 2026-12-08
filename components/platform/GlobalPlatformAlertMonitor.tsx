import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useAuth } from '../../contexts/AuthContext';
import { useToast } from '../../contexts/ToastContext';
import { useConfirmDialog } from '../../contexts/ConfirmDialogContext';
import {
  fetchOrgApplications,
  rejectOrgApplication,
  OrgApplication,
} from '../../services/orgApplicationService';
import {
  fetchSeatExpansionRequests,
  approveSeatExpansionRequest,
  rejectSeatExpansionRequest,
  subscribeToPlatformAlerts,
  SeatExpansionRequest,
} from '../../services/seatExpansionService';
import { PlatformAlertPopupModal } from './PlatformAlertPopupModal';
import { ApprovalEmailModal } from './ApprovalEmailModal';

const DISMISSED_SIG_KEY = 'lm_platform_alert_dismissed_sig';

/**
 * 최고 서비스 관리자(HOST) 전용 전역 긴급/중요 알림 모니터
 * - 어떤 페이지에 접속해 있든 대기 중인 좌석 증설 요청 / 신규 회사 가입 신청이 있으면
 *   즉시 플랫폼 총괄 긴급/중요 알림 센터 팝업을 표시하고 승인/반려까지 처리한다.
 */
export const GlobalPlatformAlertMonitor: React.FC = () => {
  const { isAuthenticated, isPlatformAdmin } = useAuth();
  const { showToast } = useToast();
  const { prompt } = useConfirmDialog();

  const [isOpen, setIsOpen] = useState(false);
  const [seatRequests, setSeatRequests] = useState<SeatExpansionRequest[]>([]);
  const [applications, setApplications] = useState<OrgApplication[]>([]);
  const [emailModalOpen, setEmailModalOpen] = useState(false);
  const [emailModalApp, setEmailModalApp] = useState<OrgApplication | null>(null);
  const lastCheckAtRef = useRef<number>(0);

  const loadPendingAlerts = useCallback(async (forceOpen = false) => {
    if (!isAuthenticated || !isPlatformAdmin) return;
    lastCheckAtRef.current = Date.now();
    try {
      const [fetchedApps, fetchedSeats] = await Promise.all([
        fetchOrgApplications().catch(() => [] as OrgApplication[]),
        fetchSeatExpansionRequests().catch(() => [] as SeatExpansionRequest[]),
      ]);
      setApplications(fetchedApps);
      setSeatRequests(fetchedSeats);

      const pendingSeatIds = fetchedSeats.filter(r => r.status === 'pending').map(r => r.id).sort();
      const pendingAppIds = fetchedApps.filter(a => a.status === 'pending').map(a => a.id).sort();
      const total = pendingSeatIds.length + pendingAppIds.length;
      if (total === 0) {
        sessionStorage.removeItem(DISMISSED_SIG_KEY);
        return;
      }

      const sig = `${pendingSeatIds.join(',')}|${pendingAppIds.join(',')}`;
      const dismissedSig = sessionStorage.getItem(DISMISSED_SIG_KEY);
      if (forceOpen || dismissedSig !== sig) {
        setIsOpen(true);
      }
    } catch (err) {
      console.warn('[GlobalPlatformAlertMonitor] load failed:', err);
    }
  }, [isAuthenticated, isPlatformAdmin]);

  useEffect(() => {
    if (!isAuthenticated || !isPlatformAdmin) return;
    loadPendingAlerts(false);

    const unsubscribe = subscribeToPlatformAlerts((event) => {
      if (event.type === 'seat_request') {
        showToast(`🚨 [긴급 좌석 증설 요청] '${event.data.orgName}'에서 ${event.data.requestedSeats}석 증설을 요청했습니다!`, 'info');
        loadPendingAlerts(true);
      } else {
        loadPendingAlerts(false);
      }
    });

    const onFocus = () => {
      if (document.visibilityState === 'visible' && Date.now() - lastCheckAtRef.current > 60_000) {
        loadPendingAlerts(false);
      }
    };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onFocus);

    const interval = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        loadPendingAlerts(false);
      }
    }, 90_000);

    return () => {
      unsubscribe();
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onFocus);
      window.clearInterval(interval);
    };
  }, [isAuthenticated, isPlatformAdmin, loadPendingAlerts, showToast]);

  if (!isAuthenticated || !isPlatformAdmin) return null;

  const notifyUpdated = () => {
    window.dispatchEvent(new CustomEvent('lm:platform-alerts-updated'));
  };

  const handleClose = () => {
    const pendingSeatIds = seatRequests.filter(r => r.status === 'pending').map(r => r.id).sort();
    const pendingAppIds = applications.filter(a => a.status === 'pending').map(a => a.id).sort();
    const sig = `${pendingSeatIds.join(',')}|${pendingAppIds.join(',')}`;
    if (pendingSeatIds.length + pendingAppIds.length > 0) {
      sessionStorage.setItem(DISMISSED_SIG_KEY, sig);
    }
    setIsOpen(false);
  };

  const handleApproveSeat = async (req: SeatExpansionRequest) => {
    try {
      await approveSeatExpansionRequest(req.id, req.orgId, req.requestedSeats);
      showToast(`'${req.orgName}' 라이선스 좌석이 ${req.requestedSeats}석으로 즉시 확장 승인되었습니다.`, 'success');
      await loadPendingAlerts(false);
      notifyUpdated();
    } catch (err: any) {
      showToast(`좌석 승인 실패: ${err.message || err}`, 'error');
    }
  };

  const handleRejectSeat = async (req: SeatExpansionRequest) => {
    const reason = await prompt({
      title: '좌석 증설 요청 반려',
      message: `'${req.orgName}'의 좌석 증설 요청 반려 사유를 입력하세요.`,
      defaultValue: '운영 정책상 불가',
      placeholder: '반려 사유 입력',
      confirmText: '반려 처리',
      type: 'warning',
    });
    if (reason === null) return;
    try {
      await rejectSeatExpansionRequest(req.id, reason);
      showToast(`'${req.orgName}' 좌석 증설 요청을 반려했습니다.`, 'info');
      await loadPendingAlerts(false);
      notifyUpdated();
    } catch (err: any) {
      showToast(`반려 처리 실패: ${err.message || err}`, 'error');
    }
  };

  const handleApproveApp = (app: OrgApplication) => {
    setEmailModalApp(app);
    setEmailModalOpen(true);
  };

  const handleRejectApp = async (id: string) => {
    try {
      await rejectOrgApplication(id);
      showToast('가입 신청을 반려 처리했습니다.', 'info');
      await loadPendingAlerts(false);
      notifyUpdated();
    } catch (e: any) {
      showToast(`반려 처리 실패: ${e.message}`, 'error');
    }
  };

  return (
    <>
      <PlatformAlertPopupModal
        isOpen={isOpen}
        onClose={handleClose}
        seatRequests={seatRequests}
        orgApplications={applications}
        onApproveSeat={handleApproveSeat}
        onRejectSeat={handleRejectSeat}
        onApproveApp={handleApproveApp}
        onRejectApp={handleRejectApp}
      />
      <ApprovalEmailModal
        isOpen={emailModalOpen}
        onClose={() => setEmailModalOpen(false)}
        application={emailModalApp}
        onSuccess={async () => {
          await loadPendingAlerts(false);
          notifyUpdated();
        }}
      />
    </>
  );
};

export default GlobalPlatformAlertMonitor;
