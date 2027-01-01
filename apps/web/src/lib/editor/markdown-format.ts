import { splitWikilink } from "@classy/contracts/link-target";
import type { Tree } from "@lezer/common";
import { parser } from "@lezer/markdown";

export type MarkdownBlockFormat =
  | "text"
  | "heading-1"
  | "heading-2"
  | "heading-3"
  | "bulleted-list"
  | "numbered-list"
  | "task-list"
  | "callout"
  | "math"
  | "quote"
  | "code-block";

type MarkdownChange = {
  from: number;
  to: number;
  insert: string;
};

export type MarkdownEdit = {
  changes: Array<MarkdownChange>;
  selection: {
    anchor: number;
    head: number;
  };
};

export function formatBlock(
  doc: string,
  from: number,
  to: number,
  format: MarkdownBlockFormat,
  tree?: Tree,
): MarkdownEdit | null {
  const range = selectedBlockRange(doc, from, to, tree);
  // Leave the final line ending outside the edit, including its CR.
  if (doc.slice(range.to - 1, range.to + 1) === "\r\n") range.to--;
  const text = doc.slice(range.from, range.to);
  const eol = text.includes("\r\n") || doc.slice(range.to, range.to + 2) === "\r\n" ? "\r\n" : "\n";
  const source = text.replaceAll("\r\n", "\n");
  // Fence contents are literal, including anything that looks like Markdown.
  if (range.code && format === "code-block") return null;
  const lines = range.code ? source.split("\n").slice(1, -1) : source
    .replace(/^> *\[!(?:NOTE|TIP|IMPORTANT|CAUTION|WARNING)\][ \t]*([^\n]*)\n/i, (_, title: string) => title ? title + "\n" : "")
    .replace(/^\$\$[ \t]*\n([\s\S]*)\n {0,3}\$\$$/, "$1")
    .split("\n");
  const content = range.code ? lines : format === "math"
    ? lines.map(line => text.startsWith(">") ? line.replace(/^>[ \t]?/, "") : line)
    : lines.map(stripLineBlockFormat);
  let index = 0;
  const next = (
    format === "callout" ? ["> [!NOTE]", ...content.map(line => "> " + line)]
    : format === "math" ? ["$$", ...content, "$$"]
    : format === "code-block" ? formatCodeBlock(content)
    : content.map(line => content.length > 1 && !line.trim() ? line : formatLine(line, index++, format))
  ).join(eol);

  if (next === text) {
    return null;
  }

  return {
    changes: [{ from: range.from, to: range.to, insert: next }],
    selection: {
      anchor: range.from,
      head: range.from + next.length,
    },
  };
}

function linkEdit(change: MarkdownChange, label: string): MarkdownEdit {
  const head = change.from + change.insert.length;
  // Linked images stay selected as a single widget.
  return { changes: [change], selection: { anchor: label.startsWith("![") ? change.from : head, head } };
}

export function formatLink(doc: string, from: number, to: number, url: string, wiki = false): MarkdownEdit | null {
  if (from === to) {
    return null;
  }

  const href = url.trim();
  if (!href) {
    return null;
  }

  const link = enclosingMarkdownLink(doc, from, to);
  if (link?.wiki && /^https?:\/\//i.test(href)) {
    const insert = `[${link.label}](${href.replace(/[\s<>]/g, encodeURIComponent)})`;
    return linkEdit({ from: link.from, to: link.to, insert }, link.label);
  }
  if (link) {
    if (link.wiki && /[\[\]|\r\n]/.test(href)) return null;
    if (!link.wiki && /[\r\n]/.test(href)) return null;
    const target = link.wiki ? href : href.replace(/[\s<>]/g, encodeURIComponent);
    const insert = doc.slice(link.from, link.urlFrom) + target + doc.slice(link.urlTo, link.to);
    return linkEdit({ from: link.from, to: link.to, insert }, link.label);
  }

  const selected = doc.slice(from, to);
  const match = selected.match(/^\[([^\]]+)\]\(([^)]*)\)$/);
  const label = match?.[1] ?? selected;
  if (wiki && !/[\[\]|\r\n]/.test(label + href)) {
    const insert = `[[${href}${label === href ? "" : "|" + label}]]`;
    return linkEdit({ from, to, insert }, label);
  }
  const insert = `[${label}](${href.replace(/[\s<>]/g, encodeURIComponent)})`;

  return linkEdit({ from, to, insert }, label);
}

const orderedMarker = /^( *)(\d{1,9})([.)])([ \t]+)/;

// A child starts under the parent's text. The width changes at 10, 100, etc.
function moveOrderedItems(doc: string, selected: { from: number }[], direction: "in" | "out") {
  const rows = lines(doc);
  const first = rows.findIndex((row) => row.from === selected[0].from);
  let start = first;
  while (start > 0 && orderedMarker.test(rows[start - 1].text)) start--;
  const items = [];
  for (let i = start; i < rows.length; i++) {
    const match = orderedMarker.exec(rows[i].text);
    if (!match) break;
    const [prefix, spaces, digits, delimiter, gap] = match;
    items.push({ from: rows[i].from, depth: spaces.length, prefix, number: Number(digits), delimiter, gap });
  }
  const index = first - start;
  const moving = items[index];
  const parent = items
    .slice(0, index)
    .reverse()
    .find((item) => (direction === "in" ? item.depth <= moving.depth : item.depth < moving.depth));
  if (!parent || (direction === "in" && parent.depth !== moving.depth)) return [];
  const depth = direction === "in" ? parent.prefix.length : parent.depth;
  let end = index;
  while (
    end < items.length &&
    (items[end].from <= selected[selected.length - 1].from || items[end].depth > moving.depth)
  )
    end++;
  // Do not move a selection that crosses back out of its parent.
  if (items.slice(index, end).some((item) => item.depth < moving.depth)) return [];
  const changes: MarkdownChange[] = [];
  const levels = new Map<number, { number: number; delimiter: string }>();
  for (const [i, item] of items.entries()) {
    const shifted = i >= index && i < end;
    const indent = shifted ? item.depth + depth - moving.depth : item.depth;
    if (i >= end && indent < Math.min(depth, moving.depth)) break;
    for (const level of levels.keys()) if (level > indent) levels.delete(level);
    const previous = levels.get(indent);
    let number = item.number;
    if (i >= index && (indent === depth || indent === moving.depth)) {
      if (previous?.delimiter === item.delimiter) number = previous.number + 1;
      else if (shifted) number = 1;
    }
    levels.set(indent, { number, delimiter: item.delimiter });
    if (number === item.number && indent === item.depth) continue;
    const insert = " ".repeat(indent) + number + item.delimiter + item.gap;
    if (i >= index && insert !== item.prefix) {
      changes.push({ from: item.from, to: item.from + item.prefix.length, insert });
    }
  }
  return changes;
}

export function indentListItems(
  doc: string,
  from: number,
  to: number,
  direction: "in" | "out",
  tree?: Tree,
): MarkdownEdit | null {
  const selected = selectedLines(doc, from, to);
  const contentLines = selected.filter((line) => line.text.trim());

  if (
    !contentLines.length ||
    contentLines.some((line) => !isListLine(line.text) || fenceAt(doc, line.from, tree))
  ) {
    return null;
  }

  if (contentLines.every((line) => orderedMarker.test(line.text))) {
    const changes = moveOrderedItems(doc, contentLines, direction);
    return { changes, selection: { anchor: mapPosition(from, changes), head: mapPosition(to, changes) } };
  }

  const changes =
    direction === "in"
      ? contentLines.map((line) => ({ from: line.from, to: line.from, insert: "  " }))
      : contentLines
          .map((line) => {
            const count = line.text.startsWith("  ") ? 2 : /^[ \t]/.test(line.text) ? 1 : 0;
            return count > 0 ? { from: line.from, to: line.from + count, insert: "" } : null;
          })
          .filter((change): change is MarkdownChange => Boolean(change));

  if (!changes.length && direction === "in") {
    return null;
  }

  return {
    changes,
    selection: {
      anchor: mapPosition(from, changes),
      head: mapPosition(to, changes),
    },
  };
}

export function detectBlockFormat(doc: string, position: number): MarkdownBlockFormat {
  if (fenceAt(doc, position)) {
    return "code-block";
  }

  return detectLineBlockFormat(lineAt(doc, position).text);
}

export function detectSelectionBlockFormat(doc: string, from: number, to: number): MarkdownBlockFormat {
  const range = selectedBlockRange(doc, from, to);
  if (range.code) return "code-block";
  const block = doc.slice(range.from, range.to);
  if (/^> *\[!(NOTE|TIP|IMPORTANT|CAUTION|WARNING)\](?=\s|$)/im.test(block)) return "callout";
  if (/^\$\$\r?\n[\s\S]*\n\$\$\r?$/.test(block)) return "math";

  const formats = doc
    .slice(range.from, range.to)
    .split("\n")
    .filter((line) => line.trim())
    .map(detectLineBlockFormat);

  if (!formats.length) {
    return detectBlockFormat(doc, from);
  }

  const [first] = formats;
  return formats.every((format) => format === first) ? first : "text";
}

function isListLine(line: string) {
  return /^\s*(?:[-*+]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+)/.test(line);
}

function detectLineBlockFormat(line: string): MarkdownBlockFormat {
  if (/^###\s+/.test(line)) return "heading-3";
  if (/^##\s+/.test(line)) return "heading-2";
  if (/^#\s+/.test(line)) return "heading-1";
  if (/^\s*[-*+]\s+\[[ xX]\]\s+/.test(line)) return "task-list";
  if (/^\s*\d+[.)]\s+/.test(line)) return "numbered-list";
  if (/^\s*[-*+]\s+/.test(line)) return "bulleted-list";
  if (/^>\s?/.test(line)) return "quote";

  return "text";
}

export function selectedLinkUrl(doc: string, from: number, to: number) {
  if (from === to) {
    return "";
  }

  return enclosingMarkdownLink(doc, from, to)?.url ?? "";
}

function formatLine(stripped: string, index: number, format: Exclude<MarkdownBlockFormat, "code-block" | "callout" | "math">) {
  switch (format) {
    case "text":
      return stripped;
    case "heading-1":
      return `# ${stripped}`;
    case "heading-2":
      return `## ${stripped}`;
    case "heading-3":
      return `### ${stripped}`;
    case "bulleted-list":
      return `- ${stripped}`;
    case "numbered-list":
      return `${index + 1}. ${stripped}`;
    case "task-list":
      return `- [ ] ${stripped}`;
    case "quote":
      return `> ${stripped}`;
  }
}

function formatCodeBlock(lines: string[]) {
  const longest = lines.reduce((n, line) => Math.max(n, /^ {0,3}(`+)\s*$/.exec(line)?.[1].length ?? 0), 2);
  const fence = "`".repeat(longest + 1);
  return [fence, ...lines, fence];
}

function stripLineBlockFormat(line: string) {
  return line
    .replace(/^#{1,6}\s+/, "")
    .replace(/^>\s?/, "")
    .replace(/^(\s*)[-*+]\s+\[[ xX]\]\s+/, "$1")
    .replace(/^(\s*)[-*+]\s+/, "$1")
    .replace(/^(\s*)\d+[.)]\s+/, "$1");
}

function selectedLineRange(doc: string, from: number, to: number) {
  const start = lineAt(doc, from);
  const effectiveTo = to > from && doc[to - 1] === "\n" ? to - 1 : to;
  const end = lineAt(doc, effectiveTo);

  return {
    from: start.from,
    to: end.to,
  };
}

function selectedLines(doc: string, from: number, to: number) {
  const range = selectedLineRange(doc, from, to);
  return lines(doc, range.from, range.to);
}

function selectedBlockRange(doc: string, from: number, to: number, tree?: Tree) {
  const range: { from: number; to: number; code?: boolean } = selectedLineRange(doc, from, to);
  if (!tree && !/[`~>]/.test(doc)) return range;
  // Only a single enclosing block may expand the edit. Delimiters in code are literal.
  const block = (tree ?? parser.parse(doc)).topNode.childAfter(range.from);
  if (!block || block.from > from || doc.slice(block.to, range.to).trim()) return range;
  if (block.name === "FencedCode" && block.getChildren("CodeMark").length === 2) {
    return { from: block.from, to: block.to, code: true };
  }
  if (block.name === "DisplayMath") return { ...range, from: block.from, to: block.to };
  if (block.name === "Blockquote") {
    const callout = /^> *\[!(?:NOTE|TIP|IMPORTANT|CAUTION|WARNING)\](?:[ \t][^\n]*)?\r?(?:\n>[^\n]*)+/i.exec(doc.slice(block.from, block.to));
    if (callout && block.from + callout[0].length >= range.to) return { ...range, from: block.from, to: block.from + callout[0].length };
  }
  return range;
}

function lines(doc: string, from = 0, end = doc.length) {
  const result: Array<{ from: number; text: string; to: number }> = [];
  while (from <= end) {
    const newline = doc.indexOf("\n", from);
    const to = newline === -1 ? doc.length : newline;
    result.push({ from, text: doc.slice(from, to), to });

    if (newline === -1) {
      break;
    }

    from = newline + 1;
  }

  return result;
}

function lineAt(doc: string, position: number) {
  const safePosition = Math.max(0, Math.min(position, doc.length));
  const before = safePosition ? doc.lastIndexOf("\n", safePosition - 1) : -1;
  const after = doc.indexOf("\n", safePosition);
  const from = before === -1 ? 0 : before + 1;
  const to = after === -1 ? doc.length : after;

  return {
    from,
    to,
    text: doc.slice(from, to),
  };
}

function mapPosition(position: number, changes: Array<MarkdownChange>) {
  let next = position;

  for (const change of changes) {
    if (change.from < position || (change.from === position && change.insert)) {
      next += change.insert.length - (change.to - change.from);
    }
  }

  return Math.max(0, next);
}

export function unlink(doc: string, from: number, to: number): MarkdownEdit | null {
  const link = enclosingMarkdownLink(doc, from, to);
  if (!link) return null;
  return {
    changes: [{ from: link.from, to: link.to, insert: link.label }],
    selection: { anchor: link.from, head: link.from + link.label.length },
  };
}

export function enclosingMarkdownLink(doc: string, from: number, to: number) {
  const line = lineAt(doc, from);
  if (from === to || to > line.to || !line.text.includes("[") || fenceAt(doc, from)) return null;
  const text = line.text;
  const start = from - line.from;
  const end = to - line.from;
  // A wikilink image contains nested brackets. Preserve offsets while parsing its enclosing link.
  const tree = parser.parse(text.replace(/!\[\[[^\[\]]+\]\]/g, value => "x".repeat(value.length)));
  let node = tree.resolveInner(start, 1);
  for (;;) {
    if (node.name === "Image") return null;
    if (node.name === "InlineCode" && node.parent?.name !== "Link") return null;
    if (node.name === "Link" && end <= node.to) {
      const url = node.getChild("URL");
      const close = node.getChildren("LinkMark").find((mark) => text[mark.from] === "]");
      if (url && close) {
        const angle = Number(text[url.from] === "<" && text[url.to - 1] === ">");
        return {
          wiki: false,
          from: line.from + node.from,
          to: line.from + node.to,
          label: text.slice(node.from + 1, close.from),
          url: text.slice(url.from + angle, url.to - angle),
          urlFrom: line.from + url.from + angle,
          urlTo: line.from + url.to - angle,
        };
      }
    }
    if (!node.parent) break;
    node = node.parent;
  }
  for (const match of text.matchAll(/(?<![!\\])\[\[([^\[\]]+)\]\]/g)) {
    const offset = match.index;
    if (start < offset || end > offset + match[0].length) continue;
    const { target, alias } = splitWikilink(match[1]);
    if (!target || alias === "") continue;
    const left = line.from + offset;
    return {
      wiki: true,
      from: left,
      to: left + match[0].length,
      label: alias ?? target,
      url: target,
      urlFrom: left + 2,
      urlTo: left + 2 + target.length,
    };
  }
  return null;
}

function fenceAt(doc: string, position: number, tree?: Tree) {
  if (!tree) {
    if (!doc.includes("```") && !doc.includes("~~~")) return null;
    tree = parser.parse(doc);
  }
  const side = position === doc.length || doc[position] === "\n" ? -1 : 1;
  let node = tree.resolve(position, side);
  while (node.parent && node.name !== "FencedCode") node = node.parent;
  return node.name === "FencedCode" ? node : null;
}
