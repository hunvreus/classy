# Comments, activity, and history

Comments, activity, and history are separate product surfaces. They often appear together in the note UI, but they have different sources of truth and retention rules.

## Comments

Comments are note-scoped discussion threads anchored to editor positions.

Stored tables:

- `comment_threads`: note, anchor range, created text, creator, resolver, and timestamps.
- `comment_messages`: ordered messages inside a thread.

Behavior:

- Listing comments requires view access to the note.
- Creating a thread or reply requires comment access.
- Threads store `anchorStart`, `anchorEnd` and `createdText`. Relative positions refer to the same Y.Text as the editor. Automatic link rewrites patch the existing document, including while the note is closed, so unrelated anchors stay attached.
- Resolving or unresolving a thread requires comment access.
- Editing/deleting a message requires ownership of that message.
- Deleting the first message deletes the whole thread.
- Resolved threads cannot receive new replies or message edits/deletes through the normal service path.
- Agent-authored comments store `agentId` as the actor and leave `userId` unset. The agent creator is credential provenance, not comment authorship or permission authority.

Workspace SSE can emit `comments.invalidate`; clients should invalidate comment queries rather than patching local comment state by hand.

## Activity

Activity is durable workspace history stored in `events`. It is for structural and sharing events, not every editor keystroke.

Current note activity event types:

| Event | Meaning |
| --- | --- |
| `note.created` | Note was created or duplicated. |
| `note.renamed` | Note name changed. |
| `note.moved` | Note parent/path changed. |
| `note.locked` / `note.unlocked` | Note edit lock changed. |
| `note.trashed` / `note.restored` | Note trash state changed. |
| `note.duplicated` | Copy was created from a source note. |
| `share.created` / `share.updated` / `share.removed` | Resource sharing changed. |
| `ref.rewritten` / `ref.rewrite_conflict` | Reference rewrite succeeded or hit a conflict. |

Note activity listing requires view access on the note, including trashed notes when explicitly loaded by the service. Activity reads are capped at the most recent 100 events.

Workspace SSE can emit `activity.invalidate`. Clients should refresh the relevant activity query; SSE events are wake signals, not the activity source of truth.

Do not record user-private preferences such as favorites in shared activity events.

## History

History is content snapshot state, separate from activity.

Stored tables:

- `note_versions`: numbered note snapshots with name, content, trigger, primary actor, and creation time.
- `note_version_actors`: user/agent actors seen during the snapshot window.
- `note_edit_buffers`: short-lived edit ranges collected between snapshots.
- `note_version_attributions`: collapsed per-version attribution payloads derived from edit buffers.

Agent-originated snapshots and edit buffers use the agent actor. Collab flush authorization checks the agent's active grants instead of falling back to the creator user's note access.

Snapshot rules:

- Edit snapshots are throttled by `SNAPSHOT_INTERVAL_MS` of 3 minutes.
- Closing an active room can force a snapshot when content changed.
- A snapshot is skipped when the latest stored snapshot already matches the note name and content.
- Attribution is best-effort: if multiple actors overlap ambiguously, a hunk can have no resolved actor.
- Edit buffers are pruned after attribution is collapsed for a snapshot.

History should answer "what changed in this saved version." Activity should answer "what product action happened." Comments should answer "what discussion is attached to this note."

## Related docs

- [Collaboration](./collaboration.md)
- [Sharing and permissions](./sharing-and-permissions.md)
- [Agent API](../api/agent.md)
