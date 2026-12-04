/**
 * 异步回调不得写已销毁的页面（async-orphan）
 *
 * 第 91 轮扫全仓异步回调（`success` / `fail` / `complete`）时发现：
 * 5 个页面里只有 4 处回调「写了状态却没检查 `_alive`」，其中一个是真正的用户可见问题：
 *
 *   history.openRecordById 的 `previewImage` 失败回调 ——
 *   用户点开记录的**瞬间也可能直接按了返回**，预览失败回调仍会跑，
 *   于是「照片已失效，仅保留记录」会弹在**上一层页面**上。
 *   用户正看着别的界面，突然冒出一句和自己无关的提示。
 *
 * 已修（给该回调加上 `_alive` 检查）。本套件守住这条，并顺带守住
 * 另外几条已知的"回调可能晚到"的路径。
 *
 * 守四件事：
 *   A1 页面销毁后，预览失败回调不再弹 toast；
 *   A2 页面还在时，预览失败回调仍然会弹（别改过头）；
 *   A3 记录不存在时的提示不受影响（它走的是同步路径）；
 *   A4 源码层面：该回调里确实有 _alive 判断。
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
  const navs = []
  let previewWillFail = false

  global.wx = {
    getStorageSync(k) { return Object.prototype.hasOwnProperty.call(storage, k) ? storage[k] : '' },
    setStorageSync(k, v) { storage[k] = v },
    removeStorageSync(k) { delete storage[k] },
    getStorageInfoSync() { return { keys: Object.keys(storage), currentSize: 1, limitSize: 10240 } },
    getSystemInfoSync() { return { platform: 'android', statusBarHeight: 24, screenHeight: 844, pixelRatio: 2, safeArea: { bottom: 810 } } },
    getWindowInfo() { return { statusBarHeight: 24, screenHeight: 844, windowWidth: 375, windowHeight: 667, pixelRatio: 2, safeArea: { top: 24, left: 0, right: 375, bottom: 810 } } },
    getMenuButtonBoundingClientRect() { return { top: 28, bottom: 60, height: 32, width: 87, left: 296, right: 383 } },
    showToast(o) { toasts.push(o && o.title) },
    showModal(o) { if (o && o.success) o.success({ confirm: true }) },
    previewImage(o) {
      if (previewWillFail && o && o.fail) o.fail({ errMsg: 'previewImage:fail' })
      else if (o && o.success) o.success({})
    },
    navigateTo(o) { navs.push(o && o.url) },
    navigateBack() {}, switchTab() {}, redirectTo() {},
    getSetting(o) { if (o && o.success) o.success({ authSetting: {} }) },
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
  require(path.join(ROOT, 'pages', 'history', 'history.js'))

  const store = require(path.join(ROOT, 'utils', 'store.js'))

  function makeInst(records) {
    const inst = Object.create(pageObj)
    inst.data = JSON.parse(JSON.stringify(pageObj.data))
    inst.data.records = records
    inst.setData = function (patch, cb) {
      Object.keys(patch || {}).forEach(function (k) { inst.data[k] = patch[k] })
      if (cb) cb()
    }
    inst._alive = true
    return inst
  }

  const recs = [{ id: 'r1', styleId: 'bob', colorId: 'black', photoPath: 'store://a.jpg' }]

  /* ---------- A1 页面销毁后不弹 ---------- */
  {
    toasts.length = 0
    previewWillFail = true
    const inst = makeInst(recs)
    inst._alive = false
    inst.openRecordById('r1')
    previewWillFail = false
    ok('A1 页面已销毁时，预览失败不弹 toast（不会弹在上一层页面上）',
      toasts.length === 0, JSON.stringify(toasts))
  }

  /* ---------- A2 页面还在时仍然要弹 ---------- */
  {
    toasts.length = 0
    previewWillFail = true
    const inst = makeInst(recs)
    inst._alive = true
    inst.openRecordById('r1')
    previewWillFail = false
    ok('A2 页面还在时，预览失败仍然给出提示（别改过头）',
      toasts.length === 1 && toasts[0] === '照片已失效，仅保留记录',
      JSON.stringify(toasts))
  }

  /* ---------- A3 记录不存在时的提示不受影响 ---------- */
  {
    toasts.length = 0
    const inst = makeInst(recs)
    inst._alive = false
    inst.openRecordById('gone')
    ok('A3 记录不存在时仍然提示（同步路径，不受 _alive 影响）',
      toasts.length === 1 && toasts[0] === '这条记录已不存在',
      JSON.stringify(toasts))
  }

  /* ---------- A4 源码层面 ---------- */
  {
    const src = fs.readFileSync(path.join(ROOT, 'pages', 'history', 'history.js'), 'utf8')
    const iFn = src.indexOf('openRecordById(id) {')
    ok('A4 openRecordById 存在', iFn >= 0)
    if (iFn >= 0) {
      let depth = 0, started = false, end = -1
      for (let i = iFn; i < src.length; i++) {
        const ch = src.charAt(i)
        if (ch === '{') { depth++; started = true }
        else if (ch === '}') { depth--; if (started && depth === 0) { end = i + 1; break } }
      }
      const body = src.slice(iFn, end > 0 ? end : iFn + 900)
      ok('A5 预览失败回调里有 _alive 判断',
        /if\s*\(!self2\._alive\)\s*return/.test(body),
        '没找到 if (!self2._alive) return')
      ok('A6 用 self2 捕获了 this（回调里 this 不是页面）',
        /const self2 = this/.test(body), '没找到 const self2 = this')
    }
  }

  console.log('')
  console.log('[异步回调不得写已销毁页面] ' + pass + ' 通过 / ' + fail + ' 失败')
  if (fail) {
    console.log('')
    failures.forEach(function (f) { console.log('  FAIL  ' + f) })
  }
  process.exit(fail ? 1 : 0)
}

main()
