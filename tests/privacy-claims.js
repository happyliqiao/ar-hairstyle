/**
 * 隐私承诺必须与实现一致（privacy-claims）
 *
 * 「我的」页的「相机与照片说明」向用户承诺了三件事：
 *
 *   1) **相机画面只在你本机实时处理，不会上传到任何服务器。**
 *   2) 只有你主动按下快门时，才会生成一张合成照片。
 *   3) 照片存进本机试戴记录，可以随时在「试戴记录」里删除。
 *
 * 第 1 条是本轮重点：仓库里确实有一套云服务脚手架
 * （`utils/cloud.js` / `cloud-config.js` / `workbuddy-cloud-diagnostics.js`），
 * `app.js` 也把它挂到了 `globalData.cloud` —— **看起来像在上传**。
 *
 * 实际安全的原因只有一个：`cloud-config.js` 里 `endpoint` 与 `publishableKey`
 * **都是空字符串**，因此 `cloud.isReady` 恒为 false，不会发出任何请求。
 *
 * **这个"安全"目前只靠注释约定，没有任何断言守着。**
 * 只要有人往里填一个 endpoint，隐私文案立刻变成谎话 —— 而不会有任何测试变红。
 *
 * 所以这里守：
 *   X1 cloud-config 的 endpoint / publishableKey 必须为空（未开通云服务）；
 *   X2 隐私文案里必须明确写着「不会上传到任何服务器」；
 *   X3 业务读写照片/记录的地方**不得**直接调用 wx.request / wx.uploadFile；
 *   X4 store.js 的记录/收藏/档案仍走本地存储（写入的是 arhair_ 前缀 key）。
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
  /* ---------- X1 云服务配置为空 ---------- */
  {
    const cfgPath = path.join(ROOT, 'utils', 'cloud-config.js')
    ok('X0 cloud-config.js 存在', fs.existsSync(cfgPath), cfgPath)
    if (fs.existsSync(cfgPath)) {
      // 直接读源码里的字面量（不 require，避免依赖 SDK）
      const src = fs.readFileSync(cfgPath, 'utf8')
      const endM = src.match(/endpoint\s*:\s*'([^']*)'/)
      const keyM = src.match(/publishableKey\s*:\s*'([^']*)'/)
      ok('X1 endpoint 为空字符串（云服务未开通）',
        !!endM && endM[1] === '', endM ? JSON.stringify(endM[1]) : '没找到 endpoint')
      ok('X2 publishableKey 为空字符串', !!keyM && keyM[1] === '',
        keyM ? JSON.stringify(keyM[1]) : '没找到 publishableKey')
      ok('X3 两个值必须同时为空或同时填写（不允许只填一个）',
        (!!endM && endM[1] === '') === (!!keyM && keyM[1] === ''),
        'endpoint=' + (endM ? JSON.stringify(endM[1]) : '?') +
        ' key=' + (keyM ? JSON.stringify(keyM[1]) : '?'))
    }
  }

  /* ---------- X4 隐私文案必须写明不上传 ---------- */
  {
    const prof = fs.readFileSync(path.join(ROOT, 'pages', 'profile', 'profile.js'), 'utf8')
    const iFn = prof.indexOf('showPrivacy() {')
    ok('X4 profile.js 里有 showPrivacy', iFn >= 0)
    if (iFn >= 0) {
      const body = prof.slice(iFn, iFn + 700)
      ok('X5 隐私说明写明「不会上传到任何服务器」',
        /不会上传到任何服务器/.test(body), '文案里没找到这句承诺')
      ok('X6 隐私说明写明「只有你主动按下快门时」才生成照片',
        /只有你主动按下快门/.test(body), '没找到这句')
      ok('X7 隐私说明写明可在「试戴记录」里删除',
        /试戴记录/.test(body), '没找到删除入口说明')
    }
  }

  /* ---------- X8 业务代码不得直接发网络请求 ---------- */
  //
  // 允许 utils/cloud.js 与 workbuddy-cloud-diagnostics.js 里出现 request
  //（它们是**未启用**的脚手架，且 cloud-config 为空）；
  // 但 pages/ 与 store.js 这些真正读写照片的地方不许直接联网。
  {
    const guard = [
      'pages/index/index.js', 'pages/tryon/tryon.js', 'pages/gallery/gallery.js',
      'pages/history/history.js', 'pages/profile/profile.js', 'utils/store.js'
    ]
    const offenders = []
    guard.forEach(function (rel) {
      const abs = path.join(ROOT, rel)
      if (!fs.existsSync(abs)) return
      const src = fs.readFileSync(abs, 'utf8')
      // 只看真正的调用，不看注释
      src.split('\n').forEach(function (l, i) {
        if (/^\s*(\/\/|\*)/.test(l)) return
        if (/wx\.(request|uploadFile)\s*\(/.test(l)) {
          offenders.push(rel + ':' + (i + 1) + ' ' + l.trim().slice(0, 60))
        }
      })
    })
    ok('X8 页面与 store 里没有直接的 wx.request / wx.uploadFile 调用',
      offenders.length === 0, offenders.slice(0, 3).join(' | '))
  }

  /* ---------- X9 记录仍写本地存储 ---------- */
  {
    const src = fs.readFileSync(path.join(ROOT, 'utils', 'store.js'), 'utf8')
    ok('X9 store.js 的记录 key 仍是本地存储用的 arhair_ 前缀',
      /KEY_RECORDS\s*=\s*'arhair_records_v1'/.test(src),
      '没找到 arhair_records_v1')
  }

  console.log('')
  console.log('[隐私承诺与实现一致] ' + pass + ' 通过 / ' + fail + ' 失败')
  if (fail) {
    console.log('')
    failures.forEach(function (f) { console.log('  FAIL  ' + f) })
    process.exitCode = 1
  }
}

main()
