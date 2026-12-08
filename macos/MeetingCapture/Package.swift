// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "MeetingCapture",
    platforms: [.macOS("26.0")],
    targets: [
        .executableTarget(
            name: "MeetingCapture",
            path: "Sources/MeetingCapture",
            swiftSettings: [.swiftLanguageMode(.v5)],
            linkerSettings: [
                .linkedFramework("CoreAudio"),
                .linkedFramework("AVFoundation"),
                .linkedFramework("Speech"),
                .linkedFramework("AudioToolbox"),
            ]
        ),
    ]
)
