// SOULDEX-Watch is an accessory in Contents/MacOS. The main app owns
// registration, all persistent state and decisions about scheduled work.
import AppKit
import Darwin

enum WatchCommand: String, Sendable {
    case tick = "--watch-tick"
    case status = "--watch-status"
    case pause = "--watch-pause"
    case resume = "--watch-resume"
    case disable = "--watch-disable"
}

struct WatchStatus: Decodable, Sendable {
    enum State: String, Decodable, Sendable {
        case ready, battery, busy, memory, disk, missing, checking, paused, disabled, timeout, unchecked
    }

    let enabled: Bool
    let paused: Bool
    let tasks: Int
    let changes: Int
    let projectPending: Int?
    let state: State
    let he: Bool

    var label: String {
        if paused { return he ? "מושהה" : "Paused" }
        switch state {
        case .ready: return he ? "פעיל" : "On"
        case .battery: return he ? "בהמתנה לחיבור לחשמל" : "Waiting for power"
        case .busy: return he ? "בהמתנה לסיום פעילות במחשב" : "Waiting for the Mac to be idle"
        case .memory: return he ? "בהמתנה לזיכרון פנוי" : "Waiting for free memory"
        case .disk: return he ? "בהמתנה למקום פנוי באחסון" : "Waiting for storage space"
        case .missing: return he ? "המקור אינו זמין" : "Source unavailable"
        case .timeout: return he ? "הבדיקה חרגה מהזמן שהוקצה" : "Check timed out"
        case .unchecked: return he ? "הבדיקה לא אומתה" : "Check could not be verified"
        case .checking: return he ? "בבדיקה…" : "Checking…"
        case .paused: return he ? "מושהה" : "Paused"
        case .disabled: return he ? "כבוי" : "Off"
        }
    }

    var summary: String {
        let pending = projectPending ?? 0
        return he ? "לוחות זמנים \(tasks)  ·  שינויים \(changes)  ·  בדיקות פרויקט ממתינות \(pending)" :
            "Schedules \(tasks)  ·  Changes \(changes)  ·  Project checks pending \(pending)"
    }
}

struct WatchClient: Sendable {
    let app: URL
    private let executable: URL

    init?() {
        guard let url = Bundle.main.executableURL else { return nil }
        let folder = url.resolvingSymlinksInPath().deletingLastPathComponent()
        let contents = folder.deletingLastPathComponent()
        let bundle = contents.deletingLastPathComponent()
        guard folder.lastPathComponent == "MacOS", contents.lastPathComponent == "Contents",
              bundle.pathExtension == "app" else { return nil }
        app = bundle
        executable = folder.appendingPathComponent("SOULDEX")
    }

    // Run off the main thread. There are no shell arguments, file names
    // from a conversation or arbitrary command strings in this protocol.
    func run(_ command: WatchCommand) -> WatchStatus? {
        guard let info = try? executable.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey]),
              info.isRegularFile == true, info.isSymbolicLink == false else { return nil }
        let process = Process()
        process.executableURL = executable
        process.arguments = [command.rawValue]
        process.qualityOfService = .utility
        process.currentDirectoryURL = app
        process.standardInput = FileHandle.nullDevice
        process.standardError = FileHandle.nullDevice
        let output = Pipe()
        process.standardOutput = output
        let finished = DispatchSemaphore(value: 0)
        process.terminationHandler = { _ in finished.signal() }
        do { try process.run() } catch { return nil }
        guard finished.wait(timeout: .now() + (command == .tick ? 55 : 10)) == .success else {
            if process.isRunning { process.terminate() }
            if finished.wait(timeout: .now() + 2) == .timedOut, process.isRunning {
                _ = kill(process.processIdentifier, SIGKILL)
                process.waitUntilExit()
            }
            return nil
        }
        guard process.terminationReason == .exit, process.terminationStatus == 0 else { return nil }
        // Reject malformed, missing and oversized replies. The response is
        // one short JSON object and is never logged or interpreted as UI text.
        let fd = output.fileHandleForReading.fileDescriptor
        guard fcntl(fd, F_SETFL, O_NONBLOCK) != -1 else { return nil }
        var bytes = [UInt8](repeating: 0, count: 4097)
        let count = read(fd, &bytes, 4097)
        guard (1...4096).contains(count),
              let status = try? JSONDecoder().decode(WatchStatus.self, from: Data(bytes.prefix(count))),
              status.tasks >= 0, status.changes >= 0 else { return nil }
        return status
    }
}

@MainActor
final class WatchController: NSObject, NSApplicationDelegate, NSMenuDelegate {
    private let client: WatchClient
    private let menu = NSMenu()
    private var item: NSStatusItem?
    private var timer: Timer?
    private let heading = NSMenuItem()
    private let summary = NSMenuItem()
    private let open = NSMenuItem()
    private let toggle = NSMenuItem()
    private let disable = NSMenuItem()
    private var he = false
    private var result: WatchStatus?
    private var active = Set<WatchCommand>()
    private var generation = 0
    private var exited = false
    private var changing: Bool { !active.isDisjoint(with: [.pause, .resume, .disable]) }

    init(_ client: WatchClient) {
        self.client = client
        super.init()
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        let button = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        item = button
        menu.delegate = self
        menu.autoenablesItems = false
        heading.isEnabled = false
        summary.isEnabled = false
        open.action = #selector(openApp)
        toggle.action = #selector(togglePause)
        disable.action = #selector(disableService)
        for row in [heading, summary, .separator(), open, toggle, .separator(), disable] {
            row.target = self
            menu.addItem(row)
        }
        button.menu = menu
        refresh()
        let clock = Timer(timeInterval: 60, target: self, selector: #selector(tick), userInfo: nil, repeats: true)
        clock.fireDate = Date(timeIntervalSinceNow: 60)
        clock.tolerance = 2
        RunLoop.main.add(clock, forMode: .common)
        timer = clock
        tick()
    }

    func menuWillOpen(_ menu: NSMenu) { request(.status) }
    @objc private func tick() { request(.tick) }
    @objc private func togglePause() {
        guard let status = result else { return }
        request(status.paused ? .resume : .pause)
    }
    @objc private func disableService() { request(.disable) }
    @objc private func openApp() {
        NSWorkspace.shared.openApplication(at: client.app, configuration: .init(), completionHandler: nil)
    }

    // A long scan must never block the menu. A control action invalidates
    // older in-flight replies so a late check cannot undo a user's pause.
    private func request(_ command: WatchCommand) {
        guard !exited, !active.contains(command), !changing else { return }
        if command != .tick && command != .status { generation += 1 }
        active.insert(command)
        let version = generation
        refresh()
        DispatchQueue.global(qos: .utility).async { [client, weak self] in
            let status = client.run(command)
            DispatchQueue.main.async { [weak self] in
                guard let self, !self.exited else { return }
                self.active.remove(command)
                guard self.generation == version else { return }
                if let status {
                    self.he = status.he
                    if !status.enabled || status.state == .disabled {
                        self.exited = true
                        self.timer?.invalidate()
                        NSApp.terminate(nil)
                        return
                    }
                }
                self.result = status
                self.refresh()
            }
        }
    }

    private func refresh() {
        func t(_ en: String, _ iw: String) -> String { he ? iw : en }
        let title = t("Background checks", "בדיקות ברקע")
        let waiting = t("Checking…", "בבדיקה…")
        let state = result?.label ?? (active.isEmpty ? t("Status unavailable", "המצב אינו זמין") : waiting)
        heading.title = "\(title) · \(changing ? waiting : state)"
        summary.title = result?.summary ?? ""
        summary.isHidden = result == nil
        open.title = t("Open SOULDEX", "פתיחת SOULDEX")
        let paused = result?.paused == true
        toggle.title = paused ? t("Resume all", "חידוש כל הבדיקות") : t("Pause all", "השהיית כל הבדיקות")
        disable.title = t("Disable service", "כיבוי השירות")
        toggle.isEnabled = result != nil && !changing
        disable.isEnabled = !changing
        let symbol = paused ? "pause.circle" : (result?.changes ?? 0 > 0 ? "folder.badge.plus" : "folder")
        if let button = item?.button {
            button.toolTip = "SOULDEX · \(heading.title)"
            button.image = NSImage(systemSymbolName: symbol, accessibilityDescription: button.toolTip)
            button.title = button.image == nil ? "SOULDEX" : ""
        }
    }
}

MainActor.assumeIsolated {
    let application = NSApplication.shared
    application.setActivationPolicy(.accessory)
    guard let client = WatchClient() else { exit(EXIT_FAILURE) }
    let controller = WatchController(client)
    application.delegate = controller
    withExtendedLifetime(controller) { application.run() }
}
