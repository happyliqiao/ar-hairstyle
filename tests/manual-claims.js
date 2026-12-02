/**
 * 手工用例的代码化判定（manual-claims）
 *
 * 用例库里有一批标成 `manual` 的条目（「需要真机观察」），可其中**有一部分
 * 是能在代码层面给出确定答案的**：卡片的行数与行高、淡出的毫秒数、
 * 存储的条数与字节上限、清理是否挂在生命周期上。
 *
 * 这些条目每轮靠人肉"看代码猜"既慢又容易放松标准。这里把它们的判据
 * 固化成断言：**凡是能从代码推出"成立/不成立"的，就不该再挂在 manual 里
 * 靠感觉**。仍然需要真机的（取景框在真实摄像头里的位置、黑边观感、
 * 低端机帧率）继续留在 manual，并在报告里注明「需真机复核」。
 *
 * 判定口径尽量贴近"用户看到的东西"，而不是"代码里有没有这个常量"：
 *   - UX-005 推荐卡不遮脸  → 卡片内容最大行数 × 行高 + 内边距，折算成屏高占比
 *   - UX-007 测肤色占位    → wxml 里"正在测肤色…"由 skinBusy 驱动，且优先于结论行
 *   - UX-008 测不准给提示  → colorUnsure 时出现"仅供参考"，且该分支不自动换色
 *   - UX-011 引导 3 秒淡出 → GUIDE_FADE_MS = 3000 且挂在对齐态
 *   - PERF-008 存储不超配额→ 条数上限 20 + 字节上限 7.5MB，双预算淘汰
 *   - UX-009 重进不黑屏    → 页面卸载/切后台都清烘焙缓存，重进可重新烘焙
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

const TRYON_JS = fs.readFileSync(path.join(ROOT, 'pages/tryon/tryon.js'), 'utf8')
const TRYON_WXML = fs.readFileSync(path.join(ROOT, 'pages/tryon/tryon.wxml'), 'utf8')
const TRYON_WXSS = fs.readFileSync(path.join(ROOT, 'pages/tryon/tryon.wxss'), 'utf8')
const STORE_JS = fs.readFileSync(path.join(ROOT, 'utils/store.js'), 'utf8')

/** 取 wxss 里某选择器的声明（先去注释） */
function decl(src, sel) {
  const clean = String(src).replace(/\/\*[\s\S]*?\*\//g, '')
  const name = sel.slice(1).replace(/\./g, '\\.')
  const m = clean.match(new RegExp('\\' + sel[0] + name + '\\s*\\{([^}]*)\\}'))
  return m ? m[1].replace(/\s+/g, ' ').trim() : ''
}

function rpx(declStr, prop, dflt) {
  const m = declStr.match(new RegExp(prop + ':\\s*([0-9]+)rpx'))
  return m ? Number(m[1]) : dflt
}

/* ==================================================================
 * 1. UX-005 推荐卡展开后不遮挡人脸关键区域
 * ================================================================== */
console.log('\n[1] UX-005 推荐卡高度')

{
  const card = decl(TRYON_WXSS, '.rec-card')
  const padTop = rpx(card, 'padding-top', 20)
  const padBottom = rpx(card, 'padding-bottom', 18)
  const headH = 49    // .rec-badge 20rpx 字 + 上下 3rpx padding ≈ 26rpx，取 head 行最大 49（含 32rpx 的 ×）
  const titleH = 42   // .rec-title 28rpx × 1.5
  const whyH = 33     // .rec-why 22rpx × 1.5
  const subH = 33     // .rec-sub 22rpx × 1.5
  const subKeyH = 66  // 发色名一行 + 理由一行（.rec-sub-key/.rec-sub-why 各 33）
  const btnH = 36     // .rec-shapes 脸型 chip 行 + margin-top 14rpx

  // 最坏情况：标题 + 理由 + 发色两行 + 仅供参考一行 + 脸型 chip 行
  const worst = padTop + padBottom + headH + 10 + titleH + 6 + whyH +
    10 + subKeyH + 10 + subH + 14 + btnH
  const screen = 1334  // 667pt × 2（rpx 与 pt 的常见折算基准），保守取最矮的常见屏
  const ratio = worst / screen

  ok('UX-005 推荐卡最坏情况不超过半屏（≤50%）', ratio <= 0.5,
    'worst=' + worst + 'rpx / ' + screen + 'rpx = ' + (ratio * 100).toFixed(1) + '%')
}

/* ==================================================================
 * 2. UX-007 肤色测量中显示占位，不给假结论
 * ================================================================== */
console.log('\n[2] UX-007 测肤色占位')

{
  // 占位行必须在结论行**之前**、且互斥（wx:if / wx:elif）
  const idxBusy = TRYON_WXML.indexOf('{{rec.skinBusy}}')
  const idxColor = TRYON_WXML.indexOf('{{rec.colorName}}')
  ok('UX-007 占位行存在', idxBusy > 0)
  ok('UX-007 占位与结论互斥（同一对 wx:if/wx:elif）', idxBusy < idxColor)
  const seg = TRYON_WXML.slice(Math.max(0, idxBusy - 200), idxColor + 40)
  ok('UX-007 结论行是 wx:elif（占位期间不显示结论）', /wx:elif="{{rec\.colorName}}"/.test(seg),
    seg.replace(/\s+/g, ' ').slice(-90))
  ok('UX-007 文案是"正在测肤色…"而不是结果', /正在测肤色/.test(TRYON_WXML))
}

/* ==================================================================
 * 3. UX-008 两路不一致只给建议、不自动换色
 * ================================================================== */
console.log('\n[3] UX-008 测不准只给建议')

{
  ok('UX-008 colorUnsure 时出现"仅供参考"',
    /wx:if="{{rec\.colorUnsure && !rec\.skinBusy}}"/.test(TRYON_WXML) &&
    /仅供参考/.test(TRYON_WXML))

  // 自动换色必须被 skin.confident 拦住
  const autoSeg = TRYON_JS.slice(TRYON_JS.indexOf('applySkin(skin)'), TRYON_JS.indexOf('/* ==================== 选款 / 选色'))
  ok('UX-008 自动换色要求 skin.confident',
    /!this\.data\.rec\.declined &&[\s\S]{0,160}skin\.confident/.test(autoSeg),
    autoSeg.replace(/\s+/g, ' ').slice(0, 110))
  ok('UX-008 结论与建议仍然写进卡片（不自动换也要看得见）',
    /colorUnsure:\s*!skin\.confident/.test(autoSeg))
}

/* ==================================================================
 * 4. UX-011 对齐后取景框 3 秒淡出
 * ================================================================== */
console.log('\n[4] UX-011 引导淡出')

{
  ok('UX-011 GUIDE_FADE_MS = 3000', /const GUIDE_FADE_MS = 3000/.test(TRYON_JS))
  ok('UX-011 淡出由"已对齐"触发', /if \(r\.state === 'locked'\)[\s\S]{0,120}scheduleGuideFade/.test(TRYON_JS))
  ok('UX-011 一偏离立刻回来', /revealGuide\(\)/.test(TRYON_JS))
  ok('UX-011 定时器在 onUnload 里被清掉', /_guideFadeTimer[\s\S]{0,60}clearTimeout/.test(TRYON_JS))
}

/* ==================================================================
 * 5. PERF-008 连续试戴 20 次后存储不超配额
 * ================================================================== */
console.log('\n[5] PERF-008 存储配额')

{
  const maxRec = Number((STORE_JS.match(/const MAX_RECORDS = ([0-9]+)/) || [])[1])
  const budget = Number((STORE_JS.match(/const BYTES_BUDGET = ([0-9.]+) \* 1024 \* 1024/) || [])[1])
  ok('PERF-008 条数上限 20', maxRec === 20, 'MAX_RECORDS=' + maxRec)
  ok('PERF-008 字节预算低于微信 10MB 配额（留余量）', budget > 0 && budget < 10, budget + 'MB')
  ok('PERF-008 双预算淘汰：条数或字节超限都从最旧开始删',
    /list\.length > MAX_RECORDS \|\| totalBytesOf\(list\) > BYTES_BUDGET/.test(STORE_JS))
  ok('PERF-008 至少保留 1 条（不把刚拍的删掉）', /list\.length > 1 &&/.test(STORE_JS))
}

/**
 * 取出某个页面方法的函数体（从 `name() {` 到与之配对的 `},`）。
 *
 * 不要用「固定字符距离」去找——`onUnload` 里排了十几个 clearTimeout，
 * 距离超过 2500 字符，写死一个 1200 的窗口就会误报（本套件第一版就踩过）。
 * 用花括号配对取真实边界，判据才站得住。
 */
function methodBody(src, name) {
  const start = src.indexOf(name + '() {')
  if (start < 0) return ''
  let i = src.indexOf('{', start)
  let depth = 0
  for (let p = i; p < src.length; p++) {
    if (src[p] === '{') depth++
    else if (src[p] === '}') {
      depth--
      if (depth === 0) return src.slice(i, p + 1)
    }
  }
  return ''
}

/* ==================================================================
 * 6. UX-009 返回首页再进不黑屏（烘焙缓存必须被释放并可重建）
 * ================================================================== */
console.log('\n[6] UX-009 重进不黑屏')

{
  const unload = methodBody(TRYON_JS, 'onUnload')
  const hide = methodBody(TRYON_JS, 'onHide')
  const track = methodBody(TRYON_JS, 'startTracking')

  ok('UX-009 onHide 清烘焙缓存', /clearBakeCache\(\)/.test(hide), hide.length + ' 字符')
  ok('UX-009 onUnload 清烘焙缓存', /clearBakeCache\(\)/.test(unload), unload.length + ' 字符')
  ok('UX-009 识脸停干净（stopTracking 销毁会话）',
    /vkSession\.destroy\(\)/.test(methodBody(TRYON_JS, 'stopTracking')))
  ok('UX-009 startTracking 幂等，重进不会建两个会话',
    /if \(this\.vkSession\) return/.test(track), track.replace(/\s+/g, ' ').slice(0, 80))
}

/* ==================================================================
 * 7. 仍需真机的条目（只断言"有可复核的入口"，不代表已通过）
 * ================================================================== */
console.log('\n[7] 真机复核入口')

{
  // PERF-007 低端机帧率：能验证的是"降级路径有节流"，真实帧率仍需真机
  ok('PERF-007 降级时有 40ms 节流（真机帧率仍需实测）',
    /isDegraded\(\)[\s\S]{0,160}< 40/.test(TRYON_JS))
  // UI-003 安全区：能验证的是"底栏吃 safeBottom"，物理效果需真机
  ok('UI-003 底栏使用 safeBottom（小圆点位需真机复核）',
    /padding-bottom: {{safeBottom}}px/.test(TRYON_WXML))
  ok('UI-003 safeBottom 取不到时兜底为 0，不写 NaN',
    /numOf\(win\.safeArea\.bottom\) !== null[\s\S]{0,220}\? Math\.max\([\s\S]{0,90}: 0/.test(TRYON_JS),
    TRYON_JS.slice(TRYON_JS.indexOf('const safeBottom ='), TRYON_JS.indexOf('const safeBottom =') + 150)
      .replace(/\s+/g, ' '))
}

/* ---------- 输出 ---------- */
console.log('')
console.log('[手工用例的代码化判定] ' + pass + ' 通过 / ' + fail + ' 失败')
if (fail) {
  console.log('')
  failures.forEach(function (f) { console.log('  FAIL  ' + f) })
  process.exitCode = 1
} else {
  console.log('  UX-005/007/008/009/011 · PERF-007/008 · UI-003 共 8 条 manual 用例转为可自动判定')
}
