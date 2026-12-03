// Loads the real Dock plug-in in this process and exercises its callback with
// a local NSDockTile subclass. It never registers an app or edits the user's
// Dock. This verifies rendering/lifecycle, not the system Dock's loading policy.
import AppKit
import Foundation

let size = 256
let limit = 0.012

func fail(_ message: String) -> Never {
    fputs("\(message)\n", stderr)
    exit(1)
}

final class ProbeDockTile: NSDockTile {
    private var view: NSView?
    private(set) var displays = 0
    override var size: NSSize { NSSize(width: 256, height: 256) }
    override var contentView: NSView? {
        get { view }
        set { view = newValue }
    }
    override func display() { displays += 1 }
}

func raster(_ proof: URL, _ draw: (CGContext) -> Void) -> [UInt8] {
    var bytes = [UInt8](repeating: 0, count: size * size * 4)
    bytes.withUnsafeMutableBytes { storage in
        guard let context = CGContext(data: storage.baseAddress, width: size, height: size,
            bitsPerComponent: 8, bytesPerRow: size * 4,
            space: CGColorSpace(name: CGColorSpace.sRGB)!,
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { fail("Cannot create sRGB context") }
        context.interpolationQuality = .high
        draw(context)
        guard let image = context.makeImage(),
            let png = NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:]) else {
            fail("Cannot encode native proof")
        }
        do { try png.write(to: proof) } catch { fail("Cannot write \(proof.path): \(error)") }
    }
    return bytes
}

func imagePixels(_ image: NSImage, proof: URL) -> [UInt8] {
    var proposed = CGRect(x: 0, y: 0, width: size, height: size)
    guard let source = image.cgImage(forProposedRect: &proposed, context: nil, hints: nil) else {
        fail("Image has no native raster representation")
    }
    return raster(proof) { $0.draw(source, in: CGRect(x: 0, y: 0, width: size, height: size)) }
}

func viewPixels(_ view: NSView, proof: URL) -> [UInt8] {
    guard view.bounds.width > 0, view.bounds.height > 0 else { fail("Plug-in content view is empty") }
    return raster(proof) { context in
        context.scaleBy(x: CGFloat(size) / view.bounds.width, y: CGFloat(size) / view.bounds.height)
        context.translateBy(x: -view.bounds.minX, y: -view.bounds.minY)
        let graphics = NSGraphicsContext(cgContext: context, flipped: view.isFlipped)
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = graphics
        view.displayIgnoringOpacity(view.bounds, in: graphics)
        NSGraphicsContext.restoreGraphicsState()
    }
}

func compare(_ actual: [UInt8], _ expected: [UInt8]) -> [String: Any] {
    var rgbaTotal = 0, alphaTotal = 0, alphaMax = 0, transparent = 0, cornerAlpha = 0
    var expectedTransparentAlpha = 0, expectedTransparentCount = 0
    for pixel in 0..<(size * size) {
        let offset = pixel * 4, a = Int(actual[offset + 3]), e = Int(expected[offset + 3])
        let alphaError = abs(a - e)
        alphaTotal += alphaError
        alphaMax = max(alphaMax, alphaError)
        for channel in 0..<4 { rgbaTotal += abs(Int(actual[offset + channel]) - Int(expected[offset + channel])) }
        if a <= 1 { transparent += 1 }
        if e <= 1 { expectedTransparentAlpha += a; expectedTransparentCount += 1 }
        let x = pixel % size, y = pixel / size
        if (x < 8 || x >= size - 8) && (y < 8 || y >= size - 8) { cornerAlpha = max(cornerAlpha, a) }
    }
    let rgbaMean = Double(rgbaTotal) / Double(actual.count) / 255
    let alphaMean = Double(alphaTotal) / Double(size * size) / 255
    let extraAlpha = expectedTransparentCount == 0 ? 255 : Double(expectedTransparentAlpha) / Double(expectedTransparentCount)
    return ["rgba_normalized_mean_error": rgbaMean,
        "alpha_normalized_mean_error": alphaMean, "alpha_max_error": alphaMax,
        "transparent_pixel_fraction": Double(transparent) / Double(size * size),
        "corner_alpha_max": cornerAlpha,
        "expected_transparent_region_alpha_mean": extraAlpha,
        "passed": rgbaMean < limit && alphaMean < limit && cornerAlpha <= 1 && extraAlpha < 5]
}

let arguments = Array(CommandLine.arguments.dropFirst())
guard arguments.count == 4, arguments[2] == "--output" else {
    fail("Usage: check-dock-plugin.swift plugin.docktileplugin expected.png --output /private/tmp/proof-directory")
}
guard Thread.isMainThread else { fail("Run the native checker on the main thread") }
let pluginURL = URL(fileURLWithPath: arguments[0]).standardizedFileURL
let output = URL(fileURLWithPath: arguments[3]).standardizedFileURL
guard output.path.hasPrefix("/private/tmp/") || output.path.hasPrefix("/tmp/") else {
    fail("Proof output must be a task-owned directory under /private/tmp")
}
do { try Foundation.FileManager().createDirectory(at: output, withIntermediateDirectories: true) }
catch { fail("Cannot create proof directory: \(error)") }
guard let expectedImage = NSImage(contentsOfFile: arguments[1]) else { fail("Cannot load expected PNG") }
let expected = imagePixels(expectedImage, proof: output.appendingPathComponent("expected.png"))
guard let bundle = Bundle(url: pluginURL), bundle.load(),
    let principal = bundle.principalClass as? NSObject.Type else { fail("Cannot load plug-in principal class") }
guard let plugin = principal.init() as? NSDockTilePlugIn else { fail("Principal class does not implement NSDockTilePlugIn") }
let tile = ProbeDockTile()
var comparisons = [[String: Any]]()
plugin.setDockTile(nil)
for pass in 0..<2 {
    plugin.setDockTile(tile)
    guard let view = tile.contentView as? NSImageView, let image = view.image else {
        fail("Plug-in did not supply an NSImageView with artwork")
    }
    guard tile.displays == pass + 1 else { fail("Plug-in must draw once per attachment") }
    let imageResult = compare(imagePixels(image, proof: output.appendingPathComponent("image-\(pass).png")), expected)
    let viewResult = compare(viewPixels(view, proof: output.appendingPathComponent("view-\(pass).png")), expected)
    comparisons.append(["attachment": pass + 1, "image": imageResult, "view": viewResult])
    plugin.setDockTile(nil)
    guard tile.displays == pass + 1 else { fail("Detaching must not redraw an invalid Dock tile") }
    // A detached tile belongs to the system and may retain the last static
    // content. Clear the fake host's reference before the next attachment.
    tile.contentView = nil
}
// The system may discard an invalid tile immediately. Detachment must release
// the plug-in's reference rather than retaining dead host objects indefinitely.
weak var detachedTile: ProbeDockTile?
autoreleasepool {
    let temporary = ProbeDockTile()
    detachedTile = temporary
    plugin.setDockTile(temporary)
    plugin.setDockTile(nil)
    plugin.setDockTile(nil)
}
guard detachedTile == nil else { fail("Plug-in retained its detached Dock tile") }
let passed = comparisons.allSatisfy {
    ($0["image"] as? [String: Any])?["passed"] as? Bool == true
        && ($0["view"] as? [String: Any])?["passed"] as? Bool == true
}
let result: [String: Any] = ["plugin": pluginURL.path,
    "principal_class": NSStringFromClass(principal), "expected": arguments[1],
    "normalization": "256x256 premultiplied RGBA sRGB", "rgba_mean_limit": limit,
    "attach_detach_cycles": 3, "rendered_attachments": 2,
    "detached_tile_released": true, "draw_calls_on_rendered_tile": tile.displays, "passed": passed,
    "scope": "Real plug-in loaded into a local host with a fake Dock tile. No global Dock registration; system plug-in discovery/loading is not verified.",
    "comparisons": comparisons]
let json = try! JSONSerialization.data(withJSONObject: result, options: [.sortedKeys])
print(String(data: json, encoding: .utf8)!)
exit(passed ? 0 : 1)
