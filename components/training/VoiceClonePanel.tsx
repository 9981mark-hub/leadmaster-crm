/**
 * 복제 목소리 관리 (운영자 전용) — 2026-12-12 [KIRO]
 * 동의받은 사람의 10~20초 녹음으로 Qwen 실시간 모델용 목소리를 만든다.
 * 녹음 파일은 서버에 저장하지 않는다 (업체에 보내 목소리만 만들고 끝).
 */
import React, { useState } from 'react';
import { X, Trash2, Upload, Play, Square } from 'lucide-react';
import { ClonedVoice, createClonedVoice, deleteClonedVoice } from '../../services/qwenRealtime';

interface Props { voices: ClonedVoice[]; onChanged: () => void; onClose: () => void }

const BANDS = ['20', '30', '40', '50', '60', '70'];

export const VoiceClonePanel: React.FC<Props> = ({ voices, onChanged, onClose }) => {
  const [file, setFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState('');
  const [playing, setPlaying] = useState<HTMLAudioElement | null>(null);
  const [label, setLabel] = useState('');
  const [gender, setGender] = useState<'male' | 'female'>('male');
  const [ageBand, setAgeBand] = useState('60');
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');

  const onFile = (f: File | null) => {
    setErr(''); setMsg('');
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    setFile(f);
    setPreviewUrl(f ? URL.createObjectURL(f) : '');
    if (f) {
      const a = new Audio(URL.createObjectURL(f));
      a.onloadedmetadata = () => {
        const d = a.duration;
        if (Number.isFinite(d) && (d < 8 || d > 60)) setErr(`녹음 길이가 ${Math.round(d)}초입니다. 10~20초를 권장합니다 (최대 60초).`);
        URL.revokeObjectURL(a.src);
      };
    }
  };

  const togglePlay = () => {
    if (playing) { playing.pause(); setPlaying(null); return; }
    if (!previewUrl) return;
    const a = new Audio(previewUrl);
    a.onended = () => setPlaying(null);
    void a.play();
    setPlaying(a);
  };

  const submit = async () => {
    if (!file) return setErr('녹음 파일을 골라 주세요');
    if (!label.trim()) return setErr('이름표를 적어 주세요 (예: 60대 남성 A, 경상도 억양)');
    if (!consent) return setErr('목소리 주인의 서면 동의를 받았는지 확인해 주세요');
    setBusy(true); setErr(''); setMsg('');
    try {
      const v = await createClonedVoice({ file, label: label.trim(), gender, ageBand, consent });
      setMsg(`"${v.label}" 목소리를 만들었습니다. ${ageBand}대 ${gender === 'female' ? '여성' : '남성'} 고객에게 자동으로 쓰입니다.`);
      setFile(null); setPreviewUrl(''); setLabel(''); setConsent(false);
      onChanged();
    } catch (e: any) {
      setErr(String(e?.message || e));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (v: ClonedVoice) => {
    if (!window.confirm(`"${v.label}" 목소리를 지울까요?`)) return;
    try { await deleteClonedVoice(v.voice); onChanged(); } catch (e: any) { setErr(String(e?.message || e)); }
  };

  const sel = 'w-full mt-1 px-2.5 py-2 rounded-lg bg-background border border-border text-sm text-foreground';
  const counts = BANDS.map((b) => ({
    b, m: voices.filter((v) => v.ageBand === b && v.gender === 'male').length, f: voices.filter((v) => v.ageBand === b && v.gender === 'female').length,
  }));

  return (
    <div className="fixed inset-0 z-[95] bg-black/60 flex items-center justify-center p-3" role="dialog" aria-modal="true">
      <div className="w-full max-w-2xl max-h-[92vh] overflow-y-auto bg-card border border-border rounded-2xl shadow-xl">
        <div className="sticky top-0 flex items-center justify-between px-4 py-3 border-b border-border bg-card">
          <div className="text-sm font-bold text-foreground">🎙 복제 목소리 관리</div>
          <button type="button" onClick={onClose} className="p-2 rounded-lg hover:bg-muted text-muted-foreground" aria-label="닫기"><X className="w-5 h-5" /></button>
        </div>
        <div className="p-4 space-y-4">
          <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/30 text-[11px] text-amber-800 dark:text-amber-200 leading-relaxed">
            <b>꼭 지켜 주세요</b><br />
            · 목소리 주인에게 <b>모의콜 연습용 AI 목소리로 복제·사용</b>한다는 서면 동의를 받은 녹음만 올립니다.<br />
            · 실제 고객 통화 녹음은 올리지 않습니다 (개인정보).<br />
            · 녹음: 조용한 작은 방, 폰을 입에서 10cm, <b>10~20초</b>, 혼자 말하기, 배경음악·잡음 없이. MP3·WAV·M4A, 8MB 이하.<br />
            · 녹음 파일은 서버에 저장하지 않고 Alibaba Cloud(싱가포르)에 보내 목소리만 만듭니다.
          </div>

          <div className="grid sm:grid-cols-2 gap-3">
            <label className="block text-xs font-semibold text-foreground sm:col-span-2">녹음 파일
              <input type="file" accept="audio/mpeg,audio/mp3,audio/wav,audio/x-wav,audio/mp4,audio/x-m4a,.m4a,.mp3,.wav" className={sel} onChange={(e) => onFile(e.target.files?.[0] || null)} />
            </label>
            {previewUrl && (
              <button type="button" onClick={togglePlay} className="sm:col-span-2 flex items-center justify-center gap-1.5 py-2 rounded-lg border border-border text-xs">
                {playing ? <><Square className="w-3.5 h-3.5" /> 멈춤</> : <><Play className="w-3.5 h-3.5" /> 올리기 전에 들어 보기</>}
              </button>
            )}
            <label className="block text-xs font-semibold text-foreground sm:col-span-2">이름표 (화면 표시용, 실명 말고)
              <input className={sel} value={label} maxLength={30} placeholder="예: 60대 남성 A · 투박한 말투" onChange={(e) => setLabel(e.target.value)} />
            </label>
            <label className="block text-xs font-semibold text-foreground">성별
              <select className={sel} value={gender} onChange={(e) => setGender(e.target.value as 'male' | 'female')}>
                <option value="male">남성</option><option value="female">여성</option>
              </select>
            </label>
            <label className="block text-xs font-semibold text-foreground">나이대
              <select className={sel} value={ageBand} onChange={(e) => setAgeBand(e.target.value)}>
                {BANDS.map((b) => <option key={b} value={b}>{b}대</option>)}
              </select>
            </label>
            <label className="sm:col-span-2 flex items-start gap-2 text-xs text-foreground">
              <input type="checkbox" className="mt-0.5" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
              목소리 주인에게 모의콜 연습용 AI 목소리 복제·사용에 대한 서면 동의를 받았습니다.
            </label>
          </div>
          <button type="button" disabled={busy} onClick={submit} className="w-full flex items-center justify-center gap-2 py-2.5 rounded-xl bg-primary text-primary-foreground font-bold text-sm disabled:opacity-60">
            <Upload className="w-4 h-4" /> {busy ? '만드는 중… (최대 1분)' : '목소리 만들기'}
          </button>
          {msg && <div className="p-2.5 rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-xs text-emerald-700 dark:text-emerald-300">{msg}</div>}
          {err && <div className="p-2.5 rounded-lg bg-rose-500/10 border border-rose-500/30 text-xs text-rose-600 dark:text-rose-400 break-words">{err}</div>}

          <div>
            <div className="text-xs font-bold text-foreground mb-1.5">나이대별 등록 현황 (남/여)</div>
            <div className="grid grid-cols-6 gap-1 text-center text-[11px]">
              {counts.map((c) => (
                <div key={c.b} className={`p-1.5 rounded-lg border ${c.m + c.f === 0 ? 'border-rose-500/30 bg-rose-500/5' : 'border-border bg-background'}`}>
                  <div className="font-semibold text-foreground">{c.b}대</div>
                  <div className="text-muted-foreground">{c.m} / {c.f}</div>
                </div>
              ))}
            </div>
            <p className="mt-1 text-[10px] text-muted-foreground">없는 나이대는 ±10살 목소리 → 그래도 없으면 Qwen 기본 목소리(젊은 톤 위주)를 씁니다.</p>
          </div>

          <div className="space-y-1.5">
            <div className="text-xs font-bold text-foreground">등록된 목소리 {voices.length}개</div>
            {voices.length === 0 && <div className="text-xs text-muted-foreground">아직 없습니다.</div>}
            {voices.map((v) => (
              <div key={v.voice} className="flex items-center justify-between gap-2 p-2 rounded-lg border border-border bg-background">
                <div className="min-w-0 text-xs">
                  <div className="font-semibold text-foreground truncate">{v.label}</div>
                  <div className="text-muted-foreground">{v.ageBand}대 {v.gender === 'female' ? '여성' : '남성'} · {new Date(v.createdAt).toLocaleDateString()} · {v.createdBy}</div>
                </div>
                <button type="button" onClick={() => remove(v)} className="p-1.5 rounded-lg hover:bg-rose-500/10 text-rose-500" aria-label="지우기"><Trash2 className="w-4 h-4" /></button>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
};

export default VoiceClonePanel;
