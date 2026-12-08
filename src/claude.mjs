// 구독으로 로그인된 Claude Code CLI만 호출하고 추가 과금을 막는 클라이언트
import { spawn } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { log, run } from './util.mjs';

const TIMEOUT_MS = 40 * 60 * 1000;

/** API 키와 상위 세션 변수를 지워 항상 구독 로그인으로 동작하게 한다. */
export function subscriptionEnv(source = process.env) {
  return Object.fromEntries(Object.entries(source).filter(([key]) =>
    key === 'CLAUDE_CODE_OAUTH_TOKEN' || !/^(ANTHROPIC_|CLAUDE_CODE_|CLAUDECODE$|CLAUDE_EFFORT$|CLAUDE_PID$|AWS_BEARER_TOKEN_BEDROCK$)/.test(key)));
}

/** 스트림 이벤트가 추가 과금을 뜻하면 이유를, 아니면 null을 돌려준다. */
export function billingProblem(event) {
  if (event.type === 'system' && event.subtype === 'init' && event.apiKeySource && event.apiKeySource !== 'none')
    return `API 키로 실행됨 (${event.apiKeySource})`;
  if (event.type === 'rate_limit_event' && event.rate_limit_info?.isUsingOverage) return '구독 한도를 넘어 추가 사용량이 쓰이기 시작함';
  return null;
}

export async function assertSubscription() {
  const { stdout } = await run('claude', ['auth', 'status'], { env: subscriptionEnv() });
  const status = JSON.parse(stdout);
  if (!status.loggedIn || status.authMethod !== 'claude.ai' || status.apiProvider !== 'firstParty' || !status.subscriptionType)
    throw new Error('Claude 구독 로그인이 필요합니다. `claude auth login`으로 로그인해 주세요. API 키 과금을 막기 위해 멈춥니다.');
  return status.subscriptionType;
}

export class Claude {
  constructor({ model, logFile, calls = [], overage = false }) {
    this.model = model;
    this.logFile = logFile;
    this.calls = [...calls];
    this.overage = overage; // 한 번이라도 추가 과금 신호가 오면 이어서 만들어도 기록에 남긴다.
  }

  /** schema를 주면 구조화된 결과를, 아니면 마지막 텍스트를 data로 돌려준다. */
  async ask({ label, prompt, system, tools = [], schema, cwd, resume, effort = 'high', canEdit = false }) {
    log(`Claude 시작: ${label}`);
    const started = Date.now();
    const args = ['-p', '--safe-mode', '--model', this.model, '--effort', effort, '--output-format', 'stream-json', '--verbose',
      '--system-prompt', system, '--tools', tools.join(','), '--permission-mode', canEdit ? 'acceptEdits' : 'dontAsk'];
    if (tools.length && !canEdit) args.push('--allowedTools', tools.join(','));
    if (schema) args.push('--json-schema', JSON.stringify(schema));
    if (resume) args.push('--resume', resume);
    const result = await this.#stream(args, prompt, cwd);
    const seconds = Math.round((Date.now() - started) / 1000);
    this.calls.push({ label, seconds, turns: result.num_turns, models: Object.keys(result.modelUsage ?? {}) });
    log(`Claude 완료: ${label} (${seconds}초)`);
    if (schema && !result.structured_output) throw new Error(`${label}: 구조화된 결과가 없습니다. ${this.logFile}을 확인해 주세요.`);
    return { data: schema ? result.structured_output : result.result, session: result.session_id };
  }

  #stream(args, prompt, cwd) {
    return new Promise((resolve, reject) => {
      const child = spawn('claude', args, { cwd, env: subscriptionEnv(), stdio: ['pipe', 'pipe', 'pipe'] });
      const killChild = () => child.kill('SIGTERM'); // 프로그램을 끄면 Claude도 함께 멈춰 구독 사용량을 쓰지 않게 한다.
      process.once('exit', killChild);
      let result;
      let stderr = '';
      const stop = (reason) => { child.kill('SIGTERM'); reject(new Error(reason)); };
      const timer = setTimeout(() => stop('Claude 응답 제한 시간(40분)을 넘겼습니다.'), TIMEOUT_MS);
      child.stderr.on('data', (chunk) => { stderr += chunk; });
      child.on('error', reject);
      child.stdin.on('error', () => {});
      createInterface({ input: child.stdout }).on('line', (line) => {
        appendFileSync(this.logFile, `${line}\n`);
        let event;
        try { event = JSON.parse(line); } catch { return; } // 원문은 로그에 남아 있다.
        const problem = billingProblem(event);
        if (problem) this.overage = true;
        if (problem) stop(`추가 비용을 막기 위해 멈췄습니다: ${problem}`);
        if (event.type === 'result') result = event;
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        process.off('exit', killChild);
        if (result && !result.is_error) resolve(result);
        else reject(new Error(`Claude 호출 실패 (코드 ${code}): ${result?.result ?? result?.subtype ?? stderr.slice(-1500)}`));
      });
      child.stdin.end(prompt);
    });
  }
}
