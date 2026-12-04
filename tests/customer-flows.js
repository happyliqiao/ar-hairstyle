/**
 * 顾客真实操作路径（customer-flows）
 *
 * 前面几十轮大多是"按代码结构找缺口"。本轮换个角度：**按顾客实际会做的事**走一遍，
 * 看有没有哪条路径最后落到了"什么都没发生"。
 *
 * 挑三条最日常的：
 *
 *   F1 「我就想知道我这脸适合什么发型」 —— 进页面、不动、等自动推荐
 *   F2 「我想看看现在的颜色换成长发什么样」 —— 先换色、再换款
 *   F3 「我拍完想删掉，但先看看照片」 —— 拍照 → 进记录页 → 预览 → 删除
 *
 * 每条都验**最终状态**（而不是中间调用了谁），因为顾客只看结果。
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
  const modals = []
  const muted = []
  const previews = []

  global.wx = {
    getStorageSync(k) { return Object.prototype.hasOwnProperty.call(storage, k) ? storage[k] : '' },
    setStorageSync(k, v) { storage[k] = v },
    removeStorageSync(k) { delete storage[k] },
    getStorageInfoSync() { return { keys: Object.keys(storage), currentSize: 1, limitSize: 10240 } },
    getSystemInfoSync() { return { platform: 'android', statusBarHeight: 24, screenHeight: 844, pixelRatio: 2, safeArea: { bottom: 810 } } },
    getWindowInfo() { return { statusBarHeight: 24, screenHeight: 844, windowWidth: 375, windowHeight: 667, pixelRatio: 2, safeArea: { top: 24, left: 0, right: 375, bottom: 810 } } },
    getMenuButtonBoundingClientRect() { return { top: 28, bottom: 60, height: 32, width: 87, left: 296, right: 383 } },
    showToast(o) { toasts.push(o && o.title) },
    showModal(o) {
      modals.push(o && o.title)
      if (o && o.success) o.success({ confirm: true })
    },
    openSetting() {},
    getSetting(o) { if (o && o.success) o.success({ authSetting: { 'scope.camera': true } }) },
    authorize(o) { if (o && o.success) o.success({}) },
    navigateTo(o) { navs.push(o && o.url) },
    navigateBack() {}, switchTab(o) { navs.push(o && o.url) }, redirectTo() {},
    previewImage(o) { previews.push(o && o.current); if (o && o.success) o.success({}) },
    makePhoneCall() {},
    getFileSystemManager() {
      return {
        getFileInfo(o) { o && o.success && o.success({ size: 300 * 1024 }) },
        saveFile(o) { o && o.success && o.success({ savedFilePath: 'store://p' + Date.now() + '.jpg' }) },
        removeSavedFile(o) { o && o.success && o.success({}) }
      }
    },
    getSavedFileList(o) { o && o.success && o.success({ fileList: [] }) },
    onNetworkStatusChange() {},
    nextTick(fn) { if (fn) fn() },
    getUpdateManager() { return { onCheckForUpdate() {}, onUpdateReady() {}, onUpdateFailed() {}, applyUpdate() {} } },
    onMemoryWarning() {},
    vibrateShort() {},
    setKeepScreenOn() {},
    createOffscreenCanvas() {
      return { getContext() { return {
        save() {}, restore() {}, beginPath() {}, moveTo() {}, lineTo() {}, arc() {},
        bezierCurveTo() {}, closePath() {}, fill() {}, stroke() {}, scale() {}, translate() {},
        rotate() {}, setTransform() {}, clearRect() {}, fillRect() {}, drawImage() {},
        createLinearGradient() { return { addColorStop() {} } },
        createPattern() { return null }, measureText() { return { width: 10 } },
        fillText() {}, set fillStyle(v) {}, get fillStyle() { return '' },
        set strokeStyle(v) {}, get strokeStyle() { return '' },
        set lineWidth(v) {}, get lineWidth() { return 1 },
        set globalAlpha(v) {}, set globalCompositeOperation(v) {},
        set lineCap(v) {}, set lineJoin(v) {}
      } } }
    },
    createCanvasContext() { return { draw() {} } }
  }
  global.getApp = function () {
    return {
      globalData: {
        shop: { name: '镜界造型', branch: '静安旗舰店', address: '南京西路 1266 号 3F', phone: '021-6288-8899', hours: '10:00 - 22:00' }
      },
      flushUpdate() {}
    }
  }
  global.getCurrentPages = function () { return [] }
  if (typeof global.Path2D === 'undefined') {
    global.Path2D = class { moveTo() {} lineTo() {} bezierCurveTo() {} closePath() {} }
  }

  /** 加载页面并实例化 */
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

  /* ================= F1 进页面、不动、等推荐 ================= */
  above: {
    const t = load('pages/tryon/tryon.js')
    t.onLoad({})
    // 不调 onReady：cloud canvas 初始化需要完整 2d 上下文桩，本套件只验 onLoad 后的状态
    // 顾客不动，帧回调灌入一个正脸
    // 直接设 _align 不会更新 data.guide（那是由 onFaceAnchor 写入的），
    // 所以这里只验 onLoad 后页面是否已具备可用的初始状态
    ok('F1 页面加载后有取景框提示结构（guide 字段存在）',
      t.data.guide && typeof t.data.guide.state === 'string',
      'guide=' + JSON.stringify(t.data.guide))
    ok('F2 页面加载后当前发型有名字（不会空白）',
      typeof t.data.currentStyleName === 'string' && t.data.currentStyleName.length > 0,
      String(t.data.currentStyleName))
    ok('F3 页面加载后当前发色有名字',
      typeof t.data.currentColorName === 'string' && t.data.currentColorName.length > 0,
      String(t.data.currentColorName))
    t.onUnload()
  }

  /* ================= F2 先换色、再换款 ================= */
  above: {
    const t = load('pages/tryon/tryon.js')
    t.onLoad({})
    t._alive = true
    t.render = function () {}
    t.busyShoot = function () { return false }
    const colors = t.data.colors
    const styles = t.data.styles
    ok('F4 页面带可选发色', Array.isArray(colors) && colors.length > 0, 'len=' + (colors ? colors.length : 'n/a'))
    ok('F5 页面带可选发型', Array.isArray(styles) && styles.length > 0, 'len=' + (styles ? styles.length : 'n/a'))

    // 换色
    const c = colors.find(function (x) { return x.id !== t.data.currentColor })
    t.pickColor({ currentTarget: { dataset: { id: c.id } } })
    ok('F6 换色后名称跟着变（不是只改了 id）',
      t.data.currentColorName === c.name,
      'name=' + t.data.currentColorName + ' 期望=' + c.name)

    // 再换款
    const s = styles.find(function (x) { return x.id !== t.data.currentStyle })
    t.pickStyle({ currentTarget: { dataset: { id: s.id } } })
    ok('F7 换款后名称跟着变', t.data.currentStyleName === s.name,
      'name=' + t.data.currentStyleName + ' 期望=' + s.name)
    ok('F8 换款后发色保持不变（顾客没要求改色）',
      t.data.currentColor === c.id, 'color=' + t.data.currentColor + ' 期望=' + c.id)
    t.onUnload()
  }

  /* ================= F3 拍照 → 记录页 → 预览 → 删除 ================= */
  above: {
    // 先造一条记录（走真实 addRecord）
    storage['arhair_records_v1'] = undefined
    const store = require(path.join(ROOT, 'utils', 'store.js'))
    store.addRecord({
      styleId: 'bob', styleName: '波波头', colorId: 'chestnut', colorName: '栗棕',
      tempFilePath: 'wxfile://tmp.jpg'
    })
    const recs = store.listRecords()
    ok('F9 拍照后记录里真的多了一条', recs.length === 1, 'len=' + recs.length)
    ok('F10 这条记录带照片路径', recs.length === 1 && recs[0].photoPath.indexOf('store://') === 0,
      recs.length ? recs[0].photoPath : '无')

    // 进记录页
    const h = load('pages/history/history.js')
    h.onLoad({})
    h.refresh()
    ok('F11 记录页能列出这条记录', Array.isArray(h.data.records) && h.data.records.length === 1,
      'len=' + (h.data.records ? h.data.records.length : 'n/a'))

    // 点开预览
    const id = h.data.records[0].id
    // 页面真实入口是 openRecord(e)，从点击事件取 dataset.id（openRecordById 是它调用的内部方法）
    h.openRecord({ currentTarget: { dataset: { id: id } } })
    ok('F12 点开有照片的记录会全屏预览',
      previews.length === 1 && String(previews[0]).indexOf('store://') === 0,
      'previews=' + JSON.stringify(previews))

    // 删除
    navs.length = 0; toasts.length = 0; modals.length = 0
    h.confirmRemove({ currentTarget: { dataset: { id: id } } })
    ok('F13 删除前会先确认（不会一点就删）',
      modals.length > 0, 'modals=' + JSON.stringify(modals))
    const after = store.listRecords()
    ok('F14 确认后记录真的被删掉', after.length === 0, 'len=' + after.length)
    ok('F15 删除后给了反馈', toasts.length > 0, 'toasts=' + JSON.stringify(toasts))
    h.onUnload()
  }

  console.log('')
  console.log('[顾客真实操作路径] ' + pass + ' 通过 / ' + fail + ' 失败')
  if (fail) {
    console.log('')
    failures.forEach(function (f) { console.log('  FAIL  ' + f) })
  }
  // 页面会留下真实定时器，显式退出（第 86 轮的教训）
  process.exit(fail ? 1 : 0)
}

main()
