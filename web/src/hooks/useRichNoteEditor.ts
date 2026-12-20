import { useLayoutEffect, useRef, useState } from 'react';
import { Extension, useEditor, useEditorState } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import Placeholder from '@tiptap/extension-placeholder';
import { useToastStore } from '@/store/toastStore';
import { EditorState, Plugin, TextSelection } from '@tiptap/pm/state';
import type { Node } from '@tiptap/pm/model';
import { Mapping } from '@tiptap/pm/transform';
import { MAX_NOTE_CONTENT_CHARS } from '@/lib/backup/constants';
import { parseNoteDocument, serializeNoteDocument } from '@/lib/text/richNoteDocument';
import { inlineAttachmentWidgets } from '@/hooks/useInlineAttachmentWidgets';

// The note text of a document, worked out once per document. Every keystroke used to serialize the
// whole note twice, once for the length limit and again for onUpdate, and a long note paid for both.
const serializedDocs = new WeakMap<Node, string>();

function serializedNoteText(doc: Node): string {
  let text = serializedDocs.get(doc);
  if (text === undefined) {
    text = serializeNoteDocument(doc.toJSON());
    serializedDocs.set(doc, text);
  }
  return text;
}

const lengthLimit = Extension.create({
  name: 'noteLengthLimit',
  addProseMirrorPlugins() {
    return [new Plugin({ filterTransaction: transaction => {
      if (!transaction.docChanged || serializedNoteText(transaction.doc).length <= MAX_NOTE_CONTENT_CHARS) return true;
      useToastStore.getState().show('This note is at the text limit. Shorten it or start another note.', 'error');
      return false;
    } })];
  },
});

export interface RichNoteEdit {
  before: Node;
  after: Node;
  mapping: Mapping;
}

export function useRichNoteEditor(content: string, onChange: (text: string, edit: RichNoteEdit) => void, boundary?: {undo: () => boolean; redo: () => boolean}) {
  const boundaryRef = useRef(boundary);
  boundaryRef.current = boundary;
  const lastContent = useRef(content);
  const changeRef = useRef(onChange);
  changeRef.current = onChange;
  // Only the first content seeds the editor; later content arrives through the effect below. Parsed
  // once: as an inline argument it was parsed again on every render, which is every keystroke.
  const [initialDoc] = useState(() => parseNoteDocument(content));
  const editor = useEditor({
    extensions: [Extension.create({
      name: 'conversionHistoryBoundary', priority: 1100,
      addKeyboardShortcuts() { return {
        'Mod-z': () => !this.editor.can().undo() && (boundaryRef.current?.undo() ?? false),
        'Mod-Shift-z': () => !this.editor.can().redo() && (boundaryRef.current?.redo() ?? false),
        'Mod-y': () => !this.editor.can().redo() && (boundaryRef.current?.redo() ?? false),
      }; },
    }), StarterKit.configure({
      heading: false, blockquote: false, codeBlock: false, code: false,
      horizontalRule: false, orderedList: false, strike: false, underline: false,
      trailingNode: false,
      link: { openOnClick: false, autolink: false, isAllowedUri: url => /^(https?:|mailto:)/i.test(url) },
    }), Placeholder.configure({ placeholder: 'Start writing…' }), lengthLimit, inlineAttachmentWidgets],
    content: initialDoc,
    shouldRerenderOnTransaction: false,
    editorProps: {
      // Keep the caret clear of the sticky formatting toolbar and floating footer.
      scrollThreshold: { top: 64, bottom: 96, left: 0, right: 0 },
      scrollMargin: { top: 64, bottom: 96, left: 8, right: 8 },
      attributes: { role: 'textbox', 'aria-label': 'Note body', 'aria-multiline': 'true', spellcheck: 'true', class: 'rich-note-body', placeholder: 'Start writing…' },
    },
    onUpdate: ({ editor: current, transaction, appendedTransactions }) => {
      const next = serializedNoteText(current.state.doc);
      if (next === lastContent.current) return;
      lastContent.current = next;
      const mapping = new Mapping();
      for (const applied of [transaction, ...appendedTransactions]) mapping.appendMapping(applied.mapping);
      changeRef.current(next, { before: transaction.before, after: current.state.doc, mapping });
    },
  });
  // Layout effect, not a passive one: when the editor swaps back from checklist mode, the caller
  // focuses the body in its own layout effect and asks for the end of the note. Syncing the new
  // text a frame later left the caret at the start of the old, empty document, so typing after
  // "Convert to text" landed before the converted words.
  useLayoutEffect(() => {
    if (!editor || content === lastContent.current) return;
    lastContent.current = content;
    // Hydration and mode changes must never enter typing history.
    const doc = editor.schema.nodeFromJSON(parseNoteDocument(content));
    // A newer version from another device must not throw the caret of someone reading or typing in
    // the note back to the top: keep it where it was, clamped to the new text.
    const kept = editor.view.hasFocus() ? editor.state.selection : null;
    const clamp = (position: number) => doc.resolve(Math.min(position, doc.content.size));
    const selection = kept ? TextSelection.between(clamp(kept.anchor), clamp(kept.head)) : undefined;
    editor.view.updateState(EditorState.create({schema: editor.schema, doc, selection, plugins: editor.state.plugins}));
    editor.view.dispatch(editor.state.tr.setMeta('preventUpdate', true));
  }, [content, editor]);
  const active = useEditorState({ editor, selector: ({ editor: current }) => ({
    bold: current?.isActive('bold') ?? false,
    italic: current?.isActive('italic') ?? false,
    bullet: current?.isActive('bulletList') ?? false,
    link: current?.isActive('link') ?? false,
  }) });
  return { editor, active };
}
