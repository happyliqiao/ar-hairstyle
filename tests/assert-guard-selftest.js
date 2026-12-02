/**
 * 崩溃注入探针（可重复运行，建议每轮都跑）
 *
 * 目的：验证 `assert-quality` 的守门**不会把「套件崩溃」当成「断言变红」**。
 *
 * 为什么需要它：守门的判据是"目标套件退出码非 0 = 变异被抓"，
 * 而套件自己崩溃（ReferenceError、语法错误、桩崩了）退出码同样非 0。
 * 一旦判据写错，一条本来就崩的套件会让**所有**变异体都显示"变红"——
 * 守门看着全绿，实际上一个都没真正检验（第 12 轮就实打实地踩到过）。
 *
 * 本探针做三件事：
 *   1. 往目标套件注入「未定义变量」→ 必须被判为**崩溃**，不能算变红；
 *   2. 注入「故意写错的断言」→ 必须被判为**变红**；
 *   3. 恢复后必须**全绿**。
 *
 * 用法：node tests/assert-guard-selftest.js
 * 注意：探针会临时改写 tests/capture-reset.js，跑完必还原（finally 里写回）。
 */
const fs = require('fs')
const path = require('path')
const { execFileSync } = require('child_process')

const ROOT = path.resolve(__dirname, '..')
const TARGET = path.join(ROOT, 'tests', 'capture-reset.js')

let pass = 0
let fail = 0
const failures = []

function ok(name, cond, extra) {
  if (cond) pass++
  else { fail++; failures.push(name + (extra ? '  -> ' + extra : '')) }
}

/** 与 assert-quality.js 保持一致的判定：崩溃只认 stderr 的 Error + at 栈 */
function judge(stdout, stderr) {
  const s2 = String(stderr || '')
  const isCrash = /Error: /.test(s2) && /^\s+at /m.test(s2)
  return isCrash
}

function runSuite(relPath) {
  try {
    const out = execFileSync(process.execPath, [path.join(ROOT, '' + relPath)], {
      cwd: ROOT, encoding: 'utf8', stdio: 'pipe', timeout: 60000
    })
    return { ok: true, stdout: out, stderr: '' }
  } catch (e) {
    return { ok: false, stdout: String(e.stdout || ''), stderr: String(e.stderr || '') }
  }
}

const original = fs.readFileSync(TARGET, 'utf8')
const marker = "console.log('\\n[B] 快门不会永久锁死')"

try {
  // 1) 崩溃注入
  if (original.indexOf(marker) < 0) {
    ok('S0 探针锚点存在', false, '找不到 ' + marker.slice(0, 30))
  } else {
    fs.writeFileSync(TARGET, original.replace(marker, 'console.log(noSuchVarInjected)\n' + marker))
    const crashed = runSuite('tests/capture-reset.js')
    ok('S1 注入未定义变量后套件确实崩溃', crashed.ok === false, 'exit ok=' + crashed.ok)
    ok('S2 崩溃被判为「崩溃」而不是「断言变红」',
      crashed.ok === false && judge(crashed.stdout, crashed.stderr) === true,
      'judge=' + judge(crashed.stdout, crashed.stderr))

    // 2) 断言失败注入（把期望值改成不可能的）
    fs.writeFileSync(TARGET, original.replace("dogMs === '20000'", "dogMs === '99999'"))
    const failed = runSuite('tests/capture-reset.js')
    ok('S3 注入错误断言后套件变红', failed.ok === false)
    ok('S4 断言失败被判为「变红」而不是「崩溃」',
      failed.ok === false && judge(failed.stdout, failed.stderr) === false,
      'judge=' + judge(failed.stdout, failed.stderr))
  }
} finally {
  fs.writeFileSync(TARGET, original)   // 无论如何都还原
}

// 3) 恢复后必须全绿
{
  const restored = runSuite('tests/capture-reset.js')
  ok('S5 探针结束后套件恢复全绿', restored.ok === true,
    (restored.stderr || restored.stdout).split('\n').slice(-3).join(' ').slice(0, 80))
}

/* ---------- 输出 ---------- */
console.log('')
console.log('[守门自检] ' + pass + ' 通过 / ' + fail + ' 失败')
if (fail) {
  console.log('')
  failures.forEach(function (f) { console.log('  FAIL  ' + f) })
  process.exitCode = 1
} else {
  console.log('  崩溃可识别 · 断言失败可识别 · 探针不留痕')
}
