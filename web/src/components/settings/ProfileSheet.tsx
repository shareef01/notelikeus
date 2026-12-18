import { useEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { version } from '../../../package.json';
import { ThemePicker } from '@/components/settings/ThemePicker';
import { CHROME_FOCUS } from '@/lib/ui/focusStyles';
import type { ViewColumns } from '@/store/uiStore';
import type { AccentColor, ThemeBase, ThemePreference } from '@/store/settingsStore';
import {
  GridViewIcon,
  SortIcon,
  AccountIcon,
  BackupIcon,
  AddIcon,
  PrivacyIcon,
  InfoIcon,
  LogoutIcon,
  ChevronRightIcon,
  ArrowBackIcon,
} from '@/components/icons/Icons';

function SettingsSection({
  title,
  note,
  children,
}: {
  title: string;
  /** Something to know before using any row in the section. */
  note?: string;
  children: ReactNode;
}) {
  return (
    <section>
      <h2 className="px-1 pb-2 text-chrome-label">
        {title}
      </h2>
      {note ? <p className="px-1 pb-2 text-xs leading-5 text-brand-muted">{note}</p> : null}
      <div className="overflow-hidden rounded-note border border-brand-outline/40 bg-true-surface-variant/35 divide-y divide-brand-outline/35">
        {children}
      </div>
    </section>
  );
}

function SettingsLeadingIcon({ children }: { children: ReactNode }) {
  return (
    <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-brand-primary/10 text-brand-primary/75">
      {children}
    </span>
  );
}

function SettingsRow({
  title,
  subtitle,
  icon,
  onClick,
  trailing,
  disabled = false,
  destructive = false,
}: {
  title: string;
  subtitle?: string;
  icon?: ReactNode;
  onClick?: () => void;
  trailing?: ReactNode;
  disabled?: boolean;
  destructive?: boolean;
}) {
  const Tag = onClick ? 'button' : 'div';
  return (
    <Tag
      type={onClick ? 'button' : undefined}
      onClick={disabled ? undefined : onClick}
      disabled={onClick ? disabled : undefined}
      className={`flex w-full min-h-[3.5rem] items-center gap-3.5 px-4 py-3.5 text-left transition-colors sm:min-h-16 sm:px-5 sm:py-4 ${CHROME_FOCUS} ${
        onClick && !disabled ? 'hover:bg-brand-primary/[0.04] active:bg-brand-primary/[0.07]' : ''
      } ${disabled ? 'opacity-40' : ''}`}
    >
      {icon ? <SettingsLeadingIcon>{icon}</SettingsLeadingIcon> : null}
      <div className="min-w-0 flex-1">
        <p
          className={`truncate text-[15px] font-medium leading-snug tracking-tight ${
            destructive ? 'text-red-700 dark:text-red-300' : 'text-brand-primary'
          }`}
        >
          {title}
        </p>
        {subtitle ? (
          <p className="mt-0.5 text-[13px] leading-snug text-brand-muted">{subtitle}</p>
        ) : null}
      </div>
      {trailing ? <div className="shrink-0">{trailing}</div> : null}
      {onClick && !trailing ? (
        <ChevronRightIcon size={18} className="shrink-0 text-brand-muted/45" />
      ) : null}
    </Tag>
  );
}

const SORT_LABELS = {
  manual: 'Manual order',
  newest: 'Newest first',
  oldest: 'Oldest first',
} as const;

const VIEW_LABELS: Record<ViewColumns, string> = {
  1: 'List',
  2: 'Grid',
  3: 'Compact',
};

/** The order the view choices are offered in, matching the toolbar's chooser. */
const VIEW_OPTIONS: readonly ViewColumns[] = [2, 1, 3];

const noteCountText = (count: number) => (count === 1 ? '1 note' : `${count} notes`);

/**
 * A visible choice instead of a row that cycles on tap: the options are on screen before the tap,
 * not discovered one at a time after it. Same chip classes as the filter row.
 */
function SettingsChoice<T extends string | number>({
  label,
  icon,
  options,
  value,
  labelFor,
  onSelect,
}: {
  label: string;
  icon: ReactNode;
  options: readonly T[];
  value: T;
  labelFor: (option: T) => string;
  onSelect: (option: T) => void;
}) {
  return (
    <div className="flex flex-col gap-2 px-4 py-3 sm:px-5">
      <span className="flex items-center gap-2 text-sm font-medium text-brand-primary">
        {icon}
        {label}
      </span>
      <div className="flex flex-wrap gap-1.5" role="group" aria-label={label}>
        {options.map((option) => {
          const active = option === value;
          return (
            <button
              key={String(option)}
              type="button"
              aria-pressed={active}
              onClick={() => onSelect(option)}
              className={`filter-chip px-3 text-xs sm:px-3.5 ${CHROME_FOCUS} ${
                active ? 'filter-chip-active' : 'filter-chip-inactive'
              }`}
            >
              <span className="whitespace-nowrap">{labelFor(option)}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

interface ProfileSheetProps {
  open: boolean;
  onClose: () => void;
  /** The notes' place in the page. From tablet width up Settings fills it, beside the sidebar. */
  container?: HTMLElement | null;
  noteCount: number;
  viewColumns: ViewColumns;
  sortOrder: 'manual' | 'newest' | 'oldest';
  onViewColumnsSelect: (columns: ViewColumns) => void;
  onSortOrderSelect: (order: 'manual' | 'newest' | 'oldest') => void;
  theme: ThemePreference;
  onThemeBaseChange: (base: ThemeBase) => void;
  onAccentChange: (accent: AccentColor) => void;
  onAmoledChange: (amoled: boolean) => void;
  isSignedIn: boolean;
  isGuest: boolean;
  userEmail: string | null;
  syncStatus: string;
  onExportBackup: () => void;
  onExportCompleteBackup: () => void;
  onExportDeviceBackup: () => void;
  onShowDiagnostics: () => void;
  onImportBackup: () => void;
  onPrivacyPolicy: () => void;
  onSignIn: () => void;
  onSignUp: () => void;
  onSignOut: () => void;
  onDeleteAccount: () => void;
}

export function ProfileSheet({
  open,
  onClose,
  container = null,
  noteCount,
  viewColumns,
  sortOrder,
  onViewColumnsSelect,
  onSortOrderSelect,
  theme,
  onThemeBaseChange,
  onAccentChange,
  onAmoledChange,
  isSignedIn,
  isGuest,
  userEmail,
  syncStatus,
  onExportBackup,
  onExportCompleteBackup,
  onExportDeviceBackup,
  onShowDiagnostics,
  onImportBackup,
  onPrivacyPolicy,
  onSignIn,
  onSignUp,
  onSignOut,
  onDeleteAccount,
}: ProfileSheetProps) {
  const backRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const previousTitle = document.title;
    document.title = 'Settings | Notelikeus';
    backRef.current?.focus();
    return () => { document.title = previousTitle; };
    // container: the page mounts again when it moves into place, and focus has to follow it.
  }, [open, container]);

  if (!open) return null;

  const signedIn = isSignedIn && !!userEmail;
  // Who you are, whether the cloud is reachable and how many notes there are, in one row. These
  // used to be a separate Insights section that repeated the account section above it.
  const accountTitle = signedIn ? userEmail! : isGuest ? 'Browsing as a guest' : 'Not signed in';
  const accountStatus = signedIn
    ? syncStatus === 'online'
      ? 'Connected'
      : 'Working offline'
    : isGuest
      ? 'Notes stay in this browser'
      : 'Notes stay on this device';

  const page = (
    <main
      className="fixed inset-0 z-30 flex flex-col bg-true-surface md:sticky md:top-0 md:z-auto md:h-dvh"
      aria-labelledby="settings-title"
    >
      <header className="shrink-0 border-b border-brand-outline/40 pt-safe">
        <div className="mx-auto flex w-full max-w-content items-center gap-3 px-4 py-2 sm:px-6 lg:px-8">
          <button
            ref={backRef}
            type="button"
            onClick={onClose}
            className={`flex size-11 shrink-0 items-center justify-center rounded-full text-brand-muted hover:bg-brand-primary/5 hover:text-brand-primary ${CHROME_FOCUS}`}
            aria-label="Close settings"
          >
            <ArrowBackIcon size={22} />
          </button>
          <h1 id="settings-title" className="text-lg font-semibold tracking-tight text-brand-primary">Settings</h1>
        </div>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain pb-safe">
        {/*
          One column on a phone, read top to bottom: account, appearance, layout, data, about. On a
          wide screen Layout heads the second column so the two are about the same height. Sign out
          sits with the account it ends; Delete account is last and alone, away from routine settings.
        */}
        <div className="mx-auto grid w-full max-w-content gap-5 px-4 py-5 pb-12 sm:px-6 lg:grid-cols-2 lg:gap-6 lg:px-8 xl:grid-cols-[1fr_1.15fr]">
          <div className="flex min-w-0 flex-col gap-5">
            <SettingsSection title="Account & Sync">
              <SettingsRow
                title={accountTitle}
                subtitle={`${accountStatus} · ${noteCountText(noteCount)}`}
                icon={<AccountIcon size={18} />}
              />
              {signedIn ? (
                <SettingsRow
                  title="Sign out"
                  subtitle="Stop syncing notes on this browser"
                  onClick={onSignOut}
                  icon={<LogoutIcon size={18} />}
                />
              ) : (
                <>
                  <SettingsRow
                    title="Sign in"
                    subtitle="Sync notes across devices"
                    onClick={onSignIn}
                    icon={<AccountIcon size={18} />}
                  />
                  <SettingsRow
                    title="Create account"
                    subtitle="Set up cloud backup"
                    onClick={onSignUp}
                    icon={<AccountIcon size={18} />}
                  />
                </>
              )}
            </SettingsSection>

            <SettingsSection title="Appearance">
              <ThemePicker
                value={theme}
                onBaseChange={onThemeBaseChange}
                onAccentChange={onAccentChange}
                onAmoledChange={onAmoledChange}
              />
            </SettingsSection>
          </div>

          <div className="flex min-w-0 flex-col gap-5">
            <SettingsSection title="Layout">
              <SettingsChoice
                label="Default view"
                icon={<GridViewIcon size={18} />}
                options={VIEW_OPTIONS}
                value={viewColumns}
                labelFor={(columns) => VIEW_LABELS[columns]}
                onSelect={onViewColumnsSelect}
              />
              <SettingsChoice
                label="Sort order"
                icon={<SortIcon size={18} />}
                options={['manual', 'newest', 'oldest'] as const}
                value={sortOrder}
                labelFor={(order) => SORT_LABELS[order]}
                onSelect={onSortOrderSelect}
              />
            </SettingsSection>

            <SettingsSection
              title="Data & Backup"
              note="Exported files are not encrypted. Anyone who has one can read the notes in it."
            >
              <SettingsRow
                title="Export complete backup"
                subtitle="All notes and images in one .nlkbak file"
                onClick={onExportCompleteBackup}
                icon={<BackupIcon size={18} />}
              />
              <SettingsRow
                title="Export backup from this device"
                subtitle="Works offline; leaves out images not on this device"
                onClick={onExportDeviceBackup}
                icon={<BackupIcon size={18} />}
              />
              <SettingsRow
                title="Export notes only"
                subtitle="Notes as JSON, without images"
                onClick={onExportBackup}
                icon={<BackupIcon size={18} />}
              />
              <SettingsRow
                title="Import backup"
                subtitle="Add notes from a .nlkbak or .json file"
                onClick={onImportBackup}
                icon={<AddIcon size={18} />}
              />
            </SettingsSection>

            <SettingsSection title="About">
              <SettingsRow
                title="Privacy policy"
                subtitle="How your data is handled"
                onClick={onPrivacyPolicy}
                icon={<PrivacyIcon size={18} />}
              />
              <SettingsRow
                title="Sync diagnostics"
                subtitle="Technical state for troubleshooting — no note content"
                onClick={onShowDiagnostics}
                icon={<InfoIcon size={18} />}
              />
              <SettingsRow title="Version" subtitle={`${version} (web)`} icon={<InfoIcon size={18} />} />
            </SettingsSection>

            {signedIn ? (
              <SettingsSection title="Danger zone">
                <SettingsRow
                  title="Delete account"
                  subtitle="Permanently remove your account and notes"
                  onClick={onDeleteAccount}
                  icon={<AccountIcon size={18} />}
                  destructive
                />
              </SettingsSection>
            ) : null}
          </div>
        </div>
      </div>
    </main>
  );
  return container ? createPortal(page, container) : page;
}
