/* setData 载荷审计：统计每个页面每次 setData 实际传输的字节数 */
const fs = require('fs')

function bytesOf(v) {
  return Buffer.byteLength(JSON.stringify(v), 'utf8')
}

const hs = require('../utils/hairstyles')

// 模拟 tryon onLoad 的 setData
// ⚠️ 这段必须**跟页面真实行为一致**，否则审计量的是一个假页面。
//
// 第 55 轮踩到的坑：这里原来是一行 `HAIR_STYLES.map(...)` 给**每一款**都生成
// 缩略图，于是它永远测出 57.5 KB —— 而 tryon.onLoad 当时已经改成
// "只给当前款 ±1 和列表首项生成，其余留空、onReady 补齐"了。
// **审计读的和代码做的是两件事**，改页面完全测不出来。
//
// 现在按页面的实际预生成规则构造：当前款 ±1 + 首项。
const PRELOAD_AHEAD = 1
const curIdx = Math.max(0, hs.HAIR_STYLES.findIndex(function (x) { return x.id === 'bob' }))
const styles = hs.HAIR_STYLES.map(function (s, i) {
  const near = Math.abs(i - curIdx) <= PRELOAD_AHEAD || i === 0
  return { id: s.id, name: s.name, thumb: near ? hs.buildThumb(s.id, 'chestnut') : '' }
})
// 补齐完成后的一版（scheduleThumbFill 每批 4 张、跑完就是全满）
const stylesFull = hs.HAIR_STYLES.map(function (s) {
  return { id: s.id, name: s.name, thumb: hs.buildThumb(s.id, 'chestnut') }
})
const colors = hs.HAIR_COLORS

const cases = [
  ['tryon.onLoad（首次进入）', {
    statusBarHeight: 20, safeBottom: 0, isDevtools: false, statusText: '正在启动…',
    styles: styles, colors: colors, currentStyle: 'bob', currentStyleName: '波波头',
    currentTag: '', currentColor: 'chestnut', currentColorName: '栗棕', isFav: false
  }],
  ['tryon.pickColor（换发色，第15轮加的缩略图重建）', { styles: styles }],
  // 首屏之后的补齐：每批 4 张。这是懒加载引入**新的一处**载荷，
  // 必须一起量 —— 否则"首屏降下来了"只是把成本挪到了这里。
  ['tryon.scheduleThumbFill（首批 4 张）', {
    styles: hs.HAIR_STYLES.map(function (s, i) {
      if (i < 4) return { id: s.id, name: s.name, thumb: hs.buildThumb(s.id, 'chestnut') }
      return { id: s.id, name: s.name, thumb: '' }
    })
  }],
  ['tryon.scheduleThumbFill（补满后）', { styles: stylesFull }],
  ['tryon.pickStyle（换发型）', {
    currentStyle: 'bob', currentStyleName: '波波头', currentTag: '经典',
    isFav: false, sizeVal: 100, yVal: 46, rotVal: 0
  }],
  // gallery 也是首屏只生成前 3 张（第 56 轮，与 tryon 同一套做法）。
  //
  // ⚠️ 补齐那条**不是"首批 4 张"**：setData 传的是整个 styles 数组、不是增量，
  // 所以"分两批"只会变成"34.9 KB + 54.7 KB"两次。实测之后改成**一次补齐**，
  // 这里就按一次补齐来量（就是把延续的载荷挪出了首屏，并不是变没了）。
  ['gallery.buildList（换预览色，首屏 3 张）', {
    styles: hs.HAIR_STYLES.map(function (s, i) {
      return {
        id: s.id, name: s.name, tag: s.tag, face: s.face, fav: false,
        thumb: i < 3 ? hs.buildThumb(s.id, 'black') : ''
      }
    }),
    previewColor: 'black'
  }],
  ['gallery.scheduleThumbFill（补齐全部）', {
    styles: hs.HAIR_STYLES.map(function (s) {
      return {
        id: s.id, name: s.name, tag: s.tag, face: s.face, fav: false,
        thumb: hs.buildThumb(s.id, 'black')
      }
    }),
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

  // 非缩略图部分：取 onLoad 案例里扣掉**首屏实际预生成的张数**。
  //
  // ⚠️ 不能扣 n 张。第 55 轮起 onLoad 只预生成「当前款 ±1 + 列表首项」，
  // 若还按"n 张都算首屏"来扣，baseKB 会被扣成 0，算出来的"再加一款"
  // 反而是 59 KB 这种荒唐值（实际首屏只有 20.6 KB）。
  const onLoadCase = cases.filter(function (c) { return /onLoad/.test(c[0]) })[0]
  const onLoadKB = onLoadCase ? bytesOf(onLoadCase[1]) / 1024 : 0
  // 首屏预生成几张：从 onLoad 那个用例里直接数（thumb 非空的就是预生成的）
  const preloaded = onLoadCase && onLoadCase[1].styles
    ? onLoadCase[1].styles.filter(function (x) { return x.thumb }).length
    : n
  const baseKB = Math.max(0, onLoadKB - preloaded * perKB)

  // 款式数 +1 时，首屏预生成张数最多也只会 +1（首项固定、当前款 ±1）
  const nextPreload = Math.min(preloaded + 1, n + 1)
  const projected = baseKB + nextPreload * perKB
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
