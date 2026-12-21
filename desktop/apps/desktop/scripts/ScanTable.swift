import Foundation
import CoreGraphics
import ImageIO
import Vision

// This helper sees only a bounded raster of one explicitly selected PDF page.
// It returns a candidate for human review, with no inferred missing values.
private struct ScannedTable: Encodable {
    let rows: [[String]]
    let bounds: [Double]
    let preview: String
}

private struct ScanResult: Encodable {
    let completed: Bool
    let limited: Bool
    let tables: [ScannedTable]
}

private let mib = 1024 * 1024

private func input() throws -> Data {
    var data = Data()
    let stream = FileHandle.standardInput
    while data.count <= 8 * mib {
        guard let chunk = try stream.read(upToCount: min(mib, 8 * mib + 1 - data.count)), !chunk.isEmpty else {
            break
        }
        data.append(chunk)
    }
    return data
}

private func pageImage(_ data: Data) -> CGImage? {
    guard !data.isEmpty, data.count <= 8 * mib, data.starts(with: [137, 80, 78, 71, 13, 10, 26, 10]),
          let source = CGImageSourceCreateWithData(data as CFData, nil), CGImageSourceGetCount(source) == 1,
          let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
          let width = properties[kCGImagePropertyPixelWidth] as? Int,
          let height = properties[kCGImagePropertyPixelHeight] as? Int,
          (1...2600).contains(width), (1...2600).contains(height) else { return nil }
    return CGImageSourceCreateImageAtIndex(source, 0, nil)
}

private func preview(_ image: CGImage, bounds: CGRect) -> String? {
    let padded = bounds.insetBy(dx: -0.012, dy: -0.012).intersection(CGRect(x: 0, y: 0, width: 1, height: 1))
    let crop = CGRect(x: padded.minX * CGFloat(image.width), y: (1 - padded.maxY) * CGFloat(image.height),
                      width: padded.width * CGFloat(image.width), height: padded.height * CGFloat(image.height)).integral
    guard let clipped = image.cropping(to: crop), clipped.width > 0, clipped.height > 0 else { return nil }
    for edge in [1400, 1000] {
        let scale = min(1.0, Double(edge) / Double(max(clipped.width, clipped.height)))
        let width = max(1, Int(Double(clipped.width) * scale))
        let height = max(1, Int(Double(clipped.height) * scale))
        guard let canvas = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8,
                                     bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(),
                                     bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue) else { return nil }
        canvas.setFillColor(CGColor.white)
        canvas.fill(CGRect(x: 0, y: 0, width: width, height: height))
        canvas.interpolationQuality = .high
        canvas.draw(clipped, in: CGRect(x: 0, y: 0, width: width, height: height))
        guard let resized = canvas.makeImage() else { return nil }
        let bytes = NSMutableData()
        guard let destination = CGImageDestinationCreateWithData(bytes, "public.jpeg" as CFString, 1, nil) else { return nil }
        CGImageDestinationAddImage(destination, resized, [kCGImageDestinationLossyCompressionQuality: 0.82] as CFDictionary)
        if CGImageDestinationFinalize(destination), bytes.length <= 192 * 1024 {
            return bytes.base64EncodedString()
        }
    }
    return nil
}

@available(macOS 26.0, *)
private func candidate(_ table: DocumentObservation.Container.Table, image: CGImage) -> ScannedTable? {
    let rows = table.rows
    guard (2...60).contains(rows.count), let first = rows.first, (2...12).contains(first.count),
          rows.count * first.count <= 400, let anchor = first.first else { return nil }
    let rowBase = anchor.rowRange.lowerBound, columnBase = anchor.columnRange.lowerBound
    guard (0...1).contains(rowBase), (0...1).contains(columnBase) else { return nil }
    var result: [[String]] = []
    var total = 0
    var nonempty = 0
    for (r, row) in rows.enumerated() {
        guard row.count == first.count else { return nil }
        var cells: [String] = []
        for (c, cell) in row.enumerated() {
            guard cell.rowRange == (rowBase+r)...(rowBase+r),
                  cell.columnRange == (columnBase+c)...(columnBase+c) else { return nil }
            let text = cell.content.text.transcript.trimmingCharacters(in: .whitespacesAndNewlines)
            guard text.utf8.count <= 1024, text.unicodeScalars.allSatisfy({ scalar in
                !CharacterSet.controlCharacters.contains(scalar) || scalar.value == 9 || scalar.value == 10 || scalar.value == 13
            }) else { return nil }
            total += text.utf8.count
            guard total <= 32 * 1024 else { return nil }
            if !text.isEmpty { nonempty += 1 }
            cells.append(text)
        }
        result.append(cells)
    }
    guard nonempty >= max(4, rows.count) else { return nil }
    let bounds = table.boundingRegion.boundingBox.cgRect
    guard [bounds.minX, bounds.minY, bounds.width, bounds.height].allSatisfy({ $0.isFinite }),
          bounds.width > 0, bounds.height > 0, bounds.minX >= -0.002, bounds.minY >= -0.002,
          bounds.maxX <= 1.002, bounds.maxY <= 1.002 else { return nil }
    let clipped = bounds.intersection(CGRect(x: 0, y: 0, width: 1, height: 1))
    guard let imagePreview = preview(image, bounds: clipped) else { return nil }
    return ScannedTable(rows: result, bounds: [clipped.minX, clipped.minY, clipped.width, clipped.height].map(Double.init), preview: imagePreview)
}

@available(macOS 26.0, *)
private func recognize(_ image: CGImage) async throws -> ScanResult {
    var request = RecognizeDocumentsRequest()
    request.textRecognitionOptions.automaticallyDetectLanguage = true
    request.textRecognitionOptions.useLanguageCorrection = false
    request.textRecognitionOptions.maximumCandidateCount = 1
    request.barcodeDetectionOptions.enabled = false
    let documents = try await request.perform(on: image)
    var tables: [ScannedTable] = []
    var limited = false
    for document in documents {
        for table in document.document.tables {
            if let verifiedShape = candidate(table,image:image) {
                tables.append(verifiedShape)
            } else {
                limited = true
            }
            if tables.count == 3 { return ScanResult(completed: true, limited: true, tables: tables) }
        }
    }
    return ScanResult(completed: true, limited: limited, tables: tables)
}

@main
struct ScanTable {
    static func main() async {
        do {
            let data = try input()
            var result = ScanResult(completed: false, limited: false, tables: [])
            if #available(macOS 26.0, *), let image = pageImage(data) {
                result = try await recognize(image)
            }
            let output = try JSONEncoder().encode(result)
            FileHandle.standardOutput.write(output)
        } catch {
            FileHandle.standardOutput.write(Data("{\"completed\":false,\"limited\":false,\"tables\":[]}".utf8))
        }
    }
}
