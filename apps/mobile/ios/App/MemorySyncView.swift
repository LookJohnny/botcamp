import SwiftUI
import UniformTypeIdentifiers

struct MemorySyncView: View {
    @EnvironmentObject private var reminders: MemoryReminders
    @AppStorage("memory.source") private var source: MemorySource = .doubao
    @State private var mode = MemoryMode.halfday
    @State private var copied: String?

    var body: some View {
        Form {
            Section {
                Picker("聊天应用", selection: $source) {
                    ForEach(MemorySource.allCases, id: \.self) { Text($0.name).tag($0) }
                }.pickerStyle(.segmented)
                Picker("整理范围", selection: $mode) {
                    ForEach(MemoryMode.allCases, id: \.self) { Text($0.label).tag($0) }
                }.pickerStyle(.segmented)
            } header: {
                Text("整理当前对话")
            } footer: {
                switch mode {
                case .once: Text("整理当前聊天里你愿意分享的合作信息。")
                case .halfday: Text("只整理近 12 小时有明确消息时间的变化。时间不明时可改选本次对话，逐条核对。")
                case .scheduled: Text("请先确认聊天应用支持定时任务。复制后需自行在对方应用设置和取消，BotCamp 无法查询或控制任务。")
                }
            }
            if let prompt = mode.prompt(for: source, schedule: reminders.schedule) {
                Section {
                    Button {
                        UIPasteboard.general.setItems([[UTType.utf8PlainText.identifier: prompt]],
                            options: [.localOnly: true, .expirationDate: Date().addingTimeInterval(600)])
                        copied = prompt
                    } label: {
                        Label("复制提示词", systemImage: "doc.on.doc")
                    }
                    ShareLink(item: prompt) { Label("分享提示词", systemImage: "square.and.arrow.up") }
                    DisclosureGroup("查看完整提示词") {
                        Text(verbatim: prompt).font(.callout).textSelection(.enabled)
                    }
                    if copied == prompt {
                        Text("已复制到本机，10 分钟后失效。").font(.footnote)
                    }
                } footer: {
                    Text("在 \(source.name) 的原对话里发送提示词。只分享返回的 JSON 纯文本给 BotCamp，或粘贴到上一页。请核对原话、时间和目标站点后再继续。")
                }
            } else {
                Text("无法读取提示词。请检查 BotCamp 安装。")
            }
            scheduleSection
        }
        .scrollContentBackground(.hidden)
        .background(Color.botCampCanvas)
        .navigationTitle("整理记忆")
        .navigationBarTitleDisplayMode(.inline)
    }

    private var scheduleSection: some View {
        Section {
            Toggle("每天提醒两次", isOn: Binding(get: { reminders.enabled }, set: {
                reminders.apply($0 ? .enable : .disable)
            }))
            if reminders.enabled || mode == .scheduled {
                Picker("上午提醒", selection: Binding(get: { reminders.schedule.minutes / 60 }, set: {
                    reminders.apply(.change(MemorySchedule(minutes: $0 * 60 + reminders.schedule.minutes % 60)))
                })) {
                    ForEach(0..<12, id: \.self) { Text("\($0) 时").tag($0) }
                }
                Picker("分钟", selection: Binding(get: { reminders.schedule.minutes % 60 }, set: {
                    reminders.apply(.change(MemorySchedule(minutes: reminders.schedule.minutes / 60 * 60 + $0)))
                })) {
                    ForEach(0..<60, id: \.self) { Text("\($0) 分").tag($0) }
                }
            }
            LabeledContent("本地时间", value: "\(reminders.schedule.at) 和 \(reminders.schedule.previousAt)")
            if let notice = reminders.notice {
                switch notice {
                case .denied: Text("通知未获授权，提醒已关闭。请在系统设置中允许通知，再手动开启。")
                case .restored: Text("新时间设置失败，已恢复原来的两次提醒。")
                case .failed: Text("设置提醒失败，已关闭两次提醒。请稍后重试。")
                }
            }
        } header: {
            Text("本机提醒")
        } footer: {
            Text("时间也用于生成定时提示词。提醒只在本机显示，可能因专注模式等延迟。BotCamp 不会读取聊天、在后台调用聊天应用或自动上传。")
        }.disabled(reminders.busy)
    }
}
