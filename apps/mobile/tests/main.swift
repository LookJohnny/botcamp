import Foundation

func decode(_ data: Substring) -> String {
    String(data: Data(base64Encoded: String(data))!, encoding: .utf8)!
}

while let line = readLine() {
    let fields = line.split(separator: ":", omittingEmptySubsequences: false)
    print(SharePayload.link(site: decode(fields[0]), text: decode(fields[1]))?.absoluteString ?? "INVALID")
}
