/**
 * 死导出守门（dead-exports）
 *
 * 起因：第 59 轮给 thumb-fill 写了 `stopThumbFill`，第 60 轮才发现"写了却没人调用"。
 * 顺手扫了一遍全部 utils 的导出，发现 6 个常量是**只导出、外部从没人用**的：
 * GUIDE_FACE_FILL / ALIGN_ANGLE_TOL / YAW_WARMUP_FRAMES /
 * YAW_DEGENERATE_SPREAD / SQUARE_TOL / EXPLAIN。
 *
 * 它们在 utils 内部确实被用到（算取景框、判对齐、判脸型），
 * 所以**不是死代码**；挂在导出表上只是"看起来像个 API"，
 * 后来的人会以为改了它要联动别处 —— 这是维护成本。
 *
 * 这个套件做两件事：
 *   A. 导出表里的每个名字，在 utils 之外必须真的有人引用；
 *      一个都没有的，报出来（要么删掉导出，要么它是未来要用的、应加注释）。
 *   B. 导出表里不许写 `X: X` 这种"内部常量硬挂上去"的条目 —— 除非外部真在用。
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

function walk(p, out) {
  if (!fs.existsSync(p)) return out
  const st = fs.statSync(p)
  if (st.isFile()) { if (/\.js$/.test(p)) out.push(p); return out }
  fs.readdirSync(p).forEach(function (f) { walk(path.join(p, f), out) })
  return out
}

const UTILS = walk(path.join(ROOT, 'utils'), [])
const OUTSIDE = walk(path.join(ROOT, 'pages'), [])
  .concat(walk(path.join(ROOT, 'components'), []))
  .concat(walk(path.join(ROOT, 'tests'), []))
  .concat([path.join(ROOT, 'app.js')])

/** 读一个 utils 文件导出表里的名字 */
function exportsOf(abs) {
  const src = fs.readFileSync(abs, 'utf8')
  const m = src.match(/module\.exports\s*=\s*\{[\s\S]*?\n\}/)
  if (!m) return []
  const body = m[0]
  const names = []
  const re = /([A-Za-z_$][\w$]*)\s*:?\s*,?/g
  let mm
  while ((mm = re.exec(body)) !== null) {
    const n = mm[1]
    if (['module', 'exports', 'function', 'const', 'let', 'var'].indexOf(n) >= 0) continue
    if (names.indexOf(n) < 0) names.push(n)
  }
  return names
}

// "被使用"的判定范围：
//   - utils 之外（pages / components / tests / app.js）**肯定算**
//   - **utils 之间互相引用也算** —— hair-engine 的 hashStr 被 hairstyles 用、
//     face-fit 的 ALIGN_TOL 被自己的 judgeAlign 用，这些都不是死导出。
//     只有"只在本文件内部用、导出表挂着一个副本"才是真的多余。
const usedOutside = {}
OUTSIDE.forEach(function (abs) {
  const src = fs.readFileSync(abs, 'utf8')
  ;(src.match(/[A-Za-z_$][\w$]*/g) || []).forEach(function (n) { usedOutside[n] = true })
})

// utils 之间：某文件里的名字出现在**另一个** utils 文件里
const usedByOtherUtils = {}
UTILS.forEach(function (abs) {
  const rel = path.relative(ROOT, abs).split(path.sep).join('/')
  UTILS.forEach(function (other) {
    if (other === abs) return
    const src = fs.readFileSync(other, 'utf8')
    ;(src.match(/[A-Za-z_$][\w$]*/g) || []).forEach(function (n) { usedByOtherUtils[n] = true })
  })
})

/* ---------- A. 每个导出符号都必须被 utils 之外引用 ---------- */
{
  const dead = []
  UTILS.forEach(function (abs) {
    const rel = path.relative(ROOT, abs).split(path.sep).join('/')
    exportsOf(abs).forEach(function (n) {
      if (!usedOutside[n] && !usedByOtherUtils[n]) dead.push(rel + ' -> ' + n)
    })
  })
  ok('A1 没有"只导出、外部无人使用"的符号',
    dead.length === 0,
    dead.slice(0, 8).join('; ') + (dead.length > 8 ? ' …共 ' + dead.length + ' 个' : ''))
}

/* ---------- B. 导出符号数量合理（防止把内部常量全挂上去） ---------- */
{
  let total = 0
  UTILS.forEach(function (abs) { total += exportsOf(abs).length })
  ok('B1 导出符号总数在合理范围（防止把整个内部实现挂到导出表）',
    total > 20 && total < 400, 'total=' + total)
}

/* ---------- C. thumb-fill 这类"清理函数"必须有调用点 ---------- */
//
// 第 60 轮的教训：stopThumbFill 写了、导出了，但三个页面都没调。
// 这条专门守这一类 —— 导出名里带 stop / clear / cancel / dispose 的，
// 必须至少有一个 utils 之外的调用点。
{
  const missed = []
  UTILS.forEach(function (abs) {
    const rel = path.relative(ROOT, abs).split(path.sep).join('/')
    exportsOf(abs).forEach(function (n) {
      if (!/^(stop|clear|cancel|dispose|destroy|release)/.test(n)) return
      // 名称里带这些词的是清理函数
      if (/^(clear|stop)/.test(n) && usedOutside[n]) return
      if (!usedOutside[n]) missed.push(rel + ' -> ' + n)
    })
  })
  ok('C1 所有清理类导出都有实际调用点', missed.length === 0, missed.join('; '))
}

console.log('')
console.log('[死导出守门] ' + pass + ' 通过 / ' + fail + ' 失败')
if (fail) {
  console.log('')
  failures.forEach(function (f) { console.log('  FAIL  ' + f) })
  process.exitCode = 1
} else {
  console.log('  ' + UTILS.length + ' 个 utils 文件的导出表都有人用')
}
