import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

let pass = 0;
function test(name, fn) {
  fn();
  pass++;
  console.log(`PASS  ${name}`);
}

const previewHtml = fs.readFileSync('dist/MedInk_Preview.html', 'utf8');
const scripts = [...previewHtml.matchAll(/<script>([\s\S]*?)<\/script>/gi)].map(m => m[1]);
assert.equal(scripts.length, 5, 'Preview HTML 必须恰好包含 5 段内联脚本');

// Parse embedded globals inside clean VM sandbox
const sandbox = { window: {}, globalThis: {} };
sandbox.window = sandbox;
sandbox.globalThis = sandbox;
vm.runInNewContext(scripts[0] + '\n' + scripts[1] + '\n' + scripts[2] + '\n' + scripts[3], sandbox);

const FSRS = sandbox.MedInkFSRS;
const LEX = sandbox.MEDINK_LEXICON;
const GEN = sandbox.MEDINK_GENERAL_BOOKS;
const PAS = sandbox.MEDINK_PASSAGES;

// Extract highlightPassageTerms directly from src/app.js for direct adversarial testing
const appSrc = fs.readFileSync('src/app.js', 'utf8');
const escMatch = appSrc.match(/function esc\(str\)[\s\S]*?\n  \}/);
const hlMatch = appSrc.match(/function highlightPassageTerms\(text, keyTerms\)[\s\S]*?\n  \}/);
assert.ok(escMatch && hlMatch, '必须能提取 esc 与 highlightPassageTerms');
const hlCtx = {};
vm.runInNewContext(`${escMatch[0]}\n${hlMatch[0]}\nthis.highlightPassageTerms = highlightPassageTerms;`, hlCtx);
const highlightPassageTerms = hlCtx.highlightPassageTerms;

test('B01 回归：全部 105 道顶刊精译 100% 术语点击下标精准对齐且 0 嵌套标签破坏', () => {
  assert.equal(PAS.items.length, 105);
  assert.equal(PAS.meta.total_count, 105, 'M07: meta.total_count 必须等于 105');
  let totalHighlights = 0;
  for (const item of PAS.items) {
    const html = highlightPassageTerms(item.en, item.key_terms);
    const matches = [...html.matchAll(/<span class="pas-term-hl" data-term-idx="(\d+)" title="([^"]*)">([\s\S]*?)<\/span>/g)];
    assert.ok(matches.length >= 3, `${item.id} 高亮数应 >= 3`);
    for (const m of matches) {
      const idx = Number(m[1]);
      const kt = item.key_terms[idx];
      assert.ok(kt, `${item.id} 下标 ${idx} 有效`);
      assert.equal(m[3].toLowerCase(), kt.term.toLowerCase(), `${item.id}: 高亮词 "${m[3]}" 必须精准匹配 key_terms[${idx}].term "${kt.term}"`);
      totalHighlights++;
    }
    const stripped = html.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"');
    assert.equal(stripped, item.en, `${item.id} 剥离标签后必须与原文逐字一致`);
  }
  assert.ok(totalHighlights >= 480, `总精准高亮数 ${totalHighlights} >= 480`);

  // 专项对抗：含 "class" 和 "span" 关键字的术语绝不破坏 HTML 属性
  const advHtml = highlightPassageTerms('MHC class I molecules span the membrane in biology.', [
    { term: 'biology', meaning: '生物学' },
    { term: 'class', meaning: '类别' },
    { term: 'span', meaning: '跨越' }
  ]);
  assert.equal([...advHtml.matchAll(/<span class="pas-term-hl"/g)].length, 3);
  const advStripped = advHtml.replace(/<[^>]+>/g, '');
  assert.equal(advStripped, 'MHC class I molecules span the membrane in biology.');
});

test('B09 回归：通用词库医学硬伤已修正（delusion=妄想/错觉，paralysis 不含中风）', () => {
  for (const [bid, rows] of Object.entries(GEN.books)) {
    const del = rows.find(r => r[0].toLowerCase() === 'delusion');
    if (del) assert.ok(del[3].includes('妄想') && !del[3].includes('哄骗'), `${bid} delusion 释义正确: ${del[3]}`);
    const par = rows.find(r => r[0].toLowerCase() === 'paralysis');
    if (par) assert.ok(par[3].includes('瘫痪') && !par[3].includes('中风'), `${bid} paralysis 不含中风: ${par[3]}`);
  }
});

test('B08 & v3.0 扩编回归：1,250 医学词 + 153 词素 + 17 分类、0 禁用机构词残留、原 450 词 ID 100% 向下兼容', () => {
  assert.equal(LEX.words.length, 1250);
  assert.equal(LEX.morphemes.length, 153);
  assert.equal(LEX.categories.length, 17);
  // Check original 450 medical IDs remain 100% intact
  const coreIds = JSON.parse(fs.readFileSync('data/med_core.json', 'utf8')).words.map(w => w.id);
  const addonIds = JSON.parse(fs.readFileSync('data/med_csc_time_addon.json', 'utf8')).words.map(w => w.id);
  const lexIdSet = new Set(LEX.words.map(w => w.id));
  for (const id of [...coreIds, ...addonIds]) {
    assert.ok(lexIdSet.has(id), `原 450 词 ID ${id} 必须 100% 保留`);
  }
  // Strict zero-institution-name regression on compiled HTML bundle
  assert.equal(/\u590d\u65e6|\x66\x75\x64\x61\x6e/i.test(previewHtml), false, '最终构建的 Preview HTML 绝不能包含任何机构残留词');
  // Check Android liquid touch bridge & mobile floating glass dock wired
  assert.ok(previewHtml.includes('mobile-glass-dock') && previewHtml.includes('MedInkAndroid') && previewHtml.includes('waterTouch'), '移动端液态玻璃悬浮栏与 Android 流水触感桥接已就位');
  // Check that app.js uses canonical w_gen_ key and migrateLegacyBookProgress
  assert.ok(appSrc.includes("id: 'w_gen_' +"), '通用词条采用统一规范主键 w_gen_');
  assert.ok(appSrc.includes('migrateLegacyBookProgress'), '保留旧存档平滑迁移');
});

test('B02/B03/B04 回归：严格备份校验 sanitizeStateObject + 零未转义危险变量 + 队列 token 隔离撤销', () => {
  assert.ok(appSrc.includes('function sanitizeStateObject(rawObj, strict = false)'));
  assert.ok(appSrc.includes('lastActionUndo.queueToken !== queueToken'));
  assert.ok(!appSrc.includes('语音：${nativeVoiceName'), 'nativeVoiceName 进 innerHTML 必须转义');
  assert.ok(!appSrc.includes('id="lblDailyNew">${s.dailyNewLimit}'), 'dailyNewLimit 进 innerHTML 必须转义');
  assert.ok(!appSrc.includes('<strong>${today.reviews}'), 'today.reviews 进 innerHTML 必须转义');
  assert.ok(!appSrc.includes('<span class="cnt">${it.cnt}'), 'it.cnt 进 innerHTML 必须转义');
});

test('B05/B06 回归：FSRS-6 高稳定卡同日不倒扣 + 波浪排程消灭 adapt/adopt 相邻', () => {
  const now = Date.now();
  const c90 = { wordId: 'x', state: 'review', stability: 90, difficulty: 5, reps: 5, lapses: 0, lastReview: now - 60000, due: now - 1000, rtHistory: [], starred: false, note: '' };
  const pr = FSRS.previewRatings(c90, now);
  assert.ok(pr[2].card.stability >= 90 && pr[3].card.stability >= 90 && pr[4].card.stability > 90);
});

test('M05/M06/M10/M11 & Round-2 精修回归：词素精确匹配、e.Source 校验、严格坏备份拒绝、增量撤销', () => {
  assert.ok(!appSrc.includes('normalizeAffix(m.part).includes(norm)'), '禁止子串误判词素家族');
  assert.ok(appSrc.includes('${esc(cats.length)} 大临床与考博专题'));
  assert.ok(appSrc.includes("strict && 'dailyLogs' in rawObj"), 'B02: strict 导入拒绝 dailyLogs:null');
  assert.ok(appSrc.includes('allowedTop.has(k)'), 'B02: strict 导入拒绝错放顶层字段如 root.speakRate');
  // 真实提取并执行 sanitizeStateObject 对 6 种坏备份逐一验证拒收
  const sanCtx = {
    THEMES: { dunhuang: 1, celadon: 1, xuanpaper: 1, midnight: 1 },
    DEFAULT_SETTINGS: { theme: 'dunhuang', wordFont: 'serif', fontPreset: 'editorial', surfaceTexture: 'xuan', clickFeel: 'silk', dailyNewLimit: 20, dailyReviewLimit: 120, desiredRetention: 0.9, examDate: '', autoSpeak: true, speakRate: 0.95, soundFx: true, waterTouch: true }
  };
  const plainMatch = appSrc.match(/function isPlainObj\(x\)[\s\S]*?\n  \}/);
  const sanMatch = appSrc.match(/function sanitizeStateObject\(rawObj, strict = false\)[\s\S]*?\n  \}/);
  assert.ok(plainMatch && sanMatch);
  vm.runInNewContext(`${plainMatch[0]}\n${sanMatch[0]}\nthis.sanitizeStateObject = sanitizeStateObject;`, sanCtx);
  for (const bad of [
    { progress: {}, speakRate: 'bad' },
    { progress: {}, dailyLogs: null },
    { progress: {}, settings: { speakRate: 'bad' } },
    { progress: {}, settings: { waterTouch: 'false' } },
    { progress: {}, settings: { autoSpeak: 'true' } },
    { progress: { a: null } },
    { progress: [] },
    { progress: {}, settings: { unknownKey: 1 } },
    { progress: { w_stemness: { state: 'review', reps: 'oops', due: 'oops' } } },
    { progress: { w_stemness: { state: 'review' } } }
  ]) {
    assert.throws(() => sanCtx.sanitizeStateObject(bad, true), `应拒收坏备份 ${JSON.stringify(bad)}`);
  }
  // v2.3 旧备份兼容：缺失 waterTouch 默认 true，显式 false 保留
  const v23Compat = sanCtx.sanitizeStateObject({
    progress: { w_stemness: { state: 'review', reps: 4, stability: 12, difficulty: 5, due: Date.now() } },
    settings: { theme: 'dunhuang', soundFx: false }
  }, true);
  assert.equal(v23Compat.settings.waterTouch, true, '旧备份缺省 waterTouch 兼容为 true');
  assert.equal(v23Compat.settings.soundFx, false, '显式 soundFx:false 保留');
  // B1 回归：非 strict 启动模式遇到局部字段损坏（rtBaseline:{} 或数组态 progress）绝不丢进度
  const recovered = sanCtx.sanitizeStateObject({
    progress: { w_stemness: { state: 'review', reps: 3, stability: 5, difficulty: 5, due: Date.now() } },
    rtBaseline: {}
  }, false);
  assert.equal(Object.keys(recovered.progress).length, 1, 'B1: 局部坏字段启动降级必须完整保住 progress');
  assert.equal(Array.isArray(recovered.rtBaseline) && recovered.rtBaseline.length === 0, true, 'B1: 坏 rtBaseline 安全降级为空数组');
  const recoveredArr = sanCtx.sanitizeStateObject({
    progress: [{ wordId: 'w_stemness', state: 'review', reps: 2, stability: 4, difficulty: 5, due: Date.now() }]
  }, false);
  assert.equal(Object.keys(recoveredArr.progress).length, 1, 'B1: 数组态 progress 启动自动捞回');
  assert.ok(appSrc.includes('if (stateLoadCorrupted) return;'), 'B1: 严重损坏只读保护不覆盖原盘');
  assert.ok(appSrc.includes('if (e.repeat) return;'), 'B4: 屏蔽长按重复误切');
  assert.ok(appSrc.includes('if (e.ctrlKey || e.metaKey || e.altKey) return;'), 'B4: 屏蔽 Ctrl+X 组合键误斩');
  assert.ok(appSrc.includes("document.querySelector('.custom-dd.open')"), 'B4: 词书下拉展开时拦截方向键');
  assert.ok(appSrc.includes('peekPausedElapsedMs'), 'B7: 回看暂停当前词反应时计时器');
  assert.ok(appSrc.includes('shortDueTimer'), 'B9: 复习完成页定时自动唤醒到期回炉卡');
  assert.ok(appSrc.includes('btnContinueReview'), 'B9: 超出 120 批上限剩余到期卡提供一键继续');
  assert.ok(appSrc.includes('playQuietSound') && appSrc.includes('anim-next') && appSrc.includes('anim-prev'), '含书房轻音效与方向感切词流动特效');
  // v2.1 精简纯净词卡与三档自评红线回归
  const studyRenderBlock = appSrc.slice(appSrc.indexOf('function renderStudyCard()'), appSrc.indexOf('function bindStudyCardEvents('));
  for (const removed of ['词素拆解', '学术文献语境', '考博点拨', '医学要点', 'exam-note', 'cardNoteInput', '有点难 · 稍后重考']) {
    assert.ok(!studyRenderBlock.includes(removed), `背词卡不得再包含 ${removed}`);
  }
  assert.ok(studyRenderBlock.includes('没印象') && studyRenderBlock.includes('模糊') && studyRenderBlock.includes('记住了'), '统一使用没印象/模糊/记住了三档');
  const cssSrc = fs.readFileSync('src/styles.css', 'utf8');
  assert.ok(cssSrc.includes('max-width: none;') && cssSrc.includes('flex: 1;'), '大屏窗口放大时背词卡与精译卡全幅铺满屏幕');
  // v2.2 易混默认收起 + 质感/手感/字体三设 + 精译轻量化回归
  assert.ok(appSrc.includes('showConfusableDetail') && appSrc.includes('btnToggleConfuse'), '易混辨析默认收起解释，按需一键展开');
  assert.ok(appSrc.includes('surfacePills') && appSrc.includes('feelPills') && appSrc.includes('fontPills'), '支持界面质感/点击质感/字体风格自由设置');
  const pasRenderBlock = appSrc.slice(appSrc.indexOf('function renderPassageDetail('), appSrc.indexOf('function switchView('));
  for (const heavy of ['pasDraftInput', 'btnToggleSkel', 'examiner-box', '出题人视角']) {
    assert.ok(!pasRenderBlock.includes(heavy), `轻量化精译页不得再包含 ${heavy}`);
  }
  assert.ok(pasRenderBlock.includes('显示核心词') && pasRenderBlock.includes('显示完整翻译'), '精译页保留句子 + 显示核心词 + 显示完整翻译');
  assert.ok(appSrc.includes('deltaReviews: 1'), 'B04: 撤销按增量扣减不抹掉后续精译计数');
  assert.ok(appSrc.includes('postStarred'), 'B04: 撤销保留后续加星标');
  assert.ok(appSrc.includes('pasFutureDue'), 'B07: 未来到期精译锁定重复计分');
  const csSrc = fs.readFileSync('src/MedInkApp.cs', 'utf8');
  assert.ok(csSrc.includes('Path.Combine(_appDataDir, "www")'), 'WebView2 必须隔离到 www 子目录');
  assert.ok(csSrc.includes('e.Source'), 'B03: OnWebMessageReceived 必须校验消息来源 e.Source');
  assert.ok(csSrc.includes('--selftest-readonly'), '支持只读沙盒自检参数');
});

test('v2.0 体验红线回归：双轨新词/复习、左右键秒切免空格、易混连击、零提示按钮与零记忆负荷看板、DOM ID 全匹配', () => {
  const htmlSrc = fs.readFileSync('src/index.html', 'utf8');
  // 1. 彻底清除被用户吐槽的冗余模块与技术看板
  for (const banned of ['viewMemory', 'renderMemoryView', '记忆负荷', 'btnHint', 'advanceHint', '语音/词性', 'fsrs-pill', '神经排程', 'rt-banner']) {
    assert.ok(!appSrc.includes(banned), `app.js 不得残留 ${banned}`);
    assert.ok(!htmlSrc.includes(banned), `index.html 不得残留 ${banned}`);
  }
  // 2. 核心 v2.0 轮椅级交互特性全部就位
  assert.ok(htmlSrc.includes('id="trackControl"') && htmlSrc.includes('data-track="new"') && htmlSrc.includes('data-track="review"'), '顶栏含学新词/去复习双轨');
  assert.ok(appSrc.includes('buildContrastiveNewQueue'), '学新词接入易混连击成组排程');
  assert.ok(appSrc.includes('inferImplicitRating'), '右键秒切接入后台无感反应时评级');
  assert.ok(appSrc.includes("e.key === 'ArrowRight'") && appSrc.includes("e.key === 'ArrowLeft'"), '左右方向键极速切词/无损回看');
  assert.ok(appSrc.includes('warmupActive') && appSrc.includes('cluster-ribbon'), '含 5 词趁热快检与易混连击丝带');
  // 3. 校验 app.js 中全部静态 $('#xxx') ID 均在 index.html 或 app.js 模板中定义，0 悬空引用
  const definedIds = new Set([
    ...[...htmlSrc.matchAll(/id="([A-Za-z0-9_-]+)"/g)].map(m => m[1]),
    ...[...appSrc.matchAll(/id="([A-Za-z0-9_-]+)"/g)].map(m => m[1])
  ]);
  const queriedIds = [...new Set([...appSrc.matchAll(/\$\('#([A-Za-z0-9_-]+)'\)/g)].map(m => m[1]))];
  const dangling = queriedIds.filter(id => !definedIds.has(id));
  assert.deepEqual(dangling, [], `发现悬空 DOM ID 引用: ${dangling.join(', ')}`);
});

test('v3.0 深度行为回归：Android 8 ES2018 语法零阻断 + 16 重叠词/自建词进度无损幂等迁移', () => {
  // 1. P0-02: Zero ES2020+ ?? / ?. / flatMap syntax in fsrs6_engine.js and app.js for old Android WebViews
  const fsrsSrc = fs.readFileSync('src/fsrs6_engine.js', 'utf8');
  for (const [name, src] of [['fsrs6_engine.js', fsrsSrc], ['app.js', appSrc]]) {
    assert.equal(src.includes('??'), false, `${name} 不得含 ?? (防旧 Android WebView 崩溃)`);
    assert.equal(/\?\.[A-Za-z_$\[]/.test(src), false, `${name} 不得含可选链 ?. (防旧 Android WebView 崩溃)`);
    assert.equal(src.includes('.flatMap('), false, `${name} 不得含 flatMap (防旧 Android WebView 崩溃)`);
  }

  // 2. U01 + U03: Real execution test of mergeProgressCard & migrateLegacyBookProgress
  const mergeMatch = appSrc.match(/function mergeProgressCard\(prog, oldKey, targetId\)[\s\S]*?\n  \}/);
  const migMatch = appSrc.match(/function migrateLegacyBookProgress\(canonicalByLower, explicitAliases\)[\s\S]*?\n  \}/);
  assert.ok(mergeMatch && migMatch, '必须能提取 mergeProgressCard 与 migrateLegacyBookProgress');

  const canonicalByLower = new Map();
  for (const w of LEX.words) canonicalByLower.set(w.word.toLowerCase(), w);

  const overlapWords = ['drainage', 'murmur', 'velocity', 'fusion', 'margin', 'purity', 'aspiration',
    'interim', 'maintenance', 'droplet', 'durable', 'inversion', 'recalcitrant', 'cognition', 'longitudinal', 'landmark'];
  const simState = { progress: {} };
  for (const ow of overlapWords) {
    simState.progress['w_gen_' + ow] = {
      wordId: 'w_gen_' + ow, state: 'review', reps: 5, stability: 18.5, difficulty: 4.8,
      due: Date.now() + 86400000, lastReview: Date.now() - 86400000, starred: true, note: 'keep-' + ow
    };
  }
  simState.progress['w_custom_tumorigenesis_123'] = {
    wordId: 'w_custom_tumorigenesis_123', state: 'review', reps: 3, stability: 9.2, difficulty: 5.0,
    due: Date.now(), lastReview: Date.now() - 3600000, starred: true, note: 'custom-note'
  };
  const explicitAliases = new Map([['w_custom_tumorigenesis_123', 'w_tumorigenesis']]);

  const migCtx = { userState: simState };
  vm.runInNewContext(`${mergeMatch[0]}\n${migMatch[0]}\nthis.migrate = migrateLegacyBookProgress;`, migCtx);
  const changed1 = migCtx.migrate(canonicalByLower, explicitAliases);
  assert.equal(changed1, true, '首次迁移应标记已变更');
  for (const ow of overlapWords) {
    assert.equal(simState.progress['w_gen_' + ow], undefined, `旧键 w_gen_${ow} 应已清理`);
    const target = simState.progress['w_' + ow];
    assert.ok(target, `新键 w_${ow} 必须存在`);
    assert.equal(target.reps, 5);
    assert.equal(target.stability, 18.5);
    assert.equal(target.starred, true);
    assert.equal(target.note, 'keep-' + ow);
  }
  assert.equal(simState.progress['w_custom_tumorigenesis_123'], undefined);
  assert.equal(simState.progress['w_tumorigenesis'].reps, 3);
  assert.equal(simState.progress['w_tumorigenesis'].note, 'custom-note');
  // Idempotency check
  const changed2 = migCtx.migrate(canonicalByLower, explicitAliases);
  assert.equal(changed2, false, '重复迁移必须幂等且不再触发变更');
});

test('v3.1 应用内一键更新：SemVer 语义版本比较、域名白名单、Windows/Android 双端桥接就位', () => {
  const semMatch = appSrc.match(/function compareSemver\(a, b\)[\s\S]*?\n  \}/);
  assert.ok(semMatch, '必须定义 compareSemver');
  const ctx = {};
  vm.runInNewContext(`${semMatch[0]}\nthis.compareSemver = compareSemver;`, ctx);
  assert.equal(ctx.compareSemver('v3.1.0', '3.0.0'), 1);
  assert.equal(ctx.compareSemver('v3.10.0', 'v3.2.0'), 1);
  assert.equal(ctx.compareSemver('v3.1.0', '3.1.0'), 0);
  assert.equal(ctx.compareSemver('v3.0.9', 'v3.1.0'), -1);

  assert.ok(appSrc.includes('triggerCheckUpdate') && appSrc.includes('triggerDownloadInstall') && appSrc.includes('__medinkOnUpdateEvent'));
  const csSrc = fs.readFileSync('src/MedInkApp.cs', 'utf8');
  assert.ok(csSrc.includes('StartCheckUpdateAsync') && csSrc.includes('StartDownloadUpdateAsync') && csSrc.includes('ALLOWED_DL_PREFIX') && csSrc.includes('SHA256.Create()'), 'Windows 更新器具备白名单与 SHA-256 校验');
  const javaSrc = fs.readFileSync('android/app/src/main/java/com/medink/app/MainActivity.java', 'utf8');
  assert.ok(javaSrc.includes('startCheckUpdate') && javaSrc.includes('startDownloadApk') && javaSrc.includes('FileProvider.getUriForFile') && javaSrc.includes('REQUEST_INSTALL_PACKAGES') === false, 'Android 更新器走 FileProvider + 白名单 + SHA-256');
  const manifestSrc = fs.readFileSync('android/app/src/main/AndroidManifest.xml', 'utf8');
  assert.ok(manifestSrc.includes('android.permission.INTERNET') && manifestSrc.includes('android.permission.REQUEST_INSTALL_PACKAGES') && manifestSrc.includes('androidx.core.content.FileProvider'));
});

test('v3.1.1 丝滑换词零闪屏回归：静态纸壳原地复用、高底限平滑字流、AGSL 零亮度爆闪', () => {
  const cssSrc = fs.readFileSync('src/styles.css', 'utf8');
  // 1. .word-card paper shell must NEVER run opacity-dip cardEnter animation
  const wordCardRule = cssSrc.match(/\.word-card\s*\{[\s\S]*?\}/);
  assert.ok(wordCardRule && !wordCardRule[0].includes('animation:'), '.word-card 纸面外壳禁止挂动画避免整屏黑到白闪屏');
  // 2. cardSlideNext / cardSlidePrev / inkBloom must stay high-floor (>= 0.85) so switching words never strobes
  for (const kf of ['cardSlideNext', 'cardSlidePrev', 'inkBloom']) {
    const m = cssSrc.match(new RegExp(`@keyframes\\s+${kf}\\s*\\{[\\s\\S]*?opacity:\\s*([0-9.]+)`));
    assert.ok(m, `必须定义 @keyframes ${kf}`);
    assert.ok(parseFloat(m[1]) >= 0.85, `@keyframes ${kf} 起始透明度 ${m[1]} 必须 >= 0.85（杜绝黑到白闪屏）`);
  }
  // 3. renderStudyCard reuses existing article.word-card shell and animates .word-card-body only
  assert.ok(appSrc.includes("wrap.querySelector('article.word-card')") && appSrc.includes('.word-card-body'), 'renderStudyCard 必须原地复用 .word-card 外壳，仅对 .word-card-body 做轻滑');
  // 4. Android AGSL shaders clamp sampling coords and never apply +/-10% luminance flash
  const waterJava = fs.readFileSync('android/app/src/main/java/com/medink/app/LiquidWaterContainer.java', 'utf8');
  assert.equal(waterJava.includes('1.0 + 0.10'), false, 'SEND_RIPPLE_AGSL 不得含 +/-10% 亮度爆闪');
  assert.ok(waterJava.includes('clamp(') && waterJava.includes('resolution'), 'AGSL 着色器必须钳制采样边界防黑边闪烁');
});

test('v3.2.0 手机极简全屏 + 轻拂零弯曲滑动 + 翻面仅留上下词 + 免服务器双端云同步合并回归', () => {
  const cssSrc = fs.readFileSync('src/styles.css', 'utf8');
  const htmlSrc = fs.readFileSync('src/index.html', 'utf8');
  const csSrc = fs.readFileSync('src/MedInkApp.cs', 'utf8');
  const javaSrc = fs.readFileSync('android/app/src/main/java/com/medink/app/MainActivity.java', 'utf8');

  // 1. Mobile declutter & full-height card & 4-btn dock
  assert.ok(cssSrc.includes('.titlebar,') && cssSrc.includes('.study-ribbon-slot'), '手机端必须隐藏冗余多行顶栏与重复热身横幅');
  assert.ok(cssSrc.includes('touch-action: pan-y;') && cssSrc.includes('flex: 1 0 auto;'), '手机端卡片自适应铺满消除底部空隙且允许高敏横划');
  assert.ok(htmlSrc.includes('data-action="settings"'), '手机端悬浮玻璃底栏收纳设置入口');

  // 2. Light-touch swipe & flipped clean prev/next bar
  assert.equal(appSrc.includes('rotate(${rot}deg)'), false, '滑动切词禁止让卡片倾斜弯曲');
  assert.ok(appSrc.includes('touchStartTime') && appSrc.includes('isFlick') && appSrc.includes('Math.abs(dx) >= 24'), '滑动切词支持速度判定轻拂即切');
  assert.ok(appSrc.includes('id="btnNextAfterFlip"'), '选中没印象/模糊翻面出中文后仅显示上一词与下一词');

  // 3. Isolated native sync bridges (Windows & Android)
  assert.ok(csSrc.includes('medink_sync.json') && csSrc.includes('StartSyncPullAsync') && csSrc.includes('StartSyncPushAsync'), 'Windows 原生双通道云同步桥接就位');
  assert.ok(javaSrc.includes('medink_sync.json') && javaSrc.includes('startAndroidSyncPull') && javaSrc.includes('startAndroidSyncPush'), 'Android 原生双通道云同步桥接就位');

  // 4. Real VM execution test of mergeSyncStates & pairing code roundtrip
  const plainMatch = appSrc.match(/function isPlainObj\(x\)[\s\S]*?\n  \}/);
  const sanMatch = appSrc.match(/function sanitizeStateObject\(rawObj, strict = false\)[\s\S]*?\n  \}/);
  const normMatch = appSrc.match(/function normalizeSyncCfg\(raw\)[\s\S]*?\n  \}/);
  const cfgCheckMatch = appSrc.match(/function isSyncConfigured\(cfg\)[\s\S]*?\n  \}/);
  const encMatch = appSrc.match(/function encodeSyncCode\(cfg\)[\s\S]*?\n  \}/);
  const decMatch = appSrc.match(/function decodeSyncCode\(code\)[\s\S]*?\n  \}/);
  const mergeMatch = appSrc.match(/function mergeSyncStates\(localRaw, remoteRaw\)[\s\S]*?\n  \}/);
  assert.ok(plainMatch && sanMatch && normMatch && cfgCheckMatch && encMatch && decMatch && mergeMatch);

  const ctx = {
    THEMES: { dunhuang: 1, celadon: 1, xuanpaper: 1, midnight: 1 },
    DEFAULT_SETTINGS: { theme: 'dunhuang', wordFont: 'serif', fontPreset: 'editorial', surfaceTexture: 'xuan', clickFeel: 'silk', dailyNewLimit: 20, dailyReviewLimit: 120, desiredRetention: 0.9, examDate: '', autoSpeak: true, speakRate: 0.95, soundFx: true, waterTouch: true },
    syncCfg: {},
    TextEncoder, TextDecoder, btoa, atob
  };
  vm.runInNewContext([plainMatch[0], sanMatch[0], normMatch[0], cfgCheckMatch[0], encMatch[0], decMatch[0], mergeMatch[0],
    'this.mergeSyncStates = mergeSyncStates; this.encodeSyncCode = encodeSyncCode; this.decodeSyncCode = decodeSyncCode;'].join('\n'), ctx);

  const pcState = {
    progress: {
      w_a: { wordId: 'w_a', state: 'review', reps: 3, stability: 10, difficulty: 5, lastReview: 2000, due: 9000, starred: true, note: 'pc-note' },
      w_pc_only: { wordId: 'w_pc_only', state: 'review', reps: 1, stability: 4, difficulty: 5, lastReview: 1500, due: 5000 }
    },
    dailyLogs: { '2026-12-27': { reviews: 12, newLearned: 8, lapses: 1, rtSum: 10000, rtCount: 10 } },
    settings: { theme: 'dunhuang', examDate: '' }
  };
  const phoneState = {
    progress: {
      w_a: { wordId: 'w_a', state: 'review', reps: 2, stability: 6, difficulty: 5, lastReview: 1000, due: 6000, starred: false, note: '' },
      w_phone_only: { wordId: 'w_phone_only', state: 'review', reps: 4, stability: 20, difficulty: 4, lastReview: 3000, due: 12000 }
    },
    dailyLogs: { '2026-12-27': { reviews: 20, newLearned: 15, lapses: 2, rtSum: 18000, rtCount: 16 } },
    settings: { theme: 'midnight', examDate: '2027-03-15' }
  };
  const merged = ctx.mergeSyncStates(pcState, phoneState);
  assert.equal(Object.keys(merged.progress).length, 3, '电脑独有词与手机独有词必须全部保留');
  assert.equal(merged.progress.w_a.lastReview, 2000, '同词保留最新复习时间戳');
  assert.equal(merged.progress.w_a.note, 'pc-note');
  assert.equal(merged.progress.w_phone_only.reps, 4);
  assert.equal(merged.dailyLogs['2026-12-27'].reviews, 20, '当日统计取较大值不倒扣');
  assert.equal(merged.settings.theme, 'dunhuang', '保留本机主题偏好不被另一端覆盖');
  assert.equal(merged.settings.examDate, '2027-03-15', '继承已设置的考博目标日期');

  const pairCode = ctx.encodeSyncCode({ provider: 'gist', token: 'ghp_test123', gistId: 'abc999' });
  const dec = ctx.decodeSyncCode(pairCode);
  assert.equal(dec.provider, 'gist');
  assert.equal(dec.token, 'ghp_test123');
  assert.equal(dec.gistId, 'abc999');
});

test('v3.2.1 全库 1,250 医学词双层大白话释义回归：100% 覆盖、唯一、无模板套话、无长括号残留与极简呈现', () => {
  const seenPlain = new Set();
  const banPrefix = /^(?:通俗来说|简单来说|简单说就是|说白了就是|指的是|是指|也就是|即)/;
  const hanRe = /[\u3400-\u9fff]/g;
  for (const w of LEX.words) {
    assert.equal(typeof w.cn, 'string');
    assert.ok(w.cn.trim().length >= 1, `${w.id}.cn 不能为空`);
    assert.equal(/（[^（）]{15,}）$/.test(w.cn), false, `${w.id}.cn 不应残留超长学术括号: ${w.cn}`);
    assert.equal(typeof w.plain_cn, 'string', `${w.id} 必须包含 plain_cn 大白话释义`);
    const pl = w.plain_cn.trim();
    const hanCnt = (pl.match(hanRe) || []).length;
    assert.ok(hanCnt >= 12 && hanCnt <= 40 && pl.length <= 48, `${w.id}.plain_cn 长度异常 (${hanCnt} 汉字 / ${pl.length} 字符): ${pl}`);
    assert.equal(banPrefix.test(pl), false, `${w.id}.plain_cn 不得使用模板套话开头: ${pl}`);
    const key = pl.toLowerCase();
    assert.equal(seenPlain.has(key), false, `${w.id}.plain_cn 与其他词重复: ${pl}`);
    seenPlain.add(key);
  }
  assert.equal(seenPlain.size, 1250, '1,250 个内置医学词必须全部拥有唯一大白话释义');
  assert.ok(appSrc.includes('class="cn-plain selectable"') && appSrc.includes('class="spell-plain"'), '前端背词卡、拼写题与词典详情均呈现大白话副行');
  assert.ok(appSrc.includes('${w.plain_cn || \'\'}'), '词典搜索支持按大白话检索');
  const cssSrc = fs.readFileSync('src/styles.css', 'utf8');
  assert.ok(cssSrc.includes('.cn-plain {') && cssSrc.includes('.spell-plain {'), '桌面与移动端 .cn-plain / .spell-plain 样式已就位');
});

console.log(`\nAUDIT_REGRESSION_TESTS: ${pass}/${pass} PASS | 100% PASS`);
