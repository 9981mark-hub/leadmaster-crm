import React, { useState, useEffect } from 'react';
import {
  X, Shield, CheckCircle2, AlertTriangle, Calculator,
  PhoneCall, GraduationCap, Smartphone, Lock, Users,
  Calendar, Sparkles, Save, DollarSign
} from 'lucide-react';
import {
  PlatformOrg, OrgFeaturePermissions, DEFAULT_ORG_FEATURE_PERMISSIONS,
  updateOrgFeaturePermissions, calculateOrgMonthlyBill, PricingModelType,
  extendOrgTrial, TRIAL_DAYS
} from '../../services/platform';

interface TenantPermissionModalProps {
  isOpen: boolean;
  onClose: () => void;
  org: PlatformOrg | null;
  currentPermissions?: OrgFeaturePermissions;
  onSaved: (orgId: string, updated: OrgFeaturePermissions) => void;
}

export const TenantPermissionModal: React.FC<TenantPermissionModalProps> = ({
  isOpen,
  onClose,
  org,
  currentPermissions,
  onSaved,
}) => {
  const [perms, setPerms] = useState<OrgFeaturePermissions>(
    currentPermissions || DEFAULT_ORG_FEATURE_PERMISSIONS
  );
  const [busy, setBusy] = useState(false);
  const [extendMsg, setExtendMsg] = useState<string>('');

  useEffect(() => {
    if (currentPermissions) {
      setPerms(currentPermissions);
    } else {
      setPerms(DEFAULT_ORG_FEATURE_PERMISSIONS);
    }
  }, [currentPermissions, org]);

  if (!isOpen || !org) return null;

  const handleToggle = (key: keyof OrgFeaturePermissions) => {
    setPerms(prev => ({
      ...prev,
      [key]: !prev[key],
    }));
  };

  const handleSeatsChange = (seats: number) => {
    setPerms(prev => ({
      ...prev,
      maxSeats: seats,
    }));
  };

  // 2026-12-07 [KIRO]: 1주 연장은 서버(platform_extend_trial, HOST 전용)에 바로 저장한다.
  // 이미 만료됐으면 지금부터 7일, 체험 만료로 중지된 회사는 즉시 다시 사용 가능해진다.
  const handleExtendTrial = async () => {
    setBusy(true);
    setExtendMsg('');
    try {
      const r = await extendOrgTrial(org!.id, 1);
      const next = { ...perms, trialExpiresAt: r.trialExpiresAt };
      setPerms(next);
      onSaved(org!.id, next);
      setExtendMsg(`${new Date(r.trialExpiresAt).toLocaleDateString('ko-KR')}까지 연장했습니다${r.reactivated ? ' · 사용 중지가 풀렸습니다' : ''}`);
    } catch (e: any) {
      setExtendMsg(`연장 실패: ${e?.message || e}`);
    } finally {
      setBusy(false);
    }
  };

  const handleSave = async () => {
    setBusy(true);
    try {
      const saved = await updateOrgFeaturePermissions(org.id, perms);
      onSaved(org.id, saved);
      onClose();
    } catch (e: any) {
      console.error(e);
    } finally {
      setBusy(false);
    }
  };

  const trialDaysLeft = perms.trialExpiresAt
    ? Math.max(0, Math.ceil((new Date(perms.trialExpiresAt).getTime() - Date.now()) / (1000 * 60 * 60 * 24)))
    : null;

  return (
    <div className="fixed inset-0 z-50 bg-background/80 backdrop-blur-xs flex items-center justify-center p-4 animate-in fade-in duration-150">
      <div className="bg-card border border-border rounded-2xl max-w-xl w-full p-6 shadow-2xl text-foreground space-y-5 max-h-[90vh] overflow-y-auto">
        
        {/* 모달 상단 헤더 */}
        <div className="flex items-start justify-between border-b border-border pb-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <div className="p-1.5 rounded-lg bg-primary/10 text-primary border border-primary/20">
                <Shield size={16} />
              </div>
              <h3 className="font-bold text-base text-foreground">
                {org.name} • 기능 권한 및 라이선스 설정
              </h3>
            </div>
            <p className="text-xs text-muted-foreground font-mono">
              대표 계정: <span className="text-foreground font-medium">{org.ownerInviteEmail || '등록 계정'}</span> | 활성 상담원: {org.activeMembers}명
            </p>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted transition-colors cursor-pointer"
          >
            <X size={18} />
          </button>
        </div>

        {/* 5대 핵심 기능 권한 스위치 리스트 */}
        <div className="space-y-3">
          <h4 className="text-xs font-bold text-muted-foreground uppercase tracking-wider font-mono flex items-center gap-1.5">
            <Sparkles size={13} className="text-primary" />
            <span>회사별 핵심 기능 권한 (Feature Flags)</span>
          </h4>

          {/* 2026-12-07 [KIRO] D6: 스위치가 실제로 막는 것처럼 보이지 않게 안내 */}
          <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/30 text-xs text-amber-700 dark:text-amber-300 leading-relaxed">
            <strong>현재는 표시만 됩니다.</strong> 아래 기능 스위치를 꺼도 그 회사의 메뉴와 기능은 그대로 동작합니다(모든 플랜 전 기능 포함 정책).
            급히 막아야 하면 회사 목록에서 <strong>사용 중지</strong>를 쓰세요. 좌석 수와 체험 기간은 실제로 적용됩니다.
          </div>

          {/* 1. 광고비 & 정산 센터 권한 */}
          <div className="p-4 rounded-xl bg-muted/30 border border-border flex items-center justify-between gap-4 hover:border-border/80 transition-colors">
            <div className="flex items-start gap-3 min-w-0">
              <div className={`p-2 rounded-xl mt-0.5 shrink-0 ${perms.settlementEnabled ? 'bg-amber-500/15 text-amber-500 border border-amber-500/30' : 'bg-muted text-muted-foreground border border-border'}`}>
                <Calculator size={18} />
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-sm font-bold text-foreground">광고비 & 정산 센터</span>
                  <span className={`text-2xs px-2 py-0.5 rounded-md font-mono font-bold ${perms.settlementEnabled ? 'bg-primary/15 text-primary border border-primary/30' : 'bg-muted text-muted-foreground border border-border'}`}>
                    {perms.settlementEnabled ? '사용 허용' : '차단 (숨김)'}
                  </span>
                </div>
                <p className="text-xs text-muted-foreground mt-1 leading-relaxed">
                  거래처별 광고비·DB 단가 입력, 마진율 계산, 상담원 급여/수당 정산 및 청구서 1초 완성
                </p>
              </div>
            </div>
            <label className="relative inline-flex items-center cursor-pointer shrink-0">
              <input
                type="checkbox"
                checked={perms.settlementEnabled}
                onChange={() => handleToggle('settlementEnabled')}
                className="sr-only peer"
              />
              <div className="w-11 h-6 bg-muted peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-slate-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-primary border border-border"></div>
            </label>
          </div>

          {/* 2. 스마트 오토콜 발신 권한 */}
          <div className="p-4 rounded-xl bg-muted/30 border border-border flex items-center justify-between gap-4 hover:border-border/80 transition-colors">
            <div className="flex items-start gap-3 min-w-0">
              <div className={`p-2 rounded-xl mt-0.5 shrink-0 ${perms.autoDialEnabled ? 'bg-primary/15 text-primary border border-primary/30' : 'bg-muted text-muted-foreground border border-border'}`}>
                <PhoneCall size={18} />
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-sm font-bold text-foreground">스마트 오토콜 (Auto Dial)</span>
                  <span className={`text-2xs px-2 py-0.5 rounded-md font-mono font-bold ${perms.autoDialEnabled ? 'bg-primary/15 text-primary border border-primary/30' : 'bg-muted text-muted-foreground border border-border'}`}>
                    {perms.autoDialEnabled ? '사용 허용' : '차단 (비활성)'}
                  </span>
                </div>
                <p className="text-xs text-muted-foreground mt-1 leading-relaxed">
                  스마트폰 연동 1초 1콜 자동 순차 발신 및 무사고 HUD 화면 기능
                </p>
              </div>
            </div>
            <label className="relative inline-flex items-center cursor-pointer shrink-0">
              <input
                type="checkbox"
                checked={perms.autoDialEnabled}
                onChange={() => handleToggle('autoDialEnabled')}
                className="sr-only peer"
              />
              <div className="w-11 h-6 bg-muted peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-slate-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-primary border border-border"></div>
            </label>
          </div>

          {/* 3. AI 가상 고객 훈련 권한 */}
          <div className="p-4 rounded-xl bg-muted/30 border border-border flex items-center justify-between gap-4 hover:border-border/80 transition-colors">
            <div className="flex items-start gap-3 min-w-0">
              <div className={`p-2 rounded-xl mt-0.5 shrink-0 ${perms.aiTrainingEnabled ? 'bg-emerald-500/15 text-emerald-500 border border-emerald-500/30' : 'bg-muted text-muted-foreground border border-border'}`}>
                <GraduationCap size={18} />
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-sm font-bold text-foreground">AI 가상 고객 트레이닝</span>
                  <span className={`text-2xs px-2 py-0.5 rounded-md font-mono font-bold ${perms.aiTrainingEnabled ? 'bg-primary/15 text-primary border border-primary/30' : 'bg-muted text-muted-foreground border border-border'}`}>
                    {perms.aiTrainingEnabled ? '사용 허용' : '차단'}
                  </span>
                </div>
                <p className="text-xs text-muted-foreground mt-1 leading-relaxed">
                  1만 2천 명 가상 AI 고객과 실제 음성 통화 훈련 및 AI 상담 점수 실시간 채점
                </p>
              </div>
            </div>
            <label className="relative inline-flex items-center cursor-pointer shrink-0">
              <input
                type="checkbox"
                checked={perms.aiTrainingEnabled}
                onChange={() => handleToggle('aiTrainingEnabled')}
                className="sr-only peer"
              />
              <div className="w-11 h-6 bg-muted peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-slate-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-primary border border-border"></div>
            </label>
          </div>

          {/* 4. 사내 텔레그램 리드 전송 허브 권한 */}
          <div className="p-4 rounded-xl bg-muted/30 border border-border flex items-center justify-between gap-4 hover:border-border/80 transition-colors">
            <div className="flex items-start gap-3 min-w-0">
              <div className={`p-2 rounded-xl mt-0.5 shrink-0 ${perms.telegramHubEnabled ? 'bg-indigo-500/15 text-indigo-400 border border-indigo-500/30' : 'bg-muted text-muted-foreground border border-border'}`}>
                <Smartphone size={18} />
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-sm font-bold text-foreground">텔레그램 리드 전송 봇</span>
                  <span className={`text-2xs px-2 py-0.5 rounded-md font-mono font-bold ${perms.telegramHubEnabled ? 'bg-primary/15 text-primary border border-primary/30' : 'bg-muted text-muted-foreground border border-border'}`}>
                    {perms.telegramHubEnabled ? '사용 허용' : '차단'}
                  </span>
                </div>
                <p className="text-xs text-muted-foreground mt-1 leading-relaxed">
                  통화 완료 후 AI가 작성한 보고서를 사내 텔레그램 단톡방으로 1초 전송 연동
                </p>
              </div>
            </div>
            <label className="relative inline-flex items-center cursor-pointer shrink-0">
              <input
                type="checkbox"
                checked={perms.telegramHubEnabled}
                onChange={() => handleToggle('telegramHubEnabled')}
                className="sr-only peer"
              />
              <div className="w-11 h-6 bg-muted peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-slate-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-primary border border-border"></div>
            </label>
          </div>

          {/* 5. 보안 프로필 강제 모드 */}
          <div className="p-4 rounded-xl bg-muted/30 border border-border flex items-center justify-between gap-4 hover:border-border/80 transition-colors">
            <div className="flex items-start gap-3 min-w-0">
              <div className={`p-2 rounded-xl mt-0.5 shrink-0 ${perms.enforceSecurity ? 'bg-rose-500/15 text-rose-500 border border-rose-500/30' : 'bg-muted text-muted-foreground border border-border'}`}>
                <Lock size={18} />
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-sm font-bold text-foreground">보안 프로필 강제 모드</span>
                  <span className={`text-2xs px-2 py-0.5 rounded-md font-mono font-bold ${perms.enforceSecurity ? 'bg-rose-500/20 text-rose-400 border border-rose-500/30' : 'bg-muted text-muted-foreground border border-border'}`}>
                    {perms.enforceSecurity ? '강제 적용중' : '회사 자율'}
                  </span>
                </div>
                <p className="text-xs text-muted-foreground mt-1 leading-relaxed">
                  안드로이드 앱 화면 캡처 원천 차단(FLAG_SECURE) 및 전화번호 마스킹 전 상담원 강제화
                </p>
              </div>
            </div>
            <label className="relative inline-flex items-center cursor-pointer shrink-0">
              <input
                type="checkbox"
                checked={perms.enforceSecurity}
                onChange={() => handleToggle('enforceSecurity')}
                className="sr-only peer"
              />
              <div className="w-11 h-6 bg-muted peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-slate-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-rose-600 border border-border"></div>
            </label>
          </div>
        </div>

        {/* 2026-12-07 [KIRO]: 야간 오토콜 차단 — 위 스위치들과 달리 서버(DB 061)가 실제로 막는다 */}
        <div className="pt-2 border-t border-border space-y-3">
          <h4 className="text-xs font-bold text-muted-foreground uppercase tracking-wider font-mono flex items-center gap-1.5">
            <Shield size={13} className="text-primary" />
            <span>법규 보호 (실제 적용)</span>
          </h4>
          <div className="p-4 rounded-xl bg-muted/30 border border-border flex items-center justify-between gap-4">
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-sm font-bold text-foreground">야간(오후 9시~오전 8시) 오토콜 차단</span>
                <span className={`text-2xs px-2 py-0.5 rounded-md font-mono font-bold ${perms.nightAutodialBlock !== false ? 'bg-primary/15 text-primary border border-primary/30' : 'bg-amber-500/15 text-amber-500 border border-amber-500/30'}`}>
                  {perms.nightAutodialBlock !== false ? '차단 중 (기본)' : '해제됨'}
                </span>
              </div>
              <p className="text-xs text-muted-foreground mt-1 leading-relaxed">
                정보통신망법 제50조 대응. 켜져 있으면 이 시간에 오토콜이 시작되지 않고, 돌던 오토콜도 다음 번호부터 멈춥니다(한국 시간·서버 시계 기준).
                상담원이 직접 거는 전화는 막지 않고 경고만 띄웁니다. 회사 대표는 이 설정을 바꿀 수 없습니다.
              </p>
            </div>
            <label className="relative inline-flex items-center cursor-pointer shrink-0">
              <input
                type="checkbox"
                checked={perms.nightAutodialBlock !== false}
                onChange={() => setPerms(prev => ({ ...prev, nightAutodialBlock: prev.nightAutodialBlock === false }))}
                className="sr-only peer"
              />
              <div className="w-11 h-6 bg-muted peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-slate-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-primary border border-border"></div>
            </label>
          </div>
        </div>

        {/* 라이선스 좌석 & 무료 체험 기간 조정 */}
        <div className="pt-2 border-t border-border space-y-3">
          <h4 className="text-xs font-bold text-muted-foreground uppercase tracking-wider font-mono flex items-center gap-1.5">
            <Users size={13} className="text-primary" />
            <span>라이선스 좌석 및 체험 기간 설정</span>
          </h4>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {/* 좌석 수 한도 */}
            <div className="p-3.5 bg-muted/30 rounded-xl border border-border space-y-2">
              <label className="text-xs font-semibold text-foreground">최대 상담원 좌석 수</label>
              <div className="flex gap-1.5 flex-wrap">
                {[5, 10, 20, 50, 0].map(cnt => (
                  <button
                    key={cnt}
                    type="button"
                    onClick={() => handleSeatsChange(cnt)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors cursor-pointer font-mono ${
                      perms.maxSeats === cnt
                        ? 'bg-primary text-primary-foreground shadow-2xs'
                        : 'bg-card text-muted-foreground border border-border hover:text-foreground hover:bg-muted'
                    }`}
                  >
                    {cnt === 0 ? '무제한' : `${cnt}석`}
                  </button>
                ))}
              </div>
            </div>

            {/* 무료 체험 기간 (14일 기준, 만료 시 자동 사용 중지) */}
            <div className="p-3.5 bg-muted/30 rounded-xl border border-border space-y-2.5">
              <div className="flex items-start justify-between gap-2">
                <label className="text-xs font-semibold text-foreground leading-snug">
                  무료 체험 잔여 기간
                  <span className="block text-[11px] font-normal text-muted-foreground mt-0.5">
                    ({TRIAL_DAYS}일 기준 · 만료 시 자동 사용 중지)
                  </span>
                </label>
                {trialDaysLeft !== null ? (
                  <span className="text-xs font-bold text-amber-500 font-mono whitespace-nowrap shrink-0 px-2 py-0.5 rounded-full bg-amber-500/10 border border-amber-500/20">
                    {trialDaysLeft > 0 ? `${trialDaysLeft}일 남음` : '만료됨'}
                  </span>
                ) : (
                  <span className="text-xs font-bold text-primary font-mono whitespace-nowrap shrink-0 px-2 py-0.5 rounded-full bg-primary/10 border border-primary/20">
                    정기 구독
                  </span>
                )}
              </div>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={handleExtendTrial}
                  disabled={busy}
                  className="flex-1 py-1.5 px-2.5 rounded-lg bg-card border border-border hover:bg-muted text-foreground text-xs font-semibold cursor-pointer transition-colors disabled:opacity-50 whitespace-nowrap"
                  title="바로 저장됩니다. 만료된 체험은 지금부터 7일, 체험 만료로 중지된 회사는 즉시 다시 사용 가능"
                >
                  +1주 연장 (바로 저장)
                </button>
                <button
                  type="button"
                  onClick={() => setPerms(prev => ({ ...prev, trialExpiresAt: undefined }))}
                  className="flex-1 py-1.5 px-2.5 rounded-lg bg-primary/10 border border-primary/25 text-primary hover:bg-primary/20 text-xs font-semibold cursor-pointer transition-colors whitespace-nowrap"
                >
                  정기 구독 전환
                </button>
              </div>
              {extendMsg && <p className="text-2xs text-muted-foreground">{extendMsg}</p>}
              <p className="text-2xs text-muted-foreground leading-relaxed">
                "정기 구독 전환"은 아래 [저장]을 눌러야 반영되며, 체험 만료로 중지된 회사는 저장 즉시 다시 사용 가능합니다.
              </p>
            </div>
          </div>
        </div>

        {/* 💰 3. 고객사별 요금제 모델 및 단가 조정 */}
        <div className="pt-2 border-t border-border space-y-3">
          <div className="flex items-center justify-between flex-wrap gap-2">
            <h4 className="text-xs font-bold text-muted-foreground uppercase tracking-wider font-mono flex items-center gap-1.5">
              <DollarSign size={13} className="text-primary" />
              <span>요금제 모델 및 맞춤 단가 설정</span>
            </h4>
            <span className="text-xs font-mono text-primary font-bold">
              현재: ₩ {calculateOrgMonthlyBill(Math.max(1, org.activeMembers), perms).unitPrice.toLocaleString()}원/석 
              (월 ₩ {calculateOrgMonthlyBill(Math.max(1, org.activeMembers), perms).totalPrice.toLocaleString()}원)
            </span>
          </div>

          <div className="space-y-2.5">
            {/* 요금제 모델 라디오 */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <label 
                onClick={() => setPerms(prev => ({ ...prev, pricingModel: 'volume_tier' }))}
                className={`p-3 rounded-xl border text-xs cursor-pointer flex flex-col justify-between transition-all ${
                  (perms.pricingModel || 'volume_tier') === 'volume_tier'
                    ? 'bg-primary/15 border-primary text-primary font-bold shadow-2xs'
                    : 'bg-muted/30 border-border text-muted-foreground hover:bg-muted/60'
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="text-foreground">볼륨 자동 티어</span>
                  <input
                    type="radio"
                    name="pricingModel"
                    checked={(perms.pricingModel || 'volume_tier') === 'volume_tier'}
                    onChange={() => {}}
                    className="sr-only"
                  />
                </div>
                <p className="text-xs font-normal text-muted-foreground mt-1.5 font-mono break-keep leading-relaxed">
                  1~5인 ₩ 58,000 ~ 101인+ ₩ 38,000 자동 할인
                </p>
              </label>

              <label 
                onClick={() => setPerms(prev => ({ ...prev, pricingModel: 'custom_seat' }))}
                className={`p-3 rounded-xl border text-xs cursor-pointer flex flex-col justify-between transition-all ${
                  perms.pricingModel === 'custom_seat'
                    ? 'bg-primary/15 border-primary text-primary font-bold shadow-2xs'
                    : 'bg-muted/30 border-border text-muted-foreground hover:bg-muted/60'
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="text-foreground">맞춤 단가 직접 입력</span>
                  <input
                    type="radio"
                    name="pricingModel"
                    checked={perms.pricingModel === 'custom_seat'}
                    onChange={() => {}}
                    className="sr-only"
                  />
                </div>
                <p className="text-xs font-normal text-muted-foreground mt-1.5">
                  좌석당 협의된 금액을 원 단위로 지정
                </p>
              </label>

              <label 
                onClick={() => setPerms(prev => ({ ...prev, pricingModel: 'flat_fee' }))}
                className={`p-3 rounded-xl border text-xs cursor-pointer flex flex-col justify-between transition-all ${
                  perms.pricingModel === 'flat_fee'
                    ? 'bg-primary/15 border-primary text-primary font-bold shadow-2xs'
                    : 'bg-muted/30 border-border text-muted-foreground hover:bg-muted/60'
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="text-foreground">월 고정 정액제 (Flat)</span>
                  <input
                    type="radio"
                    name="pricingModel"
                    checked={perms.pricingModel === 'flat_fee'}
                    onChange={() => {}}
                    className="sr-only"
                  />
                </div>
                <p className="text-xs font-normal text-muted-foreground mt-1.5">
                  인원 무관 월 고정 금액 청구 (대형 센터)
                </p>
              </label>
            </div>

            {/* 맞춤 단가 입력란 */}
            {perms.pricingModel === 'custom_seat' && (
              <div className="p-3.5 bg-muted/30 rounded-xl border border-border flex items-center justify-between gap-3 animate-in fade-in">
                <span className="text-xs text-foreground font-semibold">좌석당 월 단가(원):</span>
                <div className="flex items-center gap-1.5">
                  <input
                    type="number"
                    step="1000"
                    value={perms.customUnitPrice || 45000}
                    onChange={e => setPerms(prev => ({ ...prev, customUnitPrice: Number(e.target.value) }))}
                    className="w-32 px-3 py-1.5 rounded-lg bg-background border border-input text-foreground font-mono text-xs text-right outline-none focus:ring-1 focus:ring-primary shadow-2xs"
                  />
                  <span className="text-xs text-muted-foreground font-mono">원 / 석</span>
                </div>
              </div>
            )}

            {/* 월 정액제 입력란 */}
            {perms.pricingModel === 'flat_fee' && (
              <div className="p-3.5 bg-muted/30 rounded-xl border border-border flex items-center justify-between gap-3 animate-in fade-in">
                <span className="text-xs text-foreground font-semibold">월 고정 청구액(원):</span>
                <div className="flex items-center gap-1.5">
                  <input
                    type="number"
                    step="100000"
                    value={perms.flatMonthlyFee || 3000000}
                    onChange={e => setPerms(prev => ({ ...prev, flatMonthlyFee: Number(e.target.value) }))}
                    className="w-36 px-3 py-1.5 rounded-lg bg-background border border-input text-foreground font-mono text-xs text-right outline-none focus:ring-1 focus:ring-primary shadow-2xs"
                  />
                  <span className="text-xs text-muted-foreground font-mono">원 / 월</span>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* 하단 버튼 */}
        <div className="pt-3 border-t border-border flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-xl bg-card border border-border hover:bg-muted text-muted-foreground hover:text-foreground text-xs font-semibold transition-colors cursor-pointer"
          >
            취소
          </button>
          <button
            type="button"
            onClick={handleSave}
            disabled={busy}
            className="px-5 py-2 rounded-xl bg-primary hover:bg-primary/90 text-primary-foreground text-xs font-bold transition-colors shadow-2xs flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <Save size={14} />
            <span>설정 저장하기</span>
          </button>
        </div>

      </div>
    </div>
  );
};
