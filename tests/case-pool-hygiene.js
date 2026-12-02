/**
 * 用例池卫生守门（case-pool-hygiene）
 *
 * 每轮 QA 都会往 `qa/cases-gen-N.json` 追加 12 条用例。追加本身没问题，
 * 但**模板化的收尾条目会被反复追加**——比如「本轮只改测试代码不动业务」，
 * 第 13~24 轮一口气加了 9 条，内容一模一样。
 *
 * 后果有两个，都不显眼但都会累积：
 *   1. 执行器按池子切片，每轮 100 条里塞进越来越多重复项，**真实覆盖率被稀释**；
 *   2. 池子看着越来越大（349 条），让人误以为覆盖面在增长。
 *
 * 第 25 轮清了一次（删掉 21 条重复），本套件负责**让它不会再发生**。
 */
const fs = require('fs')
const path = require('path')

const QA = path.resolve(__dirname, '..', 'qa')

let pass = 0
let fail = 0
const failures = []

function ok(name, cond, extra) {
  if (cond) pass++
  else { fail++; failures.push(name + (extra ? '  -> ' + extra : '')) }
}

/** 收集全部用例（基础池 + 每轮新增） */
function loadAll() {
  const out = []
  const bank = JSON.parse(fs.readFileSync(path.join(QA, 'case-bank.json'), 'utf8'))
  ;(bank.cases || []).forEach(function (c) { if (c) out.push({ src: 'case-bank.json', c: c }) })

  fs.readdirSync(QA).filter(function (f) { return /^cases-gen-\d+\.json$/.test(f) })
    .sort(function (a, b) { return parseInt(a.match(/\d+/)[0], 10) - parseInt(b.match(/\d+/)[0], 10) })
    .forEach(function (f) {
      try {
        const j = JSON.parse(fs.readFileSync(path.join(QA, f), 'utf8'))
        ;(j.cases || []).forEach(function (c) { if (c) out.push({ src: f, c: c }) })
      } catch (e) { /* 单个文件坏掉不阻塞 */ }
    })
  return out
}

const all = loadAll()

/* ---------- A. 池子本身 ---------- */
ok('A1 用例池非空且规模合理', all.length >= 100, 'count=' + all.length)

/* ---------- B. 禁止重复标题 ---------- */
//
// 同一件事写两遍就是浪费切片名额。真要细化就改标题让它**可区分**
// （比如带上不同的边界条件），而不是原样复制。
{
  const byTitle = {}
  all.forEach(function (x) {
    if (!byTitle[x.c.title]) byTitle[x.c.title] = []
    byTitle[x.c.title].push(x.src + '/' + x.c.id)
  })
  const dups = Object.keys(byTitle).filter(function (t) { return byTitle[t].length > 1 })
  ok('B1 用例标题不得重复（重复项会稀释每轮切片）',
    dups.length === 0,
    dups.slice(0, 5).map(function (t) { return '「' + t + '」×' + byTitle[t].length + '(' + byTitle[t][0] + '…)' }).join('; ') +
    (dups.length > 5 ? ' …共 ' + dups.length + ' 组' : ''))
}

/* ---------- C. 禁止重复 id ---------- */
{
  const byId = {}
  all.forEach(function (x) { byId[x.c.id] = (byId[x.c.id] || []).concat([x.src]) })
  const dups = Object.keys(byId).filter(function (i) { return byId[i].length > 1 })
  ok('C1 用例 id 全局唯一', dups.length === 0, dups.slice(0, 5).join(', '))
}

/* ---------- D. 每条用例必须有完整字段 ---------- */
{
  const bad = all.filter(function (x) {
    const c = x.c
    return !c.id || !c.dim || !c.kind || !c.title || !c.check
  })
  ok('D1 每条用例都有 id/dim/kind/title/check', bad.length === 0,
    bad.slice(0, 4).map(function (x) { return x.src + '/' + (x.c.id || '?') }).join(', '))
}

/* ---------- E. 维度取值必须合法 ---------- */
{
  const VALID_DIM = ['core', 'ux', 'perf', 'ui', 'detail']
  const VALID_KIND = ['static', 'unit', 'dynamic', 'manual']
  const badDim = all.filter(function (x) { return VALID_DIM.indexOf(x.c.dim) < 0 })
  const badKind = all.filter(function (x) { return VALID_KIND.indexOf(x.c.kind) < 0 })
  ok('E1 dim 只能是 core/ux/perf/ui/detail', badDim.length === 0, badDim.slice(0, 4).map(function (x) { return x.c.id }).join(','))
  ok('E2 kind 只能是 static/unit/dynamic/manual', badKind.length === 0, badKind.slice(0, 4).map(function (x) { return x.c.id }).join(','))
}

/* ---------- F. 每轮新增文件的 id 前缀必须与文件名一致 ---------- */
//
// GEN-N-xx 应该只在 cases-gen-N.json 里。放错文件时，那个 N 就没人能对上账。
{
  const bad = []
  all.forEach(function (x) {
    const m = x.src.match(/^cases-gen-(\d+)\.json$/)
    if (!m) return
    const idm = x.c.id.match(/^GEN-(\d+)-/)
    if (idm && idm[1] !== m[1]) bad.push(x.src + ' 里的 ' + x.c.id)
  })
  ok('F1 GEN-N 用例必须放在 cases-gen-N.json', bad.length === 0, bad.slice(0, 5).join(', '))
}

/* ---------- G. 维度分布不得失衡 ---------- */
//
// 第 26 轮发现：detail 维度的用例涨到 150 条（44%），core 只有 40 条（12%）。
// 原因是近十几轮新增用例几乎都在写 detail（"变异点找错了""守门怎么改"），
// 而每轮切片是按池子顺序取的 —— 池子越偏 detail，切片越被 detail 占满
// （第 26 轮切片 detail 占 51/100）。
//
// 后果很隐蔽：**核心流程（会走通、会崩、会丢数据的那部分）的覆盖被稀释**，
// 而池子总数还在涨，看起来"越测越多"。
//
// 这条守门不看绝对条数（那是每轮自己决定的），只看**两大类的比例**：
// core + ux（用户实际怎么用）不应少于 detail + perf（细节与性能）。
{
  const dims = {}
  all.forEach(function (x) { dims[x.c.dim] = (dims[x.c.dim] || 0) + 1 })
  const coreUx = (dims.core || 0) + (dims.ux || 0)
  const detailPerf = (dims.detail || 0) + (dims.perf || 0)

  ok('G1 core+ux 不少于 detail+perf 的 60%（核心流程覆盖不得被研判类稀释）',
    coreUx >= detailPerf * 0.6,
    'core+ux=' + coreUx + ' detail+perf=' + detailPerf +
    '（' + (coreUx / Math.max(1, detailPerf) * 100).toFixed(0) + '%，下限 60%）')

  ok('G2 五个维度都不得为空', ['core', 'ux', 'perf', 'ui', 'detail'].every(function (d) { return dims[d] > 0 }),
    JSON.stringify(dims))
}
console.log('')
console.log('[用例池卫生守门] ' + pass + ' 通过 / ' + fail + ' 失败')
if (fail) {
  console.log('')
  failures.forEach(function (f) { console.log('  FAIL  ' + f) })
  process.exitCode = 1
} else {
  const dims = {}
  all.forEach(function (x) { dims[x.c.dim] = (dims[x.c.dim] || 0) + 1 })
  console.log('  ' + all.length + ' 条用例 · 无重复标题/ID · 字段完整 · 维度合法 · 前缀对齐')
  console.log('  维度分布：' + Object.keys(dims).map(function (d) { return d + '=' + dims[d] }).join(' / '))
}
