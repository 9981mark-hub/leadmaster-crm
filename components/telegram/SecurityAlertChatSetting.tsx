import React, { useEffect, useState } from 'react';
import { ShieldAlert } from 'lucide-react';
import { supabase } from '../../services/supabase';
import { useToast } from '../../contexts/ToastContext';
import { TelegramChatPicker } from '../TelegramChatPicker';

/**
 * 보안 경보(대량 열람 등 이상 접근)를 받을 텔레그램 방 (2026-12-06 [KIRO]).
 * 서버(telegram-deliver admin_security_alert)는 settings `securityAlertChatId`에 지정한 방으로만 보낸다.
 * 지정하지 않으면 경보를 보내지 않는다 (예전엔 가장 최근 방 = 변호사 사무실 방으로 갈 수 있었다).
 */
export default function SecurityAlertChatSetting({ orgId }: { orgId: string }) {
  const { showToast } = useToast();
  const [chatId, setChatId] = useState('');
  const [saved, setSaved] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!supabase || !orgId) return;
    supabase.from('settings').select('value').eq('org_id', orgId).eq('key', 'securityAlertChatId').maybeSingle()
      .then(({ data }) => {
        const v = data?.value;
        const s = typeof v === 'string' || typeof v === 'number' ? String(v) : (v as any)?.chatId ? String((v as any).chatId) : '';
        setChatId(s);
        setSaved(s);
      });
  }, [orgId]);

  const save = async (value: string) => {
    if (!supabase) return;
    const clean = value.trim();
    if (clean && !/^-?\d{5,20}$/.test(clean)) {
      showToast('방 ID 형식이 올바르지 않습니다 (예: -1001234567890)', 'error');
      return;
    }
    setBusy(true);
    try {
      const { error } = clean
        ? await supabase.from('settings').upsert({ org_id: orgId, key: 'securityAlertChatId', value: clean }, { onConflict: 'org_id,key' })
        : await supabase.from('settings').delete().eq('org_id', orgId).eq('key', 'securityAlertChatId');
      if (error) throw error;
      setSaved(clean);
      showToast(clean ? '보안 경보 받을 방을 저장했습니다' : '보안 경보를 끔', 'success');
    } catch (e: any) {
      showToast(`저장 실패: ${e.message}`, 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-2 pt-2 border-t border-border">
      <label className="font-semibold text-foreground flex items-center gap-1.5">
        <ShieldAlert size={14} className="text-amber-500" /> 보안 경보 받을 방 (관리자 전용)
      </label>
      <p className="text-2xs text-muted-foreground leading-relaxed">
        상담원의 대량 열람·대량 내보내기 같은 이상 접근 경보를 이 방으로 보냅니다. <b>대표·관리자만 있는 방</b>을 고르세요.
        변호사 사무실 방은 고르지 마세요 (상담원 이름이 포함됩니다). 비워 두면 경보를 보내지 않습니다.
      </p>
      <TelegramChatPicker value={chatId} onChange={setChatId} />
      <div className="flex items-center gap-2">
        <button onClick={() => save(chatId)} disabled={busy || chatId.trim() === saved}
          className="px-4 py-2 font-semibold text-primary-foreground bg-primary rounded-lg hover:bg-primary/90 disabled:opacity-50 text-xs shadow-2xs cursor-pointer">
          저장
        </button>
        {saved && (
          <button onClick={() => { setChatId(''); save(''); }} disabled={busy}
            className="px-3 py-2 font-semibold text-foreground border border-border rounded-lg hover:bg-muted disabled:opacity-50 text-xs cursor-pointer">
            경보 끄기
          </button>
        )}
        <span className="text-2xs text-muted-foreground">{saved ? `현재: ${saved}` : '현재: 지정 안 됨 (경보 꺼짐)'}</span>
      </div>
    </div>
  );
}
