/**
 * git 路径解转义（git-unquote）
 *
 * 只要仓库里有**中文文件名**（本仓库就有 `docs/说明.md`），
 * `git status --porcelain` 默认会把路径输出成带引号的 C 风格转义：
 *
 *   "docs/\350\257\264\346\230\216.md"
 *
 * 第 71、72 轮连续两次 `finish` 报 `commit=failed`，原因就是
 * `qa/runner.js` 把这个**带引号、带八进制转义**的字符串原样交给了 `git add`：
 *
 *   fatal: pathspec '"docs/\350\257\264\346\230\216.md"' did not match any files
 *
 * 两次都靠手动 `git add -A` 补提交。第 73 轮给 `pathOf` 加了 `unquote` 修掉。
 *
 * 这里守三件事：
 *   U1 中文路径能正确还原（**必须按 UTF-8 多字节解码**）；
 *   U2 普通 ASCII 路径原样返回；
 *   U3 runner 的 `pathOf` 确实调用了 `unquote`（否则修好的函数也用不上）。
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
  const src = fs.readFileSync(path.join(ROOT, 'qa', 'runner.js'), 'utf8')

  /* ---------- 按大括号配平截出 unquote ---------- */
  const i = src.indexOf('function unquote')
  ok('U0 runner 里有 unquote 函数', i >= 0)
  if (i < 0) { report(); return }

  let depth = 0, started = false, end = -1
  for (let k = i; k < src.length; k++) {
    const ch = src.charAt(k)
    if (ch === '{') { depth++; started = true }
    else if (ch === '}') { depth--; if (started && depth === 0) { end = k + 1; break } }
  }
  const unquote = new Function('return (' + src.slice(i, end) + ')')()   // eslint-disable-line

  const Q = String.fromCharCode(34)
  const BS = String.fromCharCode(92)

  /* ---------- U1 中文路径（git 的真实输出形态） ---------- */
  {
    const escaped = Q + 'docs/' +
      ['350', '257', '264', '346', '230', '216'].map(function (o) { return BS + o }).join('') +
      '.md' + Q
    ok('U1 中文路径能还原成 docs/说明.md',
      unquote(escaped) === 'docs/说明.md',
      '实际得到 ' + JSON.stringify(unquote(escaped)))

    // 这条专门防"逐个 String.fromCharCode 解码"的老 bug：
    // 那样会得到 "docs/è¯´æ.md"，包含非法字符 U+00E8 等
    const got = unquote(escaped)
    ok('U2 还原结果里没有单字节乱码字符（U+00E8 那一类）',
      !/[\u0080-\u00ff]/.test(got), JSON.stringify(got))
  }

  /* ---------- U3 普通路径不动 ---------- */
  ok('U3 普通 ASCII 路径原样返回', unquote('qa/runner.js') === 'qa/runner.js')
  ok('U4 不带引号的路径原样返回', unquote('tests/all.js') === 'tests/all.js')

  /* ---------- U5 边界安全 ---------- */
  ok('U5 空串安全', unquote('') === '')
  ok('U6 null 安全', unquote(null) === null)

  /* ---------- U7 pathOf 真的用上了 unquote ---------- */
  {
    const iPath = src.indexOf('const pathOf = function (seg)')
    const body = src.slice(iPath, iPath + 300)
    ok('U7 pathOf 对路径做了 unquote（否则修好的函数用不上）',
      /unquote\(/.test(body), 'pathOf 里没看到 unquote 调用')
  }

  report()
}

function report() {
  console.log('')
  console.log('[git 路径解转义] ' + pass + ' 通过 / ' + fail + ' 失败')
  if (fail) {
    console.log('')
    failures.forEach(function (f) { console.log('  FAIL  ' + f) })
    process.exitCode = 1
  }
}

main()
