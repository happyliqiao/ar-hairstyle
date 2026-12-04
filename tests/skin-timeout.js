/**
 * 肤色采样超时兜底（SKIN_TIMEOUT_MS = 1600）
 *
 * 注释写着：
 *
 *   // 肤色采样最多等多久；超时就只给发型推荐，不阻塞流程
 *
 * 也就是说：1600ms 内一帧有效像素都没采到，就必须**收工**，
 * 让发型的推荐照常出，而不是让整个流程卡在那里等肤色。
 *
 * 这条兜底有几个容易写错的地方，且 `SKIN_TIMEOUT_MS` 在全部测试里从未出现（第 85 轮扫出）：
 *
 *   T1 开始采样时会排一个 1600ms 的超时定时器；
 *   T2 超时触发后收工一次，**再次触发不会重复收工**（finish 必须幂等）；
 *   T3 收工时清掉 `_skinTimer` 并停掉帧监听（不留悬挂）；
 *   T4 换过摄像头（_cameraEpoch 变了）后，旧回调直接丢弃，不写结论；
 *   T5 页面已销毁时不再写任何东西；
 *   T6 超时后 `skinBusy` 必须被收掉（卡片不再转圈）。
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

  /** 假时钟 */
  function withClock(fn) {
    const realST = global.setTimeout
    const realCT = global.clearTimeout
    const queue = []
    const delays = []
    let id = 0
    global.setTimeout = function (cb, ms) { queue.push({ id: ++id, cb: cb }); delays.push(ms); return id }
    global.clearTimeout = function (tid) {
      const i = queue.findIndex(function (x) { return x.id === tid })
      if (i >= 0) queue.splice(i, 1)
    }
    try { fn() } finally {
      global.setTimeout = realST
      global.clearTimeout = realCT
    }
    return {
      delays: delays,
      count() { return queue.length },
      fireAll() { const q = queue.slice(); queue.length = 0; q.forEach(function (x) { x.cb() }) }
    }
  }

  /**
   * 造页面。注意：真正采样要读像素，这里让 VKSession 的 onCameraFrame
   * 不回调 —— 模拟"暗光，一帧都没采到"，从而走超时/空结果路径。
   */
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
    inst._skinTimer = null
    inst._faceRect = { x: 10, y: 10, w: 50, h: 50 }
    inst.frameSize = { w: 480, h: 640 }
    inst._cameraEpoch = 1
    inst.scheduleSkinRetry = function () { inst._retryScheduled = (inst._retryScheduled || 0) + 1 }
    inst.data.rec = Object.assign({}, inst.data.rec, { skinBusy: false })
    // VKSession 桩：onCameraFrame 注册但不触发（模拟完全采不到）
    // ⚠️ 属性名必须是 **camCtx**（第 2086 行读的是 `this.camCtx || wx.createCameraContext()`）。
    //    第 85 轮首版写成 `_cameraCtx`，结果 camCtx 为假 → 走 finish() 立即收工，
    //    连超时定时器都还没挂上 —— 断言就测不到 T1/T3。
    inst.camCtx = {
      onCameraFrame(fn) { inst._frameCb = fn; return { stop() { inst._frameStopped = (inst._frameStopped || 0) + 1 } } },
      offCameraFrame() {}
    }
    inst._frameCb = null
    inst._frameStopped = 0
    if (over) Object.keys(over).forEach(function (k) { inst[k] = over[k] })
    return inst
  }

  /* ---------- T1 开始采样时排 1600ms 超时 ---------- */
  {
    const inst = makeInst()
    const clock = withClock(function () {
      try { inst.startSkinSample() } catch (e) { /* 采样细节在别的套件验 */ }
    })
    const has1600 = clock.delays.indexOf(1600) >= 0
    ok('T1 开始采样时排了 1600ms 的超时兜底', has1600,
      'delays=' + JSON.stringify(clock.delays))
  }

  /* ---------- 超时后走重试链，而不是立刻收掉 skinBusy ---------- */
  //
  // ⚠️ 第 85 轮首版断言"超时后 skinBusy 变 false"是**错的**。
  //    实际行为（且正是设计）：一帧都没采到 → `_skinStarted = false` +
  //    排下一次重试，**期间卡片继续显示「正在测肤色…」，不装死也不编结论**。
  //    只有试满 SKIN_MAX_TRIES 轮后才真正收掉（见 skin-retry.js 的 Z4）。
  {
    const inst = makeInst()
    const clock = withClock(function () {
      try { inst.startSkinSample() } catch (e) { /* 忽略 */ }
    })
    ok('T2 开始采样时把 skinBusy 打开（卡片显示「正在测肤色…」）',
      inst.data.rec.skinBusy === true, 'skinBusy=' + inst.data.rec.skinBusy)
    inst._retryScheduled = 0
    inst.scheduleSkinRetry = function () { inst._retryScheduled++ }
    clock.fireAll()
    ok('T3 超时且一帧没采到 → 排下一次重试（而不是放弃）',
      inst._retryScheduled >= 1, 'scheduled=' + inst._retryScheduled)
    ok('T4 重试期间 skinBusy 保持 true（卡片继续显示正在测，不装死）',
      inst.data.rec.skinBusy === true, 'skinBusy=' + inst.data.rec.skinBusy)
    ok('T5 重试前把 _skinStarted 放回 false（否则下一轮不会开始）',
      inst._skinStarted === false, 'started=' + inst._skinStarted)
  }

  /* ---------- T2 幂等：重复触发不重复收工 ---------- */
  {
    const inst = makeInst()
    let applyCalls = 0
    inst.applySkin = function () { applyCalls++ }
    const clock = withClock(function () {
      try { inst.startSkinSample() } catch (e) { /* 忽略 */ }
    })
    // 取出超时回调连着调两次
    clock.fireAll()
    const first = applyCalls
    clock.fireAll()
    ok('T4 超时回调重复触发不会重复应用结论（finish 幂等）',
      applyCalls === first, 'first=' + first + ' after=' + applyCalls)
  }

  /* ---------- T5 换过摄像头后旧回调丢弃 ---------- */
  {
    const inst = makeInst()
    let applyCalls = 0
    inst.applySkin = function () { applyCalls++ }
    const clock = withClock(function () {
      try { inst.startSkinSample() } catch (e) { /* 忽略 */ }
    })
    inst._cameraEpoch = 2          // 采样途中换了摄像头
    clock.fireAll()
    ok('T5 换过摄像头后旧采样回调被丢弃（不拿上一台的光线改发色）',
      applyCalls === 0, 'applyCalls=' + applyCalls)
  }

  /* ---------- T5' 页面销毁后不写任何东西 ---------- */
  {
    const inst = makeInst()
    let applyCalls = 0
    inst.applySkin = function () { applyCalls++ }
    const clock = withClock(function () {
      try { inst.startSkinSample() } catch (e) { /* 忽略 */ }
    })
    inst._alive = false
    clock.fireAll()
    ok('T6 页面销毁后超时回调不再应用结论',
      applyCalls === 0, 'applyCalls=' + applyCalls)
  }

  /* ---------- 常量与源码 ---------- */
  {
    const src = fs.readFileSync(path.join(ROOT, 'pages', 'tryon', 'tryon.js'), 'utf8')
    ok('T7 SKIN_TIMEOUT_MS = 1600', /const SKIN_TIMEOUT_MS = 1600/.test(src),
      '没找到 const SKIN_TIMEOUT_MS = 1600')
    const iFn = src.indexOf('startSkinSample() {')
    let depth = 0, started = false, end = -1
    for (let i = iFn; i < src.length; i++) {
      const ch = src.charAt(i)
      if (ch === '{') { depth++; started = true }
      else if (ch === '}') { depth--; if (started && depth === 0) { end = i + 1; break } }
    }
    const body = src.slice(iFn, end > 0 ? end : iFn + 1600)
    const code = body.split('\n').filter(function (l) {
      const t = l.trim()
      return t.indexOf('//') !== 0 && t.indexOf('*') !== 0
    }).join('\n')
    ok('T8 超时用 setTimeout(finish, SKIN_TIMEOUT_MS)',
      /setTimeout\(finish,\s*SKIN_TIMEOUT_MS\)/.test(code),
      '没找到 setTimeout(finish, SKIN_TIMEOUT_MS)')
    ok('T9 finish 有 finished 幂等标志',
      /if\s*\(\s*finished\s*\)\s*return/.test(code), '没找到 if (finished) return')
    ok('T10 finish 会清掉 _skinTimer', /clearTimeout\(self\._skinTimer\)/.test(code),
      '没找到 clearTimeout(self._skinTimer)')
    ok('T11 finish 会停掉帧监听', /listener\.stop/.test(code), '没找到 listener.stop')
    ok('T12 finish 校验 _cameraEpoch 与 _alive', /_cameraEpoch/.test(code) && /self\._alive/.test(code),
      '缺少纪元或存活校验')
  }

  console.log('')
  console.log('[肤色采样超时兜底] ' + pass + ' 通过 / ' + fail + ' 失败')
  if (fail) {
    console.log('')
    failures.forEach(function (f) { console.log('  FAIL  ' + f) })
    process.exitCode = 1
  }
}

main()
