# ✅ 已完成：缩略图懒加载（解除 11 款容量上限）

> **2026-12-03 第 55 轮已实现。** 首屏载荷 57.5 KB → **20.6 KB**（↓64%），
> `pickColor` 54.1 KB → **17.2 KB**（↓68%），容量余量 1.1 KB → **37.2 KB**。
> 11 款上限**已解除**。
>
> 本文保留为**实施记录**：下面「为什么第 53 轮没做成」那 4 个障碍，
> 在第 55 轮都已逐一解决（方案就写在障碍下面）。

> 来源：第 52 轮量出「款式数硬上限 11 款」，第 53 轮尝试落地，暴露了全部障碍后**主动放弃**并转为本工单。

## 为什么要做

| 项 | 数据 |
| --- | --- |
| 单张缩略图 | 5.36 KB（SVG base64 data URI） |
| 10 张合计 | **53.63 KB** |
| onLoad 的 setData 载荷 | **57.5 KB** |
| 小程序卡顿线 | 64 KB |
| 当前余量 | **1.1 KB**（再加一款就到） |
| 硬上限 | **11 款**（12 款 = 68.2 KB，必超） |

用户首屏横向只看得到 **2~3 款**，剩下 7 张缩略图是"白付的"——它们挤在"用户还没看到发型"的那一刻传输。

## 为什么第 53 轮没做成

尝试过程中发现了 **4 个真实障碍**，它们是本工单必须先解决的前提：

### 障碍 1：`<image src="">` 会显示为空白

原写法是：

```xml
<image class="style-thumb" src="{{item.thumb}}" mode="aspectFit" />
```

`thumb=''` 时微信渲染为**一块空白**——用户会以为"这个发型没做好"，而不是"正在加载"。

**必须先加占位**。第 53 轮已验证过这个改法是安全的（回归 66/66、样式审计与死代码审计都干净）：

```xml
<view class="style-thumb-wrap">
  <image wx:if="{{item.thumb}}" class="style-thumb" src="{{item.thumb}}" mode="aspectFit" lazy-load />
  <view wx:else class="style-thumb style-thumb-ph" aria-hidden="true"></view>
</view>
```

```css
.style-thumb-wrap { width: 100rpx; height: 120rpx; position: relative; }
.style-thumb-ph   { border-radius: 10rpx; background: rgba(255, 255, 255, 0.06); }
```

### 障碍 2：`onLoad` 的循环块在 CRLF 文件里难以安全定位

`pages/tryon/tryon.js` 是 **CRLF + 3000 行**。第 53 轮用「字符串查找」和「行号切片」两种方式都改坏过它：

- 字符串匹配：`\n` 与 `\r\n` 不一致，匹配失败；
- 行号切片：循环体内有 `})` 与 `}` 的嵌套，**按缩进找闭合括号会提前截断**。

**建议**：改这块时用 `read` 看到确切行号后，用 `edit` 工具做**唯一匹配**替换，不要用脚本拼。

### 障碍 3：`styleId` 是 `onLoad` 的局部变量，不是 `this._styleId`

想按"当前款"算相邻款时会用到它。实际写法是：

```js
let styleId = hairstyles.hasStyle(last.style) ? last.style : 'bob'
if (options && hairstyles.hasStyle(options.style)) styleId = options.style
```

### 障碍 4：补齐阶段必须分批，不能一次传 40 多 KB

一次补齐 7 张 = 37.5 KB，仍会顿一下。建议每批 4 张、间隔 200ms。

## 建议的实施步骤

1. **先落 wxml/wxss 占位**（障碍 1，已验证安全）；
2. `onLoad` 里把循环改成「当前款 ±1 生成，其余 `''`」（用 `edit` 工具改，见障碍 2/3）；
3. `onReady` 里调 `scheduleThumbFill()`；
4. 新增 `scheduleThumbFill()`：每批 4 张、200ms 间隔、`_alive` 检查、补完再递归；
5. 给 `setdata-audit` 加一条断言：**首屏载荷 < 30 KB**（现在是 57.5 KB）；
6. **真机验证**：横向滑到第 5~10 款时缩略图是否已就绪（否则用户看到占位块滑过）。

## 验收标准

- `onLoad` 载荷从 57.5 KB 降到 **30 KB 以内**；
- 滑动到任意款式时缩略图已就绪（真机）；
- 占位块在补齐后消失，不闪白；
- 回归全绿，`setdata-audit` 的容量测算显示"还能再加 4 款以上"。

## 一句话总结

**这不是一个质量轮次能安全做完的改动**——它跨 3 个文件、改的是首屏渲染路径、且需要真机确认滑动手感。
第 53 轮把它写成工单而不是硬着头皮改完，是对的。
