// 第 01 轮：镜像必须翻转造型本身，且拍照沿用预览框。
const hs = require('../utils/hairstyles')
let pass = 0, fail = 0
function ck(name, ok, detail) {
  if (ok) { pass++; console.log('  ok   ' + name) }
  else { fail++; console.log('  FAIL ' + name + (detail ? ' [' + detail + ']' : '')) }
}
function mock() {
  const ops = []
  const grad = { addColorStop() {} }
  const target = {
    ops: ops,
    save() { ops.push(['save']) }, restore() { ops.push(['restore']) },
    translate(x, y) { ops.push(['translate', x, y]) },
    scale(x, y) { ops.push(['scale', x, y]) },
    clearRect() {}, drawImage() { ops.push(['drawImage']) },
    createRadialGradient() { return grad }, createLinearGradient() { return grad }
  }
  return new Proxy(target, {
    get(obj, key) {
      if (key in obj) return obj[key]
      return function () {}
    },
    set(obj, key, value) { obj[key] = value; return true }
  })
}
global.wx = {
  createOffscreenCanvas(o) {
    const c = mock()
    c.width = o.width; c.height = o.height
    c.getContext = () => c
    return c
  }
}
const ctx = mock()
const box = { x: 20, y: 30, w: 160, h: 192, mirror: true }
hs.drawHair(ctx, box, 'ponytail', 'black', 1)
const flipped = ctx.ops.some(o => o[0] === 'scale' && o[1] === -1 && o[2] === 1)
ck('M1 镜像绘制含水平反向', flipped)
const center = ctx.ops.some(o => o[0] === 'translate' && o[1] === 100 && o[2] === 126)
ck('M2 镜像围绕造型中心，不挪位置', center)
const ctx2 = mock()
hs.drawHair(ctx2, { x: 20, y: 30, w: 160, h: 192 }, 'ponytail', 'black', 1)
ck('M3 默认不镜像', !ctx2.ops.some(o => o[0] === 'scale' && o[1] === -1))
const src = require('fs').readFileSync(require('path').join(__dirname, '../pages/tryon/tryon.js'), 'utf8')
ck('M4 拍照映射保留镜像标志', /mapped[\s\S]{0,260}mirror:\s*!!box\.mirror/.test(src))

/* ---------- M5/M6：对称发型的「左右镜像锁定」 ----------
 *
 * 上面 M1~M4 测的是**整张画布的镜像绘制**（用户切到后置/拍照时的左右翻转）。
 * 还有另一层容易被忽略的镜像：**对称发型自身**的左半边必须与右半边完全对称。
 *
 * 造型是逐束生成的，左侧和右侧各生成一批发丝。如果右半边不是左半边
 * 严格镜像出来的（而是各自随机），后脑勺两侧的发量会一边厚一边薄，
 * 转头看侧面时最明显 —— 像被剪歪了。
 *
 * 代码里靠 hair-engine 的 mirrorLock(p) 把点 [x,y,...] 翻成 [200-x,y,...] 来实现。
 * 之前这层一次都没被测过：把它改成恒等（不翻转），4 条断言全都还是绿的。
 */
{
  const E = require(require('path').join(__dirname, '../utils/hair-engine'))
  const inP = [12, 34, 56, 78, 90, 120, 144, 160]
  const out = E.mirrorLock(inP)

  // 每个 x 都要翻成 200-x，每个 y 保持不动
  const expect = [200 - 12, 34, 200 - 56, 78, 200 - 90, 120, 200 - 144, 160]
  ck('M5 mirrorLock 把每个 x 翻成 200-x（y 不变）',
    out.length === inP.length && expect.every(function (v, i) { return out[i] === v }),
    JSON.stringify(out))

  // 翻两次必须回到原点（对称性）
  const twice = E.mirrorLock(out)
  ck('M6 连翻两次回到原坐标（镜像是对合的）',
    twice.every(function (v, i) { return v === inP[i] }), JSON.stringify(twice))

  // 造型中心 cx=100：中轴上的点不该被挪走
  ck('M7 中轴点 x=100 翻转后原地不动', E.mirrorLock([100, 50])[0] === 100,
    String(E.mirrorLock([100, 50])[0]))
}

console.log(fail ? '失败 ' + fail : '全部通过 (' + pass + ')')
process.exit(fail ? 1 : 0)
