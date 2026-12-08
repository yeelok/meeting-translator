import AVFoundation

/// Reads an audio file as a sequence of buffers (used by --transcribe).
final class AVAudioFileReader {
    private let file: AVAudioFile
    init(url: URL) throws { file = try AVAudioFile(forReading: url) }
    func next() -> AVAudioPCMBuffer? {
        guard let buffer = AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: 4096),
              (try? file.read(into: buffer)) != nil, buffer.frameLength > 0 else { return nil }
        return buffer
    }
}
