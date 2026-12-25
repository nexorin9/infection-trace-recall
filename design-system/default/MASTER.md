# Design System Master File

> **本文件是评审基线，不是产品代码。** 令牌真源在 `src/im/tokens.json`，唯一出口在
> `src/im/theme.ts`；本目录下的 `tokens.json` / `tokens.css` 由 `scripts/gen-tokens.mjs`
> 从真源生成，不手写。改样式请改真源，再跑一次生成脚本。
>
> **冲突时以 `uis/UI_BASELINE.md` 为准。**

---

**Project:** 医院感染批次追溯与召回系统（infection-trace-recall）
**Token version:** 1.0.0
**Category:** 临床核查 · IM 交互卡片
**Token files:** `src/im/tokens.json`（真源）→ `design-system/default/tokens.json`（副本）→ `design-system/default/tokens.css`（CSS 变量写法）
**Hard constraint:** `uis/UI_BASELINE.md`
**Audit:** `python3 cf_ui_ref.py --audit .`

---

## 0. 为什么不用自动生成的主题

自动生成器给的是「深绿 + 暗底 + Outfit/Work Sans 联网字体 + Hero/CTA 落地页」。
那套值在院内 IM 消息流里不成立：

- 暗底卡片在手机端消息流里与聊天背景割裂，夜里误读风险高；
- 联网字体（`fonts.googleapis.com`）院内网出不去，首屏就掉字体；
- 落地页的「Hero + Features + CTA」页面模式，与本产品的形态（IM 卡片）没有对应物；
- 饱和的绿色被当作主色，会和「成功 / 已闭环」这个语义位抢通道——医疗告警语境里
  红色一律表示危险，绿色必须留给「已闭环」，不能拿去当品牌色。

因此主色、字体、语义色、圆角、阴影、动效六组全部按基线改写，下面逐条留痕。

---

## 1. 色彩

### 1.1 中性层（任何医院产品先建这一层）

| 角色 | 色值 | CSS 变量 | 说明 |
|------|------|-----------|------|
| 页面背景 | `#F7F8F8` | `--color-bg` | 比纯白柔和，长时间看不刺眼 |
| 卡片面 | `#FFFFFF` | `--color-surface` | 靠 hairline 与轻阴影分层 |
| 次级面 | `#F1F4F5` | `--color-surface-muted` | 字段行底纹、空态底 |
| 分隔线 | `#E3E7EA` | `--color-border` | 1px |
| 强分隔线 | `#C9D1D6` | `--color-border-strong` | 分区块 |
| 主文字 | `#1A1F24` | `--color-text` | 不用纯黑 |
| 次要文字 | `#5B6670` | `--color-text-muted` | 说明、时间、来源 |
| 占位文字 | `#98A2AC` | `--color-text-placeholder` | 仅占位与禁用态 |

### 1.2 主色（一个）

| 角色 | 色值 | CSS 变量 | 用法 |
|------|------|-----------|------|
| 主色 | `#1F3A5F` | `--color-primary` | 主按钮、卡片标题条、关键数字 |
| 主色浅底 | `#EAF0F6` | `--color-primary-soft` | 主色区块的浅底纹 |
| 主色上文字 | `#FFFFFF` | `--color-on-primary` | 主色底上的文字 |
| 焦点环 | `#2E6BB8` | `--color-ring` | 与主色不同档，满足 3:1 对比 |

深靛，饱和度远低于 60%。主色只用于主按钮、选中态与关键数据，不做大面积背景。

### 1.3 语义四色（状态专用，不得挪用为装饰）

| 语义 | 色值 | 浅底版 | 场景 |
|------|------|--------|------|
| danger | `#B42318` | `#FCEBEA` | 取回失败、必须处理 |
| warning | `#B54708` | `#FDF3E7` | 待人工确认、临界 |
| success | `#067647` | `#E7F4EE` | 已关联、已闭环 |
| info | `#175CD3` | `#EAF1FD` | 追查中、说明 |

**状态必须同时有颜色、图标与文字**（三重编码）：色盲用户分不出红绿差别，
只靠颜色承载含义在临床场景里是事故源。图标取 Lucide 名称（`circle-check` /
`triangle-alert` / `circle-x` / `circle-minus` / `loader`），emoji 不得作图标。

### 1.4 禁止

纯黑正文 · 纯白大面积配纯黑 · 饱和原色 · 渐变背景 · 霓虹描边 · 玻璃拟态 ·
超过 5 个语义色 · 用颜色单独承载含义 · 深色模式靠反相实现。

---

## 2. 字体与排版

- **中文栈（不联网加载）**：`-apple-system, BlinkMacSystemFont, "PingFang SC",
  "HarmonyOS Sans SC", "Source Han Sans SC", "Microsoft YaHei", system-ui, sans-serif`
- **等宽栈**：`ui-monospace, "SF Mono", Menlo, Consolas, monospace`
- **字号阶梯**（基数 14，不是 16）：

| 令牌 | px | rem | 用途 |
|------|----|-----|------|
| `--text-2xs` | 11 | 0.6875 | 辅助标记、单位 |
| `--text-xs` | 12 | 0.75 | 表头、辅助说明、标签 |
| `--text-sm` | 13 | 0.8125 | 字段行正文、紧凑列表 |
| `--text-base` | 14 | 0.875 | 正文、表单、按钮 |
| `--text-lg` | 16 | 1 | 区块标题、强调正文 |
| `--text-xl` | 20 | 1.25 | 小节标题 |
| `--text-2xl` | 26 | 1.625 | 卡片主标题 |
| `--text-3xl` | 32 | 2 | 概览数字 |

- **行高**：标题 1.25（`--line-height-tight`）、正文 1.5（`--line-height-normal`）、
  表格 1.35（`--line-height-dense`）、数字 1.1（`--line-height-numeric`）。
- **字重**：只用 400 / 500 / 600。700 以上在中文里会糊。
- **数字对齐**：卡片 markdown 不支持 CSS，`tabular-nums` 不可用 → **批次号 / 台次号 /
  人数 / 时长一律用行内 code span 承载**（等宽呈现天然列对齐）。服务端日志页用
  `font-variant-numeric: tabular-nums`。
- **禁止**：正文小于 12px · Web 端用 px 写 font-size（须用 rem）· 全大写强调 ·
  一行超过 80 字符宽 · 给含文字的元素设固定高度。

---

## 3. 间距、圆角、阴影

- **间距栅格**：4 基数，8 主格 —— `--space-1` 4 / `-2` 8 / `-3` 12 / `-4` 16 /
  `-5` 20 / `-6` 24 / `-8` 32 / `-10` 40。
- **圆角**：`--radius-sm` 4 / `--radius-md` 6 / `--radius-lg` 10。
- **阴影三级，不多不少**：`--shadow-1` 卡片 / `--shadow-2` 浮层 / `--shadow-3` 模态。
- **行高**：`--row-height-compact` 32 / `--row-height-standard` 36 /
  `--row-height-clickable` 44。

---

## 4. 动效

| 令牌 | 时长 | 用在哪 |
|------|------|--------|
| `--dur-1` | 120ms | 按钮按下位移 1px + 阴影收紧 |
| `--dur-2` | 180ms | 悬停、展开、tooltip |
| `--dur-3` | 240ms | 面板、抽屉、弹窗 |
| `--dur-4` | 320ms | 路由切换、视图过渡 |

- 缓动：入场 `cubic-bezier(0.2,0.8,0.2,1)`、出场 `cubic-bezier(0.4,0,1,1)`、
  位移 `ease-in-out`。
- **使用点不超过三处**：按钮按下、面板进出、路由切换。
- **IM 卡片本身零动效**（客户端渲染，本产品不注入动画脚本）；降级块保留在
  `tokens.css` 的 `@media (prefers-reduced-motion: reduce)` 里，供服务端日志页使用。
- **禁止**：无限循环装饰动画 · 用动效掩盖加载慢 · 动 `width`/`height`/`top`/`left`。

---

## 5. 组件规格（卡片，不是落地页）

本产品没有落地页。唯一的「界面」是一张 IM 卡片，按下面四段组织：

```
┌──────────────────────────────────────────┐
│ ① 标题区   追查结果 · 主色标题条 · 1 行     │  --text-2xl / --color-primary
├──────────────────────────────────────────┤
│ ② 结论区   一句话结论 + 关键数字（唯一主角） │  --text-lg / --text-3xl
├──────────────────────────────────────────┤
│ ③ 溯源区   ① 病例 → ② 台次 → ③ 批次 → ④ 同批 │  --text-sm 字段行
│            字段行 ≤ 12 行；一屏只展开 1 条链  │  行高 --row-height-standard
├──────────────────────────────────────────┤
│ ④ 动作区   主按钮 1 个（逐条确认）+ 次按钮   │  --text-base
└──────────────────────────────────────────┘
```

- **一屏一个主角**：结论区是主角，占最大视觉权重；同屏只允许一个主按钮。
- **字段行**（企业微信 markdown 不支持表格，表格一律改为字段行）：

  ```
  ① 病例  `CASE-2026-0413`
  ② 台次  `OR-0612-03` · 切口类别 `Ⅱ`
  ③ 批次  `B2024-037` · 设备 `EQ-STER-02` · 灭菌日 `2026-04-11`
  ④ 同批台次  `OR-0612-05` / `OR-0615-01` / `OR-0620-02`
  ```

- **状态行**：`图标 + 文字标签 + 语义色` 三重编码，例如
  `已关联` / `待人工确认` / `取回失败`（图标为 Lucide SVG path，不是字符）。
- **折叠**：节点超过 `--card-collapse-after`（4）个时折叠为「还有 N 个节点」。

---

## 6. 七态齐备

| 态 | 卡片里的表现 |
|----|-------------|
| default | 字段行与按钮的常态 |
| hover | 服务端日志页的悬停高亮；IM 端由客户端处理 |
| pressed | 按钮按下位移 1px + 阴影收紧（120ms） |
| focusVisible | `outline: 2px solid var(--color-ring); outline-offset: 2px` |
| disabled | 已确认的按钮置灰 + 文案改为「已确认」 |
| loading | 卡片骨架块 / 「正在追查：已取回 2/5 节点」 |
| emptyError | 空态与错态共用一态：空态给下一步动作，错态给原因码 + 重试按钮 |

---

## 7. Pre-Delivery Checklist

- [ ] 无 emoji 当图标（用 Lucide SVG）
- [ ] 图标来自同一套图标集
- [ ] 所有可点击元素有可见焦点态
- [ ] 正文与按钮文字对比度 ≥ 4.5:1
- [ ] `prefers-reduced-motion` 已降级
- [ ] 视口 1440 / 1024 / 768 / 390 不横向溢出
- [ ] 七态齐备（含空态与错态文案）
- [ ] 令牌之外无裸色值 / 裸字号 / 裸间距

机检：`python3 cf_ui_ref.py --audit .`（error 必须清零）
一致性：`npx vitest run tests/theme.test.ts`
