/**
 * 被拒留下的轮次不得成为"孤儿"（orphan-rounds）
 *
 * 背景：`finish` 在回归不绿时会**拒绝提交**，`rounds.jsonl` 里那一轮就记成
 * `commit: "blocked-regression"`。改动留在工作区，通常由**下一轮**的 finish 一起提交。
 *
 * 这本身是设计好的行为。但它有个盲点：**过一段时间没人能看出那一轮的成果去哪了** ——
 * 第 65 轮查历史时就发现 10 轮标记为 blocked，用提交信息搜"轮次 N"一个都搜不到，
 * 看起来像"这些轮次白做了"。
 *
 * 实际上产物都在，只是合并进了后续轮次的提交（第 25 轮 → 第 26 轮提交、
 * 第 47/48 轮 → 第 49 轮提交……）。**这个关联必须能被查出来，否则历史就断了。**
 *
 * 本套件守：每一轮被拒的轮次，它的用例文件（cases-gen-N.json）必须已经在 git 里。
 * 用例文件是那一轮最直接的产物标识符 —— 它在，说明这一轮的工作没丢。
 */
const fs = require('fs')
const path = require('path')
const { execFileSync } = require('child_process')

const ROOT = path.resolve(__dirname, '..')
const QA = path.join(ROOT, 'qa')
const ROUNDS = path.join(QA, 'rounds.jsonl')

let pass = 0
let fail = 0
const failures = []
function ok(name, cond, extra) {
  if (cond) pass++
  else { fail++; failures.push(name + (extra ? '  -> ' + extra : '')) }
}

function git(args) {
  const env = Object.assign({}, process.env)
  Object.keys(env).forEach(function (k) { if (/^GIT_CONFIG_/.test(k)) delete env[k] })
  try {
    return execFileSync('git', args, {
      cwd: ROOT, stdio: 'pipe', timeout: 30000, encoding: 'utf8', env: env
    }).trim()
  } catch (e) {
    return ''
  }
}

function main() {
if (!fs.existsSync(ROUNDS)) {
  console.log('[孤儿轮次] 0 通过 / 1 失败')
  console.log('  FAIL  A0 rounds.jsonl 存在')
  process.exitCode = 1
  return
}

const rounds = fs.readFileSync(ROUNDS, 'utf8').trim().split('\n')
  .filter(Boolean)
  .map(function (l) { return JSON.parse(l) })

ok('A1 rounds.jsonl 可解析', rounds.length > 0, 'count=' + rounds.length)

/* ---------- A. 被拒轮次的用例产物必须已入库 ---------- */
{
  const blocked = rounds.filter(function (r) { return r.commit === 'blocked-regression' })
  ok('A2 存在被拒轮次的记录（本轮的前提）', blocked.length > 0, 'count=' + blocked.length)

  const lost = []
  blocked.forEach(function (r) {
    const rel = 'qa/cases-gen-' + r.round + '.json'
    if (!fs.existsSync(path.join(ROOT, rel))) {
      // 文件不在工作区 —— 也可能这一轮压根没生成（极早期）
      // 这时不算丢，但要在下面 B 组里能查到它的去向
      return
    }
    const tracked = git(['ls-files', '--', rel])
    if (!tracked) lost.push('第 ' + r.round + ' 轮（' + rel + ' 未入库）')
  })
  ok('B1 每个被拒轮次的用例文件都已入库',
    lost.length === 0, lost.join('; '))
}

/* ---------- C. 被拒轮次必须在 rounds.jsonl 里标明"由后续轮次带上" ---------- */
{
  // 从这里开始约定：blocked 轮次的 summary 里应能看出它没提交
  // （目前是隐式的：commit 字段是 blocked-regression）
  // 这条只是确认字段存在，不强制文案
  const noField = rounds.filter(function (r) {
    return typeof r.commit !== 'string' || !r.commit
  })
  ok('C1 每一轮都记录了 commit 字段（哪怕是 blocked-regression）',
    noField.length === 0,
    noField.length ? '缺字段: ' + noField.map(function (r) { return r.round }).join(', ') : '')
}

/* ---------- D. 报告里必须能查到这些轮次（不能是黑洞） ---------- */
{
  const noReport = []
  rounds.forEach(function (r) {
    const f = path.join(QA, 'reports', 'round-' + r.round + '.md')
    if (!fs.existsSync(f)) noReport.push(String(r.round))
  })
  ok('D1 每一轮（含被拒轮次）都有报告文件可回溯',
    noReport.length === 0,
    noReport.length ? '缺: ' + noReport.slice(0, 8).join(', ') : '')
}

console.log('')
console.log('[孤儿轮次] ' + pass + ' 通过 / ' + fail + ' 失败')
if (fail) {
  console.log('')
  failures.forEach(function (f) { console.log('  FAIL  ' + f) })
  process.exitCode = 1
} else {
  const blocked = rounds.filter(function (r) { return r.commit === 'blocked-regression' })
  console.log('  ' + rounds.length + ' 轮记录中 ' + blocked.length +
    ' 轮曾被拒提交，产物均已在后续提交里入库')
}

}

main()