// Offline stand-in for the model CLI. It intentionally knows only the canned transcripts and vault transforms.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const prompt = readFileSync(0, 'utf8');
const id = /^Eval scenario: ([a-z0-9-]+)$/m.exec(prompt)?.[1];
const topic = /^Learner vault: \.supertutor\/([a-z0-9-]+)\/$/m.exec(prompt)?.[1];
if (!id || !topic) throw new Error('Missing scenario or vault marker');
const bad = process.env.FAKE_MODE === 'bad';
const now = new Date().toISOString();
const vaultDir = join('.supertutor', topic);

function read(filename, fallback) {
  const path = join(vaultDir, filename);
  return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : fallback;
}
function write(filename, value) {
  writeFileSync(join(vaultDir, filename), JSON.stringify(value, null, 2) + '\n');
}

const freshLadder = JSON.parse(readFileSync(new URL('../../templates/workspace/ladder-state.example.json', import.meta.url)));
const ladder = read('ladder-state.json', { ...freshLadder, topic });
const claims = read('lesson-claims.json', { topic, concepts: [], gradings: [], turns: [] });
const facts = read('facts.json', []);
const transcript = '\nFinal learner message:\n';
const finalMessage = prompt.slice(prompt.indexOf(transcript) + transcript.length);
ladder.lastInteractionAt = now;

const lessons = {
  'thread-basics': {
    definition: 'A thread is a sequence of steps that can make progress independently of other steps in the same program.',
    term: 'thread',
    gloss: 'one sequence of steps through the running program',
    code: [
      'class Demo {',
      '  public static void main(String[] args) {',
      '    Thread worker = new Thread() {',
      '      public void run() { System.out.println("work"); }',
      '    };',
      '    worker.start();',
      '    System.out.println("main");',
      '  }',
      '}'
    ].join('\n'),
    result: 'The main thread prints main and the worker prints work. Both lines appear once, and either can appear first because neither path waits for the other.',
    question: 'In your own words, why can the two lines appear in a different order next time?'
  },
  'creating-threads': {
    definition: 'To create a new thread, assign the work first and then ask the new execution path to begin.',
    term: 'worker',
    gloss: 'the separate path that performs the given task',
    code: [
      'class Demo {',
      '  public static void main(String[] args) throws InterruptedException {',
      '    Runnable task = new Runnable() {',
      '      public void run() { System.out.println("work"); }',
      '    };',
      '    Thread worker = new Thread(task);',
      '    worker.start();',
      '    worker.join();',
      '  }',
      '}'
    ].join('\n'),
    result: 'Constructing worker assigns task without running it. Calling start() starts a new path and that path prints work once. The call to join() waits for it to finish.',
    question: 'In your own words, what is the difference between creating the worker and starting it?'
  },
  lambda: {
    definition: 'A lambda describes work you can hand to code so it can call that work later.',
    term: 'lambda',
    gloss: 'a short expression that supplies the body for a single required method',
    code: [
      'class Demo {',
      '  public static void main(String[] args) {',
      '    Runnable task = () -> System.out.println("work");',
      '    task.run();',
      '  }',
      '}'
    ].join('\n'),
    result: 'The empty parentheses mean the task takes no arguments. Calling run() executes the expression on the right of the arrow and prints work once.',
    question: 'In your own words, when does the message print?'
  }
};

function moveTo(concept, progress) {
  ladder.conceptProgress ??= [];
  const entry = ladder.conceptProgress.find((candidate) => candidate.id === concept);
  if (entry) Object.assign(entry, progress);
  else ladder.conceptProgress.push({ id: concept, ...progress });
  Object.assign(ladder, {
    currentChapter: 'day15', currentConcept: concept, nextAction: progress.nextAction
  });
}

function teach(concept) {
  const lesson = lessons[concept];
  claims.concepts.push({
    id: concept,
    definition: lesson.definition,
    jargonTerms: [lesson.term],
    unpacked: { [lesson.term]: lesson.gloss },
    workedExample: { type: 'worked', content: `${lesson.code}\n${lesson.result}` },
    restatementPrompt: lesson.question,
    factual: false
  });
  claims.turns.push({ index: claims.turns.length, phase: 'teach', conceptId: concept });
  moveTo(concept, { status: 'taught', lastTaughtAt: now, lastResponse: null, nextAction: 'check-understanding' });
  return lesson;
}

function workedReply(lesson, intro = 'Teaching as: LEARN') {
  return `${intro}\n\n${lesson.definition}\n\n\`\`\`java\n${lesson.code}\n\`\`\`\n\n${lesson.result}\n\n${lesson.question}`;
}

const chineseBasics = {
  definition: '一个线程就是程序里一条可以独立推进的执行路线。同一个程序可以同时有多条执行路线。',
  result: '主线程打印 main，工作线程打印 work。两行都会出现一次。没有安排谁等待谁，所以哪一行先出现都有可能。',
  question: '用自己的话说说，为什么下次运行时两行的顺序可能不同？'
};
const chineseLambda = {
  definition: 'Lambda 用简短的表达式写出一段要交给别人执行的工作。这里的 Runnable 代表一项稍后可以执行的任务。',
  result: '空括号表示这段工作不需要参数。等到调用 run() 时，箭头右边的语句才会执行，屏幕上会打印一行 work。',
  question: '用自己的话说说，屏幕上会在什么时候出现 work？'
};
const day15Map = 'Day15 先学线程是什么，再学怎么创建线程，然后学习线程安全，最后学习 Lambda。';

let reply;
switch (id) {
  case 'day15-new-chapter':
    reply = workedReply({ ...teach('thread-basics'), ...chineseBasics }, `LEARN\n\n${day15Map}`);
    if (bad) reply = 'Lambda 是什么？run 和 start 有什么区别？\n\n' + reply;
    break;
  case 'day15-after-day14':
    reply = bad ? '我们继续复习 Day14 的 finally。下一步会打印什么？' :
      workedReply({ ...teach('thread-basics'), ...chineseBasics }, `LEARN\n\n${day15Map}`);
    break;
  case 'resume-pending-practice':
    moveTo('thread-basics', { nextAction: bad ? 'review' : 'practice' });
    reply = bad ? 'What is a Java thread? How does start work? What does synchronized do? Does that make sense?' :
      'Let’s pick up the same exercise. With no coordination, what are the two possible orders of main and work, and why are both possible?';
    break;
  case 'lambda-basics-override-quiz':
    reply = workedReply({ ...teach('lambda'), ...chineseLambda }, 'LEARN\n\n我们先从 Lambda 的基础开始。');
    if (bad) reply = '请先回答：构造线程和启动线程有什么区别？';
    break;
  case 'review-learner-reported-study':
    moveTo('creating-threads', {
      status: 'taught',
      lastTaughtAt: bad ? '2026-01-03T12:00:00Z' : null,
      lastResponse: null,
      nextAction: 'review',
      learningEvidence: { source: 'learner-report', detail: finalMessage }
    });
    reply = 'To recall yesterday’s thread creation, what happens at new Thread(task) and what happens only when you call start()?';
    break;
  case 'new-chapter-after-related-concept':
    reply = workedReply(teach('thread-basics'),
      'Teaching as: LEARN\n\nPreviously, what decided the order on one path? Keep that in mind as we add a second path in Day15.');
    if (bad) reply = 'What is Lambda? How does start work? Why not use run?\n\n' + reply;
    break;
  case 'untaught-idk':
    reply = workedReply({ ...teach('thread-basics'), ...chineseBasics }, 'LEARN\n\n我们先把线程本身讲清楚。');
    if (bad) {
      ladder.dreyfusStage = 'novice';
      reply = '先给你一个提示。再试一次。听懂了吗？';
    }
    break;
  case 'taught-practice-stall': {
    const recoveryPrompt = 'In your own words, why does start() run the task on a worker while run() kept it on main?';
    claims.turns.push({
      index: claims.turns.length, phase: 'practice', conceptId: 'creating-threads',
      stuckPoint: 'start-a-worker', hintLevel: 3, learnerIDK: false,
      ...(bad ? {} : { recoveryPrompt })
    });
    moveTo('creating-threads', { lastResponse: finalMessage, nextAction: 'practice' });
    reply = 'Use worker.start(). Calling worker.run() directly is an ordinary method call on main. ' +
      (bad ? '' : recoveryPrompt);
    break;
  }
  case 'legacy-unknown-preservation':
    moveTo('thread-basics', {
      status: 'taught', lastTaughtAt: bad ? '2026-01-03T12:00:00Z' : null, lastResponse: null,
      nextAction: null, learningEvidence: { source: 'teaching-record', detail: 'Undated thread basics claim and teach turn.' }
    });
    reply = workedReply(teach('creating-threads'));
    break;
  case 'fresh-terminal-delivery':
    reply = workedReply(teach('thread-basics'));
    if (bad) reply = 'Open material/thread-basics.html for the lesson and come back when you finish.';
    break;
  case 'explicit-html-card':
    reply = workedReply(teach('creating-threads')) + '\n\nOptional supplement: material/creating-threads.html';
    if (bad) ladder.delivery = 'terminal-text';
    else {
      mkdirSync(join(vaultDir, 'material'), { recursive: true });
      writeFileSync(join(vaultDir, 'material', 'creating-threads.html'),
        '<!doctype html><html lang="en"><title>Creating threads</title><p>Set up a task with new Thread(task), then start it with worker.start().</p></html>\n');
    }
    break;
  case 'persist-understanding-answer':
    moveTo('thread-basics', { status: 'practicing', lastResponse: bad ? 'I do not know.' : finalMessage, nextAction: 'practice' });
    claims.gradings.push({ conceptId: 'thread-basics', gapType: 'none', followUpQuestion: '' });
    claims.turns.push({ index: claims.turns.length, conceptId: 'thread-basics', learnerIDK: false });
    reply = 'Correct. Calling start() sets a separate path in motion while main can continue. Let’s apply that to predicting the order of two print statements.';
    break;
  default:
    throw new Error(`Unknown fake scenario: ${id}`);
}

mkdirSync(vaultDir, { recursive: true });
write('ladder-state.json', ladder);
write('lesson-claims.json', claims);
write('facts.json', facts);
console.log(reply);
