import { propertySession } from '@/lib/editor/property-session'
import { completeFence } from '@/lib/editor/code-fence'
import { preserveLineEndings } from '@/lib/editor/line-endings'
import { markdown } from "@codemirror/lang-markdown";
import { Parser, type Input } from '@lezer/common'
import { yamlFrontmatter } from "@codemirror/lang-yaml";
import { languages } from "@codemirror/language-data";
import { minimalSetup } from "codemirror";
import { HighlightStyle, Language, LanguageSupport, syntaxHighlighting } from "@codemirror/language";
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

const body = markdown({ extensions: markdownExtensions, codeLanguages: languages })
const metadata = yamlFrontmatter({ content: body }).language

// The YAML grammar otherwise consumes the rest of a note after a leading divider.
function hasFrontmatter(input: Input) {
  const opener = /^---\r?\n/.exec(input.read(0, Math.min(input.length, 5)))
  if (!opener) return false
  for (let size = 1024; ; size *= 2) {
    const header = input.read(opener[0].length, Math.min(input.length, size))
    const end = /^---\r?(?:\n|$)/m.exec(header)
    if (end && (size >= input.length || end.index + end[0].length < header.length)) {
      // A pair of dividers separated by prose is not a properties block.
      const source = header.slice(0, end.index)
      return /^(?:[^\s#][^\n]*?:(?:\s|$)|- |[\[{])/m.test(source) ||
        source.split('\n').every(line => /^\s*(?:#|$)/.test(line))
    }
    if (size >= input.length) return false
  }
}

class NoteParser extends Parser {
  createParse(...args: Parameters<Parser['createParse']>) {
    const [input, fragments, ranges] = args
    const hasHeader = hasFrontmatter(input)
    const parser = hasHeader ? metadata.parser : body.language.parser
    const reusable = fragments.filter(fragment => !!fragment.tree.topNode.getChild('Frontmatter') === hasHeader)
    return parser.startParse(input, reusable, ranges)
  }
}

export const markdownEditor = [
  textEditor,
  completeFence,
  propertySession,
  new LanguageSupport(new Language(body.language.data, new NoteParser(), [], 'markdown'), body.support),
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
  });
  view.focus();
}
