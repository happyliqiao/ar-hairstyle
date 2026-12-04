/**
 * 肤色采样的重试链（tryon.startSkinSample）
 *
 * 肤色采样（判断该推荐什么发色）在**暗光/逆光/脸偏出框**时会失败 ——
 * 144 个采样点一个都过不了肤色规则。代码注释写着一句很重要的话：
 *
 *   // 原来一轮失败就永久关闭，等于「发色匹配」对暗光用户整场不存在。
 *
 * 所以现在的设计是：**最多重试 SKIN_MAX_TRIES = 3 轮，间隔 2.5 秒**。
 * 用户挪到窗边只要两秒，这个重试就把功能救回来了。
 *
 * 而 `SKIN_MAX_TRIES` 这个常量在全部测试里**一次都没出现过**（第 82 轮扫出来的），
 * 也就是说"最多试几轮"和"试满后要收掉 skinBusy"这两件事没人守。
 *
 * 另一个被注释标注过的坑：
 *
 *   // 守卫必须放在置位之前。原来先 `_skinStarted = true` 再判 `_faceRect`：
 *   // 万一调用的那一刻人脸框还没算出来，这个开关就永久关上了，之后再也不会采样。
 *
 * 守五件事：
 *   Z1 已经采过（_skinStarted）就直接返回；
 *   Z2 试满 SKIN_MAX_TRIES 轮后不再采样；
 *   Z3 **试满且还在 skinBusy 时，把它收掉**（否则卡片永远转圈）；
 *   Z4 人脸框还没准备好时**不能**把 _skinStarted 置位（否则永久不再采样）；
 *   Z5 人脸框没准备好时要记一次重试并排下一次。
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
  const toasts = []

  global.wx = {
    getStorageSync(k) { return Object.prototype.hasOwnProperty.call(storage, k) ? storage[k] : '' },
    setStorageSync(k, v) { storage[k] = v },
    removeStorageSync(k) { delete storage[k] },
    getStorageInfoSync() { return { keys: Object.keys(storage), currentSize: 1, limitSize: 10240 } },
    getSystemInfoSync() { return { platform: 'android', statusBarHeight: 24, screenHeight: 844, pixelRatio: 2, safeArea: { bottom: 810 } } },
    getWindowInfo() { return { statusBarHeight: 24, screenHeight: 844, windowWidth: 375, windowHeight: 667, pixelRatio: 2, safeArea: { top: 24, left: 0, right: 375, bottom: 810 } } },
    getMenuButtonBoundingClientRect() { return { top: 28, bottom: 60, height: 32, width: 87, left: 296, right: 383 } },
    createVKSession() {
      return {
        start() {}, stop() {}, destroy() {},
        on() {}, off() {},
        getCameraBuffer() { return null }
      }
    },
    getSetting(o) { if (o && o.success) o.success({ authSetting: { 'scope.camera': true } }) },
    authorize(o) { if (o && o.success) o.success({}) },
    showToast(o) { toasts.push(o && o.title) },
    showModal() {}, openSetting() {},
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

  function withClock(fn) {
    const realST = global.setTimeout
    const queue = []
    global.setTimeout = function (cb) { queue.push(cb); return queue.length }
    try { fn() } finally { global.setTimeout = realST }
    return { count() { return queue.length }, drain() { queue.length = 0 } }
  }

  function makeInst(over) {
    const inst = Object.create(pageObj)
    inst.data = JSON.parse(JSON.stringify(pageObj.data))
    inst.setData = function (patch, cb) {
      Object.keys(patch || {}).forEach(function (k) { inst.data[k] = patch[k] })
      if (cb) cb()
    }
    inst._alive = true
    inst._skinStarted = false
    inst._skinTries = 0
    inst._faceRect = { x: 10, y: 10, w: 50, h: 50 }
    inst.frameSize = { w: 480, h: 640 }
    inst._cameraEpoch = 1
    // 真正的采样（读像素）换成空实现 —— 本套件只验重试链的状态机
    inst._samplePixels = function () {}
    inst.scheduleSkinRetry = function () { inst._retryScheduled = (inst._retryScheduled || 0) + 1 }
    inst.data.rec = Object.assign({}, inst.data.rec, { skinBusy: false })
    if (over) Object.keys(over).forEach(function (k) { inst[k] = over[k] })
    return inst
  }

  /* ---------- Z1 已开始采样 → 直接返回 ---------- */
  {
    const inst = makeInst({ _skinStarted: true })
    let setDataCalled = false
    const orig = inst.setData
    inst.setData = function (p, cb) { setDataCalled = true; orig.call(inst, p, cb) }
    inst.startSkinSample()
    ok('Z1 已经采过时直接返回（不重复采样）',
      inst._skinTries === 0 && !setDataCalled,
      'tries=' + inst._skinTries + ' setData=' + setDataCalled)
  }

  /* ---------- Z2 试满上限 → 不再采样 ---------- */
  {
    const inst = makeInst({ _skinTries: 3, _skinStarted: false })
    inst.startSkinSample()
    ok('Z2 试满 3 轮后不再采样（_skinStarted 不被置位）',
      inst._skinStarted === false, 'started=' + inst._skinStarted)
    ok('Z3 试满后不再记新的重试',
      inst._skinTries === 3, 'tries=' + inst._skinTries)
  }

  /* ---------- Z3' 试满且还在 skinBusy → 收掉转圈 ---------- */
  {
    const inst = makeInst({ _skinTries: 3, _skinStarted: false })
    inst.data.rec = Object.assign({}, inst.data.rec, { skinBusy: true })
    inst.startSkinSample()
    ok('Z4 试满且卡片还在转圈时把它收掉（否则永远转圈）',
      inst.data.rec.skinBusy === false, 'skinBusy=' + inst.data.rec.skinBusy)
  }

  /* ---------- Z4' 人脸框没准备好 → 绝不能置位 _skinStarted ---------- */
  //
  // 这是注释里记录过的历史 bug：先置位再判框，框没算出来的那一刻
  // 开关就永久关上了，之后**再也不会采样**。
  {
    const inst = makeInst({ _faceRect: null })
    inst.startSkinSample()
    ok('Z5 人脸框没准备好时不能把 _skinStarted 置位（否则永久不再采样）',
      inst._skinStarted === false, 'started=' + inst._skinStarted)
    ok('Z6 但要把这次算进重试次数', inst._skinTries === 1, 'tries=' + inst._skinTries)
    ok('Z7 并排下一次重试', (inst._retryScheduled || 0) === 1,
      'scheduled=' + inst._retryScheduled)
  }

  /* ---------- Z5' frameSize 没准备好 → 同样不置位 ---------- */
  {
    const inst = makeInst({ frameSize: null })
    inst.startSkinSample()
    ok('Z8 frameSize 没准备好时也不能置位', inst._skinStarted === false,
      'started=' + inst._skinStarted)
  }

  /* ---------- Z6' 条件齐备 → 开始采样；采不到会重置并排重试 ---------- */
  //
  // ⚠️ 这里不能断言"调用后 _skinStarted === true"。
  //    我的桩没有真实像素 buffer，采样必然失败，而**失败路径会刻意把它重置为 false**
  //    （第 2076 行：一帧有效像素都没采到 → 允许重试 → 先把开关放回去）。
  //    这正是本套件要验证的设计，所以断言的是"重置 + 排了下一次重试"。
  {
    const inst = makeInst({ _skinTries: 0 })
    inst.startSkinSample()
    ok('Z9 条件齐备时会真的开始采样（记了一次尝试）',
      inst._skinTries === 1, 'tries=' + inst._skinTries)
    ok('Z10 采样失败后把 _skinStarted 放回 false（否则再也不会重试）',
      inst._skinStarted === false, 'started=' + inst._skinStarted)
    ok('Z11 采样失败且未达上限时会排下一次重试',
      (inst._retryScheduled || 0) >= 1, 'scheduled=' + inst._retryScheduled)
  }

  /* ---------- Z7' 源码：上限常量是 3，且守卫在置位之前 ---------- */
  {
    const src = fs.readFileSync(path.join(ROOT, 'pages', 'tryon', 'tryon.js'), 'utf8')
    ok('Z10 SKIN_MAX_TRIES 是 3', /const SKIN_MAX_TRIES = 3/.test(src),
      '没找到 const SKIN_MAX_TRIES = 3')

    const iFn = src.indexOf('startSkinSample() {')
    let depth = 0, started = false, end = -1
    for (let i = iFn; i < src.length; i++) {
      const ch = src.charAt(i)
      if (ch === '{') { depth++; started = true }
      else if (ch === '}') { depth--; if (started && depth === 0) { end = i + 1; break } }
    }
    const body = src.slice(iFn, end > 0 ? end : iFn + 1200)
    const iFaceRect = body.indexOf('!this._faceRect')
    // ⚠️ 不能用 indexOf('this._skinStarted = true')：注释里也写着这句话
    //    （"原来先 `_skinStarted = true` 再判 `_faceRect`"），会命中注释。
    //    用行首缩进 + 非注释的判断。
    const lines2 = body.split('\n')
    let iStarted = -1
    for (let i = 0; i < lines2.length; i++) {
      const t = lines2[i].trim()
      if (t.indexOf('//') === 0 || t.indexOf('*') === 0) continue
      if (/^this\._skinStarted\s*=\s*true/.test(t)) { iStarted = body.indexOf(lines2[i]); break }
    }
    ok('Z12 人脸框守卫在 _skinStarted 置位之前（顺序反了会永久不再采样）',
      iFaceRect > 0 && iStarted > 0 && iFaceRect < iStarted,
      'faceRect=' + iFaceRect + ' started=' + iStarted)
    ok('Z13 试满判断用的是 >= SKIN_MAX_TRIES', /_skinTries >= SKIN_MAX_TRIES/.test(body),
      '没找到 _skinTries >= SKIN_MAX_TRIES')
    ok('Z14 采样失败路径会把 _skinStarted 放回 false 以便重试',
      /self\._skinStarted\s*=\s*false/.test(body), '没找到失败路径的重置')
  }

  console.log('')
  console.log('[肤色采样重试链] ' + pass + ' 通过 / ' + fail + ' 失败')
  if (fail) {
    console.log('')
    failures.forEach(function (f) { console.log('  FAIL  ' + f) })
    process.exitCode = 1
  }
}

main()
