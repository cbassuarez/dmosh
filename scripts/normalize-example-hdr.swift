// Apple AVFoundation handles the HDR -> SDR tone map before 8-bit encoding.
// https://developer.apple.com/av-foundation/Incorporating-HDR-video-with-Dolby-Vision-into-your-apps.pdf
// Usage: swift scripts/normalize-example-hdr.swift input.MOV output.mp4
import Foundation
import AVFoundation

guard CommandLine.arguments.count == 3 else {
    fatalError("Usage: normalize-example-hdr.swift input.MOV output.mp4")
}
let input = URL(fileURLWithPath: CommandLine.arguments[1])
let output = URL(fileURLWithPath: CommandLine.arguments[2])
guard !FileManager.default.fileExists(atPath: output.path) else {
    fatalError("Output already exists; choose a new destination.")
}
let asset = AVURLAsset(url: input)
guard let exporter = AVAssetExportSession(asset: asset, presetName: AVAssetExportPreset960x540) else {
    fatalError("Cannot create H.264 SDR exporter.")
}
let composition = AVMutableVideoComposition(propertiesOf: asset)
composition.colorPrimaries = AVVideoColorPrimaries_ITU_R_709_2
composition.colorTransferFunction = AVVideoTransferFunction_ITU_R_709_2
composition.colorYCbCrMatrix = AVVideoYCbCrMatrix_ITU_R_709_2
exporter.videoComposition = composition
exporter.shouldOptimizeForNetworkUse = true
try await exporter.export(to: output, as: .mp4)
print(output.path)
