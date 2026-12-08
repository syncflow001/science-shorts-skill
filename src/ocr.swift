// 완성본에서 뽑은 프레임의 글자를 macOS Vision으로 읽는 검사 도구
// 사용법: ocr <이미지...>  → [["읽은 줄", ...], ...]
import AppKit
import Vision

let output: [[String]] = CommandLine.arguments.dropFirst().map { path in
  guard let image = NSImage(contentsOfFile: path)?.cgImage(forProposedRect: nil, context: nil, hints: nil) else { return [] }
  let request = VNRecognizeTextRequest()
  request.recognitionLanguages = ["ko-KR"]
  request.recognitionLevel = .accurate
  request.usesLanguageCorrection = false
  try? VNImageRequestHandler(cgImage: image).perform([request])
  return (request.results ?? [])
    .sorted { $0.boundingBox.midY > $1.boundingBox.midY }
    .compactMap { $0.topCandidates(1).first?.string }
}
FileHandle.standardOutput.write(try! JSONSerialization.data(withJSONObject: output))
