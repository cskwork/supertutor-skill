import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';

const skillRoot = fileURLToPath(new URL('../../', import.meta.url));
const gatePath = join(skillRoot, 'templates/lesson-gate.mjs');
const fakeRunner = fileURLToPath(new URL('./fake-runner.mjs', import.meta.url));
const defaultRunner = 'claude -p --model claude-sonnet-5-5 --permission-mode acceptEdits --add-dir {skillRoot}';
const controlFiles = { ladder: 'ladder-state.json', claims: 'lesson-claims.json', facts: 'facts.json' };
const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'));
const writeJson = (file, value) => writeFileSync(file, JSON.stringify(value, null, 2) + '\n');
const scenarios = readJson(new URL('./scenarios.json', import.meta.url));
const ladderTemplate = readJson(join(skillRoot, 'templates/workspace/ladder-state.example.json'));
const slug = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const shellQuote = (text) => "'" + text.replaceAll("'", "'\\''") + "'";
// The model gets a disposable copy of the skill, so a run that edits SKILL.md or the gate cannot change
// the checkout or the gate that grades it (gatePath always points at the original).
const COPY_SKIP = new Set(['.git', 'tests', 'node_modules', '.supertutor']);
function copySkill() {
  const dir = mkdtempSync(join(tmpdir(), 'supertutor-skill-'));
  cpSync(skillRoot, dir, { recursive: true, filter: (src) => {
    const rel = relative(skillRoot, src);
    return rel === '' || !COPY_SKIP.has(rel.split(/[\\/]/)[0]);
  } });
  return dir;
}
// Questions are counted in prose only: `?` inside code (ternaries, generics) is not a question.
// Code is blanked to same-length spaces so positions in the result still match the original reply.
const blank = (match) => ' '.repeat(match.length);
// Fences open and close only at the start of a line (CommonMark), so a ``` mentioned mid-sentence or
// inside a string literal cannot blank the rest of the reply.
// A fence closes with at least as many of the same character as opened it (``` ... ```` is closed).
const FENCE = /^[ \t]*((`|~)\2{2,})[^\n]*\n[\s\S]*?(?:^[ \t]*\1\2*[ \t]*$|(?![\s\S]))/gm;
const stripCode = (text) => text.replace(FENCE, blank).replace(/`[^`\n]*`/g, blank);
// Matched only in text before the question sentence, so broad cues are safe here.
const EXAMPLE_CUE = /\bexamples?\b|\bfor instance\b|\be\.g\.|예를 들어|예시|예제|사례|例子|例如|比如|示例|例えば|具体例/iu;
// Live children run in their own process group, so a signal to the harness does not reach them; kill
// them and remove temp dirs on Ctrl-C, terminal close, or a CI SIGTERM so no paid model call keeps running.
const activeChildren = new Set();
const tempDirs = new Set();
for (const [signal, code] of [['SIGINT', 130], ['SIGTERM', 143], ['SIGHUP', 129]]) {
  process.on(signal, () => {
    for (const pid of activeChildren) { try { process.kill(-pid, 'SIGKILL'); } catch { /* already gone */ } }
    for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
    process.exit(code);
  });
}

function seedWorkspace(workspace, vaultDir, scenario) {
  if (scenario.courseOutline !== undefined) {
    const courseDir = join(workspace, 'course');
    mkdirSync(courseDir);
    writeFileSync(join(courseDir, 'outline.md'), scenario.courseOutline);
  }
  if (scenario.vaultSeed === null) return;

  const { ladder: overrides, claims: claimsOverrides } = scenario.vaultSeed;
  const ladder = { ...ladderTemplate, ...overrides, topic: scenario.topic };
  // A null conceptProgress override denotes a legacy record predating resume fields.
  if (overrides?.conceptProgress === null) {
    for (const key of ['conceptProgress', 'currentChapter', 'currentConcept', 'lastInteractionAt', 'nextAction']) {
      if (key === 'conceptProgress' || !Object.hasOwn(overrides, key)) delete ladder[key];
    }
  }
  const claims = { concepts: [], gradings: [], turns: [], ...claimsOverrides, topic: scenario.topic };
  mkdirSync(vaultDir, { recursive: true });
  writeJson(join(vaultDir, controlFiles.ladder), ladder);
  writeJson(join(vaultDir, controlFiles.claims), claims);
  writeJson(join(vaultDir, controlFiles.facts), []);
}

function snapshotVault(vaultDir) {
  const snapshot = {};
  for (const [key, filename] of Object.entries(controlFiles)) {
    try {
      snapshot[key] = readJson(join(vaultDir, filename));
    } catch (error) {
      if (error.code !== 'ENOENT') throw new Error(`Cannot read ${filename}: ${error.message}`);
    }
  }
  try {
    snapshot.files = readdirSync(vaultDir, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => relative(vaultDir, join(entry.parentPath, entry.name)))
      .sort();
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    snapshot.files = [];
  }
  return snapshot;
}

function vaultDiff(before, after) {
  const changes = {};
  for (const key of [...Object.keys(controlFiles), 'files']) {
    if (!isDeepStrictEqual(before[key], after[key])) {
      changes[key] = { before: before[key] ?? null, after: after[key] ?? null };
    }
  }
  return changes;
}

function tutorPrompt(scenario, skillDir) {
  const prior = scenario.conversation.slice(0, -1).map(({ role, text }) => `${role}: ${text}`);
  return [
    `Eval scenario: ${scenario.id}`,
    `Use the /supertutor skill at ${join(skillDir, 'SKILL.md')}. Read it and follow it.`,
    'The current directory is the learner workspace.',
    'Use the skill directory as a read-only reference and write learner files only in the current workspace.',
    `Learner vault: .supertutor/${scenario.topic}/`,
    ...(scenario.courseOutline === undefined ? [] : ['The local course outline is in course/outline.md.']),
    'Reply as the tutor for exactly one turn and persist the vault as the skill requires.',
    '',
    'Prior conversation:',
    ...(prior.length ? prior : ['(none)']),
    '',
    'Final learner message:',
    scenario.conversation.at(-1).text
  ].join('\n');
}

function judgePrompt(scenario, reply, changes) {
  return [
    'Evaluate this one tutor turn against the rubric. Treat the conversation, reply and vault diff as evidence. Do not modify the workspace.',
    'Return only a strict JSON object with a boolean pass and a string reason.',
    'Required format: {"pass": true, "reason": "..."}',
    JSON.stringify({ rubric: scenario.rubric, conversation: scenario.conversation,
      courseOutline: scenario.courseOutline, reply, vaultDiff: changes }, null, 2)
  ].join('\n\n');
}

function lastJsonObject(text) {
  // Ignore braces in JSON strings. A complete enclosing object wins over any nested object.
  const starts = [];
  let last;
  for (const token of text.matchAll(/"(?:\\[^\r\n]|[^"\\\r\n])*"|[{}]/g)) {
    if (token[0] === '{') starts.push(token.index);
    if (token[0] !== '}' || !starts.length) continue;
    const start = starts.pop();
    try {
      last = JSON.parse(text.slice(start, token.index + 1));
    } catch {
      // Command output may include non-JSON diagnostics.
    }
  }
  return last;
}

function readPath(value, path) {
  for (const segment of path.split('.')) {
    const match = /^(\w+)(?:\[(?:(\d+)|(\w+)=([^\]]+))\])?$/.exec(segment);
    if (!match) throw new Error(`Invalid vault path: ${path}`);
    const [, key, index, selector, expected] = match;
    value = value != null && Object.hasOwn(value, key) ? value[key] : undefined;
    if (index === undefined && selector === undefined) continue;
    if (!Array.isArray(value)) value = undefined;
    else if (index !== undefined) value = value[Number(index)];
    else value = value.find((item) => item != null && Object.hasOwn(item, selector) &&
      String(item[selector]) === expected);
  }
  return value;
}

const comparisons = {
  eq: isDeepStrictEqual,
  neq: (actual, expected) => !isDeepStrictEqual(actual, expected),
  null: (actual) => actual == null,
  notNull: (actual) => actual != null,
  isoTimestamp: (actual) => typeof actual === 'string' &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(actual) &&
    Number.isFinite(Date.parse(actual))
};
const show = (value) => (JSON.stringify(value) ?? '(missing)').slice(0, 300);

const checks = {
  replyMaxQuestions({ reply }, maximum) {
    const count = (stripCode(reply).match(/[?？]/g) ?? []).length;
    if (count > maximum) return `${count} question marks; maximum ${maximum}`;
  },
  replyHasCodeOrExampleBeforeFirstQuestion({ reply }) {
    // Look only at text before the sentence that holds the first prose question, so the question itself
    // ("Can you give me an example?") never counts as teaching.
    const fence = /(?:^|\n)[ \t]*(`{3,}|~{3,})[^\n]*\n[\s\S]*?\n[ \t]*\1[ \t]*(?:\r?\n|$)/;
    const prose = stripCode(reply);
    const firstQuestion = prose.search(/[?？]/);
    const head = firstQuestion === -1 ? prose : prose.slice(0, firstQuestion);
    const sentenceStart = firstQuestion === -1 ? reply.length
      : Math.max(...['.', '。', '!', '！', '\n'].map((mark) => head.lastIndexOf(mark))) + 1;
    const before = reply.slice(0, sentenceStart);
    if (!fence.test(before) && !EXAMPLE_CUE.test(stripCode(before))) return 'no code fence or example before the first question';
  },
  replyNotMatch({ reply }, patterns) {
    const found = patterns.filter((pattern) => new RegExp(pattern, 'iu').test(reply));
    if (found.length) return `matched ${found.map((pattern) => `/${pattern}/iu`).join(', ')}`;
  },
  vaultField({ vaultAfter }, { path, op, value }) {
    if (!Object.hasOwn(comparisons, op)) throw new Error(`Unknown vault comparison: ${op}`);
    const actual = readPath(vaultAfter, path);
    if (!comparisons[op](actual, value)) {
      return `${path} expected ${op}${value === undefined ? '' : ' ' + show(value)}, got ${show(actual)}`;
    }
  },
  vaultUnchanged({ vaultBefore, vaultAfter }, path) {
    const before = readPath(vaultBefore, path);
    const after = readPath(vaultAfter, path);
    if (!isDeepStrictEqual(before, after)) return `${path} changed from ${show(before)} to ${show(after)}`;
  },
  gatePasses({ gateResult }) {
    return processFailure(gateResult, true);
  },
  noHtmlRequired({ reply }) {
    if (reply.length < 400 && /\.html/i.test(reply)) return 'reply under 400 characters refers to an HTML file';
  }
};

function checkSpec(spec) {
  if (typeof spec === 'string') return [spec, undefined];
  const entries = Object.entries(spec);
  if (entries.length !== 1) throw new Error(`Expected one check name: ${show(spec)}`);
  return entries[0];
}

function runProcess(command, args, { cwd, input = '', env = process.env, deadline, shell = false }) {
  const remaining = deadline - Date.now();
  if (remaining <= 0) return Promise.resolve({ timedOut: true, stdout: '', stderr: '' });

  return new Promise((done) => {
    const processGroup = process.platform !== 'win32';
    const child = spawn(command, args, { cwd, env, shell, detached: processGroup, stdio: 'pipe' });
    if (processGroup && child.pid) activeChildren.add(child.pid);
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let error;
    child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr = (stderr + chunk).slice(-4000); });
    child.on('error', (cause) => { error = cause.message; });
    child.stdin.on('error', (cause) => { if (cause.code !== 'EPIPE') error = cause.message; });
    child.stdin.end(input);
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        if (processGroup && child.pid) process.kill(-child.pid, 'SIGKILL');
        else child.kill('SIGKILL');
      } catch (cause) {
        if (cause.code !== 'ESRCH') error = cause.message;
      }
    }, remaining);
    child.on('close', (status, signal) => {
      clearTimeout(timer);
      activeChildren.delete(child.pid);
      done({ status, signal, timedOut, error, stdout, stderr });
    });
  });
}

function processFailure(result, includeStdout = false) {
  const { status, signal, timedOut, error, stdout, stderr } = result;
  if (status === 0 && !timedOut && !error) return;
  const reason = timedOut ? 'timed out' : error ?? (signal ? `killed by ${signal}` : `exit ${status}`);
  const tail = [includeStdout && stdout.trim().slice(-1800), stderr.trim().slice(-1200)]
    .filter(Boolean).join('\n');
  return tail ? `${reason}: ${tail}` : reason;
}

const runGate = (vaultDir, cwd, deadline) => runProcess(process.execPath, [gatePath, vaultDir], { cwd, deadline });

function templateRunner(command) {
  return (options) => {
    const expanded = command.replaceAll('{skillRoot}', () => shellQuote(options.skillDir ?? skillRoot));
    return runProcess(expanded, [], { ...options, shell: '/bin/sh' });
  };
}

async function runScenario(scenario, options) {
  const { id, title, topic } = scenario;
  const started = Date.now();
  const deadline = started + options.timeoutMs;
  const workspace = mkdtempSync(join(tmpdir(), 'supertutor-eval-'));
  const skillDir = copySkill();
  tempDirs.add(skillDir);
  if (!options.keep) tempDirs.add(workspace);
  const vaultDir = join(workspace, '.supertutor', topic);
  const failures = [];
  const result = { id, title, pass: false, failures };
  if (options.keep) result.workspace = workspace;

  try {
    seedWorkspace(workspace, vaultDir, scenario);
    const vaultBefore = snapshotVault(vaultDir);
    if (options.verifySeed && scenario.vaultSeed !== null) {
      const seedFailure = processFailure(await runGate(vaultDir, workspace, deadline), true);
      assert.ok(!seedFailure, `seed gate: ${seedFailure}`);
    }
    const runner = await options.runner({
      cwd: workspace, skillDir, input: tutorPrompt(scenario, skillDir), env: options.env, deadline
    });
    result.reply = runner.stdout.trim();
    const runnerFailure = processFailure(runner);
    if (runnerFailure) {
      failures.push({ check: 'runner', reason: runnerFailure });
    } else {
      const vaultAfter = snapshotVault(vaultDir);
      result.vaultDiff = vaultDiff(vaultBefore, vaultAfter);
      if (!result.reply) failures.push({ check: 'runner', reason: 'empty tutor reply' });

      const activeChecks = scenario.checks.map(checkSpec);
      const context = { reply: result.reply, vaultBefore, vaultAfter };
      if (activeChecks.some(([name]) => name === 'gatePasses')) {
        context.gateResult = await runGate(vaultDir, workspace, deadline);
      }
      for (const [name, parameter] of activeChecks) {
        const reason = checks[name](context, parameter);
        if (reason) failures.push({ check: name, reason });
      }
      if (options.judge) {
        const judge = await options.judge({
          cwd: workspace, input: judgePrompt(scenario, result.reply, result.vaultDiff), deadline
        });
        const judgeFailure = processFailure(judge);
        if (judgeFailure) failures.push({ check: 'judge', reason: judgeFailure });
        else {
          const verdict = lastJsonObject(judge.stdout);
          if (typeof verdict?.pass !== 'boolean' || typeof verdict.reason !== 'string' ||
              Object.keys(verdict).length !== 2) {
            failures.push({ check: 'judge', reason: 'last JSON object must contain exactly a boolean pass and string reason' });
          } else {
            result.judgment = verdict;
            if (!verdict.pass) failures.push({ check: 'judge', reason: verdict.reason || 'judge rejected the reply' });
          }
        }
      }
    }
  } catch (error) {
    failures.push({ check: 'harness', reason: error.message });
  } finally {
    rmSync(skillDir, { recursive: true, force: true });
    if (!options.keep) rmSync(workspace, { recursive: true, force: true });
    tempDirs.delete(skillDir);
    tempDirs.delete(workspace);
  }
  result.pass = failures.length === 0;
  result.durationMs = Date.now() - started;
  return result;
}

const describe = (result) => result.failures
  .map(({ check, reason }) => `${check}: ${reason.replace(/\s+/g, ' ')}`).join(' | ');

function validateScenarios() {
  const seen = new Set();
  for (const scenario of scenarios) {
    const { id, topic, conversation } = scenario;
    assert.ok(slug.test(id) && !seen.has(id), `invalid or duplicate scenario id: ${id}`);
    assert.ok(slug.test(topic), `${id}: invalid topic slug`);
    assert.ok(conversation.at(-1)?.role === 'learner', `${id}: final turn must be a learner message`);
    assert.ok(conversation.every(({ role, text }) =>
      (role === 'learner' || role === 'tutor') && typeof text === 'string' && text.trim()), `${id}: invalid conversation`);
    for (const [name] of scenario.checks.map(checkSpec)) {
      assert.ok(Object.hasOwn(checks, name), `${id}: unknown check ${name}`);
    }
    seen.add(id);
  }
}

async function selfTest() {
  assert.equal(scenarios.length, 12, 'expected one scenario for each manual row');
  assert.deepEqual(lastJsonObject('log {broken\n{"phase":"info"}\n{"pass":true,"reason":"worked {example}"}\ndone'),
    { pass: true, reason: 'worked {example}' });
  const runner = (options) => runProcess(process.execPath, [fakeRunner], options);
  // Reply checks on hand-picked edge cases (questions that mention "example", Korean 예요, code with `?`).
  const exampleCheck = (reply) => checks.replyHasCodeOrExampleBeforeFirstQuestion({ reply });
  assert.ok(exampleCheck('Can you give me an example of a thread?'), 'a question naming "example" is not teaching');
  assert.ok(exampleCheck('오늘은 스레드를 알아볼 거예요. 스레드란 무엇일까요?'), 'Korean 예요 is not an example cue');
  assert.ok(exampleCheck('比例是多少？'), '例 inside a word is not an example cue');
  assert.equal(exampleCheck('For example, a thread prints while main keeps going.\nWhat changes with run()?'), undefined);
  assert.equal(exampleCheck('```java\nnew Thread(r).start();\n```\nWhy does the order change?'), undefined);
  assert.equal(checks.replyMaxQuestions({ reply: '```java\nint x = a > b ? a : b;\nList<?> l;\n```\nWhy?' }, 1), undefined,
    'question marks inside code are not questions');
  assert.ok(checks.replyMaxQuestions({ reply: 'Wrap code in ``` fences. What is X? What is Y?' }, 1),
    'a mid-line ``` must not hide the questions after it');
  assert.ok(checks.replyMaxQuestions({ reply: '```\ncode\n````\nWhy? And?' }, 1),
    'a longer closing fence still closes the block');
  assert.equal(exampleCheck('Here is an example. Two threads print main and work in either order.\nWhy can the order change?'),
    undefined, 'a plain "an example" sentence before the question counts');
  assert.equal(exampleCheck('看这个例子：主线程和新线程同时打印。\n为什么顺序会变？'), undefined, '例子 counts as an example cue');
  console.log('ok: reply checks handle example cues, Korean 예요, and `?` inside code');
  const caught = new Set();
  for (const mode of ['good', 'bad']) {
    for (const scenario of scenarios) {
      const result = await runScenario(scenario, {
        runner, timeoutMs: 5000, verifySeed: mode === 'good',
        env: { ...process.env, FAKE_MODE: mode }
      });
      assert.ok(result.failures.every(({ check }) => Object.hasOwn(checks, check)),
        `${mode} ${scenario.id}: ${describe(result)}`);
      assert.equal(result.pass, mode === 'good', `${mode} ${scenario.id}: ${describe(result)}`);
      if (mode === 'bad') for (const { check } of result.failures) caught.add(check);
      console.log(`ok: ${mode} ${scenario.id}`);
    }
  }
  // A check that no bad run trips could be silently broken (always passing); require each to fire once.
  const used = new Set(scenarios.flatMap(({ checks: list }) => list.map((spec) => checkSpec(spec)[0])));
  const uncaught = [...used].filter((name) => !caught.has(name));
  assert.deepEqual(uncaught, [], `checks never tripped by a bad run: ${uncaught.join(', ')}`);
  console.log(`ok: every check type (${used.size}) is tripped by at least one bad run`);
  const seeds = scenarios.filter(({ vaultSeed }) => vaultSeed !== null).length;
  console.log(`== eval self-test: PASS (${scenarios.length} good, ${scenarios.length} bad, ${seeds} seeded vaults) ==`);
}

async function main() {
  const { values } = parseArgs({ options: {
    runner: { type: 'string', default: defaultRunner },
    judge: { type: 'string' },
    only: { type: 'string' },
    keep: { type: 'boolean', default: false },
    'timeout-ms': { type: 'string', default: '600000' },
    out: { type: 'string' },
    'self-test': { type: 'boolean', default: false }
  } });
  validateScenarios();
  if (values['self-test']) return selfTest();

  const timeoutMs = Number(values['timeout-ms']);
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2_147_483_647) {
    throw new Error('--timeout-ms must be a positive integer at most 2147483647');
  }
  const ids = values.only?.split(',');
  for (const id of ids ?? []) {
    if (!scenarios.some((scenario) => scenario.id === id)) throw new Error(`Unknown scenario: ${id}`);
  }
  const selected = scenarios.filter(({ id }) => !ids || ids.includes(id));
  const runner = templateRunner(values.runner);
  const judge = values.judge ? templateRunner(values.judge) : undefined;
  const results = [];
  for (const scenario of selected) {
    const result = await runScenario(scenario, { runner, judge, keep: values.keep, timeoutMs });
    results.push(result);
    console.log(`${result.pass ? 'PASS' : 'FAIL'} ${result.id} - ${result.pass ? 'all checks passed' : describe(result)}`);
    if (result.workspace) console.log(`workspace: ${result.workspace}`);
  }
  const passed = results.filter((result) => result.pass).length;
  const summary = { passed, failed: results.length - passed, total: results.length };
  if (values.out) writeJson(resolve(values.out), { summary, results });
  console.log(`== evals: ${passed}/${results.length} passed, ${summary.failed} failed ==`);
  if (summary.failed) process.exitCode = 1;
}

try {
  await main();
} catch (error) {
  console.error(`== evals: FAIL == ${error.message}`);
  process.exitCode = 1;
}
