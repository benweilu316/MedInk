// 在项目根目录运行 node tests/test_fsrs6.mjs。仅使用内置模块和合成卡片。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import FSRS, {
  DEFAULT_WEIGHTS, createCard, retrievability, effectiveRetention,
  previewRatings, reviewCard, buildStudyQueue, sampleForgettingCurve, forecastWorkload
} from '../src/fsrs6_engine.js';

const DAY = 86400000;
const MINUTE = 60000;
const NOW = new Date(2026, 0, 10, 12).getTime();
const iso = days => new Date(NOW + days * DAY).toISOString();
const ratings = [1, 2, 3, 4];
const groups = [];
const test = (name, run) => groups.push({ name, run });

function close(actual, expected, tolerance = 1e-10) {
  assert.ok(Number.isFinite(actual) && Math.abs(actual - expected) <= tolerance,
    String(actual) + ' ≠ ' + expected + ' (±' + tolerance + ')');
}

function finiteTree(value) {
  if (typeof value === 'number') assert.ok(Number.isFinite(value), String(value));
  if (value && typeof value === 'object') Object.values(value).forEach(finiteTree);
}

function learned(id, overrides = {}) {
  return {
    ...createCard(id, NOW), state: 'review', reps: 5, lastReview: NOW - 10 * DAY,
    stability: 10, difficulty: 5, scheduledDays: 10, ...overrides
  };
}

function ordered(previews, now = NOW) {
  const [again, hard, good, easy] = ratings.map(i => previews[i].intervalMs);
  assert.ok(again > 0 && again < hard && hard <= good && good < easy,
    '四档间隔异常 ' + [again, hard, good, easy].join(', '));
  for (const { card, intervalMs, intervalDays, label } of Object.values(previews)) {
    assert.equal(card.due, now + intervalMs);
    assert.equal(card.scheduledDays, intervalDays);
    assert.equal(intervalDays, intervalMs / DAY);
    assert.ok(card.difficulty >= 1 && card.difficulty <= 10);
    assert.ok(card.stability >= 0.1 && card.elapsedDays >= 0);
    assert.match(label, /^\d+(?:\.\d+)?(?:分钟|天|月)$/);
  }
  finiteTree(previews);
}

test('UMD 在浏览器脚本、CommonJS、ESM 默认及具名导入下均可用', () => {
  const require = createRequire(import.meta.url);
  assert.equal(require('../src/fsrs6_engine.js'), FSRS);
  assert.equal(FSRS.reviewCard, reviewCard);
  const context = { window: {} };
  runInNewContext(readFileSync(new URL('../src/fsrs6_engine.js', import.meta.url), 'utf8'), context);
  const web = context.window.MedInkFSRS;
  assert.deepEqual(Object.keys(web), Object.keys(FSRS));
  assert.equal(Object.keys(web).length, 9);
  const result = web.reviewCard(web.createCard('w', NOW), 3, NOW);
  assert.deepEqual(JSON.parse(JSON.stringify(result)), reviewCard(createCard('w', NOW), 3, NOW));
});

test('21 个默认权重逐项一致，新卡保留 epoch 零点和完整字段', () => {
  assert.deepEqual(DEFAULT_WEIGHTS, [
    0.212, 1.2931, 2.3065, 8.2956, 6.4133, 0.8334, 3.0194, 0.001, 1.8722,
    0.1666, 0.796, 1.4835, 0.0614, 0.2629, 1.6483, 0.6014, 1.8729,
    0.5425, 0.0912, 0.0658, 0.1542
  ]);
  assert.ok(Object.isFrozen(DEFAULT_WEIGHTS));
  assert.deepEqual(createCard('w', 0), {
    wordId: 'w', state: 'new', due: 0, stability: 0, difficulty: 5,
    elapsedDays: 0, scheduledDays: 0, reps: 0, lapses: 0, lastReview: null,
    rtHistory: [], starred: false, note: ''
  });
});

test('R(0)=1、R(S)=0.9，默认和自定义衰减均严格递减', () => {
  for (const decay of [0.1542, 0.5, 1]) {
    const weights = [...DEFAULT_WEIGHTS];
    weights[20] = decay;
    const card = learned('w', { lastReview: 0 });
    assert.equal(retrievability(card, 0, weights), 1);
    assert.equal(retrievability(card, 10 * DAY, weights), 0.9);
    let previous = 1;
    for (const t of [0.01, 1, 5, 10, 20, 100, 1000000]) {
      const r = retrievability(card, t * DAY, weights);
      assert.ok(r > 0 && r < previous);
      close(r, (1 + (0.9 ** (-1 / decay) - 1) * t / 10) ** (-decay));
      close(r, retrievability(t, 10, weights));
      previous = r;
    }
  }
  close(retrievability(2.3065, 2.3065), 0.9, 1e-6);
  assert.equal(retrievability(-3, 7), 1);
});

test('新词四档初始化、中文标签和学习状态符合约定', () => {
  const previews = previewRatings(createCard('w', NOW), NOW);
  ordered(previews);
  assert.deepEqual(ratings.map(i => previews[i].label), ['5分钟', '15分钟', '2天', '8天']);
  assert.deepEqual(ratings.map(i => previews[i].card.state), ['learning', 'learning', 'review', 'review']);
  for (const rating of ratings) {
    const card = previews[rating].card;
    assert.equal(card.stability, DEFAULT_WEIGHTS[rating - 1]);
    close(card.difficulty, Math.max(1, 7.4133 - Math.exp(0.8334 * (rating - 1))));
    assert.equal(card.reps, 1);
    assert.equal(card.lapses, 0);
    assert.equal(card.lastReview, NOW);
  }
});

test('留存率反解使用第 21 个权重，90% 时按 S 四舍五入', () => {
  const weights = [...DEFAULT_WEIGHTS];
  weights[2] = 35.5;
  weights[3] = 120;
  weights[20] = 0.5;
  const card = createCard('w', NOW);
  for (const target of [0.8, 0.9, 0.94, 0.96]) {
    const good = previewRatings(card, NOW, { weights, desiredRetention: target })[3];
    const expected = Math.round(35.5 * (target ** -2 - 1) / (0.9 ** -2 - 1));
    assert.equal(good.intervalDays, expected);
    if (target === 0.9) assert.equal(good.label, '1.2月');
  }
  const examGood = previewRatings(card, NOW, { weights, examDateISO: iso(10) })[3];
  assert.deepEqual(examGood, previewRatings(card, NOW, { weights, desiredRetention: 0.95 })[3]);
});

test('难度使用线性阻尼，均值回归指向初始 Easy 难度', () => {
  const weights = [...DEFAULT_WEIGHTS];
  weights[5] = 0.1;
  weights[7] = 0.2;
  const target = 7.4133 - Math.exp(0.3);
  for (const d of [1, 5, 9.9, 10]) {
    const previews = previewRatings(learned('w', { difficulty: d }), NOW, { weights });
    for (const rating of ratings) {
      const damped = d - 3.0194 * (rating - 3) * (10 - d) / 9;
      close(previews[rating].card.difficulty, Math.max(1, Math.min(10, 0.2 * target + 0.8 * damped)));
    }
  }
});

test('连续 10 次到期 Good，稳定性逐次增长且难度向目标收敛', () => {
  let card = createCard('w', NOW);
  const initialD = 7.4133 - Math.exp(2 * 0.8334);
  for (let i = 0; i < 10; i++) {
    const next = reviewCard(card, 3, card.due).card;
    assert.ok(next.stability > card.stability);
    assert.ok(next.difficulty < card.difficulty && next.difficulty > 1);
    close(next.difficulty, 1 + (initialD - 1) * 0.999 ** i);
    assert.equal(next.reps, i + 1);
    assert.equal(next.lapses, 0);
    assert.equal(next.state, 'review');
    card = next;
  }
});

test('跨天成功使用旧 D、S、R 与对应 Hard 惩罚和 Easy 加成', () => {
  const previews = previewRatings(learned('w'), NOW);
  const gain = Math.exp(1.8722) * 6 * 10 ** -0.1666 * Math.expm1(0.796 * 0.1);
  for (const [rating, multiplier] of [[2, 0.6014], [3, 1], [4, 1.8729]]) {
    close(previews[rating].card.stability, 10 * (1 + gain * multiplier));
    assert.equal(previews[rating].card.state, 'review');
  }
  const flat = [...DEFAULT_WEIGHTS];
  flat[10] = 0;
  close(previewRatings(learned('w'), NOW, { weights: flat })[3].card.stability, 10.01);
});

test('距上次 24 小时前后切换公式：同日成功不降稳定度，跨天学习也走长期公式', () => {
  const card = learned('w', { lastReview: NOW - DAY });
  const short = previewRatings(card, NOW - 1);
  const long = previewRatings(card, NOW);
  const shortS = (s, rating) => {
    let inc = Math.exp(0.5425 * (rating - 3 + 0.0912)) * s ** -0.0658;
    if (rating >= 2) inc = Math.max(1, inc);
    return Math.max(0.1, s * inc);
  };
  for (const rating of [2, 3, 4]) close(short[rating].card.stability, shortS(10, rating));
  // 盲审 B05 回归：高稳定度卡 (S=90d) 同日 1 分钟后全部四档严格符合 py-fsrs v6.3.0 官方公式
  const highCard = learned('w90', { stability: 90, difficulty: 5, lastReview: NOW - MINUTE });
  const highShort = previewRatings(highCard, NOW);
  close(highShort[1].card.stability, shortS(90, 1));
  assert.ok(Math.abs(highShort[1].card.stability - 23.7646) < 0.01, `Review 同日 1m Again 应约 23.7646d, 实测 ${highShort[1].card.stability}`);
  assert.ok(highShort[2].card.stability >= 90, 'Hard 同日稳定度 >= 90');
  assert.ok(highShort[3].card.stability >= 90, 'Good 同日稳定度 >= 90');
  assert.ok(highShort[4].card.stability > 90, 'Easy 同日稳定度 > 90');

  const r = (1 + (0.9 ** (-1 / 0.1542) - 1) / 10) ** -0.1542;
  const gain = Math.exp(1.8722) * 6 * 10 ** -0.1666 * Math.expm1(0.796 * (1 - r));
  close(long[3].card.stability, 10 * (1 + gain));
  assert.notEqual(short[3].card.stability, long[3].card.stability);
  // 跨天 (7天后) 的 learning/relearning 卡 Good 必须走长期稳定度增长公式，而非短时公式
  for (const state of ['learning', 'relearning']) {
    const overdue = { ...card, state, stability: 1.2931, difficulty: 5.5, lastReview: NOW - 7 * DAY };
    const stepsLong = previewRatings(overdue, NOW);
    assert.ok(stepsLong[3].card.stability > 5, `${state} 7天后 Good 应显著增长稳定度`);
    const stepsSameDay = previewRatings({ ...card, state, lastReview: NOW - 10 * MINUTE }, NOW);
    for (const rating of ratings) close(stepsSameDay[rating].card.stability, shortS(10, rating));
    assert.equal(stepsSameDay[2].card.state, state);
    assert.equal(stepsSameDay[2].intervalMs, 15 * MINUTE);
  }
});

test('Review 遗忘时只记一次 lapse，5 分钟重学后 Good 回到 Review', () => {
  const start = learned('w', { lapses: 2 });
  const failed = reviewCard(start, 1, NOW).card;
  const expected = 1.4835 * 5 ** -0.0614 * (11 ** 0.2629 - 1) * Math.exp(1.6483 * 0.1);
  close(failed.stability, expected);
  assert.ok(failed.stability < start.stability);
  assert.equal(failed.lapses, 3);
  assert.equal(failed.state, 'relearning');
  assert.equal(failed.due, NOW + 5 * MINUTE);
  const repeated = reviewCard(failed, 1, failed.due).card;
  assert.equal(repeated.lapses, 3);
  assert.equal(repeated.state, 'relearning');
  const recovered = reviewCard(failed, 3, failed.due).card;
  assert.equal(recovered.state, 'review');
  assert.equal(recovered.lapses, 3);
  close(recovered.elapsedDays, 5 / 1440);
  close(recovered.stability, expected ** 0.9342 * Math.exp(0.5425 * 0.0912));
  assert.ok(recovered.scheduledDays >= 1);
});

test('全部状态在极短间隔、舍入并列和长期封顶时维持四档顺序', () => {
  for (const state of ['new', 'learning', 'review', 'relearning']) {
    for (const stability of [0.1, 1, 7, 1e7]) {
      for (const elapsed of [0, 0.99, 1, 10000]) {
        const card = learned('w', { state, stability, lastReview: NOW - elapsed * DAY });
        for (const cap of [2, 3650]) {
          const previews = previewRatings(card, NOW, { maxIntervalDays: cap });
          ordered(previews);
          assert.equal(previews[1].intervalMs, 5 * MINUTE);
          assert.ok(previews[3].intervalDays >= 1 && previews[4].intervalDays <= cap);
        }
      }
    }
  }
});

test('封顶时不同的间隔在按钮上仍能区分，记忆稳定性不受排程上限影响', () => {
  const card = learned('long', { stability: 1000 });
  const capped = previewRatings(card, NOW, { maxIntervalDays: 100 });
  const normal = previewRatings(card, NOW);
  ordered(capped);
  assert.equal(capped[3].label, '99天');
  assert.equal(capped[4].label, '100天');
  for (const rating of ratings) assert.equal(capped[rating].card.stability, normal[rating].card.stability);
});

test('预览和提交逐档一致，输入、备注、星标和其他档的历史记录不受影响', () => {
  const card = Object.freeze(learned('w', {
    note: '重点词', starred: true, rtHistory: Object.freeze([1200, 2300])
  }));
  const options = { rtMs: 3456, desiredRetention: 0.94 };
  const previews = previewRatings(card, NOW, options);
  for (const rating of ratings) {
    const next = reviewCard(card, rating, NOW, options);
    assert.deepEqual(next.card, previews[rating].card);
    assert.equal(next.log.rating, rating);
    assert.equal(next.log.retrievability, 0.9);
    assert.equal(next.log.rtMs, 3456);
    assert.ok(next.card.starred && next.card.note === '重点词');
  }
  previews[1].card.rtHistory.push(1);
  assert.deepEqual(previews[2].card.rtHistory, [1200, 2300, 3456]);
  assert.deepEqual(card.rtHistory, [1200, 2300]);
  for (const invalid of [0, 5, 2.5, NaN, '3']) {
    assert.throws(() => reviewCard(card, invalid, NOW), RangeError);
  }
});

test('考前 90/60/30/14 天边界、当天、失效考期与上下限', () => {
  for (const [days, expected] of [
    [180, 0.9], [91, 0.9], [90, 0.91], [61, 0.91], [60, 0.92], [45, 0.92],
    [31, 0.92], [30, 0.94], [15, 0.94], [14, 0.95], [10, 0.95], [0, 0.95], [-1, 0.9]
  ]) assert.equal(effectiveRetention(0.9, iso(days), NOW), expected);
  for (const absent of [undefined, null, '', 'invalid', '2026-02-30', '2026-01-09']) {
    assert.equal(effectiveRetention(0.88, absent, NOW), 0.88);
  }
  assert.equal(effectiveRetention(0.9, '2026-01-10', NOW), 0.95);
  assert.equal(effectiveRetention(0.9, '2026-02-09', NOW), 0.94);
  assert.equal(effectiveRetention(0.95, iso(10), NOW), 0.96);
  assert.equal(effectiveRetention(0.5, null, NOW), 0.8);
});

test('反应时采用作答前个人中位数，慢回忆提醒不改变评分', () => {
  const card = learned('w', { rtHistory: [1000, 1500, 2000] });
  const rtBaseline = Object.freeze([5000, 2000, 4000, 1000]);
  const response = (rating, rtMs) => reviewCard(card, rating, NOW, { rtMs, rtBaseline });
  const slow = response(3, 6601);
  assert.equal(slow.rtTelemetry.medianRt, 3000);
  close(slow.rtTelemetry.thresholdMs, 6600);
  assert.equal(slow.rtTelemetry.slowRecallWarning, true);
  assert.match(slow.rtTelemetry.message, /[\u4e00-\u9fa5]/);
  assert.equal(slow.log.rating, 3);
  assert.equal(slow.card.stability, response(3, 1000).card.stability);
  assert.equal(slow.card.due, response(3, 1000).card.due);
  assert.equal(response(4, 7000).rtTelemetry.slowRecallWarning, true);
  for (const [rating, ms] of [[1, 9999], [2, 9999], [3, 6600], [4, 2500], [3, undefined]]) {
    assert.equal(response(rating, ms).rtTelemetry.slowRecallWarning, false);
  }
});

test('单词反应时保留最近 8 次，严格超过 4500 ms 才提示', () => {
  const history = [500, 700, 800, 900, 1100, 1000, 600, 1400];
  const card = learned('w', { rtHistory: history });
  const slow = reviewCard(card, 3, NOW, { rtMs: 4501 });
  assert.equal(slow.rtTelemetry.medianRt, 850);
  assert.equal(slow.rtTelemetry.slowRecallWarning, true);
  assert.deepEqual(slow.card.rtHistory, [...history.slice(1), 4501]);
  assert.equal(reviewCard(card, 3, NOW, { rtMs: 4500 }).rtTelemetry.slowRecallWarning, false);
  assert.deepEqual(reviewCard(card, 4, NOW).card.rtHistory, history);
});

const entry = (word, extra = {}) => ({ id: 'w_' + word, word, category: 'a', ...extra });
const names = result => result.queue.map(w => w.word);

test('到期学习卡优先、复习卡按 R 升序、新词按剩余额度，筛选模式互不串入', () => {
  const words = ['new1', 'strong', 'future', 'new2', 'weak', 'learn', 'again'].map(w => entry(w));
  words.push(entry('other', { category: 'b' }), entry('weak'));
  const progress = new Map([
    ['w_strong', learned('w_strong', { stability: 80, due: NOW - DAY })],
    ['w_weak', learned('w_weak', { stability: 1 })],
    ['w_future', learned('w_future', { due: NOW + 1 })],
    ['w_learn', learned('w_learn', { state: 'learning', due: NOW - 1000 })],
    ['w_again', learned('w_again', { state: 'relearning', due: NOW - 3000 })],
    ['w_new2', createCard('w_new2', NOW)]
  ]);
  const get = opts => names(buildStudyQueue(words, progress, NOW, { category: 'a', ...opts }));
  assert.deepEqual(get({ dailyNewLimit: 2, todayNewCount: 1 }), ['again', 'learn', 'weak', 'strong', 'new1']);
  assert.deepEqual(get({ mode: 'review', dailyReviewLimit: 1 }), ['again', 'learn', 'weak']);
  assert.deepEqual(get({ mode: 'new' }), ['new1', 'new2']);
  assert.deepEqual(get({ dailyReviewLimit: 0, todayNewCount: 30 }), ['again', 'learn']);
  assert.deepEqual(get({ category: 'b' }), ['other']);
  assert.deepEqual(get({ mode: 'new', dailyNewLimit: 0 }), []);
  assert.deepEqual(names(buildStudyQueue([], {}, NOW)), []);
});

test('默认额度为 120 张复习卡和 20 个新词，保留最易遗忘的卡片', () => {
  const words = Array.from({ length: 145 }, (_, i) => entry('term' + i));
  const progress = Object.fromEntries(words.slice(0, 122).map((w, i) =>
    [w.id, learned(w.id, { stability: 122 - i })]));
  const result = buildStudyQueue(words, progress, NOW);
  assert.equal(result.queue.length, 140);
  assert.equal(result.queue[0], words[121]);
  assert.equal(result.queue[119], words[2]);
  assert.equal(result.queue[120], words[122]);
  assert.equal(result.queue[139], words[141]);
});

test('六组医学易混词在新词和复习队列均不相邻，间距诊断与实际位置一致', () => {
  const families = [
    ['dyspnea', 'dysphagia', 'dyspepsia', 'dysplasia'],
    ['ileum', 'ilium'],
    ['bacteremia', 'septicemia', 'viremia'],
    ['incidence', 'prevalence', 'morbidity', 'mortality'],
    ['efficacy', 'effectiveness', 'efficiency'],
    ['remission', 'relapse', 'recurrence', 'exacerbation']
  ];
  const words = families.flatMap(group => group.map(term => entry(term, {
    confusables: group.filter(other => other !== term).map(word => ({ word, diff: '辨析' }))
  })));
  const reviews = Object.fromEntries(words.map(w => [w.id, learned(w.id)]));
  for (const progress of [{}, reviews]) {
    const result = buildStudyQueue(words, progress, NOW);
    const order = names(result);
    assert.deepEqual(new Set(order), new Set(words.map(w => w.word)));
    assert.equal(order.length, words.length);
    let min = order.length;
    for (const family of families) {
      const positions = family.map(w => order.indexOf(w)).sort((a, b) => a - b);
      for (let i = 1; i < positions.length; i++) min = Math.min(min, positions[i] - positions[i - 1]);
    }
    const stats = result.interleavingStats;
    assert.ok(min >= 4, '最小下标差 ' + min + '，顺序 ' + order.join(', '));
    assert.equal(stats.minObservedGap, min);
    assert.equal(stats.adjacentConflicts, 0);
    assert.equal(stats.conflictsAfter, 0);
    assert.ok(stats.conflictsBefore > 0 && stats.reordered > 0);
    assert.deepEqual(buildStudyQueue(words, progress, NOW), result);
  }
});

test('识别反向 ID、单侧词面和共享词素，忽略短词素，跨层边界仍避让', () => {
  const first = entry('a', { morphemes: [{ part: 'Cardio-' }, { part: 'neo' }] });
  const words = [
    first, entry('b', { confusables: ['w_a'] }), entry('c', { confusables: ['A'] }),
    entry('d', { morphemes: [{ part: 'cardio' }] }), entry('e', { morphemes: [{ part: 'neo' }] }),
    entry('f'), entry('g')
  ];
  const progress = { w_a: learned('w_a') };
  const result = buildStudyQueue(words, progress, NOW);
  assert.equal(result.queue[0], first);
  assert.deepEqual(names(result), ['a', 'e', 'f', 'g', 'b', 'c', 'd']);
  assert.equal(result.interleavingStats.conflictsAfter, 0);
  const limited = buildStudyQueue(words, progress, NOW, { dailyNewLimit: 1 });
  assert.deepEqual(names(limited), ['a', 'e']);
});

test('全部词条共享词素时仍返回完整队列，如实报告无法满足的间距', () => {
  const words = ['x', 'y', 'z'].map(word => entry(word, { morphemes: [{ part: 'itis' }] }));
  const { queue, interleavingStats } = buildStudyQueue(words, {}, NOW, { minConfusableGap: 3 });
  assert.equal(queue.length, 3);
  assert.equal(interleavingStats.conflictsAfter, 3);
  assert.equal(interleavingStats.adjacentConflicts, 2);
  assert.equal(interleavingStats.minObservedGap, 1);
  assert.equal(buildStudyQueue(words, {}, NOW, { minConfusableGap: 1 }).interleavingStats.conflictsAfter, 0);
});

test('14 天预报按本地日历分桶，逾期归今天，均值取对应复习时刻', () => {
  const progress = {
    overdue: learned('overdue', { due: NOW - DAY }),
    today: learned('today', { state: 'learning', lastReview: NOW }),
    tomorrow: learned('tomorrow', { due: NOW + DAY, lastReview: NOW, stability: 1 }),
    last: learned('last', { due: NOW + 13 * DAY, state: 'relearning' }),
    outside: learned('outside', { due: NOW + 14 * DAY }),
    fresh: createCard('fresh', NOW)
  };
  const fc = forecastWorkload(progress, NOW);
  assert.equal(fc.days.length, 14);
  assert.deepEqual(fc.days.map(d => d.dueCount), [2, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1]);
  assert.equal(fc.days[0].date, '2026-01-10');
  assert.equal(fc.days[13].date, '2026-01-23');
  close(fc.days[0].avgRetrievability, 0.95);
  close(fc.days[1].avgRetrievability, 0.9);
  assert.equal(fc.days[2].avgRetrievability, 0);
  assert.equal(fc.examPrediction, null);
  finiteTree(fc);
});

test('本地午夜前后即使只差一分钟，也归入不同的复习日', () => {
  const now = new Date(2026, 2, 7, 23, 59).getTime();
  const next = new Date(2026, 2, 8, 0, 0).getTime();
  const third = new Date(2026, 2, 9, 0, 0).getTime();
  const result = forecastWorkload({
    a: learned('a', { due: now }), b: learned('b', { due: next }), c: learned('c', { due: third })
  }, now, 3, { examDateISO: '2026-03-09' });
  assert.deepEqual(result.days.map(d => d.dueCount), [1, 1, 1]);
  assert.equal(result.examPrediction.daysUntilExam, 2);
});

test('考日稳固词同时满足 Review、S 和考试日 R，跨预测窗口也计入', () => {
  const cards = [
    learned('solid', { stability: 100, due: NOW + 90 * DAY }),
    learned('old', { stability: 21, lastReview: NOW - 200 * DAY }),
    learned('short', { stability: 20, lastReview: NOW }),
    learned('step', { stability: 100, state: 'relearning' }),
    createCard('fresh', NOW)
  ];
  const progress = new Map(cards.map(card => [card.wordId, card]));
  const forecast = forecastWorkload(progress, NOW, 14, { examDate: iso(10), desiredRetention: 0.95 });
  assert.equal(forecast.estimatedMasteredOnExam, 1);
  assert.deepEqual(forecast.examPrediction, {
    daysUntilExam: 10, estimatedMasteredOnExam: 1, desiredRetention: 0.95
  });
  const alias = forecastWorkload(progress, NOW, 14, { examDateISO: iso(10) });
  assert.deepEqual(alias, forecast);
  assert.equal(forecastWorkload(progress, NOW, 14, { examDate: iso(-1) }).examPrediction, null);
});

test('遗忘曲线覆盖当前时刻和 3S，采样点与公式逐点一致', () => {
  const card = learned('curve');
  const weights = [...DEFAULT_WEIGHTS];
  weights[20] = 0.3;
  assert.equal(sampleForgettingCurve(card, NOW).length, 30);
  const points = sampleForgettingCurve(card, NOW, 31, weights);
  assert.equal(points.length, 31);
  assert.deepEqual(points[0], { day: 0, r: 1 });
  assert.deepEqual(points[10], { day: 10, r: 0.9 });
  for (let i = 1; i < points.length; i++) {
    assert.ok(points[i].day > points[i - 1].day && points[i].r < points[i - 1].r);
    close(points[i].r, retrievability(card, card.lastReview + points[i].day * DAY, weights));
  }
  assert.deepEqual(sampleForgettingCurve(card, NOW, 0), []);
  assert.deepEqual(sampleForgettingCurve(card, NOW, 1), [{ day: 0, r: 1 }]);
  assert.ok(sampleForgettingCurve(card, NOW + 90 * DAY).at(-1).day >= 100);
});

test('空进度、未来时间戳、超长时差与损坏权重都产生有限输出', () => {
  for (const empty of [null, {}, new Map()]) {
    const forecast = forecastWorkload(empty, NOW, 14, { examDateISO: iso(45) });
    assert.equal(forecast.days.length, 14);
    assert.ok(forecast.days.every(d => d.dueCount === 0 && d.avgRetrievability === 0));
    assert.equal(forecast.estimatedMasteredOnExam, 0);
    assert.deepEqual(forecastWorkload(empty, NOW, 0).days, []);
  }
  const future = learned('future', { lastReview: NOW + DAY });
  assert.equal(retrievability(future, NOW), 1);
  assert.equal(reviewCard(future, 3, NOW).card.elapsedDays, 0);
  const ancient = learned('ancient', { lastReview: null, elapsedDays: Number.MAX_VALUE });
  assert.ok(retrievability(ancient, NOW) >= 0 && retrievability(ancient, NOW) < 0.01);
  finiteTree(sampleForgettingCurve(ancient, NOW));
  finiteTree(forecastWorkload({ future, ancient }, NOW));
  const invalid = learned('invalid', { stability: NaN, difficulty: Infinity, rtHistory: [NaN, -1] });
  for (const weights of [[], Array(21), Array(21).fill(0), Array(21).fill(Infinity)]) {
    assert.equal(retrievability(learned('w'), NOW, weights), 0.9);
    ordered(previewRatings(invalid, NOW, { weights, desiredRetention: NaN, maxIntervalDays: -1 }));
    finiteTree(reviewCard(invalid, 1, NOW, { weights, rtMs: Infinity }));
  }
  ordered(previewRatings(ancient, NOW));
});

let passed = 0;
for (const { name, run } of groups) {
  try {
    run();
    passed++;
    console.log('PASS  ' + name);
  } catch (error) {
    console.error('FAIL  ' + name, error);
    process.exitCode = 1;
  }
}
const failed = groups.length - passed;
console.log('\n' + passed + '/' + groups.length + ' PASS | ' + failed + ' FAIL | '
  + (passed / groups.length * 100).toFixed(0) + '% PASS');
