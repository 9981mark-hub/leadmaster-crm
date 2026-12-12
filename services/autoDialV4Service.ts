/**
 * services/autoDialV4Service.ts
 * 차세대 스마트 오토콜(Auto-Dialer v4.0) 중앙 집중형 캠페인 & 상담원 배정 서비스
 */

import { supabase } from './supabase';
import { Case } from '../types';
import { isNightCallBlockedError, NightCallBlockedError } from '../utils/nightCall';

export interface AutoDialCampaignPacing {
  ringTimeoutSeconds: number;       // 기본 20초
  gapSeconds: number;               // 기본 4초
  wrapUpLimitSeconds: number;       // 기본 10초 (후처리 타이머)
  maxRetry: number;                 // 부재 최대 재시도 횟수 (기본 3회)
  retryIntervalMinutes: number;     // 재시도 간격 (기본 120분)
  dualSimRotation: boolean;         // 듀얼SIM 교차 발신 활성화 (SIM1 ↔ SIM2)
  autoSkipWrapUp: boolean;          // 후처리 제한시간 초과 시 자동 강제 다음 콜
  validCallProtectSeconds?: number; // 유효 상담 자동 보호 기준 시간 (20~120초, 기본 40초)
}

export interface AutoDialCampaignFilter {
  batchIds?: string[];              // 특정 회차 DB만 선택
  statuses?: string[];              // '신규 접수', '부재1차', '부재2차' 등
  excludeRecentHours?: number;      // 최근 N시간 내 통화 건 제외 (기본 2시간)
  excludeDnc?: boolean;             // 수신거부 제외 (기본 true)
  cooldownPolicy?: 'standard' | 'strict' | 'free'; // standard: 당일 타 상담원 교차발신 차단 + N시간 쿨타임
}

export interface ActiveLockedLeadInfo {
  caseId: string;
  phoneDigits: string;
  campaignId: string;
  campaignName: string;
  assignedAgentId: string;
}

export interface RecentCallHistoryInfo {
  caseId: string;
  phoneDigits: string;
  lastCalledAt: string;
  calledTodayByAgent?: string;
  todayCallCount: number;
}

export interface AutoDialAgentAnalyticsRow {
  agent_id: string;
  total_assigned: number;
  completed_count: number;
  skipped_count: number;
  remaining_count: number;
  connected_count: number;
  no_answer_count: number;
  busy_count: number;
  callback_count: number;
  rejected_count: number;
  invalid_count: number;
  total_duration_seconds: number;
  avg_connected_seconds: number;
  converted_count: number;
}

export interface AutoDialHourlyStatRow {
  hour_kst: number;
  total_calls: number;
  connected_calls: number;
}

export interface AutoDialAnalyticsResult {
  agentStats: AutoDialAgentAnalyticsRow[];
  hourlyStats: AutoDialHourlyStatRow[];
  campaigns: AutoDialCampaign[];
}

export interface AutoDialCampaign {
  id: string;
  orgId: string;
  name: string;
  status: 'ready' | 'running' | 'paused' | 'completed' | 'archived';
  targetFilter: AutoDialCampaignFilter;
  pacingSettings: AutoDialCampaignPacing;
  totalLeads: number;
  completedLeads: number;
  connectedLeads: number;
  noAnswerLeads: number;
  createdBy?: string;
  createdAt: string;
  updatedAt: string;
}

export interface AutoDialAgentAllocation {
  id: string;
  campaignId: string;
  orgId: string;
  agentId: string;
  agentName: string;
  targetCount: number;
  completedCount: number;
  connectedCount: number;
  noAnswerCount: number;
  busyCount: number;
  rejectedCount: number;
  currentStatus: 'idle' | 'dialing' | 'ringing' | 'talking' | 'wrapup' | 'paused' | 'offline';
  currentCaseId?: string;
  currentCustomerName?: string;
  lastStatusChangedAt: string;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface AutoDialQueueItem {
  id: string;
  campaignId: string;
  orgId: string;
  caseId: string;
  assignedAgentId: string;
  customerName: string;
  phone: string;
  simSlot: number;                 // 0 = SIM1, 1 = SIM2
  priorityScore: number;
  attemptCount: number;
  maxAttempts: number;
  status: 'pending' | 'locked' | 'dialing' | 'ringing' | 'talking' | 'wrapup' | 'completed' | 'skipped';
  lastAttemptAt?: string;
  nextRetryAt?: string;
  result?: 'connected' | 'no_answer' | 'busy' | 'rejected' | 'callback' | 'invalid';
  resultMemo?: string;
  callDurationSeconds: number;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
}

// -------------------------------------------------------------
// DTO 매핑 헬퍼
// -------------------------------------------------------------
function rowToCampaign(row: any): AutoDialCampaign {
  return {
    id: row.id,
    orgId: row.org_id,
    name: row.name,
    status: row.status,
    targetFilter: row.target_filter || {},
    pacingSettings: row.pacing_settings || {
      ringTimeoutSeconds: 20,
      gapSeconds: 4,
      wrapUpLimitSeconds: 10,
      maxRetry: 3,
      retryIntervalMinutes: 120,
      dualSimRotation: true,
      autoSkipWrapUp: true,
      validCallProtectSeconds: 40,
    },
    totalLeads: row.total_leads || 0,
    completedLeads: row.completed_leads || 0,
    connectedLeads: row.connected_leads || 0,
    noAnswerLeads: row.no_answer_leads || 0,
    createdBy: row.created_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function rowToAllocation(row: any): AutoDialAgentAllocation {
  return {
    id: row.id,
    campaignId: row.campaign_id,
    orgId: row.org_id,
    agentId: row.agent_id,
    agentName: row.agent_name,
    targetCount: row.target_count || 0,
    completedCount: row.completed_count || 0,
    connectedCount: row.connected_count || 0,
    noAnswerCount: row.no_answer_count || 0,
    busyCount: row.busy_count || 0,
    rejectedCount: row.rejected_count || 0,
    currentStatus: row.current_status || 'idle',
    currentCaseId: row.current_case_id,
    currentCustomerName: row.current_customer_name,
    lastStatusChangedAt: row.last_status_changed_at || row.created_at,
    isActive: row.is_active ?? true,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function rowToQueueItem(row: any): AutoDialQueueItem {
  return {
    id: row.id,
    campaignId: row.campaign_id,
    orgId: row.org_id,
    caseId: row.case_id,
    assignedAgentId: row.assigned_agent_id,
    customerName: row.customer_name,
    phone: row.phone,
    simSlot: row.sim_slot ?? 0,
    priorityScore: row.priority_score || 100,
    attemptCount: row.attempt_count || 0,
    maxAttempts: row.max_attempts || 3,
    status: row.status,
    lastAttemptAt: row.last_attempt_at,
    nextRetryAt: row.next_retry_at,
    result: row.result,
    resultMemo: row.result_memo,
    callDurationSeconds: row.call_duration_seconds || 0,
    sortOrder: row.sort_order || 0,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

// -------------------------------------------------------------
// 캠페인 관리 API
// -------------------------------------------------------------

/** 캠페인 목록 조회 */
export async function fetchAutoDialCampaigns(orgId?: string): Promise<AutoDialCampaign[]> {
  if (!supabase) return [];
  try {
    let query = supabase.from('auto_dial_campaigns').select('*').order('created_at', { ascending: false });
    if (orgId) {
      query = query.eq('org_id', orgId);
    }
    const { data, error } = await query;
    if (error) throw error;
    return (data || []).map(rowToCampaign);
  } catch (err) {
    console.warn('[AutoDialV4] fetchAutoDialCampaigns fallback or error:', err);
    return [];
  }
}

/** 단일 캠페인 상세 조회 */
export async function fetchAutoDialCampaign(campaignId: string): Promise<AutoDialCampaign | null> {
  if (!supabase || !campaignId) return null;
  try {
    const { data, error } = await supabase
      .from('auto_dial_campaigns')
      .select('*')
      .eq('id', campaignId)
      .maybeSingle();
    if (error) throw error;
    return data ? rowToCampaign(data) : null;
  } catch (err) {
    console.error('[AutoDialV4] fetchAutoDialCampaign error:', err);
    return null;
  }
}

/** 캠페인에 속한 상담원 할당 목록 조회 (실시간 플로어 전광판용) */
export async function fetchCampaignAllocations(campaignId: string): Promise<AutoDialAgentAllocation[]> {
  if (!supabase || !campaignId) return [];
  try {
    const { data, error } = await supabase
      .from('auto_dial_agent_allocations')
      .select('*')
      .eq('campaign_id', campaignId)
      .order('completed_count', { ascending: false });
    if (error) throw error;
    if (data && data.length > 0) {
      return data.map(rowToAllocation);
    }

    // 폴백: allocation 레코드가 누락된 기존 캠페인은 auto_dial_queue에서 집계 복원
    const { data: qRows, error: qErr } = await supabase
      .from('auto_dial_queue')
      .select('org_id, assigned_agent_id, status, result')
      .eq('campaign_id', campaignId);
    if (qErr || !qRows || qRows.length === 0) return [];

    const byAgent = new Map<string, { orgId: string; total: number; completed: number; connected: number; noAnswer: number; busy: number; rejected: number }>();
    qRows.forEach((r: any) => {
      const aid = String(r.assigned_agent_id || '').trim();
      if (!aid) return;
      const cur = byAgent.get(aid) || { orgId: r.org_id, total: 0, completed: 0, connected: 0, noAnswer: 0, busy: 0, rejected: 0 };
      cur.total++;
      if (r.status === 'completed' || r.status === 'skipped') cur.completed++;
      if (r.result === 'connected') cur.connected++;
      else if (r.result === 'no_answer') cur.noAnswer++;
      else if (r.result === 'busy') cur.busy++;
      else if (r.result === 'rejected') cur.rejected++;
      byAgent.set(aid, cur);
    });

    const synthesized: AutoDialAgentAllocation[] = [];
    const backfillRows: any[] = [];
    byAgent.forEach((v, aid) => {
      synthesized.push({
        id: `fallback-${campaignId}-${aid}`,
        campaignId,
        orgId: v.orgId,
        agentId: aid,
        agentName: aid.split('@')[0],
        targetCount: v.total,
        completedCount: v.completed,
        connectedCount: v.connected,
        noAnswerCount: v.noAnswer,
        busyCount: v.busy,
        rejectedCount: v.rejected,
        currentStatus: 'idle',
        lastStatusChangedAt: new Date().toISOString(),
        isActive: true,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      });
      backfillRows.push({
        campaign_id: campaignId,
        org_id: v.orgId,
        agent_id: aid,
        agent_name: aid.split('@')[0],
        target_count: v.total,
        completed_count: v.completed,
        connected_count: v.connected,
        no_answer_count: v.noAnswer,
        busy_count: v.busy,
        rejected_count: v.rejected,
        current_status: 'idle',
        is_active: true,
      });
    });

    // 관리자 권한일 경우 DB에도 자동 복구 시도 (실패해도 화면 표시 유지)
    if (backfillRows.length > 0) {
      supabase.from('auto_dial_agent_allocations').upsert(backfillRows, { onConflict: 'campaign_id,agent_id' }).then(() => {}, () => {});
    }

    return synthesized;
  } catch (err) {
    console.error('[AutoDialV4] fetchCampaignAllocations error:', err);
    return [];
  }
}

export interface CreateCampaignParams {
  orgId: string;
  name: string;
  createdBy?: string;
  filter: AutoDialCampaignFilter;
  pacing: AutoDialCampaignPacing;
  allocations: {
    agentId: string;      // 대기열 assigned_agent_id (이메일)
    agentName: string;
    targetCount: number;
    agentUserId?: string; // 리드 담당 변경·본인 담당 판별용 (auth user id)
  }[];
  candidateCases: Case[]; // 필터링 완료된 후보 리드들
  /**
   * 다른 상담원 담당 리드 처리 (2026-12-07 대표님 결정 D4)
   * - 'reassign'(기본): 각 상담원에게 본인 담당 리드를 먼저 주고, 나머지(미배정·다른 사람 담당)는 나눠 주면서
   *   담당을 그 리드를 거는 상담원으로 바꾼다 (배정 기록 '오토콜 배정').
   * - 'exclude_others': 다른 상담원 담당 리드는 캠페인에서 뺀다. 본인 담당 + 미배정 리드만 (미배정은 거는 상담원 담당으로).
   * 상담원은 자기 담당 리드만 보고 저장할 수 있어서(RLS) 담당이 안 맞으면 통화 결과·녹음·통화 기록이 남지 않는다.
   */
  assignMode?: 'reassign' | 'exclude_others';
}

export interface AutoDialAllocationPlan {
  perAgent: Case[][];      // allocations 순서와 같음
  reassignCount: number;   // 담당이 바뀔 리드 수 (미배정 포함)
  fromOthersCount: number; // 그중 다른 상담원 담당이던 리드 수
  excludedCount: number;   // 'exclude_others'로 빠진 리드 수
  overflowCount: number;   // 목표 건수를 넘어 배정하지 못한 리드 수
}

/**
 * 담당자를 고려한 캠페인 배정 계획 (화면 미리보기와 실제 생성이 같은 계산을 쓴다)
 * 1) 각 상담원 본인 담당 리드를 목표 건수까지 먼저  2) 남은 리드를 목표 건수가 남은 상담원에게 차례로
 */
export function planAutoDialAllocation(
  candidateCases: Case[],
  allocations: CreateCampaignParams['allocations'],
  quotaOf: (idx: number) => number,
  assignMode: 'reassign' | 'exclude_others' = 'reassign',
): AutoDialAllocationPlan {
  const perAgent: Case[][] = allocations.map(() => []);
  const quotas = allocations.map((_, i) => Math.max(0, quotaOf(i)));
  const byUser = new Map<string, number>();
  allocations.forEach((a, i) => { if (a.agentUserId) byUser.set(a.agentUserId, i); });
  const rest: Case[] = [];
  let excludedCount = 0;

  for (const c of candidateCases) {
    const owner = c.assignedUserId || null;
    const ownerIdx = owner ? byUser.get(owner) : undefined;
    if (ownerIdx !== undefined && perAgent[ownerIdx].length < quotas[ownerIdx]) {
      perAgent[ownerIdx].push(c);
    } else if (owner && assignMode === 'exclude_others') {
      excludedCount++; // 다른 상담원 담당(또는 본인 목표 건수 초과분 중 남의 리드) → 제외
    } else {
      rest.push(c);
    }
  }
  let cursor = 0;
  let overflowCount = 0;
  for (const c of rest) {
    let placed = false;
    for (let k = 0; k < allocations.length; k++) {
      const i = (cursor + k) % allocations.length;
      if (perAgent[i].length < quotas[i]) {
        perAgent[i].push(c);
        cursor = (i + 1) % allocations.length;
        placed = true;
        break;
      }
    }
    if (!placed) overflowCount++;
  }
  let reassignCount = 0;
  let fromOthersCount = 0;
  perAgent.forEach((list, i) => {
    const uid = allocations[i].agentUserId;
    list.forEach(c => {
      if ((c.assignedUserId || null) !== (uid || null)) {
        reassignCount++;
        if (c.assignedUserId) fromOthersCount++;
      }
    });
  });
  return { perAgent, reassignCount, fromOthersCount, excludedCount, overflowCount };
}

/** 수신거부 성격의 상태인지 (오토콜에서 항상 제외) */
export const isDncStatus = (status?: string | null): boolean => {
  const s = status || '';
  return s.includes('수신정지') || s.includes('수신거부') || s.toUpperCase().includes('DNC');
};

/** 다른 진행/대기/일시정지 캠페인에 이미 잠겨 있는 리드·전화번호 조회 */
export async function fetchActiveLockedLeads(orgId: string): Promise<ActiveLockedLeadInfo[]> {
  if (!supabase || !orgId) return [];
  try {
    const { data, error } = await supabase.rpc('get_autodial_active_locked_cases', { p_org_id: orgId });
    if (!error && Array.isArray(data)) {
      return data.map((r: any) => ({
        caseId: String(r.case_id || ''),
        phoneDigits: String(r.phone_digits || ''),
        campaignId: String(r.campaign_id || ''),
        campaignName: String(r.campaign_name || ''),
        assignedAgentId: String(r.assigned_agent_id || ''),
      }));
    }
  } catch (err) {
    console.warn('[AutoDialV4] get_autodial_active_locked_cases fallback:', err);
  }
  return [];
}

/** 실데이터(communication_logs + auto_dial_queue) 기반 최근 발신 이력 및 당일 발신자 조회 */
export async function fetchRecentCallHistory(orgId: string, lookbackHours = 48): Promise<RecentCallHistoryInfo[]> {
  if (!supabase || !orgId) return [];
  try {
    const { data, error } = await supabase.rpc('get_autodial_recent_call_history', {
      p_org_id: orgId,
      p_lookback_hours: lookbackHours,
    });
    if (!error && Array.isArray(data)) {
      return data.map((r: any) => ({
        caseId: String(r.case_id || ''),
        phoneDigits: String(r.phone_digits || ''),
        lastCalledAt: String(r.last_called_at || ''),
        calledTodayByAgent: r.called_today_by_agent ? String(r.called_today_by_agent) : undefined,
        todayCallCount: Number(r.today_call_count || 0),
      }));
    }
  } catch (err) {
    console.warn('[AutoDialV4] get_autodial_recent_call_history fallback:', err);
  }
  return [];
}

/** 미완료 캠페인 이월 마감 (잔여 pending skipped 처리 + 캠페인 completed + 이월된 case_id 반환) */
export async function rolloverCampaign(campaignId: string): Promise<string[]> {
  if (!supabase || !campaignId) return [];
  try {
    const { data, error } = await supabase.rpc('rollover_autodial_campaign', { p_campaign_id: campaignId });
    if (!error && Array.isArray(data)) {
      return data.map((r: any) => String(r.rolled_over_case_id || '')).filter(Boolean);
    }
  } catch (err) {
    console.warn('[AutoDialV4] rollover_autodial_campaign RPC fallback:', err);
  }
  // 폴백: 직접 업데이트
  const { data: pendings } = await supabase
    .from('auto_dial_queue')
    .select('case_id')
    .eq('campaign_id', campaignId)
    .in('status', ['pending', 'locked']);
  const ids = Array.from(new Set((pendings || []).map((p: any) => String(p.case_id || '')).filter(Boolean)));
  await supabase
    .from('auto_dial_queue')
    .update({ status: 'skipped', result_memo: '신규 캠페인으로 이월 마감', updated_at: new Date().toISOString() })
    .eq('campaign_id', campaignId)
    .in('status', ['pending', 'locked']);
  await supabase
    .from('auto_dial_agent_allocations')
    .update({ is_active: false, current_status: 'offline', updated_at: new Date().toISOString() })
    .eq('campaign_id', campaignId);
  await supabase
    .from('auto_dial_campaigns')
    .update({ status: 'completed', updated_at: new Date().toISOString() })
    .eq('id', campaignId);
  return ids;
}

/** 회사 수신거부(DNC) 등록 번호 전체 (숫자만, 1,000건씩 끊어 받음) */
export async function fetchOrgDncPhoneSet(): Promise<Set<string>> {
  const set = new Set<string>();
  if (!supabase) return set;
  const PAGE = 1000;
  for (let from = 0; from < 100000; from += PAGE) {
    const { data, error } = await supabase
      .from('org_dnc_numbers')
      .select('phone_number')
      .order('id', { ascending: true })
      .range(from, from + PAGE - 1);
    if (error) throw error;
    (data || []).forEach((r: any) => {
      const d = String(r.phone_number || '').replace(/[^0-9]/g, '');
      if (d) set.add(d);
    });
    if (!data || data.length < PAGE) break;
  }
  return set;
}

/**
 * 차세대 오토콜 캠페인 및 상담원별 큐 분배 생성
 */
export async function createAutoDialCampaign(params: CreateCampaignParams): Promise<{ campaignId: string; totalAssigned: number; reassignedCount: number; excludedCount: number }> {
  if (!supabase) throw new Error('Supabase client not initialized');

  const { orgId, name, createdBy, filter, pacing, allocations } = params;

  if (allocations.length === 0) {
    throw new Error('배정할 상담원을 1명 이상 선택해야 합니다.');
  }

  // 수신거부(DNC) 번호·상태는 화면 필터와 관계없이 서버 목록으로 한 번 더 제외한다 (법적 의무)
  const dncSet = await fetchOrgDncPhoneSet();
  const candidateCases = params.candidateCases.filter(c => {
    const digits = (c.phone || '').replace(/[^0-9]/g, '');
    return digits.length >= 9 && !dncSet.has(digits) && !isDncStatus(c.status);
  });

  if (candidateCases.length === 0) {
    throw new Error('오토콜을 진행할 대상 리드가 없습니다. (수신거부 번호는 자동 제외됩니다)');
  }

  // 1. 캠페인 레코드 생성
  const { data: campaignData, error: campError } = await supabase
    .from('auto_dial_campaigns')
    .insert({
      org_id: orgId,
      name,
      status: 'ready',
      target_filter: filter,
      pacing_settings: pacing,
      total_leads: 0, // 큐 분배 후 업데이트
      created_by: createdBy || 'admin',
    })
    .select('id')
    .single();

  if (campError || !campaignData) {
    console.error('[AutoDialV4] Failed to create campaign:', campError);
    throw campError;
  }

  const campaignId = campaignData.id;

  // 2. 담당자를 고려한 배정 계획 (본인 담당 먼저 → 나머지 차례로)
  const assignMode = params.assignMode || 'reassign';
  const plan = planAutoDialAllocation(
    candidateCases,
    allocations,
    (i) => allocations[i].targetCount > 0 ? allocations[i].targetCount : Math.ceil(candidateCases.length / allocations.length),
    assignMode,
  );

  // 3. 담당 변경: 거는 상담원이 그 리드를 보고 결과·녹음·통화 기록을 남길 수 있게 (DB 060 autodial_assign_cases)
  let reassignedCount = 0;
  try {
    for (let i = 0; i < allocations.length; i++) {
      const uid = allocations[i].agentUserId;
      if (!uid) continue;
      const ids = plan.perAgent[i].filter(c => c.assignedUserId !== uid).map(c => c.caseId);
      for (let k = 0; k < ids.length; k += 500) {
        const { data: n, error: aErr } = await supabase.rpc('autodial_assign_cases', {
          p_case_ids: ids.slice(k, k + 500), p_user_id: uid, p_note: `오토콜 캠페인: ${name}`.slice(0, 200),
        });
        if (aErr) throw aErr;
        reassignedCount += Number(n || 0);
      }
    }
  } catch (assignErr: any) {
    await supabase.from('auto_dial_campaigns').update({ status: 'completed', updated_at: new Date().toISOString() }).eq('id', campaignId);
    throw new Error(`리드 담당을 발신 상담원으로 바꾸지 못해 캠페인을 만들지 않았습니다: ${assignErr?.message || assignErr}`);
  }

  // 4. 상담원별 할당·큐 아이템 생성
  const queueInserts: any[] = [];
  const allocationInserts: any[] = [];
  let totalAssigned = 0;

  for (let ai = 0; ai < allocations.length; ai++) {
    const alloc = allocations[ai];
    const assignedLeads: Case[] = plan.perAgent[ai];

    allocationInserts.push({
      campaign_id: campaignId,
      org_id: orgId,
      agent_id: alloc.agentId,
      agent_name: alloc.agentName,
      target_count: assignedLeads.length,
      completed_count: 0,
      connected_count: 0,
      no_answer_count: 0,
      busy_count: 0,
      rejected_count: 0,
      current_status: 'idle',
      is_active: true,
    });

    assignedLeads.forEach((c, idx) => {
      // 듀얼 SIM 회전 옵션: 0 (SIM1)과 1 (SIM2) 교차 할당
      const simSlot = pacing.dualSimRotation ? (idx % 2) : 0;
      
      // 우선순위 점수: 신규=100, 부재1차=80, 부재2차=60, 재통화=120
      let priorityScore = 100;
      const statusText = c.status || '';
      if (statusText.includes('재통화')) priorityScore = 120;
      else if (statusText.includes('부재1')) priorityScore = 80;
      else if (statusText.includes('부재2')) priorityScore = 60;
      else if (statusText.includes('신규')) priorityScore = 100;

      queueInserts.push({
        campaign_id: campaignId,
        org_id: orgId,
        case_id: c.caseId,
        assigned_agent_id: alloc.agentId,
        customer_name: c.customerName || '무명고객',
        phone: c.phone,
        sim_slot: simSlot,
        priority_score: priorityScore,
        attempt_count: 0,
        max_attempts: pacing.maxRetry || 3,
        status: 'pending',
        sort_order: idx,
      });
      totalAssigned++;
    });
  }

  // 3. 할당 레코드 삽입 (실패 시 최소 필드로 재시도, 그래도 실패하면 오류 반환)
  if (allocationInserts.length > 0) {
    const { error: allocError } = await supabase
      .from('auto_dial_agent_allocations')
      .insert(allocationInserts);
    if (allocError) {
      console.error('[AutoDialV4] Allocation insert error:', allocError);
      const minimalInserts = allocationInserts.map(a => ({
        campaign_id: a.campaign_id,
        org_id: a.org_id,
        agent_id: a.agent_id,
        agent_name: a.agent_name,
        target_count: a.target_count,
      }));
      const { error: retryErr } = await supabase
        .from('auto_dial_agent_allocations')
        .insert(minimalInserts);
      if (retryErr) {
        await supabase.from('auto_dial_campaigns').update({ status: 'completed', updated_at: new Date().toISOString() }).eq('id', campaignId);
        throw new Error(`상담원별 오토콜 할당 저장에 실패했습니다: ${retryErr.message || allocError.message}`);
      }
    }
  }

  // 4. 큐 레코드 대량 삽입 (청크 단위 배치)
  const CHUNK_SIZE = 200;
  let failedQueueRows = 0;
  let lastQueueError: any = null;
  for (let i = 0; i < queueInserts.length; i += CHUNK_SIZE) {
    const chunk = queueInserts.slice(i, i + CHUNK_SIZE);
    const { error: qError } = await supabase.from('auto_dial_queue').insert(chunk);
    if (qError) {
      console.error('[AutoDialV4] Queue insert chunk error:', qError);
      failedQueueRows += chunk.length;
      lastQueueError = qError;
    }
  }
  totalAssigned -= failedQueueRows;
  if (totalAssigned <= 0 && lastQueueError) {
    await supabase.from('auto_dial_campaigns').update({ status: 'completed', updated_at: new Date().toISOString() }).eq('id', campaignId);
    throw new Error(`발신 대기열 저장에 실패했습니다: ${lastQueueError.message || lastQueueError}`);
  }

  // 5. 총 할당 리드 수 캠페인에 반영
  await supabase
    .from('auto_dial_campaigns')
    .update({ total_leads: totalAssigned, updated_at: new Date().toISOString() })
    .eq('id', campaignId);

  return { campaignId, totalAssigned, reassignedCount, excludedCount: plan.excludedCount };
}

/** 캠페인 상태 변경 (시작, 일시정지, 종료) */
export async function updateCampaignStatus(campaignId: string, status: AutoDialCampaign['status']): Promise<void> {
  if (!supabase || !campaignId) return;
  await supabase
    .from('auto_dial_campaigns')
    .update({ status, updated_at: new Date().toISOString() })
    .eq('id', campaignId);
}

/** 캠페인 삭제 */
export async function deleteCampaign(campaignId: string): Promise<void> {
  if (!supabase || !campaignId) return;
  await supabase.from('auto_dial_campaigns').delete().eq('id', campaignId);
}

// -------------------------------------------------------------
// 상담원 런타임 HUD API
// -------------------------------------------------------------

/** 상담원 본인에게 활성화된 오토콜 할당 조회 (진행 중인 캠페인 우선) */
export async function fetchMyActiveAllocation(agentId: string): Promise<{ allocation: AutoDialAgentAllocation; campaign: AutoDialCampaign } | null> {
  if (!supabase || !agentId) return null;
  try {
    // 1. SECURITY DEFINER RPC 우선 (RLS 조인/누락 행 자동 복구 포함)
    const { data: rpcData, error: rpcErr } = await supabase.rpc('get_my_active_autodial_allocation');
    if (!rpcErr && rpcData && rpcData.allocation && rpcData.campaign) {
      return {
        allocation: rowToAllocation(rpcData.allocation),
        campaign: rowToCampaign(rpcData.campaign),
      };
    }

    const cleanId = agentId.trim();
    const { data: allocs, error } = await supabase
      .from('auto_dial_agent_allocations')
      .select('*, auto_dial_campaigns (*)')
      .ilike('agent_id', cleanId)
      .eq('is_active', true)
      .order('created_at', { ascending: false })
      .limit(10);

    if (!error && allocs && allocs.length > 0) {
      const nonEnded = allocs.filter((a: any) => {
        const st = a.auto_dial_campaigns?.status;
        return st && st !== 'completed' && st !== 'archived';
      });
      if (nonEnded.length > 0) {
        const kstToday = new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 10);
        const isTodayCamp = (c: any) => {
          if (!c?.created_at) return false;
          const kst = new Date(new Date(c.created_at).getTime() + 9 * 3600 * 1000).toISOString().slice(0, 10);
          return kst === kstToday;
        };
        const active =
          nonEnded.find((a: any) => a.auto_dial_campaigns?.status === 'running' && isTodayCamp(a.auto_dial_campaigns)) ||
          nonEnded.find((a: any) => a.auto_dial_campaigns?.status === 'ready' && isTodayCamp(a.auto_dial_campaigns)) ||
          nonEnded.find((a: any) => a.auto_dial_campaigns?.status === 'running') ||
          nonEnded.find((a: any) => a.auto_dial_campaigns?.status === 'ready') ||
          nonEnded[0];
        if (active && active.auto_dial_campaigns) {
          return {
            allocation: rowToAllocation(active),
            campaign: rowToCampaign(active.auto_dial_campaigns),
          };
        }
      }
    }

    // 폴백: auto_dial_agent_allocations 행이 누락된 경우 auto_dial_queue에서 본인 대기열 조회
    const { data: qItems, error: qErr } = await supabase
      .from('auto_dial_queue')
      .select('campaign_id, org_id, status, result, auto_dial_campaigns (*)')
      .ilike('assigned_agent_id', cleanId)
      .order('created_at', { ascending: false })
      .limit(200);

    if (qErr || !qItems || qItems.length === 0) return null;

    const getCamp = (q: any) => Array.isArray(q.auto_dial_campaigns) ? q.auto_dial_campaigns[0] : q.auto_dial_campaigns;
    const validItems = qItems.filter((q: any) => {
      const st = getCamp(q)?.status;
      return st && st !== 'completed' && st !== 'archived';
    });
    if (validItems.length === 0) return null;

    const chosenCampRow: any =
      getCamp(validItems.find((q: any) => getCamp(q)?.status === 'running') || {}) ||
      getCamp(validItems.find((q: any) => getCamp(q)?.status === 'ready') || {}) ||
      getCamp(validItems[0]);

    if (!chosenCampRow) return null;

    const campItems = validItems.filter((q: any) => q.campaign_id === chosenCampRow.id);
    const completedCount = campItems.filter((q: any) => q.status === 'completed' || q.status === 'skipped').length;
    const nowIso = new Date().toISOString();

    return {
      allocation: {
        id: `fallback-${chosenCampRow.id}-${cleanId}`,
        campaignId: chosenCampRow.id,
        orgId: chosenCampRow.org_id,
        agentId: cleanId,
        agentName: cleanId.split('@')[0],
        targetCount: campItems.length,
        completedCount,
        connectedCount: campItems.filter((q: any) => q.result === 'connected').length,
        noAnswerCount: campItems.filter((q: any) => q.result === 'no_answer').length,
        busyCount: campItems.filter((q: any) => q.result === 'busy').length,
        rejectedCount: campItems.filter((q: any) => q.result === 'rejected').length,
        currentStatus: 'idle',
        lastStatusChangedAt: chosenCampRow.created_at || nowIso,
        isActive: true,
        createdAt: chosenCampRow.created_at || nowIso,
        updatedAt: chosenCampRow.updated_at || nowIso,
      },
      campaign: rowToCampaign(chosenCampRow),
    };
  } catch (err) {
    console.error('[AutoDialV4] fetchMyActiveAllocation error:', err);
    return null;
  }
}

/** 상담원의 다음 통화 대기 리드 1건 취득 (원자적 락) */
export async function getNextQueueItem(campaignId: string, agentId: string): Promise<AutoDialQueueItem | null> {
  if (!supabase) return null;
  try {
    // 1. 서버 측 원자적 큐 선점 RPC 우선 (FOR UPDATE SKIP LOCKED)
    const { data: rpcItems, error: rpcErr } = await supabase.rpc('claim_next_autodial_item', {
      p_campaign_id: campaignId,
      p_agent_ref: agentId,
    });
    if (!rpcErr && Array.isArray(rpcItems)) {
      return rpcItems.length > 0 ? rowToQueueItem(rpcItems[0]) : null;
    }
    // 야간 오토콜 차단(DB 061): 폴백으로 넘어가지 않고 멈춘다
    if (rpcErr && isNightCallBlockedError(rpcErr)) throw new NightCallBlockedError();

    // 2. 폴백: 조건부 낙관적 락
    const { data, error } = await supabase
      .from('auto_dial_queue')
      .select('*')
      .eq('campaign_id', campaignId)
      .eq('assigned_agent_id', agentId)
      .eq('status', 'pending')
      .order('priority_score', { ascending: false })
      .order('sort_order', { ascending: true })
      .limit(1)
      .maybeSingle();

    if (error || !data) return null;

    const { data: lockedRow, error: lockErr } = await supabase
      .from('auto_dial_queue')
      .update({ status: 'locked', last_attempt_at: new Date().toISOString() })
      .eq('id', data.id)
      .eq('status', 'pending')
      .select('*')
      .maybeSingle();
    if (lockErr && isNightCallBlockedError(lockErr)) throw new NightCallBlockedError();

    return lockedRow ? rowToQueueItem(lockedRow) : null;
  } catch (err) {
    if (err instanceof NightCallBlockedError) throw err;
    console.error('[AutoDialV4] getNextQueueItem error:', err);
    return null;
  }
}

/** 큐 아이템 상태 실시간 업데이트 */
export async function updateQueueItemStatus(
  queueItemId: string,
  status: AutoDialQueueItem['status'],
  updates?: Partial<AutoDialQueueItem>
): Promise<void> {
  if (!supabase || !queueItemId) return;
  const payload: any = {
    status,
    updated_at: new Date().toISOString(),
  };
  if (updates?.result) payload.result = updates.result;
  if (updates?.resultMemo !== undefined) payload.result_memo = updates.resultMemo;
  if (updates?.callDurationSeconds !== undefined) payload.call_duration_seconds = updates.callDurationSeconds;
  if (updates?.attemptCount !== undefined) payload.attempt_count = updates.attemptCount;

  await supabase.from('auto_dial_queue').update(payload).eq('id', queueItemId);
}

// -------------------------------------------------------------
// 2026-12-08 [KIRO] PC 원격 오토콜: PC가 다음 번호를 폰 앱으로 보내고(pending_calls),
// 폰 앱이 남기는 상태(받음 dialed → 통화 시작 ::calling → 끝 ended)를 따라간다. (DB 071)
//   autoPlace = true면 폰 앱 1.9.1+가 통화 버튼 없이 바로 건다 (그 전 버전은 지금처럼 전화 준비 상태)
// -------------------------------------------------------------
export type PhoneCallPhase = 'sent' | 'received' | 'calling' | 'ended' | 'cancelled';

export interface PhoneCallRequestState {
  phase: PhoneCallPhase;
  dialedAt?: string | null;
  /** 폰 앱(1.9.3+)이 실제로 지정해 건 유심 (0/1). null = 폰 기본 또는 확인 안 됨 (DB 077) */
  simSlotUsed?: number | null;
}

export const phoneCallPhaseOf = (row: { status?: string; customer_name?: string | null } | null | undefined): PhoneCallPhase => {
  const status = row?.status || 'pending';
  if (status === 'ended') return 'ended';
  if (status === 'cancelled') return 'cancelled';
  if (status === 'dialed') return String(row?.customer_name || '').includes('::calling') ? 'calling' : 'received';
  return 'sent';
};

/** 폰으로 전화 요청 보내기 → 요청 id */
export async function sendAutoDialCallToPhone(params: {
  queueItemId: string;
  caseId: string;
  customerName: string;
  phone: string;
  autoPlace: boolean;
  /** 0 = SIM 1, 1 = SIM 2, null = 폰 기본 */
  simSlot?: number | null;
}): Promise<string> {
  if (!supabase) throw new Error('서버에 연결되어 있지 않습니다.');
  const digits = (params.phone || '').replace(/[^0-9]/g, '');
  const { data, error } = await supabase
    .from('pending_calls')
    .insert({
      phone_number: digits,
      customer_name: params.customerName || '고객',
      case_id: params.caseId,
      status: 'pending',
      auto_dial_queue_id: params.queueItemId,
      auto_place: params.autoPlace,
      // 2026-12-12 [KIRO] DB 077: 어느 유심으로 걸지 (null = 폰 기본). 폰 앱 1.9.3+만 따른다
      ...(params.simSlot === 0 || params.simSlot === 1 ? { sim_slot: params.simSlot } : {}),
    })
    .select('id')
    .single();
  if (error || !data) {
    if (isNightCallBlockedError(error)) throw new NightCallBlockedError();
    throw new Error(error?.message || '폰으로 전화 요청을 보내지 못했습니다.');
  }
  return data.id as string;
}

/** 폰 요청 상태 한 번 읽기 (실시간 알림이 늦을 때 보조 확인) */
export async function fetchPhoneCallRequest(id: string): Promise<PhoneCallRequestState | null> {
  if (!supabase || !id) return null;
  const { data } = await supabase.from('pending_calls').select('status, customer_name, dialed_at, sim_slot_used').eq('id', id).maybeSingle();
  if (!data) return null;
  return { phase: phoneCallPhaseOf(data), dialedAt: data.dialed_at, simSlotUsed: (data as any).sim_slot_used ?? null };
}

/** 아직 폰이 걸지 않은 요청 취소 (건너뛰기·휴식·나가기) */
export async function cancelPhoneCallRequest(id: string): Promise<void> {
  if (!supabase || !id) return;
  await supabase.from('pending_calls').update({ status: 'cancelled' }).eq('id', id).in('status', ['pending', 'dialed']);
}

/** 처리 끝난 요청 행 지우기 (폰 앱이 예전 요청을 다시 보지 않게) */
export async function deletePhoneCallRequest(id: string): Promise<void> {
  if (!supabase || !id) return;
  await supabase.from('pending_calls').delete().eq('id', id);
}

/**
 * 폰이 올린 실제 통화 시간 (통화 기록 CALL_OUT). 0이면 연결 안 됨.
 * 폰의 통화 기록 업로드가 늦을 수 있어 못 찾으면 null.
 */
export async function fetchRecentCallOutDuration(phone: string, sinceIso: string): Promise<number | null> {
  if (!supabase) return null;
  const digits = (phone || '').replace(/[^0-9]/g, '');
  const { data } = await supabase
    .from('communication_logs')
    .select('duration, timestamp')
    .eq('phone_number', digits)
    .eq('type', 'CALL_OUT')
    .gte('timestamp', sinceIso)
    .order('timestamp', { ascending: false })
    .limit(1);
  if (!data || data.length === 0) return null;
  return Number(data[0].duration || 0);
}

/** 대기열 건을 다시 대기로 (폰에 걸기 전에 멈춘 경우) */
export async function releaseQueueItem(queueItemId: string): Promise<void> {
  if (!supabase || !queueItemId) return;
  await supabase
    .from('auto_dial_queue')
    .update({ status: 'pending', updated_at: new Date().toISOString() })
    .eq('id', queueItemId)
    .eq('status', 'locked');
}

/** 상담원 실시간 라이브 상태 변경 (플로어 전광판 실시간 방송) */
export async function updateAgentLiveStatus(
  allocationId: string,
  status: AutoDialAgentAllocation['currentStatus'],
  extra?: { caseId?: string; customerName?: string }
): Promise<void> {
  if (!supabase || !allocationId) return;
  const payload: any = {
    current_status: status,
    last_status_changed_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };
  if (extra?.caseId !== undefined) payload.current_case_id = extra.caseId || null;
  if (extra?.customerName !== undefined) payload.current_customer_name = extra.customerName || null;

  await supabase.from('auto_dial_agent_allocations').update(payload).eq('id', allocationId);
}

export interface CompleteCallParams {
  queueItemId: string;
  campaignId: string;
  allocationId: string;
  caseId: string;
  agentId: string;
  agentDisplayName?: string;        // 발신 상담원 활동명 (메모·타임라인 표시용)
  result: 'connected' | 'no_answer' | 'busy' | 'rejected' | 'callback' | 'invalid';
  caseStatusToSet: string;          // CRM 케이스 변경 상태 (예: '상담중', '부재 1차', 'AUTO_NO_ANSWER')
  resultMemo: string;
  durationSeconds: number;
}

/** 부재 차수 자동 승격 헬퍼 (부재 1차 -> 부재 2차 -> 부재 3차) */
function resolveNextMissedStatus(currentStatus?: string | null): string {
  const s = (currentStatus || '').replace(/\s+/g, '');
  if (s.includes('부재1')) return '부재 2차';
  if (s.includes('부재2') || s.includes('부재3')) return '부재 3차';
  return '부재 1차';
}

/** 캠페인 잔여 대기열이 0건이면 캠페인 자동 완료 처리 */
async function checkAndAutoCompleteCampaign(campaignId: string): Promise<void> {
  if (!supabase || !campaignId) return;
  try {
    const { count, error } = await supabase
      .from('auto_dial_queue')
      .select('id', { count: 'exact', head: true })
      .eq('campaign_id', campaignId)
      .in('status', ['pending', 'locked', 'dialing', 'ringing', 'talking', 'wrapup']);
    if (!error && count === 0) {
      const nowIso = new Date().toISOString();
      await supabase
        .from('auto_dial_campaigns')
        .update({ status: 'completed', updated_at: nowIso })
        .eq('id', campaignId)
        .neq('status', 'completed');
      await supabase
        .from('auto_dial_agent_allocations')
        .update({ is_active: false, current_status: 'offline', updated_at: nowIso })
        .eq('campaign_id', campaignId);
    }
  } catch (err) {
    console.warn('[AutoDialV4] checkAndAutoCompleteCampaign warning:', err);
  }
}

/**
 * 통화중(busy) 처리: 현재 캠페인 큐의 맨 뒤로 자동 이동 (최대 재시도 도달 시 완료)
 */
export async function requeueBusyToEnd(params: {
  queueItemId: string;
  campaignId: string;
  caseId: string;
  agentId: string;
  agentDisplayName?: string;
  resultMemo: string;
  durationSeconds: number;
}): Promise<{ requeued: boolean; caseSaved: boolean; caseError?: string }> {
  if (!supabase) return { requeued: false, caseSaved: false, caseError: '서버에 연결되지 않았습니다' };
  let requeued = false;
  let caseSaved = true;
  let caseError: string | undefined;

  try {
    const { data, error } = await supabase.rpc('requeue_autodial_busy_to_end', {
      p_queue_item_id: params.queueItemId,
      p_result_memo: params.resultMemo || '',
      p_duration_seconds: params.durationSeconds || 0,
    });
    if (!error) {
      requeued = Boolean(data);
    } else {
      throw error;
    }
  } catch (err: any) {
    console.warn('[AutoDialV4] requeue_autodial_busy_to_end fallback:', err);
    // 폴백: 큐 완료 처리
    await supabase
      .from('auto_dial_queue')
      .update({
        status: 'completed',
        result: 'busy',
        result_memo: params.resultMemo,
        call_duration_seconds: params.durationSeconds,
        last_attempt_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      })
      .eq('id', params.queueItemId);
  }

  // CRM 리드 메모에 발신 담당자명과 통화중 이력 기록
  try {
    const { data: currentCase, error: readErr } = await supabase
      .from('cases')
      .select('special_memo')
      .eq('case_id', params.caseId)
      .maybeSingle();
    if (readErr) throw readErr;
    if (currentCase) {
      const now = new Date();
      const nowIso = now.toISOString();
      const dateStr = `${String(now.getMonth() + 1).padStart(2, '0')}.${String(now.getDate()).padStart(2, '0')}`;
      const timeStr = now.toLocaleTimeString('ko-KR', { timeZone: 'Asia/Seoul', hour: '2-digit', minute: '2-digit', hour12: false });
      const actor = (params.agentDisplayName || params.agentId || '상담원').trim();
      const tag = requeued ? '통화중·맨뒤재투입' : '통화중·최대시도';
      const content = `[오토콜 ${dateStr} ${timeStr} · ${actor} · ${tag}] ${params.resultMemo || ''}`.trim();
      const memos = Array.isArray(currentCase.special_memo) ? currentCase.special_memo : [];
      const { data: saved, error: updErr } = await supabase
        .from('cases')
        .update({
          special_memo: [{ id: `memo_${Date.now()}`, createdAt: nowIso, content }, ...memos],
          updated_at: nowIso,
        })
        .eq('case_id', params.caseId)
        .select('case_id');
      if (updErr) throw updErr;
      if (!saved || saved.length === 0) throw new Error('리드 수정 권한이 없습니다 (담당 상담원 확인)');
    }
  } catch (e: any) {
    caseSaved = false;
    caseError = e?.message || String(e);
  }

  if (!requeued) {
    await checkAndAutoCompleteCampaign(params.campaignId);
  }
  return { requeued, caseSaved, caseError };
}

/**
 * 통화 결과 최종 기록 & CRM 케이스/통화 이력 동기화
 */
export async function completeAutoDialCall(params: CompleteCallParams): Promise<{ caseSaved: boolean; caseError?: string; appliedStatus?: string }> {
  if (!supabase) return { caseSaved: false, caseError: '서버에 연결되지 않았습니다' };
  // [2026-12-07 KIRO] 리드 저장 결과를 돌려준다 (예전엔 실패해도 콘솔에만 남아 결과가 소리 없이 사라졌다)
  let caseSaved = true;
  let caseError: string | undefined;
  let appliedStatus: string | undefined;

  const {
    queueItemId,
    campaignId,
    allocationId,
    caseId,
    agentId,
    agentDisplayName,
    result,
    caseStatusToSet,
    resultMemo,
    durationSeconds,
  } = params;

  const now = new Date();
  const nowIso = now.toISOString();
  const actorName = (agentDisplayName || agentId || '오토콜').trim();

  // 1. 큐 아이템 완료 처리
  await supabase
    .from('auto_dial_queue')
    .update({
      status: 'completed',
      result,
      result_memo: resultMemo,
      call_duration_seconds: durationSeconds,
      last_attempt_at: nowIso,
      updated_at: nowIso,
    })
    .eq('id', queueItemId);

  // 2. CRM 리드 상태 변경 & 상담 메모 추가
  try {
    const { data: currentCase, error: readErr } = await supabase
      .from('cases')
      .select('status, special_memo, status_logs')
      .eq('case_id', caseId)
      .maybeSingle();
    if (readErr) throw readErr;
    if (!currentCase) throw new Error('리드를 찾을 수 없습니다: ' + caseId);

    // 부재 차수 자동 승격 (AUTO_NO_ANSWER 또는 기본 '부재 1차' 요청 시 기존 상태 기반으로 1차->2차->3차 승격)
    let resolvedStatus = caseStatusToSet;
    if (caseStatusToSet === 'AUTO_NO_ANSWER' || (result === 'no_answer' && caseStatusToSet === '부재 1차')) {
      resolvedStatus = resolveNextMissedStatus(currentCase.status);
    } else if (caseStatusToSet === 'AUTO_NO_ANSWER_TIMEOUT') {
      resolvedStatus = resolveNextMissedStatus(currentCase.status);
    }
    appliedStatus = resolvedStatus;

    const resultLabel =
      result === 'connected' ? '통화완료'
      : result === 'busy' ? '통화중'
      : result === 'callback' ? '재통화예약'
      : result === 'rejected' ? '진행불가'
      : result === 'invalid' ? '결번/오류'
      : (resolvedStatus || '부재');

    const dateStr = `${String(now.getMonth() + 1).padStart(2, '0')}.${String(now.getDate()).padStart(2, '0')}`;
    const timeStr = now.toLocaleTimeString('ko-KR', { timeZone: 'Asia/Seoul', hour: '2-digit', minute: '2-digit', hour12: false });
    const content = `[오토콜 ${dateStr} ${timeStr} · ${actorName} · ${resultLabel}] ${resultMemo || ''}`.trim();
    const memos = Array.isArray(currentCase.special_memo) ? currentCase.special_memo : [];
    const patch: Record<string, unknown> = {
      special_memo: [{ id: `memo_${Date.now()}`, createdAt: nowIso, content }, ...memos],
      updated_at: nowIso,
    };
    if (resolvedStatus && resolvedStatus !== currentCase.status) {
      const logs = Array.isArray(currentCase.status_logs) ? currentCase.status_logs : [];
      patch.status = resolvedStatus;
      patch.status_logs = [...logs, {
        logId: `log_${Date.now()}`, caseId, changedAt: nowIso, changedBy: actorName,
        fromStatus: currentCase.status, toStatus: resolvedStatus, memo: `오토콜 결과 (${actorName})`,
      }];
    }
    // 권한(RLS)에 막히면 오류 없이 0행이 되므로 저장된 행을 돌려받아 확인한다
    const { data: saved, error: updErr } = await supabase.from('cases').update(patch).eq('case_id', caseId).select('case_id');
    if (updErr) throw updErr;
    if (!saved || saved.length === 0) throw new Error('이 리드를 수정할 권한이 없습니다 (담당 상담원 확인)');
  } catch (caseErr: any) {
    console.error('[AutoDialV4] Error updating case after call:', caseErr);
    caseSaved = false;
    caseError = caseErr?.message || String(caseErr);
  }
  // 4 & 5. 상담원 할당 및 캠페인 카운트 원자적 증가 (70인 동시 종료 경합 방지)
  try {
    const { error: atomicErr } = await supabase.rpc('complete_autodial_call_atomic', {
      p_campaign_id: campaignId,
      p_allocation_id: allocationId,
      p_is_connected: result === 'connected',
      p_is_no_answer: result === 'no_answer',
      p_is_busy: result === 'busy',
      p_is_rejected: result === 'rejected' || result === 'invalid',
    });
    if (!atomicErr) {
      await checkAndAutoCompleteCampaign(campaignId);
      return { caseSaved, caseError, appliedStatus };
    }
  } catch { /* fallback below */ }

  // 폴백: RPC 미배포 환경
  try {
    const { data: alloc } = await supabase
      .from('auto_dial_agent_allocations')
      .select('completed_count, connected_count, no_answer_count, busy_count, rejected_count')
      .eq('id', allocationId)
      .maybeSingle();

    if (alloc) {
      const updates: any = {
        completed_count: (alloc.completed_count || 0) + 1,
        updated_at: nowIso,
      };
      if (result === 'connected') updates.connected_count = (alloc.connected_count || 0) + 1;
      else if (result === 'no_answer') updates.no_answer_count = (alloc.no_answer_count || 0) + 1;
      else if (result === 'busy') updates.busy_count = (alloc.busy_count || 0) + 1;
      else if (result === 'rejected') updates.rejected_count = (alloc.rejected_count || 0) + 1;

      await supabase.from('auto_dial_agent_allocations').update(updates).eq('id', allocationId);
    }
  } catch (allocErr) {
    console.error('[AutoDialV4] Error updating allocation stats:', allocErr);
  }

  try {
    const { data: camp } = await supabase
      .from('auto_dial_campaigns')
      .select('completed_leads, connected_leads, no_answer_leads')
      .eq('id', campaignId)
      .maybeSingle();

    if (camp) {
      const updates: any = {
        completed_leads: (camp.completed_leads || 0) + 1,
        updated_at: nowIso,
      };
      if (result === 'connected') updates.connected_leads = (camp.connected_leads || 0) + 1;
      else if (result === 'no_answer') updates.no_answer_leads = (camp.no_answer_leads || 0) + 1;

      await supabase.from('auto_dial_campaigns').update(updates).eq('id', campaignId);
    }
  } catch (campErr) {
    console.error('[AutoDialV4] Error updating campaign stats:', campErr);
  }
  await checkAndAutoCompleteCampaign(campaignId);
  return { caseSaved, caseError, appliedStatus };
}

/** 기간별 오토콜 성과 분석 · 직원 평가 · 히스토리 조회 */
export async function fetchAutoDialAnalytics(fromIso: string, toIso: string): Promise<AutoDialAnalyticsResult> {
  if (!supabase) return { agentStats: [], hourlyStats: [], campaigns: [] };
  const { data, error } = await supabase.rpc('get_autodial_analytics', {
    p_from: fromIso,
    p_to: toIso,
  });
  if (error) {
    console.warn('[AutoDialV4] get_autodial_analytics error:', error);
    return { agentStats: [], hourlyStats: [], campaigns: [] };
  }
  return {
    agentStats: Array.isArray(data?.agentStats) ? data.agentStats : [],
    hourlyStats: Array.isArray(data?.hourlyStats) ? data.hourlyStats : [],
    campaigns: Array.isArray(data?.campaigns) ? data.campaigns.map(rowToCampaign) : [],
  };
}

/** 특정 캠페인의 전체 발신 큐 이력 조회 (종료 캠페인 아카이브 드릴다운용) */
export async function fetchCampaignQueueItems(campaignId: string): Promise<AutoDialQueueItem[]> {
  if (!supabase || !campaignId) return [];
  const { data, error } = await supabase
    .from('auto_dial_queue')
    .select('*')
    .eq('campaign_id', campaignId)
    .order('sort_order', { ascending: true })
    .limit(2000);
  if (error) {
    console.warn('[AutoDialV4] fetchCampaignQueueItems error:', error);
    return [];
  }
  return (data || []).map(rowToQueueItem);
}

/**
 * 골든타임 부재 재투입: 당일 부재 건을 큐로 다시 복귀시켜 재회전
 */
export async function recycleMissedCalls(campaignId: string): Promise<number> {
  if (!supabase || !campaignId) return 0;
  try {
    // 1. 최대 시도 횟수 미만인 no_answer 건 조회
    const { data: missedItems, error } = await supabase
      .from('auto_dial_queue')
      .select('id, attempt_count, max_attempts, sim_slot')
      .eq('campaign_id', campaignId)
      .eq('result', 'no_answer')
      .lt('attempt_count', 3);

    if (error || !missedItems || missedItems.length === 0) return 0;

    // 2. 부재 건들의 상태를 다시 'pending'으로 바꾸고 차수 증가 + 유심 슬롯 교체 (스마트 교차)
    let recycledCount = 0;
    for (const item of missedItems) {
      await supabase
        .from('auto_dial_queue')
        .update({
          status: 'pending',
          attempt_count: (item.attempt_count || 0) + 1,
          sim_slot: item.sim_slot === 0 ? 1 : 0, // 다음엔 다른 SIM으로 발신
          priority_score: 70, // 2차 시도는 신규보다 약간 후순위
          result: null,
          updated_at: new Date().toISOString(),
        })
        .eq('id', item.id);
      recycledCount++;
    }

    return recycledCount;
  } catch (err) {
    console.error('[AutoDialV4] recycleMissedCalls error:', err);
    return 0;
  }
}

// -------------------------------------------------------------
// Realtime 구독 헬퍼
// -------------------------------------------------------------

/** 실시간 플로어 전광판 모니터링 구독 (상담원들의 상태/콜수 실시간 변경 감지) */
export function subscribeFloorAllocations(campaignId: string, onChange: () => void): () => void {
  if (!supabase || !campaignId) return () => {};

  const channel = supabase
    .channel(`floor_allocations_${campaignId}`)
    .on(
      'postgres_changes',
      {
        event: '*',
        schema: 'public',
        table: 'auto_dial_agent_allocations',
        filter: `campaign_id=eq.${campaignId}`,
      },
      () => {
        onChange();
      }
    )
    .subscribe();

  return () => {
    supabase.removeChannel(channel);
  };
}
