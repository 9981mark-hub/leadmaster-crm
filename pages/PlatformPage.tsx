import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useLocation, useSearchParams } from 'react-router-dom';
import {
  Building2, Plus, RefreshCw, Ban, RotateCcw, Copy,
  DollarSign, Users, TrendingUp, Server, FileText, CheckCircle2, Sparkles, ShieldCheck, Settings, Shield, Mail,
  AlertTriangle, ArrowRight, Clock
} from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { useToast } from '../contexts/ToastContext';
import { useConfirmDialog } from '../contexts/ConfirmDialogContext';
import {
  PlatformOrg, createOrganization, fetchOrganizations, setOrganizationStatus, initializeOrgPresets, extendOrgTrial,
  computeBillingSummary, generateOrgInvoiceMarkdown, PRICE_PER_AGENT_MONTH,
  OrgFeaturePermissions, fetchAllOrgPermissions, calculateOrgMonthlyBill, generateApprovalEmailContent
} from '../services/platform';
import {
  fetchOrgApplications, approveOrgApplication, rejectOrgApplication, markApplicationPaid, OrgApplication
} from '../services/orgApplicationService';
import {
  fetchSeatExpansionRequests, approveSeatExpansionRequest, rejectSeatExpansionRequest,
  subscribeToPlatformAlerts, SeatExpansionRequest
} from '../services/seatExpansionService';
import { HQ_ORG_ID } from '../services/org';
import { useCountUp } from '../utils/useCountUp';
import { TenantPermissionModal } from '../components/platform/TenantPermissionModal';
import { ApprovalEmailModal } from '../components/platform/ApprovalEmailModal';
import { PlatformAlertPopupModal } from '../components/platform/PlatformAlertPopupModal';
import { SupportInquiriesPanel } from '../components/platform/SupportInquiriesPanel';
import {
  fetchAllInquiriesForPlatform,
  subscribeToSupportAlerts,
  SupportInquiry,
} from '../services/supportInquiryService';
import { fetchOpsBadge } from '../services/opsMonitor';
import { TodayTab, PlatformTabKey, OpsBadge } from '../components/platform/tabs/TodayTab';
import { OpsTab } from '../components/platform/tabs/OpsTab';
import { DevicesTab } from '../components/platform/tabs/DevicesTab';
import { ReportsTab } from '../components/platform/tabs/ReportsTab';
import { BillingLedgerTab } from '../components/platform/tabs/BillingLedgerTab';

/** 화면 탭 (주소 ?tab= 과 같은 이름) */
const PLATFORM_TABS: Array<{ key: PlatformTabKey; label: string }> = [
  { key: 'today', label: '🏠 오늘' },
  { key: 'tenants', label: '🏢 고객사' },
  { key: 'ops', label: '🚨 운영 상태' },
  { key: 'devices', label: '📱 앱·기기' },
  { key: 'billing', label: '💳 청구·입금' },
  { key: 'reports', label: '📨 보고·알림' },
  { key: 'support', label: '💬 고객지원' },
];
const isPlatformTab = (v: string | null): v is PlatformTabKey => !!v && PLATFORM_TABS.some(t => t.key === v);

const fmtDate = (iso?: string) => (iso ? new Date(iso).toLocaleDateString('ko-KR') : '-');

/** HOST(플랫폼 관리자) 전용: 고객 회사 만들기·목록·실시간 과금 정산·사용 중지 관제 */
export default function PlatformPage() {
  const { user, org, isPlatformAdmin } = useAuth();
  const { showToast } = useToast();
  const { confirm, prompt } = useConfirmDialog();
  const [orgs, setOrgs] = useState<PlatformOrg[]>([]);
  const [applications, setApplications] = useState<OrgApplication[]>([]);
  const [seatRequests, setSeatRequests] = useState<SeatExpansionRequest[]>([]);
  const [inquiries, setInquiries] = useState<SupportInquiry[]>([]);
  const [permissionsMap, setPermissionsMap] = useState<Record<string, OrgFeaturePermissions>>({});
  const [selectedOrgForPerm, setSelectedOrgForPerm] = useState<PlatformOrg | null>(null);

  // 긴급 알림 팝업 모달 상태
  const [isAlertPopupOpen, setIsAlertPopupOpen] = useState(false);
  const [hasAutoOpenedAlert, setHasAutoOpenedAlert] = useState(false);
  const [seatFilter, setSeatFilter] = useState<'all' | 'pending' | 'approved' | 'rejected'>('all');

  // 이메일 검토 및 자동 발송 모달 상태
  const [emailModalApp, setEmailModalApp] = useState<OrgApplication | null>(null);
  const [emailModalDirect, setEmailModalDirect] = useState<{ name: string; ownerEmail: string } | null>(null);
  const [isEmailModalOpen, setIsEmailModalOpen] = useState(false);

  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState('');
  const [ownerEmail, setOwnerEmail] = useState('');
  const [applyTmPreset, setApplyTmPreset] = useState(true);

  // 탭 (주소 ?tab= 과 맞춤, 없으면 '오늘')
  const location = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();
  const tabParam = searchParams.get('tab');
  const activeTab: PlatformTabKey = isPlatformTab(tabParam) ? tabParam : 'today';
  const goTab = useCallback((t: PlatformTabKey) => {
    const next = new URLSearchParams(searchParams);
    next.set('tab', t);
    setSearchParams(next);
    if (typeof window !== 'undefined') window.scrollTo({ top: 0, behavior: 'smooth' });
  }, [searchParams, setSearchParams]);

  // 운영 상태 숫자 (작은 조회 1번)
  const [opsBadge, setOpsBadge] = useState<OpsBadge | null>(null);
  const [opsBadgeError, setOpsBadgeError] = useState<string | null>(null);
  const loadOpsBadge = useCallback(async () => {
    try {
      const b = await fetchOpsBadge();
      setOpsBadge({ critical: Number(b?.critical || 0), warn: Number(b?.warn || 0), errors: Number(b?.errors || 0) });
      setOpsBadgeError(null);
    } catch (e: any) {
      setOpsBadgeError(e?.message || String(e));
    }
  }, []);
  useEffect(() => { loadOpsBadge(); }, [loadOpsBadge]);
  const [todayCount, setTodayCount] = useState<number | null>(null);

  const reload = useCallback(async () => {
    setLoading(true);
    try {
      const [fetchedOrgs, fetchedApps, fetchedSeatReqs, fetchedInquiries] = await Promise.all([
        fetchOrganizations(),
        fetchOrgApplications(),
        fetchSeatExpansionRequests(),
        fetchAllInquiriesForPlatform(),
      ]);
      setOrgs(fetchedOrgs);
      setApplications(fetchedApps);
      setSeatRequests(fetchedSeatReqs);
      setInquiries(fetchedInquiries);

      // 테넌트 권한 일괄 로드
      const orgIds = fetchedOrgs.map(o => o.id);
      const perms = await fetchAllOrgPermissions(orgIds);
      setPermissionsMap(perms);
    } catch (e: any) {
      showToast(`데이터를 불러오지 못했습니다: ${e.message}`, 'error');
    } finally {
      setLoading(false);
    }
  }, [showToast]);

  useEffect(() => { reload(); }, [reload]);

  // 실시간 웹훅 및 브로드캐스트 알림 수신 구독
  useEffect(() => {
    const unsubscribe = subscribeToPlatformAlerts((event) => {
      if (event.type === 'seat_request') {
        showToast(`🚨 [긴급 좌석 증설 요청] '${event.data.orgName}'에서 ${event.data.requestedSeats}석 증설을 요청했습니다!`, 'info');
        setIsAlertPopupOpen(true);
        reload();
      } else if (event.type === 'seat_approved') {
        reload();
      } else if (event.type === 'seat_rejected') {
        reload();
      }
    });
    const unsubSupport = subscribeToSupportAlerts(payload => {
      if (payload?.type === 'new_inquiry') {
        showToast(`💬 [새 1:1 문의] ${payload.orgName || '고객사'}: ${payload.subject || ''}`, 'info');
      }
      reload();
    });
    return () => {
      unsubscribe();
      unsubSupport();
    };
  }, [reload, showToast]);

  // 예전 주소 '/platform#inquiries' (상단 알림 등) → 고객지원 탭
  useEffect(() => {
    const hash = location.hash || (typeof window !== 'undefined' ? window.location.hash : '');
    if (hash === '#inquiries') {
      const next = new URLSearchParams(searchParams);
      next.set('tab', 'support');
      setSearchParams(next, { replace: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.hash]);

  // 전역 알림 모니터에서 승인/반려 처리 시 목록 즉시 동기화 (자동 팝업은 GlobalPlatformAlertMonitor가 전담)
  useEffect(() => {
    const onUpdated = () => { reload(); };
    window.addEventListener('lm:platform-alerts-updated', onUpdated);
    return () => window.removeEventListener('lm:platform-alerts-updated', onUpdated);
  }, [reload]);

  const billingSummary = useMemo(() => computeBillingSummary(orgs), [orgs]);

  // 성과 지표 카운트업
  const animatedActiveOrgs = useCountUp(billingSummary.activeOrgs);
  const animatedTotalSeats = useCountUp(billingSummary.totalSeats);
  const animatedRevenue = useCountUp(billingSummary.totalMonthlyRevenue);
  const animatedNetMargin = useCountUp(billingSummary.netMargin);

  // 탭 숫자
  const pendingAppCount = applications.filter(a => a.status === 'pending').length;
  const pendingSeatCount = seatRequests.filter(r => r.status === 'pending').length;
  const openInquiryCount = inquiries.filter(i => i.status === 'open' || i.status === 'in_progress').length;
  const opsAlertCount = (opsBadge?.critical || 0) + (opsBadge?.warn || 0);
  const tabBadges: Partial<Record<PlatformTabKey, number>> = {
    today: todayCount ?? (pendingAppCount + pendingSeatCount + openInquiryCount + opsAlertCount),
    tenants: pendingAppCount + pendingSeatCount,
    ops: opsAlertCount,
    support: openInquiryCount,
  };

  if (!isPlatformAdmin) {
    return <div className="p-6 text-gray-500">플랫폼 관리자만 볼 수 있는 화면입니다.</div>;
  }

  const handleCreate = async () => {
    if (busy) return;
    const confirmMsg = `'${name.trim()}' 회사를 만들고 ${ownerEmail.trim()} 을(를) 대표로 초대할까요?` +
      (applyTmPreset ? '\n(TM 실무 표준 1·2차 상태, 첫인사 스크립트, 녹음 180일 보관 프리셋이 함께 적용됩니다)' : '');
    const ok = await confirm({
      title: '회사 테넌트 생성 및 대표 초대',
      message: confirmMsg,
      confirmLabel: '회사 생성',
      cancelLabel: '취소'
    });
    if (!ok) return;
    setBusy(true);
    try {
      await createOrganization(name, ownerEmail, applyTmPreset);
      showToast('회사를 생성했습니다. 대표가 구글 로그인 시 즉시 활성화됩니다.', 'success');
      setName('');
      setOwnerEmail('');
      await reload();
    } catch (e: any) {
      showToast(e.message, 'error');
    } finally {
      setBusy(false);
    }
  };

  const openApprovalModalForApp = (app: OrgApplication) => {
    setEmailModalApp(app);
    setEmailModalDirect(null);
    setIsEmailModalOpen(true);
  };

  const openApprovalModalForCompany = (companyName: string, email: string) => {
    setEmailModalApp(null);
    setEmailModalDirect({ name: companyName, ownerEmail: email });
    setIsEmailModalOpen(true);
  };

  const handleSendApprovalEmail = (companyName: string, ownerEmail: string) => {
    openApprovalModalForCompany(companyName, ownerEmail);
  };

  const handleApproveApp = async (app: OrgApplication) => {
    // 승인 전 확인 및 자동 발송 모달 호출
    openApprovalModalForApp(app);
  };

  const handleRejectApp = async (id: string) => {
    if (busy) return;
    setBusy(true);
    try {
      await rejectOrgApplication(id);
      showToast('가입 신청을 반려 처리했습니다.', 'info');
      await reload();
    } catch (e: any) {
      showToast(`반려 처리 실패: ${e.message}`, 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleApproveSeat = async (req: SeatExpansionRequest) => {
    setBusy(true);
    try {
      await approveSeatExpansionRequest(req.id, req.orgId, req.requestedSeats);
      showToast(`'${req.orgName}' 라이선스 좌석이 ${req.requestedSeats}석으로 즉시 확장 승인되었습니다.`, 'success');
      await reload();
    } catch (err: any) {
      showToast(`좌석 승인 실패: ${err.message || err}`, 'error');
    } finally {
      setBusy(false);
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
    setBusy(true);
    try {
      await rejectSeatExpansionRequest(req.id, reason);
      showToast(`'${req.orgName}' 좌석 증설 요청을 반려했습니다.`, 'info');
      await reload();
    } catch (err: any) {
      showToast(`반려 처리 실패: ${err.message || err}`, 'error');
    } finally {
      setBusy(false);
    }
  };

  const toggleStatus = async (o: PlatformOrg) => {
    const next = o.status === 'active' ? 'suspended' : 'active';
    const msg = next === 'suspended'
      ? `'${o.name}' 회사를 사용 중지할까요?\n중지하면 해당 회사 소속 사용자들은 로그인해도 데이터가 완전히 차단됩니다. (데이터는 안전 보존)`
      : `'${o.name}' 회사를 다시 정상 사용으로 전환할까요?`;
    const ok = await confirm({
      title: next === 'suspended' ? '회사 사용 중지' : '회사 사용 재개',
      message: msg,
      confirmLabel: next === 'suspended' ? '사용 중지' : '정상 사용 전환',
      cancelLabel: '취소',
      variant: next === 'suspended' ? 'destructive' : 'default'
    });
    if (!ok) return;
    setBusy(true);
    try {
      await setOrganizationStatus(o.id, next);
      showToast(next === 'suspended' ? '사용 중지 처리되었습니다.' : '정상 사용으로 활성화되었습니다.', 'success');
      await reload();
    } catch (e: any) {
      showToast(e.message, 'error');
    } finally {
      setBusy(false);
    }
  };

  /** 무료 체험 1주 연장 (HOST 전용, DB 059 platform_extend_trial) */
  const extendTrial = async (o: PlatformOrg) => {
    const ok = await confirm({
      title: '무료 체험 1주 연장',
      message: `'${o.name}'의 무료 체험을 1주(7일) 연장할까요?\n이미 만료됐으면 지금부터 7일이고, 체험 만료로 사용 중지된 회사는 바로 다시 사용할 수 있습니다.`,
      confirmLabel: '1주 연장',
      cancelLabel: '취소',
    });
    if (!ok) return;
    setBusy(true);
    try {
      const r = await extendOrgTrial(o.id, 1);
      showToast(`'${o.name}' 체험을 ${new Date(r.trialExpiresAt).toLocaleDateString('ko-KR')}까지 연장했습니다${r.reactivated ? ' (사용 중지 해제)' : ''}.`, 'success');
      await reload();
    } catch (e: any) {
      showToast(e.message || String(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  /** 기본 설정(상태 단계·녹음·AI 상한) 다시 적용: 빠진 것만 채우고 회사가 이미 바꾼 값은 그대로 둔다 */
  const applyPresets = async (o: PlatformOrg) => {
    const ok = await confirm({
      title: '기본 설정 적용',
      message: `'${o.name}'에 빠진 기본 설정(상태 단계, 2차 상태, 사무실 목록, 트레이닝 설정, 통화 녹음 자동 업로드·AI 정리, AI 하루 상한)을 채웁니다.\n이미 있는 설정은 바꾸지 않습니다.`,
      confirmLabel: '적용',
      cancelLabel: '취소',
    });
    if (!ok) return;
    setBusy(true);
    try {
      await initializeOrgPresets(o.id, o.name, o.permissions?.maxSeats);
      showToast(`'${o.name}' 기본 설정을 적용했습니다.`, 'success');
    } catch (e: any) {
      showToast(e.message || String(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  const copyInvoice = (o: PlatformOrg) => {
    const markdown = generateOrgInvoiceMarkdown(o);
    navigator.clipboard.writeText(markdown).then(() => {
      showToast(`'${o.name}' 당월 청구서(마크다운)를 클립보드에 복사했습니다.`, 'success');
    });
  };

  const appUrl = `${window.location.origin}${window.location.pathname}`;
  const apkUrl = `${appUrl.replace(/\/$/, '')}/app/LeadMaster.apk`;
  const copy = (text: string) => navigator.clipboard.writeText(text).then(() => showToast('복사했습니다.', 'success'));

  return (
    <div className="max-w-[1600px] mx-auto space-y-6 pb-12 animate-page-in">
      {/* Title Bar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 sm:gap-4">
        <div className="min-w-0">
          <h1 className="text-lg sm:text-2xl font-bold text-gray-900 dark:text-white flex flex-wrap items-center gap-2">
            <div className="p-1.5 sm:p-2 bg-blue-50 dark:bg-blue-950/50 rounded-xl border border-blue-100 dark:border-blue-900/50 text-blue-600 dark:text-blue-400 shrink-0">
              <Building2 size={20} />
            </div>
            <span>플랫폼 과금 및 회사 관제</span>
            <span className="text-xs px-2 py-0.5 rounded-full font-bold bg-blue-100 dark:bg-blue-900/40 text-blue-700 dark:text-blue-300 border border-blue-200 dark:border-blue-800 whitespace-nowrap">
              HOST HQ
            </span>
          </h1>
          <p className="hidden sm:block text-sm text-gray-500 dark:text-gray-400 mt-1.5">
            고객사 요금제별 좌석 과금, 장애·앱·청구·보고를 한 곳에서 관리합니다.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={() => setIsAlertPopupOpen(true)}
            className={`flex-1 sm:flex-none px-3 py-2 rounded-xl text-xs sm:text-sm font-bold flex items-center justify-center gap-1.5 transition-all shadow-xs cursor-pointer whitespace-nowrap ${
              (seatRequests.filter(r => r.status === 'pending').length + applications.filter(a => a.status === 'pending').length) > 0
                ? 'bg-destructive/15 text-destructive border border-destructive/30 hover:bg-destructive/20 animate-pulse'
                : 'bg-card border border-border text-foreground hover:bg-muted'
            }`}
          >
            <AlertTriangle size={14} />
            <span className="sm:hidden">알림 센터</span>
            <span className="hidden sm:inline">중요 알림 센터</span>
            {(seatRequests.filter(r => r.status === 'pending').length + applications.filter(a => a.status === 'pending').length) > 0 && (
              <span className="px-1.5 py-0.2 rounded-full text-2xs bg-destructive text-white font-mono">
                {seatRequests.filter(r => r.status === 'pending').length + applications.filter(a => a.status === 'pending').length}
              </span>
            )}
          </button>
          <button
            onClick={() => { reload(); loadOpsBadge(); }}
            className="px-3 py-2 border border-gray-200 dark:border-gray-700 rounded-xl text-xs sm:text-sm font-semibold flex items-center justify-center gap-1.5 hover:bg-gray-50 dark:hover:bg-gray-800 transition-colors shadow-xs cursor-pointer whitespace-nowrap"
          >
            <RefreshCw size={14} className={loading ? 'animate-spin' : ''} /> 새로고침
          </button>
        </div>
      </div>

      {/* 탭 (모바일은 옆으로 밀어서 보기) */}
      <div className="-mx-1 px-1 overflow-x-auto">
        <div role="tablist" className="flex items-center gap-1 bg-muted/60 p-1 rounded-xl border border-border w-max min-w-full">
          {PLATFORM_TABS.map(t => {
            const on = activeTab === t.key;
            const n = tabBadges[t.key] || 0;
            const urgent = (t.key === 'ops' && (opsBadge?.critical || 0) > 0) || (t.key === 'today' && n > 0);
            return (
              <button
                key={t.key}
                type="button"
                role="tab"
                aria-selected={on}
                onClick={() => goTab(t.key)}
                className={`px-3 py-1.5 rounded-lg text-xs sm:text-sm font-semibold whitespace-nowrap inline-flex items-center gap-1.5 transition-colors cursor-pointer ${
                  on ? 'bg-card text-foreground shadow-xs border border-border' : 'text-muted-foreground hover:text-foreground border border-transparent'
                }`}
              >
                <span>{t.label}</span>
                {n > 0 && (
                  <span className={`px-1.5 min-w-[18px] text-center rounded-full text-2xs font-bold font-mono ${urgent ? 'bg-destructive text-white' : 'bg-amber-500 text-white'}`}>
                    {n}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>

      {activeTab === 'today' && (<>

      {/* 🚨 긴급 미처리 중요 요청 알림 배너 */}
      {(seatRequests.filter(r => r.status === 'pending').length > 0 || applications.filter(a => a.status === 'pending').length > 0) && (
        <div className="p-4 rounded-xl border border-destructive/30 bg-destructive/10 flex flex-col sm:flex-row sm:items-center justify-between gap-4 animate-in fade-in">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-destructive/20 border border-destructive/40 text-destructive flex items-center justify-center shrink-0 animate-pulse">
              <AlertTriangle size={18} strokeWidth={2.25} />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <span className="text-sm font-bold text-foreground">
                  확인이 필요한 플랫폼 긴급 관제 요청이 {seatRequests.filter(r => r.status === 'pending').length + applications.filter(a => a.status === 'pending').length}건 있습니다!
                </span>
                <span className="px-2 py-0.5 rounded-full text-2xs font-extrabold bg-destructive text-white animate-bounce">
                  긴급 처리 요망
                </span>
              </div>
              <p className="text-xs text-muted-foreground mt-0.5">
                라이선스 좌석 증설 요청 {seatRequests.filter(r => r.status === 'pending').length}건 · 신규 회사 가입 신청 {applications.filter(a => a.status === 'pending').length}건
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setIsAlertPopupOpen(true)}
            className="px-4 py-2 rounded-lg text-xs font-bold bg-destructive hover:bg-destructive/90 text-white shadow-xs transition-colors flex items-center gap-1.5 cursor-pointer shrink-0"
          >
            <Sparkles size={13} /> 팝업 알림 관제 센터 열기
          </button>
        </div>
      )}

      {/* 4대 핵심 재무 & 인프라 KPI 카드 */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-3">
        {/* KPI 1: 유료 고객사 */}
        <div className="bg-card p-3.5 sm:p-4 rounded-xl border border-border shadow-xs flex flex-col justify-between">
          <div className="flex items-center justify-between gap-1.5">
            <span className="text-2xs font-mono font-medium text-muted-foreground uppercase tracking-wider whitespace-nowrap">유료 고객사</span>
            <div className="p-1.5 sm:p-2 bg-primary/10 border border-primary/20 rounded-lg text-primary shrink-0">
              <Building2 size={15} strokeWidth={1.75} />
            </div>
          </div>
          <div className="mt-2 flex items-baseline gap-1.5 flex-wrap">
            <span className="text-xl sm:text-2xl font-semibold tracking-tight text-foreground font-mono tabular-nums whitespace-nowrap">
              {animatedActiveOrgs}
            </span>
            <span className="text-2xs text-muted-foreground font-mono tabular-nums whitespace-nowrap">/ 총 {billingSummary.totalOrgs}개사</span>
          </div>
          <div className="mt-2 text-2xs text-primary font-mono font-medium flex items-center gap-1 break-keep">
            <CheckCircle2 size={12} className="shrink-0" />
            <span>{billingSummary.activeOrgs > 0 ? '정상 서비스 가동 중' : '첫 고객사 유치 대기'}</span>
          </div>
        </div>

        {/* KPI 2: 과금 상담원 */}
        <div className="bg-card p-3.5 sm:p-4 rounded-xl border border-border shadow-xs flex flex-col justify-between">
          <div className="flex items-center justify-between gap-1.5">
            <span className="text-2xs font-mono font-medium text-muted-foreground uppercase tracking-wider whitespace-nowrap">
              과금 상담원 <span className="hidden sm:inline">(합계)</span>
            </span>
            <div className="p-1.5 sm:p-2 bg-primary/10 border border-primary/20 rounded-lg text-primary shrink-0">
              <Users size={15} strokeWidth={1.75} />
            </div>
          </div>
          <div className="mt-2 flex items-baseline gap-1.5 flex-wrap">
            <span className="text-xl sm:text-2xl font-semibold tracking-tight text-foreground font-mono tabular-nums whitespace-nowrap">
              {animatedTotalSeats}
            </span>
            <span className="text-2xs text-muted-foreground font-mono whitespace-nowrap">석 (활성)</span>
          </div>
          <div className="mt-2 text-2xs text-muted-foreground font-mono break-keep">
            <span className="font-semibold text-foreground whitespace-nowrap">요금제별 좌석 단가</span>
          </div>
        </div>

        {/* KPI 3: 당월 총 예상 매출 */}
        <div className="bg-card p-3.5 sm:p-4 rounded-xl border border-border shadow-xs flex flex-col justify-between">
          <div className="flex items-center justify-between gap-1.5">
            <span className="text-2xs font-mono font-medium text-muted-foreground uppercase tracking-wider whitespace-nowrap">당월 예상 매출</span>
            <div className="p-1.5 sm:p-2 bg-primary/10 border border-primary/20 rounded-lg text-primary shrink-0">
              <DollarSign size={15} strokeWidth={1.75} />
            </div>
          </div>
          <div className="mt-2 flex items-baseline gap-1">
            <span className="text-lg sm:text-2xl font-semibold tracking-tight text-primary font-mono tabular-nums whitespace-nowrap">
              ₩ {animatedRevenue.toLocaleString()}
            </span>
          </div>
          <div className="mt-2 text-2xs text-muted-foreground font-mono break-keep">
            VAT 별도 공급가액 기준
          </div>
        </div>

        {/* KPI 4: 인프라 원가 & 순마진 */}
        <div className="bg-card p-3.5 sm:p-4 rounded-xl border border-border shadow-xs flex flex-col justify-between">
          <div className="flex items-center justify-between gap-1.5">
            <span className="text-2xs font-mono font-medium text-muted-foreground uppercase tracking-wider whitespace-nowrap">원가 & 순마진</span>
            <div className="p-1.5 sm:p-2 bg-primary/10 border border-primary/20 rounded-lg text-primary shrink-0">
              <TrendingUp size={15} strokeWidth={1.75} />
            </div>
          </div>
          <div className="mt-2 flex items-baseline gap-1.5 flex-wrap">
            <span className="text-lg sm:text-2xl font-semibold tracking-tight text-foreground font-mono tabular-nums whitespace-nowrap">
              ₩ {animatedNetMargin.toLocaleString()}
            </span>
            <span className="text-2xs font-semibold text-primary font-mono tabular-nums whitespace-nowrap">
              ({billingSummary.marginPercent}%)
            </span>
          </div>
          <div className="mt-2 text-2xs sm:text-xs text-gray-500 dark:text-gray-400 flex items-center gap-1 font-mono break-keep">
            <Server size={12} className="shrink-0" />
            <span>Pro 인프라: <span className="whitespace-nowrap">₩{billingSummary.estimatedInfraCost.toLocaleString()}/월</span></span>
          </div>
        </div>
      </div>

      <TodayTab
        orgs={orgs}
        permissionsMap={permissionsMap}
        applications={applications}
        seatRequests={seatRequests}
        inquiries={inquiries}
        onGoTab={goTab}
        opsBadge={opsBadge}
        opsBadgeError={opsBadgeError}
        onCount={setTodayCount}
      />
      </>)}

      {activeTab === 'tenants' && (<>
      {/* ⚡ 1. 라이선스 좌석(Seat) 증설 신청 대기열 */}
      <section className="bg-card rounded-xl border border-border p-4 space-y-3.5 shadow-xs">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center justify-between sm:justify-start gap-2 min-w-0">
            <h2 className="font-bold text-foreground flex items-center gap-2 text-sm sm:text-base break-keep min-w-0">
              <Users size={18} className="text-amber-500 shrink-0" />
              <span>라이선스 좌석(Seat) 증설 신청 관제 대기열</span>
            </h2>
            {seatRequests.filter(r => r.status === 'pending').length > 0 ? (
              <span className="px-2.5 py-0.5 rounded-full text-xs font-bold bg-amber-500/15 text-amber-500 border border-amber-500/30 animate-pulse whitespace-nowrap shrink-0">
                대기 {seatRequests.filter(r => r.status === 'pending').length}건
              </span>
            ) : (
              <span className="px-2.5 py-0.5 rounded-full text-xs font-medium bg-muted text-muted-foreground whitespace-nowrap shrink-0">
                대기 0건
              </span>
            )}
          </div>
          <div className="flex items-center justify-between sm:justify-end gap-2">
            <div className="flex items-center bg-muted/60 p-0.5 rounded-lg text-2xs font-medium border border-border overflow-x-auto">
              {(['all', 'pending', 'approved', 'rejected'] as const).map(tab => (
                <button
                  key={tab}
                  onClick={() => setSeatFilter(tab)}
                  className={`px-2 sm:px-2.5 py-1 rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                    seatFilter === tab
                      ? 'bg-card text-foreground font-bold shadow-2xs'
                      : 'text-muted-foreground hover:text-foreground'
                  }`}
                >
                  {tab === 'all' ? '전체' : tab === 'pending' ? '대기' : tab === 'approved' ? '승인' : '반려'}
                  {' '}({tab === 'all' ? seatRequests.length : seatRequests.filter(r => r.status === tab).length})
                </button>
              ))}
            </div>
            <button
              onClick={reload}
              disabled={loading}
              className="text-xs text-muted-foreground hover:text-foreground flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
            >
              <RefreshCw size={12} className={loading ? 'animate-spin' : ''} /> 새로고침
            </button>
          </div>
        </div>

        {seatRequests.length === 0 ? (
          <div className="p-5 sm:p-8 text-center text-xs text-muted-foreground border border-dashed border-border rounded-xl break-keep leading-relaxed">
            접수된 좌석 증설 신청이 없습니다. 팀 대표가 [멤버 &amp; 설정] 또는 [정산 &amp; 빌링]에서 좌석 증설을 요청하면 여기에 실시간 표시됩니다.
          </div>
        ) : (
          <div className="space-y-3">
            {seatRequests
              .filter(r => seatFilter === 'all' || r.status === seatFilter)
              .map(req => {
                const diff = req.requestedSeats - req.currentSeats;
                return (
                  <div
                    key={req.id}
                    className={`p-4 rounded-xl border transition-all flex flex-col md:flex-row md:items-center justify-between gap-4 ${
                      req.status === 'pending'
                        ? 'bg-amber-500/5 border-amber-500/30 shadow-xs'
                        : req.status === 'approved'
                        ? 'bg-emerald-500/5 border-emerald-500/20 opacity-85'
                        : 'bg-muted/20 border-border opacity-60'
                    }`}
                  >
                    <div className="space-y-1.5 flex-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-bold text-sm text-foreground">{req.orgName}</span>
                        <span className="text-xs font-medium text-muted-foreground">
                          (신청: {req.requesterName || '대표'} / <span className="font-mono text-primary">{req.requesterEmail}</span>)
                        </span>
                        <span className="text-2xs text-muted-foreground font-mono flex items-center gap-1">
                          <Clock size={11} /> {fmtDate(req.createdAt)}
                        </span>
                        <span className={`text-xs px-2 py-0.5 rounded-full font-bold whitespace-nowrap ${
                          req.status === 'pending'
                            ? 'bg-amber-500/15 text-amber-500 border border-amber-500/30'
                            : req.status === 'approved'
                            ? 'bg-emerald-500/15 text-emerald-500 border border-emerald-500/30'
                            : 'bg-rose-500/15 text-rose-500 border border-rose-500/30'
                        }`}>
                          {req.status === 'pending' ? '승인 대기' : req.status === 'approved' ? (req.approvedBy?.includes('자동') ? '⚡ 자동 즉시 개통' : '승인 완료') : '반려'}
                        </span>
                      </div>

                      <div className="flex items-center gap-2 pt-0.5 font-mono text-xs">
                        <span className="px-2 py-0.5 rounded bg-muted border border-border text-muted-foreground">
                          기존 {req.currentSeats}석
                        </span>
                        <ArrowRight size={13} className="text-amber-500" />
                        <span className="px-2 py-0.5 rounded bg-primary/20 border border-primary/30 text-primary font-bold">
                          희망 {req.requestedSeats}석
                        </span>
                        <span className="text-xs font-semibold text-emerald-400">
                          (+{diff}석 증설)
                        </span>
                        {req.approvedAt && (
                          <span className="text-2xs text-muted-foreground font-sans">
                            · 승인일: {fmtDate(req.approvedAt)} ({req.approvedBy || '관리자'})
                          </span>
                        )}
                        {req.rejectionReason && (
                          <span className="text-2xs text-destructive font-sans">
                            · 반려 사유: {req.rejectionReason}
                          </span>
                        )}
                      </div>

                      {req.memo && (
                        <div className="text-xs text-muted-foreground bg-black/20 dark:bg-muted/40 p-2.5 rounded-lg mt-1 border border-border/50">
                          <span className="font-semibold text-foreground">증원 사유: </span>
                          {req.memo}
                        </div>
                      )}
                    </div>

                    {req.status === 'pending' && (
                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() => handleRejectSeat(req)}
                          disabled={busy}
                          className="px-3 py-1.5 rounded-lg text-xs font-semibold text-muted-foreground hover:text-destructive hover:bg-destructive/10 transition-colors cursor-pointer"
                        >
                          반려
                        </button>
                        <button
                          type="button"
                          onClick={() => handleApproveSeat(req)}
                          disabled={busy}
                          className="px-4 py-1.5 rounded-lg text-xs font-bold bg-primary hover:bg-primary/90 text-primary-foreground shadow-xs flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50"
                        >
                          <Sparkles size={13} />
                          즉시 승인 ({req.requestedSeats}석 한도 적용)
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
          </div>
        )}
      </section>

      {/* 🏢 2. 신규 TM 회사 가입 신청 대기열 (옵션 A 실시간 승인 체계) */}
      <section className="bg-card rounded-xl border border-border p-4 space-y-3.5 shadow-xs">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 flex-wrap min-w-0">
            <h2 className="font-bold text-gray-900 dark:text-white flex items-center gap-2 text-sm sm:text-base break-keep">
              <Building2 size={18} className="text-indigo-600 dark:text-indigo-400 shrink-0" />
              <span>신규 TM 회사 가입 신청 대기열</span>
            </h2>
            {applications.filter(a => a.status === 'pending').length > 0 ? (
              <span className="px-2.5 py-0.5 rounded-full text-xs font-bold bg-amber-500/15 text-amber-600 dark:text-amber-400 border border-amber-500/30 animate-pulse whitespace-nowrap shrink-0">
                대기 {applications.filter(a => a.status === 'pending').length}건
              </span>
            ) : (
              <span className="px-2.5 py-0.5 rounded-full text-xs font-medium bg-gray-100 dark:bg-gray-700 text-gray-500 dark:text-gray-400 whitespace-nowrap shrink-0">
                대기 0건
              </span>
            )}
          </div>
          <button
            onClick={reload}
            disabled={loading}
            className="text-xs text-gray-500 hover:text-gray-700 dark:hover:text-gray-200 dark:text-gray-300 flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
          >
            <RefreshCw size={12} className={loading ? 'animate-spin' : ''} /> 새로고침
          </button>
        </div>

        {applications.length === 0 ? (
          <div className="p-5 sm:p-8 text-center text-xs text-gray-500 dark:text-gray-400 border border-dashed border-gray-200 dark:border-gray-700 rounded-xl break-keep leading-relaxed">
            접수된 가입 신청이 없습니다. 로그인 페이지에서 [TM 회사 가입 신청]이 접수되면 여기에 실시간 표시됩니다.
          </div>
        ) : (
          <div className="space-y-3">
            {applications.map(app => (
              <div 
                key={app.id}
                className={`p-4 rounded-xl border transition-all flex flex-col md:flex-row md:items-center justify-between gap-4 ${
                  app.status === 'pending'
                    ? 'bg-amber-500/5 border-amber-500/30 dark:bg-amber-950/20 shadow-xs'
                    : app.status === 'approved'
                    ? 'bg-emerald-500/5 border-emerald-500/20 dark:bg-emerald-950/15 opacity-85'
                    : 'bg-gray-50 dark:bg-gray-900/40 border-gray-200 dark:border-gray-800 opacity-60'
                }`}
              >
                <div className="space-y-1.5 flex-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-bold text-sm text-gray-900 dark:text-white whitespace-nowrap">{app.companyName}</span>
                    <span className="text-xs font-medium text-gray-600 dark:text-gray-300 whitespace-nowrap">({app.ownerName} 대표)</span>
                    <span className="text-xs font-mono text-blue-600 dark:text-blue-400 whitespace-nowrap">{app.ownerEmail}</span>
                    <span className="text-xs text-gray-500 dark:text-gray-400 whitespace-nowrap">| {app.phone}</span>
                    <span className="text-xs px-2 py-0.5 rounded-md bg-gray-200 dark:bg-gray-700 text-gray-700 dark:text-gray-300 whitespace-nowrap font-medium">
                      상담원 {app.agentCountTier === '1-5' ? '1~5인' : app.agentCountTier === '6-20' ? '6~20인' : '21인+'} ({app.selectedPlan?.toUpperCase() || 'STARTER'})
                    </span>
                    {app.termsAgreedAt && (
                      <span className="text-xs px-2 py-0.5 rounded-md bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300 border border-blue-200 dark:border-blue-800 whitespace-nowrap font-semibold" title={`동의 IP: ${app.termsAgreedIp || '확인됨'}`}>
                        🛡️ 전자계약 동의 ({app.termsVersion || 'v1.0'})
                      </span>
                    )}
                    <span className={`text-xs px-2 py-0.5 rounded-full font-bold whitespace-nowrap ${
                      app.paymentStatus === 'paid'
                        ? 'bg-emerald-100 dark:bg-emerald-900/40 text-emerald-600 dark:text-emerald-400'
                        : app.paymentStatus === 'trial'
                        ? 'bg-sky-100 dark:bg-sky-900/40 text-sky-600 dark:text-sky-400'
                        : 'bg-amber-100 dark:bg-amber-900/40 text-amber-600 dark:text-amber-400'
                    }`}>
                      {app.paymentStatus === 'paid' ? '💳 입금 확인됨' : app.paymentStatus === 'trial' ? '🆓 무료 체험' : '⏳ 입금 대기중'}
                    </span>
                    <span className={`text-xs px-2 py-0.5 rounded-full font-bold whitespace-nowrap ${
                      app.status === 'pending'
                        ? 'bg-amber-100 dark:bg-amber-900/40 text-amber-600 dark:text-amber-400'
                        : app.status === 'approved'
                        ? 'bg-emerald-100 dark:bg-emerald-900/40 text-emerald-600 dark:text-emerald-400'
                        : 'bg-rose-100 dark:bg-rose-900/40 text-rose-600 dark:text-rose-400'
                    }`}>
                      {app.status === 'pending' ? '승인 대기' : app.status === 'approved' ? '승인 완료' : '반려'}
                    </span>
                  </div>
                  {/* 세금계산서 및 추가 정보 */}
                  {(app.businessNumber || app.taxInvoiceEmail) && (
                    <div className="text-xs text-slate-500 dark:text-slate-400 flex items-center gap-3 pt-0.5">
                      {app.businessNumber && <span>사업자번호: <strong className="font-mono text-gray-800 dark:text-gray-200">{app.businessNumber}</strong></span>}
                      {app.taxInvoiceEmail && <span>계산서 이메일: <strong className="font-mono text-gray-800 dark:text-gray-200">{app.taxInvoiceEmail}</strong></span>}
                    </div>
                  )}
                  {app.memo && (
                    <div className="text-xs text-gray-500 dark:text-gray-400 bg-black/5 dark:bg-white/5 p-2 rounded-lg">
                      문의/메모: {app.memo}
                    </div>
                  )}
                  <div className="text-xs text-gray-500 dark:text-gray-400">
                    신청일: {new Date(app.createdAt).toLocaleString('ko-KR')}
                    {app.termsAgreedIp && ` • IP: ${app.termsAgreedIp}`}
                    {app.approvedAt && ` • 승인일: ${new Date(app.approvedAt).toLocaleString('ko-KR')}`}
                  </div>
                </div>

                {app.status === 'pending' && (
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      onClick={() => handleApproveApp(app)}
                      disabled={busy}
                      className="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-bold text-xs shadow-md transition-all flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                    >
                      <CheckCircle2 size={14} />
                      <span>1클릭 승인 & 개설</span>
                    </button>
                    <button
                      onClick={() => handleRejectApp(app.id)}
                      disabled={busy}
                      className="px-3 py-2 rounded-xl bg-gray-200 dark:bg-gray-700 hover:bg-gray-300 dark:hover:bg-gray-600 text-gray-700 dark:text-gray-300 font-medium text-xs transition-colors cursor-pointer"
                    >
                      반려
                    </button>
                  </div>
                )}

                {app.status === 'approved' && (
                  <div className="flex items-center gap-2 shrink-0">
                    <span className="text-xs font-semibold text-emerald-600 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 px-2.5 py-1 rounded-lg">
                      승인 완료
                    </span>
                    {app.paymentStatus !== 'paid' && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={async () => {
                          const ok = await confirm({
                            title: '입금 확인 처리',
                            message: `'${app.companyName}'의 이용료 입금을 확인 처리할까요?`,
                            confirmText: '입금 확인',
                            cancelText: '취소',
                          });
                          if (!ok) return;
                          setBusy(true);
                          try {
                            await markApplicationPaid(app.id, app.paidAmount || 0);
                            showToast(`'${app.companyName}' 입금 확인 처리되었습니다.`, 'success');
                            await reload();
                          } catch (e: any) {
                            showToast(e?.message || '입금 확인 처리 실패', 'error');
                          } finally {
                            setBusy(false);
                          }
                        }}
                        className="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-semibold text-xs transition-all cursor-pointer disabled:opacity-50 whitespace-nowrap"
                      >
                        💳 입금 확인
                      </button>
                    )}
                    <button
                      onClick={() => handleSendApprovalEmail(app.companyName, app.ownerEmail)}
                      className="px-2.5 py-1 rounded-lg bg-gray-50 dark:bg-gray-800/60 border border-gray-200 dark:border-gray-700 text-gray-600 dark:text-gray-300 hover:bg-gray-100 font-medium text-xs transition-all flex items-center gap-1 cursor-pointer"
                      title="대표자 이메일로 14일 무료체험 승인 안내 메일 재발송"
                    >
                      <Mail size={12} />
                      <span>재발송</span>
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </section>

      </>)}

      {/* 💬 3. 전 직급 고객사 1:1 문의 실시간 관제 및 답변 */}
      {activeTab === 'support' && (
      <SupportInquiriesPanel
        inquiries={inquiries}
        adminEmail={user?.email || 'platform-admin'}
        loading={loading}
        onRefresh={reload}
        onUpdated={(updated) =>
          setInquiries(prev => prev.map(it => (it.id === updated.id ? updated : it)))
        }
        showToast={showToast}
      />
      )}

      {activeTab === 'tenants' && (<>
      {/* 새 고객 회사 등록 폼 (TM 표준 프리셋 원클릭 지원) */}
      <section className="bg-card rounded-xl border border-border p-4 space-y-4 shadow-xs">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <h2 className="font-bold text-gray-900 dark:text-white flex items-center gap-2 text-sm sm:text-base break-keep">
            <Plus size={18} className="text-blue-600 dark:text-blue-400 shrink-0" />
            <span>신규 고객 회사 등록 (테넌트 생성)</span>
          </h2>
          <span className="self-start sm:self-auto text-[11px] sm:text-xs text-blue-600 dark:text-blue-400 font-semibold inline-flex items-center gap-1 bg-blue-50 dark:bg-blue-950/40 px-2.5 py-1 rounded-full border border-blue-100 dark:border-blue-900/40 whitespace-nowrap">
            <Sparkles size={12} className="shrink-0" /> TM 사무실 실무 프리셋 자동 주입 지원
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          <input
            className="p-2.5 border border-gray-200 dark:border-gray-700 rounded-xl text-sm bg-gray-50/50 dark:bg-gray-900 text-gray-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-blue-500"
            placeholder="회사 이름 (예: 한마음파트너스, 로앤파트너스)"
            value={name}
            onChange={e => setName(e.target.value)}
          />
          <input
            className="p-2.5 border border-gray-200 dark:border-gray-700 rounded-xl text-sm bg-gray-50/50 dark:bg-gray-900 text-gray-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-blue-500"
            placeholder="대표 구글 이메일 (초대장 발송)"
            value={ownerEmail}
            onChange={e => setOwnerEmail(e.target.value)}
          />
          <button
            onClick={handleCreate}
            disabled={busy || !name.trim() || !ownerEmail.trim()}
            className="px-5 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-bold text-sm shadow-md shadow-blue-500/20 disabled:opacity-50 transition-all flex items-center justify-center gap-2 whitespace-nowrap"
          >
            <Plus size={16} /> 회사 만들기 &amp; 초대
          </button>
        </div>

        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-2.5 border-t border-gray-100 dark:border-gray-700">
          <label className="flex items-start gap-2.5 text-xs text-gray-600 dark:text-gray-300 cursor-pointer">
            <input
              type="checkbox"
              checked={applyTmPreset}
              onChange={e => setApplyTmPreset(e.target.checked)}
              className="mt-0.5 rounded border-gray-300 text-blue-600 focus:ring-blue-500 shrink-0"
            />
            <div className="leading-relaxed break-keep">
              <span className="font-semibold text-gray-800 dark:text-gray-200 mr-1.5">
                TM 표준 프리셋 자동 적용
              </span>
              <span className="text-gray-500 dark:text-gray-400 text-[11px] sm:text-xs">
                (10종 1·2차 상태, 법률 첫인사 스크립트, 녹음 180일 보관 설정 일괄 주입)
              </span>
            </div>
          </label>

          <div className="grid grid-cols-2 sm:flex sm:flex-wrap gap-2 text-xs shrink-0">
            <button
              onClick={() => copy(appUrl)}
              className="px-2.5 sm:px-3 py-2 sm:py-1.5 border border-gray-200 dark:border-gray-700 rounded-lg flex items-center justify-center gap-1.5 text-gray-600 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700 transition-colors whitespace-nowrap"
            >
              <Copy size={12} className="shrink-0" /> 웹 로그인 주소 복사
            </button>
            <button
              onClick={() => copy(apkUrl)}
              className="px-2.5 sm:px-3 py-2 sm:py-1.5 border border-gray-200 dark:border-gray-700 rounded-lg flex items-center justify-center gap-1.5 text-gray-600 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700 transition-colors whitespace-nowrap"
            >
              <Copy size={12} className="shrink-0" /> 안드로이드 APK 복사
            </button>
          </div>
        </div>
      </section>

      {/* 고객 회사 목록 및 실시간 과금 테이블 */}
      <section className="bg-card rounded-xl border border-border overflow-hidden shadow-xs">
        <div className="px-4 py-3 border-b border-border bg-card flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <h3 className="font-semibold text-foreground text-sm sm:text-xs flex items-center gap-2 whitespace-nowrap">
            <span>고객사 테넌트 목록 및 월간 청구 현황</span>
            <span className="px-2 py-0.5 rounded text-2xs font-mono font-medium bg-primary/10 text-primary border border-primary/20 shrink-0">
              {orgs.length}
            </span>
          </h3>
          <span className="text-[11px] sm:text-2xs font-mono text-muted-foreground bg-muted px-2.5 py-1 sm:py-0.5 rounded border border-border inline-flex items-center gap-1.5 shadow-2xs break-keep leading-relaxed">
            <FileText size={12} className="text-primary shrink-0" />
            <span>청구서 복사 버튼으로 정산용 공식 마크다운 서식을 바로 추출할 수 있습니다.</span>
          </span>
        </div>

        {/* 모바일 전용 고객사 카드 리스트 */}
        <div className="md:hidden divide-y divide-border">
          {orgs.map(o => {
            const isHq = o.id === HQ_ORG_ID || o.slug === 'hq';
            const bill = calculateOrgMonthlyBill(Math.max(1, o.activeMembers), permissionsMap[o.id]);
            const monthlyBill = isHq ? 0 : bill.totalPrice;

            return (
              <div key={o.id} className="p-4 space-y-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="text-sm font-bold text-foreground truncate">{o.name}</span>
                      {isHq && (
                        <span className="px-1.5 py-0.5 text-[10px] font-bold text-blue-700 dark:text-blue-300 bg-blue-100 dark:bg-blue-900/40 rounded">
                          본사(면제)
                        </span>
                      )}
                    </div>
                    {o.ownerInviteEmail && (
                      <div className="text-[11px] font-mono text-muted-foreground truncate mt-0.5">
                        {o.ownerInviteEmail}
                      </div>
                    )}
                  </div>
                  {o.status === 'active' ? (
                    <span className="inline-flex items-center gap-1 text-[11px] font-bold text-emerald-700 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-950/40 px-2 py-0.5 rounded-md border border-emerald-200/60 dark:border-emerald-800/40 whitespace-nowrap shrink-0">
                      <CheckCircle2 size={11} /> 정상
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 text-[11px] font-bold text-red-600 dark:text-red-400 bg-red-50 dark:bg-red-950/40 px-2 py-0.5 rounded-md border border-red-200/60 dark:border-red-800/40 whitespace-nowrap shrink-0">
                      <Ban size={11} /> 중지
                    </span>
                  )}
                </div>

                <div className="grid grid-cols-3 gap-2 p-2.5 rounded-lg bg-muted/40 border border-border/60 text-center">
                  <div>
                    <span className="text-[10px] text-muted-foreground block">멤버</span>
                    <span className="text-xs font-bold font-mono text-foreground">
                      <span className="text-blue-600 dark:text-blue-400">{o.activeMembers}</span>/{o.members}명
                    </span>
                  </div>
                  <div>
                    <span className="text-[10px] text-muted-foreground block">당월 청구</span>
                    <span className="text-xs font-bold font-mono text-foreground">
                      {isHq ? '본사' : `₩${(monthlyBill / 10000).toFixed(1)}만`}
                    </span>
                  </div>
                  <div>
                    <span className="text-[10px] text-muted-foreground block">보유 리드</span>
                    <span className="text-xs font-bold font-mono text-foreground">
                      {o.cases.toLocaleString()}건
                    </span>
                  </div>
                </div>

                {!isHq && (
                  <div className="flex flex-wrap items-center justify-end gap-1.5">
                    <button
                      onClick={() => setSelectedOrgForPerm(o)}
                      className="px-2.5 py-1.5 text-xs font-semibold text-indigo-700 dark:text-indigo-300 bg-indigo-50 dark:bg-indigo-950/40 border border-indigo-200 dark:border-indigo-800 rounded-lg inline-flex items-center gap-1"
                    >
                      <Settings size={12} /> 권한
                    </button>
                    <button
                      onClick={() => copyInvoice(o)}
                      className="px-2.5 py-1.5 text-xs font-semibold text-foreground bg-card border border-border rounded-lg inline-flex items-center gap-1"
                    >
                      <FileText size={12} /> 청구서
                    </button>
                    <button
                      onClick={() => toggleStatus(o)}
                      disabled={busy}
                      className={`px-2.5 py-1.5 rounded-lg text-xs font-semibold border inline-flex items-center gap-1 ${
                        o.status === 'active'
                          ? 'border-destructive/30 text-destructive bg-destructive/5'
                          : 'border-emerald-500/30 text-emerald-600 bg-emerald-500/5'
                      }`}
                    >
                      {o.status === 'active' ? '중지' : '재개'}
                    </button>
                    {permissionsMap[o.id]?.trialExpiresAt && (
                      <button
                        onClick={() => extendTrial(o)}
                        disabled={busy}
                        className="px-2.5 py-1.5 rounded-lg text-xs font-semibold border border-amber-300 text-amber-700 bg-amber-50 dark:bg-amber-950/40 dark:text-amber-300 inline-flex items-center gap-1"
                      >
                        체험 +1주
                      </button>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {/* 데스크톱 테이블 (좌우 스크롤 없이 한눈에 들어오도록 컴팩트 구성) */}
        <div className="hidden md:block">
          <table className="w-full text-xs table-auto">
            <thead className="bg-muted/40 text-muted-foreground text-left border-b border-border text-2xs font-mono select-none">
              <tr>
                <th className="px-3 py-2.5 whitespace-nowrap">회사명</th>
                <th className="px-2.5 py-2.5 whitespace-nowrap">상태</th>
                <th className="px-2.5 py-2.5 whitespace-nowrap">대표 계정</th>
                <th className="px-2.5 py-2.5 text-right whitespace-nowrap">멤버 · 리드</th>
                <th className="px-2.5 py-2.5 text-right whitespace-nowrap">당월 청구</th>
                <th className="px-2.5 py-2.5 whitespace-nowrap">봇 · 등록일</th>
                <th className="px-3 py-2.5 text-right whitespace-nowrap">관리</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {orgs.map(o => {
                const isHq = o.id === HQ_ORG_ID || o.slug === 'hq';
                const bill = calculateOrgMonthlyBill(Math.max(1, o.activeMembers), permissionsMap[o.id]);
                const monthlyBill = isHq ? 0 : bill.totalPrice;

                return (
                  <tr key={o.id} className="hover:bg-gray-50/50 dark:hover:bg-gray-750/30 transition-colors">
                    <td className="px-3 py-3 font-medium text-gray-900 dark:text-white">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="font-bold text-sm">{o.name}</span>
                        {isHq && (
                          <span className="px-1.5 py-0.5 text-[10px] font-bold text-blue-700 dark:text-blue-300 bg-blue-100 dark:bg-blue-900/40 rounded">
                            본사(면제)
                          </span>
                        )}
                      </div>
                      {/* 권한 요약 칩 표시 */}
                      {!isHq && permissionsMap[o.id] && (
                        <div className="flex items-center gap-1 mt-1 flex-wrap">
                          <span className={`text-[10px] px-1.5 py-0.2 rounded font-semibold ${
                            permissionsMap[o.id].settlementEnabled
                              ? 'bg-amber-100 dark:bg-amber-950/50 text-amber-700 dark:text-amber-300 border border-amber-300 dark:border-amber-800'
                              : 'bg-gray-100 dark:bg-gray-800 text-gray-500 dark:text-gray-400 line-through'
                          }`}>
                            정산 {permissionsMap[o.id].settlementEnabled ? 'ON' : 'OFF'}
                          </span>
                          <span className={`text-[10px] px-1.5 py-0.2 rounded font-semibold ${
                            permissionsMap[o.id].autoDialEnabled
                              ? 'bg-blue-100 dark:bg-blue-950/50 text-blue-700 dark:text-blue-300 border border-blue-300 dark:border-blue-800'
                              : 'bg-gray-100 dark:bg-gray-800 text-gray-500 dark:text-gray-400 line-through'
                          }`}>
                            자동 전화 {permissionsMap[o.id].autoDialEnabled ? 'ON' : 'OFF'}
                          </span>
                          <span className={`text-[10px] px-1.5 py-0.2 rounded font-semibold ${
                            permissionsMap[o.id].aiTrainingEnabled
                              ? 'bg-emerald-100 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border border-emerald-300 dark:border-emerald-800'
                              : 'bg-gray-100 dark:bg-gray-800 text-gray-500 dark:text-gray-400 line-through'
                          }`}>
                            AI교육 {permissionsMap[o.id].aiTrainingEnabled ? 'ON' : 'OFF'}
                          </span>
                        </div>
                      )}
                    </td>
                    <td className="px-2.5 py-3 whitespace-nowrap">
                      {o.status === 'active' ? (
                        <span className="inline-flex items-center gap-1 text-[11px] font-bold text-emerald-700 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-950/40 px-2 py-0.5 rounded-md border border-emerald-200/60 dark:border-emerald-800/40 whitespace-nowrap">
                          <CheckCircle2 size={11} className="shrink-0" /> 정상 가동
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-[11px] font-bold text-red-600 dark:text-red-400 bg-red-50 dark:bg-red-950/40 px-2 py-0.5 rounded-md border border-red-200/60 dark:border-red-800/40 whitespace-nowrap">
                          <Ban size={11} className="shrink-0" /> {(permissionsMap[o.id] as any)?.suspendedReason === 'trial_expired'
                            ? '체험 만료 중지'
                            : (permissionsMap[o.id] as any)?.suspendedReason === 'unpaid'
                            ? '미납 중지'
                            : '사용 중지'}
                        </span>
                      )}
                      {/* 무료 체험 (14일, 만료 시 자동 중지) · HOST 1주 연장 */}
                      {!isHq && permissionsMap[o.id]?.trialExpiresAt && (() => {
                        const left = Math.ceil((new Date(permissionsMap[o.id].trialExpiresAt!).getTime() - Date.now()) / 86400000);
                        return (
                          <div className="mt-1 flex items-center gap-1 whitespace-nowrap">
                            <span className={`text-[11px] font-semibold ${left > 3 ? 'text-amber-600' : 'text-red-600'}`}>
                              {left > 0 ? `체험 ${left}일 남음` : '체험 만료'}
                            </span>
                            <button
                              type="button"
                              onClick={() => extendTrial(o)}
                              disabled={busy}
                              className="px-1.5 py-0.2 text-[10px] font-semibold text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 rounded hover:bg-amber-100 disabled:opacity-50 cursor-pointer"
                              title="무료 체험 1주 연장 (만료됐으면 지금부터 7일, 체험 만료로 중지된 회사는 즉시 다시 사용 가능)"
                            >
                              +1주
                            </button>
                          </div>
                        );
                      })()}
                    </td>
                    <td className="px-2.5 py-3 text-xs text-gray-600 dark:text-gray-300">
                      {o.ownerInviteEmail ? (
                        <div className="flex flex-col gap-0.5">
                          <div
                            className="font-mono text-xs text-gray-900 dark:text-gray-100 select-all truncate max-w-[170px]"
                            title={o.ownerInviteEmail}
                          >
                            {o.ownerInviteEmail}
                          </div>
                          <div className="flex items-center gap-1 text-[11px] whitespace-nowrap">
                            {o.ownerInviteAccepted ? (
                              <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400 font-semibold">
                                <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 shrink-0"></span>
                                가입 완료
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 text-amber-600 dark:text-amber-400 font-semibold">
                                <span className="w-1.5 h-1.5 rounded-full bg-amber-500 animate-pulse shrink-0"></span>
                                초대 대기
                              </span>
                            )}
                          </div>
                        </div>
                      ) : (
                        <span className="text-gray-500 dark:text-gray-400">-</span>
                      )}
                    </td>
                    <td className="px-2.5 py-3 text-right font-mono tabular-nums whitespace-nowrap">
                      <div className="text-gray-900 dark:text-gray-100">
                        <span className="font-bold text-blue-600 dark:text-blue-400">{o.activeMembers}</span> / {o.members}명
                      </div>
                      <div className="text-[11px] text-gray-500 dark:text-gray-400">
                        {o.cases.toLocaleString()}건
                      </div>
                    </td>
                    <td className="px-2.5 py-3 text-right font-mono tabular-nums font-bold whitespace-nowrap">
                      {isHq ? (
                        <span className="text-gray-500 dark:text-gray-400 text-xs font-normal">본사 운영</span>
                      ) : (
                        <div>
                          <span className="text-gray-900 dark:text-white">
                            ₩{monthlyBill.toLocaleString()}
                          </span>
                          <div className="text-[10px] text-gray-500 dark:text-gray-400 font-normal">
                            ₩{bill.unitPrice.toLocaleString()}/석 · {bill.tierName}
                          </div>
                        </div>
                      )}
                    </td>
                    <td className="px-2.5 py-3 text-xs whitespace-nowrap">
                      <div>
                        {isHq ? (
                          <span className="text-blue-600 font-medium">본사 봇</span>
                        ) : o.hasTelegramBot ? (
                          <span className="text-emerald-600 font-medium">연동 완료</span>
                        ) : (
                          <span className="text-gray-500 dark:text-gray-400">미등록</span>
                        )}
                      </div>
                      <div className="text-[11px] text-gray-500 font-mono tabular-nums mt-0.5">
                        {fmtDate(o.createdAt)}
                      </div>
                    </td>
                    <td className="px-3 py-3 text-right">
                      <div className="flex flex-wrap items-center justify-end gap-1 max-w-[230px] ml-auto">
                        {!isHq && o.ownerInviteEmail && (
                          <button
                            onClick={() => handleSendApprovalEmail(o.name, o.ownerInviteEmail!)}
                            className={`px-2 py-1 text-[11px] rounded-md inline-flex items-center gap-1 transition-colors cursor-pointer whitespace-nowrap border ${
                              o.ownerInviteAccepted
                                ? 'text-gray-600 dark:text-gray-300 bg-gray-50 dark:bg-gray-800/80 border-gray-200 dark:border-gray-700 hover:bg-gray-100'
                                : 'font-semibold text-blue-700 dark:text-blue-300 bg-blue-50 dark:bg-blue-950/40 border-blue-200 dark:border-blue-800 hover:bg-blue-100'
                            }`}
                            title={o.ownerInviteAccepted ? '접속 주소 및 안내 메일 재발송' : '14일 무료체험 승인 안내 메일 발송'}
                          >
                            <Mail size={11} className="shrink-0" /> {o.ownerInviteAccepted ? '재안내' : '승인메일'}
                          </button>
                        )}
                        {!isHq && (
                          <button
                            onClick={() => setSelectedOrgForPerm(o)}
                            className="px-2 py-1 text-[11px] font-semibold text-indigo-700 dark:text-indigo-300 bg-indigo-50 dark:bg-indigo-950/40 border border-indigo-200 dark:border-indigo-800 hover:bg-indigo-100 rounded-md inline-flex items-center gap-1 transition-colors cursor-pointer whitespace-nowrap"
                            title="5대 기능 권한 및 라이선스 설정"
                          >
                            <Settings size={11} className="shrink-0" /> 권한
                          </button>
                        )}
                        {!isHq && (
                          <button
                            onClick={() => applyPresets(o)}
                            disabled={busy}
                            className="px-2 py-1 text-[11px] font-semibold text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 hover:bg-emerald-100 rounded-md inline-flex items-center gap-1 transition-colors cursor-pointer whitespace-nowrap"
                            title="빠진 기본 설정만 채웁니다"
                          >
                            <RotateCcw size={11} className="shrink-0" /> 기본설정
                          </button>
                        )}
                        {!isHq && (
                          <button
                            onClick={() => copyInvoice(o)}
                            className="px-2 py-1 text-[11px] font-semibold text-gray-700 dark:text-gray-200 bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 hover:bg-gray-100 rounded-md inline-flex items-center gap-1 transition-colors cursor-pointer whitespace-nowrap"
                            title="공식 청구서 마크다운 복사"
                          >
                            <FileText size={11} className="shrink-0" /> 청구서
                          </button>
                        )}
                        {!isHq && (
                          <button
                            onClick={() => toggleStatus(o)}
                            disabled={busy}
                            className={`px-2 py-1 rounded-md text-[11px] font-semibold border inline-flex items-center gap-1 transition-colors cursor-pointer whitespace-nowrap ${
                              o.status === 'active'
                                ? 'text-red-600 dark:text-red-400 border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/30 hover:bg-red-100'
                                : 'text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-900 bg-emerald-50 dark:bg-emerald-950/30 hover:bg-emerald-100'
                            }`}
                          >
                            {o.status === 'active' ? (
                              <><Ban size={11} className="shrink-0" /> 중지</>
                            ) : (
                              <><RotateCcw size={11} className="shrink-0" /> 재개</>
                            )}
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
              {!loading && orgs.length === 0 && (
                <tr>
                  <td colSpan={7} className="p-8 text-center text-gray-500 dark:text-gray-400">
                    등록된 고객 회사가 없습니다.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
      </>)}

      {activeTab === 'ops' && <OpsTab orgs={orgs} onChanged={loadOpsBadge} />}
      {activeTab === 'devices' && <DevicesTab />}
      {activeTab === 'billing' && (
        <BillingLedgerTab orgs={orgs} permissionsMap={permissionsMap} onChanged={reload} />
      )}
      {activeTab === 'reports' && <ReportsTab />}

      {/* ⚙️ 테넌트별 5대 기능 권한 설정 모달 (광고비·정산 등) */}
      {selectedOrgForPerm && (
        <TenantPermissionModal
          isOpen={!!selectedOrgForPerm}
          onClose={() => setSelectedOrgForPerm(null)}
          org={selectedOrgForPerm}
          currentPermissions={permissionsMap[selectedOrgForPerm.id]}
          onSaved={(orgId, updated) => {
            setPermissionsMap(prev => ({
              ...prev,
              [orgId]: updated,
            }));
            showToast(`'${selectedOrgForPerm.name}' 기능 권한이 성공적으로 저장되었습니다.`, 'success');
          }}
        />
      )}

      {/* 📩 신규 가입 승인 검토 및 이메일 자동 발송 모달 */}
      <ApprovalEmailModal
        isOpen={isEmailModalOpen}
        onClose={() => {
          setIsEmailModalOpen(false);
          setEmailModalApp(null);
          setEmailModalDirect(null);
        }}
        application={emailModalApp}
        directCompany={emailModalDirect}
        onSuccess={() => {
          reload();
        }}
      />

      {/* 🚨 플랫폼 총괄 긴급/중요 알림 관제 팝업 모달 */}
      <PlatformAlertPopupModal
        isOpen={isAlertPopupOpen}
        onClose={() => setIsAlertPopupOpen(false)}
        seatRequests={seatRequests}
        orgApplications={applications}
        onApproveSeat={handleApproveSeat}
        onRejectSeat={handleRejectSeat}
        onApproveApp={handleApproveApp}
        onRejectApp={handleRejectApp}
      />
    </div>
  );
}
