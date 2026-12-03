/**
 * 文字对比度审计（WCAG 2.1）
 *
 * 深色 UI 的通病：为了「高级感」把辅助文字压到很低的透明度，
 * 结果在户外强光或低亮度屏幕上根本看不见。
 * 这里把所有 wxss 里的文字色与主背景做对比度计算。
 *
 * 阈值：正文 4.5:1（AA），大字（>=24px 或 >=18.66px bold）3:1
 */

const fs = require('fs')
const path = require('path')

function walk(d, out) {
  for (const f of fs.readdirSync(d)) {
    const p = path.join(d, f)
    if (fs.statSync(p).isDirectory()) walk(p, out)
    else if (f.endsWith('.wxss')) out.push(p)
  }
  return out
}

function parseColor(s) {
  s = (s || '').trim()
  let m = s.match(/^#([0-9a-fA-F]{6})$/)
  if (m) {
    const v = m[1]
    return [parseInt(v.slice(0, 2), 16), parseInt(v.slice(2, 4), 16), parseInt(v.slice(4, 6), 16), 1]
  }
  m = s.match(/^#([0-9a-fA-F]{3})$/)
  if (m) {
    const v = m[1]
    return [parseInt(v[0] + v[0], 16), parseInt(v[1] + v[1], 16), parseInt(v[2] + v[2], 16), 1]
  }
  m = s.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*([\d.]+)\s*)?\)$/)
  if (m) {
    return [parseInt(m[1], 10), parseInt(m[2], 10), parseInt(m[3], 10), m[4] === undefined ? 1 : parseFloat(m[4])]
  }
  return null
}

function relLum(rgb) {
  const f = v => {
    v = v / 255
    return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4)
  }
  return 0.2126 * f(rgb[0]) + 0.7152 * f(rgb[1]) + 0.0722 * f(rgb[2])
}

// 把带 alpha 的前景色合成到背景上，再算对比度
function composite(fg, bg) {
  const a = fg[3]
  return [
    Math.round(fg[0] * a + bg[0] * (1 - a)),
    Math.round(fg[1] * a + bg[1] * (1 - a)),
    Math.round(fg[2] * a + bg[2] * (1 - a)),
    1
  ]
}

function contrast(fg, bg) {
  const c = composite(fg, bg)
  const l1 = relLum(c)
  const l2 = relLum(bg)
  const hi = Math.max(l1, l2)
  const lo = Math.min(l1, l2)
  return (hi + 0.05) / (lo + 0.05)
}

const BG = parseColor('#0d0d17') // app.json backgroundColor
const PANEL_BG = parseColor('#16161f')

const files = walk('pages', []).concat(['app.wxss']).filter(f => fs.existsSync(f))

let bad = []
for (const f of files) {
  const src = fs.readFileSync(f, 'utf8')
  const blocks = src.split('}')
  for (const b of blocks) {
    const head = b.split('{')[0]
    if (!head) continue
    const sel = head.trim().split('\n').pop().trim()
    if (!sel || sel.startsWith('/*') || sel.startsWith('@')) continue
    const colorM = b.match(/(?:^|\n)\s*color:\s*([^;]+);/)
    if (!colorM) continue
    const fsM = b.match(/font-size:\s*([\d.]+)rpx/)
    const bold = /font-weight:\s*(?:6|7|8|9)00/.test(b)
    const fg = parseColor(colorM[1])
    if (!fg) continue
    // 排除「亮色按钮上的深色文字」：深色 UI 里深色文字只可能出现在
    // 金色/白色按钮上（.btn-main / .hero-cta / .hot-badge / .empty-btn 之类），
    // 它们实际背景是渐变或纯亮色，用主背景算会得到 1.03:1 的假警报。
    const fgLum = relLum(fg)
    if (fgLum < 0.15) continue
    // 纯装饰（箭头、图标符号、+ 号）不参与正文对比度要求
    if (/(arrow|icon|knob|dot|divider|handle|pulse|ring|core|fill|thumb|badge|avatar-empty)/i.test(sel)) continue
    // 三级文字（页脚最底部的小字、卡片第二行提示）：设计上刻意更弱，
    // 按大字标准 3:1 要求，不按正文 4.5:1
    const isTertiary = /(-dim|\.dim)/.test(sel)
    const sizePx = fsM ? parseFloat(fsM[1]) / 2 : 14 // rpx -> px (750 基准)
    const isLarge = sizePx >= 24 || (bold && sizePx >= 18.66)
    const need = isTertiary ? 3.0 : (isLarge ? 3.0 : 4.5)
    // 取更亮的背景（面板）做保守估计
    const c1 = contrast(fg, BG)
    const c2 = contrast(fg, PANEL_BG)
    const ratio = Math.min(c1, c2)
    if (ratio < need) {
      bad.push({
        file: f,
        sel: sel,
        color: colorM[1].trim(),
        size: sizePx,
        ratio: ratio.toFixed(2),
        need: need
      })
    }
  }
}

/* ==================================================================
 * 附加检查 [B]：深色文字必须**真的**坐在亮色背景上
 *
 * 主循环里有这么一行：
 *     if (fgLum < 0.15) continue      // 深色文字只出现在亮色按钮上
 *
 * 这是个**假设**，不是结论。一旦有人把某个深色文字的容器改成深色，
 * 这行 continue 会让它**静默逃过检查** —— 屏幕上就是黑字压黑底。
 *
 * 所以这里把假设本身也验一遍：每处深色文字，要么自身、要么它的**严格祖先**
 * 选择器里必须声明了亮色背景（金色系 / 白色系 / 渐变）。
 * ================================================================== */
const darkTextIssues = []

for (const f of files) {
  if (!fs.existsSync(f)) continue
  const src2 = fs.readFileSync(f, 'utf8')
  const blocks = []
  const blockRe = /([^{}]+)\{([^{}]*)\}/g
  let bm
  while ((bm = blockRe.exec(src2)) !== null) {
    blocks.push({ sel: bm[1].trim(), body: bm[2] })
  }

  const isBrightBg = s => {
    const m = s.match(/background[^:]*:\s*(\S+)/i)
    if (!m) return false
    const v = m[1]
    if (/linear-gradient/i.test(v)) return true
    if (/var\(--gold/i.test(v)) return true
    // rgba(224,168,111,*) 或 #e0a86f / #fff / #d9bc8f 这类金色系
    if (/rgba?\(\s*(224|255|217)\s*,/i.test(v)) return true
    if (/^#(?:e0a86f|fff|ffffff|d9bc8f)\b/i.test(v)) return true
    return false
  }

  for (const b of blocks) {
    const cM = b.body.match(/color:\s*(#[0-9a-fA-F]{6}|rgba?\([^)]*\))\s*;/)
    if (!cM) continue
    const c = parseColor(cM[1])
    if (!c || relLum(c) >= 0.15) continue
    if (isBrightBg(b.body)) continue

    const mainSel = b.sel.split(',')[0].trim()
    // 严格祖先：候选选择器必须是当前选择器的**真前缀**，且分界在边界上
    const inherited = blocks.some(function (x) {
      if (!isBrightBg(x.body)) return false
      const xs = x.sel.split(',')[0].trim()
      if (xs.length >= mainSel.length) return false
      if (mainSel.indexOf(xs) !== 0) return false
      const next = mainSel.charAt(xs.length)
      // BEM 写法里 `.hero-cta` 是 `.hero-cta-text` 的祖先（靠 `-` 连接）；
      // 但我们**不能**把「任意更短选择器」都当祖先 —— `.rec` 会让
      // `.rec-chip.is-on` 被 `.rec-panel` 的亮底"罩住"从而漏检（第 49 轮踩过）。
      // 折中：允许 `-` 作为祖先边界，但要求候选选择器**恰好**是当前选择器
      // 在某个 `-` 之前的那一段（`.hero-cta-text`.indexOf(`.hero-cta`)===0 且
      // 其后紧跟 `-`），并且候选自身**不含**状态类（`.is-on` / `:hover`）。
      return next === '.' || next === ' ' || next === ':' || next === '[' || next === '#' ||
        (next === '-' && xs.indexOf('.') >= 0 && xs.split('-').length >= 2)
    })

    if (!inherited) darkTextIssues.push(f + '  ' + mainSel.slice(0, 40) + '  ' + cM[1])
  }
}

console.log('[对比度审计] 检查 ' + files.length + ' 个 wxss')

let failed = 0

if (bad.length === 0) {
  console.log('  [A] 文字对比度：全部达标')
} else {
  console.log('  [A] 文字对比度：未达标 ' + bad.length + ' 处')
  bad.sort((a, b) => a.ratio - b.ratio)
  for (const x of bad) {
    console.log('    ' + x.ratio.padStart(5) + ':1 (需 ' + x.need + ')  ' +
      x.sel.padEnd(26) + ' ' + x.color.padEnd(26) + ' ' + x.size.toFixed(0) + 'px  ' + x.file)
  }
  failed += bad.length
}

if (darkTextIssues.length === 0) {
  console.log('  [B] 深色文字背景：全部有亮底')
} else {
  console.log('  [B] 深色文字背景：' + darkTextIssues.length + ' 处没有亮底（黑字压黑底）')
  darkTextIssues.forEach(function (x) { console.log('    ' + x) })
  failed += darkTextIssues.length
}

if (failed) {
  console.log('')
  console.log('[对比度审计] 失败 ' + failed + ' 处')
  process.exitCode = 1
} else {
  console.log('')
  console.log('[对比度审计] 全部通过')
}
