# Files and references

Files are first-class workspace tree entries. Notes refer to notes and files through stable Markdown links, wikilinks, and embeds rather than persisted app/API URLs.

## Viewing files

Select a sidebar file to open it in the workspace. The URL identifies the file by ID, so a rename does not break a copied link. Open the **File actions** (⋯) menu in the header to copy this link or download the original file. Select **Updated** in the header to open **File details**, even from Backlinks. The panel shows the file name, MIME type, size, location, and the Created and Updated dates. The Backlinks tab lists each note you can read that links to or embeds this file, once per note. Select a backlink to open its source.

Files inherit access from their containing folder. At the workspace root, access comes from workspace membership. Copying a link grants no new access. Manage access from the containing folder’s Share dialog or workspace member settings. Those changes affect the whole folder or workspace.

Type `/file` to upload one or more files or select an existing file from Workspace. Both the file and image pickers support searching by filename or folder. Use the arrow keys to highlight a result and Enter to insert it. Selecting a file inserts a link or embed using the workspace link settings.

Type `/image` to open the image picker. In Upload, drop an image or click anywhere in **Upload files** to browse. Workspace shows each image with a square thumbnail beside its name. Choosing a row or completing an upload inserts the image immediately. Press Escape or click outside the picker to dismiss it. The picker follows its position in the note as you scroll and hides while that position is out of view. Workspaces that disable image uploads offer only existing images.

In Visual, hover over an image to show the toolbar in its upper-right corner. Selecting the image keeps the toolbar visible. As you scroll through a tall image, the toolbar stays just below the editor header until the bottom of the image scrolls past it. Link and ALT open the same width field below the toolbar, or above it near the bottom of the editor. The toolbar stays in place. You can set a link, edit alt text or comment where permitted. Choose **ALT** to enter a description in the toolbar. Press Enter to save or Escape to discard it. Under **Image options**, choose **Download** to save the original file. You can also open the file or copy its link. Backspace or Delete removes only the reference in this note. The file remains in the workspace.

With Visual and file previews enabled, use `![[assets/report.pdf]]` for the first page or `[[assets/report.pdf]]` for a link. Markdown images such as `![Plan](assets/plan.png)` work too. In Markdown mode, type `![[` and choose an image to insert a single embed marker. Clicking or double-clicking an inline image keeps it in place. Other file embeds have controls to copy a file link and, in editable notes, remove the embed. Select an embedded PDF, file card, or the filename below an inline player to open the file in the same workspace tab. Use browser Back to return to the note. Hover cards keep audio and video controls separate from the link below the player. A replacement under the same attachment ID refreshes the embed and opens the new PDF at page one.

- File previews show a small centered spinner and “Loading preview…” until the file is ready. Images appear centered at their natural size and scale down proportionally to fit the available width and height. Images and PDFs share zoom controls from 25% to 400%. Select the percentage to reset to 100%. PDFs also have page navigation. PDF pages render as canvases without text selection, annotations or search.
- Video and audio use browser playback controls. Codec support depends on the browser. Workspace settings control whether new audio and video uploads are allowed.
- Other documents show their type, size and a download action. A failed preview can be retried in place.

## Product rules

- The upload folder path is relative and slash-separated. After NFC normalization and trimming, the entire path is limited to 240 UTF-16 code units and each folder name to 180 UTF-8 bytes.
- Persisted note content should use standard relative Markdown paths.
- The app resolves local file and note references using workspace context plus the source note folder.
- Reference indexing runs when note content is persisted. Typing before an existing link updates its position while preserving its target and backlink. A folder move refreshes unchanged relative references in batches. It does not create edits or history entries for notes whose Markdown stays the same.
- Uploads and imports index new notes and refresh existing sources whose links could resolve differently. Candidate selection scans reference metadata in pages, including unresolved aliases. A full workspace rebuild remains available to repair the index.
- Renaming or moving a note, file or folder also schedules link repair. If a source is temporarily unavailable, Classy retries that source and keeps the original target IDs even if someone reuses the path.
- Rewrites follow target IDs and verify the source Markdown before changing it. A newly ambiguous path expands to keep its existing target. A leading slash distinguishes a workspace-root target from a sibling. Relative paths use the new parent after a move. A locked or concurrently changed note is left alone and a rewrite conflict is recorded. New targets trigger a check of matching unresolved references. Moving or restoring a folder preserves unrelated ambiguous links. The Markdown, history and reference index for each edited source commit together.
- File rename, move, and restore collisions should keep the extension at the end, for example `report 1.png`.
- Folder deletion and restore preserve a file’s availability. An incomplete upload never becomes a ready file on restore. A replacement reuses neither a trashed file’s object key nor its bytes. Purge checks for other references before removing a legacy object.
- Folder `edit` access permits uploads and renames. Moving an attachment requires `full_access` on its current folder and at least `edit` on its destination. Root files require membership.
- Folder `full_access` permits trash and restore. Permanent deletion requires a workspace administrator or owner.
- ZIP archives are unsupported as attachments. Use **Import…** in the workspace menu for Markdown or Obsidian archives.
- A sidebar upload updates one notification as it runs. If a file is skipped, the notification names the first affected file and explains the reason. Partial uploads also show what was added.
- Image, audio, video and document uploads start enabled. Explicit restrictions, per-file limits and workspace storage quotas still apply. Resuming a reserved upload checks the current workspace rules before accepting the bytes. The claim and publication each verify access to the current destination. Losing access during transfer prevents publication.
- Sharing a note does not grant access to arbitrary referenced files or to upload files under hidden parent folders.
- File reserve, upload, and resolve responses for shared-only users must project generated paths through the visible shared tree.
- Unresolved local-looking references should be preserved and surfaced as unresolved refs, not silently discarded.

## Related docs

- [Architecture](../../ARCHITECTURE.md)
- [Workspaces](./workspaces.md)
