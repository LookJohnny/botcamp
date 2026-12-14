import SwiftUI
import UIKit

// Keep the reader and the editor aligned with the main opportunity feed.
extension Color {
    private static func adaptive(light: UInt32, dark: UInt32) -> Color {
        Color(uiColor: UIColor { traits in
            let hex = traits.userInterfaceStyle == .dark ? dark : light
            return UIColor(red: CGFloat(hex >> 16) / 255, green: CGFloat((hex >> 8) & 255) / 255,
                           blue: CGFloat(hex & 255) / 255, alpha: 1)
        })
    }

    static let botCampCanvas = adaptive(light: 0xFBFAF7, dark: 0x0E1621)
    static let botCampAccent = adaptive(light: 0x185C43, dark: 0x8DE0B5)
    static let botCampPrimary = adaptive(light: 0x175940, dark: 0x116044)
}
