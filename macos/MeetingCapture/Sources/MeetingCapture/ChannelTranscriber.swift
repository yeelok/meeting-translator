import AVFoundation
import Foundation
import Speech

/// Apple on-device speech-to-text for one channel (SpeechAnalyzer + SpeechTranscriber, macOS 26).
/// Audio goes in from any thread; text comes out through onText(text, isFinal).
final class ChannelTranscriber: @unchecked Sendable {
    let locale: Locale
    private let onText: @Sendable (String, Bool) -> Void
    private var analyzer: SpeechAnalyzer?
    private var continuation: AsyncStream<AnalyzerInput>.Continuation?
    private var resultsTask: Task<Void, Never>?
    private var analyzerFormat: AVAudioFormat?
    private var converter: AVAudioConverter?
    private var converterInput: AVAudioFormat?
    private let lock = NSLock()
    private var peak: Float = 0

    /// MEETING_CAPTURE_FAST=0 turns off fast (lower-latency) results.
    static var reportingOptions: Set<SpeechTranscriber.ReportingOption> {
        ProcessInfo.processInfo.environment["MEETING_CAPTURE_FAST"] == "0" ? [.volatileResults] : [.volatileResults, .fastResults]
    }

    init(locale: Locale, onText: @escaping @Sendable (String, Bool) -> Void) {
        self.locale = locale
        self.onText = onText
    }

    /// Words to expect (company and tech names), so they are recognised correctly.
    func setVocabulary(_ words: [String]) async {
        guard let analyzer, !words.isEmpty else { return }
        let context = AnalysisContext()
        context.contextualStrings[.general] = words
        try? await analyzer.setContext(context)
    }

    /// Downloads the language model when needed (once per language) and starts listening.
    func start(vocabulary: [String] = [], progress: @escaping @Sendable (String) -> Void = { _ in }) async throws {
        guard SpeechTranscriber.isAvailable else { throw CaptureError("On-device speech recognition is not available on this Mac") }
        guard let supported = await SpeechTranscriber.supportedLocale(equivalentTo: locale) else {
            throw CaptureError("Speech recognition does not support \(locale.identifier)")
        }
        let transcriber = SpeechTranscriber(locale: supported, transcriptionOptions: [], reportingOptions: ChannelTranscriber.reportingOptions, attributeOptions: [])
        if await AssetInventory.status(forModules: [transcriber]) != .installed,
           let request = try await AssetInventory.assetInstallationRequest(supporting: [transcriber]) {
            progress("Downloading the \(supported.identifier) speech model…")
            try await request.downloadAndInstall()
        }
        _ = try? await AssetInventory.reserve(locale: supported)
        let format = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [transcriber])
        let (stream, continuation) = AsyncStream<AnalyzerInput>.makeStream(bufferingPolicy: .bufferingNewest(400))
        let analyzer = SpeechAnalyzer(modules: [transcriber])
        try await analyzer.prepareToAnalyze(in: format)
        let onText = self.onText
        resultsTask = Task {
            do {
                for try await result in transcriber.results {
                    onText(String(result.text.characters), result.isFinal)
                }
            } catch {
                // Ends when the analyzer finishes.
            }
        }
        lock.withLock {
            self.analyzerFormat = format
            self.continuation = continuation
        }
        self.analyzer = analyzer
        if !vocabulary.isEmpty {
            let context = AnalysisContext()
            context.contextualStrings[.general] = vocabulary
            try? await analyzer.setContext(context)
        }
        try await analyzer.start(inputSequence: stream)
    }

    /// Called on the audio thread. Converts to the analyzer's format (which also copies the data).
    func append(_ buffer: AVAudioPCMBuffer) {
        updatePeak(buffer)
        lock.lock()
        defer { lock.unlock() }
        guard let continuation, let target = analyzerFormat else { return }
        if converterInput != buffer.format {
            converter = AVAudioConverter(from: buffer.format, to: target)
            converterInput = buffer.format
        }
        guard let converter else { return }
        let ratio = target.sampleRate / buffer.format.sampleRate
        let capacity = AVAudioFrameCount(Double(buffer.frameLength) * ratio) + 64
        guard let out = AVAudioPCMBuffer(pcmFormat: target, frameCapacity: capacity) else { return }
        var fed = false
        var error: NSError?
        let status = converter.convert(to: out, error: &error) { _, inputStatus in
            if fed {
                inputStatus.pointee = .noDataNow
                return nil
            }
            fed = true
            inputStatus.pointee = .haveData
            return buffer
        }
        if status != .error, out.frameLength > 0 {
            continuation.yield(AnalyzerInput(buffer: out))
        }
    }

    private func updatePeak(_ buffer: AVAudioPCMBuffer) {
        guard let data = buffer.floatChannelData else { return }
        var maxValue: Float = 0
        let format = buffer.format
        // Interleaved audio has one pointer holding frames × channels samples.
        let pointers = format.isInterleaved ? 1 : Int(format.channelCount)
        let count = Int(buffer.frameLength) * (format.isInterleaved ? Int(format.channelCount) : 1)
        for p in 0..<pointers {
            let samples = data[p]
            var i = 0
            while i < count {
                maxValue = max(maxValue, abs(samples[i]))
                i += 4
            }
        }
        lock.withLock { peak = max(peak, maxValue) }
    }

    /// Peak level since the last call (0…1).
    func takePeak() -> Float {
        lock.withLock {
            let value = peak
            peak = 0
            return min(1, value)
        }
    }

    /// Finishes the audio, waits for the last final results, then stops.
    func finish() async {
        let continuation = lock.withLock { () -> AsyncStream<AnalyzerInput>.Continuation? in
            let c = self.continuation
            self.continuation = nil
            return c
        }
        continuation?.finish()
        if let analyzer {
            try? await analyzer.finalizeAndFinishThroughEndOfInput()
        }
        await resultsTask?.value
        analyzer = nil
        resultsTask = nil
    }
}
