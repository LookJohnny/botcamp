import Foundation

enum MemorySource: String, CaseIterable {
    case doubao, chatgpt
    var name: String { self == .doubao ? "豆包" : "ChatGPT" }
}

/// Local wall-clock times. No fixed UTC offset or 12-hour countdown across DST.
struct MemorySchedule: Equatable {
    let minutes: Int

    init(minutes: Int = 540) {
        self.minutes = (0..<720).contains(minutes) ? minutes : 540
    }

    var times: [DateComponents] {
        [0, 12].map { DateComponents(hour: minutes / 60 + $0, minute: minutes % 60) }
    }

    var at: String { String(format: "%02d:%02d", minutes / 60, minutes % 60) }
    var previousAt: String { String(format: "%02d:%02d", minutes / 60 + 12, minutes % 60) }

    fileprivate static let key = "memory.halfday.minutes"
    static func saved(in defaults: UserDefaults = .standard) -> Self {
        Self(minutes: defaults.object(forKey: key) as? Int ?? 540)
    }
}

@MainActor
protocol MemoryAlarmCenter {
    func authorized(request: Bool) async throws -> Bool
    func scheduled(ids: [String], times: [DateComponents]) async -> Bool
    func replace(id: String, at time: DateComponents) async throws
    func cancel(ids: [String])
}

/// The system can replace a single pending request, but cannot atomically replace a pair.
/// Record the new preference only once both requests are accepted.
@MainActor
final class MemoryReminderPlan {
    enum Action { case refresh, enable, disable, change(MemorySchedule) }
    enum Notice { case denied, restored, failed }
    static let ids = ["botcamp.memory.am", "botcamp.memory.pm"]
    private static let enabledKey = "memory.halfday.enabled"
    private let defaults: UserDefaults
    private let center: MemoryAlarmCenter
    private(set) var enabled: Bool
    private(set) var schedule: MemorySchedule

    init(center: MemoryAlarmCenter, defaults: UserDefaults = .standard) {
        self.defaults = defaults
        self.center = center
        enabled = defaults.bool(forKey: Self.enabledKey)
        schedule = .saved(in: defaults)
    }

    func apply(_ action: Action) async -> Notice? {
        var next = schedule
        var request = false
        switch action {
        case .disable:
            disable()
            return nil
        case .refresh:
            guard enabled else {
                // Also clear orphaned requests if the app quit mid-install.
                center.cancel(ids: Self.ids)
                return nil
            }
        case .enable: request = true
        case .change(let time):
            next = time
            if !enabled {
                save(next)
                return nil
            }
        }

        do {
            guard try await center.authorized(request: request) else {
                disable()
                return .denied
            }
            if case .refresh = action, await center.scheduled(ids: Self.ids, times: next.times) {
                return nil
            }
            try await install(next)
            save(next)
            defaults.set(true, forKey: Self.enabledKey)
            enabled = true
            return nil
        } catch {
            if enabled, next != schedule, (try? await center.authorized(request: false)) == true {
                do {
                    try await install(schedule)
                    return .restored
                } catch { /* A partial rollback must not leave an incorrect reminder active. */ }
            }
            disable()
            return .failed
        }
    }

    private func install(_ schedule: MemorySchedule) async throws {
        for (id, time) in zip(Self.ids, schedule.times) {
            try await center.replace(id: id, at: time)
        }
    }

    private func save(_ schedule: MemorySchedule) {
        self.schedule = schedule
        defaults.set(schedule.minutes, forKey: MemorySchedule.key)
    }

    private func disable() {
        defaults.set(false, forKey: Self.enabledKey)
        enabled = false
        center.cancel(ids: Self.ids)
    }
}

enum MemoryMode: String, CaseIterable {
    case once, halfday, scheduled

    var label: String {
        switch self {
        case .once: return "本次对话"
        case .halfday: return "最近半天"
        case .scheduled: return "定时任务"
        }
    }

    // Keep the native standalone bundle and the TypeScript contract in lockstep.
    // tests/check.py compares the rendered prompts byte for byte.
    private static let halfdayRange = "先看有无前文，本指令是第一条消息时只输出下面不带 now 的 none 示例，不得编造时间。只处理过去 12 小时。请用系统记录的时间先排除范围外的消息。起点为当前时间减 12 小时，早于起点或晚于当前的一律不得引用。若全部过期，返回 none 和空数组。now 填系统当前时间，at 填 quote 的实际消息时间，previousAt 填 previous 的消息时间。都用带时区的 ISO 8601 时间，格式 YYYY-MM-DDTHH:mm:ss±HH:mm。空数组时不加任何时间字段。时间不明用 partial，省略时间字段并跳过不能核对的条目，不能猜。只从最近的 user 发言往前查到时间起点。每件独立的新需求各写一条 add。不相关或过期的内容不能充当旧句。修正和撤回只在时限内有同一件事的旧句时记录。"

    private func instruction(_ schedule: MemorySchedule) -> String {
        switch self {
        case .once: return "本次只整理上文中本人愿意分享的合作信息。先检查每条 user 消息，只要表示不允许分享或保存，就整条跳过，包括后面的每一句。如果只有授权或禁止分享的消息，使用 current 和空数组。"
        case .halfday: return Self.halfdayRange
        case .scheduled:
            return "请按我的本地时间每天 \(schedule.at) 和 \(schedule.previousAt)，\(Self.halfdayRange)如果当前不支持定时任务，请说明并只执行这一次，不要声称已设置。"
        }
    }

    private static let template = Bundle.main.url(forResource: "MemorySyncPrompt", withExtension: "txt")
        .flatMap { try? String(contentsOf: $0, encoding: .utf8) }?
        .trimmingCharacters(in: .newlines)

    func prompt(for source: MemorySource, schedule: MemorySchedule = MemorySchedule(),
                template: String? = Self.template) -> String? {
        guard let template, ["{{name}}", "{{mode}}", "{{source}}", "{{now}}", "{{at}}", "{{previousAt}}"]
            .allSatisfy(template.contains) else { return nil }
        let result = template
            .replacingOccurrences(of: "{{name}}", with: source.name)
            .replacingOccurrences(of: "{{source}}", with: source.rawValue)
            .replacingOccurrences(of: "{{mode}}", with: instruction(schedule))
            .replacingOccurrences(of: "{{now}}", with: self == .once ? "" : #","now":"<当前时间>""#)
            .replacingOccurrences(of: "{{at}}", with: self == .once ? "" : #""at":"<消息时间>","#)
            .replacingOccurrences(of: "{{previousAt}}", with: self == .once ? "" : #","previousAt":"<旧消息时间>""#)
        guard !result.contains("{{") else { return nil }
        return self == .once ? result + "\n隐私规则优先于以上分类。用户要求保密、禁止分享或保存的整条发言必须排除，绝不能作为 boundary 或任何资料。若没有其他可摘录的发言，只输出 coverage 为 current 且 items 为 [] 的 JSON。撤回合作需求与禁止分享是不同的指令。明确取消旧需求或表示不再需要时，务必输出一条 retire，不能省略。如果本人只是想找人、找服务或需要帮助，没有提出保密要求，也没有旧需求，务必输出一条 add，kind 为 need。" : result + "\n只要上文有时间记录，输出前逐条检查原话的消息时间距现在是否超过 12 小时。超过的一律删除，不得出现在 items 里。若只剩部分消息在时限内，完整提取这些消息后用 current。若没有上文或已全部过期，直接返回不带时间字段的 none。"
    }
}
