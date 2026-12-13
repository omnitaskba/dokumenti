// swift-tools-version:5.9
import PackageDescription

let package = Package(
    name: "XMLViewer",
    platforms: [.macOS(.v13)],
    targets: [
        .executableTarget(name: "XMLViewer", path: "Sources/XMLViewer")
    ]
)
