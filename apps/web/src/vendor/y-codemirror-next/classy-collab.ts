import { Prec, type Extension } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import * as Y from "yjs";

import {
  YSyncConfig,
  ySync,
  ySyncFacet,
} from "@/vendor/y-codemirror-next/y-sync";
import {
  yRemoteSelections,
  yRemoteSelectionsTheme,
} from "@/vendor/y-codemirror-next/y-remote-selections";
import {
  YUndoManagerConfig,
  redo,
  undo,
  yUndoManager,
  yUndoManagerFacet,
  yUndoManagerKeymap,
} from "@/vendor/y-codemirror-next/y-undomanager";

type ClassyCollabOptions = {
  undoManager?: Y.UndoManager | false;
};

// Vendored composition of y-codemirror.next 0.3.5's yCollab with Classy's
// patched remote-selection renderer.
export function classyCollab(
  ytext: Y.Text,
  awareness: unknown,
  { undoManager }: ClassyCollabOptions = {},
): Extension {
  const ownsUndoManager = undoManager === undefined;
  // An applied update may have a null origin, just like a local edit.
  undoManager ??= new Y.UndoManager(ytext, {
    captureTransaction: (transaction) => transaction.local,
  });
  const ySyncConfig = new YSyncConfig(ytext, awareness, undoManager || null);
  const plugins: Array<Extension> = [
    ySyncFacet.of(ySyncConfig),
    ySync,
  ];

  if (awareness) {
    plugins.push(
      yRemoteSelectionsTheme,
      yRemoteSelections,
    );
  }

  if (undoManager !== false) {
    plugins.push(
      yUndoManagerFacet.of(new YUndoManagerConfig(undoManager, ownsUndoManager)),
      yUndoManager,
      Prec.high(keymap.of(yUndoManagerKeymap)),
      EditorView.domEventHandlers({
        beforeinput(event, view) {
          if (event.inputType === "historyUndo") {
            return undo(view);
          }
          if (event.inputType === "historyRedo") {
            return redo(view);
          }
          return false;
        },
      }),
    );
  }

  return plugins;
}
