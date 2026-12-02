/**
 * store.addRecord 的健壮性
 *
 * 核心不变量：**callback 必须且只能被调用一次**。
 * 上层 tryon 在 callback 里才把 shooting 置回 false ——
 * 只要有一条路径漏掉 callback，快门按钮就永久停在「生成中」，
 * 用户只能退出重进。这是最容易被忽略、也最致命的一类 bug。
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

function loadStore(wxImpl) {
  global.wx = wxImpl
  const abs = path.join(ROOT, 'utils/store.js')
  delete require.cache[require.resolve(abs)]
  return require(abs)
}

function mkStorage() {
  const s = {}
  return {
    getStorageSync(k) { return s[k] === undefined ? '' : s[k] },
    setStorageSync(k, v) { s[k] = v },
    removeStorageSync(k) { delete s[k] },
    _raw: s
  }
}

/* ---------- 1 getFileSystemManager 抛异常 ---------- */
;(function () {
  const st = mkStorage()
  const store = loadStore(Object.assign({}, st, {
    getFileSystemManager() { throw new Error('fs unavailable') }
  }))
  let calls = 0
  let result = null
  store.addRecord({ styleId: 'bob', styleName: '波波头', colorId: 'black', colorName: '自然黑', tempFilePath: '/tmp/a.jpg' },
    function (rec, r) { calls++; result = r })
  ok('[1] fs 不可用时 callback 仍被调用', calls === 1, '实际 ' + calls + ' 次')
  ok('[1] reason 标明是 fs 不可用', result && result.reason === 'fs-unavailable', result && result.reason)
  ok('[1] 记录仍写入了 storage', !!st._raw['arhair_records_v1'])
})()

/* ---------- 2 没有 tempFilePath ---------- */
;(function () {
  const st = mkStorage()
  const store = loadStore(Object.assign({}, st, {
    getFileSystemManager() { return { saveFile(o) { o.success({ savedFilePath: 'store://x' }) } } }
  }))
  let calls = 0
  let result = null
  store.addRecord({ styleId: 'bob', styleName: '波波头', colorId: 'black', colorName: '自然黑' },
    function (rec, r) { calls++; result = r })
  ok('[2] 无临时文件时 callback 调用一次', calls === 1)
  ok('[2] reason = no-temp-file', result && result.reason === 'no-temp-file', result && result.reason)
  ok('[2] photoSaved = false', result && result.photoSaved === false)
})()

/* ---------- 3 getFileInfo 回调两次（脏实现）---------- */
;(function () {
  const st = mkStorage()
  let saveCalls = 0
  const store = loadStore(Object.assign({}, st, {
    getFileSystemManager() {
      return {
        getFileInfo(o) { o.success({ size: 300 * 1024 }); o.success({ size: 300 * 1024 }) },
        saveFile(o) { saveCalls++; o.success({ savedFilePath: 'store://a.jpg' }) }
      }
    }
  }))
  let calls = 0
  store.addRecord({ styleId: 'bob', styleName: '波波头', colorId: 'black', colorName: '自然黑', tempFilePath: '/tmp/a.jpg' },
    function () { calls++ })
  ok('[3] getFileInfo 回调两次时 callback 仍只调一次', calls === 1, '实际 ' + calls)
  ok('[3] saveFile 也只调一次', saveCalls === 1, '实际 ' + saveCalls)
})()

/* ---------- 4 saveFile success 但没给路径 ---------- */
;(function () {
  const st = mkStorage()
  const store = loadStore(Object.assign({}, st, {
    getFileSystemManager() {
      return {
        getFileInfo(o) { o.success({ size: 1000 }) },
        saveFile(o) { o.success({}) }
      }
    }
  }))
  let result = null
  store.addRecord({ styleId: 'bob', styleName: '波波头', colorId: 'black', colorName: '自然黑', tempFilePath: '/tmp/a.jpg' },
    function (rec, r) { result = r })
  ok('[4] 没拿到 savedFilePath 时 photoSaved=false', result && result.photoSaved === false)
})()

/* ---------- 5 配额超限 ---------- */
;(function () {
  const st = mkStorage()
  const store = loadStore(Object.assign({}, st, {
    getFileSystemManager() {
      return {
        getFileInfo(o) { o.success({ size: 300 * 1024 }) },
        saveFile(o) { o.fail({ errMsg: 'saveFile:fail the maximum size of the file storage limit is exceeded' }) }
      }
    }
  }))
  let result = null
  store.addRecord({ styleId: 'bob', styleName: '波波头', colorId: 'black', colorName: '自然黑', tempFilePath: '/tmp/a.jpg' },
    function (rec, r) { result = r })
  ok('[5] 配额超限识别为 storage-full', result && result.reason === 'storage-full', result && result.reason)
})()

/* ---------- 6 其它失败 ---------- */
;(function () {
  const st = mkStorage()
  const store = loadStore(Object.assign({}, st, {
    getFileSystemManager() {
      return {
        getFileInfo(o) { o.success({ size: 300 * 1024 }) },
        saveFile(o) { o.fail({ errMsg: 'saveFile:fail internal error' }) }
      }
    }
  }))
  let result = null
  store.addRecord({ styleId: 'bob', styleName: '波波头', colorId: 'black', colorName: '自然黑', tempFilePath: '/tmp/a.jpg' },
    function (rec, r) { result = r })
  ok('[6] 其它失败识别为 save-failed', result && result.reason === 'save-failed', result && result.reason)
})()

/* ---------- 7 没有 getFileInfo 的老基础库 ---------- */
;(function () {
  const st = mkStorage()
  const store = loadStore(Object.assign({}, st, {
    getFileSystemManager() {
      return {
        // 故意不提供 getFileInfo
        saveFile(o) { o.success({ savedFilePath: 'store://a.jpg' }) }
      }
    }
  }))
  let calls = 0
  let result = null
  store.addRecord({ styleId: 'bob', styleName: '波波头', colorId: 'black', colorName: '自然黑', tempFilePath: '/tmp/a.jpg' },
    function (rec, r) { calls++; result = r })
  ok('[7] 老基础库无 getFileInfo 仍能保存', calls === 1 && result.photoSaved === true, JSON.stringify(result))
})()

/* ---------- 8 连续写 30 条：条数预算生效且 callback 各一次 ---------- */
;(function () {
  const st = mkStorage()
  const store = loadStore(Object.assign({}, st, {
    getFileSystemManager() {
      return {
        getFileInfo(o) { o.success({ size: 10 * 1024 }) },
        saveFile(o) { o.success({ savedFilePath: 'store://a' + Math.random() + '.jpg' }) },
        removeSavedFile(o) { o && o.success && o.success({}) }
      }
    }
  }))
  let calls = 0
  for (let i = 0; i < 30; i++) {
    store.addRecord({ styleId: 'bob', styleName: '波波头', colorId: 'black', colorName: '自然黑', tempFilePath: '/tmp/a.jpg' },
      function () { calls++ })
  }
  ok('[8] 30 次写入 → 30 次回调', calls === 30, '实际 ' + calls)
  const list = store.listRecords()
  ok('[8] 条数被限制在 20', list.length === 20, '实际 ' + list.length)
})()

/* ---------- 9 写入 storage 失败（超 10MB）时 ok=false 但仍回调 ---------- */
;(function () {
  const st = mkStorage()
  st.setStorageSync = function () { throw new Error('setStorageSync:fail exceed max size') }
  const store = loadStore(Object.assign({}, st, {
    getFileSystemManager() {
      return {
        getFileInfo(o) { o.success({ size: 1000 }) },
        saveFile(o) { o.success({ savedFilePath: 'store://a.jpg' }) }
      }
    }
  }))
  let calls = 0
  let result = null
  store.addRecord({ styleId: 'bob', styleName: '波波头', colorId: 'black', colorName: '自然黑', tempFilePath: '/tmp/a.jpg' },
    function (rec, r) { calls++; result = r })
  ok('[9] storage 写入失败时 callback 仍调用', calls === 1)
  ok('[9] result.ok = false', result && result.ok === false)
})()

/* ================= 10. 读路径的兜底（这个以前整组都漏了） =================
 *
 * 上面 9 组测的全是**写**：addRecord 的各种失败分支。
 * 读路径（listRecords / getLastPick / getProfile / getCalibration）走 readJson，
 * 它的契约是「storage 里没有、是空串、是坏 JSON → 一律回落到 fallback」。
 *
 * 这条契约一旦破掉（比如兜底时返回 null 而不是 fallback），后果是：
 *   - listRecords 拿到 null → `Array.isArray` 为假 → 返回 []（看着还行），
 *   - 但 getProfile 拿到 null 后 `.nickName` 取值 → **「我的」页整页白屏**，
 *   - getCalibration 拿到 null 后 `cal.scale` 取值 → 识脸参数变 NaN → 永远没有发型。
 * 用户只会说「点我的就没了」「进了试戴页头上什么都没有」。
 */
console.log('\n[10] 读路径兜底：缺 key / 空串 / 坏 JSON 都不能让页面拿到 null')
{
  // 每个子场景都用一个**全新**的 storage 桩 + 重新加载 store，
  // 免得上一个场景写入的记录污染这里（loadStore 会清 require 缓存）。
  function bootWith(raw) {
    const st = mkStorage()
    Object.keys(raw).forEach(function (k) { st._raw[k] = raw[k] })
    return loadStore(Object.assign({}, st, {
      getFileSystemManager() { return { saveFile(o) { o && o.success && o.success({ savedFilePath: 'store://x' }) }, removeSavedFile() {} } }
    }))
  }

  // 10a 缺 key（getStorageSync 返回 ''）
  {
    const store2 = bootWith({})
    const recs = store2.listRecords()
    ok('[10a] 缺 key 时 listRecords 返回空数组（不是 null）',
      Array.isArray(recs) && recs.length === 0, String(recs))

    const prof = store2.getProfile()
    ok('[10a] 缺 key 时 getProfile 返回四字段齐全的对象（不是 null）',
      prof && typeof prof === 'object' && 'nickName' in prof && 'avatarUrl' in prof, String(prof))

    const cal = store2.getCalibration()
    ok('[10a] 缺 key 时 getCalibration 返回合法数值（不是 null 也不是 NaN）',
      cal && isFinite(cal.scale) && isFinite(cal.offsetX) && isFinite(cal.offsetY), JSON.stringify(cal))

    const pick = store2.getLastPick()
    ok('[10a] 缺 key 时 getLastPick 返回齐全结构',
      pick && typeof pick.style === 'string' && typeof pick.color === 'string' &&
      typeof pick.by === 'string', JSON.stringify(pick))
  }

  // 10b 空串
  {
    const store2 = bootWith({ arhair_records_v1: '', arhair_profile_v1: '', arhair_calibration_v1: '', arhair_last_pick_v1: '' })
    ok('[10b] 空串时 listRecords 仍返回空数组', Array.isArray(store2.listRecords()))
    ok('[10b] 空串时 getProfile 仍返回对象', !!store2.getProfile())
    ok('[10b] 空串时 getCalibration 仍返回合法数值', isFinite(store2.getCalibration().scale))
    ok('[10b] 空串时 getLastPick 仍返回齐全结构', typeof store2.getLastPick().by === 'string')
  }

  // 10c 坏 JSON
  {
    const store2 = bootWith({ arhair_records_v1: '{oops', arhair_profile_v1: '{oops', arhair_calibration_v1: '{oops', arhair_last_pick_v1: '{oops' })
    ok('[10c] 坏 JSON 时 listRecords 不抛且返回数组', Array.isArray(store2.listRecords()))
    ok('[10c] 坏 JSON 时 getProfile 不抛且返回对象', !!store2.getProfile())
    ok('[10c] 坏 JSON 时 getCalibration 不抛且数值合法', isFinite(store2.getCalibration().scale))
    ok('[10c] 坏 JSON 时 getLastPick 不抛且结构齐全', typeof store2.getLastPick().by === 'string')
  }

  // 10d 合法 JSON 但类型不对
  {
    const store2 = bootWith({
      arhair_records_v1: '"not an array"',
      arhair_profile_v1: '[1,2,3]',
      arhair_calibration_v1: '"x"',
      arhair_last_pick_v1: '[1,2]'
    })
    ok('[10d] 记录不是数组时 listRecords 返回 []', Array.isArray(store2.listRecords()))
    ok('[10d] 档案是数组时 getProfile 仍返回对象（不白屏）', !!store2.getProfile())
    ok('[10d] 校准是字符串时 getCalibration 仍返回数值', isFinite(store2.getCalibration().scale))
    ok('[10d] 上次选择是数组时 getLastPick 仍返回齐全结构', typeof store2.getLastPick().style === 'string')
  }
}

console.log('')
console.log('[store 健壮性] ' + pass + ' 通过 / ' + fail + ' 失败')
if (fail) {
  console.log('')
  failures.forEach(function (f) { console.log('  FAIL  ' + f) })
  process.exitCode = 1
} else {
  console.log('  10 组场景：写路径 callback 恰好一次 · 读路径永远不把 null 交给页面')
}
