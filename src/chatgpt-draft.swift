// Only fill the exact, newly opened ChatGPT page. No global keystrokes, clipboard,
// Apple Events or submission. The draft only travels on stdin.
import AppKit
import ApplicationServices

func finish(_ result: String) -> Never {
    print(result)
    exit(0)
}
let desktop = CommandLine.arguments.last == "--desktop"
guard CommandLine.arguments.count == (desktop ? 3 : 2), let id = UUID(uuidString: CommandLine.arguments[1]),
      let draft = String(data: FileHandle.standardInput.readDataToEndOfFile(), encoding: .utf8),
      !draft.isEmpty else { finish("unavailable") }
let target = "https://chatgpt.com/?dsh_qa=" + id.uuidString.lowercased()
// Electron opens external URLs as ordinary tabs and ignores popup geometry.
// Only launch the system's default Chromium browser at a known application path.
let browsers = ["Microsoft Edge", "Google Chrome", "Brave Browser"]
let display = NSScreen.main?.visibleFrame
if desktop {
    guard let app = NSWorkspace.shared.urlForApplication(toOpen: URL(string: target)!),
          let name = browsers.first(where: { app.path == "/Applications/\($0).app" }) else { finish("unsupported") }
    let browser = Process()
    browser.executableURL = app.appendingPathComponent("Contents/MacOS/\(name)")
    browser.arguments = ["--new-window", target]
    browser.standardInput = FileHandle.nullDevice
    browser.standardOutput = FileHandle.nullDevice
    browser.standardError = FileHandle.nullDevice
    browser.environment = ProcessInfo.processInfo.environment.filter { ["HOME", "PATH", "TMPDIR", "USER", "LANG"].contains($0.key) }
    do { try browser.run() } catch { finish("unsupported") }
}
guard AXIsProcessTrusted() else { finish("permission") }
let deadline = ProcessInfo.processInfo.systemUptime + 9
func attr(_ element: AXUIElement, _ name: String) -> AnyObject? {
    var value: CFTypeRef?
    AXUIElementCopyAttributeValue(element, name as CFString, &value)
    return value
}
func matches(_ page: AXUIElement) -> Bool {
    (attr(page, "AXURL") as? URL)?.absoluteString == target
}
func composer(_ element: AXUIElement, _ page: AXUIElement? = nil, depth: Int = 0) -> (AXUIElement, AXUIElement)? {
    guard depth < 48, ProcessInfo.processInfo.systemUptime < deadline else { return nil }
    let role = attr(element, "AXRole") as? String
    var parent = page
    if role == "AXWebArea" {
        guard page == nil, matches(element) else { return nil }
        parent = element
    } else if let page = parent, role == "AXTextArea" || role == "AXTextField",
              let domID = attr(element, "AXDOMIdentifier") as? String,
              ["prompt-textarea", "mobile-composer-prompt"].contains(domID) {
        return (page, element)
    }
    for child in attr(element, "AXChildren") as? [AXUIElement] ?? [] {
        if let found = composer(child, parent, depth: depth + 1) { return found }
    }
    return nil
}
func position(_ window: AXUIElement) {
    guard desktop, let screen = display, let primary = NSScreen.screens.first else { return }
    var size = CGSize(width: min(screen.width, max(540, round(screen.width * 0.38))), height: screen.height)
    var origin = CGPoint(x: screen.maxX - size.width, y: primary.frame.maxY - screen.maxY)
    if let bounds = AXValueCreate(.cgSize, &size), let point = AXValueCreate(.cgPoint, &origin) {
        AXUIElementSetAttributeValue(window, "AXSize" as CFString, bounds)
        AXUIElementSetAttributeValue(window, "AXPosition" as CFString, point)
    }
}
func locate() -> (AXUIElement, AXUIElement)? {
    for bundle in ["com.microsoft.edgemac", "com.google.Chrome", "com.apple.Safari", "com.brave.Browser"] {
        for process in NSRunningApplication.runningApplications(withBundleIdentifier: bundle) {
            let app = AXUIElementCreateApplication(process.processIdentifier)
            for window in attr(app, "AXWindows") as? [AXUIElement] ?? [] {
                guard (attr(window, "AXTitle") as? String)?.contains("ChatGPT") == true else { continue }
                if let found = composer(window) {
                    position(window)
                    return found
                }
            }
        }
    }
    return nil
}
while ProcessInfo.processInfo.systemUptime < deadline {
    if let (page, field) = locate() {
        // Let the page restore any saved draft before checking the field.
        Thread.sleep(forTimeInterval: 0.45)
        guard matches(page), let existing = attr(field, "AXValue") as? String else { continue }
        guard existing.isEmpty else { finish("occupied") }
        // Chromium may report success for AXSelectedText but insert nothing.
        guard AXUIElementSetAttributeValue(field, "AXValue" as CFString, draft as CFString) == .success else { finish("unavailable") }
        Thread.sleep(forTimeInterval: 0.25)
        guard matches(page), attr(field, "AXValue") as? String == draft else { finish("unavailable") }
        finish("filled")
    }
    Thread.sleep(forTimeInterval: 0.25)
}
finish("unavailable")
