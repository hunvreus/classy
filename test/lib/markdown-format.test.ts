import { EditorState } from '@codemirror/state'
import { markdownEditor } from '@/features/workspace/editor/setup'
import { editInline, inlineSelection, type MarkdownInlineFormat } from '@/lib/editor/inline-format'
import { describe, expect, it } from "vitest";

import {
  detectBlockFormat,
  detectSelectionBlockFormat,
  formatBlock,
  indentListItems,
  formatLink,
  selectedLinkUrl,
  unlink,
} from "@/lib/editor/markdown-format";

function editor(doc: string) {
  return EditorState.create({ doc, extensions: markdownEditor })
}

it('edits a link with a raw table filename without copying the filename into its alias', () => {
  const path = 'Folder/| | | --- | --- | Data'
  const source = `# [[${path}|Report]]`
  const from = source.indexOf('Report')
  expect(selectedLinkUrl(source, from, from + 6)).toBe(path)
  expect(apply(source, formatLink(source, from, from + 6, 'New')!)).toBe('# [[New|Report]]')
  expect(apply(source, unlink(source, from, from + 6)!)).toBe('# Report')
})

function toggleInlineFormat(doc: string, from: number, to: number, format: MarkdownInlineFormat, visual = false) {
  return editInline(editor(doc), { from, to }, format, visual)
}

function clearInlineFormat(doc: string, from: number, to: number) {
  return editInline(editor(doc), { from, to }, null, true)
}

function selectionHasInlineFormat(doc: string, from: number, to: number, format: MarkdownInlineFormat, visual = false) {
  return inlineSelection(editor(doc), { from, to }, visual).formats.has(format)
}

function apply(doc: string, edit: NonNullable<ReturnType<typeof formatBlock>>) {
  let next = doc;

  for (const change of [...edit.changes].sort((first, second) => second.from - first.from)) {
    next = `${next.slice(0, change.from)}${change.insert}${next.slice(change.to)}`;
  }

  return next;
}

describe("markdown format helpers", () => {
  it("formats a partial line selection as a whole heading block", () => {
    const doc = "before\nhello world\nafter";
    const from = doc.indexOf("world");
    const edit = formatBlock(doc, from, from + "world".length, "heading-1");

    expect(edit).not.toBeNull();
    expect(apply(doc, edit!)).toBe("before\n# hello world\nafter");
  });

  it("formats every touched line as a numbered list", () => {
    const doc = "alpha\nbeta\ngamma";
    const edit = formatBlock(doc, 2, doc.indexOf("gamma") + 2, "numbered-list");

    expect(edit).not.toBeNull();
    expect(apply(doc, edit!)).toBe("1. alpha\n2. beta\n3. gamma");
  });

  it("formats every touched line as a task list", () => {
    const doc = "alpha\nbeta";
    const edit = formatBlock(doc, 1, doc.length, "task-list");

    expect(edit).not.toBeNull();
    expect(apply(doc, edit!)).toBe("- [ ] alpha\n- [ ] beta");
  });

  it("indents a bullet list item", () => {
    const doc = "- Parent\n- Child";
    const edit = indentListItems(doc, doc.indexOf("Child"), doc.indexOf("Child"), "in");

    expect(edit).not.toBeNull();
    expect(apply(doc, edit!)).toBe("- Parent\n  - Child");
  });

  it("indents task and ordered list items", () => {
    const taskDoc = "- [ ] Parent\n- [x] Child";
    const taskEdit = indentListItems(taskDoc, taskDoc.indexOf("Child"), taskDoc.indexOf("Child"), "in");

    expect(taskEdit).not.toBeNull();
    expect(apply(taskDoc, taskEdit!)).toBe("- [ ] Parent\n  - [x] Child");

    const orderedDoc = "1. Parent\n2. Child";
    const orderedEdit = indentListItems(
      orderedDoc,
      orderedDoc.indexOf("Child"),
      orderedDoc.indexOf("Child"),
      "in",
    );

    expect(orderedEdit).not.toBeNull();
    expect(apply(orderedDoc, orderedEdit!)).toBe("1. Parent\n   1. Child");
  });

  it("restarts a nested sequence and resumes the parent after it", () => {
    const doc = "9. Parent\n10. Next\n11. Child\n12. Second\n13. Last";
    const edit = indentListItems(doc, doc.indexOf("Child"), doc.indexOf("Second"), "in")!;
    const nested = apply(doc, edit);
    expect(nested).toBe("9. Parent\n10. Next\n    1. Child\n    2. Second\n11. Last");
    expect(apply(nested, indentListItems(nested, edit.selection.anchor, edit.selection.head, "out")!)).toBe(doc);
  });

  it("edits or unlinks a whole link from a partial selection", () => {
    for (const [doc, expected] of [
      ['[Text](https://host/a(b) "Title")', '[Text](new "Title")'],
      ["[[old|Text]]", "[[new|Text]]"],
    ]) {
      for (const from of [doc.indexOf("ex"), doc.indexOf("]") - 1, doc.length - 3]) {
        expect(apply(doc, formatLink(doc, from, from + 1, "new")!)).toBe(expected);
        expect(apply(doc, unlink(doc, from, from + 1)!)).toBe("Text");
      }
    }
    for (const doc of ["![Text](old)", "![[old|Text]]", "`[Text](old)`"]) {
      const at = doc.indexOf("Text");
      expect(unlink(doc, at, at + 2)).toBeNull();
    }
  });

  it("indents every selected list item", () => {
    const doc = "- One\n- Two\n- Three";
    const edit = indentListItems(doc, doc.indexOf("Two"), doc.length, "in");

    expect(edit).not.toBeNull();
    expect(apply(doc, edit!)).toBe("- One\n  - Two\n  - Three");
  });

  it("outdents selected list items by up to two spaces", () => {
    const doc = "- One\n  - Two\n   - Three";
    const edit = indentListItems(doc, doc.indexOf("Two"), doc.length, "out");

    expect(edit).not.toBeNull();
    expect(apply(doc, edit!)).toBe("- One\n- Two\n - Three");
  });

  it("handles outdent on top-level list items without changing text", () => {
    const doc = "- One";
    const edit = indentListItems(doc, doc.indexOf("One"), doc.indexOf("One"), "out");

    expect(edit).not.toBeNull();
    expect(apply(doc, edit!)).toBe(doc);
  });

  it("does not handle non-list selections", () => {
    const doc = "- One\nNot a list";
    const edit = indentListItems(doc, doc.indexOf("One"), doc.length, "in");

    expect(edit).toBeNull();
  });

  it("strips existing block style when formatting as a code block", () => {
    const doc = "### Title";
    const edit = formatBlock(doc, 5, doc.length, "code-block");

    expect(edit).not.toBeNull();
    expect(apply(doc, edit!)).toBe("```\nTitle\n```");
  });

  it("unwraps a fenced code block before applying another block style", () => {
    const doc = "```\nTitle\n```";
    const edit = formatBlock(doc, doc.indexOf("Title"), doc.indexOf("Title") + "Title".length, "heading-3");

    expect(edit).not.toBeNull();
    expect(apply(doc, edit!)).toBe("### Title");
  });

  it("unwraps a fenced code block when formatting as text", () => {
    const doc = "```ts\nconst value = 1\n```";
    const edit = formatBlock(doc, doc.indexOf("value"), doc.indexOf("value") + "value".length, "text");

    expect(edit).not.toBeNull();
    expect(apply(doc, edit!)).toBe("const value = 1");
  });

  it.each(["_", "*"])("recognizes and removes %s italics", marker => {
    const doc = marker + "word" + marker;
    expect(selectionHasInlineFormat(doc, 1, 5, "italic")).toBe(true);
    expect(apply(doc, toggleInlineFormat(doc, 1, 5, "italic")!)).toBe("word");
    expect(apply(doc, toggleInlineFormat(doc, 0, doc.length, "italic")!)).toBe("word");
  });

  it("distinguishes italic from bold and literal underscores", () => {
    expect(selectionHasInlineFormat("file_name_here", 5, 9, "italic")).toBe(false);
    expect(selectionHasInlineFormat("**word**", 2, 6, "italic")).toBe(false);
    expect(apply("**word**", toggleInlineFormat("**word**", 2, 6, "italic")!)).toBe("***word***");
  });

  it.each([["italic", "*"], ["bold", "**"], ["strike", "~~"]] as const)(
    "keeps whitespace outside %s", (format, marker) => {
      const doc = "  word \t";
      expect(apply(doc, toggleInlineFormat(doc, 0, doc.length, format)!)).toBe("  " + marker + "word" + marker + " \t");
      expect(toggleInlineFormat(doc, 0, 2, format)).toBeNull();
    },
  );

  it.each([
    ["**word**", 0, 6, "word"],
    ["**word**", 2, 8, "word"],
    ["**one two**", 0, 5, "one **two**"],
    ["**one two**", 6, 11, "**one** two"],
    ["**one two three**", 5, 10, "**one** two **three**"],
    ["__one two__", 2, 5, "one __two__"],
    ["***word***", 0, 10, "*word*"],
    ["**[word](url)**", 3, 7, "[word](url)"],
  ] as const)("recognizes and removes visual bold in %s (%i–%i)", (doc, from, to, expected) => {
    expect(selectionHasInlineFormat(doc, from, to, "bold", true)).toBe(true);
    expect(apply(doc, toggleInlineFormat(doc, from, to, "bold", true)!)).toBe(expected);
  });

  it("distinguishes partial Visual selections from mixed, literal and source selections", () => {
    expect(selectionHasInlineFormat("**one two**", 2, 5, "bold")).toBe(false);
    expect(selectionHasInlineFormat("**one** two", 2, 11, "bold", true)).toBe(false);
    expect(selectionHasInlineFormat("`**one**`", 3, 6, "bold", true)).toBe(false);
  });

  it.each(["*", "_", "**", "__", "~~", "`", "``"])("ignores hidden edges of %s in Visual mode", marker => {
    const doc = marker + "word" + marker;
    const format = marker.startsWith("`") ? "code" : marker === "~~" ? "strike" : marker.length === 1 ? "italic" : "bold";
    for (const from of [0, marker.length]) {
      for (const to of [marker.length + 4, doc.length]) {
        expect(selectionHasInlineFormat(doc, from, to, format, true)).toBe(true);
        expect(apply(doc, toggleInlineFormat(doc, from, to, format, true)!)).toBe("word");
        expect(apply(doc, clearInlineFormat(doc, from, to)!)).toBe("word");
      }
    }
  });

  it.each([
    ["*one two three*", "two", "italic", "*one* two *three*"],
    ["_word_", "or", "italic", "*w*or*d*"],
    ["***one two***", "one", "italic", "**one *two***"],
    ["**one** two", "one** two", "bold", "**one two**"],
    ["`one two`", "one", "bold", "**`one`** `two`"],
    ["**one two**", "one", "code", "**`one` two**"],
    ["*one **two** three*", "two", "bold", "*one two three*"],
  ] as const)("edits only the selected portion of %s with %s", (doc, text, format, expected) => {
    const from = doc.indexOf(text);
    expect(apply(doc, toggleInlineFormat(doc, from, from + text.length, format, true)!)).toBe(expected);
  });

  it.each([
    ["### ***one two three***", "two", "### ***one*** two ***three***"],
    ["~~***`word`***~~", "word", "word"],
    ["**[word](https://test/a_b_c)**", "word", "[word](https://test/a_b_c)"],
    ["[***word***](url)", "word", "[word](url)"],
    ["*one* and **two**", "one* and **two", "one and two"],
  ])("clears nested marks and preserves structure in %s", (doc, text, expected) => {
    const from = doc.indexOf(text);
    expect(apply(doc, clearInlineFormat(doc, from, from + text.length)!)).toBe(expected);
  });

  it.each([
    ["foo*bar*", "foo", "italic", "*foobar*"],
    ["_foo_**bar**", "bar", "bold", "*foo*bar"],
    ["`` `a` ``", "`a`", "bold", "**`` `a` ``**"],
    ["`x", "`x", "code", "`` `x ``"],
    ["[one two](path_with_stars)", "two", "bold", "[one **two**](path_with_stars)"],
    ["[[Page|**one two**]]", "one", "italic", "[[Page|***one* two**]]"],
    ["**[[Page|one two]]**", "two", "bold", "[[Page|**one** two]]"],
  ] as const)("reserializes %s while editing only %s", (doc, text, format, expected) => {
    const from = doc.indexOf(text)
    const edit = toggleInlineFormat(doc, from, from + text.length, format, true)!
    expect(apply(doc, edit)).toBe(expected)
  })

  it.each(["***word***", "~~**word**~~", "[***word***](url)", "[**`word`**](url)"])(
    "recognizes the entire nested selection in Source for %s", doc => {
      const from = doc.indexOf("word")
      const range = { from, to: from + 4 }
      const { formats } = inlineSelection(editor(doc), range, false)
      expect(formats.size).toBe(2)
      for (const format of formats) {
        const next = apply(doc, editInline(editor(doc), range, format, false)!)
        const remaining = inlineSelection(editor(next), { from: next.indexOf("word"), to: next.indexOf("word") + 4 }, false).formats
        expect(remaining).toEqual(new Set([...formats].filter(f => f !== format)))
      }
    },
  )

  it("leaves Source delimiters intact when the caret sits between asterisks", () => {
    for (const at of [1, 7]) expect(toggleInlineFormat("**word**", at, at, "italic")).toBeNull()
    expect(toggleInlineFormat("", 0, 0, "bold")).toBeNull()
  })

  it("round trips every order of bold, italic, code and strike through the parser", () => {
    const formats = ["bold", "italic", "code", "strike"] as const;
    type Format = typeof formats[number];
    function check(doc: string, active: Format[]) {
      const from = doc.indexOf("word");
      const to = from + 4;
      for (const format of formats) {
        const on = active.includes(format);
        expect(selectionHasInlineFormat(doc, from, to, format, true), doc + " " + format).toBe(on);
        const next = apply(doc, toggleInlineFormat(doc, from, to, format, true)!);
        if (!on) check(next, [...active, format]);
        else {
          const start = next.indexOf("word");
          for (const other of formats) {
            expect(selectionHasInlineFormat(next, start, start + 4, other, true), next + " " + other)
              .toBe(other !== format && active.includes(other));
          }
        }
      }
      if (active.length) expect(apply(doc, clearInlineFormat(doc, from, to)!)).toBe("word");
    }
    check("word", []);
  });

  it("toggles inline markers outside the selected text", () => {
    const doc = "hello world";
    const edit = toggleInlineFormat(doc, 6, 11, "bold");

    expect(edit).not.toBeNull();
    expect(apply(doc, edit!)).toBe("hello **world**");

    const next = apply(doc, edit!);
    const second = toggleInlineFormat(next, 8, 13, "bold");

    expect(second).not.toBeNull();
    expect(apply(next, second!)).toBe(doc);
  });

  it("inserts inline markers around an empty selection", () => {
    const doc = "hello world";
    const edit = toggleInlineFormat(doc, 6, 6, "bold");

    expect(edit).not.toBeNull();
    expect(apply(doc, edit!)).toBe("hello ****world");
    expect(edit?.selection).toEqual({ anchor: 8, head: 8 });
  });

  it("removes inline markers around an empty selection", () => {
    const doc = "hello ****world";
    const edit = toggleInlineFormat(doc, 8, 8, "bold");

    expect(edit).not.toBeNull();
    expect(apply(doc, edit!)).toBe("hello world");
    expect(edit?.selection).toEqual({ anchor: 6, head: 6 });
  });

  it.each([
    ["docs", "Page", true, "[[Page|docs]]"],
    ["docs", "https://example.org", false, "[docs](https://example.org)"],
    ["[[docs]]", "docs#Install", true, "[[docs#Install]]"],
    ["[[docs#Setup]]", "docs#Install", true, "[[docs#Install]]"],
    ["[[#docs]]", "#Install", true, "[[#Install]]"],
    ["[[Page|docs]]", "docs", true, "[[docs|docs]]"],
    ["[[Page|docs]]", "New", false, "[[New|docs]]"],
    ["[[Page|docs]]", "https://example.org", false, "[docs](https://example.org)"],
    ["[docs](old)", "new", false, "[docs](new)"],
  ] as const)("places the caret outside %s after committing %s", (source, url, wiki, expected) => {
    const doc = "See " + source + " today";
    const from = doc.indexOf("docs");
    const edit = formatLink(doc, from, from + 4, url, wiki)!;
    const end = 4 + expected.length;
    expect(apply(doc, edit)).toBe("See " + expected + " today");
    expect(edit.selection).toEqual({ anchor: end, head: end });
  });

  it("formats selected text as a link", () => {
    const doc = "open docs";
    const edit = formatLink(doc, 5, 9, "https://example.com");

    expect(edit).not.toBeNull();
    expect(apply(doc, edit!)).toBe("open [docs](https://example.com)");
  });

  it("detects and updates a link when selection is inside the label", () => {
    const doc = "open [docs](https://example.com)";
    const from = doc.indexOf("oc");
    const to = from + 2;

    expect(selectedLinkUrl(doc, from, to)).toBe("https://example.com");

    const edit = formatLink(doc, from, to, "https://classy.so");

    expect(edit).not.toBeNull();
    expect(apply(doc, edit!)).toBe("open [docs](https://classy.so)");
  });

  it("clears inline formatting in the selected text", () => {
    const doc = "**Title** and _body_ with `code`";
    const edit = clearInlineFormat(doc, 0, doc.length);

    expect(edit).not.toBeNull();
    expect(apply(doc, edit!)).toBe("Title and body with code");
  });

  it("clears inline formatting when selecting inside inline markers", () => {
    const doc = "Start **writing** here.";
    const from = doc.indexOf("writing");
    const edit = clearInlineFormat(doc, from, from + "writing".length);

    expect(edit).not.toBeNull();
    expect(apply(doc, edit!)).toBe("Start writing here.");
  });

  it("does not clear links", () => {
    const doc = "Start [writing](https://example.com) here.";
    const from = doc.indexOf("writing");
    const edit = clearInlineFormat(doc, from, from + "writing".length);

    expect(edit).toBeNull();
  });

  it("does not clear block formatting", () => {
    const doc = "Before\n### Title\nAfter";
    const from = doc.indexOf("Title");
    const edit = clearInlineFormat(doc, from, from + "Title".length);

    expect(edit).toBeNull();
  });

  it("detects current block format", () => {
    expect(detectBlockFormat("# Title", 3)).toBe("heading-1");
    expect(detectBlockFormat("1. Item", 4)).toBe("numbered-list");
    expect(detectBlockFormat("- [ ] Item", 6)).toBe("task-list");
    expect(detectBlockFormat("```\ncode\n```", 5)).toBe("code-block");
  });

  it("detects selected block format from touched lines", () => {
    const doc = "intro\n1. First\n2. Second\noutro";
    const from = doc.indexOf("First");
    const to = doc.indexOf("Second") + "Second".length;

    expect(detectSelectionBlockFormat(doc, from, to)).toBe("numbered-list");
  });
});

describe("image links", () => {
  it.each(["![[Photo.png|Photo]]", "![Photo](Photo.png)"])("keeps %s intact across link edits", image => {
    const edit = formatLink(image, 0, image.length, "https://example.test")!;
    const linked = apply(image, edit);
    expect(linked).toBe(`[${image}](https://example.test)`);
    expect(edit.selection).toEqual({ anchor: 0, head: linked.length });
    expect(selectedLinkUrl(linked, 0, linked.length)).toBe("https://example.test");
    const changed = apply(linked, formatLink(linked, 0, linked.length, "new")!);
    expect(changed).toBe(`[${image}](new)`);
    expect(apply(changed, unlink(changed, 0, changed.length)!)).toBe(image);
  });
});

it("prefills and edits a link after a literal fence in an HTML block", () => {
  const prefix = "<p>Example</p>\n```\n\n```yml\na: b\n```\n\n";
  const doc = prefix + "sdfdsfdsfds dfds fds [fdsfd](https://google.com) fdsfsf";
  const from = doc.indexOf("[fdsfd]") + 2;
  expect(selectedLinkUrl(doc, from, from + 2)).toBe("https://google.com");
  expect(apply(doc, formatLink(doc, from, from + 2, "new")!)).toBe(doc.replace("https://google.com", "new"));
  expect(apply(doc, unlink(doc, from, from + 2)!)).toBe(doc.replace("[fdsfd](https://google.com)", "fdsfd"));
});

it("ignores link syntax inside tilde fences", () => {
  const doc = "~~~\n[label](url)\n~~~";
  expect(selectedLinkUrl(doc, 6, 8)).toBe("");
});

it("preserves selected text when suggesting an image or changing a wiki target to a URL", () => {
  const original = "See diagram";
  const wiki = apply(original, formatLink(original, 4, 11, "images/Map.png", true)!);
  expect(wiki).toBe("See [[images/Map.png|diagram]]");
  const pos = wiki.indexOf("diagram");
  expect(apply(wiki, formatLink(wiki, pos, pos + 2, "https://example.org")!))
    .toBe("See [diagram](https://example.org)");
});

describe('block conversion', () => {
  it.each(['\n', '\r\n'])('skips paragraph breaks when numbering with %j', ending => {
    const doc = ['alpha', '', '  ', 'beta'].join(ending)
    expect(apply(doc, formatBlock(doc, 0, doc.length, 'numbered-list')!))
      .toBe(['1. alpha', '', '  ', '2. beta'].join(ending))
  })

  it('can still start a list on an empty line', () => {
    expect(apply('', formatBlock('', 0, 0, 'task-list')!)).toBe('- [ ] ')
  })

  it.each(['> [!NOTE]\n> x\n> - y', '> x\n> - y'])('removes only the quote prefix when converting %s to math', doc => {
    expect(apply(doc, formatBlock(doc, 0, doc.length, 'math')!)).toBe('$$\nx\n- y\n$$')
  })

  it('preserves CRLF when converting a callout containing a title', () => {
    const doc = '> [!TIP] Limit\r\n> x < 2\r\n\r\nOutside'
    const at = doc.indexOf('x')
    expect(apply(doc, formatBlock(doc, at, at + 1, 'math')!)).toBe('$$\r\nLimit\r\nx < 2\r\n$$\r\n\r\nOutside')
  })
})

describe('formatting across Markdown blocks', () => {
  it.each(['\n', '\r\n'])('keeps headings, lists and tasks intact with %j', eol => {
    const doc = ['# Title', '- First', '- Second', '  - [x] Done', '', '3. End'].join(eol)
    const bold = ['# **Title**', '- **First**', '- **Second**', '  - [x] **Done**', '', '3. **End**'].join(eol)
    const edit = toggleInlineFormat(doc, 0, doc.length, 'bold', true)!
    expect(apply(doc, edit)).toBe(bold)
    const { anchor, head } = edit.selection
    expect(bold.slice(anchor, head)).toBe(bold.slice(bold.indexOf('Title'), bold.indexOf('End') + 3))
    expect(selectionHasInlineFormat(bold, anchor, head, 'bold', true)).toBe(true)
    expect(apply(bold, toggleInlineFormat(bold, anchor, head, 'bold', true)!)).toBe(doc)
  })

  it('applies one decision to a partly bold selection and keeps the unmodified edges selected', () => {
    const doc = '- **One**\n- Two\n- **Three**'
    const edit = toggleInlineFormat(doc, 4, doc.length - 2, 'bold', true)!
    const next = apply(doc, edit)
    expect(next).toBe('- **One**\n- **Two**\n- **Three**')
    expect(edit.selection).toEqual({ anchor: 4, head: next.length - 2 })
  })

  it('skips frontmatter, images, dividers, math and fenced code when selecting all', () => {
    const doc = '---\ntitle: Hello\n---\n# First\n\n---\n\n![Test](file.png)\n\n$$\nx\n$$\n\n~~~js\n# untouched\n~~~\n\nLast'
    const edit = toggleInlineFormat(doc, 0, doc.length, 'italic')!
    expect(apply(doc, edit)).toBe(doc.replace('First', '*First*').replace('Last', '*Last*'))
  })

  it('preserves callout and table delimiters and setext underlines', () => {
    const doc = 'Title\n===\n\n> [!NOTE] Hint\n> Quote\n\n| A | B |\n|---|---|\n| 1 | 2 |'
    const edit = toggleInlineFormat(doc, 0, doc.length, 'bold')!
    expect(apply(doc, edit)).toBe('**Title**\n===\n\n> [!NOTE] **Hint**\n> **Quote**\n\n| **A** | **B** |\n|---|---|\n| **1** | **2** |')
  })

  it.each(['~~~', '~'.repeat(4), String.fromCharCode(96).repeat(3)])('retains literal prefixes from a %s code fence', fence => {
    const code = '# install\r\n- flag\r\n> [!NOTE]\r\n1. test'
    const doc = [fence + 'sh', code, fence, '', 'Outside'].join('\r\n')
    const at = doc.indexOf('flag')
    expect(detectSelectionBlockFormat(doc, at, at)).toBe('code-block')
    expect(apply(doc, formatBlock(doc, at, at, 'text')!)).toBe(code + '\r\n\r\nOutside')
    expect(apply(doc, formatBlock(doc, at, at, 'quote')!)).toBe(
      '> ' + code.split('\r\n').join('\r\n> ') + '\r\n\r\nOutside')
  })
})
