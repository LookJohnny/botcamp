import AppIntents
import Foundation

/// Opens the host for review. Even a preconfigured automation cannot submit a draft.
struct CaptureIntent: AppIntent {
    static var title: LocalizedStringResource = "在 BotCamp 核对文字"
    static var description = IntentDescription("暂存在本机，再由你决定是否交给指定的 BotCamp 服务。")
    static var openAppWhenRun: Bool = true
    static var authenticationPolicy: IntentAuthenticationPolicy = .requiresLocalDeviceAuthentication

    @Parameter(title: "待核对的文字", requestValueDialog: "要整理哪段文字？")
    var text: String

    @MainActor
    func perform() async throws -> some IntentResult & ProvidesDialog {
        guard SharePayload.valid(text) else {
            return .result(dialog: "请输入 1 到 4000 位纯文本。")
        }
        do {
            try Inbox.save(text)
            return .result(dialog: "已暂存到 BotCamp，请在应用中核对。")
        } catch {
            return .result(dialog: "暂存失败，请打开 BotCamp 检查待核对区。")
        }
    }
}

struct CaptureShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(
            intent: CaptureIntent(),
            phrases: ["在 \(.applicationName) 核对文字", "把需求交给 \(.applicationName)"],
            shortTitle: "核对分享文字",
            systemImageName: "square.and.arrow.down"
        )
    }
}
