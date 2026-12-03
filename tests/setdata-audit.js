/* setData 载荷审计：统计每个页面每次 setData 实际传输的字节数 */
const fs = require('fs')

function bytesOf(v) {
  return Buffer.byteLength(JSON.stringify(v), 'utf8')
}

const hs = require('../utils/hairstyles')

// 模拟 tryon onLoad 的 setData
const styles = hs.HAIR_STYLES.map(s => ({
  id: s.id, name: s.name, thumb: hs.buildThumb(s.id, 'chestnut')
}))
const colors = hs.HAIR_COLORS

const cases = [
  ['tryon.onLoad（首次进入）', {
    statusBarHeight: 20, safeBottom: 0, isDevtools: false, statusText: '正在启动…',
    styles: styles, colors: colors, currentStyle: 'bob', currentStyleName: '波波头',
    currentTag: '', currentColor: 'chestnut', currentColorName: '栗棕', isFav: false
  }],
  ['tryon.pickColor（换发色，第15轮加的缩略图重建）', { styles: styles }],
  ['tryon.pickStyle（换发型）', {
    currentStyle: 'bob', currentStyleName: '波波头', currentTag: '经典',
    isFav: false, sizeVal: 100, yVal: 46, rotVal: 0
  }],
  ['gallery.buildList（换预览色）', {
    styles: hs.HAIR_STYLES.map(s => ({
      id: s.id, name: s.name, tag: s.tag, face: s.face, fav: false,
      thumb: hs.buildThumb(s.id, 'black')
    })),
    previewColor: 'black'
  }],
  ['index.onLoad', {
    shop: { name: '镜界造型', branch: '静安旗舰店', address: '南京西路 1266 号 3F', phone: '021-6288-8899', hours: '10:00 - 22:00' },
    topPad: 32, styleCount: 10, colorCount: 12,
    hot: hs.HAIR_STYLES.slice(0, 6).map(s => ({
      id: s.id, name: s.name, tag: s.tag, face: s.face, thumb: hs.buildThumb(s.id, 'black')
    })),
    colors: colors, shopOpen: { open: true }
  }],
  ['history.refresh（20 条记录）', {
    records: Array.from({ length: 20 }, (_, i) => ({
      id: 'r' + i, styleId: 'bob', colorId: 'black', styleName: '波波头',
      colorName: '自然黑', photoPath: 'store://xxxxx' + i + '.jpg',
      swatch: '#1b1a21', timeText: '今天 14:30'
    }))
  }]
]

console.log('setData 载荷审计（单张缩略图 ' +
  (bytesOf(styles[0].thumb) / 1024).toFixed(1) + ' KB）')
console.log('')
let worst = 0
for (const [name, payload] of cases) {
  const kb = bytesOf(payload) / 1024
  if (kb > worst) worst = kb
  // 小程序 setData 经验阈值：>64KB 明显可感卡顿，>128KB 会掉帧
  const flag = kb > 128 ? '  严重' : (kb > 64 ? '  偏高' : '')
  console.log('  ' + kb.toFixed(1).padStart(7) + ' KB  ' + name + flag)
}
console.log('')
console.log('最大载荷 ' + worst.toFixed(1) + ' KB')

// 判定：单次 setData 载荷超过 64KB 就是「用户能感觉到卡」的量级。
//   64KB 是小程序的实测经验值：超过之后逻辑层与视图层之间的序列化
//   开始出现可感的停顿（换发色时手会先顿一下，图再出来）。
//   这条审计此前只打印不判定（第 51 轮扫出来的），于是 54.1KB 那个
//   换色载荷一直贴着线却没人管。
const HARD = 64
const bad = cases.filter(function (c) { return bytesOf(c[1]) / 1024 > HARD })
if (bad.length) {
  console.log("")
  console.log("[setData 审计] 超阈值 " + bad.length + " 处（上限 " + HARD + " KB）:")
  bad.forEach(function (c) {
    console.log("  " + (bytesOf(c[1]) / 1024).toFixed(1) + " KB  " + c[0])
  })
  process.exitCode = 1
} else {
  
}

/* ==================================================================
 * 附加检查：款式数决定首屏载荷，必须提前算清「还能加几款」
 *
 * 第 51 轮量到：onLoad 的 57.5 KB 里，10 张缩略图占 53.61 KB（平均 5.36 KB/张）。
 * 于是载荷 ≈ 3.9 KB（非缩略图部分）+ 款式数 × 5.36 KB。
 *
 * 这条检查把这个关系**算出来并断言**，而不是等它哪天真的爆掉：
 *   实测 10 款 → 57.5 KB（余 6.5 KB）
 *        11 款 → 62.9 KB（余 1.1 KB）
 *        12 款 → 68.2 KB（超限）
 *
 * 所以本项目的**硬容量上限就是 11 款**。真要加第 12 款，必须先把缩略图
 * 改成懒加载（需要先给 wxml 的 style-thumb 设计占位），或者把缩略图做小。
 * ================================================================== */
{
  const hs = require('../utils/hairstyles.js')
  const n = hs.HAIR_STYLES.length
  let thumbBytes = 0
  // 用第一个发色算平均（各发色只影响颜色字符串长度，差异极小）
  const colorId = (cases[0][1] && cases[0][1].styles && cases[0][1].styles[0])
    ? 'black' : 'black'
  for (let i = 0; i < n; i++) {
    thumbBytes += bytesOf(hs.buildThumb(hs.HAIR_STYLES[i].id, colorId))
  }
  const perKB = thumbBytes / 1024 / Math.max(1, n)

  // 非缩略图部分：取 onLoad 案例里扣掉缩略图的差额
  const onLoadCase = cases.filter(function (c) { return /onLoad/.test(c[0]) })[0]
  const onLoadKB = onLoadCase ? bytesOf(onLoadCase[1]) / 1024 : 0
  const baseKB = Math.max(0, onLoadKB - n * perKB)

  const projected = baseKB + (n + 1) * perKB
  // 加一款之后的余量必须为正 —— 否则"再加一款就会卡"，应当提前拦住
  const SAFETY = 0.5   // 至少留 0.5 KB
  const okNext = projected <= HARD - SAFETY

  console.log('')
  console.log('[setData 审计] 容量测算：' + n + ' 款 = ' +
    onLoadKB.toFixed(1) + ' KB（缩略图 ' + (n * perKB).toFixed(2) + ' KB，平均 ' +
    perKB.toFixed(2) + ' KB/张）')
  console.log('                再加 1 款 = ' + projected.toFixed(1) + ' KB（上限 ' + HARD + ' KB）')

  if (!okNext) {
    console.log('[setData 审计] 款式数已到容量上限：再加一款首屏就会超过 ' +
      HARD + ' KB，需先做缩略图懒加载或缩小缩略图')
    process.exitCode = 1
  } else {
    console.log('[setData 审计] 还能再加 1 款（余量 ' + (HARD - projected).toFixed(1) + ' KB）')
  }
}
