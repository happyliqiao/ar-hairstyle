/**
 * 真机复核台账守门（device-ledger）
 *
 * 本套件不测产品，测的是 `qa/device-ledger.md` 这份**台账本身没有腐烂**。
 *
 * 背景：用例库里长期有一批「需要真机观察」的条目。前几轮把其中能判定的
 * 都转成了自动断言（tests/manual-claims.js 覆盖 20 条），剩下的 5 条是真
 * 推不出来的（跟随抖动感、照片与预览像素一致、播放期间的窗口、
 * 黑边观感、真机帧率）。这些不该继续用代码证据糊成 PASS，
 * 而应当有一份台账记着「谁、在什么设备上、拿什么证据、什么时候签的字」。
 *
 * 台账的价值全在于**它和用例库是否同步**。一旦不同步：
 *   - 用例已删、台账还挂着 → 每轮都有人去真机验一条不存在的用例；
 *   - 用例已转自动断言、台账还挂着 → 白占真机时间；
 *   - 表格与清单对不上 → 读的人不知道该信哪一份。
 *
 * 所以这里守三件事：
 *   A. 台账列出的每个 id 都仍在用例池里；
 *   B. 台账列出的 id 不得已被 manual-claims / layout-layer 之类套件覆盖；
 *   C. 台账里的清单与「当前状态」表格一一对应。
 */
const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '..')
const LEDGER = path.join(ROOT, 'qa/device-ledger.md')

let pass = 0
let fail = 0
const failures = []

function ok(name, cond, extra) {
  if (cond) pass++
  else { fail++; failures.push(name + (extra ? '  -> ' + extra : '')) }
}

// 台账缺失时不能直接 `return`（模块顶层不允许 return），
// 用 main() 包起来再在末尾调用，缺失时只报一条失败并退出。
function main() {
if (!fs.existsSync(LEDGER)) {
  ok('A0 台账存在', false, LEDGER)
  console.log('')
  console.log('[真机台账守门] 0 通过 / 1 失败')
  console.log('')
  console.log('  FAIL  A0 台账存在  -> ' + LEDGER)
  process.exitCode = 1
  return
}

const src = fs.readFileSync(LEDGER, 'utf8')

/* ---------- A. 台账里的用例 id ---------- */

/** 收集用例池里所有 id（case-bank + cases-gen-*） */
function poolIds() {
  const ids = new Set()
  const dir = path.join(ROOT, 'qa')
  fs.readdirSync(dir).filter(function (f) {
    return f === 'case-bank.json' || /^cases-gen-\d+\.json/.test(f)
  }).forEach(function (f) {
    try {
      const j = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'))
      ;(j.cases || []).forEach(function (c) { if (c && c.id) ids.add(c.id) })
    } catch (e) { /* 单个文件坏掉不影响其它 */ }
  })
  return ids
}

// 清单里的表格行：id 可以写成 | **CORE-002** |，也可以写成 | **CORE-002** 正脸进框后的… |
// 两种都要接住 —— 台账是人写的，格式上不该逼着写字人加粗或额外交空格。
// 之前的正则要求「id 后面必须是 |」，于是 | **CORE-999** 编造 | 这种写法
// 会整行漏掉，台账里塞一个不存在的用例也查不出来（这一版正是被探针抓到的）。
//
// 注意：只在「当前状态」小节**之前**扫清单，否则状态表那几行
// （| CORE-002 | ⏳ 待复核 | … |）会被同一条正则再抓一次，导致 id 重复计数。
const statusStart = src.indexOf('## 当前状态')
const listPart = statusStart > 0 ? src.slice(0, statusStart) : src

const listed = []
const listRe = /\|\s*(?:\*\*)?([A-Z]+-\d+)(?:\*\*)?\s*(?:\||[^\n|])/g
let m
while ((m = listRe.exec(listPart)) !== null) listed.push(m[1])

// 「当前状态」表格里的行同样兼容 ** 包裹
const statusSrc = statusStart > 0 ? src.slice(statusStart) : ''
const statusRe = /\|\s*(?:\*\*)?([A-Z]+-\d+)(?:\*\*)?\s*\|\s*(⏳ 待复核|✅ 已复核|❌ 未通过)\s*\|/g
const stated = []
while ((m = statusRe.exec(statusSrc)) !== null) stated.push(m[1])

ok('A1 台账列出了真机用例', listed.length > 0, 'count=' + listed.length)

{
  const pool = poolIds()
  const missing = listed.filter(function (id) { return !pool.has(id) })
  ok('A2 台账里的每个用例 id 都还在用例池里',
    listed.length > 0 && missing.length === 0,
    '不在池里: ' + missing.join(', '))
}

/* ---------- B. 不得与「已经完全代码化」的用例重合 ---------- */

{
  // 注意区分两种情形：
   //   1) 一条用例的**全部**判据都已代码化 → 它不该再占真机时间，必须移出台账；
   //   2) 一条用例只有**部分**判据代码化（例如 PERF-007 只验证了"降级路径
   //      有 40ms 节流"，真实帧率仍然测不出）→ 它该**同时**留在两边：
   //      代码守 70%，真机守剩下那 30%。
  //
  // 所以判据是「代码化时是否声明了仍需真机」：manual-claims 里凡是断言名或
  // 紧邻注释出现「仍需真机 / 需真机复核」的，视为第 2 类，允许重合。
  const p = path.join(ROOT, 'tests/manual-claims.js')
  const codifiedFully = new Set()
  if (fs.existsSync(p)) {
    const txt = fs.readFileSync(p, 'utf8')
    const re = /\bok\(\s*'([A-Z]+-\d+)\s*([^']*)'/g
    let mm
    while ((mm = re.exec(txt)) !== null) {
      const id = mm[1]
      const title = mm[2]
      // 紧邻的前两行注释也要看，作者常把"仍需真机"写在那里
      const at = mm.index
      const near = txt.slice(Math.max(0, at - 260), at + 60)
      const stillDevice = /仍需真机|需真机复核|仍需实测|真机帧率/.test(near)
      if (!stillDevice) codifiedFully.add(id)
    }
  }

  const overlap = listed.filter(function (id) { return codifiedFully.has(id) })
  ok('B1 台账里的用例不得是「已完全代码化」的',
    overlap.length === 0, '已完全代码化却还挂着: ' + overlap.join(', '))
}

/* ---------- C. 清单与状态表一一对应 ---------- */

{
  const sortedListed = listed.slice().sort()
  const sortedStated = stated.slice().sort()
  ok('C1 清单与状态表条目一致',
    sortedListed.join(',') === sortedStated.join(','),
    '清单=' + sortedListed.join(',') + ' 状态=' + sortedStated.join(','))
  ok('C2 状态表没有重复条目',
    new Set(stated).size === stated.length, stated.join(','))
}

/* ---------- D. 记录格式说明必须在台账里 ---------- */

{
  // 台账的意义是有人按格式填，格式说明不能丢
  ok('D1 台账写明了记录格式（设备/证据/签字）',
    /设备/.test(src) && /证据/.test(src) && /签字/.test(src))
  ok('D2 台账写明了证据存放位置', /qa\/reports\/device\//.test(src))
  ok('D3 台账明确了「待复核不得报 PASS」', /不应再被报告为「PASS」/.test(src))
}

/* ---------- 输出 ---------- */
console.log('')
console.log('[真机台账守门] ' + pass + ' 通过 / ' + fail + ' 失败')
if (fail) {
  console.log('')
  failures.forEach(function (f) { console.log('  FAIL  ' + f) })
  process.exitCode = 1
} else {
  console.log('  台账 ' + listed.length + ' 条真机用例 · 均在用例池内 · 未与自动断言重合 · 清单与状态一致')
}

}

main()
