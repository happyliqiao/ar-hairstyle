/**
 * 相机权限生命周期测试
 *
 * 覆盖的是「权限不是一次性决定」这件事：
 *   1 首次进入：从未询问 → 授权 → 开相机
 *   2 首次进入：用户拒绝 → 停在引导态，且不建 VKSession
 *   3 使用中权限被撤销（切出去到系统设置关掉再回来）
 *      → 停掉识脸、遮罩说明原因，但**不拔掉 <camera> 组件**
 *        （拔掉之后再挂回去没有用户手势，微信只给黑屏）
 *   4 撤销后重新打开 → 自动恢复（遮罩收掉、识脸重建）
 *   5 getSetting 本身失败 → 不能卡死，按「未知」继续尝试开相机
 *   6 拒绝后点「开启相机」→ 走 openSetting 恢复
 *
 * ── 为什么每个场景单独起一个子进程 ──
 *
 * 这一套曾经在**同一个进程里**串行跑 6 个场景，结果长期 8 项失败：
 * 页面里 `wx` / `Page` / `setTimeout` 都是模块作用域的**自由变量**，
 * 由 require 那一刻的 global 决定。进程内换用例时，即使把
 * `require.cache` 删干净、把 global 重新装一遍，仍然会出现
 * 「A 用例的 createVKSession 记到 B 用例的 state 上」这类串台
 * （表现就是 `[1] 已创建 VKSession -> 实际=0`，而桩明明被调用了）。
 *
 * 根本原因是：进程内只有一个 global，而页面的闭包是**一次性绑定**的；
 * 只要有任何一条路径（异步回调、utils 缓存、模块闭包）还握着旧对象，
 * 就会把计数/状态写到别的场景去。这类问题没法靠「装得更仔细」根治。
 *
 * 所以改成：**每个场景一个独立子进程**（`node camera-perm.js --scene=N`），
 * 进程内只有一台设备、一套全局，跑完即销毁。隔离是操作系统保证的，
 * 不依赖任何约定。父进程只负责汇总。
 */
const path = require('path')
const { execFileSync } = require('child_process')

const ROOT = path.resolve(__dirname, '..')
const SELF = __filename
const NODE = process.execPath

/* ==================================================================
 * 子进程：跑一个场景
 * ================================================================== */

function runScene(scene) {
  let pass = 0
  const failures = []
  function ok(name, cond, info) {
    if (cond) pass++
    else failures.push(name + (info !== undefined ? '  -> ' + info : ''))
  }

  function buildEnv(opts) {
    const state = {
      auth: opts.auth,
      getSettingFails: !!opts.getSettingFails,
      created: 0,
      destroyed: 0,
      modal: 0,
      authorize: 0,
      openSetting: 0
    }
    const wx = {
      // getSetting 真机上是一次异步桥调用；这里用宏任务回包，
      // 用例统一 await 一轮宏任务后再断言，时序与真机一致。
      getSetting(o) {
        setImmediate(function () {
          if (state.getSettingFails) {
            o && o.fail && o.fail({ errMsg: 'mock getSetting fail' })
            return
          }
          o && o.success && o.success({ authSetting: { 'scope.camera': state.auth } })
        })
      },
      authorize(o) {
        state.authorize++
        if (state.auth === false) {
          o && o.fail && o.fail({ errMsg: 'authorize:fail auth deny' })
        } else {
          state.auth = true
          o && o.success && o.success({})
        }
      },
      openSetting(o) {
        state.openSetting++
        o && o.success && o.success({ authSetting: { 'scope.camera': true } })
      },
      showModal(o) {
        state.modal++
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
      getMenuButtonBoundingClientRect() { return { bottom: 80, height: 32 } },
      createSelectorQuery() {
        // 必须返回**可用**的画布节点：页面 initCanvas 取不到 res[0].node
        // 就直接 return，cw/ch 永远 undefined，识脸链路一次都不会启动。
        const noop = function () {}
        const node = {
          width: 0, height: 0,
          getContext() {
            return new Proxy({}, {
              get(t, k) { return k in t ? t[k] : noop },
              set(t, k, v) { t[k] = v; return true }
            })
          },
          createImage() { return {} }
        }
        const q = {
          select() { return q }, selectAll() { return q }, fields() { return q },
          boundingClientRect() { return q }, in() { return q },
          exec(cb) { if (cb) cb([{ node: node, width: 375, height: 667 }]) }
        }
        return q
      },
      createCameraContext() {
        return {
          onCameraFrame(o) {
            // 真机第一帧就回调尺寸；这里同步回调一次，
            // 否则 probeFrameSize 会等 4 秒兜底，startTracking 也就跑不起来。
            if (typeof o === 'function') o({ width: 720, height: 1280 })
            return { stop() {} }
          },
          takePhoto(o) { o && o.fail && o.fail({}) }
        }
      },
      createVKSession() {
        state.created++
        return { on() {}, start(cb) { cb && cb(0) }, destroy() { state.destroyed++ } }
      },
      getStorageSync() { return '' },
      setStorageSync() {},
      removeStorageSync() {},
      getStorageInfoSync() { return { keys: [] } },
      getFileSystemManager() {
        return { saveFile(o) { o && o.fail && o.fail({}) }, removeSavedFile() {} }
      },
      setKeepScreenOn() {}, vibrateShort() {}, showToast() {}, hideToast() {},
      showLoading() {}, hideLoading() {},
      canvasToTempFilePath() {}, saveImageToPhotosAlbum(o) { o && o.fail && o.fail({}) },
      nextTick(fn) { if (fn) fn() },
      navigateBack() {}, switchTab() {}, navigateTo() {}
    }
    return { wx, state }
  }

  function boot(opts) {
    const { wx, state } = buildEnv(opts)
    const timers = []
    global.wx = wx
    global.Page = function (o) { global.__page = o }
    global.getApp = function () { return { globalData: { shop: { name: '镜界造型' }, cloudReady: false } } }
    global.getCurrentPages = function () { return [] }
    global.Path2D = undefined
    global.setTimeout = function (fn) { timers.push(fn); return timers.length }
    global.clearTimeout = function () {}
    global.setInterval = function () { return 0 }
    global.clearInterval = function () {}

    const key = require.resolve(path.join(ROOT, 'pages/tryon/tryon.js'))
    delete require.cache[key]
    require(key)

    const p = {}
    Object.keys(global.__page).forEach(function (k) { p[k] = global.__page[k] })
    p.data = JSON.parse(JSON.stringify(global.__page.data || {}))
    p.setData = function (patch, cb) {
      Object.keys(patch || {}).forEach(function (k) { p.data[k] = patch[k] })
      // 跟踪 <camera wx:if="{{cameraReady}}"> 的挂载状态：
      // 置 false 的那一刻组件被销毁，之后再置 true 也没有用户手势可用。
      if (patch && Object.prototype.hasOwnProperty.call(patch, 'cameraReady')) {
        p.__cameraMounted = patch.cameraReady === true
        if (patch.cameraReady === false) p.__unmounts = (p.__unmounts || 0) + 1
      }
      // 遮罩按钮文案（wxml: cameraReady ? '重新连接相机' : '开启相机'）
      if (patch && patch.cameraMsg !== undefined) {
        p.__camOffBtnText = p.data.cameraReady ? '重新连接相机' : '开启相机'
      }
      if (typeof cb === 'function') cb()
    }
    p.selectComponent = function () { return null }
    p.__flush = function () {
      let n = 0
      while (timers.length && n < 40) { timers.shift()(); n++ }
    }
    p.__state = state
    return p
  }

  const settle = async function () {
    await new Promise(function (r) { setImmediate(r) })
    await new Promise(function (r) { setImmediate(r) })
  }

  ;(async function () {
    if (scene === 1) {
      const p = boot({ auth: undefined })
      p.onLoad({})
      p.onReady()
      await settle()
      p.__flush()
      await settle()
      ok('[1] 未询问时进入 → cameraReady=true', p.data.cameraReady === true, '实际=' + p.data.cameraReady)
      ok('[1] 已创建 VKSession', p.__state.created === 1, '实际=' + p.__state.created)
      ok('[1] 画布几何已就绪', p.cw > 0 && p.ch > 0, 'cw=' + p.cw + ' ch=' + p.ch)
    } else if (scene === 2) {
      const p = boot({ auth: false })
      p.onLoad({})
      p.onReady()
      await settle()
      p.__flush()
      await settle()
      ok('[2] 已拒绝时 cameraReady=false', p.data.cameraReady === false, '实际=' + p.data.cameraReady)
      ok('[2] 提示文案指向权限', /权限/.test(p.data.cameraMsg), '实际=' + p.data.cameraMsg)
      ok('[2] 不创建 VKSession', p.__state.created === 0, '实际=' + p.__state.created)
    } else if (scene === 3) {
      const p = boot({ auth: true })
      p.onLoad({})
      p.onReady()
      await settle()
      p.__flush()
      await settle()
      p.__state.auth = false
      p.onHide()
      p.onShow()
      await settle()
      p.__flush()
      await settle()
      ok('[3] 撤销后 cameraReady 仍为 true（组件不重挂）',
        p.data.cameraReady === true && (p.__unmounts || 0) === 0,
        'ready=' + p.data.cameraReady + ' 置false次数=' + (p.__unmounts || 0))
      ok('[3] 撤销后 faceFound 清零', p.data.faceFound === false)
      ok('[3] 撤销后提示文案说明原因', /权限/.test(p.data.cameraMsg), '实际=' + p.data.cameraMsg)
      ok('[3] 撤销后给出可点的恢复入口', p.__camOffBtnText === '重新连接相机',
        '遮罩按钮文案=' + p.__camOffBtnText)
      ok('[3] 撤销后旧会话被销毁', p.__state.destroyed >= 1 && p.vkSession === null,
        'destroyed=' + p.__state.destroyed + ' vk=' + !!p.vkSession)
    } else if (scene === 4) {
      const p = boot({ auth: true })
      p.onLoad({})
      p.onReady()
      await settle()
      p.__flush()
      await settle()
      p.__state.auth = false
      p.onHide()
      p.onShow()
      await settle()
      p.__flush()
      await settle()
      ok('[4] 先进入撤销态', /权限/.test(p.data.cameraMsg), '实际=' + p.data.cameraMsg)
      // 权限仍关着时再切回来：不能白建会话，遮罩文案要留着
      const before = p.__state.created
      p.onShow()
      await settle()
      p.__flush()
      await settle()
      ok('[4] 权限仍关着时不重建会话', p.__state.created === before,
        'before=' + before + ' after=' + p.__state.created)

      p.__state.auth = true
      const before2 = p.__state.created
      p.onShow()
      await settle()
      p.__flush()
      await settle()
      ok('[4] 重新授权后 cameraReady 仍为 true（全程未重挂组件）',
        p.data.cameraReady === true && (p.__unmounts || 0) === 0,
        'ready=' + p.data.cameraReady + ' 置false次数=' + (p.__unmounts || 0))
      ok('[4] 重新授权后重新拉起识脸', p.__state.created > before2 && !!p.vkSession,
        'before=' + before2 + ' after=' + p.__state.created)
      ok('[4] 重新授权后遮罩文案收掉', !p.data.cameraMsg, '实际=' + p.data.cameraMsg)
    } else if (scene === 5) {
      const p = boot({ auth: undefined, getSettingFails: true })
      p.onLoad({})
      p.onReady()
      await settle()
      p.__flush()
      await settle()
      ok('[5] getSetting 失败仍尝试开相机', p.data.cameraReady === true, '实际=' + p.data.cameraReady)
    } else if (scene === 6) {
      const p = boot({ auth: false })
      p.onLoad({})
      p.onReady()
      await settle()
      p.__flush()
      await settle()
      p.requestCamera()
      await settle()
      p.__flush()
      await settle()
      ok('[6] 已拒绝时 requestCamera 弹窗引导', p.__state.modal === 1, '实际=' + p.__state.modal)
      ok('[6] 已拒绝时未创建 VKSession', p.__state.created === 0, '实际=' + p.__state.created)
    }

    process.stdout.write('\n@@RESULT@@' + JSON.stringify({ scene: scene, pass: pass, failures: failures }) + '\n')
    process.exitCode = failures.length ? 1 : 0
  })()
}

/* ==================================================================
 * 父进程：逐个场景起子进程，汇总
 * ================================================================== */

function runAll() {
  const SCENES = [1, 2, 3, 4, 5, 6]
  let pass = 0
  const failures = []
  let crashed = 0

  for (let i = 0; i < SCENES.length; i++) {
    const n = SCENES[i]
    let out = ''
    let status = 0
    try {
      out = execFileSync(NODE, [SELF, '--scene=' + n], {
        encoding: 'utf8',
        timeout: 60000,
        cwd: ROOT,
        stdio: ['ignore', 'pipe', 'pipe']
      })
    } catch (e) {
      out = (e.stdout || '') + (e.stderr || '')
      status = e.status === undefined || e.status === null ? 1 : e.status
    }
    const line = out.split('\n').filter(function (l) { return l.indexOf('@@RESULT@@') >= 0 })[0]
    if (!line) {
      crashed++
      failures.push('[场景 ' + n + '] 子进程没有返回结果（退出码 ' + status + '）')
      continue
    }
    const r = JSON.parse(line.slice(line.indexOf('@@RESULT@@') + 10))
    pass += r.pass
    r.failures.forEach(function (f) { failures.push(f) })
  }

  console.log('')
  console.log('[相机权限生命周期] ' + pass + ' 通过 / ' + failures.length + ' 失败')
  if (failures.length) {
    console.log('')
    failures.forEach(function (f) { console.log('  FAIL  ' + f) })
    if (crashed) console.log('  （其中 ' + crashed + ' 个场景是子进程自身崩溃）')
    process.exitCode = 1
  } else {
    console.log('  6 个场景（每个场景独立子进程）：首次授权 / 首次拒绝 / 使用中撤销 / 撤销后恢复 / getSetting 失败 / 手动重试')
  }
}

/* ---------- 入口分派 ---------- */
const sceneArg = process.argv.filter(function (a) { return a.indexOf('--scene=') === 0 })[0]
if (sceneArg) {
  runScene(Number(sceneArg.slice('--scene='.length)))
} else {
  runAll()
}
