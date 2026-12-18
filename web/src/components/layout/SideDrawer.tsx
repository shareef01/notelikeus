import { BrandMark } from '@/components/brand/BrandMark';
import {
  AccountIcon,
  LogoutIcon,
  ArchiveIcon,
  BookmarkIcon,
  CheckBoxOutlineIcon,
  ChevronRightIcon,
  CloseIcon,
  LabelIcon,
  LabelOffIcon,
  NotesIcon,
  NotificationIcon,
  SettingsIcon,
  TrashIcon,
} from '@/components/icons/Icons';
import { useBodyScrollLock } from '@/hooks/useBodyScrollLock';
import { useFocusTrap } from '@/hooks/useFocusTrap';
import { useIsTabletUp } from '@/hooks/useMediaQuery';
import { CHROME_FOCUS } from '@/lib/ui/focusStyles';
import { Badge } from '@/components/ui/Badge';
import type { NoteFilter } from '@/types/note';
import { SMART_VIEWS, type SmartViewId } from '@/lib/query/smartViews';
import type { SavedFilter } from '@/lib/query/savedFilters';
import type { ReactNode } from 'react';

interface SideDrawerProps {
  open: boolean;
  collapsed: boolean;
  currentFilter: NoteFilter;
  onClose: () => void;
  onToggleCollapse: () => void;
  onNavigate: (filter: NoteFilter) => void;
  userEmail: string | null;
  onSignIn: () => void;
  onSignOut: () => void;
  onEditLabels?: () => void;
  navCounts?: { active: number; archived: number; trashed: number };
  onOpenSettings?: () => void;
  /** Settings is showing, so it, not the list behind it, is the current page. */
  settingsActive?: boolean;
  /** The smart view on screen, if any; the Library row it lives under is then not the current page. */
  currentSmartView?: SmartViewId | null;
  onSmartView?: (view: SmartViewId) => void;
  smartViewCounts?: Record<SmartViewId, number>;
  /** Filters the user saved, newest first (NL-04). The section is absent while there are none. */
  savedFilters?: SavedFilter[];
  /** The saved filter that is exactly what is on screen, if any. */
  currentSavedFilter?: string | null;
  onApplySavedFilter?: (filter: SavedFilter) => void;
  onDeleteSavedFilter?: (name: string) => void;
}

const SMART_VIEW_ICONS: Record<SmartViewId, typeof NotesIcon> = {
  reminders: NotificationIcon,
  unfinished: CheckBoxOutlineIcon,
  unlabeled: LabelOffIcon,
};

const NAV_ITEMS: Array<{
  filter: NoteFilter;
  label: string;
  Icon: typeof NotesIcon;
}> = [
  { filter: 'active', label: 'Notes', Icon: NotesIcon },
  { filter: 'archived', label: 'Archive', Icon: ArchiveIcon },
  { filter: 'trashed', label: 'Trash', Icon: TrashIcon },
];

function NavButton({
  active = false,
  onClick,
  icon,
  label,
  trailing,
  ariaCurrent,
  collapsed = false,
}: {
  active?: boolean;
  onClick: () => void;
  icon: ReactNode;
  label: string;
  trailing?: ReactNode;
  ariaCurrent?: 'page';
  collapsed?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-current={ariaCurrent}
      aria-label={collapsed ? label : undefined}
      title={collapsed ? label : undefined}
      className={`group relative flex w-full items-center gap-3 rounded-xl text-left text-sm leading-5 tracking-tight transition-all duration-150 ${CHROME_FOCUS} ${
        collapsed
          ? 'min-h-11 justify-center px-0 py-2.5'
          : 'min-h-11 py-2.5 pl-3 pr-2.5'
      } ${
        active
          ? 'bg-brand-primary/[0.12] font-semibold text-brand-primary'
          : 'font-medium text-brand-secondary hover:bg-brand-primary/[0.05] hover:text-brand-primary'
      }`}
    >
      {!collapsed && active ? (
        <span
          className="absolute inset-y-2 left-0 w-1 rounded-r-full bg-brand-primary"
          aria-hidden
        />
      ) : null}
      <span
        className={`flex shrink-0 items-center justify-center transition-colors ${
          active ? 'text-brand-primary' : 'text-brand-muted group-hover:text-brand-primary'
        } size-6`}
      >
        {icon}
      </span>
      {!collapsed && (
        <>
          <span className="min-w-0 flex-1 truncate tracking-tight">{label}</span>
          {trailing}
        </>
      )}
    </button>
  );
}

function NavSection({
  title,
  divided = false,
  children,
}: {
  title?: string;
  divided?: boolean;
  children: ReactNode;
}) {
  return (
    <section
      className={`flex flex-col gap-1 ${
        divided ? 'mt-3 border-t border-brand-outline/35 pt-4' : ''
      }`}
      aria-label={title}
    >
      {title ? (
        <h2 className="px-3 pb-2 text-section-label uppercase tracking-wider text-brand-muted">
          {title}
        </h2>
      ) : null}
      {children}
    </section>
  );
}

function CountBadge({ count, active }: { count: number; active: boolean }) {
  return (
    <Badge
      variant={active ? 'accent' : 'neutral'}
      size="sm"
      className={active ? '' : 'group-hover:text-brand-secondary'}
    >
      {count}
    </Badge>
  );
}

export function SideDrawer({
  open,
  collapsed,
  currentFilter,
  onClose,
  onToggleCollapse,
  onNavigate,
  userEmail,
  onSignIn,
  onSignOut,
  onEditLabels,
  navCounts,
  onOpenSettings,
  settingsActive = false,
  currentSmartView = null,
  onSmartView,
  smartViewCounts,
  savedFilters = [],
  currentSavedFilter = null,
  onApplySavedFilter,
  onDeleteSavedFilter,
}: SideDrawerProps) {
  const isTabletUp = useIsTabletUp();
  const showCollapsed = collapsed && isTabletUp;
  // Below the tablet breakpoint this same element is a modal overlay drawer; at and above it it is
  // the page's static sidebar. Only the overlay may trap focus, lock scrolling or answer Escape.
  const isMobileOverlay = !isTabletUp;
  const isModal = isMobileOverlay && open;
  const panelRef = useFocusTrap<HTMLElement>(isModal, onClose);
  useBodyScrollLock(isModal);

  return (
    <>
      <div
        className={`fixed inset-0 z-40 bg-black/70 transition-opacity md:hidden ${
          open ? 'opacity-100' : 'pointer-events-none opacity-0'
        }`}
        onClick={onClose}
        aria-hidden={!open}
      />

      {/* From md up the sidebar is sticky and one viewport tall. It was static, so it stretched to
          the height of the note list: navigation scrolled away with the notes, and Collapse and
          Sign in sat at the very bottom of the page. */}
      <aside
        ref={panelRef}
        className={`fixed inset-y-0 left-0 z-50 flex flex-col bg-true-surface transition-[width,transform,box-shadow] duration-300 ease-out [@media(max-height:640px)]:overflow-y-auto md:sticky md:top-0 md:h-dvh md:self-start md:z-auto md:shrink-0 md:translate-x-0 md:border-r md:border-brand-outline/50 ${
          showCollapsed
            ? 'w-[min(300px,88vw)] md:w-16'
            : 'w-[min(300px,88vw)] md:w-52 lg:w-56 xl:w-60'
        } ${
          open ? 'translate-x-0 shadow-2xl' : '-translate-x-full md:translate-x-0 md:shadow-none'
        }`}
        // A closed mobile drawer is only translated off-screen, so its links stayed in the tab
        // order — tabbing the notes list walked through invisible navigation. `inert` takes them
        // out of the tab order and the accessibility tree together; `aria-hidden` alone left them
        // focusable, which is the one thing it must never do.
        inert={isMobileOverlay && !open}
        role={isModal ? 'dialog' : undefined}
        aria-modal={isModal ? true : undefined}
        aria-label="Navigation"
      >
        {/* Header */}
        <div
          className={`flex shrink-0 items-center gap-3 pb-3 pt-[max(1.5rem,env(safe-area-inset-top,0px))] ${
            showCollapsed ? 'justify-center px-1.5' : 'justify-between px-4 md:px-5'
          }`}
        >
          {showCollapsed ? (
            <BrandMark size={32} />
          ) : (
            <div className="flex min-w-0 items-center gap-2.5">
              <BrandMark size={36} />
              <div className="min-w-0 leading-none">
                <p className="truncate text-[15px] font-bold tracking-[-0.02em] text-brand-primary">
                  Notelikeus
                </p>
                <p className="mt-1 truncate text-[12px] font-medium tracking-tight text-brand-secondary">
                  Capture what matters
                </p>
              </div>
            </div>
          )}
          {!showCollapsed && (
            <button
              type="button"
              onClick={onClose}
              className={`tap-target flex size-9 shrink-0 items-center justify-center rounded-full text-brand-muted transition-colors hover:bg-brand-primary/5 hover:text-brand-primary md:hidden ${CHROME_FOCUS}`}
              aria-label="Close menu"
            >
              <CloseIcon size={20} />
            </button>
          )}
        </div>

        {/* Nav */}
        <nav className={`flex min-h-0 flex-1 flex-col overflow-y-auto [@media(max-height:640px)]:flex-none [@media(max-height:640px)]:overflow-visible px-2.5 pb-5 pt-2 ${
          showCollapsed ? 'gap-2 md:px-1.5' : 'gap-1 md:px-3'
        }`}>
          <NavSection>
            {NAV_ITEMS.map(({ filter, label, Icon }) => {
              const active = !settingsActive && currentFilter === filter && currentSmartView == null && currentSavedFilter == null;
              const count = navCounts?.[filter];
              return (
                <NavButton
                  key={filter}
                  active={active}
                  collapsed={showCollapsed}
                  ariaCurrent={active ? 'page' : undefined}
                  onClick={() => {
                    onNavigate(filter);
                    onClose();
                  }}
                  icon={<Icon size={22} />}
                  label={label}
                  trailing={
                    !showCollapsed && count != null && count > 0 ? (
                      <CountBadge count={count} active={active} />
                    ) : null
                  }
                />
              );
            })}
          </NavSection>

          {onSmartView ? (
            <NavSection title={showCollapsed ? undefined : 'Views'} divided>
              {SMART_VIEWS.map(({ id, label }) => {
                const active = !settingsActive && currentSmartView === id;
                const count = smartViewCounts?.[id];
                const Icon = SMART_VIEW_ICONS[id];
                return (
                  <NavButton
                    key={id}
                    active={active}
                    collapsed={showCollapsed}
                    ariaCurrent={active ? 'page' : undefined}
                    onClick={() => {
                      onSmartView(id);
                      onClose();
                    }}
                    icon={<Icon size={22} />}
                    label={label}
                    trailing={
                      !showCollapsed && count != null && count > 0 ? (
                        <CountBadge count={count} active={active} />
                      ) : null
                    }
                  />
                );
              })}
            </NavSection>
          ) : null}

          {/* Only when there are any: an empty "Saved" heading would advertise a feature by showing
              the hole where its results go (native MainDrawerContent). */}
          {onApplySavedFilter && savedFilters.length > 0 ? (
            <NavSection title={showCollapsed ? undefined : 'Saved'} divided>
              <ul className="flex flex-col gap-1">
                {savedFilters.map((saved) => {
                  const active = !settingsActive && currentSavedFilter === saved.name;
                  return (
                    <li key={saved.name} className="flex items-center gap-1">
                      <div className="min-w-0 flex-1">
                        <NavButton
                          active={active}
                          collapsed={showCollapsed}
                          ariaCurrent={active ? 'page' : undefined}
                          onClick={() => {
                            onApplySavedFilter(saved);
                            onClose();
                          }}
                          icon={<BookmarkIcon size={22} />}
                          label={saved.name}
                        />
                      </div>
                      {onDeleteSavedFilter && !showCollapsed ? (
                        <button
                          type="button"
                          onClick={() => onDeleteSavedFilter(saved.name)}
                          aria-label={`Delete saved filter ${saved.name}`}
                          title={`Delete saved filter ${saved.name}`}
                          className={`tap-target flex size-9 shrink-0 items-center justify-center rounded-full text-brand-muted hover:bg-brand-primary/[0.05] hover:text-brand-primary ${CHROME_FOCUS}`}
                        >
                          <CloseIcon size={18} />
                        </button>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            </NavSection>
          ) : null}

          {(onEditLabels || onOpenSettings) ? (
            <NavSection title={showCollapsed ? undefined : 'Manage'} divided>
              {onEditLabels ? (
                <NavButton
                  collapsed={showCollapsed}
                  onClick={() => {
                    onEditLabels();
                    onClose();
                  }}
                  icon={<LabelIcon size={22} />}
                  label="Edit labels"
                />
              ) : null}
              {onOpenSettings ? (
                <NavButton
                  collapsed={showCollapsed}
                  onClick={() => {
                    onOpenSettings();
                    onClose();
                  }}
                  icon={<SettingsIcon size={22} />}
                  label="Settings"
                  active={settingsActive}
                  ariaCurrent={settingsActive ? 'page' : undefined}
                />
              ) : null}
            </NavSection>
          ) : null}
        </nav>

        {/* Collapse toggle — desktop only */}
        {isTabletUp ? (
          <div className={`border-t border-brand-outline/40 ${showCollapsed ? 'px-1.5 py-2' : 'px-2.5 py-2 md:px-3'}`}>
            <button
              type="button"
              onClick={onToggleCollapse}
              className={`group flex w-full items-center rounded-xl border border-brand-outline/35 bg-brand-primary/[0.035] text-sm font-medium tracking-tight text-brand-muted transition-colors hover:bg-brand-primary/[0.06] hover:text-brand-primary ${CHROME_FOCUS} ${
                showCollapsed
                  ? 'min-h-11 justify-center px-0 py-2.5'
                  : 'min-h-11 gap-3 py-2.5 pl-3 pr-2.5'
              }`}
              aria-expanded={!showCollapsed}
              aria-label={showCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
              title={showCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            >
              <span
                className={`flex size-6 shrink-0 items-center justify-center text-brand-muted transition-transform duration-300 group-hover:text-brand-primary ${
                  showCollapsed ? '' : 'rotate-180'
                }`}
              >
                <ChevronRightIcon size={20} />
              </span>
              {!showCollapsed && (
                <span className="min-w-0 flex-1 truncate text-left">
                  Collapse
                </span>
              )}
            </button>
          </div>
        ) : null}

        {/* Bottom — user section */}
        {!showCollapsed && (
          <div className="mt-auto shrink-0 border-t border-brand-outline/40 px-4 py-4 pb-safe-action md:px-5 md:pb-6">
            {userEmail ? (
              <div className="relative z-10 space-y-3">
                <div className="flex min-w-0 items-center gap-2.5">
                  <span
                    className="flex size-8 shrink-0 items-center justify-center rounded-full bg-brand-primary/10 text-[12px] font-bold uppercase text-brand-primary"
                    aria-hidden
                  >
                    {userEmail.charAt(0)}
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="text-chrome-label">
                      Signed in
                    </p>
                    <p
                      className="truncate text-[13px] font-medium leading-snug tracking-tight text-brand-primary"
                      title={userEmail}
                    >
                      {userEmail}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={onSignOut}
                  className={`flex w-full items-center gap-2.5 rounded-lg px-2 py-2 text-left text-sm font-medium text-brand-muted transition-colors hover:bg-brand-primary/[0.06] hover:text-brand-primary ${CHROME_FOCUS}`}
                >
                  <LogoutIcon size={18} />
                  <span>Sign out</span>
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={onSignIn}
                className={`flex w-full items-center justify-center gap-2 rounded-xl bg-brand-primary px-4 py-2.5 text-sm font-semibold text-true-surface transition-opacity hover:opacity-90 ${CHROME_FOCUS}`}
              >
                <AccountIcon size={18} />
                <span>Sign in</span>
              </button>
            )}
          </div>
        )}
        {showCollapsed && userEmail ? (
          <div className="mt-auto border-t border-brand-outline/40 px-1 py-4">
            <span
              className="mx-auto flex size-8 items-center justify-center rounded-full bg-brand-primary/10 text-[12px] font-bold uppercase text-brand-primary"
              aria-hidden
              title={userEmail}
            >
              {userEmail.charAt(0)}
            </span>
          </div>
        ) : null}
        {showCollapsed && !userEmail ? (
          <div className="mt-auto border-t border-brand-outline/40 px-1 py-4">
            <button
              type="button"
              onClick={onSignIn}
              className={`mx-auto flex size-8 items-center justify-center rounded-full bg-brand-primary/10 text-brand-primary transition-colors hover:bg-brand-primary/20 ${CHROME_FOCUS}`}
              aria-label="Sign in"
              title="Sign in"
            >
              <AccountIcon size={16} />
            </button>
          </div>
        ) : null}
      </aside>
    </>
  );
}
