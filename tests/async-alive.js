/**
 * 异步回调必须检查页面存活（async-alive）
 *
 * 第 91 轮发现 `history` 页面的 `_alive` 机制早就有（4 处在用），
 * 唯独预览失败回调漏了 —— 用户点开记录瞬间按返回，提示会弹在**上一层页面**上。
 *
 * 第 92 轮把同类问题扫了一遍，又抓到两处：
 *   - `index.callShop` 的拨号失败回调（用户点拨号后立刻返回）
 *   - `profile.clearAllData` 的清除成功回调（用户点确认后立刻返回）
 *
 * 三处都是同一个模式：**异步回调 + 写 UI + 没查 _alive**。
 *
 * 本套件把这条做成静态守门：
 *   A. 扫全仓 `success` / `fail` / `complete` 回调，凡是**会写 UI**
 *      （`setData` / `showToast` / `showModal` / `previewImage` / `navigateTo`）
 *      却没在块内检查 `_alive` 的，一律报出来；
 *   B. 白名单只放"确实不需要"的：纯改内存标志、空回调、或调用方已经检查过。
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

/**
 * 白名单：这些位置的异步回调**经核实不需要** _alive 检查。
 * 每一条都要写清理由，否则以后没人敢删。
 */
const ALLOW = [
  // 只改一个内存标志，不写 UI；页面没了这个标志也没人看
  { page: 'tryon', marker: '_albumPrompted = false', why: '只改内存标志，不写 UI' },
  // 空 fail 回调
  { page: 'profile', marker: 'fail() {}', why: '空回调，无写入' },
  // 调用方（finish）内部已经检查 _alive
  { page: 'tryon', marker: 'finish()', why: 'finish 内部已检查 _alive' }
]

function main() {
  const pages = ['tryon', 'gallery', 'index', 'history', 'profile']

  /** 会写 UI 的调用 */
  const WRITE = /setData\(|showToast\(|showModal\(|previewImage\(|navigateTo\(|switchTab\(|redirectTo\(/

  const offenders = []

  pages.forEach(function (p) {
    const abs = path.join(ROOT, 'pages', p, p + '.js')
    if (!fs.existsSync(abs)) return
    const lines = fs.readFileSync(abs, 'utf8').split('\n')

    lines.forEach(function (l, i) {
      const t = l.trim()
      // 回调头：success( / fail( / complete( / success: function
      if (!/^(success|fail|complete)\s*\(|^\w+(?:success|fail|complete)\s*:\s*function/.test(t)) return

      // 只看到下一个同级回调头为止（最多 30 行）
      const end = Math.min(i + 30, lines.length)
      let hasAlive = false
      const writes = []
      for (let k = i; k < end; k++) {
        const s = lines[k]
        if (k > i && /^(success|fail|complete)\s*\(|^\w+(?:success|fail|complete)\s*:\s*function/.test(s.trim())) break
        if (/_alive/.test(s)) hasAlive = true
        if (WRITE.test(s) && !/^\s*(\/\/|\*)/.test(s)) writes.push((k + 1) + ': ' + s.trim().slice(0, 50))
      }
      if (!writes.length) return          // 不写 UI 就不用管
      if (hasAlive) return                // 已检查

      // 白名单
      const allowed = ALLOW.some(function (a) {
        return a.page === p && lines.slice(i, end).join('\n').indexOf(a.marker) >= 0
      })
      if (allowed) return

      offenders.push(p + '.js:' + (i + 1) + '  ' + t + '  → ' + writes[0])
    })
  })

  ok('A1 所有会写 UI 的异步回调都检查了 _alive（或已白名单）',
    offenders.length === 0,
    offenders.slice(0, 5).join(' | '))

  /* ---------- B. 白名单本身要能对上真实代码 ---------- */
  //
  // 白名单的理由必须仍然成立：如果那段代码已经改成别的写法，
  // 白名单条目就该删掉，否则它会**掩盖**新出现的同类问题。
  {
    const stale = []
    ALLOW.forEach(function (a) {
      const abs = path.join(ROOT, 'pages', a.page, a.page + '.js')
      if (!fs.existsSync(abs)) { stale.push(a.page + '（文件不存在）'); return }
      const src = fs.readFileSync(abs, 'utf8')
      if (src.indexOf(a.marker) < 0) stale.push(a.page + ' → ' + a.marker)
    })
    ok('B1 白名单条目在源码里仍然存在（过期条目会掩盖新问题）',
      stale.length === 0, stale.join(', '))
  }

  /* ---------- C. 三处已修的地方要真的带上检查 ---------- */
  {
    const checks = [
      { file: 'pages/history/history.js', re: /if\s*\(!self2\._alive\)\s*return/,
        why: '预览失败回调（第 91 轮修）' },
      { file: 'pages/index/index.js', re: /if\s*\(!self\._alive\)\s*return/,
        why: '拨号失败回调（第 92 轮修）' },
      { file: 'pages/profile/profile.js', re: /if\s*\(!self\._alive\)\s*return/,
        why: '清除成功回调（第 92 轮修）' }
    ]
    checks.forEach(function (c, i) {
      const abs = path.join(ROOT, c.file)
      const src = fs.existsSync(abs) ? fs.readFileSync(abs, 'utf8') : ''
      ok('C' + (i + 1) + ' ' + c.why + ' 带 _alive 检查',
        c.re.test(src), '没找到检查')
    })
  }

  console.log('')
  console.log('[异步回调存活检查] ' + pass + ' 通过 / ' + fail + ' 失败')
  if (fail) {
    console.log('')
    failures.forEach(function (f) { console.log('  FAIL  ' + f) })
    process.exitCode = 1
  } else {
    console.log('  扫 5 个页面，会写 UI 的异步回调全部检查了 _alive')
  }
}

main()
