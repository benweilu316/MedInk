/* ==========================================================================
   杏林词砚 · MedInk — Core Application Controller
   FSRS-6 Cognitive Scheduler + 3-Step Scaffolding + Top-Journal Translation Mode
   ========================================================================== */
(function () {
  'use strict';

  const FSRS = window.MedInkFSRS;
  const BUILTIN = window.MEDINK_LEXICON || { meta: {}, categories: [], morphemes: [], words: [] };
  const GEN_BOOKS_RAW = window.MEDINK_GENERAL_BOOKS || { meta: { books: [] }, books: {} };
  const PASSAGES = window.MEDINK_PASSAGES || { meta: { examiner_playbook: [] }, topics: [], items: [] };
  const IS_NATIVE = !!(window.chrome && window.chrome.webview);
  const IS_ANDROID = !!(window.MedInkAndroid);
  const MOBILE_MQ = '(max-width: 768px), (pointer: coarse) and (max-width: 960px)';
  const IS_MOBILE_UI = () => (typeof window !== 'undefined' && window.matchMedia)
    ? window.matchMedia(MOBILE_MQ).matches
    : IS_ANDROID;
  const APP_VERSION = '3.2.1';
  const GITHUB_RELEASE_API = 'https://api.github.com/repos/benweilu316/MedInk/releases/latest';
  const GITHUB_RELEASE_PAGE = 'https://github.com/benweilu316/MedInk/releases/latest';
  const STORAGE_KEY = 'medink_state_v1';
  const SYNC_CFG_KEY = 'medink_sync_cfg_v1';

  const THEMES = {
    dunhuang: { name: '敦煌岩彩', bg: '#efe7da', dark: false },
    celadon: { name: '汝窑天青', bg: '#eaf1f0', dark: false },
    xuanpaper: { name: '烟雨宣纸', bg: '#f2efe8', dark: false },
    midnight: { name: '松烟夜墨', bg: '#121519', dark: true }
  };

  const DEFAULT_SETTINGS = {
    theme: 'dunhuang',
    wordFont: 'serif',
    fontPreset: 'editorial',
    surfaceTexture: 'xuan',
    clickFeel: 'silk',
    dailyNewLimit: 20,
    dailyReviewLimit: 120,
    desiredRetention: 0.90,
    examDate: '',
    autoSpeak: true,
    speakRate: 0.95,
    soundFx: true,
    waterTouch: true
  };

  // Persistent user state
  let userState = {
    version: 1,
    settings: Object.assign({}, DEFAULT_SETTINGS),
    progress: {},       // wordId -> FSRS CardState
    dailyLogs: {},      // 'YYYY-MM-DD' -> { reviews: n, newLearned: n, lapses: n, rtSum: ms, rtCount: n }
    customWords: [],    // user added offline words
    rtBaseline: [],     // recent 30 recall durations (ms)
    passageProgress: {},// passageId -> FSRS CardState
    passageDrafts: {}   // passageId -> user Chinese draft translation
  };

  // Runtime session state
  let medWords = [];
  let generalBookMap = new Map(); // bookId -> word[]
  let allWords = [];
  let wordMap = new Map();
  let currentView = 'study';
  let studyTrack = 'new';       // new | review
  let studyMode = 'recall';     // recall | translate | spell
  let studyCategory = 'all';    // all | starred | lapsed | book_cet6 | book_ielts | <categoryId>
  let lexDisplayLimit = 160;
  let queue = [];
  let queueIdx = 0;
  let extraBatchUsed = 0;
  let extraBatchDateKey = '';
  let studyClusters = {};       // wordId -> { groupId, pos, size, partners }
  let activePoolRef = [];

  // 5-word micro-warmup & instant left/right review history
  let warmupActive = false;
  let warmupQueue = [];
  let warmupIdx = 0;
  let warmupPending = [];       // [{ word, hard }]
  let sessionHistory = [];      // recent words for lossless ← peek
  let historyIdx = -1;          // -1 = live word, >=0 = peeking sessionHistory[historyIdx]
  let peekPausedElapsedMs = 0;  // freezes active word RT timer during lossless ← peek (fixes B7)
  let shortDueTimer = null;     // auto-refresh timer on review done screen (fixes B9)
  let stateLoadCorrupted = false; // blocks silent empty overwrite on corrupted boot file (fixes B1)
  let lastCardMotion = 'fade';  // 'fade' | 'next' | 'prev' directional book-glide animation
  let quietAudioCtx = null;     // lazy Web Audio synth for gentle study-desk acoustics

  let cardFlipped = false;
  let justRevealed = false;
  let showConfusableDetail = false; // Confusable explanations stay collapsed by default until user expands
  let flippedReason = '';       // '' | 'again' | 'hard' | 'good'
  let cardShownAt = Date.now();
  let revealRtMs = 0;
  let spellChecked = false;
  let spellWasCorrect = false;
  let spellUserInput = '';
  let spellFeedbackHtml = '';
  let transDraftText = '';
  let lastActionUndo = null;
  let queueToken = 0;
  let nativeDataDir = '';
  let nativeVoiceName = '';
  let updateUiState = { stage: 'idle', latest: null, pct: 0, loaded: 0, total: 0, message: '' };
  let syncCfg = { provider: 'gist', token: '', gistId: '', davUrl: '', davUser: '', davPass: '', autoSync: true, lastSyncAt: 0 };
  let syncUiState = { stage: 'idle', message: '', lastMergedWords: 0 };
  let syncDebounceTimer = null;
  let syncPendingMap = {};
  let syncReqSeq = 0;
  let suppressAutoSyncPush = false;

  // Lexicon view state
  let lexTab = 'words';
  let lexQuery = '';
  let lexCat = 'all';
  let lexStat = 'all';
  let selectedWordId = null;

  // Passages view state
  let pasType = 'all';       // all | sentence | abstract
  let pasTopic = 'all';
  let selectedPasId = null;
  let pasShowSkeleton = false;
  let pasShowTerms = false;
  let pasShowAnswer = false;

  // Helpers
  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => Array.from(document.querySelectorAll(sel));

  function esc(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function todayKey(d = new Date()) {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  function getTodayLog() {
    const k = todayKey();
    if (!userState.dailyLogs[k]) {
      userState.dailyLogs[k] = { reviews: 0, newLearned: 0, lapses: 0, rtSum: 0, rtCount: 0 };
    }
    return userState.dailyLogs[k];
  }

  function showToast(msg) {
    const el = $('#toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(showToast._t);
    showToast._t = setTimeout(() => el.classList.remove('show'), 2300);
  }

  function postNative(obj) {
    if (IS_NATIVE) {
      try { window.chrome.webview.postMessage(obj); } catch (e) {}
    }
  }

  function androidHaptic(kind) {
    if (userState.settings && (userState.settings.clickFeel === 'quiet' || userState.settings.waterTouch === false)) return;
    if (IS_ANDROID && window.MedInkAndroid.haptic) {
      try { window.MedInkAndroid.haptic(String(kind || 'selection')); } catch (e) {}
      return;
    }
    if (IS_MOBILE_UI() && navigator.vibrate) {
      try {
        const map = { selection: 8, light: 10, soft: 12, medium: 16, rigid: 14, success: [12, 40, 18] };
        navigator.vibrate(map[kind] || 10);
      } catch (e) {}
    }
  }

  const _cachedNativeShader = (function () {
    try { return IS_ANDROID && window.MedInkAndroid.hasNativeShader && !!window.MedInkAndroid.hasNativeShader(); }
    catch (e) { return false; }
  })();

  function isReduceMotionActive() {
    try {
      if (IS_ANDROID && window.MedInkAndroid.isReduceMotionEnabled && window.MedInkAndroid.isReduceMotionEnabled()) return true;
      if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return true;
    } catch (e) {}
    return false;
  }

  function hasNativeWaterShader() {
    return _cachedNativeShader;
  }

  // Fallback subtle fluid wave ripple canvas for Android < 13 & mobile browsers (Android 13+ uses true AGSL RuntimeShader)
  const fallbackWater = (function () {
    let canvas = null, ctx = null, ripples = [], wakes = [], rafId = 0, lastX = null, lastY = null;
    function ensure() {
      if (hasNativeWaterShader() || isReduceMotionActive()) return false;
      if (!userState.settings || userState.settings.waterTouch === false || userState.settings.clickFeel === 'quiet') return false;
      if (!IS_MOBILE_UI()) return false;
      if (!canvas) {
        canvas = $('#liquidFallbackCanvas');
        if (!canvas) return false;
        ctx = canvas.getContext('2d');
      }
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = Math.floor(window.innerWidth * dpr), h = Math.floor(window.innerHeight * dpr);
      if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
      canvas.classList.add('active');
      return true;
    }
    function loop() {
      if (!ctx || !canvas) { rafId = 0; return; }
      const now = performance.now();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      const isDark = document.documentElement.getAttribute('data-theme') === 'midnight';
      const strokeRgb = isDark ? '124,214,201' : '255,255,255';
      const shadeRgb = isDark ? '255,255,255' : '156,47,27';

      wakes = wakes.filter(p => now - p.t < 420);
      for (const p of wakes) {
        const k = (now - p.t) / 420;
        const r = (14 + k * 38) * dpr;
        const a = (1 - k) * (1 - k) * (isDark ? 0.10 : 0.14);
        const grad = ctx.createRadialGradient(p.x * dpr, p.y * dpr, r * 0.25, p.x * dpr, p.y * dpr, r);
        grad.addColorStop(0, `rgba(${strokeRgb},0)`);
        grad.addColorStop(0.68, `rgba(${strokeRgb},${a})`);
        grad.addColorStop(1, `rgba(${shadeRgb},0)`);
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(p.x * dpr, p.y * dpr, r, 0, Math.PI * 2);
        ctx.fill();
      }

      ripples = ripples.filter(rp => now - rp.t < 580);
      for (const rp of ripples) {
        const k = (now - rp.t) / 580;
        const ease = 1 - Math.pow(1 - k, 3);
        const maxR = Math.hypot(window.innerWidth, window.innerHeight) * (0.42 + 0.28 * rp.str);
        const r = (24 + ease * maxR) * dpr;
        const alpha = (1 - k) * (1 - k) * (isDark ? 0.11 : 0.13);
        ctx.strokeStyle = `rgba(${strokeRgb},${alpha})`;
        ctx.lineWidth = (1.6 + (1 - k) * 2.8) * dpr;
        ctx.beginPath();
        ctx.arc(rp.x * dpr, rp.y * dpr, r, 0, Math.PI * 2);
        ctx.stroke();
        if (r > 26 * dpr) {
          ctx.strokeStyle = `rgba(${shadeRgb},${alpha * 0.24})`;
          ctx.lineWidth = (1.0 + (1 - k) * 1.8) * dpr;
          ctx.beginPath();
          ctx.arc(rp.x * dpr, rp.y * dpr, r - 12 * dpr, 0, Math.PI * 2);
          ctx.stroke();
        }
      }
      if (wakes.length || ripples.length) {
        rafId = requestAnimationFrame(loop);
      } else {
        rafId = 0;
        canvas.classList.remove('active');
      }
    }
    return {
      wake(x, y) {
        if (!ensure()) return;
        if (lastX !== null && Math.hypot(x - lastX, y - lastY) < 14) return;
        lastX = x; lastY = y;
        wakes.push({ x, y, t: performance.now() });
        if (wakes.length > 26) wakes.shift();
        if (!rafId) rafId = requestAnimationFrame(loop);
      },
      resetWake() { lastX = null; lastY = null; },
      burst(x, y, str) {
        if (!ensure()) return;
        ripples.push({ x, y, str: str || 1, t: performance.now() });
        if (!rafId) rafId = requestAnimationFrame(loop);
      }
    };
  })();

  function triggerLiquidWave(xNorm = 0.5, yNorm = 0.85, strength = 1.0) {
    if (isReduceMotionActive()) return;
    if (!userState.settings || userState.settings.waterTouch === false || userState.settings.clickFeel === 'quiet') return;
    if (IS_ANDROID && hasNativeWaterShader() && window.MedInkAndroid.triggerWave) {
      try { window.MedInkAndroid.triggerWave(Number(xNorm), Number(yNorm), Number(strength)); return; } catch (e) {}
    }
    if (!hasNativeWaterShader()) {
      fallbackWater.burst(window.innerWidth * xNorm, window.innerHeight * yNorm, strength);
    }
  }

  function persistState() {
    if (stateLoadCorrupted) return; // Never overwrite an unparseable user save file with empty defaults (fixes B1)
    const raw = JSON.stringify(userState);
    if (IS_NATIVE) {
      postNative({ type: 'saveState', stateJson: raw });
    }
    if (IS_ANDROID && window.MedInkAndroid.saveState) {
      try { window.MedInkAndroid.saveState(raw); } catch (e) {}
    }
    try { localStorage.setItem(STORAGE_KEY, raw); } catch (e) {}
    if (!suppressAutoSyncPush) scheduleAutoSyncPush();
  }

  function speakText(text, customRate) {
    if (!text) return;
    const rate = customRate || userState.settings.speakRate || 0.95;
    // Trigger subtle soundwave ripple on visible speaker icon
    const spBtn = $('#btnSpeakWord') || $('#btnSpeakAnsWord') || $('#btnLexSpeak');
    if (spBtn && spBtn.classList && spBtn.classList.contains('speak-circle')) {
      spBtn.classList.remove('speaking');
      void spBtn.offsetWidth;
      spBtn.classList.add('speaking');
      clearTimeout(speakText._rt);
      speakText._rt = setTimeout(() => spBtn.classList.remove('speaking'), 740);
    }
    if (IS_NATIVE) {
      postNative({ type: 'speak', text: text, rate: rate });
      return;
    }
    if (IS_ANDROID && window.MedInkAndroid.speak) {
      try { window.MedInkAndroid.speak(String(text), Number(rate)); return; } catch (e) {}
    }
    if (window.speechSynthesis) {
      try {
        window.speechSynthesis.cancel();
        const u = new SpeechSynthesisUtterance(text);
        u.lang = 'en-US';
        u.rate = rate;
        window.speechSynthesis.speak(u);
      } catch (e) {}
    }
  }

  // Pure offline Web Audio gentle study-desk acoustics (wooden chime & xuan-paper rustle, ultra quiet)
  function playQuietSound(kind) {
    if (!userState.settings || userState.settings.soundFx === false) return;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    try {
      if (!quietAudioCtx) quietAudioCtx = new AudioCtx();
      if (quietAudioCtx.state === 'suspended') quietAudioCtx.resume().catch(() => {});
      const ctx = quietAudioCtx;
      const t = ctx.currentTime;

      const playTone = (freq, startOffset, dur, peakGain, endFreq) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, t + startOffset);
        if (endFreq) osc.frequency.exponentialRampToValueAtTime(endFreq, t + startOffset + dur);
        gain.gain.setValueAtTime(0.0001, t + startOffset);
        gain.gain.linearRampToValueAtTime(peakGain, t + startOffset + 0.008);
        gain.gain.exponentialRampToValueAtTime(0.0001, t + startOffset + dur);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(t + startOffset);
        osc.stop(t + startOffset + dur + 0.015);
      };

      const playPaperRustle = (centerHz, dur, peakGain) => {
        const len = Math.max(256, Math.floor(ctx.sampleRate * dur));
        const buf = ctx.createBuffer(1, len, ctx.sampleRate);
        const data = buf.getChannelData(0);
        for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1);
        const src = ctx.createBufferSource();
        src.buffer = buf;
        const filt = ctx.createBiquadFilter();
        filt.type = 'bandpass';
        filt.frequency.setValueAtTime(centerHz, t);
        filt.Q.setValueAtTime(1.4, t);
        const gain = ctx.createGain();
        gain.gain.setValueAtTime(0.0001, t);
        gain.gain.linearRampToValueAtTime(peakGain, t + dur * 0.25);
        gain.gain.exponentialRampToValueAtTime(0.0001, t + dur);
        src.connect(filt);
        filt.connect(gain);
        gain.connect(ctx.destination);
        src.start(t);
        src.stop(t + dur + 0.01);
      };

      const isCrisp = userState.settings.clickFeel === 'crisp';
      const pitchBoost = isCrisp ? 1.18 : 1.0;
      const durScale = isCrisp ? 0.72 : 1.0;

      if (kind === 'next') {
        playTone(523.25 * pitchBoost, 0, 0.075 * durScale, isCrisp ? 0.05 : 0.042, 587.33 * pitchBoost);
        playTone(659.25 * pitchBoost, 0.032 * durScale, 0.095 * durScale, isCrisp ? 0.036 : 0.030);
      } else if (kind === 'reveal') {
        playPaperRustle(isCrisp ? 1700 : 1350, 0.068 * durScale, 0.036);
      } else if (kind === 'prev') {
        playPaperRustle(isCrisp ? 1250 : 960, 0.052 * durScale, 0.026);
      } else if (kind === 'hard') {
        playTone(349.23 * pitchBoost, 0, 0.095 * durScale, 0.036, 293.66 * pitchBoost);
      } else if (kind === 'master') {
        playTone(587.33 * pitchBoost, 0, 0.11 * durScale, 0.045);
        playTone(880.0 * pitchBoost, 0.052 * durScale, 0.16 * durScale, 0.036);
      } else if (kind === 'complete') {
        playTone(523.25, 0, 0.14, 0.042);
        playTone(659.25, 0.075, 0.15, 0.038);
        playTone(783.99, 0.15, 0.22, 0.035);
      } else if (kind === 'click') {
        playTone(460 * pitchBoost, 0, 0.042 * durScale, isCrisp ? 0.03 : 0.022, 520 * pitchBoost);
      }
    } catch (e) {}
  }

  function syncSoundFxButton() {
    const btn = $('#btnSoundFx');
    if (!btn) return;
    const on = userState.settings.soundFx !== false;
    btn.classList.toggle('active', on);
    btn.title = on ? '书房轻音效：开（点击切换静音）' : '书房轻音效：静音（点击开启）';
    btn.innerHTML = on
      ? '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"><path d="M11 5 6 9H2v6h4l5 4V5z"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/></svg>'
      : '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"><path d="M11 5 6 9H2v6h4l5 4V5z"/><line x1="22" y1="9" x2="16" y2="15"/><line x1="16" y1="9" x2="22" y2="15"/></svg>';
  }

  function applyAppearance(persist = false) {
    const s = userState.settings;
    const tid = THEMES[s.theme] ? s.theme : 'dunhuang';
    const surf = ['xuan', 'glass', 'minimal'].includes(s.surfaceTexture) ? s.surfaceTexture : 'xuan';
    const feel = ['silk', 'crisp', 'quiet'].includes(s.clickFeel) ? s.clickFeel : 'silk';
    const fp = ['editorial', 'wenkai', 'modern', 'classic'].includes(s.fontPreset)
      ? s.fontPreset
      : (s.wordFont === 'sans' ? 'modern' : 'editorial');
    s.theme = tid;
    s.surfaceTexture = surf;
    s.clickFeel = feel;
    s.fontPreset = fp;
    s.wordFont = fp === 'modern' ? 'sans' : 'serif';
    s.waterTouch = s.waterTouch === undefined ? true : Boolean(s.waterTouch);
    document.documentElement.setAttribute('data-theme', tid);
    document.documentElement.setAttribute('data-surface', surf);
    document.documentElement.setAttribute('data-feel', feel);
    document.documentElement.setAttribute('data-fontpreset', fp);
    document.documentElement.setAttribute('data-wordfont', s.wordFont);
    if (IS_ANDROID) document.documentElement.setAttribute('data-platform', 'android');
    const metaTc = $('#metaThemeColor');
    if (metaTc) metaTc.setAttribute('content', THEMES[tid].bg);
    $$('.theme-dot').forEach(b => b.classList.toggle('active', b.dataset.setTheme === tid));
    postNative({ type: 'setThemeBg', hex: THEMES[tid].bg, dark: THEMES[tid].dark });
    if (IS_ANDROID) {
      try {
        if (window.MedInkAndroid.setThemeChrome) window.MedInkAndroid.setThemeChrome(THEMES[tid].bg, !!THEMES[tid].dark);
        if (window.MedInkAndroid.setWaterEnabled) window.MedInkAndroid.setWaterEnabled(s.waterTouch !== false && feel !== 'quiet');
      } catch (e) {}
    }
    if (persist) persistState();
  }

  function applyTheme(themeId, persist = true) {
    userState.settings.theme = THEMES[themeId] ? themeId : 'dunhuang';
    applyAppearance(persist);
  }

  function isPlainObj(x) {
    return !!x && typeof x === 'object' && !Array.isArray(x);
  }

  function sanitizeStateObject(rawObj, strict = false) {
    if (!isPlainObj(rawObj)) throw new Error('根对象无效');
    if (strict) {
      const allowedTop = new Set(['version', 'settings', 'progress', 'dailyLogs', 'customWords', 'rtBaseline', 'passageProgress', 'passageDrafts']);
      for (const k of Object.keys(rawObj)) {
        if (!allowedTop.has(k)) throw new Error(`包含未识别或错放的顶层字段：${k}`);
      }
      if (isPlainObj(rawObj.settings)) {
        const allowedSet = new Set(Object.keys(DEFAULT_SETTINGS));
        for (const sk of Object.keys(rawObj.settings)) {
          if (!allowedSet.has(sk)) throw new Error(`settings 包含未识别字段：${sk}`);
        }
      }
    }
    if (strict && !isPlainObj(rawObj.progress)) throw new Error('缺少有效 progress 对象');
    if (strict && 'dailyLogs' in rawObj && !isPlainObj(rawObj.dailyLogs)) throw new Error('dailyLogs 必须为对象');
    if (strict && 'settings' in rawObj && !isPlainObj(rawObj.settings)) throw new Error('settings 必须为对象');
    if (strict && 'customWords' in rawObj && !Array.isArray(rawObj.customWords)) throw new Error('customWords 必须为数组');
    if (strict && 'rtBaseline' in rawObj && !Array.isArray(rawObj.rtBaseline)) throw new Error('rtBaseline 必须为数组');
    if (strict && 'passageProgress' in rawObj && !isPlainObj(rawObj.passageProgress)) throw new Error('passageProgress 必须为对象');
    if (strict && 'passageDrafts' in rawObj && !isPlainObj(rawObj.passageDrafts)) throw new Error('passageDrafts 必须为对象');

    const rawSet = isPlainObj(rawObj.settings) ? rawObj.settings : {};
    const parseNum = (v, min, max, fallback, fieldName) => {
      if (v === undefined) return fallback;
      if (strict && (typeof v !== 'number' || !Number.isFinite(v))) {
        throw new Error(`settings.${fieldName} 必须为有效数字`);
      }
      const n = Number(v);
      return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
    };
    if (strict && rawSet.theme !== undefined && !THEMES[rawSet.theme]) {
      throw new Error('settings.theme 无效');
    }
    const validSurfaces = ['xuan', 'glass', 'minimal'];
    const validFeels = ['silk', 'crisp', 'quiet'];
    const validFonts = ['editorial', 'wenkai', 'modern', 'classic'];
    if (strict && rawSet.surfaceTexture !== undefined && !validSurfaces.includes(rawSet.surfaceTexture)) {
      throw new Error('settings.surfaceTexture 无效');
    }
    if (strict && rawSet.clickFeel !== undefined && !validFeels.includes(rawSet.clickFeel)) {
      throw new Error('settings.clickFeel 无效');
    }
    if (strict && rawSet.fontPreset !== undefined && !validFonts.includes(rawSet.fontPreset)) {
      throw new Error('settings.fontPreset 无效');
    }
    const parseBool = (v, fallback, fieldName) => {
      if (v === undefined) return fallback;
      if (strict && typeof v !== 'boolean') {
        throw new Error(`settings.${fieldName} 必须为布尔值`);
      }
      return Boolean(v);
    };
    const inferredFont = validFonts.includes(rawSet.fontPreset)
      ? rawSet.fontPreset
      : (rawSet.wordFont === 'sans' ? 'modern' : DEFAULT_SETTINGS.fontPreset);
    const settings = {
      theme: THEMES[rawSet.theme] ? String(rawSet.theme) : DEFAULT_SETTINGS.theme,
      wordFont: inferredFont === 'modern' ? 'sans' : 'serif',
      fontPreset: inferredFont,
      surfaceTexture: validSurfaces.includes(rawSet.surfaceTexture) ? rawSet.surfaceTexture : DEFAULT_SETTINGS.surfaceTexture,
      clickFeel: validFeels.includes(rawSet.clickFeel) ? rawSet.clickFeel : DEFAULT_SETTINGS.clickFeel,
      dailyNewLimit: Math.round(parseNum(rawSet.dailyNewLimit, 5, 80, DEFAULT_SETTINGS.dailyNewLimit, 'dailyNewLimit')),
      dailyReviewLimit: Math.round(parseNum(rawSet.dailyReviewLimit, 10, 500, DEFAULT_SETTINGS.dailyReviewLimit, 'dailyReviewLimit')),
      desiredRetention: parseNum(rawSet.desiredRetention, 0.80, 0.96, DEFAULT_SETTINGS.desiredRetention, 'desiredRetention'),
      examDate: (typeof rawSet.examDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(rawSet.examDate)) ? rawSet.examDate : '',
      autoSpeak: parseBool(rawSet.autoSpeak, DEFAULT_SETTINGS.autoSpeak, 'autoSpeak'),
      speakRate: parseNum(rawSet.speakRate, 0.70, 1.20, DEFAULT_SETTINGS.speakRate, 'speakRate'),
      soundFx: parseBool(rawSet.soundFx, DEFAULT_SETTINGS.soundFx, 'soundFx'),
      waterTouch: parseBool(rawSet.waterTouch, DEFAULT_SETTINGS.waterTouch, 'waterTouch')
    };

    const sanitizeCard = (c, k, label) => {
      const validStates = ['new', 'learning', 'review', 'relearning'];
      if (strict) {
        if (c.state !== undefined && !validStates.includes(c.state)) throw new Error(`${label}[${k}].state 无效`);
        for (const nf of ['due', 'stability', 'difficulty', 'elapsedDays', 'scheduledDays']) {
          if (c[nf] !== undefined && (typeof c[nf] !== 'number' || !Number.isFinite(c[nf]))) {
            throw new Error(`${label}[${k}].${nf} 必须为有效数字`);
          }
        }
        for (const intf of ['reps', 'lapses']) {
          if (c[intf] !== undefined && (typeof c[intf] !== 'number' || !Number.isInteger(c[intf]) || c[intf] < 0)) {
            throw new Error(`${label}[${k}].${intf} 必须为非负整数`);
          }
        }
        if (c.lastReview !== undefined && c.lastReview !== null && (typeof c.lastReview !== 'number' || !Number.isFinite(c.lastReview))) {
          throw new Error(`${label}[${k}].lastReview 无效`);
        }
      }
      const st = validStates.includes(c.state) ? c.state : 'new';
      const reps = Math.max(0, Math.floor(Number(c.reps) || 0));
      // Strict import must reject non-new card missing valid reps>=1 (fixes B2)
      if (strict && st !== 'new' && reps < 1) {
        throw new Error(`${label}[${k}] 非 new 状态必须提供有效 reps >= 1`);
      }
      return {
        wordId: String(c.wordId || k),
        state: st,
        due: Number.isFinite(Number(c.due)) ? Number(c.due) : Date.now(),
        stability: Number.isFinite(Number(c.stability)) ? Math.max(0, Number(c.stability)) : 0,
        difficulty: Number.isFinite(Number(c.difficulty)) ? Math.min(10, Math.max(0, Number(c.difficulty))) : 0,
        elapsedDays: Number.isFinite(Number(c.elapsedDays)) ? Math.max(0, Number(c.elapsedDays)) : 0,
        scheduledDays: Number.isFinite(Number(c.scheduledDays)) ? Math.max(0, Number(c.scheduledDays)) : 0,
        reps,
        lapses: Math.max(0, Math.floor(Number(c.lapses) || 0)),
        lastReview: (c.lastReview === null || c.lastReview === undefined) ? null : (Number.isFinite(Number(c.lastReview)) ? Number(c.lastReview) : null),
        rtHistory: Array.isArray(c.rtHistory) ? c.rtHistory.map(Number).filter(x => Number.isFinite(x) && x >= 0).slice(-8) : [],
        starred: Boolean(c.starred),
        note: typeof c.note === 'string' ? c.note : ''
      };
    };

    const progress = {};
    if (isPlainObj(rawObj.progress)) {
      Object.keys(rawObj.progress).forEach(k => {
        const c = rawObj.progress[k];
        if (!isPlainObj(c)) {
          if (strict) throw new Error(`progress[${k}] 必须为对象`);
          return;
        }
        progress[String(k)] = sanitizeCard(c, k, 'progress');
      });
    } else if (!strict && Array.isArray(rawObj.progress)) {
      // Recover card progress even if corrupted into an array on boot (fixes B1)
      rawObj.progress.forEach(c => {
        if (isPlainObj(c) && typeof c.wordId === 'string' && c.wordId.trim()) {
          progress[c.wordId.trim()] = sanitizeCard(c, c.wordId.trim(), 'progress');
        }
      });
    } else if (!strict && rawObj.progress !== undefined && rawObj.progress !== null) {
      throw new Error('progress 损坏无法自动修复');
    }

    const dailyLogs = {};
    if (isPlainObj(rawObj.dailyLogs)) {
      Object.keys(rawObj.dailyLogs).forEach(dk => {
        const row = rawObj.dailyLogs[dk];
        if (!/^\d{4}-\d{2}-\d{2}$/.test(dk) || !isPlainObj(row)) {
          if (strict) throw new Error(`dailyLogs[${dk}] 格式无效`);
          return;
        }
        dailyLogs[dk] = {
          reviews: Math.max(0, Math.floor(Number(row.reviews) || 0)),
          newLearned: Math.max(0, Math.floor(Number(row.newLearned) || 0)),
          lapses: Math.max(0, Math.floor(Number(row.lapses) || 0)),
          rtSum: Math.max(0, Number(row.rtSum) || 0),
          rtCount: Math.max(0, Math.floor(Number(row.rtCount) || 0))
        };
      });
    }

    const customWords = [];
    if (Array.isArray(rawObj.customWords)) {
      rawObj.customWords.forEach(w => {
        if (!isPlainObj(w) || typeof w.word !== 'string' || !w.word.trim()) return;
        customWords.push({
          id: String(w.id || ('w_custom_' + w.word.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_'))),
          word: w.word.trim(),
          ipa: typeof w.ipa === 'string' ? w.ipa : '',
          pos: typeof w.pos === 'string' ? w.pos : 'n.',
          cn: typeof w.cn === 'string' ? w.cn : '',
          plain_cn: typeof w.plain_cn === 'string' ? w.plain_cn : '',
          exam_note: typeof w.exam_note === 'string' ? w.exam_note : '',
          category: typeof w.category === 'string' ? w.category : 'clinical_ebm',
          category_label: typeof w.category_label === 'string' ? w.category_label : '自定义医学词',
          freq: Math.min(5, Math.max(1, Math.floor(Number(w.freq) || 5))),
          morphemes: Array.isArray(w.morphemes) ? w.morphemes.filter(isPlainObj).map(m => ({ part: String(m.part || ''), meaning: String(m.meaning || '') })) : [],
          collocations: Array.isArray(w.collocations) ? w.collocations.filter(isPlainObj).map(c => ({ en: String(c.en || ''), zh: String(c.zh || '') })) : [],
          sentence_en: typeof w.sentence_en === 'string' ? w.sentence_en : '',
          sentence_zh: typeof w.sentence_zh === 'string' ? w.sentence_zh : '',
          confusables: Array.isArray(w.confusables) ? w.confusables.filter(isPlainObj).map(cf => ({ word: String(cf.word || ''), diff: String(cf.diff || '') })) : []
        });
      });
    }

    const rtBaseline = Array.isArray(rawObj.rtBaseline)
      ? rawObj.rtBaseline.map(Number).filter(x => Number.isFinite(x) && x > 0 && x < 120000).slice(-40)
      : [];

    const passageProgress = {};
    if (isPlainObj(rawObj.passageProgress)) {
      Object.keys(rawObj.passageProgress).forEach(pk => {
        const c = rawObj.passageProgress[pk];
        if (!isPlainObj(c)) {
          if (strict) throw new Error(`passageProgress[${pk}] 必须为对象`);
          return;
        }
        passageProgress[String(pk)] = sanitizeCard(c, pk, 'passageProgress');
      });
    }

    const passageDrafts = {};
    if (isPlainObj(rawObj.passageDrafts)) {
      Object.keys(rawObj.passageDrafts).forEach(pk => {
        if (typeof rawObj.passageDrafts[pk] === 'string') passageDrafts[String(pk)] = rawObj.passageDrafts[pk];
      });
    }

    return {
      version: 1,
      settings,
      progress,
      dailyLogs,
      customWords,
      rtBaseline,
      passageProgress,
      passageDrafts
    };
  }

  function mergeProgressCard(prog, oldKey, targetId) {
    if (!prog || !prog[oldKey] || oldKey === targetId) return false;
    const oldCard = prog[oldKey];
    const curCard = prog[targetId];
    const mergedStar = Boolean(oldCard.starred || (curCard && curCard.starred));
    const mergedNote = (curCard && curCard.note) ? curCard.note : (oldCard.note || '');
    const pickOld = !curCard
      || (oldCard.reps || 0) > (curCard.reps || 0)
      || ((oldCard.reps || 0) === (curCard.reps || 0) && (oldCard.stability || 0) > (curCard.stability || 0))
      || ((oldCard.reps || 0) === (curCard.reps || 0) && (oldCard.stability || 0) === (curCard.stability || 0) && (oldCard.lastReview || 0) > (curCard.lastReview || 0));
    if (pickOld) {
      prog[targetId] = Object.assign({}, oldCard, { wordId: targetId, starred: mergedStar, note: mergedNote });
    } else {
      curCard.starred = mergedStar;
      if (mergedNote && !curCard.note) curCard.note = mergedNote;
    }
    delete prog[oldKey];
    return true;
  }

  function migrateLegacyBookProgress(canonicalByLower, explicitAliases) {
    const prog = userState.progress || {};
    let changed = false;
    // 1. Migrate explicit custom/passage alias IDs whose headword was promoted into built-in v3 medical lexicon (fixes U03)
    if (explicitAliases) {
      explicitAliases.forEach((targetId, oldId) => {
        if (mergeProgressCard(prog, oldId, targetId)) changed = true;
      });
    }
    // 2. Migrate legacy book_cet6_* / book_ielts_* AND v2 w_gen_* IDs promoted into v3 medical lexicon (fixes U01)
    Object.keys(prog).forEach(k => {
      const m = k.match(/^(?:book_(?:cet6|ielts)_|w_gen_)(.+)$/);
      if (!m) return;
      const slug = m[1];
      const wSpace = slug.replace(/_/g, ' ');
      const wHyphen = slug.replace(/_/g, '-');
      const target = canonicalByLower.get(wSpace) || canonicalByLower.get(wHyphen) || canonicalByLower.get(slug);
      if (target && target.id !== k) {
        if (mergeProgressCard(prog, k, target.id)) changed = true;
      }
    });
    return changed;
  }

  function rebuildWordIndex() {
    wordMap = new Map();
    generalBookMap = new Map();
    const canonicalByLower = new Map();
    const explicitAliases = new Map();
    const combined = [];
    const medList = [];

    // 1. Authoritative built-in medical words register first
    (BUILTIN.words || []).forEach(w => {
      const key = w.word.trim().toLowerCase();
      if (!canonicalByLower.has(key)) {
        const clone = Object.assign({}, w);
        canonicalByLower.set(key, clone);
        wordMap.set(clone.id, clone);
        combined.push(clone);
        medList.push(clone);
      }
    });

    // 2. General books (CET-6 / IELTS): share canonical progress ID with overlapping medical headwords
    // while preserving the original general-book definition inside the CET-6 / IELTS book view (fixes U02)
    const metas = (GEN_BOOKS_RAW.meta && GEN_BOOKS_RAW.meta.books) || [];
    const booksObj = GEN_BOOKS_RAW.books || {};
    metas.forEach(bm => {
      const rows = booksObj[bm.id] || [];
      const bookArr = [];
      const seenInBook = new Set();
      rows.forEach(r => {
        const rawW = String(r[0] || '').trim();
        if (!rawW) return;
        const low = rawW.toLowerCase();
        if (seenInBook.has(low)) return;
        seenInBook.add(low);

        let obj = canonicalByLower.get(low);
        if (!obj) {
          obj = {
            id: 'w_gen_' + low.replace(/[^a-z0-9]+/g, '_'),
            word: rawW,
            ipa: r[1] || '',
            pos: r[2] || '',
            cn: r[3] || '',
            exam_note: '',
            category: bm.id,
            category_label: bm.label,
            books: [bm.id],
            freq: 3,
            isGeneral: true,
            morphemes: [],
            collocations: [],
            sentence_en: '',
            sentence_zh: '',
            confusables: []
          };
          canonicalByLower.set(low, obj);
          wordMap.set(obj.id, obj);
          combined.push(obj);
          bookArr.push(obj);
        } else {
          if (!Array.isArray(obj.books)) obj.books = [];
          if (!obj.books.includes(bm.id)) obj.books.push(bm.id);
          if (!obj.isGeneral && r[3]) {
            // Overlapping medical + general headword: keep general meaning primary in CET6/IELTS view, share canonical ID
            const genView = Object.assign({}, obj, {
              cn: `${r[3]}  ｜  【医学】${obj.cn}`,
              category: bm.id,
              category_label: bm.label,
              isGeneral: true
            });
            bookArr.push(genView);
          } else {
            bookArr.push(obj);
          }
        }
      });
      generalBookMap.set(bm.id, bookArr);
    });

    // 3. Merge customWords: if headword exists in ANY built-in/general book, reuse canonical ID & migrate legacy custom/pas progress (fixes U03)
    (userState.customWords || []).forEach(cw => {
      const key = String(cw.word || '').trim().toLowerCase();
      if (!key) return;
      const exist = canonicalByLower.get(key);
      if (exist) {
        if (cw.id && cw.id !== exist.id) {
          explicitAliases.set(cw.id, exist.id);
          cw.id = exist.id;
        }
        if (cw.cn) exist.cn = cw.cn;
        if (cw.plain_cn) exist.plain_cn = cw.plain_cn;
        if (cw.ipa) exist.ipa = cw.ipa;
        if (cw.pos) exist.pos = cw.pos;
        if (cw.sentence_en) exist.sentence_en = cw.sentence_en;
        if (cw.sentence_zh) exist.sentence_zh = cw.sentence_zh;
        if (cw.morphemes && cw.morphemes.length) exist.morphemes = cw.morphemes;
      } else {
        const clone = Object.assign({}, cw);
        if (!clone.id || wordMap.has(clone.id)) {
          const slug = key.replace(/[^a-z0-9]+/g, '_') || 'term';
          let candId = 'w_custom_' + slug;
          let seq = 2;
          while (wordMap.has(candId)) { candId = `w_custom_${slug}_${seq++}`; }
          clone.id = candId;
          cw.id = candId;
        }
        canonicalByLower.set(key, clone);
        wordMap.set(clone.id, clone);
        combined.push(clone);
        medList.push(clone);
      }
    });

    medWords = medList;
    const migrated = migrateLegacyBookProgress(canonicalByLower, explicitAliases);
    if (migrated) persistState();
    allWords = combined;
    if (!selectedWordId && medWords.length > 0) selectedWordId = medWords[0].id;
    if (!selectedPasId && (PASSAGES.items || []).length > 0) selectedPasId = PASSAGES.items[0].id;
  }

  function highlightWordInSentence(sentence, word) {
    if (!sentence) return '';
    const safe = esc(sentence);
    if (!word) return safe;
    const wClean = word.trim();
    const stem = wClean.length >= 6 ? wClean.slice(0, Math.max(5, wClean.length - 2)) : wClean;
    const reFull = new RegExp(`\\b(${wClean.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[a-z]*)\\b`, 'ig');
    if (reFull.test(safe)) {
      return safe.replace(reFull, '<mark>$1</mark>');
    }
    const reStem = new RegExp(`\\b(${stem.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[a-z]*)\\b`, 'ig');
    return safe.replace(reStem, '<mark>$1</mark>');
  }

  function effectiveRet() {
    return FSRS.effectiveRetention(
      userState.settings.desiredRetention || 0.90,
      userState.settings.examDate || null,
      Date.now()
    );
  }

  function getCardState(wordId) {
    return userState.progress[wordId] || FSRS.createCard(wordId, Date.now());
  }

  function cardStatusBucket(card) {
    if (!card || card.state === 'new' || card.reps === 0) return 'new';
    if (card.state === 'review' && (card.stability || 0) >= 21) return 'mastered';
    if (card.state === 'review') return 'review';
    return 'learning';
  }

  function medianOf(arr) {
    if (!arr || !arr.length) return 0;
    const s = arr.slice().sort((a, b) => a - b);
    const m = Math.floor(s.length / 2);
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  }

  function wordStatusLabel(card) {
    const b = cardStatusBucket(card);
    if (b === 'new') return '尚未学习';
    if (b === 'mastered') return '已熟记';
    return '巩固中';
  }

  function getActivePool() {
    if (studyCategory === 'starred') {
      return allWords.filter(w => userState.progress[w.id] && userState.progress[w.id].starred);
    }
    if (studyCategory === 'lapsed') {
      return allWords.filter(w => userState.progress[w.id] && (userState.progress[w.id].lapses || 0) > 0);
    }
    if (generalBookMap.has(studyCategory)) {
      return generalBookMap.get(studyCategory);
    }
    if (studyCategory !== 'all') {
      return medWords.filter(w => w.category === studyCategory);
    }
    return medWords;
  }

  function countPoolStats(pool, now = Date.now()) {
    let dueTotal = 0, newTotal = 0, learnedTotal = 0;
    for (const w of pool) {
      const c = userState.progress[w.id];
      if (!c || c.state === 'new' || c.reps === 0) {
        newTotal++;
      } else {
        learnedTotal++;
        if (c.due <= now) dueTotal++;
      }
    }
    return { dueTotal, newTotal, learnedTotal, total: pool.length };
  }

  function pushSessionHistory(word) {
    if (!word) return;
    if (sessionHistory.length && sessionHistory[sessionHistory.length - 1].id === word.id) {
      historyIdx = -1;
      return;
    }
    sessionHistory.push(word);
    if (sessionHistory.length > 25) sessionHistory.shift();
    historyIdx = -1;
  }

  // ==================== STUDY QUEUE ENGINE ====================
  function clearShortDueTimer() {
    if (shortDueTimer) {
      clearTimeout(shortDueTimer);
      shortDueTimer = null;
    }
  }

  function rebuildStudyQueue(extraNew = 0, autoSwitchTrack = false) {
    clearShortDueTimer();
    const now = Date.now();
    const tKey = todayKey();
    if (extraBatchDateKey !== tKey) {
      extraBatchDateKey = tKey;
      extraBatchUsed = 0;
    }
    const today = getTodayLog();
    const pool = getActivePool();
    activePoolRef = pool;

    warmupActive = false;
    warmupQueue = [];
    warmupIdx = 0;
    warmupPending = [];
    historyIdx = -1;
    peekPausedElapsedMs = 0;

    const st = countPoolStats(pool, now);
    const baseQuota = (userState.settings.dailyNewLimit || 20) + extraBatchUsed + extraNew;
    const remNewQuota = Math.max(0, baseQuota - (today.newLearned || 0));

    if (autoSwitchTrack) {
      if ((studyCategory === 'starred' || studyCategory === 'lapsed') && st.newTotal === 0 && st.dueTotal > 0) {
        studyTrack = 'review';
      } else if (studyTrack === 'new' && (st.newTotal === 0 || remNewQuota === 0) && st.dueTotal > 0) {
        studyTrack = 'review';
      } else if (studyTrack === 'review' && st.dueTotal === 0 && st.newTotal > 0) {
        studyTrack = 'new';
      }
    }

    const dailyLimit = baseQuota;
    const neuro = (FSRS && FSRS.neuro) || window.MedInkNeuro;

    if (studyTrack === 'new') {
      if (neuro && neuro.buildContrastiveNewQueue) {
        const res = neuro.buildContrastiveNewQueue(pool, userState.progress, now, {
          dailyNewLimit: dailyLimit,
          todayNewCount: today.newLearned || 0,
          maxClusterSize: 3
        });
        queue = Array.isArray(res && res.queue) ? res.queue : [];
        studyClusters = (res && res.clusters) ? res.clusters : {};
      } else {
        const res = FSRS.buildStudyQueue(pool, userState.progress, now, {
          mode: 'new',
          dailyNewLimit: dailyLimit,
          todayNewCount: today.newLearned || 0,
          category: 'all'
        });
        queue = Array.isArray(res && res.queue) ? res.queue : [];
        studyClusters = {};
      }
    } else {
      const res = FSRS.buildStudyQueue(pool, userState.progress, now, {
        mode: 'review',
        dailyReviewLimit: userState.settings.dailyReviewLimit || 120,
        category: 'all',
        minConfusableGap: 5,
        autoAntiInterference: true
      });
      queue = Array.isArray(res && res.queue) ? res.queue : [];
      studyClusters = {};
    }

    queueIdx = 0;
    queueToken += 1;
    lastActionUndo = null;
    resetCurrentCardUi();
    updateStudyCounters();
    renderStudyCard();
  }

  function resetCurrentCardUi() {
    cardFlipped = false;
    justRevealed = false;
    showConfusableDetail = false;
    flippedReason = '';
    cardShownAt = Date.now();
    peekPausedElapsedMs = 0;
    revealRtMs = 0;
    spellChecked = false;
    spellWasCorrect = false;
    spellUserInput = '';
    spellFeedbackHtml = '';
    transDraftText = '';
  }

  function updateStudyCounters() {
    const now = Date.now();
    const pool = activePoolRef.length ? activePoolRef : getActivePool();
    const stats = countPoolStats(pool, now);
    const doneToday = getTodayLog().reviews || 0;

    // Update topbar clean pill
    const pill = $('#tbTodayPill');
    if (pill) pill.textContent = `今日 ${doneToday} 词`;

    // Update track segmented tabs + due badge
    $$('#trackControl .seg-btn').forEach(b => b.classList.toggle('active', b.dataset.track === studyTrack));
    const badge = $('#dueBadge');
    if (badge) {
      if (stats.dueTotal > 0) {
        badge.textContent = stats.dueTotal > 99 ? '99+' : String(stats.dueTotal);
        badge.style.display = 'inline-flex';
      } else {
        badge.style.display = 'none';
      }
    }

    // Quiet single pace readout
    const paceEl = $('#studyPaceText');
    let pct = 100;
    if (historyIdx >= 0) {
      if (paceEl) paceEl.textContent = `回看刚过词 (${historyIdx + 1}/${sessionHistory.length})`;
      pct = queue.length ? Math.min(100, Math.round((queueIdx / queue.length) * 100)) : 100;
    } else if (warmupActive) {
      if (paceEl) paceEl.textContent = `趁热快检 ${Math.min(warmupIdx + 1, warmupQueue.length)} / ${warmupQueue.length}`;
      pct = Math.min(100, Math.round((warmupIdx / Math.max(1, warmupQueue.length)) * 100));
    } else if (queue.length > 0 && queueIdx < queue.length) {
      const label = studyTrack === 'new' ? '本轮新词' : '本轮复习';
      if (paceEl) paceEl.textContent = `${label} ${queueIdx + 1} / ${queue.length}`;
      pct = Math.min(100, Math.round((queueIdx / queue.length) * 100));
    } else {
      if (paceEl) {
        paceEl.textContent = studyTrack === 'new'
          ? (stats.newTotal > 0 ? '今日新词已完成' : '新词已全部学完')
          : (stats.dueTotal > 0 ? `还剩 ${stats.dueTotal} 词待复习` : '待复习已清零');
      }
      pct = 100;
    }

    const fill = $('#studyProgressFill');
    if (fill) fill.style.width = pct + '%';
  }

  function renderCategoryMenus() {
    const cats = BUILTIN.categories || [];
    const genMetas = (GEN_BOOKS_RAW.meta && GEN_BOOKS_RAW.meta.books) || [];
    const counts = {};
    let starredCnt = 0, lapsedCnt = 0;
    medWords.forEach(w => { counts[w.category] = (counts[w.category] || 0) + 1; });
    allWords.forEach(w => {
      const p = userState.progress[w.id];
      if (p && p.starred) starredCnt++;
      if (p && p.lapses > 0) lapsedCnt++;
    });

    const medItems = [
      { id: 'all', label: '医学考博全科（默认）', cnt: medWords.length },
      { id: 'starred', label: '重点星标词', cnt: starredCnt },
      { id: 'lapsed', label: '历史易错词', cnt: lapsedCnt }
    ].concat(cats.map(c => ({ id: c.id, label: c.label, cnt: counts[c.id] || 0 })));
    const genItems = genMetas.map(bm => ({ id: bm.id, label: bm.label, cnt: bm.count }));
    const allStudyItems = medItems.concat(genItems);

    const studyMenu = $('#catMenu');
    studyMenu.innerHTML =
      `<div style="padding:4px 8px;font-size:11px;color:var(--fg-3);font-weight:600;">一、临床医学与肿瘤专精词库</div>` +
      medItems.map(it =>
        `<button class="dd-item ${studyCategory === it.id ? 'active' : ''}" data-cat="${esc(it.id)}">
           <span>${esc(it.label)}</span><span class="cnt">${esc(it.cnt)}</span>
         </button>`
      ).join('') +
      (genItems.length ? `<div style="height:1px;background:var(--border);margin:5px 4px;"></div>
      <div style="padding:4px 8px;font-size:11px;color:var(--fg-3);font-weight:600;">二、通用学术基础词书（离线完整）</div>` +
      genItems.map(it =>
        `<button class="dd-item ${studyCategory === it.id ? 'active' : ''}" data-cat="${esc(it.id)}">
           <span>${esc(it.label)}</span><span class="cnt">${esc(it.cnt)}</span>
         </button>`
      ).join('') : '');
    const activeStudy = allStudyItems.find(i => i.id === studyCategory) || allStudyItems[0];
    $('#catTriggerLabel').textContent = activeStudy.label;

    const lexItems = [
      { id: 'all', label: '全库联合词典', cnt: allWords.length },
      { id: 'med_only', label: '全部医学考博精编', cnt: medWords.length }
    ].concat(cats.map(c => ({ id: c.id, label: c.label, cnt: counts[c.id] || 0 })))
     .concat(genItems);
    $('#lexCatMenu').innerHTML = lexItems.map(it =>
      `<button class="dd-item ${lexCat === it.id ? 'active' : ''}" data-lexcat="${esc(it.id)}">
         <span>${esc(it.label)}</span><span class="cnt">${esc(it.cnt)}</span>
       </button>`
    ).join('');
    const activeLex = lexItems.find(i => i.id === lexCat) || lexItems[0];
    $('#lexCatLabel').textContent = activeLex.label;

    // Passage topic menu
    const pItems = PASSAGES.items || [];
    const pCounts = {};
    pItems.forEach(it => { pCounts[it.topic] = (pCounts[it.topic] || 0) + 1; });
    const pTopics = [{ id: 'all', label: '全部主题（CNS + 临床四大刊）', cnt: pItems.length }]
      .concat((PASSAGES.topics || []).map(t => ({ id: t.id, label: t.label, cnt: pCounts[t.id] || 0 })));
    const pm = $('#pasTopicMenu');
    if (pm) {
      pm.innerHTML = pTopics.map(it =>
        `<button class="dd-item ${pasTopic === it.id ? 'active' : ''}" data-ptopic="${esc(it.id)}">
           <span>${esc(it.label)}</span><span class="cnt">${esc(it.cnt)}</span>
         </button>`
      ).join('');
      const actP = pTopics.find(t => t.id === pasTopic) || pTopics[0];
      $('#pasTopicLabel').textContent = actP.label;
    }
  }

  // ==================== STUDY CARD RENDERER ====================
  function getActiveStudyWord() {
    if (historyIdx >= 0 && historyIdx < sessionHistory.length) return sessionHistory[historyIdx];
    if (warmupActive && warmupIdx < warmupQueue.length) return warmupQueue[warmupIdx];
    if (queueIdx < queue.length) return queue[queueIdx];
    return null;
  }

  function isDirectLearnView() {
    return historyIdx < 0 && !warmupActive && studyTrack === 'new' && studyMode === 'recall';
  }

  function renderStudyCard() {
    clearShortDueTimer();
    const wrap = $('#studyCardWrap');
    updateStudyCounters();

    const isPeeking = historyIdx >= 0 && historyIdx < sessionHistory.length;

    if (!isPeeking && !warmupActive && queueIdx >= queue.length) {
      const now = Date.now();
      const pool = activePoolRef.length ? activePoolRef : getActivePool();
      const stats = countPoolStats(pool, now);

      // In review track: auto-surface short-term cards that have now reached their due window
      if (studyTrack === 'review') {
        const dueNowShort = pool.filter(w => {
          const c = userState.progress[w.id];
          return c && (c.state === 'learning' || c.state === 'relearning') && c.due <= now;
        });
        if (dueNowShort.length > 0) {
          queue = dueNowShort;
          queueIdx = 0;
          resetCurrentCardUi();
          renderStudyCard();
          return;
        }
      }

      const upcomingShort = pool.filter(w => {
        const c = userState.progress[w.id];
        return c && (c.state === 'learning' || c.state === 'relearning') && c.due > now && (c.due - now) <= 3600000;
      }).sort((a, b) => userState.progress[a.id].due - userState.progress[b.id].due);
      const nextWaitMin = upcomingShort.length
        ? Math.max(1, Math.ceil((userState.progress[upcomingShort[0].id].due - now) / 60000))
        : 0;
      const today = getTodayLog();

      if (studyTrack === 'review') {
        const remainDue = stats.dueTotal;
        const doneTitle = remainDue > 0 ? '本批复习目标已完成' : '到期复习已全部清零';
        const doneDesc = remainDue > 0
          ? `今日已完成 <strong>${esc(today.reviews)}</strong> 词练习，本词书还有 <strong>${esc(remainDue)}</strong> 个到期词可继续刷完。`
          : `今日已完成 <strong>${esc(today.reviews)}</strong> 词练习。${upcomingShort.length
              ? `另有 <strong>${esc(upcomingShort.length)}</strong> 个偏难词将在约 <strong>${esc(nextWaitMin)} 分钟</strong>后自动回炉巩固。`
              : '当前词书没有待复习词条，大脑节奏恰到好处。'}`;
        wrap.innerHTML = `
          <div class="done-card">
            <div class="done-seal">${remainDue > 0 ? '续' : '清'}</div>
            <div class="done-title">${doneTitle}</div>
            <div class="done-desc">${doneDesc}</div>
            <div class="done-actions">
              ${remainDue > 0 ? `<button class="btn-good-direct" style="flex:0 0 auto;padding:0 22px;" id="btnContinueReview">继续复习剩余 ${esc(remainDue)} 词</button>` : ''}
              ${stats.newTotal > 0 ? `<button class="${remainDue > 0 ? 'btn-secondary' : 'btn-good-direct'}" style="flex:0 0 auto;padding:0 22px;" id="btnSwitchToNew">去学新词（剩 ${esc(stats.newTotal)} 词）</button>` : ''}
              ${upcomingShort.length ? `<button class="btn-secondary" id="btnReviewShortNow">提前巩固 ${esc(upcomingShort.length)} 词</button>` : ''}
              <button class="btn-secondary" id="btnGoPassages">练一篇顶刊精译</button>
              ${sessionHistory.length ? `<button class="btn-nav-side" id="btnPeekPrevDone">← 回看上一词</button>` : ''}
            </div>
          </div>`;
        // Schedule automatic wake-up when next short-term due card matures even if batch limit left due cards (fixes B9)
        if (upcomingShort.length > 0) {
          const waitMs = Math.max(1000, (userState.progress[upcomingShort[0].id].due - now) + 250);
          shortDueTimer = setTimeout(() => {
            shortDueTimer = null;
            if (currentView === 'study' && studyTrack === 'review' && !warmupActive && historyIdx < 0 && queueIdx >= queue.length) {
              renderStudyCard();
            }
          }, Math.min(waitMs, 3600000));
        }
      } else {
        const dailyGoal = userState.settings.dailyNewLimit || 20;
        const doneTitle = stats.newTotal === 0 ? '本词书新词已全部学完' : `今日新词目标（${esc(dailyGoal)} 词）已达成`;
        wrap.innerHTML = `
          <div class="done-card">
            <div class="done-seal">成</div>
            <div class="done-title">${doneTitle}</div>
            <div class="done-desc">
              今日已累计练习 <strong>${esc(today.reviews)}</strong> 词（新学 <strong>${esc(today.newLearned)}</strong> 词）。
              ${stats.dueTotal > 0 ? `目前有 <strong>${esc(stats.dueTotal)}</strong> 个到期词可趁热复习。` : '后续复习会按你的遗忘节奏自动推送到「去复习」。'}
            </div>
            <div class="done-actions">
              ${stats.newTotal > 0 ? `<button class="btn-good-direct" style="flex:0 0 auto;padding:0 22px;" id="btnMore10">再学 10 个新词</button>` : ''}
              ${stats.dueTotal > 0 ? `<button class="btn-primary" style="flex:0 0 auto;padding:0 20px;" id="btnSwitchToReview">去复习（${esc(stats.dueTotal)} 词）</button>` : ''}
              <button class="btn-secondary" id="btnGoPassages">练一篇顶刊精译</button>
              ${lastActionUndo && lastActionUndo.queueToken === queueToken ? `<button class="btn-secondary" id="btnUndoDone">撤销 (Z)</button>` : ''}
            </div>
          </div>`;
      }

      const bCont = $('#btnContinueReview');
      if (bCont) bCont.onclick = () => { studyTrack = 'review'; rebuildStudyQueue(0, false); };
      const bNew = $('#btnSwitchToNew');
      if (bNew) bNew.onclick = () => { studyTrack = 'new'; rebuildStudyQueue(0, false); };
      const bRev = $('#btnSwitchToReview');
      if (bRev) bRev.onclick = () => { studyTrack = 'review'; rebuildStudyQueue(0, false); };
      const bShort = $('#btnReviewShortNow');
      if (bShort) bShort.onclick = () => {
        queue = upcomingShort;
        queueIdx = 0;
        queueToken += 1;
        lastActionUndo = null;
        resetCurrentCardUi();
        renderStudyCard();
      };
      const b10 = $('#btnMore10');
      if (b10) b10.onclick = () => {
        const curDay = todayKey();
        if (extraBatchDateKey !== curDay) {
          extraBatchDateKey = curDay;
          extraBatchUsed = 0; // Reset extra batch across midnight before computing +10 (fixes M6)
        }
        const t = getTodayLog();
        const base = userState.settings.dailyNewLimit || 20;
        const needed = Math.max(extraBatchUsed + 10, (t.newLearned || 0) - base + 10);
        extraBatchUsed = needed;
        rebuildStudyQueue(0, false);
      };
      const bp = $('#btnGoPassages');
      if (bp) bp.onclick = () => switchView('passages');
      const bPeek = $('#btnPeekPrevDone');
      if (bPeek) bPeek.onclick = goPrevHistory;
      const bu = $('#btnUndoDone');
      if (bu) bu.onclick = undoLastRating;
      return;
    }

    const word = getActiveStudyWord();
    if (!word) return;
    const card = getCardState(word.id);
    const isStarred = !!card.starred;
    const directLearn = isDirectLearnView();
    const showFull = isPeeking || directLearn || cardFlipped;
    const isCenterFront = !showFull && studyMode === 'recall';
    const cluster = (!isPeeking && !warmupActive && studyTrack === 'new') ? studyClusters[word.id] : null;
    const hasPrev = isPeeking ? historyIdx > 0 : sessionHistory.length > 0;

    // Optional top ribbon (Warmup OR Contrastive Cluster)
    let ribbonHtml = '';
    if (warmupActive && !isPeeking) {
      const dots = warmupQueue.map((_, i) => `<span class="ribbon-dot ${i <= warmupIdx ? 'on' : ''}"></span>`).join('');
      ribbonHtml = `
        <div class="warmup-ribbon">
          <div style="display:flex;align-items:center;gap:10px;">
            <span>趁热快检 ${esc(warmupIdx + 1)} / ${esc(warmupQueue.length)} · 刚学新词秒过一遍</span>
            <span class="ribbon-dots">${dots}</span>
          </div>
          <button class="btn-link-subtle" id="btnSkipWarmup">跳过热身</button>
        </div>`;
    } else if (cluster) {
      const dots = Array.from({ length: cluster.size }, (_, i) => `<span class="ribbon-dot ${i < cluster.pos ? 'on' : ''}"></span>`).join('');
      const partnerStr = (cluster.partners || []).map(p => `<strong>${esc(p)}</strong>`).join(' / ');
      const clue = cluster.pos < cluster.size
        ? `易混连击 ${esc(cluster.pos)}/${esc(cluster.size)} · 下一词紧接对比 ${partnerStr}`
        : `易混连击 ${esc(cluster.pos)}/${esc(cluster.size)} · 紧接刚才的 ${partnerStr}（留意红色差异字母）`;
      ribbonHtml = `
        <div class="cluster-ribbon">
          <span>${clue}</span>
          <span class="ribbon-dots">${dots}</span>
        </div>`;
    }

    // Quiet phase chip (on mobile also exposes 1-tap skip warmup / track switch so no bulky top chrome is needed)
    let phaseChipHtml = '';
    if (isPeeking) {
      phaseChipHtml = `<span class="tag-chip phase-hist">回看刚过词 · 不重复计分</span>`;
    } else if (warmupActive) {
      phaseChipHtml = `<span class="tag-chip phase-new">快检 ${esc(warmupIdx + 1)}/${esc(warmupQueue.length)}</span><button class="btn-link-subtle mobile-only-inline" id="btnSkipWarmupInline" style="font-size:11.5px;">跳过</button>`;
    } else if (studyTrack === 'new') {
      phaseChipHtml = `<button class="tag-chip phase-new" id="btnQuickTrackToggle" title="切换学新词 / 去复习">新词初学</button>`;
    } else {
      phaseChipHtml = `<button class="tag-chip phase-rev" id="btnQuickTrackToggle" title="切换学新词 / 去复习">到期复习</button>`;
    }

    // Word Front / Hero
    const speakControlsHtml = `
      <div class="phonetic-row">
        ${word.ipa ? `<span class="ipa-text selectable">${esc(word.ipa)}</span>` : ''}
        <button class="speak-circle" id="btnSpeakWord" title="离线读音 (R)">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/></svg>
        </button>
        <button class="speak-slow-chip" id="btnSpeakSlow" title="0.72× 慢速听读">0.7×</button>
      </div>`;

    let frontHtml = '';
    if (studyMode === 'recall' || isPeeking) {
      frontHtml = `
        <div class="word-hero">
          <div class="word-line">
            <span class="word-title selectable">${esc(word.word)}</span>
          </div>
          ${speakControlsHtml}
        </div>`;
    } else {
      const cls = spellChecked ? (spellWasCorrect ? ' correct' : ' wrong') : '';
      frontHtml = `
        <div class="spell-prompt">
          <div class="spell-cn">${esc(word.cn)}</div>
          ${word.plain_cn ? `<div class="spell-plain">${esc(word.plain_cn)}</div>` : ''}
          <div class="spell-input-row">
            <input class="spell-input${cls}" id="spellInput" value="${esc(spellUserInput)}" ${cardFlipped ? 'readonly' : ''} autocomplete="off" spellcheck="false" placeholder="键入英文单词，按 Enter 检验..." />
            <button class="speak-circle" id="btnSpeakWord" style="width:42px;height:42px;flex-shrink:0;" title="听音 (R)">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/></svg>
            </button>
          </div>
          <div class="spell-feedback" id="spellFeedback">${spellFeedbackHtml}</div>
        </div>`;
    }

    // Pure Vocab Focus Answer Detail (NO morphemes, NO literature sentence, NO exam note, NO note input)
    let answerHtml = '';
    if (showFull) {
      const collocHtml = (word.collocations || []).map(c =>
        `<span class="colloc-item selectable"><em>${esc(c.en)}</em>${esc(c.zh)}</span>`
      ).join('');

      const poolForNeighbors = activePoolRef.length ? activePoolRef : allWords;
      const neuro = (FSRS && FSRS.neuro) || window.MedInkNeuro;
      let neighbors = neuro && neuro.findConfusableNeighbors
        ? neuro.findConfusableNeighbors(word, poolForNeighbors, userState.progress, 4)
        : (word.confusables || []).map(cf => ({ word: cf.word, diffText: cf.diff, kind: 'expert', diffSegments: [{ text: cf.word, diff: false }] }));

      // Ensure contrastive cluster partners always appear first with highlighted diffs
      if (cluster && cluster.partners && cluster.partners.length && neuro && neuro.diffWordLetters) {
        const existLower = new Set(neighbors.map(n => n.word.toLowerCase()));
        const partnerCards = [];
        for (const pName of cluster.partners) {
          const pObj = poolForNeighbors.find(x => x.word.toLowerCase() === pName.toLowerCase())
            || allWords.find(x => x.word.toLowerCase() === pName.toLowerCase());
          if (!pObj) continue;
          if (existLower.has(pName.toLowerCase())) {
            neighbors = neighbors.map(n => n.word.toLowerCase() === pName.toLowerCase()
              ? Object.assign({}, n, { inCluster: true }) : n);
          } else {
            partnerCards.push({
              word: pObj.word,
              cn: pObj.cn,
              diffText: pObj.cn,
              kind: 'cluster',
              inCluster: true,
              diffSegments: neuro.diffWordLetters(word.word, pObj.word)
            });
          }
        }
        neighbors = partnerCards.concat(neighbors).sort((a, b) => (b.inCluster ? 1 : 0) - (a.inCluster ? 1 : 0)).slice(0, 4);
      }

      const renderDiffWord = (segs) => (segs || []).map(s =>
        s.diff ? `<span class="diff-char">${esc(s.text)}</span>` : esc(s.text)
      ).join('');

      const confChipsHtml = neighbors.map(cf => `
        <button class="confuse-chip${cf.inCluster ? ' in-cluster' : ''}" data-toggle-confuse="1" title="点击展开易混释义对比">
          <span>${renderDiffWord(cf.diffSegments)}</span>
          ${cf.inCluster ? '<span style="font-family:var(--font-sans);font-size:10.5px;font-weight:500;color:var(--c-hard);">连击</span>' : ''}
        </button>`).join('');

      const confDetailHtml = showConfusableDetail ? `
        <div class="confuse-grid">
          ${neighbors.map(cf => {
            const badge = cf.inCluster ? '连击同组'
              : (cf.kind === 'expert' ? '考博辨析' : (cf.kind === 'ortho' ? '形近对比' : '义近对比'));
            return `<button class="confuse-card" data-jump-word="${esc(cf.word)}">
               <div class="confuse-head">
                 <span class="confuse-word">${renderDiffWord(cf.diffSegments)}</span>
                 <span class="confuse-meta"><span class="${cf.inCluster ? 'confuse-learned' : 'confuse-kind'}">${badge}</span></span>
               </div>
               <span class="confuse-diff">${esc(cf.diffText || cf.cn || '')}</span>
             </button>`;
          }).join('')}
        </div>` : '';

      const didJustReveal = justRevealed;
      justRevealed = false;
      answerHtml = `
        <div class="card-divider"></div>
        <div class="answer-panel${didJustReveal ? ' is-just-revealed' : ''}">
          ${studyMode !== 'recall' && !isPeeking ? `
            <div class="word-line" style="margin-bottom:-4px;">
              <span style="font-family:var(--font-word);font-size:clamp(28px,2.2vw,38px);font-weight:600;" class="selectable">${esc(word.word)}</span>
              ${word.ipa ? `<span class="ipa-text selectable">${esc(word.ipa)}</span>` : ''}
              <button class="speak-circle" id="btnSpeakAnsWord" title="读音">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/></svg>
              </button>
            </div>` : ''}

          <div class="meaning-block">
            <div class="cn-meaning selectable">${esc(word.cn)}</div>
            ${word.plain_cn ? `<div class="cn-plain selectable">${esc(word.plain_cn)}</div>` : ''}
          </div>

          ${collocHtml ? `
            <div>
              <div class="sec-head"><span>常见搭配</span></div>
              <div class="colloc-list">${collocHtml}</div>
            </div>` : ''}

          ${neighbors.length ? `
            <div>
              <div class="sec-head">
                <span>易混对比（红标即差异字母）</span>
                <button class="btn-link-subtle" id="btnToggleConfuse">${showConfusableDetail ? '收起释义 (C)' : '展开释义 (C)'}</button>
              </div>
              <div class="confuse-chip-row">${confChipsHtml}</div>
              ${confDetailHtml}
            </div>` : ''}
        </div>`;
    }

    // Unified 3-Tier Self-Paced Bar (没印象 / 模糊 / 记住了) — backend auto-schedules everything
    let actionsHtml = '';
    if (isPeeking) {
      const nextLbl = historyIdx < sessionHistory.length - 1 ? '下一回看词' : '返回继续背词';
      actionsHtml = `
        <div class="action-bar">
          <div class="pre-flip-actions">
            <button class="btn-nav-side" id="btnPrevWord" ${hasPrev ? '' : 'disabled'}>
              <span class="kbd">←</span><span>更早一词</span>
            </button>
            <button class="btn-primary" id="btnReturnLive">
              <span>${nextLbl}</span><span class="kbd">→</span>
            </button>
          </div>
          <div class="shortcut-hint">← 向前翻看 · → 返回当前词 · Z 撤销上一词</div>
        </div>`;
    } else if (directLearn) {
      actionsHtml = `
        <div class="action-bar">
          <div class="pre-flip-actions">
            <button class="btn-nav-side" id="btnPrevWord" ${hasPrev ? '' : 'disabled'} title="无损回看上一词 (←)">
              <span class="kbd">←</span><span>上一词</span>
            </button>
            <button class="btn-tier-again" id="btnTierAgain" title="没印象：后台自动安排高频巩固 (1 / ↓)">
              <span>没印象</span><span class="kbd">1</span>
            </button>
            <button class="btn-tier-hard" id="btnTierHard" title="模糊：后台自动加密巩固 (2)">
              <span>模糊</span><span class="kbd">2</span>
            </button>
            <button class="btn-good-direct" id="btnTierGood" title="记住了：直接切下一词 (3 / →)">
              <span>记住了</span><span class="kbd">→</span>
            </button>
          </div>
          <div class="shortcut-hint">1 没印象 · 2 模糊 · 3 / → 记住了（后台自动安排复习频率）· ← 回看 · R 读音 · X 秒斩 · Z 撤销</div>
        </div>`;
    } else if (!cardFlipped) {
      if (studyMode === 'spell') {
        actionsHtml = `
          <div class="action-bar">
            <div class="pre-flip-actions">
              <button class="btn-nav-side" id="btnPrevWord" ${hasPrev ? '' : 'disabled'}>
                <span class="kbd">←</span><span>上一词</span>
              </button>
              <button class="btn-primary" id="btnReveal">
                <span>检验拼写</span><span class="kbd">Enter</span>
              </button>
            </div>
            <div class="shortcut-hint">Enter 检验拼写 · R 听音 · ← 回看 · Z 撤销</div>
          </div>`;
      } else {
        actionsHtml = `
          <div class="action-bar">
            <div class="pre-flip-actions">
              <button class="btn-nav-side" id="btnPrevWord" ${hasPrev ? '' : 'disabled'} title="回看上一词 (←)">
                <span class="kbd">←</span><span>上一词</span>
              </button>
              <button class="btn-tier-again" id="btnFrontAgain" title="没印象：先看中文释义 (1 / Space)">
                <span>没印象</span><span class="kbd">1</span>
              </button>
              <button class="btn-tier-hard" id="btnFrontHard" title="模糊：核对一下中文释义 (2)">
                <span>模糊</span><span class="kbd">2</span>
              </button>
              <button class="btn-good-direct" id="btnKnowDirect" title="确定记住了：免空格秒切下一词 (3 / →)">
                <span>记住了</span><span class="kbd">→</span>
              </button>
            </div>
            <div class="shortcut-hint">记住了直接按 → 秒切（免空格）· 1 没印象 / 2 模糊 / Space 看释义 · ← 回看 · R 读音 · X 秒斩 · Z 撤销</div>
          </div>`;
      }
    } else {
      const tagHint = flippedReason === 'again' ? '已记为没印象 · 后台安排高频巩固'
        : (flippedReason === 'hard' ? '已记为模糊 · 后台加密巩固'
        : (studyMode === 'spell' ? (spellWasCorrect ? '拼写准确 · 已记为记住' : '拼写有偏差 · 后台安排重练') : '已展开释义'));
      actionsHtml = `
        <div class="action-bar">
          <div class="pre-flip-actions">
            <button class="btn-nav-side" id="btnPrevWord" ${hasPrev ? '' : 'disabled'}>
              <span class="kbd">←</span><span>上一词</span>
            </button>
            <button class="btn-good-direct" id="btnNextAfterFlip" style="flex:1.8;" title="继续下一词 (→ / Space)">
              <span>下一词</span><span class="kbd">→</span>
            </button>
          </div>
          <div class="shortcut-hint">${tagHint} · 按 → 或 Space 切下一词 · ← 回看 · X 秒斩 · Z 撤销</div>
        </div>`;
    }

    justRevealed = false;
    const motion = lastCardMotion;
    const motionCls = motion === 'next' ? ' anim-next' : (motion === 'prev' ? ' anim-prev' : '');
    lastCardMotion = 'fade';
    const bodyInnerHtml = `
        <div class="card-meta-row">
          <div class="meta-left">
            ${phaseChipHtml}
            <span class="tag-chip">${esc(word.category_label || word.category)}</span>
          </div>
          <div class="meta-actions">
            ${!isPeeking ? `
              <button class="icon-btn" id="btnMasterSkip" title="太熟秒斩：稳固掌握 90 天不再打扰 (X)">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><polyline points="20 6 9 17 4 12"/></svg>
              </button>` : ''}
            ${lastActionUndo && lastActionUndo.queueToken === queueToken ? `
              <button class="icon-btn" id="btnUndo" title="撤销上一词评分 (Z)">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M3 7v6h6"/><path d="M21 17a9 9 0 0 0-9-9 9 9 0 0 0-6 2.3L3 13"/></svg>
              </button>` : ''}
            <button class="icon-btn ${isStarred ? 'active' : ''}" id="btnStar" title="重点星标 (S)">
              <svg viewBox="0 0 24 24" fill="${isStarred ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="1.8"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>
            </button>
          </div>
        </div>
        ${frontHtml}
        ${answerHtml}`;

    // Reuse existing paper card shell in place so background/border/shadow NEVER tear down or flash
    const existingCard = wrap.querySelector('article.word-card');
    const existingBody = existingCard ? existingCard.querySelector('.word-card-body') : null;
    const ribbonSlot = wrap.querySelector('.study-ribbon-slot');
    const actionsSlot = wrap.querySelector('.study-actions-slot');
    if (existingCard && existingBody && ribbonSlot && actionsSlot) {
      if (ribbonSlot.innerHTML !== ribbonHtml) ribbonSlot.innerHTML = ribbonHtml;
      existingCard.classList.toggle('is-front-center', isCenterFront);
      existingCard.classList.toggle('is-history', isPeeking);
      existingBody.classList.remove('swiping', 'swipe-settle');
      existingBody.style.transform = '';
      existingBody.innerHTML = bodyInnerHtml;
      actionsSlot.innerHTML = actionsHtml;
      existingBody.classList.remove('anim-next', 'anim-prev');
      if (motion === 'next' || motion === 'prev') {
        void existingBody.offsetWidth;
        existingBody.classList.add(motion === 'next' ? 'anim-next' : 'anim-prev');
      }
    } else {
      const cardCls = `word-card${isCenterFront ? ' is-front-center' : ''}${isPeeking ? ' is-history' : ''}`;
      wrap.innerHTML = `
        <div class="study-ribbon-slot">${ribbonHtml}</div>
        <article class="${cardCls}">
          <div class="word-card-body${motionCls}">
            ${bodyInnerHtml}
          </div>
        </article>
        <div class="study-actions-slot">${actionsHtml}</div>`;
    }

    bindStudyCardEvents(word);

    if (!isPeeking && !cardFlipped && userState.settings.autoSpeak && studyMode === 'recall') {
      speakText(word.word);
    }
    if (!isPeeking && !cardFlipped && studyMode === 'spell') {
      const inp = $('#spellInput');
      if (inp) inp.focus();
    }
  }

  function bindStudyCardEvents(word) {
    const sw = $('#btnSpeakWord');
    if (sw) sw.onclick = () => speakText(word.word);
    const ss = $('#btnSpeakSlow');
    if (ss) ss.onclick = () => speakText(word.word, 0.72);
    const saw = $('#btnSpeakAnsWord');
    if (saw) saw.onclick = () => speakText(word.word);

    const bStar = $('#btnStar');
    if (bStar) bStar.onclick = () => toggleStar(word.id);
    const bMaster = $('#btnMasterSkip');
    if (bMaster) bMaster.onclick = () => masterSkipCurrentCard();
    const bUndo = $('#btnUndo');
    if (bUndo) bUndo.onclick = undoLastRating;
    const bSkipWarm = $('#btnSkipWarmup');
    if (bSkipWarm) bSkipWarm.onclick = skipWarmupNow;
    const bSkipWarmInline = $('#btnSkipWarmupInline');
    if (bSkipWarmInline) bSkipWarmInline.onclick = skipWarmupNow;
    const bQuickTrack = $('#btnQuickTrackToggle');
    if (bQuickTrack) {
      bQuickTrack.onclick = () => {
        playQuietSound('click');
        studyTrack = studyTrack === 'new' ? 'review' : 'new';
        rebuildStudyQueue(0, false);
        showToast(studyTrack === 'new' ? '已切换至：学新词' : '已切换至：去复习');
      };
    }

    const bPrev = $('#btnPrevWord');
    if (bPrev) bPrev.onclick = goPrevHistory;
    const bRet = $('#btnReturnLive');
    if (bRet) bRet.onclick = handleNextKey;
    const bNextFlip = $('#btnNextAfterFlip');
    if (bNextFlip) bNextFlip.onclick = handleNextKey;

    const directLearn = isDirectLearnView();
    const bTierAgain = $('#btnTierAgain');
    if (bTierAgain) bTierAgain.onclick = () => commitWordRating(word, 1, { fromDirectLearn: directLearn, isWarmup: warmupActive, markedHard: true });
    const bTierHard = $('#btnTierHard');
    if (bTierHard) bTierHard.onclick = () => commitWordRating(word, 2, { fromDirectLearn: directLearn, isWarmup: warmupActive, markedHard: true });
    const bTierGood = $('#btnTierGood');
    if (bTierGood) bTierGood.onclick = () => commitWordRating(word, 3, { fromDirectLearn: directLearn, isWarmup: warmupActive });

    const bFrontAgain = $('#btnFrontAgain');
    if (bFrontAgain) bFrontAgain.onclick = () => revealCard('again');
    const bFrontHard = $('#btnFrontHard');
    if (bFrontHard) bFrontHard.onclick = () => revealCard('hard');
    const bRev = $('#btnReveal');
    if (bRev) bRev.onclick = () => handleForgotOrReveal('again');
    const bKnow = $('#btnKnowDirect');
    if (bKnow) bKnow.onclick = () => commitWordRating(word, null, { autoImplicit: true, isWarmup: warmupActive });

    const spellInp = $('#spellInput');
    if (spellInp) {
      spellInp.addEventListener('input', (e) => { spellUserInput = e.target.value; });
      spellInp.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          checkSpellAndReveal(word);
        }
      });
    }

    $$('[data-toggle-confuse]').forEach(btn => {
      btn.onclick = () => {
        showConfusableDetail = !showConfusableDetail;
        playQuietSound('click');
        renderStudyCard();
      };
    });
    const bTogConf = $('#btnToggleConfuse');
    if (bTogConf) {
      bTogConf.onclick = () => {
        showConfusableDetail = !showConfusableDetail;
        playQuietSound('click');
        renderStudyCard();
      };
    }

    $$('[data-jump-word]').forEach(btn => {
      btn.onclick = () => jumpToLexiconWord(btn.dataset.jumpWord);
    });
  }

  function goPrevHistory() {
    if (!sessionHistory.length) {
      showToast('还没有刚学过的上一词');
      return;
    }
    if (historyIdx === -1) {
      // Freeze active card recall timer during lossless peek (fixes B7)
      peekPausedElapsedMs = Math.max(0, Date.now() - cardShownAt);
      historyIdx = sessionHistory.length - 1;
    } else if (historyIdx > 0) {
      historyIdx--;
    }
    lastCardMotion = 'prev';
    playQuietSound('prev');
    renderStudyCard();
  }

  function skipWarmupNow() {
    if (!warmupActive) return;
    warmupActive = false;
    warmupQueue = [];
    warmupIdx = 0;
    resetCurrentCardUi();
    renderStudyCard();
    showToast('已跳过本组热身，继续学习新词');
  }

  function checkSpellAndReveal(word) {
    if (cardFlipped) {
      // Keep UI and state 100% locked once checked (fixes B8)
      renderStudyCard();
      return;
    }
    const inp = $('#spellInput');
    if (inp) spellUserInput = inp.value;
    const val = (spellUserInput || '').trim().toLowerCase();
    const ans = word.word.trim().toLowerCase();
    spellChecked = true;
    spellWasCorrect = (val === ans);
    if (spellWasCorrect) {
      spellFeedbackHtml = `<span style="color:var(--c-good);font-weight:600;">拼写完全准确</span>`;
    } else if (val.length > 0) {
      spellFeedbackHtml = `<span style="color:var(--c-again)">拼写略有偏差（你写的是 <code>${esc(spellUserInput.trim())}</code>），标准拼写：<strong>${esc(word.word)}</strong></span>`;
    } else {
      spellFeedbackHtml = `<span style="color:var(--fg-3)">未键入拼写，标准词形：<strong>${esc(word.word)}</strong></span>`;
    }
    revealCard(spellWasCorrect ? 'good' : 'again');
  }

  function revealCard(reason = 'again') {
    if (cardFlipped) return;
    revealRtMs = Math.max(200, Date.now() - cardShownAt);
    flippedReason = reason;
    cardFlipped = true;
    justRevealed = true;
    playQuietSound('reveal');
    renderStudyCard();
  }

  function handleForgotOrReveal(tierReason = 'again') {
    if (historyIdx >= 0) return;
    const word = getActiveStudyWord();
    if (!word) return;
    if (isDirectLearnView()) {
      const r = tierReason === 'hard' ? 2 : 1;
      commitWordRating(word, r, { fromDirectLearn: true, markedHard: true });
      return;
    }
    if (cardFlipped) return;
    if (studyMode === 'spell') checkSpellAndReveal(word);
    else revealCard(tierReason);
  }

  function handleNextKey() {
    if (historyIdx >= 0) {
      if (historyIdx < sessionHistory.length - 1) {
        historyIdx++;
      } else {
        historyIdx = -1;
        // Restore active card timer excluding all time spent peeking (fixes B7)
        cardShownAt = Date.now() - peekPausedElapsedMs;
        peekPausedElapsedMs = 0;
      }
      lastCardMotion = 'next';
      playQuietSound('click');
      renderStudyCard();
      return;
    }
    const word = getActiveStudyWord();
    if (!word) return;
    if (isDirectLearnView()) {
      commitWordRating(word, 3, { fromDirectLearn: true });
      return;
    }
    if (!cardFlipped) {
      commitWordRating(word, null, { autoImplicit: true, isWarmup: warmupActive });
      return;
    }
    const r = flippedReason === 'again' ? 1
      : (flippedReason === 'hard' ? 2
      : (studyMode === 'spell' ? (spellWasCorrect ? 3 : 1) : 3));
    commitWordRating(word, r, { isWarmup: warmupActive, markedHard: r < 3 });
  }

  function commitWordRating(word, explicitRating, opts = {}) {
    if (!word) return;
    const now = Date.now();
    const dKey = todayKey();
    const prevCard = userState.progress[word.id] ? JSON.parse(JSON.stringify(userState.progress[word.id])) : null;
    const wasNew = !prevCard || prevCard.state === 'new' || prevCard.reps === 0;
    const today = getTodayLog();
    const prevRtBaseline = userState.rtBaseline.slice();
    const prevQueue = queue.slice();
    const prevQueueIdx = queueIdx;
    const prevWarmupActive = warmupActive;
    const prevWarmupQueue = warmupQueue.slice();
    const prevWarmupIdx = warmupIdx;
    const prevWarmupPending = warmupPending.slice();
    const prevSessionHistory = sessionHistory.slice();

    const neuro = (FSRS && FSRS.neuro) || window.MedInkNeuro;
    const rtMs = opts.fromDirectLearn
      ? 0
      : (revealRtMs > 0 ? revealRtMs : Math.max(250, now - cardShownAt));

    let rating = explicitRating;
    if (opts.autoImplicit || !rating) {
      rating = (neuro && neuro.inferImplicitRating)
        ? neuro.inferImplicitRating(rtMs, userState.rtBaseline)
        : 3;
    }

    const card = getCardState(word.id);
    const res = FSRS.reviewCard(card, rating, now, {
      desiredRetention: effectiveRet(),
      rtMs: rtMs > 0 ? rtMs : undefined,
      rtBaseline: userState.rtBaseline
    });

    const addedRt = (rtMs > 0 && rtMs < 60000) ? rtMs : 0;
    const deltaNew = (!opts.isWarmup && wasNew) ? 1 : 0;
    userState.progress[word.id] = res.card;
    today.reviews += 1;
    if (deltaNew) today.newLearned += 1;
    if (rating === 1) today.lapses += 1;
    if (addedRt > 0) {
      today.rtSum += addedRt;
      today.rtCount += 1;
      userState.rtBaseline.push(addedRt);
      if (userState.rtBaseline.length > 40) userState.rtBaseline.shift();
    }

    lastActionUndo = {
      wordId: word.id,
      dateKey: dKey,
      prevCard,
      deltaReviews: 1,
      deltaNew,
      deltaLapses: rating === 1 ? 1 : 0,
      deltaRtSum: addedRt,
      deltaRtCount: addedRt > 0 ? 1 : 0,
      prevQueue,
      prevQueueIdx,
      prevWarmupActive,
      prevWarmupQueue,
      prevWarmupIdx,
      prevWarmupPending,
      prevSessionHistory,
      prevRtBaseline,
      queueToken
    };

    pushSessionHistory(word);
    lastCardMotion = 'next';
    let completedCycle = false;

    if (warmupActive) {
      warmupIdx++;
      if (warmupIdx >= warmupQueue.length) {
        warmupActive = false;
        warmupQueue = [];
        warmupIdx = 0;
        completedCycle = true;
        showToast('趁热快检完成，继续学下一组新词');
      }
    } else {
      if (studyTrack === 'new' && !warmupPending.some(x => x.word.id === word.id)) {
        warmupPending.push({ word, hard: Boolean(opts.markedHard || rating === 1) });
      }
      queueIdx++;
      if (queueIdx >= queue.length && studyTrack === 'review') completedCycle = true;
      // Trigger 5-word micro-warmup loop (or >=2 words at end of batch)
      if (studyTrack === 'new' && (warmupPending.length >= 5 || (queueIdx >= queue.length && warmupPending.length >= 2))) {
        const sortedWarmup = warmupPending
          .slice()
          .sort((a, b) => (b.hard ? 1 : 0) - (a.hard ? 1 : 0))
          .map(x => x.word);
        warmupQueue = sortedWarmup;
        warmupPending = [];
        warmupActive = true;
        warmupIdx = 0;
      }
    }

    if (completedCycle) {
      playQuietSound('complete');
      androidHaptic('success');
      triggerLiquidWave(0.5, 0.82, 0.85);
    } else if (rating === 1 || opts.markedHard) {
      playQuietSound('hard');
      androidHaptic(rating === 1 ? 'soft' : 'light');
    } else {
      playQuietSound('next');
      androidHaptic('medium');
    }

    persistState();
    resetCurrentCardUi();
    renderCategoryMenus();
    renderStudyCard();
  }

  function masterSkipCurrentCard() {
    if (historyIdx >= 0) return;
    const word = getActiveStudyWord();
    if (!word) return;
    const now = Date.now();
    const dKey = todayKey();
    const prevCard = userState.progress[word.id] ? JSON.parse(JSON.stringify(userState.progress[word.id])) : null;
    const wasNew = !prevCard || prevCard.state === 'new' || prevCard.reps === 0;
    const today = getTodayLog();
    const prevRtBaseline = userState.rtBaseline.slice();
    const prevQueue = queue.slice();
    const prevQueueIdx = queueIdx;
    const prevWarmupActive = warmupActive;
    const prevWarmupQueue = warmupQueue.slice();
    const prevWarmupIdx = warmupIdx;
    const prevWarmupPending = warmupPending.slice();
    const prevSessionHistory = sessionHistory.slice();

    const c = getCardState(word.id);
    c.state = 'review';
    c.stability = Math.max(90, c.stability || 0);
    c.difficulty = Math.min(3.0, c.difficulty || 3.0);
    c.scheduledDays = 90;
    c.due = now + 90 * 86400000;
    c.lastReview = now;
    c.reps = Math.max(1, (c.reps || 0) + 1);
    userState.progress[word.id] = c;
    const deltaNew = (!warmupActive && wasNew) ? 1 : 0;
    today.reviews += 1;
    if (deltaNew) today.newLearned += 1;

    lastActionUndo = {
      wordId: word.id,
      dateKey: dKey,
      prevCard,
      deltaReviews: 1,
      deltaNew,
      deltaLapses: 0,
      deltaRtSum: 0,
      deltaRtCount: 0,
      prevQueue,
      prevQueueIdx,
      prevWarmupActive,
      prevWarmupQueue,
      prevWarmupIdx,
      prevWarmupPending,
      prevSessionHistory,
      prevRtBaseline,
      queueToken
    };

    pushSessionHistory(word);
    lastCardMotion = 'next';
    // Never allow a 90d-mastered word to linger in warmupPending and resurface into warmup (fixes B5)
    warmupPending = warmupPending.filter(p => p.word.id !== word.id);
    if (warmupActive) {
      warmupIdx++;
      if (warmupIdx >= warmupQueue.length) {
        warmupActive = false;
        warmupQueue = [];
        warmupIdx = 0;
      }
    } else {
      queueIdx++;
      // Trigger pending warmup even when the final word in a batch is master-skipped (fixes B6)
      if (studyTrack === 'new' && (warmupPending.length >= 5 || (queueIdx >= queue.length && warmupPending.length >= 2))) {
        const sortedWarmup = warmupPending
          .slice()
          .sort((a, b) => (b.hard ? 1 : 0) - (a.hard ? 1 : 0))
          .map(x => x.word);
        warmupQueue = sortedWarmup;
        warmupPending = [];
        warmupActive = true;
        warmupIdx = 0;
      }
    }
    playQuietSound('master');
    persistState();
    resetCurrentCardUi();
    renderCategoryMenus();
    renderStudyCard();
    showToast(`已斩词「${word.word}」（90 天不再打扰，按 Z 可撤销）`);
  }

  function undoLastRating() {
    if (!lastActionUndo || lastActionUndo.queueToken !== queueToken) return;
    const u = lastActionUndo;
    const liveCard = userState.progress[u.wordId];
    // Preserve any star/note edits (including explicit note clearing!) added AFTER rating the word (fixes B04 & M1)
    const hasLive = Boolean(liveCard);
    const postStarred = hasLive ? Boolean(liveCard.starred) : false;
    const postNote = hasLive ? String(liveCard.note || '') : '';
    if (u.prevCard) {
      userState.progress[u.wordId] = Object.assign({}, u.prevCard, {
        starred: postStarred,
        note: hasLive ? postNote : (u.prevCard.note || '')
      });
    } else if (postStarred || postNote) {
      const fresh = FSRS.createCard(u.wordId, Date.now());
      fresh.starred = postStarred;
      fresh.note = postNote;
      userState.progress[u.wordId] = fresh;
    } else {
      delete userState.progress[u.wordId];
    }
    // Delta rollback on dailyLogs so subsequent passage reviews are NEVER erased (fixes B04)
    const curLog = userState.dailyLogs[u.dateKey];
    if (curLog) {
      curLog.reviews = Math.max(0, (curLog.reviews || 0) - (u.deltaReviews || 0));
      curLog.newLearned = Math.max(0, (curLog.newLearned || 0) - (u.deltaNew || 0));
      curLog.lapses = Math.max(0, (curLog.lapses || 0) - (u.deltaLapses || 0));
      curLog.rtSum = Math.max(0, (curLog.rtSum || 0) - (u.deltaRtSum || 0));
      curLog.rtCount = Math.max(0, (curLog.rtCount || 0) - (u.deltaRtCount || 0));
    }
    userState.rtBaseline = u.prevRtBaseline.slice();
    queue = u.prevQueue.slice();
    queueIdx = u.prevQueueIdx;
    warmupActive = Boolean(u.prevWarmupActive);
    warmupQueue = (u.prevWarmupQueue || []).slice();
    warmupIdx = u.prevWarmupIdx || 0;
    warmupPending = (u.prevWarmupPending || []).slice();
    sessionHistory = (u.prevSessionHistory || []).slice();
    historyIdx = -1;
    lastActionUndo = null;
    persistState();
    resetCurrentCardUi();
    renderCategoryMenus();
    renderStudyCard();
    showToast('已撤销上一词记录');
  }

  function toggleStar(wordId) {
    const c = getCardState(wordId);
    c.starred = !c.starred;
    userState.progress[wordId] = c;
    persistState();
    renderCategoryMenus();
    if (currentView === 'study') renderStudyCard();
    else if (currentView === 'lexicon') renderLexicon();
    showToast(c.starred ? '已标为重点星标词' : '已取消星标');
  }

  // ==================== MORPHEME FAMILY DRAWER ====================
  function normalizeAffix(s) {
    return String(s || '').toLowerCase().replace(/^-|-$/g, '').trim();
  }

  function openMorphemeDrawer(affix) {
    const normSet = new Set(String(affix || '').toLowerCase().split('/').map(normalizeAffix).filter(Boolean));
    const matchesAffix = (raw) => String(raw || '').toLowerCase().split('/').map(normalizeAffix).some(p => p && normSet.has(p));
    const dictEntry = (BUILTIN.morphemes || []).find(m => matchesAffix(m.affix));
    // Exact morpheme equality match (fixes M05: prevents '-ia' falsely pulling in 'bias'/'diagnosis')
    const family = medWords.filter(w =>
      (w.morphemes || []).some(m => matchesAffix(m.part))
    );

    $('#drawerTitle').textContent = `同源词素家族 · ${affix}`;
    const body = $('#drawerBody');
    body.innerHTML = `
      <div class="panel-card" style="padding:14px 16px;">
        <div style="display:flex;align-items:baseline;justify-content:space-between;">
          <span style="font-family:var(--font-mono);font-size:20px;font-weight:700;color:var(--primary);">${esc(affix)}</span>
          <span style="font-size:12px;color:var(--fg-3);">${esc(dictEntry ? dictEntry.origin : '医学构词素')}</span>
        </div>
        <div style="font-size:15px;font-weight:600;margin-top:2px;">${esc(dictEntry ? dictEntry.meaning : '同源医学词根')}</div>
        ${dictEntry && dictEntry.note ? `<div style="font-size:12.5px;color:var(--fg-2);line-height:1.5;">${esc(dictEntry.note)}</div>` : ''}
      </div>
      <div class="sec-head"><span>词库中共享该词素的临床词（${family.length} 词）</span></div>
      <div style="display:flex;flex-direction:column;gap:6px;">
        ${family.map(w => {
          const st = cardStatusBucket(userState.progress[w.id]);
          return `
            <button class="lex-row" style="background:var(--bg);border:1px solid var(--border);" data-drawer-word="${esc(w.id)}">
              <div class="lex-row-main">
                <div class="lex-row-word">${esc(w.word)}</div>
                <div class="lex-row-cn">${esc(w.cn)}</div>
              </div>
              <span class="status-dot ${st}" title="${st}"></span>
            </button>`;
        }).join('')}
      </div>`;

    body.querySelectorAll('[data-drawer-word]').forEach(btn => {
      btn.onclick = () => {
        const w = wordMap.get(btn.dataset.drawerWord);
        closeDrawer();
        if (w) jumpToLexiconWord(w.word);
        else {
          selectedWordId = btn.dataset.drawerWord;
          switchView('lexicon');
        }
      };
    });
    openDrawer();
  }

  // ==================== ZERO-SERVER CLOUD SYNC (GitHub Private Gist + WebDAV) ====================
  function normalizeSyncCfg(raw) {
    const obj = isPlainObj(raw) ? raw : {};
    return {
      provider: obj.provider === 'webdav' ? 'webdav' : 'gist',
      token: typeof obj.token === 'string' ? obj.token.trim() : '',
      gistId: typeof obj.gistId === 'string' ? obj.gistId.trim() : '',
      davUrl: typeof obj.davUrl === 'string' ? obj.davUrl.trim() : '',
      davUser: typeof obj.davUser === 'string' ? obj.davUser.trim() : '',
      davPass: typeof obj.davPass === 'string' ? obj.davPass : '',
      autoSync: obj.autoSync !== false,
      lastSyncAt: Number.isFinite(Number(obj.lastSyncAt)) ? Math.max(0, Number(obj.lastSyncAt)) : 0
    };
  }

  function isSyncConfigured(cfg) {
    const c = cfg || syncCfg;
    if (c.provider === 'webdav') return Boolean(c.davUrl && /^https:\/\//i.test(c.davUrl));
    return Boolean(c.token);
  }

  function persistSyncConfig() {
    const raw = JSON.stringify(syncCfg);
    if (IS_NATIVE) {
      postNative({ type: 'saveSyncCfg', cfgJson: raw });
    } else if (IS_ANDROID && window.MedInkAndroid.saveSyncConfig) {
      try { window.MedInkAndroid.saveSyncConfig(raw); } catch (e) {}
    }
    try { localStorage.setItem(SYNC_CFG_KEY, raw); } catch (e) {}
  }

  function encodeSyncCode(cfg) {
    const c = normalizeSyncCfg(cfg);
    const payload = {
      provider: c.provider,
      token: c.token,
      gistId: c.gistId,
      davUrl: c.davUrl,
      davUser: c.davUser,
      davPass: c.davPass
    };
    const jsonStr = JSON.stringify(payload);
    const bytes = new TextEncoder().encode(jsonStr);
    let bin = '';
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return 'MEDINK_SYNC_V1:' + btoa(bin);
  }

  function decodeSyncCode(code) {
    const s = String(code || '').trim();
    if (!s.startsWith('MEDINK_SYNC_V1:')) throw new Error('配对码格式不正确（应以 MEDINK_SYNC_V1: 开头）');
    const b64 = s.slice('MEDINK_SYNC_V1:'.length).trim();
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const parsed = JSON.parse(new TextDecoder().decode(bytes));
    const cfg = normalizeSyncCfg(parsed);
    if (!isSyncConfigured(cfg)) throw new Error('配对码缺少有效同步凭据');
    return cfg;
  }

  // Deterministic CRDT-style per-word merge: newer review always wins, never loses progress across devices
  function mergeSyncStates(localRaw, remoteRaw) {
    const local = sanitizeStateObject(localRaw, false);
    const remote = sanitizeStateObject(remoteRaw, false);
    const out = sanitizeStateObject(local, false);

    function pickNewerCard(a, b) {
      if (!a) return JSON.parse(JSON.stringify(b));
      if (!b) return JSON.parse(JSON.stringify(a));
      const ta = Number(a.lastReview) || 0;
      const tb = Number(b.lastReview) || 0;
      let win = a, lose = b;
      if (tb > ta) { win = b; lose = a; }
      else if (tb === ta) {
        const ra = Number(a.reps) || 0, rb = Number(b.reps) || 0;
        if (rb > ra || (rb === ra && (Number(b.stability) || 0) > (Number(a.stability) || 0))) {
          win = b; lose = a;
        }
      }
      const merged = JSON.parse(JSON.stringify(win));
      if ((!merged.note || !String(merged.note).trim()) && lose.note && String(lose.note).trim()) {
        merged.note = lose.note;
      }
      if (ta === tb) {
        merged.starred = Boolean(a.starred || b.starred);
      }
      return merged;
    }

    const allWordIds = new Set(Object.keys(local.progress).concat(Object.keys(remote.progress)));
    out.progress = {};
    allWordIds.forEach((id) => {
      out.progress[id] = pickNewerCard(local.progress[id], remote.progress[id]);
    });

    const allPasIds = new Set(Object.keys(local.passageProgress).concat(Object.keys(remote.passageProgress)));
    out.passageProgress = {};
    allPasIds.forEach((id) => {
      out.passageProgress[id] = pickNewerCard(local.passageProgress[id], remote.passageProgress[id]);
    });

    const allDraftIds = new Set(Object.keys(local.passageDrafts).concat(Object.keys(remote.passageDrafts)));
    out.passageDrafts = {};
    allDraftIds.forEach((id) => {
      const ld = String(local.passageDrafts[id] || '');
      const rd = String(remote.passageDrafts[id] || '');
      if (!ld) out.passageDrafts[id] = rd;
      else if (!rd) out.passageDrafts[id] = ld;
      else {
        const lRev = (local.passageProgress[id] && local.passageProgress[id].lastReview) || 0;
        const rRev = (remote.passageProgress[id] && remote.passageProgress[id].lastReview) || 0;
        out.passageDrafts[id] = rRev > lRev ? rd : (ld.length >= rd.length ? ld : rd);
      }
    });

    const allDates = new Set(Object.keys(local.dailyLogs).concat(Object.keys(remote.dailyLogs)));
    out.dailyLogs = {};
    allDates.forEach((d) => {
      const la = local.dailyLogs[d] || { reviews: 0, newLearned: 0, lapses: 0, rtSum: 0, rtCount: 0 };
      const ra = remote.dailyLogs[d] || { reviews: 0, newLearned: 0, lapses: 0, rtSum: 0, rtCount: 0 };
      const useR = (ra.rtCount || 0) > (la.rtCount || 0);
      out.dailyLogs[d] = {
        reviews: Math.max(la.reviews || 0, ra.reviews || 0),
        newLearned: Math.max(la.newLearned || 0, ra.newLearned || 0),
        lapses: Math.max(la.lapses || 0, ra.lapses || 0),
        rtSum: useR ? (ra.rtSum || 0) : (la.rtSum || 0),
        rtCount: useR ? (ra.rtCount || 0) : (la.rtCount || 0)
      };
    });

    const cwMap = new Map();
    (local.customWords || []).forEach((w) => { if (w && w.word) cwMap.set(w.word.toLowerCase(), w); });
    (remote.customWords || []).forEach((w) => {
      if (w && w.word && !cwMap.has(w.word.toLowerCase())) cwMap.set(w.word.toLowerCase(), w);
    });
    out.customWords = Array.from(cwMap.values());

    out.rtBaseline = (remote.rtBaseline.length > local.rtBaseline.length ? remote.rtBaseline : local.rtBaseline).slice(-40);
    // Keep each device's local UI preferences; inherit examDate if unset locally
    if (!out.settings.examDate && remote.settings.examDate) {
      out.settings.examDate = remote.settings.examDate;
    }
    return out;
  }

  function handleSyncNativeEvent(ev) {
    if (!ev || !ev.reqId) return;
    const entry = syncPendingMap[ev.reqId];
    if (!entry) return;
    delete syncPendingMap[ev.reqId];
    entry.resolve(ev);
  }

  function nativeSyncCall(action, cfgObj, stateJson) {
    const reqId = 'sync_' + (++syncReqSeq) + '_' + Date.now();
    const cfgRaw = JSON.stringify(cfgObj);
    if (IS_NATIVE) {
      return new Promise((resolve) => {
        syncPendingMap[reqId] = { resolve };
        if (action === 'pull') postNative({ type: 'syncPull', cfgJson: cfgRaw, reqId });
        else postNative({ type: 'syncPush', cfgJson: cfgRaw, stateJson: stateJson || '{}', reqId });
        setTimeout(() => {
          if (syncPendingMap[reqId]) {
            delete syncPendingMap[reqId];
            resolve({ ok: false, error: '同步请求超时，请检查网络连接' });
          }
        }, 25000);
      });
    }
    if (IS_ANDROID && window.MedInkAndroid.syncPull && window.MedInkAndroid.syncPush) {
      return new Promise((resolve) => {
        syncPendingMap[reqId] = { resolve };
        try {
          if (action === 'pull') window.MedInkAndroid.syncPull(cfgRaw, reqId);
          else window.MedInkAndroid.syncPush(cfgRaw, stateJson || '{}', reqId);
        } catch (e) {
          delete syncPendingMap[reqId];
          resolve({ ok: false, error: String(e && e.message ? e.message : e) });
          return;
        }
        setTimeout(() => {
          if (syncPendingMap[reqId]) {
            delete syncPendingMap[reqId];
            resolve({ ok: false, error: '同步请求超时，请检查网络连接' });
          }
        }, 25000);
      });
    }
    // Browser / Offline HTML direct fetch fallback (GitHub Gist supports full CORS)
    return (async () => {
      try {
        if (cfgObj.provider === 'webdav') {
          if (!/^https:\/\//i.test(cfgObj.davUrl || '')) throw new Error('WebDAV 地址必须以 https:// 开头');
          const hdrs = {};
          if (cfgObj.davUser) hdrs['Authorization'] = 'Basic ' + btoa(unescape(encodeURIComponent(cfgObj.davUser + ':' + (cfgObj.davPass || ''))));
          if (action === 'pull') {
            const resp = await fetch(cfgObj.davUrl, { method: 'GET', headers: hdrs });
            if (resp.status === 404) return { ok: true, stateJson: '', notFound: true };
            if (!resp.ok) throw new Error('WebDAV HTTP ' + resp.status);
            return { ok: true, stateJson: await resp.text(), notFound: false };
          } else {
            hdrs['Content-Type'] = 'application/json; charset=utf-8';
            const resp = await fetch(cfgObj.davUrl, { method: 'PUT', headers: hdrs, body: stateJson || '{}' });
            if (!resp.ok) throw new Error('WebDAV HTTP ' + resp.status);
            return { ok: true, gistId: '' };
          }
        } else {
          if (!cfgObj.token) throw new Error('请先填写 GitHub Gist Token');
          const hdrs = {
            'Accept': 'application/vnd.github+json',
            'Authorization': 'Bearer ' + cfgObj.token
          };
          if (action === 'pull') {
            if (!cfgObj.gistId) return { ok: true, stateJson: '', notFound: true };
            const resp = await fetch('https://api.github.com/gists/' + encodeURIComponent(cfgObj.gistId), { method: 'GET', headers: hdrs });
            if (resp.status === 404) return { ok: true, stateJson: '', notFound: true };
            if (!resp.ok) throw new Error('Gist HTTP ' + resp.status);
            const data = await resp.json();
            const f = data && data.files && data.files['medink_sync_state.json'];
            const content = f && typeof f.content === 'string' ? f.content : '';
            return { ok: true, stateJson: content, notFound: !content };
          } else {
            const isCreate = !cfgObj.gistId;
            const url = isCreate ? 'https://api.github.com/gists' : ('https://api.github.com/gists/' + encodeURIComponent(cfgObj.gistId));
            hdrs['Content-Type'] = 'application/json; charset=utf-8';
            const payload = {
              description: 'MedInk Personal Study Sync',
              files: { 'medink_sync_state.json': { content: stateJson || '{}' } }
            };
            if (isCreate) payload.public = false;
            const resp = await fetch(url, { method: isCreate ? 'POST' : 'PATCH', headers: hdrs, body: JSON.stringify(payload) });
            if (!resp.ok) throw new Error('Gist HTTP ' + resp.status);
            const data = await resp.json();
            return { ok: true, gistId: (data && data.id) ? String(data.id) : cfgObj.gistId };
          }
        }
      } catch (e) {
        return { ok: false, error: String(e && e.message ? e.message : e) };
      }
    })();
  }

  function scheduleAutoSyncPush() {
    if (!syncCfg.autoSync || !isSyncConfigured()) return;
    if (syncDebounceTimer) clearTimeout(syncDebounceTimer);
    syncDebounceTimer = setTimeout(() => {
      syncDebounceTimer = null;
      triggerSyncNow(true);
    }, 12000);
  }

  async function triggerSyncNow(silent) {
    if (stateLoadCorrupted) {
      if (!silent) showToast('当前处于只读保护模式，已暂停云同步防止覆盖');
      return;
    }
    if (!isSyncConfigured()) {
      if (!silent) showToast('请先填写同步凭据或导入配对码');
      return;
    }
    if (syncUiState.stage === 'syncing') return;
    syncUiState = { stage: 'syncing', message: '正在拉取并智能合并云端进度…', lastMergedWords: syncUiState.lastMergedWords };
    renderSyncBox();

    try {
      const pullRes = await nativeSyncCall('pull', syncCfg);
      if (!pullRes || !pullRes.ok) {
        throw new Error((pullRes && pullRes.error) || '云端拉取失败');
      }
      let remoteApplied = false;
      if (!pullRes.notFound && pullRes.stateJson) {
        let remoteObj = null;
        try { remoteObj = JSON.parse(pullRes.stateJson); } catch (e) { remoteObj = null; }
        if (remoteObj && isPlainObj(remoteObj)) {
          const beforeStr = JSON.stringify(userState.progress) + '|' + JSON.stringify(userState.passageProgress) + '|' + JSON.stringify(userState.dailyLogs);
          const merged = mergeSyncStates(userState, remoteObj);
          const afterStr = JSON.stringify(merged.progress) + '|' + JSON.stringify(merged.passageProgress) + '|' + JSON.stringify(merged.dailyLogs);
          if (afterStr !== beforeStr || (merged.customWords.length !== userState.customWords.length)) {
            userState = merged;
            suppressAutoSyncPush = true;
            persistState();
            suppressAutoSyncPush = false;
            remoteApplied = true;
          }
        }
      }

      const pushRes = await nativeSyncCall('push', syncCfg, JSON.stringify(userState));
      if (!pushRes || !pushRes.ok) {
        throw new Error((pushRes && pushRes.error) || '云端上传失败');
      }
      if (syncCfg.provider === 'gist' && pushRes.gistId && pushRes.gistId !== syncCfg.gistId) {
        syncCfg.gistId = String(pushRes.gistId);
      }
      syncCfg.lastSyncAt = Date.now();
      persistSyncConfig();

      const totalWords = Object.keys(userState.progress || {}).length;
      syncUiState = { stage: 'ok', message: '双向同步完成 · 共 ' + totalWords + ' 词', lastMergedWords: totalWords };
      if (remoteApplied) {
        rebuildWordIndex();
        renderCategoryMenus();
        updateStudyCounters();
        if (currentView === 'lexicon') renderLexicon();
        if (currentView === 'passages') renderPassagesView();
      }
      renderSyncBox();
      if (!silent) showToast('云同步完成：已按词条时间戳双向合并（' + totalWords + ' 词）');
    } catch (e) {
      const msg = String(e && e.message ? e.message : e);
      syncUiState = { stage: 'error', message: msg, lastMergedWords: syncUiState.lastMergedWords };
      renderSyncBox();
      if (!silent) showToast('云同步失败：' + msg);
    }
  }

  function formatSyncTime(ts) {
    if (!ts) return '尚未同步';
    const d = new Date(ts);
    const pad = (n) => String(n).padStart(2, '0');
    return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  function renderSyncBox() {
    const box = $('#syncBox');
    if (!box) return;
    const c = syncCfg;
    const st = syncUiState;
    const isDav = c.provider === 'webdav';
    const configured = isSyncConfigured(c);
    const statusLine = st.stage === 'syncing'
      ? `<div class="setting-desc" style="color:var(--primary);">${esc(st.message)}</div>`
      : (st.stage === 'error'
        ? `<div class="setting-desc" style="color:var(--c-again);">同步异常：${esc(st.message)}</div>`
        : `<div class="update-ok-line" style="font-size:12px;">${configured ? `已配置（${isDav ? 'WebDAV' : 'GitHub 私有 Gist'}）· 上次同步：${esc(formatSyncTime(c.lastSyncAt))}` : '未配置（平时 100% 离线，配置后电脑与手机自动双向合并）'}</div>`);

    box.innerHTML = `
      <div class="update-card">
        <div class="intensity-pills cols-2" id="syncProviderPills">
          <button class="intensity-pill ${!isDav ? 'active' : ''}" data-sprov="gist">GitHub 私有 Gist</button>
          <button class="intensity-pill ${isDav ? 'active' : ''}" data-sprov="webdav">坚果云 / WebDAV</button>
        </div>

        ${!isDav ? `
          <input class="setting-input" id="inpSyncToken" type="password" placeholder="粘贴 GitHub Token（仅需勾选 gist 权限）" value="${esc(c.token)}" autocomplete="off" />
          <input class="setting-input" id="inpSyncGistId" placeholder="Gist ID（首次留空自动创建私有 Gist）" value="${esc(c.gistId)}" autocomplete="off" />
        ` : `
          <input class="setting-input" id="inpDavUrl" placeholder="https://dav.jianguoyun.com/dav/MedInk/state.json" value="${esc(c.davUrl)}" autocomplete="off" />
          <input class="setting-input" id="inpDavUser" placeholder="WebDAV 账号（如坚果云注册邮箱）" value="${esc(c.davUser)}" autocomplete="off" />
          <input class="setting-input" id="inpDavPass" type="password" placeholder="WebDAV 应用密码" value="${esc(c.davPass)}" autocomplete="off" />
        `}

        <div style="display:flex;gap:6px;">
          <input class="setting-input" id="inpSyncPairCode" style="flex:1;min-width:0;font-size:11.5px;" placeholder="或粘贴另一端导出的配对码 MEDINK_SYNC_V1:..." />
          <button class="btn-secondary" style="height:34px;padding:0 10px;font-size:12px;flex-shrink:0;" id="btnApplyPairCode">一键配对</button>
        </div>

        <div class="toggle-row" style="padding:2px 0;">
          <span style="font-size:12.5px;color:var(--fg-2);">启动与背词后自动静默同步</span>
          <button class="switch ${c.autoSync ? 'on' : ''}" id="swAutoSync"></button>
        </div>

        ${statusLine}

        <div style="display:flex;gap:8px;margin-top:2px;">
          <button class="btn-primary" style="flex:1;height:36px;font-size:12.5px;" id="btnSyncNow" ${st.stage === 'syncing' ? 'disabled' : ''}>${st.stage === 'syncing' ? '同步中…' : '保存并立即双向同步'}</button>
          ${configured ? `<button class="btn-secondary" style="height:36px;padding:0 12px;font-size:12px;flex-shrink:0;" id="btnCopyPairCode">复制配对码</button>` : ''}
        </div>
        <div class="setting-desc" style="font-size:11px;">凭据仅保存在本机独立文件，导出学习备份绝不泄露；按词条最新复习时间智能合并，电脑和手机同时背词绝不互覆盖。</div>
      </div>`;

    box.querySelectorAll('#syncProviderPills .intensity-pill').forEach((btn) => {
      btn.onclick = () => {
        syncCfg.provider = btn.dataset.sprov === 'webdav' ? 'webdav' : 'gist';
        persistSyncConfig();
        renderSyncBox();
      };
    });
    const swAuto = $('#swAutoSync');
    if (swAuto) {
      swAuto.onclick = () => {
        syncCfg.autoSync = !syncCfg.autoSync;
        persistSyncConfig();
        renderSyncBox();
      };
    }
    const bApply = $('#btnApplyPairCode');
    if (bApply) {
      bApply.onclick = () => {
        const inp = $('#inpSyncPairCode');
        try {
          const decoded = decodeSyncCode(inp ? inp.value : '');
          decoded.autoSync = true;
          syncCfg = decoded;
          persistSyncConfig();
          renderSyncBox();
          triggerSyncNow(false);
        } catch (e) {
          showToast(String(e && e.message ? e.message : e));
        }
      };
    }
    const bCopy = $('#btnCopyPairCode');
    if (bCopy) {
      bCopy.onclick = () => {
        const code = encodeSyncCode(syncCfg);
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(code).then(
            () => showToast('已复制配对码，发到另一端粘贴即可 10 秒同步'),
            () => { const inp = $('#inpSyncPairCode'); if (inp) { inp.value = code; inp.select(); } showToast('配对码已填入上方输入框，请长按复制'); }
          );
        } else {
          const inp = $('#inpSyncPairCode');
          if (inp) { inp.value = code; inp.select(); }
          showToast('配对码已填入上方输入框，请复制');
        }
      };
    }
    const bSync = $('#btnSyncNow');
    if (bSync) {
      bSync.onclick = () => {
        if (syncCfg.provider === 'webdav') {
          const u = $('#inpDavUrl'), usr = $('#inpDavUser'), pw = $('#inpDavPass');
          syncCfg.davUrl = u ? u.value.trim() : '';
          syncCfg.davUser = usr ? usr.value.trim() : '';
          syncCfg.davPass = pw ? pw.value : '';
        } else {
          const tok = $('#inpSyncToken'), gid = $('#inpSyncGistId');
          syncCfg.token = tok ? tok.value.trim() : '';
          syncCfg.gistId = gid ? gid.value.trim() : '';
        }
        persistSyncConfig();
        triggerSyncNow(false);
      };
    }
  }

  // ==================== SETTINGS DRAWER ====================
  function compareSemver(a, b) {
    const parse = (s) => String(s || '').replace(/^v/i, '').split('-')[0].split('.').map(x => parseInt(x, 10) || 0);
    const pa = parse(a), pb = parse(b);
    for (let i = 0; i < Math.max(pa.length, pb.length, 3); i++) {
      const da = pa[i] || 0, db = pb[i] || 0;
      if (da !== db) return da > db ? 1 : -1;
    }
    return 0;
  }

  function formatBytesMB(bytes) {
    const n = Number(bytes) || 0;
    if (n <= 0) return '';
    return (n / (1024 * 1024)).toFixed(2) + ' MB';
  }

  function renderUpdateBox() {
    const box = $('#updateBox');
    if (!box) return;
    const st = updateUiState;
    const platLabel = IS_NATIVE ? 'Windows 桌面版' : (IS_ANDROID ? 'Android 原生版' : '离线网页版');
    let bodyHtml = '';
    if (st.stage === 'checking') {
      bodyHtml = `<div class="setting-desc">正在检查 GitHub 最新版本…</div>`;
    } else if (st.stage === 'uptodate') {
      bodyHtml = `<div class="update-ok-line">当前已是最新版本 v${esc(APP_VERSION)}</div>`;
    } else if (st.stage === 'available' && st.latest) {
      const l = st.latest;
      const sizeStr = formatBytesMB(l.assetSize);
      const shortNotes = String(l.body || '').replace(/[#*`]/g, '').split(/\r?\n/).filter(x => x.trim()).slice(0, 4).join('\n');
      bodyHtml = `
        <div class="update-new-badge">发现新版本 ${esc(l.tag)}${sizeStr ? ` · ${esc(sizeStr)}` : ''}</div>
        ${shortNotes ? `<div class="update-notes">${esc(shortNotes)}</div>` : ''}
        <div style="display:flex;gap:8px;margin-top:6px;">
          ${l.assetUrl
            ? `<button class="btn-primary" style="flex:1;height:36px;font-size:12.5px;" id="btnDoUpdate">${(IS_NATIVE || IS_ANDROID) ? '立即下载并更新' : '下载最新版'}</button>`
            : `<a class="btn-primary" style="flex:1;height:36px;font-size:12.5px;display:inline-flex;align-items:center;justify-content:center;text-decoration:none;" href="${esc(l.htmlUrl || GITHUB_RELEASE_PAGE)}" target="_blank" rel="noopener">前往下载页</a>`}
        </div>`;
    } else if (st.stage === 'downloading' || st.stage === 'installing') {
      const pct = Math.max(0, Math.min(100, Number(st.pct) || 0));
      const detail = st.stage === 'installing'
        ? (IS_NATIVE ? '校验通过，正在自动替换并重启新版…' : '校验通过，正在呼出系统安装器…')
        : `正在下载更新包 ${pct}%${st.total ? `（${formatBytesMB(st.loaded)} / ${formatBytesMB(st.total)}）` : ''}`;
      bodyHtml = `
        <div class="setting-desc" style="color:var(--primary);font-weight:500;">${esc(detail)}</div>
        <div class="update-prog-track"><div class="update-prog-fill" style="width:${pct}%"></div></div>`;
    } else if (st.stage === 'error') {
      bodyHtml = `<div class="setting-desc" style="color:var(--c-again);">${esc(st.message || '检查更新失败')}</div>`;
    } else {
      bodyHtml = `<div class="setting-desc">平时 100% 纯离线运行，仅在手动点击时联网检查 GitHub 最新版本。</div>`;
    }

    const busy = st.stage === 'checking' || st.stage === 'downloading' || st.stage === 'installing';
    box.innerHTML = `
      <div class="update-card">
        <div class="update-head">
          <div>
            <div style="font-size:13px;font-weight:600;color:var(--fg);">杏林词砚 v${esc(APP_VERSION)}</div>
            <div style="font-size:11.5px;color:var(--fg-3);">${esc(platLabel)} · 本地学习记录更新无损保留</div>
          </div>
          <button class="btn-secondary" style="height:32px;padding:0 12px;font-size:12px;" id="btnCheckUpdate" ${busy ? 'disabled' : ''}>${st.stage === 'checking' ? '检查中…' : '检查更新'}</button>
        </div>
        ${bodyHtml}
      </div>`;

    const btnChk = $('#btnCheckUpdate');
    if (btnChk) btnChk.onclick = triggerCheckUpdate;
    const btnDo = $('#btnDoUpdate');
    if (btnDo && st.latest) {
      btnDo.onclick = () => triggerDownloadInstall(st.latest);
    }
  }

  function handleUpdateEvent(ev) {
    if (!ev || typeof ev !== 'object') return;
    if (ev.stage === 'checked') {
      if (!ev.ok || !ev.tag) {
        updateUiState = { stage: 'error', latest: null, pct: 0, loaded: 0, total: 0, message: '未获取到有效版本信息' };
      } else if (compareSemver(ev.tag, APP_VERSION) > 0) {
        updateUiState = { stage: 'available', latest: ev, pct: 0, loaded: 0, total: 0, message: '' };
        showToast(`发现新版本 ${ev.tag}，可一键更新`);
      } else {
        updateUiState = { stage: 'uptodate', latest: ev, pct: 0, loaded: 0, total: 0, message: '' };
        showToast(`当前已是最新版本 v${APP_VERSION}`);
      }
    } else if (ev.stage === 'progress') {
      updateUiState = Object.assign({}, updateUiState, {
        stage: 'downloading',
        pct: ev.pct || 0,
        loaded: ev.loaded || 0,
        total: ev.total || 0
      });
    } else if (ev.stage === 'installing') {
      updateUiState = Object.assign({}, updateUiState, { stage: 'installing', pct: 100 });
    } else if (ev.stage === 'error') {
      updateUiState = Object.assign({}, updateUiState, { stage: 'error', message: ev.message || '更新失败' });
      showToast(ev.message || '更新失败');
    }
    renderUpdateBox();
  }

  function triggerCheckUpdate() {
    updateUiState = { stage: 'checking', latest: null, pct: 0, loaded: 0, total: 0, message: '' };
    renderUpdateBox();
    if (IS_NATIVE) {
      postNative({ type: 'checkUpdate' });
      return;
    }
    if (IS_ANDROID && window.MedInkAndroid.checkUpdate) {
      try { window.MedInkAndroid.checkUpdate(); return; } catch (e) {}
    }
    // Browser offline HTML mode: query GitHub public Releases API directly
    fetch(GITHUB_RELEASE_API, { headers: { Accept: 'application/vnd.github+json' } })
      .then(r => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .then(rel => {
        const assets = Array.isArray(rel.assets) ? rel.assets : [];
        const htmlAsset = assets.find(a => /\.html$/i.test(a.name || '')) || assets[0] || {};
        const digest = String(htmlAsset.digest || '');
        handleUpdateEvent({
          stage: 'checked',
          ok: Boolean(rel.tag_name),
          tag: rel.tag_name || '',
          body: rel.body || '',
          htmlUrl: rel.html_url || GITHUB_RELEASE_PAGE,
          assetName: htmlAsset.name || '',
          assetUrl: htmlAsset.browser_download_url || '',
          assetSize: htmlAsset.size || 0,
          assetSha256: /^sha256:/i.test(digest) ? digest.slice(7).trim() : ''
        });
      })
      .catch(err => {
        handleUpdateEvent({ stage: 'error', message: '无法连接更新服务器（离线不影响背词）：' + (err && err.message ? err.message : '网络不可用') });
      });
  }

  function triggerDownloadInstall(latest) {
    if (!latest || !latest.assetUrl) return;
    if (IS_NATIVE) {
      updateUiState = Object.assign({}, updateUiState, { stage: 'downloading', pct: 1, loaded: 0, total: latest.assetSize || 0 });
      renderUpdateBox();
      postNative({
        type: 'downloadAndInstallUpdate',
        url: latest.assetUrl,
        size: Number(latest.assetSize || 0),
        sha256: String(latest.assetSha256 || ''),
        tag: String(latest.tag || 'latest')
      });
      return;
    }
    if (IS_ANDROID && window.MedInkAndroid.downloadAndInstallUpdate) {
      updateUiState = Object.assign({}, updateUiState, { stage: 'downloading', pct: 1, loaded: 0, total: latest.assetSize || 0 });
      renderUpdateBox();
      try {
        window.MedInkAndroid.downloadAndInstallUpdate(
          String(latest.assetUrl),
          Number(latest.assetSize || 0),
          String(latest.assetSha256 || ''),
          String(latest.tag || 'latest')
        );
        return;
      } catch (e) {}
    }
    // Browser HTML fallback: trigger direct download of latest offline HTML
    const a = document.createElement('a');
    a.href = latest.assetUrl;
    a.target = '_blank';
    a.rel = 'noopener';
    a.download = latest.assetName || '';
    a.click();
    showToast('已开始下载最新版文件');
  }

  function openSettingsDrawer() {
    const s = userState.settings;
    const now = Date.now();
    const pool = activePoolRef.length ? activePoolRef : getActivePool();
    const poolStats = countPoolStats(pool, now);
    const today = getTodayLog();
    const streak = computeStreakDays();
    const curRet = Number(s.desiredRetention || 0.90);
    const intensity = curRet <= 0.88 ? 'light' : (curRet >= 0.92 ? 'sprint' : 'balanced');
    let examCountdownHtml = '';
    if (s.examDate) {
      const examMs = Date.parse(s.examDate + 'T00:00:00');
      if (Number.isFinite(examMs)) {
        const daysLeft = Math.ceil((examMs - now) / 86400000);
        if (daysLeft > 0) {
          examCountdownHtml = `<div style="padding:8px 12px;border-radius:8px;background:var(--primary-soft);color:var(--primary);font-size:12.5px;text-align:center;font-weight:500;">距医学考博目标日还有 ${esc(daysLeft)} 天 · 后台已自动微调复习节奏</div>`;
        }
      }
    }
    const cats = BUILTIN.categories || [];
    const catChipsHtml = cats.map(c =>
      `<button class="tag-chip" style="cursor:pointer;" data-set-jump-cat="${esc(c.id)}">${esc(c.label)}</button>`
    ).join('');

    const bookQuickOptions = [
      { id: 'all', label: '医学考博全科（默认）' },
      { id: 'book_cet6', label: '大学英语六级' },
      { id: 'book_ielts', label: '雅思核心词' },
      { id: 'starred', label: '重点星标' },
      { id: 'lapsed', label: '曾遗忘易错' }
    ];
    const themeEntries = Object.keys(THEMES);

    $('#drawerTitle').textContent = '学习计划与偏好';
    const body = $('#drawerBody');
    body.innerHTML = `
      <div class="mini-stats-strip">
        <div>
          <div class="mini-stat-val">${esc(poolStats.learnedTotal)} / ${esc(poolStats.total)}</div>
          <div class="mini-stat-lbl">当前词书已学</div>
        </div>
        <div>
          <div class="mini-stat-val" style="color:var(--primary);">${esc(today.reviews || 0)}</div>
          <div class="mini-stat-lbl">今日已练</div>
        </div>
        <div>
          <div class="mini-stat-val" style="color:var(--c-good);">${esc(streak)} 天</div>
          <div class="mini-stat-lbl">连续坚持</div>
        </div>
      </div>
      ${examCountdownHtml}

      <div class="setting-row">
        <label class="setting-label"><span>学习轨道与模式</span></label>
        <div class="intensity-pills cols-2" id="drawerTrackPills">
          <button class="intensity-pill ${studyTrack === 'new' ? 'active' : ''}" data-dtrack="new">学新词</button>
          <button class="intensity-pill ${studyTrack === 'review' ? 'active' : ''}" data-dtrack="review">去复习${poolStats.dueTotal > 0 ? ` (${esc(poolStats.dueTotal)})` : ''}</button>
        </div>
        <div class="intensity-pills cols-2" id="drawerModePills" style="margin-top:6px;">
          <button class="intensity-pill ${studyMode === 'recall' ? 'active' : ''}" data-dmode="recall">词卡模式</button>
          <button class="intensity-pill ${studyMode === 'spell' ? 'active' : ''}" data-dmode="spell">拼写模式</button>
        </div>
      </div>

      <div class="setting-row">
        <label class="setting-label"><span>当前词书与范围</span></label>
        <div style="display:flex;flex-wrap:wrap;gap:6px;" id="drawerBookPills">
          ${bookQuickOptions.map(b => `<button class="tag-chip${studyCategory === b.id ? ' phase-rev' : ''}" style="cursor:pointer;" data-dbook="${esc(b.id)}">${esc(b.label)}</button>`).join('')}
        </div>
      </div>

      <div class="setting-row">
        <label class="setting-label"><span>护眼主题配色</span></label>
        <div class="intensity-pills cols-2" id="drawerThemePills">
          ${themeEntries.map(tid => `<button class="intensity-pill ${s.theme === tid ? 'active' : ''}" data-dtheme="${esc(tid)}">${esc(THEMES[tid].name)}</button>`).join('')}
        </div>
      </div>

      <div class="setting-row">
        <label class="setting-label"><span>每日新词目标</span><span style="font-family:var(--font-mono)" id="lblDailyNew">${esc(s.dailyNewLimit)} 词</span></label>
        <input type="range" class="range-input" id="setDailyNew" min="5" max="80" step="5" value="${esc(s.dailyNewLimit)}" />
        <div class="setting-desc">建议每日 20–30 个新词，轻快无压力。</div>
      </div>

      <div class="setting-row">
        <label class="setting-label"><span>复习节奏强度</span></label>
        <div class="intensity-pills" id="intensityPills">
          <button class="intensity-pill ${intensity === 'light' ? 'active' : ''}" data-ret="0.87">轻松</button>
          <button class="intensity-pill ${intensity === 'balanced' ? 'active' : ''}" data-ret="0.90">均衡推荐</button>
          <button class="intensity-pill ${intensity === 'sprint' ? 'active' : ''}" data-ret="0.93">考前冲刺</button>
        </div>
        <div class="setting-desc">自动在后台微调复习间隔，无需手动操心参数。</div>
      </div>

      <div class="setting-row">
        <label class="setting-label"><span>考博目标日期（可选）</span></label>
        <input type="date" class="setting-input" id="setExamDate" value="${esc(s.examDate || '')}" />
        <div class="setting-desc">填写后，考前 90 天内会自动在后台收紧复习节奏。</div>
      </div>

      <div class="setting-row">
        <label class="setting-label"><span>英文朗读语速</span><span style="font-family:var(--font-mono)" id="lblRate">${esc(Number(s.speakRate || 0.95).toFixed(2))}x</span></label>
        <input type="range" class="range-input" id="setRate" min="0.70" max="1.20" step="0.05" value="${esc(Number(s.speakRate || 0.95))}" />
        <div class="setting-desc">${IS_NATIVE ? `离线系统语音：${esc(nativeVoiceName || 'Windows SAPI English')}` : (IS_ANDROID ? `离线系统语音：${esc(nativeVoiceName || 'Android Offline TTS')}` : '浏览器离线语音')}</div>
      </div>

      <div class="setting-row">
        <label class="setting-label"><span>界面质感</span></label>
        <div class="intensity-pills" id="surfacePills">
          <button class="intensity-pill ${(s.surfaceTexture || 'xuan') === 'xuan' ? 'active' : ''}" data-surface="xuan">宣纸书房</button>
          <button class="intensity-pill ${s.surfaceTexture === 'glass' ? 'active' : ''}" data-surface="glass">清透琉璃</button>
          <button class="intensity-pill ${s.surfaceTexture === 'minimal' ? 'active' : ''}" data-surface="minimal">极简纯素</button>
        </div>
        <div class="setting-desc">调节背景纸纹、光晕层次与卡片材质触感。</div>
      </div>

      <div class="setting-row">
        <label class="setting-label"><span>点击与动效质感</span></label>
        <div class="intensity-pills" id="feelPills">
          <button class="intensity-pill ${(s.clickFeel || 'silk') === 'silk' ? 'active' : ''}" data-feel="silk">温润丝滑</button>
          <button class="intensity-pill ${s.clickFeel === 'crisp' ? 'active' : ''}" data-feel="crisp">清脆机械</button>
          <button class="intensity-pill ${s.clickFeel === 'quiet' ? 'active' : ''}" data-feel="quiet">极静无动</button>
        </div>
        <div class="setting-desc">自由切换按键回弹阻尼、声效音色与切词滑入节奏。</div>
      </div>

      <div class="setting-row">
        <label class="setting-label"><span>字体风格</span></label>
        <div class="intensity-pills cols-2" id="fontPills">
          <button class="intensity-pill ${(s.fontPreset || 'editorial') === 'editorial' ? 'active' : ''}" data-font="editorial">书卷宋楷（默认）</button>
          <button class="intensity-pill ${s.fontPreset === 'wenkai' ? 'active' : ''}" data-font="wenkai">文楷雅韵</button>
          <button class="intensity-pill ${s.fontPreset === 'modern' ? 'active' : ''}" data-font="modern">清朗无衬线</button>
          <button class="intensity-pill ${s.fontPreset === 'classic' ? 'active' : ''}" data-font="classic">经典学术衬线</button>
        </div>
        <div class="setting-desc">实时切换全局中英文字体排印气质。</div>
      </div>

      <div class="toggle-row">
        <div>
          <div style="font-size:13px;font-weight:500;">切词自动朗读</div>
          <div class="setting-desc">听觉联动加深医学术语印象</div>
        </div>
        <button class="switch ${s.autoSpeak ? 'on' : ''}" id="swAutoSpeak"></button>
      </div>

      <div class="toggle-row">
        <div>
          <div style="font-size:13px;font-weight:500;">书房轻音效</div>
          <div class="setting-desc">极轻柔的宣纸翻页与竹木微叩声</div>
        </div>
        <button class="switch ${s.soundFx !== false ? 'on' : ''}" id="swSoundFx"></button>
      </div>

      ${(IS_ANDROID || IS_MOBILE_UI()) ? `
      <div class="toggle-row">
        <div>
          <div style="font-size:13px;font-weight:500;">流水液体触感</div>
          <div class="setting-desc">手机端滑屏水波折射尾迹、切词涟漪与线性马达微震</div>
        </div>
        <button class="switch ${s.waterTouch !== false ? 'on' : ''}" id="swWaterTouch"></button>
      </div>` : ''}

      <div class="card-divider"></div>
      <div>
        <div class="sec-head"><span>${esc(cats.length)} 大临床与考博专题直达</span></div>
        <div style="display:flex;flex-wrap:wrap;gap:6px;">${catChipsHtml}</div>
      </div>

      <div class="card-divider"></div>
      <div class="sec-head"><span>电脑 ↔ 手机自动云同步</span></div>
      <div id="syncBox"></div>

      <div class="card-divider"></div>
      <div class="sec-head"><span>版本与在线更新</span></div>
      <div id="updateBox"></div>

      <div class="card-divider"></div>
      <div class="sec-head"><span>离线存档备份与恢复</span></div>
      <div style="display:flex;gap:8px;">
        <button class="btn-secondary" style="flex:1;height:36px;font-size:12.5px;" id="btnExport">导出备份</button>
        <button class="btn-secondary" style="flex:1;height:36px;font-size:12.5px;" id="btnImport">导入备份</button>
      </div>
      ${nativeDataDir ? `<div class="setting-desc selectable" style="word-break:break-all;">本地存档目录：${esc(nativeDataDir)}</div>` : ''}
    `;

    body.querySelectorAll('#drawerTrackPills .intensity-pill').forEach(btn => {
      btn.onclick = () => {
        const nextTrack = btn.dataset.dtrack === 'review' ? 'review' : 'new';
        studyTrack = nextTrack;
        playQuietSound('click');
        rebuildStudyQueue(0, false);
        closeDrawer();
        showToast(nextTrack === 'new' ? '已切换至：学新词' : '已切换至：去复习');
      };
    });
    body.querySelectorAll('#drawerModePills .intensity-pill').forEach(btn => {
      btn.onclick = () => {
        studyMode = btn.dataset.dmode === 'spell' ? 'spell' : 'recall';
        $$('#modeControl .seg-btn').forEach(b => b.classList.toggle('active', b.dataset.mode === studyMode));
        resetCurrentCardUi();
        renderStudyCard();
        playQuietSound('click');
        closeDrawer();
        showToast(studyMode === 'spell' ? '已切换至：拼写模式' : '已切换至：词卡模式');
      };
    });
    body.querySelectorAll('#drawerBookPills [data-dbook]').forEach(btn => {
      btn.onclick = () => {
        studyCategory = btn.dataset.dbook;
        renderCategoryMenus();
        rebuildStudyQueue(0, false);
        switchView('study');
        closeDrawer();
        showToast(`已切换词书：${btn.textContent.trim()}`);
      };
    });
    body.querySelectorAll('#drawerThemePills .intensity-pill').forEach(btn => {
      btn.onclick = () => {
        applyTheme(btn.dataset.dtheme, true);
        body.querySelectorAll('#drawerThemePills .intensity-pill').forEach(b => b.classList.toggle('active', b === btn));
        playQuietSound('click');
        showToast(`已切换主题：${THEMES[btn.dataset.dtheme].name}`);
      };
    });
    $('#setDailyNew').oninput = (e) => {
      s.dailyNewLimit = Number(e.target.value);
      $('#lblDailyNew').textContent = `${s.dailyNewLimit} 词`;
      persistState();
      rebuildStudyQueue();
    };
    body.querySelectorAll('#intensityPills .intensity-pill').forEach(btn => {
      btn.onclick = () => {
        s.desiredRetention = Number(btn.dataset.ret);
        body.querySelectorAll('#intensityPills .intensity-pill').forEach(b => b.classList.toggle('active', b === btn));
        persistState();
        showToast(`已切换为「${btn.textContent.trim()}」节奏`);
      };
    });
    $('#setExamDate').onchange = (e) => {
      s.examDate = e.target.value;
      persistState();
      if (currentView === 'passages') renderPassagesView();
      openSettingsDrawer();
      showToast(s.examDate ? `已记录考博日期：${s.examDate}` : '已清除考期');
    };
    $('#setRate').oninput = (e) => {
      s.speakRate = Number(e.target.value);
      $('#lblRate').textContent = `${s.speakRate.toFixed(2)}x`;
      persistState();
    };
    body.querySelectorAll('#surfacePills .intensity-pill').forEach(btn => {
      btn.onclick = () => {
        s.surfaceTexture = btn.dataset.surface;
        body.querySelectorAll('#surfacePills .intensity-pill').forEach(b => b.classList.toggle('active', b === btn));
        applyAppearance(true);
        playQuietSound('click');
        showToast(`已切换界面质感：${btn.textContent.trim()}`);
      };
    });
    body.querySelectorAll('#feelPills .intensity-pill').forEach(btn => {
      btn.onclick = () => {
        s.clickFeel = btn.dataset.feel;
        body.querySelectorAll('#feelPills .intensity-pill').forEach(b => b.classList.toggle('active', b === btn));
        applyAppearance(true);
        playQuietSound('click');
        showToast(`已切换点击质感：${btn.textContent.trim()}`);
      };
    });
    body.querySelectorAll('#fontPills .intensity-pill').forEach(btn => {
      btn.onclick = () => {
        s.fontPreset = btn.dataset.font;
        body.querySelectorAll('#fontPills .intensity-pill').forEach(b => b.classList.toggle('active', b === btn));
        applyAppearance(true);
        playQuietSound('click');
        showToast(`已切换字体风格：${btn.textContent.trim()}`);
      };
    });
    $('#swAutoSpeak').onclick = () => {
      s.autoSpeak = !s.autoSpeak;
      $('#swAutoSpeak').classList.toggle('on', s.autoSpeak);
      persistState();
    };
    $('#swSoundFx').onclick = () => {
      s.soundFx = (s.soundFx === false);
      $('#swSoundFx').classList.toggle('on', s.soundFx !== false);
      syncSoundFxButton();
      if (s.soundFx) playQuietSound('click');
      persistState();
    };
    const swWater = $('#swWaterTouch');
    if (swWater) {
      swWater.onclick = () => {
        s.waterTouch = (s.waterTouch === false);
        swWater.classList.toggle('on', s.waterTouch !== false);
        applyAppearance(true);
        if (s.waterTouch) {
          androidHaptic('selection');
          triggerLiquidWave(0.5, 0.5, 0.85);
        }
        showToast(s.waterTouch ? '已开启流水液体触感' : '已关闭流水液体触感');
      };
    }
    body.querySelectorAll('[data-set-jump-cat]').forEach(btn => {
      btn.onclick = () => {
        studyCategory = btn.dataset.setJumpCat;
        closeDrawer();
        renderCategoryMenus();
        rebuildStudyQueue(0, true);
        switchView('study');
      };
    });
    $('#btnExport').onclick = exportUserBackup;
    $('#btnImport').onclick = importUserBackup;
    renderSyncBox();
    renderUpdateBox();

    openDrawer();
  }

  function exportUserBackup() {
    const raw = JSON.stringify(userState, null, 2);
    if (IS_NATIVE) {
      postNative({ type: 'exportBackup', stateJson: raw });
      return;
    }
    if (IS_ANDROID && window.MedInkAndroid.exportBackup) {
      try { window.MedInkAndroid.exportBackup(raw); return; } catch (e) {}
    }
    const blob = new Blob([raw], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `MedInk_Backup_${todayKey()}.json`;
    a.click();
    showToast('已导出备份文件');
  }

  function importUserBackup() {
    if (IS_NATIVE) {
      postNative({ type: 'importBackup' });
      return;
    }
    if (IS_ANDROID && window.MedInkAndroid.importBackup) {
      try { window.MedInkAndroid.importBackup(); return; } catch (e) {}
    }
    const inp = document.createElement('input');
    inp.type = 'file';
    inp.accept = '.json';
    inp.onchange = () => {
      const f = inp.files[0];
      if (!f) return;
      const r = new FileReader();
      r.onload = () => applyImportedJson(String(r.result || ''));
      r.readAsText(f, 'utf-8');
    };
    inp.click();
  }

  function applyImportedJson(raw) {
    try {
      const parsed = JSON.parse(raw);
      // Atomic validate & sanitize BEFORE mutating live userState or writing disk (fixes B02 & B03)
      const validated = sanitizeStateObject(parsed, true);
      stateLoadCorrupted = false;
      userState = validated;
      lastActionUndo = null;
      sessionHistory = []; // Prevent peeking stale custom words from previous profile (fixes M3)
      historyIdx = -1;
      extraBatchUsed = 0;
      queueToken += 1;
      rebuildWordIndex();
      applyTheme(userState.settings.theme, false);
      persistState();
      renderCategoryMenus();
      rebuildStudyQueue(0, true);
      if (currentView === 'lexicon') renderLexicon();
      if (currentView === 'passages') renderPassagesView();
      if ($('#drawer') && $('#drawer').classList.contains('open')) openSettingsDrawer(); // Refresh stale drawer closure (fixes M2)
      showToast('已恢复学习备份');
    } catch (e) {
      showToast('备份文件格式有误，已保留原存档');
    }
  }

  function openDrawer() {
    $('#drawerMask').classList.add('open');
    $('#drawer').classList.add('open');
  }

  function closeDrawer() {
    $('#drawerMask').classList.remove('open');
    $('#drawer').classList.remove('open');
  }

  // ==================== LEXICON VIEW ====================
  function renderLexicon() {
    if (lexTab === 'morphemes') {
      renderMorphemeAtlas();
      return;
    }
    const now = Date.now();
    const q = lexQuery.trim().toLowerCase();
    let sourcePool = allWords;
    if (lexCat === 'med_only') sourcePool = medWords;
    else if (generalBookMap.has(lexCat)) sourcePool = generalBookMap.get(lexCat);
    else if (lexCat !== 'all') sourcePool = medWords.filter(w => w.category === lexCat);

    const filtered = sourcePool.filter(w => {
      const p = userState.progress[w.id];
      const b = cardStatusBucket(p);
      if (lexStat === 'new' && b !== 'new') return false;
      if (lexStat === 'learning' && b !== 'learning' && b !== 'review') return false;
      if (lexStat === 'mastered' && b !== 'mastered') return false;
      if (lexStat === 'starred' && !(p && p.starred)) return false;
      if (lexStat === 'lapsed' && !(p && p.lapses > 0)) return false;
      if (lexStat === 'due' && !(p && p.reps > 0 && p.due <= now)) return false;
      if (q) {
        const hay = `${w.word} ${w.cn} ${w.plain_cn || ''} ${(w.morphemes || []).map(m => m.part + ' ' + m.meaning).join(' ')} ${w.category_label || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const listEl = $('#lexList');
    if (!filtered.length) {
      listEl.innerHTML = `<div style="padding:24px 12px;text-align:center;color:var(--fg-3);font-size:13px;">未找到匹配词条</div>`;
      $('#lexRight').innerHTML = `<div style="padding:40px;text-align:center;color:var(--fg-3);">可点击左上角“收词”添加你遇到的新医学术语</div>`;
      return;
    }

    if (!filtered.some(w => w.id === selectedWordId)) selectedWordId = filtered[0].id;
    const shown = filtered.slice(0, lexDisplayLimit);
    const remain = filtered.length - shown.length;
    listEl.innerHTML = shown.map(w => {
      const st = cardStatusBucket(userState.progress[w.id]);
      return `
        <button class="lex-row ${w.id === selectedWordId ? 'active' : ''}" data-wid="${esc(w.id)}">
          <div class="lex-row-main">
            <div class="lex-row-word">${esc(w.word)}</div>
            <div class="lex-row-cn">${esc(w.cn)}</div>
          </div>
          <span class="status-dot ${st}"></span>
        </button>`;
    }).join('') + (remain > 0
      ? `<button class="dd-trigger" id="btnLexMore" style="width:100%;justify-content:center;margin:6px 0;">展开更多（还有 ${remain} 词，也可直接搜索定位）</button>`
      : '');

    const bMore = $('#btnLexMore');
    if (bMore) bMore.onclick = () => { lexDisplayLimit += 200; renderLexicon(); };

    listEl.querySelectorAll('[data-wid]').forEach(btn => {
      btn.onclick = () => {
        selectedWordId = btn.dataset.wid;
        listEl.querySelectorAll('.lex-row').forEach(r => r.classList.toggle('active', r.dataset.wid === selectedWordId));
        renderLexDetail(wordMap.get(selectedWordId));
        if (IS_MOBILE_UI()) {
          const lay = $('#viewLexicon .lex-layout');
          if (lay) lay.classList.add('mobile-detail-open');
          androidHaptic('selection');
        }
      };
    });

    renderLexDetail(wordMap.get(selectedWordId));
  }

  function jumpToLexiconWord(wordStr) {
    const target = String(wordStr || '').trim().toLowerCase();
    const found = allWords.find(x => x.word.toLowerCase() === target);
    if (!found) {
      showToast(`词库暂无 ${wordStr}，可在词典页“收词”添加`);
      return;
    }
    selectedWordId = found.id;
    lexTab = 'words';
    $$('#lexTabControl .seg-btn').forEach(b => b.classList.toggle('active', b.dataset.lextab === 'words'));
    // Ensure target word isn't filtered out by current lexicon book/status/search filter
    let curPool = allWords;
    if (lexCat === 'med_only') curPool = medWords;
    else if (generalBookMap.has(lexCat)) curPool = generalBookMap.get(lexCat);
    else if (lexCat !== 'all') curPool = medWords.filter(w => w.category === lexCat);
    if (!curPool.some(w => w.id === found.id) || lexQuery.trim() || lexStat !== 'all') {
      lexCat = 'all';
      lexStat = 'all';
      lexQuery = '';
      if ($('#lexSearch')) $('#lexSearch').value = '';
      if ($('#lexStatLabel')) $('#lexStatLabel').textContent = '全部状态';
      renderCategoryMenus();
    }
    if (currentView !== 'lexicon') switchView('lexicon');
    else renderLexicon();
    if (IS_MOBILE_UI()) {
      const lay = $('#viewLexicon .lex-layout');
      if (lay) lay.classList.add('mobile-detail-open');
    }
  }

  function renderLexDetail(word) {
    if (!word) return;
    const card = getCardState(word.id);

    const morphHtml = (word.morphemes || []).map((m, idx) =>
      `${idx > 0 ? '<span class="morph-plus">+</span>' : ''}
       <button class="morph-pill" data-morph="${esc(m.part)}">
         <span class="morph-part">${esc(m.part)}</span>
         <span class="morph-meaning">${esc(m.meaning)}</span>
       </button>`
    ).join('');

    const collocHtml = (word.collocations || []).map(c =>
      `<span class="colloc-item selectable"><em>${esc(c.en)}</em>${esc(c.zh)}</span>`
    ).join('');

    const neuro = (FSRS && FSRS.neuro) || window.MedInkNeuro;
    const neighborPool = generalBookMap.has(lexCat)
      ? generalBookMap.get(lexCat)
      : (word.isGeneral ? allWords : medWords);
    const lexNeighbors = neuro && neuro.findConfusableNeighbors
      ? neuro.findConfusableNeighbors(word, neighborPool, userState.progress, 4)
      : [];
    const confHtml = lexNeighbors.map(cf => {
      const badge = cf.kind === 'expert' ? '考博辨析' : (cf.kind === 'ortho' ? '形近对比' : '义近对比');
      const wHtml = (cf.diffSegments || []).map(s => s.diff ? `<span class="diff-char">${esc(s.text)}</span>` : esc(s.text)).join('');
      return `<button class="confuse-card" data-jump-word="${esc(cf.word)}">
         <div class="confuse-head">
           <span class="confuse-word">${wHtml}</span>
           <span class="confuse-kind">${badge}</span>
         </div>
         <span class="confuse-diff">${esc(cf.diffText || cf.cn || '')}</span>
       </button>`;
    }).join('');

    $('#lexRight').innerHTML = `
      <div class="mobile-back-bar">
        <button class="mobile-back-btn" id="btnLexMobileBack">← 返回词典列表</button>
      </div>
      <div class="lex-detail">
        <div class="card-meta-row">
          <div class="meta-left">
            <span class="tag-chip">${esc(word.category_label || word.category)}</span>
            ${word.freq >= 5 ? `<span class="tag-chip freq-5">考博核心</span>` : ''}
            <span class="tag-chip">${esc(wordStatusLabel(card))}</span>
          </div>
          <div class="meta-actions">
            <button class="dd-trigger" id="btnPrioritizeWord" style="height:28px;">立即推入研习队首</button>
            <button class="icon-btn ${card.starred ? 'active' : ''}" id="btnLexStar" title="重点星标">
              <svg viewBox="0 0 24 24" fill="${card.starred ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="1.8"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>
            </button>
          </div>
        </div>

        <div class="word-hero">
          <div class="word-line">
            <span class="word-title selectable" style="font-size:36px;">${esc(word.word)}</span>
          </div>
          <div class="phonetic-row">
            ${word.ipa ? `<span class="ipa-text selectable">${esc(word.ipa)}</span>` : ''}
            <button class="speak-circle" id="btnLexSpeak" title="读音">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/></svg>
            </button>
            <button class="speak-slow-chip" id="btnLexSpeakSlow" title="0.72× 慢速听读">0.7×</button>
          </div>
        </div>

        <div class="meaning-block">
          <div class="cn-meaning selectable">${esc(word.cn)}</div>
          ${word.plain_cn ? `<div class="cn-plain selectable">${esc(word.plain_cn)}</div>` : ''}
          ${word.exam_note ? `<div class="exam-note"><strong>医学要点：</strong>${esc(word.exam_note)}</div>` : ''}
        </div>

        ${morphHtml ? `<div><div class="sec-head"><span>词素拆解</span></div><div class="morph-row">${morphHtml}</div></div>` : ''}

        ${word.sentence_en ? `
          <div>
            <div class="sec-head">
              <span>学术文献例句</span>
              <button class="speak-slow-chip" id="btnLexSpeakSent">朗读例句</button>
            </div>
            <div class="sentence-box">
              <div class="sent-en selectable">${highlightWordInSentence(word.sentence_en, word.word)}</div>
              <div class="sent-zh selectable">${esc(word.sentence_zh || '')}</div>
            </div>
          </div>` : ''}

        ${collocHtml ? `<div><div class="sec-head"><span>高频临床搭配</span></div><div class="colloc-list">${collocHtml}</div></div>` : ''}
        ${confHtml ? `<div><div class="sec-head"><span>易混辨析</span></div><div class="confuse-grid">${confHtml}</div></div>` : ''}
      </div>`;

    $('#btnLexSpeak').onclick = () => speakText(word.word);
    const bLexBack = $('#btnLexMobileBack');
    if (bLexBack) {
      bLexBack.onclick = () => {
        const lay = $('#viewLexicon .lex-layout');
        if (lay) lay.classList.remove('mobile-detail-open');
        androidHaptic('selection');
      };
    }
    $('#btnLexSpeakSlow').onclick = () => speakText(word.word, 0.72);
    const lss = $('#btnLexSpeakSent');
    if (lss) lss.onclick = () => speakText(word.sentence_en);
    $('#btnLexStar').onclick = () => toggleStar(word.id);
    $('#btnPrioritizeWord').onclick = () => {
      pushWordToStudyFront(word);
      switchView('study');
      showToast(`已将 ${word.word} 置于研习队列首位`);
    };
    $('#lexRight').querySelectorAll('[data-morph]').forEach(b => {
      b.onclick = () => openMorphemeDrawer(b.dataset.morph);
    });
    $('#lexRight').querySelectorAll('[data-jump-word]').forEach(b => {
      b.onclick = () => jumpToLexiconWord(b.dataset.jumpWord);
    });
  }

  function renderMorphemeAtlas() {
    const q = lexQuery.trim().toLowerCase();
    const morphs = (BUILTIN.morphemes || []).filter(m => {
      if (!q) return true;
      return `${m.affix} ${m.meaning} ${m.origin} ${m.note}`.toLowerCase().includes(q);
    });
    $('#lexList').innerHTML = `
      <div style="padding:14px 12px;font-size:12.5px;color:var(--fg-2);line-height:1.6;">
        共收录 <strong>${(BUILTIN.morphemes || []).length}</strong> 枚高频临床医学词素（前缀 / 词根 / 后缀）。<br><br>
        医学英语 70% 以上的长难专业词均由希腊语/拉丁语词素拼合而成。点击任意词素，即可一键归拢词库内全部同源词。
      </div>
      <div style="padding:0 12px 12px;">
        <button class="dd-trigger" id="btnOpenMorphGridMobile" style="width:100%;justify-content:center;display:${IS_MOBILE_UI() ? 'inline-flex' : 'none'};">浏览全部 ${morphs.length} 枚词素卡片 →</button>
      </div>`;
    $('#lexRight').innerHTML = `
      <div class="mobile-back-bar">
        <button class="mobile-back-btn" id="btnMorphMobileBack">← 返回词库</button>
      </div>
      <div class="morph-grid">
        ${morphs.map(m => {
          const typeCn = m.type === 'prefix' ? '前缀' : (m.type === 'suffix' ? '后缀' : '词根');
          return `
            <button class="morph-atlas-card" data-atlas-morph="${esc(m.affix)}">
              <div class="morph-atlas-top">
                <span class="morph-atlas-affix">${esc(m.affix)}</span>
                <span class="morph-atlas-type">${typeCn} · ${esc(m.origin || '')}</span>
              </div>
              <div class="morph-atlas-mean">${esc(m.meaning)}</div>
              <div class="morph-atlas-note">${esc(m.note || '')}</div>
            </button>`;
        }).join('')}
      </div>`;
    const bOpenGrid = $('#btnOpenMorphGridMobile');
    if (bOpenGrid) {
      bOpenGrid.onclick = () => {
        const lay = $('#viewLexicon .lex-layout');
        if (lay) lay.classList.add('mobile-detail-open');
      };
    }
    const bMorphBack = $('#btnMorphMobileBack');
    if (bMorphBack) {
      bMorphBack.onclick = () => {
        lexTab = 'words';
        $$('#lexTabControl .seg-btn').forEach(b => b.classList.toggle('active', b.dataset.lextab === 'words'));
        const lay = $('#viewLexicon .lex-layout');
        if (lay) lay.classList.remove('mobile-detail-open');
        renderLexicon();
      };
    }
    if (IS_MOBILE_UI()) {
      const lay = $('#viewLexicon .lex-layout');
      if (lay) lay.classList.add('mobile-detail-open');
    }
    $('#lexRight').querySelectorAll('[data-atlas-morph]').forEach(b => {
      b.onclick = () => openMorphemeDrawer(b.dataset.atlasMorph);
    });
  }

  // ==================== STREAK HELPER ====================
  function computeStreakDays() {
    let streak = 0;
    const d = new Date();
    for (let i = 0; i < 365; i++) {
      const k = todayKey(d);
      const log = userState.dailyLogs[k];
      if (log && log.reviews > 0) streak++;
      else if (i > 0) break;
      d.setDate(d.getDate() - 1);
    }
    return streak;
  }

  // ==================== PASSAGES (CNS & CLINICAL LONG SENTENCES / ABSTRACTS) ====================
  // Single-pass plain-text span highlighter: preserves exact original key_terms index & eliminates nested HTML corruption (fixes B01)
  function highlightPassageTerms(text, keyTerms) {
    const raw = String(text || '');
    if (!keyTerms || !keyTerms.length) return esc(raw);
    const indexed = keyTerms
      .map((kt, origIdx) => ({ kt, origIdx, term: String((kt && kt.term) || '').trim() }))
      .filter(x => x.term.length > 0)
      .sort((a, b) => b.term.length - a.term.length);

    const occupied = new Uint8Array(raw.length);
    const spans = [];
    for (const entry of indexed) {
      const re = new RegExp(entry.term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'ig');
      let m;
      while ((m = re.exec(raw)) !== null) {
        const s = m.index, e = s + m[0].length;
        let overlap = false;
        for (let k = s; k < e; k++) { if (occupied[k]) { overlap = true; break; } }
        if (!overlap) {
          for (let k = s; k < e; k++) occupied[k] = 1;
          spans.push({ start: s, end: e, origIdx: entry.origIdx, meaning: entry.kt.meaning || '' });
          break; // highlight first non-overlapping occurrence of each key term
        }
      }
    }
    spans.sort((a, b) => a.start - b.start);
    let html = '', cursor = 0;
    for (const sp of spans) {
      if (sp.start > cursor) html += esc(raw.slice(cursor, sp.start));
      html += `<span class="pas-term-hl" data-term-idx="${sp.origIdx}" title="${esc(sp.meaning)}">${esc(raw.slice(sp.start, sp.end))}</span>`;
      cursor = sp.end;
    }
    if (cursor < raw.length) html += esc(raw.slice(cursor));
    return html;
  }

  function pushWordToStudyFront(wordObj) {
    const now = Date.now();
    const c = userState.progress[wordObj.id];
    // Respect FSRS due window strictly (fixes B5 & B07): never force future-due / 90d-mastered words into active scoring queue
    if (c && c.state !== 'new' && c.reps > 0 && c.due > now) {
      const alreadyPeeking = historyIdx >= 0;
      if (!alreadyPeeking) {
        // Freeze live timer only once; never overwrite frozen elapsed time if already peeking (fixes B7)
        peekPausedElapsedMs = Math.max(0, now - cardShownAt);
      }
      pushSessionHistory(wordObj);
      historyIdx = sessionHistory.length - 1;
      showToast(`「${wordObj.word}」尚未到期，本次仅精读回顾不影响原记忆间隔`);
      return;
    }
    // Preserve unfinished warmup words (excluding the promoted word itself) back into warmupPending (fixes B5)
    if (warmupActive && warmupIdx < warmupQueue.length) {
      const leftover = warmupQueue.slice(warmupIdx)
        .filter(w => w.id !== wordObj.id)
        .map(w => ({ word: w, hard: false }));
      warmupPending = leftover.concat(warmupPending.filter(p => p.word.id !== wordObj.id && !leftover.some(l => l.word.id === p.word.id)));
      warmupActive = false;
      warmupQueue = [];
      warmupIdx = 0;
    } else {
      warmupPending = warmupPending.filter(p => p.word.id !== wordObj.id);
    }
    historyIdx = -1;
    // Filter out already-completed future-due cards from remaining queue before prepending (fixes B07)
    const remaining = queue.slice(queueIdx).filter(x => {
      if (x.id === wordObj.id) return false;
      const st = userState.progress[x.id];
      return !st || st.state === 'new' || st.due <= now;
    });
    queue = [wordObj].concat(remaining);
    queueIdx = 0;
    // Drop stale cluster position metadata for reordered headword (fixes B5)
    if (studyClusters && studyClusters[wordObj.id]) {
      delete studyClusters[wordObj.id];
    }
    queueToken += 1;
    lastActionUndo = null;
    resetCurrentCardUi();
  }

  function addTermToVocab(kt, passage) {
    const rawTerm = (kt.term || '').trim();
    if (!rawTerm) return;
    const existing = allWords.find(w => w.word.toLowerCase() === rawTerm.toLowerCase());
    if (existing) {
      pushWordToStudyFront(existing);
      showToast(`${existing.word} 已在词库中，已置入研习队首`);
      return;
    }
    const newObj = {
      id: 'w_pas_' + Date.now() + '_' + Math.floor(Math.random() * 1000),
      word: rawTerm,
      ipa: '',
      pos: 'phr.',
      cn: kt.meaning || '',
      exam_note: kt.trap || `摘自顶刊精译：${passage.title}`,
      category: passage.topic === 'tumor_immuno' ? 'tumor_immunity' : (passage.topic === 'csc_time' ? 'csc_plasticity' : (passage.topic === 'onco_metab_omics' ? 'onco_metab_meta' : (passage.topic === 'onco_clinical_trial' ? 'onco_patho_trial' : 'clinical_ebm'))),
      category_label: passage.topic_label || '顶刊精译摘录',
      freq: 5,
      morphemes: [],
      collocations: [],
      sentence_en: passage.en,
      sentence_zh: passage.zh,
      confusables: []
    };
    userState.customWords.unshift(newObj);
    rebuildWordIndex();
    pushWordToStudyFront(newObj);
    persistState();
    renderCategoryMenus();
    showToast(`已收录「${rawTerm}」至离线词库与研习队列`);
  }

  function openExaminerPlaybookDrawer() {
    const tips = (PASSAGES.meta && PASSAGES.meta.examiner_playbook) || [];
    $('#drawerTitle').textContent = '顶刊命题视角 · 精译规律';
    $('#drawerBody').innerHTML = `
      <div style="font-size:13px;color:var(--fg-2);line-height:1.65;">
        医学博士专业英语与顶刊阅读精译极少考日常泛科普，核心选材高度集中在 <strong>CNS（Cell / Nature / Science）</strong> 与 <strong>临床四大刊（NEJM / Lancet / JAMA / BMJ）</strong> 的机制总结句、引言痛点段与临床试验摘要。
      </div>
      ${tips.map(t => `
        <div class="panel-card" style="padding:14px 16px;">
          <div style="font-size:13.5px;font-weight:600;color:var(--primary);">${esc(t.title)}</div>
          <div style="font-size:13px;color:var(--fg-2);line-height:1.6;">${esc(t.detail)}</div>
        </div>
      `).join('')}
      <div class="panel-card" style="padding:14px 16px;">
        <div style="font-size:13.5px;font-weight:600;color:var(--c-easy);">高分实战三步法</div>
        <div style="font-size:12.5px;color:var(--fg-2);line-height:1.65;">
          1. 先不看任何提示，自己试着把英文切成「主谓宾骨架 + 修饰从句」写一遍中文。<br>
          2. 卡壳时先点「主干骨架」再点「核心术语」，尽量靠自己攻克熟词僻义。<br>
          3. 最后核对参考译文与出题人采分点，按 FSRS-6 评分，让易错长难句在 3 天/7 天后自动回炉盲译。
        </div>
      </div>`;
    openDrawer();
  }

  function renderPassagesView() {
    const items = (PASSAGES.items || []).filter(it => {
      if (pasType !== 'all' && it.type !== pasType) return false;
      if (pasTopic !== 'all' && it.topic !== pasTopic) return false;
      return true;
    });
    const listEl = $('#pasList');
    if (!items.length) {
      listEl.innerHTML = `<div style="padding:24px 12px;text-align:center;color:var(--fg-3);font-size:13px;">当前筛选下暂无精译题</div>`;
      $('#pasRight').innerHTML = '';
      return;
    }
    if (!items.some(it => it.id === selectedPasId)) {
      selectedPasId = items[0].id;
      pasShowSkeleton = false; pasShowTerms = false; pasShowAnswer = false;
    }
    const pMap = userState.passageProgress || {};
    listEl.innerHTML = items.map((it, idx) => {
      const st = cardStatusBucket(pMap[it.id]);
      const typeLabel = it.type === 'abstract' ? '摘要' : '长难句';
      return `
        <button class="lex-row ${it.id === selectedPasId ? 'active' : ''}" data-pid="${esc(it.id)}">
          <div class="lex-row-main">
            <div class="lex-row-word" style="font-family:var(--font-sans);font-size:13.5px;font-weight:600;">${idx + 1}. ${esc(it.title)}</div>
            <div class="pas-row-meta">
              <span class="pas-badge">${typeLabel}</span>
              <span>${esc(it.journal_style || '')}</span>
            </div>
          </div>
          <span class="status-dot ${st}"></span>
        </button>`;
    }).join('');

    listEl.querySelectorAll('[data-pid]').forEach(btn => {
      btn.onclick = () => {
        selectedPasId = btn.dataset.pid;
        pasShowSkeleton = false;
        pasShowTerms = false;
        pasShowAnswer = false;
        renderPassagesView();
        if (IS_MOBILE_UI()) {
          const lay = $('#viewPassages .lex-layout');
          if (lay) lay.classList.add('mobile-detail-open');
          androidHaptic('selection');
        }
      };
    });

    const cur = items.find(it => it.id === selectedPasId) || items[0];
    renderPassageDetail(cur, items);
  }

  function renderPassageDetail(item, filteredList) {
    if (!item) return;
    if (!userState.passageProgress) userState.passageProgress = {};
    const now = Date.now();
    const card = userState.passageProgress[item.id] || FSRS.createCard(item.id, now);
    const isNew = card.state === 'new' || card.reps === 0;
    const curIdx = filteredList.findIndex(x => x.id === item.id);
    const nextItem = filteredList.length > 1 ? filteredList[(curIdx + 1) % filteredList.length] : null;

    const termsHtml = pasShowTerms ? `
      <div class="answer-panel" style="gap:10px;">
        <div class="sec-head"><span>核心词提示（点右侧可一键收入背词库）</span></div>
        <div class="term-grid">
          ${(item.key_terms || []).map((kt, idx) => `
            <div class="term-card">
              <div class="term-card-top">
                <span class="term-name selectable">${esc(kt.term)}</span>
                <button class="term-add-btn" data-add-term="${idx}">+ 入词本</button>
              </div>
              <div style="font-size:13.5px;font-weight:600;color:var(--fg);">${esc(kt.meaning)}</div>
            </div>`).join('')}
        </div>
      </div>` : '';

    const pasFutureDue = !isNew && card.due > now;

    const answerHtml = pasShowAnswer ? `
      <div class="ref-zh-box">
        <div class="sec-head" style="color:var(--c-good);margin-bottom:6px;"><span>完整参考翻译</span></div>
        <div class="ref-zh-text selectable">${esc(item.zh)}</div>
      </div>

      ${pasFutureDue ? '' : `
        <div class="pre-flip-actions" style="margin-top:2px;">
          <button class="btn-tier-again" data-pas-rate="1"><span>没翻出</span></button>
          <button class="btn-tier-hard" data-pas-rate="2"><span>模糊</span></button>
          <button class="btn-good-direct" data-pas-rate="3"><span>顺畅译出 · 下一句 →</span></button>
        </div>`}` : '';

    $('#pasRight').innerHTML = `
      <div class="mobile-back-bar">
        <button class="mobile-back-btn" id="btnPasMobileBack">← 返回精译列表</button>
      </div>
      <article class="pas-card">
        <div class="card-meta-row">
          <div class="meta-left">
            <span class="tag-chip phase-new">${item.type === 'abstract' ? '顶刊摘要' : '长难句'}</span>
            <span class="tag-chip">${esc(item.topic_label || '')}</span>
            <span class="tag-chip">${esc(item.journal_style || '')}</span>
          </div>
          <div class="meta-actions">
            <button class="speak-circle" id="btnSpeakPas" title="朗读原文">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/></svg>
            </button>
            <button class="speak-slow-chip" id="btnSpeakPasSlow" title="慢速朗读">0.7×</button>
          </div>
        </div>

        <div class="pas-origin selectable">${highlightPassageTerms(item.en, item.key_terms)}</div>

        <div class="pas-actions">
          <button class="btn-secondary" style="height:44px;padding:0 18px;" id="btnToggleTerms">${pasShowTerms ? '收起核心词' : '显示核心词'}</button>
          <button class="btn-primary" style="height:44px;padding:0 22px;" id="btnTogglePasAns">${pasShowAnswer ? '收起完整翻译' : '显示完整翻译'}</button>
          ${nextItem ? `<button class="btn-nav-side" style="height:44px;" id="btnNextPas">下一句 →</button>` : ''}
        </div>

        ${termsHtml}
        ${answerHtml}
      </article>`;

    $('#btnSpeakPas').onclick = () => speakText(item.en);
    const bPasBack = $('#btnPasMobileBack');
    if (bPasBack) {
      bPasBack.onclick = () => {
        const lay = $('#viewPassages .lex-layout');
        if (lay) lay.classList.remove('mobile-detail-open');
        androidHaptic('selection');
      };
    }
    $('#btnSpeakPasSlow').onclick = () => speakText(item.en, 0.78);
    $('#btnToggleTerms').onclick = () => {
      pasShowTerms = !pasShowTerms;
      playQuietSound('click');
      renderPassageDetail(item, filteredList);
    };
    $('#btnTogglePasAns').onclick = () => {
      pasShowAnswer = !pasShowAnswer;
      playQuietSound('reveal');
      if (pasShowAnswer) {
        androidHaptic('light');
        triggerLiquidWave(0.5, 0.55, 0.75);
      }
      renderPassageDetail(item, filteredList);
    };
    const bNextPas = $('#btnNextPas');
    if (bNextPas && nextItem) {
      bNextPas.onclick = () => {
        selectedPasId = nextItem.id;
        pasShowSkeleton = false; pasShowTerms = false; pasShowAnswer = false;
        playQuietSound('next');
        renderPassagesView();
      };
    }

    $('#pasRight').querySelectorAll('[data-term-idx]').forEach(el => {
      el.onclick = () => {
        const kt = (item.key_terms || [])[Number(el.dataset.termIdx)];
        if (kt) {
          pasShowTerms = true;
          playQuietSound('click');
          renderPassageDetail(item, filteredList);
          showToast(`${kt.term}：${kt.meaning}`);
        }
      };
    });
    $('#pasRight').querySelectorAll('[data-add-term]').forEach(btn => {
      btn.onclick = () => {
        const kt = (item.key_terms || [])[Number(btn.dataset.addTerm)];
        if (kt) addTermToVocab(kt, item);
      };
    });
    $('#pasRight').querySelectorAll('[data-pas-rate]').forEach(btn => {
      btn.onclick = () => {
        const rating = Number(btn.dataset.pasRate);
        const nowRate = Date.now();
        const res = FSRS.reviewCard(card, rating, nowRate, { desiredRetention: effectiveRet() });
        userState.passageProgress[item.id] = res.card;
        getTodayLog().reviews += 1;
        persistState();
        updateStudyCounters();
        playQuietSound(rating === 3 ? 'next' : 'hard');
        const dueCandidates = filteredList.filter(x => {
          if (x.id === item.id) return false;
          const p = userState.passageProgress[x.id];
          return !p || p.state === 'new' || p.reps === 0 || p.due <= nowRate;
        }).sort((a, b) => {
          const pa = userState.passageProgress[a.id];
          const pb = userState.passageProgress[b.id];
          const aDue = pa && pa.reps > 0 ? pa.due : Number.MAX_SAFE_INTEGER;
          const bDue = pb && pb.reps > 0 ? pb.due : Number.MAX_SAFE_INTEGER;
          return aDue - bDue;
        });
        if (dueCandidates.length > 0) {
          selectedPasId = dueCandidates[0].id;
          pasShowSkeleton = false; pasShowTerms = false; pasShowAnswer = false;
          showToast('已记录，已切至下一句');
        } else {
          showToast('当前主题长难句已全部练完');
        }
        renderPassagesView();
      };
    });
  }

  // ==================== NAVIGATION & MODALS ====================
  function switchView(viewName) {
    currentView = ['study', 'passages', 'lexicon'].includes(viewName) ? viewName : 'study';
    $$('.nav-tab').forEach(t => t.classList.toggle('active', t.dataset.view === currentView));
    const dockIdx = currentView === 'study' ? 0 : (currentView === 'passages' ? 1 : 2);
    $$('.mobile-dock-btn').forEach(b => b.classList.toggle('active', b.dataset.view === currentView));
    const dockPill = $('#mobileDockPill');
    if (dockPill) dockPill.style.transform = `translateX(${dockIdx * 100}%)`;
    $('#viewStudy').classList.toggle('active', currentView === 'study');
    $('#viewPassages').classList.toggle('active', currentView === 'passages');
    $('#viewLexicon').classList.toggle('active', currentView === 'lexicon');
    if (currentView === 'passages') renderPassagesView();
    if (currentView === 'lexicon') renderLexicon();
    if (currentView === 'study') renderStudyCard();
  }

  function saveCustomWord() {
    const w = $('#awWord').value.trim();
    const cn = $('#awCn').value.trim();
    if (!w || !cn) {
      showToast('请至少填写英文单词与中文医学译名');
      return;
    }
    const ipaRaw = $('#awIpa').value.trim();
    let ipa = '', pos = 'n.';
    if (ipaRaw) {
      const m = ipaRaw.match(/(\/[^/]+\/)\s*(.*)/);
      if (m) { ipa = m[1]; pos = m[2] || 'n.'; }
      else if (!/^(n|v|vt|vi|adj|adv|prep|conj|pron|num|art|int)\.?$/i.test(ipaRaw)) ipa = ipaRaw;
      else pos = ipaRaw;
    }
    const morphRaw = $('#awMorph').value.trim();
    const morphemes = morphRaw ? morphRaw.split(/[,，]/).map(s => {
      const [part, meaning] = s.split(/[:：]/).map(x => (x || '').trim());
      return part ? { part, meaning: meaning || '' } : null;
    }).filter(Boolean) : [];

    // Reuse existing canonical word ID if this headword already exists across any book (fixes B08!)
    const existing = allWords.find(x => x.word.trim().toLowerCase() === w.toLowerCase());
    if (existing) {
      if (cn) existing.cn = cn;
      if (ipa) existing.ipa = ipa;
      if (pos) existing.pos = pos;
      if (morphemes.length) existing.morphemes = morphemes;
      const se = $('#awSentEn').value.trim();
      const sz = $('#awSentZh').value.trim();
      if (se) existing.sentence_en = se;
      if (sz) existing.sentence_zh = sz;
      // Persist override into customWords using the EXACT same canonical id so starred/progress stays 100% intact across restarts
      const idxExist = userState.customWords.findIndex(x => x.id === existing.id);
      const copyObj = JSON.parse(JSON.stringify(existing));
      if (idxExist >= 0) userState.customWords[idxExist] = copyObj;
      else userState.customWords.unshift(copyObj);

      rebuildWordIndex();
      selectedWordId = existing.id;
      pushWordToStudyFront(wordMap.get(existing.id) || existing);
      persistState();
      renderCategoryMenus();
      $('#addWordModal').classList.remove('open');
      ['#awWord', '#awIpa', '#awCn', '#awMorph', '#awCat', '#awSentEn', '#awSentZh'].forEach(s => $(s).value = '');
      renderLexicon();
      showToast(`词条 ${w} 已存在，已复用原记忆进度并更新释义`);
      return;
    }

    const newObj = {
      id: 'w_custom_' + w.toLowerCase().replace(/[^a-z0-9]+/g, '_') + '_' + Date.now(),
      word: w,
      ipa: ipa,
      pos: pos,
      cn: cn,
      exam_note: '个人离线收录词条',
      category: 'clinical_ebm',
      category_label: $('#awCat').value.trim() || '自定义医学词',
      freq: 5,
      morphemes: morphemes,
      collocations: [],
      sentence_en: $('#awSentEn').value.trim(),
      sentence_zh: $('#awSentZh').value.trim(),
      confusables: []
    };

    userState.customWords.unshift(newObj);
    rebuildWordIndex();
    selectedWordId = newObj.id;
    pushWordToStudyFront(newObj);
    persistState();
    renderCategoryMenus();
    $('#addWordModal').classList.remove('open');
    ['#awWord', '#awIpa', '#awCn', '#awMorph', '#awCat', '#awSentEn', '#awSentZh'].forEach(s => $(s).value = '');
    renderLexicon();
    showToast(`已离线收录 ${w} 并置入研习队列`);
  }

  // ==================== GLOBAL EVENTS & KEYBOARD ====================
  function bindGlobalEvents() {
    // Native Window Controls
    if (IS_NATIVE) {
      $('#winBtns').style.display = 'flex';
      $('#btnPin').style.display = 'inline-flex';
      const doDrag = (e) => { if (e.button === 0) postNative({ type: 'winDrag' }); };
      $('#tbDrag').addEventListener('mousedown', doDrag);
      $('#brandDrag').addEventListener('mousedown', doDrag);
      $('#tbDrag').addEventListener('dblclick', () => postNative({ type: 'winControl', cmd: 'max' }));
      $('#btnWinMin').onclick = () => postNative({ type: 'winControl', cmd: 'min' });
      $('#btnWinMax').onclick = () => postNative({ type: 'winControl', cmd: 'max' });
      $('#btnWinClose').onclick = () => postNative({ type: 'winControl', cmd: 'close' });
      $('#btnPin').onclick = () => postNative({ type: 'winControl', cmd: 'pin' });

      window.chrome.webview.addEventListener('message', (ev) => {
        const d = ev.data || {};
        if (d.type === 'initData') {
          nativeDataDir = d.dataDir || '';
          nativeVoiceName = d.voiceName || '';
          if (d.syncCfgJson) {
            try { syncCfg = normalizeSyncCfg(JSON.parse(d.syncCfgJson)); } catch (e) {}
          }
          if (d.stateJson) {
            try {
              userState = sanitizeStateObject(JSON.parse(d.stateJson), false);
              stateLoadCorrupted = false;
            } catch (e) {
              stateLoadCorrupted = true;
              showToast('检测到存档损坏，已进入只读保护（未覆盖原文件，可导入备份恢复）');
            }
          }
          finishBoot();
        } else if (d.type === 'windowState') {
          $('#btnPin').classList.toggle('active', !!d.topmost);
        } else if (d.type === 'toast') {
          showToast(d.text || '');
        } else if (d.type === 'importedBackup') {
          applyImportedJson(d.stateJson || '');
        } else if (d.type === 'updateEvent') {
          handleUpdateEvent(d);
        } else if (d.type === 'syncEvent') {
          handleSyncNativeEvent(d);
        }
      });
    }

    // Tabs (Desktop top bar + Mobile floating liquid glass dock)
    $$('.nav-tab').forEach(btn => {
      btn.onclick = () => switchView(btn.dataset.view);
    });
    $$('.mobile-dock-btn').forEach(btn => {
      btn.onclick = () => {
        if (btn.dataset.action === 'settings') {
          androidHaptic('selection');
          playQuietSound('click');
          openSettingsDrawer();
          return;
        }
        if (currentView === btn.dataset.view) {
          // Only pop list-detail view when re-tapping passages or lexicon (fixes M08)
          if (currentView === 'passages' || currentView === 'lexicon') {
            const activeLay = $(currentView === 'passages' ? '#viewPassages .lex-layout' : '#viewLexicon .lex-layout');
            if (activeLay) activeLay.classList.remove('mobile-detail-open');
          }
          return;
        }
        androidHaptic('selection');
        playQuietSound('click');
        switchView(btn.dataset.view);
      };
    });

    // Mobile & Android ultra-silky horizontal swipe: light-touch flick + velocity, ZERO card bending/rotation
    let touchStartX = 0, touchStartY = 0, touchStartTime = 0, touchTracking = false, touchAxis = '';
    const resetSwipeState = (animateBack) => {
      const bodyEl = $('#studyCardWrap .word-card-body');
      if (bodyEl) {
        bodyEl.classList.remove('swiping');
        if (animateBack) {
          bodyEl.classList.add('swipe-settle');
          bodyEl.style.transform = '';
          setTimeout(() => { bodyEl.classList.remove('swipe-settle'); }, 180);
        } else {
          bodyEl.classList.remove('swipe-settle');
          bodyEl.style.transform = '';
        }
      }
      touchTracking = false;
      touchAxis = '';
    };
    const stageEl = $('#studyStage');
    if (stageEl) {
      stageEl.addEventListener('touchstart', (e) => {
        if (e.touches.length !== 1) {
          if (touchTracking) resetSwipeState(true);
          return;
        }
        const tag = (e.target && e.target.tagName || '').toLowerCase();
        if (tag === 'input' || tag === 'textarea') return;
        touchStartX = e.touches[0].clientX;
        touchStartY = e.touches[0].clientY;
        touchStartTime = performance.now();
        touchTracking = true;
        touchAxis = '';
      }, { passive: true });
      stageEl.addEventListener('touchmove', (e) => {
        if (!touchTracking) return;
        if (e.touches.length !== 1) { resetSwipeState(true); return; }
        const dx = e.touches[0].clientX - touchStartX;
        const dy = e.touches[0].clientY - touchStartY;
        if (!touchAxis && (Math.abs(dx) > 8 || Math.abs(dy) > 8)) {
          touchAxis = Math.abs(dx) > Math.abs(dy) * 1.15 ? 'x' : 'y';
        }
        if (touchAxis === 'x') {
          const bodyEl = $('#studyCardWrap .word-card-body');
          if (bodyEl) {
            bodyEl.classList.remove('swipe-settle');
            bodyEl.classList.add('swiping');
            const absDx = Math.abs(dx);
            const glide = absDx <= 48 ? absDx * 0.78 : Math.min(72, 37.44 + (absDx - 48) * 0.28);
            bodyEl.style.transform = `translate3d(${Math.sign(dx) * glide}px, 0, 0)`;
          }
        }
      }, { passive: true });
      stageEl.addEventListener('touchcancel', () => resetSwipeState(true), { passive: true });
      stageEl.addEventListener('touchend', (e) => {
        if (!touchTracking) return;
        const endT = e.changedTouches && e.changedTouches[0];
        const dx = (endT ? endT.clientX : touchStartX) - touchStartX;
        const dy = (endT ? endT.clientY : touchStartY) - touchStartY;
        const dt = Math.max(16, performance.now() - touchStartTime);
        const vx = Math.abs(dx) / dt;
        const axis = touchAxis;
        const isFlick = Math.abs(dx) >= 24 && vx >= 0.22;
        const isShortDrag = Math.abs(dx) >= 38;
        const triggered = axis === 'x' && (isFlick || isShortDrag) && Math.abs(dx) > Math.abs(dy) * 1.05 && currentView === 'study';
        resetSwipeState(!triggered);
        if (triggered) {
          if (dx < 0) {
            // Never bypass spell check by swiping left in unflipped spell mode (fixes U08)
            if (studyMode === 'spell' && !cardFlipped && historyIdx < 0) {
              const aw = getActiveStudyWord();
              if (aw) checkSpellAndReveal(aw);
            } else {
              handleNextKey();
            }
          } else {
            androidHaptic('light');
            goPrevHistory();
          }
        }
      }, { passive: true });
    }
    document.addEventListener('touchmove', (e) => {
      if (e.touches && e.touches.length === 1 && !hasNativeWaterShader()) {
        fallbackWater.wake(e.touches[0].clientX, e.touches[0].clientY);
      }
    }, { passive: true });
    document.addEventListener('touchend', () => fallbackWater.resetWake(), { passive: true });
    document.addEventListener('touchcancel', () => fallbackWater.resetWake(), { passive: true });

    // Android native callbacks & hardware back button handler
    window.__medinkOnAndroidImport = (rawJson) => applyImportedJson(rawJson || '');
    window.__medinkOnAndroidToast = (msg) => showToast(msg || '');
    window.__medinkOnUpdateEvent = (ev) => handleUpdateEvent(ev);
    window.__medinkOnSyncEvent = (ev) => handleSyncNativeEvent(ev);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && syncCfg.autoSync && isSyncConfigured()) {
        if (Date.now() - (syncCfg.lastSyncAt || 0) > 45000) triggerSyncNow(true);
      }
    });
    window.__medinkAndroidBack = () => {
      if ($('#addWordModal') && $('#addWordModal').classList.contains('open')) {
        $('#addWordModal').classList.remove('open');
        return true;
      }
      if ($('#drawer') && $('#drawer').classList.contains('open')) {
        closeDrawer();
        return true;
      }
      if (document.querySelector('.custom-dd.open')) {
        $$('.custom-dd').forEach(d => d.classList.remove('open'));
        return true;
      }
      if (currentView === 'passages') {
        const lay = $('#viewPassages .lex-layout');
        if (lay && lay.classList.contains('mobile-detail-open')) {
          lay.classList.remove('mobile-detail-open');
          return true;
        }
      }
      if (currentView === 'lexicon') {
        const lay = $('#viewLexicon .lex-layout');
        if (lay && lay.classList.contains('mobile-detail-open')) {
          lay.classList.remove('mobile-detail-open');
          return true;
        }
      }
      if (currentView !== 'study') {
        switchView('study');
        return true;
      }
      return false;
    };

    // Themes
    $$('.theme-dot').forEach(btn => {
      btn.onclick = () => {
        applyTheme(btn.dataset.setTheme, true);
        playQuietSound('click');
        showToast(`已切换主题：${THEMES[btn.dataset.setTheme].name}`);
      };
    });

    // Quiet Sound FX toggle
    const bSfx = $('#btnSoundFx');
    if (bSfx) {
      bSfx.onclick = () => {
        userState.settings.soundFx = (userState.settings.soundFx === false);
        syncSoundFxButton();
        if (userState.settings.soundFx) playQuietSound('click');
        persistState();
        showToast(userState.settings.soundFx ? '已开启书房轻音效' : '已静音');
      };
    }

    // Study Track (学新词 / 去复习)
    $$('#trackControl .seg-btn').forEach(btn => {
      btn.onclick = () => {
        const nextTrack = btn.dataset.track === 'review' ? 'review' : 'new';
        if (studyTrack === nextTrack) {
          // Never wipe an active warmup on repeated click of the active track (fixes B6)
          if (warmupActive) return;
          if (historyIdx >= 0) {
            historyIdx = -1;
            cardShownAt = Date.now() - peekPausedElapsedMs;
            peekPausedElapsedMs = 0;
            lastCardMotion = 'next';
            renderStudyCard();
            return;
          }
          // On review done screen, only reload if there are genuinely more due cards; otherwise preserve Z undo (fixes B9 & N1)
          if (studyTrack === 'review' && queueIdx >= queue.length) {
            const pool = activePoolRef.length ? activePoolRef : getActivePool();
            if (countPoolStats(pool, Date.now()).dueTotal > 0) {
              rebuildStudyQueue(0, false);
            }
          }
          return;
        }
        playQuietSound('click');
        studyTrack = nextTrack;
        rebuildStudyQueue(0, false);
      };
    });

    // Study Mode
    $$('#modeControl .seg-btn').forEach(btn => {
      btn.onclick = () => {
        studyMode = btn.dataset.mode;
        $$('#modeControl .seg-btn').forEach(b => b.classList.toggle('active', b.dataset.mode === studyMode));
        resetCurrentCardUi();
        renderStudyCard();
      };
    });

    // Custom Dropdowns
    function setupDd(wrapSel, triggerSel, menuSel, onPick) {
      const wrap = $(wrapSel);
      $(triggerSel).onclick = (e) => {
        e.stopPropagation();
        const isOpen = wrap.classList.contains('open');
        $$('.custom-dd').forEach(d => d.classList.remove('open'));
        if (!isOpen) wrap.classList.add('open');
      };
      $(menuSel).onclick = (e) => {
        const item = e.target.closest('.dd-item');
        if (!item) return;
        wrap.classList.remove('open');
        onPick(item);
      };
    }

    setupDd('#catDropdown', '#catTrigger', '#catMenu', (item) => {
      studyCategory = item.dataset.cat;
      renderCategoryMenus();
      rebuildStudyQueue(0, true);
    });
    setupDd('#lexCatDd', '#lexCatTrigger', '#lexCatMenu', (item) => {
      lexCat = item.dataset.lexcat;
      renderCategoryMenus();
      renderLexicon();
    });
    setupDd('#lexStatDd', '#lexStatTrigger', '#lexStatMenu', (item) => {
      lexStat = item.dataset.stat;
      $('#lexStatLabel').textContent = item.textContent.trim();
      $$('#lexStatMenu .dd-item').forEach(i => i.classList.toggle('active', i.dataset.stat === lexStat));
      renderLexicon();
    });
    setupDd('#pasTopicDd', '#pasTopicTrigger', '#pasTopicMenu', (item) => {
      pasTopic = item.dataset.ptopic;
      renderCategoryMenus();
      renderPassagesView();
    });

    $$('#pasTypeControl .seg-btn').forEach(btn => {
      btn.onclick = () => {
        pasType = btn.dataset.ptype;
        $$('#pasTypeControl .seg-btn').forEach(b => b.classList.toggle('active', b.dataset.ptype === pasType));
        renderPassagesView();
      };
    });

    document.addEventListener('click', () => {
      $$('.custom-dd').forEach(d => d.classList.remove('open'));
    });

    // Lexicon controls
    $$('#lexTabControl .seg-btn').forEach(btn => {
      btn.onclick = () => {
        lexTab = btn.dataset.lextab;
        $$('#lexTabControl .seg-btn').forEach(b => b.classList.toggle('active', b.dataset.lextab === lexTab));
        renderLexicon();
      };
    });
    $('#lexSearch').addEventListener('input', (e) => {
      lexQuery = e.target.value;
      renderLexicon();
    });

    // Drawer & Modal
    $('#btnSettings').onclick = openSettingsDrawer;
    const todayPill = $('#tbTodayPill');
    if (todayPill) todayPill.onclick = openSettingsDrawer;
    $('#btnCloseDrawer').onclick = closeDrawer;
    $('#drawerMask').onclick = closeDrawer;
    $('#btnOpenAddWord').onclick = () => $('#addWordModal').classList.add('open');
    $('#btnCloseAddModal').onclick = () => $('#addWordModal').classList.remove('open');
    $('#btnCancelAddModal').onclick = () => $('#addWordModal').classList.remove('open');
    $('#btnSaveAddWord').onclick = saveCustomWord;

    // Keyboard Shortcuts (Wheelchair Left/Right Instant Flow)
    document.addEventListener('keydown', (e) => {
      const tag = (e.target && e.target.tagName || '').toLowerCase();
      const typing = tag === 'input' || tag === 'textarea';

      if (e.key === 'Escape') {
        closeDrawer();
        $('#addWordModal').classList.remove('open');
        $$('.custom-dd').forEach(d => d.classList.remove('open'));
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        switchView('lexicon');
        setTimeout(() => $('#lexSearch').focus(), 30);
        return;
      }
      if (e.altKey && e.key === '1') { e.preventDefault(); switchView('study'); return; }
      if (e.altKey && e.key === '2') { e.preventDefault(); switchView('passages'); return; }
      if (e.altKey && e.key === '3') { e.preventDefault(); switchView('lexicon'); return; }

      if (typing || currentView !== 'study') return;
      if (e.repeat) return; // Block key-hold auto-repeat accidental multi-skips (fixes B4)
      if (e.ctrlKey || e.metaKey || e.altKey) return; // Block Ctrl+X / modifier combos from triggering study keys (fixes B4)
      if ($('#drawer').classList.contains('open') || $('#addWordModal').classList.contains('open')) return;
      if (document.querySelector('.custom-dd.open')) return; // Block ↓ while book dropdown is open (fixes B4)

      const k = e.key.toLowerCase();
      const activeWord = getActiveStudyWord();

      if (e.key === 'ArrowRight') {
        e.preventDefault();
        handleNextKey();
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        goPrevHistory();
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        handleForgotOrReveal('again');
      } else if (e.code === 'Space') {
        e.preventDefault();
        if (historyIdx >= 0) {
          handleNextKey();
        } else if (isDirectLearnView()) {
          handleNextKey();
        } else if (!cardFlipped) {
          handleForgotOrReveal('again');
        } else {
          handleNextKey();
        }
      } else if (historyIdx < 0 && activeWord && (k === '1' || k === '2' || k === '3')) {
        e.preventDefault();
        const tier = Number(k);
        if (isDirectLearnView()) {
          commitWordRating(activeWord, tier, { fromDirectLearn: true, markedHard: tier < 3 });
        } else if (!cardFlipped) {
          if (tier === 3) commitWordRating(activeWord, null, { autoImplicit: true, isWarmup: warmupActive });
          else handleForgotOrReveal(tier === 2 ? 'hard' : 'again');
        } else {
          commitWordRating(activeWord, tier, { isWarmup: warmupActive, markedHard: tier < 3 });
        }
      } else if (k === 'c' && activeWord && (isDirectLearnView() || cardFlipped || historyIdx >= 0)) {
        e.preventDefault();
        showConfusableDetail = !showConfusableDetail;
        playQuietSound('click');
        renderStudyCard();
      } else if (k === 'r' && activeWord) {
        e.preventDefault();
        speakText(activeWord.word);
      } else if (k === 's' && activeWord) {
        e.preventDefault();
        toggleStar(activeWord.id);
      } else if (k === 'x' && activeWord && historyIdx < 0) {
        e.preventDefault();
        masterSkipCurrentCard();
      } else if (k === 'z' && lastActionUndo && lastActionUndo.queueToken === queueToken) {
        e.preventDefault();
        undoLastRating();
      }
    });
  }

  function finishBoot() {
    rebuildWordIndex();
    applyTheme(userState.settings.theme, false);
    syncSoundFxButton();
    renderCategoryMenus();
    rebuildStudyQueue(0, true);
    if (syncCfg.autoSync && isSyncConfigured()) {
      setTimeout(() => triggerSyncNow(true), 1400);
    }
  }

  function boot() {
    bindGlobalEvents();
    if (IS_NATIVE) {
      postNative({ type: 'ready' });
    } else if (IS_ANDROID) {
      try {
        nativeDataDir = (window.MedInkAndroid.getDataDir && window.MedInkAndroid.getDataDir()) || '';
        nativeVoiceName = (window.MedInkAndroid.getVoiceName && window.MedInkAndroid.getVoiceName()) || 'Android Offline TTS';
        if (window.MedInkAndroid.loadSyncConfig) {
          const scRaw = window.MedInkAndroid.loadSyncConfig();
          if (scRaw) syncCfg = normalizeSyncCfg(JSON.parse(scRaw));
        }
        if (window.MedInkAndroid.getInitialStateEnvelope) {
          const env = JSON.parse(window.MedInkAndroid.getInitialStateEnvelope());
          if (env.status === 'error') {
            stateLoadCorrupted = true;
            setTimeout(() => showToast('本地存档读取失败，已进入只读保护（未覆盖原文件）'), 200);
          } else if (env.status === 'ok' && env.data) {
            userState = sanitizeStateObject(JSON.parse(env.data), false);
            stateLoadCorrupted = false;
          } else if (env.status === 'missing') {
            // First launch or migration from localStorage mirror
            const lsRaw = localStorage.getItem(STORAGE_KEY);
            if (lsRaw) {
              userState = sanitizeStateObject(JSON.parse(lsRaw), false);
            }
            stateLoadCorrupted = false;
          }
        } else {
          const raw = window.MedInkAndroid.getInitialState ? window.MedInkAndroid.getInitialState() : '';
          if (raw) {
            userState = sanitizeStateObject(JSON.parse(raw), false);
            stateLoadCorrupted = false;
          }
        }
      } catch (e) {
        stateLoadCorrupted = true;
        setTimeout(() => showToast('检测到本地存档异常，已进入只读保护（可导入备份恢复）'), 200);
      }
      finishBoot();
    } else {
      try {
        const scRaw = localStorage.getItem(SYNC_CFG_KEY);
        if (scRaw) syncCfg = normalizeSyncCfg(JSON.parse(scRaw));
      } catch (e) {}
      try {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (raw) {
          userState = sanitizeStateObject(JSON.parse(raw), false);
          stateLoadCorrupted = false;
        }
      } catch (e) {
        // Backup unparseable browser cache instead of silently dropping future progress (fixes N2)
        try {
          const badRaw = localStorage.getItem(STORAGE_KEY);
          if (badRaw) localStorage.setItem(`${STORAGE_KEY}_corrupt_${Date.now()}`, badRaw);
        } catch (err) {}
        stateLoadCorrupted = false;
        setTimeout(() => showToast('原浏览器缓存格式受损已自动备份，已启用全新存档'), 200);
      }
      finishBoot();
    }
  }

  document.addEventListener('DOMContentLoaded', boot);
})();
