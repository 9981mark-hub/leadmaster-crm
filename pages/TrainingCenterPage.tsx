import React, { useState, useEffect, useRef } from 'react';
import {
  TRAINING_PERSONAS,
  TrainingPersona,
  TrainingMessage,
  TrainingReport,
  TrainingSessionRecord,
  loadTrainingHistory,
  loadTrainingHistoryFromServer,
  saveTrainingSession,
  clearMyTrainingHistory,
  loadCompanyTrainingConfig,
  generateAiCustomerReply,
  getPersonaOpeningReply,
  evaluateTrainingCall,
  generateRandomCustomerPersona,
  generateCustomPersonaByCategory,
  WEAKNESS_CATEGORIES,
  WeaknessCategoryId,
  TrainingMode,
  InboundCategoryId,
  INBOUND_CATEGORIES,
  InboundAdLeadContext,
  generateInboundLeadPersona,
  INBOUND_PARALEGAL_QUESTIONS,
  InboundParalegalChecklist,
  getCompanyTrainingConfig,
  saveCompanyTrainingConfig,
  interpolateOpeningScript,
  CompanyTrainingConfig,
  INFINITE_THEMES,
} from '../services/trainingService';
import { speechService } from '../services/speechService';
import { CHARACTER_VOICE_60, CharacterVoiceProfile, getCharacterVoice60ById } from '../services/characterVoice60';
import { TrainingReportModal } from '../components/training/TrainingReportModal';
import { TrainingConfigModal } from '../components/training/TrainingConfigModal';
import EducationHubTab from '../components/training/EducationHubTab';
import {
  TrainingAdminPermissions,
  DEFAULT_TIER1_PERMISSIONS,
  OWNER_FULL_PERMISSIONS,
} from '../services/org';
import { DEFAULT_ORG_TEAMS, fetchOrgTeams } from '../services/team';
import {
  GraduationCap,
  BookOpen,
  PhoneCall,
  PhoneOff,
  PhoneForwarded,
  Mic,
  MicOff,
  Volume2,
  VolumeX,
  Send,
  Sparkles,
  Award,
  RotateCcw,
  Clock,
  User,
  Building2,
  CreditCard,
  Home,
  CheckCircle,
  HelpCircle,
  ChevronRight,
  Flame,
  Check,
  AlertCircle,
  Save,
  Calendar,
  Zap,
  Dice5,
  Target,
  Layers,
  ShieldAlert,
  UserCheck,
  ShieldCheck,
  AlertTriangle,
  Briefcase,
  DollarSign,
  Users,
  History,
  CheckSquare,
  Square,
  FileText,
  Settings,
  Lock,
  Eye,
  EyeOff,
  RefreshCw,
  X,
  Lightbulb,
  Server,
  Radio,
  Search,
  SlidersHorizontal,
} from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { useToast } from '../contexts/ToastContext';
import { useConfirmDialog } from '../contexts/ConfirmDialogContext';
import { OnboardingPipelineTab } from '../components/training/OnboardingPipelineTab';
import { completeOnboardingStep } from '../services/trainingOnboardingService';
import { LeadSelect } from '../components/common/LeadSelect';
import { ExamResultsAdminPanel } from '../components/training/ExamResultsAdminPanel';

// 운영자 전용 시험 화면은 열 때만 받는다
const RealtimeVoiceLab = React.lazy(() => import('../components/training/RealtimeVoiceLab'));

type TabMode = 'onboarding' | 'random' | 'clinic' | 'standard' | 'education' | 'admin';

export default function TrainingCenterPage() {
  const { isAdmin, isPlatformAdmin, org, user } = useAuth();
  const { showToast } = useToast();
  const { confirm } = useConfirmDialog();

  // 4대 직급 및 권한 판별
  const isOwner = org?.role === 'owner' || user?.email === (org as any)?.ownerEmail;
  const trainingPerms: TrainingAdminPermissions =
    org?.adminPermissions?.training || (isOwner ? OWNER_FULL_PERMISSIONS.training : DEFAULT_TIER1_PERMISSIONS.training);
  const canViewAll = isOwner || isPlatformAdmin || trainingPerms.viewScope === 'all';
  const isTeamScope = !canViewAll && isAdmin;
  const isAgent = !isAdmin && !isOwner && !isPlatformAdmin;
  const myTeam = org?.teamName || '1팀';

  // 코칭 허브 필터 상태
  const [orgTeams, setOrgTeams] = useState<string[]>(DEFAULT_ORG_TEAMS);
  const [selectedTeamFilter, setSelectedTeamFilter] = useState<string>('all');
  useEffect(() => {
    fetchOrgTeams().then(setOrgTeams).catch(() => {});
  }, [org?.orgId]);
  const [searchAgentName, setSearchAgentName] = useState<string>('');
  const [onlyPendingFeedback, setOnlyPendingFeedback] = useState<boolean>(false);

  // Mode Selection: 'onboarding' | 'random' | 'clinic' | 'standard' | 'education' | 'admin'
  const [activeTab, setActiveTab] = useState<TabMode>('onboarding');
  const [educationSubView, setEducationSubView] = useState<'script' | 'recordings' | 'videos' | 'faq' | 'exam' | undefined>(undefined);

  // 온보딩 퀘스트 바로가기 네비게이션 핸들러
  const handleOnboardingNavigate = (
    targetTab: 'clinic' | 'random' | 'regular' | 'materials' | 'coaching',
    subView?: string
  ) => {
    if (targetTab === 'clinic') {
      setActiveTab('clinic');
    } else if (targetTab === 'random') {
      setActiveTab('random');
      handleGenerateRandom();
    } else if (targetTab === 'regular') {
      setActiveTab('standard');
    } else if (targetTab === 'materials') {
      if (subView) {
        setEducationSubView(subView as any);
      }
      setActiveTab('education');
    } else if (targetTab === 'coaching') {
      setActiveTab('admin');
    }
  };

  // 영업 모드: 일반 콜드콜(아웃바운드) vs 광고신청 인바운드 리드 (로컬스토리지 기본값 연동)
  const [trainingMode, setTrainingMode] = useState<TrainingMode>(() => {
    return (localStorage.getItem('lm_training_mode') as TrainingMode) || 'cold_call';
  });

  // 인바운드 선택 카테고리
  const [selectedInboundCategory, setSelectedInboundCategory] = useState<InboundCategoryId>('inbound_cat_ad_doubt');

  // Selected persona & history
  const [selectedPersona, setSelectedPersona] = useState<TrainingPersona>(() => {
    const savedMode = (localStorage.getItem('lm_training_mode') as TrainingMode) || 'cold_call';
    if (savedMode === 'inbound_lead') {
      return generateInboundLeadPersona('inbound_cat_ad_doubt');
    }
    return generateCustomPersonaByCategory('cat_phishing');
  });
  const [trainingConfig, setTrainingConfig] = useState<CompanyTrainingConfig>(() => getCompanyTrainingConfig());
  const [showConfigModal, setShowConfigModal] = useState(false);
  const [showVoiceLab, setShowVoiceLab] = useState(false);
  const [history, setHistory] = useState<TrainingSessionRecord[]>([]);

  // 일반 상담원 전용: 내 훈련 기록 필터링
  const mySessions = history.filter(
    r => (r.userId && r.userId === user?.id) ||
         (user?.name && r.agentName === user.name) ||
         (user?.email && r.agentName === user.email.split('@')[0])
  );

  // 관리자 전용: 권한 스코프 및 검색어 필터링
  const adminSessions = history.filter(r => {
    // 1. 소속 팀 스코프 가드 (총괄 권한이 없으면 담당 팀만)
    if (!canViewAll) {
      if ((r.teamName || '1팀') !== myTeam) return false;
    } else {
      if (selectedTeamFilter !== 'all' && (r.teamName || '1팀') !== selectedTeamFilter) {
        return false;
      }
    }
    // 2. 상담원 이름 또는 고객명 검색
    if (searchAgentName.trim()) {
      const q = searchAgentName.trim().toLowerCase();
      const matchAgent = (r.agentName || '').toLowerCase().includes(q);
      const matchPersona = (r.personaName || '').toLowerCase().includes(q);
      if (!matchAgent && !matchPersona) return false;
    }
    // 3. 피드백 대기(미평가) 필터
    if (onlyPendingFeedback && r.adminFeedback) {
      return false;
    }
    return true;
  });

  const [selectedThemeId, setSelectedThemeId] = useState<string>('all');
  const [showGroundTruth, setShowGroundTruth] = useState<boolean>(false);
  const [isBlindMode, setIsBlindMode] = useState<boolean>(true); // 기본값: 실전 블라인드 모드 ON (정답 가림)
  const [showCheatSheet, setShowCheatSheet] = useState<boolean>(false); // 신입용 비상 정답 엿보기 토글

  // Call state: 'idle' | 'calling' | 'connected' | 'evaluating' | 'ended'
  const [callState, setCallState] = useState<'idle' | 'calling' | 'connected' | 'evaluating' | 'ended'>('idle');
  const [callDuration, setCallDuration] = useState<number>(0);
  const timerRef = useRef<any>(null);

  // Chat & Speech state
  const [messages, setMessages] = useState<TrainingMessage[]>([]);
  const [inputText, setInputText] = useState('');
  const [interimText, setInterimText] = useState('');
  const [isMicActive, setIsMicActive] = useState(false);
  const [isMicTesting, setIsMicTesting] = useState(false);
  const [micTestResult, setMicTestResult] = useState('');
  const [showMicPermissionModal, setShowMicPermissionModal] = useState(false);
  const [isTtsEnabled, setIsTtsEnabled] = useState(true);
  const [isPhoneFilterEnabled, setIsPhoneFilterEnabled] = useState(() => {
    return getCompanyTrainingConfig().usePhoneFilter !== false;
  });
  const [ageTone, setAgeTone] = useState<'young' | 'middle' | 'senior' | 'elder'>('middle');
  const [isAiReplying, setIsAiReplying] = useState(false);
  const [isCustomerSpeaking, setIsCustomerSpeaking] = useState(false);

  // CosyVoice Colab 서버 연동 상태
  const [colabUrl, setColabUrl] = useState<string>(speechService.getColabServerUrl());
  const [showCosyVoiceModal, setShowCosyVoiceModal] = useState(false);
  const [colabInputUrl, setColabInputUrl] = useState(colabUrl);
  const [colabTestStatus, setColabTestStatus] = useState<'idle' | 'testing' | 'success' | 'error'>('idle');
  const [colabTestMsg, setColabTestMsg] = useState('');

  const testAndSaveColab = async (urlToTest: string) => {
    const clean = urlToTest.trim().replace(/\/+$/, '');
    if (!clean) {
      speechService.setColabServerUrl('');
      setColabUrl('');
      setColabTestStatus('idle');
      setColabTestMsg('Colab 서버 연동이 해제되었습니다. 기본 고음질 뉴럴 엔진을 사용합니다.');
      return;
    }
    setColabTestStatus('testing');
    setColabTestMsg('서버 응답 확인 중...');
    try {
      const res = await fetch(`${clean}/health`, { signal: AbortSignal.timeout(6000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      speechService.setColabServerUrl(clean);
      setColabUrl(clean);
      setColabTestStatus('success');
      setColabTestMsg(`연결 성공! GPU: ${data.gpu || 'OK'} (${data.available_voices?.length || 10}명 보이스 준비됨)`);
    } catch (err: any) {
      setColabTestStatus('error');
      setColabTestMsg(`연결 실패: ${err.message || '서버 응답 없음'}. Colab에서 터널이 실행 중인지 확인하세요.`);
    }
  };

  // 1안 MS Edge-TTS 60인 실전 자연 음성 풀 (분신술) 모달 및 필터 상태
  const [showVoice60Modal, setShowVoice60Modal] = useState(false);
  const [voice60Filter, setVoice60Filter] = useState<'all' | '60s_70s' | '50s' | '40s' | '20s_30s' | 'female'>('all');
  const [previewingVoiceId, setPreviewingVoiceId] = useState<string | null>(null);

  const handlePreviewVoice60 = async (char: CharacterVoiceProfile) => {
    if (previewingVoiceId === char.id) {
      speechService.stopSpeaking();
      setPreviewingVoiceId(null);
      return;
    }
    setPreviewingVoiceId(char.id);
    try {
      const result = await speechService.speak(char.sampleIntro, {
        neuralVoice: char.baseVoice,
        neuralPitch: char.pitch,
        neuralRate: char.rate,
        rate: char.rateMultiplier,
        gender: char.gender,
        characterVoiceId: char.id,
        characterVoiceName: char.name,
      });
      if (result.engine === 'neural') {
        showToast(`✨ [${result.voiceName}] ${char.name} (${char.age}세) 1초 미리듣기 완료!`, 'success');
      } else {
        showToast(`⚠️ [${result.voiceName} (브라우저 임시 백업)] 발화 완료`, 'warning');
      }
    } catch (err: any) {
      showToast(`음성 재생 실패: ${err.message || '네트워크 오류'}`, 'error');
    } finally {
      setPreviewingVoiceId(null);
    }
  };

  const handleSelectVoice60 = (char: CharacterVoiceProfile) => {
    setSelectedPersona(prev => {
      let newInitial = prev.initialMessage;
      // 자연스러운 첫마디 호흡 반영
      if (char.disfluencyPrefix && !newInitial.startsWith(char.disfluencyPrefix)) {
        newInitial = `${char.disfluencyPrefix}${newInitial.replace(/^(어\.\.\.|하아\.\.\.|흠!\s*|네,\s*여보세요|여보세요\?|여보세요\.\.\.)\s*/, '')}`;
      }
      return {
        ...prev,
        customerName: char.name,
        age: char.age,
        gender: char.gender,
        speechOptions: {
          ...prev.speechOptions,
          gender: char.gender,
          neuralVoice: char.baseVoice,
          neuralPitch: char.pitch,
          neuralRate: char.rate,
          rate: char.rateMultiplier,
          pitch: char.gender === 'female' ? 1.0 : char.age >= 60 ? 0.75 : 0.85,
          characterVoiceId: char.id,
          characterVoiceName: char.name,
        },
        initialMessage: newInitial || char.sampleIntro,
      };
    });
    setShowVoice60Modal(false);
    showToast(`🎭 [${char.id} ${char.name} (${char.age}세, ${char.job})] 목소리가 가상 고객에게 적용되었습니다!`, 'success');
  };

  // Live Paralegal Checklist state during call (아웃바운드 7대 문진)
  const [liveChecklist, setLiveChecklist] = useState({
    job: false,
    salary: false,
    dependents: false,
    housing: false,
    debt: false,
    overdue: false,
    history: false,
  });

  // 광고신청 인바운드 리드 전용 7대 문진 체크리스트
  const [inboundLiveChecklist, setInboundLiveChecklist] = useState<InboundParalegalChecklist>({
    leadConfirmation: false,
    expectationAnchoring: false,
    debtAndOverdue: false,
    incomeAndJob: false,
    assetsAndDeposit: false,
    privacyAssurance: false,
    paralegalClosing: false,
  });

  // 캐릭터 기본 피치에 연령대 프리셋을 합성하는 헬퍼
  const getCalculatedPitch = (basePitch = 0.80): number => {
    let modifier = 0;
    if (ageTone === 'young') modifier = +0.15;
    else if (ageTone === 'middle') modifier = 0;
    else if (ageTone === 'senior') modifier = -0.10;
    else if (ageTone === 'elder') modifier = -0.20;
    return Math.max(0.50, Math.min(1.25, basePitch + modifier));
  };

  // Smart Silence & Turn Coordination Refs
  const silenceTimerRef = useRef<any>(null);
  const interimTextRef = useRef<string>('');
  const isAiReplyingRef = useRef<boolean>(false);
  const callStateRef = useRef<'idle' | 'calling' | 'connected' | 'evaluating' | 'ended'>('idle');
  const turnIdRef = useRef<number>(0);
  const isGeneratingReplyRef = useRef<boolean>(false);
  const lastSentTextRef = useRef<string>('');
  const lastSentTimeRef = useRef<number>(0);
  const messagesRef = useRef<TrainingMessage[]>([]);
  const customerSpeakingStartTimeRef = useRef<number>(0);
  const isCustomerSpeakingRef = useRef<boolean>(false);
  const lastCustomerSpeakingTextRef = useRef<string>(''); // 스피커 소리 마이크 유입(에코) 방어용 직전 고객 대사
  const customerEchoGuardUntilRef = useRef<number>(0); // 고객 발화 종료 후 스피커 잔향 방어 가드 타임

  useEffect(() => {
    callStateRef.current = callState;
  }, [callState]);

  useEffect(() => {
    isAiReplyingRef.current = isAiReplying;
  }, [isAiReplying]);

  useEffect(() => {
    messagesRef.current = messages;
  }, [messages]);

  // Sandbox Memo & Outcome state
  const [consultationResult, setConsultationResult] = useState<string>('재통화예정');
  const [agentMemo, setAgentMemo] = useState<string>('');
  const [reminderDate, setReminderDate] = useState<string>('');
  const [isMemoSaved, setIsMemoSaved] = useState<boolean>(false);

  // Evaluation & Modal state
  const [currentReport, setCurrentReport] = useState<TrainingReport | null>(null);
  const [currentSessionRecord, setCurrentSessionRecord] = useState<TrainingSessionRecord | null>(null);
  const [showModal, setShowModal] = useState<boolean>(false);

  // Admin Hub Selected Session Modal
  const [selectedAdminSession, setSelectedAdminSession] = useState<TrainingSessionRecord | null>(null);

  const messagesEndRef = useRef<HTMLDivElement>(null);

  // Load training history on mount (브라우저 사본 먼저, 서버 확인 후 교체)
  useEffect(() => {
    let alive = true;
    setHistory(loadTrainingHistory());
    loadTrainingHistoryFromServer().then(list => { if (alive) setHistory(list); }).catch(() => undefined);
    loadCompanyTrainingConfig().then(cfg => {
      if (alive) {
        setTrainingConfig(cfg);
        const filterOn = cfg.usePhoneFilter !== false;
        setIsPhoneFilterEnabled(filterOn);
        speechService.setUsePhoneFilter(filterOn);
      }
    }).catch(() => undefined);
    return () => { alive = false; };
  }, []);

  // Scroll to bottom on new message
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, interimText, isAiReplying]);

  // Call timer effect
  useEffect(() => {
    if (callState === 'connected') {
      timerRef.current = setInterval(() => {
        setCallDuration(prev => prev + 1);
      }, 1000);
    } else {
      if (timerRef.current) clearInterval(timerRef.current);
    }
    return () => {
      if (timerRef.current) clearInterval(timerRef.current);
    };
  }, [callState]);

  // Clean up speech and timers on unmount
  useEffect(() => {
    return () => {
      if (silenceTimerRef.current) clearTimeout(silenceTimerRef.current);
      speechService.stopListening();
      speechService.stopSpeaking();
    };
  }, []);

  // Spacebar 단축키: 통화 중 스페이스바를 누르면 발화 중간 텍스트 즉시 대답 요청 (0초 반응)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      const isInputFocused = target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA');

      if (e.code === 'Space' && !isInputFocused && callState === 'connected' && !isAiReplyingRef.current) {
        const textToSend = (interimTextRef.current || inputText).trim();
        if (textToSend) {
          e.preventDefault();
          if (silenceTimerRef.current) {
            clearTimeout(silenceTimerRef.current);
            silenceTimerRef.current = null;
          }
          setInterimText('');
          interimTextRef.current = '';
          handleSendAgentMessage(textToSend);
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [callState, inputText]);

  // 마이크 사전 테스트 (통화 전 마이크 정상 작동 및 권한 사전 확인)
  const handleMicTest = async () => {
    if (isMicTesting) {
      speechService.stopListening();
      setIsMicTesting(false);
      setIsMicActive(false);
      showToast('마이크 테스트를 종료했습니다.', 'info');
      return;
    }

    // 마이크 권한 요청
    const perm = await speechService.requestMicrophonePermission();
    if (!perm.granted) {
      if (perm.error === 'NotAllowedError' || perm.error === 'PermissionDeniedError') {
        setShowMicPermissionModal(true);
      } else if (perm.error === 'NotFoundError' || perm.error === 'DevicesNotFoundError') {
        showToast('연결된 마이크 기기를 찾을 수 없습니다. 마이크 연결을 확인해주세요.', 'error');
      } else {
        showToast(`마이크 접근에 실패했습니다: ${perm.error}`, 'error');
      }
      return;
    }

    setIsMicTesting(true);
    setIsMicActive(true);
    setMicTestResult('');
    showToast('🎙️ 마이크 테스트 시작! "안녕하세요" 등 편하게 말씀해보세요. (6초간 진행)', 'info');

    let speechCaptured = false;
    const testStarted = speechService.startListening(
      (transcript) => {
        if (transcript) {
          speechCaptured = true;
          setMicTestResult(transcript);
          showToast(`🎙️ 마이크 정상 인식: "${transcript}"`, 'success');
        }
      },
      (err) => {
        console.warn('Mic test error:', err);
        setIsMicTesting(false);
        setIsMicActive(false);
        if (err === 'not-allowed') {
          setShowMicPermissionModal(true);
        }
      },
      () => {
        setIsMicTesting(false);
        setIsMicActive(false);
      }
    );

    if (!testStarted) {
      setIsMicTesting(false);
      setIsMicActive(false);
      showToast('음성 인식을 시작하지 못했습니다. 크롬/엣지 브라우저를 이용해주세요.', 'error');
      return;
    }

    setTimeout(() => {
      speechService.stopListening();
      setIsMicTesting(false);
      setIsMicActive(false);
      if (!speechCaptured) {
        showToast('마이크 입력이 감지되지 않았습니다. PC 마이크 볼륨을 확인해주세요.', 'info');
      }
    }, 6000);
  };

  // Start Call Simulation (아웃바운드 발신: 사전 마이크 권한 검증 -> 신호음 2회 -> 고객 수신)
  const handleStartCall = async () => {
    if (silenceTimerRef.current) {
      clearTimeout(silenceTimerRef.current);
      silenceTimerRef.current = null;
    }

    // 1단계: 사용자 클릭 제스처가 살아있는 첫 순간에 브라우저 마이크 권한 즉시 요청 & 검증
    if (speechService.isSpeechRecognitionSupported()) {
      try {
        const perm = await speechService.requestMicrophonePermission();
        if (!perm.granted) {
          if (perm.error === 'NotAllowedError' || perm.error === 'PermissionDeniedError') {
            setShowMicPermissionModal(true);
            return;
          } else if (perm.error === 'NotFoundError' || perm.error === 'DevicesNotFoundError') {
            showToast('연결된 마이크 기기를 찾을 수 없습니다. 마이크 연결을 확인해주세요.', 'error');
            return;
          } else {
            console.warn('Microphone permission check result:', perm.error);
          }
        }
      } catch (permErr) {
        console.warn('Microphone permission exception:', permErr);
      }
    } else {
      showToast('현재 브라우저는 음성 인식을 지원하지 않습니다. 키보드 타이핑 모드로 진행됩니다.', 'info');
    }

    // 테스트 모드였으면 종료
    if (isMicTesting) {
      speechService.stopListening();
      setIsMicTesting(false);
      setIsMicActive(false);
    }

    // 턴 및 중복 방지 상태 초기화
    turnIdRef.current = 0;
    isGeneratingReplyRef.current = false;
    lastSentTextRef.current = '';
    lastSentTimeRef.current = 0;
    messagesRef.current = [];

    setCallState('calling');
    setCallDuration(0);
    setMessages([]);
    setInputText('');
    setInterimText('');
    interimTextRef.current = '';
    setIsMemoSaved(false);
    setAgentMemo('');
    setLiveChecklist({
      job: false,
      salary: false,
      dependents: false,
      housing: false,
      debt: false,
      overdue: false,
      history: false,
    });
    setInboundLiveChecklist({
      leadConfirmation: false,
      expectationAnchoring: false,
      debtAndOverdue: false,
      incomeAndJob: false,
      assetsAndDeposit: false,
      privacyAssurance: false,
      paralegalClosing: false,
    });

    try {
      // 모바일 오디오 Autoplay 권한 사전 해제 (사용자 클릭 제스처 시점)
      speechService.unlockAudio();

      // 모바일 볼륨 최적화 브릿지 호출 (볼륨 덕킹 해제 및 스피커폰 모드)
      try {
        (window as any).AndroidBridge?.maximizeSpeakerVolume?.();
      } catch (_) {}

      // 한국 표준 전화 통화연결음 2회 울림 (뚜르르르~ ... 뚜르르르~ 약 3.2초)
      await speechService.playRingbackTone(2);

      // 모바일 볼륨 재점검 (신호음 후 고객 발화 전 스피커 음량 100% 보장)
      try {
        (window as any).AndroidBridge?.maximizeSpeakerVolume?.();
      } catch (_) {}

      // 고객이 전화를 받음 (아웃바운드 연결 완료)
      callStateRef.current = 'connected';
      setCallState('connected');
      const firstEmotion = speechService.detectEmotion(selectedPersona.initialMessage);
      const firstMsg: TrainingMessage = {
        id: 'msg-' + Date.now(),
        speaker: 'customer',
        text: selectedPersona.initialMessage,
        emotion: firstEmotion,
        timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
      };
      setMessages([firstMsg]);
      messagesRef.current = [firstMsg];

      // 고객의 첫 "여보세요?" 발화 (TTS)
      // 💡 모바일 오디오 덕킹(볼륨 꺼짐) 방지 핵심:
      // 고객이 말하는 도중에는 마이크를 켜지 않아 안드로이드가 스피커 볼륨을 줄이지 않고 100% 크게 들림!
      if (isTtsEnabled) {
        setIsCustomerSpeaking(true);
        isCustomerSpeakingRef.current = true;
        customerSpeakingStartTimeRef.current = Date.now();
        lastCustomerSpeakingTextRef.current = firstMsg.text;
        try {
          const res = await speechService.speak(firstMsg.text, {
            ...selectedPersona.speechOptions,
            rate: selectedPersona.speechOptions?.rate ?? 1.0,
            pitch: getCalculatedPitch(selectedPersona.speechOptions.pitch),
            emotion: firstEmotion,
          });
          console.log(`[AI 가상고객 첫마디 발화 완료] 엔진: ${res.engine}, 성우: ${res.voiceName}`);
        } finally {
          setIsCustomerSpeaking(false);
          isCustomerSpeakingRef.current = false;
          customerEchoGuardUntilRef.current = Date.now() + 800; // 스피커 잔향 마이크 유입 방어 가드
        }
      }

      // ⚡ 다음 턴(상담원 첫마디 후) 고객 대답 오디오 백그라운드 사전 캐싱 (체감 0초 티키타카)
      try {
        const nextOpening = getPersonaOpeningReply(selectedPersona);
        speechService.preloadEdgeTTS(nextOpening.text, {
          ...selectedPersona.speechOptions,
          rate: selectedPersona.speechOptions?.rate ?? 1.0,
          pitch: getCalculatedPitch(selectedPersona.speechOptions?.pitch ?? 0.8),
          emotion: nextOpening.emotion,
        });
      } catch (_) {}

      // 고객 발화가 끝난 후, 또는 TTS 비활성 시 마이크 청취 즉시 개시!
      if (callStateRef.current === 'connected') {
        startCallMicrophone();
      }
    } catch (e) {
      console.warn('Call start failed or cancelled:', e);
      setIsCustomerSpeaking(false);
      callStateRef.current = 'idle';
      setCallState('idle');
    }
  };

  // 발신 신호음 도중 취소
  const handleCancelCalling = () => {
    speechService.stopRingbackTone();
    speechService.stopSpeaking();
    setIsCustomerSpeaking(false);
    callStateRef.current = 'idle';
    setCallState('idle');
    showToast('전화 발신을 취소했습니다.', 'info');
  };

  // 고객 메시지 다시 듣기 (스피커 아이콘 클릭 시 안전 재생 & 마이크 복원)
  const handleReplayCustomerMessage = async (text: string, emotion?: 'angry' | 'annoyed' | 'anxious' | 'calm') => {
    if (isCustomerSpeaking) return;
    setIsCustomerSpeaking(true);
    isCustomerSpeakingRef.current = true;
    lastCustomerSpeakingTextRef.current = text;
    speechService.stopListening();
    try {
      await speechService.speak(text, {
        ...selectedPersona.speechOptions,
        rate: selectedPersona.speechOptions?.rate ?? 1.0,
        pitch: getCalculatedPitch(selectedPersona.speechOptions.pitch),
        emotion: emotion || speechService.detectEmotion(text),
      });
    } finally {
      setIsCustomerSpeaking(false);
      isCustomerSpeakingRef.current = false;
      customerEchoGuardUntilRef.current = Date.now() + 800;
      // 다시 듣기가 끝난 후 통화 연결 중이면 마이크 자동 복원!
      if (callStateRef.current === 'connected') {
        startCallMicrophone();
      }
    }
  };

  // 통화 중 마이크 상시 연결 및 수신 (자동 유지 & 스마트 침묵 턴테이킹)
  const startCallMicrophone = () => {
    if (silenceTimerRef.current) {
      clearTimeout(silenceTimerRef.current);
      silenceTimerRef.current = null;
    }

    setIsMicActive(true);

    const started = speechService.startListening(
      (transcript, isFinal) => {
        const clean = transcript.trim();
        if (!clean) return;

        // 🚨 0. 스피커 소리 마이크 유입(Acoustic Feedback / Echo) 원천 차단:
        // A) 인식된 텍스트가 방금 재생된 고객 대사의 일부분이거나 중복 키워드인 경우:
        //    (스피커에서 나온 소리가 마이크로 재유입되어 상담원이 말한 것으로 둔갑하는 에코 현상 100% 방지)
        const now = Date.now();
        const lastCustText = lastCustomerSpeakingTextRef.current;
        if (lastCustText) {
          const cleanRec = clean.replace(/[\s\.,\?!~]/g, '');
          const cleanCust = lastCustText.replace(/[\s\.,\?!~]/g, '');
          // 인식된 텍스트가 직전 고객 대사에 포함되어 있는 경우 (4글자 이상 부분 문자열)
          if (cleanRec.length >= 4 && cleanCust.includes(cleanRec)) {
            console.log('스피커 에코 유입 감지 및 차단 (고객 대사 일치):', clean);
            return;
          }
          // 2단어 이상 키워드 대조
          const recWords = clean.split(/\s+/).filter(w => w.length >= 2);
          if (recWords.length >= 2) {
            let matched = 0;
            for (const rw of recWords) {
              if (cleanCust.includes(rw)) matched++;
            }
            if (matched >= 2 && (matched / recWords.length) >= 0.6) {
              console.log('스피커 에코 유입 감지 및 차단 (키워드 60% 이상 중복):', clean);
              return;
            }
          }
        }

        // B) 고객 발화 종료 직후 0.8초 동안은 스피커 잔향 방어를 위해 무시
        if (now < customerEchoGuardUntilRef.current) {
          return;
        }

        // 1. 실시간 말 끼어들기 및 동시 발화(Overlapping Speech) 지능형 중재:
        const isBackchannel = /^(네|예|아|음|어|네네|아네|예예|글쎄요|그렇죠)[.?~]?$/.test(clean);

        if (isCustomerSpeakingRef.current) {
          // A) 단순 맞장구/추임새인 경우: 고객 음성을 끊지 않고 계속 말하게 둠! (실제 사람 통화 리얼리티)
          if (isBackchannel) {
            setInterimText(clean);
            interimTextRef.current = clean;
            return;
          }

          // B) 고객 발화 도중의 실질적인 끼어들기:
          // 스피커 잡음이 아닌, 상담원이 6글자 이상 명확한 새 문장을 발화했을 때만 고객 중단!
          const elapsedFromCustomerStart = now - customerSpeakingStartTimeRef.current;
          if (clean.length >= 6 && elapsedFromCustomerStart > 600) {
            speechService.stopSpeaking();
            isCustomerSpeakingRef.current = false;
            setIsCustomerSpeaking(false);
          } else {
            return;
          }
        }

        // 2. 실시간 발화 자막 업데이트 (상담원이 말하는 중임을 시각적으로 확인)
        setInterimText(clean);
        interimTextRef.current = clean;

        if (silenceTimerRef.current) {
          clearTimeout(silenceTimerRef.current);
          silenceTimerRef.current = null;
        }

        // 한국어 완성형 문장 종결 어미 패턴 (~요, ~까, ~죠, ~니다, ~세요, ~신가요, ?, . 등)
        const isSentenceEnd = /[?!\.]$|([요죠까나니세][\s]*[?]?$)|(입니다|있습니다|맞나요|되실까요|되세요|하세요|드렸습니다|드려요|계신가요|가능하세요|맞으시죠|있을까요|인가요|시죠|고요|데요|거예요|할게요)$/.test(clean);

        // 🚨 실전 통화 호흡 및 티키타카 최적화 침묵 타이머:
        // 기존의 너무 급한 타이머(180~350ms)는 말하는 도중 숨만 쉬어도 문장이 반토막 나 AI에게 전송되어 불통의 원인이 됨!
        // 1) 완성형 종결 어미 + 문장 확정(isFinal): 650ms (문장을 온전히 마치고 자연스럽게 턴을 넘김)
        // 2) 실시간 인식(interim) 상태에서 종결 어미 감지 시: 800ms (뒤이어 덧붙이는 말을 대기)
        // 3) 종결 어미가 없는 일반 중간 어절: 950ms (숨 고름 및 문장 이어 말하기 완벽 보장)
        // 4) 4글자 미만의 짧은 어절("네", "아니요", "저기요" 등): 1100ms (뒤따르는 본론 문장 대기)
        // 🚨 실전 초고속 통화 호흡 및 티키타카 침묵 타이머 (체감 딜레이 대폭 단축):
        // 1) 완성형 종결 어미 + 문장 확정(isFinal): 280ms (말을 끝마치는 순간 0.28초 만에 턴 전환!)
        // 2) 실시간 인식(interim) 상태에서 종결 어미 감지 시: 400ms (어미 감지 시 대기 대폭 축소)
        // 3) 문장 확정(isFinal) 일반 문장: 450ms
        // 2026 초고속 응답 VAD 튜닝:
        // 1) 확정 문장(isFinal) + 종결 어미("~인가요?", "~죠?", "~니다"): 220ms (체감 즉각 발화)
        // 2) 실시간 인식(interim) 상태에서 종결 어미 감지 시: 320ms
        // 3) 문장 확정(isFinal) 일반 문장: 380ms
        // 4) 4글자 미만의 짧은 어절("네", "아니요" 등): 550ms
        // 5) 종결 어미가 없는 일반 중간 어절: 580ms
        let delayMs = 580;
        if (clean.length < 5) {
          delayMs = 550;
        } else if (isSentenceEnd) {
          delayMs = isFinal ? 220 : 320;
        } else if (isFinal) {
          delayMs = 380;
        }

        silenceTimerRef.current = setTimeout(() => {
          const text = interimTextRef.current.trim();
          if (text) {
            setInterimText('');
            interimTextRef.current = '';
            handleSendAgentMessage(text);
          }
        }, delayMs);
      },
      (err) => {
        console.warn('SpeechRecognition error during call:', err);
        // 브라우저 권한 차단 시에만 모달 표시 및 종료
        if (err === 'not-allowed') {
          setIsMicActive(false);
          setShowMicPermissionModal(true);
        }
        // 일시적인 network/audio 오류 등은 setIsMicActive(false)를 절대 부르지 않고 자동 재연결 대기!
      },
      () => {
        // 통화 연결 중일 때는 크롬 타임아웃 등으로 onEnd가 불려도 사용자가 음소거하지 않은 이상 마이크를 끄지 않음!
        if (callStateRef.current !== 'connected') {
          setIsMicActive(false);
        }
      }
    );

    if (started) {
      setIsMicActive(true);
    }
  };

  // Toggle Microphone (통화 중 음소거 토글 / 통화 전 마이크 테스트)
  const toggleMicrophone = (forceStart?: boolean) => {
    // 1. 통화 중인 경우
    if (callStateRef.current === 'connected') {
      const shouldTurnOn = forceStart !== undefined ? forceStart : !isMicActive;
      if (shouldTurnOn) {
        startCallMicrophone();
      } else {
        // 사용자가 명시적으로 음소거 버튼을 눌렀을 때만 끔
        if (silenceTimerRef.current) {
          clearTimeout(silenceTimerRef.current);
          silenceTimerRef.current = null;
        }
        speechService.stopListening();
        setIsMicActive(false);
        setInterimText('');
        interimTextRef.current = '';
      }
      return;
    }

    // 2. 통화 중이 아닐 때는 사전 마이크 테스트 실행
    handleMicTest();
  };

  // Send message from agent (단일 턴 ID 및 중복 발송 엄격 제어 - 1문장 1응답 보장)
  const handleSendAgentMessage = async (textToSend: string) => {
    const cleanText = textToSend.trim();
    if (!cleanText) return;

    const now = Date.now();

    // 🚨 핵심 방어 1: 중복 텍스트 및 초단위 연타 방지
    // 직전에 보낸 텍스트와 동일하거나 0.9초 이내 동일 발화가 들어오면 무시!
    if (lastSentTextRef.current === cleanText && (now - lastSentTimeRef.current) < 900) {
      console.log('중복 상담원 텍스트 발송 차단:', cleanText);
      return;
    }

    lastSentTextRef.current = cleanText;
    lastSentTimeRef.current = now;

    if (silenceTimerRef.current) {
      clearTimeout(silenceTimerRef.current);
      silenceTimerRef.current = null;
    }

    // 상담원이 말을 마쳤으므로 마이크 일시 정지 (고객 TTS 재생 중 모바일 오디오 볼륨 꺼짐 방지)
    speechService.stopListening();
    speechService.stopSpeaking();
    setIsMicActive(false);

    // 🚨 핵심 방어 2: 단일 턴 ID 발급 (이전 AI 응답이 늦게 오더라도 무효화!)
    const myTurnId = ++turnIdRef.current;
    isGeneratingReplyRef.current = true;
    setIsAiReplying(true);

    const agentMsg: TrainingMessage = {
      id: 'msg-' + now,
      speaker: 'agent',
      text: cleanText,
      timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
    };

    // 항상 최신 messagesRef 기반으로 새 배열 생성
    const nextMessages = [...messagesRef.current, agentMsg];
    messagesRef.current = nextMessages;
    setMessages(nextMessages);

    setInputText('');
    setInterimText('');
    interimTextRef.current = '';

    try {
      const replyRaw = await generateAiCustomerReply(nextMessages, selectedPersona);

      // 🚨 핵심 방어 3: AI 응답 생성 중 상담원이 새로운 말을 시작했거나 턴이 바뀌었으면 이 응답 폐기!
      if (myTurnId !== turnIdRef.current || interimTextRef.current.trim()) {
        console.log(`[Turn ${myTurnId}] 구버전 AI 응답 폐기:`, replyRaw);
        return;
      }

      // 감정 태그([화남], [짜증], [불안], [차분]) 파싱 및 텍스트 정제
      let parsedEmotion: 'angry' | 'annoyed' | 'anxious' | 'calm' = 'calm';
      let cleanCustomerText = replyRaw.trim();
      const emotionMatch = cleanCustomerText.match(/^\[(화남|짜증|불안|차분)\]\s*/);
      if (emotionMatch) {
        const tag = emotionMatch[1];
        cleanCustomerText = cleanCustomerText.replace(/^\[(화남|짜증|불안|차분)\]\s*/, '').trim();
        if (tag === '화남') parsedEmotion = 'angry';
        else if (tag === '짜증') parsedEmotion = 'annoyed';
        else if (tag === '불안') parsedEmotion = 'anxious';
        else if (tag === '차분') parsedEmotion = 'calm';
      } else {
        parsedEmotion = speechService.detectEmotion(cleanCustomerText);
      }

      const customerMsg: TrainingMessage = {
        id: 'msg-' + (Date.now() + 1),
        speaker: 'customer',
        text: cleanCustomerText,
        emotion: parsedEmotion,
        timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
      };

      // 🚨 핵심 방어 4: 동일 고객 메시지가 이미 들어갔는지 중복 방지
      setMessages(prev => {
        const last = prev[prev.length - 1];
        if (last && last.speaker === 'customer' && last.text === cleanCustomerText) {
          return prev;
        }
        const updated = [...prev, customerMsg];
        messagesRef.current = updated;
        return updated;
      });

      if (isTtsEnabled && myTurnId === turnIdRef.current) {
        setIsCustomerSpeaking(true);
        isCustomerSpeakingRef.current = true;
        customerSpeakingStartTimeRef.current = Date.now();
        lastCustomerSpeakingTextRef.current = cleanCustomerText;
        try {
          (window as any).AndroidBridge?.maximizeSpeakerVolume?.();
        } catch (_) {}
        try {
          // 🚀 [초고속 체감 반응] 첫 문장 분할 즉시 발화 + 뒷문장 백그라운드 프리로드 파이프라인
          const sentenceParts = cleanCustomerText
            .split(/(?<=[.!?,\n])\s+/)
            .map(s => s.trim())
            .filter(Boolean);

          if (sentenceParts.length > 1 && sentenceParts[0].length >= 3 && sentenceParts[0].length <= 25) {
            const firstPart = sentenceParts[0];
            const restPart = sentenceParts.slice(1).join(' ');

            // 1) 뒷 문장 백그라운드 프리로드 즉시 시작
            speechService.preload(restPart, {
              ...selectedPersona.speechOptions,
              rate: selectedPersona.speechOptions?.rate ?? 1.0,
              pitch: getCalculatedPitch(selectedPersona.speechOptions.pitch),
              emotion: parsedEmotion,
            });

            // 2) 첫 문장 즉시 발화 (0.2~0.3초 초고속 시작!)
            await speechService.speak(firstPart, {
              ...selectedPersona.speechOptions,
              rate: selectedPersona.speechOptions?.rate ?? 1.0,
              pitch: getCalculatedPitch(selectedPersona.speechOptions.pitch),
              emotion: parsedEmotion,
            });

            // 3) 첫 문장 발화 직후 이어서 뒷 문장 발화 (캐시 적중 0ms 즉각 재생)
            if (myTurnId === turnIdRef.current && isCustomerSpeakingRef.current) {
              const res2 = await speechService.speak(restPart, {
                ...selectedPersona.speechOptions,
                rate: selectedPersona.speechOptions?.rate ?? 1.0,
                pitch: getCalculatedPitch(selectedPersona.speechOptions.pitch),
                emotion: parsedEmotion,
              });
              console.log(`[AI 가상고객 2단계 발화 완료] 성우: ${res2.voiceName}`);
            }
          } else {
            // 단일 문장인 경우 바로 발화
            const res = await speechService.speak(cleanCustomerText, {
              ...selectedPersona.speechOptions,
              rate: selectedPersona.speechOptions?.rate ?? 1.0,
              pitch: getCalculatedPitch(selectedPersona.speechOptions.pitch),
              emotion: parsedEmotion,
            });
            console.log(`[AI 가상고객 답변 발화 완료] 엔진: ${res.engine}, 성우: ${res.voiceName}`);
          }
        } finally {
          setIsCustomerSpeaking(false);
          isCustomerSpeakingRef.current = false;
          customerEchoGuardUntilRef.current = Date.now() + 800; // 스피커 잔향 마이크 유입 방어 가드
        }
      }
    } catch (e) {
      console.error('Error generating AI reply:', e);
    } finally {
      setIsCustomerSpeaking(false);
      if (myTurnId === turnIdRef.current) {
        isGeneratingReplyRef.current = false;
        setIsAiReplying(false);
        // 고객 발화가 끝난 후 통화 연결 중이면 마이크 자동 재개!
        if (callStateRef.current === 'connected') {
          startCallMicrophone();
        }
      }
    }
  };

  // End Call & Trigger AI Assessment
  const handleEndCall = async () => {
    if (silenceTimerRef.current) {
      clearTimeout(silenceTimerRef.current);
      silenceTimerRef.current = null;
    }
    speechService.stopListening();
    speechService.stopSpeaking();
    setIsCustomerSpeaking(false);
    setIsMicActive(false);
    setInterimText('');
    interimTextRef.current = '';

    if (messages.length < 2) {
      setCallState('idle');
      showToast('대화가 너무 짧아 평가를 생성하지 않았습니다.', 'info');
      return;
    }

    setCallState('evaluating');

    try {
      const report = await evaluateTrainingCall(messages, selectedPersona);
      const sessionRecord: TrainingSessionRecord = {
        sessionId: 'session-' + Date.now(),
        personaId: selectedPersona.id,
        personaName: selectedPersona.customerName,
        categoryTitle: selectedPersona.badge,
        date: new Date().toISOString(),
        durationSeconds: callDuration,
        totalTurns: messages.length,
        report,
        consultationResult,
        agentMemo,
        agentName: (user as any)?.name || (user?.email ? user.email.split('@')[0] : '신입 상담원'),
        teamName: myTeam,
        userId: user?.id,
        fullTranscript: messages,
      };

      await saveTrainingSession(sessionRecord);
      setHistory(loadTrainingHistory());

      // 신입 온보딩 파이프라인 자동 완료 연동
      try {
        const currentUId = user?.email || user?.id || 'new_agent_01';
        if (activeTab === 'standard') {
          completeOnboardingStep(currentUId, 'step_7_basic_courses', report.totalScore);
        } else if (activeTab === 'clinic') {
          completeOnboardingStep(currentUId, 'step_8_vulnerable_targets', report.totalScore);
        } else if (activeTab === 'random') {
          completeOnboardingStep(currentUId, 'step_9_random_simulation', report.totalScore);
        }
      } catch (onboardingErr) {
        console.error('Failed to sync onboarding step:', onboardingErr);
      }

      setCurrentReport(report);
      setCurrentSessionRecord(sessionRecord);
      setCallState('ended');
      setShowModal(true);
    } catch (err) {
      console.error('Evaluation failed:', err);
      setCallState('ended');
      showToast('평가 리포트 생성 중 오류가 발생했습니다.', 'error');
    }
  };

  const formatTime = (secs: number) => {
    const m = Math.floor(secs / 60);
    const s = secs % 60;
    return `${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
  };

  // 실전 텔레그램 접수 DB 기반 무한 AI 고객 생성기
  const handleGenerateRandom = async (themeId?: string) => {
    if (callState === 'connected') {
      const ok = await confirm({ title: '새 고객 생성', message: '통화 진행 중입니다. 새 고객을 생성하시겠습니까?', type: 'warning' });
      if (!ok) return;
      handleEndCall();
    }
    const targetTheme = themeId || selectedThemeId;
    if (themeId) setSelectedThemeId(themeId);
    const newPersona = generateRandomCustomerPersona(targetTheme);
    setSelectedPersona(newPersona);
    if (newPersona.age >= 65) setAgeTone('elder');
    else if (newPersona.age >= 50) setAgeTone('senior');
    else if (newPersona.age >= 40) setAgeTone('middle');
    else setAgeTone('young');
    setMessages([]);
    setShowCheatSheet(false);
    setShowGroundTruth(false);
    showToast(`🎲 실전 고객 [${newPersona.customerName}] (${newPersona.age}세) 생성 완료!`, 'success');
  };

  // Category Clinic Persona Picker
  const handleSelectCategory = async (catId: WeaknessCategoryId) => {
    if (callState === 'connected') {
      const ok = await confirm({ title: '카테고리 변경', message: '통화 진행 중입니다. 다른 카테고리로 변경하시겠습니까?', type: 'warning' });
      if (!ok) return;
      handleEndCall();
    }
    const newPersona = generateCustomPersonaByCategory(catId);
    setSelectedPersona(newPersona);
    if (newPersona.age >= 65) setAgeTone('elder');
    else if (newPersona.age >= 50) setAgeTone('senior');
    else if (newPersona.age >= 40) setAgeTone('middle');
    else setAgeTone('young');
    setMessages([]);
    setShowCheatSheet(false);
    setShowGroundTruth(false);
    showToast(`🎯 취약점 모듈 [${newPersona.badge}] 고객 생성 완료!`, 'info');
  };

  // Inbound Category Persona Picker (광고신청 인바운드 리드 전용)
  const handleSelectInboundCategory = async (catId: InboundCategoryId) => {
    if (callState === 'connected') {
      const ok = await confirm({ title: '광고신청 고객 변경', message: '통화 진행 중입니다. 다른 광고신청 고객으로 변경하시겠습니까?', type: 'warning' });
      if (!ok) return;
      handleEndCall();
    }
    setSelectedInboundCategory(catId);
    const newPersona = generateInboundLeadPersona(catId);
    setSelectedPersona(newPersona);
    if (newPersona.age >= 65) setAgeTone('elder');
    else if (newPersona.age >= 50) setAgeTone('senior');
    else if (newPersona.age >= 40) setAgeTone('middle');
    else setAgeTone('young');
    setMessages([]);
    setShowCheatSheet(false);
    setShowGroundTruth(false);
    setInboundLiveChecklist({
      leadConfirmation: false,
      expectationAnchoring: false,
      debtAndOverdue: false,
      incomeAndJob: false,
      assetsAndDeposit: false,
      privacyAssurance: false,
      paralegalClosing: false,
    });
    showToast(`📋 광고신청 리드 [${newPersona.badge}] 고객 로딩 완료!`, 'info');
  };

  // Toggle Training Mode (Cold Call vs Inbound Lead)
  const handleToggleTrainingMode = async (newMode: TrainingMode) => {
    if (callState === 'connected') {
      const ok = await confirm({ title: '영업 모드 전환', message: '통화 진행 중입니다. 영업 모드를 전환하시겠습니까?', type: 'warning' });
      if (!ok) return;
      handleEndCall();
    }
    setTrainingMode(newMode);
    localStorage.setItem('lm_training_mode', newMode);
    if (newMode === 'inbound_lead') {
      const p = generateInboundLeadPersona(selectedInboundCategory);
      setSelectedPersona(p);
      showToast('📋 [광고신청 인바운드 리드 모드]로 전환되었습니다. 고객 상담신청서를 확인하세요.', 'info');
    } else {
      const p = generateCustomPersonaByCategory('cat_phishing');
      setSelectedPersona(p);
      showToast('📞 [일반 아웃바운드(콜드콜) 모드]로 전환되었습니다.', 'info');
    }
    setMessages([]);
    setCallState('idle');
    setCallDuration(0);
  };

  return (
    <div className="max-w-[1600px] mx-auto space-y-5 pb-12 pt-2">
      {/* Top Banner */}
      <div className="p-4 sm:p-5 rounded-xl bg-card border border-border shadow-xs text-foreground flex flex-row items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-10 h-10 sm:w-11 sm:h-11 rounded-xl bg-primary/10 text-primary border border-primary/20 flex items-center justify-center shrink-0">
            <GraduationCap className="w-5 h-5 sm:w-6 sm:h-6" strokeWidth={1.75} />
          </div>
          <div className="min-w-0">
            <h1 className="text-base sm:text-xl font-bold tracking-tight text-foreground truncate sm:whitespace-normal">
              신입 상담원 교육 & 통화 연습 센터
            </h1>
            <p className="hidden sm:block text-xs text-muted-foreground mt-1">
              실전 고객 AI 통화 연습 · 어려운 고객 응대 · 7가지 확인사항 채점 · 팀장 피드백
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2.5 shrink-0">
          <div className="px-2.5 py-1 sm:px-3 sm:py-1.5 rounded-lg bg-muted/50 border border-border text-center">
            <span className="text-[10px] sm:text-[11px] block text-muted-foreground">완료한 연습</span>
            <span className="text-xs sm:text-sm font-bold text-foreground font-mono">
              {history.length}회
            </span>
          </div>
          {/* CosyVoice Colab 연동 버튼 (PC 전용 - 40~60대 모바일 혼선 방지) */}
          <button
            onClick={() => {
              setColabInputUrl(colabUrl);
              setColabTestStatus('idle');
              setColabTestMsg('');
              setShowCosyVoiceModal(true);
            }}
            className={`hidden md:flex px-3 py-2 rounded-lg text-xs font-semibold items-center gap-2 transition-all border shadow-xs ${
              colabUrl
                ? 'bg-primary/10 text-primary border-primary/20 hover:bg-primary/20'
                : 'bg-card text-muted-foreground border-border hover:bg-muted hover:text-foreground'
            }`}
            title="Google Colab에 띄운 CosyVoice 2 복제 음성 서버와 실시간 연동"
          >
            <span className={`w-2 h-2 rounded-full ${colabUrl ? 'bg-primary animate-pulse' : 'bg-muted-foreground'}`} />
            <Server className="w-3.5 h-3.5" strokeWidth={1.75} />
            <span>{colabUrl ? 'CosyVoice 2 연결됨' : '복제 음성 연동'}</span>
          </button>

          {history.length > 0 && (
            <button
              onClick={async () => {
                const ok = await confirm({
                  title: '훈련 기록 초기화',
                  message: '내 훈련 기록을 모두 초기화하시겠습니까? (다른 상담원 기록은 그대로 둡니다)',
                  type: 'warning',
                  confirmText: '초기화',
                });
                if (ok) {
                  clearMyTrainingHistory().then(res => {
                    setHistory(loadTrainingHistory());
                    if (res.ok) showToast('훈련 기록이 초기화되었습니다.', 'info');
                    else showToast(`서버 기록을 지우지 못했습니다. ${res.error || ''}`, 'error');
                  });
                }
              }}
              className="hidden md:inline-flex p-2 rounded-lg bg-card border border-border hover:bg-muted text-muted-foreground hover:text-foreground transition-colors"
              title="연습 기록 초기화"
            >
              <RotateCcw className="w-4 h-4" strokeWidth={1.75} />
            </button>
          )}
        </div>
      </div>

      {/* 🚀 연습할 고객 유형 전환 스위치 (일반 전화 vs 광고 신청 고객) */}
      <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-2.5 sm:gap-3 p-3 sm:p-3.5 rounded-xl bg-card border border-border shadow-xs">
        <div className="flex items-center gap-2.5 sm:gap-3">
          <div className="w-8 h-8 rounded-lg flex items-center justify-center font-bold text-xs shrink-0 bg-primary/10 text-primary border border-primary/20">
            {trainingMode === 'inbound_lead' ? 'IN' : 'OUT'}
          </div>
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h3 className="text-xs sm:text-sm font-semibold text-foreground">
                연습할 고객 유형:
              </h3>
              <span className={`text-xs px-2 py-0.5 rounded-full font-semibold transition-colors ${
                trainingMode === 'inbound_lead'
                  ? 'bg-primary/10 text-primary border border-primary/20'
                  : 'bg-muted text-muted-foreground border border-border'
              }`}>
                {trainingMode === 'inbound_lead' ? '📋 인바운드' : '📞 아웃바운드'}
              </span>
            </div>
            <p className="hidden sm:block text-xs text-muted-foreground mt-0.5">
              {trainingMode === 'inbound_lead'
                ? '인터넷·SNS 광고를 보고 상담신청을 남긴 고객에게 신청 내용을 확인하며 전화하는 실전 연습'
                : '처음 통화하는 고객에게 첫인사와 연락 드린 이유를 안내하며 대화를 이어가는 연습'}
            </p>
          </div>
        </div>

        {/* 세그먼트 전환 스위치 */}
        <div className="flex items-center gap-1 p-1 bg-muted/60 rounded-xl border border-border shrink-0">
          <button
            onClick={() => handleToggleTrainingMode('cold_call')}
            className={`flex-1 sm:flex-none flex items-center justify-center gap-1.5 px-3 py-2 sm:py-1.5 rounded-lg text-xs sm:text-xs font-semibold transition-all cursor-pointer ${
              trainingMode === 'cold_call'
                ? 'bg-card text-foreground shadow-2xs font-bold'
                : 'text-muted-foreground hover:text-foreground'
            }`}
          >
            <PhoneCall className="w-3.5 h-3.5" strokeWidth={1.75} />
            <span>📞 아웃바운드</span>
          </button>

          <button
            onClick={() => handleToggleTrainingMode('inbound_lead')}
            className={`flex-1 sm:flex-none flex items-center justify-center gap-1.5 px-3 py-2 sm:py-1.5 rounded-lg text-xs sm:text-xs font-semibold transition-all cursor-pointer ${
              trainingMode === 'inbound_lead'
                ? 'bg-primary text-primary-foreground shadow-2xs font-bold'
                : 'text-muted-foreground hover:text-foreground'
            }`}
          >
            <Sparkles className="w-3.5 h-3.5" strokeWidth={1.75} />
            <span>📋 인바운드</span>
          </button>
        </div>
      </div>

      {/* 일반 상담원 전용: 최근 팀장 코칭 피드백 즉시 알림 배너 */}
      {isAgent && (() => {
        const latestFeedbackSession = mySessions.find(s => s.adminFeedback);
        if (!latestFeedbackSession?.adminFeedback) return null;
        return (
          <div className="p-3.5 rounded-xl bg-amber-500/10 border border-amber-500/30 flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-2xs">
            <div className="flex items-start gap-2.5 min-w-0">
              <Award className="w-4 h-4 text-amber-500 shrink-0 mt-0.5" />
              <div className="min-w-0">
                <div className="text-xs font-bold text-foreground flex items-center gap-2 flex-wrap">
                  <span>팀장님 코칭 피드백이 도착했습니다</span>
                  <span className="px-1.5 py-0.5 rounded bg-amber-500 text-white text-[10px] font-black">
                    {latestFeedbackSession.adminFeedback.grade}등급
                  </span>
                </div>
                <p className="text-xs text-muted-foreground mt-0.5 line-clamp-1">
                  {latestFeedbackSession.adminFeedback.comment || '모의 통화 평가가 등록되었습니다. 내용을 확인하고 다시 연습해 보세요.'}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                setSelectedAdminSession(latestFeedbackSession);
                setCurrentReport(latestFeedbackSession.report);
                setCurrentSessionRecord(latestFeedbackSession);
                setShowModal(true);
              }}
              className="px-3 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-600 text-white text-xs font-bold shrink-0 transition-colors cursor-pointer"
            >
              피드백 바로 보기
            </button>
          </div>
        );
      })()}

      {/* [2026-12-11 KIRO] 실시간 음성 엔진 시범 (Qwen) — 플랫폼 운영자만 */}
      {isPlatformAdmin && (
        <div className="p-3 rounded-xl border border-primary/30 bg-primary/5 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="text-xs font-bold text-foreground flex items-center gap-1.5">
              <Radio className="w-4 h-4 text-primary shrink-0" /> 실시간 AI 통화 시험 (Qwen3.8-Omni)
              <span className="px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-600 dark:text-amber-400 text-[10px]">운영자 전용</span>
            </div>
            <p className="text-[11px] text-muted-foreground mt-0.5">새 음성 엔진의 목소리·응답 속도·비용을 직접 걸어 보고 비교합니다. 상담원에게는 안 보입니다.</p>
          </div>
          <button
            type="button"
            onClick={() => setShowVoiceLab(true)}
            className="px-3 py-2 rounded-lg bg-primary text-primary-foreground text-xs font-bold shrink-0 hover:opacity-90"
          >
            시험실 열기
          </button>
        </div>
      )}
      {showVoiceLab && (
        <React.Suspense fallback={null}>
          <RealtimeVoiceLab onClose={() => setShowVoiceLab(false)} />
        </React.Suspense>
      )}

      {/* Mode Navigation Tabs (모바일: 한눈에 보이는 2열 큰 버튼 / PC: 가로 1줄 탭) */}
      <div className="grid grid-cols-2 md:flex items-center gap-1.5 p-1.5 rounded-xl bg-card border border-border md:overflow-x-auto shadow-xs">
        <button
          onClick={() => setActiveTab('onboarding')}
          className={`flex items-center justify-center md:justify-start gap-1.5 md:gap-2 px-2.5 md:px-3.5 py-2.5 md:py-2 rounded-lg text-xs sm:text-sm md:text-xs font-semibold transition-all shrink-0 ${
            activeTab === 'onboarding'
              ? 'bg-primary/10 text-primary border border-primary/20'
              : 'text-muted-foreground hover:text-foreground hover:bg-muted'
          }`}
        >
          <GraduationCap className="w-4 h-4 shrink-0" strokeWidth={1.75} />
          <span className="truncate">🌱 3일 교육 코스</span>
          <span className="px-1.5 py-0.2 rounded-full text-[10px] bg-primary/20 text-primary font-semibold shrink-0">
            필수
          </span>
        </button>

        <button
          onClick={() => setActiveTab('clinic')}
          className={`flex items-center justify-center md:justify-start gap-1.5 md:gap-2 px-2.5 md:px-3.5 py-2.5 md:py-2 rounded-lg text-xs sm:text-sm md:text-xs font-semibold transition-all shrink-0 ${
            activeTab === 'clinic'
              ? 'bg-primary/10 text-primary border border-primary/20'
              : 'text-muted-foreground hover:text-foreground hover:bg-muted'
          }`}
        >
          <Target className="w-4 h-4 shrink-0" strokeWidth={1.75} />
          <span className="truncate">🎯 거절 대응 연습</span>
        </button>

        <button
          onClick={() => {
            setActiveTab('random');
            handleGenerateRandom();
          }}
          className={`flex items-center justify-center md:justify-start gap-1.5 md:gap-2 px-2.5 md:px-3.5 py-2.5 md:py-2 rounded-lg text-xs sm:text-sm md:text-xs font-semibold transition-all shrink-0 ${
            activeTab === 'random'
              ? 'bg-primary/10 text-primary border border-primary/20'
              : 'text-muted-foreground hover:text-foreground hover:bg-muted'
          }`}
        >
          <Dice5 className="w-4 h-4 shrink-0" strokeWidth={1.75} />
          <span className="truncate">🎲 랜덤 고객 통화</span>
        </button>

        <button
          onClick={() => setActiveTab('standard')}
          className={`flex items-center justify-center md:justify-start gap-1.5 md:gap-2 px-2.5 md:px-3.5 py-2.5 md:py-2 rounded-lg text-xs sm:text-sm md:text-xs font-semibold transition-all shrink-0 ${
            activeTab === 'standard'
              ? 'bg-primary/10 text-primary border border-primary/20'
              : 'text-muted-foreground hover:text-foreground hover:bg-muted'
          }`}
        >
          <Layers className="w-4 h-4 shrink-0" strokeWidth={1.75} />
          <span className="truncate">📋 단계별 기본 연습</span>
        </button>

        <button
          onClick={() => setActiveTab('education')}
          className={`col-span-2 md:col-span-1 flex items-center justify-center md:justify-start gap-1.5 md:gap-2 px-2.5 md:px-3.5 py-2.5 md:py-2 rounded-lg text-xs sm:text-sm md:text-xs font-semibold transition-all shrink-0 ${
            activeTab === 'education'
              ? 'bg-primary/10 text-primary border border-primary/20'
              : 'text-muted-foreground hover:text-foreground hover:bg-muted'
          }`}
        >
          <BookOpen className="w-4 h-4 shrink-0" strokeWidth={1.75} />
          <span className="truncate">📚 교육자료 · 시험 · 모범녹음</span>
        </button>

        {isAgent ? (
          <button
            onClick={() => setActiveTab('admin')}
            className={`col-span-2 md:col-span-1 flex items-center justify-center md:justify-start gap-1.5 md:gap-2 px-2.5 md:px-3.5 py-2.5 md:py-2 rounded-lg text-xs sm:text-sm md:text-xs font-semibold transition-all shrink-0 md:ml-auto ${
              activeTab === 'admin'
                ? 'bg-primary text-primary-foreground shadow-xs'
                : 'text-muted-foreground hover:text-foreground hover:bg-muted'
            }`}
          >
            <GraduationCap className="w-4 h-4 shrink-0" strokeWidth={1.75} />
            <span className="truncate">🎓 내 연습 기록 & 피드백 ({mySessions.length})</span>
          </button>
        ) : (
          (isOwner || trainingPerms.allowAccess) && (
            <button
              onClick={() => setActiveTab('admin')}
              className={`col-span-2 md:col-span-1 flex items-center justify-center md:justify-start gap-1.5 md:gap-2 px-2.5 md:px-3.5 py-2.5 md:py-2 rounded-lg text-xs sm:text-sm md:text-xs font-semibold transition-all shrink-0 md:ml-auto ${
                activeTab === 'admin'
                  ? 'bg-primary text-primary-foreground shadow-xs'
                  : 'text-muted-foreground hover:text-foreground hover:bg-muted'
              }`}
            >
              <UserCheck className="w-4 h-4 shrink-0" strokeWidth={1.75} />
              <span className="truncate">👔 {canViewAll ? '전체 코칭 관리' : `${myTeam} 코칭 관리`} ({adminSessions.length})</span>
            </button>
          )
        )}
      </div>

      {/* Main Grid: Left Scenario / Right Call Studio */}
      {activeTab === 'admin' ? (
        isAgent ? (
          /* 🎓 일반 상담원 전용: 내 훈련 기록 및 팀장 코칭 피드백 뷰 */
          <div className="p-5 sm:p-6 rounded-xl bg-card border border-border shadow-xs space-y-5">
            <div className="flex items-center justify-between pb-4 border-b border-border">
              <div>
                <h2 className="text-base font-bold text-foreground flex items-center gap-2">
                  <GraduationCap className="w-5 h-5 text-primary" strokeWidth={1.75} />
                  나의 AI 모의 훈련 이력 & 팀장 코칭 피드백
                </h2>
                <p className="text-xs text-muted-foreground mt-1">
                  내가 연습한 실전 모의 통화 기록과 관리자(팀장)님이 남겨주신 평가 등급(S~F) 및 실전 조언을 확인하세요.
                </p>
              </div>
              <div className="flex items-center gap-3">
                <span className="text-xs font-semibold text-primary bg-primary/10 px-3 py-1.5 rounded-lg border border-primary/20 font-mono">
                  내 훈련 세션 총 {mySessions.length}건 완료
                </span>
              </div>
            </div>

            {/* 상담원 개인 성과 요약 카드 */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <div className="p-3.5 rounded-xl bg-muted/40 border border-border">
                <div className="text-xs font-medium text-muted-foreground">총 모의 훈련</div>
                <div className="text-lg font-bold text-foreground font-mono tabular-nums mt-1">{mySessions.length}회</div>
              </div>
              <div className="p-3.5 rounded-xl bg-muted/40 border border-border">
                <div className="text-xs font-medium text-muted-foreground">최고 평가 점수</div>
                <div className="text-lg font-bold text-foreground font-mono tabular-nums mt-1">
                  {mySessions.length > 0 ? Math.max(...mySessions.map(s => s.report.totalScore)) : 0}점
                </div>
              </div>
              <div className="p-3.5 rounded-xl bg-muted/40 border border-border">
                <div className="text-xs font-medium text-muted-foreground">최근 평가 등급</div>
                <div className="text-lg font-bold text-primary font-mono tabular-nums mt-1">
                  {mySessions[0]?.adminFeedback?.grade
                    ? `${mySessions[0].adminFeedback.grade}등급`
                    : mySessions[0]
                    ? `${mySessions[0].report.totalScore >= 90 ? 'S' : mySessions[0].report.totalScore >= 75 ? 'A' : mySessions[0].report.totalScore >= 60 ? 'B' : 'C'}등급 (AI)`
                    : '-'}
                </div>
              </div>
              <div className="p-3.5 rounded-xl bg-muted/40 border border-border">
                <div className="text-xs font-medium text-muted-foreground">평균 통화 시간</div>
                <div className="text-lg font-bold text-foreground font-mono tabular-nums mt-1">
                  {mySessions.length > 0
                    ? `${Math.floor(mySessions.reduce((acc, s) => acc + s.durationSeconds, 0) / mySessions.length / 60)}분 ${Math.round(mySessions.reduce((acc, s) => acc + s.durationSeconds, 0) / mySessions.length % 60)}초`
                    : '0초'}
                </div>
              </div>
            </div>

            {mySessions.length === 0 ? (
              <div className="py-16 text-center text-muted-foreground space-y-2">
                <GraduationCap className="w-12 h-12 mx-auto stroke-1 text-muted-foreground/40" />
                <p className="text-sm font-semibold text-foreground">아직 완료된 모의 훈련 세션이 없습니다.</p>
                <p className="text-xs text-muted-foreground">
                  상단의 🎯 6대 취약점 클리닉이나 🎲 무규칙 고객을 선택하여 실전 모의 통화를 시작해 보세요!
                </p>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[780px] text-left text-xs">
                  <thead>
                    <tr className="bg-muted/50 border-b border-border text-muted-foreground font-semibold whitespace-nowrap">
                      <th className="py-3 px-4">훈련 일시</th>
                      <th className="py-3 px-4">연습 고객 페르소나 (유형)</th>
                      <th className="py-3 px-4">통화 시간</th>
                      <th className="py-3 px-4">종합 점수</th>
                      <th className="py-3 px-4">사무장 인계율</th>
                      <th className="py-3 px-4">팀장 평가 등급</th>
                      <th className="py-3 px-4 text-right">피드백 & 녹취 확인</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {mySessions.map(record => (
                      <tr key={record.sessionId} className="hover:bg-muted/40 transition-colors">
                        <td className="py-3 px-4 text-muted-foreground font-mono">
                          {new Date(record.date).toLocaleDateString()} {new Date(record.date).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                        </td>
                        <td className="py-3 px-4">
                          <span className="font-semibold text-foreground">
                            {record.personaName || '가상 고객'}
                          </span>
                          <span className="ml-1.5 px-2 py-0.5 rounded text-xs bg-muted text-muted-foreground border border-border">
                            {record.categoryTitle || '모의'}
                          </span>
                        </td>
                        <td className="py-3 px-4 text-muted-foreground font-mono">
                          {Math.floor(record.durationSeconds / 60)}분 {record.durationSeconds % 60}초 ({record.totalTurns}턴)
                        </td>
                        <td className="py-3 px-4 font-bold text-foreground font-mono tabular-nums">
                          {record.report.totalScore}점
                        </td>
                        <td className="py-3 px-4 font-semibold text-primary font-mono tabular-nums">
                          {record.report.paralegalCard ? `${record.report.paralegalCard.handoffScore}점` : '-'}
                        </td>
                        <td className="py-3 px-4">
                          {record.adminFeedback ? (
                            <span className="px-2 py-0.5 rounded font-bold text-xs bg-primary/10 text-primary border border-primary/20">
                              {record.adminFeedback.grade}등급
                            </span>
                          ) : (
                            <span className="text-muted-foreground text-xs">미평가</span>
                          )}
                        </td>
                        <td className="py-3 px-4 text-right">
                          <button
                            onClick={() => {
                              setSelectedAdminSession(record);
                              setCurrentReport(record.report);
                              setCurrentSessionRecord(record);
                              setShowModal(true);
                            }}
                            className="px-3 py-1 text-xs font-semibold rounded-lg bg-card hover:bg-muted text-foreground border border-border transition-colors shadow-2xs"
                          >
                            📋 피드백 & 녹취 확인
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        ) : (
          /* 👔 관리자(대표·총괄·팀장) 전용 코칭 대시보드 뷰 */
          <div className="p-5 sm:p-6 rounded-xl bg-card border border-border shadow-xs space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-border">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-primary/10 border border-primary/20 text-primary flex items-center justify-center shrink-0">
                  <UserCheck className="w-5 h-5" strokeWidth={1.75} />
                </div>
                <div>
                  <h2 className="text-base font-bold text-foreground">
                    {canViewAll ? '[전사 총괄 관제] 상담원 모의 훈련 평가 & 코칭 허브' : `[${myTeam} 전용] 소속 상담원 훈련 평가 & 코칭 허브`}
                  </h2>
                  <p className="text-xs text-muted-foreground mt-0.5">
                    {canViewAll
                      ? '전사 모든 팀 상담원들의 실전 모의 통화 녹취록과 인계 채점표를 모니터링하고 피드백을 총괄합니다.'
                      : `${myTeam} 팀원들이 수행한 실전 모의 통화 녹취록과 채점표를 열람하고 팀장 피드백 및 평가 등급(S/A/B/C/F)을 부여합니다.`}
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2.5 shrink-0">
                {(isOwner || trainingPerms.canManageConfig) && (
                  <button
                    onClick={() => setShowConfigModal(true)}
                    className="px-3.5 py-2 rounded-xl bg-card border border-border hover:bg-muted text-foreground hover:border-primary/40 text-xs font-semibold flex items-center gap-1.5 shadow-2xs transition-colors cursor-pointer"
                  >
                    <Settings className="w-4 h-4 text-primary" strokeWidth={1.75} />
                    <span>훈련 정책 & 첫인사 설정</span>
                  </button>
                )}
                <span className="text-xs font-semibold text-primary bg-primary/10 border border-primary/20 px-3 py-2 rounded-xl font-mono tabular-nums">
                  총 {adminSessions.length}건 기록
                </span>
              </div>
            </div>

            {/* 필터 툴바 */}
            <div className="flex flex-wrap items-center justify-between gap-3 p-3 bg-muted/40 rounded-xl border border-border">
              <div className="flex items-center gap-3">
                {canViewAll ? (
                  <div className="flex items-center gap-1.5">
                    <SlidersHorizontal size={14} className="text-muted-foreground" />
                    <span className="text-xs font-semibold text-foreground">팀 필터:</span>
                    <LeadSelect
                      value={selectedTeamFilter}
                      onChange={(e) => setSelectedTeamFilter(e.target.value)}
                      className="text-xs px-2.5 py-1.5 rounded-lg border border-input bg-background text-foreground outline-none focus:ring-1 focus:ring-primary cursor-pointer font-medium"
                    >
                      <option value="all">전체 팀 (전사)</option>
                      {orgTeams.map(team => (
                        <option key={team} value={team}>{team}</option>
                      ))}




                    </LeadSelect>
                  </div>
                ) : (
                  <div className="flex items-center gap-1.5 text-xs text-primary font-semibold bg-primary/10 px-3 py-1.5 rounded-lg border border-primary/20">
                    <Users size={14} />
                    <span>👥 {myTeam} 소속 훈련 데이터만 표시됩니다.</span>
                  </div>
                )}
              </div>

              <div className="flex items-center gap-2 flex-wrap">
                <button
                  type="button"
                  onClick={() => setOnlyPendingFeedback(prev => !prev)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors cursor-pointer ${
                    onlyPendingFeedback
                      ? 'bg-amber-500 text-white border-amber-500 shadow-2xs'
                      : 'bg-background text-muted-foreground border-border hover:text-foreground'
                  }`}
                >
                  {onlyPendingFeedback ? '✓ 피드백 대기(미평가)만 보는 중' : '피드백 대기(미평가)만 보기'}
                </button>
                <div className="relative">
                  <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
                  <input
                    type="text"
                    placeholder="상담원명 또는 고객명 검색..."
                    value={searchAgentName}
                    onChange={(e) => setSearchAgentName(e.target.value)}
                    className="text-xs pl-8 pr-3 py-1.5 rounded-lg border border-input bg-background text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-primary w-56 sm:w-64"
                  />
                </div>
              </div>
            </div>

            {adminSessions.length === 0 ? (
              <div className="py-16 text-center text-muted-foreground space-y-2">
                <UserCheck className="w-12 h-12 mx-auto stroke-1 text-muted-foreground/40" />
                <p className="text-sm font-semibold text-foreground">조건에 맞는 모의 훈련 세션이 없습니다.</p>
                <p className="text-xs text-muted-foreground">상담원이 모의 통화를 완료하면 자동으로 이곳에 시험 결과가 축적됩니다.</p>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[780px] text-left text-xs">
                  <thead>
                    <tr className="bg-muted/50 border-b border-border text-muted-foreground font-semibold whitespace-nowrap">
                      <th className="py-3 px-4">훈련 일시</th>
                      <th className="py-3 px-4">소속 팀</th>
                      <th className="py-3 px-4">상담원</th>
                      <th className="py-3 px-4">고객 페르소나 (유형)</th>
                      <th className="py-3 px-4">통화 시간</th>
                      <th className="py-3 px-4">종합 점수</th>
                      <th className="py-3 px-4">사무장 인계율</th>
                      <th className="py-3 px-4">팀장 평가 등급</th>
                      <th className="py-3 px-4 text-right">상세 평가 / 코칭</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {adminSessions.map(record => (
                      <tr key={record.sessionId} className="hover:bg-muted/30 transition-colors">
                        <td className="py-3 px-4 text-muted-foreground font-mono text-2xs tabular-nums whitespace-nowrap">
                          {new Date(record.date).toLocaleDateString()} {new Date(record.date).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                        </td>
                        <td className="py-3 px-4 whitespace-nowrap">
                          <span className="px-2 py-0.5 rounded text-2xs font-semibold bg-muted text-foreground border border-border font-mono whitespace-nowrap">
                            {record.teamName || '1팀'}
                          </span>
                        </td>
                        <td className="py-3 px-4 font-semibold text-foreground whitespace-nowrap">
                          {record.agentName || '신입 상담원'}
                        </td>
                        <td className="py-3 px-4 whitespace-nowrap">
                          <div className="flex items-center gap-1.5">
                            <span className="font-semibold text-foreground whitespace-nowrap">
                              {record.personaName || '가상 고객'}
                            </span>
                            <span className="px-2 py-0.5 rounded text-2xs bg-muted text-muted-foreground border border-border font-medium whitespace-nowrap">
                              {record.categoryTitle || '모의'}
                            </span>
                          </div>
                        </td>
                        <td className="py-3 px-4 text-muted-foreground font-mono tabular-nums text-2xs whitespace-nowrap">
                          {Math.floor(record.durationSeconds / 60)}분 {record.durationSeconds % 60}초 ({record.totalTurns}턴)
                        </td>
                        <td className="py-3 px-4 font-mono tabular-nums whitespace-nowrap">
                          {record.report.totalScore >= 70 ? (
                            <span className="font-bold text-primary">{record.report.totalScore}점</span>
                          ) : record.report.totalScore > 0 ? (
                            <span className="font-medium text-foreground">{record.report.totalScore}점</span>
                          ) : (
                            <span className="text-muted-foreground">0점</span>
                          )}
                        </td>
                        <td className="py-3 px-4 font-mono tabular-nums whitespace-nowrap">
                          {record.report.paralegalCard ? (
                            record.report.paralegalCard.handoffScore >= 50 ? (
                              <span className="font-bold text-primary">{record.report.paralegalCard.handoffScore}점</span>
                            ) : record.report.paralegalCard.handoffScore > 0 ? (
                              <span className="font-medium text-foreground">{record.report.paralegalCard.handoffScore}점</span>
                            ) : (
                              <span className="text-muted-foreground">0점</span>
                            )
                          ) : (
                            <span className="text-muted-foreground">-</span>
                          )}
                        </td>
                        <td className="py-3 px-4 whitespace-nowrap">
                          {record.adminFeedback ? (
                            <span className={`px-2 py-0.5 rounded font-black text-xs ${
                              record.adminFeedback.grade === 'S' ? 'bg-primary/20 text-primary border border-primary/30' :
                              record.adminFeedback.grade === 'A' ? 'bg-emerald-500/20 text-emerald-400 border border-emerald-500/30' :
                              record.adminFeedback.grade === 'B' ? 'bg-blue-500/20 text-blue-400 border border-blue-500/30' :
                              record.adminFeedback.grade === 'C' ? 'bg-amber-500/20 text-amber-400 border border-amber-500/30' :
                              'bg-destructive/20 text-destructive border border-destructive/30'
                            }`}>
                              {record.adminFeedback.grade}등급
                            </span>
                          ) : (
                            <span className="text-muted-foreground text-2xs font-medium px-2 py-0.5 rounded bg-muted/60 border border-border/80">미평가</span>
                          )}
                        </td>
                        <td className="py-3 px-4 text-right whitespace-nowrap">
                          <button
                            onClick={() => {
                              setSelectedAdminSession(record);
                              setCurrentReport(record.report);
                              setCurrentSessionRecord(record);
                              setShowModal(true);
                            }}
                            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors cursor-pointer shadow-2xs ${
                              record.adminFeedback
                                ? 'bg-muted/60 hover:bg-muted text-muted-foreground hover:text-foreground border border-border'
                                : 'bg-primary/10 hover:bg-primary/20 text-primary border border-primary/25'
                            }`}
                          >
                            {record.adminFeedback ? '코칭 리포트 열람' : '✍️ 피드백 작성'}
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {/* 상담역량 평가시험(300제) 결과 — 관리자 전용 */}
            {!isAgent && (
              <ExamResultsAdminPanel
                canViewAll={canViewAll}
                myTeam={myTeam}
                teamFilter={selectedTeamFilter}
              />
            )}
          </div>
        )
      ) : activeTab === 'education' ? (
        <EducationHubTab initialSubView={educationSubView} />
      ) : activeTab === 'onboarding' ? (
        <OnboardingPipelineTab onNavigateTab={handleOnboardingNavigate} />
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          {/* Left Column (4 Cols): Scenario Pickers */}
          <div className="lg:col-span-4 space-y-3">
            {activeTab === 'clinic' && (
              /* 🎯 취약 유형별 타깃 훈련 (아웃바운드 6대 vs 인바운드 광고신청 6대 분기) */
              <div className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <h2 className="text-sm font-bold text-gray-800 dark:text-gray-200 flex items-center gap-1.5">
                    {trainingMode === 'inbound_lead' ? (
                      <>
                        <Sparkles className="w-4 h-4 text-purple-600" />
                        <span>광고신청 인바운드리드 6대 유형</span>
                      </>
                    ) : (
                      <>
                        <Target className="w-4 h-4 text-purple-600" />
                        <span>콜드콜 취약 유형 타깃 훈련 (6개 모듈)</span>
                      </>
                    )}
                  </h2>
                  <span className={`text-xs px-2 py-0.5 rounded-full font-semibold ${
                    trainingMode === 'inbound_lead'
                      ? 'bg-primary/10 text-primary border border-primary/20'
                      : 'bg-muted text-muted-foreground border border-border'
                  }`}>
                    {trainingMode === 'inbound_lead' ? '광고 DB 신청건' : '콜드콜 발신건'}
                  </span>
                </div>
                <p className="text-xs text-muted-foreground">
                  {trainingMode === 'inbound_lead'
                    ? '인터넷·SNS 광고를 보고 자가진단 신청서를 제출한 고객의 6대 핵심 심리 유형입니다.'
                    : '신입 상담원이 가장 버벅대는 6대 콜드콜 상황을 골라 즉각 실전 연습을 진행합니다.'}
                </p>

                <div className="space-y-2">
                  {trainingMode === 'inbound_lead'
                    ? INBOUND_CATEGORIES.map(cat => {
                        const isSelected = selectedPersona.category === (cat.id as any);
                        return (
                          <div
                            key={cat.id}
                            onClick={() => handleSelectInboundCategory(cat.id)}
                            className={`p-3.5 rounded-xl border text-xs cursor-pointer transition-all ${
                              isSelected
                                ? 'bg-primary/10 border-primary/40 shadow-xs ring-1 ring-primary/20 text-foreground'
                                : 'bg-card border-border hover:bg-muted/50 text-foreground'
                            }`}
                          >
                            <div className="flex items-center justify-between mb-1">
                              <span className="font-bold text-foreground flex items-center gap-1.5">
                                {cat.badge} {cat.title}
                              </span>
                            </div>
                            <p className="text-xs text-primary font-medium mb-1">
                              {cat.subtitle}
                            </p>
                            <p className="text-xs text-muted-foreground leading-snug line-clamp-2">
                              🎯 <strong>골든룰:</strong> {cat.coreGoal}
                            </p>
                          </div>
                        );
                      })
                    : WEAKNESS_CATEGORIES.map(cat => {
                        const isSelected = selectedPersona.category === cat.id;
                        return (
                          <div
                            key={cat.id}
                            onClick={() => handleSelectCategory(cat.id)}
                            className={`p-3.5 rounded-xl border text-xs cursor-pointer transition-all ${
                              isSelected
                                ? 'bg-primary/10 border-primary/40 shadow-xs ring-1 ring-primary/20 text-foreground'
                                : 'bg-card border-border hover:bg-muted/50 text-foreground'
                            }`}
                          >
                            <div className="flex items-center justify-between mb-1">
                              <span className="font-bold text-foreground flex items-center gap-1.5">
                                {cat.badge} {cat.title}
                              </span>
                            </div>
                            <p className="text-xs text-foreground font-medium mb-1">
                              {cat.subtitle}
                            </p>
                            <p className="text-xs text-muted-foreground leading-snug line-clamp-2">
                              🎯 <strong>목표:</strong> {cat.coreGoal}
                            </p>
                          </div>
                        );
                      })}
                </div>
              </div>
            )}

            {activeTab === 'random' && (
              /* 🎲 실전 텔레그램 접수 DB 기반 무한 AI 고객 생성 뷰 */
              <div className="p-4 rounded-xl bg-card border border-border shadow-xs space-y-3">
                <div className="flex items-center justify-between">
                  <h2 className="text-sm font-bold text-foreground flex items-center gap-1.5">
                    <Dice5 className="w-4 h-4 text-primary" strokeWidth={1.75} />
                    실전 텔레그램 접수 기반 무한 고객 엔진
                  </h2>
                  <span className="text-xs px-2 py-0.5 rounded-full bg-primary/10 text-primary border border-primary/20 font-mono font-semibold">
                    487건 실전 DB
                  </span>
                </div>
                <p className="text-xs text-muted-foreground leading-relaxed">
                  실제 접수된 직업, 채무, 주거, 부양가족, 특이상황과 2026 회생·파산 법률 알고리즘을 결합하여 매번 완전히 새로운 실전 고객을 즉시 소환합니다.
                </p>

                {/* 테마 선택 칩 */}
                <div className="space-y-1.5 pt-1">
                  <div className="text-xs font-semibold text-foreground flex items-center justify-between">
                    <span>🎯 집중 연습 테마 선택</span>
                    <span className="text-xs font-normal text-muted-foreground">클릭 즉시 소환</span>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {INFINITE_THEMES.map(t => {
                      const isThemeActive = selectedThemeId === t.id;
                      return (
                        <button
                          key={t.id}
                          type="button"
                          onClick={() => handleGenerateRandom(t.id)}
                          className={`px-2.5 py-1 rounded-lg text-xs font-medium transition-all ${
                            isThemeActive
                              ? 'bg-primary text-primary-foreground font-semibold shadow-xs'
                              : 'bg-muted/60 text-muted-foreground hover:text-foreground border border-border'
                          }`}
                        >
                          {t.badge}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* 모의 상담 모드 토글 (실전 블라인드 vs 학습 가이드) */}
                <div className="flex items-center justify-between p-2 rounded-xl bg-muted/40 border border-border text-xs">
                  <span className="font-semibold text-foreground flex items-center gap-1">
                    모의 통화 모드:
                  </span>
                  <div className="flex items-center gap-1 bg-card p-0.5 rounded-lg border border-border">
                    <button
                      type="button"
                      onClick={() => {
                        setIsBlindMode(true);
                        setShowCheatSheet(false);
                      }}
                      className={`px-2.5 py-1 rounded-md text-xs font-semibold flex items-center gap-1 transition-all ${
                        isBlindMode
                          ? 'bg-primary text-primary-foreground shadow-xs'
                          : 'text-muted-foreground hover:text-foreground'
                      }`}
                    >
                      <Lock className="w-3 h-3" />
                      실전 블라인드
                    </button>
                    <button
                      type="button"
                      onClick={() => setIsBlindMode(false)}
                      className={`px-2.5 py-1 rounded-md text-xs font-semibold flex items-center gap-1 transition-all ${
                        !isBlindMode
                          ? 'bg-primary text-primary-foreground shadow-xs'
                          : 'text-muted-foreground hover:text-foreground'
                      }`}
                    >
                      <Eye className="w-3 h-3" />
                      학습 가이드
                    </button>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => handleGenerateRandom()}
                  className="w-full py-2.5 px-4 rounded-xl text-xs font-semibold text-primary-foreground bg-primary hover:bg-primary/90 shadow-xs flex items-center justify-center gap-2 transition-all active:scale-[0.98]"
                >
                  <Dice5 className="w-4 h-4" />
                  🎲 새로운 실전 고객 1초 소환하기
                </button>

                {/* 현재 생성된 고객 상세 카드 */}
                {(() => {
                  const isRevealed = !isBlindMode || callState === 'ended' || showCheatSheet;

                  return (
                    <div className="p-3.5 rounded-xl bg-card border border-border text-xs space-y-2 shadow-xs">
                      <div className="flex items-center justify-between">
                        <span className="font-semibold text-foreground text-sm">
                          {selectedPersona.customerName} ({selectedPersona.age}세, {selectedPersona.speechOptions.gender === 'female' ? '여성' : '남성'})
                        </span>
                        <span className={`text-xs px-2 py-0.5 rounded-md font-semibold ${isRevealed ? 'bg-primary/10 text-primary border border-primary/20' : 'bg-primary text-primary-foreground animate-pulse'}`}>
                          {isRevealed ? selectedPersona.badge : '🎯 실전 접수 인입'}
                        </span>
                      </div>

                      {/* 1안 Edge-TTS 24kHz 초고음질 성대 매칭 정보 */}
                      <div className="flex items-center justify-between text-[10.5px] text-indigo-700 dark:text-indigo-300 bg-indigo-50 dark:bg-indigo-950/60 px-2 py-1.5 rounded-md border border-indigo-200 dark:border-indigo-800/60 font-medium">
                        <div className="flex items-center gap-1.5 truncate">
                          <span className="w-1.5 h-1.5 rounded-full bg-indigo-500 animate-pulse shrink-0" />
                          <span className="truncate">
                            🎙️ <strong>{selectedPersona.speechOptions.characterVoiceId ? `[${selectedPersona.speechOptions.characterVoiceId} ${selectedPersona.speechOptions.characterVoiceName || ''}]` : '1안 실전'}</strong> {
                              selectedPersona.speechOptions.gender === 'female'
                                ? '선희 성우'
                                : selectedPersona.age < 40
                                ? '현수 성우'
                                : '인준 성우'
                            } ({selectedPersona.speechOptions.rate?.toFixed(2) || '1.00'}x, {selectedPersona.speechOptions.neuralPitch || '표준'})
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => setShowVoice60Modal(true)}
                          className="ml-2 px-1.5 py-0.5 rounded bg-indigo-600 hover:bg-indigo-700 text-white text-[9.5px] font-bold shrink-0 transition-all shadow-2xs"
                        >
                          🎭 목소리 변경
                        </button>
                      </div>

                      {/* 고객 고유 현실 말버릇/말투 뉘앙스 */}
                      {selectedPersona.speechHabitName && (
                        <div className="flex items-center gap-1.5 text-[10.5px] text-slate-700 dark:text-slate-300 bg-slate-100 dark:bg-slate-900/60 px-2.5 py-1 rounded-md border border-slate-200 dark:border-slate-800 font-medium">
                          <span className="w-1.5 h-1.5 rounded-full bg-slate-500 shrink-0" />
                          <span className="truncate">
                            🗣️ <strong>말투 특징:</strong> {selectedPersona.speechHabitName} {selectedPersona.speechHabitDesc ? `("${selectedPersona.speechHabitDesc}")` : ''}
                          </span>
                        </div>
                      )}

                      {/* 1. 실전 블라인드 모드 (통화 전/중 - 정답 가림) */}
                      {!isRevealed ? (
                        <div className="space-y-2">
                          <div className="p-2.5 rounded-lg bg-white/80 dark:bg-gray-900/80 border border-blue-200/70 dark:border-blue-900/70 text-xs space-y-1">
                            <div className="flex items-center justify-between text-gray-500 dark:text-gray-400">
                              <span>📋 <strong>접수 경로:</strong> {selectedPersona.outboundChannelType === 'cold_db' ? '📞 1~2년 전 금융정보 동의 (Cold DB)' : '온라인 무료 진단 신청 인입'}</span>
                              <span className="font-mono text-xs">{selectedPersona.phone}</span>
                            </div>
                            <div className="text-gray-700 dark:text-gray-200">
                              💬 <strong>접수 메모:</strong> {selectedPersona.outboundChannelType === 'cold_db' ? '"과거 마케팅 동의 고객 (갑작스러운 수신에 당황/출처의심 가능성 높음)"' : '"채무 조정 및 개인회생/파산 가능 여부 확인 요청 (빠른 통화 원함)"'}
                            </div>
                          </div>

                          <div className="p-3 rounded-xl bg-white/70 dark:bg-gray-900/60 border border-dashed border-indigo-300 dark:border-indigo-800 space-y-2 text-xs">
                            <div className="text-xs font-extrabold text-indigo-700 dark:text-indigo-300 flex items-center justify-between">
                              <span className="flex items-center gap-1">
                                <Lock className="w-3 h-3" />
                                실전 문진 대상 (통화로 직접 파악 필요)
                              </span>
                              <span className="text-xs px-1.5 py-0.5 rounded bg-indigo-100 dark:bg-indigo-950 text-indigo-800 dark:text-indigo-200 font-bold">
                                정답 가림
                              </span>
                            </div>

                            <div className="space-y-1 text-gray-600 dark:text-gray-300">
                              <div className="flex items-center justify-between p-1.5 rounded bg-gray-50/70 dark:bg-gray-800/40 border border-gray-100 dark:border-gray-800">
                                <span>💼 <strong>직업 및 소득:</strong></span>
                                <span className="text-indigo-600 dark:text-indigo-400 font-bold">❓ 질문하여 파악 필요</span>
                              </div>
                              <div className="flex items-center justify-between p-1.5 rounded bg-gray-50/70 dark:bg-gray-800/40 border border-gray-100 dark:border-gray-800">
                                <span>💳 <strong>채무 현황 및 사연:</strong></span>
                                <span className="text-indigo-600 dark:text-indigo-400 font-bold">❓ 질문하여 파악 필요</span>
                              </div>
                              <div className="flex items-center justify-between p-1.5 rounded bg-gray-50/70 dark:bg-gray-800/40 border border-gray-100 dark:border-gray-800">
                                <span>🏠 <strong>주거 및 재산:</strong></span>
                                <span className="text-indigo-600 dark:text-indigo-400 font-bold">❓ 질문하여 파악 필요</span>
                              </div>
                              <div className="flex items-center justify-between p-1.5 rounded bg-gray-50/70 dark:bg-gray-800/40 border border-gray-100 dark:border-gray-800">
                                <span>⚖️ <strong>회생 vs 파산 적격:</strong></span>
                                <span className="text-indigo-600 dark:text-indigo-400 font-bold">❓ 문진 후 스스로 판단</span>
                              </div>
                            </div>

                            <div className="pt-1.5 border-t border-indigo-100 dark:border-indigo-950 flex items-center justify-between text-xs">
                              <span className="text-gray-500 dark:text-gray-400">💡 통화 종료 시 실제 정답이 전격 공개됩니다</span>
                              <button
                                type="button"
                                onClick={() => setShowCheatSheet(true)}
                                className="text-indigo-600 dark:text-indigo-400 hover:underline flex items-center gap-0.5 font-bold"
                              >
                                <Eye className="w-3 h-3" />
                                정답 엿보기
                              </button>
                            </div>
                          </div>

                          <div className="text-xs text-blue-700 dark:text-blue-300 pt-0.5 font-semibold">
                            🎯 <strong>훈련 목표:</strong> 7대 필수 문진을 완료하여 적격 여부(회생 vs 파산)를 진단하고 수석 사무장 상담으로 인계하기
                          </div>
                        </div>
                      ) : (
                        /* 2. 정답 공개 모드 (통화 종료 후 or 학습 가이드 모드 or 엿보기) */
                        <div className="space-y-2">
                          {callState === 'ended' && (
                            <div className="p-2.5 rounded-lg bg-primary/10 border border-primary/20 text-primary font-semibold text-xs flex items-center justify-between shadow-xs">
                              <span className="flex items-center gap-1">
                                🎉 실제 고객 숨겨진 정답 (Ground Truth) 전격 공개!
                              </span>
                              <span className="text-xs px-1.5 py-0.5 rounded bg-primary/20 font-medium">
                                문진 대조 채점
                              </span>
                            </div>
                          )}

                          {showCheatSheet && callState !== 'ended' && (
                            <div className="p-2 rounded-lg bg-muted/40 border border-border text-xs text-foreground flex items-center justify-between">
                              <span>👁️ <strong>정답 엿보기 활성화 중</strong> (신입 가이드 모드)</span>
                              <button
                                type="button"
                                onClick={() => setShowCheatSheet(false)}
                                className="text-primary font-semibold hover:underline flex items-center gap-0.5"
                              >
                                <EyeOff className="w-3 h-3" /> 다시 가리기
                              </button>
                            </div>
                          )}

                          <div className="grid grid-cols-1 gap-1 text-xs text-muted-foreground">
                            <div>💼 <strong className="text-foreground">직업/소득:</strong> {selectedPersona.job} ({selectedPersona.salary})</div>
                            <div>💳 <strong className="text-foreground">채무 현황:</strong> {selectedPersona.debtSummary}</div>
                            <div>🏠 <strong className="text-foreground">주거/재산:</strong> {selectedPersona.housing}</div>
                            <div className="text-muted-foreground pt-1 border-t border-border">
                              📖 <strong className="text-foreground">배경 사연:</strong> {selectedPersona.scenarioDescription}
                            </div>
                          </div>

                          {/* 🎯 1차 추천 법률 제도 후킹 멘트 */}
                          {selectedPersona.groundTruth?.recommendedLegalHook && (
                            <div className="mt-2 p-2.5 rounded-lg bg-card border border-border text-xs text-foreground shadow-xs">
                              <div className="font-semibold flex items-center justify-between text-foreground mb-1">
                                <span className="flex items-center gap-1">
                                  🎯 <strong>1차 추천 법률 후킹</strong>
                                </span>
                                <span className="text-xs px-2 py-0.5 rounded-md bg-primary/10 text-primary border border-primary/20 font-medium">
                                  분쟁 위험 0% 실무준칙
                                </span>
                              </div>
                              <div className="font-medium text-xs leading-relaxed text-foreground bg-muted/40 p-2 rounded-lg border border-border">
                                {selectedPersona.groundTruth.recommendedLegalHook}
                              </div>
                            </div>
                          )}

                          {/* 실전 녹취 기반 추천 방어 화법 배너 */}
                          {selectedPersona.recommendedDefenseScript && (
                            <div className="p-2.5 rounded-lg bg-card border border-border text-xs space-y-1.5 shadow-xs">
                              <div className="flex items-center justify-between text-foreground font-semibold text-xs">
                                <span className="flex items-center gap-1">
                                  <Lightbulb className="w-3.5 h-3.5 text-primary" />
                                  🛡️ 실전 통화 검증 방어 화법 (녹취 274건 분석)
                                </span>
                                <span className="px-1.5 py-0.5 rounded-md bg-muted text-muted-foreground border border-border font-medium text-[11px]">
                                  {selectedPersona.behaviorType === 'cold_skeptic' ? '출처추궁 돌파' : selectedPersona.behaviorType === 'storyteller' ? '공감 후 전환' : selectedPersona.behaviorType === 'rapid_inquirer' ? '역질문 방어' : '완충 브릿지'}
                                </span>
                              </div>
                              {selectedPersona.objectionFocus && (
                                <div className="text-xs text-muted-foreground">
                                  • 고객 핵심 질문/의문: <strong className="text-foreground">"{selectedPersona.objectionFocus}"</strong>
                                </div>
                              )}
                              <div className="font-medium text-xs leading-relaxed text-foreground bg-muted/40 p-2 rounded-lg border border-border">
                                💬 "{selectedPersona.recommendedDefenseScript}"
                              </div>
                            </div>
                          )}

                          {/* 결론 요구 고객 대응용 1차 가심사 가이드 (필요 시에만 펼침) */}
                          {selectedPersona.groundTruth && (
                            <div className="mt-2 pt-2 border-t border-blue-200 dark:border-blue-800/60">
                              <button
                                type="button"
                                onClick={() => setShowGroundTruth(!showGroundTruth)}
                                className="w-full flex items-center justify-between text-xs font-bold text-indigo-700 dark:text-indigo-300 hover:underline"
                              >
                                <span className="flex items-center gap-1">
                                  💡 결론 요구 고객 대응용 가심사 가이드
                                </span>
                                <span className="text-xs px-2 py-0.5 rounded bg-indigo-100 dark:bg-indigo-900/60 font-semibold">
                                  {showGroundTruth ? '▲ 접기' : '▼ 필요시 열기'}
                                </span>
                              </button>

                              {showGroundTruth && (
                                <div className="mt-2 p-2.5 rounded-lg bg-white dark:bg-gray-900 border border-indigo-200 dark:border-indigo-900 text-xs space-y-1.5">
                                  <div className="p-1.5 rounded bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-900 text-xs text-amber-800 dark:text-amber-200 leading-tight">
                                    ⚠️ <strong>1차 상담 주의:</strong> 확정 금액을 단정하면 2차 상담 시 민원이 발생합니다. "단순 가계산 범위"로만 완충하고 수석 사무장 정밀 상담으로 인계하세요.
                                  </div>
                                  <div className="flex items-center justify-between">
                                    <span className="font-bold text-gray-900 dark:text-white">신청 적격 판정:</span>
                                    <span className="px-1.5 py-0.5 rounded font-black text-xs bg-indigo-100 text-indigo-800 dark:bg-indigo-950 dark:text-indigo-200">
                                      {selectedPersona.groundTruth.suitability}
                                    </span>
                                  </div>
                                  <div className="text-gray-600 dark:text-gray-300 text-xs">
                                    {selectedPersona.groundTruth.suitabilityReason}
                                  </div>
                                  <div className="grid grid-cols-2 gap-1 pt-1 text-xs">
                                    <div>• 인정 생계비: <strong>{selectedPersona.groundTruth.recognizedLivingCost.toLocaleString()}원</strong></div>
                                    <div>• 예상 월 변제: <strong>{selectedPersona.groundTruth.expectedMonthlyPayment.toLocaleString()}원</strong></div>
                                    <div>• 변제 기간: <strong>{selectedPersona.groundTruth.expectedRepaymentPeriod}개월</strong></div>
                                    <div>• 예상 탕감률: <strong>약 {selectedPersona.groundTruth.estimatedForgivenessRate}%</strong></div>
                                  </div>
                                  <div className="text-xs text-gray-500 dark:text-gray-400 pt-1 border-t border-gray-100 dark:border-gray-800">
                                    🏛️ {selectedPersona.groundTruth.courtRuleNote}
                                  </div>
                                </div>
                              )}
                            </div>
                          )}

                          <div className="text-xs text-blue-700 dark:text-blue-300 pt-1 font-semibold">
                            🎯 <strong>훈련 목표:</strong> {selectedPersona.trainingGoal}
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })()}
              </div>
            )}

            {activeTab === 'standard' && (
              /* 📋 기본 4단계 정규 코스 뷰 */
              <div className="space-y-2.5">
                <h2 className="text-sm font-bold text-gray-800 dark:text-gray-200 flex items-center justify-between">
                  <span>기본 4단계 정규 코스</span>
                  <span className="text-xs font-normal text-gray-500">Lv.1 ~ Lv.4</span>
                </h2>

                <div className="space-y-2.5">
                  {TRAINING_PERSONAS.map(persona => {
                    const isSelected = selectedPersona.id === persona.id;
                    return (
                      <div
                        key={persona.id}
                        onClick={() => {
                          setSelectedPersona(persona);
                          setMessages([]);
                        }}
                        className={`p-3.5 rounded-xl border text-xs cursor-pointer transition-all ${
                          isSelected
                            ? 'bg-primary/10 border-primary shadow-2xs ring-1 ring-primary/40'
                            : 'bg-card border-border hover:border-primary/40'
                        }`}
                      >
                        <div className="flex items-center justify-between mb-1">
                          <span className="font-bold text-foreground flex items-center gap-1.5">
                            {persona.badge}
                          </span>
                          <span className="text-2xs font-mono text-muted-foreground">
                            {persona.speechOptions.gender === 'female' ? '여성 성우' : '남성 성우'}
                          </span>
                        </div>
                        <p className="text-xs font-medium text-foreground mb-1">
                          {persona.title}
                        </p>
                        <p className="text-2xs text-muted-foreground leading-relaxed line-clamp-2">
                          {persona.scenarioDescription}
                        </p>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* 실전 음성 엔진 및 수화기 필터 설정 박스 */}
            <div className="p-3.5 rounded-xl bg-card border border-border space-y-2 text-xs shadow-xs">
              <div className="flex items-center justify-between font-semibold text-foreground">
                <span className="flex items-center gap-1.5">
                  <Volume2 className="w-3.5 h-3.5 text-primary" strokeWidth={1.75} />
                  실전 고객 성대 & 통화 음질
                </span>
                {colabUrl && (
                  <span className="text-xs px-2 py-0.5 rounded-full bg-primary/10 text-primary border border-primary/20 font-semibold flex items-center gap-1">
                    🎙️ 2안 CosyVoice 2 복제 음성
                  </span>
                )}
              </div>

              {/* Telephone Filter Toggle (상담원은 기본 ON 고정 숨김, 대표만 전사 설정 제어) */}
              {isOwner && (
                <div className="flex items-center justify-between text-muted-foreground pt-1.5 border-t border-border">
                  <div className="flex flex-col">
                    <span className="font-semibold text-xs flex items-center gap-1 text-foreground">
                      📞 전화 수화기 음질 필터 (대표 전용)
                    </span>
                    <span className="text-xs text-muted-foreground">전사 상담원에게 기본 적용 (300~3400Hz 모사)</span>
                  </div>
                  <button
                    onClick={async () => {
                      const next = !isPhoneFilterEnabled;
                      setIsPhoneFilterEnabled(next);
                      speechService.setUsePhoneFilter(next);
                      const currentCfg = getCompanyTrainingConfig();
                      await saveCompanyTrainingConfig({ ...currentCfg, usePhoneFilter: next });
                      setTrainingConfig(prev => ({ ...prev, usePhoneFilter: next }));
                    }}
                    className={`px-2 py-0.5 rounded text-xs font-semibold transition-all ${
                      isPhoneFilterEnabled
                        ? 'bg-primary text-primary-foreground shadow-xs'
                        : 'bg-muted text-muted-foreground border border-border'
                    }`}
                  >
                    {isPhoneFilterEnabled ? '전사 필터 ON' : '필터 OFF'}
                  </button>
                </div>
              )}

              {/* TTS Mute Toggle */}
              <div className="flex items-center justify-between text-muted-foreground pt-1.5 border-t border-border">
                <span>AI 음성 발화 (TTS)</span>
                <button
                  onClick={() => setIsTtsEnabled(!isTtsEnabled)}
                  className={`p-1 rounded-lg ${isTtsEnabled ? 'bg-primary/10 text-primary border border-primary/20' : 'bg-muted text-muted-foreground'}`}
                >
                  {isTtsEnabled ? <Volume2 className="w-4 h-4" /> : <VolumeX className="w-4 h-4" />}
                </button>
              </div>

              {/* 고객 성향별 자동 말속도 안내 */}
              <div className="flex items-center justify-between text-muted-foreground pt-1.5 border-t border-border">
                <div className="flex flex-col">
                  <span className="font-semibold text-xs flex items-center gap-1 text-foreground">
                    ⏱️ 고객 말속도 (성향 맞춤 자동)
                  </span>
                  <span className="text-xs text-muted-foreground">
                    고객의 나이·성향에 따라 실전 호흡이 자동 결정됩니다
                  </span>
                </div>
                <span className="px-2 py-0.5 rounded text-xs font-semibold font-mono bg-muted text-foreground border border-border">
                  {(selectedPersona.speechOptions?.rate ?? 1.0).toFixed(2)}x {
                    (selectedPersona.speechOptions?.rate ?? 1.0) < 0.95 ? '(느긋/묵직)' :
                    (selectedPersona.speechOptions?.rate ?? 1.0) > 1.05 ? '(급함/재촉)' : '(표준 호흡)'
                  }
                </span>
              </div>

              {/* 60인 실전 자연 음성 분신술 퀵 셀렉터 버튼 */}
              <div className="pt-1.5 border-t border-gray-200 dark:border-gray-700">
                <button
                  type="button"
                  onClick={() => setShowVoice60Modal(true)}
                  className="w-full py-2 px-3 rounded-lg bg-indigo-50 hover:bg-indigo-100 dark:bg-indigo-950/60 dark:hover:bg-indigo-900/60 border border-indigo-200 dark:border-indigo-800 text-indigo-700 dark:text-indigo-300 font-bold text-xs flex items-center justify-between transition-all"
                >
                  <span className="flex items-center gap-1.5">
                    <Sparkles className="w-3.5 h-3.5 text-indigo-500" />
                    🎭 60인 실전 자연 음성 선택 (분신술)
                  </span>
                  <span className="px-1.5 py-0.5 rounded text-xs bg-indigo-600 text-white font-semibold">
                    {selectedPersona.speechOptions.characterVoiceId ? `${selectedPersona.speechOptions.characterVoiceId} 적용중` : '60명 풀 열기'}
                  </span>
                </button>
              </div>

              {/* Voice Preview Button */}
              <button
                type="button"
                onClick={async () => {
                  const sampleText = selectedPersona.initialMessage;
                  const sampleEmotion = speechService.detectEmotion(sampleText);
                  const calcPitch = getCalculatedPitch(selectedPersona.speechOptions.pitch);
                  const result = await speechService.speak(sampleText, {
                    ...selectedPersona.speechOptions,
                    rate: selectedPersona.speechOptions?.rate ?? 1.0,
                    pitch: calcPitch,
                    emotion: sampleEmotion,
                  });
                  if (result.engine === 'neural') {
                    showToast(`✨ [${result.voiceName}] ${selectedPersona.customerName} 24kHz 초고음질 성우 발화 완료!`, 'success');
                  } else {
                    showToast(`⚠️ [${result.voiceName} (브라우저 임시 백업)] ${selectedPersona.customerName} 발화 완료 (새로고침 시 1안 초고음질 성우 적용)`, 'warning');
                  }
                }}
                className="w-full py-2 px-3 rounded-lg bg-primary hover:bg-primary/90 text-primary-foreground font-semibold text-xs flex items-center justify-center gap-1.5 transition-all shadow-xs"
              >
                <Volume2 className="w-3.5 h-3.5" />
                🔊 {selectedPersona.speechOptions.characterVoiceId ? `[${selectedPersona.speechOptions.characterVoiceId}] ` : ''}{selectedPersona.customerName} ({selectedPersona.speechOptions.gender === 'female' ? '선희 성우' : selectedPersona.age < 40 ? '현수 성우' : '인준 성우'}) 1초 미리듣기
              </button>
            </div>
          </div>

          {/* Right Column (8 Cols): Mock Call Studio + Paralegal Live Handoff Panel */}
          <div className="lg:col-span-8 space-y-4">
            {/* 📋 고객 온라인 상담신청서 프리뷰 카드 (광고신청 인바운드 리드 모드 전용) */}
            {trainingMode === 'inbound_lead' && selectedPersona.leadContext && (
              <div className="p-4 rounded-xl bg-card border border-border shadow-xs space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2.5">
                  <div className="flex items-center gap-2">
                    <span className="px-2.5 py-1 rounded-md bg-primary/10 text-primary border border-primary/20 text-xs font-semibold flex items-center gap-1.5">
                      <FileText className="w-3.5 h-3.5" />
                      온라인 광고 상담신청서 접수건
                    </span>
                    <span className={`text-xs px-2 py-0.5 rounded-md font-semibold border ${selectedPersona.leadContext.channelBadgeColor}`}>
                      {selectedPersona.leadContext.channelLabel}
                    </span>
                  </div>
                  <span className="text-xs text-muted-foreground font-medium flex items-center gap-1">
                    <Clock className="w-3.5 h-3.5" />
                    접수 시각: {selectedPersona.leadContext.appliedAt}
                  </span>
                </div>

                {/* 신청서 팩트 4-Grid */}
                <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-2.5 text-xs">
                  <div className="p-2.5 rounded-lg bg-muted/40 border border-border">
                    <span className="text-xs text-muted-foreground block font-medium">유입 캠페인</span>
                    <span className="font-semibold text-foreground text-xs truncate block" title={selectedPersona.leadContext.campaignName}>
                      {selectedPersona.leadContext.campaignName}
                    </span>
                  </div>
                  <div className="p-2.5 rounded-lg bg-muted/40 border border-border">
                    <span className="text-xs text-gray-500 dark:text-gray-400 block font-medium">고객 입력 채무</span>
                    <span className="font-bold text-rose-600 dark:text-rose-400 text-xs block">
                      {selectedPersona.leadContext.declaredDebt}
                    </span>
                  </div>
                  <div className="p-2.5 rounded-xl bg-muted/40 border border-border">
                    <span className="text-xs text-muted-foreground block font-medium">연체 상태</span>
                    <span className="font-bold text-amber-500 text-xs block">
                      {selectedPersona.leadContext.delinquencyStatus}
                    </span>
                  </div>
                  <div className="p-2.5 rounded-xl bg-muted/40 border border-border">
                    <span className="text-xs text-muted-foreground block font-medium">직업 및 소득</span>
                    <span className="font-bold text-foreground text-xs block">
                      {selectedPersona.leadContext.incomeAndJob}
                    </span>
                  </div>
                </div>

                {/* 고객 남김말 / 고민 메모 */}
                <div className="p-2.5 rounded-xl bg-muted/40 border border-border text-xs">
                  <span className="text-xs font-semibold text-primary flex items-center gap-1 mb-1">
                    💬 고객 작성 남김말
                  </span>
                  <p className="text-foreground text-xs font-medium italic">
                    "{selectedPersona.leadContext.inquiryNote}"
                  </p>
                </div>
              </div>
            )}

            {/* Active Call Header Controller */}
            <div className="p-4 rounded-xl bg-card border border-border shadow-xs flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className={`w-3 h-3 rounded-full ${
                  callState === 'connected' ? 'bg-primary animate-ping' :
                  callState === 'calling' ? 'bg-amber-500 animate-pulse' :
                  callState === 'evaluating' ? 'bg-primary animate-spin' :
                  'bg-muted'
                }`} />
                <div>
                  <div className="flex items-center gap-2">
                    <h3 className="text-base font-bold text-foreground">
                      {selectedPersona.customerName}
                    </h3>
                    <span className="text-xs text-muted-foreground font-mono">
                      {selectedPersona.phone}
                    </span>
                    <span className="text-xs px-2 py-0.5 rounded-md bg-purple-50 dark:bg-purple-900/30 text-purple-600 dark:text-purple-400 font-medium">
                      {(!isBlindMode || callState === 'ended' || showCheatSheet) ? selectedPersona.badge : '🎯 실전 인입 (블라인드)'}
                    </span>
                  </div>
                  <p className="text-xs text-gray-500 dark:text-gray-400 mt-0.5">
                    {callState === 'connected' ? (
                      <span className="text-emerald-600 dark:text-emerald-400 font-semibold flex items-center gap-1">
                        <Clock className="w-3.5 h-3.5" /> 통화 연결 중: {formatTime(callDuration)}
                      </span>
                    ) : callState === 'calling' ? (
                      <span className="text-amber-600 dark:text-amber-400 font-semibold flex items-center gap-1.5 animate-pulse">
                        <PhoneCall className="w-3.5 h-3.5 animate-bounce" /> 고객 스마트폰으로 전화 발신 중... (뚜르르르~ 🔔)
                      </span>
                    ) : callState === 'evaluating' ? (
                      <span className="text-purple-600 dark:text-purple-400 flex items-center gap-1">
                        <Sparkles className="w-3.5 h-3.5 animate-spin" /> AI 사무장 인계 문진 채점 및 리포트 작성 중...
                      </span>
                    ) : (
                      <span>통화 대기 상태 ({trainingMode === 'inbound_lead' ? '고객 신청서를 확인하신 후 발신 시작 버튼을 누르세요' : '아웃바운드 발신 시작 버튼을 누르세요'})</span>
                    )}
                  </p>
                </div>
              </div>

              {/* Call Action Buttons */}
              <div className="flex items-center gap-2 w-full sm:w-auto">
                {callState === 'idle' || callState === 'ended' ? (
                  <button
                    onClick={handleStartCall}
                    className="w-full sm:w-auto flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl text-xs font-semibold text-primary-foreground bg-primary hover:bg-primary/90 shadow-xs transition-all active:scale-[0.98]"
                  >
                    <PhoneCall className="w-4 h-4" />
                    {trainingMode === 'inbound_lead' ? '📞 신청 고객 발신 시작' : '📞 아웃바운드 발신 시작'}
                  </button>
                ) : callState === 'calling' ? (
                  <button
                    onClick={handleCancelCalling}
                    className="w-full sm:w-auto flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl text-xs font-semibold text-white bg-amber-500 hover:bg-amber-600 shadow-xs transition-all animate-pulse"
                  >
                    <PhoneOff className="w-4 h-4" />
                    발신 신호음 취소
                  </button>
                ) : callState === 'connected' ? (
                  <button
                    onClick={handleEndCall}
                    className="w-full sm:w-auto flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl text-xs font-semibold text-destructive-foreground bg-destructive hover:bg-destructive/90 shadow-xs transition-all active:scale-[0.98]"
                  >
                    <PhoneOff className="w-4 h-4" />
                    통화 종료 & 사무장 인계 채점
                  </button>
                ) : null}
              </div>
            </div>

            {/* 📱 모바일 전용 풀스크린 스마트폰 모의통화 HUD (통화 연결/발신 중일 때 몰입 모드) */}
            {(callState === 'calling' || callState === 'connected') && (
              <div className="fixed inset-0 z-50 md:hidden bg-background text-foreground flex flex-col animate-in fade-in duration-200">
                {/* 1. 상단 통화 정보 & 7대 문진 미니 칩 1줄 고정 */}
                <div className="p-4 bg-card border-b border-border space-y-3 shrink-0">
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className={`w-2.5 h-2.5 rounded-full shrink-0 ${callState === 'connected' ? 'bg-primary animate-ping' : 'bg-amber-500 animate-pulse'}`} />
                        <h3 className="text-base font-bold text-foreground truncate">{selectedPersona.customerName}</h3>
                      </div>
                      <p className="text-xs font-mono text-muted-foreground mt-0.5">
                        {callState === 'calling' ? '신호 연결 중... (뚜르르르~)' : `통화 중 · ${formatTime(callDuration)}`}
                      </p>
                    </div>
                    <span className="px-2.5 py-1 rounded-lg bg-primary/10 text-primary border border-primary/20 text-xs font-bold shrink-0">
                      {isCustomerSpeaking ? '🗣️ 고객 발화 중' : callState === 'connected' ? '🎙️ 내 차례' : '발신 중'}
                    </span>
                  </div>

                  {/* 7대 문진 미니 체크 칩 */}
                  <div className="flex flex-wrap gap-1.5">
                    {[
                      { k: 'job', label: '직업' },
                      { k: 'salary', label: '소득' },
                      { k: 'dependents', label: '부양가족' },
                      { k: 'housing', label: '주거' },
                      { k: 'debt', label: '채무액' },
                      { k: 'overdue', label: '연체' },
                      { k: 'history', label: '이력' },
                    ].map(({ k, label }) => {
                      const done = Boolean((liveChecklist as any)[k]);
                      return (
                        <span
                          key={k}
                          className={`px-2 py-0.5 rounded-md text-[11px] font-bold border ${
                            done
                              ? 'bg-primary text-primary-foreground border-primary'
                              : 'bg-muted/50 text-muted-foreground border-border'
                          }`}
                        >
                          {done ? `✓ ${label}` : label}
                        </span>
                      );
                    })}
                  </div>
                </div>

                {/* 2. 중앙 실시간 자막 (최근 대화 4줄) */}
                <div className="flex-1 overflow-y-auto p-4 space-y-2.5">
                  {messages.slice(-4).map((m) => (
                    <div
                      key={m.id}
                      className={`p-3 rounded-2xl text-xs leading-relaxed border ${
                        m.speaker === 'agent'
                          ? 'bg-primary/10 border-primary/20 text-foreground ml-6'
                          : 'bg-card border-border text-foreground mr-6'
                      }`}
                    >
                      <span className="block text-[10px] font-bold text-muted-foreground mb-1">
                        {m.speaker === 'agent' ? '나 (상담원)' : selectedPersona.customerName}
                      </span>
                      {m.text}
                    </div>
                  ))}
                  {interimText && (
                    <div className="p-2.5 rounded-xl bg-muted/50 border border-border text-xs text-muted-foreground italic ml-6">
                      🎙️ {interimText}...
                    </div>
                  )}
                </div>

                {/* 3. 하단 엄지존 컨트롤 */}
                <div className="p-4 bg-card border-t border-border grid grid-cols-2 gap-2.5 shrink-0">
                  {callState === 'connected' ? (
                    <>
                      <button
                        type="button"
                        onClick={() => toggleMicrophone()}
                        className={`py-3.5 px-3 rounded-xl text-xs font-bold border flex items-center justify-center gap-1.5 cursor-pointer ${
                          isMicActive
                            ? 'bg-muted text-foreground border-border'
                            : 'bg-amber-500 text-white border-amber-500'
                        }`}
                      >
                        {isMicActive ? <Mic className="w-4 h-4" /> : <MicOff className="w-4 h-4" />}
                        <span>{isMicActive ? '마이크 끄기' : '마이크 켜기'}</span>
                      </button>
                      <button
                        type="button"
                        onClick={handleEndCall}
                        className="py-3.5 px-3 rounded-xl text-xs font-bold bg-destructive text-destructive-foreground flex items-center justify-center gap-1.5 cursor-pointer"
                      >
                        <PhoneOff className="w-4 h-4" />
                        <span>통화 종료 · 채점</span>
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      onClick={handleCancelCalling}
                      className="col-span-2 py-3.5 px-4 rounded-xl text-xs font-bold bg-amber-500 text-white flex items-center justify-center gap-2 cursor-pointer"
                    >
                      <PhoneOff className="w-4 h-4" />
                      <span>발신 취소</span>
                    </button>
                  )}
                </div>
              </div>
            )}

            {/* Split Screen: Transcript / Live Paralegal Checklist & Sandbox */}
            <div className="grid grid-cols-1 md:grid-cols-12 gap-4">
              {/* Live Chat & Transcript (7 Cols) */}
              <div className="md:col-span-7 flex flex-col h-[520px] rounded-xl bg-card border border-border shadow-xs overflow-hidden">
                <div className="px-4 py-2.5 bg-muted/40 border-b border-border flex items-center justify-between text-xs">
                  <span className="font-semibold text-foreground flex items-center gap-1.5">
                    <PhoneCall className="w-3.5 h-3.5 text-primary" />
                    {trainingMode === 'inbound_lead' ? '실시간 상담신청 고객 통화 대화록' : '실시간 아웃바운드 통화 대화록'}
                  </span>
                  <div className="flex items-center gap-2">
                    {callState === 'connected' ? (
                      <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-primary/10 text-primary text-xs font-semibold border border-primary/20">
                        <span className="w-1.5 h-1.5 rounded-full bg-primary animate-pulse" />
                        실시간 통화 연결 중
                      </span>
                    ) : (
                      <span className="text-xs text-muted-foreground">
                        발신 대기 상태
                      </span>
                    )}
                  </div>
                </div>

                {/* 📢 아웃바운드 / 인바운드 상담신청 첫 인사 가이드 배너 */}
                {callState === 'connected' && (
                  <div className="px-3.5 py-2.5 bg-card border-b border-border flex flex-col gap-1.5 text-xs">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-1.5">
                        <span className="px-2 py-0.5 rounded-md bg-primary/10 text-primary border border-primary/20 text-xs font-semibold shrink-0">
                          {trainingMode === 'inbound_lead' ? '신청건 첫마디' : '첫마디 미션'}
                        </span>
                        <span className="text-xs font-semibold text-foreground">
                          {trainingMode === 'inbound_lead'
                            ? `[${trainingConfig.inbound?.companyName || '법무법인'}] 신청건 신속 리콜 오프닝`
                            : `[${trainingConfig.outbound?.orgName || '채무조정 지원센터'}] 표준 오프닝 가이드 (${trainingConfig.outbound?.roleTitle || '팀장'})`}
                        </span>
                      </div>
                      {(isOwner || trainingPerms.canManageConfig) && (
                        <button
                          onClick={() => setShowConfigModal(true)}
                          className="text-xs font-semibold text-primary hover:underline flex items-center gap-1"
                        >
                          <Settings className="w-3 h-3" /> 스크립트 설정
                        </button>
                      )}
                    </div>
                    <p className="text-xs text-blue-950 dark:text-blue-100 font-medium leading-relaxed bg-white/70 dark:bg-gray-900/60 p-2 rounded-lg border border-blue-100 dark:border-blue-900/50">
                      {trainingMode === 'inbound_lead' ? (
                        <>💬 "{interpolateOpeningScript(trainingConfig.inbound?.openingScript || '안녕하세요, {고객명} 고객님 맞으실까요? 방금 {인입채널}에서 신청 남겨주신 [{회사명} 개인회생 무료 자격진단] 건으로 신속히 도움드리고자 연락드렸습니다.', trainingConfig, (user as any)?.name || '상담원', selectedPersona.customerName, 'inbound_lead')}"</>
                      ) : (
                        <>💬 "{interpolateOpeningScript(trainingConfig.outbound?.openingScript || trainingConfig.standardOpening || '', trainingConfig, (user as any)?.name || '상담원', selectedPersona.customerName, 'cold_call')}"</>
                      )}
                    </p>
                  </div>
                )}

                {/* 💡 실시간 녹취 기반 스마트 방어 코칭 힌트 배너 */}
                {callState === 'connected' && selectedPersona.recommendedDefenseScript && (
                  <div className="px-3.5 py-2 bg-gradient-to-r from-amber-50/95 via-orange-50/90 to-yellow-50/95 dark:from-amber-950/40 dark:via-orange-950/30 dark:to-yellow-950/40 border-b border-amber-200 dark:border-amber-800/60 flex items-start justify-between gap-2 text-xs">
                    <div className="flex items-start gap-2 flex-1">
                      <Lightbulb className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                      <div className="flex-1 space-y-0.5">
                        <div className="flex items-center gap-2">
                          <span className="font-bold text-amber-900 dark:text-amber-200 text-xs">
                            💡 실전 추천 방어 화법 (녹취 검증)
                          </span>
                          <span className="text-xs px-1.5 py-0.2 rounded bg-amber-200/80 dark:bg-amber-900 text-amber-900 dark:text-amber-100 font-bold">
                            {selectedPersona.behaviorType === 'cold_skeptic' ? '출처추궁 돌파' : selectedPersona.behaviorType === 'storyteller' ? '공감 후 전환' : selectedPersona.behaviorType === 'rapid_inquirer' ? '질문 방어' : '완충 브릿지'}
                          </span>
                        </div>
                        <p className="text-xs text-amber-950 dark:text-amber-100 font-medium leading-relaxed">
                          💬 "{selectedPersona.recommendedDefenseScript}"
                        </p>
                      </div>
                    </div>
                  </div>
                )}

                {/* 🎙️ 실시간 통화 중 핸즈프리 자동 수신 배너 */}
                {callState === 'connected' && (
                  <div className={`px-3.5 py-2 border-b flex items-center justify-between text-xs transition-colors ${
                    isMicActive
                      ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-800 text-emerald-900 dark:text-emerald-200'
                      : 'bg-amber-50 dark:bg-amber-950/40 border-amber-200 dark:border-amber-800 text-amber-900 dark:text-amber-200'
                  }`}>
                    <div className="flex items-center gap-2">
                      {isMicActive ? (
                        <>
                          <span className="w-2 h-2 rounded-full bg-emerald-500 animate-ping" />
                          <span className="font-bold flex items-center gap-1.5">
                            <Mic className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                            실시간 자동 통화 모드
                          </span>
                          <span className="text-xs text-emerald-700 dark:text-emerald-300 hidden sm:inline">
                            (편하게 말씀하세요. 고객이 말하는 중에도 말씀하시면 즉시 듣고 반응합니다)
                          </span>
                        </>
                      ) : (
                        <>
                          <span className="w-2 h-2 rounded-full bg-amber-500" />
                          <span className="font-bold flex items-center gap-1.5">
                            <MicOff className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
                            마이크 꺼짐 (음소거)
                          </span>
                          <span className="text-xs text-amber-700 dark:text-amber-300 hidden sm:inline">
                            통화 중 음소거 상태입니다. 마이크를 켜시거나 키보드로 입력하세요.
                          </span>
                        </>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => toggleMicrophone()}
                      className={`px-2.5 py-1 rounded-lg text-xs font-bold transition-colors ${
                        isMicActive
                          ? 'bg-emerald-200 dark:bg-emerald-900 text-emerald-800 dark:text-emerald-100 hover:bg-emerald-300'
                          : 'bg-amber-200 dark:bg-amber-900 text-amber-800 dark:text-amber-100 hover:bg-amber-300'
                      }`}
                    >
                      {isMicActive ? '음소거' : '마이크 켜기'}
                    </button>
                  </div>
                )}

                {/* 🎙️ 통화 대기 중 마이크 사전 테스트 진행 배너 */}
                {callState === 'idle' && isMicTesting && (
                  <div className="px-3 py-2 bg-gradient-to-r from-blue-50 to-indigo-50 dark:from-blue-950/50 dark:to-indigo-950/50 border-b border-blue-200 dark:border-blue-800 flex items-center justify-between text-xs text-blue-900 dark:text-blue-200 animate-pulse">
                    <div className="flex items-center gap-2">
                      <Mic className="w-4 h-4 text-blue-600 animate-bounce" />
                      <span className="font-bold">🎙️ 마이크 사전 테스트 중:</span>
                      <span className="text-xs font-medium text-blue-800 dark:text-blue-200">
                        {micTestResult ? `인식 결과: "${micTestResult}"` : '마이크에 대고 "안녕하세요" 등을 말씀해보세요...'}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        speechService.stopListening();
                        setIsMicTesting(false);
                        setIsMicActive(false);
                      }}
                      className="px-2 py-0.5 rounded bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold"
                    >
                      테스트 완료
                    </button>
                  </div>
                )}

                {/* Chat Bubble Area */}
                <div className="flex-1 p-4 overflow-y-auto space-y-3">
                  {messages.length === 0 ? (
                    callState === 'calling' ? (
                      <div className="h-full flex flex-col items-center justify-center text-center p-6 text-amber-500 dark:text-amber-400 space-y-2">
                        <div className="relative">
                          <div className="w-16 h-16 rounded-full bg-amber-100 dark:bg-amber-950/60 flex items-center justify-center text-amber-600 animate-ping absolute inset-0 opacity-75" />
                          <div className="w-16 h-16 rounded-full bg-amber-500 text-white flex items-center justify-center shadow-lg relative">
                            <PhoneCall className="w-8 h-8 animate-bounce" />
                          </div>
                        </div>
                        <p className="text-sm font-bold text-gray-800 dark:text-gray-100 pt-2">
                          {selectedPersona.customerName} 고객님께 전화를 걸고 있습니다...
                        </p>
                        <p className="text-xs text-gray-500 dark:text-gray-400">
                          신호음(뚜르르르~)이 2회 울린 뒤 고객이 "여보세요"하며 전화를 받습니다.
                        </p>
                      </div>
                    ) : (
                      <div className="h-full flex flex-col items-center justify-center text-center p-6 text-gray-500 dark:text-gray-400">
                        <PhoneCall className="w-10 h-10 mb-2 stroke-1 text-gray-600 dark:text-gray-300 dark:text-gray-600" />
                        <p className="text-xs font-medium">아웃바운드 발신 시작 버튼을 누르면</p>
                        <p className="text-xs text-gray-500 mt-0.5">신호음이 울린 후 고객이 전화를 받습니다.</p>
                      </div>
                    )
                  ) : (
                    messages.map(msg => (
                      <div
                        key={msg.id}
                        className={`flex flex-col ${msg.speaker === 'agent' ? 'items-end' : 'items-start'}`}
                      >
                        <div className="flex items-center gap-1.5 mb-1 px-1">
                          <span className="text-xs font-semibold text-gray-500 dark:text-gray-400">
                            {msg.speaker === 'agent' ? '나 (상담원)' : `고객 (${selectedPersona.customerName})`}
                          </span>
                          {msg.speaker === 'customer' && msg.emotion && (
                            <span className={`inline-flex items-center gap-0.5 text-xs font-bold px-1.5 py-0.5 rounded-full ${
                              msg.emotion === 'angry'
                                ? 'bg-red-100 text-red-700 dark:bg-red-950/60 dark:text-red-300 border border-red-300 dark:border-red-800'
                                : msg.emotion === 'annoyed'
                                ? 'bg-amber-100 text-amber-700 dark:bg-amber-950/60 dark:text-amber-300 border border-amber-300 dark:border-amber-800'
                                : msg.emotion === 'anxious'
                                ? 'bg-purple-100 text-purple-700 dark:bg-purple-950/60 dark:text-purple-300 border border-purple-300 dark:border-purple-800'
                                : 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300 border border-emerald-300 dark:border-emerald-800'
                            }`}>
                              {msg.emotion === 'angry' && '😡 톤 대폭 상승 (화남)'}
                              {msg.emotion === 'annoyed' && '😒 톤 상승 (짜증/경계)'}
                              {msg.emotion === 'anxious' && '😰 초조/불안'}
                              {msg.emotion === 'calm' && '😌 차분/경청'}
                            </span>
                          )}
                          <span className="text-xs text-gray-500 dark:text-gray-400">{msg.timestamp}</span>
                        </div>
                        <div
                          className={`max-w-[85%] rounded-2xl px-3.5 py-2.5 text-xs leading-relaxed shadow-xs relative ${
                            msg.speaker === 'agent'
                              ? 'bg-blue-600 text-white rounded-br-xs'
                              : 'bg-gray-100 dark:bg-gray-700 text-gray-800 dark:text-gray-100 rounded-bl-xs'
                          }`}
                        >
                          {msg.text}
                          {msg.speaker === 'customer' && isTtsEnabled && (
                            <button
                              onClick={() => handleReplayCustomerMessage(msg.text, msg.emotion)}
                              className="ml-2 text-gray-500 dark:text-gray-400 hover:text-blue-500 inline-block align-middle"
                              title="다시 듣기 (재생 후 마이크 자동 재개)"
                            >
                              <Volume2 className="w-3.5 h-3.5 inline" />
                            </button>
                          )}
                        </div>
                      </div>
                    ))
                  )}

                  {/* Live Speech Interim Bubble (실시간 발화 자막) */}
                  {interimText && (
                    <div className="flex flex-col items-end">
                      <div className="flex items-center gap-1.5 mb-1">
                        <span className="text-xs text-blue-600 dark:text-blue-400 font-semibold animate-pulse flex items-center gap-1">
                          <span className="w-1.5 h-1.5 rounded-full bg-blue-500 animate-ping" />
                          🎙️ 상담원 말씀하시는 중...
                        </span>
                      </div>
                      <div className="max-w-[85%] rounded-2xl px-3.5 py-2.5 text-xs bg-blue-100/70 dark:bg-blue-900/40 text-blue-900 dark:text-blue-100 border border-blue-200 dark:border-blue-800 rounded-br-xs shadow-xs">
                        {interimText}
                      </div>
                    </div>
                  )}

                  {/* AI Thinking Animation */}
                  {isAiReplying && !isCustomerSpeaking && (
                    <div className="flex items-center gap-2 text-xs text-gray-500 dark:text-gray-400 italic py-1">
                      <Sparkles className="w-3.5 h-3.5 animate-spin text-purple-500" />
                      <span>고객이 답변하는 중...</span>
                    </div>
                  )}

                  {/* Customer Speaking Status Banner (고객 발화 중 상태 알림) */}
                  {isCustomerSpeaking && (
                    <div className="flex items-center gap-2 px-3.5 py-2 rounded-xl bg-purple-50 dark:bg-purple-950/40 border border-purple-200 dark:border-purple-800 text-purple-700 dark:text-purple-300 text-xs shadow-xs animate-pulse">
                      <Volume2 className="w-4 h-4 text-purple-600 dark:text-purple-400 shrink-0" />
                      <span className="font-bold">고객 말씀 중...</span>
                    </div>
                  )}

                  <div ref={messagesEndRef} />
                </div>

                {/* Bottom Input & Speech Controls */}
                <div className="p-2.5 bg-muted/40 border-t border-border flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => toggleMicrophone()}
                    disabled={callState === 'calling'}
                    className={`p-2.5 rounded-xl transition-all flex items-center justify-center shrink-0 cursor-pointer ${
                      callState === 'connected'
                        ? isMicActive
                          ? 'bg-destructive text-destructive-foreground shadow-md shadow-destructive/30 animate-pulse'
                          : 'bg-primary text-primary-foreground hover:bg-primary/90 shadow-2xs'
                        : isMicTesting
                        ? 'bg-amber-500 text-white shadow-md shadow-amber-500/30 animate-pulse'
                        : 'bg-card text-foreground border border-border hover:bg-muted hover:border-primary/40'
                    } disabled:opacity-40 disabled:cursor-not-allowed`}
                    title={
                      callState === 'connected'
                        ? isMicActive
                          ? '마이크 끄기 (음소거)'
                          : '마이크 켜기 (STT 음성 수신)'
                        : isMicTesting
                        ? '마이크 테스트 중단'
                        : '🎙️ 통화 전 마이크 사전 테스트 & 브라우저 권한 허용'
                    }
                  >
                    {callState === 'connected' ? (
                      isMicActive ? <Mic className="w-4 h-4" /> : <MicOff className="w-4 h-4" />
                    ) : (
                      <Mic className={`w-4 h-4 ${isMicTesting ? 'animate-bounce' : ''}`} />
                    )}
                  </button>

                  <input
                    type="text"
                    value={inputText}
                    onChange={e => setInputText(e.target.value)}
                    onKeyDown={e => {
                      if (e.key === 'Enter' && !e.shiftKey) {
                        e.preventDefault();
                        handleSendAgentMessage(inputText);
                      }
                    }}
                    placeholder={
                      callState === 'connected'
                        ? isCustomerSpeaking
                          ? '고객 발화 중... (끝나면 마이크가 자동으로 켜집니다)'
                          : isMicActive
                          ? '실시간 자동 통화 중... 편하게 말씀하세요 (키보드 직접 입력도 가능)'
                          : '마이크가 음소거 상태입니다. 마이크를 켜시거나 키보드로 입력하세요'
                        : isMicTesting
                        ? '🎙️ 마이크 테스트 진행 중... "안녕하세요" 말씀해보세요'
                        : '통화 시작 후 자동으로 실시간 대화가 진행됩니다'
                    }
                    disabled={callState !== 'connected' || isAiReplying}
                    className="flex-1 px-3 py-2 text-xs rounded-xl border border-input bg-background text-foreground focus:outline-none focus:ring-1 focus:ring-primary disabled:opacity-50"
                  />

                  <button
                    onClick={() => handleSendAgentMessage(inputText)}
                    disabled={!inputText.trim() || callState !== 'connected' || isAiReplying}
                    className="p-2.5 rounded-xl bg-primary hover:bg-primary/90 text-primary-foreground shadow-2xs disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
                  >
                    <Send className="w-4 h-4" />
                  </button>
                </div>
              </div>

              {/* Right Panel (5 Cols): Live Paralegal Checklist & Sandbox Memo */}
              <div className="md:col-span-5 flex flex-col h-[520px] rounded-xl bg-card border border-border shadow-xs overflow-hidden">
                <div className="px-4 py-2.5 bg-muted/40 border-b border-border text-xs font-semibold text-foreground flex items-center justify-between">
                  <span className="flex items-center gap-1.5 font-bold text-primary">
                    <ShieldCheck className="w-4 h-4" strokeWidth={1.75} /> {trainingMode === 'inbound_lead' ? '광고신청건 7대 심층 문진' : '사무장 인계 7대 문진'}
                  </span>
                  <span className="text-2xs font-mono text-muted-foreground font-semibold">
                    획득: {trainingMode === 'inbound_lead'
                      ? `${Object.values(inboundLiveChecklist).filter(Boolean).length}/7`
                      : `${Object.values(liveChecklist).filter(Boolean).length}/7`}
                  </span>
                </div>

                <div className="flex-1 p-3.5 overflow-y-auto space-y-3 text-xs">
                  {/* Live 7 Checkpoints Checklist */}
                  <div className="p-3 rounded-xl bg-muted/30 border border-border space-y-1.5">
                    <span className="text-2xs font-bold text-foreground block mb-1">
                      {trainingMode === 'inbound_lead'
                        ? '온라인 신청내역 검증 및 문진 완료 시 체크:'
                        : '통화 중 문진 완료 시 체크하세요:'}
                    </span>
                    {(trainingMode === 'inbound_lead'
                      ? INBOUND_PARALEGAL_QUESTIONS.map(q => ({ key: q.key, label: q.label, desc: q.desc }))
                      : [
                          { key: 'job', label: '1. 직업 및 재직형태 (4대보험/사업 등)', desc: '' },
                          { key: 'salary', label: '2. 월 평균 실소득 (실수령액)', desc: '' },
                          { key: 'dependents', label: '3. 부양가족 수 (동거 가족)', desc: '' },
                          { key: 'housing', label: '4. 주거 형태 및 보증금', desc: '' },
                          { key: 'debt', label: '5. 총 채무액 및 채무 원인', desc: '' },
                          { key: 'overdue', label: '6. 현재 연체 여부 및 기간', desc: '' },
                          { key: 'history', label: '7. 과거 회생/파산/신복위 이력', desc: '' },
                        ]
                    ).map(item => {
                      const checked = trainingMode === 'inbound_lead'
                        ? (inboundLiveChecklist as any)[item.key]
                        : (liveChecklist as any)[item.key];
                      return (
                        <div key={item.key} className="flex items-center justify-between py-0.5">
                          <label className="flex items-center gap-2 cursor-pointer text-xs text-foreground">
                            <input
                              type="checkbox"
                              checked={!!checked}
                              onChange={e => {
                                if (trainingMode === 'inbound_lead') {
                                  setInboundLiveChecklist(prev => ({ ...prev, [item.key]: e.target.checked }));
                                } else {
                                  setLiveChecklist(prev => ({ ...prev, [item.key]: e.target.checked }));
                                }
                              }}
                              className="accent-primary"
                            />
                            <span className={checked ? 'line-through text-muted-foreground' : 'text-foreground'}>
                              {item.label}
                            </span>
                          </label>
                        </div>
                      );
                    })}
                  </div>

                  {/* 🤝 7대 문진 완료 후 사무장 인계 브릿지 추천 멘트 */}
                  {trainingMode === 'cold_call' && trainingConfig.outbound?.closingHandoverScript && (
                    <div className="p-2.5 rounded-xl bg-primary/10 border border-primary/20 space-y-1">
                      <div className="flex items-center gap-1.5 font-bold text-primary text-xs">
                        <PhoneForwarded className="w-3.5 h-3.5" />
                        <span>사무장 직통 인계 추천 클로징 화법</span>
                      </div>
                      <p className="text-2xs text-foreground font-medium leading-relaxed bg-background/80 p-2 rounded-lg border border-border">
                        💬 "{interpolateOpeningScript(trainingConfig.outbound.closingHandoverScript, trainingConfig, (user as any)?.name || '상담원', selectedPersona.customerName, 'cold_call')}"
                      </p>
                    </div>
                  )}

                  {/* Real-time Memo Textarea */}
                  <div>
                    <label className="block text-2xs font-bold text-foreground mb-1">
                      사무장 전달용 실시간 메모
                    </label>
                    <textarea
                      rows={3}
                      value={agentMemo}
                      onChange={e => setAgentMemo(e.target.value)}
                      placeholder="고객 핵심 문진 내용 (소득, 빚 원인, 보증금 등)을 적으세요."
                      className="w-full p-2.5 text-xs rounded-xl border border-input bg-background text-foreground focus:ring-1 focus:ring-primary outline-none leading-relaxed"
                    />
                  </div>

                  {/* 🤝 7대 문진 완료 후 사무장 인계 브릿지 추천 멘트 */}
                  {trainingMode === 'cold_call' && trainingConfig.outbound?.closingHandoverScript && (
                    <div className="p-2.5 rounded-xl bg-primary/10 border border-primary/20 space-y-1">
                      <div className="flex items-center gap-1.5 font-bold text-primary text-xs">
                        <PhoneForwarded className="w-3.5 h-3.5" />
                        <span>사무장 직통 인계 추천 클로징 화법</span>
                      </div>
                      <p className="text-2xs text-foreground font-medium leading-relaxed bg-background/80 p-2 rounded-lg border border-border">
                        💬 "{interpolateOpeningScript(trainingConfig.outbound.closingHandoverScript, trainingConfig, (user as any)?.name || '상담원', selectedPersona.customerName, 'cold_call')}"
                      </p>
                    </div>
                  )}

                  {/* Real-time Memo Textarea */}
                  <div>
                    <label className="block text-2xs font-bold text-foreground mb-1">
                      사무장 전달용 실시간 메모
                    </label>
                    <textarea
                      rows={3}
                      value={agentMemo}
                      onChange={e => setAgentMemo(e.target.value)}
                      placeholder="고객 핵심 문진 내용 (소득, 빚 원인, 보증금 등)을 적으세요."
                      className="w-full p-2.5 text-xs rounded-xl border border-input bg-background text-foreground focus:ring-1 focus:ring-primary outline-none leading-relaxed"
                    />
                  </div>

                  {/* Consultation Result Select */}
                  <div>
                    <label className="block text-2xs font-bold text-foreground mb-1">
                      상담 처리 결과 (실습)
                    </label>
                    <LeadSelect
                      value={consultationResult}
                      onChange={e => setConsultationResult(e.target.value)}
                      className="w-full h-8 px-2.5 text-xs rounded-lg border border-input bg-background text-foreground font-medium outline-none focus:ring-1 focus:ring-primary cursor-pointer"
                    >
                      <option value="사무장인계">🤝 사무장(전문가) 즉시 인계</option>
                      <option value="재통화예정">📞 재통화예정 (리마인더)</option>
                      <option value="접수완료">✅ 서류 안내 문자 발송</option>
                      <option value="단순거절">❌ 단순거절 (추후 재컨택)</option>
                    </LeadSelect>
                  </div>

                  {/* Save Button */}
                  <button
                    type="button"
                    onClick={() => {
                      setIsMemoSaved(true);
                      showToast('사무장 인계 메모가 임시 저장되었습니다.', 'success');
                      setTimeout(() => setIsMemoSaved(false), 2000);
                    }}
                    className="w-full py-2 rounded-xl text-xs font-semibold text-foreground bg-card hover:bg-muted border border-border flex items-center justify-center gap-1.5 transition-colors cursor-pointer shadow-2xs"
                  >
                    {isMemoSaved ? <Check className="w-3.5 h-3.5 text-primary" /> : <Save className="w-3.5 h-3.5" />}
                    {isMemoSaved ? '저장 완료' : '문진 메모 저장'}
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* AI Evaluation Report Modal */}
      {showModal && currentReport && currentSessionRecord && (
        <TrainingReportModal
          report={currentReport}
          persona={selectedPersona}
          sessionRecord={currentSessionRecord}
          onClose={() => setShowModal(false)}
          onRetry={() => {
            setShowModal(false);
            handleStartCall();
          }}
          hasNextLevel={false}
          canGrade={!isAgent && (isOwner || trainingPerms.canGrade)}
        />
      )}

      {/* ⚙️ 관리자 맞춤형 훈련 정책 및 첫인사 스크립트 설정 모달 */}
      {showConfigModal && (
        <TrainingConfigModal
          onClose={() => setShowConfigModal(false)}
          onSaved={newCfg => {
            setTrainingConfig(newCfg);
            showToast(`✅ [${newCfg.companyName}] 훈련 정책 및 오프닝 스크립트가 저장되었습니다.`, 'success');
          }}
        />
      )}

      {/* 🎙️ 브라우저 마이크 권한 차단 해제 안내 모달 */}
      {showMicPermissionModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs">
          <div className="w-full max-w-md bg-white dark:bg-gray-800 rounded-2xl shadow-2xl border border-gray-200 dark:border-gray-700 overflow-hidden animate-in fade-in zoom-in-95 duration-200">
            {/* 헤더 */}
            <div className="px-5 py-4 bg-gradient-to-r from-red-500 to-rose-600 text-white flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <div className="p-2 rounded-xl bg-white/20 backdrop-blur-xs">
                  <MicOff className="w-5 h-5 text-white" />
                </div>
                <div>
                  <h3 className="font-bold text-sm">마이크 권한 허용 안내</h3>
                  <p className="text-xs text-red-100">AI 실전 롤플레잉 음성 대화를 위해 마이크가 필요합니다</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowMicPermissionModal(false)}
                className="p-1 rounded-lg text-white/80 hover:text-white hover:bg-white/10"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* 본문 (환경별 맞춤 가이드: 앱/모바일/PC 구분) */}
            {(() => {
              const isNativeApp = typeof window !== 'undefined' && !!(window as any).AndroidBridge;
              const isMobile = typeof window !== 'undefined' && (/Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent) || window.innerWidth < 768);

              if (isNativeApp) {
                return (
                  <div className="p-5 space-y-3.5 text-xs">
                    <p className="text-gray-600 dark:text-gray-300 leading-relaxed">
                      리드마스터 모바일 앱에는 주소창이 없으므로 <span className="text-red-500 font-bold">휴대폰 앱 설정에서 마이크를 허용</span>해야 합니다:
                    </p>

                    <div className="space-y-2.5">
                      <div className="flex items-start gap-3 p-3 rounded-xl bg-blue-50 dark:bg-blue-950/30 border border-blue-200 dark:border-blue-800">
                        <span className="w-5 h-5 rounded-full bg-blue-600 text-white flex items-center justify-center text-xs font-bold shrink-0 mt-0.5">
                          1
                        </span>
                        <div className="flex-1">
                          <span className="font-bold text-gray-800 dark:text-gray-200 block">
                            아래 [휴대폰 앱 설정 열기] 버튼 클릭
                          </span>
                          <span className="text-xs text-gray-500 dark:text-gray-400">
                            버튼을 누르면 LeadMaster 앱 설정 화면으로 바로 이동합니다.
                          </span>
                        </div>
                      </div>

                      <div className="flex items-start gap-3 p-3 rounded-xl bg-gray-50 dark:bg-gray-900/50 border border-gray-200 dark:border-gray-700">
                        <span className="w-5 h-5 rounded-full bg-blue-600 text-white flex items-center justify-center text-xs font-bold shrink-0 mt-0.5">
                          2
                        </span>
                        <div className="flex-1">
                          <span className="font-bold text-gray-800 dark:text-gray-200 block">
                            [권한] → [마이크] 선택
                          </span>
                          <span className="text-xs text-gray-500 dark:text-gray-400">
                            '권한' 목록에서 '마이크'를 찾아 [앱 사용 중에만 허용]으로 켜주세요.
                          </span>
                        </div>
                      </div>

                      <div className="flex items-start gap-3 p-3 rounded-xl bg-gray-50 dark:bg-gray-900/50 border border-gray-200 dark:border-gray-700">
                        <span className="w-5 h-5 rounded-full bg-blue-600 text-white flex items-center justify-center text-xs font-bold shrink-0 mt-0.5">
                          3
                        </span>
                        <div className="flex-1">
                          <span className="font-bold text-gray-800 dark:text-gray-200 block">
                            설정 완료 후 앱으로 복귀
                          </span>
                          <span className="text-xs text-gray-500 dark:text-gray-400">
                            뒤로가기로 앱에 돌아와 [새로고침]을 누르시면 즉시 마이크 대화가 가능합니다.
                          </span>
                        </div>
                      </div>
                    </div>

                    {/* 액션 버튼 */}
                    <div className="pt-2 flex flex-col gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          const bridge = (window as any).AndroidBridge;
                          if (bridge && typeof bridge.openAppSettings === 'function') {
                            try {
                              bridge.openAppSettings();
                              return;
                            } catch (e) {
                              console.warn('openAppSettings error:', e);
                            }
                          }
                          // 구버전이거나 브릿지 미지원 시 친절한 안내 토스트
                          showToast('휴대폰 [설정] → [애플리케이션] → [LeadMaster] → [권한]에서 마이크를 [허용]으로 켜주세요!', 'warning', 7000);
                        }}
                        className="w-full py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold flex items-center justify-center gap-1.5 shadow-md shadow-emerald-500/20 transition-all text-xs"
                      >
                        <Settings className="w-4 h-4" />
                        휴대폰 앱 설정 열기 (마이크 허용)
                      </button>

                      {/* 구버전 호환 안내 박스 */}
                      <div className="p-2.5 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 text-xs text-amber-800 dark:text-amber-300 leading-relaxed">
                        💡 <strong>버튼 반응이 없는 경우(구버전):</strong> 스마트폰의 <strong>[설정]</strong> 앱 → <strong>[애플리케이션]</strong> → <strong>[LeadMaster]</strong> → <strong>[권한]</strong> → <strong>[마이크]</strong>를 [앱 사용 중에만 허용]으로 켜주시면 즉시 연결됩니다.
                      </div>

                      <a
                        href="/app/LeadMaster.apk"
                        download="LeadMaster.apk"
                        className="w-full py-2 rounded-xl bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700 text-gray-700 dark:text-gray-300 font-semibold flex items-center justify-center gap-1.5 transition-all text-xs border border-gray-300 dark:border-gray-600"
                      >
                        📥 최신 v1.7.9 앱 다운로드 (마이크 자동 허용 버전)
                      </a>

                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => window.location.reload()}
                          className="flex-1 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-bold flex items-center justify-center gap-1.5 shadow-md shadow-blue-500/20 transition-all"
                        >
                          <RefreshCw className="w-3.5 h-3.5" />
                          새로고침
                        </button>
                        <button
                          type="button"
                          onClick={() => setShowMicPermissionModal(false)}
                          className="px-4 py-2.5 rounded-xl border border-gray-200 dark:border-gray-700 text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700 font-medium"
                        >
                          닫기
                        </button>
                      </div>
                    </div>
                  </div>
                );
              }

              if (isMobile) {
                return (
                  <div className="p-5 space-y-3.5 text-xs">
                    <p className="text-gray-600 dark:text-gray-300 leading-relaxed">
                      모바일 브라우저에서 마이크 사용이 <span className="text-red-500 font-bold">차단</span>되어 있습니다:
                    </p>

                    <div className="space-y-2.5">
                      <div className="flex items-start gap-3 p-3 rounded-xl bg-gray-50 dark:bg-gray-900/50 border border-gray-200 dark:border-gray-700">
                        <span className="w-5 h-5 rounded-full bg-blue-600 text-white flex items-center justify-center text-xs font-bold shrink-0 mt-0.5">
                          1
                        </span>
                        <div className="flex-1">
                          <span className="font-bold text-gray-800 dark:text-gray-200 block">
                            브라우저 메뉴 (우측 상단 ⋮ 또는 주소창 설정) 클릭
                          </span>
                          <span className="text-xs text-gray-500 dark:text-gray-400">
                            크롬/삼성인터넷 브라우저의 메뉴 또는 주소창 옆 설정 아이콘을 누릅니다.
                          </span>
                        </div>
                      </div>

                      <div className="flex items-start gap-3 p-3 rounded-xl bg-gray-50 dark:bg-gray-900/50 border border-gray-200 dark:border-gray-700">
                        <span className="w-5 h-5 rounded-full bg-blue-600 text-white flex items-center justify-center text-xs font-bold shrink-0 mt-0.5">
                          2
                        </span>
                        <div className="flex-1">
                          <span className="font-bold text-gray-800 dark:text-gray-200 block">
                            [설정] → [사이트 설정] → [마이크]
                          </span>
                          <span className="text-xs text-gray-500 dark:text-gray-400">
                            '차단됨' 목록에서 lmaster.xyz를 찾아 [허용]으로 변경해주세요.
                          </span>
                        </div>
                      </div>

                      <div className="flex items-start gap-3 p-3 rounded-xl bg-gray-50 dark:bg-gray-900/50 border border-gray-200 dark:border-gray-700">
                        <span className="w-5 h-5 rounded-full bg-blue-600 text-white flex items-center justify-center text-xs font-bold shrink-0 mt-0.5">
                          3
                        </span>
                        <div className="flex-1">
                          <span className="font-bold text-gray-800 dark:text-gray-200 block">
                            페이지 새로고침
                          </span>
                          <span className="text-xs text-gray-500 dark:text-gray-400">
                            설정 변경 후 아래 [새로고침] 버튼을 눌러주세요.
                          </span>
                        </div>
                      </div>
                    </div>

                    <div className="pt-2 flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => window.location.reload()}
                        className="flex-1 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-bold flex items-center justify-center gap-1.5 shadow-md shadow-blue-500/20 transition-all"
                      >
                        <RefreshCw className="w-3.5 h-3.5" />
                        새로고침
                      </button>
                      <button
                        type="button"
                        onClick={() => setShowMicPermissionModal(false)}
                        className="px-4 py-2.5 rounded-xl border border-gray-200 dark:border-gray-700 text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700 font-medium"
                      >
                        닫기
                      </button>
                    </div>
                  </div>
                );
              }

              // PC 데스크톱 기본 안내
              return (
                <div className="p-5 space-y-3.5 text-xs">
                  <p className="text-gray-600 dark:text-gray-300 leading-relaxed">
                    현재 브라우저에서 마이크 사용이 <span className="text-red-500 font-bold">차단</span>되어 있거나 허용되지 않았습니다. 아래 3단계를 진행해주시면 즉시 마이크로 대화하실 수 있습니다:
                  </p>

                  <div className="space-y-2.5">
                    <div className="flex items-start gap-3 p-3 rounded-xl bg-gray-50 dark:bg-gray-900/50 border border-gray-200 dark:border-gray-700">
                      <span className="w-5 h-5 rounded-full bg-blue-600 text-white flex items-center justify-center text-xs font-bold shrink-0 mt-0.5">
                        1
                      </span>
                      <div className="flex-1">
                        <span className="font-bold text-gray-800 dark:text-gray-200 block">
                          주소창 좌측의 🔒(자물쇠) 또는 설정 아이콘 클릭
                        </span>
                        <span className="text-xs text-gray-500 dark:text-gray-400">
                          브라우저 주소창 맨 앞의 🔒 자물쇠(또는 튜닝기) 아이콘을 누릅니다.
                        </span>
                      </div>
                    </div>

                    <div className="flex items-start gap-3 p-3 rounded-xl bg-gray-50 dark:bg-gray-900/50 border border-gray-200 dark:border-gray-700">
                      <span className="w-5 h-5 rounded-full bg-blue-600 text-white flex items-center justify-center text-xs font-bold shrink-0 mt-0.5">
                        2
                      </span>
                      <div className="flex-1">
                        <span className="font-bold text-gray-800 dark:text-gray-200 block">
                          [마이크] 항목을 [허용]으로 변경
                        </span>
                        <span className="text-xs text-gray-500 dark:text-gray-400">
                          마이크 토글을 켜거나 [허용(Allow)] 상태로 변경합니다.
                        </span>
                      </div>
                    </div>

                    <div className="flex items-start gap-3 p-3 rounded-xl bg-gray-50 dark:bg-gray-900/50 border border-gray-200 dark:border-gray-700">
                      <span className="w-5 h-5 rounded-full bg-blue-600 text-white flex items-center justify-center text-xs font-bold shrink-0 mt-0.5">
                        3
                      </span>
                      <div className="flex-1">
                        <span className="font-bold text-gray-800 dark:text-gray-200 block">
                          페이지 새로고침 (F5) 후 재시도
                        </span>
                        <span className="text-xs text-gray-500 dark:text-gray-400">
                          설정을 변경한 후 아래 [새로고침] 버튼을 눌러주세요.
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* 액션 버튼 */}
                  <div className="pt-2 flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => window.location.reload()}
                      className="flex-1 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-bold flex items-center justify-center gap-1.5 shadow-md shadow-blue-500/20 transition-all"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      새로고침 (F5)
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowMicPermissionModal(false)}
                      className="px-4 py-2.5 rounded-xl border border-gray-200 dark:border-gray-700 text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700 font-medium"
                    >
                      닫기 (키보드 직접 입력)
                    </button>
                  </div>
                </div>
              );
            })()}
          </div>
        </div>
      )}

      {/* 🎭 1안 MS Edge-TTS 60인 실전 자연 음성 풀 (분신술) 퀵 셀렉터 모달 */}
      {showVoice60Modal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-5 bg-black/60 backdrop-blur-xs animate-in fade-in duration-200">
          <div className="bg-white dark:bg-gray-900 rounded-2xl shadow-2xl border border-gray-200 dark:border-gray-800 w-full max-w-5xl max-h-[90vh] flex flex-col overflow-hidden">
            {/* Modal Header */}
            <div className="p-4 sm:p-5 border-b border-gray-200 dark:border-gray-800 bg-gradient-to-r from-indigo-50/70 via-purple-50/50 to-blue-50/70 dark:from-indigo-950/40 dark:via-purple-950/30 dark:to-blue-950/40 flex items-start justify-between gap-3">
              <div>
                <div className="flex items-center gap-2">
                  <span className="p-1.5 rounded-lg bg-indigo-600 text-white">
                    <Sparkles className="w-4 h-4" />
                  </span>
                  <h3 className="text-base sm:text-lg font-bold text-gray-900 dark:text-white flex items-center gap-2">
                    🎭 1안 Edge-TTS 60인 실전 자연 음성 분신술 풀
                    <span className="text-xs font-bold px-2 py-0.5 rounded-full bg-indigo-100 text-indigo-700 dark:bg-indigo-950 dark:text-indigo-300 border border-indigo-300/40">
                      0원 무제한 · 24kHz 초고음질
                    </span>
                  </h3>
                </div>
                <p className="text-xs text-gray-600 dark:text-gray-400 mt-1">
                  자연 성대 골든 레인지(피치 -18Hz~+14Hz, 속도 0.80x~1.18x)를 엄격 준수하여 기계음 왜곡 없이 실제 사람 성대 두께와 호흡, 사투리 억양을 살린 60인의 실전 고객 보이스입니다.
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  speechService.stopSpeaking();
                  setPreviewingVoiceId(null);
                  setShowVoice60Modal(false);
                }}
                className="p-2 rounded-xl text-gray-500 dark:text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-800 transition-all shrink-0"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Filter Tabs Bar */}
            <div className="px-4 py-2.5 border-b border-gray-100 dark:border-gray-800 bg-gray-50/80 dark:bg-gray-850 flex items-center gap-1.5 overflow-x-auto text-xs shrink-0">
              {[
                { id: 'all', label: '전체 (60명)' },
                { id: '60s_70s', label: '남성 60~70대 고령 (7명)' },
                { id: '50s', label: '남성 50대 가장 (12명)' },
                { id: '40s', label: '남성 40대 자영업/직장 (12명)' },
                { id: '20s_30s', label: '남성 20~30대 청년 (7명)' },
                { id: 'female', label: '여성 20~60대 전군 (22명)' },
              ].map(tab => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setVoice60Filter(tab.id as any)}
                  className={`px-3 py-1.5 rounded-lg font-bold text-xs whitespace-nowrap transition-all ${
                    voice60Filter === tab.id
                      ? 'bg-indigo-600 text-white shadow-xs'
                      : 'bg-white dark:bg-gray-800 text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700 border border-gray-200/70 dark:border-gray-700'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            {/* Scrollable Voice Cards Grid */}
            <div className="flex-1 overflow-y-auto p-4 grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
              {(() => {
                const list = CHARACTER_VOICE_60.filter(char => {
                  if (voice60Filter === 'all') return true;
                  if (voice60Filter === 'female') return char.gender === 'female';
                  return char.gender === 'male' && char.ageGroup === voice60Filter;
                });

                return list.map(char => {
                  const isCurrent = selectedPersona.speechOptions.characterVoiceId === char.id;
                  const isPlaying = previewingVoiceId === char.id;

                  const baseVoiceBadge = char.baseVoice.includes('InJoon')
                    ? { label: '인준 성우 (중장년 남성)', color: 'bg-amber-50 text-amber-700 dark:bg-amber-950/60 dark:text-amber-300 border-amber-200 dark:border-amber-800' }
                    : char.baseVoice.includes('SunHi')
                    ? { label: '선희 성우 (차분 여성)', color: 'bg-pink-50 text-pink-700 dark:bg-pink-950/60 dark:text-pink-300 border-pink-200 dark:border-pink-800' }
                    : { label: '현수 성우 (청년 남성)', color: 'bg-cyan-50 text-cyan-700 dark:bg-cyan-950/60 dark:text-cyan-300 border-cyan-200 dark:border-cyan-800' };

                  return (
                    <div
                      key={char.id}
                      className={`p-3.5 rounded-xl border flex flex-col justify-between transition-all ${
                        isCurrent
                          ? 'border-indigo-500 bg-indigo-50/40 dark:bg-indigo-950/30 ring-2 ring-indigo-500/50 shadow-sm'
                          : 'border-gray-200 dark:border-gray-800 bg-white dark:bg-gray-800/90 hover:border-indigo-300 dark:hover:border-indigo-700 hover:shadow-xs'
                      }`}
                    >
                      <div className="space-y-2">
                        {/* Header: ID, Name, Age, Base Voice */}
                        <div className="flex items-center justify-between">
                          <div className="flex items-center gap-1.5">
                            <span className="font-mono text-xs font-black px-1.5 py-0.5 rounded bg-indigo-600 text-white">
                              {char.id}
                            </span>
                            <span className="font-bold text-sm text-gray-900 dark:text-white">
                              {char.name}
                            </span>
                            <span className="text-xs text-gray-500 dark:text-gray-400">
                              ({char.age}세, {char.gender === 'female' ? '여' : '남'})
                            </span>
                          </div>
                          <span className={`text-xs font-bold px-1.5 py-0.5 rounded border ${baseVoiceBadge.color}`}>
                            {char.baseVoice.includes('InJoon') ? '인준' : char.baseVoice.includes('SunHi') ? '선희' : '현수'}
                          </span>
                        </div>

                        {/* Trait & Occupation */}
                        <div className="flex items-center gap-1.5 text-xs text-gray-600 dark:text-gray-300">
                          <span className="px-1.5 py-0.5 rounded bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-300 font-semibold text-xs">
                            {char.traitTag}
                          </span>
                          <span className="text-gray-500 dark:text-gray-400">·</span>
                          <span className="truncate">{char.job}</span>
                        </div>

                        {/* Acoustic Specs (Pitch, Rate) */}
                        <div className="flex items-center gap-2 text-xs font-mono text-gray-500 dark:text-gray-400">
                          <span>피치: <strong className="text-indigo-600 dark:text-indigo-400">{char.pitch}</strong></span>
                          <span>속도: <strong className="text-indigo-600 dark:text-indigo-400">{char.rateMultiplier.toFixed(2)}x</strong> ({char.rate})</span>
                        </div>

                        {/* Sample Intro Quote */}
                        <div className="p-2 rounded-lg bg-gray-50 dark:bg-gray-900/70 border border-gray-100 dark:border-gray-800 text-xs text-gray-700 dark:text-gray-300 italic leading-snug line-clamp-2">
                          "{char.sampleIntro}"
                        </div>
                      </div>

                      {/* Action Buttons */}
                      <div className="pt-3 mt-2 border-t border-gray-100 dark:border-gray-800/80 flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => handlePreviewVoice60(char)}
                          className={`flex-1 py-1.5 px-2.5 rounded-lg text-xs font-semibold flex items-center justify-center gap-1 transition-all ${
                            isPlaying
                              ? 'bg-indigo-100 text-indigo-700 dark:bg-indigo-950 dark:text-indigo-300 animate-pulse border border-indigo-300'
                              : 'bg-gray-100 hover:bg-gray-200 dark:bg-gray-700 dark:hover:bg-gray-650 text-gray-700 dark:text-gray-200'
                          }`}
                        >
                          <Volume2 className="w-3.5 h-3.5" />
                          {isPlaying ? '재생 중...' : '1초 미리듣기'}
                        </button>

                        <button
                          type="button"
                          onClick={() => handleSelectVoice60(char)}
                          className={`py-1.5 px-3 rounded-lg text-xs font-bold transition-all ${
                            isCurrent
                              ? 'bg-emerald-600 text-white cursor-default'
                              : 'bg-indigo-600 hover:bg-indigo-700 text-white shadow-xs'
                          }`}
                        >
                          {isCurrent ? '적용됨' : '선택'}
                        </button>
                      </div>
                    </div>
                  );
                });
              })()}
            </div>

            {/* Modal Footer */}
            <div className="p-3.5 border-t border-gray-200 dark:border-gray-800 bg-gray-50 dark:bg-gray-850 flex flex-col sm:flex-row items-center justify-between gap-2 text-xs">
              <span className="text-gray-500 dark:text-gray-400 flex items-center gap-1.5">
                <Sparkles className="w-3.5 h-3.5 text-indigo-500" />
                60인 전원 MS Edge-TTS 24kHz 초고음질 신경망 클라우드 직결 (0원 무제한 · 0.3초 초고속)
              </span>
              <button
                type="button"
                onClick={() => {
                  speechService.stopSpeaking();
                  setPreviewingVoiceId(null);
                  setShowVoice60Modal(false);
                }}
                className="w-full sm:w-auto px-4 py-1.5 rounded-xl border border-gray-200 dark:border-gray-700 text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700 font-medium"
              >
                닫기
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
