/**
 * 记录卡片点击（history.openRecordById）
 *
 * 用户点一条试戴记录，页面要做四件事，每件都对应一个"点了没反应"的具体场景：
 *
 *   R1 记录**已经不在了**（分享出去很久之后才点开）→ 提示「这条记录已不存在」
 *      —— 不做的话用户点了卡片，屏幕上什么都没有，只能反复点。
 *   R2 有照片 → 全屏预览，且 `urls` 要带上**所有**有照片的记录（左右滑动才能翻页）
 *   R3 照片文件**已失效**（用户清过缓存）→ 预览失败时提示「照片已失效，仅保留记录」
 *      —— 微信的 previewImage 失败是**静默**的，不补提示用户会以为卡住了。
 *   R4 没有照片 → 回到试戴页，带着这条记录的款与色
 *
 * 这个页面方法此前**完全没有测试**（第 74 轮扫出来的）。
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
  const previews = []
  const navs = []
  let previewFail = false

  global.wx = {
    getStorageSync(k) { return Object.prototype.hasOwnProperty.call(storage, k) ? storage[k] : '' },
    setStorageSync(k, v) { storage[k] = v },
    removeStorageSync(k) { delete storage[k] },
    getStorageInfoSync() { return { keys: Object.keys(storage), currentSize: 1, limitSize: 10240 } },
    getSystemInfoSync() { return { platform: 'android', statusBarHeight: 24, screenHeight: 844, pixelRatio: 2, safeArea: { bottom: 810 } } },
    getWindowInfo() { return { statusBarHeight: 24, screenHeight: 844, windowWidth: 375, windowHeight: 667, pixelRatio: 2, safeArea: { top: 24, left: 0, right: 375, bottom: 810 } } },
    getMenuButtonBoundingClientRect() { return { top: 28, bottom: 60, height: 32, width: 87, left: 296, right: 383 } },
    showToast(o) { toasts.push(o && o.title) },
    previewImage(o) {
      previews.push(o)
      if (previewFail && o && o.fail) o.fail({ errMsg: 'previewImage:fail' })
      else if (o && o.success) o.success({})
    },
    getFileSystemManager() {
      return {
        getFileInfo(o) { o && o.success && o.success({ size: 300 * 1024 }) },
        saveFile(o) { o && o.success && o.success({ savedFilePath: 'store://p.jpg' }) },
        removeSavedFile(o) { o && o.success && o.success({}) }
      }
    },
    getSavedFileList(o) { o && o.success && o.success({ fileList: [] }) },
    navigateTo(o) { navs.push(o && o.url) },
    navigateBack() {}, switchTab() {}, redirectTo() {},
    getSetting(o) { if (o && o.success) o.success({ authSetting: {} }) },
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

  const recs = [
    { id: 'r1', styleId: 'bob', colorId: 'chestnut', photoPath: 'store://a.jpg' },
    { id: 'r2', styleId: 'wavy', colorId: 'black', photoPath: '' },
    { id: 'r3', styleId: 'bob', colorId: 'black', photoPath: 'store://c.jpg' }
  ]

  /* ---------- R1 记录已不存在 ---------- */
  {
    toasts.length = 0; previews.length = 0; navs.length = 0
    const inst = makeInst(recs)
    inst.openRecordById('gone')
    ok('R1 记录不存在时提示「这条记录已不存在」',
      toasts[toasts.length - 1] === '这条记录已不存在', JSON.stringify(toasts))
    ok('R2 记录不存在时不该弹预览', previews.length === 0, 'previews=' + previews.length)
    ok('R3 记录不存在时不该跳转', navs.length === 0, 'navs=' + navs.length)
  }

  /* ---------- R4 有照片 → 预览，且 urls 带齐所有照片 ---------- */
  {
    toasts.length = 0; previews.length = 0; navs.length = 0
    const inst = makeInst(recs)
    inst.openRecordById('r1')
    ok('R4 有照片时弹出预览', previews.length === 1, 'previews=' + previews.length)
    const p = previews[0]
    ok('R5 预览定位到这条记录的照片', p && p.current === 'store://a.jpg', String(p && p.current))
    // 只带自己有照片的记录，且**全部**都带（才能左右滑翻页）
    const expectUrls = recs.filter(function (r) { return r.photoPath }).map(function (r) { return r.photoPath })
    ok('R6 urls 带齐所有有照片的记录（可左右翻页）',
      p && Array.isArray(p.urls) && p.urls.length === expectUrls.length &&
      expectUrls.every(function (u) { return p.urls.indexOf(u) >= 0 }),
      JSON.stringify(p && p.urls))
    ok('R7 没有照片的记录不进 urls',
      p && Array.isArray(p.urls) && p.urls.indexOf('') < 0, JSON.stringify(p && p.urls))
  }

  /* ---------- R8 照片失效 → 必须补一句提示 ---------- */
  {
    toasts.length = 0; previews.length = 0
    previewFail = true
    const inst = makeInst(recs)
    inst.openRecordById('r1')
    previewFail = false
    ok('R8 预览失败时提示「照片已失效，仅保留记录」',
      toasts[toasts.length - 1] === '照片已失效，仅保留记录', JSON.stringify(toasts))
  }

  /* ---------- R9 没有照片 → 回试戴页，带款与色 ---------- */
  {
    toasts.length = 0; previews.length = 0; navs.length = 0
    const inst = makeInst(recs)
    inst.openRecordById('r2')
    ok('R9 没有照片时跳转到试戴页', navs.length === 1, 'navs=' + navs.length)
    const url = String(navs[0] || '')
    ok('R10 跳转带上这条记录的款', url.indexOf('style=wavy') >= 0, url)
    ok('R11 跳转带上这条记录的发色', url.indexOf('color=black') >= 0, url)
    ok('R12 没有照片时不该弹预览', previews.length === 0, 'previews=' + previews.length)
  }

  /* ---------- R13 findRecord 本身按 id 精确匹配 ---------- */
  {
    const inst = makeInst(recs)
    ok('R13 findRecord 找到对应记录', inst.findRecord('r3') === inst.data.records[2])
    ok('R14 findRecord 找不到返回 null', inst.findRecord('nope') === null)
  }

  console.log('')
  console.log('[记录卡片点击] ' + pass + ' 通过 / ' + fail + ' 失败')
  if (fail) {
    console.log('')
    failures.forEach(function (f) { console.log('  FAIL  ' + f) })
    process.exitCode = 1
  }
}

main()
