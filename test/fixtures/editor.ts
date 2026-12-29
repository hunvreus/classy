// Compile the real property widget before DOM query timeouts and fake clocks start.
import '@/features/workspace/editor/property-table'

// CodeMirror measures text after widget updates. jsdom has no Range geometry.
Range.prototype.getClientRects ??= () => document.body.getClientRects()
Range.prototype.getBoundingClientRect ??= () => new DOMRect()
