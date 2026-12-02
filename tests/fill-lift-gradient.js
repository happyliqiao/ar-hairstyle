/**
 * 羊毛卷底色抬升的「渐变序列」验证（fill-lift-gradient）
 *
 * `qa/known-gaps.md` 盲区 1 记录的事实是：
 *   fillLift 只影响 `ctx.fillStyle` 那层**底色渐变**，而 curly-volume 的 F3
 *   断言看的是 `s.tone`（发丝亮度），两者是独立路径 ——
 *   把 fillLift 改成 -0.06，F3 照样绿。
 *
 * 当时的结论是"要做像素采样才能覆盖，成本高"。
 * 但实际需要的不是像素：**底色是渐变**，而渐变的每个颜色停靠点都是可读的。
 * 只要记录 `createRadialGradient` + `addColorStop` 的调用，
 * 就能断言"卷缝那层的亮度不低于某个下限"，而不必真的光栅化。
 *
 * 这里做的就是这件事：拦截 canvas 的渐变调用，检查羊毛卷底色渐变的
 * 最低亮度是否被 fillLift 抬起来了。
 */
const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '..')

let pass = 0
let fail = 0

function ok(name, cond, extra) {
  if (cond) pass++
  else { fail++; console.log('  FAIL  ' + name + (extra ? '  -> ' + extra : '')) }
}

/* ---------- 桩：记录渐变与填充 ─---------- */

global.wx = {
  getStorageSync() { return '' },
  setStorageSync() {},
  removeStorageSync() {}
}
if (typeof global.Path2D === 'undefined') {
  global.Path2D = class { moveTo() {} lineTo() {} bezierCurveTo() {} closePath() {} }
}

const gradLog = []

function toLum(c) {
  // 支持 #rrggbb / rgb(...) 两种写法
  let r, g, b
  if (typeof c === 'string' && c[0] === '#') {
    const h = c.slice(1)
    r = parseInt(h.slice(0, 2), 16)
    g = parseInt(h.slice(2, 4), 16)
    b = parseInt(h.slice(4, 6), 16)
  } else {
    const m = String(c).match(/rgb\(([^)]+)\)/)
    if (!m) return null
    const p = m[1].split(',').map(function (x) { return Number(x.trim()) })
    r = p[0]; g = p[1]; b = p[2]
  }
  if (!isFinite(r) || !isFinite(g) || !isFinite(b)) return null
  // 感知亮度（够用来判"是不是纯黑"）
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255
}

function makeCtx() {
  const ctx = {
    createRadialGradient() {
      const stops = []
      const grad = {
        stops: stops,
        addColorStop(off, color) { stops.push({ off: off, color: color }) }
      }
      gradLog.push(grad)
      return grad
    },
    createLinearGradient() { return { addColorStop() {} } },
    save() {}, restore() {}, scale() {}, translate() {}, rotate() {},
    beginPath() {}, closePath() {}, moveTo() {}, lineTo() {}, bezierCurveTo() {},
    arc() {}, ellipse() {}, quadraticCurveTo() {}, rect() {}, fillRect() {},
    fill() {}, stroke() {}, clip() {}, clearRect() {},
    drawImage() {},
    measureText() { return { width: 10 } },
    fillText() {}, setTransform() {},
    fillStyle: '', strokeStyle: '', lineWidth: 1, lineCap: '', lineJoin: '',
    globalAlpha: 1, globalCompositeOperation: ''
  }
  return ctx
}

function main() {
/* ---------- 跑一次羊毛卷绘制 ---------- */

const hs = require(path.join(ROOT, 'utils/hairstyles.js'))

const BOX = { x: 20, y: 30, w: 160, h: 192 }

function drawCurly() {
  gradLog.length = 0
  const ctx = makeCtx()
  hs.drawHair(ctx, BOX, 'curly', 'black', 1)
  return gradLog.slice()
}

const grads = drawCurly()

/* ================= A. 必须真的画出了一层径向底色渐变 ================= */
ok('A1 羊毛卷绘制产生了径向渐变', grads.length >= 1, 'count=' + grads.length)

if (grads.length === 0) {
  console.log('')
  console.log('[羊毛卷底色渐变] ' + pass + ' 通过 / ' + (fail + 1) + ' 失败')
  process.exitCode = 1
  return
}

/* ================= B. 找「底色」那一层：4 个停靠点、最内圈接近 ramp.base ================= */
//
// hairstyles.js 里底色渐变是这样写的：
//   g.addColorStop(0,    E.shade(ramp.base, -0.06 + lift))
//   g.addColorStop(0.42, E.shade(ramp.base, -0.22 + lift * 0.85))
//   g.addColorStop(0.78, E.shade(ramp.base, -0.40 + lift * 0.7))
//   g.addColorStop(1,    E.shade(ramp.shadow, lift))
//
// 判据：4 个停靠点里，**最暗的一档**必须被 lift 抬到明显高于纯黑。

const base = grads.filter(function (g) { return g.stops.length >= 4 })
ok('B1 存在 4 个停靠点的底色渐变', base.length >= 1, 'count=' + base.length)

if (base.length === 0) {
  console.log('')
  console.log('[羊毛卷底色渐变] ' + pass + ' 通过 / ' + (fail + 1) + ' 失败')
  process.exitCode = 1
  return
}

const g0 = base[0]
const lums = g0.stops.map(function (s) { return toLum(s.color) })
const known = lums.filter(function (x) { return x !== null })

ok('B2 底色渐变的颜色都能解析出亮度', known.length === lums.length,
  JSON.stringify(lums))

const minLum = Math.min.apply(null, known)

// 实测两组数据：
//   正常（fillLift=0.34）：最暗 0.0888
//   故障（fillLift=-0.06）：最暗 0.0361   ← 卷缝变纯黑的那一版
//
// 第一版下限写成 0.015，故障值 0.0361 照样通过 —— 又犯了第 19 轮同一个错：
// **阈值贴着"不是纯黑"留余量，卡不住已知最坏值**。
// 改取正常值与故障值之间：0.06。
ok('B3 底色最暗一档不低于 0.06（正常 0.0888 / 卷缝全黑时 0.0361）', minLum >= 0.06,
  'minLum=' + minLum.toFixed(4))

ok('B4 底色最亮一档明显高于最暗一档（渐变有层次，不是一整块黑）',
  Math.max.apply(null, known) - minLum > 0.02,
  'range=' + (Math.max.apply(null, known) - minLum).toFixed(4))

/* ================= C. 打印实测值，便于后续回归对照 ================= */
console.log('\n[C] 羊毛卷底色渐变实测')
g0.stops.forEach(function (s) {
  console.log('    停靠点 ' + s.off + '  ' + s.color + '  亮度 ' + (toLum(s.color) || 0).toFixed(4))
})
console.log('    最暗 ' + minLum.toFixed(4) + '（下限 0.06）')

console.log('')
console.log('[羊毛卷底色渐变] ' + pass + ' 通过 / ' + fail + ' 失败')
if (fail) process.exitCode = 1

}

main()
