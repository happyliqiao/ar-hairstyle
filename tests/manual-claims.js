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
const HAIRSTYLES_JS = fs.readFileSync(path.join(ROOT, 'utils/hairstyles.js'), 'utf8')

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

/* ==================================================================
 * 8. UX-001 / UX-002 对齐提示：侧脸优先、最多两条、不互相矛盾
 * ================================================================== */
console.log('\n[8] UX-001/002 对齐提示')

{
  const align = methodBody(TRYON_JS, 'updateAlign') || ''
  const fit = fs.readFileSync(path.join(ROOT, 'utils/face-fit.js'), 'utf8')
  const judge = fit.slice(fit.indexOf('function judgeAlign'), fit.indexOf('function faceAnchorToBox'))

  // UX-002：最多两条，用 slice(0,2) 截断
  ok('UX-002 提示最多两条', /parts\.slice\(0, 2\)/.test(judge), judge.match(/parts\.slice\(0, 2\)\.join[^\n]*/))
  // UX-002：距离判定二选一（if / else if），不会同时喊「靠近」和「后退」
  ok('UX-002 距离提示互斥（if/else if 而非两个独立 if）',
    /if \(ratio < ALIGN_SCALE_MIN\)[\s\S]{0,120}else if \(ratio > ALIGN_SCALE_MAX\)/.test(judge))

  // UX-001：侧脸（yaw）排在位置判定之前 —— 用户把脸转正，偏移自己就消失
  const idxYaw = judge.indexOf("keys.push('yaw')")
  const idxLeft = judge.indexOf("keys.push(dx > 0 ? 'left' : 'right')")
  ok('UX-001 yaw 提示排在左右偏移之前（先正对镜头）',
    idxYaw > 0 && idxLeft > 0 && idxYaw < idxLeft, 'yaw=' + idxYaw + ' left=' + idxLeft)
  ok('UX-001 有绝对兜底：一进页面就是大侧脸也能判出来',
    /YAW_ABS_MIN_ASPECT/.test(fit) && /aspect < YAW_ABS_MIN_ASPECT/.test(fit))
}

/* ==================================================================
 * 9. UX-003 丢锚点后有 2.5 秒宽限期，发型不跳回屏幕中央
 * ================================================================== */
console.log('\n[9] UX-003 失脸宽限期')

{
  ok('UX-003 宽限期 2500ms', /const TRACK_KEEP_MS = 2500/.test(TRYON_JS), 'TRACK_KEEP_MS')
  ok('UX-003 宽限期内沿用上一帧的框（不立刻回退默认位置）',
    /trackedBox &&[\s\S]{0,120}Date\.now\(\) - this\.trackedLostAt < TRACK_KEEP_MS/.test(TRYON_JS))
  ok('UX-003 丢锚点时只打时间戳，不清空 trackedBox',
    /removeAnchors[\s\S]{0,600}trackedLostAt = Date\.now\(\)/.test(TRYON_JS) &&
    !/removeAnchors[\s\S]{0,600}this\.trackedBox = null/.test(TRYON_JS))
}

/* ==================================================================
 * 10. UX-006 判得不准时有手动改判出口
 * ================================================================== */
console.log('\n[10] UX-006 手动改判')

{
  const cnt = (TRYON_WXML.match(/catchtap="pickShape"/g) || []).length
  ok('UX-006 圆/标准/长 三个手动出口', cnt === 3, 'pickShape 绑定数=' + cnt)
  ok('UX-006 卡片上有「判得不准？」入口文案', /判得不准？/.test(TRYON_WXML))
  ok('UX-006 点了之后立即重排并强制应用',
    /this\.applyShape\(id, \{ force: true \}\)/.test(TRYON_JS),
    (TRYON_JS.match(/this\.applyShape\([^)]*\)/g) || []).join(' | '))
}

/* ==================================================================
 * 11. CORE-011 / CORE-012 页面路由：tab 一致、发型库带款进入
 * ================================================================== */
console.log('\n[11] CORE-011/012 路由')

{
  const app = JSON.parse(fs.readFileSync(path.join(ROOT, 'app.json'), 'utf8'))
  const pages = (app.pages || []).map(function (p) { return p.replace(/^pages\//, '') })
  const tabs = ((app.tabBar && app.tabBar.list) || []).map(function (t) { return t.pagePath.replace(/^pages\//, '') })
  ok('CORE-011 四个 tab', tabs.length === 4, tabs.join(','))
  ok('CORE-011 tab 均已在 pages 里注册（否则白屏）',
    tabs.every(function (t) { return pages.indexOf(t) >= 0 }), tabs.join(','))
  ok('CORE-011 试戴页不在 tab 里（它是 navigateTo 打开的二级页）',
    pages.indexOf('tryon/tryon') >= 0 && tabs.indexOf('tryon/tryon') < 0)

  const gallery = fs.readFileSync(path.join(ROOT, 'pages/gallery/gallery.js'), 'utf8')
  ok('CORE-012 发型库跳转时带着所选款式',
    /nav\.to\('\/pages\/tryon\/tryon\?style=' \+ id/.test(gallery),
    (gallery.match(/nav\.to\([^)]*tryon[^)]*\)/) || [''])[0])
}

/* ==================================================================
 * 12. PERF-010 切后台再回前台不掉帧 / 不建第二个会话
 * ================================================================== */
console.log('\n[12] PERF-010 回前台')

{
  const track = methodBody(TRYON_JS, 'startTracking')
  ok('PERF-010 startTracking 幂等（已有会话直接返回）',
    /if \(this\.vkSession\) return/.test(track), track.replace(/\s+/g, ' ').slice(0, 80))

  // onShow 里这些都是缩进在 recheckCamera 的回调里（self.xxx），
  // 所以按片段而不是整棵语法树去判定，避免被注释里的花括号截断。
  const show = TRYON_JS.slice(TRYON_JS.indexOf('onShow() {'), TRYON_JS.indexOf('recheckCamera(done) {'))
  ok('PERF-010 onShow 回前台会重启识脸', /startTracking\(\)/.test(show))
  ok('PERF-010 回前台重新打开常亮', /setKeepOn\(true\)/.test(show))
  ok('PERF-010 回前台先预热烘焙缓存（避免第一帧卡顿）', /prewarm\(/.test(show))
  ok('PERF-010 回前台主动重画一帧（避免画面定格在上一帧）', /render\(true\)/.test(show))
}

/* ==================================================================
 * 13. CORE-001 / CORE-003 / CORE-004 核心流程的「量」与「缓存键」
 * ================================================================== */
console.log('\n[13] CORE-001/003/004 核心流程')

{
  const h = require(path.join(ROOT, 'utils/hairstyles.js'))

  // CORE-003 / CORE-004：款式与发色的数量、id 唯一性（用户真的能全部切到）
  ok('CORE-003 恰好 10 款发型', h.HAIR_STYLES.length === 10, h.HAIR_STYLES.length)
  ok('CORE-003 款式 id 唯一（底部卡片不会撞 key）',
    new Set(h.HAIR_STYLES.map(function (s) { return s.id })).size === h.HAIR_STYLES.length)
  ok('CORE-004 恰好 12 种发色', h.HAIR_COLORS.length === 12, h.HAIR_COLORS.length)
  ok('CORE-004 发色 id 唯一', new Set(h.HAIR_COLORS.map(function (c) { return c.id })).size === h.HAIR_COLORS.length)

  // CORE-003「无残留」的关键：烘焙缓存键必须同时包含款与色。
  //   只含 styleId → 换色后仍拿到旧颜色的位图（画面不更新）；
  //   只含 colorId → 换款后残留上一款的头发。
  ok('CORE-003 烘焙缓存键含 styleId 与 colorId',
    /const key = styleId \+ '\|' \+ colorId/.test(HAIRSTYLES_JS),
    (HAIRSTYLES_JS.match(/const key = styleId [^;]*/) || [''])[0])
  // 预分桶路径是**几何**、与颜色无关，按 styleId 缓存是对的（换色只改 fillStyle）
  ok('CORE-004 分桶缓存只按款复用（与颜色无关，换色改 fillStyle）',
    /only.*style.*color|只跟发型有关/.test(HAIRSTYLES_JS) || /function getBuckets\(styleId\)/.test(HAIRSTYLES_JS))

  // CORE-001：取景框几何只从 faceFit.guideFrame 来，且页面进画布就设 show
  ok('CORE-001 取景框几何来自 faceFit.guideFrame', /faceFit\.guideFrame\(self\.cw, self\.ch\)/.test(TRYON_JS))
  ok('CORE-001 画布就绪即显示取景框（不必等相机）', /guide: \{[^}]*show: true/s.test(TRYON_JS))
  ok('CORE-001 取景框位置在屏幕上方约 40%', /GUIDE_CY_RATIO = 0\.40/.test(fs.readFileSync(path.join(ROOT, 'utils/face-fit.js'), 'utf8')))
}

/* ==================================================================
 * 14. PERF-012 内存不持续增长：三类缓存的容量都要有界
 * ================================================================== */
console.log('\n[14] PERF-012 缓存有界')

{
  // 三类缓存的**上限必须是具体的小数字**，而不是「有这个常量」。
  // 变异测试（assert-quality B7）就抓到过这一版：原先只断言 BUCKET_MAX
  // 这个标识符存在，把 4 改成 400 照样绿 —— 那等于没测。
  // 这里改成解析真实取值并给上限，内存边界才真正被守住。
  const geomMax = Number((HAIRSTYLES_JS.match(/const GEOM_HIGH_MAX = ([0-9]+)/) || [])[1]) || 0
  const bakeMax = Number((HAIRSTYLES_JS.match(/const BAKE_MAX = ([0-9]+)/) || [])[1]) || 0
  const bucketMax = Number((HAIRSTYLES_JS.match(/const BUCKET_MAX = ([0-9]+)/) || [])[1]) || 0

  ok('PERF-012 几何缓存命中上限是具体小数字', /const GEOM_HIGH_MAX = [0-9]+/.test(HAIRSTYLES_JS))
  ok('PERF-012 几何缓存按 LRU 淘汰（超限 shift 最旧）',
    /while \(GEOM_ORDER\.length > GEOM_HIGH_MAX\)[\s\S]{0,80}GEOM_ORDER\.shift\(\)/.test(HAIRSTYLES_JS))
  ok('PERF-012 烘焙位图上限 = 5 张', bakeMax === 5, 'BAKE_MAX=' + bakeMax)
  ok('PERF-012 分桶缓存上限 = 4 份', bucketMax === 4, 'BUCKET_MAX=' + bucketMax)
  ok('PERF-012 分桶缓存超限会删掉最旧的一份',
    /while \(BUCKET_ORDER\.length > BUCKET_MAX\)[\s\S]{0,80}delete bucketCache\[old\]/.test(HAIRSTYLES_JS))
  ok('PERF-012 几何缓存上限不超过 8 份（每份约 1.6MB，8 份约 13MB 是低端机可接受的上限）', geomMax > 0 && geomMax <= 8, 'GEOM_HIGH_MAX=' + geomMax)
  ok('PERF-012 页面 onHide 释放烘焙位图（去记录页不白占内存）',
    /clearBakeCache\(\)/.test(methodBody(TRYON_JS, 'onHide')))
}

/* ==================================================================
 * 15. UI-006 / UI-008 / UI-009 收起小条与屏幕形态
 * ================================================================== */
console.log('\n[15] UI-006/008/009 屏幕形态')

{
  // UI-006 推荐卡收起后留一行小条，点它能重新展开
  ok('UI-006 收起态有独立小条节点',
    /wx:if="{{rec\.show && !rec\.expanded && !adjustMode}}"/.test(TRYON_WXML))
  ok('UI-006 点小条能重新展开', /bindtap="expandRec"/.test(TRYON_WXML) && /expandRec\(\)/.test(TRYON_JS))

  // UI-008 折叠屏/平板/分屏：onResize 必须重算画布与取景框，否则框停在旧位置
  const resize = methodBody(TRYON_JS, 'onResize')
  ok('UI-008 onResize 重算画布与取景框', /initCanvas\(\)/.test(resize), resize.replace(/\s+/g, ' ').slice(0, 70))
  ok('UI-008 onResize 先收起展开的推荐卡（免得更挤）', /collapseRec\(\)/.test(resize))
  ok('UI-008 重算时显式重置 canvas 变换（免得多叠一层 scale）',
    /if \(ctx\.setTransform\) ctx\.setTransform\(1, 0, 0, 1, 0, 0\)/.test(TRYON_JS))

  // UI-009 横屏：取景框按屏高封顶，不越界
  const fit = fs.readFileSync(path.join(ROOT, 'utils/face-fit.js'), 'utf8')
  ok('UI-009 取景框高度按屏高封顶（横屏不越界）',
    /GUIDE_H_MAX_RATIO = 0\.46/.test(fit) && /Math\.min\([\s\S]{0,80}ch \* GUIDE_H_MAX_RATIO/.test(fit))
}

/* ==================================================================
 * 输出
 * ================================================================== */
console.log('')
console.log('[手工用例的代码化判定] ' + pass + ' 通过 / ' + fail + ' 失败')
if (fail) {
  console.log('')
  failures.forEach(function (f) { console.log('  FAIL  ' + f) })
  process.exitCode = 1
} else {
  console.log('  UX-001/002/003/005/006/007/008/009/011 · CORE-001/003/004/011/012 · PERF-007/008/010/012 · UI-003/006/008/009')
}
