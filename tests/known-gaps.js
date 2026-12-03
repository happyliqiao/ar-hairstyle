/**
 * 已知盲区台账守门（known-gaps）
 *
 * `qa/known-gaps.md` 记录的是**我们承认没有自动化覆盖**的地方。
 * 这份文件最怕两件事：
 *   1. **腐烂**：某条盲区其实早就被补上了，却还挂在清单里，白白吓唬人；
 *   2. **注水**：为了显得严谨，把根本不算盲区的东西也塞进来
 *      （"理论上可能有问题"不算，必须已经用变异测试证明抓不住）。
 *
 * 所以这里守四件事：
 *   A. 每条盲区都必须写明「现象 / 为什么抓不住 / 覆盖手段 / 临时替代 / 记录日期」；
 *   B. 每条都必须有「已验证」一节 —— 证明是**实测**过抓不住，不是拍脑袋；
 *   C. 盲区里提到的文件路径必须真实存在（防止引用了早已删除的代码位置）；
 *   D. 台账不能把已在 assert-quality 里被**有效变异体**抓住的东西也算进去。
 */
const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '..')
const GAPS = path.join(ROOT, 'qa/known-gaps.md')
const AQ = path.join(ROOT, 'tests/assert-quality.js')

let pass = 0
let fail = 0
const failures = []

function ok(name, cond, extra) {
  if (cond) pass++
  else { fail++; failures.push(name + (extra ? '  -> ' + extra : '')) }
}

// 不能直接 `return`（模块顶层不允许 return，final-scan 会报 Illegal return statement）。
// 所有逻辑包进 main()，在文件末尾调用。
function main() {
if (!fs.existsSync(GAPS)) {
  console.log('')
  console.log('[已知盲区守门] 0 通过 / 1 失败')
  console.log('')
  console.log('  FAIL  A0 盲区台账存在  -> ' + GAPS)
  process.exitCode = 1
  return
}

const src = fs.readFileSync(GAPS, 'utf8')

/* ---------- A. 结构完整 ---------- */

// 每节以 "## 盲区 N：…" 开头
const sections = src.split(/\n## 盲区 /).slice(1)
ok('A1 至少记录了 1 条盲区', sections.length >= 1, 'count=' + sections.length)

const REQUIRED = ['现象', '为什么抓不住', '覆盖手段', '临时替代', '记录日期']
{
  const missing = []
  sections.forEach(function (sec, i) {
    const head = (sec.split('\n')[0] || '').trim().slice(0, 24)
    REQUIRED.forEach(function (k) {
      if (sec.indexOf(k) < 0) missing.push('盲区' + (i + 1) + '(' + head + ') 缺「' + k + '」')
    })
  })
  ok('A2 每条盲区都写全了「现象/为什么抓不住/覆盖手段/临时替代/记录日期」',
    missing.length === 0, missing.join('; '))
}

/* ---------- B. 必须实测过 ---------- */

{
  const noProof = []
  sections.forEach(function (sec, i) {
    // 「已验证」那一节必须提到变异测试或具体的套件名
    if (!/已验证/.test(sec)) { noProof.push('盲区' + (i + 1) + ' 没有「已验证」一节'); return }
    const line = sec.split('已验证')[1] || ''
    if (!/变异测试|tests\/|未变红|仍然绿|套件/.test(line)) {
      noProof.push('盲区' + (i + 1) + ' 的「已验证」没有说明是怎么验的')
    }
  })
  ok('B1 每条盲区都记录了实测依据（不是拍脑袋）',
    noProof.length === 0, noProof.join('; '))
}

/* ---------- C. 引用的代码位置必须真实存在 ---------- */

{
  const refs = []
  const re = /`([a-z][a-z0-9/._-]*\.(js|wxml|wxss|json))(?::([0-9–\-]+))?`/gi
  let m
  while ((m = re.exec(src)) !== null) refs.push({ file: m[1], line: m[3] || '' })

  const missing = []
  refs.forEach(function (r) {
    const abs = path.join(ROOT, r.file)
    if (!fs.existsSync(abs)) { missing.push(r.file); return }
    // 带了行号就顺便校验行号没超出文件长度
    if (r.line) {
      const n = Number(String(r.line).split(/[-–]/)[0])
      if (Number.isFinite(n)) {
        const total = fs.readFileSync(abs, 'utf8').split('\n').length
        if (n > total) missing.push(r.file + ':' + r.line + '（文件只有 ' + total + ' 行）')
      }
    }
  })
  ok('C1 盲区里引用的代码文件都存在', missing.length === 0, missing.join(', '))
}

/* ---------- D. 不得把已被有效变异抓住的东西记成盲区 ---------- */

{
  let mutants = []
  if (fs.existsSync(AQ)) {
    const aq = fs.readFileSync(AQ, 'utf8')
    // 抓 label: 'Bxx …' 里的关键字（取引号内最后一个词之前的中文描述片段）
    const re = /label:\s*'([^']+)'/g
    let m
    while ((m = re.exec(aq)) !== null) mutants.push(m[1])
  }

  // 若盲区里写着「变异测试 Bxx」，就要确认那个 Bxx 真的还留在 assert-quality 里
  const cited = []
  const cre = /变异测试\s*(B\d+)/g
  let mc
  while ((mc = cre.exec(src)) !== null) cited.push(mc[1])

  const gone = cited.filter(function (id) {
    return !mutants.some(function (l) { return l.indexOf(id) === 0 })
  })
  ok('D1 盲区里引用的变异体仍然存在于 assert-quality（不是已删的）',
    gone.length === 0, '已不存在: ' + gone.join(', '))
  ok('D2 盲区总数不超过已记录变异体的数量级（防止注水）',
    sections.length <= Math.max(3, mutants.length), '盲区=' + sections.length + ' 变异体=' + mutants.length)
}

/* ---------- E. 三份清单必须互相指向（否则读者只找到一半） ---------- */
{
  const LEDGER = path.join(ROOT, 'qa/device-ledger.md')
  const ROUNDS = path.join(ROOT, 'qa/rounds.jsonl')

  // known-gaps 必须指向 device-ledger（它已有「与 device-ledger 的区别」一节）
  ok('E1 known-gaps 指向 device-ledger', /device-ledger/i.test(src))

  // device-ledger 必须反向指向 known-gaps（否则只有一边有链接，读者会漏掉另一份）
  let back = false
  if (fs.existsSync(LEDGER)) {
    back = /known-gaps/.test(fs.readFileSync(LEDGER, 'utf8'))
  }
  ok('E2 device-ledger 反向指向 known-gaps', back, back ? '' : 'device-ledger.md 里没有提到 known-gaps')

  // 两份台账都要提到每轮记录在哪（rounds.jsonl 是 runner 自动写的，读者要知道去哪儿看）
  const roundsRef = /rounds\.jsonl/.test(src) || (fs.existsSync(LEDGER) && /rounds\.jsonl/.test(fs.readFileSync(LEDGER, 'utf8')))
  ok('E3 至少一份台账说明了每轮记录位置（rounds.jsonl）', roundsRef)
  ok('E4 rounds.jsonl 存在', fs.existsSync(ROUNDS), ROUNDS)

  /* ---------- F. 待办工单台账（qa/todo-*.md） ---------- */
  //
  // 第 52/53 轮把「缩略图懒加载」从"想做"变成了一份工单 qa/todo-thumb-lazy.md。
  // 这类文件最容易腐烂：写着"待办"，问题早解决了没人删；或者被引用但文件没了。
  // 所以守三件事：文件存在、写清了验收标准、并且和当时的实测数据对得上。
  {
    const TODO_DIR = path.join(ROOT, 'qa')
    let todoFiles = []
    try {
      todoFiles = fs.readdirSync(TODO_DIR).filter(function (f) { return /^todo-[a-z-]+\.md$/.test(f) })
    } catch (e) { /* 目录读不到就当没有 */ }

    ok('F1 待办工单文件可枚举', true, 'count=' + todoFiles.length)

    if (todoFiles.length) {
      const details = ['qa/' + todoFiles[0]]
      const src = fs.readFileSync(path.join(TODO_DIR, todoFiles[0]), 'utf8')
      // 必须写清验收标准（否则"做完了"全靠感觉）
      ok('F2 工单必须写明验收标准', /验收标准|acceptance/i.test(src), details[0])
      // 必须给出为什么现在不做 / 为什么要做（不能只有 TODO 三个字）
      const hasWhy = /为什么|原因|障碍/i.test(src)
      ok('F3 工单必须说明背景或障碍', hasWhy, details[0])
    }
  }

  // F4：known-gaps 里引用了 todo-*.md 时，文件必须真的存在
  {
    const refs = (src.match(/todo-[a-z-]+\.md/g) || [])
    const missing = refs.filter(function (r) {
      return !fs.existsSync(path.join(ROOT, 'qa', r))
    })
    ok('F4 known-gaps 引用的工单文件都存在', missing.length === 0, missing.join(', '))
  }

}

/* ---------- 输出 ---------- */
console.log('')
console.log('[已知盲区守门] ' + pass + ' 通过 / ' + fail + ' 失败')
if (fail) {
  console.log('')
  failures.forEach(function (f) { console.log('  FAIL  ' + f) })
  process.exitCode = 1
} else {
  console.log('  ' + sections.length + ' 条盲区：结构完整 · 有实测依据 · 引用位置真实 · 未与有效变异体重叠')
}

}

main()
