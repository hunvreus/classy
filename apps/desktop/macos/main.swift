import Cocoa
import WebKit
import UserNotifications
import FileProvider

@MainActor
private final class IssueList: NSScrollView, NSTableViewDataSource, NSTableViewDelegate {
    let table = NSTableView()
    private let rows: [SyncIssue]

    init(_ rows: [SyncIssue]) {
        self.rows = rows
        super.init(frame: NSRect(x: 0, y: 0, width: 440, height: min(6, rows.count) * 52 + 4))
        hasVerticalScroller = true
        borderType = .bezelBorder
        table.frame = contentView.bounds
        table.headerView = nil
        table.rowHeight = 50
        table.allowsEmptySelection = false
        table.columnAutoresizingStyle = .uniformColumnAutoresizingStyle
        let column = NSTableColumn(identifier: .init("file"))
        column.width = 414
        table.addTableColumn(column)
        table.delegate = self
        table.dataSource = self
        documentView = table
        table.selectRowIndexes([0], byExtendingSelection: false)
    }

    required init?(coder: NSCoder) { nil }

    func numberOfRows(in tableView: NSTableView) -> Int { rows.count }

    func tableView(_ tableView: NSTableView, viewFor column: NSTableColumn?, row: Int) -> NSView? {
        let issue = rows[row]
        let path = NSTextField(labelWithString: issue.path)
        path.lineBreakMode = .byTruncatingMiddle
        let reason = NSTextField(labelWithString: issue.reason)
        reason.font = .preferredFont(forTextStyle: .callout)
        reason.textColor = .secondaryLabelColor
        reason.lineBreakMode = .byTruncatingTail
        let stack = NSStackView(views: [path, reason])
        stack.orientation = .vertical
        stack.alignment = .leading
        stack.spacing = 3
        stack.toolTip = issue.path + " — " + issue.reason
        return stack
    }
}

@MainActor
final class Desktop: NSObject, NSApplicationDelegate, WKUIDelegate, NSMenuItemValidation {
    private let defaults: UserDefaults
    private var hostPanel: NSPanel?
    private var browser: WKWebView?
    // A remote /login page has the same URL. Only the bundled document receives this value.
    private var loginTicket: String?
    private var web: WKWebView {
        if let browser { return browser }
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        let view = WKWebView(frame: .zero, configuration: config)
        view.uiDelegate = self
        config.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "classySignIn")
        config.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "hosts")
        window.contentView = view
        browser = view
        return view
    }
    private let signIn = BrowserSignIn()

    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
    }

    private let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 460, height: 610),
                                  styleMask: [.titled, .closable, .resizable, .miniaturizable], backing: .buffered, defer: false)
    private let status = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
    private var driveLogin: DriveLogin?
    private var restartLogin = false
    private var origin: URL!
    private var replica: Replica?
    private var watcher: DriveWatch?
    private var syncPending = false
    private var syncing = false {
        didSet {
            if !syncing && syncPending {
                syncPending = false
                Task { self.sync() }
            }
        }
    }
    private var driveReady = false
    private var retrySync = false
    private var changingFolder = false { didSet { refresh() } }
    private var detail = ""
    private var issues: [SyncIssue] = []
    private var paused: Bool {
        get { defaults.bool(forKey: "paused") }
        set {
            defaults.set(newValue, forKey: "paused")
            if newValue { stopWatcher() }
        }
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        let menu = NSMenu()
        let app = menu.addItem(withTitle: "Classy", action: nil, keyEquivalent: "")
        app.submenu = NSMenu()
        app.submenu?.addItem(withTitle: "Close window", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        app.submenu?.addItem(withTitle: "Quit Classy", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        let edit = menu.addItem(withTitle: "Edit", action: nil, keyEquivalent: "")
        edit.submenu = NSMenu()
        for (title, action, key) in [("Undo","undo:","z"), ("Redo","redo:","Z"), ("Cut","cut:","x"),
                                     ("Copy","copy:","c"), ("Paste","paste:","v"), ("Select All","selectAll:","a")] {
            edit.submenu?.addItem(withTitle: title, action: Selector(action), keyEquivalent: key)
        }
        NSApp.mainMenu = menu
        window.title = "Sign in to Classy Drive"
        window.isReleasedWhenClosed = false
        window.center()
        if let data = defaults.data(forKey: "replica") {
            do { replica = try JSONDecoder().decode(Replica.self, from: data) }
            catch {
                let alert = NSAlert()
                alert.messageText = "Cannot read Drive settings"
                alert.informativeText = "Your saved connection was left untouched. Check your settings before reconnecting."
                alert.runModal()
                NSApp.terminate(nil)
                return
            }
        }
        origin = replica?.origin ?? Servers(defaults).selected
        if replica == nil && !paused { connect() }
        refresh()
        sync()
        Timer.scheduledTimer(timeInterval: 30, target: self, selector: #selector(checkDrive), userInfo: nil, repeats: true)
        NSWorkspace.shared.notificationCenter.addObserver(self, selector: #selector(wakeDrive), name: NSWorkspace.didWakeNotification, object: nil)
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping @MainActor @Sendable (Bool) -> Void) {
        let dialog = NSAlert()
        dialog.messageText = frame.securityOrigin.host
        dialog.informativeText = message
        dialog.addButton(withTitle: "Continue")
        dialog.addButton(withTitle: "Cancel")
        completionHandler(dialog.runModal() == .alertFirstButtonReturn)
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        if !changingFolder {
            status.button?.performClick(nil)
        } else if window.isVisible { show() }
        return true
    }

    private var driveStatus: String {
        if changingFolder { return replica == nil ? "Connecting…" : "Disconnecting…" }
        if !issues.isEmpty { return issues.count == 1 ? "1 file couldn’t sync" : "\(issues.count) files couldn’t sync" }
        if !detail.isEmpty { return "Drive needs attention" }
        guard let replica else { return "Drive disconnected" }
        if paused { return "Drive paused" }
        if syncing { return replica.isDrive && !driveReady ? "Connecting…" : "Syncing…" }
        if replica.isDrive { return driveReady ? replica.mode.title : "Drive unavailable" }
        return "Up to date"
    }

    private func refresh() {
        let previous = Set(issues)
        issues = replica.map { SyncIssue.load(device: $0.device, folder: $0.folder) } ?? []
        let state = driveStatus
        if !Set(issues).isSubset(of: previous) {
            Task {
                let center = UNUserNotificationCenter.current()
                guard (try? await center.requestAuthorization(options: [.alert])) == true else { return }
                let content = UNMutableNotificationContent()
                content.title = state
                content.body = "Open the Drive menu to review the files kept on this computer."
                try? await center.add(UNNotificationRequest(identifier: "sync-issues", content: content, trigger: nil))
            }
        }
        status.button?.title = "Drive"
        status.button?.toolTip = state
        status.button?.image = NSImage(systemSymbolName: !issues.isEmpty || !detail.isEmpty ? "exclamationmark.triangle" :
            paused ? "pause.circle" : changingFolder || syncing ? "arrow.triangle.2.circlepath" : "externaldrive",
            accessibilityDescription: state)
        status.button?.imagePosition = .imageLeading
        let menu = NSMenu()
        func item(_ title: String, _ action: Selector) {
            menu.addItem(withTitle: title, action: action, keyEquivalent: "").target = self
        }
        menu.addItem(withTitle: state, action: nil, keyEquivalent: "")
        menu.addItem(.separator())
        let isDrive = replica?.isDrive == true
        if !issues.isEmpty { item("View issues…", #selector(viewIssues)) }
        if !changingFolder && !detail.isEmpty { item(isDrive ? "Review Drive issue…" : "Review sync issue…", #selector(review)) }
        if !changingFolder, let replica {
            if isDrive {
                if !paused && !syncing { item(driveReady ? "Refresh Drive" : "Retry connection", #selector(sync)) }
                if paused && !syncing {
                    item(replica.mode == .offline ? "Use on demand" : "Make available offline", #selector(changeStorage))
                }
                if !paused && driveReady { item("Open Classy Drive", #selector(openFolder)) }
            } else { item("Open sync folder", #selector(openFolder)) }
            if !syncing {
                item(paused ? "Resume" : "Pause", #selector(toggle))
            }
            if !syncing && !paused && !isDrive {
                item("Publish new Markdown file…", #selector(publish))
                item("Sync now", #selector(sync))
            }
            if !syncing { item(isDrive ? "Disconnect Drive…" : "Disconnect folder…", #selector(disconnect)) }
        } else if !changingFolder {
            item("Connect Classy Drive…", #selector(connect))
            item("Manage servers…", #selector(changeServer))
        }
        menu.addItem(.separator())
        item("Quit Classy Drive", #selector(quit))
        status.menu = menu
    }

    @objc func quit() { NSApp.terminate(nil) }
    @objc func show() { NSApp.activate(); window.makeKeyAndOrderFront(nil) }
    @objc func openFolder() {
        guard let replica else { return }
        if let folder = replica.folder { NSWorkspace.shared.open(folder); return }
        Task {
            do { try await DriveHost.perform("open", device: replica.device) }
            catch { detail = error.localizedDescription; refresh() }
        }
    }

    @objc func toggle() {
        guard let replica, !syncing, !changingFolder else { return }
        if replica.isDrive && !paused {
            syncing = true
            refresh()
            Task {
                defer { syncing = false; refresh() }
                do {
                    try await DriveHost.perform("pause", device: replica.device)
                    driveReady = false
                    paused = true
                } catch { detail = error.localizedDescription }
            }
            return
        }
        paused.toggle()
        refresh()
        sync()
    }
    @objc func changeStorage() {
        guard var replica, replica.isDrive, paused, !syncing else { return }
        replica.mode = replica.mode == .offline ? .onDemand : .offline
        do { try remember(replica); refresh() }
        catch { detail = error.localizedDescription; refresh() }
    }

    func validateMenuItem(_ item: NSMenuItem) -> Bool {
        item.action != #selector(changeServer) || canChangeServer
    }

    private var canChangeServer: Bool {
        replica == nil && (!changingFolder || driveLogin != nil) && !signIn.active
    }

    @objc func changeServer() {
        guard canChangeServer else { return }
        if let hostPanel { hostPanel.makeKeyAndOrderFront(nil); return }
        if loginTicket != nil, let browser, browser.url?.path == "/login", window.contentView === browser {
            show()
            browser.evaluateJavaScript("window.classyManageHosts?.(); true")
            return
        }
        guard let file = Bundle.main.url(forResource: "index", withExtension: "html", subdirectory: "hosts") else {
            let alert = NSAlert()
            alert.messageText = "The host manager is missing. Reinstall Classy."
            alert.runModal()
            return
        }
        let panel = NSPanel(contentRect: NSRect(x: 0, y: 0, width: 420, height: 336),
                            styleMask: [.titled], backing: .buffered, defer: true)
        panel.title = "Manage servers"
        panel.isReleasedWhenClosed = false
        hostPanel = panel
        // Only the bundled view gets the host list. Remote pages can request opening it.
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "hosts")
        let view = WKWebView(frame: panel.contentView!.bounds, configuration: config)
        panel.contentView = view
        view.loadFileURL(file, allowingReadAccessTo: file.deletingLastPathComponent())
        NSApp.activate()
        if window.isVisible {
            window.beginSheet(panel)
        } else {
            panel.center()
            panel.makeKeyAndOrderFront(nil)
        }
    }

    private func useServer(_ url: URL, from servers: Servers) {
        guard canChangeServer, servers.list.contains(url) else { return }
        servers.commit(url, to: defaults)
        guard origin != url else { return }
        origin = url
        if let driveLogin {
            restartLogin = true
            driveLogin.cancel()
        } else {
            connect()
        }
    }

    private func authenticateDrive() async throws {
        let view = web
        let login = DriveLogin(origin: origin, window: window)
        driveLogin = login
        defer {
            if !restartLogin { window.orderOut(nil) }
            driveLogin = nil
            signIn.cancel()
        }
        let ticket = UUID().uuidString
        loginTicket = ticket
        defer { loginTicket = nil }
        try await login.run(view, ticket: ticket)
    }

    private func discardBrowser() {
        signIn.cancel()
        browser?.navigationDelegate = nil
        browser?.stopLoading()
        loginTicket = nil
        for name in ["classySignIn", "hosts"] {
            browser?.configuration.userContentController.removeScriptMessageHandler(forName: name, contentWorld: .page)
        }
        browser = nil
    }

    private func finishSetup() {
        discardBrowser()
        if !restartLogin { window.contentView = nil }
        changingFolder = false
        if restartLogin { restartLogin = false; connect() }
    }

    @objc func connect() {
        guard replica == nil, !changingFolder else { return }
        changingFolder = true
        Task {
            defer { finishSetup() }
            do {
                try await authenticateDrive()
                let linked = try await Account(origin: origin, web: web).connect()
                try remember(linked)
                detail = ""
                paused = false
                run(nil)
            } catch is CancellationError { return }
            catch { detail = error.localizedDescription; refresh(); review() }
        }
    }

    private func remember(_ linked: Replica) throws {
        defaults.set(try JSONEncoder().encode(linked), forKey: "replica")
        replica = linked
    }

    @objc func publish() {
        guard let replica, !paused, !syncing else { return }
        let picker = NSOpenPanel()
        picker.directoryURL = replica.folder
        picker.resolvesAliases = false
        picker.message = "Select a new .md file inside your synced folder to share it with people who have access to its Classy folder."
        picker.prompt = "Publish"
        guard picker.runModal() == .OK, let file = picker.url else { return }
        run(.publish(file))
    }

    @objc func disconnect() {
        guard let replica, !syncing, !changingFolder else { return }
        NSApp.activate()
        let dialog = NSAlert()
        dialog.messageText = "Revoke this device and stop syncing?"
        dialog.informativeText = replica.isDrive
            ? "Save your changes and close open files first. Disconnecting removes access through Finder."
            : "Local documents and recovery copies will remain on this Mac."
        dialog.addButton(withTitle: "Disconnect")
        dialog.addButton(withTitle: "Cancel")
        guard dialog.runModal() == .alertFirstButtonReturn else { return }
        changingFolder = true
        Task {
            defer { finishSetup() }
            do {
                try await authenticateDrive()
                let account = Account(origin: origin, web: web)
                guard try await account.owner() == replica.owner else {
                    throw Failure.message("Sign in with the account that connected this Drive.")
                }
                paused = true
                if replica.isDrive {
                    try await DriveHost.perform("remove", device: replica.device, keepCredential: true)
                    driveReady = false
                }
                _ = try await account.request("sync/devices/" + replica.device, method: "DELETE")
                try replica.forget()
                defaults.removeObject(forKey: "replica")
                self.replica = nil
                detail = ""
                paused = false
            } catch is CancellationError { return }
            catch { detail = error.localizedDescription; review() }
        }
    }

    private struct Missing: Decodable {
        let handle: String
        let id: String
        let rev: Int
        let path: String
    }

    private func reviewMissing(_ missing: Missing) {
        let dialog = NSAlert()
        dialog.messageText = "Missing local file"
        dialog.informativeText = missing.path + "\n\nThe note is still in Classy. Restore a local copy or open the note to review it before moving it or sending it to Trash."
        dialog.addButton(withTitle: "Close")
        dialog.addButton(withTitle: "Open in Classy")
        dialog.addButton(withTitle: "Restore local copy")
        switch dialog.runModal() {
        case .alertSecondButtonReturn:
            let url = origin.appendingPathComponent(missing.handle).appendingPathComponent("notes").appendingPathComponent(missing.id)
            NSWorkspace.shared.open(url)
        case .alertThirdButtonReturn:
            run(.restore("\(missing.id):\(missing.rev)"))
        default: break
        }
    }

    private var missingFile: Missing? {
        let prefix = "Error: Missing "
        guard detail.hasPrefix(prefix),
              let line = detail.dropFirst(prefix.count).split(separator: "\n").first else { return nil }
        return try? JSONDecoder().decode(Missing.self, from: Data(line.utf8))
    }

    private struct Copies: Decodable {
        let local: String
        let remote: String
    }

    private func reviewAttachment() -> Bool {
        for message in detail.split(separator: "\n") {
            let line = String(message)
            guard let range = line.range(of: #"(?<=Attachment conflict )[a-zA-Z0-9_-]+:[0-9]+:[a-f0-9]{64} "#, options: .regularExpression),
                  let files = try? JSONDecoder().decode(Copies.self, from: Data(line[range.upperBound...].utf8)) else { continue }
            let key = String(line[range].dropLast())
            let dialog = NSAlert()
            dialog.messageText = "Both copies of this attachment changed"
            dialog.informativeText = "Local copy\n" + files.local + "\n\nServer copy\n" + files.remote
            dialog.addButton(withTitle: "Close")
            dialog.addButton(withTitle: "Show copies")
            dialog.addButton(withTitle: "Publish local file")
            dialog.addButton(withTitle: "Use server copy")
            let choice = dialog.runModal()
            switch choice {
            case .alertSecondButtonReturn:
                NSWorkspace.shared.activateFileViewerSelecting([URL(fileURLWithPath: files.local), URL(fileURLWithPath: files.remote)])
            case .alertThirdButtonReturn: run(.resolve("publish:" + key))
            default:
                if choice.rawValue == NSApplication.ModalResponse.alertFirstButtonReturn.rawValue + 3 {
                    run(.resolve("download:" + key))
                }
            }
            return true
        }
        return false
    }

    @objc private func viewIssues() {
        guard let replica, !issues.isEmpty else { return }
        NSApp.activate()
        let rows = issues
        let dialog = NSAlert()
        dialog.messageText = "Sync issues"
        dialog.informativeText = "These files are still on your computer."
        let list = IssueList(rows)
        dialog.accessoryView = list
        dialog.addButton(withTitle: "Close")
        dialog.addButton(withTitle: "Show in Finder")
        if !paused && !syncing { dialog.addButton(withTitle: "Retry") }
        let action = dialog.runModal()
        guard rows.indices.contains(list.table.selectedRow) else { return }
        let row = rows[list.table.selectedRow]
        switch action {
        case .alertSecondButtonReturn:
            if let folder = replica.folder {
                guard !row.path.split(separator: "/").contains("..") else { return }
                NSWorkspace.shared.activateFileViewerSelecting([folder.appendingPathComponent(row.path)])
            } else if let id = row.identifier {
                Task {
                    let domain = NSFileProviderDomain(identifier: .init(replica.device), displayName: "Classy Drive")
                    if let url = try? await NSFileProviderManager(for: domain)?.getUserVisibleURL(for: .init(id)) {
                        NSWorkspace.shared.activateFileViewerSelecting([url])
                    } else { openFolder() }
                }
            }
        case .alertThirdButtonReturn:
            if replica.isDrive {
                Task {
                    do { try await DriveHost.perform("retry", device: replica.device) }
                    catch { detail = error.localizedDescription; refresh() }
                }
            } else { sync() }
        default: break
        }
    }

    @objc func review() {
        NSApp.activate()
        if replica?.isDrive == true {
            let dialog = NSAlert()
            dialog.messageText = "Classy Drive"
            dialog.informativeText = String(detail.prefix(1400))
            dialog.runModal()
            return
        }
        if !syncing, !paused, let missing = missingFile {
            reviewMissing(missing)
            return
        }
        if !syncing, !paused, reviewAttachment() { return }
        let dialog = NSAlert()
        dialog.messageText = "Classy sync"
        dialog.informativeText = String(detail.prefix(1400))
        dialog.addButton(withTitle: "Close")
        guard let range = detail.range(of: #"(?<=Conflict )[0-9a-f-]+:[0-9]+"#, options: .regularExpression),
              !syncing, !paused else { dialog.runModal(); return }
        let resolution = String(detail[range])
        dialog.informativeText += "\nCompare the server copy with your local Markdown. Edit and save your local file before publishing."
        dialog.addButton(withTitle: "Open folder")
        dialog.addButton(withTitle: "Publish local file")
        switch dialog.runModal() {
        case .alertSecondButtonReturn: openFolder()
        case .alertThirdButtonReturn: run(.resolve(resolution))
        default: break
        }
    }

    private func stopWatcher() {
        watcher?.stop()
        watcher = nil
        syncPending = false
    }

    @objc private func wakeDrive() {
        stopWatcher()
        sync()
    }

    @objc private func checkDrive() {
        if watcher?.running != true || retrySync { sync() }
        else if replica?.isDrive == true { refresh() }
    }

    @objc func sync() {
        if paused || replica == nil { return }
        if syncing { syncPending = true; return }
        if !changingFolder { run(nil) }
    }
    private func run(_ action: SyncAction?) {
        guard !paused, !syncing, let replica else { return }
        retrySync = false
        if watcher?.running != true {
            stopWatcher()
            // Keep the recovery timer if the filesystem cannot be watched.
            watcher = try? DriveWatch(replica, onDenied: { [weak self] in
                guard let self else { return }
                paused = true
                driveReady = false
                retrySync = false
                detail = "Drive access ended. Check the folder and reconnect the device."
                // An active registration must finish before the domain is disconnected.
                if replica.isDrive && !syncing {
                    syncing = true
                    Task {
                        try? await DriveHost.perform("pause", device: replica.device)
                        syncing = false
                        refresh()
                    }
                }
                refresh()
            }) { [weak self] in self?.sync() }
        }
        if replica.isDrive {
            syncing = true
            refresh()
            Task {
                defer { syncing = false; refresh() }
                do {
                    if driveReady {
                        try await DriveHost.perform("refresh", device: replica.device)
                    } else {
                        try await DriveHost.perform(replica.mode.rawValue, device: replica.device, origin: replica.origin.absoluteString,
                                                    token: String(decoding: replica.credential(), as: UTF8.self))
                    }
                    if !paused {
                        driveReady = true
                        detail = ""
                    }
                } catch {
                    if !paused {
                        driveReady = false
                        retrySync = true
                        detail = error.localizedDescription
                    }
                }
                if paused { try? await DriveHost.perform("pause", device: replica.device) }
            }
            return
        }
        syncing = true
        refresh()
        Task {
            let result = await Task.detached {
                do { try replica.sync(action: action); return ("", false) }
                catch Failure.attention(let message) { return (message, false) }
                catch { return (error.localizedDescription, true) }
            }.value
            if !paused { (detail, retrySync) = result }
            syncing = false
            refresh()
        }
    }
}

extension Desktop: WKScriptMessageHandlerWithReply {
    func application(_ application: NSApplication, open urls: [URL]) {
        if urls.contains(where: { signIn.receive($0) }) { show() }
    }

    func userContentController(_ userContentController: WKUserContentController,
                               didReceive message: WKScriptMessage,
                               replyHandler: @escaping @MainActor (Any?, String?) -> Void) {
        if message.name == "hosts" {
            guard message.frameInfo.isMainFrame, let source = message.webView,
                  let page = message.frameInfo.request.url, let input = message.body as? [String: String] else {
                replyHandler(nil, "Invalid host request.")
                return
            }
            let panel = hostPanel
            let ticket = input["ticket"]
            func bundledLogin() -> Bool {
                ticket != nil && ticket == loginTicket && source === browser
                    && page.path == "/login" && ClassyServer.matches(page, origin: origin)
            }
            if input["action"] == "openFooterLink" {
                guard bundledLogin(), let raw = input["url"],
                      raw == "https://classy.md/terms" || raw == "https://classy.md/privacy",
                      let url = URL(string: raw),
                      NSWorkspace.shared.open(url) else {
                    replyHandler(nil, "Couldn’t open the link.")
                    return
                }
                replyHandler(NSNull(), nil)
                return
            }
            func authorized() -> Bool {
                guard canChangeServer else { return false }
                if let panel {
                    return panel === hostPanel && source === panel.contentView && page.isFileURL
                }
                return bundledLogin()
            }
            Task { @MainActor in
                guard authorized() else {
                    replyHandler(nil, "Host: Finish signing in or disconnect Drive before changing hosts.")
                    return
                }
                var servers = Servers(defaults)
                let action = input["action"]
                let close = action == "close" || action == "use"
                if action != "list" && action != "close" {
                    do {
                        try await servers.apply(input)
                    } catch Servers.HostError.invalid(let message) {
                        replyHandler(nil, "Host: " + message)
                        return
                    } catch {
                        replyHandler(nil, "Host: Couldn’t manage hosts.")
                        return
                    }
                    guard authorized() else {
                        replyHandler(nil, "Host: Disconnect Drive before changing hosts.")
                        return
                    }
                    if !close && servers.selected == origin { servers.commit(servers.selected, to: defaults) }
                }
                replyHandler(["list": servers.list.map(\.absoluteString), "selected": servers.selected.absoluteString,
                              "cloud": Servers.cloud.absoluteString, "names": servers.names], nil)
                if close || servers.selected != origin {
                    if let panel {
                        source.configuration.userContentController.removeScriptMessageHandler(forName: "hosts", contentWorld: .page)
                        panel.sheetParent?.endSheet(panel)
                        panel.close()
                        hostPanel = nil
                    }
                    if action != "close" { useServer(servers.selected, from: servers) }
                }
            }
            return
        }
        guard message.webView === browser, message.frameInfo.isMainFrame,
              let page = message.frameInfo.request.url,
              ClassyServer.matches(page, origin: origin) else {
            replyHandler(nil, "Invalid desktop request.")
            return
        }
        guard let body = message.body as? [String: String], let challenge = body["challenge"] else {
            replyHandler(nil, "Invalid desktop sign-in request.")
            return
        }
        if body["action"] == "cancel" {
            signIn.cancel(challenge: challenge)
            replyHandler(NSNull(), nil)
            return
        }
        signIn.begin(origin: origin, provider: body["provider"] ?? "", challenge: challenge, reply: replyHandler)
    }
}

#if !DESKTOP_TEST
let app = NSApplication.shared
let desktop = Desktop()
app.delegate = desktop
app.setActivationPolicy(.accessory)
app.run()
#endif
