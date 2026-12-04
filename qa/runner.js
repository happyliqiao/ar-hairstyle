#!/usr/bin/env node
/**
 * qa/runner.js — 定时测试任务的执行器
 *
 * 职责只有一个：**互斥 + 地位记录 + 切片**。
 * 真正的「以测试用户身份想用例 / 跑 / 改」由每一轮接手的 agent 完成
 * （提示词见 qa/PROMPT.md）。执行器本身是确定性的、可被任何进程调用。
 *
 * 用法（在仓库根目录 D:\liqiaowork\ai_hair\ar-hairstyle 下执行）：
 *
 *   node qa/runner.js start           尝试开一轮（不应开则退出码 7 = SKIP）
 *   node qa/runner.js status          查看锁、仓库最近文件变更与最近几轮概况
 *   node qa/runner.js finish --summary "..." [--fixed "..."] [--no-commit|--skip-verify]
 *   node qa/runner.js regression      跑仓库自带 tests/all.js（约 20 秒）
 *   node qa/runner.js run             兼容别名，等同 start
 *
 * 锁与静默期（两道保护，任一条成立都 SKIP）：
 *   1. 锁：qa/.state/lock.json { owner, pid, round, startedAt }
 *      - 持锁进程**确实活着**（Windows 上用 tasklist 复核，不信 process.kill）且未过期 → 有人真在跑；
 *      - 进程已退出或超过 STALE_MS → 接管。
 *   2. 静默期：持锁进程虽然没了，但仓库里 pages/utils/components/tests 的文件
 *      在最近静默期（默认 90 秒，可用 --quiet-seconds N 或环境变量 QA_QUIET_SECONDS 调整）内还被改过 → 上一轮在收尾。
 * 退出码：0 = 开轮成功；7 = SKIP（有人跑或在静默期）；其余 = 参数/IO 错误。
 */
'use strict'

const fs = require('fs')
const path = require('path')
const { execFileSync, spawnSync } = require('child_process')

const QA_DIR = __dirname
// qa/ 已并入仓库根目录（ar-hairstyle/qa），因此被测仓库就是 qa 的上一级。
// 这里做一层兼容：万一有人把 qa/ 单独拷到别处，仍按「上一级目录里是否有 app.json」判断。
const REPO_DIR = fs.existsSync(path.join(QA_DIR, '..', 'app.json'))
  ? path.join(QA_DIR, '..')
  : path.join(QA_DIR, '..', 'ar-hairstyle')
const STATE_DIR = path.join(QA_DIR, '.state')
const LOCK_FILE = path.join(STATE_DIR, 'lock.json')
const ROUNDS_FILE = path.join(QA_DIR, 'rounds.jsonl')
const CASE_BANK = path.join(QA_DIR, 'case-bank.json')
const CASES_PER_ROUND = 100

const SKIP_EXIT = 7
const STALE_MS = 15 * 60 * 1000 // 超过 15 分钟仍持锁视为僵尸

function nowIso() {
  return new Date().toISOString()
}

function ensureStateDir() {
  fs.mkdirSync(STATE_DIR, { recursive: true })
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch (e) {
    return fallback
  }
}

function pidAlive(pid) {
  if (!pid || !Number.isInteger(pid)) return false
  try {
    process.kill(pid, 0)
  } catch (e) {
    // EPERM：进程存在但没权限；ESRCH / EINVAL：不存在
    if (e.code !== 'EPERM') return false
  }
  // ⚠️ Windows 上 process.kill(pid, 0) 对**已退出的 PID** 也可能成功（PID 仍可被
  // 复用/残留），于是「锁的持有进程其实已经死了」会被判成活着的，
  // 后一轮永远 SKIP —— 任务就此停摆。所以再用 tasklist 交叉验证一次。
  // 注意 tasklist 在中文 Windows 上输出的是 GBK（"没有运行的任务..."），
  // 按 UTF-8 解码会变成乱码，所以判定**不能**依赖那句提示语的文本，
  // 而是以「输出里是否出现该 PID」为准：tasklist 每一行都以 PID 开头。
  if (process.platform === 'win32') {
    const r = spawnSync('tasklist', ['/FI', 'PID eq ' + pid, '/NH'], {
      encoding: 'buffer', timeout: 8000, windowsHide: true
    })
    const out = r && r.stdout ? r.stdout.toString('latin1') : ''
    // ⚠️ 不能用带 ^ 的多行锚点匹配「PID 在行首」：tasklist 每行是
    // "node.exe  10832 Console ..."，PID 前面隔着进程名前导的空白 + 名字本身，
    // 不在行首；用 `^\s*PID` 会永远匹配不到，把活进程判成死的。
    // 用「空白 + PID + 空白」即可，PID 是独立的数字列，不会和别的数字粘连。
    return new RegExp('\\s' + pid + '\\s').test(out)
  }
  return true
}

/**
 * 仓库最近一次文件写入距今多少毫秒（排除 qa/ 自己的状态目录和 .git）。
 * 用于「上一轮刚退出、但还在收尾写文件」这种空档期：锁已经不是 fresh，
 * 可文件还在动 —— 这时候开新轮就会和上一轮的收尾互相覆盖。
 * @returns {{ms:number, file:string}}
 */
function repoLastWriteAge() {
  const targets = ['pages', 'utils', 'components', 'tests']
  let newest = 0
  let file = ''
  const walk = function (dir, depth) {
    if (depth > 6) return
    let entries = []
    try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch (e) { return }
    entries.forEach(function (d) {
      if (d.name === '.git' || d.name === 'node_modules' || d.name === 'qa') return
      const p = path.join(dir, d.name)
      if (d.isDirectory()) { walk(p, depth + 1); return }
      try {
        const m = fs.statSync(p).mtimeMs
        if (m > newest) { newest = m; file = p }
      } catch (e) { /* 文件正在被删/占用，忽略 */ }
    })
  }
  targets.forEach(function (t) { const p = path.join(REPO_DIR, t); if (fs.existsSync(p)) walk(p, 0) })
  try {
    const m = fs.statSync(path.join(REPO_DIR, 'app.json')).mtimeMs
    if (m > newest) { newest = m; file = 'app.json' }
  } catch (e) { /* 没有 app.json 就算了 */ }
  if (!newest) return { ms: Infinity, file: '' }
  return { ms: Date.now() - newest, file: path.relative(REPO_DIR, file) }
}

/** 只有「刚改完文件」的静默期才拦新轮；超过这个时长说明上一轮确实收尾完了 */
const QUIET_DEFAULT_MS = 90 * 1000

/** 静默期可调：QA_QUIET_SECONDS 环境变量，或 start --quiet-seconds N（0 = 关闭） */
function parseQuietSeconds(args) {
  const fromArgs = args && readFlagIdx(args, 'quiet-seconds')
  const fromEnv = process.env.QA_QUIET_SECONDS
  const raw = fromArgs !== '' ? fromArgs : fromEnv
  if (raw === undefined || raw === null || raw === '') return QUIET_DEFAULT_MS
  const n = Number(raw)
  if (!isFinite(n) || n < 0) return QUIET_DEFAULT_MS
  return n * 1000
}

function readLock() {
  return readJson(LOCK_FILE, null)
}

/**
 * 锁是否仍然有效
 * @returns {{alive:boolean, fresh:boolean, busy:boolean, recentMs:number, recentFile:string, lock:object|null}}
 *   busy = 持锁进程活着 **且** 锁未过期 —— 只有它才该让新一轮 SKIP。
 *   进程已死但仓库文件还在动（上一轮收尾中）时另走「静默期保护」，
 *   不在这里判 busy，避免把「锁过期但文件还在坑里」说成真任务在跑。
 */
function lockState() {
  const lock = readLock()
  if (!lock) return { alive: false, fresh: false, busy: false, recentMs: Infinity, recentFile: '', lock: null }
  const age = Date.now() - new Date(lock.startedAt || 0).getTime()
  const fresh = Number.isFinite(age) && age >= 0 && age < STALE_MS
  // 同一进程重入也算占用；跨进程时看 PID 是否还活着
  const alive = (lock.pid === process.pid) || pidAlive(lock.pid)
  return { alive, fresh, busy: alive && fresh, lock }
}

function rounds() {
  try {
    const txt = fs.readFileSync(ROUNDS_FILE, 'utf8').trim()
    if (!txt) return []
    return txt.split('\n').filter(Boolean).map(function (l) {
      try { return JSON.parse(l) } catch (e) { return null }
    }).filter(Boolean)
  } catch (e) {
    return []
  }
}

function loadCases() {
  const bank = readJson(CASE_BANK, null)
  if (!bank || !Array.isArray(bank.cases)) throw new Error('case-bank.json 不可读或缺少 cases 数组')
  const list = bank.cases.slice()
  // 并入每轮生成的用例（cases-gen-*.json）：优先给不重复的新鲜用例
  fs.readdirSync(QA_DIR).filter(function (f) {
    return /^cases-gen-\d+\.json$/.test(f)
  }).sort().forEach(function (f) {
    const extra = readJson(path.join(QA_DIR, f), null)
    if (extra && Array.isArray(extra.cases)) list.push.apply(list, extra.cases)
  })
  // 按 id 去重，保留先出现的
  const seen = new Set()
  const uniq = []
  list.forEach(function (c) {
    if (!c || typeof c.id !== 'string') return
    if (seen.has(c.id)) return
    seen.add(c.id)
    uniq.push(c)
  })
  return uniq
}

/** 本轮切片：从 (round-1)*100 起取 100 条，循环回绕 */
function sliceForRound(list, round, n) {
  if (!list.length) return []
  const start = ((round - 1) * n) % list.length
  const out = []
  for (let i = 0; i < n; i++) out.push(list[(start + i) % list.length])
  return out
}

function byDim(cases) {
  const out = { core: 0, ux: 0, perf: 0, ui: 0, detail: 0 }
  cases.forEach(function (c) { if (out[c.dim] !== undefined) out[c.dim]++ })
  return out
}

function start(args) {
  ensureStateDir()
  const quietMs = parseQuietSeconds(args)
  const st = lockState()
  // 保护一：持锁进程还活着、且锁未过期 → 真有一轮在跑
  if (st.busy) {
    const l = st.lock || {}
    console.log('[qa] SKIP 已有测试任务在执行：round=' + l.round +
      ' owner=' + (l.owner || l.pid) + ' startedAt=' + l.startedAt)
    process.exitCode = SKIP_EXIT
    return SKIP_EXIT
  }
  // 保护二：持锁进程已经没了，但仓库文件在最近 quietMs 内还在被改 ——
  // 上一轮的收尾（补测试、跑回归、写报告）还没落地，这时开新轮会把它的
  // 改动踩掉。等静默期过了再来。
  const recent = repoLastWriteAge()
  if (quietMs > 0 && recent.ms < quietMs) {
    console.log('[qa] SKIP 仓库文件仍在变动（' + recent.file + '，' +
      Math.round(recent.ms / 1000) + ' 秒前，静默期 ' + Math.round(quietMs / 1000) +
      ' 秒），等待上一轮收尾安静下来')
    process.exitCode = SKIP_EXIT
    return SKIP_EXIT
  }
  if (st.lock && !st.busy) {
    console.log('[qa] 旧的锁已失效（进程已退出或超过 ' + Math.round(STALE_MS / 60000) +
      ' 分钟），接管：round=' + (st.lock.round || '?'))
  }

  // 续号：不一定是「+1」，因为可能有轮次被跳过
  const prev = rounds()
  const maxRound = prev.reduce(function (m, r) { return Math.max(m, r.round || 0) }, 0)
  const round = maxRound + 1

  const avail = loadCases()
  const cases = sliceForRound(avail, round, CASES_PER_ROUND)

  const lock = {
    owner: process.env.QA_OWNER || 'dsh-timer',
    pid: process.pid,
    round: round,
    startedAt: nowIso(),
    cases: cases.length,
    lengths: byDim(cases)
  }
  fs.writeFileSync(LOCK_FILE, JSON.stringify(lock, null, 2))
  fs.writeFileSync(path.join(STATE_DIR, 'cases-' + round + '.json'), JSON.stringify({
    round: round,
    generatedFrom: avail.length,
    cases: cases
  }, null, 2))

  console.log('[qa] START round=' + round +
    ' cases=' + cases.length +
    ' dims=' + JSON.stringify(byDim(cases)) +
    ' 用例池=' + avail.length)
  console.log('QA_START round=' + round +
    ' cases=' + cases.length +
    ' lockPid=' + process.pid +
    ' sliceFile=' + path.join(STATE_DIR, 'cases-' + round + '.json'))
  return 0
}

function readFlag(args, name) {
  const i = args.indexOf('--' + name)
  return i >= 0 ? args[i + 1] : ''
}

/** 同 readFlag，但允许 --x=N / --x N 两种写法；找不到返回空串 */
function readFlagIdx(args, name) {
  const hit = args.filter(function (a) {
    return a === '--' + name || a.indexOf('--' + name + '=') === 0
  })[0]
  if (!hit) return ''
  const iEq = hit.indexOf('=')
  if (iEq >= 0) return hit.slice(iEq + 1)
  const i = args.indexOf(hit)
  return args[i + 1] || ''
}

/**
 * 每轮结束时自动 git 提交（可用 --no-commit 关闭）。
 *
 * 安全规则（宁可什么都不提交，也不提交半成品或垃圾）：
 *   1. 先跑一次回归；**回归红着绝不提交** —— 跑完一轮后不允许把红代码落进历史。
 *   2. 自动排除显而易见的临时文件（_dbg* / *.tmp / *.bak / *.orig / .DS_Store），
 *      并把它们记进 qa/.state/uzi-bad-files.json，提醒下一轮清理。
 *   3. 没有任何实质改动（git status 干净）就不提交，只报 skipped。
 *   4. 只 commit，**不 push**：推到远程需要你本人确认。
 */
const AUTO_EXCLUDE_RULE = /_dbg|_tmp|\.tmp$|\.bak$|\.orig$|\.log$|\.DS_Store$|~/i

function trimEnd(s) {
  if (typeof s !== 'string') return s
  return s.replace(/[\s\u0000-\u001f]+$/g, '')
}

/**
 * 把 git 用 C 风格引号转义过的路径还原成真路径。
 *
 * 只要路径里有非 ASCII（中文文件名很常见，比如 `docs/说明.md`），
 * `git status --porcelain` 默认就会输出成 `"docs/\350\257\264\346\230\216.md"`。
 * 如果把这个带引号、带八进制转义的字符串原样交给 `git add`，
 * 它会报 `fatal: pathspec ... did not match any files` —— 第 71、72 轮
 * 连续两次都因此 `commit=failed`，只能手动补提交。
 *
 * 注意只处理 git 真正会转义的那几个字符：`\"` `\\` 以及 `\nnn` 八进制。
 */
function unquote(p) {
  if (typeof p !== 'string') return p
  if (p.length < 2 || p.charAt(0) !== '"') return p
  const inner = p.slice(1, p.charAt(p.length - 1) === '"' ? -1 : undefined)
  // ⚠️ 关键点：八进制转义是**按 UTF-8 字节序列**来的。
  //   中文一个汉字占 3 个转义（\350\257\264 = 「说」），
  //   如果逐个 String.fromCharCode(八进制) 会得到 "è¯´" 这种乱码 ——
  //   必须先把所有字节收集起来，再用 Buffer 按 UTF-8 解码。
  let out = ''
  let bytes = []
  const flush = function () {
    if (bytes.length) {
      out += Buffer.from(bytes, 'utf8').toString('utf8')
      bytes = []
    }
  }
  for (let i = 0; i < inner.length; i++) {
    const ch = inner.charAt(i)
    if (ch === '\\') {
      const rest = inner.slice(i + 1)
      const oct = rest.match(/^[0-7]{1,3}/)
      if (oct) {
        bytes.push(parseInt(oct[0], 8))
        i += oct[0].length
        continue
      }
      const esc = rest.charAt(0)
      if (esc === '"') { flush(); out += '"'; i += 1; continue }
      if (esc === '\\') { flush(); out += '\\'; i += 1; continue }
      // 其它未知转义：原样保留
      flush(); out += ch
      continue
    }
    flush()
    out += ch
  }
  flush()
  return out
}

/**
 * 干净的 git 子进程环境。
 *
 * 父进程（Agent 运行时）会在环境变量里注入 GIT_CONFIG_COUNT / GIT_CONFIG_KEY_i /
 * GIT_CONFIG_VALUE_i 这组 git「环境配置」。自动提交用不上它们，而且一旦
 * COUNT 和 KEY 配对不上，git 会整条命令直接 fatal（unable to parse command-line
 * config），自动提交就会静默失败。所以把 GIT_CONFIG_* 全部剥掉。
 */
function gitEnv() {
  const src = process.env || {}
  const env = {}
  Object.keys(src).forEach(function (k) {
    if (/^GIT_CONFIG/i.test(k)) return
    env[k] = src[k]
  })
  return env
}

function git(args, opts) {
  const r = spawnSync('git', args, {
    cwd: REPO_DIR,
    encoding: 'utf8',
    timeout: 120000,
    shell: false,
    windowsHide: true,
    env: gitEnv()
  })
  if (!(opts && opts.ignoreErr) && r.status !== 0) {
    throw new Error('git ' + args.join(' ') + ' 失败：' + (r.stderr || r.stdout || '').trim())
  }
  // ⚠️ 只去掉末尾换行，**不能 trim()**：porcelain 每行都以「状态码 + 空格」开头，
  // 首行被 trim 掉那个前导空格后，` M path` 会变成 `M path`，再切 2 位就会
  // 把状态码 M 当成路径的一部分（变成 "M qa/runner.js"），git add 直接 pathspec 报错。
  return { status: r.status, out: (r.stdout || '').replace(/\r?\n$/, ''), err: (r.stderr || '').trim() }
}

function hasGit() {
  try {
    return git(['rev-parse', '--is-inside-work-tree'], { ignoreErr: true }).out === 'true'
  } catch (e) {
    return false
  }
}

function autoCommit(args) {
  const noExclude = args.indexOf('--no-exclude') >= 0
  const skipVerify = args.indexOf('--skip-verify') >= 0
  if (args.indexOf('--no-commit') >= 0) {
    console.log('[qa] COMMIT 本轮用 --no-commit 跳过')
    return { status: 'skipped-by-flag' }
  }
  if (!hasGit()) {
    console.log('[qa] COMMIT 跳过：仓库不是 git 工作树')
    return { status: 'skipped-no-git' }
  }

  const st = git(['status', '--porcelain'], { ignoreErr: true })
  // 标准 porcelain：`XY path`，前两位是状态码、第 3 位是空格，路径从第 3 个字符开始。
  // 兼容万一输出被剥掉前导状态码的情况：认不出 `XY ` 前缀就整行当路径，
  // 宁可认不出临时文件，也不要把正常路径截成 `a/...`。
  const segments = st.out ? st.out.split(/\r?\n|\0/).filter(Boolean) : []
  const pathOf = function (seg) {
    if (/^[ MADRCU?!][ MADRCU?!] /.test(seg)) return unquote(trimEnd(seg.slice(3)))
    return unquote(trimEnd(seg))
  }
  const bad = noExclude ? [] : segments.filter(function (s) { return AUTO_EXCLUDE_RULE.test(pathOf(s)) })
  const good = segments.filter(function (s) { return !AUTO_EXCLUDE_RULE.test(pathOf(s)) })

  if (noExclude) console.log('[qa] COMMIT --no-exclude：本轮不做临时文件过滤')
  if (bad.length) {
    try {
      fs.mkdirSync(STATE_DIR, { recursive: true })
      fs.writeFileSync(path.join(STATE_DIR, 'uzi-bad-files.json'), JSON.stringify({
        at: nowIso(),
        files: bad.map(pathOf)
      }, null, 2))
    } catch (e) { /* 提醒文件写不进去不影响主流程 */ }
    console.log('[qa] COMMIT 已排除疑似临时文件：' + bad.map(pathOf).join(', '))
  }
  if (!good.length) {
    console.log('[qa] COMMIT 跳过：没有实质改动')
    return { status: 'skipped-nothing' }
  }

  // 回归守卫：红着不提交。--skip-verify 只用于框架自检（绝不在正常轮次使用），
  // 因为 finish 之前那一轮已经手工跑过一次回归；再跑一遍会耗掉约 20 秒。
  let reg
  if (skipVerify) {
    reg = { ok: true, note: '本轮用 --skip-verify 跳过回归复跑（框架自检专用）' }
    console.log('[qa] COMMIT ' + reg.note)
  } else {
    try {
      reg = regression()
    } catch (e) {
      reg = { ok: false, note: String((e && e.message) || e) }
    }
    if (!reg || !reg.ok) {
      console.log('[qa] COMMIT 拒绝：回归未全绿，本轮改动不提交（' + (reg && reg.note ? reg.note : '') + '）')
      return { status: 'blocked-regression', detail: reg && reg.note }
    }
  }

  const summary = readFlag(args, 'summary') || '(未提供摘要)'
  const fixed = readFlag(args, 'fixed')
  const round = (lockState().lock && lockState().lock.round) || 0
  const subject = '定时测试第 ' + round + ' 轮：' + summary.split('\n')[0].slice(0, 60)
  const body = [
    '自动提交：qa/runner.js finish --commit（未推送）',
    '',
    '摘要：' + summary,
    fixed ? '修复：' + fixed : '',
    '回归：' + (reg.note || '全绿'),
    '排除：' + (bad.length ? bad.length + ' 个疑似临时文件' : '无')
  ].filter(Boolean).join('\n')

  // 先查身份，缺失就给一次性的本地身份，避免 commit 直接失败
  const nameOk = git(['config', 'user.name'], { ignoreErr: true }).status === 0
  const idArgs = nameOk ? [] : ['-c', 'user.name=qa-bot', '-c', 'user.email=qa-bot@localhost']

  // 只 add 通过过滤的路径；`git add -A -- <paths>` 不会把排除项带进来
  const addArgs = ['add', '-A', '--'].concat(good.map(pathOf))
  try {
    git(addArgs, { ignoreErr: false })
    const commit = git(idArgs.concat(['commit', '-m', subject, '-m', body]), { ignoreErr: true })
    if (commit.status !== 0) {
      console.log('[qa] COMMIT 失败：' + (commit.err || commit.out))
      return { status: 'failed', detail: commit.err }
    }
    const hash = git(['rev-parse', '--short', 'HEAD'], { ignoreErr: true }).out
    console.log('[qa] COMMIT 已提交 ' + hash + '（未 push）：' + subject)
    console.log('[qa] COMMIT')
    return { status: 'committed', hash: hash, subject: subject, files: good.length }
  } catch (e) {
    console.log('[qa] COMMIT 失败：' + String((e && e.message) || e))
    return { status: 'failed', detail: String((e && e.message) || e) }
  }
}

/**
 * 重建 qa/reports/index.md（纯派生物：只由 rounds.jsonl 与 reports/ 目录推导）。
 *
 * 手工维护它必然会漏 —— 第 64、65 轮连续两次在下一轮开局被守门报「未链接: N」。
 * 所以交给 finish 自动做：没有报告文件的轮次不写进表里。
 */
function rebuildReportIndex(pending) {
  const REPORTS = path.join(QA_DIR, 'reports')
  const INDEX = path.join(REPORTS, 'index.md')
  try {
    if (!fs.existsSync(REPORTS)) return
    let rows = fs.existsSync(ROUNDS_FILE)
      ? fs.readFileSync(ROUNDS_FILE, 'utf8').trim().split('\n').filter(Boolean)
          .map(function (l) { try { return JSON.parse(l) } catch (e) { return null } })
          .filter(Boolean)
      : []
    // 本轮的记录还没 append 进 rounds.jsonl 时，用 pending 补上它 ——
    // 否则重建出来的索引里就没有本轮（第 66 轮就是栽在这里）。
    if (pending) {
      const has = rows.some(function (r) { return r.round === pending.round })
      if (!has) rows = rows.concat([pending])
    }
    if (!rows.length) return

    const out = []
    out.push('# 轮次索引')
    out.push('')
    out.push('> 每轮 QA 的入口。完整报告在 `qa/reports/round-N.md`，机器记录在 `qa/rounds.jsonl`。')
    out.push('>')
    out.push('> **本文件由 `runner.js finish` 自动重建，不要手工改。**')
    out.push('')
    out.push('| 轮次 | 时间 | 摘要 | 提交 |')
    out.push('| --- | --- | --- | --- |')

    rows.sort(function (a, b) { return a.round - b.round }).forEach(function (r) {
      // 本轮的报告要在 finish 之后才写，所以 pending 那条不按文件存在性过滤
      const isPending = pending && r.round === pending.round
      if (!isPending && !fs.existsSync(path.join(REPORTS, 'round-' + r.round + '.md'))) return
      const at = r.finishedAt || r.startedAt || '—'
      const time = typeof at === 'string' && at.length > 10 ? at.slice(0, 19).replace('T', ' ') : String(at)
      const sum = String(r.summary || '—').replace(/\|/g, '／').slice(0, 90)
      out.push('| [' + r.round + '](round-' + r.round + '.md) | ' + time + ' | ' + sum + ' | ' + (r.commit || '—') + ' |')
    })

    out.push('')
    fs.writeFileSync(INDEX, out.join('\n') + '\n')
  } catch (e) {
    console.log('[qa] 报告索引重建失败：' + (e && e.message))
  }
}

function finish(args) {
  const st = lockState()
  const lock = st.lock
  if (!lock) {
    console.log('[qa] FINISH 无锁可释放（可能已被清理），忽略')
    console.log('[qa] FINISH result=no-lock')
    process.stdout.write('\n[qa] FINISH result=no-lock（请核对 rounds.jsonl 后结束本轮）\n')
    return 0
  }
  const summary = readFlag(args, 'summary') || '(未提供摘要)'
  const fixed = readFlag(args, 'fixed')

  // 提交前先把报告索引重建一遍。
  //
  // ⚠️ 顺序很重要：`rounds.jsonl` 是在**后面**才 append 本轮的，
  // 所以这里必须把本轮记录**先算出来、传进去**，否则重建时看不到本轮 ——
  // 第 66 轮就是栽在这上面（自动重建跑了，但索引里没有 66 这一行，
  // 下一轮开局照样被 report-index 报「未链接: 66」）。
  //
  // 索引只由 rounds.jsonl + reports/ 目录推导，是纯派生物；
  // 既然人一定会漏补，就不该手工维护。
  const pendingRecord = {
    round: lock.round,
    startedAt: lock.startedAt,
    finishedAt: nowIso(),
    owner: lock.owner,
    summary: summary,
    fixed: fixed,
    cases: lock.cases
    // commit 字段此刻还不知道（提交在下面发生），重建时留空即可
  }
  rebuildReportIndex(pendingRecord)

  // 先提交（回归红则不提交），再落轮次记录 —— 记录里能带上提交结果
  const commit = autoCommit(args)

  pendingRecord.commit = commit.status + (commit.hash ? ':' + commit.hash : '')
  fs.appendFileSync(ROUNDS_FILE, JSON.stringify(pendingRecord) + '\n')
  // 记录补上 commit 后再重建一次，让索引里的提交列是准的。
  //
  // ⚠️ 这里**也必须传 pending**：本轮的 round-N.md 是在 finish 之后才写的，
  // 不带 pending 的话 rebuildReportIndex 会按"没有报告文件"把本轮过滤掉 ——
  // 第 66、67 轮连续两次栽在这同一个点上（第二次已经传了 pending，
  // 却漏了后面这一次）。
  rebuildReportIndex(pendingRecord)
  const record = pendingRecord
  try { fs.unlinkSync(LOCK_FILE) } catch (e) { /* 已被删掉也无所谓 */ }

  // 最终一行固定为 [qa] FINISH，提示词里靠它判断本轮肯定结束了
  process.stdout.write(
    '\n[qa] FINISH round=' + record.round + ' ' +
    (commit.status === 'committed' ? 'commit=' + commit.hash : 'commit=' + commit.status) + '\n' +
    '[qa] FINISH\n'
  )
  return 0
}

function status() {
  const st = lockState()
  if (!st.lock) {
    console.log('[qa] 当前空闲（无锁）')
  } else {
    console.log('[qa] 锁：' + JSON.stringify(st.lock) +
      ' (alive=' + st.alive + ', fresh=' + st.fresh +
      ', 占用中=' + st.busy + ')')
  }
  const recent = repoLastWriteAge()
  console.log('[qa] 仓库最近文件变更：' +
    (recent.ms === Infinity ? '（未找到可统计的文件）'
      : Math.round(recent.ms / 1000) + ' 秒前（' + recent.file + '）') +
    (recent.ms < QUIET_DEFAULT_MS ? ' → 现在开轮会被静默期（默认 90 秒）保护拦住' : ''))
  const all = rounds()
  console.log('[qa] 已完成轮次：' + all.length)
  all.slice(-3).forEach(function (r) {
    console.log('  #' + r.round + ' ' + (r.finishedAt || '') + ' ' + (r.summary || ''))
  })
  console.log('[qa] 用例池：' + loadCases().length + ' 条')
  return 0
}

/** 最后兜底：跑仓库自带的 55 套回归，防止我们手改后没被及时发现问题 */
function regression() {
  const target = path.join(REPO_DIR, 'tests', 'all.js')
  if (!fs.existsSync(target)) {
    console.log('[qa] WARN 找不到 tests/all.js，跳过回归')
    return { ok: false, note: 'missing' }
  }
  const node = process.execPath
  let out = ''
  try {
    out = execFileSync(node, [target], { encoding: 'utf8', timeout: 180000, cwd: REPO_DIR })
    const line = out.split('\n').filter(function (l) { return /套通过/.test(l) })[0] || ''
    console.log('[qa] 回归：' + line.trim())
    return { ok: true, note: line.trim() }
  } catch (e) {
    out = (e.stdout || '') + (e.stderr || '')
    const fails = out.split('\n').filter(function (l) { return /FAIL/.test(l) }).slice(0, 5)
    console.log('[qa] 回归失败：' + (fails.length ? fails.join(' | ') : '退出码 ' + e.status))
    return { ok: false, note: fails.join(' | ') }
  }
}

function main() {
  const cmd = process.argv[2] || 'start'
  const args = process.argv.slice(3)
  if (cmd === 'start' || cmd === 'run') return start(args)
  if (cmd === 'finish') return finish(args)
  if (cmd === 'status') return status()
  if (cmd === 'regression') { regression(); return 0 }
  if (cmd === 'list-cases') { console.log(JSON.stringify(loadCases(), null, 2)); return 0 }
  console.log('用法: node qa/runner.js [start|finish --summary "x"|status|regression|list-cases]')
  process.exitCode = 2
  return 2
}

if (require.main === module) {
  process.exitCode = main() || 0
}

module.exports = { start: start, finish: finish, status: status, lockState: lockState, loadCases: loadCases, regression: regression }
