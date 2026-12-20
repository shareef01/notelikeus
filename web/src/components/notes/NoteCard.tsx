import { sortChecklistItems } from '@/types/checklist';
import {
  ArchiveIcon,
  CheckCircleIcon,
  CheckCircleOutlineIcon,
  DragHandleIcon,
  ImageIcon,
  MoveDownIcon,
  MoveUpIcon,
  NotesIcon,
  NotificationIcon,
  PinIcon,
  PinOffIcon,
  TrashIcon,
} from '@/components/icons/Icons';
import { CHROME_FOCUS } from '@/lib/ui/focusStyles';
import { useLongPress } from '@/hooks/useLongPress';
import { formatListTimestamp } from '@/lib/text/dateTime';
import { highlightSearchText } from '@/lib/text/highlightSearch';
import { stripMarkdownForPreview } from '@/lib/text/markdown';
import { collapsePreviewBlankLines } from '@/lib/notes/cardPreview';
import { isConflictedCopyTitle } from '@/lib/notes/conflictResolution';
import { useUiStore } from '@/store/uiStore';
import type { Note } from '@/types/note';
import { noteSurfaceStyle } from '@/theme/contrast';
import { useNotePaletteDark } from '@/theme/useNotePaletteDark';
import { useEffect, useId, useRef, memo, type KeyboardEventHandler, type PointerEventHandler, type ReactNode } from 'react';
import { NoteCardThumbnail } from '@/components/notes/NoteCardThumbnail';

export interface NoteReorderHandleProps {
  onPointerDown: PointerEventHandler<HTMLButtonElement>;
  /** Arrow Up / Down move the note one place: the handle's route for keyboard users. */
  onKeyDown: KeyboardEventHandler<HTMLButtonElement>;
}

export type NoteCardDensity = 'list' | 'grid' | 'dense';

/**
 * Label chips use the metadata size (12 px; 11 in compact) and the label as the user typed it.
 * They were 9–10 px uppercase, which made similar custom names hard to tell apart.
 */
const LABEL_CHIP_TEXT: Record<NoteCardDensity, string> = {
  list: 'px-2 py-0.5 text-[12px]',
  grid: 'px-2.5 py-0.5 text-[12px]',
  dense: 'px-2 py-px text-[11px]',
};

export interface NoteCardProps {
  note: Note;
  onClick: () => void;
  /** @deprecated use density */
  compact?: boolean;
  density?: NoteCardDensity;
  onLabelClick?: (labelName: string) => void;
  searchQuery?: string;
  isSelected?: boolean;
  onLongPress?: () => void;
  onToggleSelect?: () => void;
  onPinToggle?: () => void;
  onArchive?: () => void;
  onRestore?: () => void;
  onTrash?: () => void;
  isPermanentDelete?: boolean;
  showReorderHandle?: boolean;
  reorderHandleProps?: NoteReorderHandleProps;
  /** Manual order only: one step up or down (native `cd_move_up` / `cd_move_down`). */
  onMoveUp?: () => void;
  onMoveDown?: () => void;
}

function NoteCardImpl({
  note,
  onClick,
  compact = false,
  density: densityProp,
  onLabelClick,
  searchQuery = '',
  isSelected = false,
  onLongPress,
  onToggleSelect,
  onPinToggle,
  onArchive,
  onRestore,
  onTrash,
  isPermanentDelete = false,
  showReorderHandle = false,
  reorderHandleProps,
  onMoveUp,
  onMoveDown,
}: NoteCardProps) {
  const density: NoteCardDensity = densityProp ?? (compact ? 'grid' : 'list');
  const isList = density === 'list';
  const isDense = density === 'dense';
  const isDarkPalette = useNotePaletteDark();

  const surface = noteSurfaceStyle(note.color, { isDarkPalette });
  const contentColor = note.color === 0 ? 'rgb(var(--primary-rgb))' : surface.color;
  // The chip is tinted with the card's text colour, as on Compose (NoteEmphasis.Decorative). It
  // used white at 12 % on default cards and the note's own colour on coloured ones, both
  // invisible on the card they sat on, so a chip read as stray indented text.
  const labelChipStyle = {
    backgroundColor: `color-mix(in srgb, ${contentColor} 14%, transparent)`,
    color: contentColor,
  };
  // Blank lines count toward a card's line clamp and could leave the truncation ellipsis alone on
  // an empty line (D-08). Collapsing them shapes the preview only; the stored note keeps its text.
  const previewBody = collapsePreviewBlankLines(stripMarkdownForPreview(note.content));
  // A note holding only blank lines has nothing to preview: don't reserve an empty preview row.
  const showBody = previewBody.length > 0;
  // D15: don't render "Untitled" in the card — an empty-title note leads with
  const title = note.title;
  const firstBodyLine = previewBody.split('\n')[0]?.trim() ?? '';
  const highlight = (text: string) => highlightSearchText(text, searchQuery);
  const hasReminder = Boolean(note.reminderTimestamp);
  const attachments = note.attachments ?? [];
  const showAttachments = attachments.length > 0;
  // The first picture stands for the note on its card; the status cluster still carries the count.
  const thumbnailAttachment = attachments.find(
    (attachment) => !attachment.mimeType || attachment.mimeType.startsWith('image/'),
  );
  // Grid and compact cards without a title put the preview in the title's place.
  const bodyLeads = !isList && !title && showBody;
  const bodyPreviewClass = isDense
    ? 'line-clamp-4 text-sm leading-relaxed'
    : 'line-clamp-7 text-note-body leading-relaxed';
  const showStatusCluster = !isSelected && (note.isPinned || hasReminder || showAttachments);
  const checklist = note.checklist ?? [];
  const labels = note.labels ?? [];
  const checkedCount = checklist.filter((item) => item.isChecked).length;
  const showChecklist = checklist.length > 0;
  // A note re-homed by sync conflict resolution. Marked on the card so the duplicate explains
  // itself; the title suffix is what every client writes, so the marker works cross-platform.
  const isConflictedCopy = isConflictedCopyTitle(note.title);
  const showLabels = labels.length > 0 || isConflictedCopy;
  const labelLimit = isDense ? 1 : isList ? 3 : 2;
  const hiddenLabels = labels.slice(labelLimit).map((label) => label.name);
  const timeLabel = formatListTimestamp(note.timestamp);

  // Reserve the selection circle's space on every pointer type, including hover,
  // without shifting the title when the circle appears. Images and reorder handles clear it already.
  const needsSelectionSpace = onToggleSelect && !showReorderHandle && !thumbnailAttachment;
  const clearsSelectionCircle = needsSelectionSpace && !isList ? 'pr-8' : '';

  // Names the card's selection checkbox after the note it belongs to: a screen reader hears which
  // note a checkbox selects, and a test can address it by name instead of by DOM position.
  // Untitled notes keep the generic label — there is no title line to point at (D15).
  const titleId = useId();

  const { longPressProps, shouldSuppressClick } = useLongPress({
    onLongPress: () => onLongPress?.(),
  });

  // A Move button leaves the toolbar when its move stops being possible (the card reached the first
  // or last place of its section). Pressed from the keyboard, that would drop focus to the page, so
  // hand it to the opposite move, which now exists, or to the card itself.
  const toolbarRef = useRef<HTMLDivElement>(null);
  const pendingMoveFocus = useRef<{ kind: 'up' | 'down'; until: number } | null>(null);
  const cancelPendingMove = useRef<(() => void) | null>(null);
  const rememberMove = (kind: 'up' | 'down') => {
    cancelPendingMove.current?.();
    const abort = new AbortController();
    const cancel = () => {
      pendingMoveFocus.current = null;
      abort.abort();
    };
    cancelPendingMove.current = cancel;
    pendingMoveFocus.current = { kind, until: performance.now() + 1500 };
    // The handoff belongs to this press only. Anything the person does next (a pointer press, focus
    // going elsewhere, any key but the Enter/Space that repeats this one) cancels it, so a card pushed
    // to the end by some other move never takes focus the person parked on purpose.
    window.setTimeout(() => {
      if (abort.signal.aborted) return;
      const options = { capture: true, signal: abort.signal };
      document.addEventListener('pointerdown', cancel, options);
      document.addEventListener('focusin', cancel, options);
      document.addEventListener('keydown', (event) => event.key !== 'Enter' && event.key !== ' ' && cancel(), options);
      window.setTimeout(cancel, 1500);
    }, 0);
  };
  useEffect(() => () => cancelPendingMove.current?.(), []);
  useEffect(() => {
    const pending = pendingMoveFocus.current;
    if (!pending) return;
    if (performance.now() > pending.until) {
      pendingMoveFocus.current = null;
      return;
    }
    if (pending.kind === 'up' ? onMoveUp : onMoveDown) return;
    cancelPendingMove.current?.();
    const active = document.activeElement;
    if (active && active !== document.body) return;
    const toolbar = toolbarRef.current;
    const opposite = toolbar?.querySelector<HTMLElement>(
      pending.kind === 'up' ? 'button[aria-label="Move down"]' : 'button[aria-label="Move up"]',
    );
    (opposite ?? toolbar?.parentElement?.querySelector<HTMLElement>('[data-note-open]'))?.focus();
  });

  const handleClick = (e: React.MouseEvent) => {
    if (shouldSuppressClick()) return;
    if (e.shiftKey && onToggleSelect) {
      onToggleSelect();
      return;
    }
    onClick();
  };

  const statusParts = [
    isConflictedCopy ? 'Kept from a sync conflict' : null,
    note.isPinned ? 'Pinned' : null,
    hasReminder ? 'Reminder set' : null,
    showAttachments ? 'Has image' : null,
    isSelected ? 'Selected' : null,
  ].filter(Boolean);

  const statusIcons = (size: number): ReactNode => {
    if (!showStatusCluster) return null;
    return (
      <div className="flex shrink-0 items-center gap-1.5 opacity-60" aria-hidden>
        {note.isPinned ? <PinIcon size={size} /> : null}
        {hasReminder ? <NotificationIcon size={size} /> : null}
        {showAttachments ? (
          <span
            className="flex items-center gap-0.5"
            title={`${attachments.length} attachment${attachments.length > 1 ? 's' : ''}`}
          >
            <ImageIcon size={size} />
            {attachments.length > 1 ? (
              <span className="text-[12px] font-semibold tabular-nums">{attachments.length}</span>
            ) : null}
          </span>
        ) : null}
      </div>
    );
  };

  const labelChips = showLabels ? (
    <div className={`flex flex-wrap gap-1 ${isList ? 'mt-1.5' : 'mt-1.5'}`}>
      {isConflictedCopy ? (
        <button
          type="button"
          onClick={(event) => {
            event.stopPropagation();
            useUiStore.getState().openConflictReview(note.id);
          }}
          className={`pointer-events-auto inline-flex min-h-[24px] items-center rounded-full border border-amber-500/50 bg-amber-500/15 font-semibold tracking-wide hover:bg-amber-500/25 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-primary ${
            isDense ? 'px-2 py-px text-[11px]' : 'px-2 py-0.5 text-[12px]'
          }`}
          title="Another device changed this note at the same time. Compare the two versions."
          aria-label="Conflict copy: compare with the current note"
        >
          Conflict copy
        </button>
      ) : null}
      {labels.slice(0, labelLimit).map((label) =>
        onLabelClick ? (
          <button
            key={label.id}
            type="button"
            onClick={(event) => {
              event.stopPropagation();
              onLabelClick(label.name);
            }}
            className={`inline-flex min-h-[24px] max-w-[12rem] items-center rounded-full font-medium hover:opacity-80 pointer-events-auto focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-primary ${LABEL_CHIP_TEXT[density]}`}
            style={labelChipStyle}
            title={label.name}
          >
            <span className="truncate">{label.name}</span>
          </button>
        ) : (
          <span
            key={label.id}
            className={`inline-flex min-h-[20px] max-w-[12rem] items-center rounded-full font-medium ${LABEL_CHIP_TEXT[density]}`}
            style={labelChipStyle}
            title={label.name}
          >
            <span className="truncate">{label.name}</span>
          </span>
        ),
      )}
      {hiddenLabels.length > 0 ? (
        // Names the labels it stands for, so "+2" is not a dead end for a screen reader or a hover.
        // A generic span cannot carry an aria-label, so the spoken form is its own hidden text.
        <span
          className="self-center text-[12px] font-medium opacity-80"
          title={hiddenLabels.join(', ')}
        >
          <span aria-hidden>+{hiddenLabels.length}</span>
          <span className="sr-only">
            {`${hiddenLabels.length} more label${hiddenLabels.length > 1 ? 's' : ''}: ${hiddenLabels.join(', ')}`}
          </span>
        </span>
      ) : null}
    </div>
  ) : null;

  const openLabel = [title || firstBodyLine || 'Untitled', ...statusParts].join(', ');

  return (
    <article
      data-note-id={note.id}
      // Board cards fill their grid row, so a row matches its tallest card while a row of
      // one-liners stays short. A fixed minimum height turned every one-line note into a 160px box.
      className={`group relative flex w-full overflow-hidden rounded-note text-start transition-all duration-150 hover:shadow-card-hover ${
        isList
          ? 'h-auto flex-row items-stretch gap-0'
          : isDense
            ? 'h-full flex-col p-4'
            : 'h-full flex-col p-5'
      } ${showReorderHandle ? (isList ? 'pl-9' : 'pl-11') : ''} ${
        isSelected
          ? 'ring-2 ring-brand-primary ring-offset-2 ring-offset-true-surface'
          : note.color === 0
            ? 'border border-brand-outline hover:border-brand-muted/45'
            : ''
      } ${
        // On dark themes an uncoloured card shared the page's surface colour, so only a faint
        // hairline (about 1.08:1) marked its edge. It sits one step up, as Compose lifts cards off
        // its background; pure black keeps black cards and leans on the stronger outline instead.
        note.color === 0 ? 'bg-true-surface dark:bg-true-surface-variant [.amoled_&]:bg-true-surface' : ''
      }`}
      style={note.color === 0 ? { color: surface.color } : surface}
    >
      {/* Stretch control — keeps nested buttons valid (no role=button wrapping buttons). */}
      <button
        type="button"
        className="absolute inset-0 z-0 cursor-pointer rounded-note focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-primary"
        data-note-open={note.id}
        onClick={handleClick}
        aria-pressed={isSelected || undefined}
        aria-label={openLabel}
        {...(onLongPress ? longPressProps : {})}
      />

      {/* Selection checkbox button (UX-B) */}
      {onToggleSelect ? (
        <button
          type="button"
          role="checkbox"
          aria-checked={isSelected}
          // "Select Groceries", not just "Groceries": borrowing the title gave the checkbox the
          // same name as the card's own open button. aria-checked carries the state.
          aria-label={title ? `Select ${title}` : isSelected ? 'Deselect note' : 'Select note'}
          onClick={(event) => {
            event.stopPropagation();
            onToggleSelect();
          }}
          className={`absolute ${isList ? 'left-2.5' : 'right-2.5'} top-2.5 z-10 flex size-6 items-center justify-center rounded-full pointer-events-auto transition-all ${CHROME_FOCUS} ${
            isSelected
              ? 'bg-brand-primary text-true-surface opacity-100 shadow-sm'
              : // pointer-coarse: a touch device has no hover. Showing the circle on every card all
                // the time was clutter for a mode most visits never enter; long press starts
                // selecting, as on Android, and from then on (data-selecting on the grid) every
                // card shows its circle so the rest can be added with a tap. Until then the hidden
                // circle lets taps through to the card, or a tap near the corner started selecting.
                'pointer-coarse:pointer-events-none pointer-coarse:in-data-selecting:pointer-events-auto pointer-coarse:in-data-selecting:opacity-100 opacity-0 group-hover:opacity-100 focus:opacity-100 group-has-[:focus-visible]:opacity-100 bg-true-surface/85 text-brand-muted hover:text-brand-primary hover:bg-true-surface shadow-sm border border-brand-outline/40'
          }`}
        >
          {isSelected ? (
            <span className="text-[12px] font-bold">✓</span>
          ) : (
            <span className="size-2 rounded-full border border-current opacity-60" />
          )}
        </button>
      ) : null}

      {showReorderHandle && reorderHandleProps ? (
        <button
          type="button"
          aria-label="Reorder note"
          aria-description="Drag, or press the up and down arrow keys, to move this note"
          title="Drag or use the arrow keys to reorder"
          className={`absolute left-0 top-1/2 z-10 flex -translate-y-1/2 cursor-grab touch-none items-center justify-center text-brand-muted/40 pointer-events-auto active:cursor-grabbing focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-primary ${
            isList ? 'size-8' : 'size-10'
          }`}
          {...reorderHandleProps}
        >
          <DragHandleIcon size={isList ? 16 : 18} />
        </button>
      ) : null}

      <div className={`relative z-[1] flex min-h-0 min-w-0 flex-1 pointer-events-none ${
        isList ? 'flex-row items-stretch' : 'flex-col'
      }`}>
      {isList ? (
        <div className="flex min-w-0 flex-1 items-start gap-3 px-3.5 py-3.5 sm:gap-4 sm:px-4 sm:py-4">
          {thumbnailAttachment ? (
            <NoteCardThumbnail key={thumbnailAttachment.id} noteId={note.id} attachment={thumbnailAttachment} layout="square" />
          ) : null}
          <div className={`min-w-0 flex-1 ${needsSelectionSpace ? 'pl-6' : ''}`}>
            {title ? (
              <h2 id={titleId} dir="auto" className={`line-clamp-2 break-words text-note-title tracking-[-0.02em] sm:line-clamp-2 ${clearsSelectionCircle}`}>
                {highlight(title)}
              </h2>
            ) : null}
            {showBody ? (
              <p className={`bidi-plain whitespace-pre-line break-words text-note-body opacity-80 sm:line-clamp-3 ${title ? 'mt-2 line-clamp-2 sm:mt-2.5' : `line-clamp-3 font-semibold ${clearsSelectionCircle}`}`}>
                {highlight(previewBody)}
              </p>
            ) : null}
            {showChecklist ? (
              <p className="mt-1.5 text-[12px] font-medium tabular-nums opacity-80">
                {checkedCount}/{note.checklist.length} checked
              </p>
            ) : null}
            {labelChips}
          </div>

          <div className="flex shrink-0 flex-col items-end gap-1.5 pt-0.5">
            {statusIcons(16)}
            <time
              dateTime={new Date(note.timestamp).toISOString()}
              className="text-[12px] font-medium tabular-nums opacity-80"
            >
              {timeLabel}
            </time>
          </div>
        </div>
      ) : (
        <>
          {thumbnailAttachment ? (
            <NoteCardThumbnail
              key={thumbnailAttachment.id}
              noteId={note.id}
              attachment={thumbnailAttachment}
              layout="banner"
              bleedClassName={isDense ? '-mx-4 -mt-4 mb-2.5' : '-mx-5 -mt-5 mb-3'}
            />
          ) : null}
          <div className="flex items-start gap-2">
            {title ? (
              <h2
                id={titleId}
                dir="auto"
                className={`min-w-0 flex-1 break-words font-semibold tracking-[-0.02em] ${clearsSelectionCircle} ${
                  isDense
                    ? 'line-clamp-3 text-base leading-snug'
                    : 'line-clamp-3 text-note-title'
                }`}
              >
                {highlight(title)}
              </h2>
            ) : bodyLeads ? (
              // Untitled notes lead with their text, without an empty title row.
              <p className={`bidi-plain min-w-0 flex-1 whitespace-pre-line break-words opacity-80 ${clearsSelectionCircle} ${bodyPreviewClass}`}>
                {highlight(previewBody)}
              </p>
            ) : (
              // Image-only notes keep the same content structure without a fake title.
              <span className="min-w-0 flex-1" aria-hidden />
            )}

          </div>

          {showBody && !bodyLeads ? (
            <p
              className={`bidi-plain whitespace-pre-line break-words opacity-80 ${isDense ? 'mt-2' : 'mt-3'} ${bodyPreviewClass}`}
            >
              {highlight(previewBody)}
            </p>
          ) : null}

          {showChecklist ? (
            isDense ? (
              <p className="mt-1.5 text-[12px] font-medium tabular-nums opacity-80">
                {checkedCount}/{note.checklist.length} checked
              </p>
            ) : (
              <div className="mt-2 space-y-1.5">
                {sortChecklistItems(note.checklist).slice(0, 3).map((item) => (
                  <div key={item.id} className="flex items-center gap-2">
                    {item.isChecked ? (
                      <CheckCircleIcon size={14} className="shrink-0 opacity-60" />
                    ) : (
                      <CheckCircleOutlineIcon size={14} className="shrink-0 opacity-60" />
                    )}
                    <span
                      dir="auto"
                      // Done items are struck through, not faded: text on a note stays on the
                      // 0.80 tier (NOTE_EMPHASIS), and 0.50 fell below AA.
                      className={`line-clamp-1 break-words text-note-body opacity-80 ${
                        item.isChecked ? 'line-through' : ''
                      }`}
                    >
                      {highlight(stripMarkdownForPreview(item.text))}
                    </span>
                  </div>
                ))}
                {note.checklist.length > 3 ? (
                  <p className="text-[12px] font-medium opacity-80">
                    +{note.checklist.length - 3} more
                  </p>
                ) : null}
              </div>
            )
          ) : null}

          {labelChips}
          <div className={`mt-auto flex items-center justify-between gap-3 ${
            // An image-only card has no text above the footer to space it from; the image's own
            // bottom margin already does, so the extra 12px made the footer band look bloated.
            thumbnailAttachment && !title && !showBody && !showChecklist && !showLabels ? 'pt-0' : 'pt-3'
          } text-xs font-medium opacity-80 transition-opacity sm:group-hover:opacity-0 sm:group-has-[:focus-visible]:opacity-0`}>
            {statusIcons(16)}
            <time dateTime={new Date(note.timestamp).toISOString()} className="ml-auto shrink-0 tabular-nums">{timeLabel}</time>
          </div>
        </>
      )}
      </div>

      {/* Desktop hover/focus quick actions (UX-05). 32px each: the design system's pointer minimum (§5).
          Not hit-testable while invisible, so a tap on a touch tablet can't archive or delete unseen. */}
      {!isSelected && (onPinToggle || onArchive || onRestore || onTrash || onMoveUp || onMoveDown) ? (
        <div
          className="absolute right-2 bottom-2 z-10 hidden sm:flex items-center gap-0.5 rounded-full bg-true-surface border border-brand-outline/35 p-0.5 shadow-sm opacity-0 group-hover:opacity-100 group-has-[:focus-visible]:opacity-100 transition-opacity duration-150 pointer-events-none group-hover:pointer-events-auto group-has-[:focus-visible]:pointer-events-auto"
          ref={toolbarRef}
          role="toolbar"
          aria-label="Note quick actions"
          data-quick-actions=""
        >
          {onMoveUp ? (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                rememberMove('up');
                onMoveUp();
              }}
              aria-label="Move up"
              title="Move up"
              className={`flex size-8 items-center justify-center rounded-full text-brand-primary hover:bg-brand-primary/15 transition-colors ${CHROME_FOCUS}`}
            >
              <MoveUpIcon size={16} />
            </button>
          ) : null}
          {onMoveDown ? (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                rememberMove('down');
                onMoveDown();
              }}
              aria-label="Move down"
              title="Move down"
              className={`flex size-8 items-center justify-center rounded-full text-brand-primary hover:bg-brand-primary/15 transition-colors ${CHROME_FOCUS}`}
            >
              <MoveDownIcon size={16} />
            </button>
          ) : null}
          {onPinToggle ? (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onPinToggle();
              }}
              aria-label={note.isPinned ? 'Unpin note' : 'Pin note'}
              title={note.isPinned ? 'Unpin note' : 'Pin note'}
              className={`flex size-8 items-center justify-center rounded-full text-brand-primary hover:bg-brand-primary/15 transition-colors ${CHROME_FOCUS}`}
            >
              {note.isPinned ? <PinOffIcon size={16} /> : <PinIcon size={16} />}
            </button>
          ) : null}
          {onArchive ? (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onArchive();
              }}
              aria-label="Archive note"
              title="Archive note"
              className={`flex size-8 items-center justify-center rounded-full text-brand-primary hover:bg-brand-primary/15 transition-colors ${CHROME_FOCUS}`}
            >
              <ArchiveIcon size={16} />
            </button>
          ) : null}
          {onRestore ? (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onRestore();
              }}
              aria-label="Restore note"
              title="Restore note"
              className={`flex size-8 items-center justify-center rounded-full text-brand-primary hover:bg-brand-primary/15 transition-colors ${CHROME_FOCUS}`}
            >
              <NotesIcon size={16} />
            </button>
          ) : null}
          {onTrash ? (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onTrash();
              }}
              aria-label={isPermanentDelete ? 'Delete permanently' : 'Delete note'}
              title={isPermanentDelete ? 'Delete permanently' : 'Delete note'}
              className={`flex size-8 items-center justify-center rounded-full text-brand-primary hover:text-red-500 hover:bg-red-500/15 transition-colors ${CHROME_FOCUS}`}
            >
              <TrashIcon size={16} />
            </button>
          ) : null}
        </div>
      ) : null}
    </article>
  );
}

function noteCardPropsAreEqual(prev: NoteCardProps, next: NoteCardProps): boolean {
  return (
    prev.note === next.note &&
    prev.compact === next.compact &&
    prev.density === next.density &&
    prev.searchQuery === next.searchQuery &&
    prev.isSelected === next.isSelected &&
    prev.showReorderHandle === next.showReorderHandle &&
    prev.reorderHandleProps === next.reorderHandleProps &&
    prev.onLabelClick === next.onLabelClick &&
    prev.onToggleSelect === next.onToggleSelect &&
    prev.onPinToggle === next.onPinToggle &&
    prev.onArchive === next.onArchive &&
    prev.onRestore === next.onRestore &&
    prev.onTrash === next.onTrash &&
    prev.isPermanentDelete === next.isPermanentDelete &&
    prev.onMoveUp === next.onMoveUp &&
    prev.onMoveDown === next.onMoveDown
  );
}

export const NoteCard = memo(NoteCardImpl, noteCardPropsAreEqual);
