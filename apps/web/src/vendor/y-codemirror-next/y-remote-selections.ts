
// @ts-nocheck
// Vendored from y-codemirror.next 0.3.5.
import * as cmView from '@codemirror/view'

import * as cmState from '@codemirror/state'

import * as Y from 'yjs'
import { colorLight as highlight, remoteCursorColor } from '@/lib/collab/palette'
import { ySyncAnnotation, ySyncFacet } from './y-sync'

const activeLabelMs = 1500

export const yRemoteSelectionsTheme = cmView.EditorView.baseTheme({
  '.cm-ySelection': {
  },
  '.cm-yLineSelection': {
    padding: 0,
    margin: '0px 2px 0px 4px'
  },
  '.cm-ySelectionCaret': {
    position: 'relative',
    borderLeft: '1px solid black',
    borderRight: '1px solid black',
    marginLeft: '-1px',
    marginRight: '-1px',
    boxSizing: 'border-box',
    display: 'inline'
  },
  '.cm-ySelectionCaretDot': {
    borderRadius: '50%',
    position: 'absolute',
    width: '.4em',
    height: '.4em',
    top: '-.2em',
    left: '-.2em',
    backgroundColor: 'inherit',
    transition: 'transform .3s ease-in-out',
    boxSizing: 'border-box'
  },
  '.cm-ySelectionCaret:hover > .cm-ySelectionCaretDot, .cm-ySelectionCaret.cm-ySelectionCaret-active > .cm-ySelectionCaretDot': {
    transformOrigin: 'bottom center',
    transform: 'scale(0)'
  },
  '.cm-ySelectionInfo': {
    position: 'absolute',
    top: '-1.05em',
    left: '-1px',
    fontSize: '.75em',
    fontFamily: 'serif',
    fontStyle: 'normal',
    fontWeight: 'normal',
    lineHeight: 'normal',
    userSelect: 'none',
    color: 'white',
    paddingLeft: '2px',
    paddingRight: '2px',
    zIndex: 101,
    transition: 'opacity .3s ease-in-out',
    backgroundColor: 'inherit',
    // these should be separate
    opacity: 0,
    transitionDelay: '0s',
    whiteSpace: 'nowrap'
  },
  '.cm-ySelectionCaret:hover > .cm-ySelectionInfo, .cm-ySelectionInfo.cm-ySelectionInfo-active': {
    opacity: 1,
    transitionDelay: '0s'
  }
})

/**
 * @todo specify the users that actually changed. Currently, we recalculate positions for every user.
 * @type {cmState.AnnotationType<Array<number>>}
 */
export const yRemoteSelectionsAnnotation = cmState.Annotation.define()

class YRemoteCaretWidget extends cmView.WidgetType {
  /**
   * @param {number} clientid
   * @param {string} color
   * @param {boolean} isActive
   * @param {string} name
   */
  constructor (clientid, color, isActive, name) {
    super()
    this.clientid = clientid
    this.color = color
    this.isActive = isActive
    this.name = name
  }

  toDOM () {
    const caret = document.createElement('span')
    caret.className = this.isActive ? 'cm-ySelectionCaret cm-ySelectionCaret-active' : 'cm-ySelectionCaret'
    caret.dataset.clientId = String(this.clientid)
    caret.style.backgroundColor = this.color
    caret.style.borderColor = this.color

    const dot = document.createElement('div')
    dot.className = 'cm-ySelectionCaretDot'

    const info = document.createElement('div')
    info.className = this.isActive ? 'cm-ySelectionInfo cm-ySelectionInfo-active' : 'cm-ySelectionInfo'
    info.textContent = this.name

    caret.append('\u2060', dot, '\u2060', info, '\u2060')
    return caret
  }

  eq (widget) {
    return widget.clientid === this.clientid && widget.color === this.color && widget.isActive === this.isActive && widget.name === this.name
  }

  compare (widget) {
    return widget.clientid === this.clientid && widget.color === this.color && widget.isActive === this.isActive && widget.name === this.name
  }

  updateDOM () {
    return false
  }

  get estimatedHeight () { return -1 }

  ignoreEvent () {
    return true
  }
}

export class YRemoteSelectionsPluginValue {
  decorations: cmView.DecorationSet = cmView.Decoration.none

  /**
   * @param {cmView.EditorView} view
   */
  constructor (view) {
    this.conf = view.state.facet(ySyncFacet)
    this._activeClients = new Map()
    this._activeClientTimers = new Map()
    this._lastCursorActivity = new Map()
    this._localCursorActivityClock = 0
    this._listener = ({ added, updated, removed }, s, t) => {
      const clients = added.concat(updated).concat(removed)
      const localClientId = this.conf.awareness.doc.clientID
      const remoteClients = clients.filter(id => id !== localClientId)
      for (const clientid of added) {
        if (clientid === localClientId) {
          continue
        }
        const activity = this._getCursorActivity(clientid)
        if (activity != null) {
          this._lastCursorActivity.set(clientid, activity)
        }
      }
      for (const clientid of updated) {
        if (clientid === localClientId) {
          continue
        }
        const activity = this._getCursorActivity(clientid)
        const previousActivity = this._lastCursorActivity.get(clientid)
        if (activity != null && activity !== previousActivity) {
          this._lastCursorActivity.set(clientid, activity)
          this._activateClient(view, clientid)
        }
      }
      for (const clientid of removed) {
        this._lastCursorActivity.delete(clientid)
        this._deactivateClient(clientid)
      }
      if (remoteClients.length > 0) {
        view.dispatch({ annotations: [yRemoteSelectionsAnnotation.of([])] })
      }
    }
    this._awareness = this.conf.awareness
    this._awareness.on('change', this._listener)
    /**
     * @type {cmView.DecorationSet}
     */
  }

  destroy () {
    this._awareness.off('change', this._listener)
    this._activeClientTimers.forEach(timer => clearTimeout(timer))
    this._lastCursorActivity.clear()
  }

  _getCursorActivity (clientid) {
    return this.conf.awareness.getStates().get(clientid)?.cursor?.activity
  }

  _activateClient (view, clientid) {
    this._activeClients.set(clientid, true)
    const existingTimer = this._activeClientTimers.get(clientid)
    if (existingTimer) {
      clearTimeout(existingTimer)
    }
    const timer = setTimeout(() => {
      this._activeClientTimers.delete(clientid)
      this._activeClients.delete(clientid)
      view.dispatch({ annotations: [yRemoteSelectionsAnnotation.of([])] })
    }, activeLabelMs)
    this._activeClientTimers.set(clientid, timer)
  }

  _deactivateClient (clientid) {
    this._activeClients.delete(clientid)
    const timer = this._activeClientTimers.get(clientid)
    if (timer) {
      clearTimeout(timer)
      this._activeClientTimers.delete(clientid)
    }
  }

  /**
   * @param {cmView.ViewUpdate} update
   */
  update (update) {
    const ytext = this.conf.ytext
    const ydoc = /** @type {Y.Doc} */ (ytext.doc)
    const awareness = this.conf.awareness
    /**
     * @type {Array<cmState.Range<cmView.Decoration>>}
     */
    const decorations = []
    const localAwarenessState = this.conf.awareness.getLocalState()

    // Keep presence when focus moves to a control, but hide the stale caret.
    if (localAwarenessState != null) {
      const cursor = localAwarenessState.cursor
      if (!update.view.hasFocus || !update.view.dom.ownerDocument.hasFocus()) {
        if (cursor != null) awareness.setLocalStateField('cursor', null)
      } else if (!cursor || update.docChanged || update.selectionSet || update.focusChanged) {
        const sel = update.state.selection.main
        const anchor = Y.createRelativePositionFromTypeIndex(ytext, sel.anchor)
        const head = sel.empty ? anchor : Y.createRelativePositionFromTypeIndex(ytext, sel.head)
        const localEdit = update.transactions.some(tr => tr.docChanged && tr.annotation(ySyncAnnotation) !== this.conf)
        if (localEdit || !cursor ||
            !Y.compareRelativePositions(Y.createRelativePositionFromJSON(cursor.anchor), anchor) ||
            !Y.compareRelativePositions(Y.createRelativePositionFromJSON(cursor.head), head)) {
          awareness.setLocalStateField('cursor', { anchor, head, activity: ++this._localCursorActivityClock })
        }
      }
    }

    // update decorations (remote selections)
    awareness.getStates().forEach((state, clientid) => {
      if (clientid === awareness.doc.clientID) {
        return
      }
      const cursor = state.cursor
      if (cursor == null || cursor.anchor == null || cursor.head == null) {
        return
      }
      const anchor = Y.createAbsolutePositionFromRelativePosition(cursor.anchor, ydoc)
      const head = Y.createAbsolutePositionFromRelativePosition(cursor.head, ydoc)
      if (anchor == null || head == null || anchor.type !== ytext || head.type !== ytext) {
        return
      }
      const { name = 'Anonymous' } = state.user || {}
      // Build decoration styles locally instead of interpolating a peer's CSS.
      const color = remoteCursorColor(state.user?.color)
      const colorLight = highlight(color)
      const start = Math.min(anchor.index, head.index)
      const end = Math.max(anchor.index, head.index)
      const startLine = update.view.state.doc.lineAt(start)
      const endLine = update.view.state.doc.lineAt(end)
      if (startLine.number === endLine.number) {
        // selected content in a single line.
        decorations.push({
          from: start,
          to: end,
          value: cmView.Decoration.mark({
            attributes: { style: `background-color: ${colorLight}` },
            class: 'cm-ySelection'
          })
        })
      } else {
        // selected content in multiple lines
        // first, render text-selection in the first line
        decorations.push({
          from: start,
          to: startLine.from + startLine.length,
          value: cmView.Decoration.mark({
            attributes: { style: `background-color: ${colorLight}` },
            class: 'cm-ySelection'
          })
        })
        // render text-selection in the last line
        decorations.push({
          from: endLine.from,
          to: end,
          value: cmView.Decoration.mark({
            attributes: { style: `background-color: ${colorLight}` },
            class: 'cm-ySelection'
          })
        })
        for (let i = startLine.number + 1; i < endLine.number; i++) {
          const linePos = update.view.state.doc.line(i).from
          decorations.push({
            from: linePos,
            to: linePos,
            value: cmView.Decoration.line({
              attributes: { style: `background-color: ${colorLight}`, class: 'cm-yLineSelection' }
            })
          })
        }
      }
      decorations.push({
        from: head.index,
        to: head.index,
        value: cmView.Decoration.widget({
          side: head.index - anchor.index > 0 ? -1 : 1, // the local cursor should be rendered outside the remote selection
          block: false,
          widget: new YRemoteCaretWidget(clientid, color, this._activeClients.has(clientid), name)
        })
      })
    })
    this.decorations = cmView.Decoration.set(decorations, true)
  }
}

export const yRemoteSelections = cmView.ViewPlugin.fromClass(YRemoteSelectionsPluginValue, {
  decorations: v => v.decorations
})
