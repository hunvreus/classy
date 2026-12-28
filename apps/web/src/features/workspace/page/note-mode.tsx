import { useMemo, useState } from "react";
import { Code2 as CodeXml, PenLine } from "@/components/icons";
import { shortcutLabel } from "@/lib/editor/shortcuts";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { editorModes, type EditorPreviewPreferences } from "@/lib/editor/preferences";

export function useNoteMode(userId: string, noteId: string | undefined, defaults: EditorPreviewPreferences) {
  const key = noteId && `classy:editor:${userId}:${noteId}`;
  const [overrides, remember] = useState<Record<string, boolean>>({});
  const visual = useMemo(() => {
    if (!key) return defaults.markdown;
    const current = overrides[key];
    if (current !== undefined) return current;
    try {
      const stored = localStorage.getItem(key);
      if (stored === "live" || stored === "source") return stored === "live";
    } catch {
      // Private browsing can block storage.
    }
    return defaults.markdown;
  }, [key, overrides, defaults.markdown]);
  const previews = useMemo(() => ({ ...defaults, markdown: visual }), [defaults, visual]);

  function select(next: boolean) {
    if (!key || next === visual) return;
    remember(values => ({ ...values, [key]: next }));
    try {
      localStorage.setItem(key, next ? "live" : "source");
    } catch {
      // Keep the in-memory choice for this workspace session.
    }
  }

  return { previews, select };
}

export function NoteModeToggle({ visual, onChange }: { visual: boolean; onChange: (visual: boolean) => void }) {
  const current = editorModes.find(item => item.value === (visual ? "live" : "source"))!;
  const next = editorModes.find(item => item.value !== current.value)!;
  const Icon = visual ? CodeXml : PenLine;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          aria-label={`Editor: ${current.label}`}
          aria-description={`Switch to ${next.label}`}
          aria-keyshortcuts="Control+Shift+E Meta+Shift+E"
          className="text-muted-foreground hover:text-foreground"
          onClick={() => onChange(!visual)}
          type="button"
          variant="ghost"
          size="icon-sm"
        >
          <Icon />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom">
        Switch to {next.label} <Kbd>{shortcutLabel("mode")}</Kbd>
      </TooltipContent>
    </Tooltip>
  );
}
