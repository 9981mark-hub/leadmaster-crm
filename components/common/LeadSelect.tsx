import React, { useState, useRef, useEffect, useMemo, forwardRef } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, Check, Search, X } from 'lucide-react';

export interface LeadSelectOption {
  value: string;
  label: string;
  disabled?: boolean;
  group?: string;
}

export interface LeadSelectProps
  extends Omit<React.SelectHTMLAttributes<HTMLSelectElement>, 'children'> {
  children?: React.ReactNode;
  options?: LeadSelectOption[];
  popupTitle?: string;
  searchable?: boolean;
}

function extractText(node: React.ReactNode): string {
  if (node === null || node === undefined || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(extractText).join('');
  if (React.isValidElement(node)) {
    return extractText((node.props as { children?: React.ReactNode }).children);
  }
  return '';
}

function parseOptionsFromChildren(
  children: React.ReactNode,
  currentGroup?: string
): LeadSelectOption[] {
  const result: LeadSelectOption[] = [];
  React.Children.forEach(children, (child) => {
    if (!child || typeof child === 'boolean') return;
    if (Array.isArray(child)) {
      result.push(...parseOptionsFromChildren(child, currentGroup));
      return;
    }
    if (!React.isValidElement(child)) return;

    const props = child.props as {
      value?: string | number;
      disabled?: boolean;
      label?: string;
      children?: React.ReactNode;
    };

    if (child.type === React.Fragment) {
      result.push(...parseOptionsFromChildren(props.children, currentGroup));
      return;
    }

    if (child.type === 'optgroup') {
      result.push(...parseOptionsFromChildren(props.children, props.label || currentGroup));
      return;
    }

    if (child.type === 'option') {
      const labelText = extractText(props.children).trim();
      const val =
        props.value !== undefined && props.value !== null
          ? String(props.value)
          : labelText;
      result.push({
        value: val,
        label: labelText || val,
        disabled: Boolean(props.disabled),
        group: currentGroup,
      });
    }
  });
  return result;
}

export const LeadSelect = forwardRef<HTMLButtonElement, LeadSelectProps>(
  (
    {
      children,
      options: explicitOptions,
      value,
      defaultValue,
      onChange,
      disabled,
      className = '',
      style,
      name,
      id,
      title,
      popupTitle,
      searchable,
      'aria-label': ariaLabel,
      onClick,
      ..._rest
    },
    ref
  ) => {
    const parsedOptions = useMemo(
      () => explicitOptions ?? parseOptionsFromChildren(children),
      [explicitOptions, children]
    );

    const isControlled = value !== undefined;
    const [internalValue, setInternalValue] = useState<string>(() =>
      defaultValue !== undefined
        ? String(defaultValue)
        : parsedOptions[0]?.value ?? ''
    );
    const currentValue = isControlled ? String(value ?? '') : internalValue;

    const [isOpen, setIsOpen] = useState(false);
    const [searchQuery, setSearchQuery] = useState('');
    const [isMobile, setIsMobile] = useState(false);
    const [popoverPos, setPopoverPos] = useState<{
      top: number;
      left: number;
      width: number;
      maxHeight: number;
    }>({ top: 0, left: 0, width: 200, maxHeight: 280 });

    const triggerRef = useRef<HTMLButtonElement | null>(null);
    const popoverRef = useRef<HTMLDivElement | null>(null);

    const setMergedRef = (el: HTMLButtonElement | null) => {
      triggerRef.current = el;
      if (typeof ref === 'function') ref(el);
      else if (ref) (ref as React.MutableRefObject<HTMLButtonElement | null>).current = el;
    };

    const selectedOption = useMemo(
      () => parsedOptions.find((o) => o.value === currentValue) || parsedOptions[0],
      [parsedOptions, currentValue]
    );

    const showSearch = searchable ?? parsedOptions.length >= 10;

    const filteredOptions = useMemo(() => {
      const q = searchQuery.trim().toLowerCase();
      if (!q) return parsedOptions;
      return parsedOptions.filter(
        (o) =>
          o.label.toLowerCase().includes(q) ||
          (o.group && o.group.toLowerCase().includes(q))
      );
    }, [parsedOptions, searchQuery]);

    const updatePosition = () => {
      const mobile = window.innerWidth < 768;
      setIsMobile(mobile);
      if (mobile || !triggerRef.current) return;

      const rect = triggerRef.current.getBoundingClientRect();
      const spaceBelow = window.innerHeight - rect.bottom - 12;
      const spaceAbove = rect.top - 12;
      const desiredHeight = Math.min(300, Math.max(160, parsedOptions.length * 38 + 16));
      const openUpward = spaceBelow < 180 && spaceAbove > spaceBelow;
      const maxHeight = Math.min(320, openUpward ? spaceAbove : Math.max(180, spaceBelow));
      const width = Math.max(rect.width, 168);
      const left = Math.min(
        Math.max(8, rect.left),
        Math.max(8, window.innerWidth - width - 8)
      );
      const top = openUpward
        ? Math.max(8, rect.top - Math.min(desiredHeight, maxHeight) - 6)
        : rect.bottom + 6;

      setPopoverPos({ top, left, width, maxHeight });
    };

    useEffect(() => {
      if (!isOpen) {
        setSearchQuery('');
        return;
      }
      updatePosition();

      const handleKeyDown = (e: KeyboardEvent) => {
        if (e.key === 'Escape') setIsOpen(false);
      };
      const handleOutsideClick = (e: MouseEvent) => {
        const target = e.target as Node;
        if (
          triggerRef.current?.contains(target) ||
          popoverRef.current?.contains(target)
        ) {
          return;
        }
        setIsOpen(false);
      };
      const handleResizeOrScroll = () => updatePosition();

      window.addEventListener('keydown', handleKeyDown);
      document.addEventListener('mousedown', handleOutsideClick);
      window.addEventListener('resize', handleResizeOrScroll);
      window.addEventListener('scroll', handleResizeOrScroll, true);

      return () => {
        window.removeEventListener('keydown', handleKeyDown);
        document.removeEventListener('mousedown', handleOutsideClick);
        window.removeEventListener('resize', handleResizeOrScroll);
        window.removeEventListener('scroll', handleResizeOrScroll, true);
      };
    }, [isOpen, parsedOptions.length]);

    const handleSelect = (opt: LeadSelectOption) => {
      if (opt.disabled) return;
      if (!isControlled) setInternalValue(opt.value);
      setIsOpen(false);
      if (onChange) {
        const syntheticEvent = {
          target: { value: opt.value, name: name || '', id: id || '' },
          currentTarget: { value: opt.value, name: name || '', id: id || '' },
          preventDefault: () => {},
          stopPropagation: () => {},
        } as unknown as React.ChangeEvent<HTMLSelectElement>;
        onChange(syntheticEvent);
      }
    };

    const resolvedTitle = popupTitle || title || ariaLabel || '항목 선택';

    const renderOptionList = (mobileMode: boolean) => {
      if (filteredOptions.length === 0) {
        return (
          <div className="px-4 py-6 text-center text-xs text-muted-foreground">
            일치하는 항목이 없습니다.
          </div>
        );
      }

      let lastGroup: string | undefined;
      return filteredOptions.map((opt, idx) => {
        const isSelected = opt.value === currentValue;
        const showGroupHeader = opt.group && opt.group !== lastGroup;
        if (opt.group) lastGroup = opt.group;

        return (
          <React.Fragment key={`${opt.value}-${idx}`}>
            {showGroupHeader && (
              <div className="px-3.5 pt-2.5 pb-1 text-[11px] font-bold uppercase tracking-wider text-muted-foreground/80">
                {opt.group}
              </div>
            )}
            <button
              type="button"
              disabled={opt.disabled}
              onClick={() => handleSelect(opt)}
              className={`w-full flex items-center justify-between gap-3 text-left transition-colors ${
                mobileMode ? 'px-4 py-3 text-sm min-h-[44px]' : 'px-3 py-2 text-xs min-h-[34px]'
              } ${
                opt.disabled
                  ? 'opacity-40 cursor-not-allowed text-muted-foreground'
                  : isSelected
                  ? 'bg-primary/10 text-primary font-semibold'
                  : 'text-foreground hover:bg-muted/70 active:bg-muted cursor-pointer'
              }`}
            >
              <span className="truncate leading-snug">{opt.label}</span>
              {isSelected ? (
                <span className="w-5 h-5 rounded-full bg-primary/15 text-primary flex items-center justify-center shrink-0">
                  <Check size={13} strokeWidth={2.5} />
                </span>
              ) : mobileMode ? (
                <span className="w-4 h-4 rounded-full border border-border shrink-0" />
              ) : null}
            </button>
          </React.Fragment>
        );
      });
    };

    return (
      <>
        <button
          ref={setMergedRef}
          type="button"
          id={id}
          name={name}
          title={title}
          aria-label={ariaLabel}
          aria-haspopup="listbox"
          aria-expanded={isOpen}
          disabled={disabled}
          style={style}
          onClick={(e) => {
            if (onClick) {
              (onClick as unknown as React.MouseEventHandler<HTMLButtonElement>)(e);
            }
            if (!disabled) setIsOpen((prev) => !prev);
          }}
          className={`inline-flex items-center justify-between gap-1.5 text-left min-w-0 max-w-full cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${className}`}
        >
          <span className="truncate flex-1 min-w-0">{selectedOption?.label ?? ''}</span>
          <ChevronDown
            size={14}
            className={`shrink-0 opacity-60 transition-transform duration-150 ${
              isOpen ? 'rotate-180' : ''
            }`}
          />
        </button>

        {isOpen &&
          typeof document !== 'undefined' &&
          createPortal(
            isMobile ? (
              <div
                className="fixed inset-0 z-[9999] bg-background/75 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4 animate-in fade-in duration-150"
                onClick={() => setIsOpen(false)}
              >
                <div
                  ref={popoverRef}
                  role="listbox"
                  className="w-full max-w-md bg-card border border-border rounded-t-2xl sm:rounded-2xl shadow-2xl overflow-hidden flex flex-col max-h-[75vh] text-foreground"
                  onClick={(e) => e.stopPropagation()}
                >
                  {/* 헤더 */}
                  <div className="flex items-center justify-between px-4 py-3.5 border-b border-border bg-muted/20 shrink-0">
                    <span className="text-sm font-bold text-foreground truncate">
                      {resolvedTitle}
                    </span>
                    <button
                      type="button"
                      onClick={() => setIsOpen(false)}
                      className="p-1.5 rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
                    >
                      <X size={18} />
                    </button>
                  </div>

                  {/* 검색창 (옵션 10개 이상) */}
                  {showSearch && (
                    <div className="p-3 border-b border-border bg-card shrink-0">
                      <div className="relative">
                        <Search
                          size={14}
                          className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground"
                        />
                        <input
                          type="text"
                          value={searchQuery}
                          onChange={(e) => setSearchQuery(e.target.value)}
                          placeholder="항목 검색..."
                          className="w-full pl-8 pr-3 py-2 text-xs rounded-xl bg-muted/40 border border-border text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-primary/40"
                        />
                      </div>
                    </div>
                  )}

                  {/* 옵션 목록 */}
                  <div className="overflow-y-auto divide-y divide-border/40 pb-safe">
                    {renderOptionList(true)}
                  </div>
                </div>
              </div>
            ) : (
              <div
                ref={popoverRef}
                role="listbox"
                style={{
                  position: 'fixed',
                  top: popoverPos.top,
                  left: popoverPos.left,
                  width: popoverPos.width,
                  maxHeight: popoverPos.maxHeight,
                }}
                className="z-[9999] bg-card border border-border rounded-xl shadow-2xl overflow-hidden flex flex-col text-foreground animate-in fade-in duration-100"
              >
                {showSearch && (
                  <div className="p-2 border-b border-border shrink-0">
                    <div className="relative">
                      <Search
                        size={13}
                        className="absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground"
                      />
                      <input
                        type="text"
                        autoFocus
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                        placeholder="검색..."
                        className="w-full pl-7 pr-2.5 py-1.5 text-xs rounded-lg bg-muted/40 border border-border text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-primary/40"
                      />
                    </div>
                  </div>
                )}
                <div className="overflow-y-auto py-1">{renderOptionList(false)}</div>
              </div>
            ),
            document.body
          )}
      </>
    );
  }
);

LeadSelect.displayName = 'LeadSelect';

export default LeadSelect;
