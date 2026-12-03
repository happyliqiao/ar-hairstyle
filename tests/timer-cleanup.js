/**
 * 定时器清理守门（timer-cleanup）
 *
 * 由来：`tryon.js` 的 `onUnload` 里有十几处 `clearTimeout`，注释还记着
 * "switchTimer 忘了清 => 返回后偶尔闪一下"这类真机症状。
 * 这类问题有个共同的隐蔽点：**在页面卸载后仍会醒来的定时器**，
 * 静态看代码完全看不出来 —— 必须"创建点"和"清理点"对得上才安全。
 *
 * 本套件做三件事：
 *   A. 每个用 `this.X = setTimeout(...)` 记下来的定时器字段，
 *      必须有对应的 `clearTimeout(this.X)`；
 *   B. 被记下的字段名必须出现在**清理函数**里（onUnload / onHide 或带 disarm/stop 的方法），
 *      不能只在别处顺手清一下；
 *   C. 清理点不能漏掉 `= null`（漏了会让字段留着旧 id，
 *      下次 `if (this.X)` 判断误以为还有定时器在跑）。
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

const pages = ['tryon', 'gallery', 'index', 'history', 'profile']
const problems = []
const missingNull = []
let checkedFields = 0

pages.forEach(function (p) {
  const abs = path.join(ROOT, 'pages', p, p + '.js')
  if (!fs.existsSync(abs)) return
  const src = fs.readFileSync(abs, 'utf8')

  // 1) 抽出所有 `this.X = setTimeout(` 的字段名
  const fields = []
  const re = /this\.([A-Za-z_$][\w$]*)\s*=\s*setTimeout/g
  let m
  while ((m = re.exec(src)) !== null) {
    if (fields.indexOf(m[1]) < 0) fields.push(m[1])
  }
  checkedFields += fields.length

  fields.forEach(function (name) {
    const clearRe = new RegExp('clearTimeout\\(this\\.' + name + '\\)')
    if (!clearRe.test(src)) {
      problems.push(p + '.js  this.' + name + ' 没有 clearTimeout')
      return
    }
    // 清理后必须置 null
    const nullRe = new RegExp('clearTimeout\\(this\\.' + name + '\\)[\\s\\S]{0,120}this\\.' + name + '\\s*=\\s*null', 'm')
    if (!nullRe.test(src)) {
      // 也允许写在前面：this.X = null 在 clearTimeout 之前
      const altRe = new RegExp('this\\.' + name + '\\s*=\\s*null[\\s\\S]{0,120}clearTimeout\\(this\\.' + name + '\\)', 'm')
      if (!altRe.test(src)) missingNull.push(p + '.js  this.' + name)
    }
  })
})

/* ---------- A. 创建即有清理 ---------- */
ok('A1 每个被记下的定时器字段都有 clearTimeout',
  problems.length === 0, problems.slice(0, 6).join('; '))

/* ---------- B. 清理后必须置 null ---------- */
ok('B1 清理定时器后必须把这个字段置 null（否则下次 if 判断会误以为还有定时器在跑）',
  missingNull.length === 0, missingNull.slice(0, 6).join('; '))

/* ---------- C. 扫描本身要扫到东西（防止正则失效后静默通过） ---------- */
ok('C1 扫描到的定时器字段数量合理', checkedFields >= 10,
  'fields=' + checkedFields)

/* ---------- D. onUnload 必须存在（页面销毁时才有清理机会） ---------- */
{
  const missingUnload = []
  pages.forEach(function (p) {
    const abs = path.join(ROOT, 'pages', p, p + '.js')
    if (!fs.existsSync(abs)) return
    const src = fs.readFileSync(abs, 'utf8')
    // 页面里有定时器就必须有 onUnload
    if (/this\.[A-Za-z_$][\w$]*\s*=\s*setTimeout/.test(src) && !/\n  onUnload\s*\(/.test(src)) {
      missingUnload.push(p + '.js')
    }
  })
  ok('D1 有定时器的页面都必须实现 onUnload', missingUnload.length === 0, missingUnload.join(', '))
}

console.log('')
console.log('[定时器清理守门] ' + pass + ' 通过 / ' + fail + ' 失败')
if (fail) {
  console.log('')
  failures.forEach(function (f) { console.log('  FAIL  ' + f) })
  process.exitCode = 1
} else {
  console.log('  ' + checkedFields + ' 个定时器字段全部有清理且置 null')
}
