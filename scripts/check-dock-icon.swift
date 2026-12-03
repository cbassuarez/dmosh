// Normalize AppKit TIFF (including float/display-space reps) and source PNGs
// through the same sRGB CGContext before comparing actual native icon pixels.
import AppKit
import Foundation

let size = 256

func fail(_ message: String) -> Never {
    fputs("\(message)\n", stderr)
    exit(1)
}

func load(_ path: String) -> NSImage {
    guard let image = NSImage(contentsOfFile: path) else { fail("Cannot load \(path)") }
    return image
}

func pixels(_ image: NSImage, proof: URL? = nil) -> [UInt8] {
    var proposed = CGRect(x: 0, y: 0, width: 256, height: 256)
    guard let source = image.cgImage(forProposedRect: &proposed, context: nil, hints: nil) else {
        fail("No native raster representation")
    }
    var bytes = [UInt8](repeating: 0, count: size * size * 4)
    bytes.withUnsafeMutableBytes { storage in
        let context = CGContext(data: storage.baseAddress, width: size, height: size,
            bitsPerComponent: 8, bytesPerRow: size * 4,
            space: CGColorSpace(name: CGColorSpace.sRGB)!,
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
        context.interpolationQuality = .high
        context.draw(source, in: CGRect(x: 0, y: 0, width: size, height: size))
        if let proof {
            guard let normalized = context.makeImage(),
                let png = NSBitmapImageRep(cgImage: normalized).representation(using: .png, properties: [:]) else {
                fail("Cannot encode normalized PNG")
            }
            do { try png.write(to: proof) } catch { fail("Cannot write \(proof.path): \(error)") }
        }
    }
    return bytes
}

func coverage(_ bytes: [UInt8]) -> [String: Any] {
    var transparent = 0, alphaMax = 0, alphaTotal = 0, corners = [Int]()
    for y in 0..<size {
        for x in 0..<size {
            let alpha = Int(bytes[(y * size + x) * 4 + 3])
            alphaMax = max(alphaMax, alpha)
            alphaTotal += alpha
            if alpha <= 1 { transparent += 1 }
            // Eight-pixel corner patches detect a background without treating
            // antialiasing around the flower itself as an opaque canvas.
            if (x < 8 || x >= size - 8) && (y < 8 || y >= size - 8) { corners.append(alpha) }
        }
    }
    return ["alpha_max": alphaMax, "alpha_mean": Double(alphaTotal) / Double(size * size),
        "transparent_pixel_fraction": Double(transparent) / Double(size * size),
        "corner_alpha_max": corners.max()!,
        "corner_alpha_mean": Double(corners.reduce(0, +)) / Double(corners.count)]
}

func compare(_ actual: [UInt8], _ expected: [UInt8]) -> [String: Any] {
    var errors = [Int](), alphaMax = 0, alphaTotal = 0, rgbaTotal = 0
    var transparentAlphaTotal = 0, transparentCount = 0
    for offset in stride(from: 0, to: actual.count, by: 4) {
        let alphaError = abs(Int(actual[offset + 3]) - Int(expected[offset + 3]))
        alphaMax = max(alphaMax, alphaError)
        alphaTotal += alphaError
        for channel in 0..<4 { rgbaTotal += abs(Int(actual[offset + channel]) - Int(expected[offset + channel])) }
        if expected[offset + 3] <= 1 {
            transparentCount += 1
            transparentAlphaTotal += Int(actual[offset + 3])
        }
        if actual[offset + 3] > 250 && expected[offset + 3] > 250 {
            for channel in 0..<3 { errors.append(abs(Int(actual[offset + channel]) - Int(expected[offset + channel]))) }
        }
    }
    errors.sort()
    let actualCoverage = coverage(actual), expectedCoverage = coverage(expected)
    let rgbaMean = Double(rgbaTotal) / Double(actual.count) / 255.0
    let opaqueCorners = (expectedCoverage["corner_alpha_max"] as! Int) <= 1
        && (actualCoverage["corner_alpha_max"] as! Int) >= 250
    // A 0.012 normalized premultiplied-RGBA mean allows small differences in
    // AppKit's resampling/shadow edges while rejecting a material added plate.
    return ["rgba_normalized_mean_error": rgbaMean,
        "alpha_max_error": alphaMax,
        "alpha_mean_error": Double(alphaTotal) / Double(size * size),
        "alpha_normalized_mean_error": Double(alphaTotal) / Double(size * size) / 255.0,
        "opaque_rgb_mean_error": errors.isEmpty ? NSNull() : Double(errors.reduce(0, +)) / Double(errors.count),
        "opaque_rgb_p95_error": errors.isEmpty ? NSNull() : errors[Int(Double(errors.count - 1) * 0.95)],
        "expected_transparent_region_alpha_mean": transparentCount == 0 ? NSNull() : Double(transparentAlphaTotal) / Double(transparentCount),
        "actual_coverage": actualCoverage, "expected_coverage": expectedCoverage,
        "unexpected_opaque_corners": opaqueCorners,
        "passed": rgbaMean < 0.012 && !opaqueCorners]
}

func emit(_ value: Any) {
    let output = try! JSONSerialization.data(withJSONObject: value, options: [.sortedKeys])
    print(String(data: output, encoding: .utf8)!)
}

let arguments = Array(CommandLine.arguments.dropFirst())
let usage = "Usage: check-dock-icon.swift actual expected [actual expected ...]\n       check-dock-icon.swift --bundle bundle.app expected.png [--output directory]"
if arguments.first == "--bundle" {
    guard arguments.count == 3 || (arguments.count == 5 && arguments[3] == "--output") else { fail(usage) }
    let bundle = URL(fileURLWithPath: arguments[1]).standardizedFileURL
    let plistURL = bundle.appendingPathComponent("Contents/Info.plist")
    guard let data = try? Data(contentsOf: plistURL),
        let plist = (try? PropertyListSerialization.propertyList(from: data, format: nil)) as? [String: Any],
        let file = plist["CFBundleIconFile"] as? String, !file.isEmpty else { fail("Missing CFBundleIconFile in \(plistURL.path)") }
    if let name = plist["CFBundleIconName"], (name as? String) != "" {
        fail("Unexpected CFBundleIconName overrides ICNS identity: \(name)")
    }
    guard URL(fileURLWithPath: file).lastPathComponent == file else { fail("CFBundleIconFile must name a Resources file") }
    let iconFile = (file as NSString).pathExtension.isEmpty ? file + ".icns" : file
    let resource = bundle.appendingPathComponent("Contents/Resources/\(iconFile)")
    let files = Foundation.FileManager()
    guard files.fileExists(atPath: resource.path) else { fail("Missing packaged icon: \(resource.path)") }
    let output = arguments.count == 5 ? URL(fileURLWithPath: arguments[4]).standardizedFileURL : nil
    if let output {
        do { try files.createDirectory(at: output, withIntermediateDirectories: true) }
        catch { fail("Cannot create proof directory: \(error)") }
    }
    let expected = pixels(load(arguments[2]), proof: output?.appendingPathComponent("expected.png"))
    let images = [("packaged", load(resource.path)), ("system", NSWorkspace.shared.icon(forFile: bundle.path))]
    var results = [[String: Any]]()
    for (label, image) in images {
        var result = compare(pixels(image, proof: output?.appendingPathComponent("\(label).png")), expected)
        result["image"] = label
        results.append(result)
    }
    let passed = results.allSatisfy { $0["passed"] as? Bool == true }
    emit(["bundle": bundle.path, "icon_file": iconFile, "expected": arguments[2],
        "normalization": "256x256 premultiplied RGBA sRGB", "rgba_mean_limit": 0.012,
        "packaged_passed": results[0]["passed"]!, "system_matches_expected": results[1]["passed"]!,
        "system_scope": "Diagnostic NSWorkspace file icon; does not inspect running Dock content or Dock tile plug-ins.",
        "passed": passed, "results": results])
    exit(passed ? 0 : 1)
}
guard !arguments.isEmpty && arguments.count % 2 == 0 && !arguments.contains(where: { $0.hasPrefix("--") }) else { fail(usage) }
var results = [[String: Any]]()
for index in stride(from: 0, to: arguments.count, by: 2) {
    let actualPath = arguments[index], expectedPath = arguments[index + 1]
    let proof = actualPath.hasSuffix(".tiff") ? URL(fileURLWithPath: actualPath + ".srgb.png") : nil
    var result = compare(pixels(load(actualPath), proof: proof), pixels(load(expectedPath)))
    result["actual"] = actualPath
    result["expected"] = expectedPath
    results.append(result)
}
emit(results)
