import { splitWikilink } from "@classy/contracts/link-target";
import { openFilePreview, openNotePreview } from "@/lib/files/viewer";
import {
  Decoration,
  EditorView,
  keymap,
  ViewPlugin,
  type ViewUpdate,
} from "@codemirror/view";
import {
  EditorSelection,
  EditorState,
  Prec,
  RangeSetBuilder,
  StateEffect,
  StateField,
  type Transaction,
  type Extension,
} from "@codemirror/state";
import { suggestionMenu } from "./suggestion-menu";

import { canEdit, isBlockedContext, modulo } from "@/lib/editor/helpers";
import {
  formatHeadingLink, formatInternalLink, resolveEditorLink,
  type WikilinkTarget as Target, type LinkFormatOptions,
} from "@/lib/editor/link-format";
import {
  canHighlightFirst, headingShortcut, headingSuggestion, isNoteQuery, linkAction, linkSuggestions,
  suggestionDestination, type LinkSuggestion,
} from "./link-suggestions";
import { previewFilesChanged } from "./property-files";
import { requestHeadings, searchHeadings, type HeadingChoice, type HeadingSearch, type HeadingSource } from "./heading-search";
import { hasPrimaryModifier } from "@/lib/editor/modifiers";
import { workspacePreview, previewHover } from "@/lib/editor/preview-tooltip";

type Match = {
  openFrom: number;
  queryFrom: number;
  queryTo: number;
  closeFrom: number | null;
};

type MenuState = {
  match: Match;
  selected: number;
  choices: LinkSuggestion[];
  browsing?: boolean;
  search?: HeadingSearch;
  empty?: string;
  loading?: boolean;
};

const browseHeadings = StateEffect.define<boolean>();
const loaded = StateEffect.define<{ search: HeadingSearch; choices: HeadingChoice[]; error?: string }>();

const maxOptions = 8;
const recentEditWindow = 1_000;
const { closeMenu, moveSelection, extension } = suggestionMenu<MenuState>("wikilink");

type WikilinkOptions = {
  livePreview?: boolean;
  previews: { files: boolean; notes: boolean };
  linkFormat: LinkFormatOptions;
  headings?: HeadingSource;
};

export function wikilinkExtension(
  getTargets: () => Target[],
  options: WikilinkOptions = {
    previews: { files: true, notes: true },
    linkFormat: {
      path: "absolute",
      syntax: "wikilink",
    },
  },
): Extension {
  let recentEdit: { openFrom: number; until: number } | undefined;
  const menuField = StateField.define<MenuState | null>({
    create() {
      return null;
    },
    update(value, tr) {
      if (!canEdit(tr.state)) return null;
      let move = 0;
      let browse: boolean | undefined;

      for (const effect of tr.effects) {
        if (effect.is(closeMenu)) return null;
        if (effect.is(browseHeadings)) browse = effect.value;
        if (effect.is(loaded) && value?.search === effect.value.search && !tr.docChanged) {
          return { ...value, choices: effect.value.choices.slice(0, maxOptions).map(headingSuggestion), search: undefined,
            loading: false, empty: effect.value.error ?? "No matching headings" };
        }
        if (effect.is(moveSelection)) move += effect.value;
      }

      if (move && value) {
        const count = value.choices.length;
        const start = value.selected < 0 && move < 0 ? 0 : value.selected;
        return count ? { ...value, selected: modulo(start + move, count) } : value;
      }
      if (browse == null && !tr.docChanged && !tr.selection && !(value && tr.effects.some(e => e.is(previewFilesChanged)))) return value;
      const match = readMatch(tr.state);
      if (!match || (options.livePreview && match.closeFrom != null)) return null;

      if (wikilinkBodyChanged(tr, match)) {
        recentEdit = { openFrom: match.openFrom, until: Date.now() + recentEditWindow };
      }
      const editing = recentEdit?.openFrom === match.openFrom && Date.now() < recentEdit.until;
      if (!value && !editing && tr.state.doc.sliceString(match.queryFrom, match.queryTo).trim()) return null;

      const query = getQuery(tr.state, match);
      const targets = getTargets();
      const folder = options.linkFormat.currentFolderPath;
      const search = searchHeadings(query, tr.state.doc, targets, folder, options.headings);
      if (!search) {
        const wasBrowsing = value?.browsing && tr.changes.mapPos(value.match.openFrom) === match.openFrom;
        const browsing = isNoteQuery(query) && (browse ?? !!wasBrowsing);
        const choices = linkSuggestions(targets, query, { limit: maxOptions, source: options.headings, folder, browsing });
        return { match, selected: canHighlightFirst(choices, query) ? 0 : -1, browsing, choices };
      }
      return {
        match, selected: 0, choices: search.load ? [] : search.items.slice(0, maxOptions).map(headingSuggestion), search,
        loading: !!search.load, empty: search.load ? "Loading headings…" : "No matching headings",
      };
    },
  });

  return [
    ...(options.livePreview ? [] : [decorations]),
    ViewPlugin.define(view => {
      let cancel: (() => void) | undefined;
      return {
        update({ state, startState }) {
          const search = state.field(menuField)?.search;
          if (search === startState.field(menuField, false)?.search) return;
          cancel?.();
          cancel = search && requestHeadings(search, (choices, error) => {
            view.dispatch({ effects: loaded.of({ search, choices, error }) });
          });
        },
        destroy() { cancel?.(); },
      };
    }),
    Prec.highest(keymap.of([
      { key: "#", run(view) {
        const menu = view.state.field(menuField);
        if (!menu || !canEdit(view.state)) return false;
        const query = headingShortcut(menu.choices[menu.selected], getQuery(view.state, menu.match), getTargets(), options.linkFormat);
        return query ? setQuery(view, menu.match, query) : false;
      } },
      { key: "Escape", run(view) {
        if (!view.state.field(menuField)?.browsing) return false;
        view.dispatch({ effects: browseHeadings.of(false) });
        return true;
      } },
    ])),
    extension({
      field: menuField,
      position: menu => menu.match.queryFrom,
      items: (_, menu) => menu.choices,
      apply: (view, menu, index) => applyOption(view, menu, getTargets(), options.linkFormat, index),
    }),
    ...(options.previews.files || options.previews.notes
      ? [
          previewHover(
            (view, pos) => {
              if (view.state.field(menuField, false)) return null;

              const match = getHoverMatch(view, pos);
              return match ? workspacePreview(match, getTargets(), options.linkFormat.currentFolderPath, options.previews, options.headings?.noteId) : null;
            },
          ),
        ]
      : []),
    EditorView.domEventHandlers({
      mousedown(event, view) {
        if (!hasPrimaryModifier(event)) return false;

        const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
        if (pos == null) return false;

        const match = getHoverMatch(view, pos);
        if (!match) return false;

        const target = resolveEditorLink(getTargets(), match.label, options.linkFormat.currentFolderPath, options.headings?.noteId);
        if (!target) return false;

        if (target.kind === "file") {
          openFilePreview(target.id);
        } else {
          openNotePreview(target.url);
        }
        event.preventDefault();
        return true;
      },
    }),
  ];
}

const decorations = ViewPlugin.fromClass(
  class {
    decorations;

    constructor(view: EditorView) {
      this.decorations = buildDecorations(view);
    }

    update(update: ViewUpdate) {
      if (update.docChanged || update.viewportChanged || update.selectionSet) {
        this.decorations = buildDecorations(update.view);
      }
    }
  },
  { decorations: (value) => value.decorations },
);

function linkStart(text: string, brackets: number) {
  if (text[brackets - 1] !== "!") return brackets;
  let start = brackets - 1;
  while (text[start - 1] === "\\") start--;
  return (brackets - 1 - start) % 2 === 0 ? brackets - 1 : brackets;
}

function buildDecorations(view: EditorView) {
  const builder = new RangeSetBuilder<Decoration>();

  for (const { from, to } of view.visibleRanges) {
    const text = view.state.doc.sliceString(from, to);
    let offset = 0;

    while (offset < text.length) {
      const openIndex = text.indexOf("[[", offset);
      if (openIndex === -1) break;

      const absoluteOpen = from + openIndex;
      const line = view.state.doc.lineAt(absoluteOpen);
      const searchEnd = Math.min(line.to, to);
      const segment = view.state.doc.sliceString(absoluteOpen, searchEnd);
      const closeIndex = segment.indexOf("]]", 2);
      const innerStart = absoluteOpen + 2;
      const innerEnd =
        closeIndex === -1
          ? absoluteOpen + segment.length
          : absoluteOpen + closeIndex;

      builder.add(
        from + linkStart(text, openIndex),
        absoluteOpen + 2,
        Decoration.mark({ class: "cm-wikilink-bracket tok-meta" }),
      );
      if (innerEnd > innerStart)
        builder.add(
          innerStart,
          innerEnd,
          Decoration.mark({ class: "cm-wikilink-target" }),
        );
      if (closeIndex !== -1) {
        const closeFrom = absoluteOpen + closeIndex;
        builder.add(
          closeFrom,
          closeFrom + 2,
          Decoration.mark({ class: "cm-wikilink-bracket tok-meta" }),
        );
      }

      offset = closeIndex === -1 ? openIndex + segment.length : openIndex + closeIndex + 2;
    }
  }

  return builder.finish();
}

function readMatch(state: EditorState): Match | null {
  const selection = state.selection.main;
  if (!selection.empty || isBlockedContext(state, selection.from)) return null;

  const line = state.doc.lineAt(selection.from);
  const before = state.doc.sliceString(line.from, selection.from);
  const openIndex = before.lastIndexOf("[[");
  if (openIndex === -1 || before.lastIndexOf("]]") > openIndex) return null;

  const openFrom = line.from + linkStart(before, openIndex);
  const queryFrom = line.from + openIndex + 2;
  const query = state.doc.sliceString(queryFrom, selection.from);
  if (/[\[\]\r\n|]/.test(query)) return null;

  // Only reuse a closing pair and alias from this link. Another opening
  // bracket ends the match, even when the next link is on the same line.
  const rest = /^([^\[\]\r\n]*)\]\]/.exec(state.doc.sliceString(selection.from, line.to))?.[1];
  const closeFrom = rest == null ? null : selection.from + rest.length;
  const queryTo = rest == null ? selection.from : queryFrom + splitWikilink(query + rest).target.length;

  return {
    openFrom,
    queryFrom,
    queryTo,
    closeFrom,
  };
}

function getQuery(state: EditorState, match: Match) {
  return state.doc
    .sliceString(match.queryFrom, state.selection.main.from)
    .trim();
}

function wikilinkBodyChanged(tr: Transaction, match: Match) {
  if (!tr.docChanged) return false;

  let changed = false;
  tr.changes.iterChangedRanges((_fromA, _toA, fromB, toB) => {
    if (fromB <= match.queryTo && toB >= match.queryFrom) changed = true;
  });

  return changed;
}

function getHoverMatch(view: EditorView, pos: number) {
  const line = view.state.doc.lineAt(pos);
  const text = line.text;
  let offset = 0;

  while (offset < text.length) {
    const openIndex = text.indexOf("[[", offset);
    if (openIndex === -1) break;

    const closeIndex = text.indexOf("]]", openIndex + 2);
    const start = linkStart(text, openIndex);
    const from = line.from + start;
    const to = closeIndex === -1 ? line.to : line.from + closeIndex + 2;

    if (pos >= from && pos <= to) {
      const label = text
        .slice(openIndex + 2, closeIndex === -1 ? text.length : closeIndex)
        .trim();
      return label ? { from, isEmbed: start < openIndex, label, to } : null;
    }

    offset = closeIndex === -1 ? text.length : closeIndex + 2;
  }

  return null;
}

function setQuery(view: EditorView, { queryFrom: from, queryTo: to }: Match, insert: string) {
  view.dispatch({
    changes: { from, to, insert },
    selection: EditorSelection.cursor(from + insert.length),
    scrollIntoView: true,
    userEvent: "input.complete",
  });
  return true;
}

function applyOption(
  view: EditorView,
  menu: MenuState,
  targets: Target[],
  linkFormat: LinkFormatOptions,
  explicitIndex = menu.selected,
) {
  const item = menu.choices[explicitIndex];
  if (!item) return !!menu.loading || !!menu.browsing;
  const option = linkAction(item, targets, linkFormat);
  if (option.kind === "browse") {
    view.dispatch({ effects: browseHeadings.of(option.browsing) });
    return true;
  }
  if (option.kind === "query") return setQuery(view, menu.match, option.query);
  if (option.kind === "url") return false;

  const { openFrom: from, closeFrom, queryTo } = menu.match;
  const explicitEmbed = view.state.sliceDoc(from, from + 1) === "!";
  let link: string;
  if (closeFrom != null) {
    // Editing an existing wikilink in Markdown mode preserves its syntax and alias.
    const format: LinkFormatOptions = { ...linkFormat, syntax: "wikilink" };
    const path = suggestionDestination(option, targets, format);
    link = "[[" + path + view.state.sliceDoc(queryTo, closeFrom) + "]]";
  } else {
    link = option.kind === "heading"
      ? formatHeadingLink(option.choice, targets, linkFormat)
      : formatInternalLink(option.target, targets, linkFormat);
  }
  const insert = explicitEmbed && !link.startsWith("!") ? "!" + link : link;
  const to = closeFrom == null ? view.state.selection.main.from : closeFrom + 2;

  view.dispatch({
    changes: { from, to, insert },
    selection: EditorSelection.cursor(from + insert.length),
    scrollIntoView: true,
    userEvent: "input.complete",
    effects: closeMenu.of(null),
  });

  return true;
}
