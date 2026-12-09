import AppKit
import Foundation

// Logical Finder content canvas dimensions (points)
private let CANVAS_W: CGFloat = 660.0
private let CANVAS_H: CGFloat = 420.0
private let TITLEBAR_H: CGFloat = 28.0

private let LEFT_ICON_X: CGFloat = 180.0
private let RIGHT_ICON_X: CGFloat = 480.0
private let FINDER_ICON_Y: CGFloat = 210.0
private let FINDER_ICON_SIZE: CGFloat = 120.0
private let HALO_SIZE: CGFloat = 148.0
private let HALO_RADIUS: CGFloat = 34.0

// Convert top-down Finder Y coordinate to bottom-up CoreGraphics Y coordinate
@inline(__always)
private func fy(_ finderY: CGFloat, canvasHeight: CGFloat = CANVAS_H) -> CGFloat {
  canvasHeight - finderY
}

private func srgb(_ r: Int, _ g: Int, _ b: Int, _ a: CGFloat = 1.0) -> NSColor {
  NSColor(
    srgbRed: CGFloat(r) / 255.0,
    green: CGFloat(g) / 255.0,
    blue: CGFloat(b) / 255.0,
    alpha: a
  )
}

private func drawBotCampSpark(in rect: CGRect, color: NSColor, dotAlpha: CGFloat = 0.62) {
  let mapX: (CGFloat) -> CGFloat = { vx in
    rect.minX + rect.width * ((vx - 1.5) / 21.0)
  }
  let mapY: (CGFloat) -> CGFloat = { vy in
    rect.maxY - rect.height * ((vy - 1.5) / 21.0)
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

  color.setFill()
  spark.fill()

  let dotRadius = rect.width * (1.65 / 21.0)
  let dotCenter = NSPoint(x: mapX(17.9), y: mapY(17.9))
  let dotRect = CGRect(
    x: dotCenter.x - dotRadius,
    y: dotCenter.y - dotRadius,
    width: dotRadius * 2.0,
    height: dotRadius * 2.0
  )
  color.withAlphaComponent(dotAlpha).setFill()
  NSBezierPath(ovalIn: dotRect).fill()
}

private func drawRadialGlow(
  cg: CGContext,
  center: CGPoint,
  radius: CGFloat,
  innerColor: NSColor,
  outerColor: NSColor
) {
  let colorSpace = CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB()
  guard let c1 = innerColor.usingColorSpace(.sRGB)?.cgColor,
        let c2 = outerColor.usingColorSpace(.sRGB)?.cgColor,
        let grad = CGGradient(colorsSpace: colorSpace, colors: [c1, c2] as CFArray, locations: [0.0, 1.0]) else {
    return
  }
  cg.saveGState()
  cg.drawRadialGradient(
    grad,
    startCenter: center,
    startRadius: 0,
    endCenter: center,
    endRadius: radius,
    options: [.drawsAfterEndLocation]
  )
  cg.restoreGState()
}

private func drawDropZoneHalo(cg: CGContext, finderCenterX: CGFloat, finderCenterY: CGFloat, accentTint: NSColor) {
  let cx = finderCenterX
  let cy = fy(finderCenterY)

  // Soft ambient halo behind drop zone
  drawRadialGlow(
    cg: cg,
    center: CGPoint(x: cx, y: cy + 4.0),
    radius: 124.0,
    innerColor: accentTint,
    outerColor: srgb(10, 11, 14, 0.0)
  )

  let haloRect = CGRect(
    x: cx - HALO_SIZE * 0.5,
    y: cy - HALO_SIZE * 0.5,
    width: HALO_SIZE,
    height: HALO_SIZE
  )
  let haloPath = NSBezierPath(roundedRect: haloRect, xRadius: HALO_RADIUS, yRadius: HALO_RADIUS)

  // Subtle elevated matte-glass squircle fill
  cg.saveGState()
  haloPath.addClip()
  let topFill = srgb(255, 255, 255, 0.032)
  let bottomFill = srgb(255, 255, 255, 0.010)
  if let grad = NSGradient(starting: bottomFill, ending: topFill) {
    grad.draw(in: haloRect, angle: 90.0)
  }
  cg.restoreGState()

  // Crisp #FFFFFF 8% border
  let borderPath = NSBezierPath(
    roundedRect: haloRect.insetBy(dx: 0.5, dy: 0.5),
    xRadius: HALO_RADIUS - 0.5,
    yRadius: HALO_RADIUS - 0.5
  )
  borderPath.lineWidth = 1.0
  srgb(255, 255, 255, 0.08).setStroke()
  borderPath.stroke()

  // Delicate top rim specular highlight
  cg.saveGState()
  let topClip = CGRect(x: haloRect.minX + 16.0, y: haloRect.maxY - 2.0, width: haloRect.width - 32.0, height: 3.0)
  cg.clip(to: topClip)
  borderPath.lineWidth = 1.0
  srgb(255, 255, 255, 0.16).setStroke()
  borderPath.stroke()
  cg.restoreGState()

  // Ultra-subtle inner dock ring framing the 120x120 icon
  let innerRingRect = haloRect.insetBy(dx: 14.0, dy: 14.0)
  let innerRing = NSBezierPath(roundedRect: innerRingRect, xRadius: 24.0, yRadius: 24.0)
  innerRing.lineWidth = 0.75
  let dashPattern: [CGFloat] = [3.0, 4.0]
  innerRing.setLineDash(dashPattern, count: dashPattern.count, phase: 0)
  srgb(255, 255, 255, 0.045).setStroke()
  innerRing.stroke()

  // Softly fade the bottom-center rim cradle so Finder's 13pt icon label never gets crossed by a border line
  drawRadialGlow(
    cg: cg,
    center: CGPoint(x: cx, y: haloRect.minY + 1.0),
    radius: 56.0,
    innerColor: srgb(12, 13, 18, 0.94),
    outerColor: srgb(12, 13, 18, 0.0)
  )
}

private func drawDmGBackgroundCanvas(cg: CGContext, versionLabel: String) {
  let fullRect = CGRect(x: 0, y: 0, width: CANVAS_W, height: CANVAS_H)

  // 1. Base cosmic obsidian matte canvas (#0A0B0E -> #11131A radial spotlight)
  srgb(10, 11, 14, 1.0).setFill()
  fullRect.fill()

  drawRadialGlow(
    cg: cg,
    center: CGPoint(x: CANVAS_W * 0.5, y: fy(195.0)),
    radius: 360.0,
    innerColor: srgb(20, 23, 32, 0.95),
    outerColor: srgb(10, 11, 14, 0.0)
  )

  // Subtle top studio spotlight glow
  drawRadialGlow(
    cg: cg,
    center: CGPoint(x: CANVAS_W * 0.5, y: CANVAS_H + 30.0),
    radius: 260.0,
    innerColor: srgb(248, 250, 252, 0.048),
    outerColor: srgb(10, 11, 14, 0.0)
  )

  // 2. Ultra-fine architectural grid lines (3.5% opacity, softly vignetted near outer edges)
  let gridPitch: CGFloat = 30.0
  cg.saveGState()
  let gridInsetRect = fullRect.insetBy(dx: 14.0, dy: 14.0)
  NSBezierPath(roundedRect: gridInsetRect, xRadius: 12.0, yRadius: 12.0).addClip()

  let gridPath = NSBezierPath()
  gridPath.lineWidth = 0.5
  var gx: CGFloat = 30.0
  while gx < CANVAS_W {
    gridPath.move(to: NSPoint(x: gx, y: 0))
    gridPath.line(to: NSPoint(x: gx, y: CANVAS_H))
    gx += gridPitch
  }
  var gy: CGFloat = 30.0
  while gy < CANVAS_H {
    gridPath.move(to: NSPoint(x: 0, y: gy))
    gridPath.line(to: NSPoint(x: CANVAS_W, y: gy))
    gy += gridPitch
  }
  srgb(255, 255, 255, 0.035).setStroke()
  gridPath.stroke()

  // Soft edge vignette so architectural grid melts seamlessly into #0A0B0E border
  let colorSpace = CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB()
  if let cClear = srgb(10, 11, 14, 0.0).usingColorSpace(.sRGB)?.cgColor,
     let cEdge = srgb(10, 11, 14, 0.78).usingColorSpace(.sRGB)?.cgColor,
     let vigGrad = CGGradient(colorsSpace: colorSpace, colors: [cClear, cEdge] as CFArray, locations: [0.48, 1.0]) {
    cg.drawRadialGradient(
      vigGrad,
      startCenter: CGPoint(x: CANVAS_W * 0.5, y: CANVAS_H * 0.5),
      startRadius: 90.0,
      endCenter: CGPoint(x: CANVAS_W * 0.5, y: CANVAS_H * 0.5),
      endRadius: 380.0,
      options: [.drawsAfterEndLocation]
    )
  }
  cg.restoreGState()

  // 3. Crisp hairline inner architectural border
  let frameRect = fullRect.insetBy(dx: 12.5, dy: 12.5)
  let framePath = NSBezierPath(roundedRect: frameRect, xRadius: 12.0, yRadius: 12.0)
  framePath.lineWidth = 1.0
  srgb(255, 255, 255, 0.065).setStroke()
  framePath.stroke()

  // 4. Top Header (y ~ 52pt): BotCamp 4-point spark mark + "BotCamp" + subtle pill "v1.0 · macOS"
  let headerY = fy(52.0)
  let titleFont = NSFont.systemFont(ofSize: 16.5, weight: .semibold)
  let pillFont = NSFont.monospacedDigitSystemFont(ofSize: 10.5, weight: .medium)

  let titleAttrs: [NSAttributedString.Key: Any] = [
    .font: titleFont,
    .foregroundColor: srgb(248, 250, 252, 0.98),
    .kern: -0.35,
  ]
  let pillAttrs: [NSAttributedString.Key: Any] = [
    .font: pillFont,
    .foregroundColor: srgb(148, 163, 184, 0.92),
    .kern: 0.15,
  ]

  let titleStr = NSAttributedString(string: "BotCamp", attributes: titleAttrs)
  let pillStr = NSAttributedString(string: versionLabel, attributes: pillAttrs)

  let badgeBoxSize: CGFloat = 22.0
  let titleSize = titleStr.size()
  let pillTextSize = pillStr.size()
  let pillPadX: CGFloat = 8.5
  let pillHeight: CGFloat = 19.0
  let pillWidth = ceil(pillTextSize.width) + pillPadX * 2.0

  let gap1: CGFloat = 8.0
  let gap2: CGFloat = 9.0
  let totalHeaderW = badgeBoxSize + gap1 + ceil(titleSize.width) + gap2 + pillWidth
  let headerStartX = round((CANVAS_W - totalHeaderW) * 0.5)

  // Spark badge tile
  let badgeRect = CGRect(
    x: headerStartX,
    y: headerY - badgeBoxSize * 0.5,
    width: badgeBoxSize,
    height: badgeBoxSize
  )
  let badgePath = NSBezierPath(roundedRect: badgeRect, xRadius: 6.0, yRadius: 6.0)
  srgb(255, 255, 255, 0.06).setFill()
  badgePath.fill()
  badgePath.lineWidth = 0.75
  srgb(255, 255, 255, 0.14).setStroke()
  badgePath.stroke()
  drawBotCampSpark(in: badgeRect.insetBy(dx: 2.2, dy: 2.2), color: srgb(250, 249, 246, 0.98))

  // "BotCamp" wordmark
  let titleX = badgeRect.maxX + gap1
  let titleY = headerY - titleSize.height * 0.5 + 0.5
  titleStr.draw(at: NSPoint(x: titleX, y: titleY))

  // "v1.0 · macOS" pill
  let pillRect = CGRect(
    x: titleX + ceil(titleSize.width) + gap2,
    y: headerY - pillHeight * 0.5,
    width: pillWidth,
    height: pillHeight
  )
  let pillPath = NSBezierPath(roundedRect: pillRect, xRadius: pillHeight * 0.5, yRadius: pillHeight * 0.5)
  srgb(255, 255, 255, 0.045).setFill()
  pillPath.fill()
  pillPath.lineWidth = 0.75
  srgb(255, 255, 255, 0.10).setStroke()
  pillPath.stroke()
  pillStr.draw(
    at: NSPoint(
      x: pillRect.minX + (pillRect.width - pillTextSize.width) * 0.5,
      y: pillRect.minY + (pillRect.height - pillTextSize.height) * 0.5
    )
  )

  // 5. Left & Right Drop Zones (center x = 180, y = 210 and center x = 480, y = 210)
  drawDropZoneHalo(
    cg: cg,
    finderCenterX: LEFT_ICON_X,
    finderCenterY: FINDER_ICON_Y,
    accentTint: srgb(250, 249, 246, 0.052)
  )
  drawDropZoneHalo(
    cg: cg,
    finderCenterX: RIGHT_ICON_X,
    finderCenterY: FINDER_ICON_Y,
    accentTint: srgb(148, 163, 184, 0.052)
  )

  // 6. Center Grok-Style Directional Drag Track (x = 275..385, y = 210)
  let trackCenterX: CGFloat = 330.0
  let trackCenterY = fy(203.0)
  let trackW: CGFloat = 104.0
  let trackH: CGFloat = 32.0
  let trackRect = CGRect(
    x: trackCenterX - trackW * 0.5,
    y: trackCenterY - trackH * 0.5,
    width: trackW,
    height: trackH
  )

  // Subtle horizontal energy beam connecting left & right drop zones behind the pill
  cg.saveGState()
  let beamRect = CGRect(x: 256.0, y: trackCenterY - 0.5, width: 148.0, height: 1.0)
  let beamGrad = NSGradient(colorsAndLocations:
    (srgb(255, 255, 255, 0.0), 0.0),
    (srgb(255, 255, 255, 0.08), 0.25),
    (srgb(250, 249, 246, 0.16), 0.75),
    (srgb(255, 255, 255, 0.0), 1.0)
  )
  beamGrad?.draw(in: beamRect, angle: 0.0)
  cg.restoreGState()

  let trackPath = NSBezierPath(roundedRect: trackRect, xRadius: trackH * 0.5, yRadius: trackH * 0.5)
  srgb(255, 255, 255, 0.036).setFill()
  trackPath.fill()
  trackPath.lineWidth = 0.85
  srgb(255, 255, 255, 0.11).setStroke()
  trackPath.stroke()

  // Triple graduated chevrons (›   ›   ›) from muted slate (#94A3B8) -> silver (#CBD5E1) -> warm alabaster (#FAF9F6)
  let chevronOffsets: [(CGFloat, NSColor)] = [
    (-22.0, srgb(148, 163, 184, 0.52)),
    (0.0, srgb(203, 213, 225, 0.78)),
    (22.0, srgb(250, 249, 246, 0.98)),
  ]
  for (dx, color) in chevronOffsets {
    let cx = trackCenterX + dx
    let cy = trackCenterY
    let chev = NSBezierPath()
    chev.lineCapStyle = .round
    chev.lineJoinStyle = .round
    chev.lineWidth = 1.95
    chev.move(to: NSPoint(x: cx - 3.2, y: cy + 5.0))
    chev.line(to: NSPoint(x: cx + 2.6, y: cy))
    chev.line(to: NSPoint(x: cx - 3.2, y: cy - 5.0))
    color.setStroke()
    chev.stroke()
  }

  // Center minimal bilingual caption strictly inside x = 265..395 (zero overlap with icon labels)
  let zhCaptionAttrs: [NSAttributedString.Key: Any] = [
    .font: NSFont.systemFont(ofSize: 11.5, weight: .medium),
    .foregroundColor: srgb(226, 232, 240, 0.90),
    .kern: 0.2,
  ]
  let enCaptionAttrs: [NSAttributedString.Key: Any] = [
    .font: NSFont.systemFont(ofSize: 10.0, weight: .regular),
    .foregroundColor: srgb(148, 163, 184, 0.72),
    .kern: 0.25,
  ]
  let zhCaption = NSAttributedString(string: "拖动至右侧完成安装", attributes: zhCaptionAttrs)
  let enCaption = NSAttributedString(string: "Drag to Applications", attributes: enCaptionAttrs)
  let zhSize = zhCaption.size()
  let enSize = enCaption.size()
  zhCaption.draw(at: NSPoint(x: trackCenterX - zhSize.width * 0.5, y: fy(242.0) - zhSize.height * 0.5))
  enCaption.draw(at: NSPoint(x: trackCenterX - enSize.width * 0.5, y: fy(258.0) - enSize.height * 0.5))

  // 7. Bottom Footer Bar (y ~ 388pt): quiet, refined 11pt muted slate Gatekeeper tip
  let footerY = fy(388.0)
  let footerText = "首次打开若遇系统提示：在「应用程序」中右键点击 BotCamp → 选择「打开」"
  let footerAttrs: [NSAttributedString.Key: Any] = [
    .font: NSFont.systemFont(ofSize: 11.0, weight: .regular),
    .foregroundColor: srgb(148, 163, 184, 0.78),
    .kern: 0.1,
  ]
  let footerStr = NSAttributedString(string: footerText, attributes: footerAttrs)
  let footerSize = footerStr.size()
  let footerPillW = ceil(footerSize.width) + 28.0
  let footerPillH: CGFloat = 24.0
  let footerRect = CGRect(
    x: (CANVAS_W - footerPillW) * 0.5,
    y: footerY - footerPillH * 0.5,
    width: footerPillW,
    height: footerPillH
  )
  let footerPill = NSBezierPath(roundedRect: footerRect, xRadius: 12.0, yRadius: 12.0)
  srgb(255, 255, 255, 0.024).setFill()
  footerPill.fill()
  footerPill.lineWidth = 0.75
  srgb(255, 255, 255, 0.055).setStroke()
  footerPill.stroke()

  footerStr.draw(
    at: NSPoint(
      x: footerRect.minX + (footerRect.width - footerSize.width) * 0.5,
      y: footerRect.minY + (footerRect.height - footerSize.height) * 0.5 + 0.5
    )
  )
}

private func renderBackgroundPNG(scale: Int, versionLabel: String) -> Data? {
  let pxW = Int(CANVAS_W) * scale
  let pxH = Int(CANVAS_H) * scale
  guard let rep = NSBitmapImageRep(
    bitmapDataPlanes: nil,
    pixelsWide: pxW,
    pixelsHigh: pxH,
    bitsPerSample: 8,
    samplesPerPixel: 4,
    hasAlpha: true,
    isPlanar: false,
    colorSpaceName: .calibratedRGB,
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
  cg.interpolationQuality = .high
  cg.scaleBy(x: CGFloat(scale), y: CGFloat(scale))

  drawDmGBackgroundCanvas(cg: cg, versionLabel: versionLabel)

  NSGraphicsContext.restoreGraphicsState()
  // Set logical point size so DPI is 72 (@1x) and 144 (@2x) for tiffutil -cathidpicheck
  rep.size = NSSize(width: CANVAS_W, height: CANVAS_H)
  return rep.representation(using: .png, properties: [:])
}

private func drawFinderIconAndLabel(
  image: NSImage?,
  label: String,
  finderCenterX: CGFloat,
  finderCenterY: CGFloat
) {
  let cx = finderCenterX
  let cy = fy(finderCenterY)
  let iconRect = CGRect(
    x: cx - FINDER_ICON_SIZE * 0.5,
    y: cy - FINDER_ICON_SIZE * 0.5,
    width: FINDER_ICON_SIZE,
    height: FINDER_ICON_SIZE
  )
  if let img = image {
    img.draw(
      in: iconRect,
      from: .zero,
      operation: .sourceOver,
      fraction: 1.0,
      respectFlipped: true,
      hints: [.interpolation: NSImageInterpolation.high]
    )
  }

  // Finder 13pt white icon label directly underneath the 120x120 icon box
  let shadow = NSShadow()
  shadow.shadowOffset = NSSize(width: 0, height: -1.0)
  shadow.shadowBlurRadius = 2.5
  shadow.shadowColor = srgb(0, 0, 0, 0.82)

  let labelAttrs: [NSAttributedString.Key: Any] = [
    .font: NSFont.systemFont(ofSize: 13.0, weight: .medium),
    .foregroundColor: srgb(248, 250, 252, 0.96),
    .shadow: shadow,
  ]
  let labelStr = NSAttributedString(string: label, attributes: labelAttrs)
  let labelSize = labelStr.size()
  let labelY = iconRect.minY - 4.0 - labelSize.height
  labelStr.draw(at: NSPoint(x: cx - labelSize.width * 0.5, y: labelY))
}

private func renderMockupPNG(
  appIconPath: String?,
  versionLabel: String
) -> Data? {
  let scale = 2
  let winW = CANVAS_W
  let winH = CANVAS_H + TITLEBAR_H // 660 x 448 exact Finder window bounds!
  let margin: CGFloat = 28.0
  let totalW = winW + margin * 2.0
  let totalH = winH + margin * 2.0

  let pxW = Int(totalW) * scale
  let pxH = Int(totalH) * scale

  guard let rep = NSBitmapImageRep(
    bitmapDataPlanes: nil,
    pixelsWide: pxW,
    pixelsHigh: pxH,
    bitsPerSample: 8,
    samplesPerPixel: 4,
    hasAlpha: true,
    isPlanar: false,
    colorSpaceName: .calibratedRGB,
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
  cg.interpolationQuality = .high
  cg.scaleBy(x: CGFloat(scale), y: CGFloat(scale))

  // Subtle dark desktop presentation backdrop
  srgb(5, 6, 8, 1.0).setFill()
  CGRect(x: 0, y: 0, width: totalW, height: totalH).fill()
  drawRadialGlow(
    cg: cg,
    center: CGPoint(x: totalW * 0.5, y: totalH * 0.52),
    radius: 420.0,
    innerColor: srgb(24, 28, 40, 0.65),
    outerColor: srgb(5, 6, 8, 0.0)
  )

  let winRect = CGRect(x: margin, y: margin, width: winW, height: winH)
  let winRadius: CGFloat = 11.0
  let winPath = NSBezierPath(roundedRect: winRect, xRadius: winRadius, yRadius: winRadius)

  // macOS window elevation shadow
  cg.saveGState()
  let winShadow = NSShadow()
  winShadow.shadowOffset = NSSize(width: 0, height: -14.0)
  winShadow.shadowBlurRadius = 34.0
  winShadow.shadowColor = srgb(0, 0, 0, 0.72)
  winShadow.set()
  srgb(16, 17, 22, 1.0).setFill()
  winPath.fill()
  cg.restoreGState()

  // Clip to macOS Finder window rounded rect
  cg.saveGState()
  winPath.addClip()

  // Draw 660x420 DMG background canvas in the content view
  cg.saveGState()
  cg.translateBy(x: margin, y: margin)
  drawDmGBackgroundCanvas(cg: cg, versionLabel: versionLabel)

  // Composite real BotCamp.app icon (left) and macOS ApplicationsFolderIcon.icns (right)
  var appIconImage: NSImage?
  if let p = appIconPath, FileManager.default.fileExists(atPath: p) {
    appIconImage = NSImage(contentsOfFile: p)
  }
  let appsIconPath = "/System/Library/CoreServices/CoreTypes.bundle/Contents/Resources/ApplicationsFolderIcon.icns"
  let appsIconImage = FileManager.default.fileExists(atPath: appsIconPath)
    ? NSImage(contentsOfFile: appsIconPath)
    : NSWorkspace.shared.icon(forFile: "/Applications")

  drawFinderIconAndLabel(
    image: appIconImage,
    label: "BotCamp.app",
    finderCenterX: LEFT_ICON_X,
    finderCenterY: FINDER_ICON_Y
  )
  drawFinderIconAndLabel(
    image: appsIconImage,
    label: "Applications",
    finderCenterX: RIGHT_ICON_X,
    finderCenterY: FINDER_ICON_Y
  )
  cg.restoreGState()

  // Draw 28pt chromeless dark macOS Finder titlebar on top
  let titlebarRect = CGRect(x: margin, y: margin + CANVAS_H, width: winW, height: TITLEBAR_H)
  srgb(22, 24, 30, 0.98).setFill()
  titlebarRect.fill()

  // Titlebar bottom hairline separator
  srgb(255, 255, 255, 0.08).setFill()
  CGRect(x: margin, y: margin + CANVAS_H, width: winW, height: 0.75).fill()

  // macOS traffic light window controls
  let trafficY = titlebarRect.midY
  let trafficColors = [
    srgb(255, 95, 87, 1.0),
    srgb(254, 188, 46, 1.0),
    srgb(40, 200, 64, 1.0),
  ]
  for (idx, col) in trafficColors.enumerated() {
    let cx = margin + 20.0 + CGFloat(idx) * 20.0
    let dotRect = CGRect(x: cx - 6.0, y: trafficY - 6.0, width: 12.0, height: 12.0)
    col.setFill()
    NSBezierPath(ovalIn: dotRect).fill()
  }

  // Finder window title ("BotCamp")
  let winTitleAttrs: [NSAttributedString.Key: Any] = [
    .font: NSFont.systemFont(ofSize: 13.0, weight: .semibold),
    .foregroundColor: srgb(226, 232, 240, 0.88),
  ]
  let winTitle = NSAttributedString(string: "BotCamp", attributes: winTitleAttrs)
  let winTitleSize = winTitle.size()
  winTitle.draw(
    at: NSPoint(
      x: titlebarRect.midX - winTitleSize.width * 0.5,
      y: titlebarRect.midY - winTitleSize.height * 0.5
    )
  )

  cg.restoreGState()

  // Outer macOS dark window bezel rim
  let outerRim = NSBezierPath(
    roundedRect: winRect.insetBy(dx: 0.5, dy: 0.5),
    xRadius: winRadius - 0.5,
    yRadius: winRadius - 0.5
  )
  outerRim.lineWidth = 1.0
  srgb(255, 255, 255, 0.14).setStroke()
  outerRim.stroke()

  NSGraphicsContext.restoreGraphicsState()
  rep.size = NSSize(width: totalW, height: totalH)
  return rep.representation(using: .png, properties: [:])
}

let args = CommandLine.arguments
guard args.count >= 2 else {
  fputs("Usage: generate_dmg_background <output.tiff> [--mockup <mockup.png>] [--app-icon <AppIcon.icns>] [--version <1.0.0>]\n", stderr)
  exit(1)
}

let outputTiffURL = URL(fileURLWithPath: args[1])
var mockupURL: URL?
var appIconPath: String?
var rawVersion = "1.0"

var idx = 2
while idx < args.count {
  switch args[idx] {
  case "--mockup":
    if idx + 1 < args.count {
      mockupURL = URL(fileURLWithPath: args[idx + 1])
      idx += 2
    } else {
      idx += 1
    }
  case "--app-icon":
    if idx + 1 < args.count {
      appIconPath = args[idx + 1]
      idx += 2
    } else {
      idx += 1
    }
  case "--version":
    if idx + 1 < args.count {
      rawVersion = args[idx + 1]
      idx += 2
    } else {
      idx += 1
    }
  default:
    idx += 1
  }
}

let shortVerParts = rawVersion.split(separator: ".")
let displayVer = shortVerParts.count >= 2 ? "\(shortVerParts[0]).\(shortVerParts[1])" : rawVersion
let versionLabel = "v\(displayVer) · macOS"

let fm = FileManager.default
try fm.createDirectory(at: outputTiffURL.deletingLastPathComponent(), withIntermediateDirectories: true)

let tempDir = fm.temporaryDirectory.appendingPathComponent("botcamp-dmg-bg-\(UUID().uuidString)", isDirectory: true)
try fm.createDirectory(at: tempDir, withIntermediateDirectories: true)
defer { try? fm.removeItem(at: tempDir) }

let png1xURL = tempDir.appendingPathComponent("background.png")
let png2xURL = tempDir.appendingPathComponent("background@2x.png")

guard let data1x = renderBackgroundPNG(scale: 1, versionLabel: versionLabel),
      let data2x = renderBackgroundPNG(scale: 2, versionLabel: versionLabel) else {
  fputs("Failed to render @1x/@2x DMG background PNGs\n", stderr)
  exit(1)
}

try data1x.write(to: png1xURL, options: .atomic)
try data2x.write(to: png2xURL, options: .atomic)

let tiffProc = Process()
tiffProc.executableURL = URL(fileURLWithPath: "/usr/bin/tiffutil")
tiffProc.arguments = ["-cathidpicheck", png1xURL.path, png2xURL.path, "-out", outputTiffURL.path]
try tiffProc.run()
tiffProc.waitUntilExit()
if tiffProc.terminationStatus != 0 {
  fputs("tiffutil -cathidpicheck failed with exit status \(tiffProc.terminationStatus)\n", stderr)
  exit(1)
}

print("Generated HiDPI DMG background (\(outputTiffURL.path))")

if let mockDest = mockupURL {
  try fm.createDirectory(at: mockDest.deletingLastPathComponent(), withIntermediateDirectories: true)
  guard let mockData = renderMockupPNG(appIconPath: appIconPath, versionLabel: versionLabel) else {
    fputs("Failed to render DMG installer mockup PNG\n", stderr)
    exit(1)
  }
  try mockData.write(to: mockDest, options: .atomic)
  print("Generated @2x DMG installer visual mockup (\(mockDest.path))")
}
