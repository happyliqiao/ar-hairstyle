/**
 * 轮次报告完整性（report-index）
 *
 * 每轮 QA 都要写 `qa/reports/round-N.md`。但这是**人工动作**，
 * 漏掉不会有人发现 —— 第 64 轮才发现 63 轮里**有 9 轮没留报告**
 * （25、28~33、46、53），而它们在 `qa/rounds.jsonl` 里明明有记录。
 *
 * 报告的价值在于"事后能查当时为什么这么改"。缺一轮就少一段历史，
 * 而且越拖越补不回来（当时的数据早就没了）。
 *
 * 797 本套件守：rounds.jsonl 里记录过的每一轮，都必须有对应的报告文件，
 * 并且有总索引 `qa/reports/index.md` 链到它。
 */
const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '..')
const QA = path.join(ROOT, 'qa')
const REPORTS = path.join(QA, 'reports')
const ROUNDS = path.join(QA, 'rounds.jsonl')
const INDEX = path.join(REPORTS, 'index.md')

let pass = 0
let fail = 0
const failures = []
function ok(name, cond, extra) {
  if (cond) pass++
  else { fail++; failures.push(name + (extra ? '  -> ' + extra : '')) }
}

function main() {
if (!fs.existsSync(ROUNDS)) {
  console.log('[轮次报告完整性] 0 通过 / 1 失败')
  console.log('  FAIL  A0 rounds.jsonl 存在')
  process.exitCode = 1
  return
}

const rounds = fs.readFileSync(ROUNDS, 'utf8').trim().split('\n')
  .filter(Boolean)
  .map(function (l) { return JSON.parse(l) })

ok('A1 rounds.jsonl 可解析', rounds.length > 0, 'count=' + rounds.length)

/* ---------- B. 每一轮都必须有报告文件 ---------- */
{
  const missing = []
  rounds.forEach(function (r) {
    const f = path.join(REPORTS, 'round-' + r.round + '.md')
    if (!fs.existsSync(f)) missing.push(String(r.round))
  })
  ok('B1 rounds.jsonl 里记录过的每一轮都有报告文件',
    missing.length === 0,
    missing.length ? '缺: ' + missing.slice(0, 10).join(', ') + (missing.length > 10 ? ' …共 ' + missing.length + ' 轮' : '') : '')
}

/* ---------- C. 总索引存在且链到每一轮 ---------- */
{
  ok('C1 总索引 index.md 存在', fs.existsSync(INDEX), 'qa/reports/index.md')
  if (fs.existsSync(INDEX)) {
    const idx = fs.readFileSync(INDEX, 'utf8')
    const notLinked = []
    rounds.forEach(function (r) {
      if (idx.indexOf('round-' + r.round + '.md') < 0) notLinked.push(String(r.round))
    })
    ok('C2 总索引链到了每一轮报告',
      notLinked.length === 0,
      notLinked.length ? '未链接: ' + notLinked.slice(0, 10).join(', ') : '')
  }
}

/* ---------- D. 报告文件不得是空壳 ---------- */
{
  const tooSmall = []
  rounds.forEach(function (r) {
    const f = path.join(REPORTS, 'round-' + r.round + '.md')
    if (!fs.existsSync(f)) return
    const body = fs.readFileSync(f, 'utf8').trim()
    // "补记型"报告也是合法的，但必须至少包含摘要与实际记录
    if (body.length < 60) tooSmall.push(String(r.round))
  })
  ok('D1 每份报告都有实际内容（不是空文件）',
    tooSmall.length === 0, tooSmall.join(', '))
}

console.log('')
console.log('[轮次报告完整性] ' + pass + ' 通过 / ' + fail + ' 失败')
if (fail) {
  console.log('')
  failures.forEach(function (f) { console.log('  FAIL  ' + f) })
  process.exitCode = 1
} else {
  console.log('  ' + rounds.length + ' 轮全部有报告，索引完整')
}

}

main()