// ============================================
// 팀 관리 (멤버·초대·리드 배정) — DB 함수: 007_team_management.sql, 028_agent_security_profiles.sql
// ============================================
import { supabase, saveSettingToSupabase } from './supabase';
import { checkOrgSeatLimit } from './sessionGuard';
import {
  OrgRole,
  MemberSecurityProfile,
  DEFAULT_AGENT_SECURITY_PROFILE,
  AdminPermissions,
  TelegramAdminPermissions,
  NoticeAdminPermissions,
  TrainingAdminPermissions,
  SettingsAdminPermissions,
  DEFAULT_TIER1_PERMISSIONS,
  DEFAULT_TIER2_PERMISSIONS,
  DEFAULT_TIER3_PERMISSIONS,
  OWNER_FULL_PERMISSIONS,
} from './org';

export type { MemberSecurityProfile, AdminPermissions, AdminTier, TelegramAdminPermissions, NoticeAdminPermissions, TrainingAdminPermissions, SettingsAdminPermissions } from './org';
export {
  DEFAULT_AGENT_SECURITY_PROFILE,
  TRUSTED_TEAM_LEAD_SECURITY_PROFILE,
  DEFAULT_TIER1_PERMISSIONS,
  DEFAULT_TIER2_PERMISSIONS,
  DEFAULT_TIER3_PERMISSIONS,
  OWNER_FULL_PERMISSIONS,
} from './org';

export interface TeamMember {
  userId: string;
  email: string;
  displayName: string;
  role: OrgRole;
  status: 'active' | 'disabled';
  joinedAt: string;
  lastSignInAt?: string;
  assignedCases: number;
  uiMode: 'standard' | 'lite_only';
  securityProfile: MemberSecurityProfile;
  adminPermissions?: AdminPermissions;
  sessionRevokedAt?: string;
  teamName?: string;
  avatarUrl?: string;
}

export const DEFAULT_ORG_TEAMS = ['1팀', '2팀', '3팀', '본부'];

/** 조직의 팀 목록 조회 (settings.orgTeams, 없으면 기본 4개 팀) */
export const fetchOrgTeams = async (): Promise<string[]> => {
  if (!supabase) return [...DEFAULT_ORG_TEAMS];
  try {
    const { data, error } = await supabase
      .from('settings')
      .select('value')
      .eq('key', 'orgTeams')
      .maybeSingle();
    if (error) throw error;
    const raw = data?.value;
    if (Array.isArray(raw)) {
      const cleaned = raw.map(v => String(v || '').trim()).filter(Boolean);
      if (cleaned.length > 0) return Array.from(new Set(cleaned));
    }
  } catch (err) {
    console.warn('[fetchOrgTeams] fallback to default:', err);
  }
  return [...DEFAULT_ORG_TEAMS];
};

/** 조직의 팀 목록 저장 */
export const saveOrgTeams = async (teams: string[]): Promise<void> => {
  const cleaned = Array.from(new Set(teams.map(t => t.trim()).filter(Boolean)));
  if (cleaned.length === 0) throw new Error('최소 1개 이상의 팀이 필요합니다.');
  const ok = await saveSettingToSupabase('orgTeams', cleaned);
  if (!ok) throw new Error('팀 목록 저장에 실패했습니다.');
};

export type HrEmploymentStatus = 'active' | 'leave' | 'resigned';

export interface MemberHrStatusRecord {
  status: HrEmploymentStatus;
  effectiveDate?: string; // 휴직 시작일 또는 퇴직일 (YYYY-MM-DD)
  returnDate?: string;    // 휴직 복귀 예정일 (YYYY-MM-DD)
  reason?: string;        // 사유/메모
  updatedAt?: string;
}

/** 조직 멤버별 휴직/퇴직 상태 맵 조회 (settings.memberHrStatuses) */
export const fetchMemberHrStatuses = async (): Promise<Record<string, MemberHrStatusRecord>> => {
  if (!supabase) return {};
  try {
    const { data, error } = await supabase
      .from('settings')
      .select('value')
      .eq('key', 'memberHrStatuses')
      .maybeSingle();
    if (error) throw error;
    if (data?.value && typeof data.value === 'object' && !Array.isArray(data.value)) {
      return data.value as Record<string, MemberHrStatusRecord>;
    }
  } catch (err) {
    console.warn('[fetchMemberHrStatuses] fallback empty:', err);
  }
  return {};
};

/** 멤버의 휴직/퇴직 상태 저장 (복직/재직 시 null 전달해 정리) */
export const saveMemberHrStatus = async (
  userId: string,
  record: MemberHrStatusRecord | null
): Promise<Record<string, MemberHrStatusRecord>> => {
  const current = await fetchMemberHrStatuses();
  const next = { ...current };
  if (!record || record.status === 'active') {
    delete next[userId];
  } else {
    next[userId] = {
      ...record,
      updatedAt: new Date().toISOString(),
    };
  }
  const ok = await saveSettingToSupabase('memberHrStatuses', next);
  if (!ok) throw new Error('인사 상태 저장에 실패했습니다.');
  return next;
};

export interface TeamInvite {
  id: string;
  email: string;
  role: OrgRole;
  displayName?: string;
  createdAt: string;
  expiresAt: string;
}

const need = () => {
  if (!supabase) throw new Error('Supabase가 설정되지 않았습니다');
  return supabase;
};

/** 한국어 오류 문구로 바꿔서 던진다 (DB 함수가 한국어 메시지를 RAISE함) */
const fail = (error: any): never => {
  const msg = String(error?.message || error || '알 수 없는 오류');
  throw new Error(msg.replace(/^.*?ERROR:\s*/, ''));
};

export const fetchTeamMembers = async (): Promise<TeamMember[]> => {
  const { data, error } = await need().rpc('list_org_members');
  if (error) fail(error);
  return (data || []).map((r: any) => ({
    userId: r.user_id,
    email: r.email,
    displayName: r.display_name || r.email,
    role: r.role,
    status: r.status,
    joinedAt: r.joined_at,
    lastSignInAt: r.last_sign_in_at || undefined,
    assignedCases: Number(r.assigned_cases || 0),
    uiMode: (r.ui_mode as 'standard' | 'lite_only') || 'standard',
    securityProfile: (r.security_profile as MemberSecurityProfile) || DEFAULT_AGENT_SECURITY_PROFILE,
    adminPermissions: r.role === 'owner' 
      ? OWNER_FULL_PERMISSIONS 
      : {
          ...((r.admin_permissions as AdminPermissions) || DEFAULT_TIER1_PERMISSIONS),
          telegram: (r.admin_permissions as any)?.telegram || DEFAULT_TIER1_PERMISSIONS.telegram,
        },
    sessionRevokedAt: r.session_revoked_at || undefined,
    teamName: r.team_name || '1팀',
    avatarUrl: r.avatar_url || undefined,
  }));
};

export const updateMemberTeam = async (
  userId: string,
  teamName: string
): Promise<void> => {
  const { error } = await need().rpc('update_member_team', {
    p_user_id: userId,
    p_team_name: teamName,
  });
  if (error) fail(error);
};

export const updateAdminPermissions = async (
  userId: string,
  permissions: AdminPermissions
): Promise<void> => {
  const { error } = await need().rpc('update_admin_permissions', {
    p_user_id: userId,
    p_admin_permissions: permissions,
  });
  if (error) fail(error);
};

export const updateTeamMember = async (
  userId: string,
  changes: { 
    role?: OrgRole; 
    status?: 'active' | 'disabled'; 
    displayName?: string; 
    uiMode?: 'standard' | 'lite_only';
    securityProfile?: MemberSecurityProfile;
    adminPermissions?: AdminPermissions;
  },
): Promise<void> => {
  const { error } = await need().rpc('update_org_member', {
    p_user_id: userId,
    p_role: changes.role ?? null,
    p_status: changes.status ?? null,
    p_display_name: changes.displayName ?? null,
    p_ui_mode: changes.uiMode ?? null,
    p_security_profile: changes.securityProfile ?? null,
  });
  if (error) fail(error);

  if (changes.adminPermissions) {
    await updateAdminPermissions(userId, changes.adminPermissions);
  }
};

/** 관리자 전용: 상담원 세션 즉시 강제 파기 (Realtime 브로드캐스트 + DB 기록) */
export const revokeMemberSession = async (orgId: string, userId: string): Promise<void> => {
  const sb = need();
  const { error } = await sb.rpc('revoke_member_session', { p_user_id: userId });
  if (error) fail(error);

  // 실시간 세션 파기 신호 전송 (접속 중인 웹/앱 즉시 강제 퇴출)
  try {
    const channel = sb.channel(`org-${orgId}-security`);
    await channel.send({
      type: 'broadcast',
      event: 'session_revoked',
      payload: { userId, timestamp: new Date().toISOString() },
    });
  } catch (e) {
    console.warn('[Security] Realtime revoke broadcast error:', e);
  }
};

export const fetchPendingInvites = async (orgId: string): Promise<TeamInvite[]> => {
  const { data, error } = await need()
    .from('org_invites')
    .select('id, email, role, display_name, created_at, expires_at')
    .eq('org_id', orgId)
    .is('accepted_at', null)
    .order('created_at', { ascending: false });
  if (error) fail(error);
  return (data || []).map((r: any) => ({
    id: r.id, email: r.email, role: r.role, displayName: r.display_name || undefined,
    createdAt: r.created_at, expiresAt: r.expires_at,
  }));
};

export const createInvite = async (orgId: string, email: string, role: OrgRole, displayName?: string): Promise<void> => {
  const clean = email.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean)) throw new Error('이메일 형식이 올바르지 않습니다');

  // 좌석 하드 리밋(Hard Seat Limit) 검증
  const seatStatus = await checkOrgSeatLimit(orgId);
  if (seatStatus.isLimitReached) {
    throw new Error(`라이선스 좌석 한도 초과: 현재 등록된 상담원 및 초대(${seatStatus.totalOccupied}명)가 보유 좌석(${seatStatus.maxSeats}석)에 도달했습니다. 추가 초대를 위해 라이선스를 증설하세요.`);
  }

  const { error } = await need().from('org_invites').upsert(
    {
      org_id: orgId, email: clean, role, display_name: displayName?.trim() || null,
      accepted_at: null, expires_at: new Date(Date.now() + 14 * 24 * 60 * 60 * 1000).toISOString(),
    },
    { onConflict: 'org_id,email' },
  );
  if (error) fail(error);
};

export const cancelInvite = async (inviteId: string): Promise<void> => {
  const { error } = await need().from('org_invites').delete().eq('id', inviteId);
  if (error) fail(error);
};

/** 리드 여러 건 배정 (userId = null 이면 배정 해제). 바뀐 건수 반환 */
export const assignCases = async (caseIds: string[], userId: string | null): Promise<number> => {
  if (caseIds.length === 0) return 0;
  let total = 0;
  // 한 번에 너무 많이 보내지 않도록 500건씩
  for (let i = 0; i < caseIds.length; i += 500) {
    const { data, error } = await need().rpc('assign_cases', { p_case_ids: caseIds.slice(i, i + 500), p_user_id: userId });
    if (error) fail(error);
    total += Number(data || 0);
  }
  return total;
};

/**
 * 순번 배정: 리드를 고른 상담원들에게 차례대로 나눠준다 (A, B, C, A, B, C …).
 * @returns 상담원별 배정 건수
 */
export const assignRoundRobin = async (caseIds: string[], userIds: string[]): Promise<Record<string, number>> => {
  if (userIds.length === 0) throw new Error('나눠줄 상담원을 한 명 이상 고르세요');
  const buckets: Record<string, string[]> = Object.fromEntries(userIds.map(u => [u, []]));
  caseIds.forEach((id, i) => buckets[userIds[i % userIds.length]].push(id));
  const result: Record<string, number> = {};
  for (const uid of userIds) result[uid] = await assignCases(buckets[uid], uid);
  return result;
};

export interface BulkInviteInput {
  email: string;
  displayName?: string;
  role?: OrgRole;
}

export interface BulkInviteSummary {
  total: number;
  successCount: number;
  failedCount: number;
  errors: { email: string; reason: string }[];
}

/** 10~50명 상담원/관리자 원클릭 대량 초대 */
export const bulkInviteMembers = async (
  orgId: string,
  entries: BulkInviteInput[]
): Promise<BulkInviteSummary> => {
  const expiresAt = new Date(Date.now() + 14 * 24 * 60 * 60 * 1000).toISOString();
  const errors: { email: string; reason: string }[] = [];
  const validRows: any[] = [];
  const seenEmails = new Set<string>();

  for (const item of entries) {
    const clean = item.email.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean)) {
      errors.push({ email: item.email, reason: '유효하지 않은 이메일 형식' });
      continue;
    }
    if (seenEmails.has(clean)) {
      errors.push({ email: clean, reason: '입력 목록 내 중복' });
      continue;
    }
    seenEmails.add(clean);
    validRows.push({
      org_id: orgId,
      email: clean,
      role: item.role || 'agent',
      display_name: item.displayName?.trim() || clean.split('@')[0],
      accepted_at: null,
      expires_at: expiresAt,
    });
  }

  let dbSuccessCount = 0;
  if (validRows.length > 0) {
    // 좌석 하드 리밋 검증
    const seatStatus = await checkOrgSeatLimit(orgId);
    if (seatStatus.isLimitReached) {
      throw new Error(`라이선스 좌석 한도 초과: 현재 등록된 상담원 및 초대(${seatStatus.totalOccupied}명)가 보유 좌석(${seatStatus.maxSeats}석)에 도달했습니다.`);
    }
    if (validRows.length > seatStatus.remainingSeats) {
      throw new Error(`초대 인원(${validRows.length}명)이 잔여 라이선스 좌석(${seatStatus.remainingSeats}석)을 초과합니다. (최대 ${seatStatus.maxSeats}석 중 ${seatStatus.totalOccupied}석 사용 중)`);
    }

    for (let i = 0; i < validRows.length; i += 50) {
      const chunk = validRows.slice(i, i + 50);
      const { error } = await need().from('org_invites').upsert(chunk, { onConflict: 'org_id,email' });
      if (error) {
        chunk.forEach(r => errors.push({ email: r.email, reason: error.message }));
      } else {
        dbSuccessCount += chunk.length;
      }
    }
  }

  return {
    total: entries.length,
    successCount: dbSuccessCount,
    failedCount: errors.length,
    errors,
  };
};
