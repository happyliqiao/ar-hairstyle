/**
 * 视觉层不遮挡交互（layout-layer）
 *
 * 起因：第 4 轮发现 `.toast` 用 `position: fixed; bottom: 46%; z-index: 200`
 * 盖在底部面板（z-index 10）之上，而它没有 `pointer-events: none` ——
 * 提示出现的 2~4 秒里，被它压住的色带/款式卡片点下去没反应。
 * 修掉之后，这一轮把「哪些层该吃点击、哪些层必须穿透」整理成可执行断言，
 * 免得下一处同类问题又要靠肉眼发现。
 *
 * 判定原则只有一条：
 *   **纯提示/纯装饰的层，必须 `pointer-events: none`；
 *     承担交互的层（遮罩、按钮、面板），绝不能写成 none。**
 *
 * 注意：解析 wxss 前**必须先去掉注释**。注释里经常写「占着 z-index: 0」
 * 这类说明，直接正则会把注释里的数字当成真实取值（本套件第一版就误报过）。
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

/** 去掉 wxss 注释 */
function strip(src) {
  return String(src).replace(/\/\*[\s\S]*?\*\//g, '')
}

/** 取某个选择器的声明块（去注释后） */
function block(src, sel) {
  const clean = strip(src)
  const name = sel.slice(1).replace(/\./g, '\\.')
  const re = new RegExp('\\' + sel[0] + name + '\\s*\\{([^}]*)\\}')
  const m = clean.match(re)
  return m ? m[1].replace(/\s+/g, ' ').trim() : ''
}

function num(decl, prop, dflt) {
  const m = decl.match(new RegExp(prop + ':\\s*([0-9]+)'))
  return m ? Number(m[1]) : dflt
}

const TRYON_WXSS = fs.readFileSync(path.join(ROOT, 'pages/tryon/tryon.wxss'), 'utf8')

/* ==================================================================
 * A. 纯视觉层必须穿透触摸
 * ================================================================== */
console.log('\n[A] 纯提示/装饰层不拦截点击')

// 上下渐隐：只是为了压在视频上让白字可读，本身没有任何可点内容
;['.fade-top', '.fade-bottom'].forEach(function (sel) {
  const b = block(TRYON_WXSS, sel)
  ok('A1 ' + sel + ' 有 pointer-events:none', /pointer-events:\s*none/.test(b), b.slice(0, 70))
})

// 取景框只是一条参考线；它的 hint 也是给眼睛看的，不该抢走画布上的拖动
{
  const b = block(TRYON_WXSS, '.face-guide')
  ok('A2 .face-guide 有 pointer-events:none', /pointer-events:\s*none/.test(b), b.slice(0, 70))
}

// toast：第 4 轮修的正是它（bottom:46% 正压着色带）
{
  const b = block(TRYON_WXSS, '.toast')
  ok('A3 .toast 有 pointer-events:none', /pointer-events:\s*none/.test(b), b.slice(0, 70))
  // 同时确认它确实停在会盖住底部面板的高度上，否则这条断言失去意义
  ok('A4 .toast 停在 bottom:46%（确实会压到面板）', /bottom:\s*46%/.test(b), b.slice(0, 50))
}

// 离屏合成画布：purely offscreen，绝不该参与命中测试
{
  const b = block(TRYON_WXSS, '.compose-canvas')
  ok('A5 .compose-canvas 有 pointer-events:none', /pointer-events:\s*none/.test(b), b.slice(0, 70))
}

/* ==================================================================
 * B. 承担交互的层不能被穿透
 * ================================================================== */
console.log('\n[B] 交互层不能写成 pointer-events:none')

;['.sheet-mask', '.guide-mask'].forEach(function (sel) {
  const b = block(TRYON_WXSS, sel)
  ok('B1 ' + sel + ' 不被 pointer-events:none 关掉点击',
    b !== '' && !/pointer-events:\s*none/.test(b), b.slice(0, 70))
})

{
  const b = block(TRYON_WXSS, '.panel')
  ok('B2 .panel（底部操作区）保持可点', b !== '' && !/pointer-events:\s*none/.test(b), b.slice(0, 70))
}

{
  const b = block(TRYON_WXSS, '.topbar')
  ok('B3 .topbar（返回/换摄像头）保持可点', b !== '' && !/pointer-events:\s*none/.test(b), b.slice(0, 70))
}

/* ==================================================================
 * C. 层级关系：遮罩要盖住被遮的东西，提示要压在操作区之上
 * ================================================================== */
console.log('\n[C] 层级顺序')

{
  const camZ = num(block(TRYON_WXSS, '.cam'), 'z-index', 0)
  const camOffZ = num(block(TRYON_WXSS, '.cam-off'), 'z-index', -1)
  ok('C1 相机断流遮罩盖在相机层之上', camOffZ >= camZ + 1,
    '.cam=' + camZ + ' .cam-off=' + camOffZ)
}

{
  const panelZ = num(block(TRYON_WXSS, '.panel'), 'z-index', 10)
  const toastZ = num(block(TRYON_WXSS, '.toast'), 'z-index', 200)
  ok('C2 toast 在面板之上（看得见）', toastZ > panelZ, 'panel=' + panelZ + ' toast=' + toastZ)
  // 看得见 + 不吃点击 = A3 那条；两条合起来才是「既不挡视线也不挡手」
  ok('C3 toast 高于面板时必须有 pointer-events:none（否则挡住操作）',
    toastZ <= panelZ || /pointer-events:\s*none/.test(block(TRYON_WXSS, '.toast')))
}

{
  const sheetZ = num(block(TRYON_WXSS, '.sheet-mask'), 'z-index', 100)
  const guideZ = num(block(TRYON_WXSS, '.guide-mask'), 'z-index', 150)
  ok('C4 新手指引盖在发型详情之上', guideZ > sheetZ, 'sheet=' + sheetZ + ' guide=' + guideZ)
}

{
  const panelZ = num(block(TRYON_WXSS, '.panel'), 'z-index', 10)
  const locateTop = num(block(TRYON_WXSS, '.locate-card'), 'top', 30)
  // 手动定位卡是**可点的按钮**，它必须落在面板上方的空区，不能被面板压住
  ok('C5 手动定位卡位于面板上方（top <= 45%）', locateTop <= 45, 'top=' + locateTop + '%')
  ok('C6 手动定位卡层级低于全屏遮罩（详情/引导打开时会被盖住）',
    num(block(TRYON_WXSS, '.locate-card'), 'z-index', 8) < 100)
}

/* ==================================================================
 * D. 其它页面的全屏遮罩
 * ================================================================== */
console.log('\n[D] 隐私弹窗遮罩')

{
  const p = fs.readFileSync(path.join(ROOT, 'components/privacy-gate/index.wxss'), 'utf8')
  const b = block(p, '.pg-mask')
  ok('D1 隐私遮罩是交互层（不能被穿透）', b !== '' && !/pointer-events:\s*none/.test(b), b.slice(0, 70))
  ok('D2 隐私遮罩 z-index 足够高', num(b, 'z-index', 0) >= 100, 'z=' + num(b, 'z-index', 0))
}

/* ---------- 输出 ---------- */
console.log('')
console.log('[视觉层与交互] ' + pass + ' 通过 / ' + fail + ' 失败')
if (fail) {
  console.log('')
  failures.forEach(function (f) { console.log('  FAIL  ' + f) })
  process.exitCode = 1
} else {
  console.log('  纯视觉层穿透 · 交互层不穿透 · 层级顺序 · 隐私遮罩')
}
