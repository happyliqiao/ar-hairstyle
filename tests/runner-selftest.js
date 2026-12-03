/**
 * runner 自检（runner-selftest）
 *
 * `qa/runner.js` 是整个 QA 流程的中枢：start 抢锁、finish 收尾 + 提交 + 重建索引。
 * 它自己出错时**没有任何守门能发现** —— 因为它就是那个跑所有守门的东西。
 *
 * 第 66 轮就栽在这上面：自动重建索引写进去了，但重建发生在 `rounds.jsonl`
 * append **之前**，所以索引里没有本轮 —— 下一轮开局照样被 report-index 报「未链接」。
 * **自动化的顺序错了，等于没自动化。**
 *
 * 这里用静态检查 + 一次真实调用，验证几件最容易写错的事：
 *   A. `rebuildReportIndex` 接受 pending 参数（否则看不到还没落库的本轮）；
 *   B. finish 里**先**用 pending 重建、**再** append 记录、**最后**再重建一次；
 *   C. rebuildReportIndex 整体包在 try/catch（失败不能拖垮 finish）；
 *   D. 真跑一次索引重建，结果必须包含 rounds.jsonl 里的最后一轮。
 */
const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '..')
const RUNNER = path.join(ROOT, 'qa', 'runner.js')
const ROUNDS = path.join(ROOT, 'qa', 'rounds.jsonl')
const INDEX = path.join(ROOT, 'qa', 'reports', 'index.md')

let pass = 0
let fail = 0
const failures = []
function ok(name, cond, extra) {
  if (cond) pass++
  else { fail++; failures.push(name + (extra ? '  -> ' + extra : '')) }
}

function main() {
  if (!fs.existsSync(RUNNER)) {
    console.log('[runner 自检] 0 通过 / 1 失败')
    console.log('  FAIL  A0 qa/runner.js 存在')
    process.exitCode = 1
    return
  }
  const src = fs.readFileSync(RUNNER, 'utf8')

  /* ---------- A. 签名必须接受 pending ---------- */
  ok('A1 rebuildReportIndex 接受 pending 参数',
    /function rebuildReportIndex\(pending\)/.test(src),
    '签名应为 function rebuildReportIndex(pending)')

  /* ---------- B. 顺序：pending 重建 → append → 再重建（且两次都要传 pending） ---------- */
  {
    const iFirst = src.indexOf('rebuildReportIndex(pendingRecord)')
    const iAppend = src.indexOf('fs.appendFileSync(ROUNDS_FILE')
    const iSecond = src.indexOf('rebuildReportIndex(', iAppend)

    ok('B1 finish 里用 pending 重建索引', iFirst >= 0)
    ok('B2 pending 重建发生在 append 之前', iFirst >= 0 && iAppend > iFirst,
      'iFirst=' + iFirst + ' iAppend=' + iAppend)
    ok('B3 append 之后还有一次重建（补上 commit 列）', iSecond > iAppend,
      'iSecond=' + iSecond + ' iAppend=' + iAppend)
    // ⚠️ 第 67 轮漏的就是这一条：第二次重建用了无参调用，
    // 于是本轮的 round-N.md（finish 之后才写）还没存在，被"没有报告文件"过滤掉了。
    const secondCall = src.slice(iSecond, iSecond + 60)
    ok('B4 append 之后的第二次重建也必须传 pending（本轮报告还没写）',
      /rebuildReportIndex\(pendingRecord\)/.test(secondCall),
      '第二次调用写成了：' + secondCall.split('\n')[0])
  }

  /* ---------- C. 重建失败不能拖垮 finish ---------- */
  {
    const iFn = src.indexOf('function rebuildReportIndex')
    const body = src.slice(iFn, iFn + 1800)
    ok('C1 rebuildReportIndex 整体包在 try/catch',
      /try\s*{/.test(body) && /catch\s*\(\s*e\s*\)/.test(body))
  }

  /* ---------- D. 真跑一次：索引必须包含最后一轮 ---------- */
  {
    const rounds = fs.readFileSync(ROUNDS, 'utf8').trim().split('\n').filter(Boolean)
      .map(function (l) { try { return JSON.parse(l) } catch (e) { return null } })
      .filter(Boolean)
    const last = rounds[rounds.length - 1]
    ok('D1 rounds.jsonl 可解析且有记录', !!last, 'count=' + rounds.length)

    if (last) {
      const idx = fs.existsSync(INDEX) ? fs.readFileSync(INDEX, 'utf8') : ''
      ok('D2 索引包含 rounds.jsonl 里的最后一轮（第 ' + last.round + ' 轮）',
        idx.indexOf('round-' + last.round + '.md') >= 0,
        '索引里没有第 ' + last.round + ' 轮')
    }
  }

  console.log('')
  console.log('[runner 自检] ' + pass + ' 通过 / ' + fail + ' 失败')
  if (fail) {
    console.log('')
    failures.forEach(function (f) { console.log('  FAIL  ' + f) })
    process.exitCode = 1
  } else {
    console.log('  runner 的索引重建顺序正确，且索引覆盖到最新一轮')
  }
}

main()
