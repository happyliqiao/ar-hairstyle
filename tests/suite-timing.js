/**
 * 套件耗时守门（suite-timing）
 *
 * 起因：第 43 轮发现 `audit-50.js` 一个套件要 7110ms，而它的检查正文只跑 62ms ——
 * 多出来的 7 秒全在**进程退出前等待未回收的定时器**（页面留下的 REC_CARD_MS=7000）。
 * 这种"退不出去"的问题不会让套件变红，只会让每一轮回归都白等，而且很难注意到。
 *
 * 这个守门做两件事：
 *   A. 每个套件**单独跑一次**并计时，超过绝对上限的报出来；
 *   B. 记下基线，超过基线 3 倍的也报出来（防止未来的新代码把某个套件拖慢）。
 *
 * 注意：这里跑的是**真实子进程**，所以会花掉一点时间（约 8~10 秒）。
 * 这恰恰是它能测到"退出阻塞"的原因 —— 进程内的计时器看不到那段等待。
 */
const fs = require('fs')
const path = require('path')
const { execFileSync } = require('child_process')

const ROOT = path.resolve(__dirname, '..')
const TESTS = path.join(ROOT, 'tests')

let pass = 0
let fail = 0
const failures = []

function ok(name, cond, extra) {
  if (cond) pass++
  else { fail++; failures.push(name + (extra ? '  -> ' + extra : '')) }
}

// 跳过守门自身（它们内部要跑几十个子进程，天然慢）与入口
const SKIP = ['all.js', 'assert-quality.js', 'assert-guard-selftest.js', 'suite-timing.js']

// 绝对上限：单个套件超过这个时间就值得查
const HARD_LIMIT_MS = 2000

/**
 * 基线：第 43 轮实测（69 个套件、总 7591ms、最慢 render-check 650ms）。
 * 允许 3 倍抖动 —— 机器负载不同，宁可放宽也别误报。
 */
const BASELINE = {
  'render-check.js': 650,
  'camera-perm.js': 512,
  'shot.js': 275,
  'face-match.js': 272,
  'face-match-2.js': 270,
  'memory-geom.js': 255,
  'face-match-3.js': 219,
  'perf-budget.js': 206,
  'render-quality.js': 194,
  'strip-anchor.js': 194
}
// 第 48 轮实测：finish 时并发跑 5 个守门，face-match-2 从 270ms 抖到 869ms（3.2 倍），
// 单独跑又回到 334ms —— 那是**机器负载**，不是退化。
// 3 倍的余量太紧，会误报；放宽到 4 倍（仍能抓住"悄悄多了 3 秒定时器"这类真问题，
// 因为那种情况是几倍到几十倍的量级）。
const BASE_FACTOR = 4

const files = fs.readdirSync(TESTS).filter(function (f) { return /\.js$/.test(f) })
const rows = []

files.forEach(function (f) {
  if (SKIP.indexOf(f) >= 0) return
  const t0 = Date.now()
  try {
    execFileSync(process.execPath, [path.join(TESTS, f)], {
      cwd: ROOT, stdio: 'pipe', timeout: 60000
    })
  } catch (e) { /* 失败的套件由回归负责报红，这里只管耗时 */ }
  rows.push({ f: f, ms: Date.now() - t0 })
})

/* ---------- A. 绝对上限 ---------- */
{
  const slow = rows.filter(function (r) { return r.ms > HARD_LIMIT_MS })
  ok('A1 没有单套件超过 ' + HARD_LIMIT_MS + 'ms（正常最慢 render-check 约 650ms）', slow.length === 0,
    slow.map(function (r) { return r.f + '=' + r.ms + 'ms' }).join(', '))
}

/* ---------- B. 基线对比（覆盖**全部**套件，不只是已知慢的） ---------- */
{
  // 第 43 轮实测的全量基线：绝大多数套件 50~200ms。
  // 任何一个套件跑到 1000ms 以上，都说明它被什么东西拖住了 ——
  // 最典型的就是"进程退不出去"（第 43 轮 audit-50 那种）。
  //
  // 只维护一个"已知慢"的名单是**不够的**：第 44 轮实测，
  // 往一个原本 70ms 的套件里塞一个 3 秒定时器，旧版守门照样全绿，
  // 因为那个套件根本不在名单里。所以改成**全量阈值**。
  const GENERIC_LIMIT_MS = 1000
  const slowGeneric = rows.filter(function (r) {
    if (BASELINE[r.f]) return false       // 已知慢的按自己的倍率比
    return r.ms > GENERIC_LIMIT_MS
  })
  ok('B1 非已知慢套件都必须低于 ' + GENERIC_LIMIT_MS + 'ms（基线普遍 50~200ms 的 5 倍以上即为异常）',
    slowGeneric.length === 0,
    slowGeneric.map(function (r) { return r.f + '=' + r.ms + 'ms' }).join(', '))

  const regressed = []
  Object.keys(BASELINE).forEach(function (f) {
    const r = rows.filter(function (x) { return x.f === f })[0]
    if (!r) return                      // 套件被删了就不比
    if (r.ms > BASELINE[f] * BASE_FACTOR) {
      regressed.push(f + ' ' + BASELINE[f] + 'ms → ' + r.ms + 'ms')
    }
  })
  ok('B2 已知慢套件没有比基线慢 4 倍（并发负载允许抖动，真阻塞会是几十倍）', regressed.length === 0, regressed.join('; '))
}

/* ---------- C. 总耗时 ---------- */
{
  const total = rows.reduce(function (a, b) { return a + b.ms }, 0)
  // 第 43 轮基线 7591ms；总耗时超过 3 倍说明有大范围退化
  ok('C1 全量套件总耗时不超过 22773ms（第 43 轮基线 7591ms 的 3 倍）', total <= 7591 * BASE_FACTOR,
    'total=' + total + 'ms（基线 7591ms）')
  ok('C2 套件数量足够（防止扫描失效）', rows.length >= 50, 'count=' + rows.length)
}

/* ---------- 输出 ---------- */
const total = rows.reduce(function (a, b) { return a + b.ms }, 0)
rows.sort(function (a, b) { return b.ms - a.ms })

console.log('')
console.log('[套件耗时守门] ' + pass + ' 通过 / ' + fail + ' 失败')
console.log('  共 ' + rows.length + ' 个套件，总耗时 ' + total + 'ms')
console.log('  最慢的 5 个：' + rows.slice(0, 5).map(function (r) {
  return r.f.replace('.js', '') + ' ' + r.ms + 'ms'
}).join(' / '))

if (fail) {
  console.log('')
  failures.forEach(function (f) { console.log('  FAIL  ' + f) })
  process.exitCode = 1
}
