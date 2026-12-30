import { canEdit } from '@/lib/editor/helpers'
import { syntaxTree } from "@codemirror/language";
import { EditorState, RangeSet, StateField, type Range } from "@codemirror/state";
import { BlockWrapper, Decoration, EditorView, WidgetType } from "@codemirror/view";
import { selectedBlock, tableMouse, tableSelection } from "./table-selection";
import { pasteInTable, readTable, TableAdd, tableInput, tableKeys } from "./tables";

class CellBreak extends WidgetType {
  toDOM() {
    return document.createElement("br");
  }
}
class BlankCell extends WidgetType {
  constructor(readonly attrs: Record<string, string>) {
    super();
  }
  toDOM() {
    const span = document.createElement("span");
    for (const [key, value] of Object.entries(this.attrs))
      span.setAttribute(key, value);
    span.classList.add("md-empty-cell");
    return span;
  }
  ignoreEvent() {
    return false;
  }
}

const tableWrapper = BlockWrapper.create({ tagName: "div", attributes: { class: "md-table-editable" } });

function render(state: EditorState) {
  const wrappers: Range<BlockWrapper>[] = [];
  const cells: Range<Decoration>[] = [];
  const ranges: Range<Decoration>[] = [];
  const block = selectedBlock(state);
  // Only the outside edges of the selected rectangle get an outline.
  const edges = new Map<number, string>();
  block?.forEach((row, y) => {
    row.forEach((cell, x) => {
      const widths = [y === 0, x === row.length - 1, y === block.length - 1, x === 0];
      edges.set(cell.from, widths.map(edge => edge ? "1px" : "0").join(" "));
    });
  });
  const active = !block && canEdit(state);
  function inside(from: number, to: number, strict = false) {
    return (
      active &&
      state.selection.ranges.some((r) =>
        strict ? r.to > from && r.from < to : r.to >= from && r.from <= to,
      )
    );
  }
  function hide(from: number, to: number, widget?: WidgetType) {
    if (to > from) ranges.push(Decoration.replace({ widget }).range(from, to));
  }
  function line(at: number, cls: string) {
    ranges.push(
      Decoration.line({ class: cls }).range(state.doc.lineAt(at).from),
    );
  }
  const doc = state.doc;
  syntaxTree(state).iterate({
    enter(n) {
      const { name, from, to } = n;
      if (
        name === "HTMLTag" &&
        /^<br\s*\/?>$/i.test(doc.sliceString(from, to)) &&
        n.node.parent?.name === "TableCell"
      ) {
        hide(from, to, new CellBreak());
      }
      if (
        name === "Escape" &&
        doc.sliceString(from, to) === "\\|" &&
        n.node.parent?.name === "TableCell" &&
        !inside(from, to, true)
      )
        hide(from, from + 1);
      if (name === "Table") {
        const table = readTable(state, n.node);
        if (!table) return false;
        const { rows, separator } = table;
        hide(rows[0].to, doc.line(doc.lineAt(rows[0].from).number + 1).to);
        const controls = canEdit(state);
        wrappers.push(tableWrapper.range(table.from, table.to));
        for (const [i, row] of rows.entries()) {
          const last = i === rows.length - 1;
          line(
            row.from,
            "md-table-row" +
              (i === 0 ? " md-table-header" : "") +
              (inside(table.from, table.to) ? " md-table-active" : ""),
          );
          if (controls && i === 0)
            ranges.push(
              Decoration.widget({
                widget: new TableAdd("column"),
                side: -2,
              }).range(row.from),
            );
          if (controls && last)
            ranges.push(
              Decoration.widget({
                widget: new TableAdd("row"),
                side: -1,
              }).range(row.from),
            );
          let pos = row.from;
          for (const [col, cell] of row.cells.entries()) {
            const rule = separator[col].trim();
            const align = rule.endsWith(":")
              ? rule.startsWith(":")
                ? "center"
                : "right"
              : "left";
            const selected = inside(cell.start, cell.end);
            const outline = edges.get(cell.from);
            const attributes = {
              class: "md-table-cell" + (selected ? " md-cell-active" : ""),
              "aria-selected": String(!!outline),
              style: "text-align:" + align + (outline ? ";--selection-edges:" + outline : ""),
              "data-column": String(col),
              role: i === 0 ? "columnheader" : "cell",
            };
            // Never hide a space just typed under the caret. Otherwise the DOM
            // selection can land on the far side of the concealed separator.
            const caret = selected ? state.selection.main.head : cell.to;
            const start = Math.max(cell.start, Math.min(cell.from, caret) - 1);
            const end = Math.min(cell.end, Math.max(cell.to, caret) + 1);
            hide(pos, start);
            if (start === end)
              ranges.push(
                Decoration.widget({
                  widget: new BlankCell(attributes),
                  side: 1,
                }).range(start),
              );
            else
              cells.push(
                Decoration.mark({ attributes }).range(start, end),
              );
            pos = end;
          }
          hide(pos, row.to);
        }
      }
    },
  });
  // Keep syntax highlighting and remote cursors inside the cell boundary.
  const inner = Decoration.set(ranges, true);
  return {
    wrappers: RangeSet.of(wrappers),
    inner,
    atomic: inner.update({ filter: (_a, _b, d) => d.spec.widget instanceof CellBreak }),
    outer: Decoration.set(cells, true),
  };
}

function touchesTable(state: EditorState, wrappers: RangeSet<BlockWrapper>) {
  return state.selection.ranges.some(({ from, to }) => {
    const cursor = wrappers.iter(from);
    return cursor.value != null && cursor.from <= to;
  });
}

const field = StateField.define<ReturnType<typeof render>>({
  create: render,
  update(old, tr) {
    return tr.docChanged ||
      (tr.selection && (touchesTable(tr.startState, old.wrappers) || touchesTable(tr.state, old.wrappers))) ||
      canEdit(tr.startState) !== canEdit(tr.state) ||
      syntaxTree(tr.startState) !== syntaxTree(tr.state)
      ? render(tr.state) : old;
  },
  provide: (f) => [
    // The wrapper owns grid spacing and the last row's bottom border in both modes.
    EditorView.blockWrappers.of(view => view.state.field(f).wrappers),
    EditorView.decorations.from(f, (d) => d.inner),
    EditorView.outerDecorations.from(f, (d) => d.outer),
  ],
});

// Without a blank separator Markdown consumes the new paragraph as a table row.
const separateParagraph = EditorState.transactionFilter.of(tr => {
  if (!tr.docChanged || !(tr.isUserEvent("input.type") || tr.isUserEvent("input.paste"))) return tr;
  const state = tr.startState;
  if (!canEdit(state) || state.selection.ranges.length !== 1 || !state.selection.main.empty) return tr;
  const line = state.doc.lineAt(state.selection.main.head);
  if (line.number === 1 || line.text.trim() || !tr.changes.touchesRange(line.from, line.to)) return tr;
  const previous = state.doc.line(line.number - 1);
  const end = previous.to - Number(previous.text.endsWith("\r"));
  const table = state.field(field).wrappers.iter(end);
  if (!table.value || table.to !== end || !tr.newDoc.lineAt(line.from).text.trim()) return tr;
  return [tr, { changes: { from: line.from, insert: "\n" }, sequential: true }];
});

export const liveTables = [
  separateParagraph,
  field,
  tableSelection,
  tableKeys,
  tableMouse,
  tableInput,
  EditorView.clipboardInputFilter.of(pasteInTable),
  EditorView.atomicRanges.of(view => view.state.field(field).atomic),
];
