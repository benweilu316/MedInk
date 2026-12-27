import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const FSRS = require('../src/fsrs6_engine.js');
const NEURO = FSRS.neuro;

let pass = 0;
function test(name, fn) {
  fn();
  pass++;
  console.log(`PASS  ${name}`);
}

test('自动形近检测：精准捕捉 ileum/ilium、adapt/adopt/adept、dyspnea/dysphagia，不误杀无关词', () => {
  assert.equal(NEURO.isOrthographicallySimilar('ileum', 'ilium'), true);
  assert.equal(NEURO.isOrthographicallySimilar('adapt', 'adopt'), true);
  assert.equal(NEURO.isOrthographicallySimilar('adapt', 'adept'), true);
  assert.equal(NEURO.isOrthographicallySimilar('dyspnea', 'dysphagia'), true);
  assert.equal(NEURO.isOrthographicallySimilar('hypertrophy', 'hyperplasia'), true);
  assert.equal(NEURO.isOrthographicallySimilar('nephropathy', 'neuropathy'), true);
  assert.equal(NEURO.isOrthographicallySimilar('affect', 'effect'), true);
  assert.equal(NEURO.isOrthographicallySimilar('cat', 'dog'), false);
  assert.equal(NEURO.isOrthographicallySimilar('heart', 'liver'), false);
  assert.equal(NEURO.isOrthographicallySimilar('cancer', 'immune'), false);
});

test('LCS 逐字母差异高亮：ileum vs ilium 只标出核心差异字母 i', () => {
  const segs = NEURO.diffWordLetters('ileum', 'ilium');
  const diffChars = segs.filter(s => s.diff).map(s => s.text).join('');
  assert.equal(diffChars, 'i');
  const segs2 = NEURO.diffWordLetters('adapt', 'adopt');
  assert.equal(segs2.filter(s => s.diff).map(s => s.text).join(''), 'o');
});

test('真实六级与雅思词书双库验证：自动发现形近/义近邻居且波浪排程消灭 adapt/adopt 相邻冲突', () => {
  const gb = JSON.parse(fs.readFileSync('data/general_books.json', 'utf8'));
  const cet6 = gb.books.book_cet6.map(r => ({ id: 'c_' + r[0], word: r[0], cn: r[3], category: 'book_cet6' }));
  const ielts = gb.books.book_ielts.map(r => ({ id: 'i_' + r[0], word: r[0], cn: r[3], category: 'book_ielts' }));
  for (const [label, pool] of [['CET6', cet6], ['IELTS', ielts]]) {
    const target = pool.find(w => w.word === 'adopt') || pool.find(w => w.word === 'adapt') || pool[0];
    const neighbors = NEURO.findConfusableNeighbors(target, pool, {}, 4);
    assert.ok(neighbors.length >= 1, `${label} 应为 ${target.word} 自动找出形近或义近词`);
    assert.ok(neighbors.some(n => n.kind === 'ortho' || n.kind === 'semantic'));
  }
  // 盲审 B06 精确反例回归：真实 CET-6 词条模拟复习 + 新词波浪排程，严禁 adapt/adopt 相邻
  const now = Date.now();
  const pick = name => cet6.find(w => w.word === name);
  const sample = ['cancel', 'numerous', 'adapt', 'adopt', 'surgeon', 'analyse', 'abrupt', 'spacious', 'disapproval']
    .map(pick).filter(Boolean);
  assert.equal(sample.length, 9);
  const prog = {};
  for (const name of ['cancel', 'numerous', 'adapt', 'surgeon', 'analyse']) {
    const w = pick(name);
    prog[w.id] = { wordId: w.id, state: 'review', stability: 3, difficulty: 5, reps: 2, lapses: 0, due: now - 1000, lastReview: now - 4 * 86400000 };
  }
  const res = FSRS.buildStudyQueue(sample, prog, now, {
    dailyNewLimit: 10, dailyReviewLimit: 20, minConfusableGap: 5,
    autoAntiInterference: true, cognitiveWave: true
  });
  assert.equal(res.interleavingStats.adjacentConflicts, 0, '真实 CET-6 波浪排程绝不允许 adapt/adopt 相邻');
  const idxAdapt = res.queue.findIndex(w => w.word === 'adapt');
  const idxAdopt = res.queue.findIndex(w => w.word === 'adopt');
  assert.ok(Math.abs(idxAdapt - idxAdopt) >= 5, `adapt(${idxAdapt}) 与 adopt(${idxAdopt}) 间距应 >= 5`);

  // 盲审 Round-2 B06 最毒对抗样例回归：7旧2新 (cancel/expend/abrupt/adapt/adopt/spacious/cancer/expand/numerous)
  const hardNames = ['cancel', 'expend', 'abrupt', 'adapt', 'adopt', 'spacious', 'cancer', 'expand', 'numerous'];
  const hardPool = hardNames.map(n => pick(n) || { id: 'x_' + n, word: n, cn: n, category: 'book_cet6' });
  const hardProg = {};
  for (const w of hardPool.filter(x => x.word !== 'adopt' && x.word !== 'expand')) {
    hardProg[w.id] = { wordId: w.id, state: 'review', stability: 3, difficulty: 5, reps: 2, lapses: 0, due: now - 1000, lastReview: now - 4 * 86400000 };
  }
  const hardRes = FSRS.buildStudyQueue(hardPool, hardProg, now, {
    dailyNewLimit: 10, dailyReviewLimit: 20, minConfusableGap: 5,
    autoAntiInterference: true, cognitiveWave: true
  });
  assert.equal(hardRes.interleavingStats.adjacentConflicts, 0, '7旧2新对抗样例相邻冲突必须为 0');
  const iA = hardRes.queue.findIndex(w => w.word === 'adapt');
  const iO = hardRes.queue.findIndex(w => w.word === 'adopt');
  assert.ok(Math.abs(iA - iO) >= 5, `7旧2新中 adapt(${iA}) 与 adopt(${iO}) 间距应 >= 5`);
});

test('三态认知波浪穿插 (3旧:2新) + 自动形近/义近隔离：防止连刷旧词且形近词不相邻', () => {
  const now = Date.now();
  const words = [
    { id: 'r1', word: 'adapt', cn: 'v. 适应，改编', category: 'g' },
    { id: 'r2', word: 'adopt', cn: 'v. 收养，采用', category: 'g' },
    { id: 'r3', word: 'adept', cn: 'adj. 熟练的', category: 'g' },
    { id: 'r4', word: 'affect', cn: 'v. 影响', category: 'g' },
    { id: 'r5', word: 'effect', cn: 'n. 效果，影响', category: 'g' },
    { id: 'r6', word: 'complement', cn: 'v. 补充，补足', category: 'g' },
    { id: 'n1', word: 'compliment', cn: 'v. 赞美，恭维', category: 'g' },
    { id: 'n2', word: 'ileum', cn: 'n. 回肠', category: 'g' },
    { id: 'n3', word: 'ilium', cn: 'n. 髂骨', category: 'g' },
    { id: 'n4', word: 'quiescence', cn: 'n. 静息状态', category: 'g' },
    { id: 'n5', word: 'dormancy', cn: 'n. 休眠状态', category: 'g' },
    { id: 'n6', word: 'apoptosis', cn: 'n. 细胞凋亡', category: 'g' },
  ];
  const progress = {};
  for (const id of ['r1', 'r2', 'r3', 'r4', 'r5', 'r6']) {
    progress[id] = { wordId: id, state: 'review', stability: 3, difficulty: 5, reps: 2, lapses: 0, due: now - 1000, lastReview: now - 4 * 86400000 };
  }
  const out = FSRS.buildStudyQueue(words, progress, now, {
    dailyNewLimit: 6,
    dailyReviewLimit: 10,
    minConfusableGap: 4,
    autoAntiInterference: true,
    cognitiveWave: true
  });
  assert.equal(out.queue.length, 12);
  assert.equal(out.interleavingStats.waveEnabled, true);
  assert.equal(out.interleavingStats.adjacentConflicts, 0, '相邻形近/义近冲突必须为 0');
  // 前 5 个词内必须同时包含复习词与新词（验证波浪穿插生效，不是全旧再全新！）
  const first5Ids = out.queue.slice(0, 5).map(w => w.id);
  assert.ok(first5Ids.some(id => id.startsWith('r')), '前5词含复习');
  assert.ok(first5Ids.some(id => id.startsWith('n')), '前5词含新词波浪穿插');
});

test('v2 无感隐式反应时评级：秒答->4 Easy，正常->3 Good，长卡顿->2 Hard，异常 0/超长回退 Good', () => {
  const baseline = [1800, 2000, 2100, 2200, 2400]; // med = 2100
  assert.equal(NEURO.inferImplicitRating(1100, baseline), 4, '秒答 <=1638ms 判 Easy(4)');
  assert.equal(NEURO.inferImplicitRating(2300, baseline), 3, '正常节拍判 Good(3)');
  assert.equal(NEURO.inferImplicitRating(5200, baseline), 2, '明显停顿 >4500ms 判 Hard(2)');
  assert.equal(NEURO.inferImplicitRating(null, baseline), 3, '无有效 RT 时默认 Good(3)');
  assert.equal(NEURO.inferImplicitRating(0, []), 3, 'M7: 0ms 异常值安全回退 Good(3)');
  assert.equal(NEURO.inferImplicitRating(999999, baseline), 3, 'M7: 超长离席挂机安全回退 Good(3)');
});

test('v2 易混连击成组排程：新词有意将形近/专家易混词紧邻成组（ileum/ilium、adapt/adopt）且区分大小写 ID', () => {
  const now = Date.now();
  const med = JSON.parse(fs.readFileSync('data/med_fudan_core.json', 'utf8')).words;
  const resMed = NEURO.buildContrastiveNewQueue(med, {}, now, { dailyNewLimit: 30, maxClusterSize: 3 });
  assert.equal(resMed.queue.length, 30);
  assert.ok(resMed.clusterCount >= 5, `30 医学新词应至少自动聚出 5 组易混连击（实测 ${resMed.clusterCount}）`);

  // M5 回归：不同大小写 ID（ABC vs abc）绝不误删
  const caseRes = NEURO.buildContrastiveNewQueue([
    { id: 'ABC', word: 'alpha', cn: '甲' },
    { id: 'abc', word: 'beta', cn: '乙' }
  ], {}, now, { dailyNewLimit: 5 });
  assert.equal(caseRes.queue.length, 2, 'M5: 大小写不同的独立 ID 不得误去重');

  // 合成确定性验证：ileum/ilium 与 adapt/adopt 在新词池中必然紧邻出现且含 clusters 伙伴信息
  const synthetic = [
    { id: 'w1', word: 'cardiac', cn: '心脏的' },
    { id: 'w2', word: 'ileum', cn: '回肠' },
    { id: 'w3', word: 'adapt', cn: '适应' },
    { id: 'w4', word: 'liver', cn: '肝脏' },
    { id: 'w5', word: 'ilium', cn: '髂骨' },
    { id: 'w6', word: 'adopt', cn: '采用' },
    { id: 'w7', word: 'renal', cn: '肾脏的' }
  ];
  const resSyn = NEURO.buildContrastiveNewQueue(synthetic, {}, now, { dailyNewLimit: 7, maxClusterSize: 3 });
  assert.equal(resSyn.queue.length, 7);
  const idxIleum = resSyn.queue.findIndex(w => w.word === 'ileum');
  const idxIlium = resSyn.queue.findIndex(w => w.word === 'ilium');
  assert.equal(Math.abs(idxIleum - idxIlium), 1, `ileum(${idxIleum}) 与 ilium(${idxIlium}) 必须紧邻成组`);
  assert.ok(resSyn.clusters.w2 && resSyn.clusters.w2.partners.includes('ilium'), 'ileum clusters 含 ilium');
  assert.ok(resSyn.clusters.w5 && resSyn.clusters.w5.partners.includes('ileum'), 'ilium clusters 含 ileum');
  const idxAdapt = resSyn.queue.findIndex(w => w.word === 'adapt');
  const idxAdopt = resSyn.queue.findIndex(w => w.word === 'adopt');
  assert.equal(Math.abs(idxAdapt - idxAdopt), 1, `adapt(${idxAdapt}) 与 adopt(${idxAdopt}) 必须紧邻成组`);
});

console.log(`\nNEURO_SCHEDULER_TESTS: ${pass}/${pass} PASS | 100% PASS`);
