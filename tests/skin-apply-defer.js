/**
 * 拍照期间的肤色结论推迟（applySkin / SKIN_APPLY_MAX_TRIES）
 *
 * 肤色采样是异步的，结果很可能**正好落在按下快门之后那几百毫秒里**。
 * 那时如果立刻改发色，照片和预览就对不上了。所以 `applySkin` 会：
 *
 *   - 拍照中 → 每 **500ms** 再试一次（递归挂定时器）
 *   - 但**最多推迟 8 次**（4 秒），超过就放弃这次结论，
 *     并把「正在测肤色…」收掉 —— 「不装死，也不编结论」
 *
 * 注释写明了为什么必须有上限：
 *
 *   // 拍摄链路真的卡住时不能无限递归挂定时器。
 *
 * `SKIN_APPLY_MAX_TRIES = 8` 在全部测试里**从未出现过**（第 84 轮扫出来的）。
 * 如果这个上限丢了（或写成 Infinity），拍照一旦卡住就会**每 500ms 无限递归**，
 * 一直挂定时器、`skinBusy` 永远不收 —— 用户看到的是一直转圈。
 *
 * 守五件事：
 *   A1 拍照中不立刻应用，而是排 500ms 后重试；
 *   A2 推迟次数在累加；
 *   A3 **超过 8 次后放弃**：不再排新定时器；
 *   A4 放弃时把 `_skinApplyTries` 归零并收掉 `skinBusy`（卡片不装死）；
 *   A5 不在拍照时立刻应用（不排定时器）。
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

  /** 假时钟：记录延迟并能触发 */
  function withClock(fn) {
    const realST = global.setTimeout
    const delays = []
    const cbs = []
    global.setTimeout = function (cb, ms) { delays.push(ms); cbs.push(cb); return delays.length }
    try { fn() } finally { global.setTimeout = realST }
    return {
      delays: delays,
      count() { return cbs.length },
      fire() { const c = cbs.slice(); cbs.length = 0; c.forEach(function (x) { x() }) }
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
    inst._skinApplyTries = 0
    inst._skinApplyTimer = null
    // 默认：正在拍照
    inst.data.shooting = true
    inst.data.rec = Object.assign({}, inst.data.rec, { skinBusy: true })
    if (over) Object.keys(over).forEach(function (k) { inst[k] = over[k] })
    return inst
  }

  /* ---------- A1 拍照中 → 不立刻应用，排 500ms ---------- */
  {
    const inst = makeInst()
    const clock = withClock(function () { inst.applySkin({ tone: 'warm', confident: true }) })
    ok('A1 拍照中不立刻应用，而是排一个 500ms 的定时器',
      clock.count() === 1 && clock.delays[0] === 500,
      'delays=' + JSON.stringify(clock.delays))
    ok('A2 推迟次数在累加', inst._skinApplyTries === 1, 'tries=' + inst._skinApplyTries)
    ok('A3 拍照中不改 currentColor（照片和预览要对得上）',
      inst.data.currentColor === pageObj.data.currentColor,
      'color=' + inst.data.currentColor)
  }

  /* ---------- A2 上限：第 9 次推迟时放弃 ---------- */
  //
  // 第一次进入时 tries=1，第 9 次进入时 tries=9 > 8 → 放弃。
  {
    const inst = makeInst({ _skinApplyTries: 8 })
    const clock = withClock(function () { inst.applySkin({ tone: 'warm', confident: true }) })
    ok('A4 超过 8 次推迟后**不再排新定时器**（否则每 500ms 无限递归）',
      clock.count() === 0, 'timers=' + clock.count())
    ok('A5 放弃时把推迟次数归零', inst._skinApplyTries === 0, 'tries=' + inst._skinApplyTries)
    ok('A6 放弃时收掉「正在测肤色…」，卡片不装死',
      inst.data.rec.skinBusy === false, 'skinBusy=' + inst.data.rec.skinBusy)
  }

  /* ---------- A3 第 8 次推迟仍然允许（边界） ---------- */
  {
    const inst = makeInst({ _skinApplyTries: 7 })
    const clock = withClock(function () { inst.applySkin({ tone: 'warm', confident: true }) })
    ok('A7 第 8 次推迟仍在额度内（继续排定时器）',
      clock.count() === 1, 'timers=' + clock.count())
    ok('A8 第 8 次推迟后 tries 变成 8', inst._skinApplyTries === 8, 'tries=' + inst._skinApplyTries)
  }

  /* ---------- A4 不在拍照时立刻应用 ---------- */
  {
    const inst = makeInst()
    inst.data.shooting = false
    const clock = withClock(function () { inst.applySkin({ tone: 'warm', confident: true }) })
    ok('A9 不在拍照时不排推迟定时器（应立即应用）',
      clock.count() === 0, 'timers=' + clock.count())
  }

  /* ---------- A5 常量与源码 ---------- */
  {
    const src = fs.readFileSync(path.join(ROOT, 'pages', 'tryon', 'tryon.js'), 'utf8')
    ok('A10 SKIN_APPLY_MAX_TRIES = 8', /const SKIN_APPLY_MAX_TRIES = 8/.test(src),
      '没找到 const SKIN_APPLY_MAX_TRIES = 8')
    const iFn = src.indexOf('applySkin(skin) {')
    let depth = 0, started = false, end = -1
    for (let i = iFn; i < src.length; i++) {
      const ch = src.charAt(i)
      if (ch === '{') { depth++; started = true }
      else if (ch === '}') { depth--; if (started && depth === 0) { end = i + 1; break } }
    }
    const body = src.slice(iFn, end > 0 ? end : iFn + 900)
    // 过滤注释后判断：拍照分支里必须有 > SKIN_APPLY_MAX_TRIES 的守卫
    const code = body.split('\n').filter(function (l) {
      const t = l.trim()
      return t.indexOf('//') !== 0 && t.indexOf('*') !== 0
    }).join('\n')
    ok('A11 拍照分支里有 > SKIN_APPLY_MAX_TRIES 的守卫',
      /_skinApplyTries\s*>\s*SKIN_APPLY_MAX_TRIES/.test(code),
      '没找到 _skinApplyTries > SKIN_APPLY_MAX_TRIES')
    ok('A12 推迟定时器是 500ms', /}, 500\)/.test(code), '没找到 }, 500)')
  }

  console.log('')
  console.log('[拍照期间的肤色结论推迟] ' + pass + ' 通过 / ' + fail + ' 失败')
  if (fail) {
    console.log('')
    failures.forEach(function (f) { console.log('  FAIL  ' + f) })
    process.exitCode = 1
  }
}

main()
