import { shortcuts } from './shortcuts'
import { ensureSyntaxTree, syntaxTree, syntaxTreeAvailable } from "@codemirror/language";
import {
  Prec,
  Text,
  type EditorState,
  type Line,
  type TransactionSpec,
} from "@codemirror/state";
import { EditorView, keymap, WidgetType } from "@codemirror/view";
import { Plus } from "@/components/icons";
import { editorIcon } from "./icon";

type SyntaxNode = ReturnType<typeof syntaxTree>["topNode"];

export const emptyTable = "|  |  |\n| --- | --- |\n|  |  |";

type Cell = { start: number; end: number; from: number; to: number };
type Row = { from: number; to: number; cells: Cell[] };
type Table = { from: number; to: number; rows: Row[]; separator: string[] };
export type TablePosition = { table: Table; row: number; col: number };

// Lezer omits blank TableCell nodes. Its delimiters still distinguish empty
// cells from escaped pipes, including when the outer pipes are optional.
function readRow(state: EditorState, node: SyntaxNode): Row | null {
  const line = state.doc.lineAt(node.from);
  const to = lineEnd(line);
  if (line.from !== node.from || (line.to !== node.to && to !== node.to)) return null;
  const edges = node.getChildren("TableDelimiter").map((n) => n.from);
  if (edges[0] !== line.from) edges.unshift(line.from - 1);
  if (edges.at(-1) !== to - 1) edges.push(to);
  const cells = edges.slice(1).map((end, i) => {
    const start = edges[i] + 1;
    const raw = state.doc.sliceString(start, end);
    const from =
      start +
      (raw.trim()
        ? raw.length - raw.trimStart().length
        : Math.floor(raw.length / 2));
    return { start, end, from, to: from + raw.trim().length };
  });
  return { from: line.from, to, cells };
}

export function readTable(state: EditorState, node: SyntaxNode): Table | null {
  const header = node.getChild("TableHeader"),
    rule = node.getChild("TableDelimiter");
  if (!header || !rule || node.parent?.name !== "Document") return null;
  const separator = state.doc
    .sliceString(rule.from, rule.to)
    .replace(/^\||\|$/g, "")
    .split("|");
  if (!separator.every((s) => /^\s*:?-+:?\s*$/.test(s))) return null;
  const rows: Row[] = [];
  for (const n of [header, ...node.getChildren("TableRow")]) {
    const row = readRow(state, n);
    if (!row || row.cells.length !== separator.length) return null;
    rows.push(row);
  }
  const to = node.to - Number(state.sliceDoc(node.to - 1, node.to) === "\r");
  return { from: node.from, to, rows, separator };
}

export function tablePosition(
  state: EditorState,
  pos = state.selection.main.head,
  tree = syntaxTree(state),
): TablePosition | null {
  const line = state.doc.lineAt(pos);
  let node: SyntaxNode | null = tree.resolve(line.from, 1);
  while (node && node.name !== "Table") node = node.parent;
  const table = node && readTable(state, node);
  if (!table) return null;
  const row = table.rows.findIndex((r) => r.from === line.from);
  if (row < 0) return null;
  const cells = table.rows[row].cells;
  const col = cells.findIndex((c) => pos <= c.end);
  return { table, row, col: col < 0 ? cells.length - 1 : col };
}

export type TableAction =
  | "Insert row above"
  | "Insert row below"
  | "Delete row"
  | "Move row up"
  | "Move row down"
  | "Insert column left"
  | "Insert column right"
  | "Delete column"
  | "Move column left"
  | "Move column right"
  | "Align left"
  | "Align center"
  | "Align right"
  | "Sort ascending"
  | "Sort descending";

export function allowed(
  { table, row, col }: TablePosition,
  action: TableAction,
) {
  switch (action) {
    case "Insert row above":
    case "Delete row":
      return row > 0;
    case "Move row up":
      return row > 1;
    case "Move row down":
      return row > 0 && row < table.rows.length - 1;
    case "Move column left":
      return col > 0;
    case "Move column right":
      return col < table.separator.length - 1;
    case "Delete column":
      return table.separator.length > 1;
    case "Sort ascending":
    case "Sort descending":
      return table.rows.length > 2;
    default:
      return true;
  }
}

// A structural edit is one undo step. Keep untouched cell text (including
// whitespace, Markdown and escaped pipes) and the document's line endings.
export function tableEdit(
  state: EditorState,
  at: TablePosition,
  action: TableAction,
): TransactionSpec | null {
  if (state.readOnly || !allowed(at, action)) return null;
  let { row, col } = at;
  const { table } = at;
  // Appending via Tab or Enter should not replace all the existing rows.
  if (action === "Insert row below" && row === table.rows.length - 1) {
    const blank = "|" + "  |".repeat(table.separator.length);
    return {
      changes: { from: table.to, insert: Text.of(["", blank]) },
      selection: { anchor: table.to + 3 + 3 * col },
      scrollIntoView: true,
      userEvent: "input.table",
    };
  }
  const rule = [...table.separator];
  const rows = table.rows.map((r) =>
    r.cells.map((c) => state.doc.sliceString(c.start, c.end)),
  );
  const first = state.doc.lineAt(table.from).number;
  const source = new Map(
    [rows[0], rule, ...rows.slice(1)].map(
      (cells, i) =>
        [
          cells,
          { content: cells.join("|"), line: state.doc.line(first + i).text.replace(/\r$/, "") },
        ] as const,
    ),
  );
  const swap = (values: string[][] | string[], a: number, b: number) => {
    [values[a], values[b]] = [values[b], values[a]];
  };
  switch (action) {
    case "Insert row above":
    case "Insert row below":
      if (action === "Insert row below") row++;
      rows.splice(
        row,
        0,
        rule.map(() => "  "),
      );
      break;
    case "Delete row":
      rows.splice(row, 1);
      row = Math.min(row, rows.length - 1);
      break;
    case "Move row up":
    case "Move row down": {
      const next = row + (action === "Move row up" ? -1 : 1);
      swap(rows, row, next);
      row = next;
      break;
    }
    case "Insert column left":
    case "Insert column right":
      if (action === "Insert column right") col++;
      for (const cells of rows) cells.splice(col, 0, "  ");
      rule.splice(col, 0, " --- ");
      break;
    case "Delete column":
      for (const cells of [...rows, rule]) cells.splice(col, 1);
      col = Math.min(col, rule.length - 1);
      break;
    case "Move column left":
    case "Move column right": {
      const next = col + (action === "Move column left" ? -1 : 1);
      for (const cells of [...rows, rule]) swap(cells, col, next);
      col = next;
      break;
    }
    case "Align left":
    case "Align center":
    case "Align right":
      rule[col] =
        action === "Align left"
          ? " :--- "
          : action === "Align center"
            ? " :---: "
            : " ---: ";
      break;
    case "Sort ascending":
    case "Sort descending": {
      const original = rows[row];
      const body = rows.slice(1);
      const byName = new Intl.Collator(undefined, {
        numeric: true,
        sensitivity: "base",
      });
      const direction = action === "Sort ascending" ? 1 : -1;
      body.sort(
        (a, b) => direction * byName.compare(a[col].trim(), b[col].trim()),
      );
      body.forEach((cells, i) => {
        rows[i + 1] = cells;
      });
      row = rows.indexOf(original);
      break;
    }
  }
  // Row edits keep the original outer-pipe convention on existing lines.
  const lines = [rows[0], rule, ...rows.slice(1)].map((cells) => {
    const previous = source.get(cells);
    const content = cells.join("|");
    return previous && previous.content === content
      ? previous.line
      : "|" + content + "|";
  });
  const offset = lines
    .slice(0, row ? row + 1 : 0)
    .reduce((n, line) => n + line.length + 1, 0);
  const leading = Number(lines[row ? row + 1 : 0].startsWith("|"));
  const before = rows[row]
    .slice(0, col)
    .reduce((n, s) => n + s.length + 1, leading);
  const value = rows[row][col];
  const anchor =
    table.from +
    offset +
    before +
    (value.trimEnd().length || Math.floor(value.length / 2));
  const insert = Text.of(lines);
  return {
    changes: { from: table.from, to: table.to, insert },
    selection: { anchor },
    scrollIntoView: true,
    userEvent: "input.table",
  };
}

function jump(anchor: number): TransactionSpec {
  return { selection: { anchor }, scrollIntoView: true, userEvent: "select" };
}

function lineEnd(line: Line) {
  return line.to - Number(line.text.endsWith("\r"));
}

function deleteBeforeTable(state: EditorState, key: string): TransactionSpec | null {
  const { head, empty } = state.selection.main;
  if (!empty || (key !== "Delete" && key !== "Backspace")) return null;
  const { doc } = state;
  const line = doc.lineAt(head);
  if (line.number === doc.lines) return null;
  const blank = !line.text.trim();
  if (key === "Delete" && head < lineEnd(line)) return null;
  // End can put the caret after the hidden carriage return on Windows.
  if (key === "Backspace" && (!blank || (head !== line.from && lineEnd(line) !== line.from))) return null;

  // Delete can remove the separator from either the paragraph or the blank line.
  const next = doc.line(line.number + 1);
  const header = !blank && !next.text.trim() && next.number < doc.lines
    ? doc.line(next.number + 1) : next;
  if (!header.text.includes("|") || header.number === doc.lines) return null;
  // CodeMirror can yield before parsing the delimiter when the editor first opens.
  const delimiter = doc.line(header.number + 1);
  const tree = syntaxTreeAvailable(state, delimiter.to)
    ? syntaxTree(state)
    : ensureSyntaxTree(state, delimiter.to, 20) ?? syntaxTree(state);
  const target = tablePosition(state, header.from, tree);
  if (!target || target.row !== 0) return null;
  const first = target.table.rows[0].cells[0].from;
  if (!blank) return jump(first);

  const previous = line.number > 1 ? doc.line(line.number - 1) : null;
  if (previous?.text.trim()) return jump(key === "Backspace" ? lineEnd(previous) : first);
  if (key === "Backspace") return null;
  // Remove an excess line without crossing the hidden opening pipe.
  return {
    changes: { from: line.from, to: next.from },
    selection: { anchor: previous ? lineEnd(previous) : first - next.from },
    userEvent: "delete.forward",
  };
}

export function tableKey(
  state: EditorState,
  key: string,
): TransactionSpec | null {
  if (state.readOnly || state.selection.ranges.length !== 1) return null;
  const at = tablePosition(state);
  if (!at) return deleteBeforeTable(state, key);
  const { table, row, col } = at,
    rows = table.rows;
  const cell = rows[row].cells[col],
    selection = state.selection.main;
  // Page navigation can land on the invisible outer pipe.
  if (selection.from < cell.start || selection.to > cell.end) {
    if (!selection.empty || !["Home", "End", "Mod-ArrowLeft", "Mod-ArrowRight"].includes(key)) return null;
  }
  const prev = rows[row].cells[col - 1] ?? rows[row - 1]?.cells.at(-1);
  const next = rows[row].cells[col + 1] ?? rows[row + 1]?.cells[0];
  const append = () => tableEdit(state, at, "Insert row below");
  switch (key) {
    case "Tab":
      return next
        ? jump(next.to)
        : tableEdit(state, { ...at, col: 0 }, "Insert row below");
    case "Shift-Tab":
      return prev ? jump(prev.to) : jump(cell.from);
    case "Enter":
      return rows[row + 1] ? jump(rows[row + 1].cells[col].to) : append();
    case "Shift-Enter":
      return state.replaceSelection("<br>");
    case shortcuts.exit.key: {
      // Move to a paragraph outside the table even at the end of a note.
      const after = state.doc.sliceString(table.to, table.to + 8);
      const breaks = after.match(/^(?:\r?\n)*/)?.[0] ?? "";
      const existing = breaks.split("\n").length - 1;
      // Leave a blank line on both sides if another block follows.
      const needed = state.doc.length === table.to + breaks.length ? 2 : 4;
      if (existing >= needed) return jump(state.doc.line(state.doc.lineAt(table.to).number + 2).from);
      return {
        changes: {
          from: table.to,
          insert: Text.of(Array(needed - existing + 1).fill("")),
        },
        selection: { anchor: table.to + 2 },
        scrollIntoView: true,
      };
    }
  }
  if (!selection.empty) return null;
  const pos = selection.head;
  switch (key) {
    case "Home":
    case "Mod-ArrowLeft":
      return jump(cell.from);
    case "End":
    case "Mod-ArrowRight":
      return jump(cell.to);
    case "ArrowUp":
      return row ? jump(rows[row - 1].cells[col].to) : null;
    case "ArrowDown":
      return rows[row + 1] ? jump(rows[row + 1].cells[col].to) : null;
    case "ArrowLeft":
      return pos <= cell.from && prev ? jump(prev.to) : null;
    case "ArrowRight":
      return pos >= cell.to && next ? jump(next.from) : null;
    case "Backspace":
      return pos <= cell.from ? jump(cell.from) : null;
    case "Delete":
      return pos >= cell.to ? jump(cell.to) : null;
  }
  return null;
}

export const tableKeys = Prec.high(
  keymap.of(
    [
      "Tab",
      "Shift-Tab",
      "Enter",
      "Shift-Enter",
      shortcuts.exit.key,
      "Home",
      "End",
      "Mod-ArrowLeft",
      "Mod-ArrowRight",
      "ArrowUp",
      "ArrowDown",
      "ArrowLeft",
      "ArrowRight",
      "Backspace",
      "Delete",
    ].map((key) => ({
      key,
      run(view) {
        const spec = tableKey(view.state, key);
        if (!spec) return false;
        view.dispatch(spec);
        return true;
      },
    })),
  ),
);

export const tableInput = EditorView.inputHandler.of((view, from, to, text) => {
  if (text !== "|" || view.state.readOnly || !tablePosition(view.state, from))
    return false;
  const before = view.state.doc.lineAt(from);
  if (
    /(?:^|[^\\])(?:\\\\)*\\$/.test(
      view.state.doc.sliceString(before.from, from),
    )
  )
    return false;
  view.dispatch({
    changes: { from, to, insert: "\\|" },
    selection: { anchor: from + 2 },
    userEvent: "input.type",
  });
  return true;
});

export function pointedCell(view: EditorView, target: EventTarget | null) {
  if (!(target instanceof Element)) return null;
  const element = target.closest<HTMLElement>(".md-table-cell");
  if (!element || !view.contentDOM.contains(element)) return null;
  const at = tablePosition(view.state, view.posAtDOM(element));
  const col = Number(element.dataset.column);
  return at && at.table.rows[at.row].cells[col] ? { ...at, col } : null;
}

export function pasteInTable(text: string, state: EditorState) {
  if (state.readOnly || state.selection.ranges.length !== 1) return text;
  const { from, to } = state.selection.main;
  const at = tablePosition(state, from);
  if (!at) return text;
  const cell = at.table.rows[at.row].cells[at.col];
  if (from < cell.start || to > cell.end) return text;
  return escapeCell(text);
}

export function escapeCell(text: string) {
  // Preserve existing escapes. A literal newline would split the row.
  return text
    .replace(/\r\n?|\n/g, "<br>")
    .replace(/(\\*)\|/g, (match, slashes: string) =>
      slashes.length % 2 ? match : "\\" + match,
    );
}


export class TableAdd extends WidgetType {
  constructor(readonly axis: "row" | "column") {
    super();
  }
  eq(other: TableAdd) {
    return other.axis === this.axis;
  }
  toDOM(view: EditorView) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "md-table-add md-add-" + this.axis;
    button.title = this.axis === "row" ? "Add row" : "Add column";
    button.setAttribute("aria-label", button.title);
    button.append(editorIcon(Plus, "", 14));
    button.onkeydown = (event) => {
      if (event.key !== " " && event.key !== "Enter") return;
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) button.click();
    };
    button.onmousedown = (event) => event.preventDefault();
    button.onclick = () => {
      const at = tablePosition(view.state, view.posAtDOM(button));
      if (!at) return;
      at.col = this.axis === "row" ? 0 : at.table.separator.length - 1;
      const spec = tableEdit(
        view.state,
        at,
        this.axis === "row" ? "Insert row below" : "Insert column right",
      );
      if (spec) view.dispatch(spec);
      view.focus();
    };
    return button;
  }
}
