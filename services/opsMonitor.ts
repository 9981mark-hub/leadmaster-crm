// 2026-12-09 [KIRO]: 운영 상태(장애 알림)·앱 버전·폰 상태 — DB 072, 서버 함수 ops-health
import { supabase } from './supabase';

const need = () => {
  if (!supabase) throw new Error('서버 연결이 없습니다');
  return supabase;
};

export interface OpsProblem {
  key: string;
  category: string;
  severity: 'critical' | 'warn';
  org_id?: string | null;
  title: string;
  detail?: string | null;
}
export interface OpsSnapshot {
  at: string;
  categories: Record<string, boolean>;
  problems: OpsProblem[];
  db_bytes: number;
  storage_bytes: number;
  db_limit_bytes: number;
  storage_limit_bytes: number;
}
export interface OpsAlertRow {
  alert_key: string; category: string; severity: 'critical' | 'warn'; org_id: string | null;
  title: string; detail: string | null; active: boolean; first_at: string; last_seen_at: string;
  last_sent_at: string | null; resolved_at: string | null; occurrences: number;
}
export interface ClientErrorGroup {
  fingerprint: string; source: 'web' | 'app'; level: 'error' | 'warn'; message: string; stack: string | null;
  route: string | null; total: number; users: number; first_seen: string; last_seen: string;
  web_versions: string; app_versions: string; acknowledged: boolean;
}
export interface OpsSettings {
  quiet_enabled: boolean; quiet_start_hour: number; quiet_end_hour: number; repeat_minutes: number;
  db_limit_bytes: number; storage_limit_bytes: number; email_fallback: boolean;
}
export interface AppPolicy { min_version_code: number; message: string; updated_at?: string }
export interface OpsOverview {
  snapshot: OpsSnapshot;
  alerts: OpsAlertRow[];
  errors: ClientErrorGroup[];
  versions: Array<{ app_version_code: number | null; app_version_name: string | null; users: number }>;
  settings: OpsSettings;
  app_policy: AppPolicy;
  crons: Array<{ jobname: string; schedule: string; active: boolean; last_status: string | null; last_run: string | null }>;
}

export const OPS_CATEGORY_LABELS: Record<string, string> = {
  cron: '예약 작업',
  recording: '통화 녹음·AI 정리',
  phone: 'PC→폰 전화·문자',
  ai: 'AI 호출·상한',
  errors: '웹·앱 오류',
  storage: '저장 용량',
  billing: '이용료 납부',
};

/** HOST: 운영 상태 화면 데이터 */
export const fetchOpsOverview = async (): Promise<OpsOverview> => {
  const { data, error } = await need().rpc('platform_ops_overview');
  if (error) throw error;
  return data as OpsOverview;
};

/** HOST: 사이드바 빨간 점·오늘 탭 숫자 */
export const fetchOpsBadge = async (): Promise<{ critical: number; warn: number; errors: number }> => {
  const { data, error } = await need().rpc('platform_ops_badge');
  if (error) throw error;
  return (data || { critical: 0, warn: 0, errors: 0 }) as any;
};

export const acknowledgeClientError = async (fingerprint: string): Promise<void> => {
  const { error } = await need().rpc('platform_ack_client_error', { p_fingerprint: fingerprint });
  if (error) throw error;
};

export const saveOpsSettings = async (patch: Partial<OpsSettings>): Promise<void> => {
  const { error } = await need().rpc('platform_set_ops_settings', { p: patch });
  if (error) throw error;
};

/** HOST: 지금 점검 (ops-health 함수를 HOST 토큰으로) */
export const runOpsCheckNow = async (): Promise<any> => {
  const { data, error } = await need().functions.invoke('ops-health', { body: { action: 'run' } });
  if (error) throw error;
  return data;
};

/** HOST: 운영 알림 시험 발송 */
export const sendOpsTestAlert = async (): Promise<{ ok: boolean; sent: number; mailed: number; botConfigured: boolean }> => {
  const { data, error } = await need().functions.invoke('ops-health', { body: { action: 'test' } });
  if (error) throw error;
  return data;
};

// ---------------- 앱 최소 버전 ----------------
export const fetchAppPolicy = async (): Promise<AppPolicy | null> => {
  if (!supabase) return null;
  const { data, error } = await supabase.rpc('get_app_policy');
  if (error) throw error;
  return (Array.isArray(data) ? data[0] : data) || null;
};

export const saveAppPolicy = async (minVersionCode: number, message: string): Promise<void> => {
  const { error } = await need().rpc('platform_set_app_policy', { p_min_version_code: minVersionCode, p_message: message });
  if (error) throw error;
};

// ---------------- 폰 상태 ----------------
export interface DeviceStatusRow {
  org_id?: string; org_name?: string;
  user_id: string; display_name: string; role: string; member_status?: string;
  app_version_code: number | null; app_version_name: string | null; android_sdk: number | null; model: string | null;
  permissions: Record<string, boolean>; recording_folder_ok: boolean | null;
  last_recording_upload_at: string | null; updated_at: string | null;
}

/** 폰 앱이 보내는 권한 이름 → 화면 이름 (앱 1.9.2 DeviceStatusReporter 와 같은 키) */
export const DEVICE_PERMISSION_LABELS: Record<string, string> = {
  phone: '전화',
  callLog: '통화 기록',
  overlay: '다른 앱 위에 표시',
  notifications: '알림',
  callerId: '발신자 정보 앱',
  audio: '녹음 파일 읽기',
  battery: '배터리 최적화 제외',
  fullScreen: '전체 화면 알림',
};

export const missingPermissions = (p: Record<string, boolean> | null | undefined): string[] =>
  Object.entries(p || {}).filter(([, v]) => v === false).map(([k]) => DEVICE_PERMISSION_LABELS[k] || k);

/** 회사 관리자: 자기 회사 폰 상태 (상담원은 본인만) */
export const fetchOrgDeviceStatus = async (): Promise<DeviceStatusRow[]> => {
  const { data, error } = await need().rpc('list_org_device_status');
  if (error) throw error;
  return (data || []) as DeviceStatusRow[];
};

/** HOST: 전 회사 폰 상태 */
export const fetchPlatformDeviceStatus = async (): Promise<DeviceStatusRow[]> => {
  const { data, error } = await need().rpc('platform_list_device_status');
  if (error) throw error;
  return (data || []) as DeviceStatusRow[];
};

export const fmtBytes = (b: number) =>
  b >= 1073741824 ? `${(b / 1073741824).toFixed(2)} GB` : b >= 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.round(b / 1024)} KB`;

export const fmtAgo = (iso?: string | null) => {
  if (!iso) return '기록 없음';
  const m = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (m < 1) return '방금';
  if (m < 60) return `${m}분 전`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}시간 전`;
  return `${Math.round(h / 24)}일 전`;
};
