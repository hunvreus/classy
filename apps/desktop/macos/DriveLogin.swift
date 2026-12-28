import WebKit

// Only the sign-in page can load in the standalone app. Intercept the success
// redirect before WebKit opens the workspace or the Connections page.
@MainActor
final class DriveLogin: NSObject, WKNavigationDelegate, NSWindowDelegate {
    private var pending: CheckedContinuation<Void, Error>?
    private let origin: URL
    private let window: NSWindow

    init(origin: URL, window: NSWindow) {
        self.origin = origin
        self.window = window
    }

    func run(_ web: WKWebView, ticket: String) async throws {
        window.contentView = web
        web.navigationDelegate = self
        window.delegate = self
        defer {
            web.navigationDelegate = nil
            window.delegate = nil
            web.stopLoading()
        }
        try await withCheckedThrowingContinuation { continuation in
            pending = continuation
            if !loadLogin(web, origin: origin, ticket: ticket) {
                finish(.failure(Failure.message("Couldn’t open sign-in. Reinstall Classy.")))
                return
            }
            NSApp.activate()
            window.makeKeyAndOrderFront(nil)
        }
    }

    private func finish(_ result: Result<Void, Error>) {
        let continuation = pending
        pending = nil
        continuation?.resume(with: result)
    }

    func cancel() { finish(.failure(CancellationError())) }

    func windowWillClose(_ notification: Notification) { finish(.failure(CancellationError())) }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping @MainActor @Sendable (WKNavigationActionPolicy) -> Void) {
        guard action.targetFrame?.isMainFrame == true, let url = action.request.url,
              ClassyServer.matches(url, origin: origin) else {
            decisionHandler(.cancel)
            return
        }
        if url.path == "/login" { decisionHandler(.allow); return }
        decisionHandler(.cancel)
        if url.path == "/settings/connections" {
            finish(.success(()))
        } else {
            finish(.failure(Failure.message("Unexpected sign-in destination.")))
        }
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        if (error as? URLError)?.code != .cancelled { finish(.failure(error)) }
    }
    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        if (error as? URLError)?.code != .cancelled { finish(.failure(error)) }
    }
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        finish(.failure(Failure.message("Sign-in closed unexpectedly. Try again.")))
    }
}
