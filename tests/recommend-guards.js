/**
 * 推荐触发的守卫（tryon.maybeRecommend）
 *
 * `maybeRecommend` 有 **7 个提前返回的守卫**，每个都对应一个
 * "此刻不该弹卡片"的具体场景：
 *
 *   G1 `_recDone`        本场已经给过结论了，不重复弹
 *   G2 `_recTimer`       600ms 结算定时器在跑，等它跑完再说
 *   G3 `isDevtools`      开发者工具里不弹（调试时挡视线）
 *   G4 `manualOn`        用户开了手动定位，别自动换款
 *   G5 `adjustMode`      用户正在拖滑块 —— 换款会把 size 复位，刚调的 150% 会跳回 100%
 *   G6 `_align` 未 locked 脸没对准框，此刻推荐等于瞎猜
 *   G7 重试预算用尽     `_recTries > 0` 后不再定时，改看估计器
 *
 * 现有测试（`face-match.js` I10）**只验了 G6 的静态字符串**
 * （正则里能看到 `state === 'locked'`），其余六条没有任何行为断言。
 *
 * 第 81 轮补行为断言：直接调 `maybeRecommend`，确认不该弹的时候**真的不弹**。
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

  /** 假时钟：记录所有排队的定时器 */
  function withClock(fn) {
    const realST = global.setTimeout
    const queue = []
    global.setTimeout = function (cb) { queue.push(cb); return queue.length }
    try { fn() } finally { global.setTimeout = realST }
    return {
      count() { return queue.length },
      fireAll() { const q = queue.slice(); queue.length = 0; q.forEach(function (cb) { cb() }) }
    }
  }

  /**
   * 造一个"按默认可推荐"的页面：
   * 脸已对齐、不是开发者工具、没开手动定位、不在微调、没给过结论。
   * 每个用例再单独破坏其中一条，验证对应守卫生效。
   */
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
    inst._shape = { get: function () { return { ready: true } } }
    // runRecommend 用计数替代，避免真的去算匹配
    inst._ranRecommend = 0
    inst.runRecommend = function () { inst._ranRecommend++ }
    inst.data.isDevtools = false
    inst.data.manualOn = false
    inst.data.adjustMode = false
    if (over) Object.keys(over).forEach(function (k) { inst[k] = over[k] })
    return inst
  }

  /* ---------- 基准：所有条件都满足时，600ms 后确实会推荐 ---------- */
  {
    const inst = makeInst()
    const clock = withClock(function () { inst.maybeRecommend() })
    ok('G0 条件都满足时排了一个 600ms 结算定时器', clock.count() === 1, 'timers=' + clock.count())
    clock.fireAll()
    ok('G1 定时器触发后调用了 runRecommend', inst._ranRecommend === 1, 'ran=' + inst._ranRecommend)
  }

  /* ---------- G_1 已给过结论 ---------- */
  {
    const inst = makeInst({ _recDone: true })
    const clock = withClock(function () { inst.maybeRecommend() })
    ok('G2 已经给过结论（_recDone）时不再排定时器', clock.count() === 0, 'timers=' + clock.count())
  }

  /* ---------- G_2 结算定时器在跑 ---------- */
  {
    const inst = makeInst({ _recTimer: 99 })
    const clock = withClock(function () { inst.maybeRecommend() })
    ok('G3 结算定时器已在跑（_recTimer）时不重复排', clock.count() === 0, 'timers=' + clock.count())
  }

  /* ---------- G_3 开发者工具 ---------- */
  {
    const inst = makeInst()
    inst.data.isDevtools = true
    const clock = withClock(function () { inst.maybeRecommend() })
    ok('G4 开发者工具里不排定时器（调试时别挡视线）', clock.count() === 0, 'timers=' + clock.count())
  }

  /* ---------- G_4 手动定位 ---------- */
  {
    const inst = makeInst()
    inst.data.manualOn = true
    const clock = withClock(function () { inst.maybeRecommend() })
    ok('G5 开了手动定位时不自动推荐', clock.count() === 0, 'timers=' + clock.count())
  }

  /* ---------- G_5 正在微调 → 只记 pending，不排定时器 ---------- */
  {
    const inst = makeInst()
    inst.data.adjustMode = true
    const clock = withClock(function () { inst.maybeRecommend() })
    ok('G6 微调中不立刻推荐（换款会把 size 复位）', clock.count() === 0, 'timers=' + clock.count())
    ok('G7 微调中记下 _recPending，等收起再算', inst._recPending === true,
      'pending=' + inst._recPending)
    ok('G8 微调中不烧重试预算', inst._recTries === 0, 'tries=' + inst._recTries)
  }

  /* ---------- G_6 没对齐 ---------- */
  {
    const inst = makeInst()
    inst._align = { state: 'far' }
    const clock = withClock(function () { inst.maybeRecommend() })
    ok('G9 脸没对准（far）时不推荐', clock.count() === 0, 'timers=' + clock.count())
  }
  {
    const inst = makeInst()
    inst._align = null
    const clock = withClock(function () { inst.maybeRecommend() })
    ok('G10 还没有对齐结果（_align 为 null）时不推荐', clock.count() === 0, 'timers=' + clock.count())
  }

  /* ---------- 边界：定时器跑完时用户已离开 ---------- */
  {
    const inst = makeInst()
    const clock = withClock(function () { inst.maybeRecommend() })
    inst._alive = false
    clock.fireAll()
    ok('G11 页面已销毁时定时器回调不再推荐', inst._ranRecommend === 0,
      'ran=' + inst._ranRecommend)
  }

  /* ---------- 边界：定时器跑完时用户已经动了（不再 locked） ---------- */
  {
    const inst = makeInst()
    const clock = withClock(function () { inst.maybeRecommend() })
    inst._align = { state: 'far' }
    clock.fireAll()
    ok('G12 定时器跑完时已偏离对齐，再确认一次后不推荐', inst._ranRecommend === 0,
      'ran=' + inst._ranRecommend)
  }

  /* ---------- 源码：七个守卫都还在 ---------- */
  {
    const src = fs.readFileSync(path.join(ROOT, 'pages', 'tryon', 'tryon.js'), 'utf8')
    const iFn = src.indexOf('maybeRecommend() {')
    // 按大括号配平截出整段（固定长度截取会漏，第 81 轮首版就漏了 locked 判断）
    let depth = 0, started = false, end = -1
    for (let i = iFn; i < src.length; i++) {
      const ch = src.charAt(i)
      if (ch === '{') { depth++; started = true }
      else if (ch === '}') { depth--; if (started && depth === 0) { end = i + 1; break } }
    }
    const body = src.slice(iFn, end > 0 ? end : iFn + 900)
    const guards = [
      ['_recDone', /_recDone/],
      ['_recTimer', /_recTimer/],
      ['isDevtools', /isDevtools/],
      ['manualOn', /manualOn/],
      ['adjustMode', /adjustMode/],
      // 对齐守卫的写法是 `state !== 'locked'`（不等于就 return），两种都认
      ['locked', /state\s*(===|!==)\s*'locked'/],
      ['_recPending', /_recPending/]
    ]
    const missing = guards.filter(function (g) { return !g[1].test(body) }).map(function (g) { return g[0] })
    ok('G13 七个守卫都还在（少一个就会在不该弹的时候弹卡片）',
      missing.length === 0, '缺: ' + missing.join(', '))
  }

  console.log('')
  console.log('[推荐触发的守卫] ' + pass + ' 通过 / ' + fail + ' 失败')
  if (fail) {
    console.log('')
    failures.forEach(function (f) { console.log('  FAIL  ' + f) })
    process.exitCode = 1
  }
}

main()
