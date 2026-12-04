/**
 * 分享进入的一次性引导（hintShareEntry）
 *
 * 用户从别人分享的链接点进来时，很可能不知道要做什么 —— 镜头对着一面墙，
 * 屏幕上什么都没有。所以进页面 1.2 秒后给一句「把头放进虚线框，就能看到这款发型」。
 *
 * 这个页面方法此前只被 `audit-50b` 的 R41 间接碰过，而 R41 **只断言了 `_fromShare === true`**
 * —— 也就是说"识别出来源"有人守，"给一次明确引导"其实没人守。
 *
 * 四条边界都必须守：
 *   H1 不是从分享进来的 → 完全不提示（普通进入不该被教怎么做）；
 *   H2 从分享进来 → 1.2 秒后提示一次，且 `_fromShare` 置回 false（**只提示一次**）；
 *   H3 期间已经识到脸 → 不提示（已经在用了，这话就多余）；
 *   H4 页面已销毁 → 回调不再跑（否则往不存在的页面写数据）。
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
    showModal() {},
    openSetting() {},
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

  /** 假时钟：记录排队的定时器，手动触发 */
  function withClock(fn) {
    const realST = global.setTimeout
    const queue = []
    global.setTimeout = function (cb) { queue.push(cb); return queue.length }
    try { fn() } finally { global.setTimeout = realST }
    return {
      fire() {
        const q = queue.slice()
        queue.length = 0
        q.forEach(function (cb) { cb() })
      }
    }
  }

  function makeInst(fromShare) {
    const inst = Object.create(pageObj)
    inst.data = JSON.parse(JSON.stringify(pageObj.data))
    inst.setData = function (patch, cb) {
      Object.keys(patch || {}).forEach(function (k) { inst.data[k] = patch[k] })
      if (cb) cb()
    }
    inst._alive = true
    inst._fromShare = !!fromShare
    inst.showToast = function (t) { toasts.push(t) }
    return inst
  }

  /* ---------- H1 不是从分享进来 → 完全不提示 ---------- */
  {
    toasts.length = 0
    const inst = makeInst(false)
    const clock = withClock(function () { inst.hintShareEntry() })
    clock.fire()
    ok('H1 非分享进入不提示', toasts.length === 0, JSON.stringify(toasts))
  }

  /* ---------- H2 分享进入 → 1.2 秒后提示一次 ---------- */
  {
    toasts.length = 0
    const inst = makeInst(true)
    const clock = withClock(function () { inst.hintShareEntry() })
    clock.fire()
    ok('H2 分享进入会提示一次',
      toasts.length === 1 && toasts[0].indexOf('虚线框') >= 0,
      JSON.stringify(toasts))
    ok('H3 提示内容说明要做什么（把头放进虚线框）',
      toasts.length === 1 && /把头放进虚线框/.test(toasts[0]),
      JSON.stringify(toasts))
    ok('H4 提示后 _fromShare 置回 false（只提示一次）',
      inst._fromShare === false, String(inst._fromShare))

    // 再调一次不该再提示
    const before = toasts.length
    const clock2 = withClock(function () { inst.hintShareEntry() })
    clock2.fire()
    ok('H5 再次调用不再提示', toasts.length === before, JSON.stringify(toasts))
  }

  /* ---------- H3' 已识到脸 → 不提示 ---------- */
  {
    toasts.length = 0
    const inst = makeInst(true)
    inst.data.faceFound = true
    const clock = withClock(function () { inst.hintShareEntry() })
    clock.fire()
    ok('H6 已经识到脸就不再提示（这话已经多余）', toasts.length === 0, JSON.stringify(toasts))
  }

  /* ---------- H4' 页面已销毁 → 回调不跑 ---------- */
  {
    toasts.length = 0
    const inst = makeInst(true)
    const clock = withClock(function () { inst.hintShareEntry() })
    inst._alive = false
    clock.fire()
    ok('H7 页面已销毁时回调不提示', toasts.length === 0, JSON.stringify(toasts))
  }

  /* ---------- H8 定时器句柄要存字段（onUnload 才清得掉） ---------- */
  {
    const src = fs.readFileSync(path.join(ROOT, 'pages', 'tryon', 'tryon.js'), 'utf8')
    const iFn = src.indexOf('hintShareEntry() {')
    const body = src.slice(iFn, iFn + 700)
    ok('H8 定时器句柄存进 this._hintTimer', /this\._hintTimer\s*=\s*setTimeout/.test(body))
    ok('H9 onUnload 会清掉 _hintTimer',
      /clearTimeout\(this\._hintTimer\)/.test(src), '没找到 clearTimeout(this._hintTimer)')
  }

  console.log('')
  console.log('[分享进入引导] ' + pass + ' 通过 / ' + fail + ' 失败')
  if (fail) {
    console.log('')
    failures.forEach(function (f) { console.log('  FAIL  ' + f) })
    process.exitCode = 1
  }
}

main()
