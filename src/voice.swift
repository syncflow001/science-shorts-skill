// macOS Yuna 음성으로 문장을 합성하고 단어별 시작 시각을 JSON으로 내보내는 도구
// 사용법: voice <rate> <출력폴더> < 문장배열.json
import AVFoundation

func fail(_ message: String) -> Never {
  FileHandle.standardError.write((message + "\n").data(using: .utf8)!)
  exit(1)
}

guard CommandLine.arguments.count == 3, let rate = Float(CommandLine.arguments[1]) else { fail("usage: voice <rate> <outDir> < texts.json") }
let outDir = URL(fileURLWithPath: CommandLine.arguments[2])
guard let texts = try? JSONDecoder().decode([String].self, from: FileHandle.standardInput.readDataToEndOfFile()) else { fail("문장 배열 JSON을 읽지 못했습니다.") }
// 같은 이름의 음성이 여러 개면 설치된 것 중 음질이 가장 좋은 것을 고른다.
guard let voice = AVSpeechSynthesisVoice.speechVoices()
  .filter({ $0.language == "ko-KR" && $0.name.contains("Yuna") })
  .max(by: { $0.quality.rawValue < $1.quality.rawValue })
else { fail("한국어 Yuna 음성이 없습니다. 시스템 설정 > 손쉬운 사용 > 읽기 및 말하기에서 설치해 주세요.") }

var results: [[String: Any]] = []
for (index, text) in texts.enumerated() {
  let utterance = AVSpeechUtterance(string: text)
  utterance.voice = voice
  utterance.rate = rate
  let synthesizer = AVSpeechSynthesizer()
  let source = text as NSString
  var pcm = Data()
  var sampleRate = 0.0
  var markers: [(Int, NSRange)] = []
  var done = false
  synthesizer.write(utterance, toBufferCallback: { buffer in
    guard let part = buffer as? AVAudioPCMBuffer else { return }
    if part.frameLength == 0 { done = true; return }
    guard let channel = part.floatChannelData else { fail("Float32가 아닌 음성 형식입니다.") }
    sampleRate = part.format.sampleRate
    pcm.append(Data(bytes: channel[0], count: Int(part.frameLength) * 4))
  }, toMarkerCallback: { list in
    for marker in list where marker.mark == .word { markers.append((Int(marker.byteSampleOffset), marker.textRange)) }
  })
  let deadline = Date().addingTimeInterval(30)
  while !done && Date() < deadline { RunLoop.main.run(until: Date().addingTimeInterval(0.01)) }
  if !done || pcm.isEmpty { fail("음성 합성 실패: \(text)") }
  let file = outDir.appendingPathComponent("line-\(index).f32")
  do { try pcm.write(to: file) } catch { fail("음성 저장 실패: \(error)") }
  results.append([
    "file": file.path, "sampleRate": sampleRate,
    "words": markers.map { ["text": source.substring(with: $0.1), "index": $0.1.location, "time": Double($0.0) / 4 / sampleRate] },
  ])
}
let output: [String: Any] = ["voice": voice.identifier, "lines": results]
FileHandle.standardOutput.write(try! JSONSerialization.data(withJSONObject: output))
