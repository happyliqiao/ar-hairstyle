/**
 * 相机权限检查（checkCameraScope）
 *
 * 这个页面方法此前**完全没有测试**（第 71 轮扫出来的）。
 * 它守着一条用户会直接看到的路径：
 *
 *   - 用户在系统设置里**明确关掉了**相机权限 → authSetting['scope.camera'] === false
 *     → 必须**不打开相机**，并在遮罩上显示「相机权限未开启」；
 *   - 用户**还没决定**（字段 undefined）或 getSetting 失败
 *     → 必须照常尝试打开相机（微信自己会弹授权框）。
 *
 * 这里的坑很具体：如果把 `=== false` 写成 `if (!auth)`，
 * `undefined`（首次进入、从未授权过）也会被当成"关掉了"，
 * 于是**第一次用的人看到的是「相机权限未开启」而不是授权弹窗** —— 直接劝退。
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
  const calls = { openCamera: 0, getSetting: 0 }
  let lastSettingResult = null

  global.wx = {
    getStorageSync(k) { return Object.prototype.hasOwnProperty.call(storage, k) ? storage[k] : '' },
    setStorageSync(k, v) { storage[k] = v },
    removeStorageSync(k) { delete storage[k] },
    getStorageInfoSync() { return { keys: Object.keys(storage), currentSize: 1, limitSize: 10240 } },
    getSystemInfoSync() { return { platform: 'android', statusBarHeight: 24, screenHeight: 844, pixelRatio: 2, safeArea: { bottom: 810 } } },
    getWindowInfo() { return { statusBarHeight: 24, screenHeight: 844, windowWidth: 375, windowHeight: 667, pixelRatio: 2, safeArea: { top: 24, left: 0, right: 375, bottom: 810 } } },
    getMenuButtonBoundingClientRect() { return { top: 28, bottom: 60, height: 32, width: 87, left: 296, right: 383 } },
    getSetting(o) {
      calls.getSetting++
      if (lastSettingResult === 'fail') {
        if (o && o.fail) o.fail({ errMsg: 'getSetting:fail' })
        return
      }
      if (o && o.success) o.success({ authSetting: { 'scope.camera': lastSettingResult } })
    },
    authorize(o) { if (o && o.success) o.success({}) },
    openBluetoothAdapter() {},
    showToast() {},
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

  let pageObj = null
  global.Page = function (o) { pageObj = o }
  require(path.join(ROOT, 'pages', 'tryon', 'tryon.js'))

  function makeInst() {
    const inst = Object.create(pageObj)
    inst.data = JSON.parse(JSON.stringify(pageObj.data))
    inst.setData = function (patch, cb) {
      Object.keys(patch || {}).forEach(function (k) { inst.data[k] = patch[k] })
      if (cb) cb()
    }
    inst._alive = true
    // 把 openCamera 换成计数器，避免真的去建 VKSession
    inst.openCamera = function () { calls.openCamera++ }
    return inst
  }

  function run(inst) {
    // getSetting 的回调是同步触发的（桩里直接调 success），所以这里不用等
    inst.checkCameraScope()
  }

  /* ---------- 1. 明确关掉权限 → 不打开相机 + 给提示 ---------- */
  {
    calls.openCamera = 0
    lastSettingResult = false
    const inst = makeInst()
    run(inst)
    ok('P1 权限明确为 false 时不打开相机', calls.openCamera === 0, 'openCamera=' + calls.openCamera)
    ok('P2 遮罩显示「相机权限未开启」', inst.data.cameraMsg === '相机权限未开启',
      JSON.stringify(inst.data.cameraMsg))
    ok('P3 相机不处于 ready 态', inst.data.cameraReady === false,
      JSON.stringify(inst.data.cameraReady))
  }

  /* ---------- 2. 从未授权（undefined）→ 必须照常尝试打开 ---------- */
  // ⚠️ 这条是本套件最重要的一条。把 `=== false` 写成 `!auth` 时这里会红：
  //    首次进入的人本该看到授权弹窗，却看到「相机权限未开启」。
  {
    calls.openCamera = 0
    lastSettingResult = undefined
    const inst = makeInst()
    run(inst)
    ok('P4 字段为 undefined（首次进入）时照常打开相机', calls.openCamera === 1,
      'openCamera=' + calls.openCamera)
    ok('P5 undefined 时不该显示「权限未开启」',
      inst.data.cameraMsg !== '相机权限未开启', JSON.stringify(inst.data.cameraMsg))
  }

  /* ---------- 3. 明确为 true → 打开相机 ---------- */
  {
    calls.openCamera = 0
    lastSettingResult = true
    const inst = makeInst()
    run(inst)
    ok('P6 权限为 true 时打开相机', calls.openCamera === 1, 'openCamera=' + calls.openCamera)
    ok('P7 true 时不该显示「权限未开启」',
      inst.data.cameraMsg !== '相机权限未开启', JSON.stringify(inst.data.cameraMsg))
  }

  /* ---------- 4. getSetting 失败 → 也不能卡死，照常尝试 ---------- */
  {
    calls.openCamera = 0
    lastSettingResult = 'fail'
    const inst = makeInst()
    run(inst)
    ok('P8 getSetting 失败时照常打开相机（不把用户卡在遮罩上）',
      calls.openCamera === 1, 'openCamera=' + calls.openCamera)
  }

  /* ---------- 5. 页面已销毁 → 一个回调都不该生效 ---------- */
  {
    calls.openCamera = 0
    lastSettingResult = true
    const inst = makeInst()
    inst._alive = false
    run(inst)
    ok('P9 页面已销毁时不再打开相机', calls.openCamera === 0, 'openCamera=' + calls.openCamera)
  }

  /* ---------- 6. 源码层面：判据必须是 === false 而不是 !auth ---------- */
  {
    const src = fs.readFileSync(path.join(ROOT, 'pages', 'tryon', 'tryon.js'), 'utf8')
    const iFn = src.indexOf('checkCameraScope() {')
    const body = src.slice(iFn, iFn + 600)
    ok('P10 权限判据写的是 === false（而不是 !auth）',
      /auth\s*===\s*false/.test(body),
      '没找到 auth === false')
    ok('P11 没有写成 !auth 或 !authSetting 这种"把未授权也当关掉"的判据',
      !/if\s*\(\s*!auth\b/.test(body), '发现了 !auth')
  }

  console.log('')
  console.log('[相机权限检查] ' + pass + ' 通过 / ' + fail + ' 失败')
  if (fail) {
    console.log('')
    failures.forEach(function (f) { console.log('  FAIL  ' + f) })
    process.exitCode = 1
  }
}

main()
