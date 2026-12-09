import AppKit
import Foundation

func renderIconPNG(pixelSize: Int, pointSize: Int) -> Data? {
  guard let rep = NSBitmapImageRep(
    bitmapDataPlanes: nil,
    pixelsWide: pixelSize,
    pixelsHigh: pixelSize,
    bitsPerSample: 8,
    samplesPerPixel: 4,
    hasAlpha: true,
    isPlanar: false,
    colorSpaceName: .deviceRGB,
    bytesPerRow: 0,
    bitsPerPixel: 0
  ) else {
    return nil
  }

  NSGraphicsContext.saveGraphicsState()
  guard let ctx = NSGraphicsContext(bitmapImageRep: rep) else {
    NSGraphicsContext.restoreGraphicsState()
    return nil
  }
  NSGraphicsContext.current = ctx
  let cg = ctx.cgContext
  let s = CGFloat(pixelSize)

  cg.clear(CGRect(x: 0, y: 0, width: s, height: s))

  // Apple HIG macOS squircle proportion (824 / 1024 body, 185 / 1024 corner radius)
  let inset = s * (100.0 / 1024.0)
  let bodyRect = CGRect(x: inset, y: inset, width: s - inset * 2.0, height: s - inset * 2.0)
  let radius = s * (185.0 / 1024.0)
  let bodyPath = NSBezierPath(roundedRect: bodyRect, xRadius: radius, yRadius: radius)

  // Soft elevation shadow
  cg.saveGState()
  let shadow = NSShadow()
  shadow.shadowOffset = NSSize(width: 0, height: -s * 0.018)
  shadow.shadowBlurRadius = s * 0.042
  shadow.shadowColor = NSColor(calibratedWhite: 0.0, alpha: 0.28)
  shadow.set()
  NSColor(calibratedRed: 0.094, green: 0.094, blue: 0.106, alpha: 1.0).setFill()
  bodyPath.fill()
  cg.restoreGState()

  // Architectural warm-obsidian gradient fill (#161618 -> #242429)
  cg.saveGState()
  bodyPath.addClip()
  let topColor = NSColor(calibratedRed: 0.145, green: 0.145, blue: 0.165, alpha: 1.0)
  let bottomColor = NSColor(calibratedRed: 0.082, green: 0.082, blue: 0.094, alpha: 1.0)
  if let gradient = NSGradient(starting: bottomColor, ending: topColor) {
    gradient.draw(in: bodyRect, angle: 90.0)
  }
  cg.restoreGState()

  // Subtle warm-stone inner highlight border + top specular rim for dark-mode & DMG contrast
  let strokeInset = max(0.75, s * 0.004)
  let innerRect = bodyRect.insetBy(dx: strokeInset, dy: strokeInset)
  let innerPath = NSBezierPath(
    roundedRect: innerRect,
    xRadius: max(2.0, radius - strokeInset),
    yRadius: max(2.0, radius - strokeInset)
  )
  innerPath.lineWidth = max(1.0, s * 0.008)
  NSColor(calibratedRed: 0.98, green: 0.976, blue: 0.965, alpha: 0.16).setStroke()
  innerPath.stroke()

  cg.saveGState()
  cg.clip(to: CGRect(x: bodyRect.minX, y: bodyRect.midY, width: bodyRect.width, height: bodyRect.height * 0.52))
  innerPath.lineWidth = max(1.0, s * 0.009)
  NSColor(calibratedRed: 0.99, green: 0.988, blue: 0.98, alpha: 0.14).setStroke()
  innerPath.stroke()
  cg.restoreGState()

  // BotCamp 4-point spark emblem (matches GlobalRail SVG brand badge in 24x24 space)
  let mapX: (CGFloat) -> CGFloat = { vx in
    bodyRect.minX + bodyRect.width * ((vx - 1.5) / 21.0)
  }
  let mapY: (CGFloat) -> CGFloat = { vy in
    bodyRect.maxY - bodyRect.height * ((vy - 1.5) / 21.0)
  }

  let spark = NSBezierPath()
  spark.move(to: NSPoint(x: mapX(12.0), y: mapY(4.2)))
  spark.curve(
    to: NSPoint(x: mapX(18.3), y: mapY(10.5)),
    controlPoint1: NSPoint(x: mapX(12.42), y: mapY(7.9)),
    controlPoint2: NSPoint(x: mapX(14.6), y: mapY(10.08))
  )
  spark.curve(
    to: NSPoint(x: mapX(12.0), y: mapY(16.8)),
    controlPoint1: NSPoint(x: mapX(14.6), y: mapY(10.92)),
    controlPoint2: NSPoint(x: mapX(12.42), y: mapY(13.1))
  )
  spark.curve(
    to: NSPoint(x: mapX(5.7), y: mapY(10.5)),
    controlPoint1: NSPoint(x: mapX(11.58), y: mapY(13.1)),
    controlPoint2: NSPoint(x: mapX(9.4), y: mapY(10.92))
  )
  spark.curve(
    to: NSPoint(x: mapX(12.0), y: mapY(4.2)),
    controlPoint1: NSPoint(x: mapX(9.4), y: mapY(10.08)),
    controlPoint2: NSPoint(x: mapX(11.58), y: mapY(7.9))
  )
  spark.close()

  NSColor(calibratedRed: 0.980, green: 0.976, blue: 0.965, alpha: 1.0).setFill()
  spark.fill()

  let dotRadius = bodyRect.width * (1.65 / 21.0)
  let dotCenter = NSPoint(x: mapX(17.9), y: mapY(17.9))
  let dotRect = CGRect(
    x: dotCenter.x - dotRadius,
    y: dotCenter.y - dotRadius,
    width: dotRadius * 2.0,
    height: dotRadius * 2.0
  )
  let dotPath = NSBezierPath(ovalIn: dotRect)
  NSColor(calibratedRed: 0.980, green: 0.976, blue: 0.965, alpha: 0.58).setFill()
  dotPath.fill()

  NSGraphicsContext.restoreGraphicsState()
  rep.size = NSSize(width: pointSize, height: pointSize)
  return rep.representation(using: .png, properties: [:])
}

func appendBigEndianUInt32(_ value: UInt32, to data: inout Data) {
  var be = value.bigEndian
  withUnsafeBytes(of: &be) { data.append(contentsOf: $0) }
}

// Standard Apple ICNS PNG chunk OSTypes (macOS 10.7+ / Retina)
let icnsEntries: [(String, Int, Int)] = [
  ("icp4", 16, 16),
  ("icp5", 32, 32),
  ("ic11", 32, 16),
  ("ic12", 64, 32),
  ("ic07", 128, 128),
  ("ic13", 256, 128),
  ("ic08", 256, 256),
  ("ic14", 512, 256),
  ("ic09", 512, 512),
  ("ic10", 1024, 512),
]

let args = CommandLine.arguments
guard args.count >= 2 else {
  fputs("Usage: generate_icon <output.icns>\n", stderr)
  exit(1)
}

let outputURL = URL(fileURLWithPath: args[1])
try FileManager.default.createDirectory(
  at: outputURL.deletingLastPathComponent(),
  withIntermediateDirectories: true
)

var chunks = Data()
for (ostype, pixelSize, pointSize) in icnsEntries {
  guard let png = renderIconPNG(pixelSize: pixelSize, pointSize: pointSize),
        let tagData = ostype.data(using: .ascii),
        tagData.count == 4 else {
    fputs("Failed to generate ICNS chunk \(ostype)\n", stderr)
    exit(1)
  }
  chunks.append(tagData)
  appendBigEndianUInt32(UInt32(8 + png.count), to: &chunks)
  chunks.append(png)
}

var icns = Data()
icns.append("icns".data(using: .ascii)!)
appendBigEndianUInt32(UInt32(8 + chunks.count), to: &icns)
icns.append(chunks)

try icns.write(to: outputURL, options: .atomic)
print("Generated AppIcon.icns (\(icns.count) bytes) at \(outputURL.path)")
