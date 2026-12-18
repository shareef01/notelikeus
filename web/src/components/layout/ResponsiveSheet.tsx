import { useEffect, useReducer, type ReactNode } from 'react';
import { useBodyScrollLock } from '@/hooks/useBodyScrollLock';
import { useFocusTrap } from '@/hooks/useFocusTrap';
import { useIsTabletUp } from '@/hooks/useMediaQuery';

interface ResponsiveSheetProps {
  open: boolean;
  onClose: () => void;
  ariaLabel: string;
  children: ReactNode;
  maxWidthClass?: string;
  maxHeightClass?: string;
  /** Extra classes for the panel, e.g. scroll padding that clears a sticky header. */
  panelClassName?: string;
  /** When false, Escape is not handled by this sheet (e.g. nested confirm dialog). */
  closeOnEscape?: boolean;
  /**
   * The control that opened it. From tablet width up the sheet then drops down from it as a menu,
   * over a clear backdrop, instead of a centred modal behind a full-page blur.
   */
  anchor?: HTMLElement | null;
}

/** Bottom sheet on mobile; centered modal on tablet and desktop, or a menu under `anchor`. */
export function ResponsiveSheet({
  open,
  onClose,
  ariaLabel,
  children,
  maxWidthClass = 'md:max-w-lg',
  maxHeightClass = 'max-h-[92vh] md:max-h-[85vh]',
  panelClassName = '',
  closeOnEscape = true,
  anchor = null,
}: ResponsiveSheetProps) {
  const panelRef = useFocusTrap<HTMLDivElement>(open, onClose, { closeOnEscape });
  useBodyScrollLock(open);
  const isTabletUp = useIsTabletUp();
  // The lock above hides the page's scrollbar after the first render, which moves a right-aligned
  // (RTL) button sideways: measure the anchor again once it has.
  const [, remeasure] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    if (open && anchor) remeasure();
  }, [open, anchor]);

  if (!open) return null;

  if (anchor && isTabletUp) {
    // The page cannot scroll while this is open, so the button stays where it was measured.
    const box = anchor.getBoundingClientRect();
    const rtl = getComputedStyle(anchor).direction === 'rtl';
    const top = box.bottom + 8;
    return (
      <>
        <div className="fixed inset-0 z-50" onClick={onClose} aria-hidden />
        <div
          ref={panelRef}
          className="fixed z-50 w-[min(24rem,calc(100vw-1rem))] overflow-y-auto rounded-note border border-brand-outline/35 bg-true-surface py-2 dark:border-brand-outline/60 dark:bg-true-surface-variant shadow-elevated animate-in fade-in zoom-in-95 duration-150"
          style={{
            top,
            maxHeight: `calc(100dvh - ${top + 16}px)`,
            ...(rtl ? { right: Math.max(8, window.innerWidth - box.right) } : { left: Math.max(8, box.left) }),
          }}
          role="dialog"
          aria-modal="true"
          aria-label={ariaLabel}
        >
          {children}
        </div>
      </>
    );
  }

  return (
    <>
      <div
        className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm animate-in fade-in duration-200"
        onClick={onClose}
        aria-hidden
      />
      <div
        ref={panelRef}
        className={`fixed inset-x-0 bottom-0 z-50 w-full overflow-y-auto rounded-t-[20px] bg-true-surface pb-safe-action shadow-2xl animate-in slide-in-from-bottom-6 duration-200 md:slide-in-from-bottom-0 md:zoom-in-95 md:inset-x-auto md:bottom-auto md:left-1/2 md:top-1/2 md:-translate-x-1/2 md:-translate-y-1/2 md:rounded-note ${maxWidthClass} ${maxHeightClass} ${panelClassName}`}
        role="dialog"
        aria-modal="true"
        aria-label={ariaLabel}
      >
        <div className="mx-auto my-3 h-1.5 w-10 rounded-full bg-brand-outline md:hidden" />
        {children}
      </div>
    </>
  );
}
