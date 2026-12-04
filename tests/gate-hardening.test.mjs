// Regression checks for gate holes found in the v0.2.0 review: non-Latin text, jargon unpacking,
// full-width question dumps, hint-ladder order, a missing ladder file, reviewSchedule dates, and the
// shipped HTML lesson template. Runs the real gate on a copy of the pass-vault fixture.
import assert from 'node:assert/strict';
import { mkdtempSync, cpSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
const root = dirname(dirname(fileURLToPath(import.meta.url)));
const gate = join(root, 'templates/lesson-gate.mjs');
let checks = 0;
const run = (paths) => spawnSync(process.execPath, [gate, ...paths], { encoding: 'utf8' });
function scenario(name, mutate, expected = 0, message = '') {
  const dir = mkdtempSync(join(tmpdir(), 'supertutor-hardening-'));
  try {
    cpSync(join(root, 'tests/fixtures/pass-vault'), dir, { recursive: true });
    const claims = JSON.parse(readFileSync(join(dir, 'lesson-claims.json')));
    const ladder = JSON.parse(readFileSync(join(dir, 'ladder-state.json')));
    const keepLadder = mutate(claims, ladder) !== 'drop-ladder';
    writeFileSync(join(dir, 'lesson-claims.json'), JSON.stringify(claims));
    if (keepLadder) writeFileSync(join(dir, 'ladder-state.json'), JSON.stringify(ladder));
    else rmSync(join(dir, 'ladder-state.json'));
    const result = run([dir]);
    assert.equal(result.status, expected, `${name}\n${result.stdout}\n${result.stderr}`);
    if (message) assert.ok(result.stdout.includes(message), `${name}: expected diagnostic "${message}"\n${result.stdout}`);
    console.log(`ok: ${name}`); checks++;
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
const first = (c) => c.concepts[0];

// Non-Latin text is content, not noise.
scenario('Korean definition and example pass', (c) => {
  Object.assign(first(c), {
    definition: '재귀는 함수가 더 작은 같은 문제를 풀기 위해 자기 자신을 다시 부르는 방식입니다',
    jargonTerms: ['기저 조건'], unpacked: { '기저 조건': '더 이상 자기 자신을 부르지 않고 바로 답을 돌려주는 멈춤 조건' },
    workedExample: { type: 'worked', content: '팩토리얼 셋은 셋 곱하기 팩토리얼 둘이고, 팩토리얼 하나에서 멈춰 여섯이 됩니다' },
  });
});
scenario('Chinese definition without spaces passes', (c) => {
  Object.assign(first(c), {
    definition: '线程是操作系统能够调度的最小执行单位',
    jargonTerms: [], unpacked: {},
    workedExample: { type: 'worked', content: '主线程启动一个新线程打印你好，两个线程同时运行，输出顺序可能不同' },
  });
});
scenario('Thai definition without spaces passes', (c) => {
  Object.assign(first(c), {
    definition: 'เธรดคือเส้นทางการทำงานอิสระหนึ่งเส้นภายในโปรแกรม',
    jargonTerms: [], unpacked: {},
    workedExample: { type: 'worked', content: 'โปรแกรมหลักเริ่มเธรดใหม่ให้พิมพ์คำว่าสวัสดี ทั้งสองทำงานพร้อมกัน ลำดับผลลัพธ์จึงเปลี่ยนได้' },
  });
});
scenario('two-word Hindi definition is too thin (vowel signs are not word breaks)', (c) => {
  Object.assign(first(c), { definition: 'विद्युत धारा', jargonTerms: [], unpacked: {} });
}, 1, 'too thin');
scenario('two-character Chinese definition is too thin', (c) => {
  Object.assign(first(c), { definition: '线程', jargonTerms: [], unpacked: {} });
}, 1, 'too thin');
scenario('Korean example identical to definition is a restatement', (c) => {
  const s = '재귀는 함수가 자기 자신을 다시 부르는 방식입니다';
  Object.assign(first(c), { definition: s, jargonTerms: [], unpacked: {}, workedExample: { type: 'worked', content: s } });
}, 1, 'restates the definition');

// Jargon must be unpacked on its own, not just repeated.
scenario('jargon repeated in the definition is not unpacked', (c) => {
  Object.assign(first(c), {
    definition: 'Entropy counts the microstates available to a thermodynamic system.',
    jargonTerms: ['microstates'], unpacked: {},
  });
}, 1, 'never unpacked');
scenario('unpacked text equal to the term is not unpacked', (c) => {
  first(c).unpacked = { [first(c).jargonTerms[0]]: first(c).jargonTerms[0] };
}, 1, 'never unpacked');
scenario('a one-symbol gloss is not unpacked', (c) => {
  first(c).unpacked = { [first(c).jargonTerms[0]]: '-' };
}, 1, 'never unpacked');

// One question means one question in any script.
scenario('full-width question dump is rejected', (c) => {
  c.gradings[0] = { conceptId: first(c).id, gapType: 'causal', followUpQuestion: '什么是线程？run和start有什么区别？' };
}, 1, 'exactly ONE');
scenario('one full-width question passes', (c) => {
  c.gradings[0] = { conceptId: first(c).id, gapType: 'causal', followUpQuestion: '为什么调用start而不是run？' };
});

// Hint ladder order.
scenario('Level 2 then 3 without Level 1 is rejected', (c) => {
  c.turns = [{ index: 0, stuckPoint: 'x', hintLevel: 2 }, { index: 1, stuckPoint: 'x', hintLevel: 3, recoveryPrompt: 'Explain why.' }];
}, 1, 'before a Level-1 and Level-2');
scenario('Level 1, 2, 3 in order passes', (c) => {
  c.turns = [{ index: 0, stuckPoint: 'x', hintLevel: 1 }, { index: 1, stuckPoint: 'x', hintLevel: 2 },
    { index: 2, stuckPoint: 'x', hintLevel: 3, recoveryPrompt: 'Explain why.' }];
});
scenario('out-of-range hint level is rejected', (c) => {
  c.turns = [{ index: 0, stuckPoint: 'x', hintLevel: 4 }];
}, 1, 'hintLevel must be the number 1, 2 or 3');
scenario('non-number hint levels are rejected', (c) => {
  c.turns = [{ index: 0, stuckPoint: 'x', hintLevel: true }, { index: 1, stuckPoint: 'y', hintLevel: '1' }];
}, 1, 'hintLevel must be the number 1, 2 or 3');
scenario('Level 2 before Level 1 is rejected', (c) => {
  c.turns = [{ index: 0, stuckPoint: 'y', hintLevel: 2 }, { index: 1, stuckPoint: 'y', hintLevel: 1 }];
}, 1, 'before a Level-1 pointing hint');
scenario('teaching without a stuck point restarts every ladder', (c) => {
  c.turns = [{ index: 0, stuckPoint: 'x', hintLevel: 1 }, { index: 1, stuckPoint: 'x', hintLevel: 2 },
    { index: 2, phase: 'teach', conceptId: first(c).id },
    { index: 3, stuckPoint: 'x', hintLevel: 3, recoveryPrompt: 'Explain why.' }];
}, 1, 'before a Level-1 and Level-2');

// A vault has all three control files.
scenario('missing ladder-state.json is rejected', () => 'drop-ladder', 1, 'missing ladder-state.json');

// Review schedule: absolute dates validated, legacy intervals still accepted.
scenario('reviewSchedule with ISO dueAt passes', (_, l) => {
  l.reviewSchedule = [{ conceptId: 'bending-stress', interval: '1d', dueAt: '2026-12-05T10:00:00+09:00' }];
});
scenario('legacy reviewSchedule interval still passes', (_, l) => {
  l.reviewSchedule = [{ conceptId: 'bending-stress', due: '1w' }];
});
scenario('reviewSchedule dueAt without timezone is rejected', (_, l) => {
  l.reviewSchedule = [{ conceptId: 'bending-stress', dueAt: '2026-12-05 10:00' }];
}, 1, 'dueAt must be an ISO timestamp');
scenario('reviewSchedule entry without any date is rejected', (_, l) => {
  l.reviewSchedule = [{ conceptId: 'bending-stress' }];
}, 1, 'needs dueAt');

// The shipped lesson template must clear the HTML gate it is built for.
{
  const result = run([join(root, 'templates/teach/assets/lesson-template.html')]);
  assert.equal(result.status, 0, `lesson-template.html must pass the gate\n${result.stdout}`);
  console.log('ok: shipped lesson-template.html passes the HTML lesson gate'); checks++;
}

console.log(`gate-hardening: ${checks} scenarios passed`);
