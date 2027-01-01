import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { afterEach, describe, expect, it } from "vitest";
// @ts-expect-error jsdom is installed for tests without a local type package.
import { JSDOM } from "jsdom";
import {
  Awareness,
  applyAwarenessUpdate,
  encodeAwarenessUpdate,
} from "y-protocols/awareness";
import * as Y from "yjs";

import { classyCollab } from "@/vendor/y-codemirror-next/classy-collab";

type DomGlobals = {
  MutationObserver?: typeof MutationObserver;
  HTMLElement?: typeof HTMLElement;
  Window?: typeof Window;
  cancelAnimationFrame?: typeof cancelAnimationFrame;
  document?: typeof document;
  requestAnimationFrame?: typeof requestAnimationFrame;
  window?: Window & typeof globalThis;
};

type RemotePeer = {
  awareness: Awareness;
  doc: Y.Doc;
};

const previousGlobals: DomGlobals = {};

afterEach(() => {
  restoreDom();
});

describe("classy collab remote presence", () => {
  it("detaches writer-owned undo listeners on every unmount and leaves caller-owned managers usable", () => {
    installDom();
    const doc = new Y.Doc();
    const text = doc.getText("content");
    const listeners = () => doc._observers.get("afterTransaction")?.size ?? 0;
    const baseline = listeners();
    for (let i = 0; i < 3; i++) {
      const view = new EditorView({ extensions: classyCollab(text, null) });
      expect(listeners()).toBeGreaterThan(baseline);
      view.destroy();
      expect(listeners()).toBe(baseline);
    }
    const undoManager = new Y.UndoManager(text);
    const view = new EditorView({ extensions: classyCollab(text, null, { undoManager }) });
    view.destroy();
    text.insert(0, "Owned outside");
    undoManager.undo();
    expect(text.toString()).toBe("");
    undoManager.destroy();
    doc.destroy();
  });

  it("keeps the local cursor idle on unrelated peer edits but reports local typing", () => {
    const { awareness, text, view } = createEditor();
    const peer = new Y.Doc();
    const doc = text.doc!;
    try {
      Y.applyUpdate(peer, Y.encodeStateAsUpdate(doc));
      view.focus();
      view.dispatch({ selection: { anchor: 1 } });
      const activity = () => awareness.getLocalState()?.cursor?.activity;
      const before = activity();
      expect(before).toBeTypeOf("number");
      peer.getText("content").insert(text.length, "!");
      Y.applyUpdate(doc, Y.encodeStateAsUpdate(peer));
      expect(activity()).toBe(before);
      view.dispatch(view.state.replaceSelection("x"), { userEvent: "input.type" });
      expect(activity()).toBeGreaterThan(before);
    } finally {
      view.destroy();
      awareness.destroy();
      doc.destroy();
      peer.destroy();
    }
  });

  it.each([
    ["var(--color-blue-500)", "color-mix(in oklab, var(--color-blue-500) 20%, transparent)"],
    ["#84cc16", "#84cc1633"],
    ["unknown", "#30bced33"],
  ])("derives remote highlights from a supported cursor color (%s)", async (color, expected) => {
    const { awareness, remotePeers, root, text, view } = createEditor();
    try {
      applyRemoteCursor({ awareness, anchor: 33, color, head: 49, name: "Peer", remotePeers, remoteClientId: 2, text });
      await waitForView();
      const sample = document.createElement("span");
      sample.style.backgroundColor = expected;
      expect(sample.style.backgroundColor).toBeTruthy();
      expect(root.querySelector<HTMLElement>(".cm-ySelection")?.style.backgroundColor).toBe(sample.style.backgroundColor);
    } finally {
      view.destroy();
      awareness.destroy();
      text.doc!.destroy();
      for (const peer of remotePeers.values()) {
        peer.awareness.destroy();
        peer.doc.destroy();
      }
    }
  });

  it("renders remote selections and carets", async () => {
    const { awareness, remotePeers, root, text, view } = createEditor();

    applyRemoteCursor({
      awareness,
      anchor: 33,
      color: "#84cc16",
      head: 49,
      name: "BOT",
      remotePeers,
      remoteClientId: 2,
      text,
    });
    await waitForView();

    expect(root.querySelectorAll(".cm-ySelection")).toHaveLength(1);
    expect(root.querySelectorAll(".cm-ySelectionCaret")).toHaveLength(1);
    expect(root.querySelector(".cm-ySelectionCaret")?.getAttribute("data-client-id")).toBe("2");
    expect(root.querySelector(".cm-ySelectionInfo")?.textContent).toBe("BOT");

    view.destroy();
  });

  it("renders another window for the same user as a remote caret", async () => {
    const { awareness, remotePeers, root, text, view } = createEditor();

    applyRemoteCursor({
      awareness,
      anchor: 33,
      color: "#84cc16",
      head: 33,
      name: "Local",
      remotePeers,
      remoteClientId: 2,
      text,
      userId: "local",
    });
    await waitForView();

    expect(root.querySelectorAll(".cm-ySelectionCaret")).toHaveLength(1);
    expect(root.querySelector(".cm-ySelectionInfo")?.textContent).toBe("Local");

    view.destroy();
  });

  it("shows only the updated collaborator label briefly", async () => {
    const { awareness, remotePeers, root, text, view } = createEditor();

    applyRemoteCursor({
      activity: 1,
      awareness,
      anchor: 33,
      color: "#84cc16",
      head: 33,
      name: "BOT",
      remotePeers,
      remoteClientId: 2,
      text,
    });
    applyRemoteCursor({
      activity: 1,
      awareness,
      anchor: 50,
      color: "#0ea5e9",
      head: 50,
      name: "Ada",
      remotePeers,
      remoteClientId: 3,
      text,
    });
    await waitForView();
    await waitForActiveLabelsToExpire();

    applyRemoteCursor({
      activity: 2,
      awareness,
      anchor: 34,
      color: "#84cc16",
      head: 34,
      name: "BOT",
      remotePeers,
      remoteClientId: 2,
      text,
    });
    await waitForView();

    const labels = Array.from(root.querySelectorAll(".cm-ySelectionCaret")).map((caret) => ({
      active: Boolean(caret.querySelector(".cm-ySelectionInfo-active")),
      clientId: caret.getAttribute("data-client-id"),
      text: caret.querySelector(".cm-ySelectionInfo")?.textContent,
    }));

    expect(labels).toEqual([
      { active: true, clientId: "2", text: "BOT" },
      { active: false, clientId: "3", text: "Ada" },
    ]);
    expect(root.querySelector('[data-client-id="2"]')?.classList.contains("cm-ySelectionCaret-active")).toBe(true);
    expect(root.querySelector('[data-client-id="3"]')?.classList.contains("cm-ySelectionCaret-active")).toBe(false);

    await waitForActiveLabelsToExpire();
    expect(root.querySelectorAll(".cm-ySelectionInfo-active")).toHaveLength(0);

    view.destroy();
  });

  it("shows activity when the remote cursor position is unchanged", async () => {
    const { awareness, remotePeers, root, text, view } = createEditor();

    applyRemoteCursor({
      activity: 1,
      awareness,
      anchor: text.length,
      color: "#84cc16",
      head: text.length,
      name: "BOT",
      remotePeers,
      remoteClientId: 2,
      text,
    });
    await waitForView();
    await waitForActiveLabelsToExpire();

    applyRemoteCursor({
      activity: 2,
      awareness,
      anchor: text.length,
      color: "#84cc16",
      head: text.length,
      name: "BOT",
      remotePeers,
      remoteClientId: 2,
      text,
    });
    await waitForView();

    expect(root.querySelector('[data-client-id="2"]')?.classList.contains("cm-ySelectionCaret-active")).toBe(true);
    expect(root.querySelector(".cm-ySelectionInfo-active")?.textContent).toBe("BOT");

    view.destroy();
  });
});

function createEditor() {
  installDom();

  const doc = new Y.Doc();
  doc.clientID = 1;
  const text = doc.getText("content");
  text.insert(0, "# Untitled\n\nStart writing here.\n\nClaude Tag text here.");
  const awareness = new Awareness(doc);
  awareness.setLocalStateField("user", {
    color: "#000000",
    colorLight: "#00000033",
    id: "local",
    name: "Local",
  });

  const root = document.createElement("div");
  document.body.append(root);
  const view = new EditorView({
    parent: root,
    state: EditorState.create({
      doc: text.toString(),
      extensions: [classyCollab(text, awareness)],
    }),
  });

  return { awareness, remotePeers: new Map<number, RemotePeer>(), root, text, view };
}

function applyRemoteCursor({
  awareness,
  activity,
  anchor,
  color,
  head,
  name,
  remotePeers,
  remoteClientId,
  text,
  userId,
}: {
  awareness: Awareness;
  activity?: number;
  anchor: number;
  color: string;
  head: number;
  name: string;
  remotePeers: Map<number, RemotePeer>;
  remoteClientId: number;
  text: Y.Text;
  userId?: string;
}) {
  let peer = remotePeers.get(remoteClientId);
  if (!peer) {
    const doc = new Y.Doc();
    doc.clientID = remoteClientId;
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(text.doc!));
    peer = {
      awareness: new Awareness(doc),
      doc,
    };
    remotePeers.set(remoteClientId, peer);
  }
  const remoteText = peer.doc.getText("content");
  peer.awareness.setLocalState({
    cursor: {
      anchor: Y.createRelativePositionFromTypeIndex(remoteText, anchor),
      activity,
      head: Y.createRelativePositionFromTypeIndex(remoteText, head),
    },
    user: {
      color,
      colorLight: `${color}33`,
      id: userId ?? `remote-${remoteClientId}`,
      name,
    },
  });

  applyAwarenessUpdate(
    awareness,
    encodeAwarenessUpdate(peer.awareness, [remoteClientId]),
    "test",
  );
}

function installDom() {
  const dom = new JSDOM("<!doctype html><html><body></body></html>");
  const requestAnimationFrameShim: typeof requestAnimationFrame = (callback) =>
    setTimeout(() => callback(Date.now()), 0) as unknown as number;
  const cancelAnimationFrameShim: typeof cancelAnimationFrame = (handle) =>
    clearTimeout(handle);

  previousGlobals.document = globalThis.document;
  previousGlobals.window = globalThis.window;
  previousGlobals.Window = globalThis.Window;
  previousGlobals.HTMLElement = globalThis.HTMLElement;
  previousGlobals.MutationObserver = globalThis.MutationObserver;
  previousGlobals.requestAnimationFrame = globalThis.requestAnimationFrame;
  previousGlobals.cancelAnimationFrame = globalThis.cancelAnimationFrame;

  dom.window.requestAnimationFrame = requestAnimationFrameShim;
  dom.window.cancelAnimationFrame = cancelAnimationFrameShim;
  globalThis.document = dom.window.document;
  globalThis.window = dom.window as unknown as Window & typeof globalThis;
  globalThis.Window = dom.window.Window;
  globalThis.HTMLElement = dom.window.HTMLElement;
  globalThis.MutationObserver = dom.window.MutationObserver;
  globalThis.requestAnimationFrame = requestAnimationFrameShim;
  globalThis.cancelAnimationFrame = cancelAnimationFrameShim;
}

function restoreDom() {
  globalThis.document = previousGlobals.document as typeof document;
  globalThis.window = previousGlobals.window as Window & typeof globalThis;
  globalThis.Window = previousGlobals.Window as typeof Window;
  globalThis.HTMLElement = previousGlobals.HTMLElement as typeof HTMLElement;
  globalThis.MutationObserver = previousGlobals.MutationObserver as typeof MutationObserver;
  globalThis.requestAnimationFrame = previousGlobals.requestAnimationFrame as typeof requestAnimationFrame;
  globalThis.cancelAnimationFrame = previousGlobals.cancelAnimationFrame as typeof cancelAnimationFrame;
}

function waitForView() {
  return new Promise((resolve) => setTimeout(resolve, 20));
}

function waitForActiveLabelsToExpire() {
  return new Promise((resolve) => setTimeout(resolve, 1_550));
}
