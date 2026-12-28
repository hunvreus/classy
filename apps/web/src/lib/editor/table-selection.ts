import { cellChange, copiedCells, pasteGrid, replaceCells } from "./table-clipboard";
import {
  EditorSelection,
  EditorState,
  Prec,
  type TransactionSpec,
} from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import {
  escapeCell,
  pointedCell,
  tablePosition,
  type TablePosition,
} from "./tables";

type Address = Pick<TablePosition, "row" | "col">;

// Each cell owns a range, including a cursor for an empty value. No range
// includes the separating pipes, header rule or surrounding whitespace.
export function selectCells(start: TablePosition, end: Address) {
  const ranges = [];
  let main = 0;
  for (
    let r = Math.min(start.row, end.row);
    r <= Math.max(start.row, end.row);
    r++
  ) {
    for (
      let c = Math.min(start.col, end.col);
      c <= Math.max(start.col, end.col);
      c++
    ) {
      if (r === end.row && c === end.col) main = ranges.length;
      const cell = start.table.rows[r].cells[c];
      ranges.push(EditorSelection.range(cell.from, cell.to));
    }
  }
  return EditorSelection.create(ranges, main);
}

export function selectAxis(at: TablePosition, axis: "row" | "column") {
  return axis === "row"
    ? selectCells(
        { ...at, col: 0 },
        { row: at.row, col: at.table.separator.length - 1 },
      )
    : selectCells(
        { ...at, row: 0 },
        { row: at.table.rows.length - 1, col: at.col },
      );
}

function cellOffset(at: TablePosition, pos: number) {
  const cell = at.table.rows[at.row].cells[at.col];
  return Math.max(cell.from, Math.min(cell.to, pos));
}

export const tableMouse = EditorView.mouseSelectionStyle.of((view, event) => {
  if (
    event.button !== 0 ||
    event.detail !== 1 ||
    (!event.shiftKey && (event.ctrlKey || event.metaKey)) ||
    (event.target instanceof Element && event.target.closest("button"))
  )
    return null;
  const down = pointedCell(view, event.target);
  if (!down) return null;
  const pos = (e: MouseEvent) =>
    view.posAtCoords({ x: e.clientX, y: e.clientY }, false);
  const anchor = event.shiftKey
    ? tableAnchor(view.state)
    : cellOffset(down, pos(event));
  if (anchor === null) return null;
  const start = event.shiftKey ? tablePosition(view.state, anchor) : down;
  if (!start || start.table.from !== down.table.from) return null;
  const doc = view.state.doc;
  let last = EditorSelection.single(anchor);
  return {
    update() {},
    get(e) {
      if (view.state.doc !== doc) return view.state.selection;
      const target = view.contentDOM.ownerDocument.elementFromPoint(
        e.clientX,
        e.clientY,
      );
      const end = pointedCell(view, target);
      // Crossing a grid line or dragging past the edge must never expand
      // the selection into an unrelated paragraph or another table.
      if (!end || end.table.from !== start.table.from) return last;
      last =
        start.row === end.row && start.col === end.col
          ? EditorSelection.single(anchor, cellOffset(end, pos(e)))
          : selectCells(start, end);
      return last;
    },
  };
});

export function selectedBlock(state: EditorState) {
  const { ranges } = state.selection;
  if (ranges.length < 2) return null;
  const first = tablePosition(state, ranges[0].from);
  const last = tablePosition(state, ranges[ranges.length - 1].from);
  if (!first || !last || first.table.from !== last.table.from) return null;
  const width = last.col - first.col + 1;
  if (width < 1 || ranges.length !== width * (last.row - first.row + 1))
    return null;
  const rows = first.table.rows
    .slice(first.row, last.row + 1)
    .map((r) => r.cells.slice(first.col, last.col + 1));
  if (
    !ranges.every(({ from, to }, i) => {
      const cell = rows[Math.floor(i / width)][i % width];
      return cell.from === from && cell.to === to;
    })
  )
    return null;
  return rows;
}


// The main range is the moving corner, including after a mouse drag.
// Recover the opposite corner so reversing direction shrinks the rectangle.
function tableAnchor(state: EditorState) {
  const { main, mainIndex, ranges } = state.selection;
  if (ranges.length === 1) return main.anchor;
  if (!selectedBlock(state)) return null;
  return ranges[ranges.length - 1 - mainIndex].from;
}

export function extendCells(state: EditorState, dx: number, dy: number) {
  const { main, ranges } = state.selection;
  const at = tablePosition(state);
  if (!at) return null;
  const { table, row, col } = at;
  const cell = table.rows[row].cells[col];
  let anchor = at;
  if (ranges.length > 1) {
    const pos = tableAnchor(state);
    if (pos === null) return null;
    anchor = tablePosition(state, pos)!;
  } else {
    if (main.from < cell.start || main.to > cell.end) return null;
    // Keep normal character selection until the caret reaches the cell edge.
    const full = main.from === cell.from && main.to === cell.to;
    if (!full && ((dx < 0 && main.head > cell.from) || (dx > 0 && main.head < cell.to)))
      return null;
  }
  const end = { row: row + dy, col: col + dx };
  if (!table.rows[end.row]?.cells[end.col]) return state.selection;
  return selectCells(anchor, end);
}

function cellSelection(state: EditorState, key: string) {
  const { main, ranges } = state.selection;
  if (ranges.length !== 1) return null;
  const at = tablePosition(state);
  if (!at) return null;
  const cell = at.table.rows[at.row].cells[at.col];
  if (main.from < cell.start || main.to > cell.end) return null;
  if (key === "Mod-a") {
    if (main.from === cell.from && main.to === cell.to) return null;
    return EditorSelection.single(cell.from, cell.to);
  }
  const start = key === "Shift-Home" || key === "Mod-Shift-ArrowLeft";
  return EditorSelection.single(cellOffset(at, main.anchor), start ? cell.from : cell.to);
}

function selectWith(key: string, select: (state: EditorState, key: string) => EditorSelection | null) {
  return {
    key,
    run(view: EditorView) {
      const selection = select(view.state, key);
      if (!selection) return false;
      view.dispatch({ selection, scrollIntoView: true, userEvent: "select" });
      return true;
    },
  };
}

const selectionKeys = Prec.highest(keymap.of([
  selectWith("Shift-ArrowLeft", state => extendCells(state, -1, 0)),
  selectWith("Shift-ArrowRight", state => extendCells(state, 1, 0)),
  selectWith("Shift-ArrowUp", state => extendCells(state, 0, -1)),
  selectWith("Shift-ArrowDown", state => extendCells(state, 0, 1)),
  ...["Mod-a", "Shift-Home", "Shift-End", "Mod-Shift-ArrowLeft", "Mod-Shift-ArrowRight"]
    .map(key => selectWith(key, cellSelection)),
]));

// Native word/line deletion can cross concealed delimiters. Limit a deletion
// originating in one cell to its value, including cuts and the last character.
const protectCell = EditorState.transactionFilter.of(tr => {
  const state = tr.startState;
  if (!tr.isUserEvent("delete") || state.selection.ranges.length !== 1 || !tr.docChanged) return tr;
  const at = tablePosition(state);
  if (!at) return tr;
  const cell = at.table.rows[at.row].cells[at.col];
  const { main } = state.selection;
  if (main.from < cell.start || main.to > cell.end) return tr;
  const edits: { from: number; to: number; inserted: number }[] = [];
  tr.changes.iterChangedRanges((from, to, a, b) => {
    edits.push({ from, to, inserted: b - a });
  });
  if (edits.length !== 1 || edits[0].inserted) return tr;
  const [edit] = edits;
  if (edit.from >= cell.from && edit.to <= cell.to &&
      (edit.from !== cell.from || edit.to !== cell.to)) return tr;
  const from = Math.max(cell.from, edit.from);
  const to = Math.min(cell.to, edit.to);
  if (from >= to) return [];
  const change = from === cell.from && to === cell.to
    ? cellChange(state, cell, "")
    : { from, to, insert: "", anchor: from };
  if (from === edit.from && to === edit.to && !change.insert) return tr;
  return { changes: change, selection: { anchor: change.anchor }, userEvent: "delete.selection" };
});

function replaceActive(
  state: EditorState,
  text: string,
  userEvent: string,
): TransactionSpec {
  const { from, to } = state.selection.main;
  const insert = escapeCell(text);
  return {
    changes: { from, to, insert },
    selection: { anchor: from + insert.length },
    userEvent,
  };
}

function copy(event: ClipboardEvent, view: EditorView) {
  const block = selectedBlock(view.state);
  if (!block || !event.clipboardData) return false;
  const text = copiedCells(view.state, block);
  event.clipboardData.setData("text/plain", text);
  event.clipboardData.setData("text/tab-separated-values", text);
  if (event.type === "cut" && !view.state.readOnly)
    view.dispatch(replaceCells(view.state, block)!);
  return true;
}

const clipboard = EditorView.domEventHandlers({
  copy,
  cut: copy,
  paste(event, view) {
    const data = event.clipboardData;
    if (!data || data.files.length) return false;
    const tsv = data.types.includes("text/tab-separated-values");
    const text = data.getData(tsv ? "text/tab-separated-values" : "text/plain");
    if (!text) return false;
    const format = tsv ? "tsv" : /<table[\s>]/i.test(data.getData("text/html")) ? "spreadsheet" : "text";
    const spec = pasteGrid(view.state, selectedBlock(view.state), text, format);
    if (!spec) return false;
    view.dispatch(spec);
    return true;
  },
});

function clearCells(view: EditorView) {
  const block = selectedBlock(view.state);
  if (!block || view.state.readOnly) return false;
  view.dispatch(replaceCells(view.state, block)!);
  return true;
}

export const tableSelection = [
  EditorState.allowMultipleSelections.of(true),
  EditorView.clickAddsSelectionRange.of(() => false),
  clipboard,
  selectionKeys,
  protectCell,
  EditorView.inputHandler.of((view, _from, _to, text) => {
    if (!text || view.state.readOnly || !selectedBlock(view.state))
      return false;
    view.dispatch(replaceActive(view.state, text, "input.type"));
    return true;
  }),
  // CodeMirror's normal cursor commands can turn a rectangle into several
  // independent carets. Only a rectangle has visible secondary ranges here.
  EditorState.transactionFilter.of((tr) => {
    if (tr.newSelection.ranges.length < 2 || selectedBlock(tr.state)) return tr;
    return [tr, { selection: tr.newSelection.asSingle(), sequential: true }];
  }),
  Prec.high(
    keymap.of([
      ...["Backspace", "Delete", "Mod-Backspace", "Mod-Delete"].map(key => ({ key, run: clearCells })),
      ...[
        "Escape",
        "Enter",
        "Tab",
        "Shift-Tab",
        "ArrowLeft",
        "ArrowRight",
        "ArrowUp",
        "ArrowDown",
      ].map((key) => ({
        key,
        run(view: EditorView) {
          if (!selectedBlock(view.state)) return false;
          view.dispatch({
            selection: { anchor: view.state.selection.main.to },
          });
          return true;
        },
      })),
    ]),
  ),
];
