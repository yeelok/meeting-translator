import SwiftUI

struct MeetingCaptureApp: App {
    nonisolated(unsafe) static var initialSettings = CaptureSettings()
    @State private var controller: CaptureController

    init() {
        let controller = CaptureController(settings: Self.initialSettings)
        _controller = State(initialValue: controller)
        controller.run()
    }

    var body: some Scene {
        MenuBarExtra {
            MenuContent(controller: controller)
        } label: {
            Image(systemName: controller.capturing ? "captions.bubble.fill" : "captions.bubble")
        }
        .menuBarExtraStyle(.window)
    }
}

struct MenuContent: View {
    @Bindable var controller: CaptureController
    @State private var devices = AudioDevices.inputDevices()
    @State private var server = ""

    private var othersSelection: Binding<String> {
        Binding(
            get: {
                if case .device(let uid) = controller.settings.others { return uid }
                return ""
            },
            set: { value in
                controller.settings.others = value.isEmpty ? .system : .device(uid: value)
                UserDefaults.standard.set(value, forKey: "othersDevice")
            }
        )
    }

    private var micSelection: Binding<String> {
        Binding(
            get: {
                switch controller.settings.me {
                case .microphone(let uid): return uid ?? ""
                case .none: return "none"
                case .file: return ""
                }
            },
            set: { value in
                controller.settings.me = value == "none" ? .none : .microphone(uid: value.isEmpty ? nil : value)
                UserDefaults.standard.set(value, forKey: "micDevice")
            }
        )
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("Meeting Capture").font(.headline)
            Label(controller.status, systemImage: controller.capturing ? "record.circle" : controller.connected ? "checkmark.circle" : "exclamationmark.triangle")
                .foregroundStyle(controller.lastError == nil ? Color.primary : Color.red)
                .fixedSize(horizontal: false, vertical: true)
            if controller.capturing {
                LevelRow(name: "Others", level: controller.levels["others"] ?? 0)
                LevelRow(name: "Me", level: controller.levels["me"] ?? 0)
            }
            Divider()
            Picker("Others' audio", selection: othersSelection) {
                Text("System audio (everything the Mac plays)").tag("")
                ForEach(devices) { device in Text(device.name).tag(device.uid) }
            }
            Picker("My microphone", selection: micSelection) {
                Text("Default microphone").tag("")
                ForEach(devices) { device in Text(device.name).tag(device.uid) }
                Text("Off").tag("none")
            }
            Toggle("Echo cancelling (speakers only; can break some headsets)", isOn: Binding(
                get: { controller.settings.voiceProcessing },
                set: { controller.settings.voiceProcessing = $0; UserDefaults.standard.set($0, forKey: "voiceProcessing") }
            ))
            Text("Device changes apply at the next meeting. Languages are set in the web app.").font(.caption).foregroundStyle(.secondary)
            HStack {
                TextField("Web app", text: $server)
                    .onSubmit(applyServer)
                Button("Set", action: applyServer)
            }
            HStack {
                Button("Open Meeting Translator") { NSWorkspace.shared.open(controller.settings.server) }
                Spacer()
                Button("Quit") { NSApp.terminate(nil) }
            }
        }
        .padding(14)
        .frame(width: 360)
        .onAppear {
            devices = AudioDevices.inputDevices()
            server = controller.settings.server.absoluteString
        }
    }

    private func applyServer() {
        guard let url = URL(string: server), url.scheme != nil else { return }
        controller.setServer(url)
        UserDefaults.standard.set(url.absoluteString, forKey: "server")
    }
}

struct LevelRow: View {
    let name: String
    let level: Double
    var body: some View {
        HStack {
            Text(name).frame(width: 80, alignment: .leading)
            ProgressView(value: min(1, level * 3))
        }
    }
}
