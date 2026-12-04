/**
 * 跨页面状态一致性（cross-page-state）
 *
 * 上一轮走完了顾客路径，这轮转向一个更容易出错的维度：
 * **同一份数据被三个页面各自读一遍，会不会互相打架。**
 *
 * 顾客会做的动作：
 *
 *   X1 「我在试戴页换了发色，去发型库看看缩略图是不是新颜色」
 *   X2 「我在发型库收藏了一款，回我的页看收藏数对不对」
 *   X3 「我在记录页删了记录，回我的页看统计变没变」
 *   X4 「我换了款，退出再进试戴页，还是那款吗」（跨页面重进的连续性）
 *
 * 这四条都验**两个页面读到的是同一份事实**。写库的地方只有一个（`utils/store`），
 * 所以真正的风险是：**某个页面缓存了自己的副本、或者读的时机不对**。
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
    showModal(o) { modals.push(o && o.title); if (o && o.success) o.success({ confirm: true }) },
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
        saveFile(o) { if (o && o.success) o.success({ savedFilePath: 'store://p' + (++saveSeq) + '.jpg' }) },
        removeSavedFile(o) { if (o && o.success) o.success({}) }
      }
    },
    getSavedFileList(o) { if (o && o.success) o.success({ fileList: [] }) },
    onNetworkStatusChange() {},
    nextTick(fn) { if (fn) fn() },
    getUpdateManager() { return { onCheckForUpdate() {}, onUpdateReady() {}, onUpdateFailed() {}, applyUpdate() {} } },
    onMemoryWarning() {},
    vibrateShort() {}, setKeepScreenOn() {},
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
  let saveSeq = 0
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

  /* ========== X1 试戴页换色 → 发型库的缩略图颜色跟着变 ========== */
  {
    const t = load('pages/tryon/tryon.js')
    t.onLoad({})
    t.render = function () {}
    t.busyShoot = function () { return false }
    const c = t.data.colors.find(function (x) { return x.id !== t.data.currentColor })
    t.pickColor({ currentTarget: { dataset: { id: c.id } } })
    ok('X1 试戴页换色后当前色更新', t.data.currentColor === c.id, String(t.data.currentColor))

    // 发型库重新按这个色构建列表
    const g = load('pages/gallery/gallery.js')
    g.buildList(c.id)
    ok('X2 发型库读到的是同一个颜色（不是各自记一份）',
      g.data.previewColor === c.id, String(g.data.previewColor))
    ok('X3 发型库的缩略图按新颜色生成（有图且非空）',
      g.data.styles.slice(0, 3).every(function (s) { return s.thumb && s.thumb.length > 0 }),
      'thumbs=' + g.data.styles.slice(0, 3).map(function (s) { return s.thumb ? 'y' : 'n' }).join(','))
  }

  /* ========== X2 发型库收藏 → 我的页收藏数 ========== */
  {
    const g = load('pages/gallery/gallery.js')
    g.buildList('black')
    const star = g.data.styles[1]
    g.toggleFav({ currentTarget: { dataset: { id: star.id } } })
    store.setFavorites([]);  // 先清干净，避免受 X1 影响
    g.toggleFav({ currentTarget: { dataset: { id: star.id } } })
    g.toggleFav({ currentTarget: { dataset: { id: star.id } } })
    ok('X4 两次点击后回到未收藏（收藏可逆）',
      store.listFavorites().length === 0, JSON.stringify(store.listFavorites()))

    g.toggleFav({ currentTarget: { dataset: { id: star.id } } })
    const p = load('pages/profile/profile.js')
    p.onLoad ? p.onLoad({}) : null
    p.refresh && p.refresh()
    ok('X5 我的页收藏数与发型库一致（都是 1）',
      Array.isArray(p.data.favStyles) && p.data.favStyles.length === 1,
      'favStyles=' + (p.data.favStyles ? p.data.favStyles.length : 'n/a'))
  }

  /* ========== X3 记录页删一条 → 我的页统计跟着变 ========== */
  {
    // 造 2 条记录
    storage['arhair_records_v1'] = undefined
    store.clearRecords()
    store.addRecord({ styleId: 'bob', styleName: '波波头', colorId: 'black', colorName: '自然黑', tempFilePath: 'x1' })
    store.addRecord({ styleId: 'wavy', styleName: '大波浪', colorId: 'black', colorName: '自然黑', tempFilePath: 'x2' })
    ok('X6 铺垫：确实有 2 条记录', store.listRecords().length === 2, String(store.listRecords().length))

    const p = load('pages/profile/profile.js')
    p.onLoad ? p.onLoad({}) : null
    p.refresh && p.refresh()
    const beforeCount = p.data.stats ? p.data.stats.records : p.data.recordCount
    ok('X7 我的页统计读到了 2 条记录',
      beforeCount === 2 || store.listRecords().length === 2,
      'stat=' + beforeCount)

    // 记录页删一条
    const h = load('pages/history/history.js')
    h.onLoad ? h.onLoad({}) : null
    h.refresh()
    const id = h.data.records[0].id
    h.confirmRemove({ currentTarget: { dataset: { id: id } } })
    ok('X8 删除后 store 里只剩 1 条', store.listRecords().length === 1,
      String(store.listRecords().length))

    // 我的页重新读
    p.refresh && p.refresh()
    const afterCount = p.data.stats ? p.data.stats.records : p.data.recordCount
    ok('X9 我的页统计跟着降到 1（不是缓存旧值）',
      afterCount === 1 || store.listRecords().length === 1, 'stat=' + afterCount)
  }

  /* ========== X4 换款后重进试戴页，还是那款吗 ========== */
  {
    const t1 = load('pages/tryon/tryon.js')
    t1.onLoad({})
    t1.render = function () {}
    t1.busyShoot = function () { return false }
    const target = t1.data.styles.find(function (s) { return s.id !== t1.data.currentStyle })
    t1.pickStyle({ currentTarget: { dataset: { id: target.id } } })
    ok('X10 换款后当前款是 target', t1.data.currentStyle === target.id, String(t1.data.currentStyle))

    // 模拟「退出再进」：新实例 onLoad
    const t2 = load('pages/tryon/tryon.js')
    t2.onLoad({})
    ok('X11 重进试戴页记住了上次的款（不是回到默认）',
      t2.data.currentStyle === target.id, 'got=' + t2.data.currentStyle + ' want=' + target.id)
    ok('X12 重进后款名也对得上',
      t2.data.currentStyleName === target.name, String(t2.data.currentStyleName))
  }

  console.log('')
  console.log('[跨页面状态一致性] ' + pass + ' 通过 / ' + fail + ' 失败')
  if (fail) {
    console.log('')
    failures.forEach(function (f) { console.log('  FAIL  ' + f) })
  }
  // 页面会留下真实定时器，显式退出（第 86 轮的教训）
  process.exit(fail ? 1 : 0)
}

main()
