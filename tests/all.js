/**
 * 跑全部测试
 *
 *   node tests/all.js
 *
 * 之所以要这一个入口：这些脚本是几轮迭代里陆续加上的，
 * 每次改动只跑「相关的那几个」很自然，但很容易漏掉不相关的回归
 * （比如把品牌色抽成 CSS 变量，结果把对比度搞挂了）。
 * 一个命令全跑一遍，才知道这一改到底动了什么。
 */
const { execFileSync } = require('child_process')
const fs = require('fs')
const path = require('path')

const DIR = __dirname
const NODE = process.execPath

// 顺序：先静态、再几何、再数据、再交互、最后端到端
const SUITE = [
  ['final-scan.js', '静态扫描（语法/标签/绑定/定时器）'],
  ['dead-code.js', '死代码与冗余样式'],
  ['dead-exports.js', '死导出（导出表里没人用的符号、清理函数有没有调用点）'],
  ['timer-cleanup.js', '定时器清理（创建即有清理、清理后置 null、有定时器须实现 onUnload）'],
  ['style-audit.js', '样式一致性'],
  ['setdata-audit.js', 'setData 载荷（单次 ≤64KB，超了就是可感卡顿）'],
  ['thumb-fill.js', '缩略图补齐工具（增量写法 / 单飞 / 卸载即停）'],
  ['a11y-audit.js', '无障碍'],
  ['contrast-check.js', '对比度'],
  ['layout-layer.js', '视觉层与交互（纯提示层不拦截点击 / 层级顺序）'],
  ['manual-claims.js', '手工用例的代码化判定（卡片高度 / 占位 / 配额 / 重进）'],
  ['assert-quality.js', '断言质量守门（变异测试：改坏源码断言必须变红）'],
  ['assert-guard-selftest.js', '守门自检（崩溃 vs 断言失败：探针不留痕）'],
  ['known-gaps.js', '已知盲区台账守门（结构完整 / 有实测依据 / 引用真实）'],
  ['guards-overview.js', '守门总览一致性（新守门必须登记，标注必须准确）'],
  ['report-index.js', '轮次报告完整性（每轮都有报告、索引链到每一轮）'],
  ['orphan-rounds.js', '孤儿轮次（被拒提交的产物必须已在后续入库）'],
  ['runner-selftest.js', 'runner 自检（索引重建顺序 / 失败不拖垮 finish）'],
  ['git-unquote.js', 'git 路径解转义（中文文件名必须按 UTF-8 还原）'],
  ['history-open.js', '记录卡片点击（已删除/照片失效/有照片预览/无照片回试戴）'],
  ['declined-reactivate.js', '点过 × 之后再主动操作（declined 必须清回 false）'],
  ['clear-all.js', '清除本机数据（照片文件必须真删、删除顺序正确）'],
  ['avatar-cleanup.js', '换头像旧文件清理（只删 store://，不误删 wxfile://）'],
  ['face-fit-shared.js', '识脸换算共用同一份代码（页面与测试不得各算一套）'],
  ['privacy-claims.js', '隐私承诺与实现一致（云服务未开通、页面不直接联网）'],
  ['call-shop.js', '拨打电话（去连字符 / 取消不提示 / 真失败才提示）'],
  ['recommend-guards.js', '推荐触发的七个守卫（该弹时不弹 / 不该弹时不弹）'],
  ['skin-retry.js', '肤色采样重试链（最多 3 轮 / 试满收掉皮肤转圈 / 守卫在置位之前）'],
  ['rec-budget.js', '推荐重试预算（600ms 结算 / 700ms 重试 / 最多 4 次 / 用尽后不死锁）'],
  ['skin-apply-defer.js', '拍照期间的肤色结论推迟（每 500ms 重试、最多 8 次、超限收掉转圈）'],
  ['skin-timeout.js', '肤色采样超时兜底（1600ms / finish 幂等 / 换摄像头丢弃旧回调）'],
  ['preload-count.js', '首屏预生成数量（gallery 3 张 / index 2 张，其余留空待补）'],
  ['yaw-thresholds.js', '偏航估计器临界值（0.82 容差 / 0.55 基准下限 / 0.50 绝对兜底）'],
  ['customer-flows.js', '顾客真实操作路径（不动等推荐 / 换色再换款 / 拍照预览删除）'],
  ['customer-flows-2.js', '顾客操作路径二（收藏→我的页→点进去 / 分享同款同色 / 清除数据回初始态）'],
  ['cross-page-state.js', '跨页面状态一致性（换色/收藏/删记录/重进试戴页）'],
  ['async-orphan.js', '异步回调不得写已销毁页面（晚到的提示不能弹在上一层页面上）'],
  ['async-alive.js', '异步回调存活检查（会写 UI 的回调必须查 _alive）'],
  ['guard-usage.js', '保护机制必须用上（busyShoot / _suppressTap 的置位与消费成对）'],
  ['guard-usage-2.js', '保护机制使用检查二（swipe.consume 横滑误触 / _fromShare 来源）'],
  ['customer-flows-3.js', '顾客连续操作路径（连换款色再拍照 / 清空全部 / 删完再拍 / 跨页跳转）'],
  ['threshold-audit.js', '阈值余量审计（占比/计数类阈值必须写明依据）'],
  ['case-pool-hygiene.js', '用例池卫生（无重复标题/ID、字段完整、维度合法）'],
  ['suite-timing.js', '套件耗时（单套件 ≤1s，防"退出被定时器拖住"复发）'],
  ['fill-lift-gradient.js', '羊毛卷底色渐变亮度（原盲区 1，已用渐变层采样覆盖）'],
  ['device-ledger.js', '真机复核台账守门（台账与用例池同步、不与自动断言重合）'],
  ['data-integrity.js', '发型库数据完整性'],
  ['thumb-uri.js', '缩略图形态'],
  ['render-check.js', '渲染自检'],
  ['render-quality.js', '渲染质量基线'],
  ['fit-check.js', '人脸贴合'],
  ['extreme-face.js', '极端人脸与异常锚点'],
  ['shop-hours.js', '营业时间解析'],
  ['swipe-guard-check.js', '横滑误触保护'],
  ['store-budget.js', '存储预算与淘汰'],
  ['storage-corruption.js', 'storage 损坏清洗'],
  ['favorites-clean.js', '收藏列表清洗'],
  ['store-robust.js', 'store 回调健壮性'],
  ['compat-old.js', '低版本基础库兼容'],
  ['camera-perm.js', '相机权限生命周期'],
  ['camera-scope.js', '相机权限检查（关掉时不开镜、未授权时照常弹授权）'],
  ['share-hint.js', '分享进入引导（只提示一次、识脸后跳过、卸载即停）'],
  ['race-unload.js', '异步回调 vs 页面销毁'],
  ['toast-priority.js', 'toast 优先级与相册权限'],
  ['share-audit.js', '分享配置'],
  ['frame-pacing.js', '帧率节流'],
  ['perf-budget.js', '性能预算'],
  ['memory-geom.js', '几何缓存内存'],
  ['app-hooks.js', 'App 兜底钩子'],
  ['memory-warning.js', '内存告警响应'],
  ['update-manager.js', '版本更新提示'],
  ['keep-screen-on.js', '屏幕常亮'],
  ['capture-reset.js', '拍照失败复位'],
  ['thumb-pipeline.js', '记录缩略图链路'],
  ['profile-clean.js', '档案与校准清洗'],
  ['shop-clock.js', '营业状态时钟'],
  ['first-guide.js', '首次使用引导'],
  ['nav-guard.js', '页面跳转守卫'],
  ['privacy-gate.js', '隐私协议授权'],
  ['last-pick.js', '记忆上次选择'],
  ['local-storage.js', '本机存储完整性'],
  ['strip-anchor.js', '横滑条定位'],
  ['window-theme.js', '窗口背景与配色'],
  ['toast-copy.js', '提示文案质量'],
  ['neck-locks.js', '脖子与后颈'],
  ['face-shadow.js', '脸部投影层'],
  ['buzz-cut.js', '寸头发茬'],
  ['curly-volume.js', '羊毛卷层次'],
  ['mirror-look.js', '镜像造型'],
  ['user-journey-regressions.js', '用户视角 20 轮'],
  ['no-virtual-preview.js', '去掉虚拟卡通化 5 轮'],
  ['guide-frame.js', '取景框与对齐引导'],
  ['face-match.js', '按人脸自动匹配'],
  ['face-match-2.js', '自动匹配静默失效复核 5 轮'],
  ['face-match-3.js', '自动匹配「用户表态之后」复核 5 轮'],
  ['audit-50.js', '第 9 轮 50 轮用户视角自查（屏幕形态 / 生命周期 / 流程边界）'],
  ['audit-50b.js', '第 10 轮 50 轮用户视角自查（拍摄并发 / 数据一致性 / 异常恢复）'],
    ['journey.js', '端到端用户旅程'],
  ['gallery-fav.js', '发型库收藏单颗星（只更新一颗、不重建列表）'],
]

const rows = []
let failed = 0

for (const [file, label] of SUITE) {
  const abs = path.join(DIR, file)
  if (!fs.existsSync(abs)) {
    rows.push({ label, ok: false, note: '文件不存在' })
    failed++
    continue
  }
  const t0 = Date.now()
  let ok = true
  let note = ''
  try {
    execFileSync(NODE, [abs], { stdio: 'pipe', encoding: 'utf8', timeout: 120000 })
  } catch (e) {
    ok = false
    failed++
    const out = (e.stdout || '') + (e.stderr || '')
    const line = out.split('\n').filter(function (l) { return /FAIL|错误|问题/.test(l) })
    note = line.length ? line[0].trim().slice(0, 90) : ('退出码 ' + e.status)
  }
  rows.push({ label, ok, note, ms: Date.now() - t0 })
}

console.log('')
console.log('==================== 全量测试 ====================')
rows.forEach(function (r) {
  const mark = r.ok ? 'PASS' : 'FAIL'
  const ms = r.ms !== undefined ? String(r.ms).padStart(5) + 'ms' : '     -'
  console.log('  ' + mark + '  ' + ms + '  ' + r.label + (r.note ? '   ' + r.note : ''))
})
console.log('==================================================')
console.log('  ' + (rows.length - failed) + ' / ' + rows.length + ' 套通过')

if (failed) {
  process.exitCode = 1
  console.log('')
  console.log('  有失败的套件，单独跑一遍看详细输出：node tests/<file>')
} else {
  console.log('  全部通过')
}
