/**
 * 推荐重试预算（REC_MAX_RETRY / REC_RETRY_MS / REC_SETTLE_MS）
 *
 * `maybeRecommend` 在"脸已对齐、但脸型还没测出来"时会走重试链。
 * 代码注释记录了一个很典型的教训：
 *
 *   // 原来的写法是一用尽就 `_recDone = true`，等于「进页面时先转了下头」
 *   // 就把整个功能永久关掉。而**转侧脸看看效果，恰恰是试发型时最自然的动作**，
 *   // 用户看到的却是「说好的自动匹配一次都没出现」。
 *
 * 现在：预算内按 REC_RETRY_MS 重试；**预算用尽后不再定死，而是改为每帧看估计器** ——
 * 用户把脸摆正、攒够正脸帧时立刻接上。
 *
 * 这三个常量（`REC_SETTLE_MS`=600 / `REC_RETRY_MS`=700 / `REC_MAX_RETRY`=4）
 * 在全部测试里**从未出现过**（第 83 轮扫全仓常量发现的）。
 * 如果 `REC_MAX_RETRY` 被改成 0，进页面转一下头就又回到"永久关掉"的老问题。
 *
 * 守六件事：
 *   W1 第一次对齐排的是 REC_SETTLE_MS（600ms），不是立即推荐；
 *   W2 预算内的重试排 REC_RETRY_MS（700ms）；
 *   W3 预算用尽后不再排定时器；
 *   W4 **预算用尽后不允许把 _recDone 置位**（否则永久关掉功能）；
 *   W5 预算用尽后，一旦估计器 ready 就立刻 runRecommend（每帧接上）；
 *   W6 常量取值为 600 / 700 / 4。
 */
const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '..')

let pass = 0
let fail = 0
const failures = []
function ok(name, cond, extra) {
  if (cond) pass++
  else { fail++; failures.push(name + (extra ? '  -> ' + extra : '')) }
}

function main() {
  const storage = {}

  global.wx = {
    getStorageSync(k) { return Object.prototype.hasOwnProperty.call(storage, k) ? storage[k] : '' },
    setStorageSync(k, v) { storage[k] = v },
    removeStorageSync(k) { delete storage[k] },
    getStorageInfoSync() { return { keys: Object.keys(storage), currentSize: 1, limitSize: 10240 } },
    getSystemInfoSync() { return { platform: 'android', statusBarHeight: 24, screenHeight: 844, pixelRatio: 2, safeArea: { bottom: 810 } } },
    getWindowInfo() { return { statusBarHeight: 24, screenHeight: 844, windowWidth: 375, windowHeight: 667, pixelRatio: 2, safeArea: { top: 24, left: 0, right: 375, bottom: 810 } } },
    getMenuButtonBoundingClientRect() { return { top: 28, bottom: 60, height: 32, width: 87, left: 296, right: 383 } },
    getSetting(o) { if (o && o.success) o.success({ authSetting: { 'scope.camera': true } }) },
    authorize(o) { if (o && o.success) o.success({}) },
    showToast() {}, showModal() {}, openSetting() {},
    navigateBack() {}, navigateTo() {}, switchTab() {}, redirectTo() {},
    getFileSystemManager() {
      return {
        getFileInfo(o) { if (o && o.success) o.success({ size: 300 * 1024 }) },
        saveFile(o) { if (o && o.success) o.success({ savedFilePath: 'store://p.jpg' }) },
        removeSavedFile(o) { if (o && o.success) o.success({}) }
      }
    },
    getSavedFileList(o) { if (o && o.success) o.success({ fileList: [] }) },
    onNetworkStatusChange() {},
    nextTick(fn) { if (fn) fn() },
    getUpdateManager() { return { onCheckForUpdate() {}, onUpdateReady() {}, onUpdateFailed() {}, applyUpdate() {} } },
    onMemoryWarning() {}
  }
  global.getApp = function () { return { globalData: {}, flushUpdate() {} } }
  global.getCurrentPages = function () { return [] }
  if (typeof global.Path2D === 'undefined') {
    global.Path2D = class { moveTo() {} lineTo() {} bezierCurveTo() {} closePath() {} }
  }

  let pageObj = null
  global.Page = function (o) { pageObj = o }
  require(path.join(ROOT, 'pages', 'tryon', 'tryon.js'))

  /** 假时钟：记录每次 setTimeout 的延迟，方便断言"排的是 600 还是 700" */
  function withClock(fn) {
    const realST = global.setTimeout
    const delays = []
    const cbs = []
    global.setTimeout = function (cb, ms) { delays.push(ms); cbs.push(cb); return delays.length }
    try { fn() } finally { global.setTimeout = realST }
    return {
      delays: delays,
      fire() { const c = cbs.slice(); cbs.length = 0; c.forEach(function (x) { x() }) },
      count() { return cbs.length }
    }
  }

  function makeInst(over) {
    const inst = Object.create(pageObj)
    inst.data = JSON.parse(JSON.stringify(pageObj.data))
    inst.setData = function (patch, cb) {
      Object.keys(patch || {}).forEach(function (k) { inst.data[k] = patch[k] })
      if (cb) cb()
    }
    inst._alive = true
    inst._recDone = false
    inst._recTimer = null
    inst._recTries = 0
    inst._recPending = false
    inst._align = { state: 'locked' }
    inst._shape = { get: function () { return { ready: false } } }
    inst._ranRecommend = 0
    inst.runRecommend = function () { inst._ranRecommend++ }
    inst.data.isDevtools = false
    inst.data.manualOn = false
    inst.data.adjustMode = false
    if (over) Object.keys(over).forEach(function (k) { inst[k] = over[k] })
    return inst
  }

  /* ---------- W1 第一次对齐排 600ms ---------- */
  {
    const inst = makeInst()
    const clock = withClock(function () { inst.maybeRecommend() })
    ok('W1 第一次对齐排的是 REC_SETTLE_MS（600ms）',
      clock.count() === 1 && clock.delays[0] === 600,
      'delays=' + JSON.stringify(clock.delays))
  }

  /* ---------- W2 预算内重试排 700ms ---------- */
  {
    const inst = makeInst({ _recTries: 1 })
    // 估计器还没 ready → 走重试分支
    const clock = withClock(function () { inst.maybeRecommend() })
    ok('W2 预算内的重试排的是 REC_RETRY_MS（700ms）',
      clock.count() === 1 && clock.delays[0] === 700,
      'delays=' + JSON.stringify(clock.delays))
    ok('W3 重试分支会累加重试次数', inst._recTries === 2, 'tries=' + inst._recTries)
  }

  /* ---------- W3 预算用尽 → 不再排定时器，也绝不能置位 _recDone ---------- */
  {
    const inst = makeInst({ _recTries: 4 })
    const clock = withClock(function () { inst.maybeRecommend() })
    ok('W4 预算用尽（已达 4 次）后不再排定时器', clock.count() === 0,
      'timers=' + clock.count())
    ok('W5 预算用尽后**不能**把 _recDone 置位（否则功能永久关掉）',
      inst._recDone === false, '_recDone=' + inst._recDone)
  }

  /* ---------- W4 预算用尽后，估计器 ready 时立刻接上 ---------- */
  {
    const inst = makeInst({ _recTries: 4 })
    inst._shape = { get: function () { return { ready: true } } }
    const realST = global.setTimeout
    global.setTimeout = function () { return 1 }
    try { inst.maybeRecommend() } finally { global.setTimeout = realST }
    ok('W6 预算用尽后，脸摆正（ready）时立刻推荐（每帧接上）',
      inst._ranRecommend === 1, 'ran=' + inst._ranRecommend)
  }

  /* ---------- W5 常量取值 ---------- */
  {
    const src = fs.readFileSync(path.join(ROOT, 'pages', 'tryon', 'tryon.js'), 'utf8')
    ok('W7 REC_SETTLE_MS = 600', /const REC_SETTLE_MS = 600/.test(src))
    ok('W8 REC_RETRY_MS = 700', /const REC_RETRY_MS = 700/.test(src))
    ok('W9 REC_MAX_RETRY = 4', /const REC_MAX_RETRY = 4/.test(src))
  }

  /* ---------- W6 源码：预算用尽分支里不许出现 _recDone = true ---------- */
  {
    const src = fs.readFileSync(path.join(ROOT, 'pages', 'tryon', 'tryon.js'), 'utf8')
    const iFn = src.indexOf('maybeRecommend() {')
    let depth = 0, started = false, end = -1
    for (let i = iFn; i < src.length; i++) {
      const ch = src.charAt(i)
      if (ch === '{') { depth++; started = true }
      else if (ch === '}') { depth--; if (started && depth === 0) { end = i + 1; break } }
    }
    const body = src.slice(iFn, end > 0 ? end : iFn + 1500)
    // 去掉注释后再判，注释里写着「原来是一用尽就 _recDone = true」
    const code = body.split('\n').filter(function (l) {
      const t = l.trim()
      return t.indexOf('//') !== 0 && t.indexOf('*') !== 0
    }).join('\n')
    ok('W10 预算用尽后没有把 _recDone 置位（注释里提到老写法不算）',
      !/this\._recDone\s*=\s*true/.test(code),
      '代码里出现了 this._recDone = true')
  }

  console.log('')
  console.log('[推荐重试预算] ' + pass + ' 通过 / ' + fail + ' 失败')
  if (fail) {
    console.log('')
    failures.forEach(function (f) { console.log('  FAIL  ' + f) })
    process.exitCode = 1
  }
}

main()
