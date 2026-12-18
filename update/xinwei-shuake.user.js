// ==UserScript==
// @name         芯位科技·自动刷课助手
// @name:zh-CN   芯位科技·自动刷课助手
// @name:en       Xinwei Auto Course Helper
// @namespace     xinwei-shuake-helper
// @version       1.6.1
// @description   芯位蜜线/芯位教育（beeline-ai.com）自动刷课：自动播放、静音、后台续播、按平台完成度切换下一节、跳过已完成/非视频节点、平台倍速、卡顿重试、进度与日志、可选 AI 作答视频弹题。参考雨课堂刷课助手的交互实现。
// @author        DSH（参考 Niuwh/yuketang-jiaoben）
// @license       GPL-3.0
// @supportURL    mailto:huiy1100853@163.com
// @match         *://*.beeline-ai.com/*
// @match         *://*.xinwei-edu.com/*
// @match         *://*.xinwei-ai.com/*
// @match         *://*.51xinwei.com/*
// @run-at        document-start
// @noframes
// @grant         unsafeWindow
// @grant         GM_getValue
// @grant         GM_setValue
// @grant         GM_deleteValue
// @grant         GM_xmlhttpRequest
// @connect       *
// ==/UserScript==

/*
 * 芯位科技·自动刷课助手（GPL-3.0）
 * 交互与配置/会话设计参考 Niuwh/yuketang-jiaoben（GPL-3.0）。
 * 芯位学习页结构参考学生端公开前端，以及 lxjuyn/xinwei-beeline-auto、
 * Selffox/beeline-ai-helper（均为 GPL-3.0）的公开实现经验。
 * 如有问题，欢迎反馈：huiy1100853@163.com
 */

(() => {
  'use strict';

  const VERSION = '1.6.1';
  const W = (typeof unsafeWindow !== 'undefined' && unsafeWindow) || window;
  if (W.top !== W.self) return;
  if (W.__xinweiShuakeLoaded) return;
  W.__xinweiShuakeLoaded = true;

  const DOC = W.document;
  const KEYS = {
    cfg: 'xw_shuake_cfg_v1',
    pending: 'xw_shuake_pending_v1',
    stopped: 'xw_shuake_stopped_v1',
    retry: 'xw_shuake_retry_v1',
    bank: 'xw_shuake_bank_v1',
    autoCourse: 'xw_shuake_auto_course_v1',
    mediaSkipped: 'xw_shuake_media_skipped_v1',
    logs: 'xw_shuake_logs_v1',
    lastStop: 'xw_shuake_last_stop_v1',
    runtime: 'xw_shuake_runtime_v1'
  };
  const PAGE_SESSION_ID = Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
  const PENDING_TTL_MS = 30 * 60 * 1000;
  const ALERT_WINDOW_MS = 10 * 60 * 1000;
  const ALERT_LIMIT = 3;
  const NODE_RETRY_WINDOW_MS = 60 * 60 * 1000;
  const MEDIA_ERROR_PATTERN = /(?:媒体资源|媒体播放|视频资源|视频播放|视频加载|加载视频|视频文件|课件资源|视频).{0,8}(?:异常|失败|错误|缺失|不存在|无法播放)|无法播放.{0,4}视频/i;
  const TARGET_PCT = 99.5;
  const DEFAULTS = {
    mute: true,
    keepPlaying: true,
    backgroundGuard: true,
    autoNext: true,
    skipDone: true,
    skipNonMedia: true,
    completeAssessedDocs: true,
    autoNextCourse: true,
    skipBrokenMedia: true,
    restoreOnStop: true,
    speed: 1,
    forceSpeed: false,
    autoQuiz: false,
    aiUrl: 'https://api.deepseek.com/chat/completions',
    aiKey: '',
    aiModel: 'deepseek-chat',
    endedDelaySec: 1.5,
    nonMediaWaitSec: 10,
    mediaLoadWaitSec: 25,
    confirmWaitSec: 20,
    stallSec: 60,
    maxReload: 2,
    minimized: false,
    panelPos: null
  };
  const LIMITS = {
    speed: [0.5, 4],
    endedDelaySec: [0.5, 30],
    nonMediaWaitSec: [1, 300],
    mediaLoadWaitSec: [5, 300],
    confirmWaitSec: [5, 300],
    stallSec: [10, 600],
    maxReload: [0, 10]
  };
  const SETTINGS_SCHEMA = [
    {
      title: '播放',
      fields: [
        { key: 'mute', label: '自动静音', type: 'bool' },
        { key: 'keepPlaying', label: '被暂停后自动续播', type: 'bool' },
        {
          key: 'backgroundGuard', label: '后台运行保护（防挂机检测）', type: 'bool',
          hint: '运行时让页面保持可见/聚焦，并定时模拟少量鼠标活动，减少最小化或切到其他窗口后被平台暂停、学习记录校验失败。若平台提示异常可关闭。'
        },
        { key: 'autoNext', label: '自动切换下一节', type: 'bool' },
        { key: 'skipDone', label: '跳过已完成节点', type: 'bool' },
        { key: 'skipNonMedia', label: '跳过无考核标记的非视频节点（课件/资料等）', type: 'bool' },
        {
          key: 'completeAssessedDocs', label: '自动完成考核点 PPT/课件', type: 'bool',
          hint: '进入带考核状态图标的 PPT/文档，等待 iframe/内容就绪后停留“非视频停留”秒数再切换。无考核标记的课件平台不计进度，仍按上一项跳过；作业/考试不处理。'
        },
        {
          key: 'speed', label: '目标倍速（×）', type: 'number', min: 0.5, max: 4, step: 0.25,
          hint: '加速播放受平台倍速权限限制；平台不允许时会保持 1×。慢速（<1×）直接生效。'
        },
        {
          key: 'forceSpeed', label: '强制倍速（高风险）', type: 'bool',
          hint: '忽略平台倍速权限；可能被平台提示异常或导致该节学时不计。'
        }
      ]
    },
    {
      title: '流程',
      fields: [
        { key: 'nonMediaWaitSec', label: '非视频停留（秒）', type: 'number', min: 1, max: 300, step: 1 },
        { key: 'mediaLoadWaitSec', label: '视频加载超时（秒）', type: 'number', min: 5, max: 300, step: 5 },
        { key: 'endedDelaySec', label: '播完后等待（秒）', type: 'number', min: 0.5, max: 30, step: 0.5 },
        { key: 'confirmWaitSec', label: '完成确认超时（秒）', type: 'number', min: 5, max: 300, step: 5 },
        { key: 'stallSec', label: '播放卡住判定（秒）', type: 'number', min: 10, max: 600, step: 5 },
        { key: 'maxReload', label: '每节最大刷新次数', type: 'number', min: 0, max: 10, step: 1 },
        {
          key: 'skipBrokenMedia', label: '媒体资源异常重试后跳过', type: 'bool',
          hint: '视频加载失败、媒体资源异常/缺失、连续卡住等情况下，刷新达到“每节最大刷新次数”仍失败时跳过该节，继续后面的内容；关闭则停止刷课。需开启“自动切换下一节”。'
        }
      ]
    },
    {
      title: '课程切换',
      fields: [
        {
          key: 'autoNextCourse', label: '当前课程结束后继续下一门在线课程', type: 'bool',
          hint: '仅继续「正在上课」且未完成的 v2 在线课程；自动跳过短距学习、旧版 v1、旧入口、已完成、没有考核点或没有课程资源的课程。本课程处理完后才会切换，接口失败或找不到其他课程时停止。'
        }
      ]
    },
    {
      title: '视频弹题（本地题库 / 可选 AI）',
      fields: [
        {
          key: 'autoQuiz', label: '自动作答视频弹题', type: 'bool',
          hint: '默认关闭。开启后优先用本地题库自动作答；题库自动从章节数据积累，未命中且填写了 AI API Key 时才调用 AI（按量计费）。'
        },
        {
          key: 'aiUrl', label: 'AI 接口地址', type: 'text',
          placeholder: 'https://api.deepseek.com/chat/completions',
          hint: '题库未命中时才会使用；需为 OpenAI 兼容的 chat/completions 地址。'
        },
        {
          key: 'aiKey', label: 'AI API Key', type: 'password',
          placeholder: 'sk-...',
          hint: '仅保存在本机，不会写入日志和诊断信息。留空表示只使用本地题库，不调用 AI。'
        },
        {
          key: 'aiModel', label: 'AI 模型', type: 'text',
          placeholder: 'deepseek-chat'
        }
      ]
    },
    {
      title: '停止与还原',
      fields: [
        { key: 'restoreOnStop', label: '停止后还原播放器状态（倍速/静音）', type: 'bool' }
      ]
    }
  ];

  /* ------------------------------ 存储与配置 ------------------------------ */

  function storageGet(key, fallback) {
    try {
      if (typeof GM_getValue === 'function') {
        const value = GM_getValue(key);
        return value === undefined ? fallback : value;
      }
    } catch (_) { /* 忽略 */ }
    try {
      const raw = W.localStorage.getItem(key);
      return raw == null ? fallback : JSON.parse(raw);
    } catch (_) {
      return fallback;
    }
  }

  function storageSet(key, value) {
    try {
      if (typeof GM_setValue === 'function') {
        GM_setValue(key, value);
        return;
      }
    } catch (_) { /* 忽略 */ }
    try {
      W.localStorage.setItem(key, JSON.stringify(value));
    } catch (_) { /* 忽略 */ }
  }

  function storageRemove(key) {
    try {
      if (typeof GM_deleteValue === 'function') {
        GM_deleteValue(key);
        return;
      }
    } catch (_) { /* 忽略 */ }
    try {
      W.localStorage.removeItem(key);
    } catch (_) { /* 忽略 */ }
  }

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  function numberOr(value, fallback) {
    const num = Number(value);
    return Number.isFinite(num) ? num : fallback;
  }

  function normalizePos(pos) {
    if (!pos || typeof pos !== 'object') return null;
    const left = Number(pos.left);
    const top = Number(pos.top);
    if (!Number.isFinite(left) || !Number.isFinite(top)) return null;
    return { left, top };
  }

  function sanitizeCfg(input) {
    const src = input && typeof input === 'object' ? input : {};
    const bool = (key) => typeof src[key] === 'boolean' ? src[key] : DEFAULTS[key];
    const num = (key) => {
      const fallback = DEFAULTS[key];
      const raw = src[key] === undefined || src[key] === null || src[key] === '' ? fallback : Number(src[key]);
      if (!Number.isFinite(raw)) return fallback;
      const range = LIMITS[key] || [-Infinity, Infinity];
      let value = clamp(raw, range[0], range[1]);
      if (key === 'maxReload') value = Math.round(value);
      if (key === 'speed') value = Math.round(value * 100) / 100;
      return value;
    };
    const text = (key, max, keepDefault) => {
      const fallback = DEFAULTS[key];
      const value = src[key];
      if (value === undefined || value === null) return fallback;
      const trimmed = String(value).trim();
      if (!trimmed) return keepDefault ? fallback : '';
      return trimmed.slice(0, max);
    };
    return {
      mute: bool('mute'),
      keepPlaying: bool('keepPlaying'),
      backgroundGuard: bool('backgroundGuard'),
      autoNext: bool('autoNext'),
      skipDone: bool('skipDone'),
      skipNonMedia: bool('skipNonMedia'),
      completeAssessedDocs: bool('completeAssessedDocs'),
      autoNextCourse: bool('autoNextCourse'),
      skipBrokenMedia: bool('skipBrokenMedia'),
      restoreOnStop: bool('restoreOnStop'),
      forceSpeed: bool('forceSpeed'),
      autoQuiz: bool('autoQuiz'),
      aiUrl: text('aiUrl', 600, true),
      aiKey: text('aiKey', 300, false),
      aiModel: text('aiModel', 120, true),
      speed: num('speed'),
      endedDelaySec: num('endedDelaySec'),
      nonMediaWaitSec: num('nonMediaWaitSec'),
      mediaLoadWaitSec: num('mediaLoadWaitSec'),
      confirmWaitSec: num('confirmWaitSec'),
      stallSec: num('stallSec'),
      maxReload: num('maxReload'),
      minimized: bool('minimized'),
      panelPos: normalizePos(src.panelPos)
    };
  }

  const CFG = sanitizeCfg(storageGet(KEYS.cfg, {}));

  function saveCfg() {
    storageSet(KEYS.cfg, Object.assign({}, CFG));
  }

  /* ------------------------------ 运行状态 ------------------------------ */

  const S = {
    running: false,
    token: 0,
    status: { kind: 'idle', text: '已停止' },
    logs: [],
    items: [],
    currentItem: null,
    currentIndex: -1,
    itemKey: '',
    route: '',
    routeEnteredAt: 0,
    startedAt: 0,
    lectureId: '',
    progressPct: null,
    effectiveSpeed: 1,
    speedAllowed: null,
    speedNoticeFor: '',
    userPaused: false,
    awaitingGesture: false,
    awaitingGestureLogged: false,
    quizVisible: false,
    quizSolving: false,
    quizKey: '',
    quizFailedKey: '',
    quizCompletedKey: '',
    quizSolveSeq: 0,
    modalOpen: false,
    endedAt: 0,
    lastTime: -1,
    lastTimeAt: 0,
    stallRetries: 0,
    mediaSince: 0,
    mediaProblemSince: 0,
    nonMediaSince: 0,
    nonMediaReadyAt: 0,
    navLockUntil: 0,
    advanceBlockedUntil: 0,
    navFailures: new Map(),
    reloading: false,
    switchingCourse: false,
    lastAlertMsg: '',
    lastAlertAt: 0,
    lastPendingTouch: 0,
    lastPlayerGestureAt: 0,
    lastTickError: '',
    lastTickErrorAt: 0,
    lastKnownTitle: '',
    autoStartNoticeKey: '',
    ui: null
  };

  /* ------------------------------ 通用工具 ------------------------------ */

  function $(selector, root) {
    try {
      return (root || DOC).querySelector(selector);
    } catch (_) {
      return null;
    }
  }

  function $$(selector, root) {
    try {
      return Array.from((root || DOC).querySelectorAll(selector));
    } catch (_) {
      return [];
    }
  }

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function normText(value) {
    return String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
  }

  function clip(value, max) {
    const text = normText(value);
    const limit = max || 80;
    return text.length > limit ? text.slice(0, limit) + '…' : text;
  }

  function isVisible(el) {
    if (!el || !el.isConnected) return false;
    try {
      const style = W.getComputedStyle(el);
      if (!style) return false;
      if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') return false;
      if (Number(style.opacity) === 0) return false;
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    } catch (_) {
      return false;
    }
  }

  function rectArea(el) {
    try {
      const rect = el.getBoundingClientRect();
      return Math.max(0, rect.width) * Math.max(0, rect.height);
    } catch (_) {
      return 0;
    }
  }

  function hashString(text) {
    let hash = 5381;
    const value = String(text || '');
    for (let i = 0; i < value.length; i++) {
      hash = ((hash << 5) + hash + value.charCodeAt(i)) | 0;
    }
    return (hash >>> 0).toString(36);
  }

  function timeString() {
    try {
      return new Date().toLocaleTimeString('zh-CN', { hour12: false });
    } catch (_) {
      return new Date().toTimeString().slice(0, 8);
    }
  }

  function formatSpeed(value) {
    return String(Math.round(Number(value || 1) * 100) / 100);
  }

  async function humanClick(el) {
    if (!el) return false;
    const doc = el.ownerDocument || DOC;
    const view = doc.defaultView || W;
    const fire = (type) => {
      try {
        const event = new view.MouseEvent(type, { bubbles: true, cancelable: true, view });
        el.dispatchEvent(event);
      } catch (_) {
        try {
          const event = doc.createEvent('MouseEvents');
          event.initMouseEvent(type, true, true, view, 0, 0, 0, 0, 0, false, false, false, false, 0, null);
          el.dispatchEvent(event);
        } catch (_) { /* 忽略 */ }
      }
    };
    fire('mousedown');
    await sleep(30 + Math.random() * 45);
    fire('mouseup');
    await sleep(35 + Math.random() * 55);
    try {
      if (typeof el.click === 'function') el.click();
    } catch (_) {
      return false;
    }
    return true;
  }

  function copyText(text) {
    return new Promise((resolve) => {
      const fallback = () => {
        try {
          const area = DOC.createElement('textarea');
          area.value = text;
          area.setAttribute('readonly', '');
          area.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0';
          (DOC.body || DOC.documentElement).appendChild(area);
          area.select();
          const ok = DOC.execCommand && DOC.execCommand('copy');
          area.remove();
          resolve(!!ok);
        } catch (_) {
          resolve(false);
        }
      };
      try {
        if (W.navigator && W.navigator.clipboard && typeof W.navigator.clipboard.writeText === 'function') {
          W.navigator.clipboard.writeText(text).then(() => resolve(true)).catch(fallback);
        } else {
          fallback();
        }
      } catch (_) {
        fallback();
      }
    });
  }

  /* ------------------------------ 日志与状态 ------------------------------ */

  function appendLogEntry(entry) {
    if (!S.ui || !S.ui.els || !S.ui.els.log) return;
    const line = DOC.createElement('div');
    line.className = 'xw-log-line ' + (entry.level || 'info');
    const time = DOC.createElement('span');
    time.className = 'xw-log-time';
    time.textContent = entry.t;
    const message = DOC.createElement('span');
    message.className = 'xw-log-msg';
    message.textContent = entry.msg;
    line.appendChild(time);
    line.appendChild(message);
    S.ui.els.log.appendChild(line);
    while (S.ui.els.log.children.length > 160) {
      S.ui.els.log.removeChild(S.ui.els.log.firstElementChild);
    }
    S.ui.els.log.scrollTop = S.ui.els.log.scrollHeight;
  }

  function readPersistentLogs() {
    try {
      const raw = storageGet(KEYS.logs, []);
      return Array.isArray(raw) ? raw : [];
    } catch (_) {
      return [];
    }
  }

  function persistLogEntry(entry) {
    try {
      const list = readPersistentLogs();
      list.push({
        ts: entry.ts,
        t: entry.t,
        msg: entry.msg,
        level: entry.level,
        sid: entry.sid
      });
      while (list.length > 240) list.shift();
      storageSet(KEYS.logs, list);
    } catch (_) { /* 忽略 */ }
  }

  function log(message, level) {
    const entry = {
      t: timeString(),
      ts: Date.now(),
      msg: String(message == null ? '' : message),
      level: level || 'info',
      sid: PAGE_SESSION_ID
    };
    S.logs.push(entry);
    if (S.logs.length > 260) S.logs.shift();
    persistLogEntry(entry);
    try {
      const fn = entry.level === 'error' ? console.error : entry.level === 'warn' ? console.warn : console.log;
      fn.call(console, '[芯位刷课] ' + entry.msg);
    } catch (_) { /* 忽略 */ }
    appendLogEntry(entry);
  }

  function setStatus(kind, text) {
    S.status = { kind: kind || 'idle', text: text || '' };
    if (S.ui) S.ui.renderStatus();
  }

  let lastRuntimeSnapshotAt = 0;

  function saveRuntimeSnapshot(force) {
    const now = Date.now();
    if (!force && now - lastRuntimeSnapshotAt < 15000) return;
    lastRuntimeSnapshotAt = now;
    try {
      const media = pickMedia();
      const id = lectureId();
      storageSet(KEYS.runtime, {
        ts: now,
        time: new Date(now).toLocaleString('zh-CN', { hour12: false }),
        version: VERSION,
        sessionId: PAGE_SESSION_ID,
        running: S.running,
        status: { kind: S.status.kind, text: S.status.text },
        route: routeString(),
        courseKey: courseKey(),
        lectureId: id,
        currentIndex: S.currentIndex,
        items: S.items.length,
        itemKey: S.itemKey,
        itemTitle: S.currentItem ? S.currentItem.title : (S.lastKnownTitle || ''),
        progressPct: S.progressPct,
        quizVisible: S.quizVisible,
        modalOpen: S.modalOpen,
        userPaused: S.userPaused,
        reloading: S.reloading,
        effectiveSpeed: S.effectiveSpeed,
        endedAt: S.endedAt,
        media: media ? {
          currentTime: media.currentTime,
          duration: media.duration,
          paused: media.paused,
          ended: media.ended,
          readyState: media.readyState,
          errorCode: media.error ? media.error.code : null
        } : null
      });
    } catch (_) { /* 忽略 */ }
  }

  function saveLastStop(reason, kind) {
    try {
      storageSet(KEYS.lastStop, {
        ts: Date.now(),
        time: new Date().toLocaleString('zh-CN', { hour12: false }),
        version: VERSION,
        sessionId: PAGE_SESSION_ID,
        reason: String(reason || ''),
        kind: kind || 'idle',
        route: routeString(),
        courseKey: courseKey(),
        lectureId: lectureId(),
        currentIndex: S.currentIndex,
        items: S.items.length,
        itemTitle: S.currentItem ? S.currentItem.title : (S.lastKnownTitle || ''),
        status: { kind: S.status.kind, text: S.status.text }
      });
    } catch (_) { /* 忽略 */ }
  }

  function renderStatus() {
    if (S.ui) S.ui.renderStatus();
  }

  /* ------------------------------ 页面与路由 ------------------------------ */

  function routeString() {
    try {
      return W.location.pathname + W.location.search + W.location.hash;
    } catch (_) {
      return '';
    }
  }

  function isLearnPage() {
    const route = routeString();
    return /\/courseInfo\/learn\/courseWare(?:\/|\?|$)/i.test(route)
      || /\/v1course\/learn\/courseWare(?:\/|\?|$)/i.test(route)
      || /\/IcourseInfo\/[^/?#]+\/learn\/[^/?#]+/i.test(route)
      || /\/shortCourse\/learn(?:\/|\?|$)/i.test(route);
  }

  function isCatalogRoute() {
    const route = routeString();
    return /\/learn\/courseWare\/[^/?#]+\/?(?:\?|$)/i.test(route)
      || /\/shortCourse\/learn\/?(?:\?|$)/i.test(route);
  }

  function isLegacyCourse() {
    return /\/v1course\//i.test(routeString()) || /\/IcourseInfo\//i.test(routeString());
  }

  function courseKey() {
    const route = routeString();
    let match = route.match(/\/learn\/courseWare\/([^/?#]+)/i);
    if (match) return decodeURIComponent(match[1]);
    match = route.match(/\/IcourseInfo\/[^/?#]+\/learn\/([^/?#]+)/i);
    if (match) return decodeURIComponent(match[1]);
    match = route.match(/[?&](?:courseId|teachingCourseId)=([^&#]+)/i);
    if (match) return decodeURIComponent(match[1]);
    return W.location.pathname;
  }

  function currentClassId() {
    try {
      const route = routeString();
      const start = route.indexOf('?');
      if (start >= 0) {
        const fromRoute = new W.URLSearchParams(route.slice(start + 1)).get('classId');
        if (fromRoute) return String(fromRoute);
      }
      return String(new W.URLSearchParams(W.location.search || '').get('classId') || '');
    } catch (_) {
      return '';
    }
  }

  function lectureId() {
    const route = routeString();
    let match = route.match(/\/(?:video|doc|document|assets|testing|homework|questionnaire)\/([^/?#]+)/i);
    if (match) return decodeURIComponent(match[1]);
    match = route.match(/[?&](?:itemId|chapterId|lectureId)=([^&#]+)/i);
    if (match) return decodeURIComponent(match[1]);
    return '';
  }

  /* ------------------------------ 会话与重试计数 ------------------------------ */

  const Session = {
    isStopped() {
      const value = storageGet(KEYS.stopped, '');
      return value === true || value === 1 || value === '1';
    },
    markStopped() {
      storageSet(KEYS.stopped, 1);
    },
    clearStopped() {
      storageRemove(KEYS.stopped);
    },
    pending() {
      const data = storageGet(KEYS.pending, null);
      if (!data || !data.ts) return null;
      if (Date.now() - Number(data.ts) > PENDING_TTL_MS) {
        storageRemove(KEYS.pending);
        return null;
      }
      return data;
    },
    setPending(course) {
      S.lastPendingTouch = Date.now();
      storageSet(KEYS.pending, { ts: S.lastPendingTouch, course: course || courseKey() });
    },
    touchPending(force) {
      const now = Date.now();
      if (!force && now - S.lastPendingTouch < 30000) return;
      const data = storageGet(KEYS.pending, null);
      if (!data || !data.ts) return;
      if (now - Number(data.ts) > PENDING_TTL_MS) {
        storageRemove(KEYS.pending);
        return;
      }
      S.lastPendingTouch = now;
      storageSet(KEYS.pending, { ts: now, course: data.course || courseKey() });
    },
    clearPending() {
      storageRemove(KEYS.pending);
      S.lastPendingTouch = 0;
    }
  };

  function readRetries() {
    const data = storageGet(KEYS.retry, {});
    return data && typeof data === 'object' ? data : {};
  }

  function writeRetries(data) {
    storageSet(KEYS.retry, data);
  }

  function bumpRetryLimit(key, windowMs, limit) {
    if (limit <= 0) return false;
    const now = Date.now();
    const map = readRetries();
    for (const name of Object.keys(map)) {
      if (now - Number(map[name].firstAt || 0) > 24 * 60 * 60 * 1000) delete map[name];
    }
    const entry = map[key];
    if (!entry || now - Number(entry.firstAt || 0) > windowMs) {
      map[key] = { count: 1, firstAt: now, lastAt: now };
      writeRetries(map);
      return true;
    }
    if (Number(entry.count || 0) >= limit) {
      writeRetries(map);
      return false;
    }
    entry.count = Number(entry.count || 0) + 1;
    entry.lastAt = now;
    map[key] = entry;
    writeRetries(map);
    return true;
  }

  /* ------------------------------ 视频弹题题库 ------------------------------ */

  const BANK_VERSION = 1;
  const BANK_MAX_ENTRIES = 1500;

  function bankDecodeText(input, includeAlt) {
    const raw = String(input == null ? '' : input);
    if (!raw) return '';
    const spaced = raw
      .replace(/<br\s*\/?>/gi, ' ')
      .replace(/<\/(p|div|li|h[1-6]|tr|td|th)>/gi, ' ')
      .replace(/<[^>]*>/g, ' ');
    const fallback = () => normText(spaced
      .replace(/&nbsp;/gi, ' ')
      .replace(/&amp;/gi, '&')
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/&quot;/gi, '"')
      .replace(/&#39;/gi, "'"));
    try {
      if (typeof W.DOMParser === 'function') {
        const parsed = new W.DOMParser().parseFromString('<body>' + spaced + '</body>', 'text/html');
        const body = parsed && parsed.body;
        if (body) {
          let text = normText(body.textContent || '');
          if (!text && includeAlt) {
            const alts = $$('img[alt]', body)
              .map((img) => normText(img.getAttribute('alt')))
              .filter(Boolean);
            if (alts.length) text = normText(alts.join(' '));
          }
          return text;
        }
      }
    } catch (_) { /* 忽略 */ }
    return fallback();
  }

  function bankPlainText(input) {
    return bankDecodeText(input, false);
  }

  function bankOptionText(input) {
    const text = bankPlainText(input);
    return normText(text.replace(/^([A-Za-z])\s*[\.、．:：\)\]]\s*/, ''));
  }

  function bankAnswerFlag(option) {
    if (!option || typeof option !== 'object') return false;
    const flag = option.isAnswer !== undefined ? option.isAnswer
      : option.isRight !== undefined ? option.isRight
        : option.isCorrect !== undefined ? option.isCorrect
          : undefined;
    return flag === true || flag === 1 || flag === '1' || String(flag).toLowerCase() === 'true';
  }

  function bankHasAnswer(option) {
    if (!option || typeof option !== 'object') return false;
    return option.isAnswer !== undefined || option.isRight !== undefined || option.isCorrect !== undefined;
  }

  function bankMapType(rawType, options) {
    const text = String(rawType || '').toLowerCase();
    if (/duoxuan|multiple|multi|多选/.test(text)) return 'multiple';
    if (/panduan|judg|true.*false|判断/.test(text)) return 'judgment';
    if (/danxuan|single|radio|单选/.test(text)) return 'single';
    const labels = options.map((option) => String(option.index || '').toUpperCase());
    if (labels.length && labels.every((label) => ['T', 'F', 'TRUE', 'FALSE'].includes(label))) return 'judgment';
    return options.filter((option) => option.isAnswer).length > 1 ? 'multiple' : 'single';
  }

  function bankQuestionKey(title, options) {
    const texts = (options || [])
      .map((option) => normText(option.text !== undefined ? option.text : (option.cleanText || '')))
      .sort();
    return hashString(normText(title) + '|' + texts.length + '|' + texts.join('|'));
  }

  function bankEntryFromQuestion(question, optionList) {
    if (!question || typeof question !== 'object' || !Array.isArray(optionList)) return null;
    const titleSource = question.title !== undefined ? question.title
      : question.questionTitle !== undefined ? question.questionTitle
        : question.stem !== undefined ? question.stem
          : question.questionStem !== undefined ? question.questionStem
            : question.content;
    let title = bankPlainText(titleSource);
    if (!title) title = bankDecodeText(titleSource, true);
    if (!title) return null;

    const options = [];
    optionList.forEach((option, index) => {
      if (!option || typeof option !== 'object') return;
      const raw = option.content !== undefined ? option.content
        : option.title !== undefined ? option.title
          : option.text !== undefined ? option.text
            : option.optionContent !== undefined ? option.optionContent
              : option.name !== undefined ? option.name : '';
      const indexSource = option.index !== undefined ? option.index
        : option.indexName !== undefined ? option.indexName
          : option.optionIndex !== undefined ? option.optionIndex
            : option.label !== undefined ? option.label
              : option.value !== undefined ? option.value : '';
      const label = String(indexSource == null ? '' : indexSource).trim() || String.fromCharCode(65 + index);
      options.push({
        index: label,
        text: bankOptionText(raw),
        isAnswer: bankAnswerFlag(option)
      });
    });
    if (options.length < 2 || !options.some((option) => option.isAnswer)) return null;

    const type = bankMapType(question.type || question.questionType || question.topicType, options);
    const pick = (keys) => {
      for (const key of keys) {
        if (question[key] !== undefined && question[key] !== null && question[key] !== '') return String(question[key]);
      }
      return '';
    };
    return {
      key: bankQuestionKey(title, options),
      title,
      type,
      options,
      questionBankId: pick(['questionBankId', 'questionId', 'bankId']),
      bulletQuestionId: pick(['bulletQuestionId', 'bulletId']),
      itemId: pick(['itemId', 'scormItemId']),
      updatedAt: Date.now()
    };
  }

  const QuestionBank = {
    cache: null,

    load() {
      if (this.cache) return this.cache;
      let bank = null;
      try { bank = storageGet(KEYS.bank, null); } catch (_) { /* 忽略 */ }
      if (!bank || typeof bank !== 'object' || bank.version !== BANK_VERSION
        || !bank.questions || typeof bank.questions !== 'object' || Array.isArray(bank.questions)) {
        bank = { version: BANK_VERSION, questions: {}, updatedAt: Date.now() };
      }
      this.cache = bank;
      return bank;
    },

    persist(bank) {
      this.cache = bank;
      storageSet(KEYS.bank, bank);
    },

    extract(payload) {
      const found = [];
      const seen = new Set();
      let visited = 0;
      const optionKeys = ['questionList', 'topicOptionList', 'optionList', 'options', 'topicList'];
      const isOptionArray = (value) => Array.isArray(value)
        && value.some((item) => bankHasAnswer(item));
      const visit = (value, depth) => {
        if (!value || typeof value !== 'object' || depth > 9 || visited > 20000) return;
        visited++;
        if (Array.isArray(value)) {
          for (const item of value) visit(item, depth + 1);
          return;
        }
        let optionList = null;
        for (const key of optionKeys) {
          if (isOptionArray(value[key])) {
            optionList = value[key];
            break;
          }
        }
        if (optionList) {
          const entry = bankEntryFromQuestion(value, optionList);
          if (entry && !seen.has(entry.key)) {
            seen.add(entry.key);
            found.push(entry);
          }
        }
        for (const [key, child] of Object.entries(value)) {
          if (!child || typeof child !== 'object') continue;
          if (optionList && key === 'questionList') continue;
          if (optionKeys.includes(key) && isOptionArray(child)) continue;
          visit(child, depth + 1);
        }
      };
      visit(payload, 0);
      return found.slice(0, 500);
    },

    ingest(payload) {
      const entries = this.extract(payload);
      if (!entries.length) return Object.assign({ added: 0, updated: 0 }, this.stats());
      const bank = this.load();
      const now = Date.now();
      let added = 0;
      let updated = 0;
      for (const entry of entries) {
        const previous = bank.questions[entry.key];
        if (previous && typeof previous === 'object') {
          bank.questions[entry.key] = Object.assign({}, previous, entry, {
            firstSeenAt: Number(previous.firstSeenAt) || now,
            updatedAt: now
          });
          updated++;
        } else {
          bank.questions[entry.key] = Object.assign({}, entry, { firstSeenAt: now, updatedAt: now });
          added++;
        }
      }
      const keys = Object.keys(bank.questions);
      if (keys.length > BANK_MAX_ENTRIES) {
        keys.sort((a, b) => Number(bank.questions[a].firstSeenAt || 0) - Number(bank.questions[b].firstSeenAt || 0));
        for (const key of keys.slice(BANK_MAX_ENTRIES)) delete bank.questions[key];
      }
      bank.updatedAt = now;
      this.persist(bank);
      return Object.assign({ added, updated }, this.stats());
    },

    lookup(info) {
      if (!info || !Array.isArray(info.options) || !info.options.length) return { selected: [], entry: null, matchedBy: '' };
      const bank = this.load();
      const title = bankPlainText(info.title);
      const current = info.options;
      const currentTexts = current.map((option) => bankPlainText(option.cleanText || option.text));
      const key = bankQuestionKey(title, currentTexts.map((text) => ({ text })));
      const entry = bank.questions[key];
      if (!entry || typeof entry !== 'object' || !Array.isArray(entry.options)) {
        return { selected: [], entry: null, matchedBy: '' };
      }
      if (normText(entry.title) !== title) return { selected: [], entry, matchedBy: '' };
      const entryTexts = entry.options.map((option) => normText(option.text || '')).sort();
      const sortedCurrent = currentTexts.slice().sort();
      if (entryTexts.join('\u0001') !== sortedCurrent.join('\u0001')) {
        return { selected: [], entry, matchedBy: '' };
      }
      const answers = entry.options.filter((option) => option.isAnswer);
      if (!answers.length) return { selected: [], entry, matchedBy: '' };

      const byLabel = new Map();
      for (const option of current) byLabel.set(String(option.value).toUpperCase(), option);
      let labelsOk = true;
      let selected = [];
      for (const answer of answers) {
        const option = byLabel.get(String(answer.index).toUpperCase());
        if (!option) { labelsOk = false; break; }
        const optionText = bankPlainText(option.cleanText || option.text);
        if (answer.text && optionText && answer.text !== optionText) { labelsOk = false; break; }
        selected.push(option);
      }
      if (labelsOk && selected.length === answers.length) {
        return { selected, entry, matchedBy: 'label' };
      }

      const byText = [];
      let textsOk = true;
      for (const answer of answers) {
        const matches = current.filter((option) => {
          const optionText = bankPlainText(option.cleanText || option.text);
          return !!answer.text && optionText === answer.text;
        });
        if (matches.length !== 1) { textsOk = false; break; }
        byText.push(matches[0]);
      }
      if (textsOk && byText.length === answers.length && new Set(byText).size === answers.length) {
        return { selected: byText, entry, matchedBy: 'text' };
      }

      selected = [];
      for (const answer of answers) {
        const option = byLabel.get(String(answer.index).toUpperCase());
        if (option) selected.push(option);
      }
      if (selected.length === answers.length) {
        return { selected, entry, matchedBy: 'label-fallback' };
      }
      return { selected: [], entry, matchedBy: '' };
    },

    stats() {
      const bank = this.load();
      return {
        version: bank.version,
        total: Object.keys(bank.questions).length,
        updatedAt: bank.updatedAt || 0
      };
    }
  };

  /* ------------------------------ 网络监听 ------------------------------ */

  const netState = W.__xinweiShuakeNet || (W.__xinweiShuakeNet = {
    chapters: new Map(),
    progress: new Map(),
    errors: []
  });
  if (!(netState.chapters instanceof Map)) netState.chapters = new Map();
  if (!(netState.progress instanceof Map)) netState.progress = new Map();
  if (!Array.isArray(netState.errors)) netState.errors = [];

  function classifyUrl(rawUrl) {
    const url = String(rawUrl || '');
    let match = url.match(/\/studentLearning\/getSingleChapterData\/([^/?#]+)/i);
    if (match) return { kind: 'chapter', id: decodeURIComponent(match[1]) };
    match = url.match(/\/getShortStudySingleChapterData\/([^/?#]+)/i);
    if (match) return { kind: 'chapter', id: decodeURIComponent(match[1]) };
    if (/[?&]functionCode=queryVideoItemDetail\b/i.test(url)) return { kind: 'v1chapter' };
    if (/[?&]functionCode=sendVideoLearnRecord\b/i.test(url)
      || /\/videoLearnProcessReport\b/i.test(url)
      || /\/learnKnowledgeReport\b/i.test(url)) {
      return { kind: 'progress' };
    }
    return null;
  }

  function extractItemIdFromBody(body) {
    if (!body) return '';
    try {
      if (typeof W.FormData !== 'undefined' && body instanceof W.FormData) {
        return String(body.get('itemId') || body.get('teachingCourseItemId') || body.get('scormItemId') || '');
      }
      if (typeof W.URLSearchParams !== 'undefined' && body instanceof W.URLSearchParams) {
        return String(body.get('itemId') || body.get('teachingCourseItemId') || '');
      }
      if (typeof body === 'string') {
        const text = body.trim();
        if (!text) return '';
        if (text.charAt(0) === '{') {
          try {
            const data = JSON.parse(text);
            return String(data.itemId || data.teachingCourseItemId || (data.data && data.data.itemId) || '');
          } catch (_) { /* 继续按表单解析 */ }
        }
        try {
          const params = new URLSearchParams(text);
          const value = params.get('itemId') || params.get('teachingCourseItemId');
          if (value) return String(value);
        } catch (_) { /* 忽略 */ }
        const match = text.match(/(?:^|&)itemId=([^&]+)/);
        if (match) return decodeURIComponent(match[1]);
        return '';
      }
      if (typeof body === 'object') {
        return String(body.itemId || body.teachingCourseItemId || (body.data && body.data.itemId) || '');
      }
    } catch (_) { /* 忽略 */ }
    return '';
  }

  function extractMessage(json) {
    if (!json || typeof json !== 'object') return '';
    const candidates = [
      json.msg, json.message, json.errMsg, json.errorMsg, json.error, json.returnMsg, json.returnMessage, json.tip,
      json.data && json.data.msg, json.data && json.data.message, json.data && json.data.error,
      json.result && json.result.msg, json.result && json.result.message
    ];
    for (const value of candidates) {
      if (value === undefined || value === null || value === '') continue;
      const text = typeof value === 'object' ? JSON.stringify(value) : String(value);
      const clean = text.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
      if (clean) return clean.slice(0, 300);
    }
    return '';
  }

  function detectResponseError(json, httpStatus) {
    if (!json || typeof json !== 'object') {
      return httpStatus >= 400 ? 'HTTP ' + httpStatus : '';
    }
    const message = extractMessage(json);
    const known = /同一时间仅可学习一门课程|Only one course can be studied at a time|不允许倍速|不支持倍速|禁止倍速|倍速播放.*(?:不允许|不支持|被限制|异常)|学习状态异常|学习进度异常|播放位置不合法|请刷新后继续学习|学习进度上报出错/i;
    if (message && (known.test(message) || MEDIA_ERROR_PATTERN.test(message))) return message;
    if (httpStatus >= 400) return message || ('HTTP ' + httpStatus);
    if (json.success === false) return message || '请求失败';
    // 平台请求拦截器：code 为 '0'、'1'、200 都算成功；returnCode 的成功值为 S0000。
    const code = json.code !== undefined ? json.code : json.errCode;
    if (code !== undefined && code !== null && code !== '') {
      const codeText = String(code).toLowerCase();
      const success = ['0', '1', '200', '000000', '200000', 'success', 'true'];
      if (!success.includes(codeText)) {
        return message || ('错误码 ' + code);
      }
    }
    if (json.returnCode !== undefined && json.returnCode !== null && json.returnCode !== '') {
      if (String(json.returnCode).toLowerCase() !== 's0000') {
        return message || ('错误码 ' + json.returnCode);
      }
    }
    return '';
  }

  function extractProgressData(payload) {
    let status;
    let rate;
    const visit = (value, depth) => {
      if (value === null || value === undefined || depth > 4) return;
      if (typeof value === 'number') {
        if (Number.isFinite(value)) status = Number(value);
        return;
      }
      if (typeof value === 'string') {
        const num = Number(value);
        if (value.trim() !== '' && Number.isFinite(num)) status = num;
        return;
      }
      if (typeof value !== 'object') return;
      if (value instanceof Date) return;
      const complete = value.completeStatus;
      if (complete === '1' || complete === 1 || complete === true) status = 2;
      else if (complete === '0' || complete === 0 || complete === false) {
        if (status === undefined) status = 1;
      }
      if (value.status !== undefined && value.status !== null && Number.isFinite(Number(value.status))) {
        status = Number(value.status);
      }
      if (value.rate !== undefined && value.rate !== null && Number.isFinite(Number(value.rate))) {
        rate = Number(value.rate);
      }
      for (const key of ['learnRecord', 'learnRecordObj', 'learnProcessInfo', 'processInfo', 'result', 'data', 'videoLearnRecord']) {
        if (value[key] && typeof value[key] === 'object') visit(value[key], depth + 1);
      }
    };
    visit(payload, 0);
    const result = {};
    if (Number.isFinite(status)) result.status = status;
    if (Number.isFinite(rate)) result.rate = rate;
    return Object.keys(result).length ? result : null;
  }

  function extractItemIdFromPayload(payload) {
    const seen = new Set();
    const visit = (value, depth) => {
      if (!value || typeof value !== 'object' || depth > 3 || seen.has(value)) return '';
      seen.add(value);
      for (const key of ['itemId', 'teachingCourseItemId', 'scormItemId', 'chapterId']) {
        if (value[key] !== undefined && value[key] !== null && value[key] !== '') return String(value[key]);
      }
      for (const key of ['data', 'learnRecord', 'learnRecordObj', 'result', 'itemObj']) {
        if (value[key] && typeof value[key] === 'object') {
          const found = visit(value[key], depth + 1);
          if (found) return found;
        }
      }
      return '';
    };
    return visit(payload, 0);
  }

  function normalizeChapterData(raw) {
    const root = raw && raw.itemObj ? raw.itemObj : (raw || {});
    const lp = root.learnProcessInfo || root.learnRecordObj || root.learnRecord
      || (root.data && (root.data.learnProcessInfo || root.data.learnRecordObj)) || {};
    const media = root.mediaInfo || root.media || {};
    const completeValue = lp.completeStatus !== undefined ? lp.completeStatus : root.completeStatus;
    const complete = completeValue === '1' || completeValue === 1 || completeValue === true;
    const len = numberOr(media.videoLength !== undefined ? media.videoLength : (root.videoLength !== undefined ? root.videoLength : lp.videoLength), 0);
    const seen = numberOr(
      lp.alreadyViewSeconds !== undefined ? lp.alreadyViewSeconds
        : lp.studyTime !== undefined ? lp.studyTime
          : lp.satisfied !== undefined ? lp.satisfied
            : root.satisfied !== undefined ? root.satisfied : root.studyTime,
      0
    );
    let showPlaybackRate = null;
    const showSource = root.showPlaybackRate !== undefined ? root.showPlaybackRate : media.showPlaybackRate;
    if (showSource !== undefined && showSource !== null) showPlaybackRate = !!showSource;
    const wareSource = media.wareType !== undefined ? media.wareType : root.wareType;
    const ware = wareSource === undefined || wareSource === null ? '' : String(wareSource);
    const statusSource = lp.status !== undefined ? lp.status : root.status;
    const status = statusSource !== undefined && statusSource !== null && Number.isFinite(Number(statusSource))
      ? Number(statusSource) : undefined;
    return {
      complete,
      len: Math.max(0, len),
      seen: Math.max(0, seen),
      showPlaybackRate,
      ware,
      status,
      media: media || {},
      learning: lp || {}
    };
  }

  function resetNetProgressForError(message, url) {
    const now = Date.now();
    const errors = netState.errors;
    const last = errors[errors.length - 1];
    if (last && last.msg === message && now - last.at < 3000) return;
    errors.push({ msg: message, url: String(url || ''), at: now });
    if (errors.length > 12) errors.shift();
  }

  const Net = {
    installed: false,
    install() {
      if (this.installed) return;
      this.installed = true;
      this.patchFetch();
      this.patchXHR();
    },
    patchFetch() {
      const original = W.fetch;
      if (typeof original !== 'function' || original.__xwShuakePatched) return;
      const wrapped = function wrappedFetch(input, init) {
        const url = typeof input === 'string' ? input : (input && input.url) || String(input || '');
        const cls = classifyUrl(url);
        if (!cls) return original.apply(this, arguments);
        let itemIdHint = '';
        try {
          if (init && init.body) itemIdHint = extractItemIdFromBody(init.body);
        } catch (_) { /* 忽略 */ }
        const promise = original.apply(this, arguments);
        try {
          promise.then((response) => {
            if (!response) return;
            try {
              response.clone().text().then((text) => {
                try {
                  handleNetResponse(url, text, response.status, itemIdHint, cls);
                } catch (_) { /* 忽略 */ }
              }).catch(() => {});
            } catch (_) { /* 忽略 */ }
          }).catch(() => {});
        } catch (_) { /* 忽略 */ }
        return promise;
      };
      wrapped.__xwShuakePatched = true;
      W.fetch = wrapped;
    },
    patchXHR() {
      const XHR = W.XMLHttpRequest;
      if (!XHR || !XHR.prototype || XHR.prototype.__xwShuakePatched) return;
      const proto = XHR.prototype;
      const originalOpen = proto.open;
      const originalSend = proto.send;
      const meta = new WeakMap();
      proto.open = function open(method, url) {
        try {
          meta.set(this, { url: String(url || '') });
        } catch (_) { /* 忽略 */ }
        return originalOpen.apply(this, arguments);
      };
      proto.send = function send(body) {
        try {
          const current = meta.get(this) || {};
          const url = current.url || '';
          const cls = classifyUrl(url);
          if (cls) {
            const itemIdHint = extractItemIdFromBody(body);
            this.addEventListener('load', () => {
              try {
                let text = '';
                if (this.responseType === '' || this.responseType === 'text') {
                  text = this.responseText;
                } else if (this.responseType === 'json') {
                  text = JSON.stringify(this.response);
                } else {
                  return;
                }
                handleNetResponse(url, text, this.status, itemIdHint, cls);
              } catch (_) { /* 忽略 */ }
            });
          }
        } catch (_) { /* 忽略 */ }
        return originalSend.apply(this, arguments);
      };
      proto.__xwShuakePatched = true;
    },
    takeErrors() {
      const list = netState.errors.slice();
      netState.errors.length = 0;
      return list;
    },
    clearErrors() {
      netState.errors.length = 0;
    }
  };

  function handleNetResponse(url, text, httpStatus, itemIdHint, cls) {
    let json;
    try {
      json = JSON.parse(text);
    } catch (_) {
      if (cls.kind === 'progress' && httpStatus >= 400) {
        resetNetProgressForError('HTTP ' + httpStatus, url);
      }
      return;
    }
    if (!json || typeof json !== 'object') return;
    const payload = Object.prototype.hasOwnProperty.call(json, 'data') ? json.data : json;

    if (cls.kind === 'chapter' || cls.kind === 'v1chapter') {
      try {
        const bankResult = QuestionBank.ingest(json);
        if (bankResult.added > 0) {
          log('已收录 ' + bankResult.added + ' 道视频弹题到本地题库（共 ' + bankResult.total + ' 道）', 'info');
        }
      } catch (_) { /* 忽略 */ }
    }

    if (cls.kind === 'progress') {
      const error = detectResponseError(json, httpStatus);
      if (error) {
        resetNetProgressForError(error, url);
        return;
      }
      const progress = extractProgressData(payload) || extractProgressData(json);
      if (!progress) return;
      const id = itemIdHint || extractItemIdFromPayload(payload) || extractItemIdFromPayload(json) || lectureId();
      if (!id) return;
      const previous = netState.progress.get(id) || {};
      netState.progress.set(id, Object.assign({}, previous, progress, { at: Date.now() }));
      return;
    }

    if (cls.kind === 'chapter') {
      const root = payload && payload.itemObj ? payload.itemObj : payload;
      if (!root || typeof root !== 'object') return;
      const id = cls.id || itemIdHint || lectureId();
      if (!id) return;
      netState.chapters.set(id, {
        info: normalizeChapterData(root),
        at: Date.now()
      });
      return;
    }

    if (cls.kind === 'v1chapter') {
      const root = (payload && (payload.itemObj || payload)) || json;
      const itemObj = root && root.itemObj ? root.itemObj : root;
      if (!itemObj || typeof itemObj !== 'object') return;
      const id = itemIdHint || extractItemIdFromPayload(payload) || extractItemIdFromPayload(json) || lectureId();
      if (!id) return;
      netState.chapters.set(id, {
        info: normalizeChapterData(itemObj),
        at: Date.now()
      });
    }
  }

  function getChapterInfo(id) {
    const lecture = id || lectureId();
    if (!lecture) return null;
    const record = netState.chapters.get(lecture);
    if (!record) return null;
    const info = Object.assign({}, record.info);
    const progress = netState.progress.get(lecture);
    if (progress) {
      info.progress = progress;
      if (progress.status === 2) info.complete = true;
      if (progress.rate !== undefined && progress.rate >= 100) info.complete = true;
    }
    return info;
  }

  function getChapterProgress(id) {
    const lecture = id || lectureId();
    if (!lecture || !netState.progress.has(lecture)) return null;
    return netState.progress.get(lecture);
  }

  /* ------------------------------ 播放器 ------------------------------ */

  const PLAYER_SELECTOR = '.video-player, .video-js, .video-container-box, .video-container, #videoLayer, .video-layer, .vjs-tech';
  const PLAYER_TARGET_SELECTOR = '.video-js, .video-player, .video-container-box, .video-container, #videoLayer, .video-layer, .vjs-control-bar, .vjs-control';
  const mediaStates = new Map();
  const attachedMedia = new WeakSet();

  function pickMedia() {
    const list = $$('video, audio').filter((el) => el.isConnected && !el.closest('#xinwei-shuake-host'));
    let best = null;
    let bestScore = -Infinity;
    for (const el of list) {
      const inPlayer = !!el.closest(PLAYER_SELECTOR);
      if (!inPlayer) continue;
      const visible = isVisible(el);
      const area = rectArea(el);
      const duration = Number(el.duration);
      const score = (visible ? 1e12 : 0) + (inPlayer ? 1e9 : 0) + area + (Number.isFinite(duration) ? duration : 0);
      if (score > bestScore) {
        bestScore = score;
        best = el;
      }
    }
    return best;
  }

  function snapshotMedia(media) {
    if (!media || mediaStates.has(media)) return;
    try {
      mediaStates.set(media, {
        playbackRate: Number(media.playbackRate),
        muted: !!media.muted,
        volume: Number(media.volume),
        defaultMuted: !!media.defaultMuted
      });
    } catch (_) { /* 忽略 */ }
  }

  function applyMute(media) {
    if (!media) return;
    if (!CFG.mute) return;
    snapshotMedia(media);
    try {
      if (!media.muted) media.muted = true;
      if (Number(media.volume) !== 0) media.volume = 0;
    } catch (_) { /* 忽略 */ }
  }

  function applyMuteSetting(media) {
    if (!media) return;
    if (CFG.mute) {
      applyMute(media);
      return;
    }
    const state = mediaStates.get(media);
    if (!state) return;
    try {
      if (media.muted !== state.muted) media.muted = state.muted;
      if (Number(media.volume) !== state.volume) media.volume = state.volume;
    } catch (_) { /* 忽略 */ }
  }

  function speedPolicy(cur) {
    const target = clamp(Number(CFG.speed), 0.5, 4);
    if (target < 0.999) return { allowed: true, rate: target, reason: 'slow' };
    if (target <= 1.001) return { allowed: true, rate: 1, reason: 'one' };
    if (CFG.forceSpeed) {
      return { allowed: true, rate: target, reason: 'forced' };
    }
    const info = getChapterInfo();
    if (!info) return { allowed: null, rate: 1, reason: 'unknown' };
    const platformAllows = info.showPlaybackRate === true || info.complete === true || !!(cur && cur.isDone);
    if (!platformAllows) return { allowed: false, rate: 1, reason: 'disallowed' };
    return { allowed: true, rate: clamp(target, 0.5, 2), reason: 'allowed' };
  }

  function applySpeed(media) {
    if (!media) return;
    const policy = speedPolicy(S.currentItem);
    S.speedAllowed = policy.allowed;
    S.effectiveSpeed = policy.rate;
    const noticeKey = courseKey() + '|' + policy.reason + '|' + (Number(CFG.speed) > 2.001 && policy.reason === 'allowed' ? 'cap' : '');
    if (policy.reason === 'disallowed' && S.speedNoticeFor !== noticeKey) {
      S.speedNoticeFor = noticeKey;
      log('平台未开放本节倍速，已保持 1× 播放', 'info');
    } else if (policy.reason === 'unknown' && S.speedNoticeFor !== noticeKey) {
      S.speedNoticeFor = noticeKey;
      log('正在读取平台倍速权限，暂以 1× 播放', 'info');
    } else if (policy.reason === 'allowed' && Number(CFG.speed) > 2.001 && S.speedNoticeFor !== noticeKey) {
      S.speedNoticeFor = noticeKey;
      log('平台最高提供 2×，已按 2× 播放', 'info');
    }
    snapshotMedia(media);
    try {
      if (Math.abs(Number(media.playbackRate) - policy.rate) > 0.01) {
        media.playbackRate = policy.rate;
      }
    } catch (_) { /* 忽略 */ }
  }

  function mediaIsEnded(media) {
    if (!media) return false;
    try {
      if (media.ended) return true;
      const duration = Number(media.duration);
      const current = Number(media.currentTime);
      if (!Number.isFinite(duration) || duration <= 0 || !Number.isFinite(current)) return false;
      const tolerance = Math.min(0.35, Math.max(0.05, duration * 0.01));
      if (current < duration - tolerance || current <= 0) return false;
      if (media.paused && current < duration - Math.max(0.02, tolerance * 0.25)) return false;
      return true;
    } catch (_) {
      return false;
    }
  }

  function mediaPercent(media) {
    if (!media) return null;
    try {
      const duration = Number(media.duration);
      const current = Number(media.currentTime);
      if (!Number.isFinite(duration) || duration <= 0 || !Number.isFinite(current)) return null;
      return clamp(current / duration * 100, 0, 100);
    } catch (_) {
      return null;
    }
  }

  function infoPercent(id) {
    const info = getChapterInfo(id);
    if (!info || !info.len || !info.seen) return null;
    return clamp(info.seen / info.len * 100, 0, 100);
  }

  function isNodeDone(cur, id) {
    if (cur && cur.isDone) return true;
    const info = getChapterInfo(id);
    if (info && info.complete) return true;
    const progress = getChapterProgress(id);
    if (progress && (progress.status === 2 || (Number(progress.rate) >= 100))) return true;
    return false;
  }

  function isFullyWatched(media, cur, id) {
    if (!isNodeDone(cur, id)) return false;
    if (media && media.ended) return true;
    const pct = mediaPercent(media);
    const metaPct = infoPercent(id);
    const best = Math.max(pct === null ? -1 : pct, metaPct === null ? -1 : metaPct);
    return best >= TARGET_PCT;
  }

  function resetMediaState() {
    for (const [media, state] of mediaStates) {
      try {
        if (!media || !media.isConnected) continue;
        media.playbackRate = state.playbackRate;
        media.volume = state.volume;
        media.muted = state.muted;
        media.defaultMuted = state.defaultMuted;
      } catch (_) { /* 忽略 */ }
    }
    mediaStates.clear();
  }

  function attachMedia(media) {
    if (!media || attachedMedia.has(media)) return;
    attachedMedia.add(media);
    try {
      media.addEventListener('ended', () => {
        if (!S.running) return;
        if (!S.endedAt) S.endedAt = Date.now();
        scheduleTickSoon();
      });
      media.addEventListener('play', () => {
        if (!S.running) return;
        S.userPaused = false;
        S.awaitingGesture = false;
        applyMute(media);
        applySpeed(media);
        if (!media.ended && S.endedAt) S.endedAt = 0;
      });
      media.addEventListener('playing', () => {
        if (!S.running) return;
        S.userPaused = false;
        applyMute(media);
      });
      media.addEventListener('loadeddata', () => {
        if (!S.running) return;
        applyMute(media);
        applySpeed(media);
        scheduleTickSoon();
      });
      media.addEventListener('pause', () => {
        if (!S.running) return;
        const recent = Date.now() - S.lastPlayerGestureAt < 1500;
        if (recent && !S.quizVisible && !S.modalOpen && !S.reloading && !media.ended && !S.userPaused) {
          S.userPaused = true;
          log('检测到手动暂停，自动续播已暂停；点击播放后继续', 'warn');
        }
        renderStatus();
      });
      media.addEventListener('volumechange', () => {
        if (!S.running) return;
        if (CFG.mute && !media.muted) applyMute(media);
      });
      media.addEventListener('error', () => {
        if (!S.running) return;
        scheduleTickSoon();
      });
    } catch (_) { /* 忽略 */ }
  }

  function resumeMedia(media) {
    if (!media || !S.running) return false;
    if (S.userPaused || S.awaitingGesture || S.quizVisible || S.modalOpen || S.reloading) return false;
    if (!media.paused || media.ended) return false;
    try {
      if (media.readyState === 0) return false;
    } catch (_) { /* 忽略 */ }
    try {
      const promise = media.play();
      if (promise && typeof promise.catch === 'function') {
        promise.catch((error) => {
          if (!S.running) return;
          if (error && error.name === 'NotAllowedError') {
            S.awaitingGesture = true;
            if (!S.awaitingGestureLogged) {
              S.awaitingGestureLogged = true;
              log('浏览器阻止了自动播放，请点击页面或播放器任意位置', 'warn');
            }
            renderStatus();
          }
        });
      }
      return true;
    } catch (error) {
      if (error && error.name === 'NotAllowedError') {
        S.awaitingGesture = true;
        if (!S.awaitingGestureLogged) {
          S.awaitingGestureLogged = true;
          log('浏览器阻止了自动播放，请点击页面或播放器任意位置', 'warn');
        }
      }
    }
    return false;
  }

  /* ------------------------------ 课程目录 ------------------------------ */

  function scoreRows(el) {
    const rows = $$('.section-area, .el-menu-item', el);
    let visible = 0;
    let area = 0;
    for (const row of rows) {
      if (isVisible(row)) {
        visible++;
        area += rectArea(row);
      }
    }
    return { rows, visible, area, score: visible * 1e9 + area };
  }

  function findMenuRoot() {
    const primary = $$('.el-menu-component, .short-distance-elMenu, .course-menu');
    let best = null;
    let bestScore = -1;
    let fallback = null;
    for (const el of primary) {
      const stat = scoreRows(el);
      if (!stat.rows.length) continue;
      if (!fallback) fallback = el;
      if (stat.score > bestScore) {
        bestScore = stat.score;
        best = el;
      }
    }
    if (best) return best;
    const menus = $$('.el-menu').filter((el) => el.querySelector('.lecture-content, .section-content, .el-menu-item-group'));
    for (const el of menus) {
      const stat = scoreRows(el);
      if (!stat.rows.length) continue;
      if (!fallback) fallback = el;
      if (stat.score > bestScore) {
        bestScore = stat.score;
        best = el;
      }
    }
    return best || fallback || DOC;
  }

  function isSubMenuAncestorLocked(el) {
    let node = el;
    let depth = 0;
    while (node && node !== DOC.body && depth < 20) {
      if (node.classList) {
        if (node.classList.contains('disable-menu') || node.classList.contains('is-disabled')) return true;
        if (node.classList.contains('el-sub-menu') || node.classList.contains('el-submenu')) {
          const title = node.querySelector(':scope > .el-sub-menu__title, :scope > .el-submenu__title');
          if (title && title.querySelector('.lock-img')) return true;
        }
      }
      node = node.parentElement;
      depth++;
    }
    return false;
  }

  function isLeafSectionArea(el) {
    const group = el.closest('.el-menu-item-group');
    if (!group) return true;
    return !group.querySelector('.lecture-content, .lecture-title');
  }

  function hasLectureContent(el) {
    return !!(el.querySelector('.lecture-content, .lecture-title, .lecture-icon-type, .lecture-status'));
  }

  function readItem(el, index) {
    const isSection = el.classList && el.classList.contains('section-area');
    if (isSection && !isLeafSectionArea(el)) return null;
    if (!isSection && !hasLectureContent(el)) return null;

    const titleEl = isSection
      ? el.querySelector('.section-title')
      : el.querySelector('.lecture-title, .section-title');
    let title = titleEl ? normText(titleEl.innerText || titleEl.textContent) : '';
    if (!title) {
      const texts = String(el.innerText || '')
        .split('\n')
        .map((line) => normText(line))
        .filter(Boolean);
      title = texts[0] || '';
    }
    if (!title) return null;

    const typeIcon = isSection
      ? el.querySelector('.section-icon-type i')
      : el.querySelector('.lecture-icon-type i, .section-icon-type i');
    let typeClass = '';
    if (typeIcon) typeClass = String(typeIcon.className || '');
    if (!typeClass) {
      const anyIcon = $$('i', el).find((icon) => {
        const name = String(icon.className || '');
        return /(video|audio|doc|text|ppt|pdf|images|image|rar|zip|file)-?icon/i.test(name)
          || /icon-(video|audio|doc|text|assignment|resourse|resource|file)/i.test(name);
      });
      if (anyIcon) typeClass = String(anyIcon.className || '');
    }
    let type = '';
    if (/(^|\s|-)video/i.test(typeClass)) type = 'video';
    else if (/(^|\s|-)audio/i.test(typeClass)) type = 'audio';
    else if (/(^|\s|-)images/i.test(typeClass)) type = 'image';
    else if (/(^|\s|-)rar/i.test(typeClass)) type = 'rar';
    else if (/(^|\s|-)doc/i.test(typeClass)) type = 'doc';
    else if (/(^|\s|-)text/i.test(typeClass)) type = 'text';
    else if (/(^|\s|-)pdf/i.test(typeClass)) type = 'pdf';
    else if (/(^|\s|-)ppt/i.test(typeClass)) type = 'ppt';
    else if (/assignment|homework/i.test(typeClass)) type = 'homework';
    else if (/resourse|resource/i.test(typeClass)) type = 'doc';
    const isMedia = type === 'video' || type === 'audio';
    const isNonMedia = !!type && !isMedia;

    const statusHost = isSection
      ? el.querySelector('.section-status')
      : el.querySelector('.lecture-status, .section-status');
    // 当前学生端只给考核点（assessPoints===1）渲染状态容器；
    // 没有状态容器的 PPT/课件/资料不计入平台考核进度。
    const assessed = !!statusHost;
    const statusIcon = statusHost ? statusHost.querySelector('i') : null;
    const statusRaw = String((statusIcon && statusIcon.className) || (statusHost && statusHost.className) || '');
    let status = 'unknown';
    if (/done-icon|is-done|finished/i.test(statusRaw)) status = 'done';
    else if (/inprogress|in-progress|progressing/i.test(statusRaw)) status = 'progress';
    else if (/unstart|un-start|notstart|not-start/i.test(statusRaw)) status = 'unstart';
    else if (statusHost) {
      const statusText = normText(statusHost.innerText);
      if (/已完成|已学完|完成/.test(statusText)) status = 'done';
      else if (/进行中|学习中|已学习/.test(statusText)) status = 'progress';
      else if (/未开始|未学习|未完成/.test(statusText)) status = 'unstart';
    }

    let progress = null;
    if (statusHost) {
      const progressEl = statusHost.querySelector('.el-progress, [role="progressbar"], [aria-valuenow]');
      if (progressEl) {
        const value = Number(progressEl.getAttribute('aria-valuenow') || progressEl.getAttribute('aria-valuetext'));
        if (Number.isFinite(value)) progress = value;
        else {
          const inner = statusHost.querySelector('.el-progress-bar__inner');
          if (inner) {
            const width = parseFloat(inner.style && inner.style.width);
            if (Number.isFinite(width)) progress = width;
          }
        }
      }
    }
    let isDone = status === 'done' || (progress !== null && progress >= 99.5);
    if (!statusHost && isSection) {
      const group = el.closest('.el-menu-item-group');
      if (group && group.classList.contains('group-menu-active')) {
        // 没有状态图标时，当前激活的分组不代表已完成，不能据此判断完成。
      }
    }

    let active = false;
    if (isSection) {
      const group = el.closest('.el-menu-item-group');
      active = !!(group && group.classList.contains('group-menu-active'));
      if (!active) active = !!el.classList.contains('is-active');
    } else {
      active = !!el.classList.contains('is-active') || !!el.querySelector('.is-active');
    }

    let locked = isSubMenuAncestorLocked(el);
    if (!isSection) {
      if (el.classList.contains('is-disabled') || el.classList.contains('disable-menu')
        || el.getAttribute('aria-disabled') === 'true' || el.hasAttribute('disabled')) locked = true;
    }
    if (el.querySelector('.lock-img')) locked = true;

    const hrefEl = el.querySelector('a[href]');
    const href = hrefEl ? hrefEl.getAttribute('href') || '' : '';
    const ids = [];
    for (const attr of ['data-id', 'data-lecture-id', 'data-lectureid', 'data-resource-id', 'data-chapter-id', 'data-node-id']) {
      const value = el.getAttribute(attr);
      if (value) ids.push(value);
    }
    if (href) {
      const match = href.match(/\/(?:video|assets|testing|homework)\/([^/?#]+)/i);
      if (match) ids.push(match[1]);
    }
    const key = (ids[0] || title) + '|' + (type || 'unknown');

    return {
      el,
      titleEl: titleEl || el,
      index,
      title,
      type: type || 'unknown',
      isMedia,
      isNonMedia,
      assessed,
      status,
      isDone,
      progress,
      active,
      locked,
      href,
      ids,
      key,
      clickEl: titleEl || el
    };
  }

  const Catalog = {
    scan() {
      const root = findMenuRoot();
      S.menuRoot = root;
      const sections = $$('.section-area', root).filter(isLeafSectionArea);
      const lectures = $$('.el-menu-item', root).filter((el) => hasLectureContent(el));
      // 同一份目录里可能同时出现两种叶子：
      // 没有下级节点的 section 是 .section-area，分组下的课时是 .el-menu-item。
      // 两者都必须纳入；带子节点的 section 标题已由 isLeafSectionArea 排除。
      const rows = sections.concat(lectures);
      const seen = new Set();
      const collected = [];
      for (const el of rows) {
        if (seen.has(el)) continue;
        seen.add(el);
        collected.push(el);
      }
      collected.sort((a, b) => {
        if (a === b) return 0;
        try {
          const pos = a.compareDocumentPosition(b);
          if (pos & 4) return -1;
          if (pos & 2) return 1;
        } catch (_) { /* 忽略 */ }
        return 0;
      });
      const items = [];
      for (const el of collected) {
        const item = readItem(el, items.length);
        if (item) items.push(item);
      }
      return items;
    },

    currentIndex(items) {
      const routeId = lectureId();
      if (routeId) {
        const matched = items.find((item) => item.ids.some((id) => String(id).toLowerCase() === routeId.toLowerCase())
          || (item.href && item.href.includes(routeId)));
        if (matched) return matched.index;
      }
      const active = items.filter((item) => item.active);
      if (active.length === 1) return active[0].index;
      if (active.length > 1) {
        const visible = active.filter((item) => isVisible(item.el));
        return (visible[0] || active[0]).index;
      }
      return -1;
    },

    pickNext(items, currentIndex) {
      if (!items.length) return null;
      const now = Date.now();
      const eligible = (item) => {
        if (currentIndex >= 0 && item.index === currentIndex) return false;
        if (CFG.skipDone && item.isDone) return false;
        if (item.type === 'homework') return false;
        if (CFG.skipNonMedia && item.isNonMedia
          && !(CFG.completeAssessedDocs && item.assessed)) return false;
        if (item.locked) return false;
        if (isItemMediaSkipped(item)) return false;
        const failedAt = S.navFailures.get(item.key);
        if (failedAt && now - failedAt < 10 * 60 * 1000) return false;
        return true;
      };
      const start = currentIndex >= 0 ? currentIndex + 1 : 0;
      const legacy = isLegacyCourse();
      for (let step = 0; step < items.length; step++) {
        const position = start + step;
        // 旧版 v1 目录没有逐节点完成标记，使用不回头的方式避免在最后一节点反复循环。
        if (legacy && position >= items.length) break;
        const item = items[position % items.length];
        if (eligible(item)) return item;
      }
      return null;
    },

    explainNoNext(items, currentIndex) {
      if (!items.length) return { kind: 'empty', text: '未识别到课程目录' };
      const skippedItems = items.filter((item) => isItemMediaSkipped(item));
      const unfinished = items.filter((item) => !item.isDone && !isItemMediaSkipped(item));
      if (!unfinished.length) {
        return {
          kind: 'complete',
          text: skippedItems.length
            ? '本课程节点均已完成（另有 ' + skippedItems.length + ' 个媒体资源异常节点已跳过）'
            : '本课程节点均已完成，刷课结束'
        };
      }
      const remaining = unfinished.filter((item) => item.index !== currentIndex);
      if (remaining.length && remaining.every((item) => item.locked)) {
        return { kind: 'locked', text: '剩余节点尚未解锁，刷课结束' };
      }
      if (remaining.length && CFG.skipNonMedia && remaining.every((item) => item.isNonMedia || item.locked)) {
        return { kind: 'nonmedia', text: '剩余节点均为非视频内容（已按设置跳过）' };
      }
      const now = Date.now();
      if (remaining.length && remaining.every((item) => {
        const failedAt = S.navFailures.get(item.key);
        return failedAt && now - failedAt < 10 * 60 * 1000;
      })) {
        return { kind: 'failed', text: '剩余节点多次切换失败，刷课结束' };
      }
      return { kind: 'none', text: '没有可自动切换的下一节点，已停止' };
    },

    async reveal(el) {
      if (!el) return;
      const chain = [];
      let node = el.parentElement;
      let depth = 0;
      while (node && node !== DOC.body && depth < 25) {
        if (node.classList && (node.classList.contains('el-sub-menu') || node.classList.contains('el-submenu'))) {
          chain.push(node);
        }
        node = node.parentElement;
        depth++;
      }
      for (let i = chain.length - 1; i >= 0; i--) {
        const sub = chain[i];
        if (sub.classList.contains('is-opened')) continue;
        const title = sub.querySelector(':scope > .el-sub-menu__title, :scope > .el-submenu__title');
        if (!title) continue;
        await humanClick(title);
        await sleep(220);
      }
      try {
        el.scrollIntoView({ block: 'center', inline: 'nearest' });
      } catch (_) { /* 忽略 */ }
      await sleep(40);
    }
  };

  /* ------------------------------ 弹窗、提示与下一节点 ------------------------------ */

  function findQuizDialog() {
    const candidates = $$('.popup-topic-dialog, .popup-question').filter(isVisible);
    for (const el of candidates) {
      if (el.closest('#xinwei-shuake-host')) continue;
      const hasContent = !!el.querySelector('.question-list, .question-option, .el-radio, .el-checkbox, .dialog-footer, .question-answer');
      const text = normText(el.innerText);
      if (hasContent || /弹题|随堂|请回答|单选题|多选题|判断题/.test(text)) return el;
    }
    return null;
  }

  function findQuizSubmitButton(dialog) {
    if (!dialog) return null;
    const buttons = $$('.dialog-footer button, .dialog-footer .el-button, .el-dialog__footer .el-button--primary, .el-dialog__footer button', dialog);
    for (const button of buttons) {
      if (!isVisible(button)) continue;
      const text = normText(button.innerText || button.textContent);
      if (/提交|submit/i.test(text) || button.classList.contains('el-button--primary')) return button;
    }
    return null;
  }

  function findQuizCloseButton(dialog) {
    if (!dialog) return null;
    const buttons = $$('.dialog-header .icon-close, .dialog-header [class*="icon-close"], .el-dialog__header [class*="icon-close"]', dialog);
    return buttons.find(isVisible) || null;
  }

  function readPopupQuestion(root) {
    if (!root) return null;
    const dialog = (root.closest && (root.closest('.popup-topic-dialog') || root.closest('.el-dialog'))) || root;
    const body = dialog.querySelector('.popup-question') || root;
    if (!body) return null;

    const typeEl = body.querySelector('.question-type');
    const typeClass = String(typeEl ? typeEl.className : '');
    const typeText = normText(typeEl ? typeEl.innerText : '');
    let type = '';
    if (/single-choice/i.test(typeClass)) type = 'single';
    else if (/multiple-choice/i.test(typeClass)) type = 'multiple';
    else if (/judgment/i.test(typeClass)) type = 'judgment';
    if (!type) {
      if (/多选|多项选择|multiple/i.test(typeText)) type = 'multiple';
      else if (/判断|judgment/i.test(typeText)) type = 'judgment';
      else if (/单选|单项选择|single/i.test(typeText)) type = 'single';
    }

    let titleEl = body.querySelector(
      '.question-stem-header p, .uestion-stem-content p, .question-stem-content p'
    );
    if (!titleEl) {
      titleEl = body.querySelector(
        '.question-stem-header .uestion-stem-content, .question-stem-header .question-stem-content'
      );
    }
    let title = normText(titleEl ? titleEl.innerText : '');
    if (!title && titleEl) title = normText(titleEl.textContent);
    if (!title) {
      const header = body.querySelector('.question-stem-header');
      if (header) title = normText(String(header.innerText || '').replace(typeText, ''));
    }
    if (!title) {
      const alts = $$('img[alt]', body).map((img) => normText(img.getAttribute('alt'))).filter(Boolean).join(' ');
      if (alts) title = alts;
    }
    if (!title) return null;

    const labelSet = new Set();
    for (const label of $$('.question-option .option-item, .question-option-box .option-item', body)) labelSet.add(label);
    if (!labelSet.size) {
      for (const label of $$('.el-radio, .el-checkbox', body)) labelSet.add(label);
    }
    const labels = Array.from(labelSet).filter(isVisible);
    if (labels.length < 2) return null;

    const options = labels.map((label, index) => {
      const input = label.querySelector('input[type="radio"], input[type="checkbox"]');
      const rawValue = input ? String(input.value || '').trim() : '';
      let value = rawValue && rawValue !== 'on' ? rawValue : '';
      const contentEl = label.querySelector('.option-content, .radio-content, .el-radio__label, .el-checkbox__label');
      let text = normText(contentEl ? contentEl.innerText : label.innerText);
      if (!text) text = normText(label.textContent);
      const leading = (text.match(/^([A-Za-z])(?:[\s\.、:：\)\]]|$)/) || [])[1] || '';
      if (!value) {
        if (type === 'judgment') {
          const indexEl = label.querySelector('.radio-index');
          const indexText = normText(indexEl ? indexEl.innerText : '');
          if (/^T/i.test(indexText) || /^T/i.test(text)) value = 'T';
          else if (/^F/i.test(indexText) || /^F/i.test(text)) value = 'F';
        }
        if (!value && /^[A-Za-z]$/.test(leading)) value = leading.toUpperCase();
        if (!value) value = String.fromCharCode(65 + index);
      }
      if (!type) {
        if (input && input.type === 'checkbox') type = 'multiple';
        else if (/true|false|正确|错误/i.test(text)) type = 'judgment';
        else type = 'single';
      }
      const cleanText = normText(text.replace(/^([A-Za-z])(?:[\s\.、:：\)\]]+|$)/, ''));
      return {
        el: label,
        input,
        value,
        valueUpper: String(value).toUpperCase(),
        text,
        cleanText: cleanText || text
      };
    });

    const submit = findQuizSubmitButton(dialog);
    const close = findQuizCloseButton(dialog);
    return {
      dialog,
      body,
      type: type || 'single',
      title,
      options,
      submit,
      close,
      answered: !!close,
      key: hashString(type + '|' + title + '|' + options.map((option) => option.value + ':' + option.text).join('|'))
    };
  }

  function gmRequest(options) {
    return new Promise((resolve, reject) => {
      const method = options.method || 'GET';
      const headers = options.headers || {};
      const timeout = Number(options.timeout) || 20000;
      if (typeof GM_xmlhttpRequest === 'function') {
        let settled = false;
        const done = (fn, value) => {
          if (settled) return;
          settled = true;
          fn(value);
        };
        try {
          GM_xmlhttpRequest({
            method,
            url: options.url,
            headers,
            data: options.data,
            timeout,
            onload: (response) => done(resolve, { status: Number(response.status) || 0, text: response.responseText || '' }),
            onerror: () => done(reject, new Error('网络请求失败')),
            ontimeout: () => done(reject, new Error('请求超时'))
          });
        } catch (error) {
          reject(error);
        }
        return;
      }
      try {
        const controller = typeof W.AbortController === 'function' ? new W.AbortController() : null;
        const timer = setTimeout(() => {
          try { if (controller) controller.abort(); } catch (_) { /* 忽略 */ }
        }, timeout);
        W.fetch(options.url, {
          method,
          headers,
          body: options.data,
          credentials: 'omit',
          signal: controller ? controller.signal : undefined
        }).then((response) => response.text().then((text) => {
          clearTimeout(timer);
          resolve({ status: response.status, text });
        })).catch((error) => {
          clearTimeout(timer);
          reject(error);
        });
      } catch (error) {
        reject(error);
      }
    });
  }

  function buildQuizPrompt(info) {
    const typeNames = { single: '单选题', multiple: '多选题', judgment: '判断题' };
    const lines = [
      '请根据题目和选项作答下面的视频弹题。',
      '题型：' + (typeNames[info.type] || info.type),
      '题目：' + info.title,
      '选项：'
    ];
    for (const option of info.options) lines.push('[' + option.value + '] ' + option.cleanText);
    if (info.type === 'multiple') {
      lines.push('请只返回一个 JSON 对象，格式为 {"answer":["选项值1","选项值2"]}，answer 必须是给定选项值组成的数组。');
    } else {
      lines.push('请只返回一个 JSON 对象，格式为 {"answer":"选项值"}，answer 必须是给定的一个选项值。');
    }
    lines.push('只能从给定选项值中选择，不要输出解释、Markdown 或代码块。');
    return lines.join('\n');
  }

  async function callAi(prompt) {
    if (!CFG.aiKey) throw new Error('未配置 AI API Key');
    const url = String(CFG.aiUrl || '').trim();
    if (!/^https?:\/\//i.test(url)) throw new Error('AI 接口地址无效');
    const body = {
      model: CFG.aiModel || DEFAULTS.aiModel,
      temperature: 0,
      stream: false,
      messages: [
        { role: 'system', content: '你是严谨的答题助手。只输出一个 JSON 对象，不要输出解释、Markdown 或代码块标记。' },
        { role: 'user', content: prompt }
      ]
    };
    const response = await gmRequest({
      url,
      method: 'POST',
      data: JSON.stringify(body),
      timeout: 25000,
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + CFG.aiKey
      }
    });
    if (response.status < 200 || response.status >= 300) throw new Error('AI 接口 HTTP ' + response.status);
    let json;
    try {
      json = JSON.parse(response.text);
    } catch (_) {
      throw new Error('AI 接口返回的不是 JSON');
    }
    if (json && json.error) {
      throw new Error('AI 接口错误：' + (json.error.message || JSON.stringify(json.error)));
    }
    const content = json && json.choices && json.choices[0] && json.choices[0].message
      ? json.choices[0].message.content
      : (json && (json.output_text || json.content || json.text));
    if (!content) throw new Error('AI 接口未返回内容');
    return String(content);
  }

  function parseAiAnswer(text) {
    let value = String(text == null ? '' : text).trim();
    if (!value) return null;
    value = value.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
    const tryParse = (input) => {
      try {
        return { ok: true, value: JSON.parse(input) };
      } catch (_) {
        return { ok: false };
      }
    };
    let parsed = tryParse(value);
    if (parsed.ok) return parsed.value;
    const objectMatch = value.match(/\{[\s\S]*\}/);
    if (objectMatch) {
      parsed = tryParse(objectMatch[0]);
      if (parsed.ok) return parsed.value;
    }
    const arrayMatch = value.match(/\[[\s\S]*\]/);
    if (arrayMatch) {
      parsed = tryParse(arrayMatch[0]);
      if (parsed.ok) return parsed.value;
    }
    return value;
  }

  function extractAiAnswerValue(payload) {
    let value = payload;
    for (let i = 0; i < 3; i++) {
      if (!value || typeof value !== 'object' || Array.isArray(value)) break;
      let next;
      for (const key of ['answer', 'answers', 'result', '答案', '选项', 'choice', 'value']) {
        if (value[key] !== undefined && value[key] !== null) {
          next = value[key];
          break;
        }
      }
      if (next === undefined) break;
      value = next;
    }
    return value;
  }

  function resolveQuizSelection(info, payload) {
    const options = info.options || [];
    if (!options.length) return [];
    const raw = extractAiAnswerValue(payload);

    const optionByValue = (token) => {
      const upper = String(token == null ? '' : token).trim().toUpperCase();
      if (!upper) return null;
      return options.find((option) => String(option.value).toUpperCase() === upper) || null;
    };
    const byText = (token) => {
      const text = normText(token).toLowerCase();
      if (!text) return null;
      const matches = options.filter((option) => {
        const optionText = normText(option.cleanText || option.text).toLowerCase();
        if (!optionText) return false;
        if (optionText === text) return true;
        if (text.length >= 2 && optionText.includes(text)) return true;
        if (optionText.length >= 2 && text.includes(optionText)) return true;
        return false;
      });
      return matches.length === 1 ? matches[0] : null;
    };
    const judgmentOption = (token) => {
      const text = normText(token).toLowerCase();
      if (!text) return null;
      const trueWords = ['正确', '对', '是', '真', 'true', 't', '√', 'yes', 'y'];
      const falseWords = ['错误', '错', '否', '假', 'false', 'f', '×', 'x', 'no', 'n'];
      const group = trueWords.includes(text) ? trueWords : falseWords.includes(text) ? falseWords : null;
      if (!group) return null;
      const matches = options.filter((option) => {
        const value = String(option.value).toLowerCase();
        const optionText = String(option.cleanText || option.text || '').toLowerCase();
        return group.includes(value) || group.some((word) => optionText === word || optionText.startsWith(word + ' ') || optionText.startsWith(word + '.'));
      });
      return matches.length === 1 ? matches[0] : null;
    };
    const patternOption = (token) => {
      const text = String(token == null ? '' : token);
      const matches = [
        text.match(/(?:答案|correct\s*answer|answer|选(?:择)?)\s*(?:是|为|is|:)?\s*([A-Za-z])\b/i),
        text.match(/(?:^|[\s：:])([A-Za-z])\s*(?:为|是|正确|正确选项|is\s+correct|is\s+the\s+answer)/i)
      ].filter(Boolean);
      for (const match of matches) {
        const option = optionByValue(match[1]);
        if (option) return option;
      }
      return null;
    };
    const resolveToken = (token) => {
      if (token === undefined || token === null) return null;
      if (typeof token !== 'string') {
        const extracted = extractAiAnswerValue(token);
        if (extracted !== token) return resolveToken(extracted);
        token = String(token);
      }
      const rawText = token.trim();
      if (!rawText) return null;
      let direct = optionByValue(rawText);
      if (direct) return direct;
      const cleaned = rawText.replace(/^[\s"'“”‘’]+|[\s"'“”‘’]+$/g, '');
      direct = optionByValue(cleaned);
      if (direct) return direct;
      const pattern = patternOption(cleaned);
      if (pattern) return pattern;
      const textMatch = byText(cleaned);
      if (textMatch) return textMatch;
      if (info.type === 'judgment') {
        const judgment = judgmentOption(cleaned);
        if (judgment) return judgment;
      }
      const leading = cleaned.match(/^([A-Za-z])(?=$|[\s\.、:：\)\]])/);
      if (leading) {
        const option = optionByValue(leading[1]);
        if (option) return option;
      }
      const found = [];
      for (const option of options) {
        const value = String(option.value);
        if (!/^[A-Za-z]$/.test(value)) continue;
        const regex = new RegExp('(^|[^A-Za-z])' + value + '([^A-Za-z]|$)', 'i');
        if (regex.test(cleaned)) found.push(option);
      }
      if (found.length === 1) return found[0];
      if (found.length > 1 && info.type !== 'multiple') return found[found.length - 1];
      return null;
    };

    if (info.type === 'multiple') {
      let tokens;
      if (Array.isArray(raw)) {
        tokens = raw.slice();
      } else if (raw && typeof raw === 'object') {
        tokens = [String(extractAiAnswerValue(raw))];
      } else {
        tokens = String(raw == null ? '' : raw).split(/[,，;；、\s]+/).filter(Boolean);
      }
      const expanded = [];
      for (const token of tokens) {
        const text = String(token).trim();
        if (!text) continue;
        if (/^[A-Za-z]{2,}$/.test(text) && !optionByValue(text)) {
          expanded.push(...text.split(''));
        } else {
          expanded.push(text);
        }
      }
      const picked = [];
      for (const token of expanded) {
        const option = resolveToken(token);
        if (option && !picked.includes(option)) picked.push(option);
      }
      if (!picked.length) {
        const source = String(raw == null ? '' : raw);
        for (const option of options) {
          const value = String(option.value);
          if (!/^[A-Za-z]$/.test(value)) continue;
          const regex = new RegExp('(^|[^A-Za-z])' + value + '([^A-Za-z]|$)', 'i');
          if (regex.test(source) && !picked.includes(option)) picked.push(option);
        }
      }
      return picked;
    }

    if (Array.isArray(raw)) {
      const picked = raw.map(resolveToken).filter(Boolean);
      return picked.length === 1 ? picked : [];
    }
    const option = resolveToken(raw);
    return option ? [option] : [];
  }

  async function solveVideoQuiz(info, seq) {
    const token = S.token;
    const alive = () => S.running && S.token === token && S.quizSolveSeq === seq && info.dialog && info.dialog.isConnected;
    try {
      if (!alive()) return false;
      if (info.answered) {
        const close = findQuizCloseButton(info.dialog) || info.close;
        if (!close) throw new Error('已作答但找不到关闭按钮');
        await humanClick(close);
        S.quizCompletedKey = info.key;
        log('视频弹题已有答案，已关闭弹题继续播放', 'info');
        return true;
      }

      let source = 'ai';
      let selected = [];
      const fromBank = QuestionBank.lookup(info);
      if (fromBank.selected.length) {
        source = 'bank';
        selected = fromBank.selected;
      } else {
        if (!CFG.aiKey) throw new Error('本地题库未命中，且未配置 AI API Key');
        const content = await callAi(buildQuizPrompt(info));
        if (!alive()) return false;
        const payload = parseAiAnswer(content);
        selected = resolveQuizSelection(info, payload);
        if (!selected.length) throw new Error('无法确定弹题选项');
      }
      if (!alive()) return false;
      if (info.type !== 'multiple' && selected.length !== 1) throw new Error('无法确定唯一选项');

      const chosen = new Set(selected.map((option) => option.valueUpper));
      for (const option of info.options) {
        if (!alive()) return false;
        const shouldSelect = chosen.has(option.valueUpper);
        if (info.type === 'multiple') {
          if (option.input) {
            if (shouldSelect && !option.input.checked) await humanClick(option.el);
            else if (!shouldSelect && option.input.checked) await humanClick(option.el);
          } else if (shouldSelect) {
            await humanClick(option.el);
          }
        } else if (shouldSelect) {
          await humanClick(option.el);
        }
        await sleep(70);
      }
      if (!alive()) return false;

      for (const option of selected) {
        if (option.input && !option.input.checked) {
          try { option.input.click(); } catch (_) { /* 忽略 */ }
          await sleep(50);
          if (!alive()) return false;
        }
      }

      const submit = findQuizSubmitButton(info.dialog) || info.submit;
      if (!submit) throw new Error('找不到提交按钮');
      const deadline = Date.now() + 3000;
      let ready = false;
      while (Date.now() < deadline) {
        if (!alive()) return false;
        const current = findQuizSubmitButton(info.dialog) || submit;
        if (current && !current.disabled && !current.classList.contains('is-disabled')) {
          ready = true;
          break;
        }
        await sleep(100);
      }
      if (!ready) throw new Error('提交按钮未启用');
      await humanClick(findQuizSubmitButton(info.dialog) || submit);

      let close = null;
      const closeDeadline = Date.now() + 15000;
      while (Date.now() < closeDeadline) {
        if (!alive()) return false;
        close = findQuizCloseButton(info.dialog);
        if (close) break;
        await sleep(150);
      }
      if (!close) throw new Error('提交后未出现关闭按钮，可能提交失败');
      await humanClick(close);
      S.quizCompletedKey = info.key;
      log((source === 'bank' ? '视频弹题已用本地题库作答：' : '视频弹题已用 AI 作答：')
        + selected.map((option) => option.value).join(',') + '，已关闭弹题继续播放', 'ok');
      return true;
    } catch (error) {
      if (alive()) {
        S.quizFailedKey = info.key;
        log('自动作答弹题失败：' + (error && error.message ? error.message : error) + '；请手动作答', 'warn');
      }
      return false;
    }
  }

  function findBlockingDialogs() {
    return $$('.el-dialog, .el-message-box').filter((el) => {
      if (!isVisible(el)) return false;
      if (el.classList.contains('popup-topic-dialog') || el.closest('.popup-topic-dialog, .popup-question')) return false;
      if (el.closest('#xinwei-shuake-host')) return false;
      return true;
    });
  }

  function findBlockingDialog() {
    const list = findBlockingDialogs();
    return list[0] || null;
  }

  function findOverlayNextButton() {
    const selectors = [
      '.watch-next-chapter .button-box .right',
      '.watch-next-chapter > div > .right',
      '.watch-next-chapter .right',
      '#videoLayer .button-box .right',
      '.watch-next-chapter .button-box > .right > div'
    ];
    for (const selector of selectors) {
      for (const el of $$(selector)) {
        if (isVisible(el) && !el.closest('.xw-panel')) return el;
      }
    }
    const textTargets = $$('#videoLayer, .video-layer, .watch-next-chapter');
    for (const box of textTargets) {
      if (!isVisible(box)) continue;
      for (const el of $$('button, .right, [role="button"], a, .el-button', box)) {
        if (!isVisible(el) || el.disabled || el.classList.contains('is-disabled')) continue;
        const text = normText(el.innerText || el.textContent);
        if (/^(观看下一章节|下一章节|下一节)$/.test(text)) return el;
      }
    }
    return null;
  }

  function findContinueButtonInDialogs() {
    const dialogs = findBlockingDialogs();
    for (const dialog of dialogs) {
      const buttons = $$('button, .el-button, [role="button"], a', dialog);
      for (const button of buttons) {
        if (!isVisible(button) || button.disabled || button.classList.contains('is-disabled')) continue;
        const text = normText(button.innerText || button.textContent);
        if (!text) continue;
        if (/(继续学习|继续播放|观看下一章节|下一章节|下一节|continue\s*learn|continue\s*play|watch\s*next|next\s*(?:chapter|section))/i.test(text)
          && !/(取消|返回|关闭|cancel|back|close)/i.test(text)) {
          return button;
        }
      }
    }
    return null;
  }

  function scanDomAlerts() {
    const containers = $$('.video-player, .video-js, .el-message, .el-message-box, .el-notification, .el-alert, .el-dialog');
    const pattern = /(同一时间仅可学习一门课程|Only one course can be studied at a time|当前视频不允许倍速播放|不允许倍速播放|不支持倍速播放|学习状态异常|学习进度异常|播放位置不合法|请刷新后继续学习|学习进度上报出错|检测到当前网络环境较差)/;
    const found = [];
    const seen = new Set();
    for (const container of containers) {
      if (!isVisible(container)) continue;
      let text = '';
      try {
        text = container.innerText || '';
      } catch (_) { /* 忽略 */ }
      if (!text) continue;
      const match = text.match(pattern) || text.match(MEDIA_ERROR_PATTERN);
      const message = match ? (match[1] || match[0]) : '';
      if (message && !seen.has(message)) {
        seen.add(message);
        found.push(message);
      }
    }
    return found;
  }

  function scheduleTickSoon() {
    if (!S.running) return;
    setTimeout(() => {
      if (S.running) tick();
    }, 80);
  }

  /* ------------------------------ 页面状态与流程 ------------------------------ */

  function resetNodeRuntime() {
    S.endedAt = 0;
    S.lastTime = -1;
    S.lastTimeAt = 0;
    S.stallRetries = 0;
    S.mediaSince = 0;
    S.mediaProblemSince = 0;
    S.nonMediaSince = 0;
    S.nonMediaReadyAt = 0;
    S.navLockUntil = 0;
    S.advanceBlockedUntil = 0;
    S.userPaused = false;
    S.awaitingGesture = false;
    S.awaitingGestureLogged = false;
    S.quizVisible = false;
    S.quizSolving = false;
    S.quizKey = '';
    S.quizFailedKey = '';
    S.quizCompletedKey = '';
    S.quizSolveSeq++;
    S.modalOpen = false;
    S.progressPct = null;
    S.effectiveSpeed = 1;
    S.speedAllowed = null;
  }

  function onUrlChange(newRoute) {
    if (newRoute === S.route) return;
    S.route = newRoute;
    S.routeEnteredAt = Date.now();
    S.itemKey = '';
    S.switchingCourse = false;
    if (S.running) {
      resetNodeRuntime();
      S.currentItem = null;
      S.currentIndex = -1;
      S.items = [];
      Session.touchPending(true);
    }
  }

  function reloadFor(reason, kind) {
    if (!S.running) return false;
    if (S.reloading) return true;
    const type = kind || 'node';
    const mediaRetry = type === 'media';
    const key = type === 'alert'
      ? 'alert|' + courseKey()
      : (mediaRetry ? 'media' : 'node') + '|' + courseKey() + '|' + (lectureId() || hashString(routeString()));
    const windowMs = type === 'alert' ? ALERT_WINDOW_MS : NODE_RETRY_WINDOW_MS;
    const limit = type === 'alert' ? ALERT_LIMIT : Number(CFG.maxReload);
    if (!bumpRetryLimit(key, windowMs, limit)) {
      if (mediaRetry && CFG.skipBrokenMedia && CFG.autoNext) {
        skipBrokenMediaNode(reason);
        return true;
      }
      stop('刷新重试已达上限：' + reason, { kind: 'error' });
      return true;
    }
    S.reloading = true;
    const token = S.token;
    Session.touchPending(true);
    const message = reason + '，即将刷新页面续跑';
    log(message, 'warn');
    setStatus('wait', '正在刷新重试…');
    saveRuntimeSnapshot(true);
    setTimeout(() => {
      if (S.running && S.token === token) {
        try {
          W.location.reload();
        } catch (_) { /* 忽略 */ }
      }
    }, 1500);
    return true;
  }

  function handlePlatformMessage(message, source) {
    const text = clip(message || '平台异常', 180);
    const now = Date.now();
    if (!text) return false;
    if (text === S.lastAlertMsg && now - S.lastAlertAt < 15000) return false;
    S.lastAlertMsg = text;
    S.lastAlertAt = now;

    if (/同一时间仅可学习一门课程|Only one course can be studied at a time/i.test(text)) {
      log('平台提示：' + text, 'error');
      stop('平台提示同一时间只能学习一门课程', { kind: 'error' });
      return true;
    }
    if (/不允许倍速|不支持倍速|禁止倍速|倍速播放.*(?:不允许|不支持|被限制|异常)/i.test(text)) {
      if (Number(CFG.speed) !== 1) {
        CFG.speed = 1;
        saveCfg();
        log('平台拒绝倍速播放，已回退 1× 并刷新恢复', 'warn');
      } else {
        log('平台提示：' + text, 'warn');
      }
      return reloadFor('平台不允许倍速播放', 'alert');
    }
    if (MEDIA_ERROR_PATTERN.test(text)) {
      log('平台提示：' + text, 'warn');
      return reloadFor('平台提示：' + text, 'media');
    }
    if (/学习状态异常|学习进度异常|播放位置不合法|请刷新后继续学习|学习进度上报出错/i.test(text)) {
      log('平台提示：' + text, 'warn');
      return reloadFor('平台提示：' + text, 'alert');
    }
    if (/检测到当前网络环境较差/.test(text)) {
      log('平台提示：' + text, 'warn');
      return false;
    }
    if (source === 'network') {
      log('学习上报异常：' + text, 'warn');
      return reloadFor('学习上报异常：' + text, 'alert');
    }
    return false;
  }

  function processPlatformMessages() {
    if (S.reloading) return true;
    const errors = Net.takeErrors();
    for (const item of errors) {
      if (handlePlatformMessage(item.msg, 'network')) return true;
    }
    const domAlerts = scanDomAlerts();
    for (const message of domAlerts) {
      if (handlePlatformMessage(message, 'dom')) return true;
    }
    return false;
  }

  function findContinueOrOverlayButton(modalOpen) {
    if (modalOpen) return findContinueButtonInDialogs();
    const overlay = findOverlayNextButton();
    if (overlay) return overlay;
    return findContinueButtonInDialogs();
  }

  function waitForNavigation(beforeRoute, beforeIndex, timeout, token) {
    return new Promise((resolve) => {
      const start = Date.now();
      const timer = setInterval(() => {
        if (!S.running || S.token !== token) {
          clearInterval(timer);
          resolve(false);
          return;
        }
        let changed = routeString() !== beforeRoute;
        if (!changed) {
          try {
            changed = Catalog.currentIndex(Catalog.scan()) !== beforeIndex;
          } catch (_) { /* 忽略 */ }
        }
        if (changed) {
          clearInterval(timer);
          resolve(true);
          return;
        }
        if (Date.now() - start >= timeout) {
          clearInterval(timer);
          resolve(false);
        }
      }, 250);
    });
  }

  function navigateTo(item, reason) {
    if (!S.running || !item) return false;
    if (Date.now() < S.navLockUntil) return false;
    S.navLockUntil = Date.now() + 6000;
    const token = S.token;
    const beforeRoute = routeString();
    const beforeIndex = S.currentIndex;
    (async () => {
      try {
        await Catalog.reveal(item.el);
        if (!S.running || S.token !== token) return;
        await humanClick(item.el);
        let changed = await waitForNavigation(beforeRoute, beforeIndex, 2000, token);
        if (!changed && S.running && S.token === token && item.clickEl && item.clickEl !== item.el) {
          await humanClick(item.clickEl);
          changed = await waitForNavigation(beforeRoute, beforeIndex, 2000, token);
        }
        if (!S.running || S.token !== token) return;
        if (changed) {
          S.navFailures.delete(item.key);
          log('切换下一节：' + item.title + '（' + reason + '）', 'ok');
        } else {
          S.navFailures.set(item.key, Date.now());
          S.navLockUntil = 0;
          log('切换未生效：' + item.title + '（' + reason + '），已跳过该节点', 'warn');
        }
      } catch (error) {
        if (S.running && S.token === token) {
          S.navFailures.set(item.key, Date.now());
          S.navLockUntil = 0;
          log('切换异常：' + item.title + '：' + (error && error.message ? error.message : error), 'error');
        }
      }
    })();
    return true;
  }

  function clickAdvanceButton(button, reason) {
    if (!S.running || !button) return false;
    if (Date.now() < S.navLockUntil) return false;
    S.navLockUntil = Date.now() + 5500;
    const token = S.token;
    const beforeRoute = routeString();
    const beforeIndex = S.currentIndex;
    const label = normText(button.innerText || button.textContent || '观看下一章节');
    log('点击平台「' + clip(label, 24) + '」', 'ok');
    (async () => {
      try {
        await humanClick(button);
        const changed = await waitForNavigation(beforeRoute, beforeIndex, 3500, token);
        if (!changed && S.running && S.token === token) {
          S.advanceBlockedUntil = Date.now() + 60000;
          S.navLockUntil = 0;
          log('平台按钮未触发切换，改用课程目录切换', 'warn');
          const items = Catalog.scan();
          const currentIndex = Catalog.currentIndex(items);
          const next = Catalog.pickNext(items, currentIndex);
          if (next) navigateTo(next, '平台按钮兜底');
          else finishCourse();
        }
      } catch (error) {
        if (S.running && S.token === token) {
          S.advanceBlockedUntil = Date.now() + 60000;
          S.navLockUntil = 0;
          log('平台按钮点击异常：' + (error && error.message ? error.message : error), 'error');
        }
      }
    })();
    return true;
  }

  function readAutoCourseState() {
    const state = storageGet(KEYS.autoCourse, null);
    if (!state || state.version !== 1 || !state.tried || typeof state.tried !== 'object') {
      return { version: 1, tried: {}, startedAt: Date.now() };
    }
    return state;
  }

  function writeAutoCourseState(state) {
    const tried = state && state.tried && typeof state.tried === 'object' ? state.tried : {};
    const entries = Object.entries(tried);
    if (entries.length > 200) {
      entries.sort((a, b) => Number(a[1] || 0) - Number(b[1] || 0));
      for (const [key] of entries.slice(0, entries.length - 200)) delete tried[key];
    }
    storageSet(KEYS.autoCourse, {
      version: 1,
      tried,
      startedAt: Number(state && state.startedAt) || Date.now(),
      updatedAt: Date.now()
    });
  }

  function markAutoCourseTried(state, courseId, classId) {
    if (!state || !state.tried) return;
    const now = Date.now();
    if (classId) state.tried['class:' + String(classId)] = now;
    if (courseId) state.tried['course:' + String(courseId)] = now;
  }

  function autoCourseTried(state, courseId, classId) {
    if (!state || !state.tried) return false;
    return !!((classId && state.tried['class:' + String(classId)])
      || (courseId && state.tried['course:' + String(courseId)]));
  }

  function mediaSkipScope() {
    return courseKey() + '|' + (currentClassId() || '');
  }

  function readMediaSkipped() {
    const raw = storageGet(KEYS.mediaSkipped, {});
    const map = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    const now = Date.now();
    let dirty = false;
    for (const key of Object.keys(map)) {
      const at = Number(map[key]);
      if (!Number.isFinite(at) || now - at > 6 * 60 * 60 * 1000) {
        delete map[key];
        dirty = true;
      }
    }
    if (dirty) storageSet(KEYS.mediaSkipped, map);
    return map;
  }

  function markMediaSkipped(item, fallbackId) {
    const map = readMediaSkipped();
    const now = Date.now();
    const scope = mediaSkipScope();
    const add = (kind, value) => {
      if (value === undefined || value === null || value === '') return;
      map[scope + '|' + kind + '|' + String(value)] = now;
    };
    if (item) {
      if (item.key) add('key', item.key);
      if (Array.isArray(item.ids)) {
        for (const id of item.ids) add('id', id);
      }
    }
    if (fallbackId) add('id', fallbackId);
    storageSet(KEYS.mediaSkipped, map);
  }

  function isItemMediaSkipped(item) {
    if (!item) return false;
    const map = readMediaSkipped();
    const scope = mediaSkipScope();
    if (item.key && map[scope + '|key|' + item.key]) return true;
    const ids = Array.isArray(item.ids) ? item.ids : [];
    return ids.some((id) => !!map[scope + '|id|' + String(id)]);
  }

  function skipBrokenMediaNode(reason) {
    if (!S.running) return;
    let items = [];
    try {
      items = Catalog.scan();
    } catch (_) { /* 忽略 */ }
    if (!items.length) items = S.items;
    if (!items.length) {
      log('媒体资源异常（' + reason + '），但课程目录尚未加载，无法跳过当前节点', 'error');
      stop('媒体资源异常且无法识别课程目录', { kind: 'error' });
      return;
    }
    const scannedIndex = Catalog.currentIndex(items);
    const currentIndex = scannedIndex >= 0 ? scannedIndex : S.currentIndex;
    const cur = (currentIndex >= 0 ? items[currentIndex] : null) || S.currentItem;
    const id = lectureId();
    S.items = items;
    S.currentIndex = currentIndex;
    if (cur) S.currentItem = cur;
    markMediaSkipped(cur, id);
    const label = cur ? cur.title : (id || '当前节点');
    log('媒体资源异常（' + reason + '），连续刷新 ' + CFG.maxReload + ' 次仍未恢复，跳过：' + label, 'warn');
    S.mediaProblemSince = 0;
    S.mediaSince = 0;
    S.endedAt = 0;
    S.navLockUntil = 0;
    S.advanceBlockedUntil = 0;
    const next = Catalog.pickNext(items, currentIndex);
    if (next) {
      navigateTo(next, '媒体资源异常跳过');
      return;
    }
    finishCourse();
  }

  async function fetchLearnCourseRecords() {
    let token = '';
    let user = {};
    try {
      token = String(W.localStorage.getItem('loginToken') || '');
    } catch (_) { /* 忽略 */ }
    try {
      user = JSON.parse(W.localStorage.getItem('user') || '{}') || {};
    } catch (_) { /* 忽略 */ }
    const userInfo = user.userInfo || {};
    const headers = { 'Content-Type': 'application/json' };
    if (token) headers.Authorization = token;
    const pageSize = 50;
    const all = [];
    let total = null;
    for (let pageNo = 1; pageNo <= 10; pageNo++) {
      const response = await gmRequest({
        url: W.location.origin + '/api/learning-service/student/course/queryLearnCoursePage',
        method: 'POST',
        headers,
        data: JSON.stringify({
          courseName: '',
          pageNo,
          pageSize,
          teachMode: ['3'],
          tenantId: String(userInfo.tenantId || ''),
          userAccount: String(user.username || userInfo.username || '')
        }),
        timeout: 15000
      });
      if (response.status === 401) throw new Error('登录状态可能已失效，请重新登录后手动开始');
      if (response.status < 200 || response.status >= 300) {
        throw new Error('读取在线课程列表失败（HTTP ' + response.status + '）');
      }
      let payload;
      try {
        payload = JSON.parse(response.text);
      } catch (_) {
        throw new Error('在线课程列表返回格式无法解析');
      }
      if (payload && payload.returnCode && payload.returnCode !== 'S0000') {
        throw new Error(String(payload.returnMessage || payload.msg || '读取在线课程列表失败'));
      }
      if (payload && payload.code != null && !['0', '1', '200'].includes(String(payload.code))) {
        throw new Error(String(payload.msg || payload.returnMessage || '读取在线课程列表失败'));
      }
      const data = (payload && payload.data) || {};
      const records = Array.isArray(data.records)
        ? data.records
        : (Array.isArray(data.list) ? data.list : []);
      all.push(...records);
      const parsedTotal = Number(data.total);
      if (Number.isFinite(parsedTotal)) total = parsedTotal;
      if (!records.length || records.length < pageSize) break;
      if (total !== null && all.length >= total) break;
    }
    return all;
  }

  async function fetchCourseExamineData(classId) {
    let token = '';
    try {
      token = String(W.localStorage.getItem('loginToken') || '');
    } catch (_) { /* 忽略 */ }
    const headers = { 'Content-Type': 'application/json' };
    if (token) headers.Authorization = token;
    const response = await gmRequest({
      url: W.location.origin + '/api/learning-service/admin/studentLearning/getExamineData',
      method: 'POST',
      headers,
      data: JSON.stringify({ teachingClassId: String(classId || '') }),
      timeout: 15000
    });
    if (response.status === 401) throw new Error('登录状态可能已失效，请重新登录后手动开始');
    if (response.status < 200 || response.status >= 300) {
      throw new Error('检查课程资源失败（HTTP ' + response.status + '）');
    }
    let payload;
    try {
      payload = JSON.parse(response.text);
    } catch (_) {
      throw new Error('课程资源检查返回格式无法解析');
    }
    if (payload && payload.returnCode && payload.returnCode !== 'S0000') {
      throw new Error(String(payload.returnMessage || payload.msg || '检查课程资源失败'));
    }
    if (payload && payload.code != null && !['0', '1', '200'].includes(String(payload.code))) {
      throw new Error(String(payload.msg || payload.returnMessage || '检查课程资源失败'));
    }
    return (payload && payload.data) || {};
  }

  function pickNextCourseRecord(records, state) {
    const currentCourse = courseKey();
    const currentClass = currentClassId();
    for (const rec of records || []) {
      if (!rec || typeof rec !== 'object') continue;
      const courseId = String(rec.courseId != null ? rec.courseId : '').trim();
      const classId = String(rec.classId != null ? rec.classId : '').trim();
      if (!courseId || !classId) continue;
      if (String(rec.versions || '').toLowerCase() !== 'v2') continue;
      if (Number(rec.courseStatus) !== 1) continue;
      if (Number(rec.studyMode) === 1) continue;
      if (Number(rec.courseOrigin) === 1 || Number(rec.courseOrigin) === 2) continue;
      if (currentClass && classId === String(currentClass)) continue;
      if (currentCourse && courseId === String(currentCourse)) continue;
      if (autoCourseTried(state, courseId, classId)) continue;
      const total = Number(rec.examineNum);
      const complete = Number(rec.completeExamineNum || 0);
      if (Number.isFinite(total)) {
        if (total <= 0) continue;
        if (Number.isFinite(complete) && complete >= total) continue;
      }
      return rec;
    }
    return null;
  }

  function nextCourseHash(rec) {
    const query = 'classId=' + encodeURIComponent(String(rec.classId || ''))
      + (rec.courseResourceId != null && String(rec.courseResourceId)
        ? '&courseResourceId=' + encodeURIComponent(String(rec.courseResourceId))
        : '');
    return '#/courseInfo/learn/courseWare/' + encodeURIComponent(String(rec.courseId || '')) + '?' + query;
  }

  function canAutoContinueCourse(info) {
    if (!CFG.autoNextCourse) return false;
    if (!(info && (info.kind === 'complete' || info.kind === 'nonmedia'))) return false;
    if (isLegacyCourse()) return false;
    const route = routeString();
    if (/\/shortCourse(?:Preview)?\//i.test(route)) return false;
    return /\/courseInfo\/learn\//i.test(route);
  }

  async function continueToNextCourse() {
    const state = readAutoCourseState();
    markAutoCourseTried(state, courseKey(), currentClassId());
    writeAutoCourseState(state);
    const records = await fetchLearnCourseRecords();
    if (!S.running) return null;
    let next = null;
    for (const rec of records || []) {
      if (!pickNextCourseRecord([rec], state)) continue;
      const examine = await fetchCourseExamineData(rec.classId);
      if (!S.running) return null;
      if (examine && Number(examine.isHaveResource) === 0) {
        const emptyLabel = String(rec.courseName || rec.className || rec.courseId);
        log('跳过无课程资源的课程：' + emptyLabel, 'warn');
        markAutoCourseTried(state, rec.courseId, rec.classId);
        writeAutoCourseState(state);
        continue;
      }
      next = rec;
      break;
    }
    if (!next) return null;
    const label = String(next.courseName || next.className || next.courseId);
    Session.setPending(String(next.courseId));
    const beforeRoute = routeString();
    log('切换到下一门课程：' + label + (next.semester ? '（' + next.semester + '）' : ''), 'ok');
    setStatus('wait', '正在切换到下一门课程：' + label + '…');
    W.location.hash = nextCourseHash(next);
    W.setTimeout(() => {
      if (S.running && S.switchingCourse && routeString() === beforeRoute) {
        S.switchingCourse = false;
        log('切换课程未生效：' + label, 'error');
        stop('切换课程未生效', { kind: 'error' });
      }
    }, 15000);
    return next;
  }

  function finishCourse() {
    if (S.switchingCourse) return;
    const info = Catalog.explainNoNext(S.items, S.currentIndex);
    if (canAutoContinueCourse(info)) {
      S.switchingCourse = true;
      const finishedText = String(info.text || '').replace(/，刷课结束$/, '');
      log('当前课程已处理完：' + finishedText + '；正在查找下一门在线课程…', 'ok');
      setStatus('wait', '当前课程已处理完，正在查找下一门在线课程…');
      const token = S.token;
      continueToNextCourse().then((next) => {
        if (!next && S.running && S.token === token) {
          S.switchingCourse = false;
          log('没有其他在学且未完成的在线课程，刷课结束', 'warn');
          stop('没有其他可继续的在线课程', { kind: 'idle' });
        }
      }).catch((error) => {
        if (S.running && S.token === token) {
          S.switchingCourse = false;
          log('查找下一门在线课程失败：' + (error && error.message ? error.message : error), 'error');
          stop('查找下一门在线课程失败', { kind: 'error' });
        }
      });
      return;
    }
    log(info.text, info.kind === 'complete' ? 'ok' : 'warn');
    stop(info.text, { kind: info.kind === 'failed' || info.kind === 'empty' ? 'error' : 'idle' });
  }

  function isDocumentPageReady() {
    if ($$('.course-loading-box').some(isVisible)) return false;
    if ($$('.textarea-box, .document-containe-rar, .el-image-viewer, .video-no-data').some(isVisible)) return true;
    const boxes = $$('.document-container-box, .document-container').filter(isVisible);
    if (!boxes.length) return false;
    for (const box of boxes) {
      for (const frame of $$('iframe', box)) {
        if (!isVisible(frame)) continue;
        const src = String(frame.getAttribute('src') || frame.src || '');
        if (!src) continue;
        try {
          const doc = frame.contentDocument;
          if (doc && doc.readyState && doc.readyState !== 'complete') return false;
        } catch (_) {
          // 跨域 Office/文档 iframe 无法读取 readyState，按已就绪处理，随后仍有停留计时。
        }
      }
    }
    return true;
  }

  function handleNonMedia(cur, items, currentIndex, media, now) {
    if (media || !cur) return;
    const assessedDoc = !!cur.assessed && CFG.completeAssessedDocs;
    if (!S.nonMediaSince) {
      S.nonMediaSince = now;
      S.nonMediaReadyAt = 0;
      if (assessedDoc) {
        log('进入考核点课件：' + cur.title + '，等待内容就绪后停留 ' + CFG.nonMediaWaitSec + ' 秒', 'info');
      } else {
        log('进入非视频节点：' + cur.title + '，' + CFG.nonMediaWaitSec + ' 秒后切换', 'info');
      }
    }
    if (!CFG.autoNext) {
      setStatus('wait', assessedDoc ? '考核点课件；自动切换已关闭' : '非视频节点；自动切换已关闭');
      return;
    }
    if (cur.isDone && CFG.skipDone) {
      const waited = now - S.nonMediaSince;
      if (waited >= 800) {
        const next = Catalog.pickNext(items, currentIndex);
        if (next) navigateTo(next, '当前节点已完成');
        else finishCourse();
        return;
      }
      setStatus('wait', '当前课件已完成，正在切换…');
      return;
    }
    if (assessedDoc) {
      const ready = isDocumentPageReady();
      if (!ready) {
        const grace = 5000;
        if (!S.nonMediaReadyAt && now - S.nonMediaSince < grace) {
          setStatus('wait', '考核点课件加载中…');
          return;
        }
        if (!S.nonMediaReadyAt) {
          S.nonMediaReadyAt = now;
          log('课件内容加载较慢，仍继续停留等待', 'warn');
        }
      } else if (!S.nonMediaReadyAt) {
        S.nonMediaReadyAt = now;
        log('考核点课件已就绪，开始停留计时', 'info');
      }
      const readyAt = S.nonMediaReadyAt || S.nonMediaSince;
      const elapsed = now - readyAt;
      if (elapsed >= CFG.nonMediaWaitSec * 1000) {
        const next = Catalog.pickNext(items, currentIndex);
        if (next) navigateTo(next, '考核点课件已完成停留');
        else finishCourse();
        return;
      }
      const left = Math.max(0, Math.ceil(CFG.nonMediaWaitSec - elapsed / 1000));
      setStatus('wait', '考核点课件等候完成，' + left + ' 秒后切换');
      return;
    }
    if (!CFG.skipNonMedia) {
      setStatus('wait', '非视频节点（已关闭自动跳过）');
      return;
    }
    const elapsed = now - S.nonMediaSince;
    if (elapsed >= CFG.nonMediaWaitSec * 1000) {
      const next = Catalog.pickNext(items, currentIndex);
      if (next) {
        navigateTo(next, '非视频节点已跳过');
      } else {
        finishCourse();
      }
      return;
    }
    const left = Math.max(0, Math.ceil(CFG.nonMediaWaitSec - elapsed / 1000));
    setStatus('wait', '非视频节点，' + left + ' 秒后切换');
  }

  function handleEnded(media, cur, items, now) {
    if (!S.endedAt) S.endedAt = now;
    const elapsed = now - S.endedAt;
    if (elapsed < CFG.endedDelaySec * 1000) {
      setStatus('wait', '视频已播完，等待平台确认…');
      return;
    }
    if (!CFG.autoNext) {
      setStatus('ok', '视频已播完（自动切换已关闭）');
      return;
    }
    const button = now < (S.advanceBlockedUntil || 0) ? null : findContinueOrOverlayButton(S.modalOpen);
    if (button) {
      if (now < S.navLockUntil) {
        setStatus('wait', '正在切换下一节…');
        return;
      }
      clickAdvanceButton(button, '视频结束');
      return;
    }
    if (S.modalOpen) {
      setStatus('wait', '视频已播完，请先处理页面弹窗');
      return;
    }
    const id = lectureId();
    const done = isNodeDone(cur, id);
    if (done && elapsed >= 2500) {
      const next = Catalog.pickNext(items, S.currentIndex);
      if (next) {
        if (now >= S.navLockUntil) navigateTo(next, '视频已完成');
        return;
      }
      finishCourse();
      return;
    }
    if (elapsed >= CFG.confirmWaitSec * 1000) {
      reloadFor('播完后平台未确认完成', 'node');
      return;
    }
    setStatus('wait', '已播完，等待平台记录完成…');
  }

  function currentDisplayPercent(media) {
    const mediaPct = mediaPercent(media);
    if (mediaPct !== null) return mediaPct;
    const metaPct = infoPercent(lectureId());
    return metaPct;
  }

  /* ------------------------------ 启动与停止 ------------------------------ */

  function start(reason, options) {
    const manual = !!(options && options.manual);
    if (S.running) return true;
    if (!isLearnPage()) {
      log('请先进入课程学习页（在线学习 / 课程目录下的课件页面）再开始', 'warn');
      renderStatus();
      return false;
    }
    if (manual) {
      Session.clearStopped();
      storageRemove(KEYS.retry);
      storageRemove(KEYS.autoCourse);
      storageRemove(KEYS.mediaSkipped);
      Net.clearErrors();
      S.navFailures.clear();
    } else {
      Session.clearStopped();
    }
    Session.setPending();
    S.running = true;
    S.token++;
    S.startedAt = Date.now();
    S.routeEnteredAt = Date.now();
    S.route = routeString();
    S.itemKey = '';
    S.lectureId = lectureId();
    S.currentItem = null;
    S.currentIndex = -1;
    S.items = [];
    S.reloading = false;
    S.switchingCourse = false;
    S.autoStartNoticeKey = '';
    S.lastAlertMsg = '';
    S.lastAlertAt = 0;
    S.lastTickError = '';
    S.lastTickErrorAt = 0;
    S.lastPlayerGestureAt = 0;
    S.lastKnownTitle = '';
    S.speedNoticeFor = '';
    resetNodeRuntime();
    S.status = { kind: 'wait', text: '启动中…' };
    log(reason || '开始刷课', 'ok');
    if (S.ui) S.ui.renderStatus();
    tick();
    saveRuntimeSnapshot(true);
    return true;
  }

  function stop(reason, options) {
    const kind = (options && options.kind) || 'idle';
    if (!S.running) return;
    S.running = false;
    S.token++;
    Session.markStopped();
    Session.clearPending();
    storageRemove(KEYS.autoCourse);
    S.reloading = false;
    S.switchingCourse = false;
    S.userPaused = false;
    S.awaitingGesture = false;
    S.quizVisible = false;
    S.quizSolving = false;
    S.quizSolveSeq++;
    S.modalOpen = false;
    S.endedAt = 0;
    S.progressPct = null;
    if (CFG.restoreOnStop) resetMediaState();
    S.status = { kind: kind === 'error' ? 'error' : 'idle', text: kind === 'error' ? '已停止（出错）' : '已停止' };
    S.autoStartNoticeKey = '';
    log('已停止：' + (reason || '用户停止'), kind === 'error' ? 'error' : 'info');
    saveLastStop(reason || '用户停止', kind);
    saveRuntimeSnapshot(true);
    if (S.ui) S.ui.renderStatus();
  }

  function applyLiveSettings() {
    if (S.running) {
      const media = pickMedia();
      if (media) {
        applyMuteSetting(media);
        applySpeed(media);
      }
      scheduleTickSoon();
    }
    renderStatus();
  }

  function tick() {
    if (!S.running) return;
    try {
      tickInner();
    } catch (error) {
      const now = Date.now();
      const message = error && error.message ? error.message : String(error);
      if (message !== S.lastTickError || now - S.lastTickErrorAt > 5000) {
        S.lastTickError = message;
        S.lastTickErrorAt = now;
        log('主循环异常：' + message, 'error');
      }
      setStatus('error', '主循环异常，请查看日志');
    } finally {
      if (S.running && S.ui) S.ui.renderStatus();
    }
  }

  function tickInner() {
    if (S.reloading) return;
    const now = Date.now();
    Session.touchPending();
    const route = routeString();
    if (route !== S.route) onUrlChange(route);
    if (!isLearnPage()) {
      setStatus('wait', '等待进入课程学习页…');
      return;
    }
    if (processPlatformMessages()) return;

    const quiz = findQuizDialog();
    S.quizVisible = !!quiz;
    if (quiz) {
      const media = pickMedia();
      if (media) {
        applyMute(media);
        if (!media.paused && !media.ended) {
          try { media.pause(); } catch (_) { /* 忽略 */ }
        }
        S.progressPct = currentDisplayPercent(media);
      }
      if (CFG.autoQuiz) {
        const question = readPopupQuestion(quiz);
        if (question) {
          if (S.quizKey !== question.key) {
            S.quizKey = question.key;
            S.quizFailedKey = '';
            S.quizCompletedKey = '';
          }
          if (S.quizCompletedKey === question.key) {
            setStatus('wait', '视频弹题已处理，等待弹窗关闭…');
            return;
          }
          if (!question.answered) {
            const bankAnswer = QuestionBank.lookup(question);
            if (!bankAnswer.selected.length && !CFG.aiKey) {
              setStatus('wait', '检测到视频弹题，本地题库未命中且未配置 AI API Key；请手动作答');
              return;
            }
          }
          if (S.quizFailedKey === question.key) {
            setStatus('wait', '自动作答弹题失败，请手动作答；完成后会自动继续');
            return;
          }
          if (!S.quizSolving) {
            S.quizKey = question.key;
            S.quizSolving = true;
            S.quizSolveSeq++;
            const seq = S.quizSolveSeq;
            setStatus('wait', '正在自动作答视频弹题…');
            solveVideoQuiz(question, seq).then(() => {
              if (S.quizSolveSeq === seq) S.quizSolving = false;
              scheduleTickSoon();
            }).catch((error) => {
              if (S.quizSolveSeq === seq) {
                S.quizFailedKey = question.key;
                S.quizSolving = false;
              }
              log('自动作答弹题异常：' + (error && error.message ? error.message : error), 'warn');
              scheduleTickSoon();
            });
            return;
          }
          setStatus('wait', '正在自动作答视频弹题…');
          return;
        }
      }
      setStatus('wait', '检测到视频弹题，请手动作答；完成后会自动继续');
      return;
    }
    S.quizKey = '';
    S.quizFailedKey = '';
    S.quizCompletedKey = '';
    if (S.quizSolving) {
      S.quizSolveSeq++;
      S.quizSolving = false;
    }

    const items = Catalog.scan();
    S.items = items;
    const currentIndex = Catalog.currentIndex(items);
    S.currentIndex = currentIndex;
    const cur = currentIndex >= 0 ? items[currentIndex] : null;
    S.currentItem = cur;
    const id = lectureId();
    S.lectureId = id;
    if (cur) S.lastKnownTitle = cur.title;
    const itemKey = id || (cur ? cur.key : '');
    if (itemKey !== S.itemKey) {
      S.itemKey = itemKey;
      resetNodeRuntime();
      Session.touchPending(true);
      if (cur) log('当前小节：' + cur.title + '（' + (currentIndex + 1) + '/' + items.length + '）', 'info');
      else if (id) log('进入小节：' + id, 'info');
    }

    const media = pickMedia();
    const modal = findBlockingDialog();
    S.modalOpen = !!modal;
    if (media) {
      attachMedia(media);
      S.mediaSince = 0;
      S.nonMediaSince = 0;
      S.nonMediaReadyAt = 0;
      applyMute(media);
      applySpeed(media);
      S.progressPct = currentDisplayPercent(media);

      if (media.error) {
        reloadFor('媒体资源异常（错误代码 ' + (media.error.code || '未知') + '）', 'media');
        return;
      }
      if (media.readyState === 0) {
        if (!S.mediaProblemSince) S.mediaProblemSince = now;
        if (now - S.mediaProblemSince >= CFG.mediaLoadWaitSec * 1000) {
          reloadFor('视频加载超时', 'media');
          return;
        }
      } else {
        S.mediaProblemSince = 0;
      }

      if (mediaIsEnded(media)) {
        if (!S.endedAt) S.endedAt = now;
        handleEnded(media, cur, items, now);
        return;
      }
      S.endedAt = 0;

      if (S.modalOpen) {
        setStatus('wait', '检测到页面弹窗，请先在页面上处理');
        return;
      }

      if (CFG.autoNext && CFG.skipDone && isFullyWatched(media, cur, id)) {
        const next = Catalog.pickNext(items, currentIndex);
        if (next) {
          if (now >= S.navLockUntil) navigateTo(next, '当前节点已完成');
          return;
        }
        finishCourse();
        return;
      }

      if (S.awaitingGesture) {
        setStatus('wait', '浏览器阻止自动播放，请点击页面或播放器任意位置');
        return;
      }
      if (S.userPaused) {
        setStatus('wait', '已手动暂停；点击播放后继续');
        return;
      }
      if (media.paused && CFG.keepPlaying) resumeMedia(media);
      if (media.paused && !CFG.keepPlaying) {
        setStatus('wait', '视频已暂停；自动续播已关闭');
        return;
      }

      const current = Number(media.currentTime);
      if (Number.isFinite(current) && (S.lastTime < 0 || Math.abs(current - S.lastTime) > 0.2)) {
        S.lastTime = current;
        S.lastTimeAt = now;
        S.stallRetries = 0;
      } else if (!S.lastTimeAt) {
        S.lastTimeAt = now;
      }
      if (CFG.keepPlaying && !media.paused && !S.endedAt && S.lastTimeAt && now - S.lastTimeAt >= CFG.stallSec * 1000) {
        if (S.stallRetries < 1) {
          S.stallRetries = 1;
          S.lastTimeAt = now;
          log('播放停滞 ' + CFG.stallSec + ' 秒，尝试恢复播放', 'warn');
          resumeMedia(media);
        } else {
          reloadFor('播放停滞', 'media');
        }
        renderStatus();
        return;
      }

      if (S.progressPct === null && cur && cur.isDone) {
        setStatus('wait', '当前小节已完成，准备切换…');
      } else {
        const percentText = S.progressPct === null ? '' : ' ' + Math.floor(S.progressPct) + '%';
        setStatus('ok', '播放中' + percentText + ' · 倍速 ' + formatSpeed(S.effectiveSpeed) + '×');
      }
      return;
    }

    if (S.modalOpen) {
      setStatus('wait', '检测到页面弹窗，请先在页面上处理');
      return;
    }

    const info = getChapterInfo(id);
    let pageKind = '';
    if (info && (info.ware === '0' || info.ware === '1')) pageKind = 'media';
    else if (info && info.ware) pageKind = 'nonmedia';
    if (!pageKind && cur) {
      if (cur.isMedia) pageKind = 'media';
      else if (cur.isNonMedia) pageKind = 'nonmedia';
    }
    if (!pageKind && $$('.video-container-box, .video-player, .video-js').some(isVisible)) pageKind = 'media';
    if (!pageKind && $$('.document-container-box, .document-container, .document-containe-rar').some(isVisible)) pageKind = 'nonmedia';
    if (!pageKind && $('.course-loading-box')) pageKind = 'loading';
    if (!pageKind && cur && !cur.isMedia && now - S.routeEnteredAt >= 5000) pageKind = 'nonmedia';

    if (pageKind === 'loading') {
      setStatus('wait', '等待课程页面加载…');
      return;
    }

    if (pageKind === 'nonmedia') {
      if (!cur) {
        setStatus('wait', '等待非视频页面加载…');
        return;
      }
      handleNonMedia(cur, items, currentIndex, media, now);
      return;
    }

    if (pageKind === 'media' || (!cur && id)) {
      S.mediaSince = S.mediaSince || now;
      if (CFG.autoNext && CFG.skipDone && cur && cur.isDone) {
        if (now - S.routeEnteredAt >= 3000) {
          const next = Catalog.pickNext(items, currentIndex);
          if (next) {
            if (now >= S.navLockUntil) navigateTo(next, '当前节点已完成');
            return;
          }
          finishCourse();
          return;
        }
      }
      if ($$('.video-no-data').some(isVisible) && now - S.mediaSince >= 1500) {
        reloadFor('媒体资源异常（资源缺失）', 'media');
        return;
      }
      if (!S.mediaSince || now - S.mediaSince < CFG.mediaLoadWaitSec * 1000) {
        setStatus('wait', '等待视频加载…');
        return;
      }
      reloadFor('视频加载超时', 'media');
      return;
    }

    if (!cur) {
      if (!items.length) {
        setStatus('wait', '等待课程目录加载…');
        return;
      }
      if ($('.course-loading-box')) {
        setStatus('wait', '等待课程目录加载…');
        return;
      }
      if (now - S.routeEnteredAt < 1200) {
        setStatus('wait', '等待课程目录加载…');
        return;
      }
      if (currentIndex < 0 && !id) {
        const next = Catalog.pickNext(items, -1);
        if (next) {
          navigateTo(next, '从课程目录进入');
        } else {
          finishCourse();
        }
        return;
      }
      setStatus('wait', '等待学习内容加载…');
      return;
    }

    setStatus('wait', '等待学习内容加载…');
  }

  /* ------------------------------ 心跳与自动续跑 ------------------------------ */

  const heartbeat = {
    installed: false,
    start() {
      if (this.installed) return;
      this.installed = true;
      W.setInterval(() => {
        try {
          saveRuntimeSnapshot();
          maybeRunBackgroundActivity();
          if (S.running) {
            tick();
            return;
          }
          const route = routeString();
          if (route !== S.route) {
            S.route = route;
            S.routeEnteredAt = Date.now();
            S.itemKey = '';
            S.currentItem = null;
            S.currentIndex = -1;
            S.items = [];
            renderStatus();
          }
          maybeAutoStart();
        } catch (error) {
          const now = Date.now();
          const message = error && error.message ? error.message : String(error);
          if (message !== S.lastTickError || now - S.lastTickErrorAt > 5000) {
            S.lastTickError = message;
            S.lastTickErrorAt = now;
            log('心跳异常：' + message, 'error');
          }
        }
      }, 1000);
    }
  };

  function maybeAutoStart() {
    if (S.running) return false;
    if (!isLearnPage()) return false;
    if (Session.isStopped()) return false;
    const pending = Session.pending();
    if (!pending) return false;
    const course = courseKey();
    if (pending.course && pending.course !== course) {
      const noticeKey = 'course-mismatch|' + pending.course + '|' + course;
      if (S.autoStartNoticeKey !== noticeKey) {
        S.autoStartNoticeKey = noticeKey;
        log('未完成会话属于另一门课程，当前课程不会自动续跑', 'info');
      }
      return false;
    }
    return start('检测到未完成的刷课会话，自动续跑', { manual: false });
  }

  function eventTargetIsPlayer(target) {
    if (!target || !target.closest) return false;
    try {
      return !!target.closest(PLAYER_TARGET_SELECTOR);
    } catch (_) {
      return false;
    }
  }

  function bindPageEvents() {
    W.addEventListener('hashchange', () => {
      if (S.running) scheduleTickSoon();
      else setTimeout(maybeAutoStart, 300);
    });
    W.addEventListener('popstate', () => {
      if (S.running) scheduleTickSoon();
      else setTimeout(maybeAutoStart, 300);
    });
    W.addEventListener('focus', () => {
      if (S.running) scheduleTickSoon();
    });
    DOC.addEventListener('visibilitychange', () => {
      if (S.running) scheduleTickSoon();
    });
    const onGesture = (event) => {
      if (S.running) {
        if (eventTargetIsPlayer(event.target)) S.lastPlayerGestureAt = Date.now();
        if (S.awaitingGesture && event.isTrusted) S.awaitingGesture = false;
        if ((S.awaitingGesture || S.userPaused) && event.isTrusted) scheduleTickSoon();
      }
    };
    DOC.addEventListener('pointerdown', onGesture, true);
    DOC.addEventListener('keydown', (event) => {
      if (!S.running) return;
      if (event.key === ' ' || event.key === 'k' || event.key === 'K') {
        const target = event.target;
        const tag = target && target.tagName ? target.tagName.toUpperCase() : '';
        if (tag !== 'INPUT' && tag !== 'TEXTAREA' && !(target && target.isContentEditable)) {
          S.lastPlayerGestureAt = Date.now();
          if (S.awaitingGesture && event.isTrusted) S.awaitingGesture = false;
          if (S.awaitingGesture || S.userPaused) scheduleTickSoon();
        }
      }
    }, true);
    const touch = () => {
      if (S.running) Session.touchPending(true);
    };
    W.addEventListener('beforeunload', touch);
    W.addEventListener('pagehide', touch);
    W.addEventListener('resize', () => {
      if (S.ui) S.ui.clampHost();
    });
  }

  /* ------------------------------ 诊断 ------------------------------ */

  function collectDiagnostics() {
    const items = Catalog.scan();
    const media = pickMedia();
    const id = lectureId();
    const info = getChapterInfo(id);
    const progress = getChapterProgress(id);
    const overlayButton = findOverlayNextButton();
    const quiz = findQuizDialog();
    const modal = findBlockingDialog();
    return {
      version: VERSION,
      url: W.location.href,
      isLearnPage: isLearnPage(),
      courseKey: courseKey(),
      lectureId: id,
      route: routeString(),
      routeKind: isCatalogRoute() ? 'catalog' : 'courseware',
      cfg: (() => {
        const copy = Object.assign({}, CFG);
        if (copy.aiKey) copy.aiKey = '***';
        return copy;
      })(),
      bank: QuestionBank.stats(),
      state: {
        running: S.running,
        status: S.status,
        currentIndex: S.currentIndex,
        itemKey: S.itemKey,
        progressPct: S.progressPct,
        effectiveSpeed: S.effectiveSpeed,
        speedAllowed: S.speedAllowed,
        userPaused: S.userPaused,
        awaitingGesture: S.awaitingGesture,
        quizVisible: S.quizVisible,
        modalOpen: S.modalOpen,
        reloading: S.reloading,
        switchingCourse: S.switchingCourse,
        navFailures: Array.from(S.navFailures.entries()).map(([key, at]) => ({ key, at }))
      },
      mediaSkipped: (() => {
        const prefix = mediaSkipScope() + '|';
        return Object.keys(readMediaSkipped()).filter((key) => key.startsWith(prefix)).length;
      })(),
      autoNextCourseTried: Object.keys(readAutoCourseState().tried || {}).length,
      menuRoot: S.menuRoot ? (S.menuRoot.tagName + '.' + String(S.menuRoot.className || '')) : '',
      items: items.slice(0, 140).map((item) => ({
        index: item.index,
        title: item.title,
        type: item.type,
        status: item.status,
        isMedia: item.isMedia,
        isNonMedia: item.isNonMedia,
        assessed: item.assessed,
        isDone: item.isDone,
        skipped: isItemMediaSkipped(item),
        progress: item.progress,
        active: item.active,
        locked: item.locked,
        ids: item.ids,
        key: item.key,
        visible: isVisible(item.el)
      })),
      media: media ? {
        tag: media.tagName,
        duration: media.duration,
        currentTime: media.currentTime,
        paused: media.paused,
        ended: media.ended,
        muted: media.muted,
        volume: media.volume,
        playbackRate: media.playbackRate,
        readyState: media.readyState,
        error: media.error ? { code: media.error.code, message: media.error.message } : null
      } : null,
      chapterInfo: info ? {
        complete: info.complete,
        len: info.len,
        seen: info.seen,
        showPlaybackRate: info.showPlaybackRate,
        ware: info.ware,
        status: info.status
      } : null,
      progress: progress || null,
      overlayButton: overlayButton ? {
        text: normText(overlayButton.innerText || overlayButton.textContent),
        className: overlayButton.className
      } : null,
      quiz: !!quiz,
      modal: modal ? {
        tag: modal.tagName,
        className: modal.className,
        text: clip(modal.innerText, 120)
      } : null,
      net: {
        chapterIds: Array.from(netState.chapters.keys()),
        progressIds: Array.from(netState.progress.keys()),
        pendingErrors: netState.errors.slice(-5)
      },
      selectors: {
        menu: !!$('.el-menu-component'),
        shortMenu: !!$('.short-distance-elMenu'),
        sections: $$('.section-area').length,
        lectureItems: $$('.el-menu-item').length,
        video: $$('video').length,
        audio: $$('audio').length,
        nextLayer: $$('.watch-next-chapter').length,
        documentBoxes: $$('.document-container-box').length,
        popupDialog: $$('.popup-topic-dialog').length
      },
      lastLogs: S.logs.slice(-20),
      lastStop: storageGet(KEYS.lastStop, null),
      lastSnapshot: storageGet(KEYS.runtime, null),
      historyLogs: readPersistentLogs().slice(-120).map((entry) => ({
        time: entry.ts ? new Date(Number(entry.ts)).toLocaleString('zh-CN', { hour12: false }) : entry.t,
        ts: entry.ts,
        timeText: entry.t,
        msg: entry.msg,
        level: entry.level,
        sid: entry.sid
      }))
    };
  }

  function copyDiagnostics() {
    const data = collectDiagnostics();
    const text = JSON.stringify(data, null, 2);
    try {
      console.log('[芯位刷课] 诊断信息：\n' + text);
    } catch (_) { /* 忽略 */ }
    return copyText(text);
  }

  /* ------------------------------ 面板 UI ------------------------------ */

  const UI = {
    built: false,
    host: null,
    root: null,
    els: {},
    drag: null,
    init() {
      if (this.built) return;
      if (!DOC.documentElement) return;
      const host = DOC.createElement('xinwei-shuake-panel');
      host.id = 'xinwei-shuake-host';
      host.style.cssText = [
        'position:fixed',
        'z-index:2147483647',
        'width:356px',
        'display:block',
        'right:16px',
        'bottom:16px',
        'text-align:left',
        'direction:ltr',
        'pointer-events:auto',
        'font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif',
        'font-size:13px',
        'line-height:1.5',
        'color:#1f2937'
      ].join(';');
      const root = host.attachShadow({ mode: 'open' });
      root.innerHTML = `
<style>
  :host { all: initial; }
  *, *::before, *::after { box-sizing: border-box; }
  [hidden] { display: none !important; }
  #xwWrap {
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
    font-size: 13px;
    line-height: 1.5;
    color: #1f2937;
    text-align: left;
    user-select: text;
    -webkit-user-select: text;
  }
  #xwPanel {
    width: 356px;
    max-height: min(82vh, 640px);
    display: flex;
    flex-direction: column;
    background: #ffffff;
    border: 1px solid #dbe3ef;
    border-radius: 14px;
    box-shadow: 0 16px 40px rgba(15, 23, 42, .28);
    overflow: hidden;
  }
  #xwHeader {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    min-height: 42px;
    padding: 9px 12px;
    background: linear-gradient(135deg, #2563eb, #1d4ed8);
    color: #ffffff;
    cursor: move;
    user-select: none;
    -webkit-user-select: none;
    flex: 0 0 auto;
  }
  .xw-title {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
    font-size: 13.5px;
    font-weight: 700;
    white-space: nowrap;
  }
  .xw-logo {
    width: 22px;
    height: 22px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border-radius: 7px;
    background: rgba(255, 255, 255, .2);
    font-size: 13px;
    font-weight: 800;
    flex: 0 0 auto;
  }
  .xw-ver {
    font-size: 11px;
    font-weight: 400;
    opacity: .78;
  }
  .xw-icon-btn {
    flex: 0 0 auto;
    width: 26px;
    height: 26px;
    border: 0;
    border-radius: 8px;
    background: rgba(255, 255, 255, .18);
    color: #ffffff;
    font: inherit;
    font-size: 15px;
    line-height: 1;
    cursor: pointer;
    padding: 0;
  }
  .xw-icon-btn:hover { background: rgba(255, 255, 255, .3); }
  #xwViewMain, #xwViewSettings { padding: 11px 12px 12px; overflow: auto; }
  #xwViewMain { display: flex; flex-direction: column; gap: 8px; flex: 1 1 auto; min-height: 0; }
  #xwViewSettings { display: flex; flex-direction: column; gap: 8px; flex: 1 1 auto; min-height: 0; max-height: min(76vh, 560px); }
  .xw-status-line { display: flex; align-items: center; gap: 7px; min-height: 20px; }
  .dot {
    width: 9px;
    height: 9px;
    border-radius: 50%;
    background: #94a3b8;
    flex: 0 0 auto;
    box-shadow: 0 0 0 3px rgba(148, 163, 184, .16);
  }
  .dot.ok { background: #10b981; box-shadow: 0 0 0 3px rgba(16, 185, 129, .16); }
  .dot.wait { background: #f59e0b; box-shadow: 0 0 0 3px rgba(245, 158, 11, .16); }
  .dot.error { background: #ef4444; box-shadow: 0 0 0 3px rgba(239, 68, 68, .16); }
  .xw-status { font-size: 13px; font-weight: 600; color: #0f172a; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .xw-progress { width: 100%; height: 6px; background: #eef2f7; border-radius: 999px; overflow: hidden; }
  .xw-progress-inner { width: 0%; height: 100%; border-radius: 999px; background: linear-gradient(90deg, #3b82f6, #22c55e); transition: width .25s ease; }
  .xw-meta { display: flex; justify-content: space-between; gap: 10px; font-size: 11.5px; color: #64748b; }
  .xw-cur { font-size: 12px; color: #475569; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .xw-log {
    height: 138px;
    overflow: auto;
    background: #f8fafc;
    border: 1px solid #e8eef6;
    border-radius: 8px;
    padding: 7px 8px;
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 11px;
    line-height: 1.55;
  }
  .xw-log-line { display: flex; gap: 6px; align-items: flex-start; }
  .xw-log-time { color: #94a3b8; flex: 0 0 auto; }
  .xw-log-msg { flex: 1; min-width: 0; word-break: break-word; color: #475569; }
  .xw-log-line.ok .xw-log-msg { color: #047857; }
  .xw-log-line.warn .xw-log-msg { color: #b45309; }
  .xw-log-line.error .xw-log-msg { color: #b91c1c; }
  .xw-actions { display: grid; grid-template-columns: 1fr 1fr; gap: 7px; }
  .xw-actions .xw-wide { grid-column: 1 / -1; }
  .xw-btn {
    appearance: none;
    border: 1px solid #dbe3ef;
    background: #ffffff;
    color: #334155;
    border-radius: 8px;
    padding: 7px 8px;
    font: inherit;
    font-size: 12px;
    line-height: 1.3;
    cursor: pointer;
    white-space: nowrap;
  }
  .xw-btn:hover:not(:disabled) { border-color: #93c5fd; color: #1d4ed8; background: #f8fbff; }
  .xw-btn:disabled { opacity: .5; cursor: not-allowed; }
  .xw-primary { background: #2563eb; border-color: #2563eb; color: #ffffff; font-weight: 600; }
  .xw-primary:hover:not(:disabled) { background: #1d4ed8; border-color: #1d4ed8; color: #ffffff; }
  .xw-danger { color: #b91c1c; border-color: #fecaca; background: #fff7f7; }
  .xw-danger:hover:not(:disabled) { border-color: #fca5a5; color: #991b1b; background: #fef2f2; }
  .xw-settings-head { display: flex; align-items: center; gap: 8px; font-weight: 700; color: #0f172a; margin-bottom: 2px; }
  .xw-back {
    appearance: none;
    border: 1px solid #dbe3ef;
    background: #ffffff;
    color: #334155;
    border-radius: 8px;
    width: 28px;
    height: 28px;
    padding: 0;
    cursor: pointer;
    font: inherit;
  }
  #xwFields { display: flex; flex-direction: column; gap: 4px; overflow: auto; padding-right: 2px; }
  .xw-group-title { margin: 8px 0 2px; padding-top: 8px; border-top: 1px solid #eef2f7; font-size: 11.5px; font-weight: 700; color: #64748b; }
  .xw-group-title:first-child { margin-top: 0; padding-top: 0; border-top: 0; }
  .xw-row { display: flex; align-items: center; justify-content: space-between; gap: 10px; min-height: 28px; font-size: 12px; color: #334155; }
  .xw-row label { cursor: pointer; }
  .xw-row input[type="number"] {
    width: 78px;
    flex: 0 0 auto;
    border: 1px solid #dbe3ef;
    border-radius: 7px;
    padding: 4px 6px;
    font: inherit;
    font-size: 12px;
    color: #1f2937;
    background: #ffffff;
  }
  .xw-row input[type="number"]:focus { outline: none; border-color: #60a5fa; box-shadow: 0 0 0 2px rgba(96, 165, 250, .16); }
  .xw-row input[type="text"], .xw-row input[type="password"] {
    width: 188px;
    flex: 1 1 auto;
    min-width: 0;
    border: 1px solid #dbe3ef;
    border-radius: 7px;
    padding: 4px 6px;
    font: inherit;
    font-size: 12px;
    color: #1f2937;
    background: #ffffff;
  }
  .xw-row input[type="text"]:focus, .xw-row input[type="password"]:focus { outline: none; border-color: #60a5fa; box-shadow: 0 0 0 2px rgba(96, 165, 250, .16); }
  .xw-check { cursor: pointer; }
  .xw-check input[type="checkbox"] { width: 17px; height: 17px; accent-color: #2563eb; cursor: pointer; flex: 0 0 auto; }
  .xw-hint { margin: -1px 0 6px; font-size: 11px; line-height: 1.55; color: #94a3b8; }
  .xw-note {
    font-size: 11px;
    line-height: 1.65;
    color: #64748b;
    background: #f8fafc;
    border: 1px solid #e8eef6;
    border-radius: 8px;
    padding: 8px 9px;
    margin-top: 2px;
  }
  .xw-note b { color: #475569; }
  .xw-settings-actions { display: grid; grid-template-columns: 1fr 1fr; gap: 7px; }
  .xw-settings-actions .xw-primary { grid-column: 1 / -1; }
  #xwMini {
    width: 56px;
    height: 56px;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 5px;
    background: #2563eb;
    color: #ffffff;
    border-radius: 16px;
    box-shadow: 0 12px 28px rgba(37, 99, 235, .35);
    cursor: pointer;
    user-select: none;
    -webkit-user-select: none;
    font-size: 11px;
    font-weight: 700;
  }
  #xwMini .dot { background: #ffffff; box-shadow: 0 0 0 3px rgba(255, 255, 255, .2); }
  #xwMini .dot.ok { background: #86efac; box-shadow: 0 0 0 3px rgba(134, 239, 172, .22); }
  #xwMini .dot.wait { background: #fde68a; box-shadow: 0 0 0 3px rgba(253, 230, 138, .22); }
  #xwMini .dot.error { background: #fecaca; box-shadow: 0 0 0 3px rgba(254, 202, 202, .22); }
  #xwMini .dot.idle { background: #cbd5e1; box-shadow: 0 0 0 3px rgba(203, 213, 225, .2); }
  .xw-link { color: #2563eb; text-decoration: none; cursor: pointer; }
  .xw-link:hover { text-decoration: underline; }
</style>
<div id="xwWrap">
  <div id="xwMini" hidden title="展开芯位刷课助手">
    <span id="xwMiniDot" class="dot idle"></span>
    <span>刷课</span>
  </div>
  <section id="xwPanel">
    <div id="xwHeader" title="拖动面板">
      <div class="xw-title">
        <span class="xw-logo">芯</span>
        <span>芯位刷课助手</span>
        <span id="xwVer" class="xw-ver"></span>
      </div>
      <button id="xwMin" class="xw-icon-btn" type="button" title="收起为小按钮">—</button>
    </div>
    <div id="xwViewMain">
      <div class="xw-status-line"><span id="xwDot" class="dot idle"></span><span id="xwStatus" class="xw-status">已停止</span></div>
      <div class="xw-progress"><div id="xwProgress" class="xw-progress-inner"></div></div>
      <div class="xw-meta"><span id="xwCount">节点：未识别</span><span id="xwSpeed">倍速 1×</span></div>
      <div id="xwCur" class="xw-cur">请进入课程学习页后点击开始</div>
      <div id="xwLog" class="xw-log"></div>
      <div class="xw-actions">
        <button id="xwStart" class="xw-btn xw-primary" type="button">开始刷课</button>
        <button id="xwStop" class="xw-btn xw-danger" type="button" disabled>停止刷课</button>
        <button id="xwReload" class="xw-btn" type="button">重新加载</button>
        <button id="xwSettingsBtn" class="xw-btn" type="button">脚本设置</button>
        <button id="xwUpdate" class="xw-btn xw-wide" type="button" title="检查刷课脚本更新（桌面版）">检查更新</button>
      </div>
    </div>
    <div id="xwViewSettings" hidden>
      <div class="xw-settings-head"><button id="xwBack" class="xw-back" type="button" title="返回">←</button><span>脚本设置</span></div>
      <div id="xwFields"></div>
      <div id="xwBankInfo" class="xw-hint"></div>
      <div class="xw-settings-actions">
        <button id="xwSave" class="xw-btn xw-primary" type="button">保存并返回</button>
        <button id="xwReset" class="xw-btn" type="button">恢复默认</button>
        <button id="xwDiag" class="xw-btn" type="button">复制诊断信息</button>
      </div>
      <div class="xw-note">
        <b>说明：</b>脚本自动处理视频/音频节点，以及带考核状态标记的 PPT/课件（等就绪后停留再切换；无考核标记的课件平台不计进度，默认跳过）；视频弹题默认等待手动作答，开启自动作答后优先使用自动积累的本地题库，题库未命中且配置了 AI 才调用 AI；作业和考试不会自动提交。<br>
        平台默认不允许倍速的课程会保持 1×；强制倍速可能触发平台异常提示。停止后刷新页面不会自动恢复，需再次点击「开始刷课」。<br>
        桌面版：启动时自动检查脚本更新，也可点主面板底部「检查更新」或菜单「帮助 → 检查脚本更新」。<br>
        <b>反馈：</b>如有问题，欢迎反馈 <a class="xw-link" href="mailto:huiy1100853@163.com">huiy1100853@163.com</a>。
      </div>
    </div>
  </section>
</div>`;
      this.host = host;
      this.root = root;
      const byId = (id) => root.getElementById(id);
      this.els = {
        wrap: byId('xwWrap'),
        panel: byId('xwPanel'),
        header: byId('xwHeader'),
        min: byId('xwMin'),
        viewMain: byId('xwViewMain'),
        viewSettings: byId('xwViewSettings'),
        dot: byId('xwDot'),
        status: byId('xwStatus'),
        progress: byId('xwProgress'),
        count: byId('xwCount'),
        speed: byId('xwSpeed'),
        cur: byId('xwCur'),
        log: byId('xwLog'),
        start: byId('xwStart'),
        stop: byId('xwStop'),
        reload: byId('xwReload'),
        settingsBtn: byId('xwSettingsBtn'),
        update: byId('xwUpdate'),
        back: byId('xwBack'),
        fields: byId('xwFields'),
        bankInfo: byId('xwBankInfo'),
        save: byId('xwSave'),
        reset: byId('xwReset'),
        diag: byId('xwDiag'),
        mini: byId('xwMini'),
        miniDot: byId('xwMiniDot'),
        ver: byId('xwVer')
      };
      this.els.ver.textContent = 'v' + VERSION;
      if (this.els.update) {
        this.els.update.style.display = typeof W.__xwDesktopCheckUpdate === 'function' ? '' : 'none';
      }
      DOC.documentElement.appendChild(host);
      this.built = true;
      S.ui = this;
      this.buildFields();
      this.bind();
      this.applyPosition();
      this.setMinimized(!!CFG.minimized, true);
      this.renderLogs();
      this.renderStatus();
    },

    buildFields() {
      const fields = this.els.fields;
      let html = '';
      for (const group of SETTINGS_SCHEMA) {
        html += '<div class="xw-group-title">' + group.title + '</div>';
        for (const field of group.fields) {
          if (field.type === 'bool') {
            html += '<label class="xw-row xw-check"><span>' + field.label + '</span>'
              + '<input type="checkbox" data-cfg="' + field.key + '"></label>';
          } else if (field.type === 'text' || field.type === 'password') {
            html += '<div class="xw-row"><label for="xw-field-' + field.key + '">' + field.label + '</label>'
              + '<input id="xw-field-' + field.key + '" type="' + field.type + '" data-cfg="' + field.key + '"'
              + (field.placeholder ? ' placeholder="' + field.placeholder + '"' : '')
              + ' autocomplete="off" spellcheck="false"></div>';
          } else {
            html += '<div class="xw-row"><label for="xw-field-' + field.key + '">' + field.label + '</label>'
              + '<input id="xw-field-' + field.key + '" type="number" data-cfg="' + field.key + '" min="' + field.min
              + '" max="' + field.max + '" step="' + field.step + '"></div>';
          }
          if (field.hint) html += '<div class="xw-hint">' + field.hint + '</div>';
        }
      }
      fields.innerHTML = html;
    },

    fillFields() {
      const inputs = $$('[data-cfg]', this.root);
      for (const input of inputs) {
        const key = input.getAttribute('data-cfg');
        if (!key) continue;
        if (input.type === 'checkbox') input.checked = !!CFG[key];
        else input.value = CFG[key] === undefined || CFG[key] === null ? '' : String(CFG[key]);
      }
    },

    readFields() {
      const draft = Object.assign({}, CFG);
      const inputs = $$('[data-cfg]', this.root);
      for (const input of inputs) {
        const key = input.getAttribute('data-cfg');
        if (!key) continue;
        if (input.type === 'checkbox') {
          draft[key] = !!input.checked;
        } else if (input.type === 'text' || input.type === 'password') {
          draft[key] = input.value;
        } else {
          const raw = String(input.value || '').trim();
          if (raw === '') continue;
          const value = Number(raw);
          if (Number.isFinite(value)) draft[key] = value;
        }
      }
      return sanitizeCfg(draft);
    },

    saveFields() {
      const clean = this.readFields();
      for (const key of Object.keys(clean)) CFG[key] = clean[key];
      saveCfg();
      log('设置已保存', 'ok');
      if (S.running) S.quizFailedKey = '';
      applyLiveSettings();
      this.showView('main');
    },

    resetFields() {
      try {
        if (!W.confirm('恢复默认设置并立即保存？当前面板位置和收起状态会保留。')) return;
      } catch (_) {
        return;
      }
      const clean = sanitizeCfg(Object.assign({}, DEFAULTS, {
        panelPos: CFG.panelPos,
        minimized: CFG.minimized
      }));
      for (const key of Object.keys(clean)) CFG[key] = clean[key];
      saveCfg();
      if (S.running) S.quizFailedKey = '';
      this.fillFields();
      applyLiveSettings();
      log('已恢复默认设置', 'warn');
      this.renderStatus();
    },

    async checkUpdate() {
      const button = this.els.update;
      const api = W.__xwDesktopCheckUpdate;
      if (!button || typeof api !== 'function' || button.disabled) return;
      const original = button.textContent;
      button.disabled = true;
      button.textContent = '检查中…';
      try {
        const result = await api();
        const status = result && result.status;
        if (status === 'updated') {
          const version = result.version ? ' v' + result.version : '';
          log('已下载脚本更新' + version + '，刷新页面后生效', 'ok');
          let reload = false;
          try {
            const detail = result.notes ? '\n\n' + result.notes : '';
            reload = W.confirm('已下载脚本更新' + version + '。' + detail + '\n\n刷新页面后生效，现在就刷新吗？');
          } catch (_) {
            reload = false;
          }
          if (reload) {
            if (S.running) Session.touchPending(true);
            try { W.location.reload(); } catch (_) { /* 忽略 */ }
            return;
          }
        } else if (status === 'up-to-date') {
          log('当前脚本已是最新版本' + (result.version ? ' v' + result.version : ''), 'info');
        } else if (status === 'disabled') {
          log('当前未配置脚本更新地址', 'warn');
        } else {
          log('检查更新失败：' + (result && result.message ? result.message : '未知错误'), 'error');
        }
      } catch (error) {
        log('检查更新失败：' + (error && error.message ? error.message : String(error)), 'error');
      } finally {
        button.disabled = false;
        button.textContent = original;
      }
    },

    bind() {
      const { els, host } = this;
      els.start.addEventListener('click', () => {
        start('手动开始刷课', { manual: true });
      });
      els.stop.addEventListener('click', () => {
        if (S.running) stop('手动停止', { kind: 'idle' });
      });
      els.reload.addEventListener('click', () => {
        if (S.running) Session.touchPending(true);
        log(S.running ? '重新加载页面（运行中会自动续跑）' : '重新加载页面', 'info');
        setTimeout(() => {
          try { W.location.reload(); } catch (_) { /* 忽略 */ }
        }, 60);
      });
      els.settingsBtn.addEventListener('click', () => this.showView('settings'));
      els.back.addEventListener('click', () => this.showView('main'));
      els.save.addEventListener('click', () => this.saveFields());
      els.reset.addEventListener('click', () => this.resetFields());
      if (els.update) els.update.addEventListener('click', () => this.checkUpdate());
      els.diag.addEventListener('click', async () => {
        const button = els.diag;
        const original = button.textContent;
        button.disabled = true;
        const ok = await copyDiagnostics();
        button.disabled = false;
        button.textContent = ok ? '已复制' : '复制失败';
        log(ok ? '诊断信息已复制到剪贴板，可粘贴反馈' : '诊断信息复制失败，已输出到控制台', ok ? 'info' : 'warn');
        setTimeout(() => { button.textContent = original; }, 1500);
      });
      els.min.addEventListener('click', () => this.setMinimized(true));
      els.mini.addEventListener('click', () => this.setMinimized(false));

      els.header.addEventListener('pointerdown', (event) => {
        if (event.button !== undefined && event.button !== 0) return;
        if (event.target && event.target.closest && event.target.closest('button')) return;
        const rect = host.getBoundingClientRect();
        this.drag = {
          startX: event.clientX,
          startY: event.clientY,
          left: rect.left,
          top: rect.top,
          moved: false,
          pointerId: event.pointerId
        };
        try { event.preventDefault(); } catch (_) { /* 忽略 */ }
      });
      const onMove = (event) => {
        const drag = this.drag;
        if (!drag) return;
        const dx = event.clientX - drag.startX;
        const dy = event.clientY - drag.startY;
        if (!drag.moved && Math.abs(dx) + Math.abs(dy) < 4) return;
        drag.moved = true;
        const width = host.offsetWidth || 356;
        const height = host.offsetHeight || 40;
        const left = clamp(drag.left + dx, 4, Math.max(4, W.innerWidth - width - 4));
        const top = clamp(drag.top + dy, 4, Math.max(4, W.innerHeight - height - 4));
        host.style.left = left + 'px';
        host.style.top = top + 'px';
        host.style.right = 'auto';
        host.style.bottom = 'auto';
        if (event.cancelable) {
          try { event.preventDefault(); } catch (_) { /* 忽略 */ }
        }
      };
      const onUp = () => {
        const drag = this.drag;
        if (!drag) return;
        this.drag = null;
        if (!drag.moved) return;
        const rect = host.getBoundingClientRect();
        CFG.panelPos = { left: Math.round(rect.left), top: Math.round(rect.top) };
        saveCfg();
      };
      W.addEventListener('pointermove', onMove, true);
      W.addEventListener('pointerup', onUp, true);
      W.addEventListener('pointercancel', onUp, true);

      const stopEvents = ['click', 'mousedown', 'mouseup', 'pointerdown', 'touchstart', 'touchend', 'keydown', 'keyup', 'keypress', 'wheel', 'contextmenu'];
      for (const name of stopEvents) {
        host.addEventListener(name, (event) => {
          try { event.stopPropagation(); } catch (_) { /* 忽略 */ }
        }, false);
      }
    },

    applyPosition() {
      const host = this.host;
      if (CFG.panelPos) {
        host.style.left = CFG.panelPos.left + 'px';
        host.style.top = CFG.panelPos.top + 'px';
        host.style.right = 'auto';
        host.style.bottom = 'auto';
      } else {
        host.style.right = '16px';
        host.style.bottom = '16px';
        host.style.left = 'auto';
        host.style.top = 'auto';
      }
    },

    clampHost() {
      if (!this.host) return;
      try {
        const host = this.host;
        const width = host.offsetWidth || (CFG.minimized ? 56 : 356);
        const height = host.offsetHeight || 40;
        const rect = host.getBoundingClientRect();
        let left = rect.left;
        let top = rect.top;
        if (left + width > W.innerWidth - 4) left = W.innerWidth - width - 4;
        if (top + height > W.innerHeight - 4) top = W.innerHeight - height - 4;
        if (left < 4) left = 4;
        if (top < 4) top = 4;
        if (Math.abs(left - rect.left) > 0.5 || Math.abs(top - rect.top) > 0.5) {
          host.style.left = left + 'px';
          host.style.top = top + 'px';
          host.style.right = 'auto';
          host.style.bottom = 'auto';
        }
      } catch (_) { /* 忽略 */ }
    },

    showView(view) {
      const settings = view === 'settings';
      this.els.viewMain.hidden = settings;
      this.els.viewSettings.hidden = !settings;
      if (settings) {
        this.fillFields();
        this.renderBankInfo();
      } else {
        W.requestAnimationFrame(() => {
          try {
            this.els.log.scrollTop = this.els.log.scrollHeight;
          } catch (_) { /* 忽略 */ }
        });
      }
      W.requestAnimationFrame(() => this.clampHost());
    },

    renderBankInfo() {
      if (!this.els.bankInfo) return;
      const stats = QuestionBank.stats();
      this.els.bankInfo.textContent = stats.total > 0
        ? '本地题库已收录 ' + stats.total + ' 道视频弹题；进入含弹题的视频时会自动积累，弹题优先用题库作答。'
        : '本地题库暂无题目；进入含弹题的视频时会自动收录正确答案。';
    },

    setMinimized(minimized, silent) {
      CFG.minimized = !!minimized;
      if (!silent) saveCfg();
      this.host.classList.toggle('xw-mini', !!minimized);
      this.els.panel.hidden = !!minimized;
      this.els.mini.hidden = !minimized;
      this.host.style.width = minimized ? '56px' : '356px';
      this.host.style.height = minimized ? '56px' : 'auto';
      if (!silent) {
        W.requestAnimationFrame(() => this.clampHost());
      }
      this.renderStatus();
    },

    renderLogs() {
      if (!this.els.log) return;
      this.els.log.textContent = '';
      for (const entry of S.logs.slice(-120)) {
        appendLogEntry(entry);
      }
      this.els.log.scrollTop = this.els.log.scrollHeight;
    },

    renderStatus() {
      if (!this.built || !this.els) return;
      const kind = S.status.kind || 'idle';
      const text = S.status.text || '已停止';
      if (this.els.dot) this.els.dot.className = 'dot ' + kind;
      if (this.els.status) this.els.status.textContent = text;
      if (this.els.miniDot) this.els.miniDot.className = 'dot ' + kind;
      const pct = Number.isFinite(S.progressPct) ? clamp(S.progressPct, 0, 100) : 0;
      if (this.els.progress) {
        this.els.progress.style.width = pct + '%';
        this.els.progress.style.opacity = S.progressPct === null || S.progressPct === undefined ? '0.35' : '1';
      }
      if (this.els.count) {
        if (S.items && S.items.length) {
          const done = S.items.filter((item) => item.isDone).length;
          const current = S.currentIndex >= 0 ? ' · 当前 ' + (S.currentIndex + 1) : '';
          this.els.count.textContent = '节点 ' + S.items.length + ' · 已完成 ' + done + current;
        } else {
          this.els.count.textContent = '节点：未识别';
        }
      }
      if (this.els.speed) {
        const effective = S.running ? (S.effectiveSpeed || 1) : (Number(CFG.speed) || 1);
        let speedText = '倍速 ' + formatSpeed(effective) + '×';
        if (S.running && Number(CFG.speed) > 1 && effective <= 1.001) speedText += '（设置 ' + formatSpeed(CFG.speed) + '×）';
        if (CFG.forceSpeed && Number(CFG.speed) > 1) speedText += ' · 强制';
        this.els.speed.textContent = speedText;
      }
      if (this.els.cur) {
        let text = '';
        if (S.currentItem) text = '当前：' + S.currentItem.title;
        else if (S.running) text = '当前：等待识别学习节点…';
        else if (isLearnPage()) text = '点击「开始刷课」继续';
        else text = '请进入课程学习页（课程目录）后点击开始刷课';
        this.els.cur.textContent = text;
      }
      if (this.els.start) {
        this.els.start.disabled = !!S.running;
        this.els.start.textContent = S.running ? '运行中…' : '开始刷课';
      }
      if (this.els.stop) this.els.stop.disabled = !S.running;
    }
  };

  /* ------------------------------ 调试接口 ------------------------------ */

  function exposeDebugApi() {
    try {
      W.__xinweiShuake = {
        version: VERSION,
        cfg: CFG,
        state: S,
        net: netState,
        start: (manual) => start('调试开始', { manual: manual !== false }),
        stop: () => stop('调试停止', { kind: 'idle' }),
        tick,
        scan: () => Catalog.scan().map((item) => ({
          index: item.index,
          title: item.title,
          type: item.type,
          status: item.status,
          assessed: item.assessed,
          isDone: item.isDone,
          locked: item.locked,
          active: item.active
        })),
        diag: collectDiagnostics,
        copyDiag: copyDiagnostics,
        saveCfg
      };
    } catch (_) { /* 忽略 */ }
  }

  /* ------------------------------ 后台运行保护 ------------------------------ */

  let activityPulseDueAt = 0;
  let lastBackgroundBlurLogAt = 0;

  function installBackgroundGuard() {
    try {
      const proto = W.Document && W.Document.prototype;
      if (proto) {
        const overrideBoolean = (prop) => {
          const desc = Object.getOwnPropertyDescriptor(proto, prop);
          if (!desc || typeof desc.get !== 'function' || !desc.configurable) return;
          const nativeGet = desc.get;
          Object.defineProperty(proto, prop, {
            configurable: true,
            enumerable: desc.enumerable,
            get() { return CFG.backgroundGuard ? false : nativeGet.call(this); }
          });
        };
        const overrideState = (prop) => {
          const desc = Object.getOwnPropertyDescriptor(proto, prop);
          if (!desc || typeof desc.get !== 'function' || !desc.configurable) return;
          const nativeGet = desc.get;
          Object.defineProperty(proto, prop, {
            configurable: true,
            enumerable: desc.enumerable,
            get() { return CFG.backgroundGuard ? 'visible' : nativeGet.call(this); }
          });
        };
        overrideBoolean('hidden');
        overrideBoolean('webkitHidden');
        overrideState('visibilityState');
        overrideState('webkitVisibilityState');
        if (typeof proto.hasFocus === 'function') {
          const nativeHasFocus = proto.hasFocus;
          Object.defineProperty(proto, 'hasFocus', {
            configurable: true,
            writable: true,
            value: function () { return CFG.backgroundGuard ? true : nativeHasFocus.call(this); }
          });
        }
      }
    } catch (_) { /* 忽略 */ }

    try {
      const guarded = () => !!(CFG.backgroundGuard && S.running);
      W.addEventListener('blur', (event) => {
        if (!guarded()) return;
        event.stopImmediatePropagation();
        const now = Date.now();
        if (now - lastBackgroundBlurLogAt > 5 * 60 * 1000) {
          lastBackgroundBlurLogAt = now;
          log('窗口失去焦点，后台运行保护继续执行', 'info');
        }
      }, true);
      DOC.addEventListener('visibilitychange', (event) => {
        if (guarded()) event.stopImmediatePropagation();
      }, true);
      DOC.addEventListener('webkitvisibilitychange', (event) => {
        if (guarded()) event.stopImmediatePropagation();
      }, true);
    } catch (_) { /* 忽略 */ }
  }

  function maybeRunBackgroundActivity(now) {
    const ts = now || Date.now();
    if (!CFG.backgroundGuard || !S.running) {
      activityPulseDueAt = 0;
      return;
    }
    if (S.quizVisible || S.modalOpen || S.userPaused || S.reloading) return;
    if (!activityPulseDueAt) activityPulseDueAt = ts;
    if (ts < activityPulseDueAt) return;
    activityPulseDueAt = ts + 20000 + Math.floor(Math.random() * 25000);
    try {
      const media = pickMedia();
      const target = media || DOC.querySelector('.video-player, .document-container-box, .content, #content') || DOC.body;
      if (!target) return;
      let rect = { left: 0, top: 0, width: Number(W.innerWidth) || 1, height: Number(W.innerHeight) || 1 };
      try { rect = target.getBoundingClientRect(); } catch (_) { /* 忽略 */ }
      const width = Number(rect.width) > 0 ? Number(rect.width) : (Number(W.innerWidth) || 1);
      const height = Number(rect.height) > 0 ? Number(rect.height) : (Number(W.innerHeight) || 1);
      const x = Math.round((Number(rect.left) || 0) + width * (0.2 + Math.random() * 0.6));
      const y = Math.round((Number(rect.top) || 0) + height * (0.2 + Math.random() * 0.6));
      const init = { bubbles: true, cancelable: true, view: W, clientX: x, clientY: y, screenX: x, screenY: y };
      target.dispatchEvent(new W.MouseEvent('mousemove', init));
      if (typeof W.PointerEvent === 'function') {
        target.dispatchEvent(new W.PointerEvent('pointermove', Object.assign({
          pointerType: 'mouse', pointerId: 1, isPrimary: true
        }, init)));
      }
    } catch (_) { /* 忽略 */ }
  }

  installBackgroundGuard();

  /* ------------------------------ 启动 ------------------------------ */

  Net.install();

  function boot() {
    if (UI.built) return;
    try {
      UI.init();
      log('芯位刷课助手 v' + VERSION + ' 已加载（芯位蜜线/芯位教育）', 'ok');
      exposeDebugApi();
      bindPageEvents();
      heartbeat.start();
      const pending = Session.pending();
      if (pending && !Session.isStopped()) {
        log('检测到未完成的刷课会话，进入课程学习页后会自动续跑', 'info');
      } else if (Session.isStopped()) {
        log('上次刷课已手动停止，不会自动续跑；需要续跑请点「开始刷课」', 'info');
      }
      setTimeout(maybeAutoStart, 800);
    } catch (error) {
      try {
        console.error('[芯位刷课] 初始化失败', error);
      } catch (_) { /* 忽略 */ }
    }
  }

  if (DOC.readyState === 'loading') {
    DOC.addEventListener('DOMContentLoaded', boot, { once: true });
  } else {
    boot();
  }
})();
