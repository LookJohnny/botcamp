// Appended by linux-portions.py to the selected production source sections.
private let fm = FileManager.default
private func downloads() throws {
  let dest = URL(fileURLWithPath: "/tmp/已有 文件.md")
  let original = Data("original".utf8)
  try original.write(to: dest)
  for (name, content) in [("", "QQ=="), (" ", "QQ=="), ("ok", ""), ("ok", "Q!Q=="), ("a/b", "QQ==")] {
    precondition(BlobExport(["filename": name, "base64": content]) == nil)
  }
  let blob = BlobExport(["filename": "已有 文件.md", "base64": "QQ=="])!
  precondition(blob.data == Data("A".utf8))
  let failed = PendingDownload(destination: dest)
  let complete = PendingDownload(destination: dest)
  precondition(failed.temporary != complete.temporary)
  try blob.data.write(to: failed.temporary)
  failed.discard()
  precondition(!fm.fileExists(atPath: failed.temporary.path))
  do { try failed.finish(); fatalError("Missing download replaced original") }
  catch let e as POSIXError { precondition(e.code == .ENOENT) }
  try blob.data.write(to: complete.temporary)
  precondition((try? Data(contentsOf: dest)) == original)
  try complete.finish()
  precondition((try? Data(contentsOf: dest)) == blob.data)
  precondition(!fm.fileExists(atPath: complete.temporary.path))
  print("PASS L4 invalid blobs, distinct temporary files, failed and successful atomic rename")
}

private func config(_ variant: String) throws {
  let home = URL(fileURLWithPath: ProcessInfo.processInfo.environment["HOME"]!)
  let desktop = defaultDataDirectory()
  precondition(desktop.path.hasPrefix(home.path + "/"))
  try fm.createDirectory(at: desktop, withIntermediateDirectories: true)
  let alias = home.appendingPathComponent("alias")
  let custom = home.appendingPathComponent("custom")
  try fm.createSymbolicLink(at: alias, withDestinationURL: desktop)
  switch variant {
    case "default": unsetenv("BOTCAMP_DESKTOP_DATA_DIR")
    case "spaces": setenv("BOTCAMP_DESKTOP_DATA_DIR", "  ", 1)
    case "desktop": setenv("BOTCAMP_DESKTOP_DATA_DIR", desktop.path, 1)
    case "alias": setenv("BOTCAMP_DESKTOP_DATA_DIR", alias.path, 1)
    case "explicit", "existing": setenv("BOTCAMP_DESKTOP_DATA_DIR", custom.path, 1)
    default: fatalError("unknown variation")
  }
  let config = desktopConfigFileURL(in: variant == "existing" || variant == "explicit" ? custom : desktop)
  let original = Data(#"{"remoteServerURL":"https://preserve.invalid"}"#.utf8)
  if variant == "existing" || variant == "default" {
    try fm.createDirectory(at: config.deletingLastPathComponent(), withIntermediateDirectories: true)
    try original.write(to: config)
  }
  precondition(runHeadlessSelfTest() == 71)
  if variant == "existing" || variant == "default" {
    precondition((try? Data(contentsOf: config)) == original)
  } else if variant == "explicit" {
    let attributes = try fm.attributesOfItem(atPath: config.path)
    precondition(attributes[.posixPermissions] as? Int == 0o600)
    precondition(loadDesktopConfig(in: custom, useEnvironment: false).remoteServerURL == nil)
  } else {
    precondition(!fm.fileExists(atPath: config.path))
  }
  let remnants = try fm.contentsOfDirectory(atPath: fm.temporaryDirectory.path)
  precondition(!remnants.contains(where: { $0.hasPrefix("botcamp-self-test-") }))
}

private func attemptLock(_ name: String) throws {
  let marker = URL(fileURLWithPath: "/tmp/result-" + name)
  if let held = try DesktopInstance.claim() {
    try withExtendedLifetime(held) {
      precondition(held.count == 2)
      try Data("primary".utf8).write(to: marker, options: .atomic)
      let deadline = Date().addingTimeInterval(15)
      while !fm.fileExists(atPath: "/tmp/release") {
        precondition(Date() < deadline)
        Thread.sleep(forTimeInterval: 0.02)
      }
    }
  } else {
    try Data("duplicate".utf8).write(to: marker, options: .atomic)
  }
}

switch CommandLine.arguments[1] {
  case "downloads": try downloads()
  case "config": try config(CommandLine.arguments[2])
  case "lock": try attemptLock(CommandLine.arguments[2])
  default: fatalError("unknown test")
}
