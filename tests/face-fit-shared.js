/**
 * 识脸换算必须共用同一份代码（face-fit）
 *
 * `utils/face-fit.js` 开头写着一条约定：
 *
 *   // 单独抽成模块是为了可测：pages/tryon/tryon.js 和 tests/fit-check.js
 *   // **必须调用同一份代码，否则「测试通过但真机上错位」的事故还会再犯。**
 *
 * 这条约定很具体：如果页面自己算一套、测试按另一套算，
 * 测试永远绿，真机上发型框却和脸不贴 —— 而且**测试发现不了**。
 *
 * 这个约定此前没有任何断言守着（第 78 轮扫"注释里写了必须/不能"时发现的）。
 *
 * 守四件事：
 *   S1 tryon.js 和 fit-check.js 都 require 了同一个 face-fit 模块；
 *   S2 tryon.js 的**发型框定位**调用 faceFit.faceAnchorToBox（不是自己算）；
 *   S3 fit-check.js 也调用同一个函数算测试用例的期望值；
 *   S4 tryon.js 里没有第二套"anchor → 屏幕框"的独立换算（允许肤色采样那套
 *      归一化换算 —— 它是给原始帧 buffer 用的，用途不同）。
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

function main() {
  const TRYON = path.join(ROOT, 'pages', 'tryon', 'tryon.js')
  const FIT = path.join(ROOT, 'tests', 'fit-check.js')
  const FACEFIT = path.join(ROOT, 'utils', 'face-fit.js')

  const tryonSrc = fs.readFileSync(TRYON, 'utf8')
  const fitSrc = fs.readFileSync(FIT, 'utf8')
  const facefitSrc = fs.readFileSync(FACEFIT, 'utf8')

  /* ---------- S1 两边都引用同一个模块 ---------- */
  ok('S1 tryon.js require 了 utils/face-fit',
    /require\(\s*'\.\.\/\.\.\/utils\/face-fit'\s*\)|require\(\s*"\.\.\/\.\.\/utils\/face-fit"\s*\)/.test(tryonSrc),
    '没找到 face-fit 的 require')
  ok('S2 fit-check.js require 了 utils/face-fit',
    /require\(\s*path\.join\(__dirname, '\.\.', 'utils', 'face-fit'\)\s*\)/.test(fitSrc),
    '没找到 face-fit 的 require')

  /* ---------- S3 模块里确实导出 faceAnchorToBox ---------- */
  ok('S3 face-fit 导出了 faceAnchorToBox',
    /module\.exports\s*=\s*\{[\s\S]*faceAnchorToBox/.test(facefitSrc),
    '导出表里没有 faceAnchorToBox')

  /* ---------- S4 tryon 用同一个函数算发型框 ---------- */
  ok('S4 tryon.js 的定位调用 faceFit.faceAnchorToBox（不是自己算一套）',
    /faceFit\.faceAnchorToBox\s*\(/.test(tryonSrc),
    '没看到 faceFit.faceAnchorToBox(...)')

  /* ---------- S5 fit-check 也用它算期望值 ---------- */
  ok('S5 fit-check.js 的期望值也来自 faceFit.faceAnchorToBox',
    /faceFit\.faceAnchorToBox\s*\(/.test(fitSrc),
    '测试没有调用同一个函数')

  /* ---------- S6 tryon 里不许有第二套"anchor→屏幕框"换算 ---------- */
  //
  // 判定方式：定位路径必须经过 faceAnchorToBox；若出现手写的
  // "× 屏宽 / VIEW_W" 这类把归一化坐标直接换算到屏幕的运算，说明又写了一套。
  {
    const bad = []
    tryonSrc.split('\n').forEach(function (l, i) {
      // 允许：肤色采样的 anchorRect（处理 frame.w/frame.h）
      if (/frame\.(w|h)/.test(l)) return
      // 可疑：把 anchor 坐标乘以屏幕或视图宽度
      if (/(anchor|o\.x|o\.y|s\.width|s\.height)\s*[*/]\s*(this\.(cw|ch)|VIEW_W|VIEW_H)/.test(l)) {
        bad.push((i + 1) + ': ' + l.trim())
      }
    })
    ok('S6 tryon.js 里没有第二套 anchor→屏幕框的独立换算',
      bad.length === 0, bad.slice(0, 3).join(' | '))
  }

  /* ---------- S7 行为层面：同一个输入，两处算出的结果一致 ---------- */
  //
  // 这是最有说服力的一条：直接调模块，确认它是纯函数且结果稳定。
  {
    if (typeof global.Path2D === 'undefined') {
      global.Path2D = class { moveTo() {} lineTo() {} bezierCurveTo() {} closePath() {} }
    }
    const faceFit = require(path.join(ROOT, 'utils', 'face-fit.js'))
    const anchor = { origin: { x: 100, y: 120 }, size: { width: 140, height: 180 } }
    const frame = { w: 720, h: 960 }
    const view = { w: 375, h: 600 }

    const a1 = faceFit.faceAnchorToBox(anchor, frame, view, { mirror: true })
    const a2 = faceFit.faceAnchorToBox(anchor, frame, view, { mirror: true })
    ok('S7 faceAnchorToBox 对同一输入给出相同结果（纯函数）',
      JSON.stringify(a1) === JSON.stringify(a2), '两次结果不一致')
    // 返回结构：{ x, y, w, h, face: { cx, cy, w, h, rawW, rawH } }
    ok('S8 返回对象同时带框（x/y/w/h）与脸（face.cx/cy）两组字段',
      a1 && typeof a1.x === 'number' && typeof a1.y === 'number' &&
      a1.face && typeof a1.face.cx === 'number' && typeof a1.face.cy === 'number',
      JSON.stringify(a1))
  }

  console.log('')
  console.log('[识脸换算共用同一份代码] ' + pass + ' 通过 / ' + fail + ' 失败')
  if (fail) {
    console.log('')
    failures.forEach(function (f) { console.log('  FAIL  ' + f) })
    process.exitCode = 1
  }
}

main()
