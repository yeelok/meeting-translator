import Foundation

/// What the web app wants the capture app to do (the reply to each heartbeat).
struct SessionControl: Decodable, Equatable {
    var sessionId: String?
    var active: Bool
    var paused: Bool
    /// Spoken language (speech recognition locale) per channel: "me", "others".
    var languages: [String: String]
    var vocabulary: [String]?
}

struct ChannelReport: Encodable {
    var device: String
    var level: Double
    var language: String
}

struct Heartbeat: Encodable {
    var source: String
    var channels: [String: ChannelReport]
    var status: String
    var error: String?
}

/// Talks to the Meeting Translator web app on this Mac.
actor ServerClient {
    let base: URL
    private let session: URLSession
    private var pendingPartial: [String: String] = [:]
    private var flushTask: Task<Void, Never>?
    private var sendChain: Task<Void, Never>?

    init(base: URL) {
        self.base = base
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = 5
        config.waitsForConnectivity = false
        session = URLSession(configuration: config)
    }

    private func post<T: Encodable>(_ path: String, _ body: T) async throws -> Data {
        var request = URLRequest(url: base.appending(path: path))
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "content-type")
        request.httpBody = try JSONEncoder().encode(body)
        let (data, _) = try await session.data(for: request)
        return data
    }

    func heartbeat(_ beat: Heartbeat) async throws -> SessionControl {
        let data = try await post("api/capture/heartbeat", beat)
        return try JSONDecoder().decode(SessionControl.self, from: data)
    }

    private struct TranscriptBody: Encodable {
        var sessionId: String?
        var channel: String
        var language: String
        var text: String
        var final: Bool
    }

    /// Sends in order. A partial is sent at most every 150 ms per channel (only the latest);
    /// a final drops that channel's waiting partial and goes out at once.
    func transcript(sessionId: String?, channel: String, language: String, text: String, final: Bool) {
        let body = TranscriptBody(sessionId: sessionId, channel: channel, language: language, text: text, final: final)
        if final {
            pendingPartial[channel] = nil
            enqueue(body)
            return
        }
        pendingPartial[channel] = text
        pendingMeta[channel] = (sessionId, language)
        if flushTask == nil {
            flushTask = Task {
                try? await Task.sleep(for: .milliseconds(150))
                self.flushPartials()
            }
        }
    }

    private var pendingMeta: [String: (String?, String)] = [:]

    private func flushPartials() {
        flushTask = nil
        let partials = pendingPartial
        pendingPartial = [:]
        for (channel, text) in partials.sorted(by: { $0.key < $1.key }) {
            let meta = pendingMeta[channel]
            enqueue(TranscriptBody(sessionId: meta?.0, channel: channel, language: meta?.1 ?? "", text: text, final: false))
        }
    }

    private func enqueue(_ body: TranscriptBody) {
        let previous = sendChain
        sendChain = Task {
            await previous?.value
            _ = try? await self.post("api/capture/transcript", body)
        }
    }

    /// Waits until everything queued so far is sent.
    func drain() async {
        flushTask?.cancel()
        flushPartials()
        await sendChain?.value
    }
}
