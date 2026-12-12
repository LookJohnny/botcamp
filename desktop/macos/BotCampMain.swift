import Cocoa
import CryptoKit
import Darwin
import Security
import WebKit

private let MAX_LOG_FILE_BYTES: UInt64 = 5 * 1024 * 1024

struct DesktopConfig: Codable, Equatable {
  var remoteServerURL: String?
}

private func desktopConfigFileURL(in dataDir: URL) -> URL {
  dataDir.appendingPathComponent("desktop-config.json")
}

private func normalizeRemoteServerURL(_ raw: String?) -> URL? {
  guard let rawText = raw?.trimmingCharacters(in: .whitespacesAndNewlines),
        !rawText.isEmpty else {
    return nil
  }

  var candidate = rawText
  if !candidate.contains("://") {
    let lower = candidate.lowercased()
    if lower.hasPrefix("127.0.0.1") || lower.hasPrefix("localhost") {
      candidate = "http://\(candidate)"
    } else {
      candidate = "https://\(candidate)"
    }
  }

  while candidate.hasSuffix("/") {
    candidate.removeLast()
  }

  guard var comps = URLComponents(string: candidate),
        let scheme = comps.scheme?.lowercased(),
        (scheme == "http" || scheme == "https"),
        let host = comps.host,
        !host.isEmpty,
        comps.user == nil,
        comps.password == nil else {
    return nil
  }

  comps.fragment = nil
  comps.query = nil
  if comps.path == "/" {
    comps.path = ""
  }
  return comps.url
}

private func formatServerHostLabel(_ url: URL) -> String {
  let host = url.host ?? url.absoluteString
  if let port = url.port {
    let scheme = url.scheme?.lowercased() ?? "https"
    let isDefaultPort = (scheme == "https" && port == 443) || (scheme == "http" && port == 80)
    if !isDefaultPort {
      return "\(host):\(port)"
    }
  }
  return host
}

private func canonicalWebOrigin(for url: URL) -> String? {
  guard let scheme = url.scheme?.lowercased(),
        (scheme == "http" || scheme == "https"),
        let rawHost = url.host?.lowercased(),
        !rawHost.isEmpty else {
    return nil
  }
  let host = (rawHost.contains(":") && !rawHost.hasPrefix("[")) ? "[\(rawHost)]" : rawHost
  let defaultPort = (scheme == "https") ? 443 : 80
  let port = url.port ?? defaultPort
  if port == defaultPort {
    return "\(scheme)://\(host)"
  }
  return "\(scheme)://\(host):\(port)"
}

private func canonicalSecurityOrigin(_ securityOrigin: WKSecurityOrigin) -> String? {
  let scheme = securityOrigin.`protocol`.lowercased()
  guard (scheme == "http" || scheme == "https"),
        !securityOrigin.host.isEmpty else {
    return nil
  }
  let rawHost = securityOrigin.host.lowercased()
  let host = (rawHost.contains(":") && !rawHost.hasPrefix("[")) ? "[\(rawHost)]" : rawHost
  let defaultPort = (scheme == "https") ? 443 : 80
  let port = (securityOrigin.port > 0) ? securityOrigin.port : defaultPort
  if port == defaultPort {
    return "\(scheme)://\(host)"
  }
  return "\(scheme)://\(host):\(port)"
}

private func jsonEncodedStringLiteral(_ value: String) -> String {
  guard let data = try? JSONSerialization.data(withJSONObject: [value]),
        let arrayJSON = String(data: data, encoding: .utf8),
        arrayJSON.count >= 2 else {
    return "\"\""
  }
  return String(arrayJSON.dropFirst().dropLast())
}

private func shortOriginKey(for url: URL?) -> String {
  guard let remote = url, let canonical = canonicalWebOrigin(for: remote) else { return "local" }
  let digest = SHA256.hash(data: Data(canonical.utf8))
  return digest.prefix(6).map { String(format: "%02x", $0) }.joined()
}

private func loadDesktopConfig(in dataDir: URL, useEnvironment: Bool = true) -> DesktopConfig {
  if useEnvironment, let envOverride = ProcessInfo.processInfo.environment["BOTCAMP_REMOTE_SERVER_URL"],
     let validEnvURL = normalizeRemoteServerURL(envOverride) {
    return DesktopConfig(remoteServerURL: validEnvURL.absoluteString)
  }

  let url = desktopConfigFileURL(in: dataDir)
  guard let data = try? Data(contentsOf: url),
        let decoded = try? JSONDecoder().decode(DesktopConfig.self, from: data) else {
    return DesktopConfig(remoteServerURL: nil)
  }
  if let normalized = normalizeRemoteServerURL(decoded.remoteServerURL) {
    return DesktopConfig(remoteServerURL: normalized.absoluteString)
  }
  return DesktopConfig(remoteServerURL: nil)
}

private func saveDesktopConfig(_ config: DesktopConfig, in dataDir: URL) throws {
  try FileManager.default.createDirectory(at: dataDir, withIntermediateDirectories: true)
  var sanitized = DesktopConfig(remoteServerURL: nil)
  if let normalized = normalizeRemoteServerURL(config.remoteServerURL) {
    sanitized.remoteServerURL = normalized.absoluteString
  }
  let encoder = JSONEncoder()
  encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
  let data = try encoder.encode(sanitized)
  let fileURL = desktopConfigFileURL(in: dataDir)
  try data.write(to: fileURL, options: .atomic)
  try? FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: fileURL.path)
}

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
  if preferred != 0, !isLoopbackPortOccupied(preferred), let bound = canBindLoopbackPort(preferred) {
    return bound
  }
  return canBindLoopbackPort(0) ?? preferred
}

private func defaultDataDirectory() -> URL {
  let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
    ?? URL(fileURLWithPath: NSHomeDirectory()).appendingPathComponent("Library/Application Support", isDirectory: true)
  return base.appendingPathComponent("BotCamp", isDirectory: true)
}

private func resolveDataDirectory() -> URL {
  if let override = ProcessInfo.processInfo.environment["BOTCAMP_DESKTOP_DATA_DIR"],
     !override.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
    return URL(fileURLWithPath: override, isDirectory: true)
  }
  return defaultDataDirectory()
}

private enum DesktopInstance {
  static let bundleID = "io.botcamp.desktop"

  // HOME, TMPDIR and the workspace can all differ between copies of the same app.
  // Keep the inode in place. The kernel drops the lock even on an abnormal exit.
  static let userLockPath = "/private/tmp/\(bundleID).\(getuid()).lock"

  static func lock(_ path: String) throws -> FileHandle? {
    let fd = open(path, O_CREAT | O_RDWR | O_CLOEXEC | O_NOFOLLOW | O_NONBLOCK, 0o600)
    guard fd >= 0 else { throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO) }
    let handle = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
    var info = stat()
    guard fstat(fd, &info) == 0, info.st_uid == getuid(),
          info.st_mode & S_IFMT == S_IFREG else { throw POSIXError(.EACCES) }
    if flock(fd, LOCK_EX | LOCK_NB) == 0 { return handle }
    if errno == EWOULDBLOCK { return nil }
    throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO)
  }

  static func runningApp() -> NSRunningApplication? {
    NSRunningApplication.runningApplications(withBundleIdentifier: bundleID).first {
      $0.processIdentifier != getpid() && !$0.isTerminated && $0.isFinishedLaunching &&
        $0.activationPolicy == .regular
    }
  }

  static func claim() throws -> [FileHandle]? {
    guard let userLock = try lock(userLockPath), runningApp() == nil else { return nil }
    // Older builds only take the workspace lock. Continue to interoperate with them.
    let dataDir = resolveDataDirectory()
    try FileManager.default.createDirectory(at: dataDir, withIntermediateDirectories: true)
    guard let workspaceLock = try lock(dataDir.appendingPathComponent("desktop.lock").path) else {
      return nil
    }
    return [userLock, workspaceLock]
  }

  static func reopen() {
    guard let app = runningApp() else { return } // A concurrent winner is still starting.
    app.unhide()
    app.activate(options: [.activateAllWindows])
    // Address the running process directly. Opening a bundle URL can start another copy.
    let event = NSAppleEventDescriptor(
      eventClass: AEEventClass(kCoreEventClass), eventID: AEEventID(kAEReopenApplication),
      targetDescriptor: NSAppleEventDescriptor(processIdentifier: app.processIdentifier),
      returnID: AEReturnID(kAutoGenerateReturnID), transactionID: AETransactionID(kAnyTransactionID)
    )
    _ = try? event.sendEvent(options: [.noReply, .neverInteract], timeout: 1)
  }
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

final class RuntimeSupervisor {
  let port: UInt16
  let dataDir: URL
  let localBaseURL: URL
  let remoteServerURL: URL?
  var activeWorkspaceURL: URL {
    remoteServerURL ?? localBaseURL
  }

  private var children: [Process] = []
  private var logHandles: [FileHandle] = []
  private var stdinPipes: [Pipe] = []
  private let isSelfTest: Bool

  init(remoteServerURL: URL? = nil, selfTestDirectory: URL? = nil) throws {
    self.isSelfTest = selfTestDirectory != nil
    self.port = chooseAvailableLoopbackPort(preferred: isSelfTest ? 0 : 4020)
    self.dataDir = selfTestDirectory ?? resolveDataDirectory()
    self.localBaseURL = URL(string: "http://127.0.0.1:\(self.port)")!
    self.remoteServerURL = remoteServerURL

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

    let isCloudMode = (remoteServerURL != nil)
    // Keep the embedded services' home, memory and Runner state in the fixture too.
    let home = isSelfTest ? dataDir.path : NSHomeDirectory()
    var env = isSelfTest
      ? ["HOME": home, "CFFIXED_USER_HOME": home, "TMPDIR": home, "BOTCAMP_DESKTOP_DATA_DIR": home]
      : ProcessInfo.processInfo.environment
    var nvmBinDirs: [String] = []
    let nvmNodesRoot = "\(home)/.nvm/versions/node"
    if let versions = try? fm.contentsOfDirectory(atPath: nvmNodesRoot) {
      for ver in versions.sorted().reversed() {
        let binPath = "\(nvmNodesRoot)/\(ver)/bin"
        if fm.fileExists(atPath: binPath) {
          nvmBinDirs.append(binPath)
        }
      }
    }
    let extraPaths = [
      nodeBin.deletingLastPathComponent().path,
      "\(home)/.local/bin",
      "\(home)/bin",
      "\(home)/.antigravity/antigravity/bin",
      "\(home)/.gemini/antigravity/bin",
      "\(home)/Library/Application Support/Antigravity/bin",
      "/Applications/Antigravity.app/Contents/Resources/app/bin",
      "\(home)/.claude/local",
      "\(home)/.claude/bin",
      "\(home)/.cursor/bin",
      "/Applications/Cursor.app/Contents/Resources/app/bin",
      "\(home)/.opencode/bin",
      "\(home)/.kimi-code/bin",
      "\(home)/.factory/bin",
      "\(home)/.qoder/bin",
    ] + nvmBinDirs + [
      "\(home)/.volta/bin",
      "\(home)/.asdf/shims",
      "\(home)/.local/share/mise/shims",
      "\(home)/Library/pnpm",
      "\(home)/.local/share/pnpm",
      "\(home)/.bun/bin",
      "\(home)/.npm-global/bin",
      "\(home)/.yarn/bin",
      "\(home)/.cargo/bin",
      "\(home)/go/bin",
      "/opt/homebrew/bin",
      "/opt/homebrew/sbin",
      "/usr/local/bin",
      "/usr/local/sbin",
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

    env["BOTCAMP_RUNNER_WORKSPACES_DIR"] = dataDir.appendingPathComponent("workspaces").path
    env["BOTCAMP_RUNNER_PORT"] = "0"
    env["BOTCAMP_EXIT_ON_STDIN_EOF"] = "1"

    if isCloudMode, let remoteURL = remoteServerURL {
      // Hybrid Cloud Mode: WKWebView connects directly to remote Cloud Server while
      // embedded local Runner connects to BOTCAMP_API_URL = remoteURL so local Mac
      // assistants can pair and execute jobs for the user's Cloud account.
      // IMPORTANT: Do NOT inject local embedded BOTCAMP_DEVICE_CREDENTIAL here so
      // remote pairing credentials in ~/.botcamp/runner-pairing.json take effect.
      env.removeValue(forKey: "BOTCAMP_DEVICE_CREDENTIAL")
      env.removeValue(forKey: "BOTCAMP_DEV_DEVICE_CREDENTIAL")
      let originHash = shortOriginKey(for: remoteURL)
      env["BOTCAMP_API_URL"] = remoteURL.absoluteString
      env["BOTCAMP_RUNNER_DB_PATH"] = dataDir.appendingPathComponent("runner-ledger-\(originHash).sqlite").path

      _ = try spawnNodeService(
        name: "runner",
        nodeBin: nodeBin,
        appDir: appDir,
        scriptRelPath: "apps/runner/dist/cli.js",
        env: env
      )
      return
    }

    // Default Local Workstation Mode: run embedded API + Worker + Runner on 127.0.0.1:<port>
    // (supports full offline operation AND bidirectional /v1/platform/sync/* cloud replication)
    let secret = try loadOrCreateDesktopRunnerSecret(in: dataDir)
    env["BOTCAMP_LOCAL_WORKSTATION"] = "1"
    env["BOTCAMP_DEVICE_ID"] = "macos_desktop_runner"
    env["BOTCAMP_DEVICE_CREDENTIAL"] = secret
    env["HOST"] = "127.0.0.1"
    env["PORT"] = String(port)
    env["BOTCAMP_API_PORT"] = String(port)
    env["BOTCAMP_API_URL"] = localBaseURL.absoluteString
    env["BOTCAMP_PLATFORM_DB_PATH"] = dataDir.appendingPathComponent("platform.sqlite").path
    env["BOTCAMP_RUNNER_DB_PATH"] = dataDir.appendingPathComponent("runner-ledger.sqlite").path
    env["BOTCAMP_RUNNER_PAIR_FILE"] = dataDir.appendingPathComponent("runner-device.json").path

    let apiProc = try spawnNodeService(
      name: "api",
      nodeBin: nodeBin,
      appDir: appDir,
      scriptRelPath: "services/api/dist/cli.js",
      env: env
    )

    let accountsURL = localBaseURL.appendingPathComponent("v1/platform/auth/accounts")
    let apiDeadline = Date().addingTimeInterval(8.0)
    while Date() < apiDeadline {
      if !apiProc.isRunning {
        throw NSError(
          domain: "BotCampDesktop",
          code: 4,
          userInfo: [NSLocalizedDescriptionKey: "Embedded API gateway exited early (status \(apiProc.terminationStatus)). Inspect \(dataDir.appendingPathComponent("logs/api.log").path)."]
        )
      }
      if let (_, resp) = synchronousGet(url: accountsURL), resp.statusCode == 200 {
        break
      }
      Thread.sleep(forTimeInterval: 0.08)
    }

    _ = try spawnNodeService(
      name: "worker",
      nodeBin: nodeBin,
      appDir: appDir,
      scriptRelPath: "services/worker/dist/cli.js",
      env: env
    )
    _ = try spawnNodeService(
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

  private func rotateLogIfOversized(_ logURL: URL) {
    let fm = FileManager.default
    guard let attrs = try? fm.attributesOfItem(atPath: logURL.path),
          let size = attrs[.size] as? UInt64,
          size > MAX_LOG_FILE_BYTES else {
      return
    }
    let prevURL = logURL.deletingPathExtension().appendingPathExtension("prev.log")
    try? fm.removeItem(at: prevURL)
    try? fm.moveItem(at: logURL, to: prevURL)
  }

  private func spawnNodeService(
    name: String,
    nodeBin: URL,
    appDir: URL,
    scriptRelPath: String,
    env: [String: String]
  ) throws -> Process {
    let scriptURL = appDir.appendingPathComponent(scriptRelPath)
    guard FileManager.default.fileExists(atPath: scriptURL.path) else {
      throw NSError(
        domain: "BotCampDesktop",
        code: 3,
        userInfo: [NSLocalizedDescriptionKey: "Missing bundled service entrypoint: \(scriptURL.path)"]
      )
    }

    let logURL = dataDir.appendingPathComponent("logs/\(name).log")
    rotateLogIfOversized(logURL)
    if !FileManager.default.fileExists(atPath: logURL.path) {
      FileManager.default.createFile(atPath: logURL.path, contents: nil)
    }
    let proc = Process()
    proc.executableURL = nodeBin
    proc.arguments = [scriptURL.path]
    proc.currentDirectoryURL = appDir
    proc.environment = env

    let stdinPipe = Pipe()
    proc.standardInput = stdinPipe
    stdinPipes.append(stdinPipe)

    if let fh = try? FileHandle(forWritingTo: logURL) {
      _ = try? fh.seekToEnd()
      proc.standardOutput = fh
      proc.standardError = fh
      logHandles.append(fh)
    }

    try proc.run()
    children.append(proc)
    return proc
  }

  func stopAll() {
    for pipe in stdinPipes {
      try? pipe.fileHandleForWriting.close()
    }
    stdinPipes.removeAll()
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
    let fm = FileManager.default
    let requested = resolveDataDirectory().resolvingSymlinksInPath().standardizedFileURL
    let desktop = defaultDataDirectory().resolvingSymlinksInPath().standardizedFileURL
    // Only a dedicated override may receive the test writes. Also protect
    // existing configs in custom workspaces, including aliases of the default.
    let isolated = requested.path.caseInsensitiveCompare(desktop.path) == .orderedSame
      || fm.fileExists(atPath: desktopConfigFileURL(in: requested).path)
    let dataDir = isolated
      ? fm.temporaryDirectory.appendingPathComponent("botcamp-self-test-\(UUID().uuidString)", isDirectory: true)
      : requested
    if isolated {
      try fm.createDirectory(at: dataDir, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
    }
    defer {
      if isolated {
        do { try fm.removeItem(at: dataDir) }
        catch { fputs("Self-test cleanup failed: \(error.localizedDescription)\n", stderr) }
      }
    }

    // Verify DesktopConfig persistence & URL normalization round-trip
    try saveDesktopConfig(DesktopConfig(remoteServerURL: "https://cloud.botcamp.example.com/"), in: dataDir)
    let loadedCloud = loadDesktopConfig(in: dataDir, useEnvironment: false)
    guard loadedCloud.remoteServerURL == "https://cloud.botcamp.example.com" else {
      fputs("Self-test failed: DesktopConfig cloud URL normalization mismatch (\(loadedCloud.remoteServerURL ?? "nil"))\n", stderr)
      return 1
    }
    try saveDesktopConfig(DesktopConfig(remoteServerURL: nil), in: dataDir)
    let loadedLocal = loadDesktopConfig(in: dataDir, useEnvironment: false)
    guard loadedLocal.remoteServerURL == nil else {
      fputs("Self-test failed: DesktopConfig local reset mismatch\n", stderr)
      return 1
    }
    guard canonicalWebOrigin(for: URL(string: "https://cloud.botcamp.example.com:443/workspace")!) == "https://cloud.botcamp.example.com",
          canonicalWebOrigin(for: URL(string: "http://cloud.botcamp.example.com/workspace")!) != "https://cloud.botcamp.example.com",
          canonicalWebOrigin(for: URL(string: "http://127.0.0.1:4020/")!) != canonicalWebOrigin(for: URL(string: "http://127.0.0.1:4021/")!) else {
      fputs("Self-test failed: canonicalWebOrigin full-origin isolation check failed\n", stderr)
      return 1
    }

    let supervisor = try RuntimeSupervisor(selfTestDirectory: dataDir)
    defer { supervisor.stopAll() }
    try supervisor.start()

    let rootURL = URL(string: "\(supervisor.activeWorkspaceURL.absoluteString)/") ?? supervisor.activeWorkspaceURL
    let accountsURL = supervisor.activeWorkspaceURL.appendingPathComponent("v1/platform/auth/accounts")
    let deadline = Date().addingTimeInterval(15.0)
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
        print("{\"status\":\"ok\",\"url\":\"\(supervisor.activeWorkspaceURL.absoluteString)\",\"hybrid_config\":\"verified\",\"self_test\":\"passed\"}")
        return 0
      }
      Thread.sleep(forTimeInterval: 0.12)
    }

    fputs("Self-test timed out waiting for embedded BotCamp gateway (htmlOk=\(htmlOk), apiOk=\(apiOk))\n", stderr)
    return 1
  } catch {
    fputs("Self-test failed: \(error.localizedDescription)\n", stderr)
    return 1
  }
}

private struct BlobExport {
  let filename: String
  let data: Data

  init?(_ body: Any) {
    guard let payload = body as? [String: String],
          let name = payload["filename"]?.trimmingCharacters(in: .whitespacesAndNewlines),
          !name.isEmpty, !name.contains("/"), !name.contains("\0"), name != ".", name != "..",
          let base64 = payload["base64"],
          let decoded = Data(base64Encoded: base64), !decoded.isEmpty else { return nil }
    filename = name
    data = decoded
  }
}

private struct PendingDownload {
  let destination: URL
  let temporary: URL

  init(destination: URL) {
    self.destination = destination
    // WebKit needs a nonexistent file. A sibling keeps the final rename atomic.
    temporary = destination.deletingLastPathComponent()
      .appendingPathComponent(".botcamp-\(UUID().uuidString).download")
  }

  func finish() throws {
    guard Darwin.rename(temporary.path, destination.path) == 0 else {
      let error = POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO)
      discard()
      throw error
    }
  }

  func discard() {
    unlink(temporary.path)
  }
}

final class BotCampAppDelegate: NSObject, NSApplicationDelegate, WKUIDelegate, WKNavigationDelegate, WKDownloadDelegate, WKScriptMessageHandler {
  private var supervisor: RuntimeSupervisor?
  private var window: NSWindow?
  private var webView: WKWebView?
  private var modeStatusMenuItem: NSMenuItem?
  private var pendingDownloads: [ObjectIdentifier: PendingDownload] = [:]

  func applicationDidFinishLaunching(_ notification: Notification) {
    let dataDir = resolveDataDirectory()
    let config = loadDesktopConfig(in: dataDir)
    let remoteURL = normalizeRemoteServerURL(config.remoteServerURL)

    setupMainMenu()

    do {
      let sup = try RuntimeSupervisor(remoteServerURL: remoteURL)
      try sup.start()
      self.supervisor = sup
      updateModeIndicators()
      createMainWindow(dataDir: sup.dataDir, activeWorkspaceURL: sup.activeWorkspaceURL, remoteURL: sup.remoteServerURL)
      loadActiveWorkspace()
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

  func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
    guard let window else { return true }
    sender.unhide(nil)
    if window.isMiniaturized { window.deminiaturize(nil) }
    window.makeKeyAndOrderFront(nil)
    sender.activate(ignoringOtherApps: true)
    return false
  }

  func applicationWillTerminate(_ notification: Notification) {
    for pending in pendingDownloads.values { pending.discard() }
    pendingDownloads.removeAll()
    supervisor?.stopAll()
  }

  private func modeIndicatorTitle(for remoteURL: URL?) -> String {
    if let remote = remoteURL {
      return "当前模式：云端服务器 (\(formatServerHostLabel(remote)))"
    }
    return "当前模式：本机独立工作区"
  }

  private func updateModeIndicators() {
    let remoteURL = supervisor?.remoteServerURL
    modeStatusMenuItem?.title = modeIndicatorTitle(for: remoteURL)
    if let remote = remoteURL {
      window?.title = "BotCamp — \(formatServerHostLabel(remote))"
    } else {
      window?.title = "BotCamp"
    }
  }

  private func loadActiveWorkspace() {
    guard let target = supervisor?.activeWorkspaceURL else { return }
    let loadURL = target.path.isEmpty ? (URL(string: "\(target.absoluteString)/") ?? target) : target
    webView?.load(URLRequest(url: loadURL))
  }

  private func isTrustedWorkspaceURL(_ url: URL) -> Bool {
    guard let candidateOrigin = canonicalWebOrigin(for: url),
          let activeURL = supervisor?.activeWorkspaceURL,
          let trustedOrigin = canonicalWebOrigin(for: activeURL) else {
      return false
    }
    return candidateOrigin == trustedOrigin
  }

  private func isTrustedFrame(_ frameInfo: WKFrameInfo) -> Bool {
    guard frameInfo.isMainFrame,
          let frameOrigin = canonicalSecurityOrigin(frameInfo.securityOrigin),
          let activeURL = supervisor?.activeWorkspaceURL,
          let trustedOrigin = canonicalWebOrigin(for: activeURL) else {
      return false
    }
    return frameOrigin == trustedOrigin
  }

  private func sessionSnapshotFileURL(in dataDir: URL, remoteURL: URL?) -> URL {
    let key = shortOriginKey(for: remoteURL)
    if key == "local" {
      return dataDir.appendingPathComponent("webview-session.json")
    }
    return dataDir.appendingPathComponent("webview-session-\(key).json")
  }

  private func loadSavedSessionJSON(in dataDir: URL, remoteURL: URL?) -> String {
    let url = sessionSnapshotFileURL(in: dataDir, remoteURL: remoteURL)
    guard let raw = try? String(contentsOf: url, encoding: .utf8),
          let data = raw.data(using: .utf8),
          (try? JSONSerialization.jsonObject(with: data)) is [String: String] else {
      return "{}"
    }
    return raw
  }

  private func saveSessionSnapshot(_ dict: [String: String], in dataDir: URL, remoteURL: URL?) {
    let url = sessionSnapshotFileURL(in: dataDir, remoteURL: remoteURL)
    guard let data = try? JSONSerialization.data(withJSONObject: dict, options: [.sortedKeys]),
          let text = String(data: data, encoding: .utf8) else {
      return
    }
    try? text.write(to: url, atomically: true, encoding: .utf8)
    try? FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: url.path)
  }

  private func buildBridgeUserScript(dataDir: URL, activeWorkspaceURL: URL, remoteURL: URL?) -> WKUserScript {
    let savedJSON = loadSavedSessionJSON(in: dataDir, remoteURL: remoteURL)
    let expectedOrigin = canonicalWebOrigin(for: activeWorkspaceURL) ?? ""
    let expectedOriginLiteral = jsonEncodedStringLiteral(expectedOrigin)
    let bridgeJS = """
    (function() {
      var expectedOrigin = \(expectedOriginLiteral);
      if (!expectedOrigin || !window.location || String(window.location.origin || "").toLowerCase() !== expectedOrigin) {
        return;
      }
      try {
        var initial = \(savedJSON);
        if (initial && typeof initial === "object") {
          Object.keys(initial).forEach(function(k) {
            if (window.sessionStorage.getItem(k) === null) {
              window.sessionStorage.setItem(k, String(initial[k]));
            }
          });
        }
        function syncSnapshot() {
          var snap = {};
          for (var i = 0; i < window.sessionStorage.length; i++) {
            var k = window.sessionStorage.key(i);
            if (k && (k.indexOf("botcamp_") === 0 || k.indexOf("bc_") === 0)) {
              snap[k] = window.sessionStorage.getItem(k) || "";
            }
          }
          if (window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.botcampSessionSync) {
            window.webkit.messageHandlers.botcampSessionSync.postMessage(snap);
          }
        }
        var origSet = Storage.prototype.setItem;
        var origRemove = Storage.prototype.removeItem;
        var origClear = Storage.prototype.clear;
        Storage.prototype.setItem = function(k, v) {
          origSet.call(this, k, v);
          if (this === window.sessionStorage) syncSnapshot();
        };
        Storage.prototype.removeItem = function(k) {
          origRemove.call(this, k);
          if (this === window.sessionStorage) syncSnapshot();
        };
        Storage.prototype.clear = function() {
          origClear.call(this);
          if (this === window.sessionStorage) syncSnapshot();
        };
      } catch (_) {}

      // Native NSSavePanel bridge for client-generated blob:/data: <a download> links
      document.addEventListener("click", function(ev) {
        var el = ev.target && ev.target.closest ? ev.target.closest("a[download]") : null;
        if (!el) return;
        var href = el.getAttribute("href") || "";
        if (href.indexOf("blob:") !== 0 && href.indexOf("data:") !== 0) return;
        if (!window.webkit || !window.webkit.messageHandlers || !window.webkit.messageHandlers.botcampSaveBlob) return;
        ev.preventDefault();
        var filename = el.getAttribute("download") || "botcamp-export";
        fetch(href).then(function(r) {
          if (!r.ok) throw new Error("HTTP " + r.status);
          return r.blob();
        }).then(function(blob) {
          var reader = new FileReader();
          reader.onload = function() {
            if (!(typeof reader.result === "string" && reader.result.includes(","))) {
              window.alert("导出失败，文件数据格式无效。");
              return;
            }
            var b64 = reader.result.slice(reader.result.indexOf(",") + 1);
            if (!b64.trim()) {
              window.alert("导出失败，文件内容为空。");
              return;
            }
            try {
              window.webkit.messageHandlers.botcampSaveBlob.postMessage({ filename: filename, base64: b64 });
            } catch {
              window.alert("导出失败，无法打开保存对话框。");
            }
          };
          reader.onerror = function() { window.alert("导出失败，无法读取文件。请重试。"); };
          reader.onabort = function() { window.alert("文件读取已中止，未保存导出文件。"); };
          reader.readAsDataURL(blob);
        }).catch(function() {
          window.alert("导出失败，无法获取文件内容。请重试。");
        });
      }, true);
    })();
    """
    return WKUserScript(source: bridgeJS, injectionTime: .atDocumentStart, forMainFrameOnly: true)
  }

  private func createMainWindow(dataDir: URL, activeWorkspaceURL: URL, remoteURL: URL?) {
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
    win.minSize = NSSize(width: 960, height: 640)
    win.backgroundColor = NSColor(calibratedRed: 0.980, green: 0.976, blue: 0.965, alpha: 1.0)
    win.center()

    let userContent = WKUserContentController()
    userContent.add(self, name: "botcampSessionSync")
    userContent.add(self, name: "botcampSaveBlob")
    userContent.addUserScript(buildBridgeUserScript(dataDir: dataDir, activeWorkspaceURL: activeWorkspaceURL, remoteURL: remoteURL))

    let config = WKWebViewConfiguration()
    config.userContentController = userContent
    config.preferences.javaScriptCanOpenWindowsAutomatically = true

    let wv = WKWebView(frame: win.contentView?.bounds ?? rect, configuration: config)
    wv.autoresizingMask = [.width, .height]
    wv.uiDelegate = self
    wv.navigationDelegate = self
    wv.setValue(false, forKey: "drawsBackground")

    win.contentView = wv
    win.makeKeyAndOrderFront(nil)
    NSApp.activate(ignoringOtherApps: true)

    self.window = win
    self.webView = wv
    updateModeIndicators()
  }

  private func applyServerModeSwitch(newRemoteURL: URL?) {
    let dataDir = supervisor?.dataDir ?? resolveDataDirectory()
    let previousRemoteURL = supervisor?.remoteServerURL

    if previousRemoteURL?.absoluteString == newRemoteURL?.absoluteString {
      loadActiveWorkspace()
      return
    }

    do {
      try saveDesktopConfig(DesktopConfig(remoteServerURL: newRemoteURL?.absoluteString), in: dataDir)
      supervisor?.stopAll()

      let nextSupervisor = try RuntimeSupervisor(remoteServerURL: newRemoteURL)
      try nextSupervisor.start()
      self.supervisor = nextSupervisor

      if let uc = webView?.configuration.userContentController {
        uc.removeAllUserScripts()
        uc.addUserScript(buildBridgeUserScript(dataDir: dataDir, activeWorkspaceURL: nextSupervisor.activeWorkspaceURL, remoteURL: newRemoteURL))
      }

      updateModeIndicators()
      loadActiveWorkspace()
    } catch {
      // Roll back cleanly to previous mode if starting the new runtime failed
      try? saveDesktopConfig(DesktopConfig(remoteServerURL: previousRemoteURL?.absoluteString), in: dataDir)
      if let fallback = try? RuntimeSupervisor(remoteServerURL: previousRemoteURL) {
        try? fallback.start()
        self.supervisor = fallback
      }
      updateModeIndicators()

      let errAlert = NSAlert()
      errAlert.alertStyle = .warning
      errAlert.messageText = "切换工作区模式失败"
      errAlert.informativeText = error.localizedDescription
      errAlert.addButton(withTitle: "确定")
      errAlert.runModal()
    }
  }

  @objc private func promptCloudServerConfiguration() {
    let alert = NSAlert()
    alert.alertStyle = .informational
    alert.messageText = "连接云端服务器 / 多端同步"
    alert.informativeText =
      "连接远程 BotCamp 云端服务器后，桌面端将直连云端多端实时工作区，同时本机内置 Runner 仍会在后台安全运行并指向该云端服务器，方便云端账号配对调用本机助理。\n\n切回本机独立模式时，所有数据保存在本机，也可在工作区「设置 → 云端同步与服务器」中配置双向增量同步。"

    let inputField = NSTextField(frame: NSRect(x: 0, y: 0, width: 380, height: 26))
    inputField.placeholderString = "https://your-botcamp-cloud.example.com"
    inputField.stringValue = supervisor?.remoteServerURL?.absoluteString ?? ""
    inputField.font = NSFont.systemFont(ofSize: 13.0)
    alert.accessoryView = inputField

    alert.addButton(withTitle: "连接云端服务器")
    alert.addButton(withTitle: "切回本机独立模式")
    alert.addButton(withTitle: "取消")

    let handleResponse: (NSApplication.ModalResponse) -> Void = { [weak self] response in
      guard let self = self else { return }
      if response == .alertFirstButtonReturn {
        let raw = inputField.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let validURL = normalizeRemoteServerURL(raw) else {
          let invalidAlert = NSAlert()
          invalidAlert.alertStyle = .warning
          invalidAlert.messageText = "无效的云端服务器地址"
          invalidAlert.informativeText = "请输入完整的 http:// 或 https:// 服务器地址，例如：https://your-botcamp-cloud.example.com"
          invalidAlert.addButton(withTitle: "确定")
          invalidAlert.runModal()
          return
        }
        self.applyServerModeSwitch(newRemoteURL: validURL)
      } else if response == .alertSecondButtonReturn {
        self.applyServerModeSwitch(newRemoteURL: nil)
      }
    }

    if let win = window, win.isVisible {
      alert.window.initialFirstResponder = inputField
      alert.beginSheetModal(for: win, completionHandler: handleResponse)
    } else {
      alert.window.initialFirstResponder = inputField
      handleResponse(alert.runModal())
    }
  }

  private func reportDownloadError(_ detail: String) {
    NSLog("BotCamp download failed: %@", detail)
    guard let window else { return }
    let alert = NSAlert()
    alert.alertStyle = .warning
    alert.messageText = "无法保存文件"
    alert.informativeText = detail
    alert.beginSheetModal(for: window)
  }

  func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
    guard isTrustedFrame(message.frameInfo) else {
      return
    }
    if message.name == "botcampSessionSync",
       let dict = message.body as? [String: String],
       let sup = supervisor {
      saveSessionSnapshot(dict, in: sup.dataDir, remoteURL: sup.remoteServerURL)
      return
    }
    guard message.name == "botcampSaveBlob" else { return }
    guard let blob = BlobExport(message.body), let window else {
      reportDownloadError("导出的文件名或内容无效，请重新导出。")
      return
    }
    let panel = NSSavePanel()
    panel.nameFieldStringValue = blob.filename
    panel.canCreateDirectories = true
    panel.beginSheetModal(for: window) { response in
      guard response == .OK, let destURL = panel.url else { return }
      do {
        try blob.data.write(to: destURL, options: .atomic)
      } catch {
        self.reportDownloadError(error.localizedDescription)
      }
    }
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

  func webView(
    _ webView: WKWebView,
    runJavaScriptAlertPanelWithMessage message: String,
    initiatedByFrame frame: WKFrameInfo,
    completionHandler: @escaping () -> Void
  ) {
    let alert = NSAlert()
    alert.messageText = "BotCamp"
    alert.informativeText = message
    alert.addButton(withTitle: "确定")
    alert.runModal()
    completionHandler()
  }

  func webView(
    _ webView: WKWebView,
    runJavaScriptConfirmPanelWithMessage message: String,
    initiatedByFrame frame: WKFrameInfo,
    completionHandler: @escaping (Bool) -> Void
  ) {
    let alert = NSAlert()
    alert.messageText = "BotCamp"
    alert.informativeText = message
    alert.addButton(withTitle: "确定")
    alert.addButton(withTitle: "取消")
    completionHandler(alert.runModal() == .alertFirstButtonReturn)
  }

  func webView(
    _ webView: WKWebView,
    runJavaScriptTextInputPanelWithPrompt prompt: String,
    defaultText: String?,
    initiatedByFrame frame: WKFrameInfo,
    completionHandler: @escaping (String?) -> Void
  ) {
    let alert = NSAlert()
    alert.messageText = prompt
    let input = NSTextField(frame: NSRect(x: 0, y: 0, width: 280, height: 24))
    input.stringValue = defaultText ?? ""
    alert.accessoryView = input
    alert.addButton(withTitle: "确定")
    alert.addButton(withTitle: "取消")
    completionHandler(alert.runModal() == .alertFirstButtonReturn ? input.stringValue : nil)
  }

  // Open target="_blank" external links in user's default browser while keeping workspace links in-app
  func webView(
    _ webView: WKWebView,
    createWebViewWith configuration: WKWebViewConfiguration,
    for navigationAction: WKNavigationAction,
    windowFeatures: WKWindowFeatures
  ) -> WKWebView? {
    if let url = navigationAction.request.url {
      if isTrustedWorkspaceURL(url) {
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
    if navigationAction.shouldPerformDownload {
      decisionHandler(.download)
      return
    }
    if let url = navigationAction.request.url,
       let scheme = url.scheme?.lowercased(),
       (scheme == "http" || scheme == "https"),
       (navigationAction.navigationType == .linkActivated || navigationAction.targetFrame?.isMainFrame == true),
       !isTrustedWorkspaceURL(url) {
      NSWorkspace.shared.open(url)
      decisionHandler(.cancel)
      return
    }
    decisionHandler(.allow)
  }

  func webView(
    _ webView: WKWebView,
    decidePolicyFor navigationResponse: WKNavigationResponse,
    decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void
  ) {
    if let http = navigationResponse.response as? HTTPURLResponse,
       let disp = http.value(forHTTPHeaderField: "Content-Disposition"),
       disp.lowercased().contains("attachment") {
      decisionHandler(.download)
      return
    }
    if !navigationResponse.canShowMIMEType {
      decisionHandler(.download)
      return
    }
    decisionHandler(.allow)
  }

  func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
    download.delegate = self
  }

  func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) {
    download.delegate = self
  }

  func download(
    _ download: WKDownload,
    decideDestinationUsing response: URLResponse,
    suggestedFilename: String,
    completionHandler: @escaping (URL?) -> Void
  ) {
    if let http = response as? HTTPURLResponse, !(200..<300).contains(http.statusCode) {
      completionHandler(nil)
      reportDownloadError("下载失败，服务器返回 HTTP \(http.statusCode)。")
      return
    }
    guard let window else { completionHandler(nil); return }
    let panel = NSSavePanel()
    panel.nameFieldStringValue = suggestedFilename
    panel.canCreateDirectories = true
    panel.beginSheetModal(for: window) { result in
      if result == .OK, let dest = panel.url {
        let pending = PendingDownload(destination: dest)
        self.pendingDownloads[ObjectIdentifier(download)] = pending
        completionHandler(pending.temporary)
      } else {
        completionHandler(nil)
      }
    }
  }

  func downloadDidFinish(_ download: WKDownload) {
    guard let pending = pendingDownloads.removeValue(forKey: ObjectIdentifier(download)) else { return }
    do {
      try pending.finish()
    } catch {
      reportDownloadError(error.localizedDescription)
    }
  }

  func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
    pendingDownloads.removeValue(forKey: ObjectIdentifier(download))?.discard()
    if (error as? URLError)?.code != .cancelled {
      reportDownloadError(error.localizedDescription)
    }
  }

  @objc private func reloadWorkspace() {
    if supervisor?.activeWorkspaceURL != nil {
      loadActiveWorkspace()
    } else {
      webView?.reload()
    }
  }

  @objc private func openInDefaultBrowser() {
    if let url = supervisor?.activeWorkspaceURL {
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

    let statusItem = NSMenuItem(title: modeIndicatorTitle(for: supervisor?.remoteServerURL), action: nil, keyEquivalent: "")
    statusItem.isEnabled = false
    appMenu.addItem(statusItem)
    self.modeStatusMenuItem = statusItem

    let cloudItem = NSMenuItem(
      title: "连接云端服务器 / 多端同步…",
      action: #selector(promptCloudServerConfiguration),
      keyEquivalent: "K"
    )
    cloudItem.keyEquivalentModifierMask = [.command, .shift]
    cloudItem.target = self
    appMenu.addItem(cloudItem)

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

do {
  // Claim before AppKit activation, loading a workspace or spawning any services.
  guard let locks = try DesktopInstance.claim() else {
    if CommandLine.arguments.contains("--require-new-instance") {
      fputs("BotCamp is already running. Skipping desktop smoke test.\n", stderr)
      exit(EX_TEMPFAIL)
    }
    DesktopInstance.reopen()
    exit(EXIT_SUCCESS)
  }
  withExtendedLifetime(locks) {
    let app = NSApplication.shared
    app.setActivationPolicy(.regular)
    let delegate = BotCampAppDelegate()
    app.delegate = delegate
    withExtendedLifetime(delegate) { app.run() }
  }
} catch {
  fputs("BotCamp could not lock the desktop workspace: \(error.localizedDescription)\n", stderr)
  exit(EXIT_FAILURE)
}
