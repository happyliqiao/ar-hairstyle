/**
 * 偏航估计器的临界值（YAW_TOLERANCE / YAW_REF_MIN / YAW_ABS_MIN_ASPECT）
 *
 * `utils/face-fit.js` 里有一个用宽高比反推侧脸的估计器。VKSession 不给 yaw，
 * 所以只能这么估。它的判据由三个常量撑着，注释写明了每个值的推算依据：
 *
 *   YAW_TOLERANCE      0.82 → 宽高比掉到基准的 82% 以下 ≈ 偏航 35°，判为侧脸
 *   YAW_REF_MIN        0.55 → 基准本身低于 0.55 说明这版基础库的框本来就窄，
 *                             相对判定不可信，直接关掉（**宁可不提示也不要误报**）
 *   YAW_ABS_MIN_ASPECT 0.50 → 绝对兜底，宽高比 < 0.5（≈60°）不用基准也判得出
 *
 * `guide-frame.js` 的 G1~G12 已经验了各类行为，但**没有断言精确卡在这三个临界值上** ——
 * 而临界值正是最容易改错的地方（把 0.82 改成 0.9 会让 30° 的轻微转头也报"正对镜头"）。
 *
 * 守六件事（全部针对临界值）：
 *   Y1 宽高比 = 基准×0.85（高于临界）→ 不判侧脸；
 *   Y2 宽高比 = 基准×0.78（低于临界）→ 判侧脸；
 *   Y3 基准 = 0.56（刚过 YAW_REF_MIN）→ ready 且正常判定；
 *   Y4 基准 = 0.54（刚低于 YAW_REF_MIN）→ ready=false、不判侧脸；
 *   Y5 宽高比 0.52（高于绝对兜底 0.50）→ 无基准时不判；
 *   Y6 宽高比 0.48（低于绝对兜底 0.50）→ 无基准也判侧脸。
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
  if (typeof global.Path2D === 'undefined') {
    global.Path2D = class { moveTo() {} lineTo() {} bezierCurveTo() {} closePath() {} }
  }
  const fit = require(path.join(ROOT, 'utils', 'face-fit.js'))

  /** 灌 n 帧固定宽高，返回估计器与最后一帧结果 */
  function feed(est, w, h, n) {
    let last = null
    for (let i = 0; i < (n || 10); i++) last = est.push({ rawW: w, rawH: h })
    return { est: est, last: last }
  }

  /* ---------- Y1/Y2：基准×0.85 不判、×0.78 判 ---------- */
  {
    // 用 156/200=0.78 建立基准（G 组的同一基准）
    const a = feed(fit.createYawEstimator(), 156, 200)
    ok('Y0 基准建立后可相对判定', a.last.ready === true, 'ref=' + a.est._ref().toFixed(3))

    // ×0.85 → 0.663；远高于 YAW_TOLERANCE 0.82 的比例
    const mild = a.est.push({ rawW: 156 * 0.85, rawH: 200 })
    ok('Y1 宽高比 = 基准×0.85（轻微转头）不判侧脸',
      mild.suspect === false, 'rel=' + mild.rel.toFixed(2) + ' yaw=' + mild.yawDeg.toFixed(1))

    // ×0.78 → 低于 0.82 的比例
    const strong = a.est.push({ rawW: 156 * 0.78, rawH: 200 })
    ok('Y2 宽高比 = 基准×0.78（明显转头）判侧脸',
      strong.suspect === true, 'rel=' + strong.rel.toFixed(2) + ' yaw=' + strong.yawDeg.toFixed(1))
  }

  /* ---------- Y3/Y4：YAW_REF_MIN 0.55 两侧 ---------- */
  {
    const hi = feed(fit.createYawEstimator(), 112, 200)   // aspect 0.56
    ok('Y3 基准 0.56（刚过 0.55）→ ready 且不判侧脸',
      hi.last.ready === true && hi.last.suspect === false,
      'ref=' + hi.est._ref().toFixed(3) + ' ready=' + hi.last.ready)

    const lo = feed(fit.createYawEstimator(), 108, 200)   // aspect 0.54
    ok('Y4 基准 0.54（刚低于 0.55）→ 关掉相对判定，不误报',
      lo.last.ready === false && lo.last.suspect === false,
      'ref=' + lo.est._ref().toFixed(3) + ' ready=' + lo.last.ready)
  }

  /* ---------- Y5/Y6：YAW_ABS_MIN_ASPECT 0.50 两侧（无基准时） ---------- */
  {
    const near = feed(fit.createYawEstimator(), 104, 200, 1)   // aspect 0.52
    ok('Y5 无基准时，宽高比 0.52（高于绝对兜底 0.50）不判侧脸',
      near.last.suspect === false, 'aspect=' + (104 / 200).toFixed(2))

    const far = feed(fit.createYawEstimator(), 96, 200, 1)     // aspect 0.48
    ok('Y6 无基准时，宽高比 0.48（低于绝对兜底 0.50）也能判出侧脸',
      far.last.suspect === true, 'aspect=' + (96 / 200).toFixed(2))
  }

  /* ---------- 常量取值 ---------- */
  {
    const src = fs.readFileSync(path.join(ROOT, 'utils', 'face-fit.js'), 'utf8')
    ok('Y7 YAW_TOLERANCE = 0.82', /const YAW_TOLERANCE = 0\.82/.test(src),
      '没找到 const YAW_TOLERANCE = 0.82')
    ok('Y8 YAW_REF_MIN = 0.55', /const YAW_REF_MIN = 0\.55/.test(src),
      '没找到 const YAW_REF_MIN = 0.55')
    ok('Y9 YAW_ABS_MIN_ASPECT = 0.50', /const YAW_ABS_MIN_ASPECT = 0\.50/.test(src),
      '没找到 const YAW_ABS_MIN_ASPECT = 0.50')
  }

  console.log('')
  console.log('[偏航估计器临界值] ' + pass + ' 通过 / ' + fail + ' 失败')
  if (fail) {
    console.log('')
    failures.forEach(function (f) { console.log('  FAIL  ' + f) })
    process.exitCode = 1
  }
}

main()
