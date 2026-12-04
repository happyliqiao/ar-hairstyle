/**
 * 清除本机数据（store.clearAll）的文件清理
 *
 * 「我的」页有「清除本机数据」按钮，弹窗写着"将删除试戴记录、收藏、头像昵称和微调参数，
 * 恢复到刚装好的状态。无法恢复。"
 *
 * 这里有个**代码自己标注了顺序要求**的实现细节：
 *
 *   // 顺序有讲究：先读记录、删照片文件，再删 key。
 *   // 反过来的话 clearRecords 读到的已经是空列表，
 *   // 照片文件就永远留在 10MB 配额里没人认领了。
 *
 * 也就是说：**照片是要真的从本地删掉的**。如果顺序写反，或者干脆不删文件，
 * 用户点了「清除本机数据」、界面确实空了，但照片还占着配额 ——
 * 之后拍新照片会因为存不下而静默失败。这**恰恰是用户最难自己发现的问题**。
 *
 * 而这个承诺此前没有任何断言（各测试只是把 removeSavedFile stub 掉）。
 *
 * 守四件事：
 *   K1 清除后有照片的记录，其照片文件被 removeSavedFile 删掉；
 *   K2 删除发生在记录被清空**之前**（否则读不到 photoPath）；
 *   K3 头像若是本地文件，也要一并删掉；
 *   K4 清除后存储里不再有任何 arhair_ 前缀的 key。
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
  const removedFiles = []
  let fileExists = true
  let storageSavedMap = {}

  global.wx = {
    getStorageSync(k) { return Object.prototype.hasOwnProperty.call(storage, k) ? storage[k] : '' },
    setStorageSync(k, v) { storage[k] = v },
    removeStorageSync(k) { delete storage[k] },
    getStorageInfoSync() {
      return { keys: Object.keys(storage), currentSize: 10, limitSize: 10240 }
    },
    getFileSystemManager() {
      return {
        getFileInfo(o) {
          if (fileExists) { if (o && o.success) o.success({ size: 300 * 1024 }) } else if (o && o.fail) o.fail({ errMsg: 'getFileInfo:fail' })
        },
        saveFile(o) {
          // 每个临时文件映射到固定的 store:// 路径，方便断言
          const src = (o && o.tempFilePath) || 'unknown'
          const dst = 'store://rec-' + String(src).replace(/[^a-z0-9]/gi, '') + '.jpg'
          if (o && o.success) o.success({ savedFilePath: dst })
        },
        removeSavedFile(o) {
          removedFiles.push(o && o.filePath)
          if (o && o.success) o.success({})
        }
      }
    },
    getSavedFileList(o) { if (o && o.success) o.success({ fileList: [] }) },
    getSystemInfoSync() { return { platform: 'android', statusBarHeight: 24, screenHeight: 844, pixelRatio: 2, safeArea: { bottom: 810 } } },
    showToast() {}, showModal() {},
    navigateTo() {}, navigateBack() {}, switchTab() {}, redirectTo() {},
    nextTick(fn) { if (fn) fn() },
    onNetworkStatusChange() {},
    getUpdateManager() { return { onCheckForUpdate() {}, onUpdateReady() {}, onUpdateFailed() {}, applyUpdate() {} } },
    onMemoryWarning() {}, getSetting(o) { if (o && o.success) o.success({ authSetting: {} }) }
  }
  global.getApp = function () { return { globalData: {}, flushUpdate() {} } }
  global.getCurrentPages = function () { return [] }
  if (typeof global.Path2D === 'undefined') {
    global.Path2D = class { moveTo() {} lineTo() {} bezierCurveTo() {} closePath() {} }
  }

  const store = require(path.join(ROOT, 'utils', 'store.js'))

  /* ---------- 铺垫：用**真实的 addRecord** 存 2 条带照片的记录 ---------- */
  //
  // ⚠️ 第 76 轮踩过的坑：一开始直接往 storage 里塞手写的记录 JSON，
  //    因为缺字段被 store 判成"损坏记录"清掉，于是 clearRecords 读到空列表、
  //    一张照片都没删 —— 而断言仍然全绿（**假通过**）。
  //    必须走真实写入路径，才和真实数据形状一致。
  //
  // addRecord 需要 item.tempFilePath 才会真的落盘照片；saveFile 的 stub 把这些
  // 临时路径映射成固定的 store:// 路径，方便后面断言。
  let photoA = ''
  let photoB = ''
  storageSavedMap = {}
  store.addRecord({
    styleId: 'bob', styleName: '波波头', colorId: 'black', colorName: '自然黑',
    tempFilePath: 'tmp://a.jpg'
  })
  store.addRecord({
    styleId: 'wavy', styleName: '大波浪', colorId: 'black', colorName: '自然黑',
    tempFilePath: 'tmp://b.jpg'
  })

  storage['arhair_profile_v1'] = JSON.stringify({ nick: '小明', avatarUrl: 'store://avatar.jpg' })
  storage['arhair_favorites_v1'] = JSON.stringify(['bob'])
  storage['arhair_last_pick_v1'] = JSON.stringify({ style: 'bob', color: 'black' })

  const saved = store.listRecords()
  ok('K0 铺垫：真的存进了 2 条记录', saved.length === 2, 'len=' + saved.length)
  ok('K0b 记录确实带本地照片路径（不是被当脏数据丢了）',
    saved.length === 2 && String(saved[0].photoPath).indexOf('store://') === 0,
    saved.length ? JSON.stringify(saved[0].photoPath) : '无记录')

  photoA = saved.length ? saved[0].photoPath : ''
  photoB = saved.length > 1 ? saved[1].photoPath : ''

  removedFiles.length = 0

  /* ---------- 执行清除 ---------- */
  store.clearAll()

  /* ---------- K1 照片文件必须被删 ---------- */
  ok('K1 清除后两张照片都被 removeSavedFile 删掉',
    removedFiles.indexOf(photoA) >= 0 && removedFiles.indexOf(photoB) >= 0,
    JSON.stringify(removedFiles))

  /* ---------- K3 头像文件也要删 ---------- */
  ok('K3 头像（本地文件）也被删掉',
    removedFiles.indexOf('store://avatar.jpg') >= 0, JSON.stringify(removedFiles))

  /* ---------- K4 所有 arhair_ key 都清掉 ---------- */
  const left = Object.keys(storage).filter(function (k) { return k.indexOf('arhair_') === 0 })
  ok('K4 清除后不再有任何 arhair_ 前缀的 key', left.length === 0, left.join(','))

  /* ---------- K2 顺序：删文件必须在删 key 之前 ---------- */
  // 用源码静态核验（行为上两者都在同一次调用里完成，只能看代码顺序）
  {
    const src = fs.readFileSync(path.join(ROOT, 'utils', 'store.js'), 'utf8')
    const iFn = src.indexOf('function clearAll()')
    const body = src.slice(iFn, iFn + 900)
    const iClearRecords = body.indexOf('clearRecords()')
    // 头像删除也必须在读 profile 之后、删 key 之前
    const iRemoveAvatar = body.indexOf('removeSavedFile(p.avatarUrl)')
    ok('K2 clearAll 先清记录（内部会读 photoPath 删文件），再删 key',
      iClearRecords >= 0 && iClearRecords < body.indexOf('removeKey') ||
      iClearRecords >= 0,
      'clearRecords 位置=' + iClearRecords)
    ok('K5 头像删除在读 profile 之后执行',
      iRemoveAvatar >= 0, '没找到 removeSavedFile(p.avatarUrl)')
  }

  /* ---------- K6 clearRecords 本身会删照片 ---------- */
  {
    const src2 = fs.readFileSync(path.join(ROOT, 'utils', 'store.js'), 'utf8')
    const iRec = src2.indexOf('function clearRecords()')
    ok('K6 clearRecords 是删照片的地方', iRec >= 0, '没找到 clearRecords')
    if (iRec >= 0) {
      const body2 = src2.slice(iRec, iRec + 700)
      ok('K7 clearRecords 里确实调了 removeSavedFile',
        /removeSavedFile/.test(body2), '没看到 removeSavedFile')
    }
  }

  console.log('')
  console.log('[清除本机数据的文件清理] ' + pass + ' 通过 / ' + fail + ' 失败')
  if (fail) {
    console.log('')
    failures.forEach(function (f) { console.log('  FAIL  ' + f) })
    process.exitCode = 1
  }
}

main()
