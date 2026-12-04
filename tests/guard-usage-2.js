/**
 * 剩余两个保护机制的使用检查（guard-usage-2）
 *
 * 第 92、93 轮做成了 `_alive` / `busyShoot` / `_suppressTap` 三个守门。这轮补最后两个：
 *
 *   - `swipe.consume(...)`  横滑误触保护
 *      横滑选款时手指一停就可能被当成一次 tap。不消费的话，
 *      用户明明在滑动，结果选中的是他滑过的那一款。
 *
 *   - `_fromShare`          分享进入的一次性引导
 *      只有从分享进来才提示一次（第 72 轮已验行为），
 *      这轮守它的**初始化来源**：只能由 onLoad 的 options 决定，不能到处乱设。
 *
 * 守四件事：
 *   K1 横滑选择器（款式条 / 色带 / 预览色）的点击处理器都要消费 swipe；
 *   K2 消费之后才继续往下走（顺序不能反，否则误触已经生效了才判断）；
 *   K3 `_fromShare` 只在 onLoad 里由 options 赋值一次；
 *   K4 两个机制都真有在用。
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

/** 取方法体（按大括号配平） */
function body(src, name) {
  const re = new RegExp('\\n  ' + name + '\\([^)]*\\) {')
  const m = re.exec(src)
  if (!m) return null
  const start = m.index + m[0].length - 1
  let depth = 0, started = false
  for (let i = start; i < src.length; i++) {
    const ch = src.charAt(i)
    if (ch === '{') { depth++; started = true }
    else if (ch === '}') { depth--; if (started && depth === 0) return src.slice(start, i + 1) }
  }
  return null
}

function main() {
  const T = fs.readFileSync(path.join(ROOT, 'pages', 'tryon', 'tryon.js'), 'utf8')
  const G = fs.readFileSync(path.join(ROOT, 'pages', 'gallery', 'gallery.js'), 'utf8')
  const H = fs.readFileSync(path.join(ROOT, 'pages', 'history', 'history.js'), 'utf8')

  /* ---------- K1/K2 横滑选择器的点击处理器要消费 swipe ---------- */
  //
  // tryon 有两个横滑条：款式条（_stripSwipe）与色带（_colorSwipe）。
  {
    const cases = [
      { file: 'tryon', name: 'pickStyle', key: '_stripSwipe' },
      { file: 'tryon', name: 'pickColor', key: '_colorSwipe' }
    ]
    const missing = []
    cases.forEach(function (c) {
      const b = body(T, c.name)
      if (!b) { missing.push(c.name + '（方法不存在）'); return }
      if (!new RegExp('swipe\\.consume\\(this\\.' + c.key + '\\)').test(b)) {
        missing.push(c.name + ' 未消费 ' + c.key)
      }
    })
    ok('K1 款式条与色带的点击处理器都消费了横滑误触保护',
      missing.length === 0, missing.join('; '))
  }

  /* ---------- K2 消费要在改变选择之前 ---------- */
  {
    const b = body(T, 'pickStyle') || ''
    const iConsume = b.indexOf('swipe.consume')
    const iAssign = b.indexOf('this.data.currentStyle') >= 0
      ? b.indexOf('this.data.currentStyle')
      : b.indexOf('applyStyleId')
    ok('K2 横滑消费发生在改变当前款之前（顺序反了误触已经生效）',
      iConsume >= 0 && (iAssign < 0 || iConsume < iAssign),
      'consume=' + iConsume + ' assign=' + iAssign)
  }

  /* ---------- K1' 发型库预览色横滑也应消费 ---------- */
  {
    // ⚠️ 真实方法名是 pickPreviewColor（第 94 轮首版猜成 onPreviewTap，误报）
    const b = body(G, 'pickPreviewColor') || ''
    ok('K3 发型库色带的点击也消费横滑保护（滚动时不该顺手换预览色）',
      /swipe\.consume/.test(b), 'pickPreviewColor 里没找到 swipe.consume')
  }

  /* ---------- K3 _fromShare 只在 onLoad 由 options 赋值 ---------- */
  {
    const assigns = (T.match(/this\._fromShare\s*=\s*[^;\n]+/g) || []).length
    ok('K4 _fromShare 的赋值点不多于 2 处（onLoad 初始化 + hintShareEntry 消费一次）',
      assigns <= 2, 'assigns=' + assigns)

    // onLoad 里的赋值必须来自 options
    const onLoad = body(T, 'onLoad') || ''
    ok('K5 onLoad 里 _fromShare 由 options 决定（不是写死 true）',
      /this\._fromShare\s*=\s*!!\(options &&/.test(onLoad),
      '没找到 this._fromShare = !!(options && ...)')

    // 消费点必须置回 false
    const hint = body(T, 'hintShareEntry') || ''
    ok('K6 引导只提示一次：消费后 _fromShare 置回 false',
      /this\._fromShare\s*=\s*false/.test(hint), '没找到置回 false')
  }

  /* ---------- K4 两个机制都真有在用 ---------- */
  {
    const swipeCount = (T.match(/swipe\.consume\(/g) || []).length +
      (G.match(/swipe\.consume\(/g) || []).length +
      (H.match(/swipe\.consume\(/g) || []).length
    ok('K7 全仓 swipe.consume 至少 3 处（机制没被删空）',
      swipeCount >= 3, 'count=' + swipeCount)

    const fromShareCount = (T.match(/_fromShare/g) || []).length
    // 3 处是正常形态：onLoad 初始化 + hintShareEntry 判断 + 置回 false
    ok('K8 _fromShare 至少 3 处（初始化/判断/消费）',
      fromShareCount >= 3, 'count=' + fromShareCount)
  }

  /* ---------- 行为：横滑后紧跟的 tap 应被吞掉 ---------- */
  //
  // 这条是最终判决：静态检查只能证明"调了"，行为才能证明"真的吞掉了"。
  {
    if (typeof global.Path2D === 'undefined') {
      global.Path2D = class { moveTo() {} lineTo() {} bezierCurveTo() {} closePath() {} }
    }
    const storage = {}
    global.wx = {
      getStorageSync(k) { return Object.prototype.hasOwnProperty.call(storage, k) ? storage[k] : '' },
      setStorageSync(k, v) { storage[k] = v },
      removeStorageSync(k) { delete storage[k] },
      getStorageInfoSync() { return { keys: [], currentSize: 1, limitSize: 10240 } },
      getSystemInfoSync() { return { platform: 'android', statusBarHeight: 24, pixelRatio: 2, safeArea: { bottom: 810 } } },
      getWindowInfo() { return { statusBarHeight: 24, screenHeight: 844, windowWidth: 375, windowHeight: 667, pixelRatio: 2, safeArea: { top: 24, left: 0, right: 375, bottom: 810 } } },
      getMenuButtonBoundingClientRect() { return { top: 28, bottom: 60, height: 32, width: 87, left: 296, right: 383 } },
      getSetting(o) { if (o && o.success) o.success({ authSetting: {} }) },
      showToast() {}, showModal() {}, navigateBack() {}, navigateTo() {}, switchTab() {}, redirectTo() {},
      nextTick(fn) { if (fn) fn() },
      createOffscreenCanvas() { return { getContext() { return {} } } },
      getUpdateManager() { return { onCheckForUpdate() {}, onUpdateReady() {}, onUpdateFailed() {}, applyUpdate() {} } },
      onMemoryWarning() {},
      getFileSystemManager() { return { getFileInfo(o) { if (o && o.success) o.success({ size: 300 * 1024 }) }, saveFile(o) { if (o && o.success) o.success({ savedFilePath: 'store://p.jpg' }) }, removeSavedFile(o) { if (o && o.success) o.success({}) } } },
      getSavedFileList(o) { if (o && o.success) o.success({ fileList: [] }) }
    }
    global.getApp = function () { return { globalData: {}, flushUpdate() {} } }
    global.getCurrentPages = function () { return [] }

    let pageObj = null
    global.Page = function (o) { pageObj = o }
    require(path.join(ROOT, 'pages', 'tryon', 'tryon.js'))

    const swipeUtil = require(path.join(ROOT, 'utils', 'swipe-guard.js'))

    const inst = Object.create(pageObj)
    inst.data = JSON.parse(JSON.stringify(pageObj.data))
    inst.setData = function (patch, cb) {
      Object.keys(patch || {}).forEach(function (k) { inst.data[k] = patch[k] })
      if (cb) cb()
    }
    inst.onLoad({})
    inst._alive = true
    inst.render = function () {}
    inst.data.shooting = false

    const before = inst.data.currentStyle
    const target = inst.data.styles.find(function (s) { return s.id !== before })

    // 模拟"横滑过再松手"：先用 swipe-guard 记一次拖动，再触发 tap
    try {
      swipeUtil.start({ touches: [{ clientX: 100, clientY: 200 }] }, inst._stripSwipe = inst._stripSwipe || {})
      swipeUtil.move({ touches: [{ clientX: 40, clientY: 200 }] }, inst._stripSwipe)
    } catch (e) { /* 签名不同就跳过这半段 */ }

    inst.pickStyle({ currentTarget: { dataset: { id: target.id } } })
    ok('K9 横滑之后的 tap 不会选中滑过的那一款（swipe.consume 真的吞掉了）',
      inst.data.currentStyle === before,
      'before=' + before + ' after=' + inst.data.currentStyle)
  }

  console.log('')
  console.log('[保护机制使用检查二] ' + pass + ' 通过 / ' + fail + ' 失败')
  if (fail) {
    console.log('')
    failures.forEach(function (f) { console.log('  FAIL  ' + f) })
  }
  process.exit(fail ? 1 : 0)
}

main()
