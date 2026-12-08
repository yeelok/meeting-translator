import AVFoundation
import AppKit
import Foundation
import SwiftUI

/// Command line (all optional):
///   --server URL            web app address (default http://127.0.0.1:3300, or the last one used)
///   --others system|device:NAME|file:PATH[#left|#right]
///   --me mic[:NAME]|none|file:PATH[#left|#right]
///   --voice-processing      turn on the microphone echo canceller (for speakers)
///   --no-voice-processing   turn it off (the default)
///   --headless              no menu bar item (tests)
///   --exit-when-done        quit when file sources end (tests)
///   --verbose               print transcripts and status
///   --list-devices          print input devices and quit
///   --transcribe PATH LANG  print the transcript of an audio file and quit
///   --mic-test              print the microphone's format and loudness for 5 s and quit
struct Options {
    var settings = CaptureSettings()
    var headless = false
    var listDevices = false
    var transcribe: (URL, String)?
    var micTest = false
    var error: String?
}

func parseFileSpec(_ spec: String) -> (URL, Int?) {
    var path = spec
    var channel: Int?
    if path.hasSuffix("#left") { channel = 0; path.removeLast(5) }
    else if path.hasSuffix("#right") { channel = 1; path.removeLast(6) }
    return (URL(fileURLWithPath: (path as NSString).expandingTildeInPath), channel)
}

func parseOptions(_ args: [String]) -> Options {
    var options = Options()
    let defaults = UserDefaults.standard
    if let saved = defaults.string(forKey: "server"), let url = URL(string: saved) {
        options.settings.server = url
    }
    if let others = defaults.string(forKey: "othersDevice"), !others.isEmpty {
        options.settings.others = .device(uid: others)
    }
    if let mic = defaults.string(forKey: "micDevice") {
        options.settings.me = mic == "none" ? .none : .microphone(uid: mic.isEmpty ? nil : mic)
    }
    if defaults.object(forKey: "voiceProcessing") != nil {
        options.settings.voiceProcessing = defaults.bool(forKey: "voiceProcessing")
    }
    var i = 1
    func next() -> String? { i += 1; return i < args.count ? args[i] : nil }
    while i < args.count {
        let arg = args[i]
        switch arg {
        case "--server":
            if let value = next(), let url = URL(string: value) { options.settings.server = url }
        case "--others":
            guard let value = next() else { break }
            if value == "system" { options.settings.others = .system }
            else if value.hasPrefix("device:") { options.settings.others = .device(uid: String(value.dropFirst(7))) }
            else if value.hasPrefix("file:") { let (url, ch) = parseFileSpec(String(value.dropFirst(5))); options.settings.others = .file(url, channel: ch) }
            else { options.error = "unknown --others \(value)" }
        case "--me":
            guard let value = next() else { break }
            if value == "mic" { options.settings.me = .microphone(uid: nil) }
            else if value.hasPrefix("mic:") { options.settings.me = .microphone(uid: String(value.dropFirst(4))) }
            else if value == "none" { options.settings.me = .none }
            else if value.hasPrefix("file:") { let (url, ch) = parseFileSpec(String(value.dropFirst(5))); options.settings.me = .file(url, channel: ch) }
            else { options.error = "unknown --me \(value)" }
        case "--no-voice-processing": options.settings.voiceProcessing = false
        case "--voice-processing": options.settings.voiceProcessing = true
        case "--headless": options.headless = true
        case "--exit-when-done": options.settings.exitWhenFilesEnd = true
        case "--verbose": options.settings.verbose = true
        case "--list-devices": options.listDevices = true
        case "--mic-test": options.micTest = true
        case "--transcribe":
            if let path = next(), let lang = next() { options.transcribe = (URL(fileURLWithPath: path), lang) }
        default:
            // `open --args` and Xcode add their own arguments; ignore unknown ones.
            break
        }
        i += 1
    }
    return options
}

func transcribeFile(_ url: URL, language: String) async -> Int32 {
    let transcriber = ChannelTranscriber(locale: Locale(identifier: language)) { text, isFinal in
        if isFinal { print(text); fflush(stdout) }
    }
    do {
        try await transcriber.start { print("# \($0)") }
        let file = try AVAudioFileReader(url: url)
        while let buffer = file.next() { transcriber.append(buffer) }
        await transcriber.finish()
    } catch {
        FileHandle.standardError.write("error: \(error.localizedDescription)\n".data(using: .utf8)!)
        return 1
    }
    return 0
}

let options = parseOptions(CommandLine.arguments)
if let error = options.error {
    FileHandle.standardError.write("\(error)\n".data(using: .utf8)!)
    exit(2)
}

if options.listDevices {
    for device in AudioDevices.inputDevices() {
        print("\(device.name)\t\(device.uid)\t\(device.inputChannels) ch")
    }
    exit(0)
}

if options.micTest {
    // Run from the app bundle (open … --args --mic-test) so the app's own Microphone permission applies.
    var uid: String?
    if case .microphone(let chosen) = options.settings.me { uid = chosen }
    let device = uid.flatMap { AudioDevices.findInput($0) }
    let input = DeviceInput(device: device, voiceProcessing: options.settings.voiceProcessing)
    let lock = NSLock()
    var peak: Float = 0
    var buffers = 0
    do {
        try input.start { buffer in
            guard let data = buffer.floatChannelData else { return }
            var m: Float = 0
            for i in 0..<Int(buffer.frameLength) { m = max(m, abs(data[0][i])) }
            lock.withLock { peak = max(peak, m); buffers += 1 }
        }
    } catch {
        print("mic error: \(error.localizedDescription)")
        exit(1)
    }
    let permission = ["not asked yet", "restricted", "denied", "allowed"][min(3, AVCaptureDevice.authorizationStatus(for: .audio).rawValue)]
    print("Microphone: \(input.label) · permission \(permission) · muted for this app: \(AVAudioApplication.shared.isInputMuted ? "yes" : "no") · echo cancelling \(options.settings.voiceProcessing ? "on" : "off")")
    print("Speak now. Loudness each second (0 = pure silence: muted, lid closed, or no permission):")
    fflush(stdout)
    for second in 1...5 {
        Thread.sleep(forTimeInterval: 1)
        lock.withLock {
            print(String(format: "  %ds  peak %.4f%@", second, peak, buffers == 0 ? "  (no audio arriving)" : ""))
            peak = 0
            buffers = 0
        }
        fflush(stdout)
    }
    exit(0)
}

if let (url, language) = options.transcribe {
    Task {
        exit(await transcribeFile(url, language: language))
    }
    dispatchMain()
}

if options.headless {
    let controller = MainActor.assumeIsolated { CaptureController(settings: options.settings) }
    MainActor.assumeIsolated { controller.run() }
    dispatchMain()
} else {
    MeetingCaptureApp.initialSettings = options.settings
    MeetingCaptureApp.main()
}
