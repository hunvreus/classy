import WebKit

// Cover WebKit's empty backing store until the bundled form has loaded.
@MainActor
final class LoginLoader: NSBox {
    private var observation: NSKeyValueObservation?

    static func show(in web: WKWebView, background: NSColor? = nil) {
        web.subviews.compactMap { $0 as? LoginLoader }.forEach { $0.removeFromSuperview() }
        let cover = LoginLoader(frame: web.bounds)
        cover.autoresizingMask = [.width, .height]
        cover.boxType = .custom
        cover.borderWidth = 0
        cover.titlePosition = .noTitle
        cover.contentViewMargins = .zero
        // Match the sign-in page's --sidebar colors.
        let dark = web.effectiveAppearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
        cover.fillColor = background ?? (dark
            ? NSColor(srgbRed: 27/255, green: 28/255, blue: 30/255, alpha: 1)
            : NSColor(srgbRed: 244/255, green: 244/255, blue: 245/255, alpha: 1))
        web.underPageBackgroundColor = cover.fillColor
        let spinner = NSProgressIndicator()
        spinner.style = .spinning
        spinner.controlSize = .regular
        spinner.setAccessibilityLabel("Opening Classy")
        spinner.translatesAutoresizingMaskIntoConstraints = false
        cover.addSubview(spinner)
        web.addSubview(cover)
        NSLayoutConstraint.activate([
            spinner.centerXAnchor.constraint(equalTo: cover.centerXAnchor),
            spinner.centerYAnchor.constraint(equalTo: cover.centerYAnchor)
        ])
        spinner.startAnimation(nil)
        cover.observation = web.observe(\.isLoading, options: [.initial, .new]) { [weak cover] web, _ in
            MainActor.assumeIsolated {
                guard !web.isLoading, let cover else { return }
                NSAnimationContext.runAnimationGroup { context in
                    context.duration = NSWorkspace.shared.accessibilityDisplayShouldReduceMotion ? 0 : 0.12
                    cover.animator().alphaValue = 0
                } completionHandler: {
                    cover.removeFromSuperview()
                }
            }
        }
    }
}

// A simulated main document keeps cookies and auth requests in the selected
// origin without fetching the editor or giving the page a native HTTP bridge.
@MainActor
private func presentLogin(_ web: WKWebView, url: URL, html: String) {
    let color = web.themeColor
    web.loadSimulatedRequest(URLRequest(url: url), responseHTML: html)
    LoginLoader.show(in: web, background: color)
}

@MainActor
func loadLogin(_ web: WKWebView, origin: URL, ticket: String) -> Bool {
    guard let file = Bundle.main.url(forResource: "login", withExtension: "html", subdirectory: "hosts"),
          let html = try? String(contentsOf: file, encoding: .utf8) else { return false }
    var url = origin.appendingPathComponent("login")
    url.append(queryItems: [URLQueryItem(name: "redirect", value: "/settings/connections")])
    presentLogin(web, url: url, html: html.replacingOccurrences(of: "__CLASSY_HOST_TICKET__", with: ticket))
    return true
}

@MainActor
final class BrowserSignIn {
    typealias Reply = @MainActor (Any?, String?) -> Void

    private let client = "drive"
    private var pending: (challenge: String, deadline: ContinuousClock.Instant, reply: Reply)?
    private var timer: Task<Void, Never>?
    var active: Bool { pending != nil }

    func begin(origin: URL, provider: String, challenge: String, reply: @escaping Reply,
               handles: (URL) -> Bool = { NSWorkspace.shared.urlForApplication(toOpen: $0)?.resolvingSymlinksInPath() == Bundle.main.bundleURL.resolvingSymlinksInPath() },
               open: (URL) -> Bool = { NSWorkspace.shared.open($0) }) {
        guard !active, ["google", "github"].contains(provider),
              challenge.wholeMatch(of: #/[a-f0-9]{64}/#) != nil,
              let start = URL(string: "/api/desktop/sign-in/\(provider)?client=\(client)&challenge=\(challenge)", relativeTo: origin)?.absoluteURL
        else { reply(nil, "Invalid sign-in or another sign-in is in progress."); return }

        guard let callback = URL(string: "app.classy.\(client)://sign-in"), handles(callback) else {
            reply(nil, "Wrong sign-in handler.")
            return
        }
        let deadline = ContinuousClock.now + .seconds(120)
        pending = (challenge, deadline, reply)
        timer = Task { [weak self] in
            do { try await Task.sleep(until: deadline, clock: .continuous) } catch { return }
            self?.expire()
        }
        if !open(start) { finish(error: "Unable to open the default browser.") }
    }

    private func finish(code: String? = nil, error: String? = nil) {
        let reply = pending?.reply
        pending = nil
        timer?.cancel()
        timer = nil
        if let error { reply?(nil, error) }
        else if let code { reply?(code, nil) }
        else { reply?(NSNull(), nil) }
    }

    func cancel(challenge: String? = nil) {
        if challenge == nil || challenge == pending?.challenge { finish() }
    }

    private func expire() { finish(error: "Sign-in timed out. Please try again.") }

    func receive(_ url: URL, now: ContinuousClock.Instant = .now) -> Bool {
        guard let pending else { return false }
        guard now < pending.deadline else { expire(); return false }
        let prefix = "app.classy.\(client)://sign-in?challenge=\(pending.challenge)&"
        let address = url.absoluteString
        guard address.hasPrefix(prefix) else { return false }
        let result = address.dropFirst(prefix.count)
        if result == "error=failed" { finish(error: "Provider sign-in failed."); return true }
        guard result.wholeMatch(of: #/code=[a-f0-9]{64}/#) != nil else { return false }
        finish(code: String(result.dropFirst(5)))
        return true
    }
}
