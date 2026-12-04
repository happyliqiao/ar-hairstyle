/**
 * 保护机制必须用上（guard-usage）
 *
 * 第 92 轮把 `_alive` 漏用的问题做成了自动守门，首跑抓到 3 处、共修 5 处。
 * 这轮用同样的手法扫另外两个保护机制：
 *
 *   - `busyShoot()`        拍照中不接受新操作
 *      拍照期间改款/改色会让照片和预览对不上（这是 compose 注释里写明的）。
 *   - `_suppressTap`       长按删除后抑制误触 tap
 *      微信在长按之后仍会派发一次 tap，不拦的话「删除确认框」和大图预览会叠在一起。
 *
 * 守四件事：
 *   G1 会改当前款/色的方法，必须在前几行查 `busyShoot`；
 *   G2 长按删除的处理器必须置 `_suppressTap`；
 *   G3 同一次 tap 的处理器必须消费 `_suppressTap`（置回 false 并 return）；
 *   G4 两个机制都得真有地方在用（防止被删干净后守门形同虚设）。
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

/** 取一个方法体（按大括号配平） */
function methodBody(src, name) {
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
  const TRYON = fs.readFileSync(path.join(ROOT, 'pages', 'tryon', 'tryon.js'), 'utf8')
  const HIST = fs.readFileSync(path.join(ROOT, 'pages', 'history', 'history.js'), 'utf8')
  const GAL = fs.readFileSync(path.join(ROOT, 'pages', 'gallery', 'gallery.js'), 'utf8')

  /* ---------- G1 tryon 里改款/改色的入口都要查 busyShoot ---------- */
  //
  // 注释依据（compose 附近）：拍照期间换色会让照片和预览对不上。
  {
    const must = ['pickStyle', 'pickColor', 'useRecStyle', 'resetAdjust']
    const missing = []
    must.forEach(function (m) {
      const body = methodBody(TRYON, m)
      if (!body) { missing.push(m + '（方法不存在）'); return }
      // 只看方法开头 3 行（守卫应放在最前面）
      const head = body.split('\n').slice(0, 4).join('\n')
      if (!/busyShoot\(\)/.test(head)) missing.push(m)
    })
    ok('G1 改款/改色的入口在最前面查了 busyShoot',
      missing.length === 0, missing.join(', '))
  }

  /* ---------- G2 长按删除要置 _suppressTap ---------- */
  {
    const setter = methodBody(HIST, 'confirmRemove') || HIST
    ok('G2 长按删除的处理器置了 _suppressTap（否则随后那次 tap 会叠上预览）',
      /this\._suppressTap\s*=\s*true/.test(setter),
      '在 confirmRemove 里没找到 _suppressTap = true')

    const galSetter = methodBody(GAL, 'toggleFav') || GAL
    ok('G3 发型库点星后也置了 _suppressTap（同样的长按误触问题）',
      /this\._suppressTap\s*=\s*true/.test(galSetter),
      '在 gallery.toggleFav 里没找到')
  }

  /* ---------- G3 消费方：tap 处理器要检查并置回 false ---------- */
  {
    const open = methodBody(HIST, 'openRecord') || ''
    ok('G4 记录页的 tap 处理器消费了 _suppressTap（置回 false 并 return）',
      /if\s*\(\s*this\._suppressTap\s*\)\s*{/.test(open) &&
      /this\._suppressTap\s*=\s*false/.test(open),
      'openRecord 里没找到消费逻辑')
  }
  {
    // 发型库的消费点可能在别的方法里，全文件搜一次
    ok('G5 发型库里有 _suppressTap 的消费点',
      (GAL.match(/this\._suppressTap\s*=\s*false/g) || []).length >= 1,
      '没找到 _suppressTap = false')
  }

  /* ---------- G4 两个机制都得真有在用 ---------- */
  {
    const busyInTryon = (TRYON.match(/this\.busyShoot\(\)|busyShoot\(\)/g) || []).length
    ok('G6 tryon 里 busyShoot 至少被用在 4 处（机制没被删空）',
      busyInTryon >= 4, 'count=' + busyInTryon)

    const suppressTotal = (HIST.match(/_suppressTap/g) || []).length +
      (GAL.match(/_suppressTap/g) || []).length
    ok('G7 _suppressTap 至少被用于 4 处（置位与消费成对存在）',
      suppressTotal >= 4, 'count=' + suppressTotal)
  }

  /* ---------- G5 拍照期间确实会被拦住的实证 ---------- */
  //
  // 静态扫描可能误判（比如守卫写在别的分支），这里再补一条行为断言：
  // 拍照中调 pickStyle 不得改变当前款。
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

    const inst = Object.create(pageObj)
    inst.data = JSON.parse(JSON.stringify(pageObj.data))
    inst.setData = function (patch, cb) {
      Object.keys(patch || {}).forEach(function (k) { inst.data[k] = patch[k] })
      if (cb) cb()
    }
    inst.onLoad({})
    inst._alive = true
    inst.render = function () {}
    inst.data.shooting = true   // 拍照中
    const before = inst.data.currentStyle
    const target = inst.data.styles.find(function (s) { return s.id !== before })
    inst.pickStyle({ currentTarget: { dataset: { id: target.id } } })
    ok('G8 拍照中调 pickStyle 不会改变当前款（busyShoot 真的拦住了）',
      inst.data.currentStyle === before,
      'before=' + before + ' after=' + inst.data.currentStyle)

    // 非拍照时可以正常换
    inst.data.shooting = false
    inst.pickStyle({ currentTarget: { dataset: { id: target.id } } })
    ok('G9 不在拍照时 pickStyle 正常工作',
      inst.data.currentStyle === target.id, 'got=' + inst.data.currentStyle)
  }

  console.log('')
  console.log('[保护机制使用检查] ' + pass + ' 通过 / ' + fail + ' 失败')
  if (fail) {
    console.log('')
    failures.forEach(function (f) { console.log('  FAIL  ' + f) })
  }
  process.exit(fail ? 1 : 0)
}

main()
