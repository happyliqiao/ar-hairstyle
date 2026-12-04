/**
 * 发型库收藏单颗星（gallery.toggleFav）
 *
 * 这个页面方法此前**完全没有测试**（第 70 轮扫出来的）。它有两件事值得守：
 *
 *   1) **星星状态要跟着变** —— 用户点星后那一款必须立刻变成已收藏/取消。
 *   2) **只重建这一颗，不重建整个列表** —— 代码注释写得很清楚：
 *      "重建会重取 10 张缩略图"（那是 54 KB 的 setData）。
 *      如果哪天有人把它改成 `buildList()`，功能看着还对，
 *      但每点一次星就重传一次全量 —— 那才是真问题，**而功能测试发现不了**。
 *
 * 所以这里两条都断言：状态对、而且 setData 只传了 styles（不触发 thumb 重算）。
 */
const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '..')

let pass = 0
let fail = 0
const failures = []
function ck(name, cond, extra) {
  if (cond) pass++
  else { fail++; failures.push(name + (extra ? '  -> ' + extra : '')) }
}

/* ---------- 装一个最小的 wx + Page 环境 ---------- */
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
  showToast(o) { toasts.push(o && o.title) },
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

const store = require(path.join(ROOT, 'utils', 'store.js'))
const hairstyles = require(path.join(ROOT, 'utils', 'hairstyles.js'))

/**
 * 登记测试期间开出的所有定时器（必须在加载页面代码之前装好）。
 *
 * buildList 末尾会 scheduleThumbFill → 每实例一个 `setTimeout(next, 300)`，
 * next 里又挂下一张（gap 150ms）。真实页面靠 onUnload 停掉它；测试块里
 * 没有 onUnload，5 个实例各留一条链，Node 要等它们把 10 张缩略图补完
 * 才肯退出 —— 实测脚本本身只跑 31ms，进程却 1415ms 才结束，
 * 直接把 suite-timing 的「单套件 ≤1s」守卫判红。
 * 收尾逐个 clearTimeout 后，同一脚本 18ms 就退出（第 70 轮实测）。
 */
const liveTimers = []
const nativeSetTimeout = global.setTimeout
global.setTimeout = function (fn, ms) {
  const id = nativeSetTimeout(fn, ms)
  liveTimers.push(id)
  return id
}

/* ---------- 加载 gallery 页 ---------- */
let pageObj = null
let lastInst = null
global.Page = function (o) { pageObj = o }
require(path.join(ROOT, 'pages', 'gallery', 'gallery.js'))

function makeInst() {
  const inst = Object.create(pageObj)
  inst.data = JSON.parse(JSON.stringify(pageObj.data))
  inst._setDataCount = 0
  inst.setData = function (patch, cb) {
    inst._setDataCount++
    inst._lastPatch = patch
    Object.keys(patch || {}).forEach(function (k) { inst.data[k] = patch[k] })
    if (cb) cb()
  }
  // 记住最后一个实例，收尾时要停掉它排下的缩略图补齐定时器（见文件末尾说明）
  lastInst = inst
  return inst
}

/* ---------- 1. 初始列表里 fav 状态正确 ---------- */
{
  const inst = makeInst()
  inst.buildList('black')
  const list = inst.data.styles
  ck('C1 列表有 10 款', list.length === hairstyles.HAIR_STYLES.length, 'len=' + list.length)
  ck('C2 初始都没收藏', list.every(function (s) { return s.fav === false }),
    JSON.stringify(list.filter(function (s) { return s.fav }).map(function (s) { return s.id })))
}

/* ---------- 2. 点星 → 那一款变已收藏 ---------- */
{
  const inst = makeInst()
  inst.buildList('black')
  const target = inst.data.styles[2].id
  const before = inst._setDataCount
  inst.toggleFav({ currentTarget: { dataset: { id: target } } })

  const after = inst.data.styles.find(function (s) { return s.id === target })
  ck('C3 点星后那一款变成已收藏', after && after.fav === true,
    after ? String(after.fav) : '找不到')
  ck('C4 其它款不受影响',
    inst.data.styles.filter(function (s) { return s.fav }).length === 1,
    JSON.stringify(inst.data.styles.filter(function (s) { return s.fav }).map(function (s) { return s.id })))
}

/* ---------- 3. 再点一次 → 取消收藏 ---------- */
{
  // ⚠️ 必须先把收藏清空。storage 是跨块共享的，上一块把 bob 收藏了没取消，
  // 这一块的 buildList 读到的初始状态就是「已收藏」，
  // 于是两次点击变成「取消 → 再加」，断言看到 true 而实际行为是对的。
  // 第 70 轮首版就栽在这里 —— 错的是测试夹具，不是产品。
  store.setFavorites([])
  const inst = makeInst()
  inst.buildList('black')
  const target = inst.data.styles[2].id
  inst.toggleFav({ currentTarget: { dataset: { id: target } } })
  // ⚠️ 还要**重新查一次**：toggleFav 会把那一项整个替换成新对象，
  // 第一次点击后拿到的引用在第二次点击后就过期了（它还是 fav:true 的老对象）。
  inst.toggleFav({ currentTarget: { dataset: { id: target } } })
  const after = inst.data.styles.filter(function (s) { return s.id === target })[0]
  ck('C5 再点一次回到未收藏', after && after.fav === false, after ? String(after.fav) : '找不到')
}

/* ---------- 4. 关键：只传 styles，不重建整张列表（不重算缩略图） ---------- */
{
  const inst = makeInst()
  inst.buildList('black')
  const thumbsBefore = inst.data.styles.map(function (s) { return s.thumb })
  const target = inst.data.styles[1].id
  inst.toggleFav({ currentTarget: { dataset: { id: target } } })

  const patch = inst._lastPatch
  ck('C6 只 setData 了一个 styles 字段', Object.keys(patch).length === 1 && !!patch.styles,
    JSON.stringify(Object.keys(patch)))

  const thumbsAfter = inst.data.styles.map(function (s) { return s.thumb })
  ck('C7 缩略图没有被重算（每张都与之前一致）',
    thumbsAfter.every(function (t, i) { return t === thumbsBefore[i] }),
    '有 ' + thumbsAfter.filter(function (t, i) { return t !== thumbsBefore[i] }).length + ' 张变了')

  // 一次点击只能有一次 setData（重建列表会额外触发）
  ck('C8 一次点击只 setData 一次', inst._setDataCount === 2,
    'buildList 1 次 + toggleFav ' + (inst._setDataCount - 1) + ' 次')
}

/* ---------- 5. 收藏落库 ---------- */
{
  const inst = makeInst()
  inst.buildList('black')
  const target = inst.data.styles[0].id
  inst.toggleFav({ currentTarget: { dataset: { id: target } } })
  const favs = store.listFavorites()
  ck('C9 收藏写进了 store', favs.indexOf(target) >= 0, JSON.stringify(favs))
  ck('C10 给了「已收藏」提示', toasts[toasts.length - 1] === '已收藏', String(toasts[toasts.length - 1]))
}

/* ---------- 输出 ---------- */
// 收尾：停掉 buildList 排下的所有缩略图补齐定时器（等价真实页面 onUnload）。
// 只清最后一个实例不够 —— 前面每个测试块都新造了实例，各自的链还挂着。
liveTimers.forEach(function (id) { clearTimeout(id) })
liveTimers.length = 0
lastInst = null

console.log('')
console.log('[发型库收藏单颗星] ' + pass + ' 通过 / ' + fail + ' 失败')
if (fail) {
  console.log('')
  failures.forEach(function (f) { console.log('  FAIL  ' + f) })
  process.exitCode = 1
}
