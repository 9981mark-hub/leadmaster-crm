import React, { useState, useEffect } from 'react';
import { X, Plus, Pencil, Trash2, Check, Users } from 'lucide-react';
import { TeamMember, saveOrgTeams, updateMemberTeam } from '../../services/team';
import { useToast } from '../../contexts/ToastContext';

interface TeamManageModalProps {
  isOpen: boolean;
  onClose: () => void;
  teams: string[];
  members: TeamMember[];
  onUpdated: () => void;
}

export const TeamManageModal: React.FC<TeamManageModalProps> = ({
  isOpen,
  onClose,
  teams,
  members,
  onUpdated,
}) => {
  const { showToast } = useToast();
  const [newTeamName, setNewTeamName] = useState('');
  const [editingTeam, setEditingTeam] = useState<string | null>(null);
  const [editingValue, setEditingValue] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!isOpen) {
      setNewTeamName('');
      setEditingTeam(null);
      setEditingValue('');
    }
  }, [isOpen]);

  if (!isOpen) return null;

  const getMemberCount = (teamName: string) =>
    members.filter(m => (m.teamName || '1팀') === teamName).length;

  const handleAddTeam = async () => {
    const trimmed = newTeamName.trim();
    if (!trimmed) {
      showToast('팀 이름을 입력해 주세요.', 'error');
      return;
    }
    if (trimmed.length > 20) {
      showToast('팀 이름은 20자 이하로 입력해 주세요.', 'error');
      return;
    }
    if (teams.includes(trimmed)) {
      showToast(`'${trimmed}' 팀이 이미 존재합니다.`, 'error');
      return;
    }

    setBusy(true);
    try {
      await saveOrgTeams([...teams, trimmed]);
      setNewTeamName('');
      showToast(`'${trimmed}' 팀이 추가되었습니다.`, 'success');
      onUpdated();
    } catch (err: any) {
      showToast(err?.message || '팀 추가에 실패했습니다.', 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleRenameTeam = async (oldName: string) => {
    const trimmed = editingValue.trim();
    if (!trimmed) {
      showToast('변경할 팀 이름을 입력해 주세요.', 'error');
      return;
    }
    if (trimmed.length > 20) {
      showToast('팀 이름은 20자 이하로 입력해 주세요.', 'error');
      return;
    }
    if (trimmed === oldName) {
      setEditingTeam(null);
      return;
    }
    if (teams.includes(trimmed)) {
      showToast(`'${trimmed}' 팀이 이미 존재합니다.`, 'error');
      return;
    }

    setBusy(true);
    try {
      const nextTeams = teams.map(t => (t === oldName ? trimmed : t));
      await saveOrgTeams(nextTeams);

      const affectedMembers = members.filter(m => (m.teamName || '1팀') === oldName);
      for (const m of affectedMembers) {
        await updateMemberTeam(m.userId, trimmed);
      }

      setEditingTeam(null);
      setEditingValue('');
      showToast(
        affectedMembers.length > 0
          ? `팀명이 '${oldName}' → '${trimmed}'(으)로 변경되었습니다. (소속 멤버 ${affectedMembers.length}명 반영)`
          : `팀명이 '${oldName}' → '${trimmed}'(으)로 변경되었습니다.`,
        'success'
      );
      onUpdated();
    } catch (err: any) {
      showToast(err?.message || '팀명 변경에 실패했습니다.', 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteTeam = async (teamName: string) => {
    if (teams.length <= 1) {
      showToast('최소 1개 이상의 팀은 유지해야 합니다.', 'error');
      return;
    }
    const count = getMemberCount(teamName);
    if (count > 0) {
      showToast(`'${teamName}'에 소속된 멤버 ${count}명이 있습니다. 먼저 다른 팀으로 이동해 주세요.`, 'error');
      return;
    }

    setBusy(true);
    try {
      await saveOrgTeams(teams.filter(t => t !== teamName));
      showToast(`'${teamName}' 팀이 삭제되었습니다.`, 'success');
      onUpdated();
    } catch (err: any) {
      showToast(err?.message || '팀 삭제에 실패했습니다.', 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center p-3 sm:p-4 bg-background/80 backdrop-blur-xs">
      <div className="w-full max-w-md max-h-[90dvh] flex flex-col rounded-2xl bg-card border border-border shadow-2xl overflow-hidden text-card-foreground">
        {/* 헤더 */}
        <div className="px-5 py-4 border-b border-border flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-primary/10 border border-primary/20 text-primary flex items-center justify-center">
              <Users size={16} />
            </div>
            <div>
              <h3 className="text-sm font-bold text-foreground">팀 추가 · 팀명 관리</h3>
              <p className="text-2xs text-muted-foreground">팀을 추가하거나 이름을 바꾸면 소속 멤버에게 즉시 반영됩니다.</p>
            </div>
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
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {/* 새 팀 추가 */}
          <div className="flex gap-2">
            <input
              type="text"
              value={newTeamName}
              onChange={(e) => setNewTeamName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  handleAddTeam();
                }
              }}
              placeholder="새 팀명 입력 (예: 4팀, 인바운드팀)"
              maxLength={20}
              disabled={busy}
              className="flex-1 min-w-0 px-3 py-2 text-xs rounded-lg border border-border bg-muted/40 text-foreground outline-none focus:ring-1 focus:ring-primary"
            />
            <button
              type="button"
              onClick={handleAddTeam}
              disabled={busy || !newTeamName.trim()}
              className="px-3.5 py-2 rounded-lg bg-primary text-primary-foreground text-xs font-bold flex items-center gap-1 hover:bg-primary/90 disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Plus size={14} /> 팀 추가
            </button>
          </div>

          {/* 팀 목록 */}
          <div className="divide-y divide-border rounded-xl border border-border overflow-hidden">
            {teams.map((teamName) => {
              const memberCount = getMemberCount(teamName);
              const isEditing = editingTeam === teamName;

              return (
                <div key={teamName} className="px-3.5 py-2.5 flex items-center justify-between gap-2 bg-card hover:bg-muted/20">
                  {isEditing ? (
                    <div className="flex items-center gap-1.5 flex-1 min-w-0">
                      <input
                        type="text"
                        value={editingValue}
                        onChange={(e) => setEditingValue(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            handleRenameTeam(teamName);
                          } else if (e.key === 'Escape') {
                            setEditingTeam(null);
                          }
                        }}
                        maxLength={20}
                        autoFocus
                        disabled={busy}
                        className="flex-1 min-w-0 px-2.5 py-1 text-xs rounded border border-primary bg-background text-foreground outline-none"
                      />
                      <button
                        type="button"
                        onClick={() => handleRenameTeam(teamName)}
                        disabled={busy}
                        className="p-1.5 rounded-lg bg-primary text-primary-foreground hover:bg-primary/90 cursor-pointer"
                        title="저장"
                      >
                        <Check size={13} />
                      </button>
                      <button
                        type="button"
                        onClick={() => setEditingTeam(null)}
                        disabled={busy}
                        className="p-1.5 rounded-lg border border-border text-muted-foreground hover:text-foreground cursor-pointer"
                        title="취소"
                      >
                        <X size={13} />
                      </button>
                    </div>
                  ) : (
                    <>
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="text-xs font-semibold text-foreground truncate">{teamName}</span>
                        <span className="text-2xs px-1.5 py-0.5 rounded bg-muted text-muted-foreground font-mono whitespace-nowrap">
                          {memberCount}명
                        </span>
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => {
                            setEditingTeam(teamName);
                            setEditingValue(teamName);
                          }}
                          disabled={busy}
                          className="p-1.5 rounded-lg text-muted-foreground hover:text-primary hover:bg-muted transition-colors cursor-pointer"
                          title="팀명 변경"
                        >
                          <Pencil size={13} />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeleteTeam(teamName)}
                          disabled={busy || teams.length <= 1}
                          className="p-1.5 rounded-lg text-muted-foreground hover:text-destructive hover:bg-destructive/10 transition-colors disabled:opacity-30 cursor-pointer"
                          title={memberCount > 0 ? '소속 멤버가 있어 삭제할 수 없습니다' : '팀 삭제'}
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    </>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        {/* 푸터 */}
        <div className="px-5 py-3 border-t border-border bg-muted/20 flex justify-end shrink-0">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-1.5 rounded-lg border border-border bg-card text-xs font-semibold text-foreground hover:bg-muted cursor-pointer"
          >
            닫기
          </button>
        </div>
      </div>
    </div>
  );
};
