const path = require('path')
const ROOT = path.resolve(__dirname, '..')
const thumbFill = require(path.join(ROOT, 'utils', 'thumb-fill.js'))

let pass = 0, fail = 0
function ok(name, cond, extra) {
  if (cond) pass++
  else { fail++; console.log('  FAIL  ' + name + (extra ? '  -> ' + extra : '')) }
}

function makePage(field, items) {
  const patchLog = []
  const page = { data: {}, setData(p) { patchLog.push(p) }, _patchLog: patchLog }
  page.data[field] = items
  page.data.currentColor = 'black'
  return page
}

/** 假时钟：把 setTimeout 换成队列，跑完再还原。
 *  ⚠️ 必须让**递归里排的下一个**也走假时钟，所以 queue 和 next 的执行
 *  都在假时钟生效期间完成 —— 不能"fn 跑完就立刻还原"。 */
function runFake(fn) {
  const realST = global.setTimeout
  const queue = []
  let id = 0
  global.setTimeout = function (cb) { queue.push({ tid: ++id, cb: cb }); return id }
  try {
    fn()
    // 在假时钟仍然生效的情况下把队列跑空
    let n = 0
    while (queue.length && n++ < 100) {
      const it = queue.shift()
      it.cb()
    }
  } finally {
    global.setTimeout = realST
  }
}

/* A. 增量路径写法 */
{
  const items = [{ id: 'bob', thumb: '' }, { id: 'wavy', thumb: '' }]
  const page = makePage('styles', items)
  runFake(function () {
    thumbFill.fillThumbs(page, { field: 'styles', colorKey: 'currentColor' })
  })
  const keys = page._patchLog.map(function (p) { return Object.keys(p)[0] })
  ok('A1 增量路径写法', keys.length === 2 && keys.every(function (k) { return /^styles\[\d+\]\.thumb$/.test(k) }), JSON.stringify(keys))
  ok('A2 每次只传一张', page._patchLog.every(function (p) { return Object.keys(p).length === 1 }))
  ok('A3 两张都补上', page._patchLog.length === 2, 'count=' + page._patchLog.length)
}

/* B. 已有 thumb 跳过 */
{
  const items = [{ id: 'bob', thumb: 'data:x' }, { id: 'wavy', thumb: '' }]
  const page = makePage('styles', items)
  runFake(function () {
    thumbFill.fillThumbs(page, { field: 'styles', colorKey: 'currentColor' })
  })
  ok('B1 只补空的', page._patchLog.length === 1 && Object.keys(page._patchLog[0])[0] === 'styles[1].thumb', JSON.stringify(page._patchLog))
}

/* C. stopThumbFill 生效：排完立刻停，队列里那个不应再被执行 */
{
  const items = [{ id: 'bob', thumb: '' }]
  const page = makePage('styles', items)
  const realST = global.setTimeout
  const realCT = global.clearTimeout
  let pending = null
  global.setTimeout = function (cb) { pending = cb; return 1 }
  global.clearTimeout = function () { pending = null }
  try {
    thumbFill.fillThumbs(page, { field: 'styles', colorKey: 'currentColor' })
    thumbFill.stopThumbFill(page)
    ok('C1 stopThumbFill 清掉句柄', page._thumbFillTimer == null, String(page._thumbFillTimer))
    ok('C2 被停掉的任务不会执行', pending === null)
  } finally {
    global.setTimeout = realST
    global.clearTimeout = realCT
  }
  ok('C3 停掉之后没有 setData', page._patchLog.length === 0, 'count=' + page._patchLog.length)
}

/* D. 空数组安全 */
{
  const page = makePage('styles', [])
  runFake(function () {
    thumbFill.fillThumbs(page, { field: 'styles', colorKey: 'currentColor' })
  })
  ok('D1 空数组不崩不写', page._patchLog.length === 0)
}

/* E. 单飞 */
{
  const items = [{ id: 'bob', thumb: '' }]
  const page = makePage('styles', items)
  let scheduled = 0
  const realST = global.setTimeout
  global.setTimeout = function () { scheduled++; return 99 }
  try {
    thumbFill.fillThumbs(page, { field: 'styles', colorKey: 'currentColor' })
    thumbFill.fillThumbs(page, { field: 'styles', colorKey: 'currentColor' })
    thumbFill.fillThumbs(page, { field: 'styles', colorKey: 'currentColor' })
    ok('E1 三次调用只排一次', scheduled === 1, 'scheduled=' + scheduled)
  } finally { global.setTimeout = realST }
  page._thumbFillTimer = null
}

/* F. 三个页面都接上了 fill 与 stop */
{
  const fs = require('fs')
  const pages = ['pages/tryon/tryon.js', 'pages/gallery/gallery.js', 'pages/index/index.js']
  const missing = []
  pages.forEach(function (rel) {
    const src = fs.readFileSync(path.join(ROOT, rel), 'utf8')
    if (!/thumbFill\.fillThumbs\(/.test(src)) missing.push(rel + '(无 fillThumbs)')
    else if (!/thumbFill\.stopThumbFill\(/.test(src)) missing.push(rel + '(无 stopThumbFill)')
  })
  ok('F1 三个页面都 fill 且都 stop', missing.length === 0, missing.join(', '))
}

console.log('')
console.log('[缩略图补齐工具] ' + pass + ' 通过 / ' + fail + ' 失败')
if (fail) process.exitCode = 1
