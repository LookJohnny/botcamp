import Foundation

@MainActor
private final class FakeAlarms: MemoryAlarmCenter {
    var granted = true
    var requests = [Bool]()
    var replacements = 0
    var failOn = Set<Int>()
    var pending = ["other": DateComponents(hour: 10, minute: 2)]

    func authorized(request: Bool) async throws -> Bool {
        requests.append(request)
        return granted
    }

    func scheduled(ids: [String], times: [DateComponents]) async -> Bool {
        zip(ids, times).allSatisfy { pending[$0] == $1 }
    }

    func replace(id: String, at time: DateComponents) async throws {
        replacements += 1
        if failOn.contains(replacements) { throw CocoaError(.fileWriteUnknown) }
        pending[id] = time
    }

    func cancel(ids: [String]) {
        for id in ids { pending.removeValue(forKey: id) }
    }

    func check(_ schedule: MemorySchedule?) {
        var expected = ["other": DateComponents(hour: 10, minute: 2)]
        if let schedule {
            for (id, time) in zip(MemoryReminderPlan.ids, schedule.times) { expected[id] = time }
        }
        precondition(pending == expected)
    }
}

@main
struct MemorySyncTests {
    static func main() async throws {
        let defaultTimes = MemorySchedule()
        precondition(defaultTimes.at == "09:00" && defaultTimes.previousAt == "21:00")
        for invalid in [-1, 720, 721, 1440, Int.max] {
            precondition(MemorySchedule(minutes: invalid) == defaultTimes)
        }
        var pairs = Set<String>()
        for i in 0..<720 {
            let schedule = MemorySchedule(minutes: i)
            let a = DateComponents(hour: i / 60, minute: i % 60)
            let b = DateComponents(hour: i / 60 + 12, minute: i % 60)
            precondition(schedule.times == [a, b])
            let pair = "\(schedule.at) 和 \(schedule.previousAt)"
            precondition(pairs.insert(pair).inserted)
            precondition(MemoryMode.scheduled.prompt(for: .chatgpt, schedule: schedule)?.contains(pair) == true)
        }
        precondition(MemoryMode.once.prompt(for: .doubao, template: nil) == nil)
        precondition(MemoryMode.halfday.prompt(for: .chatgpt, template: "{{mode}} {{name}}") == nil)

        var prompts = [String: String]()
        for source in MemorySource.allCases {
            for mode in MemoryMode.allCases {
                guard let prompt = mode.prompt(for: source) else { fatalError("Template not bundled") }
                precondition(prompt == mode.prompt(for: source))
                precondition(!prompt.contains("{{") && prompt.contains(source.name))
                precondition(prompt.contains(#""source":"\#(source.rawValue)""#))
                precondition(prompt.contains("09:00 和 21:00") == (mode == .scheduled))
                for field in ["now", "at", "previousAt"] {
                    precondition(prompt.contains("\"\(field)\":") == (mode != .once))
                }
                let examples = prompt.split(separator: "\n").filter { $0.hasPrefix("{") }
                precondition(examples.count == 4)
                for example in examples { _ = try JSONSerialization.jsonObject(with: Data(example.utf8)) }
                prompts["\(source.rawValue).\(mode.rawValue)"] = prompt
            }
        }
        precondition(prompts.count == 12)
        await checkReminders()
        FileHandle.standardOutput.write(try JSONEncoder().encode(prompts))
    }

    @MainActor
    private static func checkReminders() async {
        let domain = "org.botcamp.tests.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: domain)!
        defer { defaults.removePersistentDomain(forName: domain) }
        let alarms = FakeAlarms()
        let plan = MemoryReminderPlan(center: alarms, defaults: defaults)
        let early = MemorySchedule(minutes: 0)
        let late = MemorySchedule(minutes: 719)
        let normal = MemorySchedule()
        precondition(!plan.enabled && plan.schedule == normal)
        var result = await plan.apply(.refresh)
        precondition(result == nil && alarms.requests.isEmpty)
        result = await plan.apply(.change(early))
        precondition(result == nil && !plan.enabled && alarms.requests.isEmpty)
        precondition(MemorySchedule.saved(in: defaults) == early)
        alarms.check(nil)

        alarms.granted = false
        result = await plan.apply(.enable)
        precondition(result == .denied && !plan.enabled && alarms.requests == [true])
        alarms.check(nil)
        alarms.granted = true
        result = await plan.apply(.refresh)
        precondition(result == nil && !plan.enabled && alarms.requests == [true])
        result = await plan.apply(.enable)
        precondition(result == nil && plan.enabled && alarms.requests == [true, true])
        alarms.check(early)
        result = await plan.apply(.change(late))
        precondition(result == nil && plan.enabled && plan.schedule == late)
        alarms.check(late)

        let reopened = MemoryReminderPlan(center: alarms, defaults: defaults)
        precondition(reopened.enabled && reopened.schedule == late)
        let count = alarms.replacements
        result = await reopened.apply(.refresh)
        precondition(result == nil && alarms.replacements == count)
        alarms.pending.removeValue(forKey: MemoryReminderPlan.ids[1])
        result = await reopened.apply(.refresh)
        precondition(result == nil && alarms.replacements == count + 2)
        alarms.check(late)
        precondition(alarms.requests.dropFirst(2).allSatisfy { !$0 })

        // Failed second write restores both previous slots and the persisted user preference.
        alarms.failOn = [alarms.replacements + 2]
        result = await reopened.apply(.change(normal))
        precondition(result == .restored && reopened.enabled && reopened.schedule == late)
        precondition(MemorySchedule.saved(in: defaults) == late)
        alarms.check(late)

        // Failure of the rollback itself, or a failed initial enable, must leave no half-pair.
        alarms.failOn = [alarms.replacements + 2, alarms.replacements + 4]
        result = await reopened.apply(.change(normal))
        precondition(result == .failed && !reopened.enabled && reopened.schedule == late)
        alarms.check(nil)
        alarms.failOn = [alarms.replacements + 2]
        result = await reopened.apply(.enable)
        precondition(result == .failed && !reopened.enabled)
        alarms.check(nil)
        result = await reopened.apply(.enable)
        precondition(result == nil && reopened.enabled)
        alarms.granted = false
        result = await reopened.apply(.refresh)
        precondition(result == .denied && !reopened.enabled && alarms.requests.last == false)
        alarms.check(nil)
        alarms.granted = true
        result = await reopened.apply(.enable)
        precondition(result == nil && reopened.enabled)
        let permissionChecks = alarms.requests.count
        result = await reopened.apply(.disable)
        precondition(result == nil && !reopened.enabled && alarms.requests.count == permissionChecks)
        alarms.check(nil)
        alarms.pending[MemoryReminderPlan.ids[0]] = normal.times[0]
        result = await reopened.apply(.refresh)
        precondition(result == nil && !reopened.enabled)
        alarms.check(nil)
    }
}
