import { propertySession } from '@/lib/editor/property-session'
import { noteLanguage } from '@/lib/editor/incremental-markdown'
import { completeFence } from '@/lib/editor/code-fence'
import { footnotes } from '@/lib/editor/footnotes'
import { mathDraft, mathSelection } from '@/lib/editor/math'
import { preserveLineEndings } from '@/lib/editor/line-endings'
import { markdown } from "@codemirror/lang-markdown";
import { languages } from "@codemirror/language-data";
import { minimalSetup } from "codemirror";
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { search, searchKeymap } from "@codemirror/search";
import { EditorView, keymap } from "@codemirror/view";
import { classHighlighter, tags } from "@lezer/highlight";

import {
  codeBlockTextTag,
  markdownDecorations,
  markdownExtensions,
  linkMarkTag,
  linkTextTag,
  linkUrlTag,
  listMarkTag,
} from "@/lib/editor/code-features";

const baseClassHighlighting = syntaxHighlighting(classHighlighter);

const editorHighlighting = syntaxHighlighting(
  HighlightStyle.define([
    { tag: tags.heading, class: "tok-heading" },
    { tag: tags.contentSeparator, class: "tok-separator" },
    { tag: tags.quote, class: "tok-quote" },
    { tag: tags.strong, class: "tok-strong" },
    { tag: tags.emphasis, class: "tok-emphasis" },
    { tag: tags.strikethrough, class: "tok-strikethrough" },
    { tag: linkTextTag, class: "tok-link-text" },
    { tag: linkUrlTag, class: "tok-url" },
    { tag: linkMarkTag, class: "tok-meta" },
    { tag: codeBlockTextTag, class: "tok-code-block" },
    { tag: tags.meta, class: "tok-meta" },
    { tag: listMarkTag, class: "tok-list-mark" },
    { tag: [tags.keyword, tags.tagName], class: "tok-keyword" },
    { tag: [tags.string, tags.atom], class: "tok-string" },
    { tag: [tags.number, tags.bool], class: "tok-number" },
    { tag: [tags.propertyName, tags.attributeName], class: "tok-property" },
    { tag: tags.comment, class: "tok-comment" },
  ]),
);

export const textEditor = [preserveLineEndings, minimalSetup, search({ top: true }), keymap.of(searchKeymap.filter(binding => ["Mod-f", "Mod-g", "Escape"].includes(binding.key ?? ""))), EditorView.lineWrapping];

export const markdownEditor = [
  textEditor,
  completeFence,
  footnotes,
  mathSelection,
  mathDraft,
  propertySession,
  noteLanguage(markdown({ extensions: markdownExtensions, codeLanguages: languages })),
  baseClassHighlighting,
  editorHighlighting,
  markdownDecorations,
];

export function scrollToLine(view: EditorView | null, lineNumber: number) {
  if (!view) {
    return;
  }

  const line = view.state.doc.line(Math.min(Math.max(lineNumber, 1), view.state.doc.lines));
  view.dispatch({
    effects: EditorView.scrollIntoView(line.from, { y: "center" }),
    selection: { anchor: line.from },
    userEvent: "select",
  });
  view.focus();
}
