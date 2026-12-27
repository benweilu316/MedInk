/**
 * 杏林词砚 · FSRS-6。时间戳和反应时用毫秒，S、elapsedDays、scheduledDays 用天。
 * 浏览器用 window.MedInkFSRS，Node 可 require、默认 import 或按名称 import。
 * 函数不改输入。传入固定的 nowMs 可重放同一次评分，没有随机间隔扰动。
 * 公式参考 https://github.com/open-spaced-repetition/awesome-fsrs/wiki/The-Algorithm#fsrs-6
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    factory(module.exports);
  } else {
    const api = {};
    factory(api);
    root.MedInkFSRS = api;
    if (typeof define === 'function' && define.amd) define([], () => api);
  }
})(typeof window !== 'undefined' ? window : globalThis, function (exports) {
  'use strict';

  const MINUTE = 60000;
  const DAY = 86400000;
  const MAX_DATE_MS = 8640000000000000;
  const MAX_INTERVAL_DAYS = Math.floor((Number.MAX_SAFE_INTEGER - MAX_DATE_MS) / DAY);
  const DEFAULT_WEIGHTS = Object.freeze([
    0.212, 1.2931, 2.3065, 8.2956, 6.4133, 0.8334, 3.0194,
    0.001, 1.8722, 0.1666, 0.796, 1.4835, 0.0614, 0.2629,
    1.6483, 0.6014, 1.8729, 0.5425, 0.0912, 0.0658, 0.1542
  ]);

  const finite = (value, fallback) => Number.isFinite(value) ? value : fallback;
  const clamp = (value, low, high) => value >= low ? Math.min(value, high) : low;
  const count = (value, fallback = 0) =>
    clamp(Math.floor(finite(value, fallback)), 0, Number.MAX_SAFE_INTEGER);
  const timestamp = ms => Number.isFinite(ms)
    ? Math.trunc(clamp(ms, -MAX_DATE_MS, MAX_DATE_MS)) : Date.now();
  const factor = w => Math.pow(0.9, -1 / w[20]) - 1;

  // 模型参数必须整组有效。避免稀疏数组、非法衰减或分母下溢污染后续记录。
  function weightsOf(w) {
    if (!w || w === DEFAULT_WEIGHTS || w.length !== 21) return DEFAULT_WEIGHTS;
    for (let i = 0; i < 21; i++) if (!Number.isFinite(w[i])) return DEFAULT_WEIGHTS;
    const f = factor(w);
    return w[20] > 0 && f > 0 && Number.isFinite(f) ? w : DEFAULT_WEIGHTS;
  }

  /**
   * @typedef {object} CardState
   * @property {string} wordId
   * @property {'new'|'learning'|'review'|'relearning'} state
   * @property {number} due 下次到期的 epoch 毫秒
   * @property {number} stability 稳定性，单位为天
   * @property {number} difficulty 1 至 10
   * @property {number} elapsedDays 最近两次作答的实际间隔
   * @property {number} scheduledDays 下次复习的计划间隔
   * @property {number} reps
   * @property {number} lapses 从 review 进入 relearning 的次数
   * @property {number|null} lastReview 上次作答的 epoch 毫秒
   * @property {number[]} rtHistory 最近 8 次有效反应时，单位为毫秒
   * @property {boolean} starred
   * @property {string} note
   */

  /**
   * 生成一张到期的新卡。首次评分时才初始化记忆强度及难度。
   * @returns {CardState}
   */
  function createCard(wordId, nowMs) {
    return {
      wordId: String(wordId), state: 'new', due: timestamp(nowMs),
      stability: 0, difficulty: 5, elapsedDays: 0, scheduledDays: 0,
      reps: 0, lapses: 0, lastReview: null, rtHistory: [], starred: false, note: ''
    };
  }

  function elapsedSince(card, now) {
    // lastReview = 0 是有效时间戳。时钟回拨不能产生负的复习时长。
    return Number.isFinite(card.lastReview)
      ? Math.max(0, (now - card.lastReview) / DAY)
      : Math.max(0, finite(card.elapsedDays, 0));
  }

  function curve(elapsedDays, stability, w) {
    const t = clamp(elapsedDays, 0, Number.MAX_VALUE);
    const s = clamp(stability, 1e-4, Number.MAX_VALUE);
    if (t === s) return 0.9;
    const decay = -w[20];
    return clamp(Math.pow(1 + factor(w) * t / s, decay), 0, 1);
  }

  /** 卡片当前提取概率。也支持 retrievability(elapsedDays, stability, weights)。 */
  function retrievability(card, nowMs, weights) {
    const w = weightsOf(weights);
    if (typeof card === 'number') return curve(card, nowMs, w);
    return curve(elapsedSince(card, timestamp(nowMs)), card.stability, w);
  }

  function nextInterval(stability, desiredRetention, maxIntervalDays = 3650, w = DEFAULT_WEIGHTS) {
    const days = desiredRetention === 0.9 ? stability
      : (stability / factor(w)) * (Math.pow(desiredRetention, -1 / w[20]) - 1);
    return clamp(Math.round(days), 1, maxIntervalDays);
  }

  function initStability(rating, w) {
    return Math.max(0.1, w[rating - 1]);
  }

  function initDifficulty(rating, w) {
    return clamp(w[4] - Math.exp(w[5] * (rating - 1)) + 1, 1, 10);
  }

  function nextDifficulty(d, rating, w) {
    const deltaD = -w[6] * (rating - 3);
    const nextD = d + deltaD * (10 - d) / 9;
    return clamp(w[7] * initDifficulty(4, w) + (1 - w[7]) * nextD, 1, 10);
  }

  // 以下三个分支均使用评分前的 S、D、R。入口已将 S 限为至少 0.1 天。
  // 遵循 FSRS-6 官方公式：同日成功回忆 (rating >= 2) 增长倍数不低于 1，杜绝高稳定度卡同日 Good 反降。
  function shortTermStability(s, rating, w) {
    let inc = Math.exp(w[17] * (rating - 3 + w[18])) * Math.pow(s, -w[19]);
    if (rating >= 2) inc = Math.max(1, inc);
    const updated = s * inc;
    return clamp(updated, 0.1, Number.MAX_VALUE);
  }

  function nextRecallStability(s, d, r, rating, w) {
    const hardPenalty = rating === 2 ? w[15] : 1;
    const easyBonus = rating === 4 ? w[16] : 1;
    const sInc = Math.exp(w[8]) * (11 - d) * Math.pow(s, -w[9])
      * (Math.exp(w[10] * (1 - r)) - 1) * hardPenalty * easyBonus;
    return clamp(s * (1 + sInc), s + 0.01, Number.MAX_VALUE);
  }

  function nextForgetStability(s, d, r, w) {
    const sForget = w[11] * Math.pow(d, -w[12]) * (Math.pow(s + 1, w[13]) - 1)
      * Math.exp(w[14] * (1 - r));
    return clamp(sForget, 0.1, s);
  }

  // 使用本地日历日分桶，避免夏令时和 UTC 零点造成错日。
  function calendarDay(ms) {
    return Math.floor((ms - new Date(ms).getTimezoneOffset() * MINUTE) / DAY);
  }

  function examInfo(iso, now) {
    if (typeof iso !== 'string' || !/^\d{4}-\d{2}-\d{2}(?:T|$)/.test(iso)) return null;
    const date = iso.slice(0, 10);
    const day = Date.parse(date);
    if (!Number.isFinite(day) || new Date(day).toISOString().slice(0, 10) !== date) return null;
    // 只有日期时，考试当天一直有效。有具体时刻时，按精确时差判断。
    if (iso.length === 10) {
      const days = day / DAY - calendarDay(now);
      return days < 0 ? null : { days, at: Math.max(now, Date.parse(date + 'T00:00:00')) };
    }
    const at = Date.parse(iso);
    return Number.isFinite(at) && at >= now ? { days: (at - now) / DAY, at } : null;
  }

  /** 距考期 90/60/30/14 天内分别增加 1/2/4/5 个百分点。 */
  function effectiveRetention(baseRetention, examDateISO, nowMs) {
    const base = clamp(finite(baseRetention, 0.9), 0.8, 0.96);
    const exam = examInfo(examDateISO, timestamp(nowMs));
    if (!exam || exam.days > 90) return base;
    const bonus = exam.days <= 14 ? 5 : exam.days <= 30 ? 4 : exam.days <= 60 ? 2 : 1;
    return Math.min(0.96, (base * 100 + bonus) / 100);
  }

  function intervalLabel(ms) {
    if (ms < DAY) return Math.round(ms / MINUTE) + '分钟';
    const days = ms / DAY;
    return days < 30 ? days + '天' : Number((days / 30).toFixed(1)) + '月';
  }

  const validRt = ms => Number.isFinite(ms) && ms >= 0 && ms <= Number.MAX_SAFE_INTEGER;
  const samples = values => Array.isArray(values) ? values.filter(validRt) : [];

  /**
   * 预览 Again / Hard / Good / Easy，键为 1..4。
   * options 可指定 weights、desiredRetention（默认 0.90）、examDateISO、
   * maxIntervalDays（默认 3650，整日排程至少需 2 天）及 rtMs。
   * 每项含独立的 card、intervalMs、intervalDays（分钟用小数天表示）和 label。
   */
  function previewRatings(card, nowMs, options = {}) {
    const now = timestamp(nowMs);
    const w = weightsOf(options.weights);
    const target = effectiveRetention(
      options.desiredRetention !== undefined && options.desiredRetention !== null
        ? options.desiredRetention
        : options.baseRetention,
      options.examDateISO, now);
    const cap = clamp(count(options.maxIntervalDays, 3650), 2, MAX_INTERVAL_DAYS);
    const fresh = card.state === 'new';
    const reviewing = card.state === 'review';
    const elapsedDays = fresh ? 0 : elapsedSince(card, now);
    const s = clamp(card.stability, 0.1, Number.MAX_VALUE);
    const d = clamp(finite(card.difficulty, 5), 1, 10);
    const r = curve(elapsedDays, card.stability, w);
    const history = samples(card.rtHistory);
    if (validRt(options.rtMs)) history.push(options.rtMs);

    const result = {};
    for (let rating = 1; rating <= 4; rating++) {
      // 只有离开 review 的 Again 记一次遗忘。重学中重复 Again 走短时分支。
      const lapse = reviewing && rating === 1;
      let stability;
      if (fresh) stability = initStability(rating, w);
      else if (elapsedDays < 1) stability = shortTermStability(s, rating, w);
      else if (lapse || rating === 1) stability = nextForgetStability(s, d, r, w);
      else stability = nextRecallStability(s, d, r, rating, w);

      const step = rating === 1 || (rating === 2 && !reviewing);
      const state = step ? (lapse || card.state === 'relearning' ? 'relearning' : 'learning') : 'review';
      result[rating] = {
        intervalMs: step ? (rating === 1 ? 5 : 15) * MINUTE
          : nextInterval(stability, target, cap, w) * DAY,
        card: {
          wordId: String(card.wordId), state, stability,
          difficulty: fresh ? initDifficulty(rating, w) : nextDifficulty(d, rating, w),
          elapsedDays, lastReview: now,
          reps: count(count(card.reps) + 1), lapses: count(count(card.lapses) + Number(lapse)),
          rtHistory: history.slice(-8), starred: Boolean(card.starred), note: String(card.note != null ? card.note : '')
        }
      };
    }
    // 排程约束只调整间隔，保留模型估算的 S。封顶时也要为 Easy 留出一天。
    const hard = result[2], good = result[3], easy = result[4];
    good.intervalMs = Math.min(good.intervalMs, (cap - 1) * DAY);
    hard.intervalMs = Math.min(hard.intervalMs, good.intervalMs);
    easy.intervalMs = Math.max(easy.intervalMs, good.intervalMs + DAY);
    for (const item of Object.values(result)) {
      item.intervalDays = item.intervalMs / DAY;
      item.label = intervalLabel(item.intervalMs);
      item.card.scheduledDays = item.intervalDays;
      item.card.due = now + item.intervalMs;
    }
    // 月份舍入可能把不同间隔显示成同一选项，例如 99 天与 100 天。
    if (good.label === easy.label || (hard.label === good.label && hard.intervalMs < good.intervalMs)) {
      for (const item of [hard, good, easy]) {
        if (item.intervalDays >= 1) item.label = item.intervalDays + '天';
      }
    }
    return result;
  }

  /** 用本次作答之前的个人 rtBaseline，缺失时用该词最近 8 次记录。 */
  function telemetry(card, rating, options) {
    const baseline = samples(options.rtBaseline);
    const times = baseline.length ? baseline : samples(card.rtHistory).slice(-8);
    times.sort((a, b) => a - b);
    const mid = Math.floor(times.length / 2);
    const medianRt = !times.length ? 0 : times.length % 2 ? times[mid]
      : (times[mid - 1] + times[mid]) / 2;
    const rtMs = validRt(options.rtMs) ? options.rtMs : null;
    const thresholdMs = Math.max(4500, medianRt * 2.2);
    const slowRecallWarning = rating >= 3 && rtMs !== null && rtMs > thresholdMs;
    const message = slowRecallWarning ? '这次回想稍久，可以结合例句再巩固一下。' : '';
    return { rtMs, medianRt, thresholdMs, slowRecallWarning, message };
  }

  /**
   * 应用与预览相同的排程。可传 options.rtMs 和作答前的 options.rtBaseline 数组。
   * 返回 { card, log, rtTelemetry }。rtTelemetry 包含 rtMs、medianRt、thresholdMs、
   * slowRecallWarning 布尔值和 message 提醒文案，提示不影响分数或间隔。
   */
  function reviewCard(card, rating, nowMs, options = {}) {
    if (!Number.isInteger(rating) || rating < 1 || rating > 4) {
      throw new RangeError('rating 必须是 1、2、3 或 4');
    }
    const now = timestamp(nowMs);
    const { card: next, intervalMs } = previewRatings(card, now, options)[rating];
    const rtTelemetry = telemetry(card, rating, options);
    const log = {
      wordId: next.wordId, rating, reviewedAt: now, rtMs: rtTelemetry.rtMs,
      stateBefore: card.state, stateAfter: next.state, elapsedDays: next.elapsedDays,
      scheduledDays: next.scheduledDays, intervalMs, due: next.due,
      stability: next.stability, difficulty: next.difficulty,
      retrievability: card.state === 'new' ? 0 : retrievability(card, now, options.weights)
    };
    return { card: next, log, rtTelemetry };
  }

  const normalize = text => String(text != null ? text : '').trim().toLowerCase();

  // ==================== NEURO ANTI-INTERFERENCE (ORTHO + SEMANTIC + LCS) ====================
  const CN_STOP_RE = /[的了和与或在为是有不一种性症病学化度率之于被对将把使作以及及其可于后前中内上下大小多高低温无非重轻急性慢性临床]/g;

  function chineseBigrams(cn) {
    const raw = String(cn != null ? cn : '');
    const chunks = raw.replace(/[^\u4e00-\u9fff]+/g, ' ').trim().split(/\s+/);
    const grams = new Set();
    for (const chunk of chunks) {
      const cleaned = chunk.replace(CN_STOP_RE, '');
      if (cleaned.length < 2) continue;
      for (let i = 0; i < cleaned.length - 1; i++) {
        grams.add(cleaned.slice(i, i + 2));
      }
    }
    return grams;
  }

  function damerauDistance(a, b, maxDist = 2) {
    const la = a.length, lb = b.length;
    if (Math.abs(la - lb) > maxDist) return maxDist + 1;
    if (a === b) return 0;
    const prev2 = new Array(lb + 1);
    let prev = new Array(lb + 1);
    let curr = new Array(lb + 1);
    for (let j = 0; j <= lb; j++) prev[j] = j;
    for (let i = 1; i <= la; i++) {
      curr[0] = i;
      let rowMin = i;
      for (let j = 1; j <= lb; j++) {
        const cost = a[i - 1] === b[j - 1] ? 0 : 1;
        let v = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
        if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
          v = Math.min(v, prev2[j - 2] + 1);
        }
        curr[j] = v;
        if (v < rowMin) rowMin = v;
      }
      if (rowMin > maxDist) return maxDist + 1;
      for (let j = 0; j <= lb; j++) { prev2[j] = prev[j]; prev[j] = curr[j]; }
    }
    return prev[lb];
  }

  function commonPrefixLen(a, b) {
    const n = Math.min(a.length, b.length);
    let i = 0;
    while (i < n && a[i] === b[i]) i++;
    return i;
  }

  function commonSuffixLen(a, b) {
    const n = Math.min(a.length, b.length);
    let i = 0;
    while (i < n && a[a.length - 1 - i] === b[b.length - 1 - i]) i++;
    return i;
  }

  function isOrthographicallySimilar(rawA, rawB) {
    const a = normalize(rawA).replace(/[^a-z]/g, '');
    const b = normalize(rawB).replace(/[^a-z]/g, '');
    if (!a || !b || a === b || a.length < 4 || b.length < 4) return false;
    const minLen = Math.min(a.length, b.length);
    const maxLen = Math.max(a.length, b.length);
    const d = damerauDistance(a, b, 2);
    if (d === 1 && minLen >= 4) return true;
    const pre = commonPrefixLen(a, b);
    const suf = commonSuffixLen(a, b);
    if (d === 2 && minLen >= 6 && (pre >= 2 || suf >= 3)) return true;
    // Medical / academic prefix+suffix confusables like dyspnea vs dysphagia, hypertrophy vs hyperplasia
    if (minLen >= 6 && maxLen - minLen <= 4 && pre >= 5) return true;
    if (minLen >= 6 && maxLen - minLen <= 3 && pre >= 4 && (suf >= 1 || damerauDistance(a, b, 4) <= 4)) return true;
    if (minLen >= 7 && Math.abs(a.length - b.length) <= 3 && a[0] === b[0] && pre >= 2 && suf >= 5) return true;
    return false;
  }

  function diffWordLetters(baseWord, neighborWord) {
    const a = String(baseWord || '');
    const b = String(neighborWord || '');
    const al = a.toLowerCase(), bl = b.toLowerCase();
    const m = al.length, n = bl.length;
    if (!n) return [];
    const dp = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1));
    for (let i = m - 1; i >= 0; i--) {
      for (let j = n - 1; j >= 0; j--) {
        dp[i][j] = al[i] === bl[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
    const matchedB = new Uint8Array(n);
    let i = 0, j = 0;
    while (i < m && j < n) {
      if (al[i] === bl[j]) { matchedB[j] = 1; i++; j++; }
      else if (dp[i + 1][j] >= dp[i][j + 1]) i++;
      else j++;
    }
    const segs = [];
    for (let k = 0; k < n; k++) {
      const isDiff = !matchedB[k];
      if (segs.length && segs[segs.length - 1].diff === isDiff) segs[segs.length - 1].text += b[k];
      else segs.push({ text: b[k], diff: isDiff });
    }
    return segs;
  }

  function findConfusableNeighbors(targetWord, pool, progressMap, maxCount = 4) {
    if (!targetWord || !targetWord.word) return [];
    const tName = normalize(targetWord.word);
    const tId = normalize(targetWord.id);
    const tGrams = chineseBigrams(targetWord.cn);
    const byName = new Map();
    for (const w of pool || []) {
      if (w && w.word) byName.set(normalize(w.word), w);
    }
    const isLearned = (w) => {
      if (!w || !progressMap) return false;
      const c = progressMap instanceof Map ? progressMap.get(w.id) : progressMap[w.id];
      return !!(c && (c.reps > 0 || c.state !== 'new'));
    };
    const isLapsed = (w) => {
      if (!w || !progressMap) return false;
      const c = progressMap instanceof Map ? progressMap.get(w.id) : progressMap[w.id];
      return !!(c && c.lapses > 0);
    };

    const results = [];
    const seen = new Set([tName]);

    // 1. Expert curated confusables first
    for (const cf of targetWord.confusables || []) {
      const cname = normalize(typeof cf === 'string' ? cf : (cf ? cf.word : ''));
      if (!cname || seen.has(cname)) continue;
      seen.add(cname);
      const linked = byName.get(cname);
      results.push({
        word: linked ? linked.word : (typeof cf === 'string' ? cf : cf.word),
        id: linked ? linked.id : null,
        cn: linked ? linked.cn : '',
        kind: 'expert',
        learned: isLearned(linked),
        lapsed: isLapsed(linked),
        diffText: typeof cf === 'string' ? (linked ? linked.cn : '') : (cf.diff || (linked ? linked.cn : '')),
        diffSegments: diffWordLetters(targetWord.word, linked ? linked.word : (typeof cf === 'string' ? cf : cf.word)),
        score: 100 + (isLearned(linked) ? 20 : 0) + (isLapsed(linked) ? 15 : 0)
      });
    }

    // 2. Auto-detected orthographic & semantic neighbors across the active pool (works for CET6/IELTS too!)
    const autoHits = [];
    const tClean = tName.replace(/[^a-z]/g, '');
    for (const w of pool || []) {
      if (!w || !w.word) continue;
      const wName = normalize(w.word);
      if (seen.has(wName) || normalize(w.id) === tId) continue;
      const ortho = isOrthographicallySimilar(tName, wName);
      let semOverlap = 0;
      if (tGrams.size > 0 && w.cn) {
        const wGrams = chineseBigrams(w.cn);
        for (const g of tGrams) if (wGrams.has(g)) semOverlap++;
      }
      if (!ortho && semOverlap === 0) continue;
      const d = damerauDistance(tClean, wName.replace(/[^a-z]/g, ''), 2);
      const kind = ortho ? 'ortho' : 'semantic';
      const learned = isLearned(w);
      const lapsed = isLapsed(w);
      const score = (ortho ? (d <= 1 ? 70 : 52) : (26 + Math.min(20, semOverlap * 10)))
        + (learned ? 25 : 0) + (lapsed ? 15 : 0)
        + (w.category === targetWord.category ? 6 : 0);
      autoHits.push({
        word: w.word,
        id: w.id,
        cn: w.cn || '',
        kind,
        learned,
        lapsed,
        diffText: w.cn || '',
        diffSegments: ortho ? diffWordLetters(targetWord.word, w.word) : [{ text: w.word, diff: false }],
        score
      });
    }
    autoHits.sort((a, b) => b.score - a.score);
    for (const h of autoHits) {
      if (results.length >= maxCount) break;
      if (!seen.has(normalize(h.word))) {
        seen.add(normalize(h.word));
        results.push(h);
      }
    }
    return results.slice(0, maxCount);
  }

  // 词库中的 confusables 可引用词面或 ID，单侧标注也构成双向冲突。
  function candidate(word, tier, due, r, autoDetect = false) {
    const refs = new Set();
    for (const ref of word.confusables || []) {
      if (typeof ref === 'string') refs.add(normalize(ref));
      else if (ref) {
        refs.add(normalize(ref.word));
        refs.add(normalize(ref.id != null ? ref.id : ref.wordId));
      }
    }
    refs.delete('');
    const parts = (word.morphemes || []).map(m => normalize(m ? m.part : ''))
      .filter(part => part.length >= 4).map(part => part.replace(/^-+|-+$/g, ''));
    const grams = autoDetect ? chineseBigrams(word.cn) : null;
    return { word, tier, due, r, id: normalize(word.id), name: normalize(word.word), refs, parts, grams, autoDetect };
  }

  function conflictKind(a, b) {
    if (a.refs.has(b.name) || a.refs.has(b.id) || b.refs.has(a.name) || b.refs.has(a.id)) return 'explicit';
    if (a.parts.some(part => part && b.parts.includes(part))) return 'morpheme';
    if (a.autoDetect || b.autoDetect) {
      if (isOrthographicallySimilar(a.name, b.name)) return 'ortho';
      if (a.grams && b.grams && a.grams.size && b.grams.size) {
        for (const g of a.grams) if (b.grams.has(g)) return 'semantic';
      }
    }
    return null;
  }

  function conflicts(a, b) {
    return conflictKind(a, b) !== null;
  }

  function spacingStats(items, gap) {
    let violations = 0;
    let adjacent = 0;
    let minGap = null;
    for (let i = 1; i < items.length; i++) {
      for (let j = i - 1; j >= 0; j--) {
        if (!conflicts(items[i], items[j])) continue;
        const distance = i - j;
        if (distance < gap) violations++;
        if (distance === 1) adjacent++;
        if (minGap === null || distance < minGap) minGap = distance;
      }
    }
    return { violations, adjacent, minGap };
  }

  function interleave(groups, gap) {
    const original = [];
    for (const g of groups) {
      const slice = g.pool.slice(0, g.limit);
      for (let i = 0; i < slice.length; i++) original.push(slice[i]);
    }
    const placed = [];

    // 对相邻冲突加重惩罚。换位时两张卡之间的距离不变，可跳过彼此。
    function cost(item, pos, skip = -1) {
      let score = 0;
      const end = Math.min(placed.length, pos + gap);
      for (let j = Math.max(0, pos - gap + 1); j < end; j++) {
        if (j === pos || j === skip || !conflicts(item, placed[j])) continue;
        const distance = Math.abs(pos - j);
        score += distance === 1 ? 2 * original.length + 1 : 1 + (gap - distance) / gap;
      }
      return score;
    }

    // 分层取最靠前的可用词。保留上一层的末尾作为本层的避让窗口。
    for (const { pool, limit } of groups) {
      for (let slot = 0; slot < limit && pool.length; slot++) {
        let best = 0;
        let lowest = Number.MAX_VALUE;
        for (let j = 0; j < pool.length; j++) {
          const score = cost(pool[j], placed.length);
          if (score < lowest) {
            lowest = score;
            best = j;
          }
          if (lowest === 0) break;
        }
        placed.push(pool.splice(best, 1)[0]);
      }
    }

    // 前向贪心有时把同一词族全留在队尾。只做同层且能降低冲突的换位。
    for (let i = placed.length - 1; i >= 0; i--) {
      const a = placed[i];
      if (!cost(a, i)) continue;
      let best = i;
      let gain = 0;
      for (let j = 0; j < placed.length; j++) {
        const b = placed[j];
        if (j === i || b.tier !== a.tier) continue;
        const saved = cost(a, i, j) + cost(b, j, i) - cost(b, i, j) - cost(a, j, i);
        if (saved > gain + 1e-9) {
          best = j;
          gain = saved;
        }
      }
      [placed[i], placed[best]] = [placed[best], a];
    }

    const before = spacingStats(original, gap);
    const after = spacingStats(placed, gap);
    return {
      queue: placed.map(item => item.word),
      interleavingStats: {
        minConfusableGap: gap, minObservedGap: after.minGap,
        conflictsBefore: before.violations, conflictsAfter: after.violations,
        adjacentConflicts: after.adjacent,
        reordered: placed.filter((item, i) => item !== original[i]).length
      }
    };
  }

  /**
   * 返回 { queue: 原词条数组, interleavingStats }。progressMap 可为 Map 或普通对象。
   * 默认 mixed，另支持 new、review。category 默认 all。到期短时卡不占长期复习额度。
   * minConfusableGap 表示两词下标之差，默认 4。无法满足时保留卡片并报告冲突。
   */
  function buildStudyQueue(words, progressMap, nowMs, options = {}) {
    const now = timestamp(nowMs);
    const w = weightsOf(options.weights);
    const { mode = 'mixed', category = 'all' } = options;
    const newLimit = Math.max(0, count(options.dailyNewLimit, 20) - count(options.todayNewCount));
    const reviewLimit = count(options.dailyReviewLimit, 120);
    const gap = Math.max(1, count(options.minConfusableGap, 4));
    const autoDetect = Boolean(options.autoAntiInterference);
    const waveMode = Boolean(options.cognitiveWave);
    const urgent = [], reviews = [], fresh = [];
    const seen = new Set();
    for (const word of words || []) {
      if (!word || word.id == null || seen.has(word.id)) continue;
      if (category !== 'all' && word.category !== category) continue;
      seen.add(word.id);
      const card = progressMap instanceof Map ? progressMap.get(word.id)
        : Object.prototype.hasOwnProperty.call(progressMap || {}, word.id) ? progressMap[word.id] : null;
      const due = finite(card ? card.due : undefined, now);
      if (due > now) continue;
      if (!card || card.state === 'new') {
        if (mode !== 'review' && newLimit) fresh.push(candidate(word, 'new', due, 0, autoDetect));
      } else if (mode !== 'new') {
        if (card.state === 'learning' || card.state === 'relearning') {
          urgent.push(candidate(word, 'urgent', due, 0, autoDetect));
        } else if (card.state === 'review' && reviewLimit) {
          reviews.push(candidate(word, 'review', due, curve(elapsedSince(card, now), card.stability, w), autoDetect));
        }
      }
    }
    urgent.sort((a, b) => a.due - b.due);
    reviews.sort((a, b) => a.r - b.r || a.due - b.due);

    // 三态认知波浪穿插：避免一口气连刷 80 旧词烧心，按工作记忆黄金微节拍（3复习:2新词）交替排布并严防形近/义近干扰！
    if (waveMode && reviews.length > 0 && fresh.length > 0) {
      const revPool = reviews.slice(0, reviewLimit);
      const newPool = fresh.slice();
      const targetRev = revPool.length;
      const targetNew = Math.min(newLimit, newPool.length);
      const baseline = urgent.concat(revPool, newPool.slice(0, targetNew));
      const placed = [];
      const pickBest = (pool) => {
        let best = 0, lowest = Number.MAX_VALUE;
        for (let j = 0; j < pool.length; j++) {
          let sc = 0;
          const start = Math.max(0, placed.length - gap + 1);
          for (let p = start; p < placed.length; p++) {
            const ck = conflictKind(pool[j], placed[p]);
            if (!ck) continue;
            const dist = placed.length - p;
            const weight = (ck === 'explicit' || ck === 'ortho') ? 1.4 : 1.0;
            sc += weight * (dist === 1 ? 200 : 1 + (gap - dist) / gap);
          }
          if (sc < lowest) { lowest = sc; best = j; }
          if (lowest === 0) break;
        }
        return pool.splice(best, 1)[0];
      };
      // 1. Urgent short-term lapses first
      const urgPool = urgent.slice();
      while (urgPool.length) placed.push(pickBest(urgPool));
      // 2. Cognitive Wave: 3 reviews -> 2 new words micro-chunk rhythm
      let revPicked = 0, newPicked = 0;
      while (revPicked < targetRev || newPicked < targetNew) {
        for (let k = 0; k < 3 && revPicked < targetRev && revPool.length; k++) {
          placed.push(pickBest(revPool));
          revPicked++;
        }
        for (let k = 0; k < 2 && newPicked < targetNew && newPool.length; k++) {
          placed.push(pickBest(newPool));
          newPicked++;
        }
      }
      // 3. 后置双向换位优化：先同层全局最优交换（严格保 3旧:2新节拍），若仍存可化解冲突再启用弹性跨层微调
      const waveCost = (item, pos, skip = -1) => {
        let sc = 0;
        const lo = Math.max(0, pos - gap + 1);
        const hi = Math.min(placed.length, pos + gap);
        for (let q = lo; q < hi; q++) {
          if (q === pos || q === skip) continue;
          const ck = conflictKind(item, placed[q]);
          if (!ck) continue;
          const dist = Math.abs(pos - q);
          const weight = (ck === 'explicit' || ck === 'ortho') ? 1.5 : 1.0;
          sc += weight * (dist === 1 ? 4 * placed.length + 20 : 1 + (gap - dist) / gap);
        }
        return sc;
      };
      const runSwapPasses = (allowCrossTier) => {
        for (let pass = 0; pass < 6; pass++) {
          let improved = false;
          for (let i = 0; i < placed.length; i++) {
            const a = placed[i];
            if (!waveCost(a, i)) continue;
            let best = i, gain = 0;
            for (let j = 0; j < placed.length; j++) {
              const b = placed[j];
              if (j === i) continue;
              if (!allowCrossTier && b.tier !== a.tier) continue;
              if (allowCrossTier && (a.tier === 'urgent' || b.tier === 'urgent')) continue;
              const saved = waveCost(a, i, j) + waveCost(b, j, i) - waveCost(b, i, j) - waveCost(a, j, i);
              if (saved > gain + 1e-9) { best = j; gain = saved; }
            }
            if (best !== i) {
              [placed[i], placed[best]] = [placed[best], a];
              improved = true;
            }
          }
          if (!improved) break;
        }
      };
      runSwapPasses(false);
      if (spacingStats(placed, gap).violations > 0) {
        runSwapPasses(true);
      }
      const before = spacingStats(baseline, gap);
      const after = spacingStats(placed, gap);
      return {
        queue: placed.map(item => item.word),
        interleavingStats: {
          minConfusableGap: gap,
          minObservedGap: after.minGap,
          conflictsBefore: before.violations,
          conflictsAfter: after.violations,
          adjacentConflicts: after.adjacent,
          reordered: placed.filter((item, i) => item !== baseline[i]).length,
          waveEnabled: true,
          autoAntiInterference: autoDetect
        }
      };
    }

    // 低 R 优先锁定复习名额。新词可以向额度之外继续寻找不冲突的候选。
    const res = interleave([
      { pool: urgent, limit: urgent.length },
      { pool: reviews.slice(0, reviewLimit), limit: reviewLimit },
      { pool: fresh, limit: newLimit }
    ], gap);
    if (autoDetect) res.interleavingStats.autoAntiInterference = true;
    return res;
  }

  /** 自上次作答起的曲线，横轴覆盖至少 3S 和当前时刻，0/1 个点也有效。 */
  function sampleForgettingCurve(card, nowMs, points = 30, weights) {
    const n = Math.min(10000, count(points, 30));
    const w = weightsOf(weights);
    const s = clamp(card.stability, 1e-4, Number.MAX_VALUE);
    const horizon = Math.min(Number.MAX_VALUE, Math.max(1, 3 * s, elapsedSince(card, timestamp(nowMs))));
    return Array.from({ length: n }, (_, i) => {
      const day = n === 1 ? 0 : horizon * (i / (n - 1));
      return { day, r: curve(day, s, w) };
    });
  }

  /**
   * 从今天起按本地日历统计每张卡已排定的下一次复习，不假设后续作答。
   * days[] 的 dueCount、avgRetrievability 均按到期时刻计算，逾期卡归今天并取当前 R。
   * examDateISO 或页面的 examDate 指定考期。desiredRetention 可直接传页面算好的目标。
   * 稳固词需处于 review、S >= 21 天且考试时 R 达标。无有效考期时 examPrediction 为 null。
   */
  function forecastWorkload(progressMap, nowMs, days = 14, options = {}) {
    const now = timestamp(nowMs);
    const today = calendarDay(now);
    const w = weightsOf(options.weights);
    const iso = options.examDateISO !== undefined && options.examDateISO !== null
      ? options.examDateISO
      : options.examDate;
    const exam = examInfo(iso, now);
    const target = Number.isFinite(options.desiredRetention)
      ? clamp(options.desiredRetention, 0.8, 0.96)
      : effectiveRetention(options.baseRetention, iso, now);
    const buckets = Array.from({ length: Math.min(3650, count(days, 14)) }, (_, day) => ({
      day, date: new Date(clamp((today + day) * DAY, -MAX_DATE_MS, MAX_DATE_MS)).toISOString().split('T')[0],
      dueCount: 0, avgRetrievability: 0
    }));
    const cards = progressMap instanceof Map ? progressMap.values() : Object.values(progressMap || {});
    let estimatedMasteredOnExam = 0;
    for (const card of cards) {
      if (!card || card.state === 'new') continue;
      const due = Math.max(now, timestamp(finite(card.due, now)));
      const bucket = buckets[calendarDay(due) - today];
      if (bucket) {
        bucket.dueCount++;
        bucket.avgRetrievability += curve(elapsedSince(card, due), card.stability, w);
      }
      if (exam && card.state === 'review' && card.stability >= 21
          && curve(elapsedSince(card, exam.at), card.stability, w) >= target) {
        estimatedMasteredOnExam++;
      }
    }
    for (const bucket of buckets) {
      if (bucket.dueCount) bucket.avgRetrievability /= bucket.dueCount;
    }
    const examPrediction = exam ? {
      daysUntilExam: Math.ceil(exam.days), estimatedMasteredOnExam, desiredRetention: target
    } : null;
    return { days: buckets, estimatedMasteredOnExam, examPrediction };
  }

  exports.DEFAULT_WEIGHTS = DEFAULT_WEIGHTS;
  exports.createCard = createCard;
  exports.retrievability = retrievability;
  exports.effectiveRetention = effectiveRetention;
  exports.previewRatings = previewRatings;
  exports.reviewCard = reviewCard;
  exports.buildStudyQueue = buildStudyQueue;
  function inferImplicitRating(rtMs, rtBaseline) {
    const valid = (typeof rtMs === 'number' && Number.isFinite(rtMs) && rtMs >= 150 && rtMs < 60000) ? rtMs : null;
    if (valid === null) return 3;
    const base = samples(rtBaseline).sort((a, b) => a - b);
    const med = !base.length ? 0 : base.length % 2 ? base[Math.floor(base.length / 2)]
      : (base[base.length / 2 - 1] + base[base.length / 2]) / 2;
    const slowThreshold = Math.max(4500, med * 2.0);
    const fastThreshold = med > 0 ? Math.min(1800, Math.max(900, med * 0.78)) : 1600;
    if (valid <= fastThreshold) return 4;
    if (valid > slowThreshold) return 2;
    return 3;
  }

  // 易混连击成组排程：将强形近（编辑距离<=2/医学复合近似）与专家标注易混词有意 2-3 词紧邻成组，
  // 配合 5 词微闭环快检实现「连着对比区分，一次彻底分清」
  function buildContrastiveNewQueue(words, progressMap, nowMs, options = {}) {
    const now = timestamp(nowMs);
    const newLimit = Math.max(0, count(options.dailyNewLimit, 20) - count(options.todayNewCount));
    const maxClusterSize = clamp(count(options.maxClusterSize, 3), 2, 3);
    const pool = [];
    const seen = new Set();
    for (const w of words || []) {
      if (!w || w.id == null) continue;
      const rawId = String(w.id);
      if (seen.has(rawId)) continue;
      seen.add(rawId);
      const card = progressMap instanceof Map ? progressMap.get(w.id)
        : Object.prototype.hasOwnProperty.call(progressMap || {}, w.id) ? progressMap[w.id] : null;
      if (!card || card.state === 'new' || card.reps === 0) {
        const c = candidate(w, 'new', now, 0, true);
        c.exactId = rawId;
        pool.push(c);
      }
    }
    if (!newLimit || !pool.length) return { queue: [], clusters: {}, clusterCount: 0 };

    const used = new Set();
    const ordered = [];
    const clusters = {}; // wordId -> { groupId, pos, size, partners: string[] }
    let groupSeq = 0;

    // 优先判断是否为强易混对（显式专家易混词 或 自动形近词；语义相近仅作次级补位）
    const pairStrength = (a, b) => {
      if (a.refs.has(b.name) || a.refs.has(b.id) || b.refs.has(a.name) || b.refs.has(a.id)) return 3;
      if (isOrthographicallySimilar(a.name, b.name)) return 2;
      if (a.grams && b.grams && a.grams.size && b.grams.size) {
        let overlap = 0;
        for (const g of a.grams) if (b.grams.has(g)) overlap++;
        if (overlap >= 1) return 1;
      }
      return 0;
    };

    for (let i = 0; i < pool.length && ordered.length < newLimit; i++) {
      const seed = pool[i];
      if (used.has(seed.exactId)) continue;
      used.add(seed.exactId);
      const group = [seed];

      // 寻找 1-2 个同池内未学过的最强易混“双胞胎/三胞胎”紧挨着排成对比连击组
      const remainSlots = Math.min(maxClusterSize - 1, newLimit - ordered.length - 1);
      if (remainSlots > 0) {
        const mates = [];
        for (let j = 0; j < pool.length; j++) {
          const cand = pool[j];
          if (used.has(cand.exactId)) continue;
          const st = pairStrength(seed, cand);
          if (st >= 2 || (st === 1 && mates.length === 0)) {
            mates.push({ cand, st, idx: j });
          }
        }
        mates.sort((x, y) => y.st - x.st || x.idx - y.idx);
        for (let k = 0; k < Math.min(remainSlots, mates.length); k++) {
          // 优先拉强形近或专家易混；仅在组内还没有伙伴时拉 1 个强义近词
          if (k > 0 && mates[k].st < 2) break;
          used.add(mates[k].cand.exactId);
          group.push(mates[k].cand);
        }
      }

      if (group.length >= 2) {
        groupSeq++;
        const names = group.map(g => g.word.word);
        group.forEach((g, idx) => {
          clusters[g.word.id] = {
            groupId: groupSeq,
            pos: idx + 1,
            size: group.length,
            partners: names.filter((_, pi) => pi !== idx)
          };
        });
      }
      for (const g of group) ordered.push(g.word);
    }

    return { queue: ordered, clusters, clusterCount: groupSeq };
  }

  exports.sampleForgettingCurve = sampleForgettingCurve;
  exports.forecastWorkload = forecastWorkload;
  const neuroApi = Object.freeze({
    isOrthographicallySimilar,
    diffWordLetters,
    findConfusableNeighbors,
    damerauDistance,
    inferImplicitRating,
    buildContrastiveNewQueue
  });
  Object.defineProperty(exports, 'neuro', { value: neuroApi, enumerable: false });
  if (typeof globalThis !== 'undefined') globalThis.MedInkNeuro = neuroApi;
  Object.freeze(exports);
});
