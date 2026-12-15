import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { navigateEditor, registerEditorBackHandler, useEditorHistory } from '@/hooks/useEditorHistory';
import { useUiStore } from '@/store/uiStore';

it('keeps the current editor open when its local write fails before navigation', async () => {
  const didSave = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  const next = vi.fn();
  const unregister = registerEditorBackHandler(vi.fn(), didSave);
  try {
    await navigateEditor(next);
    expect(next).not.toHaveBeenCalled();
    await navigateEditor(next);
    expect(next).toHaveBeenCalledOnce();
  } finally {
    unregister();
  }
});

it('drops an editor route left in the history entry by a reload, so Back cannot reopen a blank note', async () => {
  window.history.replaceState({ notelikeusEditor: { mode: 'new' }, other: 1 }, '', window.location.href);
  useUiStore.setState({ editorRoute: { mode: 'closed' } });
  function Probe() {
    useEditorHistory();
    return null;
  }
  const root = createRoot(document.createElement('div'));
  await act(async () => root.render(React.createElement(Probe)));
  expect(window.history.state?.notelikeusEditor).toBeUndefined();
  expect(window.history.state?.other).toBe(1);
  await act(async () => root.unmount());
});
