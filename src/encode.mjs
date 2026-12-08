// 프레임과 최종 오디오를 쇼츠 규격 MP4로 인코딩하는 모듈
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { frames } from './stage.mjs';
import { FPS } from './util.mjs';

// 오디오는 macOS AudioToolbox AAC(aac_at)로 굽는다. ffmpeg 기본 aac는 192k에서 치찰음 한 곳을 +3dB 넘게 부풀려 최대 음량 검사에 걸렸다(13편, -1.5 → +1.6dBTP).
export async function encode({ stage, duration, audio, output }) {
  const ffmpeg = spawn('ffmpeg', ['-y', '-v', 'error',
    '-f', 'image2pipe', '-framerate', String(FPS), '-c:v', 'mjpeg', '-i', '-', '-i', audio,
    '-vf', 'scale=in_range=full:in_color_matrix=bt601:out_range=tv:out_color_matrix=bt709,format=yuv420p',
    '-c:v', 'libx264', '-preset', 'medium', '-crf', '17', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv',
    '-c:a', 'aac_at', '-b:a', '192k', '-shortest', '-movflags', '+faststart', output], { stdio: ['pipe', 'ignore', 'pipe'] });
  let stderr = '';
  ffmpeg.stderr.on('data', (chunk) => { stderr += chunk; });
  ffmpeg.stdin.on('error', () => {}); // 실제 원인은 아래 종료 코드와 stderr로 보고한다.
  const closed = once(ffmpeg, 'close');
  try {
    for await (const frame of frames(stage, duration)) {
      if (ffmpeg.exitCode !== null) break;
      if (!ffmpeg.stdin.write(frame)) await Promise.race([once(ffmpeg.stdin, 'drain'), closed]);
    }
    ffmpeg.stdin.end();
  } catch (error) {
    ffmpeg.kill();
    throw error;
  }
  const [code] = await closed;
  if (code !== 0) throw new Error(`MP4 인코딩 실패 (코드 ${code})\n${stderr.slice(-2000)}`);
}
