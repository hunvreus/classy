
extension Desktop {
    private func waitFor(_ condition: String, _ step: String) async throws {
        for _ in 0..<150 {
            if let result = try? await web.evaluateJavaScript("Boolean(" + condition + ")") as? Bool, result { return }
            try await Task.sleep(for: .milliseconds(100))
        }
        throw Failure.message("Timed out at " + step + " on " + (web.url?.path ?? "unknown page"))
    }

    private func submit(_ selector: String, value: String) async throws {
        try await waitFor("document.querySelector('\(selector):enabled')", selector)
        _ = try await web.callAsyncJavaScript("""
            const field = document.querySelector(selector)
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, value)
            return field.dispatchEvent(new Event('input', {bubbles: true}))
            """, arguments: ["selector": selector, "value": value], in: nil, contentWorld: .page)
        try await waitFor("document.querySelector('\(selector)').closest('form').querySelector('button[type=submit]:enabled')", "submit " + selector)
        _ = try await web.evaluateJavaScript("document.querySelector('\(selector)').closest('form').querySelector('button[type=submit]').click(); true")
    }

    func exercise(root: URL) async throws {
        precondition(driveStatus == "Drive disconnected")
        changingFolder = true
        precondition(driveStatus == "Connecting…")
        connect()
        changeServer()
        precondition(status.menu?.item(withTitle: "Connect Classy Drive…") == nil)
        precondition(status.menu?.item(withTitle: "Manage hosts…") == nil)
        changingFolder = false
        guard let origin else { throw Failure.message("No test origin") }
        let check = await HostCheck.check(origin)
        precondition(check == .ready)
        do {
            let saved = Servers(defaults)
            var hosts = saved
            let offline = URL(string: "http://127.0.0.1:1")!
            precondition(hosts.add(offline))
            try await hosts.apply(["action": "rename", "url": offline.absoluteString, "name": "  Testing  "])
            hosts.commit(offline, to: defaults)
            precondition(Servers(defaults).names[offline.absoluteString] == "Testing")
            var removed = Servers(defaults)
            removed.remove(offline)
            precondition(removed.names[offline.absoluteString] == nil)
            do {
                try await hosts.apply(["action": "rename", "url": offline.absoluteString, "name": "CLASSY CLOUD"])
                preconditionFailure("Reserved name accepted")
            } catch Servers.HostError.invalid {
                precondition(hosts.names[offline.absoluteString] == "Testing")
            }
            self.origin = offline
            let pending = Task { try await authenticateDrive() }
            try await waitFor("location.port === '1'", "offline server")
            try await waitFor("""
                document.querySelector('.toaster[data-x-position=right][data-y-position=bottom] [data-type=error] [data-title]')?.innerText === 'Couldn’t connect' &&
                !document.querySelector('main [data-slot=empty], main [data-sonner-toaster]') &&
                document.querySelectorAll('[data-sonner-toast] button').length === 1 &&
                document.querySelector('footer button[aria-haspopup=dialog]')?.innerText.includes(location.host) &&
                document.querySelectorAll('[data-sign-in-form] p a').length === 2 && document.querySelector('input[type=email]:disabled') &&
                document.querySelectorAll('main [data-slot=button]:disabled').length === 3 &&
                document.querySelector('[data-sonner-toast] button:enabled')?.textContent === 'Retry'
                """, "offline host recovery")
            // The loopback request can fail again before the next poll.
            _ = try await web.evaluateJavaScript("""
                window.connectionToast = document.querySelector('[data-sonner-toast]')
                const form = document.querySelector('[data-sign-in-form]')
                const height = form.offsetHeight
                const observer = new MutationObserver(() => {
                    if (connectionToast.dataset.type !== 'loading') return
                    window.stableRetry = form.offsetHeight === height &&
                        connectionToast.querySelector('[data-title]')?.textContent === 'Connecting…' &&
                        !connectionToast.querySelector('button') && !form.querySelector('[role=status]') &&
                        !!form.querySelector('input[type=email]:disabled')
                    observer.disconnect()
                })
                observer.observe(connectionToast, { attributeFilter: ['data-type'] })
                connectionToast.querySelector('button').click()
                true
                """)
            try await waitFor("""
                window.stableRetry && window.connectionToast === document.querySelector('[data-sonner-toast][data-type=error]:not([data-removed=true])') &&
                window.connectionToast.querySelector('button[data-variant=destructive][data-size=xs]:enabled')
                """, "retry after connection failure")
            _ = try await web.evaluateJavaScript("document.querySelector('footer button[aria-haspopup=dialog]').click(); true")
            try await waitFor("document.querySelectorAll('[role=dialog] [role=radio]').length === 3", "offline host dialog")
            precondition(hostPanel == nil)
            _ = try await web.evaluateJavaScript("""
                document.querySelector('[role=radio][value="\(origin.absoluteString)"]').click(); true
                """)
            try await waitFor("location.port === '1' && document.querySelector('[role=radio][aria-checked=true]').value === '\(origin.absoluteString)'", "selection waits for Switch server")
            _ = try await web.evaluateJavaScript("[...document.querySelectorAll('[role=dialog] button')].find(b=>b.innerText==='Switch server').click(); true")
            _ = try? await pending.value
            precondition(self.origin == origin && restartLogin)
            restartLogin = false
            discardBrowser()
            saved.commit(origin, to: defaults)
        }
        let login = Task { try await authenticateDrive() }
        let account = Account(origin: origin, web: web)
        guard (try? await account.request("workspaces")) == nil else {
            throw Failure.message("Expected an isolated signed-out WebKit session")
        }
        try await waitFor("""
            document.querySelector('footer button[aria-haspopup=dialog]')?.innerText.includes(location.host) &&
            document.querySelector('footer button svg[data-symbol=cloud-server]') &&
            document.querySelector('input[type=email]:enabled') && !document.querySelector('main h1') &&
            document.querySelector('main img').width === 48
            """, "server selection")
        try await waitFor("""
            location.origin === '\(origin.absoluteString)' &&
            document.querySelector('img').src.startsWith('data:') &&
            performance.getEntriesByType('resource').every(entry =>
              ['/api/navigation/session', '/api/navigation/auth-methods'].includes(new URL(entry.name).pathname))
            """, "bundled sign-in without remote editor assets")
        precondition(window.contentView === web)
        for _ in 0..<30 {
            if !web.subviews.contains(where: { $0 is LoginLoader }) { break }
            try await Task.sleep(for: .milliseconds(50))
        }
        precondition(!web.subviews.contains { $0 is LoginLoader })
        let denied = try await web.callAsyncJavaScript("""
            try {
              await window.webkit.messageHandlers.hosts.postMessage({action: 'list', ticket: 'invalid'})
              return false
            } catch { return true }
            """, arguments: [:], in: nil, contentWorld: .page)
        precondition(denied as? Bool == true)
        try await waitFor("document.querySelector('input[type=email]').getBoundingClientRect().bottom < document.querySelector('footer button').getBoundingClientRect().top", "server control below sign-in")
        _ = try await web.evaluateJavaScript("document.querySelector('footer button').click(); true")
        try await waitFor("""
            document.querySelectorAll('[role=dialog] [role=radio]').length === 2 &&
            document.querySelector('[role=radio][aria-checked=true]')?.value === location.origin &&
            document.querySelectorAll('[role=dialog] button[aria-label^=Remove]').length === 1 &&
            document.querySelector('[role=dialog] [data-slot=dialog-description]')?.textContent.includes('Choose a server') &&
            document.querySelector('[role=dialog] [role=radio]')?.getAttribute('aria-label') === 'Classy Cloud app.classy.md'
            """, "current host and custom actions")
        _ = try await web.evaluateJavaScript("document.querySelector('[role=dialog] button[aria-label^=Remove]').click(); true")
        try await waitFor("""
            document.querySelector('[role=alertdialog]')?.innerText.includes('switch you to Classy Cloud (app.classy.md)') &&
            document.querySelector('[role=radio][aria-checked=true]')?.value === location.origin &&
            document.activeElement === document.querySelector('[data-slot=alert-dialog-cancel]')
            """, "confirm host removal without replacing the selected row")
        _ = try await web.evaluateJavaScript("document.querySelector('[data-slot=alert-dialog-cancel]').click(); true")
        try await waitFor("""
            !document.querySelector('[role=alertdialog]') &&
            document.querySelector('[role=dialog] [role=radio][aria-checked=true]')?.value === location.origin
            """, "cancel host removal")
        try await waitFor("""
            (() => {
                const [add, done] = document.querySelectorAll('[data-slot=dialog-footer] button')
                return add?.innerText.includes('Add server') && done?.innerText === 'Done' &&
                    add.offsetHeight === 32 && done.offsetHeight === 32 &&
                    add.offsetTop === done.offsetTop && add.offsetLeft < done.offsetLeft
            })()
            """, "host dialog footer")
        _ = try await web.evaluateJavaScript("document.querySelector('[data-slot=dialog-footer] button').click(); true")
        try await submit("[role=dialog] form input[required]", value: "https://example.org/path")
        try await waitFor("document.querySelector('[role=dialog] form [role=alert]') && document.querySelector('[role=dialog] form input[required]').value === 'https://example.org/path'", "inline host validation")
        _ = try await web.evaluateJavaScript("document.querySelector('[role=dialog] form button[type=button]').click(); true")
        try await waitFor("!document.querySelector('[role=dialog] form') && document.querySelectorAll('[role=dialog] [role=radio]').length === 2", "cancel host addition")
        _ = try await web.evaluateJavaScript("document.querySelector('[role=dialog] button[aria-label^=Rename]').click(); true")
        try await submit("[role=dialog] form input[maxlength]", value: "Studio")
        try await waitFor("document.querySelector('[role=radio][aria-checked=true]')?.getAttribute('aria-label') === 'Studio ' + location.host && document.querySelector('footer').innerText.includes('Studio')", "rename active server")
        precondition(Servers(defaults).names[origin.absoluteString] == "Studio")
        _ = try await web.evaluateJavaScript("[...document.querySelectorAll('[role=dialog] button')].find(b=>b.innerText==='Done').click(); true")
        try await waitFor("!document.querySelector('[role=dialog]')", "close host dialog")
        try await submit("input[type=email]", value: "alice@classy.test")
        try await waitFor("document.querySelector('input[data-input-otp]')", "verification form")
        let otp = await Task.detached { readLine() }.value
        guard let otp, otp.count == 6 else { throw Failure.message("No local test code") }
        try await submit("input[data-input-otp]", value: otp)
        try await login.value
        precondition(!window.isVisible && web.url?.path == "/login")
        let linked = try await account.connect(choose: { _, names in
            if names == StorageMode.allCases.map(\.title) { return names.firstIndex(of: StorageMode.local.title)! }
            if names.count == 1 { return 0 }
            guard let nested = names.first(where: { $0.hasSuffix("/Nested") }),
                  let index = names.firstIndex(of: String(nested.dropLast("/Nested".count))) else {
                throw Failure.message("Missing fixture folder")
            }
            return index
        }, directory: { root })
        defer { try? linked.forget() }
        try remember(linked)
        finishSetup()
        precondition(browser == nil)
        print("WebKit email sign-in and native device registration passed")
        let resumed = Process()
        resumed.executableURL = Bundle.main.executableURL!
        resumed.arguments = ["resume", suite]
        guard defaults.synchronize() else { throw Failure.message("Cannot persist test settings") }
        try resumed.run()
        resumed.waitUntilExit()
        guard resumed.terminationStatus == 0 else { throw Failure.message("Relaunch failed") }
        _ = try await account.request("sync/devices/" + linked.device, method: "DELETE")
        try linked.forget()
        print("Native device revocation and Keychain cleanup passed")
    }

    func exerciseSync() async throws {
        guard let replica else { throw Failure.message("Missing saved folder after relaunch") }
        window.close()
        precondition(!window.isVisible && paused && !syncing)
        sync()
        precondition(!syncing)
        toggle()
        precondition(syncing)
        while syncing { try await Task.sleep(for: .milliseconds(100)) }
        guard detail.isEmpty else { throw Failure.message(detail) }
        precondition(!window.isVisible)
        guard let folder = replica.folder else { throw Failure.message("Missing local folder") }
        let nested = folder.appendingPathComponent("Nested")
        let files = try FileManager.default.contentsOfDirectory(at: nested, includingPropertiesForKeys: nil)
        guard let markdown = files.first(where: { $0.pathExtension == "md" }) else {
            throw Failure.message("No fixture Markdown")
        }
        let original = try Data(contentsOf: markdown)
        try FileManager.default.moveItem(at: markdown, to: nested.appendingPathComponent(".held"))
        sync()
        while syncing { try await Task.sleep(for: .milliseconds(100)) }
        guard let missing = missingFile, missing.path == "Nested/" + markdown.lastPathComponent else {
            throw Failure.message("Missing file was not identified: " + detail)
        }
        run(.restore("\(missing.id):\(missing.rev)"))
        while syncing { try await Task.sleep(for: .milliseconds(100)) }
        guard detail.isEmpty, try Data(contentsOf: markdown) == original else {
            throw Failure.message("Restore failed: " + detail)
        }
        print("Native review and local recovery passed")
        toggle()
        sync()
        precondition(paused && !syncing)
    }
}

if CommandLine.arguments[1] == "sign-in" {
    precondition(ClassyServer.parse("http://127.0.0.1:3210/") == ClassyServer.local)
    precondition(ClassyServer.parse(" HTTPS://Example.COM:443/ ")?.absoluteString == "https://example.com")
    for value in ["http://example.com", "https://a:b@example.com", "https://example.com/path", "https://example.com:99999", "https://example.com?q"] {
        precondition(ClassyServer.parse(value) == nil)
    }
    let server = ClassyServer.parse("https://example.com")!
    precondition(HostCheck.validate(Data("<html></html>".utf8)) == .invalid)
    precondition(HostCheck.validate(Data(#"{"ok":true}"#.utf8)) == .invalid)
    precondition(HostCheck.validate(Data(#"{"email":false,"google":false,"github":false}"#.utf8)) == .disabled)
    precondition(HostCheck.validate(Data(#"{"email":true,"google":false,"github":false}"#.utf8)) == .ready)
    let suite = UUID().uuidString
    let preferences = UserDefaults(suiteName: suite)!
    var servers = Servers(preferences, initial: ClassyServer.local)
    precondition(servers.list == [Servers.cloud, ClassyServer.local])
    precondition(!servers.add(Servers.cloud))
    servers.remove(Servers.cloud)
    precondition(servers.list.first == Servers.cloud)
    precondition(servers.add(server))
    precondition(!servers.add(ClassyServer.parse("https://EXAMPLE.com:443/")!))
    servers.commit(server, to: preferences)
    servers = Servers(preferences)
    precondition(servers.selected == server)
    precondition(servers.add(ClassyServer.parse("https://other.test")!))
    precondition(servers.selected == server)
    servers.remove(server)
    precondition(!servers.list.contains(server) && servers.selected == Servers.cloud)
    servers.select(ClassyServer.local)
    servers.remove(ClassyServer.local)
    precondition(servers.selected == Servers.cloud)
    servers.commit(Servers.cloud, to: preferences)
    precondition(Servers(preferences).list.map(\.absoluteString) == ["https://app.classy.md", "https://other.test"])
    preferences.removePersistentDomain(forName: suite)
    preferences.set(URL(string: "https://classy.md")!, forKey: "origin")
    precondition(Servers(preferences).selected == Servers.cloud)
    preferences.removePersistentDomain(forName: suite)
    precondition(ClassyServer.matches(URL(string: "https://example.com:443/login")!, origin: server))
    precondition(!ClassyServer.matches(URL(string: "https://example.com:8443/login")!, origin: server))
    precondition(!ClassyServer.matches(URL(string: "https://other.test/login")!, origin: server))
    let challenge = String(repeating: "a", count: 64)
    let code = String(repeating: "b", count: 64)
    do {
        let client = "drive"
        let attempt = BrowserSignIn()
        let callback = "app.classy.\(client)://sign-in?challenge=\(challenge)&"
        let success = URL(string: callback + "code=" + code)!
        var replies = 0
        func start(expected: String) {
            attempt.begin(origin: server, provider: "github", challenge: challenge, reply: { value, error in
                MainActor.assertIsolated()
                replies += 1
                if expected == "cancel" { precondition(value is NSNull && error == nil) }
                else if expected == "failed" { precondition(value == nil && error != nil) }
                else if expected == "timeout" { precondition(value == nil && error?.contains("timed out") == true) }
                else { precondition(value as? String == expected && error == nil) }
            }, handles: { $0.absoluteString == "app.classy.\(client)://sign-in" }, open: { url in
                precondition(url.path == "/api/desktop/sign-in/github")
                precondition(url.query == "client=\(client)&challenge=\(challenge)")
                return true
            })
        }
        start(expected: code)
        for invalid in [success.absoluteString + "&code=bad",
                        success.absoluteString.replacingOccurrences(of: challenge, with: code),
                        success.absoluteString.replacingOccurrences(of: client, with: "preview"),
                        callback + "code=invalid"] {
            precondition(!attempt.receive(URL(string: invalid)!))
        }
        attempt.cancel(challenge: code)
        precondition(attempt.active && replies == 0)
        precondition(attempt.receive(success))
        precondition(!attempt.receive(success) && replies == 1)
        start(expected: "cancel")
        attempt.cancel(challenge: challenge)
        precondition(!attempt.receive(success) && replies == 2)
        start(expected: "failed")
        precondition(attempt.receive(URL(string: callback + "error=failed")!) && replies == 3)
        start(expected: "timeout")
        precondition(!attempt.receive(success, now: .now + .seconds(121)) && replies == 4)
        attempt.begin(origin: server, provider: "google", challenge: challenge, reply: { value, error in
            precondition(value == nil && error != nil)
            replies += 1
        }, handles: { _ in true }, open: { _ in false })
        precondition(!attempt.active && replies == 5)
        attempt.begin(origin: server, provider: "google", challenge: challenge, reply: { value, error in
            precondition(value == nil && error == "Wrong sign-in handler.")
            replies += 1
        }, handles: { _ in false }, open: { _ in fatalError("Opened browser with wrong handler") })
        precondition(!attempt.active && replies == 6)
    }
    exit(0)
}

let resuming = CommandLine.arguments[1] == "resume"
let suite = resuming ? CommandLine.arguments[2] : UUID().uuidString
let defaults = UserDefaults(suiteName: suite)!
if !resuming {
    defaults.set(URL(string: CommandLine.arguments[1])!, forKey: "origin")
    defaults.set(true, forKey: "paused")
}
let app = NSApplication.shared
let desktop = Desktop(defaults: defaults)
app.delegate = desktop
app.setActivationPolicy(.prohibited)
Task {
    do {
        if resuming {
            try await desktop.exerciseSync()
            print("Relaunch, closed-window sync and pause/resume passed")
        } else {
            try await desktop.exercise(root: URL(fileURLWithPath: CommandLine.arguments[2]))
            defaults.removePersistentDomain(forName: suite)
        }
        exit(0)
    } catch {
        defaults.removePersistentDomain(forName: suite)
        print(error)
        exit(1)
    }
}
app.run()
