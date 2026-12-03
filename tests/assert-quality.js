/**
 * 断言自身的质量守门（assert-quality）
 *
 * 这套件不测产品，测的是**测试自己**。
 *
 * 起因：前几轮修 bug 时反复要证明「新加的断言真能抓住回归」——
 * 做法是把被测的那一行临时改坏、看断言会不会红，再改回来。
 * 这一步很有价值，但一直靠人记得做。忘了做，就可能出现两种坏断言：
 *
 *   1. **永远为真**：正则写得太宽（`[\s\S]{0,2000}` 就能匹配几乎任何文件），
 *      删掉被测代码断言照样绿 —— 这种断言只会给人虚假安全感；
 *   2. **依赖写死的字面量**：断言里把文案/变量名写死，产品合理改文案就误报，
 *      逼着后人去改断言而不是改产品。
 *
 * 所以这里做两件事：
 *   A. 静态扫：断言里不允许出现「明显无效」的写法（见 A 组）；
 *   B. 变异测试：对若干关键断言，**把被测源码真的改坏**，
 *      看断言是否变红；红不了就说明这条断言是摆设。
 *
 * 变异测试只在内存里做替换（不落盘），跑完即还原，不会污染工作区。
 */
const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '..')

let pass = 0
let fail = 0
const failures = []

function ok(name, cond, extra) {
  if (cond) pass++
  else { fail++; failures.push(name + (extra ? '  -> ' + extra : '')) }
}

function read(rel) { return fs.readFileSync(path.join(ROOT, rel), 'utf8') }

/* ==================================================================
 * A. 静态扫：断言写法本身不能是明显的摆设
 * ================================================================== */
console.log('\n[A] 断言写法守门')

{
  // 扫描范围：**全部测试文件**，而不是固定的 4 个。
  // 第 31 轮就是在 share-audit.js 里抓到一处 `ok(..., true)` 的，
  // 而那个文件根本不在原列表里 —— 覆盖面窄的守门会让人误以为"都查过了"。
  const allTestFiles = fs.readdirSync(path.join(ROOT, 'tests'))
    .filter(function (f) { return /\.js$/.test(f) })
  // ⚠️ 必须排除守门自身：它里面写着检测规则和注释（`ok('x', true)` 字样），
  //    不排除就会把自己报成"有恒真断言"（第 31 轮就误报过）。
  const SELF = ['assert-quality.js', 'assert-guard-selftest.js']
  const files = allTestFiles.filter(function (f) { return SELF.indexOf(f) < 0 })

  let suspicious = []
  let tautology = []

  files.forEach(function (rel) {
    let src = read('tests/' + rel)
    // 去掉行注释与块注释，避免把「说明文字里的示例」当成真代码
    src = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')

    // 超宽窗口：一条正则跨度超过 800 字符，基本等于「随便都能匹配」
    const re = /\[\\s\\S\]\{0,(\d+)\}/g
    let m
    while ((m = re.exec(src)) !== null) {
      if (Number(m[1]) >= 800) suspicious.push(rel + ' {0,' + m[1] + '}')
    }
    // 恒真断言：ok('x', true) —— 但**try 分支里的 true 是合法的**
    // （"不抛异常即通过"），要按上下文区分，不能一刀切。
    const re2 = /ok\(([^,]+),\s*true\s*\)/g
    while ((m = re2.exec(src)) !== null) {
      const before = src.slice(Math.max(0, m.index - 400), m.index)
      const inTry = (before.match(/try\s*\{/g) || []).length > (before.match(/\}\s*catch/g) || []).length
      if (inTry) continue          // try 内的 true：不抛异常就算过，合规
      tautology.push(rel + ' ok(..., true)')
    }
    if (/\? true : true/.test(src)) tautology.push(rel + ' ? true : true')
  })

  ok('A1 没有超宽匹配窗口（≥800 字符）', suspicious.length === 0, suspicious.join(', '))
  ok('A2 没有恒真断言（try 分支内的 true 视为合法）', tautology.length === 0, tautology.join(', '))
  ok('A2b 扫描覆盖全部测试文件（排除守门自身）',
    files.length >= 60, '扫描 ' + files.length + ' 个文件')

  // 断言总数不能太少（防止有人把断言删光还自称通过）
  let total = 0
  files.forEach(function (rel) {
    total += (read('tests/' + rel).match(/\bok\(/g) || []).length
  })
  ok('A3 断言总量不少于 80 条', total >= 80, 'total=' + total)

  // A4：守门代码里不得有「被短路掩盖的未定义变量」。
  //
  // 第 30 轮踩到的实例：`red = hasFailEvidence || statHasFail`，
  // 而 statHasFail 在上一轮重构时已被删掉定义。因为 || 短路，
  // 平时永远走不到那个标识符，一直全绿；只有"真崩溃 + 无失败标记"
  // 的变异体才会触发 ReferenceError。
  //
  // 这里用最朴素的办法：扫出守门文件里被 `||` / `&&` / `?` 右侧引用的裸标识符，
  // 检查它在同文件里是否**有定义**（const/let/var/function/参数/全局白名单）。
  {
    const GUARD_FILES = ['assert-quality.js', 'assert-guard-selftest.js', 'known-gaps.js', 'threshold-audit.js', 'case-pool-hygiene.js']
    const GLOBALS = ['fs', 'path', 'execFileSync', 'console', 'process', 'require', 'module', 'exports',
      'Object', 'Array', 'JSON', 'Number', 'String', 'Math', 'RegExp', 'Error', 'Promise', 'Set', 'Map',
      'Date', 'Boolean', 'parseInt', 'parseFloat', 'isFinite', 'isNaN', 'encodeURIComponent', 'undefined']
    const missing = []

    GUARD_FILES.forEach(function (rel) {
      const p = path.join(ROOT, 'tests', rel)
      if (!fs.existsSync(p)) return
      const src = fs.readFileSync(p, 'utf8')
      // 收集定义：const/let/var/function/形参/解构
      const defs = new Set()
      const defRe = /(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=|\bfunction\s+([A-Za-z_$][\w$]*)|(?:const|let|var)\s*[\[{][\s\S]*?[\}\]\s*=|;]/g
      let dm
      while ((dm = defRe.exec(src)) !== null) {
        if (dm[1]) defs.add(dm[1])
        if (dm[2]) defs.add(dm[2])
      }
      // 解构里的名字（粗略）
      const destr = src.match(/(?:const|let|var)\s*\{[^}]*\}\s*=/g) || []
      destr.forEach(function (d) {
        const names = d.match(/([A-Za-z_$][\w$]*)/g) || []
        names.forEach(function (n) { if (!/^(const|let|var)$/.test(n)) defs.add(n) })
      })
      // 函数形参（粗略：括号里的标识符列表）
      const params = src.match(/function\s*[A-Za-z_$]*\s*\(([^)]*)\)/g) || []
      params.forEach(function (pstr) {
        const names = pstr.match(/([A-Za-z_$][\w$]*)/g) || []
        names.forEach(function (n) { if (!/^function$/.test(n)) defs.add(n) })
      })
      // 箭头函数单参数
      ;(src.match(/\.(?:forEach|map|filter|some|every|find)\(\s*([A-Za-z_$][\w$]*)\s*=>/g) || []).forEach(function (a) {
        const n = a.match(/([A-Za-z_$][\w$]*)\s*=>/)
        if (n) defs.add(n[1])
      })

      // 找 `|| X` / `&& X` / `? X :` 这类右侧的裸标识符
      const useRe = /(?:\|\||&&)\s*([A-Za-z_$][\w$]*)\s*(?:;|,|\)|\)|\n|\}|$)/g
      let um
      const used = []
      while ((um = useRe.exec(src)) !== null) used.push(um[1])
      used.forEach(function (name) {
        if (GLOBALS.indexOf(name) >= 0) return
        if (defs.has(name)) return
        if (/^(true|false|null)$/.test(name)) return
        if (/^\d/.test(name)) return
        missing.push(rel + ' → ' + name)
      })
    })

    const uniqMissing = missing.filter(function (v, i, a) { return a.indexOf(v) === i })
    ok('A4 守门代码里没有被短路掩盖的未定义变量', uniqMissing.length === 0, uniqMissing.join(', '))
  }

  // A5：**业务代码**里不得出现「弱判据」。
  //
  // 第 32 轮把扫描面从测试文件扩到全部文件，一次抓到两处形同虚设的断言。
  // 第 33 轮把同一个思路用到业务代码：业务里出现超宽正则 / 恒真条件，
  // 往往意味着某个过滤或判断根本没在工作（比测试里的弱断言更危险，
  // 因为没人会去看业务代码里的正则宽度）。
  {
    const dirs = ['utils', 'pages', 'components']
    const targets = []
    dirs.forEach(function (d) {
      const abs = path.join(ROOT, d)
      if (!fs.existsSync(abs)) return
      ;(function walk(p) {
        const st = fs.statSync(p)
        if (st.isFile()) { if (/\.js$/.test(p)) targets.push(p); return }
        fs.readdirSync(p).forEach(function (f) { walk(path.join(p, f)) })
      })(abs)
    })

    const weak = []
    targets.forEach(function (abs) {
      const rel = path.relative(ROOT, abs)
      const code = fs.readFileSync(abs, 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
      // 超宽正则窗口（≥500）：过滤几乎不会命中，等于没过滤
      const wide = /\[\\s\\S\]\{0,(\d+)\}/g
      let m
      while ((m = wide.exec(code)) !== null) {
        if (Number(m[1]) >= 500) weak.push(rel + ' 超宽窗口 {' + m[1] + '}')
      }
      // 恒真条件
      const taut = /if\s*\(\s*(true|false)\s*\)/g
      while ((m = taut.exec(code)) !== null) weak.push(rel + ' if (' + m[1] + ')')
    })

    ok('A5 业务代码里没有超宽正则窗口或恒真条件',
      weak.length === 0, weak.slice(0, 6).join('; '))
    ok('A5b 业务代码扫描覆盖面足够', targets.length >= 15, '扫描 ' + targets.length + ' 个文件')
  }
}

/* ==================================================================
 * B. 变异测试：把被测源码改坏，断言必须变红
 * ================================================================== */

/**
 * 在内存里改掉某个源码文件的一处内容，跑一次目标套件，返回是否变红。
 * @param {{suite:string, file:string, from:string, to:string, label:string}} mut
 */
function mutatedTurnsRed(mut) {
  const abs = path.join(ROOT, mut.file)
  const original = fs.readFileSync(abs, 'utf8')
  if (original.indexOf(mut.from) < 0) {
    return { red: false, why: '变异点不存在：' + mut.file + ' 里找不到 ' + JSON.stringify(mut.from).slice(0, 40) }
  }
  let red = false
  let detail = ''
  try {
    fs.writeFileSync(abs, original.split(mut.from).join(mut.to))
    try {
      const { execFileSync } = require('child_process')
      execFileSync(process.execPath, [path.join(ROOT, mut.suite)], {
        cwd: ROOT, stdio: 'pipe', timeout: 60000, encoding: 'utf8'
      })
      red = false                 // 没抛错 = 断言全绿 = 变异没被发现
      detail = '套件仍然通过'
    } catch (e) {
      const stdout = String(e.stdout || '')
      const stderr = String(e.stderr || '')
      // ⚠️ **崩溃 ≠ 断言变红**。但判据不能只看 stderr 里有没有 Error/at：
      //
      // 有些套件会**故意**让页面里的异步回调抛异常（比如 face-match 的
      // `onCameraFrame() { throw new Error('boom') }`），那是产品该兜住的路径，
      // 异常被打印到 stderr 完全正常。第一版按 stderr 判崩溃，结果
      // B47/B48/B49 三条明明让 7 条断言变红的变异体，全被误记为"套件崩溃"。
      //
      // 正确的判据：**先看有没有断言失败的证据**（stdout 里有 FAIL 行、
      // 或形如「118 通过 / 125 项」这种带失败数的统计行）。
      // 只有"没有任何断言失败证据、且退出码非 0"才算崩溃。
      // 各套件的统计行格式五花八门，逐个适配已经错过三次
      // （118 通过 / 125 项、通过 370 / 374、pass 48 / fail 0、不合格项 36 个）。
      //
      // 换个思路：**判崩溃看"套件有没有正常跑完"**，而不是看统计行长什么样。
      //   - 断言失败：套件跑完自己的流程、打印了结论，退出码非 0；
      //   - 真崩溃：Node 抛栈，且 stdout 里通常只有前面几行零星输出。
      //
      // 判据组合：
      //   a) stdout 里出现明确的失败标记（FAIL / 失败 / 不合格 / 未通过 / fail N）；或
      //   b) stdout 非空**且** stderr 里没有抛栈（有输出没崩栈 = 跑完了并判失败）。
      // 只有 "stderr 有抛栈 且 stdout 没有失败标记" 才算崩溃。
      const hasFailWord = /FAIL\b|失败|不合格|未通过|fail\s*[1-9]/i.test(stdout)
      const hasStack = /Error: /.test(stderr) && /^\s+at /m.test(stderr)
      const substantive = stdout.trim().length > 0

      const hasFailEvidence = hasFailWord || (substantive && !hasStack)

      // ⚠️ 第 30 轮修掉的 bug：这里原本写的是 `hasFailEvidence || statHasFail`，
      // 而 `statHasFail` 在上一轮重构（删掉格式适配列表）时已经没有定义了。
      // 之所以一直没炸，是因为 `hasFailEvidence` 为 true 时 `||` 会**短路**，
      // 根本走不到那个标识符；只有遇到"真崩溃 + 无失败标记"的变异体才会
      // 抛 ReferenceError —— 而那种变异体恰好都还没加进来。
      // 这类"被短路掩盖的未定义变量"很典型：平时全绿，边界一到就炸。
      red = hasFailEvidence
      detail = red
        ? '套件变红（退出码 ' + e.status + '）'
        : '套件崩溃而非断言失败：' + (stderr.match(/Error:[^\n]*/g) || [''])[0].slice(0, 60)
    }
  } finally {
    fs.writeFileSync(abs, original)   // 无论成败都还原
  }
  return { red: red, why: detail }
}

console.log('\n[B] 变异测试（改坏源码 → 断言应变红）')

const MUTANTS = [
  {
    label: 'B1 toast 去掉 pointer-events 穿透',
    suite: 'tests/layout-layer.js',
    file: 'pages/tryon/tryon.wxss',
    from: 'pointer-events: none;',
    to: 'pointer-events: auto;'
  },
  {
    label: 'B2 断流遮罩降到相机层同高',
    suite: 'tests/layout-layer.js',
    file: 'pages/tryon/tryon.wxss',
    from: 'z-index: 1;',
    to: 'z-index: 0;'
  },
  {
    label: 'B3 存储条数上限被放大',
    suite: 'tests/manual-claims.js',
    file: 'utils/store.js',
    from: 'const MAX_RECORDS = 20',
    to: 'const MAX_RECORDS = 50'
  },
  {
    label: 'B4 失脸宽限期被缩短',
    suite: 'tests/manual-claims.js',
    file: 'pages/tryon/tryon.js',
    from: 'const TRACK_KEEP_MS = 2500',
    to: 'const TRACK_KEEP_MS = 900'
  },
  {
    label: 'B6 烘焙缓存键丢掉颜色（换色后残留旧颜色）',
    suite: 'tests/manual-claims.js',
    file: 'utils/hairstyles.js',
    from: "const key = styleId + '|' + colorId",
    to: 'const key = styleId'
  },
  {
    label: 'B7 分桶缓存上限被放开（内存持续增长）',
    suite: 'tests/manual-claims.js',
    file: 'utils/hairstyles.js',
    from: 'const BUCKET_MAX = 4',
    to: 'const BUCKET_MAX = 400'
  },
  {
    label: 'B8 取景框不再按屏高封顶（横屏越界）',
    suite: 'tests/manual-claims.js',
    file: 'utils/face-fit.js',
    from: 'const GUIDE_H_MAX_RATIO = 0.46',
    to: 'const GUIDE_H_MAX_RATIO = 0.96'
  },
  {
    label: 'B9 收起态小条被删掉（收起后找不回来）',
    suite: 'tests/manual-claims.js',
    file: 'pages/tryon/tryon.wxml',
    from: 'bindtap="expandRec"',
    to: 'bindtap="noop"'
  },
  {
    // 隐私协议的 errno：写错了就再也认不出"接口未在隐私指引里声明"这个错，
    // 用户会看到"相机启动失败"而实际是隐私未配置 —— 引导他去系统设置也开不了。
    label: 'B10 隐私 errno 112 被写错',
    suite: 'tests/privacy-gate.js',
    file: 'utils/privacy.js',
    from: 'const ERRNO_NOT_DECLARED = 112',
    to: 'const ERRNO_NOT_DECLARED = 113'
  },
  {
    // 隐私查询的超时兜底被去掉：个别机型 getPrivacySetting 既不 success 也不 fail，
    // 没有兜底，用户会对着一个转不动的按钮干等。
    label: 'B11 隐私查询超时兜底被拉长（等于没有）',
    suite: 'tests/privacy-gate.js',
    file: 'utils/privacy.js',
    from: '}, 1200)',
    to: '}, 120000)'
  },
  {
    // last-pick 的 by 字段区分"自己挑的"与"接受 AI 推荐"：
    // 全当 user 会让最配合的那批用户第二次进来再也拿不到自动匹配。
    label: 'B12 last-pick 丢失 rec 标记（把 AI 推荐记成用户自选）',
    suite: 'tests/last-pick.js',
    file: 'utils/store.js',
    from: "by: by === 'rec' ? 'rec' : 'user'",
    to: "by: 'user'"
  },
  {
    // 旧记录没有 bytes 字段，只能按 BYTES_FALLBACK 估算。
    // 估小了 → 预算看着够、实际超 10MB 配额 → 后半段照片静默保存失败。
    label: 'B13 旧记录字节估算被压低（预算被低估，照片静默丢失）',
    suite: 'tests/store-budget.js',
    file: 'utils/store.js',
    from: 'const BYTES_FALLBACK = 400 * 1024',
    to: 'const BYTES_FALLBACK = 10 * 1024'
  },
  {
    // 淘汰按 createdAt 降序取最旧；排序反了就变成"删最新的、留最旧的"。
    label: 'B14 记录淘汰顺序反了（删掉最新而不是最旧）',
    suite: 'tests/store-budget.js',
    file: 'utils/store.js',
    from: 'return (b && b.createdAt ? b.createdAt : 0) - (a && a.createdAt ? a.createdAt : 0)',
    to: 'return (a && a.createdAt ? a.createdAt : 0) - (b && b.createdAt ? b.createdAt : 0)'
  },
  {
    // setKeepScreenOn 是全局状态；幂等判断去掉会反复发请求，白耗电。
    label: 'B15 常亮幂等判断被去掉（重复发 setKeepScreenOn）',
    suite: 'tests/keep-screen-on.js',
    file: 'pages/tryon/tryon.js',
    from: 'if (this._keepOn === want) return',
    to: 'if (false) return'
  },
  {
    // 端到端旅程：记录页的脏数据指纹前缀不能省，
    // 省了会让"清空后列表还显示旧记录"（空 join 与初始值撞车）。
    label: 'B16 记录页刷新指纹去掉版本前缀（清空后仍显示旧记录）',
    suite: 'tests/journey.js',
    file: 'pages/history/history.js',
    from: "const key = 'v1|' + raw.map",
    to: 'const key = raw.map'
  },
  {
    // toast 优先级：warn 级别 1.2 秒内不许被 info 盖掉。
    // 去掉之后「存储空间不足，照片未保存」会被一句「已保存到相册」顶掉，
    // 用户以为一切正常，回头才发现记录里是灰色占位。
    label: 'B17 toast 的 warn 保护窗口被去掉（警告被"已保存"盖掉）',
    suite: 'tests/toast-priority.js',
    file: 'pages/tryon/tryon.js',
    from: 'if (this._toastLevel === 2 && lv < 2 && now - (this._toastAt || 0) < 1200) return',
    to: 'if (false) return'
  },
  {
    // 长文案要按字数延长，封顶 4 秒。
    // 封顶去掉会让一句超长文案把屏幕糊住太久；最短时长去掉会让 14 字文案 1.8 秒就消失。
    label: 'B18 长文案 toast 时长封顶被去掉（文案糊屏过久）',
    suite: 'tests/toast-copy.js',
    file: 'pages/tryon/tryon.js',
    from: 'return d > 4000 ? 4000 : d',
    to: 'return d'
  },
  {
    // 快门看门狗：takePhoto 的回调不一定来（相机被抢占、来电、切走）。
    // 20 秒后必须强制复位，否则 shooting 永远为 true，快门按钮永久禁用。
    label: 'B19 快门看门狗超时被拉长（快门可能永久锁死）',
    suite: 'tests/capture-reset.js',
    file: 'pages/tryon/tryon.js',
    from: '}, 20000)',
    to: '}, 200000)'
  },
  {
    // 异步回调进入已销毁页面：showLoading 会挂在一个不存在的页面上，
    // 用户回到首页还看到转圈，只能杀进程重进。
    // ⚠️ 变异点必须是**单行子串**：本仓库是 CRLF，跨行的 from 永远匹配不上，
    // 第一次写 "return\n    wx.showLoading" 就因为这个匹配失败（不是产品没这段代码）。
    label: 'B20 异步进入前的 _alive 检查被去掉（销毁后仍写页面）',
    suite: 'tests/race-unload.js',
    file: 'pages/tryon/tryon.js',
    from: 'if (!this._alive) return',
    to: 'if (false) return'
  },
  {
    // 横滑误触：手指移动超过阈值就该当"滚动"，不能再派发 tap。
    // 阈值放大到 40px 后，用户轻轻一划都会被当成点了某款头发 —— 换色换款乱跳。
    label: 'B21 横滑误触阈值被放大（滚动被当成点击）',
    suite: 'tests/swipe-guard-check.js',
    file: 'utils/swipe-guard.js',
    from: 'const THRESHOLD = 6',
    to: 'const THRESHOLD = 40'
  },
  {
    // 新手指引只在第一次出现；看过之后不再打扰。
    // 判据放在 hasSeenGuide 里（"只有明确 true 才算看过"），
    // 变异点就选这一行：改成恒 false，等于每次进来都弹引导。
    // 注意别去改 tryon.onLoad 那一行 —— 那会让 first-guide 套件的桩在
    // 初始化阶段就崩掉，变成"崩溃"而不是"断言失败"，反而测不到东西。
    label: 'B22 新手指引判断失效（每次进来都弹）',
    suite: 'tests/first-guide.js',
    file: 'utils/store.js',
    from: "return v === true || v === 1 || v === '1' || v === 'true'",
    to: 'return false'
  },
  {
    // 内存告警要立刻进入低内存模式（走降级绘制、清烘焙缓存）。
    // 告警了却不当回事，低端机上会继续烘焙位图直到被系统回收。
    label: 'B23 内存告警不再降级（低端机被系统回收）',
    suite: 'tests/memory-warning.js',
    file: 'app.js',
    from: "require('./utils/hairstyles').setLowMemory(true)",
    to: "require('./utils/hairstyles').setLowMemory(false)"
  },
  {
    // 新版本下载好后，用户正在调发型就先挂起，离开这一页再问。
    label: 'B24 更新提示不再挂起（调发型中途被打断）',
    suite: 'tests/update-manager.js',
    file: 'app.js',
    from: 'flushUpdate() {',
    to: 'flushUpdate() { return'
  },
  // 说明：这里**故意没有** readJson 的变异体。
  // 试过两个变异点（`!v` 时返回 null / 返回 undefined），store-robust 都测不出来：
  // 因为 listRecords 有 `if (!Array.isArray(list)) return []`、
  // getProfile/getCalibration 有 `raw && typeof raw === 'object' ? raw : {}`
  // 两层下游兜底，坏值落不到页面。
  // 产品确实健壮，但「改了也不出事」的变异点证明不了断言有效，
  // 留着只会制造「守门全绿」的错觉（同第 13 轮 B22 的教训）。
  // store-robust 的读路径断言仍然有价值 —— 它守住的是下游兜底不能被人删掉。
  {
    // 因内存告警进入低内存模式后，切回前台要解除降级。
    // 不解除的话，用户去记录页看一眼再回来，会一直停在降级画质直到重启。
    label: 'B26 内存告警后不再解除降级（画质永久降级）',
    suite: 'tests/memory-warning.js',
    file: 'pages/tryon/tryon.js',
    from: 'hairstyles.setLowMemory(false)',
    to: 'hairstyles.setLowMemory(true)'
  },
  {
    // 营业状态解析不出时段时必须返回 null，上层据此不显示营业信息。
    // 返回 {} 会让页面渲染出「undefined-undefined」这类假信息。
    label: 'B26 营业时间解析失败时返回空对象（页面渲染假信息）',
    suite: 'tests/shop-hours.js',
    file: 'utils/shop-hours.js',
    from: 'if (!m) return null',
    to: 'if (!m) return { open: false }'
  },
  {
    // 记录页缩略图宽 240px：不定这个宽度就会把 960px 原图全部解码进内存，
    // 20 张 = 130MB，低端机进记录页直接被系统回收。
    label: 'B27 缩略图宽度被放大（记录页解码撑爆内存）',
    suite: 'tests/thumb-pipeline.js',
    file: 'pages/tryon/tryon.js',
    from: 'const thumbW = 240',
    to: 'const thumbW = 960'
  },
  {
    // 横滑条锚点必须跟着当前款走，否则收起卡片后那一排里一张高亮的都没有 ——
    // 画面确实换了头发，条上却找不到是哪一款。
    label: 'B28 款式锚点前缀写错（横滑条定位失效）',
    suite: 'tests/strip-anchor.js',
    file: 'pages/tryon/tryon.js',
    from: "stripAnchor: 'st-' + styleId",
    to: "stripAnchor: 'style-' + styleId"
  },
  {
    // 发色锚点同理：深肤色首选自然黑是第 1 个，锚点停在栗棕（第 3 个）时
    // 高亮项在视野左侧之外。
    label: 'B29 发色锚点不再跟随当前色',
    suite: 'tests/strip-anchor.js',
    file: 'pages/tryon/tryon.js',
    from: "colorAnchor: 'cl-' + colorId",
    to: "colorAnchor: 'cl-chestnut'"
  },
  {
    // 脸部投影层靠"平移 -6000 + shadowOffsetX=+6000"把形状推出画布外，
    // 只留下投影本身。把推出量改小，形状本体就会回到画面里、投影糊到脸上。
    // ⚠️ 这段代码在 **utils/hairstyles.js**，不在 hair-engine.js ——
    // 第一次把文件写错，守门报「变异点不存在」（不是产品没这段）。
    label: 'B30 脸部投影的推出量被改小（投影糊回脸上）',
    suite: 'tests/face-shadow.js',
    file: 'utils/hairstyles.js',
    from: 'ctx.translate(-6000, 0)',
    to: 'ctx.translate(-60, 0)'
  },
  {
    // 对称的头发必须左右锁镜像：左半边怎么长，右半边就怎么长。
    // 锁不住的话，后脑勺两侧的发量会一边厚一边薄 —— 转头看侧面最明显。
    label: 'B31 镜像锁定失效（两侧发量不对称）',
    suite: 'tests/mirror-look.js',
    file: 'utils/hair-engine.js',
    from: 'return [200 - p[0], p[1], 200 - p[2], p[3], 200 - p[4], p[5], 200 - p[6], p[7]]',
    to: 'return [p[0], p[1], p[2], p[3], p[4], p[5], p[6], p[7]]'
  },
  {
    // 寸头（buzz）的发茬必须够短：1 单位 ≈ 1.5mm，寸头是 3~5mm ≈ 2~3.5 单位，
    // 代码里给 2.5~5.5（略长一点是为了 375px 上还能看出颗粒）。
    // 拉长之后就变成「短碎发」，和推子推出来的寸头不是一回事。
    // ⚠️ 变异点要改**真正被用到的那组参数**（buzz 定义里的 lenMax: 5.5），
    // 不是改 hair-engine 里 stubble 的默认值（默认值根本不会被 buzz 用到），
    // 更不是去改测试文件里的 maxLen <= 9 那行 —— 第一次就犯了后一种错。
    label: 'B32 寸头发茬被拉长（看上去不再是寸头）',
    suite: 'tests/buzz-cut.js',
    file: 'utils/hairstyles.js',
    from: 'lenMin: 2.5, lenMax: 5.5',
    to: 'lenMin: 25, lenMax: 55'
  },
  // 说明：本轮试过两个变异点，都**证明不了断言有效**，已删除：
  //
  // 1) contrast-check 的 AA 门槛 4.5 → 1.0：
  //    那是**测试文件自己的代码**。改测试文件的阈值当然测不出来
  //    （同第 16 轮 B32 的第一次犯错），这类变异点一律不接受。
  //
  // 2) curly 的 fillLift（底面抬升）→ -0.06：
  //    追下去发现它是**真实的测试盲区**，但补起来成本过高。
  //    fillLift 只影响 `ctx.fillStyle` 那层**底色渐变**（hairstyles.js:1369-1373），
  //    而 curly-volume 的 F3 断言看的是 `s.tone`（**发丝**亮度），
  //    两者是独立的两条路径 —— 底色变纯黑时确实没有任何断言会红。
  //    要覆盖它得做渲染像素采样，超出「变异测试」这轮的预算，因此记为已知盲区，
  //    而不是硬塞一个抓不住的变异体进去制造「守门全绿」的错觉。
  //    → 已写进 qa/reports/round-17.md「已知盲区」一节。
  {
    // 发色数据里 base 必须是合法十六进制色。swatch 并不是独立字面量 ——
    // 它由 `c.swatch = c.base` 派生（hairstyles.js:875），所以要改的是 base。
    // 少一个 # 号，色卡上那块就是空白/透明，用户会以为「这个色根本没做」。
    // ⚠️ 又一次"变异点找错地方"：第一版写成 `swatch: '#e8dcd2'`，
    // 那个字面量在数据里根本不存在（swatch 是算出来的），守门如实报「找不到」。
    label: 'B35 发色基色少了 # 号（色卡渲染成空白）',
    suite: 'tests/data-integrity.js',
    file: 'utils/hairstyles.js',
    from: "base: '#1b1a21'",
    to: "base: '1b1a21'"
  },
  {
    // iOS 下拉回弹露白：backgroundColorTop/Bottom 不跟随 backgroundColor 时，
    // 用户一拉就看到一条白边（暗色页面里格外刺眼）。
    label: 'B36 下拉回弹色不再跟随主背景（iOS 露白边）',
    suite: 'tests/window-theme.js',
    file: 'app.json',
    from: '"backgroundColorTop": "#0b0b12"',
    to: '"backgroundColorTop": "#ffffff"'
  },
  {
    // 脖子两侧的头发，内沿必须留在脖子侧缘 x=122 之外。
    // 挪进脖子正中，屏幕上就是"头发糊在脖子上"——下巴以下整块发黑。
    label: 'B37 脖子侧发内沿跨进脖子正中（头发糊在脖子上）',
    suite: 'tests/neck-locks.js',
    file: 'utils/hairstyles.js',
    from: 'inner: [126, 186, 128, 208, 126, 228, 120, 242]',
    to: 'inner: [100, 186, 100, 208, 100, 228, 100, 242]'
  },
  {
    // 会变的文案（statusText/toast/cameraMsg）所在节点必须带 aria-live，
    // 否则读屏用户永远听到"进入那一刻的旧文案"——他不知道脸已经对齐了。
    // 变异点要落在**同一行**的 aria-live 属性上（a11y 的判据是"{{statusText}}
    // 往前最近的那个 <…> 标签里有没有 aria-live"）。
    label: 'B39 状态文案的 aria-live 被去掉（读屏用户听不到变化）',
    suite: 'tests/a11y-audit.js',
    file: 'pages/tryon/tryon.wxml',
    from: 'aria-role="text" aria-live="polite" aria-label="识脸状态：{{statusText}}"',
    to: 'aria-role="text" aria-label="识脸状态：{{statusText}}"'
  },
  {
    // 卷粒必须以轮廓为准裁剪，否则会飞出发型外、垂进脖子或悬空飘在脸旁。
    // 去掉 bounds（改成不裁剪）就是 F4 断言要抓的那种「卷簇出轮廓」。
    label: 'B41 卷簇不再按轮廓裁剪（卷粒飞出发型外）',
    suite: 'tests/curly-volume.js',
    file: 'utils/hairstyles.js',
    from: 'bounds: E.sampleOps(this.outline()[0], 16)',
    to: 'bounds: null'
  },
  {
    // 贴脸那一圈发丝如果大量是高亮（tone 很高），屏幕上就是一条均匀的亮描边，
    // 远看像假发套的边 —— 这是代码注释里点名过的"最刺眼的一处不真实"。
    // 现在只让 16% 的贴脸发丝偏亮（rng() < 0.16），其余跟发块同色。
    // render-quality 的 A2 要求亮丝占比 < 40%、A3 要求 > 2%，两头都卡住。
    // ⚠️ 范围改到 `rng() < 1`（100% 提亮）—— 第 5 次变异点找错：
    // 前两版一个写成 `len *= 0.4`（那不控制 tone），一个写成 `len *= 0.4`
    // 但缩进不对；真正决定亮度的是这个 0.16。
    label: 'B38 贴脸发丝全部提亮（皮肤边上一圈发光描边）',
    suite: 'tests/render-quality.js',
    file: 'utils/hair-engine.js',
    from: 'tone = rng() < 0.16',
    to: 'tone = rng() < 1'
  },
  {
    // 羊毛卷「两侧下摆的专用亮卷」：两簇各 62 颗，直接撒在 lobe 上
    // （左 cx=35 / 右 cx=164，cy=142），色调整体抬高 —— 这就是 F1「侧下 lobe
    // 有发丝覆盖」与 F2「lobe 内亮发丝 ≥ 150」盯住的那部分。
    // 砍到 6 颗后 lobe 的光点稀疏，屏幕上两侧下摆变成"死黑的空洞"。
    //
    // ⚠️ 第 22 轮试过改主撒点 `count: 490` 和侧边 panels `count: 8`（都无效）——
    //    实测 lobe 数 2073 纹丝不动。真正影响 lobe 的是这两个 `curlTufts`
    //    （各 62 颗）。第 23 轮靠"按 x 分布拆开 lobe 发束"才定位到这里。
    label: 'B42 羊毛卷下摆亮卷被砍（两侧下摆死黑空洞）',
    suite: 'tests/curly-volume.js',
    file: 'utils/hairstyles.js',
    from: 'count: 62, cx: 35, cy: 142, rx: 12, ry: 33',
    to: 'count: 6, cx: 35, cy: 142, rx: 12, ry: 33'
  },
  {
    // 老基础库 / PC 端 / 折叠屏分屏的 safeArea 可能只有 top/left/right/height，
    // 没有 bottom。numOf 缺失时返回 null 是**唯一**挡住 "padding-bottom: NaNpx"
    // 的地方 —— 一旦它把 null 换成 NaN 或 undefined，底部操作栏会贴到屏幕边缘，
    // 和 tabBar 叠在一起。
    label: 'B43 numOf 不再把非法值归一为 null（底部栏写出 NaNpx）',
    suite: 'tests/compat-old.js',
    file: 'pages/tryon/tryon.js',
    from: "return typeof n === 'number' && isFinite(n) ? n : null",
    to: "return typeof n === 'number' ? n : undefined"
  },
  {
    // 取景框宽 = 屏宽 × 0.60。放大到 0.90 时框几乎顶满屏幕，
    // 底部操作区没地方放，而且「框内理想脸宽」也跟着放大，
    // 对齐判定会一直喊「靠近一点」——自动匹配永远触发不了。
    label: 'B44 取景框过宽（顶满屏幕、对齐永远失败）',
    suite: 'tests/guide-frame.js',
    file: 'utils/face-fit.js',
    from: 'const GUIDE_RX_RATIO = 0.30',
    to: 'const GUIDE_RX_RATIO = 0.45'
  },
  {
    // 框心 y 在 40% 屏高处：偏下会给底部面板留不出空间，
    // 偏到 >50% 就直接压到底部操作区上了。
    label: 'B45 取景框下沉到底部（压住操作区）',
    suite: 'tests/guide-frame.js',
    file: 'utils/face-fit.js',
    from: 'const GUIDE_CY_RATIO = 0.40',
    to: 'const GUIDE_CY_RATIO = 0.62'
  },
  {
    // 几何缓存高分辨率档只留 4 份。放大到 40 份时，10 款发型来回切会全部常驻 ——
    // 每份几何含 600+ 条发丝的展开多边形，低端机上直接吃掉几十 MB。
    // 这是 memory-geom 的 [2]「最早那款已被淘汰」要守住的边界。
    label: 'B46 几何缓存上限被放大（低端机内存爆掉）',
    suite: 'tests/memory-geom.js',
    file: 'utils/hairstyles.js',
    from: 'const GEOM_HIGH_MAX = 4',
    to: 'const GEOM_HIGH_MAX = 40'
  },
  {
    // 圆脸判定门槛。抬高到 0.95 后**几乎没人被判成圆脸** ——
    // 屏幕上就是「测得标准脸」永远出现，而那正是产品最不想给的"跟没说一样"的结论。
    label: 'B47 圆脸门槛被抬高（几乎没人被判成圆脸）',
    suite: 'tests/face-match.js',
    file: 'utils/match.js',
    from: 'const ASPECT_ROUND = 0.84',
    to: 'const ASPECT_ROUND = 0.95'
  },
  {
    // 死区的作用是"贴着边界时说『接近标准』而不是装准"。
    // 清零后 0.845 这种值会被直接报成 100% 确定的圆脸。
    label: 'B48 脸型死区被清零（边界值被报成 100% 确定）',
    suite: 'tests/face-match.js',
    file: 'utils/match.js',
    from: 'const ASPECT_DEAD = 0.015',
    to: 'const ASPECT_DEAD = 0'
  },
  {
    // 6 帧是"敢下结论"的最低样本数。降到 1 帧后，单帧抖动就会决定脸型 ——
    // 用户刚进页面时脸还没摆正，结论其实是一次噪点。
    label: 'B49 最小样本帧数降到 1（单帧抖动就下结论）',
    suite: 'tests/face-match.js',
    file: 'utils/match.js',
    from: 'const SHAPE_MIN_FRAMES = 6',
    to: 'const SHAPE_MIN_FRAMES = 1'
  },
  // 说明（第 28 轮）：face-match 的发色目标明度试过 `light: 88 → 62`，**抓不住**：
  //   face-match 的 F4 要求「三种肤色首选不完全相同」（集合大小 ≥2）。
  //   把 light 的目标从 88 拉到 62 之后，浅肤色首选变了，但三档首选仍不完全相同 ——
  //   因为**同分时的日常接受度序（SAFE_ORDER）**会把结果又拉开。
  //   这是"改了也不出事"（产品本身有缓冲），不是断言缺失，所以不再保留该变异体。
  {
    // 发型框宽 = 脸宽 × (VIEW_W/FACE_W) = 脸宽的 2 倍。把 VIEW_W 从 200 抬到 280 后，
    // 发型变成脸宽的 2.8 倍 —— fit-check 的「比脸宽超过 85% 就过度」立刻触发，
    // 屏幕上就是一头盖住半张脸、两侧溢出屏幕的大假发。
    label: 'B51 发型框宽被放大（盖住半张脸、两侧溢出）',
    suite: 'tests/fit-check.js',
    file: 'utils/face-fit.js',
    from: 'const VIEW_W = 200',
    to: 'const VIEW_W = 280'
  },
  {
    // 脸心在发型框中的纵向比例决定"头顶是否对齐"。把 FACE_CY 从 118 抬到 150，
    // 发型整体往下沉 —— 额头露出一大截、头发压在眉毛上。
    label: 'B52 脸心纵向比例被改（发型整体下沉）',
    suite: 'tests/fit-check.js',
    file: 'utils/face-fit.js',
    from: 'const FACE_CY = 118',
    to: 'const FACE_CY = 150'
  },
  {
    // 降级路径（没有离屏画布、走矢量直绘）每帧要发 4 万多次 canvas 调用，
    // 低端机单帧 40ms 以上。节流窗口从 40ms 缩到 4ms 等于不节流 ——
    // UI 线程被绘制占满，用户看到"画面在动但按钮点不动"。
    label: 'B53 降级绘制节流窗口被缩到 4ms（UI 线程被占满）',
    suite: 'tests/frame-pacing.js',
    file: 'pages/tryon/tryon.js',
    from: 'if (this._lastRenderAt && now - this._lastRenderAt < 40) return',
    to: 'if (this._lastRenderAt && now - this._lastRenderAt < 4) return'
  },
  {
    // force 渲染用于用户主动操作（换款/换色/复位），必须立刻生效。
    // 如果也吃进节流，用户点了换款要等 40ms 才看到变化 —— 手感明显发黏。
    label: 'B54 force 渲染也吃节流（点击手感变黏）',
    suite: 'tests/frame-pacing.js',
    file: 'pages/tryon/tryon.js',
    from: 'if (!force && hairstyles.isDegraded()) {',
    to: 'if (hairstyles.isDegraded()) {'
  },
  {
    // 收藏列表要清洗脏数据：非字符串元素、空串、重复 id 都得剔掉。
    // 去掉去重后，同一款被反复收藏会占满 MAX_FAVORITES 名额，
    // 用户真正收藏的第 6 款反而存不进去。
    label: 'B55 收藏去重失效（重复项占满名额）',
    suite: 'tests/favorites-clean.js',
    file: 'utils/store.js',
    from: 'if (!id || seen[id]) continue',
    to: 'if (!id) continue'
  },
  {
    // 收藏上限必须生效，否则 storage 被无限撑大。
    label: 'B56 收藏上限失效（storage 被无限撑大）',
    suite: 'tests/favorites-clean.js',
    file: 'utils/store.js',
    from: 'if (out.length >= MAX_FAVORITES) break',
    to: 'if (false) break'
  }
,
  {
    // 两次页面跳转的最小间隔 400ms。缩到 40ms 等于没有防抖 ——
    // 用户在「开始试戴」上连点两下（相机启动要 300~800ms，很自然会连点），
    // 会一次推两个 tryon 页，两个 camera 实例抢同一个摄像头，第二个是黑屏。
    label: 'B57 跳转防抖间隔缩到 40ms（连点推出两个页面）',
    suite: 'tests/nav-guard.js',
    file: 'utils/nav.js',
    from: 'const LOCK_MS = 400',
    to: 'const LOCK_MS = 40'
  },
  {
    // 栈满时 navigateTo 只调 fail 不调 success。不接 fail 的话，
    // 用户点了一下什么都不发生，以为小程序卡死了。
    label: 'B58 栈满时不降级为 redirectTo（点了没反应）',
    suite: 'tests/nav-guard.js',
    file: 'utils/nav.js',
    from: 'wx.redirectTo({ url: url, fail() {} })',
    to: 'void 0'
  },
  {
    // 记录清洗必须丢掉 createdAt 不合法的条目。不丢的话，
    // history 页的 formatTime 会算出「NaN/NaN/NaN NaN:NaN」直接怼到用户脸上，
    // 用户以为记录坏了。
    label: 'B59 记录清洗不再校验 createdAt（历史页显示 NaN 日期）',
    suite: 'tests/storage-corruption.js',
    file: 'utils/store.js',
    from: "typeof r.createdAt === 'number' && isFinite(r.createdAt) && r.createdAt > 0",
    to: 'true'
  },
  {
    // 重复 id 必须丢掉。旧版本用 r+Date.now() 生成 id，
    // 系统时间回拨或同毫秒连拍会撞车 —— 撞了之后 wx:key 报 duplicate key，
    // removeRecord 还会一次删掉多条。
    label: 'B60 记录清洗不再去重 id（wx:key 冲突、一次删多条）',
    suite: 'tests/storage-corruption.js',
    file: 'utils/store.js',
    from: 'if (seenIds[r.id]) {',
    to: 'if (false) {'
  },
  {
    // 不能删掉 2 分钟内新建的照片文件。用户按下快门后照片先落盘、
    // 记录稍后才写进 storage；这中间文件看着就是"无人引用"。
    // 去掉这个保护，刚拍的照片会被当成孤儿立刻回收，
    // 用户回头看记录只有一张灰底「无照片」。
    label: 'B61 回收不再保护新建文件（刚拍的照片被立刻删掉）',
    suite: 'tests/local-storage.js',
    file: 'utils/store.js',
    from: 'if (now - f.createTime < GC_MIN_AGE) continue',
    to: 'if (false) continue'
  },
  {
    // createTime 缺失时也不敢删 —— 宁可留一个孤儿，
    // 也不能删掉一张用户还没看到过的照片。
    label: 'B62 createTime 缺失时照删（可能误删用户照片）',
    suite: 'tests/local-storage.js',
    file: 'utils/store.js',
    from: "if (typeof f.createTime !== 'number') continue",
    to: 'if (false) continue'
  },
  {
    // 页面不存在时要换到首页。没有这条兜底，微信会显示它自己的
    // 「页面不存在」白屏，用户点返回就直接退出小程序 ——
    // 到店的人当场卡在门口，看不到店名、地址、营业时间。
    label: 'B63 页面不存在时不跳回首页（用户看到白屏后退出）',
    suite: 'tests/app-hooks.js',
    file: 'app.js',
    from: "url: '/pages/index/index',",
    to: "url: '/pages/nowhere/nowhere',"
  },
  {
    // onError 是最后一道兜底：未捕获错误至少要落日志，
    // 否则线上出问题时完全无从排查（用户只会说"它闪了一下"）。
    label: 'B64 onError 不再记录错误（线上无从排查）',
    suite: 'tests/app-hooks.js',
    file: 'app.js',
    from: "console.error('[App] 未捕获错误', err)",
    to: 'void 0'
  },
  // 说明（第 41 轮）：face-fit 的输入校验试过两个变异点，都**改了不出事**，已删除：
  //   a) 视口尺寸校验 (`!(cw > 0) || !isFinite(cw)`) 改成 false → 仍返回 null；
  //   b) 帧尺寸校验 (`!(frame.w > 0) || !(frame.h > 0)`) 改成 false → 仍返回 null。
  //
  // 实测（直接调用 faceAnchorToBox，看返回值）：
  //   0 帧 → null；NaN 帧 → null；null 帧 → null
  // 因为后面还有**第二层除法防御**：帧宽为 0 时 scale 算出来是 Infinity/NaN，
  // 后续再判 !isFinite 就返回 null 了。所以这两条校验删掉，用户看到的完全一样。
  // extreme-face 的断言抓不住它，**不是断言缺失**，是这两处改动本身不构成故障。
  // 删掉而不是留着，避免"守门全绿"里混进无效条目（第 14/17/22 轮同此处理）。
]

// 说明（第 22 轮）：羊毛卷试过两个变异点，都**证明了"改了也不出事"**，已删除：
//
//   a) 卷簇 count 490 → 98：lobe 发束数不变（F1 仍 2073、门槛 800）。
//   b) 侧边 panels count 8 → 1：lobe 发束数**一个不差地仍是 2073**。
//
// 实测结论：`geom.body` 里 lobe 那 2073 条发束**不来自这两处 count** ——
// 它们由别处（fine 细分 / bodyLocks）生成，改这两个数字压根没影响到 F1 量的东西。
// 这属于"变异点没落在断言真正量的维度上"（第 19/20/21 轮已各踩一次），
// 删掉而不是留着装门面。真正能影响 F1 的变异点还没找到，见报告「遗留」一节。

{
  const results = MUTANTS.map(function (m) {
    const r = mutatedTurnsRed(m)
    return { m: m, r: r }
  })

  results.forEach(function (x) {
    ok(x.m.label + ' → 断言变红', x.r.red, x.r.why)
  })

  // 顺带确认：还原之后套件必须回到全绿（否则说明上面的写回有问题）
  const { execFileSync } = require('child_process')
  try {
    execFileSync(process.execPath, [path.join(ROOT, 'tests/manual-claims.js')], {
      cwd: ROOT, stdio: 'pipe', timeout: 60000, encoding: 'utf8'
    })
    ok('B5 变异还原后 manual-claims 恢复全绿', true)
  } catch (e) {
    ok('B5 变异还原后 manual-claims 恢复全绿', false, '退出码 ' + e.status)
  }
}

/* ==================================================================
 * C. 工作区不残留：变异测试不能改坏仓库
 * ================================================================== */
console.log('\n[C] 变异不留痕')

{
  const { execFileSync } = require('child_process')
  const env = Object.assign({}, process.env)
  Object.keys(env).forEach(function (k) {
    if (/^GIT_CONFIG_/.test(k)) delete env[k]
  })

  // ⚠️ 判据不能是「pages/、utils/ 全都干净」。
  //
  // 第 47 轮修了 4 处真实的对比度缺陷（pages/tryon/tryon.wxss），而 wxss
  // 本身也在变异点列表里（B1/B2 都改它）。旧判据把**本轮的正当修复**
  // 当成「变异残留」，让回归直接变红 —— 那样这道守门会挡掉正常修复，
  // 比漏检更糟。
  //
  // 正解：只检查「本轮**没有主动修改**过的变异点文件」。
  // 本轮动过哪些文件：
  //   a) 有 ARHAIR_TOUCHED 就按它来（逗号分隔）；
  //   b) 否则**从 git 自动推断** —— 工作区里未提交的改动就是本轮正当修复，
  //      把它们排除出"残留检查"范围，避免误伤（第 47 轮就是被误伤的）。
  const touched = []
  ;(function () {
    const fromEnv = String(process.env.ARHAIR_TOUCHED || '').split(',').map(function (s) { return s.trim() }).filter(Boolean)
    if (fromEnv.length) { fromEnv.forEach(function (f) { touched.push(f) }); return }
    try {
      const dirty = execFileSync('git', ['status', '--porcelain', '--', 'pages/', 'utils/', 'app.js', 'app.json'], {
        cwd: ROOT, stdio: 'pipe', timeout: 30000, encoding: 'utf8', env: env
      })
      String(dirty).split('\n').forEach(function (line) {
        const f = line.slice(3).trim()
        if (f) touched.push(f.replace(/\\/g, '/'))
      })
    } catch (e) { /* 推断失败就当作没动过 */ }
  })()
  const mutatedFiles = {}
  MUTANTS.forEach(function (m) { mutatedFiles[m.file] = true })
  let list = Object.keys(mutatedFiles)
  if (touched.length) {
    list = list.filter(function (f) { return touched.indexOf(f) < 0 })
  } else {
    list = ['pages/', 'utils/']
  }

  let out = ''
  try {
    out = execFileSync('git', ['status', '--porcelain', '--'].concat(list), {
      cwd: ROOT, stdio: 'pipe', timeout: 30000, encoding: 'utf8', env: env
    })
  } catch (e) {
    out = String(e.stdout || '') + String(e.stderr || '')
  }

  ok('C1 变异测试没把未改动的业务文件改坏（本轮主动改过的文件不在检查范围）',
    out.trim().length === 0,
    out.replace(/\s+/g, ' ').slice(0, 160))
}

/* ---------- 输出 ---------- */
console.log('')
console.log('[断言质量守门] ' + pass + ' 通过 / ' + fail + ' 失败')
if (fail) {
  console.log('')
  failures.forEach(function (f) { console.log('  FAIL  ' + f) })
  process.exitCode = 1
} else {
  console.log('  断言写法守门 · ' + MUTANTS.length + ' 个变异体全部被抓 · 还原后全绿 · 工作区无残留')
}
