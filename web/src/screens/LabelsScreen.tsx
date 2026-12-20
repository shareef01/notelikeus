import { useToastStore } from '@/store/toastStore';
import { useLabelManagement } from '@/hooks/useLabelManagement';
import { DeleteLabelDialog } from '@/components/labels/DeleteLabelDialog';
import { CloseIcon, EditIcon, TrashIcon, AddIcon, LabelIcon } from '@/components/icons/Icons';
import { useBodyScrollLock } from '@/hooks/useBodyScrollLock';
import { useFocusTrap } from '@/hooks/useFocusTrap';
import { CHROME_FOCUS } from '@/lib/ui/focusStyles';
import { useMemo, useState } from 'react';
import { useVisibleViewport } from '@/hooks/useVisibleViewport';
import type { Label } from '@/types/label';
import { useNotesStore } from '@/store/notesStore';
import { labelNoteCounts, noteCountText } from '@/lib/labels/labelNoteCounts';

import { EmptyState } from '@/components/ui/EmptyState';
import { Button } from '@/components/ui/Button';
import { isImeComposing } from '@/lib/ui/keyboard';

interface LabelsScreenProps {
  onClose: () => void;
}

export function LabelsScreen({ onClose }: LabelsScreenProps) {
  const viewport = useVisibleViewport();
  // A deterministic id for the error text: React's generated `_r_…_` token in this dialog's
  // aria references crashes Firefox's renderer during an axe scan (OBS-2).
  const labelErrorId = 'labels-error';
  const { labels, createLabel, updateLabel, deleteLabel } = useLabelManagement();
  const notes = useNotesStore((state) => state.notes);
  const noteCounts = useMemo(() => labelNoteCounts(notes), [notes]);
  const [labelError, setLabelError] = useState('');
  const [newLabelName, setNewLabelName] = useState('');
  const [labelToEdit, setLabelToEdit] = useState<Label | null>(null);
  const [editName, setEditName] = useState('');
  const [labelToDelete, setLabelToDelete] = useState<Label | null>(null);
  const panelRef = useFocusTrap<HTMLDivElement>(true, onClose);
  useBodyScrollLock(true);

  const handleCreate = (e: React.FormEvent) => {
    e.preventDefault();
    if (newLabelName.trim()) {
      try {
        createLabel(newLabelName.trim());
        setNewLabelName(''); setLabelError('');
      } catch (error) { setLabelError(error instanceof Error ? error.message : 'Could not create label.'); }
    }
  };

  const handleStartEdit = (label: Label) => {
    setLabelToEdit(label);
    setEditName(label.name);
  };

  const handleUpdate = async () => {
    if (labelToEdit && editName.trim() && editName !== labelToEdit.name) {
      try { await updateLabel(labelToEdit.id, editName.trim()); }
      catch (error) { setLabelError(error instanceof Error ? error.message : "Could not save label changes. Try again."); return; }
    }
    setLabelToEdit(null); setLabelError('');
  };

  return (
    <div
      ref={panelRef}
      role="dialog"
      aria-modal="true"
      aria-label="Edit labels"
      style={{top: viewport.top, height: viewport.height}}
      className="fixed inset-x-0 z-50 flex flex-col bg-true-surface animate-in fade-in duration-200"
    >
      <header className="border-b border-brand-outline/30">
        <div className="mx-auto flex w-full max-w-2xl items-center justify-between px-shell py-4 pt-safe">
          <h2 className="text-xl font-bold tracking-tight text-brand-primary">Edit labels</h2>
          <button
            type="button"
            onClick={onClose}
            className={`flex size-11 items-center justify-center rounded-full hover:bg-brand-primary/5 transition-colors ${CHROME_FOCUS}`}
            aria-label="Close"
          >
            <CloseIcon size={24} />
          </button>
        </div>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto px-shell pb-24">
        <div className="mx-auto w-full max-w-2xl">
          <form onSubmit={handleCreate} className="mb-6 flex items-center gap-3 border-b border-brand-outline/35 pb-5 pt-5">
            <div className="flex size-10 shrink-0 items-center justify-center text-brand-muted">
              <AddIcon size={22} />
            </div>
            <input
              type="text"
              value={newLabelName}
              onChange={(e) => setNewLabelName(e.target.value)}
              placeholder="Create new label"
              aria-label="Create new label"
              aria-invalid={!!labelError && !labelToEdit}
              aria-describedby={labelError && !labelToEdit ? labelErrorId : undefined}
              className="min-w-0 w-0 flex-1 bg-transparent text-base font-medium outline-none placeholder:text-brand-muted"
            />
            {newLabelName.trim() ? (
              <Button type="submit" size="sm" className="shrink-0">
                Create
              </Button>
            ) : null}
          </form>

          {labelError && <p id={labelErrorId} role="alert" className="mb-4 text-sm text-red-700 dark:text-red-300">{labelError}</p>}
          {labels.length === 0 ? (
            <div className="py-12">
              <EmptyState
                icon={<LabelIcon size={32} />}
                title="No labels yet"
                description="Create labels to organize and quickly filter your notes."
              />
            </div>
          ) : (
            <div className="space-y-0">
              {labels.map((label, index) => (
                <div key={label.id}>
                  <div className="flex min-h-[56px] items-center gap-4 rounded-note px-4 transition-colors hover:bg-brand-primary/5">
                    <span className="flex size-8 shrink-0 items-center justify-center text-brand-primary/40">
                      <LabelIcon size={20} />
                    </span>

                    {labelToEdit?.id === label.id ? (
                      <input
                        autoFocus
                        type="text"
                        value={editName}
                        onChange={(e) => setEditName(e.target.value)}
                        onBlur={handleUpdate}
                        onKeyDown={(e) => {
                          if (isImeComposing(e.nativeEvent)) return;
                          if (e.key === 'Enter') {
                            handleUpdate();
                          } else if (e.key === 'Escape') {
                            e.stopPropagation();
                            setLabelToEdit(null);
                            setEditName('');
                          }
                        }}
                        aria-label="Edit label name"
                        aria-invalid={!!labelError}
                        aria-describedby={labelError ? labelErrorId : undefined}
                        className="min-w-0 w-0 flex-1 border-b border-brand-primary/30 bg-transparent text-base outline-none"
                      />
                    ) : (
                      <button
                        type="button"
                        onClick={() => handleStartEdit(label)}
                        // Both pieces of visible text are in the accessible name. A name that left
                        // the count out failed WCAG 2.5.3 (Label in Name). The space text node
                        // between the spans makes the visible text ("Work 2 notes") match this name.
                        // aria-label, not aria-labelledby: axe crashing the Firefox renderer on the
                        // generated id pair (OBS-2) is avoided while keeping the same accessible name.
                        aria-label={`${label.name} ${noteCountText(noteCounts.get(label.id) ?? 0)}`}
                        className="flex min-w-0 flex-1 flex-col items-start py-2 text-left"
                      >
                        <span
                          className="w-full truncate text-base text-brand-primary"
                        >
                          {label.name}
                        </span>
                        {' '}
                        <span className="text-xs text-brand-muted">
                          {noteCountText(noteCounts.get(label.id) ?? 0)}
                        </span>
                      </button>
                    )}

                    <div className="flex items-center gap-1">
                      {labelToEdit?.id === label.id ? null : (
                        <button
                          type="button"
                          onClick={() => handleStartEdit(label)}
                          className={`tap-target flex size-10 items-center justify-center rounded-full text-brand-muted transition-colors hover:bg-brand-primary/5 hover:text-brand-primary ${CHROME_FOCUS}`}
                          aria-label={`Rename ${label.name}`}
                          title="Rename"
                        >
                          <EditIcon size={20} />
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setLabelToDelete(label)}
                        className={`tap-target flex size-10 items-center justify-center rounded-full text-brand-muted transition-colors hover:bg-red-500/10 hover:text-red-400 ${CHROME_FOCUS}`}
                        aria-label={`Delete ${label.name}`}
                        title="Delete"
                      >
                        <TrashIcon size={20} />
                      </button>
                    </div>
                  </div>
                  {index < labels.length - 1 ? (
                    <div className="ml-14 h-px bg-brand-outline/45" />
                  ) : null}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      <DeleteLabelDialog
        open={labelToDelete != null}
        labelName={labelToDelete?.name ?? ''}
        noteCount={labelToDelete ? noteCounts.get(labelToDelete.id) ?? 0 : 0}
        onCancel={() => setLabelToDelete(null)}
        onConfirm={async () => {
          if (labelToDelete) {
            try { await deleteLabel(labelToDelete.id); }
            catch { useToastStore.getState().show("Could not delete label. Try again.", "error"); return; }
            setLabelToDelete(null);
          }
        }}
      />
    </div>
  );
}
