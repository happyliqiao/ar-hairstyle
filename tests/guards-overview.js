/**
 * 守门总览一致性（guards-overview）
 *
 * `qa/guards-overview.md` 是"会变红的自动检查"的清单，用来避免重复造轮子
 * （第 62 轮就因为没先查，差点写了两份重复的守门）。
 *
 * 这份文档最怕两件事：
 *   1) **腐烂** —— 新加了守门却没写进总览，后来的人还是不知道；
 *   2) **注水** —— 把不是守门的东西（调试工具）也列成"守门"。
 *
 * 所以这里守：文档里提到的每个 .js 都真实存在；标注为"会变红"的确实有退出码；
 * 且**所有带退出码的审计/守门类套件都必须在总览里出现**。
 */
const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '..')
const OVERVIEW = path.join(ROOT, 'qa', 'guards-overview.md')

let pass = 0
let fail = 0
const failures = []
function ok(name, cond, extra) {
  if (cond) pass++
  else { fail++; failures.push(name + (extra ? '  -> ' + extra : '')) }
}

function main() {
if (!fs.existsSync(OVERVIEW)) {
  console.log('[守门总览] 0 通过 / 1 失败')
  console.log('  FAIL  A0 总览文件存在')
  process.exitCode = 1
  return
}

const doc = fs.readFileSync(OVERVIEW, 'utf8')

/* ---------- 收集文档里提到的套件名 ---------- */
const mentioned = []
const re = /`([a-z0-9-]+\.js)`/g
let m
while ((m = re.exec(doc)) !== null) {
  if (mentioned.indexOf(m[1]) < 0) mentioned.push(m[1])
}
ok('A1 总览里提到了套件', mentioned.length >= 10, 'count=' + mentioned.length)

/* ---------- 提到的文件都必须真实存在 ---------- */
{
  const missing = mentioned.filter(function (f) { return !fs.existsSync(path.join(ROOT, 'tests', f)) })
  ok('A2 总览提到的套件文件都存在', missing.length === 0, missing.join(', '))
}

/* ---------- 标注"会变红"的必须有退出码 ---------- */
{
  // 总览正文里写明"会变红"的那张表；这里反过来验证：
  // 凡是被列在第一张表（守门表）里的，必须有 process.exitCode
  const guardTable = doc.split('## 一共')[1] || ''
  const guardTableBody = guardTable.split('## ')[0]
  const inTable = []
  const re2 = /`([a-z0-9-]+\.js)`/g
  while ((m = re2.exec(guardTableBody)) !== null) inTable.push(m[1])

  const noExit = inTable.filter(function (f) {
    const abs = path.join(ROOT, 'tests', f)
    if (!fs.existsSync(abs)) return false
    return !/process\.exitCode|process\.exit\(/.test(fs.readFileSync(abs, 'utf8'))
  })
  ok('B1 守门表里列的套件都必须有退出码', noExit.length === 0, noExit.join(', '))
}

/* ---------- 带退出码的审计类套件都必须在总览里 ---------- */
{
  // 只检查"名字像审计/守门"的那一批，普通功能测试不要求
  const AUDIT_RE = /(audit|hygiene|cleanup|exports|timing|consistency|-check|guard|ledger|gaps)/i
  const files = fs.readdirSync(path.join(ROOT, 'tests')).filter(function (f) { return /\.js$/.test(f) })
  const notListed = []
  files.forEach(function (f) {
    if (!AUDIT_RE.test(f)) return
    if (/^(assert-quality|assert-guard-selftest|render-check|nav-guard|fit-check|swipe-guard-check)\.js$/.test(f)) return
    const abs = path.join(ROOT, 'tests', f)
    const hasExit = /process\.exitCode|process\.exit\(/.test(fs.readFileSync(abs, 'utf8'))
    if (hasExit && mentioned.indexOf(f) < 0) notListed.push(f)
  })
  ok('C1 所有会变红的审计类套件都写进了总览（防止新守门被漏记）',
    notListed.length === 0, notListed.join(', '))
}

console.log('')
console.log('[守门总览] ' + pass + ' 通过 / ' + fail + ' 失败')
if (fail) {
  console.log('')
  failures.forEach(function (f) { console.log('  FAIL  ' + f) })
  process.exitCode = 1
} else {
  console.log('  总览提到 ' + mentioned.length + ' 个套件，全部存在且标注准确')
}

}

main()