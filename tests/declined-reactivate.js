/**
 * 用户点过「×」之后再主动操作（dropDeclinedRec）
 *
 * 第 7 轮的设计是：**点 × 不等于关闭功能，只是"这次别自动改我的"** ——
 * 小条保留，用户还能点开看结论。所以 `rec.declined = true` 被三处测试守住
 * （face-match M9、face-match-2 P6、manual-claims UX-008）。
 *
 * 但**反过来的一半没人守**：用户点过 × 之后，如果又自己去换发型 / 换发色 / 手动定位，
 * 那就说明他并没有拒绝这个功能 —— `declined` 必须清掉，否则自动匹配从此永久失效，
 * 用户会觉得"这个功能坏了"。
 *
 * `dropDeclinedRec` 就是干这件事的，它在三个地方被调用：
 *   - 用户从横滑条挑款（pickStyle）
 *   - 用户从色板挑色（pickColor）
 *   - 用户手动拖框定位（进入 adjustMode）
 *
 * 第 75 轮补上这组断言（此前 `declined` 只被验"设成 true"，没验"清回 false"）。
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
        getFileInfo(o) { o && o.success && o.success({ size: 300 * 1024 }) },
        saveFile(o) { o && o.success && o.success({ savedFilePath: 'store://p.jpg' }) },
        removeSavedFile(o) { o && o.success && o.success({}) }
      }
    },
    getSavedFileList(o) { o && o.success && o.success({ fileList: [] }) },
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

  function makeInst() {
    const inst = Object.create(pageObj)
    inst.data = JSON.parse(JSON.stringify(pageObj.data))
    inst.setData = function (patch, cb) {
      Object.keys(patch || {}).forEach(function (k) { inst.data[k] = patch[k] })
      if (cb) cb()
    }
    inst._alive = true
    // 先把页面数据填起来（styles / colors 是 onLoad 里生成的）
    inst.onLoad({})
    // 再把 rec 设成「用户已经点过 ×」的状态
    inst.data.rec = Object.assign({}, inst.data.rec, {
      show: true, expanded: false, declined: true
    })
    // 重活（渲染/定时器）都换成空实现，只验状态机
    inst.render = function () {}
    inst.clearRecCollapse = function () {}
    inst.busyShoot = function () { return false }
    return inst
  }

  /* ---------- D1 换发型 → declined 清掉 ---------- */
  {
    const inst = makeInst()
    const target = inst.data.styles.find(function (s) { return s.id !== inst.data.currentStyle })
    inst.pickStyle({ currentTarget: { dataset: { id: target.id } } })
    ok('D1 主动换发型后 declined 清回 false（用户并没有拒绝这个功能）',
      inst.data.rec.declined === false, String(inst.data.rec.declined))
  }

  /* ---------- D2 换发色 → declined 清掉 ---------- */
  {
    const inst = makeInst()
    const c = inst.data.colors.find(function (x) { return x.id !== inst.data.currentColor })
    inst.pickColor({ currentTarget: { dataset: { id: c.id } } })
    ok('D2 主动换发色后 declined 清回 false',
      inst.data.rec.declined === false, String(inst.data.rec.declined))
  }

  /* ---------- D3 本来没 declined → 调用 dropDeclinedRec 不该乱改 ---------- */
  {
    const inst = makeInst()
    inst.data.rec = Object.assign({}, inst.data.rec, { show: false, declined: false })
    inst.dropDeclinedRec()
    ok('D3 没点过 × 时 dropDeclinedRec 是空操作（不弹卡片、不改 show）',
      inst.data.rec.show === false && inst.data.rec.declined === false,
      JSON.stringify({ show: inst.data.rec.show, declined: inst.data.rec.declined }))
  }

  /* ---------- D4 卡片已收成小条（show:true + declined:true）时，清 declined 并收起 ---------- */
  {
    const inst = makeInst()
    inst.data.rec = Object.assign({}, inst.data.rec, { show: true, expanded: false, declined: true })
    inst.dropDeclinedRec()
    ok('D4 卡片展开时会连同 declined 一起收掉',
      inst.data.rec.show === false && inst.data.rec.declined === false,
      JSON.stringify({ show: inst.data.rec.show, declined: inst.data.rec.declined }))
  }

  /* ---------- D5 show 已为 false 时直接早退（卡片都不可见了，没什么可清） ---------- */
  {
    const inst = makeInst()
    inst.data.rec = Object.assign({}, inst.data.rec, { show: false, declined: true })
    let setDataCalled = false
    const origSet = inst.setData
    inst.setData = function (p, cb) { setDataCalled = true; origSet.call(inst, p, cb) }
    inst.dropDeclinedRec()
    ok('D5 show 为 false 时 dropDeclinedRec 直接早退（不触发 setData）',
      setDataCalled === false, 'setDataCalled=' + setDataCalled)
  }

  /* ---------- D6 源码层面：三个主动操作都要接上 dropDeclinedRec ---------- */
  {
    const src = fs.readFileSync(path.join(ROOT, 'pages', 'tryon', 'tryon.js'), 'utf8')
    const dropAt = []
    let idx = 0
    while ((idx = src.indexOf('this.dropDeclinedRec()', idx)) >= 0) {
      dropAt.push(idx); idx += 1
    }
    ok('D6 dropDeclinedRec 至少在三处被调用（挑款/挑色/手动定位）',
      dropAt.length >= 3, 'count=' + dropAt.length)

    // 两个核心主动操作里必须各有一处
    const pickStyleBody = src.slice(src.indexOf('pickStyle(e) {'), src.indexOf('pickStyle(e) {') + 900)
    const pickColorBody = src.slice(src.indexOf('pickColor(e) {'), src.indexOf('pickColor(e) {') + 900)
    ok('D7 挑款路径接上了 dropDeclinedRec', /dropDeclinedRec\(/.test(pickStyleBody))
    ok('D8 挑色路径接上了 dropDeclinedRec', /dropDeclinedRec\(/.test(pickColorBody))
  }

  console.log('')
  console.log('[点过 × 之后再主动操作] ' + pass + ' 通过 / ' + fail + ' 失败')
  if (fail) {
    console.log('')
    failures.forEach(function (f) { console.log('  FAIL  ' + f) })
    process.exitCode = 1
  }
}

main()
