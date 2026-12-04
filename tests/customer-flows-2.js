/**
 * 顾客真实操作路径（二）：收藏 / 分享 / 清除数据
 *
 * 第 88 轮按顾客视角走了三条路径，这轮补齐另外三条，都是**有明确结果预期**的：
 *
 *   K1 「我喜欢这款，收藏一下，去我的页看看」——收藏 → 我的页收藏数增加 → 点进去能看到
 *   K2 「我把这款分享给朋友」——分享卡片带款与色，朋友打开落在同款同色
 *   K3 「我想从头开始」——清除本机数据 → 再进页面回到初始态（不是残留上次的选择）
 *
 * 这三条都验**最终状态**。K3 尤其重要：第 45 轮曾因为手抄 key 名单漏了
 * `arhair_last_pick_v1`，用户清了数据、再进试戴页还是上次那款发型。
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
    previewImage(o) { if (o && o.success) o.success({}) },
    makePhoneCall() {},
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
        fillText() {}, set fillStyle(v) {}, set strokeStyle(v) {},
        set lineWidth(v) {}, set globalAlpha(v) {}, set globalCompositeOperation(v) {},
        set lineCap(v) {}, set lineJoin(v) {}
      } } }
    },
    createCanvasContext() { return { draw() {} } }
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

  /* ================= K1 收藏 → 我的页 → 点进去 ================= */
  {
    const store = require(path.join(ROOT, 'utils', 'store.js'))
    store.setFavorites([])

    // 在发型库收藏一款
    const g = load('pages/gallery/gallery.js')
    g.onLoad({})
    const target = g.data.styles[2]
    g.toggleFav({ currentTarget: { dataset: { id: target.id } } })
    ok('K1 点了收藏后 store 里真的有这一款',
      store.listFavorites().indexOf(target.id) >= 0, JSON.stringify(store.listFavorites()))

    // 去我的页看收藏数
    const p = load('pages/profile/profile.js')
    p.onLoad ? p.onLoad({}) : null
    p.refresh && p.refresh()
    const favCount = Array.isArray(p.data.favStyles) ? p.data.favStyles.length : -1
    ok('K2 我的页能读到 1 个收藏',
      favCount === 1, 'favCount=' + favCount)
    ok('K3 我的页显示的收藏就是刚收藏的那款',
      Array.isArray(p.data.favStyles) && p.data.favStyles[0] &&
      p.data.favStyles[0].id === target.id,
      JSON.stringify(p.data.favStyles && p.data.favStyles.map ? p.data.favStyles.map(function (s) { return s.id }) : null))

    // 从我的页点进收藏
    navs.length = 0
    p.openFav({ currentTarget: { dataset: { id: target.id } } })
    ok('K4 点收藏项会跳到试戴页', navs.length === 1 && String(navs[0]).indexOf('/pages/tryon/tryon') === 0,
      JSON.stringify(navs))
    ok('K5 跳转带上这款的 id（落地就是它）',
      String(navs[0]).indexOf('style=' + target.id) >= 0, String(navs[0]))
  }

  /* ================= K2 分享 → 对方落在同款同色 ================= */
  {
    const t = load('pages/tryon/tryon.js')
    t.onLoad({})
    t.data.currentStyle = 'bob'
    t.data.currentColor = 'chestnut'
    const share = t.onShareAppMessage ? t.onShareAppMessage() : null
    ok('K6 试戴页能生成分享内容', !!share, String(share))
    if (share) {
      ok('K7 分享标题提到发型（对方能看到是什么）',
        typeof share.title === 'string' && share.title.length > 0, String(share.title))
      ok('K8 分享路径带 style 与 color',
        String(share.path || '').indexOf('style=bob') >= 0 &&
        String(share.path || '').indexOf('color=chestnut') >= 0,
        String(share.path))

      // 对方按这个 path 进来
      const t2 = load('pages/tryon/tryon.js')
      const q = {}
      String(share.path || '').split('?')[1] && String(share.path).split('?')[1].split('&')
        .forEach(function (kv) {
          const p = kv.split('=')
          if (p[0]) q[decodeURIComponent(p[0])] = decodeURIComponent(p[1] || '')
        })
      t2.onLoad(q)
      ok('K9 对方打开后落在同一款', t2.data.currentStyle === 'bob', String(t2.data.currentStyle))
      ok('K10 对方打开后落在同一发色', t2.data.currentColor === 'chestnut', String(t2.data.currentColor))
    }
  }

  /* ================= K3 清除数据 → 回到初始态 ================= */
  {
    const store = require(path.join(ROOT, 'utils', 'store.js'))
    // 先存一份「上次选择」，模拟用户用过一阵
    // 签名是 saveLastPick(styleId, colorId, by)，三个位置参数（第 89 轮首版传了对象，存进去是空串）
    store.saveLastPick('longbob', 'honey', 'user')
    const before = store.getLastPick()
    ok('K11 铺垫：确实存了上次选择', !!before && before.style === 'longbob',
      JSON.stringify(before))

    // 清除
    const p = load('pages/profile/profile.js')
    p.onLoad ? p.onLoad({}) : null
    p.clearAllData({})
    ok('K12 清除前弹了确认框（破坏性操作必须确认）',
      modals.length > 0, JSON.stringify(modals))

    const after = store.getLastPick()
    ok('K13 清除后上次选择被清掉（不会残留上次那款发型）',
      !after || !after.style, JSON.stringify(after))
    ok('K14 清除后收藏也清空', store.listFavorites().length === 0,
      JSON.stringify(store.listFavorites()))
    ok('K15 清除后记录也清空', store.listRecords().length === 0,
      String(store.listRecords().length))

    // 再进试戴页，应该是默认款而不是上次那款
    const t = load('pages/tryon/tryon.js')
    t.onLoad({})
    ok('K16 再次进入试戴页回到默认款（不是上次的 longbob）',
      t.data.currentStyle !== 'longbob', String(t.data.currentStyle))
  }

  console.log('')
  console.log('[顾客操作路径二] ' + pass + ' 通过 / ' + fail + ' 失败')
  if (fail) {
    console.log('')
    failures.forEach(function (f) { console.log('  FAIL  ' + f) })
  }
  // 页面会留下真实定时器，显式退出（第 86 轮的教训）
  process.exit(fail ? 1 : 0)
}

main()
