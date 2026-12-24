// swift-tools-version:5.9
// The node runtime as a Swift package (design docs/design/unify-u1-stage3.md D8): an app that links FractonicaNodeCore
// can be a device of the fleet. The C interface is firmware/components/fr_embed/include/fr_node.h, the guide that
// folder's README.md. The sources are the set firmware/components/fr_posix/fractonica-posix.cmake names, plus fr_embed:
// keep the two lists the same. `node tools/host-test.mjs` builds this on a Mac and runs the example against a hub.
import PackageDescription

let c = "components"
let cjson = "test/host/third_party/cjson"

let package = Package(
    name: "FractonicaNode",
    platforms: [.iOS(.v15), .macOS(.v14)],
    products: [
        .library(name: "FractonicaNodeCore", targets: ["FractonicaNodeCore"])
    ],
    targets: [
        .target(
            name: "FractonicaNodeCore",
            path: "firmware",
            // Folders that hold nothing of this target, so SwiftPM neither walks nor reports them.
            exclude: ["apps", "config", "partitions", "profiles", "\(c)/fr_embed/example"],
            sources: [
                "\(c)/fr_proto/src", "\(c)/fr_proto/gen", "\(c)/fr_caps/src", "\(c)/fr_caps/gen",
                "\(c)/fr_core/src/services", "\(c)/fr_core/src/display", "\(c)/fr_core/src/audio",
                "\(c)/fr_core/src/stream", "\(c)/fr_core/src/host", "\(c)/fr_core/src/time",
                "\(c)/fr_net/src/core", "\(c)/fr_ota/src/http", "\(c)/fr_posix/src", "\(c)/fr_embed/src",
                "\(cjson)/cJSON.c",
            ],
            publicHeadersPath: "\(c)/fr_embed/include",
            cSettings: [.headerSearchPath(cjson)],
            cxxSettings: [
                .headerSearchPath("\(c)/fr_proto/include"), .headerSearchPath("\(c)/fr_proto/gen"),
                .headerSearchPath("\(c)/fr_caps/include"), .headerSearchPath("\(c)/fr_caps/gen"),
                .headerSearchPath("\(c)/fr_core/include"), .headerSearchPath("\(c)/fr_net/include"),
                .headerSearchPath("\(c)/fr_ota/include"), .headerSearchPath("\(c)/fr_posix/include"),
                .headerSearchPath(cjson),
            ]
        ),
        // A Swift program that pairs with a hub and is a device of its fleet.
        .executableTarget(
            name: "fr-embed-example",
            dependencies: ["FractonicaNodeCore"],
            path: "firmware/components/fr_embed/example"
        ),
    ],
    cxxLanguageStandard: .cxx2b
)
