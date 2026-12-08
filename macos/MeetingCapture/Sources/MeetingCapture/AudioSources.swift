import AVFoundation
import AudioToolbox
import CoreAudio
import Foundation

/// Something that produces audio buffers for one channel.
protocol AudioSource: AnyObject {
    var label: String { get }
    /// The handler runs on an audio thread; it must copy what it needs.
    func start(_ handler: @escaping (AVAudioPCMBuffer) -> Void) throws
    func stop()
}

struct CaptureError: LocalizedError {
    let message: String
    var errorDescription: String? { message }
    init(_ message: String) { self.message = message }
    init(_ what: String, _ status: OSStatus) { message = "\(what) failed (OSStatus \(status))" }
}

// MARK: - System audio (Core Audio process tap, macOS 14.2+)

/// Records everything the Mac plays (the meeting app's audio) with a Core Audio tap. Needs the
/// "System Audio Recording" permission; nothing is muted for the user.
final class SystemAudioTap: AudioSource {
    let label = "System audio"
    private var tapID = AudioObjectID(kAudioObjectUnknown)
    private var aggregateID = AudioObjectID(kAudioObjectUnknown)
    private var procID: AudioDeviceIOProcID?
    private let queue = DispatchQueue(label: "meeting-capture.system-tap", qos: .userInteractive)

    func start(_ handler: @escaping (AVAudioPCMBuffer) -> Void) throws {
        // Leave our own process out of the tap.
        var own = AudioObjectID(kAudioObjectUnknown)
        var pid = getpid()
        var address = AudioObjectPropertyAddress(mSelector: kAudioHardwarePropertyTranslatePIDToProcessObject, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
        var size = UInt32(MemoryLayout<AudioObjectID>.size)
        AudioObjectGetPropertyData(AudioObjectID(kAudioObjectSystemObject), &address, UInt32(MemoryLayout<pid_t>.size), &pid, &size, &own)
        let description = CATapDescription(stereoGlobalTapButExcludeProcesses: own == kAudioObjectUnknown ? [] : [own])
        description.uuid = UUID()
        description.name = "MeetingCapture system tap"
        description.muteBehavior = .unmuted
        description.isPrivate = true
        var status = AudioHardwareCreateProcessTap(description, &tapID)
        guard status == noErr else { throw CaptureError("Creating the system audio tap (allow System Audio Recording in System Settings → Privacy & Security)", status) }

        let outputID = AudioDevices.defaultDevice(input: false)
        let outputUID = AudioDevices.string(outputID, kAudioDevicePropertyDeviceUID)
        let aggregate: [String: Any] = [
            kAudioAggregateDeviceNameKey: "MeetingCapture tap",
            kAudioAggregateDeviceUIDKey: UUID().uuidString,
            kAudioAggregateDeviceMainSubDeviceKey: outputUID,
            kAudioAggregateDeviceIsPrivateKey: true,
            kAudioAggregateDeviceIsStackedKey: false,
            kAudioAggregateDeviceTapAutoStartKey: true,
            kAudioAggregateDeviceSubDeviceListKey: [[kAudioSubDeviceUIDKey: outputUID]],
            kAudioAggregateDeviceTapListKey: [[kAudioSubTapDriftCompensationKey: true, kAudioSubTapUIDKey: description.uuid.uuidString]],
        ]
        status = AudioHardwareCreateAggregateDevice(aggregate as CFDictionary, &aggregateID)
        guard status == noErr else { stop(); throw CaptureError("Creating the tap device", status) }

        var asbd = AudioStreamBasicDescription()
        var asbdAddress = AudioObjectPropertyAddress(mSelector: kAudioTapPropertyFormat, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
        var asbdSize = UInt32(MemoryLayout<AudioStreamBasicDescription>.size)
        status = AudioObjectGetPropertyData(tapID, &asbdAddress, 0, nil, &asbdSize, &asbd)
        guard status == noErr, let tapFormat = AVAudioFormat(streamDescription: &asbd) else { stop(); throw CaptureError("Reading the tap format", status) }
        // The aggregate device may hand over one buffer per channel even when the tap format says
        // interleaved, so the format used to wrap each buffer list follows what actually arrives.
        let commonFormat = tapFormat.commonFormat == .otherFormat ? .pcmFormatFloat32 : tapFormat.commonFormat
        var rate = Float64(0)
        var rateAddress = AudioObjectPropertyAddress(mSelector: kAudioDevicePropertyNominalSampleRate, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
        var rateSize = UInt32(MemoryLayout<Float64>.size)
        if AudioObjectGetPropertyData(aggregateID, &rateAddress, 0, nil, &rateSize, &rate) != noErr || rate <= 0 {
            rate = tapFormat.sampleRate
        }
        var formats: [String: AVAudioFormat] = [:]
        let debugPeaks = ProcessInfo.processInfo.arguments.contains("--verbose")
        var debugMax: Float = 0
        var debugCount = 0
        NSLog("%@", "System tap format: \(tapFormat), device rate \(rate)")

        status = AudioDeviceCreateIOProcIDWithBlock(&procID, aggregateID, queue) { _, input, _, _, _ in
            let list = UnsafeMutableAudioBufferListPointer(UnsafeMutablePointer(mutating: input))
            guard list.count > 0, list[0].mDataByteSize > 0 else { return }
            // Several buffers = one channel each; one buffer = its channels interleaved.
            let interleaved = list.count == 1 && list[0].mNumberChannels > 1
            let channels = list.count == 1 ? max(1, list[0].mNumberChannels) : UInt32(list.count)
            let key = "\(channels)-\(interleaved)"
            let format: AVAudioFormat
            if let known = formats[key] {
                format = known
            } else {
                guard let made = AVAudioFormat(commonFormat: commonFormat, sampleRate: rate, channels: AVAudioChannelCount(channels), interleaved: interleaved) else { return }
                NSLog("%@", "System tap buffers: \(made)")
                formats[key] = made
                format = made
            }
            guard let buffer = AVAudioPCMBuffer(pcmFormat: format, bufferListNoCopy: input, deallocator: nil) else { return }
            if debugPeaks, let data = list[0].mData?.assumingMemoryBound(to: Float.self) {
                let n = Int(list[0].mDataByteSize) / 4
                for i in stride(from: 0, to: n, by: 8) { debugMax = max(debugMax, abs(data[i])) }
                debugCount += 1
                if debugCount % 300 == 0 { FileHandle.standardError.write("tap raw peak \(debugMax)\n".data(using: .utf8)!); debugMax = 0 }
            }
            handler(buffer)
        }
        guard status == noErr else { stop(); throw CaptureError("Starting the tap", status) }
        status = AudioDeviceStart(aggregateID, procID)
        guard status == noErr else { stop(); throw CaptureError("Starting the tap device", status) }
    }

    func stop() {
        if aggregateID != kAudioObjectUnknown {
            if let procID {
                AudioDeviceStop(aggregateID, procID)
                AudioDeviceDestroyIOProcID(aggregateID, procID)
            }
            AudioHardwareDestroyAggregateDevice(aggregateID)
        }
        if tapID != kAudioObjectUnknown {
            AudioHardwareDestroyProcessTap(tapID)
        }
        procID = nil
        aggregateID = AudioObjectID(kAudioObjectUnknown)
        tapID = AudioObjectID(kAudioObjectUnknown)
    }

    deinit { stop() }
}

// MARK: - An input device (microphone, or a virtual device like AudioPipe / BlackHole)

final class DeviceInput: AudioSource {
    let label: String
    private let deviceID: AudioDeviceID?
    private let voiceProcessing: Bool
    private var engine: AVAudioEngine?

    /// deviceID nil = the system default input. voiceProcessing turns on Apple's echo canceller,
    /// so the other participants's voice from the speakers is not heard as yours.
    init(device: AudioDevices.Device?, voiceProcessing: Bool) {
        deviceID = device?.id
        label = device?.name ?? "Default microphone"
        self.voiceProcessing = voiceProcessing
    }

    func start(_ handler: @escaping (AVAudioPCMBuffer) -> Void) throws {
        let engine = AVAudioEngine()
        let input = engine.inputNode
        if var id = deviceID, let unit = input.audioUnit {
            let status = AudioUnitSetProperty(unit, kAudioOutputUnitProperty_CurrentDevice, kAudioUnitScope_Global, 0, &id, UInt32(MemoryLayout<AudioDeviceID>.size))
            guard status == noErr else { throw CaptureError("Selecting \(label)", status) }
        }
        if voiceProcessing {
            try input.setVoiceProcessingEnabled(true)
            // Do not turn the meeting audio down while we listen.
            input.voiceProcessingOtherAudioDuckingConfiguration = .init(enableAdvancedDucking: false, duckingLevel: .min)
        }
        let format = input.outputFormat(forBus: 0)
        guard format.sampleRate > 0, format.channelCount > 0 else { throw CaptureError("\(label) has no audio input (check the Microphone permission)") }
        input.installTap(onBus: 0, bufferSize: 4096, format: format) { buffer, _ in handler(buffer) }
        engine.prepare()
        try engine.start()
        self.engine = engine
    }

    func stop() {
        engine?.inputNode.removeTap(onBus: 0)
        engine?.stop()
        engine = nil
    }

    deinit { stop() }
}

// MARK: - An audio file played in real time (for tests and demos)

final class FileSource: AudioSource {
    let label: String
    private let url: URL
    private let channelIndex: Int?
    private var timer: DispatchSourceTimer?
    var onFinished: (() -> Void)?

    /// channelIndex picks one channel of a stereo file (0 = left, 1 = right); nil mixes all.
    init(url: URL, channelIndex: Int? = nil) {
        self.url = url
        self.channelIndex = channelIndex
        label = url.lastPathComponent + (channelIndex.map { $0 == 0 ? " (left)" : " (right)" } ?? "")
    }

    func start(_ handler: @escaping (AVAudioPCMBuffer) -> Void) throws {
        let file = try AVAudioFile(forReading: url)
        let fileFormat = file.processingFormat
        guard let mono = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: fileFormat.sampleRate, channels: 1, interleaved: false) else { throw CaptureError("Bad file format") }
        let chunkFrames = AVAudioFrameCount(fileFormat.sampleRate / 10) // 100 ms
        let queue = DispatchQueue(label: "meeting-capture.file")
        let timer = DispatchSource.makeTimerSource(queue: queue)
        timer.schedule(deadline: .now(), repeating: .milliseconds(100), leeway: .milliseconds(5))
        timer.setEventHandler { [weak self] in
            guard let self else { return }
            guard let chunk = AVAudioPCMBuffer(pcmFormat: fileFormat, frameCapacity: chunkFrames), (try? file.read(into: chunk, frameCount: chunkFrames)) != nil, chunk.frameLength > 0 else {
                self.timer?.cancel()
                self.timer = nil
                self.onFinished?()
                return
            }
            guard let out = AVAudioPCMBuffer(pcmFormat: mono, frameCapacity: chunk.frameLength), let src = chunk.floatChannelData, let dst = out.floatChannelData else { return }
            out.frameLength = chunk.frameLength
            let channels = Int(fileFormat.channelCount)
            for frame in 0..<Int(chunk.frameLength) {
                if let index = self.channelIndex, index < channels {
                    dst[0][frame] = src[index][frame]
                } else {
                    var sum: Float = 0
                    for c in 0..<channels { sum += src[c][frame] }
                    dst[0][frame] = sum / Float(channels)
                }
            }
            handler(out)
        }
        self.timer = timer
        timer.resume()
    }

    func stop() {
        timer?.cancel()
        timer = nil
    }
}
