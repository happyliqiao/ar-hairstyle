/**
 * 换头像时的旧文件清理（profile.commitAvatar）
 *
 * 「我的」页可以选头像。每次选新的，页面要把**上一张**持久化头像文件删掉，
 * 因为——
 *
 *   // 头像文件和试戴照片共享微信 10MB 本地文件配额 —— 不清理的话，
 *   // 用户换 20 次头像就能把配额吃光，之后试戴照片全部保存失败。
 *
 * 这是本仓库里少见的**"不删就会毁掉另一个功能"**的清理逻辑，
 * 而且它有个很讲究的边界：**只删 `store://` 路径**。
 * `wxfile://` 是系统托管的临时路径，删了可能误伤、且系统会自己回收。
 *
 * 这个页面方法此前完全没有测试（第 77 轮扫出来的）。
 *
 * 守五件事：
 *   V1 换头像后旧 `store://` 文件被 removeSavedFile 删掉；
 *   V2 旧头像是 `wxfile://` 时**不删**（那条归系统管）；
 *   V3 新旧是同一个路径时不删（避免把自己刚存的删了）；
 *   V4 新头像总会写进 profile 并 setData；
 *   V5 没有旧头像（第一次设置）时不调 removeSavedFile。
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
  const removed = []
  let removeThrows = false

  global.wx = {
    getStorageSync(k) { return Object.prototype.hasOwnProperty.call(storage, k) ? storage[k] : '' },
    setStorageSync(k, v) { storage[k] = v },
    removeStorageSync(k) { delete storage[k] },
    getStorageInfoSync() { return { keys: Object.keys(storage), currentSize: 10, limitSize: 10240 } },
    getFileSystemManager() {
      return {
        getFileInfo(o) { if (o && o.success) o.success({ size: 300 * 1024 }) },
        saveFile(o) { if (o && o.success) o.success({ savedFilePath: 'store://avatar-new.jpg' }) },
        removeSavedFile(o) {
          if (removeThrows) throw new Error('boom')
          removed.push(o && o.filePath)
          if (o && o.success) o.success({})
        }
      }
    },
    getSavedFileList(o) { if (o && o.success) o.success({ fileList: [] }) },
    getSystemInfoSync() { return { platform: 'android', statusBarHeight: 24, screenHeight: 844, pixelRatio: 2, safeArea: { bottom: 810 } } },
    getWindowInfo() { return { statusBarHeight: 24, screenHeight: 844, windowWidth: 375, windowHeight: 667, pixelRatio: 2, safeArea: { top: 24, left: 0, right: 375, bottom: 810 } } },
    getMenuButtonBoundingClientRect() { return { top: 28, bottom: 60, height: 32, width: 87, left: 296, right: 383 } },
    showToast() {}, showModal() {},
    navigateTo() {}, navigateBack() {}, switchTab() {}, redirectTo() {},
    getSetting(o) { if (o && o.success) o.success({ authSetting: {} }) },
    nextTick(fn) { if (fn) fn() },
    onNetworkStatusChange() {},
    getUpdateManager() { return { onCheckForUpdate() {}, onUpdateReady() {}, onUpdateFailed() {}, applyUpdate() {} } },
    onMemoryWarning() {}
  }
  global.getApp = function () { return { globalData: {}, flushUpdate() {} } }
  global.getCurrentPages = function () { return [] }
  if (typeof global.Path2D === 'undefined') {
    global.Path2D = class { moveTo() {} lineTo() {} bezierCurveTo() {} closePath() {} }
  }

  const store = require(path.join(ROOT, 'utils', 'store.js'))

  let pageObj = null
  global.Page = function (o) { pageObj = o }
  require(path.join(ROOT, 'pages', 'profile', 'profile.js'))

  function makeInst() {
    const inst = Object.create(pageObj)
    inst.data = JSON.parse(JSON.stringify(pageObj.data))
    inst.setData = function (patch, cb) {
      Object.keys(patch || {}).forEach(function (k) { inst.data[k] = patch[k] })
      if (cb) cb()
    }
    inst._alive = true
    return inst
  }

  function setOldAvatar(url) {
    const p = store.getProfile() || {}
    p.avatarUrl = url
    store.saveProfile(p)
  }

  /* ---------- V1 旧 store:// 文件被删 ---------- */
  {
    removed.length = 0
    setOldAvatar('store://avatar-old.jpg')
    const inst = makeInst()
    inst.commitAvatar('store://avatar-new.jpg')
    ok('V1 换头像后旧 store:// 文件被删掉（否则越换越占配额）',
      removed.indexOf('store://avatar-old.jpg') >= 0, JSON.stringify(removed))
    ok('V2 新头像写进了 profile',
      (store.getProfile() || {}).avatarUrl === 'store://avatar-new.jpg',
      JSON.stringify((store.getProfile() || {}).avatarUrl))
    ok('V3 setData 把新头像推到界面',
      inst.data.profile && inst.data.profile.avatarUrl === 'store://avatar-new.jpg',
      JSON.stringify(inst.data.profile && inst.data.profile.avatarUrl))
  }

  /* ---------- V4 旧头像是 wxfile:// → 不删（系统托管） ---------- */
  {
    removed.length = 0
    setOldAvatar('wxfile://tmp_123.jpg')
    const inst = makeInst()
    inst.commitAvatar('store://avatar-new2.jpg')
    ok('V4 旧头像是 wxfile:// 时不删（那条归系统回收，删了可能误伤）',
      removed.length === 0, JSON.stringify(removed))
  }

  /* ---------- V5 新旧同一路径 → 不删 ---------- */
  {
    removed.length = 0
    setOldAvatar('store://same.jpg')
    const inst = makeInst()
    inst.commitAvatar('store://same.jpg')
    ok('V5 新旧是同一个文件时不删（否则把自己刚存的删了）',
      removed.length === 0, JSON.stringify(removed))
  }

  /* ---------- V6 第一次设置（没有旧头像） → 不删 ---------- */
  {
    removed.length = 0
    setOldAvatar('')
    const inst = makeInst()
    inst.commitAvatar('store://first.jpg')
    ok('V6 第一次设置头像时没有旧文件可删', removed.length === 0, JSON.stringify(removed))
  }

  /* ---------- V7 removeSavedFile 抛异常也不能拖垮换头像 ---------- */
  {
    removed.length = 0
    setOldAvatar('store://avatar-old2.jpg')
    removeThrows = true
    const inst = makeInst()
    let threw = false
    try { inst.commitAvatar('store://avatar-new3.jpg') } catch (e) { threw = true }
    removeThrows = false
    ok('V7 删除旧文件抛异常时换头像仍然完成（不能因为清理失败就不换）',
      !threw, 'threw=' + threw)
    ok('V8 抛异常后新头像依然写进 profile',
      (store.getProfile() || {}).avatarUrl === 'store://avatar-new3.jpg',
      JSON.stringify((store.getProfile() || {}).avatarUrl))
  }

  /* ---------- V9 源码层面：只删 store:// ---------- */
  {
    const src = fs.readFileSync(path.join(ROOT, 'pages', 'profile', 'profile.js'), 'utf8')
    const iFn = src.indexOf('commitAvatar(avatarUrl) {')
    const body = src.slice(iFn, iFn + 900)
    ok('V9 旧文件删除前有 store:// 前缀判断（不误删 wxfile://）',
      /old\.indexOf\(.store:\/\/.\)\s*===\s*0/.test(body),
      '没找到 store:// 前缀判断')
  }

  console.log('')
  console.log('[换头像旧文件清理] ' + pass + ' 通过 / ' + fail + ' 失败')
  if (fail) {
    console.log('')
    failures.forEach(function (f) { console.log('  FAIL  ' + f) })
    process.exitCode = 1
  }
}

main()
