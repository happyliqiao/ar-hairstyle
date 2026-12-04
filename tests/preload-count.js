/**
 * 首屏缩略图预生成数量（PRELOAD_N / HOT_PRELOAD）
 *
 * 第 55~58 轮做了缩略图懒加载：首屏只生成前几款，其余留空、由 scheduleThumbFill 补齐。
 * 这带来一个必须守住的契约：
 *
 *   - 生成得**太少** → 用户横向滑到第 4 款时看到的是占位块（"这款没做好"）
 *   - 生成得**太多** → 又回到整套 53 KB 一次性传输，懒加载白做
 *
 * 两个常量 `PRELOAD_N = 3`（发型库）与 `HOT_PRELOAD = 2`（首页）此前
 * **没有任何行为断言**：`setdata-audit` 里的用例数据是手工构造的模拟数组，
 * 不读页面实际行为（第 55 轮就吃过这个亏）。
 *
 * 本套件直接调真实页面的 `buildList` / `onLoad`，数**实际生成了几张**。
 *
 * 守五件事：
 *   P1 gallery 首屏恰好生成 3 张缩略图（其余留空）；
 *   P2 index 首屏恰好生成 2 张；
 *   P3 留空的项 thumb 是空串（wxml 才会显示占位块，不是一幅裂图）；
 *   P4 生成的项必须是**前几款**（顺序不能错，否则用户看到的是后面的款有图、前面的没图）；
 *   P5 常量取值为 3 与 2。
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
    showToast() {}, showModal() {}, openSetting() {},
    getSetting(o) { if (o && o.success) o.success({ authSetting: {} }) },
    navigateTo() {}, navigateBack() {}, switchTab() {}, redirectTo() {},
    nextTick(fn) { if (fn) fn() },
    getUpdateManager() { return { onCheckForUpdate() {}, onUpdateReady() {}, onUpdateFailed() {}, applyUpdate() {} } },
    onMemoryWarning() {}
  }
  global.getApp = function () { return { globalData: {}, flushUpdate() {} } }
  global.getCurrentPages = function () { return [] }
  if (typeof global.Path2D === 'undefined') {
    global.Path2D = class { moveTo() {} lineTo() {} bezierCurveTo() {} closePath() {} }
  }

  /**
   * 加载某个页面，返回它的 Page 配置对象。
   *
   * ⚠️ 不要 `delete require.cache`：那样会把 `utils/hairstyles.js` 一起重新求值
   *    （它带着大量几何常量与缓存表），实测让本套件稳定跑 1462ms，
   *    被 `suite-timing` 判红（阈值 1000ms）。改为**每个页面只加载一次并缓存**。
   */
  const pageCache = {}
  function loadPage(rel) {
    if (pageCache[rel]) return pageCache[rel]
    let obj = null
    const realST = global.setTimeout
    global.setTimeout = function () { return 1 }   // 补齐定时器不真跑
    try {
      global.Page = function (o) { obj = o }
      require(path.join(ROOT, rel))
    } finally {
      global.setTimeout = realST
    }
    pageCache[rel] = obj
    return obj
  }

  function instantiate(obj) {
    const inst = Object.create(obj)
    inst.data = JSON.parse(JSON.stringify(obj.data))
    inst.setData = function (patch, cb) {
      Object.keys(patch || {}).forEach(function (k) { inst.data[k] = patch[k] })
      if (cb) cb()
    }
    inst._alive = true
    return inst
  }

  /* ---------- P1 gallery 首屏 3 张 ---------- */
  {
    const pageObj = loadPage('pages/gallery/gallery.js')
    ok('P0 gallery 页面可加载', !!pageObj)
    if (pageObj) {
      const inst = instantiate(pageObj)
      inst.buildList('black')
      const list = inst.data.styles
      const filled = list.filter(function (s) { return s.thumb }).length
      ok('P1 gallery 首屏恰好生成 3 张缩略图',
        filled === 3, 'filled=' + filled + '/' + list.length)
      ok('P2 gallery 共 10 款（其余留空待补）',
        list.length === 10, 'len=' + list.length)

      // P3 留空的项必须是空串（wxml 走 wx:else 显示占位块）
      const empties = list.filter(function (s) { return !s.thumb })
      ok('P3 留空项的 thumb 是空串（占位块才会显示，不是裂图）',
        empties.length === 7 && empties.every(function (s) { return s.thumb === '' }),
        'empties=' + empties.length + ' types=' +
        JSON.stringify(empties.map(function (s) { return typeof s.thumb })))

      // P4 生成的必须是前 3 款
      ok('P4 生成的是前 3 款（顺序不能错）',
        list.slice(0, 3).every(function (s) { return s.thumb.length > 0 }) &&
        list.slice(3).every(function (s) { return s.thumb === '' }),
        'filledIdx=' + JSON.stringify(list.map(function (s, i) { return s.thumb ? i : -1 }).filter(function (i) { return i >= 0 })))
    }
  }

  /* ---------- P5 index 首屏 2 张 ---------- */
  {
    const pageObj = loadPage('pages/index/index.js')
    ok('P6 index 页面可加载', !!pageObj)
    if (pageObj) {
      const inst = instantiate(pageObj)
      inst.onLoad({})
      const hot = inst.data.hot || []
      const filled = hot.filter(function (s) { return s.thumb }).length
      ok('P7 index 首屏恰好生成 2 张缩略图',
        filled === 2, 'filled=' + filled + '/' + hot.length)
      ok('P8 index 热门款共 6 个', hot.length === 6, 'len=' + hot.length)
      ok('P9 index 生成的是前 2 个且其余为空串',
        hot.slice(0, 2).every(function (s) { return s.thumb.length > 0 }) &&
        hot.slice(2).every(function (s) { return s.thumb === '' }),
        'filled=' + filled)
    }
  }

  /* ---------- 常量取值 ---------- */
  {
    const g = fs.readFileSync(path.join(ROOT, 'pages', 'gallery', 'gallery.js'), 'utf8')
    const i = fs.readFileSync(path.join(ROOT, 'pages', 'index', 'index.js'), 'utf8')
    ok('P10 PRELOAD_N = 3', /const PRELOAD_N = 3/.test(g), '没找到 const PRELOAD_N = 3')
    ok('P11 HOT_PRELOAD = 2', /const HOT_PRELOAD = 2/.test(i), '没找到 const HOT_PRELOAD = 2')
    // 判定必须用 i < 常量（前几款），不能写成随机或后几款
    ok('P12 gallery 用 i < PRELOAD_N 判定前几款',
      /i < PRELOAD_N/.test(g), '没找到 i < PRELOAD_N')
    ok('P13 index 用 i < HOT_PRELOAD 判定前几个',
      /i < HOT_PRELOAD/.test(i), '没找到 i < HOT_PRELOAD')
  }

  console.log('')
  console.log('[首屏预生成数量] ' + pass + ' 通过 / ' + fail + ' 失败')
  if (fail) {
    console.log('')
    failures.forEach(function (f) { console.log('  FAIL  ' + f) })
    process.exitCode = 1
  }
  // ⚠️ 必须显式退出。
  //    index.onLoad 会起营业状态时钟（30 秒 setInterval）与缩略图补齐定时器，
  //    它们是绑定在**页面实例**上的真实定时器，不归我的桩控制 ——
  //    进程会一直等它们，本套件因此稳定跑 1462ms（被 suite-timing 判红）。
  //    这里与 settle 无关：断言早已跑完，只是进程不肯退。
  process.exit(fail ? 1 : 0)
}

main()
