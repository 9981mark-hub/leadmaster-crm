/**
 * 내 폰의 유심 목록 (2026-12-12 [KIRO], DB 077)
 * 폰 앱 1.9.3+가 10분마다 보내는 폰 상태 보고에 들어 있는 유심 정보(통신사·이름)를 읽는다.
 * 전화번호는 저장하지 않는다.
 */
import { supabase } from './supabase';

export interface SimCard {
    /** 0 = SIM 1, 1 = SIM 2 */
    slot: number;
    carrier?: string;
    label?: string;
}

export interface MySimInfo {
    sims: SimCard[];
    appVersionCode: number | null;
    updatedAt: string | null;
}

/** 폰 앱이 유심 지정 발신을 지원하는 최소 versionCode (1.9.3) */
export const SIM_SELECT_MIN_VERSION_CODE = 45;

export async function fetchMySimCards(): Promise<MySimInfo | null> {
    if (!supabase) return null;
    try {
        const { data, error } = await supabase.rpc('get_my_sim_cards');
        if (error || !data) return null;
        const sims = Array.isArray((data as any).sims) ? (data as any).sims : [];
        return {
            sims: sims
                .filter((s: any) => s && (s.slot === 0 || s.slot === 1))
                .map((s: any) => ({ slot: s.slot, carrier: s.carrier ? String(s.carrier) : '', label: s.label ? String(s.label) : '' })),
            appVersionCode: typeof (data as any).appVersionCode === 'number' ? (data as any).appVersionCode : null,
            updatedAt: (data as any).updatedAt || null,
        };
    } catch {
        return null;
    }
}

/** "SIM 2 · KT" 처럼 보여 줄 이름 */
export function simLabel(slot: number, info?: MySimInfo | null): string {
    const base = `SIM ${slot + 1}`;
    const s = info?.sims.find(x => x.slot === slot);
    const extra = [s?.carrier, s?.label && s.label !== s?.carrier ? s.label : ''].filter(Boolean).join(' · ');
    return extra ? `${base} · ${extra}` : base;
}
