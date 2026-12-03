/**
 * 缩略图补齐（懒加载的配套工具）
 *
 * 三个页面（tryon / gallery / index）都需要同一件事：
 * 首屏只生成前几款的缩略图，其余延后逐个补上。三份实现几乎一模一样，
 * 只有"数组字段名"和"用哪个发色"不同 —— 这种重复最容易改漏一处。
 *
 * 之前散在三个页面里的写法还有两个已经踩过的坑，这里一并固化：
 *
 *   1) **必须用 setData 的增量路径写法**（`'styles[i].thumb'`）。
 *      传整个数组时：全量 54 KB、一次传 7 张 40 KB、**单张只要 3.6 KB**。
 *      "每批 4 张"看起来像分批，其实因为传的是整个数组，
 *      第二批直接回到全量，等于传了两次大载荷（第 56 轮实测）。
 *
 *   2) **首屏必须有占位块兜底**。`<image src="">` 在微信里会渲染成一片白，
 *      用户会以为"这款没做好"而不是"正在加载"。
 *      （wxml 侧用 wx:if / wx:else 切换，见各页面的 *-thumb-ph 样式。）
 *
 * @param {object} page  页面实例（需要 data、setData、_thumbFillTimer）
 * @param {object} opt
 * @param {string} opt.field    数组字段名，如 'styles' / 'hot'
 * @param {string} opt.colorKey 取当前发色的 data 字段名，如 'currentColor'。
 *                              补齐时**每次重新从 page.data 读**，不要闭包捕获旧值 ——
 *                              用户可能在补齐期间换了发色，捕获旧值会导致缩略图串色。
 * @param {number} [opt.gap]    每张之间的间隔，默认 150ms
 * @param {number} [opt.delay]  首张的延迟，默认 300ms
 */
function fillThumbs(page, opt) {
  const field = (opt && opt.field) || 'styles'
  const colorKey = (opt && opt.colorKey) || 'currentColor'
  const gap = (opt && opt.gap) || 150
  const delay = (opt && opt.delay == null ? 300 : opt.delay)

  // 已经在补了就不再排第二次（切色/切款会反复调用本函数）
  if (page._thumbFillTimer) return

  // 页面卸载时调用 stopThumbFill 清掉，这里记下句柄
  let idx = 0
  function next() {
    const list = page.data && page.data[field]
    if (!list || !list.length) { page._thumbFillTimer = null; return }
    while (idx < list.length && list[idx].thumb) idx++
    if (idx >= list.length) { page._thumbFillTimer = null; return }

    const i = idx
    const patch = {}
    // 增量路径写法：只传这一张。发色每次现取（用户可能刚换了色）
    const colorId = (page.data && page.data[colorKey]) || 'black'
    patch[field + '[' + i + '].thumb'] = buildThumb(list[i].id, colorId)
    page.setData(patch)
    idx++
    page._thumbFillTimer = setTimeout(next, gap)
  }

  page._thumbFillTimer = setTimeout(next, delay)
}

/** 停掉还没跑完的补齐（页面卸载时调，避免卸载后还在 setData） */
function stopThumbFill(page) {
  if (page && page._thumbFillTimer) {
    clearTimeout(page._thumbFillTimer)
    page._thumbFillTimer = null
  }
}

// 延迟引用，避免 utils 之间循环依赖
let buildThumbImpl = null
function buildThumb(styleId, colorId) {
  if (!buildThumbImpl) {
    buildThumbImpl = require('./hairstyles').buildThumb
  }
  return buildThumbImpl(styleId, colorId)
}

module.exports = { fillThumbs: fillThumbs, stopThumbFill: stopThumbFill }
