import { Compartment, type Extension } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { useEffect, useMemo, useRef, useState, type RefObject } from "react";

// A view may be created asynchronously when a snapshot hands off to Yjs.
// Both creation and subsequent reconfiguration must use the same options.
export function useEditorCompartment<T>(
  viewRef: RefObject<EditorView | null>,
  context: RefObject<T>,
  build: (value: T) => Extension,
) {
  const [slot] = useState(() => new Compartment());
  const latest = useRef(build);
  latest.current = build;

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    // React can render from inside a CodeMirror update. Dispatch after it finishes.
    const timeout = window.setTimeout(() => {
      if (viewRef.current === view) {
        view.dispatch({ effects: slot.reconfigure(build(context.current)) });
      }
    }, 0);
    return () => window.clearTimeout(timeout);
  }, [build, context, slot, viewRef]);

  return useMemo(() => ({
    of: (value: T) => slot.of(latest.current(value)),
    reconfigure: (value: T) => slot.reconfigure(latest.current(value)),
  }), [slot]);
}
