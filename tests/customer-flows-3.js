/**
 * 顾客真实操作路径（三）：连续操作与清空
 *
 * 前两轮走的是"单步路径"。这轮走**连续操作**，这是真实顾客最常做的事，
 * 也最容易暴露状态残留：
 *
 *   M1 「我连着换好几次款和色，最后拍一张」——照片必须用最后选的那款那色
 *   M2 「我把发色换成很偏的一个，再回到默认款看看对不对」
 *   M3 「记录太多，我一次性清空」——清空后列表、统计、存储三处都得干净
 *   M4 「我把所有记录删完，再拍一张」——新记录是第 1 条，不是第 N 条
 *
 * 这四条都验**最终状态**，而且都涉及"前面操作留下的残留"。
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
  const modals = []
  const navs = []
  let saveSeq = 0
  let previewFails = false

  global.wx = {
    getStorageSync(k) { return Object.prototype.hasOwnProperty.call(storage, k) ? storage[k] : '' },
    setStorageSync(k, v) { storage[k] = v },
    removeStorageSync(k) { delete storage[k] },
    getStorageInfoSync() { return { keys: Object.keys(storage), currentSize: 1, limitSize: 10240 } },
    getSystemInfoSync() { return { platform: 'android', statusBarHeight: 24, pixelRatio: 2, safeArea: { bottom: 810 } } },
    getWindowInfo() { return { statusBarHeight: 24, screenHeight: 844, windowWidth: 375, windowHeight: 667, pixelRatio: 2, safeArea: { top: 24, left: 0, right: 375, bottom: 810 } } },
    getMenuButtonBoundingClientRect() { return { top: 28, bottom: 60, height: 32, width: 87, left: 296, right: 383 } },
    showToast(o) { toasts.push(o && o.title) },
    showModal(o) { modals.push(o && o.title); if (o && o.success) o.success({ confirm: true }) },
    previewImage(o) { if (previewFails && o && o.fail) o.fail({ errMsg: 'fail' }); else if (o && o.success) o.success({}) },
    navigateTo(o) { navs.push(o && o.url) },
    navigateBack() {}, switchTab(o) { navs.push(o && o.url) }, redirectTo() {},
    getSetting(o) { if (o && o.success) o.success({ authSetting: {} }) },
    showActionSheet() {}, openSetting() {},
    nextTick(fn) { if (fn) fn() },
    createOffscreenCanvas() { return { getContext() { return {
      save() {}, restore() {}, beginPath() {}, moveTo() {}, lineTo() {}, arc() {},
      bezierCurveTo() {}, closePath() {}, fill() {}, stroke() {}, scale() {}, translate() {},
      rotate() {}, setTransform() {}, clearRect() {}, fillRect() {}, drawImage() {},
      createLinearGradient() { return { addColorStop() {} } },
      createPattern() { return null }, measureText() { return { width: 10 } },
      fillText() {}, set fillStyle(v) {}, set strokeStyle(v) {},
      set lineWidth(v) {}, set globalAlpha(v) {}, set globalCompositeOperation(v) {},
      set lineCap(v) {}, set lineJoin(v) {}
    } } } },
    createCanvasContext() { return { draw() {} } },
    getUpdateManager() { return { onCheckForUpdate() {}, onUpdateReady() {}, onUpdateFailed() {}, applyUpdate() {} } },
    onMemoryWarning() {},
    getFileSystemManager() {
      return {
        getFileInfo(o) { if (o && o.success) o.success({ size: 300 * 1024 }) },
        saveFile(o) { if (o && o.success) o.success({ savedFilePath: 'store://p' + (++saveSeq) + '.jpg' }) },
        removeSavedFile(o) { if (o && o.success) o.success({}) }
      }
    },
    getSavedFileList(o) { if (o && o.success) o.success({ fileList: [] }) },
    onNetworkStatusChange() {},
    // afterCompose 会把合成照片也存一份到相册 —— 本套件不验那条，给个成功桩即可
    saveImageToPhotosAlbum(o) { if (o && o.success) o.success({}) },
    canvasToTempFilePath(o) { if (o && o.success) o.success({ tempFilePath: 'wxfile://tmp.jpg' }) },
    getSavedFileList(o) { if (o && o.success) o.success({ fileList: [] }) }
  }
  global.getApp = function () { return { globalData: { shop: {} }, flushUpdate() {} } }
  global.getCurrentPages = function () { return [] }
  if (typeof global.Path2D === 'undefined') {
    global.Path2D = class { moveTo() {} lineTo() {} bezierCurveTo() {} closePath() {} }
  }

  const pageCache = {}
  function load(rel) {
    let obj = pageCache[rel]
    if (!obj) {
      global.Page = function (o) { obj = o }
      require(path.join(ROOT, rel))
      pageCache[rel] = obj
    }
    const inst = Object.create(obj)
    inst.data = JSON.parse(JSON.stringify(obj.data))
    inst.setData = function (patch, cb) {
      Object.keys(patch || {}).forEach(function (k) { inst.data[k] = patch[k] })
      if (cb) cb()
    }
    inst._alive = true
    return inst
  }

  const store = require(path.join(ROOT, 'utils', 'store.js'))

  /* ========== M1 连续换款换色 → 拍照用最后的款色 ========== */
  {
    const t = load('pages/tryon/tryon.js')
    t.onLoad({})
    t.render = function () {}
    t.busyShoot = function () { return false }

    // 连换三款
    let lastStyle = null
    for (let i = 0; i < 3; i++) {
      const next = t.data.styles.find(function (s) { return s.id !== t.data.currentStyle })
      t.pickStyle({ currentTarget: { dataset: { id: next.id } } })
      lastStyle = next
    }
    // 连换两色
    let lastColor = null
    for (let i = 0; i < 2; i++) {
      const next = t.data.colors.find(function (c) { return c.id !== t.data.currentColor })
      t.pickColor({ currentTarget: { dataset: { id: next.id } } })
      lastColor = next
    }
    ok('M1 连续换款后当前款是最后选的那款',
      t.data.currentStyle === lastStyle.id, 'got=' + t.data.currentStyle)
    ok('M2 连续换色后当前色是最后选的那色',
      t.data.currentColor === lastColor.id, 'got=' + t.data.currentColor)

    // 拍照：冻结的造型必须是最后的款色
    t._captureLook = { style: t.data.currentStyle, color: t.data.currentColor, mirror: true }
    const before = store.listRecords().length
    t.afterCompose && t.afterCompose('wxfile://tmp.jpg', '')
    const recs = store.listRecords()
    ok('M3 照片记录用的是最后选的那款',
      recs.length === before + 1 && recs[0].styleId === lastStyle.id,
      recs.length ? recs[0].styleId : '无记录')
    ok('M4 照片记录用的是最后选的那色',
      recs.length > before && recs[0].colorId === lastColor.id,
      recs.length ? recs[0].colorId : '无记录')
  }

  /* ========== M2 偏色再回默认款 ========== */
  {
    const t = load('pages/tryon/tryon.js')
    t.onLoad({})
    t.render = function () {}
    t.busyShoot = function () { return false }
    // 换成某个非默认色
    const odd = t.data.colors.find(function (c) { return c.id !== t.data.currentColor })
    t.pickColor({ currentTarget: { dataset: { id: odd.id } } })
    ok('M5 换成非默认色成功', t.data.currentColor === odd.id, String(t.data.currentColor))

    // 再换款（不该动颜色）
    const ns = t.data.styles.find(function (s) { return s.id !== t.data.currentStyle })
    t.pickStyle({ currentTarget: { dataset: { id: ns.id } } })
    ok('M6 换款后颜色仍然是刚才那个非默认色',
      t.data.currentColor === odd.id, String(t.data.currentColor))
    ok('M7 颜色名与 id 一致',
      t.data.currentColorName === odd.name,
      t.data.currentColorName + ' vs ' + odd.name)
  }

  /* ========== M3 一次性清空全部记录 ========== */
  {
    store.clearRecords()
    // 造 3 条
    for (let i = 0; i < 3; i++) {
      store.addRecord({ styleId: 'bob', styleName: '波波头', colorId: 'black', colorName: '自然黑', tempFilePath: 't' + i })
    }
    ok('M8 铺垫：有 3 条记录', store.listRecords().length === 3, String(store.listRecords().length))

    const h = load('pages/history/history.js')
    h.onLoad ? h.onLoad({}) : null
    h.refresh()
    modals.length = 0
    h.clearAll({})
    ok('M9 清空前弹了确认框', modals.length > 0, JSON.stringify(modals))
    ok('M10 确认后记录全清', store.listRecords().length === 0,
      String(store.listRecords().length))

    h.refresh()
    ok('M11 列表也跟着空了', Array.isArray(h.data.records) && h.data.records.length === 0,
      'len=' + (h.data.records ? h.data.records.length : 'n/a'))
  }

  /* ========== M4 删完再拍一张，新记录是第 1 条 ========== */
  {
    const t = load('pages/tryon/tryon.js')
    t.onLoad({})
    t._captureLook = { style: t.data.currentStyle, color: t.data.currentColor, mirror: true }
    t.afterCompose && t.afterCompose('wxfile://fresh.jpg', '')
    const recs = store.listRecords()
    ok('M12 清空后再拍，记录里恰好 1 条且是新的',
      recs.length === 1 && recs[0].photoPath.indexOf('store://') === 0,
      'len=' + recs.length)
  }

  /* ========== M5 从我的页跳回试戴页 ========== */
  {
    navs.length = 0
    const p = load('pages/profile/profile.js')
    p.onLoad ? p.onLoad({}) : null
    p.goGallery && p.goGallery()
    ok('M13 我的页能跳到发型库', navs.length === 1 && String(navs[0]).indexOf('/pages/gallery/gallery') === 0,
      JSON.stringify(navs))
  }

  console.log('')
  console.log('[顾客连续操作路径] ' + pass + ' 通过 / ' + fail + ' 失败')
  if (fail) {
    console.log('')
    failures.forEach(function (f) { console.log('  FAIL  ' + f) })
  }
  process.exit(fail ? 1 : 0)
}

main()
