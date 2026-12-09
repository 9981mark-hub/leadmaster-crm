// 2026-12-09 [KIRO]: 리드마스터 공용 알림봇 연결·일일 보고 — DB 072·074, 서버 함수 notify-bot·daily-report
import { supabase } from './supabase';

const need = () => {
  if (!supabase) throw new Error('서버 연결이 없습니다');
  return supabase;
};

export type NotifyPurpose = 'ops_alert' | 'daily_report';

export interface NotifyLink {
  id: string; purpose: NotifyPurpose; org_id: string | null; chat_type: string;
  chat_title: string | null; telegram_username: string | null; linked_at: string;
}

export const fetchNotifyBotInfo = async (): Promise<{ configured: boolean; botUsername: string }> => {
  const { data, error } = await need().functions.invoke('notify-bot', { body: { action: 'info' } });
  if (error) throw error;
  return { configured: !!data?.configured, botUsername: data?.botUsername || '' };
};

/** 연결 코드 발급 → 텔레그램 주소 (1:1은 deepLink, 그룹방은 groupLink / groupCommand) */
export const createNotifyLink = async (purpose: NotifyPurpose, chatKind: 'private' | 'group' = 'private'): Promise<{
  ok: boolean; error?: string; deepLink?: string | null; groupLink?: string | null; groupCommand?: string; botUsername?: string; expiresInSec?: number;
}> => {
  const { data, error } = await need().functions.invoke('notify-bot', { body: { action: 'link', purpose, chatKind } });
  if (error) throw error;
  return data;
};

export const sendNotifyTest = async (): Promise<{ ok: boolean; sent: number }> => {
  const { data, error } = await need().functions.invoke('notify-bot', { body: { action: 'test' } });
  if (error) throw error;
  return data;
};

/** HOST: 봇 웹훅 등록 (토큰 등록 후 한 번) */
export const setupNotifyBot = async (): Promise<{ ok: boolean; botUsername?: string; error?: string; webhook?: any }> => {
  const { data, error } = await need().functions.invoke('notify-bot', { body: { action: 'setup' } });
  if (error) throw error;
  return data;
};

/** HOST: 웹훅 상태 */
export const fetchNotifyBotStatus = async (): Promise<{ ok: boolean; botUsername?: string; webhookOk?: boolean; pending?: number; lastError?: string | null; lastErrorAt?: string | null; error?: string }> => {
  const { data, error } = await need().functions.invoke('notify-bot', { body: { action: 'status' } });
  if (error) throw error;
  return data;
};

export const fetchMyNotifyLinks = async (): Promise<NotifyLink[]> => {
  const { data, error } = await need().rpc('my_notify_links');
  if (error) throw error;
  return (data || []) as NotifyLink[];
};

export const revokeMyNotifyLink = async (id: string): Promise<void> => {
  const { error } = await need().rpc('revoke_my_notify_link', { p_id: id });
  if (error) throw error;
};

// ---------------- 일일 보고 설정 (대표·총괄) ----------------
export interface ReportSettings {
  enabled: boolean;
  send_hour: number;
  send_minute: 0 | 30;
  report_day: 'yesterday' | 'today';
  weekly: boolean;
  items: Record<string, boolean>;
  allowed_user_ids: string[];
  email_fallback: boolean;
}
export interface ReportRecipient { user_id: string; name: string; role: 'owner' | 'admin'; allowed: boolean; linked: boolean }
export interface ReportGroup { id: string; title: string | null; linked_at: string }

export const fetchOrgReportSettings = async (): Promise<{ settings: ReportSettings; recipients: ReportRecipient[]; groups: ReportGroup[] }> => {
  const { data, error } = await need().rpc('get_org_report_settings');
  if (error) throw error;
  return data as any;
};

export const saveOrgReportSettings = async (patch: Partial<ReportSettings>): Promise<void> => {
  const { error } = await need().rpc('save_org_report_settings', { p: patch });
  if (error) throw error;
};

export const revokeOrgReportGroup = async (id: string): Promise<void> => {
  const { error } = await need().rpc('revoke_org_report_group', { p_id: id });
  if (error) throw error;
};

/** 보고 글 미리보기 (텔레그램 HTML) */
export const previewDailyReport = async (reportDay: 'yesterday' | 'today' = 'yesterday'): Promise<{ ok: boolean; html?: string; empty?: boolean; error?: string }> => {
  const { data, error } = await need().functions.invoke('daily-report', { body: { action: 'preview', reportDay } });
  if (error) throw error;
  return data;
};

export const sendDailyReportToMe = async (reportDay: 'yesterday' | 'today' = 'yesterday'): Promise<{ ok: boolean; sent: number; botConfigured?: boolean }> => {
  const { data, error } = await need().functions.invoke('daily-report', { body: { action: 'send_me', reportDay } });
  if (error) throw error;
  return data;
};

// ---------------- HOST ----------------
export const previewHostSummary = async (): Promise<{ ok: boolean; html?: string }> => {
  const { data, error } = await need().functions.invoke('daily-report', { body: { action: 'host_preview' } });
  if (error) throw error;
  return data;
};
export const sendHostSummaryToMe = async (): Promise<{ ok: boolean; sent: number; botConfigured?: boolean }> => {
  const { data, error } = await need().functions.invoke('daily-report', { body: { action: 'host_send_me' } });
  if (error) throw error;
  return data;
};
export interface PlatformReportLogs {
  logs: Array<{ id: number; org_id: string | null; org_name: string | null; report_date: string; kind: string; sent_count: number; mailed_count: number; ok: boolean; error: string | null; created_at: string }>;
  orgs: Array<{ org_id: string; name: string; enabled: boolean; configured: boolean; send_hour: number; send_minute: number; recipients: number }>;
  host_recipients: number;
}
export const fetchPlatformReportLogs = async (days = 7): Promise<PlatformReportLogs> => {
  const { data, error } = await need().rpc('platform_report_logs', { p_days: days });
  if (error) throw error;
  return data as PlatformReportLogs;
};

/** 텔레그램 HTML → 화면 미리보기용 줄바꿈 텍스트 (태그 제거) */
export const telegramHtmlToText = (html: string) =>
  html.replace(/<a [^>]*>([^<]*)<\/a>/g, '$1').replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
