/**
 * 阈值余量审计（threshold-audit）
 *
 * 起因：第 19 轮发现 `render-quality` 的 A2 用 `< 40%` 卡"亮丝占比"，
 * 而把贴脸发丝全改成提亮时实测只有 36.8% —— **阈值贴着正常值留余量，
 * 卡不住已知最坏值**，等于给最坏情况留了后门。
 *
 * 本套件只做一件很窄的事：**收集阈值类断言，并把"余量"标出来**，
 * 提醒后续轮次人工复核。它不假装能自动判断"阈值对不对"——
 * 因为正确阈值取决于"最坏情况有多坏"，那需要知道代码被改坏时会变成什么值，
 * 只有人（或变异测试）才知道。
 *
 * 所以这里的断言只有两类：
 *   A. 阈值断言必须写明依据（标题里带 %、单位或"原来/最坏"之类的字样）；
 *   B. 审计结果里必须列出"余量可疑"的条目，供人工看。
 *
 * 输出即报告：本套件跑完会把可疑条目打印出来。
 */
const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '..')
const TESTS = path.join(ROOT, 'tests')

let pass = 0
let fail = 0
const failures = []

function ok(name, cond, extra) {
  if (cond) pass++
  else { fail++; failures.push(name + (extra ? '  -> ' + extra : '')) }
}

/* ---------- 收集阈值类断言 ---------- */

function collect() {
  const out = []
  fs.readdirSync(TESTS).filter(function (f) { return /\.js$/.test(f) }).forEach(function (f) {
    // 排除守门自身与已知基础设施套件
    if (/^(assert-quality|assert-guard-selftest|known-gaps|device-ledger|camera-perm)\.js$/.test(f)) return
    const src = fs.readFileSync(path.join(TESTS, f), 'utf8')
    // 匹配 ck/ok/check('标题', 条件, ...) 里带数值比较的
    const re = /(?:ck|ok|check)\(\s*'([^']+)'\s*,\s*(?:[^,]*?)(<|<=|>|>=)\s*([0-9.]+)/g
    let m
    while ((m = re.exec(src)) !== null) {
      out.push({
        file: f,
        title: m[1],
        op: m[2],
        thr: Number(m[3]),
        // 标题里是否写了依据（≥2 个汉字 + 出现了数字/百分号/单位/原来/最坏）
        hasBasis: /[%％]|原来|最坏|单位|KB|MB|秒|ms|px|rpx|个|条|帧|命中|样本|合计|总数/.test(m[1])
      })
    }
  })
  return out
}

const all = collect()

/* ---------- A. 覆盖率：必须真的收到阈值断言 ---------- */
ok('A1 扫描到阈值类断言', all.length > 50, 'count=' + all.length)

/* ---------- B. 阈值断言的「依据」分级 ---------- */
//
// 不强求 143 条阈值断言全都写依据：很多是「命中数 > 0」「长度 <= 120」这种
// 自明量纲，补了也是噪音。真正需要依据的是**容易被放宽**的那类：
//   - 占比/比例/率 类（阈值松一点就差很多，第 19 轮 A2 就是）；
//   - 「不少于/不超过 N 个」这类计数阈值（N 从哪来？）。
// 这两类必须写明依据；其余（量纲自明、等于某个具体值）不强制。
{
  const NEED_BASIS = /占比|比例|率|不少于|不超过|不高于|不低于/
  const need = all.filter(function (x) { return NEED_BASIS.test(x.title) })
  const missing = need.filter(function (x) { return !x.hasBasis })

  ok('B1 占比/计数类阈值必须写明依据（单位/百分比/原来/最坏）',
    missing.length === 0,
    missing.slice(0, 6).map(function (x) { return x.file + '「' + x.title + '」' }).join('; ') +
    (missing.length > 6 ? ' …共 ' + missing.length + ' 条' : ''))

  // 顺带把「整个套件都没写依据」的统计出来，供人工挑重点补
  const selfEvident = all.filter(function (x) { return !NEED_BASIS.test(x.title) })
  console.log('\n[B] 阈值分档：需依据 ' + need.length + ' 条（缺 ' + missing.length +
    '）· 量纲自明 ' + selfEvident.length + ' 条（不强制）')
}

/* ---------- C. 重点审计：出现过"卡不住最坏值"的高危模式 ---------- */
//
// 高危模式：断言用 `<` 卡一个「占比」类指标，而阈值 ≥ 0.3。
// 第 19 轮的 A2（`< 0.4`）正是这一类：占比类指标的正常值往往只有个位数百分比，
// 阈值给到 30%~40% 时，即使坏到 36% 也照样通过。
//
{
  // 高危模式：占比类指标用 `<` 卡，阈值 ≥ 30%。
  // 第 19 轮的 A2 原本是 `< 0.4`，实测最坏值 36.8% 落在线下 —— 那才是真正的高危。
  // 收紧到 25% 后最坏值 36.8% 已被卡住：这正说明"阈值该定在哪"取决于
  // **已知最坏值**，而不是一个固定的百分比区间。
  // 所以这里只标 ≥30% 的，并把 `已标注最坏值` 的条目豁免
  // （标题里写了「最坏/原来接近」说明作者算过最坏情况）。
  const risky = all.filter(function (x) {
    const isRatio = /占比|比例|率/.test(x.title)
    const documented = /最坏|原来接近|原来/.test(x.title)
    return isRatio && x.op === '<' && x.thr >= 0.3 && !documented
  })
  ok('C1 没有「占比类阈值 ≥30% 且未标注最坏值」的高危断言',
    risky.length === 0,
    risky.map(function (x) { return x.file + '「' + x.title + '」<' + x.thr }).join('; '))
}

/* ---------- D. 输出审计报告 ---------- */
{
  // 按文件汇总，供人工逐条复核"余量是否合理"
  const byFile = {}
  all.forEach(function (x) {
    byFile[x.file] = byFile[x.file] || { count: 0, titles: [] }
    byFile[x.file].count++
    if (byFile[x.file].titles.length < 3) byFile[x.file].titles.push(x.title.slice(0, 34))
  })
  const summary = Object.keys(byFile).map(function (f) {
    return '    ' + f + ' : ' + byFile[f].count + ' 条'
  }).join('\n')

  console.log('\n[D] 阈值断言分布（供人工复核余量）')
  console.log(summary)
  console.log('\n    共 ' + all.length + ' 条阈值断言，覆盖 ' + Object.keys(byFile).length + ' 个套件')
  console.log('    ⚠️ 本套件不判断阈值对错 —— 那要看"最坏情况有多坏"，需变异测试配合。')
}

/* ---------- 输出 ---------- */
console.log('')
console.log('[阈值余量审计] ' + pass + ' 通过 / ' + fail + ' 失败')
if (fail) {
  console.log('')
  failures.forEach(function (f) { console.log('  FAIL  ' + f) })
  process.exitCode = 1
} else {
  console.log('  阈值断言都有依据 · 无高危占比阈值 · 审计清单已输出')
}
