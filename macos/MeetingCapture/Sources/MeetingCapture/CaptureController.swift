import AVFoundation
import Foundation
import Observation

/// Where the other participants' audio comes from.
enum OthersSource: Equatable {
    case system
    case device(uid: String)
    case file(URL, channel: Int?)
}

/// Where the user's own audio comes from.
enum MeSource: Equatable {
    case microphone(uid: String?)
    case none
    case file(URL, channel: Int?)
}

struct CaptureSettings: Equatable {
    var server = URL(string: "http://127.0.0.1:3300")!
    var others: OthersSource = .system
    var me: MeSource = .microphone(uid: nil)
    /// Apple's echo canceller on the microphone, for speakers instead of headphones. Off by
    /// default: with some USB headsets it fails ("I/O fault") and silences the system audio tap too.
    var voiceProcessing = false
    /// Exit when file sources end (tests).
    var exitWhenFilesEnd = false
    /// Print transcripts and status to stdout.
    var verbose = false
}

let channelNames = ["others", "me"]

func languageLabel(_ code: String) -> String {
    switch code {
    case "ja-JP": return "日本語"
    case "zh-CN": return "普通话 (中国大陆)"
    case "zh-TW": return "國語 (台灣)"
    case "en-US": return "English"
    default: return code
    }
}

/// Runs capture and speech-to-text while the web app has a meeting running, and sends the text to it.
@MainActor
@Observable
final class CaptureController {
    var settings: CaptureSettings
    private(set) var connected = false
    private(set) var capturing = false
    private(set) var status = "Waiting for Meeting Translator…"
    private(set) var lastError: String?
    private(set) var languages: [String: String] = [:]
    private(set) var levels: [String: Double] = [:]

    private var client: ServerClient
    private var sources: [String: AudioSource] = [:]
    private var labels: [String: String] = [:]
    private var loop: Task<Void, Never>?
    private var sessionId: String?
    private var filesRunning = 0
    private var busy = false
    private var vocabulary: [String] = []
    /// When capture started, and which channels have given any sound since (for the "no sound" warning).
    private var captureStarted: Date?
    private var heard: Set<String> = []
    private var micDenied = false

    init(settings: CaptureSettings) {
        self.settings = settings
        client = ServerClient(base: settings.server)
    }

    func run() {
        guard loop == nil else { return }
        loop = Task { [weak self] in
            while !Task.isCancelled {
                await self?.tick()
                try? await Task.sleep(for: .seconds(1))
            }
        }
    }

    func setServer(_ url: URL) {
        settings.server = url
        client = ServerClient(base: url)
    }

    private func log(_ text: String) {
        if settings.verbose {
            print("[MeetingCapture] \(text)")
            fflush(stdout)
        }
    }

    private func sourceName() -> String {
        switch settings.others {
        case .system: return "system"
        case .device: return "device"
        case .file: return "file"
        }
    }

    private func tick() async {
        var channels: [String: ChannelReport] = [:]
        for (channel, label) in labels {
            let level = transcriber(channel)?.takePeak() ?? 0
            levels[channel] = Double(level)
            if level > 0 { heard.insert(channel) }
            channels[channel] = ChannelReport(device: label, level: Double(level), language: languages[channel] ?? "")
        }
        let control: SessionControl
        do {
            control = try await client.heartbeat(Heartbeat(source: sourceName(), channels: channels, status: status, error: lastError ?? soundWarning()))
        } catch {
            if connected { log("lost the web app: \(error.localizedDescription)") }
            connected = false
            status = "Meeting Translator not reachable at \(settings.server.absoluteString)"
            return
        }
        if !connected { log("connected to \(settings.server.absoluteString)") }
        connected = true
        if let words = control.vocabulary { vocabulary = words }
        setPaused(control.paused)
        guard !busy else { return }
        busy = true
        defer { busy = false }
        if control.active, !capturing || control.sessionId != sessionId {
            if capturing { await stopCapture() }
            sessionId = control.sessionId
            await startCapture(languages: control.languages)
        } else if control.active, capturing {
            for channel in sources.keys {
                if let wanted = control.languages[channel], wanted != languages[channel] {
                    log("\(channel) language → \(wanted)")
                    await restartTranscriber(channel: channel, language: wanted)
                }
            }
        } else if !control.active, capturing {
            await stopCapture()
            sessionId = nil
        } else if !control.active {
            status = lastError == nil ? "Connected. Start a meeting in Meeting Translator." : "Error: \(lastError!)"
        }
    }

    // MARK: - Capture

    nonisolated private func transcriber(_ channel: String) -> ChannelTranscriber? {
        // Read from the audio threads, so not main-actor isolated.
        _store.withLock { $0.transcribers[channel] }
    }

    private func setTranscriber(_ channel: String, _ value: ChannelTranscriber?) {
        _store.withLock { $0.transcribers[channel] = value }
    }

    nonisolated private func isPaused() -> Bool {
        _store.withLock { $0.paused }
    }

    private func setPaused(_ paused: Bool) {
        _store.withLock { $0.paused = paused }
    }

    private func makeTranscriber(channel: String, language: String) -> ChannelTranscriber {
        let client = self.client
        let verbose = settings.verbose
        let session = sessionId
        return ChannelTranscriber(locale: Locale(identifier: language)) { text, isFinal in
            if verbose, isFinal {
                print("[\(channel)] \(text)")
                fflush(stdout)
            }
            Task { await client.transcript(sessionId: session, channel: channel, language: language, text: text, final: isFinal) }
        }
    }

    private func makeSources() throws -> [String: AudioSource] {
        var out: [String: AudioSource] = [:]
        switch settings.others {
        case .system:
            out["others"] = SystemAudioTap()
        case .device(let uid):
            guard let device = AudioDevices.findInput(uid) else { throw CaptureError("Input device \"\(uid)\" not found") }
            out["others"] = DeviceInput(device: device, voiceProcessing: false)
        case .file(let url, let channel):
            out["others"] = FileSource(url: url, channelIndex: channel)
        }
        switch settings.me {
        case .microphone(let uid):
            let device = uid.flatMap { AudioDevices.findInput($0) }
            if let uid, device == nil { throw CaptureError("Microphone \"\(uid)\" not found") }
            out["me"] = DeviceInput(device: device, voiceProcessing: settings.voiceProcessing)
        case .none:
            break
        case .file(let url, let channel):
            out["me"] = FileSource(url: url, channelIndex: channel)
        }
        return out
    }

    private func listeningStatus() -> String {
        let parts = channelNames.compactMap { channel -> String? in
            guard sources[channel] != nil, let language = languages[channel] else { return nil }
            return "\(channel == "me" ? "Me" : "Others"): \(languageLabel(language))"
        }
        return "Listening (\(parts.joined(separator: ", ")))"
    }

    /// Without permission macOS gives the app pure silence instead of an error, so say so.
    private func soundWarning() -> String? {
        guard capturing, !isPaused(), let started = captureStarted else { return nil }
        if micDenied {
            return "Microphone access is off for MeetingCapture: turn it on in System Settings › Privacy & Security › Microphone, then quit and reopen MeetingCapture."
        }
        guard Date().timeIntervalSince(started) > 8 else { return nil }
        var problems: [String] = []
        if case .microphone = settings.me, sources["me"] != nil, !heard.contains("me") {
            problems.append("No sound at all from the microphone (\(labels["me"] ?? "microphone")): check it is not muted (headset mute button or boom, or the MacBook lid closed, which turns the built-in mic off), pick another one in the MeetingCapture menu, or allow MeetingCapture in System Settings › Privacy & Security › Microphone.")
        }
        if case .system = settings.others, !heard.contains("others"), Date().timeIntervalSince(started) > 20 {
            problems.append("No system audio yet: if the meeting is playing, allow MeetingCapture in System Settings › Privacy & Security › Screen & System Audio Recording (System Audio Recording Only).")
        }
        guard !problems.isEmpty else { return nil }
        return problems.joined(separator: " ")
    }

    private func checkMicrophone() async {
        micDenied = false
        guard case .microphone = settings.me else { return }
        let current = AVCaptureDevice.authorizationStatus(for: .audio)
        log("microphone permission: \(["not asked yet", "restricted", "denied", "allowed"][min(3, current.rawValue)])")
        switch current {
        case .authorized:
            break
        case .notDetermined:
            micDenied = !(await AVCaptureDevice.requestAccess(for: .audio))
        default:
            micDenied = true
        }
        if micDenied { log("microphone access denied") }
    }

    private func startCapture(languages wanted: [String: String]) async {
        lastError = nil
        status = "Starting speech recognition…"
        log(status)
        await checkMicrophone()
        let made: [String: AudioSource]
        do {
            made = try makeSources()
        } catch {
            fail(error)
            return
        }
        for channel in made.keys {
            let language = wanted[channel] ?? "en-US"
            let transcriber = makeTranscriber(channel: channel, language: language)
            do {
                try await transcriber.start(vocabulary: vocabulary) { [weak self] message in
                    Task { @MainActor in self?.status = message }
                }
            } catch {
                fail(error)
                return
            }
            languages[channel] = language
            setTranscriber(channel, transcriber)
        }
        filesRunning = 0
        for (channel, source) in made {
            if let file = source as? FileSource {
                filesRunning += 1
                file.onFinished = { [weak self] in Task { @MainActor in self?.fileFinished() } }
            }
            do {
                try source.start { [weak self] buffer in
                    guard let self, !self.isPaused() else { return }
                    self.transcriber(channel)?.append(buffer)
                }
            } catch {
                fail(error)
                return
            }
            labels[channel] = source.label
            log("\(channel): \(source.label)")
        }
        sources = made
        capturing = true
        captureStarted = Date()
        heard = []
        status = listeningStatus()
        log("\(status), \(vocabulary.count) vocabulary words")
    }

    private func fail(_ error: Error) {
        lastError = error.localizedDescription
        status = "Error: \(error.localizedDescription)"
        log(status)
        for source in sources.values { source.stop() }
        sources = [:]
        for channel in channelNames { setTranscriber(channel, nil) }
        labels = [:]
        capturing = false
    }

    /// Switches one channel to another spoken language; the other channel keeps running.
    private func restartTranscriber(channel: String, language: String) async {
        let old = transcriber(channel)
        let fresh = makeTranscriber(channel: channel, language: language)
        do {
            try await fresh.start(vocabulary: vocabulary) { [weak self] message in
                Task { @MainActor in self?.status = message }
            }
        } catch {
            fail(error)
            return
        }
        languages[channel] = language
        setTranscriber(channel, fresh)
        await old?.finish()
        status = listeningStatus()
    }

    private func stopCapture() async {
        for source in sources.values { source.stop() }
        sources = [:]
        for channel in channelNames {
            let old = transcriber(channel)
            setTranscriber(channel, nil)
            await old?.finish()
        }
        await client.drain()
        labels = [:]
        levels = [:]
        languages = [:]
        capturing = false
        captureStarted = nil
        status = "Stopped."
        log("stopped")
    }

    private func fileFinished() {
        filesRunning -= 1
        guard filesRunning <= 0 else { return }
        log("files finished")
        guard settings.exitWhenFilesEnd else { return }
        Task {
            for channel in channelNames {
                await transcriber(channel)?.finish()
            }
            await client.drain()
            log("exit")
            exit(0)
        }
    }
}

/// State shared with the audio threads.
private struct SharedStore {
    var transcribers: [String: ChannelTranscriber] = [:]
    var paused = false
}

private final class LockedStore: @unchecked Sendable {
    private let lock = NSLock()
    private var value = SharedStore()
    func withLock<T>(_ body: (inout SharedStore) -> T) -> T {
        lock.lock()
        defer { lock.unlock() }
        return body(&value)
    }
}

private let _store = LockedStore()
