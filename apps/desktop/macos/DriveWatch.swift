import Foundation

/// The host owns the pipe for the lifetime of the connection. Closing it also
/// stops the helper when the host exits without running its termination hooks.
@MainActor
final class DriveWatch {
    private let process = Process()
    private let input = Pipe()
    private let output = Pipe()
    private var generation = UUID()

    var running: Bool { process.isRunning }

    init(_ replica: Replica, onDenied: @escaping @MainActor () -> Void, onChange: @escaping @MainActor () -> Void) throws {
        let token = try replica.credential()
        process.executableURL = Bundle.main.executableURL!.deletingLastPathComponent().appendingPathComponent("classy-sync")
        if replica.isDrive {
            process.arguments = ["/", "--signals"]
        } else {
            guard let folder = replica.folder else { throw Failure.message("Local folder required.") }
            process.arguments = [folder.path, "--signals", "--local"]
        }
        process.environment = ["CLASSY_TREE_URL": replica.origin.appendingPathComponent("api/sync").absoluteString]
        process.standardInput = input
        process.standardOutput = output
        process.standardError = FileHandle.nullDevice
        let id = generation
        output.fileHandleForReading.readabilityHandler = { [weak self] handle in
            guard !handle.availableData.isEmpty else { handle.readabilityHandler = nil; return }
            Task { @MainActor in
                guard self?.generation == id else { return }
                onChange()
            }
        }
        process.terminationHandler = { [weak self] child in
            guard child.terminationStatus == 77 else { return }
            Task { @MainActor in
                guard self?.generation == id else { return }
                onDenied()
            }
        }
        try process.run()
        do {
            try input.fileHandleForWriting.write(contentsOf: token + Data([10]))
        } catch {
            stop()
            throw error
        }
    }

    func stop() {
        generation = UUID()
        output.fileHandleForReading.readabilityHandler = nil
        try? input.fileHandleForWriting.close()
    }
}
