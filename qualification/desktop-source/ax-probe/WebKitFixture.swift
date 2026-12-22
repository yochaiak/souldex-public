import AppKit
import Foundation
import WebKit

final class Fixture: NSObject, NSApplicationDelegate, WKScriptMessageHandler {
    private var window: NSWindow?
    private let selected: URL
    private let receipt: URL

    init(selected: URL, receipt: URL) {
        self.selected = selected.standardizedFileURL
        self.receipt = receipt
    }

    private func record(_ event: String) {
        FileHandle.standardOutput.write(Data(("Native picker diagnostic: " + event + "\n").utf8))
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        configuration.userContentController.add(self, name: "fixture")
        let browser = WKWebView(frame: .zero, configuration: configuration)
        let window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 760, height: 520),
            styleMask: [.titled, .closable, .resizable],
            backing: .buffered,
            defer: false
        )
        self.window = window
        window.title = "Synthetic WebKit Accessibility Fixture"
        window.contentView = browser
        browser.loadHTMLString("""
            <!doctype html>
            <meta charset="utf-8">
            <body lang="en">
            <h1>Standalone Accessibility Diagnostic</h1>
            <textarea aria-label="Message SOULDEX"></textarea>
            <button id="analysis" aria-label="Analyze data" title="Analyze data"><span>Analyze data</span></button>
            <dialog id="data" aria-label="Analyze data">
              <button id="choose" type="button">Choose files or folders</button>
            </dialog>
            <script>
              document.getElementById("analysis").onclick = () => document.getElementById("data").showModal();
              document.getElementById("choose").onclick = () => {
                document.getElementById("data").close();
                window.webkit.messageHandlers.fixture.postMessage("open");
              };
            </script>
            </body>
            """, baseURL: nil)
        window.center()
        window.makeKeyAndOrderFront(nil)
        NSApplication.shared.activate(ignoringOtherApps: true)
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame, message.body as? String == "open" else { return }
        let picker = NSOpenPanel()
        picker.message = "Choose local data files or folders for read-only access"
        picker.canChooseFiles = true
        picker.canChooseDirectories = true
        picker.allowsMultipleSelection = true
        record("entered the real NSOpenPanel")
        var diagnosticsRemaining = 12
        var announced = false
        let ready = receipt.deletingLastPathComponent().appendingPathComponent("picker-ready")
        let timer = Timer(timeInterval: 1, repeats: true) { [weak picker] timer in
            guard let picker, diagnosticsRemaining > 0 else {
                timer.invalidate()
                return
            }
            diagnosticsRemaining -= 1
            if picker.isVisible && !announced {
                try? Data("picker-visible\n".utf8).write(to: ready, options: .withoutOverwriting)
                announced = true
                self.record("modal window is visible")
            }
            let fixtureDirectory = picker.directoryURL?.standardizedFileURL == self.selected.deletingLastPathComponent()
            self.record("picker is in synthetic fixture directory: \(fixtureDirectory); selected item count: \(picker.urls.count)")
        }
        RunLoop.main.add(timer, forMode: .modalPanel)
        let choice = picker.runModal()
        timer.invalidate()
        let chosen = picker.urls.map(\.standardizedFileURL)
        record("NSOpenPanel returned \(choice == .OK ? "OK" : "cancel") with \(chosen.count) selected items; exact match: \(chosen == [selected])")
        if choice == .OK, chosen == [selected] {
            try? Data("selected-fixture\n".utf8).write(to: receipt, options: .withoutOverwriting)
        }
    }
}

let args = CommandLine.arguments
let env = ProcessInfo.processInfo.environment
guard env["GITHUB_ACTIONS"] == "true",
      env["RUNNER_ENVIRONMENT"] == "github-hosted", args.count == 3 else {
    fatalError("This synthetic UI diagnostic runs on a GitHub-hosted Mac only.")
}
let app = NSApplication.shared
app.setActivationPolicy(.regular)
let fixture = Fixture(selected: URL(fileURLWithPath: args[1]), receipt: URL(fileURLWithPath: args[2]))
app.delegate = fixture
app.run()
