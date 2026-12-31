# Interface conventions

## Components

- Add UI primitives through the shadcn registry: `pnpm dlx shadcn@latest add ...`.
- Prefer standard shadcn composition patterns.
- Use `DialogFooter` and `AlertDialogFooter` for dialog actions. Let the parent supply spacing. Keep the footer transparent and free of dividers, negative margins and extra padding.
- Show a border below a document header only while its content is scrolled down. In the workspace sidebar, show the header border when there is content above the visible area and the footer border when there is content below. Hide both when the list fits. Keep pane dimensions stable as borders appear and disappear.
- Keep feature UI in its feature folder; promote to shared components only when reused.
- Compose vanilla shadcn primitives with Tailwind layout classes. Do not invent design-system wrappers until repeated usage proves they remove real duplication.
- Ghost buttons on `bg-popover` inherit the menu hover color, including in dialogs and sheets. Use the shared variant for standard actions.
- Use a small muted ghost button for contextual help links. Use a leading book icon for Classy guides such as **Setup guide** and a trailing arrow at 50% opacity for third-party references such as **LaTeX syntax**.
- Do not use shadcn block code blindly. Adapt blocks into the project structure first: thin route, feature/domain component, shadcn primitives, explicit state flow.

## Errors and empty states

- Give each failure one owner. Use `FieldError` beside invalid inputs, one toast for a failed discrete action, and inline feedback for failed reads. Never duplicate a failure across a field, toast, banner, and page. Reserve alerts that persist across navigation for conditions that require action.
- Set `aria-invalid` on invalid fields and associate the message with the control. Use `field-invalid` for the red border and ring color. Only focus adds the 2px ring at 22% opacity. For grouped inputs, draw it on the group once.
- Keep query errors intact. Never catch a failed read and return an empty collection or null. Treat cancellation as silent. Show a named loading state while a read is pending. Keep table headers and usable cached rows visible during refreshes. Disable actions that depend on unknown permissions or data.
- Use `ErrorPage` for blocking route errors and `NotFoundContent` for confirmed missing pages. Use `getHttpErrorDisplay` for safe error copy and include the request ID when available. Never display a raw exception, stack, or response body. Offer retry only when it can repeat the failed operation safely.
- Use `ReadFeedback` for inline query failures and empty results. For a local list such as keyboard shortcuts, pass `emptyTitle` alone. Keep default and filtered empty messages centered, muted and normal weight. Pass the table column count via `colSpan`. Retry the affected read in place and disable repeat submissions while busy. Keep unrelated content and form edits mounted.
- Show empty results only after a successful read. Distinguish a genuinely empty collection from a filter with no matches. Use muted `CommandEmpty` inside commands and `FieldError` for validation. Never use either as a general page fallback.
- Compose standalone errors and empty states from the shadcn `Empty`, `EmptyHeader`, `EmptyTitle`, and optional `EmptyDescription`. Keep them borderless, centered, and text-only except for the shared illustrations in empty workspaces, Local files and Trash. Use a short sentence-case title, a muted explanation when helpful, and a level-one heading for page titles.
- Put actions in `<EmptyContent className="flex-row justify-center gap-2">` at every width. Every action uses `<Button size="sm">`, including links via `asChild`. Keep labels short, with at most one primary action then an outline secondary action. Omit the action row when there is no action. Never change registry defaults for a product layout.
- Test pending, failed, retry, successful empty, filtered, and cached reads where applicable. Verify action sizes and one-row alignment at mobile and desktop widths when changing fallbacks.
