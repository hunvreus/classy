import WebKit

struct Device: Decodable { let id: String; let token: String }
struct Workspace: Decodable { let id: String; let name: String; let role: String? }
struct Workspaces: Decodable { let workspaces: [Workspace] }
struct Folder: Decodable { let id: String; let name: String; let parentFolderId: String? }
struct Entries: Decodable { let folders: [Folder] }

final class NoRedirects: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

@MainActor
struct Account {
    let origin: URL
    let web: WKWebView
    func request(_ path: String, method: String = "GET", payload: [String: String]? = nil) async throws -> Data {
        var request = URLRequest(url: origin.appendingPathComponent("api/" + path))
        request.httpMethod = method
        request.setValue(origin.absoluteString, forHTTPHeaderField: "Origin")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        if let payload { request.httpBody = try JSONEncoder().encode(payload) }
        let cookies = await web.configuration.websiteDataStore.httpCookieStore.allCookies()
        let config = URLSessionConfiguration.ephemeral
        for cookie in cookies { config.httpCookieStorage?.setCookie(cookie) }
        let session = URLSession(configuration: config, delegate: NoRedirects(), delegateQueue: nil)
        defer { session.finishTasksAndInvalidate() }
        let (data, response) = try await session.data(for: request)
        guard let http = response as? HTTPURLResponse, (200...299).contains(http.statusCode) else {
            throw Failure.message("Sign in to Classy and check your workspace permissions.")
        }
        return data
    }

    func owner() async throws -> String {
        struct Session: Decodable {
            struct User: Decodable { let id: String }
            let user: User
        }
        return try JSONDecoder().decode(Session.self, from: await request("navigation/session")).user.id
    }

    func choose(_ title: String, _ options: [String]) throws -> Int {
        guard !options.isEmpty else { throw Failure.message("No available workspaces.") }
        NSApp.activate()
        let menu = NSPopUpButton(frame: NSRect(x: 0, y: 0, width: 320, height: 28))
        for (i, option) in options.enumerated() { menu.addItem(withTitle: "\(i+1). \(option)") }
        let alert = NSAlert()
        alert.messageText = title
        if options.contains(StorageMode.onDemand.title) {
            alert.informativeText = "On demand and Available offline use Finder. New Markdown files, supported attachments and edits sync automatically with everyone who has access."
        }
        alert.accessoryView = menu
        alert.addButton(withTitle: "Continue")
        alert.addButton(withTitle: "Cancel")
        guard alert.runModal() == .alertFirstButtonReturn else { throw CancellationError() }
        return menu.indexOfSelectedItem
    }

    private func chooseDirectory() throws -> URL {
        let panel = NSOpenPanel()
        panel.canChooseDirectories = true
        panel.canChooseFiles = false
        panel.canCreateDirectories = true
        panel.prompt = "Connect"
        panel.message = "Choose an empty folder. New attachments and changes to synced files will be shared with people who have access."
        guard panel.runModal() == .OK, let root = panel.url else { throw CancellationError() }
        return root
    }

    func connect() async throws -> Replica {
        try await connect(choose: choose, directory: chooseDirectory)
    }

    func connect(choose: (String, [String]) throws -> Int, directory: () throws -> URL) async throws -> Replica {
        let decoder = JSONDecoder()
        let owner = try await owner()
        let spaces = try decoder.decode(Workspaces.self, from: await request("workspaces")).workspaces.filter { $0.role != nil }
        let workspace = spaces[try choose("Choose a workspace", spaces.map { $0.name })]
        let folders = try decoder.decode(Entries.self, from: await request("workspaces/\(workspace.id)/entries")).folders
        let byID = Dictionary(uniqueKeysWithValues: folders.map { ($0.id, $0) })
        let paths = folders.map { folder in
            var names = [folder.name]
            var parent = folder.parentFolderId
            while let id = parent, let row = byID[id], names.count <= folders.count {
                names.insert(row.name, at: 0)
                parent = row.parentFolderId
            }
            return names.joined(separator: "/")
        }
        let selected = try choose("Choose a folder", ["Entire workspace"] + paths)
        let modes: [StorageMode] = DriveHost.available ? StorageMode.allCases : [.local]
        let mode = modes[try choose("Storage", modes.map(\.title))]
        let root = mode == .local ? try directory() : nil
        if let root, try !FileManager.default.contentsOfDirectory(atPath: root.path).isEmpty {
            throw Failure.message("Choose an empty folder.")
        }
        var payload = ["name": Host.current().localizedName ?? "Classy for Mac"]
        if selected > 0 { payload["folder"] = folders[selected-1].id }
        let data = try await request("sync/trees/\(workspace.id)/devices", method: "POST", payload: payload)
        let device = try decoder.decode(Device.self, from: data)
        let replica = Replica(origin: origin, owner: owner, folder: root, device: device.id, mode: mode)
        do { try replica.save(token: device.token) }
        catch {
            _ = try? await request("sync/devices/" + device.id, method: "DELETE")
            throw error
        }
        return replica
    }
}
