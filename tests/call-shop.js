/**
 * 拨打电话（index.callShop）
 *
 * 首页门店信息里有独立的「拨打电话」按钮。这个方法有三处讲究，
 * 而现有测试（`user-journey-regressions` 第 20 条）只验了**第三条**：
 *
 *   1) **必须去掉连字符**。门店电话写成 `021-6288-8899` 便于人读，
 *      但 `wx.makePhoneCall` 收到带 `-` 的号码会**直接失败**。
 *   2) **用户主动取消不提示**。在拨号盘上按返回是正常操作，
 *      弹一句"暂时无法拨打电话"会让用户以为号码有问题。
 *   3) 真的失败（如飞行模式）才提示。
 *
 * 第 1、2 条此前没有任何断言守着（第 80 轮补）。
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
  const calls = []
  let phoneBehavior = 'success'   // success | cancel | fail

  global.wx = {
    getStorageSync(k) { return Object.prototype.hasOwnProperty.call(storage, k) ? storage[k] : '' },
    setStorageSync(k, v) { storage[k] = v },
    removeStorageSync(k) { delete storage[k] },
    getStorageInfoSync() { return { keys: Object.keys(storage), currentSize: 1, limitSize: 10240 } },
    getSystemInfoSync() { return { platform: 'android', statusBarHeight: 24, screenHeight: 844, pixelRatio: 2, safeArea: { bottom: 810 } } },
    getWindowInfo() { return { statusBarHeight: 24, screenHeight: 844, windowWidth: 375, windowHeight: 667, pixelRatio: 2, safeArea: { top: 24, left: 0, right: 375, bottom: 810 } } },
    getMenuButtonBoundingClientRect() { return { top: 28, bottom: 60, height: 32, width: 87, left: 296, right: 383 } },
    showToast(o) { toasts.push(o && o.title) },
    makePhoneCall(o) {
      calls.push(o && o.phoneNumber)
      if (phoneBehavior === 'cancel') { if (o && o.fail) o.fail({ errMsg: 'makePhoneCall:fail cancel' }); return }
      if (phoneBehavior === 'fail') { if (o && o.fail) o.fail({ errMsg: 'makePhoneCall:fail system' }); return }
      if (o && o.success) o.success({})
    },
    showModal() {}, openSetting() {},
    getSetting(o) { if (o && o.success) o.success({ authSetting: {} }) },
    navigateTo() {}, navigateBack() {}, switchTab() {}, redirectTo() {},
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
  global.getApp = function () { return { globalData: { shop: {} }, flushUpdate() {} } }
  global.getCurrentPages = function () { return [] }
  if (typeof global.Path2D === 'undefined') {
    global.Path2D = class { moveTo() {} lineTo() {} bezierCurveTo() {} closePath() {} }
  }

  let pageObj = null
  global.Page = function (o) { pageObj = o }
  require(path.join(ROOT, 'pages', 'index', 'index.js'))

  function makeInst(phone) {
    const inst = Object.create(pageObj)
    inst.data = JSON.parse(JSON.stringify(pageObj.data))
    inst.setData = function (patch, cb) {
      Object.keys(patch || {}).forEach(function (k) { inst.data[k] = patch[k] })
      if (cb) cb()
    }
    inst._alive = true
    // 只填我们要验的字段
    inst.data.shop = phone === undefined ? {} : { phone: phone }
    return inst
  }

  /* ---------- B1 连字符必须去掉 ---------- */
  {
    calls.length = 0; toasts.length = 0
    phoneBehavior = 'success'
    const inst = makeInst('021-6288-8899')
    inst.callShop()
    ok('B1 拨号时去掉了连字符（wx.makePhoneCall 不认带 - 的号码）',
      calls.length === 1 && calls[0] === '02162888899', JSON.stringify(calls))
  }

  /* ---------- B2 另一种连字符写法 ---------- */
  {
    calls.length = 0; toasts.length = 0
    phoneBehavior = 'success'
    const inst = makeInst('400-800-1234')
    inst.callShop()
    ok('B2 多个连字符也全部去掉', calls[0] === '4008001234', JSON.stringify(calls))
  }

  /* ---------- B3 用户主动取消 → 不提示 ---------- */
  {
    calls.length = 0; toasts.length = 0
    phoneBehavior = 'cancel'
    const inst = makeInst('021-6288-8899')
    inst.callShop()
    ok('B3 用户主动取消拨号时不提示（取消是正常操作）',
      toasts.length === 0, JSON.stringify(toasts))
  }

  /* ---------- B4 真失败 → 要提示 ---------- */
  {
    calls.length = 0; toasts.length = 0
    phoneBehavior = 'fail'
    const inst = makeInst('021-6288-8899')
    inst.callShop()
    ok('B4 真的失败（如飞行模式）时给出「稍后再试」',
      toasts.length === 1 && /稍后再试/.test(toasts[0]), JSON.stringify(toasts))
  }

  /* ---------- B5 没有电话 → 什么都不做 ---------- */
  {
    calls.length = 0; toasts.length = 0
    phoneBehavior = 'success'
    const inst = makeInst(undefined)
    inst.callShop()
    ok('B5 门店没有电话时静默返回（不发请求也不提示）',
      calls.length === 0 && toasts.length === 0,
      'calls=' + calls.length + ' toasts=' + JSON.stringify(toasts))
  }

  /* ---------- B6 空字符串电话 → 同样静默 ---------- */
  {
    calls.length = 0; toasts.length = 0
    const inst = makeInst('')
    inst.callShop()
    ok('B6 电话是空串时静默返回', calls.length === 0, 'calls=' + calls.length)
  }

  /* ---------- B7 源码层面：取消分支确实在"不提示"上提前返回 ---------- */
  {
    const src = fs.readFileSync(path.join(ROOT, 'pages', 'index', 'index.js'), 'utf8')
    const iFn = src.indexOf('callShop() {')
    const body = src.slice(iFn, iFn + 800)
    ok('B7 失败回调里有 cancel 判断且提前 return',
      /cancel/i.test(body) && /if\s*\(\s*\/cancel\/i\.test\(msg\)\s*\)\s*return/.test(body),
      '没找到 cancel 提前返回')
    ok('B8 拨号前做了 replace(/-/g, \'\')',
      /replace\(\s*\/-\/g\s*,\s*''\s*\)/.test(body), '没找到去连字符')
  }

  console.log('')
  console.log('[拨打电话] ' + pass + ' 通过 / ' + fail + ' 失败')
  if (fail) {
    console.log('')
    failures.forEach(function (f) { console.log('  FAIL  ' + f) })
    process.exitCode = 1
  }
}

main()
