import Cocoa
import Darwin
import Security
import WebKit

private func isLoopbackPortOccupied(_ port: UInt16) -> Bool {
  let fd = socket(AF_INET, SOCK_STREAM, 0)
  if fd < 0 { return true }
  defer { close(fd) }

  var addr = sockaddr_in()
  addr.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
  addr.sin_family = sa_family_t(AF_INET)
  addr.sin_port = port.bigEndian
  addr.sin_addr.s_addr = inet_addr("127.0.0.1")

  let connected = withUnsafePointer(to: &addr) {
    $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
      connect(fd, $0, socklen_t(MemoryLayout<sockaddr_in>.size))
    }
  }
  return connected == 0
}

private func canBindLoopbackPort(_ port: UInt16) -> UInt16? {
  let fd = socket(AF_INET, SOCK_STREAM, 0)
  if fd < 0 { return nil }
  defer { close(fd) }

  var addr = sockaddr_in()
  addr.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
  addr.sin_family = sa_family_t(AF_INET)
  addr.sin_port = port.bigEndian
  addr.sin_addr.s_addr = inet_addr("127.0.0.1")

  let bindRes = withUnsafePointer(to: &addr) {
    $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
      bind(fd, $0, socklen_t(MemoryLayout<sockaddr_in>.size))
    }
  }
  if bindRes != 0 { return nil }

  var outAddr = sockaddr_in()
  var len = socklen_t(MemoryLayout<sockaddr_in>.size)
  let nameRes = withUnsafeMutablePointer(to: &outAddr) {
    $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
      getsockname(fd, $0, &len)
    }
  }
  if nameRes != 0 { return nil }
  return UInt16(bigEndian: outAddr.sin_port)
}

private func chooseAvailableLoopbackPort(preferred: UInt16 = 4020) -> UInt16 {
  if !isLoopbackPortOccupied(preferred), let bound = canBindLoopbackPort(preferred) {
    return bound
  }
  return canBindLoopbackPort(0) ?? preferred
}

private func resolveDataDirectory() -> URL {
  if let override = ProcessInfo.processInfo.environment["BOTCAMP_DESKTOP_DATA_DIR"],
     !override.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
    return URL(fileURLWithPath: override, isDirectory: true)
  }
  let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
    ?? URL(fileURLWithPath: NSHomeDirectory()).appendingPathComponent("Library/Application Support", isDirectory: true)
  return base.appendingPathComponent("BotCamp", isDirectory: true)
}

private func loadOrCreateDesktopRunnerSecret(in dataDir: URL) throws -> String {
  let secretURL = dataDir.appendingPathComponent("desktop-runner.secret")
  if let existing = try? String(contentsOf: secretURL, encoding: .utf8)
      .trimmingCharacters(in: .whitespacesAndNewlines),
     existing.count >= 24 {
    return existing
  }
  var bytes = [UInt8](repeating: 0, count: 24)
  let status = SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes)
  let hex: String
  if status == errSecSuccess {
    hex = bytes.map { String(format: "%02x", $0) }.joined()
  } else {
    hex = UUID().uuidString.replacingOccurrences(of: "-", with: "").lowercased()
      + UUID().uuidString.replacingOccurrences(of: "-", with: "").lowercased()
  }
  let token = "bcc_mac_\(hex)"
  try token.write(to: secretURL, atomically: true, encoding: .utf8)
  try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: secretURL.path)
  return token
}

final class RuntimeSupervisor {
  let port: UInt16
  let dataDir: URL
  let baseURL: URL
  private var children: [Process] = []
  private var logHandles: [FileHandle] = []

  init() throws {
    self.port = chooseAvailableLoopbackPort(preferred: 4020)
    self.dataDir = resolveDataDirectory()
    self.baseURL = URL(string: "http://127.0.0.1:\(self.port)")!

    let fm = FileManager.default
    let logsDir = dataDir.appendingPathComponent("logs", isDirectory: true)
    let workspacesDir = dataDir.appendingPathComponent("workspaces", isDirectory: true)
    try fm.createDirectory(at: logsDir, withIntermediateDirectories: true)
    try fm.createDirectory(at: workspacesDir, withIntermediateDirectories: true)
  }

  func start() throws {
    guard let resourcesURL = resolveResourcesURL() else {
      throw NSError(
        domain: "BotCampDesktop",
        code: 1,
        userInfo: [NSLocalizedDescriptionKey: "Missing Contents/Resources bundle directory."]
      )
    }

    let nodeBin = resourcesURL.appendingPathComponent("runtime/bin/node")
    let appDir = resourcesURL.appendingPathComponent("app", isDirectory: true)
    let fm = FileManager.default

    guard fm.isExecutableFile(atPath: nodeBin.path) else {
      throw NSError(
        domain: "BotCampDesktop",
        code: 2,
        userInfo: [NSLocalizedDescriptionKey: "Embedded Node runtime not found at \(nodeBin.path)"]
      )
    }

    let secret = try loadOrCreateDesktopRunnerSecret(in: dataDir)
    var env = ProcessInfo.processInfo.environment
    let home = NSHomeDirectory()
    let extraPaths = [
      nodeBin.deletingLastPathComponent().path,
      "\(home)/.local/bin",
      "/opt/homebrew/bin",
      "/usr/local/bin",
      "/usr/bin",
      "/bin",
      "/usr/sbin",
      "/sbin",
    ]
    let existingPath = env["PATH"] ?? ""
    let mergedPath = (extraPaths + existingPath.split(separator: ":").map(String.init))
      .filter { !$0.isEmpty }
    var seen = Set<String>()
    env["PATH"] = mergedPath.filter { seen.insert($0).inserted }.joined(separator: ":")

    env["HOST"] = "127.0.0.1"
    env["PORT"] = String(port)
    env["BOTCAMP_API_PORT"] = String(port)
    env["BOTCAMP_API_URL"] = baseURL.absoluteString
    env["BOTCAMP_PLATFORM_DB_PATH"] = dataDir.appendingPathComponent("platform.sqlite").path
    env["BOTCAMP_RUNNER_DB_PATH"] = dataDir.appendingPathComponent("runner-ledger.sqlite").path
    env["BOTCAMP_RUNNER_PAIR_FILE"] = dataDir.appendingPathComponent("runner-device.json").path
    env["BOTCAMP_RUNNER_WORKSPACES_DIR"] = dataDir.appendingPathComponent("workspaces").path
    env["BOTCAMP_RUNNER_PORT"] = "0"
    env["BOTCAMP_DEVICE_ID"] = "macos_desktop_runner"
    env["BOTCAMP_DEVICE_CREDENTIAL"] = secret

    try spawnNodeService(
      name: "api",
      nodeBin: nodeBin,
      appDir: appDir,
      scriptRelPath: "services/api/dist/cli.js",
      env: env
    )
    try spawnNodeService(
      name: "worker",
      nodeBin: nodeBin,
      appDir: appDir,
      scriptRelPath: "services/worker/dist/cli.js",
      env: env
    )
    try spawnNodeService(
      name: "runner",
      nodeBin: nodeBin,
      appDir: appDir,
      scriptRelPath: "apps/runner/dist/cli.js",
      env: env
    )
  }

  private func resolveResourcesURL() -> URL? {
    if let res = Bundle.main.resourceURL,
       FileManager.default.fileExists(atPath: res.appendingPathComponent("runtime/bin/node").path) {
      return res
    }
    let execURL = URL(fileURLWithPath: CommandLine.arguments[0]).resolvingSymlinksInPath()
    let candidate = execURL
      .deletingLastPathComponent()
      .deletingLastPathComponent()
      .appendingPathComponent("Resources", isDirectory: true)
    if FileManager.default.fileExists(atPath: candidate.appendingPathComponent("runtime/bin/node").path) {
      return candidate
    }
    return nil
  }

  private func spawnNodeService(
    name: String,
    nodeBin: URL,
    appDir: URL,
    scriptRelPath: String,
    env: [String: String]
  ) throws {
    let scriptURL = appDir.appendingPathComponent(scriptRelPath)
    guard FileManager.default.fileExists(atPath: scriptURL.path) else {
      throw NSError(
        domain: "BotCampDesktop",
        code: 3,
        userInfo: [NSLocalizedDescriptionKey: "Missing bundled service entrypoint: \(scriptURL.path)"]
      )
    }

    let logURL = dataDir.appendingPathComponent("logs/\(name).log")
    if !FileManager.default.fileExists(atPath: logURL.path) {
      FileManager.default.createFile(atPath: logURL.path, contents: nil)
    }
    let proc = Process()
    proc.executableURL = nodeBin
    proc.arguments = [scriptURL.path]
    proc.currentDirectoryURL = appDir
    proc.environment = env

    if let fh = try? FileHandle(forWritingTo: logURL) {
      _ = try? fh.seekToEnd()
      proc.standardOutput = fh
      proc.standardError = fh
      logHandles.append(fh)
    }

    try proc.run()
    children.append(proc)
  }

  func stopAll() {
    for proc in children where proc.isRunning {
      proc.terminate()
    }
    let deadline = Date().addingTimeInterval(1.8)
    while Date() < deadline && children.contains(where: { $0.isRunning }) {
      Thread.sleep(forTimeInterval: 0.05)
    }
    for proc in children where proc.isRunning {
      kill(proc.processIdentifier, SIGKILL)
    }
    children.removeAll()
    for fh in logHandles {
      try? fh.close()
    }
    logHandles.removeAll()
  }
}

private func runHeadlessSelfTest() -> Int32 {
  do {
    let supervisor = try RuntimeSupervisor()
    try supervisor.start()
    defer { supervisor.stopAll() }

    let rootURL = URL(string: "\(supervisor.baseURL.absoluteString)/") ?? supervisor.baseURL
    let accountsURL = supervisor.baseURL.appendingPathComponent("v1/platform/auth/accounts")
    let deadline = Date().addingTimeInterval(20.0)
    var htmlOk = false
    var apiOk = false

    while Date() < deadline {
      if let (data, resp) = synchronousGet(url: rootURL),
         resp.statusCode == 200,
         let html = String(data: data, encoding: .utf8),
         html.contains("root") {
        htmlOk = true
      }
      if let (data, resp) = synchronousGet(url: accountsURL),
         resp.statusCode == 200,
         let json = String(data: data, encoding: .utf8),
         json.contains("\"humans\"") {
        apiOk = true
      }
      if htmlOk && apiOk {
        print("{\"status\":\"ok\",\"url\":\"\(supervisor.baseURL.absoluteString)\",\"self_test\":\"passed\"}")
        return 0
      }
      Thread.sleep(forTimeInterval: 0.15)
    }

    fputs("Self-test timed out waiting for embedded BotCamp gateway (htmlOk=\(htmlOk), apiOk=\(apiOk))\n", stderr)
    return 1
  } catch {
    fputs("Self-test failed: \(error.localizedDescription)\n", stderr)
    return 1
  }
}

private func synchronousGet(url: URL) -> (Data, HTTPURLResponse)? {
  let sem = DispatchSemaphore(value: 0)
  var result: (Data, HTTPURLResponse)?
  var req = URLRequest(url: url)
  req.timeoutInterval = 1.5
  let session = URLSession(configuration: .ephemeral)
  defer { session.finishTasksAndInvalidate() }
  let task = session.dataTask(with: req) { data, response, _ in
    if let d = data, let http = response as? HTTPURLResponse {
      result = (d, http)
    }
    sem.signal()
  }
  task.resume()
  _ = sem.wait(timeout: .now() + 2.0)
  return result
}

final class BotCampAppDelegate: NSObject, NSApplicationDelegate, WKUIDelegate, WKNavigationDelegate {
  private var supervisor: RuntimeSupervisor?
  private var window: NSWindow?
  private var webView: WKWebView?

  func applicationDidFinishLaunching(_ notification: Notification) {
    setupMainMenu()

    do {
      let sup = try RuntimeSupervisor()
      try sup.start()
      self.supervisor = sup
      createMainWindow(baseURL: sup.baseURL)
      pollUntilReadyAndLoad(baseURL: sup.baseURL, attemptsRemaining: 120)
    } catch {
      let alert = NSAlert()
      alert.alertStyle = .critical
      alert.messageText = "BotCamp 启动失败"
      alert.informativeText = error.localizedDescription
      alert.runModal()
      NSApp.terminate(nil)
    }
  }

  func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
    true
  }

  func applicationWillTerminate(_ notification: Notification) {
    supervisor?.stopAll()
  }

  private func createMainWindow(baseURL: URL) {
    let screenFrame = NSScreen.main?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1440, height: 900)
    let width = min(1380.0, max(1024.0, screenFrame.width * 0.9))
    let height = min(860.0, max(680.0, screenFrame.height * 0.88))
    let rect = NSRect(x: 0, y: 0, width: width, height: height)

    let win = NSWindow(
      contentRect: rect,
      styleMask: [.titled, .closable, .miniaturizable, .resizable],
      backing: .buffered,
      defer: false
    )
    win.title = "BotCamp"
    win.minSize = NSSize(width: 960, height: 640)
    win.backgroundColor = NSColor(calibratedRed: 0.980, green: 0.976, blue: 0.965, alpha: 1.0)
    win.center()

    let config = WKWebViewConfiguration()
    config.preferences.javaScriptCanOpenWindowsAutomatically = true

    let wv = WKWebView(frame: win.contentView?.bounds ?? rect, configuration: config)
    wv.autoresizingMask = [.width, .height]
    wv.uiDelegate = self
    wv.navigationDelegate = self
    wv.setValue(false, forKey: "drawsBackground")

    let bootHTML = """
    <!doctype html>
    <html lang="zh-CN">
    <head><meta charset="utf-8"><style>
      html,body{margin:0;height:100%;background:#FAF9F6;color:#18181B;font-family:-apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif;display:flex;align-items:center;justify-content:center}
      .box{display:flex;flex-direction:column;align-items:center;gap:12px}
      .dot{width:8px;height:8px;border-radius:50%;background:#18181B;opacity:.45;animation:p 1.1s ease-in-out infinite}
      .label{font-size:13px;color:#71717A;letter-spacing:.01em}
      @keyframes p{0%,100%{opacity:.25;transform:scale(.92)}50%{opacity:.85;transform:scale(1.06)}}
    </style></head>
    <body><div class="box"><div class="dot"></div><div class="label">正在启动本地工作区…</div></div></body>
    </html>
    """
    wv.loadHTMLString(bootHTML, baseURL: baseURL)

    win.contentView = wv
    win.makeKeyAndOrderFront(nil)
    NSApp.activate(ignoringOtherApps: true)

    self.window = win
    self.webView = wv
  }

  private func pollUntilReadyAndLoad(baseURL: URL, attemptsRemaining: Int) {
    let probeURL = baseURL.appendingPathComponent("v1/platform/auth/accounts")
    var req = URLRequest(url: probeURL)
    req.timeoutInterval = 1.0

    URLSession.shared.dataTask(with: req) { [weak self] _, response, _ in
      if let http = response as? HTTPURLResponse, http.statusCode == 200 {
        DispatchQueue.main.async {
          self?.webView?.load(URLRequest(url: baseURL))
        }
        return
      }
      guard attemptsRemaining > 1 else {
        DispatchQueue.main.async {
          self?.webView?.load(URLRequest(url: baseURL))
        }
        return
      }
      DispatchQueue.main.asyncAfter(deadline: .now() + 0.12) {
        self?.pollUntilReadyAndLoad(baseURL: baseURL, attemptsRemaining: attemptsRemaining - 1)
      }
    }.resume()
  }

  // Native macOS Finder open-file panel for <input type="file">
  func webView(
    _ webView: WKWebView,
    runOpenPanelWith parameters: WKOpenPanelParameters,
    initiatedByFrame frame: WKFrameInfo,
    completionHandler: @escaping ([URL]?) -> Void
  ) {
    let panel = NSOpenPanel()
    panel.canChooseFiles = true
    panel.canChooseDirectories = parameters.allowsDirectories
    panel.allowsMultipleSelection = parameters.allowsMultipleSelection
    panel.beginSheetModal(for: window ?? NSWindow()) { response in
      completionHandler(response == .OK ? panel.urls : nil)
    }
  }

  // Open target="_blank" external links in user's default browser
  func webView(
    _ webView: WKWebView,
    createWebViewWith configuration: WKWebViewConfiguration,
    for navigationAction: WKNavigationAction,
    windowFeatures: WKWindowFeatures
  ) -> WKWebView? {
    if let url = navigationAction.request.url {
      if url.host == "127.0.0.1" || url.host == "localhost" {
        webView.load(navigationAction.request)
      } else {
        NSWorkspace.shared.open(url)
      }
    }
    return nil
  }

  func webView(
    _ webView: WKWebView,
    decidePolicyFor navigationAction: WKNavigationAction,
    decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
  ) {
    if let url = navigationAction.request.url,
       let scheme = url.scheme?.lowercased(),
       (scheme == "http" || scheme == "https"),
       navigationAction.navigationType == .linkActivated,
       url.host != "127.0.0.1" && url.host != "localhost" {
      NSWorkspace.shared.open(url)
      decisionHandler(.cancel)
      return
    }
    decisionHandler(.allow)
  }

  @objc private func reloadWorkspace() {
    if let url = supervisor?.baseURL {
      webView?.load(URLRequest(url: url))
    } else {
      webView?.reload()
    }
  }

  @objc private func openInDefaultBrowser() {
    if let url = supervisor?.baseURL {
      NSWorkspace.shared.open(url)
    }
  }

  @objc private func openDataDirectory() {
    if let dir = supervisor?.dataDir {
      NSWorkspace.shared.open(dir)
    }
  }

  private func setupMainMenu() {
    let mainMenu = NSMenu()

    let appMenuItem = NSMenuItem()
    mainMenu.addItem(appMenuItem)
    let appMenu = NSMenu()
    appMenu.addItem(withTitle: "关于 BotCamp", action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)), keyEquivalent: "")
    appMenu.addItem(NSMenuItem.separator())
    let reloadItem = NSMenuItem(title: "刷新工作区", action: #selector(reloadWorkspace), keyEquivalent: "r")
    reloadItem.target = self
    appMenu.addItem(reloadItem)
    let browserItem = NSMenuItem(title: "在默认浏览器中打开", action: #selector(openInDefaultBrowser), keyEquivalent: "O")
    browserItem.keyEquivalentModifierMask = [.command, .shift]
    browserItem.target = self
    appMenu.addItem(browserItem)
    let dataItem = NSMenuItem(title: "打开本地数据目录", action: #selector(openDataDirectory), keyEquivalent: "")
    dataItem.target = self
    appMenu.addItem(dataItem)
    appMenu.addItem(NSMenuItem.separator())
    appMenu.addItem(withTitle: "隐藏 BotCamp", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
    appMenu.addItem(withTitle: "退出 BotCamp", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
    appMenuItem.submenu = appMenu

    let editMenuItem = NSMenuItem()
    mainMenu.addItem(editMenuItem)
    let editMenu = NSMenu(title: "编辑")
    editMenu.addItem(withTitle: "撤销", action: Selector(("undo:")), keyEquivalent: "z")
    editMenu.addItem(withTitle: "重做", action: Selector(("redo:")), keyEquivalent: "Z")
    editMenu.addItem(NSMenuItem.separator())
    editMenu.addItem(withTitle: "剪切", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
    editMenu.addItem(withTitle: "拷贝", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
    editMenu.addItem(withTitle: "粘贴", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
    editMenu.addItem(withTitle: "全选", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
    editMenuItem.submenu = editMenu

    let windowMenuItem = NSMenuItem()
    mainMenu.addItem(windowMenuItem)
    let windowMenu = NSMenu(title: "窗口")
    windowMenu.addItem(withTitle: "最小化", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
    windowMenu.addItem(withTitle: "缩放", action: #selector(NSWindow.performZoom(_:)), keyEquivalent: "")
    windowMenu.addItem(withTitle: "关闭窗口", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
    windowMenuItem.submenu = windowMenu

    NSApp.mainMenu = mainMenu
  }
}

if CommandLine.arguments.contains("--self-test") {
  exit(runHeadlessSelfTest())
}

let app = NSApplication.shared
app.setActivationPolicy(.regular)
let delegate = BotCampAppDelegate()
app.delegate = delegate
app.run()
