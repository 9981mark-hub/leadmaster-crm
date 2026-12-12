import { useEffect, useState } from 'react';

/**
 * 폰에서 글자 입력 중인지 (2026-12-12 [KIRO])
 * 입력칸에 커서가 있으면 키보드가 올라와 있으므로, 화면 아래 고정 바(하단 메뉴·행동 바)를 잠시 숨겨
 * 입력칸을 가리지 않게 한다. 안드로이드 WebView는 키보드 높이를 알려 주지 않는 경우가 있어 포커스로 판단한다.
 */
export function useTypingOnPhone(): boolean {
    const [typing, setTyping] = useState(false);
    useEffect(() => {
        if (typeof window === 'undefined' || typeof document === 'undefined' || !window.matchMedia) return;
        const coarse = window.matchMedia('(pointer: coarse)').matches;
        if (!coarse) return;
        const isTextField = (el: Element | null) => {
            if (!el) return false;
            if (el instanceof HTMLTextAreaElement) return true;
            if (el instanceof HTMLInputElement) {
                return !['button', 'checkbox', 'radio', 'range', 'submit', 'reset', 'file', 'color', 'date', 'time', 'datetime-local', 'month', 'week'].includes(el.type);
            }
            return (el as HTMLElement).isContentEditable === true;
        };
        const onIn = (e: FocusEvent) => setTyping(isTextField(e.target as Element));
        const onOut = () => {
            // 다음 입력칸으로 바로 옮겨 가는 경우 깜빡이지 않게 잠깐 기다렸다 확인
            setTimeout(() => setTyping(isTextField(document.activeElement)), 120);
        };
        document.addEventListener('focusin', onIn);
        document.addEventListener('focusout', onOut);
        return () => {
            document.removeEventListener('focusin', onIn);
            document.removeEventListener('focusout', onOut);
        };
    }, []);
    return typing;
}
