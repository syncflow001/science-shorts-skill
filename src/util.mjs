// 외부 프로그램 실행, 경로, 로그에 쓰는 공통 함수 모음
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const W = 1080;
export const H = 1920;
export const FPS = 30;

export const log = (message) => console.log(`[${new Date().toTimeString().slice(0, 8)}] ${message}`);

/** 명령을 실행해 { stdout(Buffer), stderr(string) }를 돌려준다. 실패하면 실제 오류 출력을 담아 던진다. */
export function run(command, args, { input, env, cwd } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { env, cwd, stdio: ['pipe', 'pipe', 'pipe'] });
    const out = [];
    const err = [];
    child.stdout.on('data', (chunk) => out.push(chunk));
    child.stderr.on('data', (chunk) => err.push(chunk));
    child.on('error', reject);
    child.stdin.on('error', () => {}); // 자식이 먼저 끝나면 EPIPE가 난다. 실제 원인은 종료 코드로 보고한다.
    child.on('close', (code) => {
      const stderr = Buffer.concat(err).toString();
      if (code === 0) resolve({ stdout: Buffer.concat(out), stderr });
      else reject(new Error(`${path.basename(command)} 실패 (코드 ${code})\n${stderr.slice(-2000)}`));
    });
    child.stdin.end(input ?? '');
  });
}

/** Swift 도구를 처음 쓸 때(또는 소스가 바뀌었을 때) 컴파일해 실행 파일 경로를 돌려준다. */
export async function swiftTool(name) {
  const source = path.join(ROOT, 'src', `${name}.swift`);
  const binary = path.join(ROOT, '.cache', name);
  if (!existsSync(binary) || statSync(binary).mtimeMs < statSync(source).mtimeMs) {
    mkdirSync(path.dirname(binary), { recursive: true });
    await run('swiftc', ['-O', source, '-o', binary]);
  }
  return binary;
}
