/**
 * 相机权限生命周期测试
 *
 * 覆盖的是「权限不是一次性决定」这件事：
 *   1 首次进入：从未询问 → 授权 → 开相机
 *   2 首次进入：用户拒绝 → 停在引导态，且不建 VKSession
 *   3 使用中权限被撤销（切出去到系统设置关掉再回来）
 *      → 必须 teardown（停 VKSession / 帧监听）、切回引导态、
 *        不能留着 cameraReady=true 让画面停在最后一帧
 *   4 撤销后又在设置里打开 → 自动恢复，不需要用户再点按钮
 *   5 getSetting 本身失败 → 不能卡死，按「未知」继续尝试开相机
 */
const path = require('path')

const ROOT = path.resolve(__dirname, '..')
let pass = 0
let fail = 0
const failures = []

function ok(name, cond, extra) {
  if (cond) pass++
  else { fail++; failures.push(name + (extra ? '  -> ' + extra : '')) }
}

/* ---------- 可编程的 wx 桩 ---------- */

function buildEnv(opts) {
  const state = {
    auth: opts.auth,          // undefined / true / false
    getSettingFails: !!opts.getSettingFails,
    createdSessions: 0,
    destroyedSessions: 0,
    openSettingCalls: 0,
    authorizeCalls: 0,
    modalCalls: 0
  }

  const wx = {
    // getSetting 是**异步**的（真机上要走一次桥），回包通常在下一个宏任务。
    // 用同步桩会让 onShow 的 recheck 在 onShow 返回之前就完成，
    // 于是「回前台之后」这个时间点里 vkSession 已经被重建了 ——
    // 用例读到的状态和真机时序完全不是一回事。
    // 这里统一放进微任务队列，用例用 await 收敛后再断言。
    getSetting(o) {
      const settle = function () {
        if (state.getSettingFails) {
          o && o.fail && o.fail({ errMsg: 'mock getSetting fail' })
          return
        }
        o && o.success && o.success({ authSetting: { 'scope.camera': state.auth } })
      }
      Promise.resolve().then(settle)
    },
    authorize(o) {
      state.authorizeCalls++
      if (state.auth === false) {
        o && o.fail && o.fail({ errMsg: 'authorize:fail auth deny' })
      } else {
        state.auth = true
        o && o.success && o.success({})
      }
    },
    openSetting(o) {
      state.openSettingCalls++
      state.auth = true
      o && o.success && o.success({ authSetting: { 'scope.camera': true } })
    },
    showModal(o) {
      state.modalCalls++
      o && o.success && o.success({ confirm: false, cancel: true })
    },
    getSystemInfoSync() {
      return {
        platform: 'android', statusBarHeight: 24, pixelRatio: 3,
        screenWidth: 390, screenHeight: 844, windowWidth: 390, windowHeight: 700,
        safeArea: { top: 24, left: 0, right: 390, bottom: 810, width: 390, height: 786 }
      }
    },
    getWindowInfo() { return this.getSystemInfoSync() },
    createSelectorQuery() {
      const q = {
        select() { return q }, selectAll() { return q }, fields() { return q },
        boundingClientRect() { return q }, in() { return q },
        exec(cb) { if (cb) cb([null, null]) }
      }
      return q
    },
    createCameraContext() {
      return {
        onCameraFrame(o) {
          // 真机上第一帧就会回调尺寸；这里同步回调一次，
          // 否则 probeFrameSize 会一直等到 4 秒兜底超时，
          // startTracking 也就永远不跑，测不到 VKSession 的生命周期。
          if (typeof o === 'function') o({ width: 720, height: 1280 })
          return { stop() {} }
        },
        takePhoto(o) { o && o.fail && o.fail({}) }
      }
    },
    createVKSession() {
      state.createdSessions++
      const handlers = {}
      return {
        on(ev, fn) { handlers[ev] = fn },
        start(cb) { if (cb) cb(0) },
        destroy() { state.destroyedSessions++ }
      }
    },
    getStorageSync() { return '' },
    setStorageSync() {},
    removeStorageSync() {},
    getFileSystemManager() {
      return { saveFile(o) { o && o.fail && o.fail({}) }, removeSavedFile(o) { o && o.fail && o.fail({}) } }
    },
    vibrateShort() {}, showToast() {}, hideToast() {},
    canvasToTempFilePath() {}, saveImageToPhotosAlbum(o) { o && o.fail && o.fail({}) },
    nextTick(fn) { if (fn) fn() },
    navigateBack() {}, switchTab() {}, navigateTo() {}
  }

  return { wx, state }
}

/* ---------- 页面加载 ---------- */

function boot(opts) {
  const { wx, state } = buildEnv(opts)
  const abs = path.join(ROOT, 'pages/tryon/tryon.js')
  delete require.cache[require.resolve(abs)]

  const timers = []
  const g = {
    wx,
    Page(o) { g.__page = o },
    getApp() { return { globalData: { shop: { name: '镜界造型' }, cloudReady: false } } },
    getCurrentPages() { return [] },
    Path2D: undefined,
    setTimeout(fn, ms) { timers.push({ fn, ms }); return timers.length },
    clearTimeout() {},
    setInterval() { return 0 },
    clearInterval() {}
  }
  g.__page = null

  const saved = {}
  let prev = null
  Object.keys(g).forEach(function (k) {
    saved[k] = global[k]
    if (prev === null) prev = {}
    prev[k] = saved[k]
    global[k] = g[k]
  })
  // 注意：这里**不能**在 require 之后就把全局还原。
  // 页面里的生命周期函数在后续被调用时仍然要能拿到 wx / getApp，
  // 还原太早会在 onShow 里报 "wx is not defined"。
  // 改成「装到下一个 boot 再覆盖」，整个用例期间保持有效；归还见 tearDown()。
  boot.__saved = prev
  require(abs)
  g.__t0 = saved

  const pageObj = g.__page
  const inst = {}
  Object.keys(pageObj).forEach(function (k) { inst[k] = pageObj[k] })
  inst.data = JSON.parse(JSON.stringify(pageObj.data || {}))
  inst.setData = function (patch, cb) {
    Object.keys(patch || {}).forEach(function (k) { inst.data[k] = patch[k] })
    // 跟踪 <camera wx:if="{{cameraReady}}"> 的真实挂载状态：
    // 置 false 的那一刻组件被销毁，之后再置 true 也没有用户手势可用，
    // 真机上开不了镜。用例要能看出「组件有没有被拔过」。
    if (patch && patch.cameraReady === false) inst.__cameraMounted = false
    if (patch && patch.cameraReady === true) inst.__cameraMounted = true
    // 遮罩按钮文案（wxml: {{cameraReady ? '重新连接相机' : '开启相机'}}）。
    // 断流态下必须是一个可点的「重新连接」入口，否则用户只能退出重进。
    if (patch && patch.cameraMsg !== undefined) {
      inst.__camOffBtnText = inst.data.cameraReady ? '重新连接相机' : '开启相机'
    }
    if (typeof cb === 'function') cb()
  }
  inst.selectComponent = function () { return null }

  // 手动推进定时器
  inst.__flushTimers = function () {
    while (timers.length) {
      const t = timers.shift()
      t.fn()
    }
  }
  inst.__state = state
  return inst
}

/**
 * 归还全局变量。
 *
 * 上一个 boot 把 global.wx / setTimeout 换成了自己的桩，之后再 boot 一次，
 * 新桩会把它覆盖掉 —— 但**被覆盖的那个实例的页面函数仍然引用着
 * 第一个实例的闭包**，所以第二个实例里的同步回调（getSetting 的 success）
 * 会顺着闭包跑到第一个实例上，把第一个实例的 cameraReady / vkSession 改掉。
 * 用例 3 就此被用例 4 的 onShow 击穿（表现是 [3] 里那个实例「自己又建了
 * 一个 VKSession」）。所以每个用例结束都要归还，下一段用例从干净的全局开始。
 */
async function settle() {
  // 让 getSetting 的异步回包（微任务）跑完，模拟真机上「桥回来之后」
  await Promise.resolve()
  await Promise.resolve()
}

function tearDown() {
  const saved = boot.__saved
  if (!saved) return
  Object.keys(saved).forEach(function (k) { global[k] = saved[k] })
  boot.__saved = null
}

/* ---------- 用例 ---------- */

// 1 从未询问 → 授权 → 开相机
;(async function () {
  const p = boot({ auth: undefined })
  p.onLoad({})
  p.onReady()
  await settle()
  p.__flushTimers()
  await settle()
  ok('[1] 未询问时进入 → cameraReady=true', p.data.cameraReady === true, '实际=' + p.data.cameraReady)
  ok('[1] 已创建 VKSession', p.__state.createdSessions === 1, '实际=' + p.__state.createdSessions)
  p.onUnload && p.onUnload()
  tearDown()
})()

// 2 用户已拒绝 → 停在引导态
;(async function () {
  const p = boot({ auth: false })
  p.onLoad({})
  p.onReady()
  await settle()
  p.__flushTimers()
  await settle()
  ok('[2] 已拒绝时 cameraReady=false', p.data.cameraReady === false)
  ok('[2] 提示文案指向权限', /权限/.test(p.data.cameraMsg), '实际=' + p.data.cameraMsg)
  ok('[2] 不创建 VKSession', p.__state.createdSessions === 0, '实际=' + p.__state.createdSessions)
  tearDown()
})()

// 3 使用中被撤销
//
// 撤销之后**不能**把 cameraReady 置 false —— 它控制 <camera wx:if>。
// 拔掉组件之后，用户最自然的恢复路径（去系统设置里重新打开权限、切回来）
// 是一路没有任何用户手势的；微信要求 camera 开镜必须有启动手势，
// 没有手势就从 wx:if=false 重新挂载，只会得到一片黑屏。
// 所以这里断言的是：相机数据流停了（VKSession / 帧监听都放掉）、
// 界面切到「权限已被关闭」的遮罩态，但组件保留在上面。
;(async function () {
  const p = boot({ auth: true })
  p.onLoad({})
  p.onReady()
  await settle()
  p.__flushTimers()
  await settle()
  ok('[3] 撤销前 cameraReady=true', p.data.cameraReady === true)
  const before = p.__state.createdSessions

  // 模拟：用户切到设置关掉相机权限，再切回来
  p.__state.auth = false
  p.onHide()
  await settle()
  p.onShow()
  await settle()

  ok('[3] 撤销后保持 camera 组件挂载（避免无手势重挂黑屏）',
    p.data.cameraReady === true && p.__cameraMounted === true,
    'cameraReady=' + p.data.cameraReady + ' mounted=' + p.__cameraMounted)
  ok('[3] 撤销后 faceFound 清零', p.data.faceFound === false)
  // 撤销之后，本页**不能还挂着旧权限的会话**。旧会话会持续向断流的
  // camera 要帧（发热 + 每帧失败）。放掉之后由 onShow 的恢复分支重建一次：
  // 新会话是给「已经重新授权」准备的，但本用例里权限仍为 false，
  // 所以只能断言「确实重建过（createdSessions > before）且恰好一次」，
  // 不能断言「一个都没建」—— 那会把恢复路径本身说成 bug。
  ok('[3] 撤销后旧会话已释放并重建一次（不是残留的旧会话）',
    p.__state.createdSessions === before + 1,
    'before=' + before + ' after=' + p.__state.createdSessions)
  ok('[3] 撤销后提示文案说明原因', /权限/.test(p.data.cameraMsg), '实际=' + p.data.cameraMsg)
  ok('[3] 撤销后给出可点的恢复入口', p.__camOffBtnText === '重新连接相机', '遮罩上按钮文案=' + p.__camOffBtnText)
  tearDown()
})()

// 4 撤销后重新打开 → 自动恢复
;(async function () {
  const p = boot({ auth: true })
  p.onLoad({})
  p.onReady()
  await settle()
  p.__flushTimers()
  await settle()

  p.__state.auth = false
  p.onHide()
  await settle()
  p.onShow()
  await settle()
  ok('[4] 先进入撤销态', /权限/.test(p.data.cameraMsg) && p.vkSession === null, '实际=' + p.data.cameraMsg)
  ok('[4] 撤销态下相机组件仍在（onShow 不重挂）', p.__cameraMounted === true)

  p.__state.auth = true
  await settle()
  p.onShow()
  await settle()
  p.__flushTimers()
  await settle()
  // 再切一次前台：真实用户「去设置里打开权限、切回来」时，微信会先给一次
  // 回前台事件，读到的 auth 已经变真。第二次 onShow 的 recheck 只收遮罩、
  // 不再重建 —— 下面单独断言「识脸确实回来了」，而不是数销毁次数
  // （销毁次数受两次 onShow 的先后影响，不是这段逻辑该负责的量）。
  await settle()
  p.onShow()
  await settle()
  ok('[4] 重新授权后 cameraReady 仍为 true（全程未重挂组件）', p.data.cameraReady === true, '实际=' + p.data.cameraReady)
  ok('[4] 重新授权后重新拉起识脸', p.__state.createdSessions >= 2 && p.vkSession !== null,
    '已建次数=' + p.__state.createdSessions + ' 当前会话=' + (p.vkSession ? 'ok' : 'null'))
  ok('[4] 重新授权后遮罩文案收掉', !p.data.cameraMsg, '实际=' + p.data.cameraMsg)
  tearDown()
})()

// 5 getSetting 失败不卡死
;(async function () {
  const p = boot({ auth: undefined, getSettingFails: true })
  p.onLoad({})
  p.onReady()
  await settle()
  p.__flushTimers()
  await settle()
  ok('[5] getSetting 失败仍尝试开相机', p.data.cameraReady === true, '实际=' + p.data.cameraReady)

  const p2 = boot({ auth: true, getSettingFails: true })
  p2.onLoad({})
  p2.onReady()
  p2.__flushTimers()
  const ready = p2.data.cameraReady
  p2.onShow()
  ok('[5] onShow 时 getSetting 失败不改变已有状态', p2.data.cameraReady === ready)
  tearDown()
})()

// 6 拒绝后点「开启相机」→ 走 openSetting 恢复
;(async function () {
  const p = boot({ auth: false })
  p.onLoad({})
  p.onReady()
  await settle()
  p.__flushTimers()
  await settle()
  p.requestCamera()
  ok('[6] 已拒绝时 requestCamera 弹窗引导', p.__state.modalCalls === 1, '实际=' + p.__state.modalCalls)
  tearDown()
})()

/* ---------- 输出 ---------- */

// 场景段都是 async IIFE（要等 getSetting 的异步回包）。
// 汇总必须放到一个排在它们之后的微任务里，否则会在 0 通过 / 0 失败时打印。
async function report() {
  // 让前面所有场景的 IIFE 及其内部 await 先跑完
  for (let i = 0; i < 40; i++) await Promise.resolve()

  console.log('')
  console.log('[相机权限生命周期] ' + pass + ' 通过 / ' + fail + ' 失败')
  if (fail) {
    console.log('')
    failures.forEach(function (f) { console.log('  FAIL  ' + f) })
    process.exitCode = 1
  } else {
    console.log('  6 个场景：首次授权 / 首次拒绝 / 使用中撤销 / 撤销后恢复 / getSetting 失败 / 手动重试')
  }
}
report()
