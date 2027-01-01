# Editor modes

The workspace header shows the Markdown filename including `.md` for notes and the original filename for assets. Heading-based names use the same plain text as the table of contents. Automatic note names skip leading tables and ignore images, including their alt text and embed aliases. If no text remains, the name is **Untitled**. The sidebar keeps the note title. File details comes immediately before Links for notes and Backlinks for assets. It shows the name, type, byte size, location and dates for both notes and assets. Opening a version from Activity scrolls it into view in Updates. Word and character counts are optional in the header. Enable **Editor summary** in Settings → Preferences. Existing preferences are preserved. Long names truncate to leave room for actions. On narrow screens the header hides extra metadata.

The button beside Comments shows a pen to switch to **Visual** and a code icon to switch to **Markdown**. Click it once to switch modes. With the editor focused, press Command+Shift+E or Ctrl+Shift+E to switch.

Set **Default editor** in **Settings → Preferences**. The default starts as Visual and syncs across devices. Switching a note saves your choice for that note and account in this browser. Other notes continue to use your default until you switch them.

Creating a workspace note focuses its editor once it is writable. Navigating away or choosing a different control cancels the request. Opening, reloading or revisiting an existing note does not request focus. Explicit heading navigation and reconnecting an already focused editor still restore focus.

Both modes follow **Settings → Preferences → Text size**. At the default browser font size, Small, Base and Large use 13, 15 and 17px in Markdown and 14, 16 and 18px in Visual. Markdown keeps headings and body text the same size in JetBrains Mono. Visual scales headings relative to the selected text size, uses Inter Variable with semibold headings, and keeps code monospace. Bullets, numbered lists and task lists use hanging indents. Task checkboxes align with the first line of text. Block quotes have an inset rule. Headings, list items, checkboxes and quotes stay rendered while you edit them, including when a collaborator moves through their Markdown markers. At the start of an existing heading in Visual mode, type one to six hashes followed by Space to change its level. If the line starts with bold, italic or strikethrough, the heading prefix goes outside those markers and preserves the formatting. Switch to Markdown to edit the markers directly.

The table of contents shows heading text, including link labels and wikilink aliases, without formatting markers. Inline code keeps literal characters. Empty headings are skipped. The editor, heading picker and reference index use the same wikilink separator. If a raw pipe starts a filename, the last pipe separates its alias. After a complete destination, extra pipes remain part of the alias.

In a workspace, choosing a note from the link field or `[[` menu links to the whole note. **Link to heading…** opens a list with **This note**, **Search workspace** and matching notes. **Back to links** or Escape returns to link suggestions without changing the query. The same search accepts `#` for the current note, `Note#` for a named note and `##` for all accessible notes. After typing part of a note’s name you can highlight it and press `#`.

Typing or pasting a note path uses the same folder and alias rules as following the link. Highlighting a different note and pressing `#` chooses that note. When no note matches, Enter leaves the search intact until you choose a scope. Pasting a URL in the toolbar exits the note search and preserves the fragment.

Exact heading and slug matches come first. Enter and the checkmark accept the highlighted result, including when the pointer moves from the result to the checkmark. While suggestions load, neither commits an unfinished destination. The link field shows the full destination, including the fragment, even when the selected text is an alias. Command-click or Ctrl-click a link, or open its preview, to navigate to the heading. Visual headings and table of contents entries offer **Copy link to heading**.

On desktop, **Toggle focus mode** in Search and commands temporarily hides both sidebars. Toggling again restores their previous visibility and the selected details tab. Opening either sidebar manually exits focus mode. Focus mode has no dedicated key binding and does not change stored layout preferences.

Visual adds no extra space above or below headings. Insert a blank line in Markdown wherever you want a gap.

Type `# `, `- `, `1. `, `- [ ] ` or `> ` to start a block. Home moves to the first visible character. Backspace there removes the innermost block formatting and keeps the text. Enter continues a list or quote and exits an empty item. At the visible end of a link it continues the list after the destination. Splitting a reference link keeps both halves linked to the original definition. The caret on an empty task aligns with the first character of a populated task. On a task, Enter creates an unchecked task on the very next line and preserves existing blank lines. Tab and Shift+Tab indent and outdent list items while the text caret is active. Nested numbered lists start at 1 and align under the parent text. The parent sequence resumes after the nested list.

Plain wikilinks show the full destination, including the heading. Changing the destination preserves explicit wikilink aliases and Markdown link labels.

Hover cards for workspace notes and files use **Note previews** and **File previews** in both syntaxes. Only external websites go to the link preview service, controlled by **Link previews**. Properties and Markdown share preview states. A valid URL remains clickable if the host has no metadata. Hovering again retries missing or empty previews. Successful remote previews expire from each cache after five minutes. Only a missing or gone response (404 or 410) displays **Link not found**. Invalid values never request a preview.

Scrolling dismisses hover cards. Selection menus and open comment threads follow their text. For a selection spanning multiple screens the menu follows the visible portion. Edits above an open comment keep the draft and its focus intact. Unsent text survives a reconnect while the composer stays open. If a collaborator deletes the selected text, the draft stays at the deletion point.

When a slash command or wikilink suggestion is active on a task, Enter accepts it before continuing the task list. In Visual mode, applying or clearing inline formatting keeps the text selected and the toolbar open. Surrounding whitespace stays unformatted. Press Left or Right to collapse the selection outside hidden delimiters. The toolbar shows Bold, Italic and Code as active when they apply to all selected text, even within a longer phrase. Toggling an active format removes just that format from the selection. Clear inline formatting removes bold, italic, code and strikethrough together while preserving links and block structure.

With an empty selection, these shortcuts wait for typing before inserting Markdown. New italics use `*text*`. Both `_text_` and `*text*` render as italics. Enter at the end of emphasis starts the next line outside the formatting. Bold, italic, strikethrough and inline code stay formatted while the caret moves or text is selected. Left and Right move through the visible characters without stopping on hidden formatting or link delimiters. Edit the text directly or select it to use the formatting toolbar. Undo separates formatting and completed suggestions from nearby typing. Undoing a slash command restores its typed trigger and query.

Collaborators choose their own mode. Visual shows task checkboxes, table rows and syntax-highlighted code. Checkboxes use the first line of the task as their accessible name. Space toggles the focused checkbox without inserting text at the editor cursor. Tab advances to the next control.

In Visual mode, formatting part of a link changes only the selected label text. A wikilink without an alias gets a formatted alias so that its target stays unchanged. Clearing inline code escapes literal Markdown punctuation when needed. In Markdown mode, selecting the complete text inside nested styles lets you toggle each style independently.

With the formatting toolbar enabled, select any part of a link or wikilink in either editor. The destination field opens automatically and applies to the entire link. Confirm with Enter, the checkmark or a suggestion. For text links, the menus close and the caret lands after the entire link so another Enter starts a new line. Unlink keeps the label. Escape dismisses suggestions and keeps the typed destination. Press Escape again to cancel editing. For new links, select text and choose Link. Type to find workspace notes, images, files and web links used in the current note, or paste a URL. Arrow keys and Enter choose a suggestion. Linking to an image preserves the selected text as a link label. Selecting text or an image dismisses hover cards and suppresses them until the selection clears. Hover cards also stay hidden while editing a destination, inside inline code and in code blocks.

Drag an image, audio clip, video or attachment in Visual mode to move its embed without uploading it again. A blue line marks the insertion point above or below the target line. Dragging a file from the workspace sidebar inserts a reference using the workspace link settings. Dropping a local file uploads it at the indicated position.

With **File previews** off, an accessible workspace image appears as a clickable label. Turning previews off does not trigger an image download.

With file previews enabled, both `![[Logo.png]]` and `![Logo](Logo.png)` render a matching workspace image up to the editor width. Click a rendered image or focus it and press Enter or Space to select it. In Visual mode, the arrow keys select an image on its own line. Press again to move past it. At the first or last body line, moving outward clears the selection and places the caret before or after the image. Navigation leaves the note unchanged. Typing, pasting or pressing Enter creates a separate line. The opposite arrow selects the image again. Saving alt text keeps the image selected, including any enclosing link. A blue outline marks the selection and hides the text caret. Table cells, rows and columns use the same blue selection colors. The selection menu offers alt text, a link destination and comments where permitted. Backspace or Delete removes the selected embed and any enclosing link. Use `![[assets/Logo.png|Project logo]]` to specify a path and an accessible label. Embedded PDFs show the first page. Audio and video use native playback controls. Other documents show a file card. Use Open image to visit the [file viewer](files-and-references.md#viewing-files) and Back to return. Embeds stay rendered through selection and double-clicks. Use Markdown for literal Markdown. Remote and missing images show the source path or URL in a `"…" not found` placeholder. Empty destinations show **Image source missing**. Remote images are never loaded automatically.

YAML frontmatter stays in the same editable buffer as the body. Editing Properties preserves a leading byte order mark. Windows line breaks retain both characters in the shared document. Cursor motion and deletion treat each pair as one break. New lines follow the surrounding line ending.

## Visual Markdown elements

A horizontal rule is one atomic separator. **Divider** inserts a standalone rule with paragraph separation. At the start of a note it uses `***` to avoid opening YAML. A closed YAML mapping or list at the beginning of the note displays as **Properties**. An unmatched opening rule leaves the rest of the note in Markdown.

Find in note uses the open editor buffer, including unsaved text. Partial selections across inline markup preserve the hidden delimiters of surviving labels. Deleting an entire label also removes its delimiters.

Select a divider with a click or the arrow keys. A single outline replaces the text selection highlight for a selected divider. Delete or Backspace removes the selected block. Enter inside a linked label splits it into two links with the same destination. At either end it inserts a line outside the link.

**Footnote** or Command/Ctrl+Shift+F inserts a reference at the caret or after the selection and appends an empty definition in one edit. The caret moves after the space in `[^1]: ` so typing edits the shared document immediately. If an unclosed block would hide the definition, the menu closes and the typed query stays intact.

Shift+Enter adds an indented continuation line. In Visual, Enter starts a paragraph outside the definition with a blank line between them. In Markdown, Enter inserts a single line break. Editing the visible text in Visual preserves the hidden label. Use Markdown to edit the label directly.

Typing after insertion or completion undoes separately. Undoing an insertion keeps a definition that another writer has filled in or cited. Simultaneous edits at the end of a shared note stay above newly appended definitions.

Classy tries `[^1]`, `[^2]` and so on until it finds a label with no definition or citation. `[^01]` and `[^1]` are distinct labels. Examples inside code and escaped markers leave the label available. Existing labels and definitions stay in place. Deleting or cutting a reference leaves its definition intact.

In either mode, type `[^` to search definitions by label or text. Use the arrow keys and Enter to choose a match or Escape to continue typing. Reusing a footnote inserts only the reference, preserving the definition’s label. Duplicate definitions and their references remain editable Markdown until their labels are distinct. Completion skips ambiguous labels.

Visual numbers footnotes by first citation, so `[^42]` displays as ¹ if cited first. Hovering over a raised number previews the text. Clicking it moves the caret to the start of the definition text, including in read-only notes.

**Callout** and **Math block** are available as slash commands and block formats. **Inline math** on the formatting toolbar wraps selected text in dollar signs. In Visual, math blocks span the text column. Inline formulas and math blocks use the spacing and corners of their code equivalents and show the code background only on hover. In Markdown, formulas always show their source with the same background and muted delimiters as code.

Full, collapsed and shortcut reference links share the first matching definition. Image references follow the existing file preview policy. Each footnote definition has a plain number. Its **↩** button returns to the last reference you followed for that footnote, or the first remaining reference if you have no return position. Unreferenced definitions have no return button. Unresolved references stay editable. Angle brackets around autolinks, hard break markers and encoded entities are hidden in Visual mode. The five callout markers are NOTE, TIP, IMPORTANT, WARNING and CAUTION.

In Visual, click a formula to edit its LaTeX in a popover. The formula updates in place. Inline math uses one line. A block grows with its source, then scrolls. **LaTeX syntax** opens the supported commands in a new tab. Clicking outside the popover commits a valid edit without moving focus back to the formula. An invalid edit stays open with an error. **Done** or Enter commits the draft and returns focus to the editor. Shift+Enter adds a line in a block and Escape discards the draft. An edited draft stays in memory through a switch to Markdown and a reconnect to the same note. Return to Visual to finish it before saving a local file. If someone edits the same formula or the note becomes read-only, copy the draft before closing.

While a command is incomplete, the preview keeps its last valid result. Confirming an invalid expression leaves the draft open and shows a syntax error beside the field. A renderer failure leaves the draft open without marking the expression invalid.

Typing `$$` on an empty line opens the same local draft as `/math`. In Markdown it inserts both fences with the caret between them. Empty lines inside the fences retain their shading. In Visual, the arrow keys select a standalone equation as a block and move past it on the next press. Backspace or Delete removes a selected equation. The parser scans up to 8192 characters per expression. KaTeX limits expansion and disables trusted commands. Invalid formulas already in the note fall back to source.

Formatting tags are restricted to basic typography, headings, lists, quotes, dividers and line breaks. HTML attributes are discarded. Unsupported blocks remain literal. Clicking a rendered HTML block exposes its source until the caret leaves it.

## Properties

In an editable note, **Add property** in the document menu or Command/Ctrl+; opens Visual mode and reveals the draft row. The button below the table scrolls only as far as needed to show the draft. Committing the first value creates the header. A draft stays out of the shared buffer until committed. Unfinished edits survive a remount of the same document. Both the menu and the mode shortcut commit valid inputs first, including when focus is inside a calendar or file picker.

A conflict blocks the switch until resolved. A renamed row retains its latest name when the user keeps an edited value. A removed row can be restored only under an unused name. If the header temporarily stops parsing, the editor retains the input until it can reconcile the row or the user discards the edit.

The type menu and the callout menu share the same dropdown. A list named `tags` displays as tags. Multiline values cannot become chips. Switching multiline text to Number requires a new value. Leaving the field empty keeps the original text. A dismissed invalid date or URL stays cleared in a new row when switching modes. Each edit targets the existing source range. Unsupported, nested or invalid YAML remains available in Markdown mode.

Clearing a date, number or path writes an empty string. Visual mode stores scalar type hints in local storage by workspace and note ID or by local path, then by property name. Unsaved files and clients with storage disabled use memory only. Hints resolve ambiguous strings and never write to the shared buffer. Removing a property in the table or receiving an incompatible value drops its hint.

The path field filters the workspace insert picker. Moving focus between the field and its picker keeps the edit open. Leaving both closes the picker and commits a valid path once. Escape from either the path or the picker cancels the edit and restores the original path. Local notes use the native file chooser. Selecting a file changes only the property value. Properties use the Markdown preview cards and respect the link and file preview preferences. Only committed HTTP(S) addresses can request link metadata. A failed preview does not invalidate a URL.

## Code blocks

In either editor mode, type three backticks on their own line to insert the matching fence. Visual places the caret directly inside a Plain text block without opening the language picker. Markdown keeps the caret after the backticks so you can type a language such as `html` and press Enter. In Visual, arrow keys skip hidden fences and stop on real blank lines. If an equation or divider immediately follows the code, Down from the last code line selects it. In Markdown, the fences remain editable. The third backtick closes the new block immediately, even when another code block follows.

Visual code blocks use `0.75em` vertical and `1em` horizontal padding. The upper-right language button stays visible while editing, hovering or using the picker. Click the button or focus it and press Enter, Space, Arrow Up or Arrow Down. The searchable combobox opens with the current language in view. Use the arrow keys to move through results. Touchscreens keep the button visible. Search by language or alias and press Enter to choose or Escape to cancel. Choosing Plain text clears the language. Changing the language updates the opening fence and preserves the code. HTML highlighting distinguishes tags, attributes and strings. The editor displays HTML as code and does not run it.

In Visual, press Enter twice at the end of code to continue below the block. This removes an entirely blank block. Shift+Enter keeps a blank line inside the code. Cmd+Enter on macOS or Ctrl+Enter elsewhere exits immediately. Backspace at the start of the line after a code block returns to the end of the code, removing the following line only if it is empty. Backspace at the start of the first code line or Delete at the end of the last removes both fences and keeps the text.

## Tables

In Visual, type `/table` to insert a blank two-column grid. Type directly in the first header cell. Clicking a cell or moving a remote cursor through it keeps the row rendered and hides the pipes and alignment rule.

- Delete removes extra blank lines above a table. At the last separator, Delete moves into the first header cell and Backspace moves to the preceding text. Switch to Markdown to remove the separator.
- In Visual, typing, pasting or inserting inline code just past the final row or on the first blank line below it starts a paragraph. The edit adds only the missing line breaks. Clicking alone leaves the document unchanged. Removing a heading, list or quote marker directly below the grid keeps the text in a separate paragraph.
- At the last separator before the next paragraph, Delete moves to the paragraph. Backspace immediately below a table selects it with a blue outline. A held key cannot delete the table. Typing, pasting or pressing Enter after that first Backspace resumes at the original caret.
- A literal pipe and its escape are one editing unit. Typing, pasting and deleting next to a backslash keep column dividers intact. Dragging text into a cell escapes pipes and converts line breaks to `<br>`. Moving that text to a paragraph restores literal pipes and line breaks.
- Dropping a workspace file on the grid inserts it at the nearer top or bottom edge. The drop indicator follows that edge. Dropping on Properties targets the start of the body.
- Down Arrow from above and Up Arrow from below enter a cell in the nearest row. Right Arrow at the end of the line above enters the first header cell. Left Arrow at the start of the line below enters the end of the last cell. Reverse direction to return to the adjacent line.
- Up and Down leave a selected table, including a rectangle covering every cell. If the table ends the note, Down shows the caret below the grid. Right Arrow at the end of the last cell shows it outside the right edge. Neither action inserts text. Typing there starts a new paragraph. Left Arrow returns to the last cell.
- Home and End move to the start and end of a cell. Word navigation skips hidden outer pipes. Tab and Shift+Tab move between cells. Enter moves down. Tab from the last cell or Enter from the last row adds a row.
- Double-click selects a word and triple-click selects the cell contents. Both stop before the separators. Up and Down move through lines inside a cell before changing rows.
- Shift+Enter inserts a line break in a cell. Cmd+Enter on macOS or Ctrl+Enter elsewhere leaves the table.
- In an editable table, point near a row divider on the left edge or a column divider on the top edge. Click **+** to insert at the highlighted divider. On touchscreens, tap the divider first. The bottom-left corner adds a final row and the top-right corner adds a final column.
- The control overlays the edge without reserving any space. Locking a note hides the control and keeps the same table dimensions. The two append actions remain in the tab order.
- Shift+Left and Shift+Right select text until the edge of a cell. At the edge, or in an empty cell, they extend the selection across columns. Shift+Up and Shift+Down extend it across rows. Reverse direction to shrink it.
- Extending a text selection from an adjacent paragraph stops at the table edge first. The next step crosses the whole grid. From the caret outside a table at the end of a note, Shift+Left selects the last value.
- Cmd+A on macOS or Ctrl+A elsewhere selects the cell contents, then the entire table, then the entire document. A selection spanning cells in one table advances to the table. Holding the shortcut does not advance the selection. Shift+Home and Shift+End select to the start or end of the current cell.
- For a selected table, Escape restores the caret. Backspace or Delete removes the table. Right-clicking any cell and choosing **Delete table** does the same. Deleting the last table below Properties preserves the closing fence and its line break. Undo restores the table and its original spacing in one step. A peer edit cancels a pending table deletion and preserves a caret outside the last cell.
- In a workspace, row and column changes, grid pastes, clearing selected cells and inserting a paragraph with Cmd+Enter or Ctrl+Enter each have a separate undo step.
- Drag across cells or Shift-click another cell to select a rectangle. Holding Command or Ctrl with Shift keeps the same behavior. Right-click a cell for **Select row**, **Select column**, insert, move, sort, alignment and delete actions.
- One outline surrounds a multi-cell selection, including whole rows and columns.
- With a range of cells selected, Delete and Backspace clear values while preserving the grid, even when the range covers every cell. Copy and paste use tab-separated values with quoted multiline cells.
- Paste spreadsheet data into a cell to replace values starting there and add rows or columns as needed. Paste on a blank line outside a table to create a table with the first row as its header. Plain text needs tabs and multiple rows for automatic table creation. Automatic conversion is limited to 10,000 input cells and 10,000 added cells.
- With a range selected, a single value fills it and a matching grid replaces it. A mismatched grid pastes as text in the active cell to protect neighboring data. Undo reverses the paste in one step.

Switch to Markdown to edit the table syntax directly. The grid editor handles rectangular top-level Markdown tables, including rows with indentation or trailing spaces. Malformed rows and nested tables remain available as Markdown.

## Shared editing

The Classy editor binds one CodeMirror document to one Yjs `Y.Text` named `content`. Visual and Markdown formatting commands read CodeMirror’s syntax tree. Visual uses the same inline boundaries to hide delimiters, compute toolbar state and place the caret. Formatting edits change delimiters around text runs so unchanged text retains its collaborative anchors.

Table selections use the same document offsets as text, even when rows scroll out of view. A caret below the final row stays outside the grid when a collaborator types in the last cell. Switching modes reconfigures the existing editor compartment and leaves the selection, undo manager, comment anchors and remote cursors in the same Markdown coordinates. No conversion runs on toggle or save.

Keep Markdown source intact when adding widgets. Each edit must target its original source range. Preserve frontmatter, line endings, wikilinks, embedded paths and table syntax across saves. See [collaboration](collaboration.md) and [files and references](files-and-references.md).

## Verification

The [Drive integration](../development/testing.md#shared-document-and-sync) switches view after editing a heading, checks selection and undo, and verifies convergence with another source editor and a filesystem save. Firefox checks accessible task and linked-image names, table alignment and a remote Yjs cursor crossing the table, image and checkbox. Firefox also checks cell edits, axis selection, edge controls, slash insertion and CRLF tables against the shared Markdown. A keyboard-only check enters a 500-row table, pages through the virtualized document and verifies that only the selected row changes in CodeMirror and Yjs. The check also toggles a task and asserts that all surrounding source, including frontmatter, images, a table and code fences, remains intact.

## Comment drafts

The comment shortcut still works when **Comment button** is off. Reopening a thread or starting a comment on the same selection restores the unsent text while this workspace remains open. Sending clears the matching draft. Reloading the page clears these drafts.

## Keyboard shortcuts

See the [shortcut reference](https://classy.md/docs/shortcuts/). Keep the searchable help list and the editor bindings aligned. A selection in editable text gives the link action priority over global search.

## Command palette

Without an editable selection, press Command+K or Ctrl+K to search notes, folders and actions. Start with `>` to list only actions. Note commands depend on the current selection and its permissions. Use **Switch to Markdown editor** or **Switch to Visual editor** to change the current note.
