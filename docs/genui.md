# Web 互动卡片（GenUI）

在 OmO Web 会话中，可以直接请助手在当前回复里渲染结构化互动卡片，无需开启命令模式。工具固定为 `render_genui`，普通 CLI 会话**不会**加载该工具。

- [快速上手](#快速上手) · [组件目录](#组件目录) · [表单字段与联动](#表单字段与联动) · [可复制示例画廊](#可复制示例画廊) · [安全与本地状态边界](#安全与本地状态边界) · [调用限制与 CLI 排除](#调用限制与-cli-排除) · [常见校验排错](#常见校验排错)

| 项目 | 当前实现规格 |
| --- | --- |
| 工具名 | `render_genui`（接收 JSON 对象 `{ version, title, summary, blocks }`） |
| `version: 2`（推荐） | **63 种** `block.type`、**5 种** `chart.chart` 模式、**11 种**表单字段类型、**2 种**表单模式（草稿表单与 `previewOnly: true` 仅本地预览表单） |
| `version: 1`（历史兼容） | **4 种**顶层块：`text`、`table`、`progress`、`choices`（不支持嵌套） |
| 序列化体积上限 | 原始 JSON 输入 **≤ 16 KiB（16,384 字节，UTF-8）** |

## 快速上手

### 正文内嵌（Web 助手）

助手可以直接在两个段落之间放卡片，无需调用工具。以下展示源格式：

````markdown
一张纸均分成四份，涂其中一份。

```genui
{"version":2,"title":"四分之一","summary":"观察涂色部分。","blocks":[{"type":"fraction","title":"等分","numerator":1,"denominator":4,"caption":"1 ÷ 4 = 25%"}]}
```

如果再涂一份，涂色面积就会翻倍。
````

只有 Web 助手正文中完整闭合的顶层三反引号 `genui` 围栏会被识别。每个文本片段最多识别前四个，每个 JSON 上限 16 KiB。无效输入、未写完的围栏和超出数量限制的块保留代码显示；展示源码时请用 `json`。用户消息、工具输出和引用示例不触发内嵌。独立工具卡片仍可使用同一份声明，无需重复输出。

### Web 用户怎么向助手要卡片

在 Web 聊天框直接用自然语言描述想要的视图即可，例如：

- **缓存与性能**：「为什么第二次读取会更快？带我看一次缓存未命中的过程，再让我调整命中率，看平均耗时如何变化。」这类问题不用点名 GenUI。参见示例库 `cache-lesson`。
- **跨学科试验**：「正方形边长翻倍，周长与面积各变化多少？让我切换边长 1、2、4 厘米对比。」

- **公式与分步推导**：「用 GenUI 讲一下 x² 的导数：先给出极限定义公式，再做分步推导，最后配一道单选小测核对斜率。」
- **算法轨迹与闪卡**：「用 GenUI 演示二分查找在 `[2, 5, 7, 11, 19]` 里找 `11` 的伪代码与每一步变量状态，再附一张循环不变量闪卡。」
- **软件流程与门禁图**：「用 GenUI 画一张 PR 合并门禁流程图，包含自动化检查、失败重跑回环和人工评审两个判断分支。」
- **数据与图表**：「用 GenUI 做一张发布质量看板：顶部放 3 个指标，下面用标签页分别放柱状图、面积图、堆叠柱状图、环形占比、热力图和耗时直方图。」
- **方案决策**：「用 GenUI 分两列对比这两个方案：左边放事实摘要和评审摘录，右边放优先级清单和 5 分制风险评分矩阵，下面补一张方案对比表和折叠的配置 diff。」
- **流程与排期**：「用 GenUI 整理发版流程：给一个步骤条标明当前在第二步，配一份本地核对清单、只读评审看板和按日期排序的日程表。」
- **筛选表格与草稿表单**：「用 GenUI 做一张可搜索、可排序、可展开行详情的巡检表，再加一个参数表单按区域实时筛选表格，提交时把结果填入草稿。」
- **仅本地试算预览**：「用 GenUI 做一个 `previewOnly` 本地试算面板，包含策略单选、5 分信心评分、评审时间和多行备注，并实时回显当前选择，不要生成提交按钮。」

### 日常使用建议

- **优先让互动真正帮上忙**：在 Web 会话中不必每次显式点名「用 GenUI」——当公式推导、算法轨迹、流程分支、数据对比、核对清单或参数试算能明显提升理解或决策效率时，助手会优先主动渲染卡片；你也可以按上述句式直接指定所需组件。
- **聚焦一张连贯卡片**：围绕同一主题把核心公式、步骤、状态或练习组织在一张清晰卡片里，提供精确数值和有价值的交互控件，而不是堆砌大量装饰性小块。
- **简单回复不强制出卡**：一句话定义、简短确认、简单事实查询，或你明确要求纯文本输出时，保持普通文字回复即可；已有卡片承载的内容，助手也不必在正文里全文重复。
- **假设数据与能力边界**：若教学或推演卡片使用了示例／假设数据，应明确标注；卡片仅做声明式展示与本地交互，**不会执行代码、不会运行数学求值引擎，也不会自动发送消息**。

### 卡片交互预期

- **全部交互本地即时生效**：切换标签页、展开折叠区或行详情、搜索／排序表格、勾选核对清单、拖动滑块、填写预览表单，以及切换推导步骤、点击流程图分支、拖动算法轨迹帧、作答单选小测、展开／收起闪卡答案，均在当前浏览器完成，**不会发送消息、不会调用模型、不会执行代码，也不会发起外部请求**。
- **永不自动发送**：只有 `version: 2` 带 `submitLabel` 的表单（显式点击提交或按回车）以及 `version: 1` 的 `choices`，会把格式化文本**追加到当前会话草稿**；消息仍需你亲自核对并点击**发送**。教学块均不含提交动作。

## 组件目录

### 顶层结构与公共键

`render_genui` 顶层只接受严格 4 个自有键（拒绝多余键）：

- `version`：`2`（推荐）或 `1`（兼容）
- `title`：非空纯文本，≤ 120 UTF-16 字符
- `summary`：非空纯文本，≤ 1,000 UTF-16 字符
- `blocks`：顶层块数组，1–12 项

在 `version: 2` 中，`section`、`tabs`、`form` 和「教学与专业表达」表中除 `math` 外的 8 种块须带 `id`。其余块均支持两个公共可选键（必填 `id` 的块除 `form` 外同样支持 `visibleWhen?`）：

- `id?`：块标识符，须匹配 `^[A-Za-z][A-Za-z0-9_-]{0,47}$`（以 ASCII 字母开头，仅含字母／数字／`_`／`-`，最长 48），拒绝保留名 `constructor`、`prototype`；整张卡片内所有块 `id` 必须唯一。
- `visibleWhen?`：`{ fieldId, op, value }`，按表单字段实时显隐该块（详见[表单字段与联动](#表单字段与联动)）。

> 记号约定：`?` 表示可选键；数量区间均为闭区间；未注明的数组默认至少 1 项；`label`/`title` ≤ 120，`detail`/`question`/`prompt`/`answer`/`explanation`/单行 `pseudocode` ≤ 256，`latex` ≤ 1,024，`text` ≤ 2,000（均按 UTF-16 码元计且会自动 `trim()`；`algorithm-trace` 的状态标量字符串允许 `0..256` 含空串）；数值须为有限数，默认范围 `±10¹²`；标有「新增」为 v2 扩展目录及教学能力。

### 数据与图表（11 种）

| `block.type` | 必填 / 可选键与数据约束 | Web 渲染与交互 |
| --- | --- | --- |
| `metrics` | `items`（1–8 × `{ label, value, detail? }`）；`value` 为非空字符串 ≤ 256 或数值 | 紧凑指标带，窄屏自动排在图表与表单上方 |
| `chart` | **5 种模式**，必填 `chart`、`title`、`series`（1–4 × `{ label, values }`，每系列 1–32 项）：<br>• `bar` / `line` / `area`（新增）：须带 `categories`（1–32），`values` 为数值（允许负数），长度须等于 `categories.length`<br>• `stacked-bar`（新增）：同上，但所有 `values` 须 **≥ 0**<br>• `scatter`：**禁止** `categories`，`values` 为 `[x, y]` 二元数值元组 | SVG 图表 + 图例 + 键盘可操作的折叠**图表数据**表；`area` 相对零线填充；`stacked-bar` 按分类堆叠正值，数据表列出各系列原值 |
| `donut`（新增） | `title`, `items`（2–8 × `{ label, value }`），每项 `value > 0` | 环形占比图 + 原值、百分比与总计，图例不依赖颜色可读 |
| `heatmap`（新增） | `title`, `columns`（1–8）, `rows`（1–12 × `{ label, values }`）；每行 `values` 长度须等于 `columns.length` | 带行列标题的数值表格，底色按实际最小／最大值缩放 |
| `score-matrix`（新增） | `title`, `max`（`> 0`）, `columns`（1–8）, `rows`（1–12 × `{ label, values }`）；每格数值须在 `[0, max]` | 按 `0..max` 着色的评分表，每格显式显示 `score / max` |
| `histogram`（新增） | `title`, `bins`（1–32 × `{ from, to, count }`）；每箱 `from < to`，相邻边界须按序首尾衔接（`prev.to === next.from`），`count` 为非负整数 | 水平频次条、区间端点与精确计数（条长编码频次，而非面积密度） |
| `range`（新增） | `title`, `items`（1–12 × `{ label, low, value, high }`）；须满足 `low ≤ value ≤ high` | 共享全局最小／最大轴，线段表示区间、圆点表示点估计，端点与点值均以文字显示 |
| `gauge`（新增） | `title`, `min`, `max`, `value`, `unit?`（≤ 16）；须满足 `min < max` 且 `min ≤ value ≤ max` | 原生无障碍 `<meter>`、当前读数与上下限端点 |
| `progress` | `label`, `value`（≥ 0）, `max`（> 0）；须满足 `value ≤ max` | 原生 `<progress>` 进度条与 `value / max` 读数 |
| `table` | `columns`（1–8）, `rows`（0–24 行，每行单元格数等于列数，单元格字符串 0–256）；可选 `rowDetails?`（长度须等于 `rows.length`，每项 0–256）、`searchable?`、`sortable?`、`filter?`（`{ fieldId, column }`） | 水平滚动容器；支持本地搜索（词长 ≤ 256）、点击表头升降序、逐行折叠**查看**详情与字段精确列筛选 |
| `comparison` | `title`, `options`（2–6 个方案名）, `features`（1–12 × `{ label, values }`）；每项 `values` 长度须等于 `options.length`，单元格 0–256 | 方案特性对比表，首列为对比项表头 |

### 决策与信息展示（8 种）

| `block.type` | 必填 / 可选键与数据约束 | Web 渲染与交互 |
| --- | --- | --- |
| `text` | `text`（非空纯文本 ≤ 2,000） | 纯文本段落 |
| `callout`（新增） | `title`, `text`（≤ 2,000）, `tone`（`"info" \| "success" \| "warning" \| "error"`） | 带文字类别与语义底色的提示块；无弹窗、链接或操作按钮 |
| `facts`（新增） | `title`, `items`（1–12 × `{ label, value }`）；`value` 为非空字符串 ≤ 256 或数值 | 紧凑键值定义列表（`<dl>`） |
| `ranked-list`（新增） | `title`, `items`（1–12 × `{ label, detail?, score? }`） | 按传入顺序展示序号与可选分值（**不会**按 `score` 自动重排）；有 `detail` 时以原生折叠披露展示 |
| `quote`（新增） | `text`（≤ 2,000）, `attribution?`（≤ 120） | 字面引用块与可选出处，不支持引用链接或富文本 |
| `code` | `text`（≤ 2,000）, `title?` | 等宽纯文本代码块（同样受 v2 纯文本与无 HTML 标签校验） |
| `diff` | `text`（≤ 2,000）, `title?` | 纯文本差异块，按行首 `+`／`-` 标记增删行 |
| `preview` | `fieldId`（须指向本卡片内已声明的表单字段 `id`）, `label` | 实时回显对应字段的人类可读值 |

### 流程、清单与日程（5 种）

| `block.type` | 必填 / 可选键与数据约束 | Web 渲染与交互 |
| --- | --- | --- |
| `stepper`（新增） | `title`, `steps`（1–12 × `{ label, detail? }`）, `current`（0 基整数，`0 ≤ current < steps.length`） | 以文字与 `aria-current="step"` 区分已完成／当前步骤／待开始；只读，不触发流程动作 |
| `checklist`（新增） | `title`, `items`（1–12 × `{ id, label, detail?, checked? }`）；项 `id` 须符合标识符规范且在同一清单内唯一，`checked` 默认 `false` | 鼠标／键盘勾选并实时更新完成计数；状态仅留在浏览器本地，**不写草稿、不调用 API** |
| `kanban`（新增） | `title`, `lanes`（1–4 × `{ title, items }`）；每列 `items` 为 0–8 × `{ label, detail? }` | 带条数与空态提示的只读泳道，窄屏自动堆叠；不支持拖拽 |
| `schedule`（新增） | `title`, `items`（1–12 × `{ date, time?, label, detail? }`）；`date` 须为真实公历 `YYYY-MM-DD`（不能以 `0000` 开头），`time` 可选且为 24 小时制 `HH:mm` | 自动按日期与时间升序排列并本地化显示；缺 `time` 标为**全天**，不做时区换算，也不修改外部日历 |
| `timeline` | `title`, `items`（1–12 × `{ label, detail?, status? }`）；`status` 为 `"pending" \| "active" \| "done" \| "error"` | 有序状态时间线，带中文／英文状态标签 |

### 图解、视觉与练习（24 种）

以下四组均要求 `title`，`id` 可选。点击示例查看完整字段和取值。

| 示例 | 适合表达什么 |
| --- | --- |
| [屋顶滴灌系统](genui-relations.json) | `tree` 单根树，按先序从深度 0 开始，最深 5；`layers` 分层结构；`cycle` 闭环；`cause-effect` 多因一果；`analogy` 对应关系与类比局限；`venn` 两集合的独有项与交集，三组不重复 |
| [岛屿来信](genui-studio.json) | `cover` 图形封面；`palette` 十六进制色板；`specimen` 字体样张；`poster` 大字海报；`gallery` 可切换的内置图形；`verse` 分行排版。适合设计稿、主题介绍、摘录，无需外链图片 |
| [车票与百分比](genui-practice.json) | `cloze` 提示与填空；`ordering` 排序；`matching` 配对；`misconception` 误区辨析；`worked-example` 例题；`glossary` 术语与例子。排序和配对按正确答案提供 2–10 项，浏览器打乱供练习，当前作答不跨刷新保留 |
| [校园气象站](genui-diagrams.json) | `number-line` 数轴；`fraction` 分数条（0 至 1，分母最多 36）；`coordinate` 坐标读点；`bitfield` 位字段（总长 ≤64）；`waveform` 数字信号（等长 2–24 位）；`balance` 正数总量比较 |

### 教学与专业表达（9 种）

以下块均支持可选 `visibleWhen?`，不含任何提交动作，不写草稿、不执行代码或数学求值；除 `math` 外均须声明卡片内唯一的 `id`。

| `block.type` | 必填 / 可选键与数据约束 | Web 渲染与交互 |
| --- | --- | --- |
| `math`（新增） | `id?`, `title`, `latex`（1–1,024 字符的裸 LaTeX，不加 `$`/`$$` 定界符，遵守纯文本过滤并拒绝活跃 TeX 宏）, `explanation?`（≤ 256） | 使用 KaTeX 离线输出 MathML（`trust: false`, `maxExpand: 128`, `maxSize: 20`），超长公式支持局部横向滚动；符合安全策略但有 LaTeX 语法错误时退化为字面源码显示，不执行数学计算 |
| `derivation`（新增） | `id`（必填）, `title`, `steps`（1–12 × `{ label, latex, explanation }`，每步 `latex` 适用与 `math` 相同的长度与 TeX 约束） | 默认停在第 1 步；通过原生步骤下拉器与「上一步」／「下一步」切换当前公式与说明，当前步骤本地记忆 |
| `flowchart`（新增） | `id`（必填）, `title`, `nodes`（1–12 × `{ id, label, kind, detail? }`，`kind` 为 `"start" \| "process" \| "decision" \| "end"`）, `edges`（0–24 × `{ from, to, label? }`）。约束：恰好 1 个 `start`；节点 `id` 唯一且全部从 `start` 可达；非 `end` 须至少 1 条出边，`end` 禁止出边；每个 `decision` 须至少 2 条出边且均带 `label`（NFKC 规范化并小写后唯一）；禁止重复 `(from, to, label)` 边；允许闭合回环（含自环） | 顶部展示有界 SVG 连线图（起止为胶囊、判断为菱形、操作为矩形；前向实线箭头、回环虚线并标 `↺`；选中节点标 `✓`；边数超过 8 时 SVG 标注 `E1..EN` 对应下方完整文本），下方为完整无障碍节点／出边列表与分支跳转按钮（点击选中并聚焦目标节点）；不做自动遍历或执行，选中节点本地记忆 |
| `algorithm-trace`（新增） | `id`（必填）, `title`, `pseudocode`（1–16 条单行文本，每条 1–256 且禁止 `\r`/`\n`）, `frames`（1–16 × `{ label, line, state, explanation }`）；`line` 为 1 基行号（`1..pseudocode.length`）；`state` 为 1–8 × `{ label, value }`，单帧内 `label` 唯一；`value` 为标量（0–256 字符串、`±10¹²` 有限数、布尔值）或 0–16 项同类标量的扁平数组 | 原生滑块与「上一步」／「下一步」切换轨迹帧，高亮对应伪代码行并展示当前变量快照与说明；仅回放静态声明快照，**代码永不实际执行**；当前帧本地记忆 |
| `quiz`（新增） | `id`（必填）, `title`, `question`（≤ 256）, `options`（2–8 × `{ id, label }`，选项 `id` 与可见 `label` 各自唯一）, `answerId`（须匹配某选项 `id`）, `explanation`（≤ 256） | 单题单选本地即时核对：点击选项后按 `answerId` 显示「答对了」或「还差一点（附正确答案）」与解析，可反复改选重试；不包含多题计分、成绩汇总或服务端提交；所选答案本地记忆 |
| `flashcard`（新增） | `id`（必填）, `title`, `prompt`（≤ 256）, `answer`（≤ 256） | 展示题面与原生折叠披露控件（「显示答案」／「隐藏答案」）；开合状态本地记忆 |
| `sequence` | `id`, `title`, `participants`（2–6 个不同名称），`steps`（1–24 × `{from,to,label,explanation}`，起点和终点须使用声明的名称） | 按消息顺序查看发送方、接收方和原因，点击任意一步或拖动滑块回看 |
| `snapshot` | `id`, `title`, `labels`（1–16 个不同名称），`frames`（1–24 × `{label,values,active,explanation}`）。每格对应一个字符串，`active` 是不重复的零基下标数组，可为空 | 逐帧查看各位置，标出关注格和相对上一帧的值变化 |
| `experiment` | `id`, `title`, `parameter`, `outputs`（1–6 个不同名称），`samples`（2–24 × `{input,values,explanation}`）。数值输入严格递增，每个输出对应一个数值 | 切换预先给定的样本，不插值、不执行表达式；在标签中写明单位，并说明假设 |

### 布局与容器（4 种）

| `block.type` | 必填 / 可选键与数据约束 | Web 渲染与交互 |
| --- | --- | --- |
| `columns`（新增） | `columns`（2–3 × `{ title?, blocks }`）；每列 `blocks` 为 1–12 个子块 | 响应式多列，窄屏按阅读顺序堆叠；子块计入全局总块数、深度和字段预算 |
| `tabs` | `id`（必填）, `tabs`（1–6 × `{ id, label, blocks }`），tab `id` 在该组件内唯一；可选 `defaultTab?`（须匹配某 tab `id`） | 支持方向键／Home／End 切换，选中页本地记忆 |
| `section` | `id`（必填）, `title`, `blocks`（1–12）；可选 `defaultOpen?`（布尔，默认折叠） | 原生折叠区，开合状态本地记忆 |
| `group` | `title`, `blocks`（1–12） | 带标题的视觉分组 |

### 表单与快速选择（2 种）

| `block.type` | 必填 / 可选键与数据约束 | Web 渲染与交互 |
| --- | --- | --- |
| `form` | 两种互斥模式（`id` 必填，`fields` 1–12 项）：<br>• **草稿表单**：`{ type: "form", id, title, submitLabel, fields }`<br>• **仅本地预览表单**（新增）：`{ type: "form", id, title, previewOnly: true, fields }`（`previewOnly: true` 替代 `submitLabel`，不可同时出现） | 草稿表单显式提交（含回车）校验通过后，将带标签的多行文本追加到当前会话草稿，**绝不自动发送**；预览表单无提交按钮，回车或提交不会写入草稿也不会发送，并始终展示「仅本地预览」提示 |
| `choices` | `label`, `options`（1–8 项非空标签，≤ 120） | **版本行为区别**：在 `version: 2` 中点击仅更新并本地记忆选中态（**不写草稿**，重复文案自动去重）；在 `version: 1` 中点击会把所选项追加到当前会话草稿（仍不自动发送） |

### 历史 `version: 1` 兼容块（4 种）

历史回执或极简卡片仍可使用 `version: 1`，仅包含以下 4 种顶层块（顶层 1–12 块，不支持嵌套、`id`、`visibleWhen`、搜索排序或表单）：

| `block.type` | 键与边界 |
| --- | --- |
| `text` | `text`（非空 ≤ 2,000） |
| `table` | `columns`（1–8，≤ 120）, `rows`（0–24 行，列宽对齐，单元格 0–256） |
| `progress` | `label`（≤ 120）, `value`（`0..max`）, `max`（`(0, 10¹²]`） |
| `choices` | `label`（≤ 120）, `options`（1–8，每项 ≤ 120）；点击追加到当前会话草稿，不自动发送 |

## 表单字段与联动

### 11 种表单字段类型

所有字段共享必填键 `type`、`id`、`label` 与可选键 `required?`、`default?`。字段 `id` 在整张卡片**跨表单全局唯一**；单表单 1–12 个字段，整张卡片所有表单合计 **≤ 24** 个字段。若设置了 `default`，必须满足该字段自身的格式、选项与步进约束。

| 字段 `type` | 专属键与取值边界 | `visibleWhen` 运算符 | 可用于 `table.filter` | `preview` 展示 |
| --- | --- | --- | --- | --- |
| `text` | 单行文本，≤ 256（`default` 允许空串） | `eq`, `ne` | 是 | 原文本 |
| `textarea`（新增） | 多行文本，≤ 2,000，保留内部换行 | `eq`, `ne`（操作数 ≤ 256） | 否 | 原文本 |
| `number` | 可选 `min?`, `max?`, `step?`（`min ≤ max`, `step > 0`；`default` 须对齐步进） | 全部 6 种（数值） | 否 | 本地化数字 |
| `slider` | 必填 `min`, `max`（`min < max`）；可选 `step?`（`0 < step ≤ max - min`）；未设 `default` 时界面初值为 `min` | 全部 6 种（数值） | 否 | 本地化数字 |
| `date` | 真实公历 `YYYY-MM-DD`；可选 `min?`, `max?`（真实日期且 `min ≤ max`） | 全部 6 种（真实日期串） | 否 | 日期字符串 |
| `time`（新增） | 严格 24 小时制 `HH:mm`；可选 `min?`, `max?`（同格式且 `min ≤ max`） | 全部 6 种（须在 `[min, max]` 内） | 否 | `HH:mm` |
| `select` | 必填 `options`（1–12 × `{ value, label }`），`value` 唯一且 ≤ 120 | `eq`, `ne`（须匹配 `value`） | 是（比对 `value`） | 选项 `label` |
| `radio`（新增） | 必填 `options`（1–12 × `{ value, label }`），`value` 唯一且 ≤ 120 | `eq`, `ne`（须匹配 `value`） | 是（比对 `value`） | 选项 `label` |
| `multiselect` | 必填 `options`（1–12 × `{ value, label }`），`default` 为去重 `value` 数组（0–12 项）；未设时初值为 `[]` | **不支持** | 否 | 选项 `label` 拼接 |
| `rating`（新增） | 必填整数 `max`（`2..10`）；取值为整数 `1..max` | 全部 6 种（须为 `1..max` 整数） | 否 | 整数分值 |
| `toggle` | 布尔值；未设 `default` 时初值为 `false` | `eq`, `ne`（布尔值） | 否 | 「是」／「否」 |

### 三种卡片内联动规则

1. **条件显隐（`visibleWhen`）**：`{ fieldId, op, value }`，其中 `op` 为 `"eq" | "ne" | "lt" | "lte" | "gt" | "gte"`。支持**前向引用**（写在 `form` 之前）。运行时不做隐式类型转换（如 `"4"` 不会匹配数字 `4`）；字段没有值时，所有条件（包括 `ne`）均判为隐藏。显式声明的空字符串默认值、`false` 和 `0` 会按原值比较。`form` 本身不得带 `visibleWhen`，也不得嵌套在任何带 `visibleWhen` 的容器（含 `group`、`section`、`tabs`、`columns`）下。
2. **表格精确筛选（`table.filter`）**：`{ fieldId, column }`，`column` 为 `0..columns.length - 1` 的整数，`fieldId` 只能引用 `text`、`select` 或 `radio` 字段。当字段有非空值时，仅保留该列单元格文本与字段值**精确相等**的行（对 `select`/`radio` 比对 `options[].value`，而非 `label`）；可与 `searchable` 和 `sortable` 同时生效。
3. **实时回显（`preview`）**：`{ type: "preview", fieldId, label }`，任意已声明字段皆可引用，未填时显示「未填写」。

## 可复制示例画廊

以下示例可直接作为 `render_genui` 参数使用。[genui-examples.json](genui-examples.json) 的 11 组示例与上方四个独立示例合计覆盖全部 63 种 v2 块、5 种图表、11 种表单字段、2 种表单模式与 4 种 v1 兼容块。

### 示例 1：快速发布检查（`callout` + `checklist` + `gauge`）

```json
{
  "version": 2,
  "title": "灰度发布前核对",
  "summary": "先确认值守负责人并核对当前容量，再扩大发布范围。",
  "blocks": [
    {
      "type": "callout",
      "tone": "warning",
      "title": "暂缓扩量",
      "text": "仍有 1 项值守确认未完成，当前保持首区灰度。"
    },
    {
      "type": "checklist",
      "title": "本地核对清单",
      "items": [
        { "id": "scope", "label": "确认首批灰度范围", "checked": true },
        { "id": "standby", "label": "确认值守负责人", "detail": "华北值守组" }
      ]
    },
    {
      "type": "gauge",
      "title": "集群容量占用",
      "min": 0,
      "max": 100,
      "value": 72,
      "unit": "%"
    }
  ]
}
```

### 示例 2：数据分析看板（`metrics` + `tabs` + 5 种 `chart` + `donut` + `heatmap` + `histogram` + `range` + `progress`）

```json
{
  "version": 2,
  "title": "版本质量与容量分析",
  "summary": "汇总本周吞吐、版本堆积、占比结构、耗时分布与交付区间估计。",
  "blocks": [
    {
      "type": "metrics",
      "items": [
        { "label": "通过检查", "value": 42, "detail": "共 47 项" },
        { "label": "待复核", "value": 5, "detail": "较昨日 -2" },
        { "label": "P95 复核耗时", "value": "18 分钟", "detail": "目标 ≤20 分钟" }
      ]
    },
    {
      "type": "tabs",
      "id": "analytics_tabs",
      "defaultTab": "charts",
      "tabs": [
        {
          "id": "charts",
          "label": "直角坐标图表",
          "blocks": [
            {
              "type": "chart",
              "chart": "bar",
              "title": "各区通过数对比",
              "categories": ["华北", "华东", "华南"],
              "series": [
                { "label": "已通过", "values": [18, 14, 10] },
                { "label": "待处理", "values": [2, 1, 2] }
              ]
            },
            {
              "type": "chart",
              "chart": "line",
              "title": "每日净增通过项",
              "categories": ["周一", "周二", "周三", "周四"],
              "series": [{ "label": "净增数", "values": [-2, 6, 4, 11] }]
            },
            {
              "type": "chart",
              "chart": "area",
              "title": "吞吐净变化面积图",
              "categories": ["周一", "周二", "周三", "周四"],
              "series": [{ "label": "完成量", "values": [-5, 10, 7, 19] }]
            },
            {
              "type": "chart",
              "chart": "stacked-bar",
              "title": "按版本堆叠工作量",
              "categories": ["版本 1", "版本 2"],
              "series": [
                { "label": "已通过", "values": [18, 24] },
                { "label": "排队中", "values": [3, 5] }
              ]
            },
            {
              "type": "chart",
              "chart": "scatter",
              "title": "改动规模与复核耗时散点",
              "series": [
                { "label": "样本", "values": [[12, 8], [28, 14], [45, 22], [19, 11]] }
              ]
            }
          ]
        },
        {
          "id": "distribution",
          "label": "占比、矩阵与分布",
          "blocks": [
            {
              "type": "donut",
              "title": "投入占比",
              "items": [
                { "label": "设计验证", "value": 4 },
                { "label": "工程交付", "value": 12 },
                { "label": "回归验收", "value": 6 }
              ]
            },
            {
              "type": "heatmap",
              "title": "时段问题密度",
              "columns": ["白班", "夜班"],
              "rows": [
                { "label": "华北", "values": [0, 6] },
                { "label": "华南", "values": [2, 9] }
              ]
            },
            {
              "type": "histogram",
              "title": "复核耗时分布（分钟）",
              "bins": [
                { "from": 0, "to": 10, "count": 6 },
                { "from": 10, "to": 20, "count": 14 },
                { "from": 20, "to": 30, "count": 4 }
              ]
            },
            {
              "type": "range",
              "title": "交付周期估计（天）",
              "items": [
                { "label": "稳妥分批", "low": 2, "value": 3, "high": 4 },
                { "label": "加速发布", "low": 1, "value": 2, "high": 5 }
              ]
            },
            {
              "type": "progress",
              "label": "总体回归进度",
              "value": 42,
              "max": 47
            }
          ]
        }
      ]
    }
  ]
}
```

### 示例 3：方案决策与多列对照（`columns` + `facts` + `quote` + `ranked-list` + `score-matrix` + `comparison` + `section` + `code` + `diff`）

```json
{
  "version": 2,
  "title": "发布策略评审",
  "summary": "对比分批灰度与全量加速两种路径，附事实摘要、风险评分与配置改动。",
  "blocks": [
    {
      "type": "columns",
      "columns": [
        {
          "title": "背景与摘录",
          "blocks": [
            {
              "type": "facts",
              "title": "核心事实",
              "items": [
                { "label": "负责团队", "value": "华北发布组" },
                { "label": "剩余阻塞项", "value": 1 }
              ]
            },
            {
              "type": "quote",
              "text": "先在单一集群验证核心路径，再按批次扩大流量范围。",
              "attribution": "评审纪要"
            }
          ]
        },
        {
          "title": "优先级与评分",
          "blocks": [
            {
              "type": "ranked-list",
              "title": "建议执行顺序",
              "items": [
                { "label": "单区灰度验证", "detail": "将首次影响面限制在单个集群，便于快速回滚。", "score": 93 },
                { "label": "顺延一日复核", "detail": "增加 1 天观察窗口，补齐边界样本。", "score": 76 }
              ]
            },
            {
              "type": "score-matrix",
              "title": "风险维度评分",
              "max": 5,
              "columns": ["安全性", "交付速度"],
              "rows": [
                { "label": "分批灰度", "values": [5, 3] },
                { "label": "加速全量", "values": [2, 5] }
              ]
            }
          ]
        }
      ]
    },
    {
      "type": "comparison",
      "title": "候选方案对比",
      "options": ["分批灰度", "加速全量"],
      "features": [
        { "label": "回滚半径", "values": ["单集群", "全部集群"] },
        { "label": "预计耗时", "values": ["3 天", "2 天"] }
      ]
    },
    {
      "type": "section",
      "id": "config_evidence",
      "title": "变更片段（默认折叠）",
      "defaultOpen": false,
      "blocks": [
        {
          "type": "code",
          "title": "灰度守卫判断",
          "text": "if (passed >= required && !hasBlocker) {\n  rolloutNextBatch();\n}"
        },
        {
          "type": "diff",
          "title": "批次配置差异",
          "text": "- batchSize: 100\n+ batchSize: 25\n+ pauseMinutes: 30"
        }
      ]
    }
  ]
}
```

### 示例 4：流程步骤、看板与日程（`stepper` + `checklist` + `kanban` + `schedule` + `timeline`）

```json
{
  "version": 2,
  "title": "十二月发版排期与队列",
  "summary": "查看当前卡点、待核对事项、只读评审泳道与本地化日程。",
  "blocks": [
    {
      "type": "stepper",
      "title": "发布阶段",
      "current": 1,
      "steps": [
        { "label": "构建校验" },
        { "label": "人工复核", "detail": "确认剩余边界样本" },
        { "label": "扩大灰度" }
      ]
    },
    {
      "type": "checklist",
      "title": "交接核对",
      "items": [
        { "id": "notes", "label": "复核发布说明", "checked": true },
        { "id": "rollback", "label": "确认回滚手册就绪", "detail": "仅保存在当前浏览器" }
      ]
    },
    {
      "type": "kanban",
      "title": "只读评审队列",
      "lanes": [
        { "title": "评审中", "items": [{ "label": "覆盖率说明", "detail": "华北组" }] },
        { "title": "已就绪", "items": [{ "label": "版本摘要" }] },
        { "title": "已归档", "items": [] }
      ]
    },
    {
      "type": "schedule",
      "title": "关键日程",
      "items": [
        { "date": "2026-12-11", "label": "大区同步会", "detail": "全天窗口" },
        { "date": "2026-12-10", "time": "09:30", "label": "卡点评审" }
      ]
    },
    {
      "type": "timeline",
      "title": "状态时间线",
      "items": [
        { "label": "自动化回归", "status": "done", "detail": "全部通过" },
        { "label": "单区灰度观察", "status": "active", "detail": "监控指标正常" },
        { "label": "全量放量", "status": "pending" }
      ]
    }
  ]
}
```

### 示例 5：可筛选表格、联动显隐与草稿表单（`table` + 草稿 `form` + `preview` + `group` + `choices`）

```json
{
  "version": 2,
  "title": "巡检筛选与交接草稿",
  "summary": "修改区域下拉可即时筛选表格；提交表单只会将摘要追加到当前会话草稿，不会自动发送。",
  "blocks": [
    {
      "type": "text",
      "text": "下方表格支持本地搜索、点击表头排序、展开行详情，并与表单中的「区域」字段精确联动。"
    },
    {
      "type": "group",
      "title": "巡检明细",
      "blocks": [
        {
          "type": "table",
          "id": "runs_table",
          "columns": ["区域", "环境", "通过项", "复核日期"],
          "rows": [
            ["north", "预发", "18", "2026-12-09"],
            ["west", "生产", "12", "2026-12-08"],
            ["north", "生产", "16", "2026-12-10"]
          ],
          "rowDetails": [
            "预发环境已全部通过",
            "生产环境仍有 2 项排队",
            "生产环境首轮抽检通过"
          ],
          "searchable": true,
          "sortable": true,
          "filter": { "fieldId": "region", "column": 0 }
        }
      ]
    },
    {
      "type": "form",
      "id": "handoff_form",
      "title": "生成交接草稿",
      "submitLabel": "填入草稿",
      "fields": [
        { "type": "text", "id": "owner", "label": "值守人", "required": true, "default": "林工" },
        {
          "type": "select",
          "id": "region",
          "label": "区域",
          "default": "north",
          "options": [
            { "value": "north", "label": "华北区" },
            { "value": "west", "label": "华西区" }
          ]
        },
        { "type": "number", "id": "batch_count", "label": "批次数", "min": 1, "max": 10, "step": 1, "default": 3 },
        { "type": "date", "id": "review_date", "label": "计划日期", "min": "2026-12-01", "max": "2026-12-31", "default": "2026-12-11" },
        { "type": "slider", "id": "min_score", "label": "最低通过分", "min": 0, "max": 10, "step": 2, "default": 6 },
        { "type": "toggle", "id": "show_summary", "label": "显示当前区域回显", "default": true },
        {
          "type": "multiselect",
          "id": "notify_groups",
          "label": "同步角色",
          "default": ["ops"],
          "options": [
            { "value": "ops", "label": "运维" },
            { "value": "qa", "label": "测试" }
          ]
        }
      ]
    },
    {
      "type": "preview",
      "fieldId": "region",
      "label": "当前选中区域",
      "visibleWhen": { "fieldId": "show_summary", "op": "eq", "value": true }
    },
    {
      "type": "choices",
      "label": "本地标记下一关注方向（v2 仅本地记忆）",
      "options": ["先看华北生产", "先看华西排队"]
    }
  ]
}
```

### 示例 6：仅本地预览表单与 4 种新增字段（`previewOnly: true` + `radio` / `rating` / `time` / `textarea`）

```json
{
  "version": 2,
  "title": "方案试算（仅本地预览）",
  "summary": "展示 previewOnly 表单及 textarea、radio、rating、time 四种新增字段，无提交按钮且不写入草稿。",
  "blocks": [
    {
      "type": "form",
      "id": "local_plan",
      "title": "本地推演参数",
      "previewOnly": true,
      "fields": [
        {
          "type": "radio",
          "id": "strategy",
          "label": "策略",
          "default": "safe",
          "options": [
            { "value": "safe", "label": "分批灰度" },
            { "value": "fast", "label": "加速发布" }
          ]
        },
        { "type": "rating", "id": "confidence", "label": "信心评分", "max": 5, "default": 4 },
        { "type": "time", "id": "window_time", "label": "评审时间", "min": "08:00", "max": "20:00", "default": "09:30" },
        { "type": "textarea", "id": "memo", "label": "补充备注", "default": "对比两个候选路径\n记录需要跟进的风险点" }
      ]
    },
    {
      "type": "preview",
      "fieldId": "strategy",
      "label": "当前试算策略"
    },
    {
      "type": "callout",
      "tone": "info",
      "title": "信心分偏低提示",
      "text": "当前信心评分低于 3 分，建议补充边界验证后再安排发布。",
      "visibleWhen": { "fieldId": "confidence", "op": "lt", "value": 3 }
    },
    {
      "type": "table",
      "columns": ["策略键", "节奏", "观察窗口"],
      "rows": [
        ["safe", "分批 25%", "30 分钟"],
        ["fast", "全量切换", "10 分钟"]
      ],
      "filter": { "fieldId": "strategy", "column": 0 }
    }
  ]
}
```

### 示例 7：LaTeX 公式、分步推导与自测（`math` + `derivation` + `quiz`）

```json
{
  "version": 2,
  "title": "二次函数导数推导与自测",
  "summary": "先展示导数的极限定义，再逐步展开 x² 的求导过程，最后用一道本地单选小测核对斜率计算。",
  "blocks": [
    {
      "type": "math",
      "title": "导数的极限定义",
      "latex": "f'(x) = \\lim_{h \\to 0} \\frac{f(x + h) - f(x)}{h}",
      "explanation": "当区间宽度 h 趋近于 0 时，割线斜率的极限就是函数在该点的切线斜率。"
    },
    {
      "type": "derivation",
      "id": "square_derivative",
      "title": "分步推导 (x^2)' = 2x",
      "steps": [
        {
          "label": "写出差商",
          "latex": "\\frac{(x + h)^2 - x^2}{h}",
          "explanation": "把 f(x) = x^2 代入导数的差商定义。"
        },
        {
          "label": "展开并约去 h",
          "latex": "\\frac{x^2 + 2xh + h^2 - x^2}{h} = 2x + h",
          "explanation": "抵消 x^2 项后，分子分母同除以非零增量 h。"
        },
        {
          "label": "取 h 趋近于 0 的极限",
          "latex": "\\lim_{h \\to 0} (2x + h) = 2x",
          "explanation": "随着 h 趋近于 0，剩余项 2x 即为导函数。"
        }
      ]
    },
    {
      "type": "quiz",
      "id": "derivative_check",
      "title": "即时自测",
      "question": "函数 f(x) = x^2 在 x = 3 处的切线斜率是多少？",
      "options": [
        { "id": "opt_3", "label": "3" },
        { "id": "opt_6", "label": "6" },
        { "id": "opt_9", "label": "9" }
      ],
      "answerId": "opt_6",
      "explanation": "由推导结果 f'(x) = 2x 可得 f'(3) = 2 × 3 = 6。"
    }
  ]
}
```

### 示例 8：算法状态轨迹与概念闪卡（`algorithm-trace` + `flashcard`）

```json
{
  "version": 2,
  "title": "二分查找单步轨迹与不变量",
  "summary": "静态回放在有序数组中查找 11 的伪代码行号与变量快照（不执行代码），并附循环不变量闪卡。",
  "blocks": [
    {
      "type": "algorithm-trace",
      "id": "binary_search_trace",
      "title": "二分查找（目标值 11）",
      "pseudocode": [
        "mid = floor((lo + hi) / 2)",
        "if arr[mid] == target: return mid",
        "if arr[mid] < target: lo = mid + 1",
        "else: hi = mid - 1"
      ],
      "frames": [
        {
          "label": "取首轮中点",
          "line": 1,
          "state": [
            { "label": "arr", "value": [2, 5, 7, 11, 19] },
            { "label": "lo", "value": 0 },
            { "label": "hi", "value": 4 },
            { "label": "mid", "value": 2 },
            { "label": "found", "value": false }
          ],
          "explanation": "区间 [0, 4] 的中点为索引 2，对应元素 7。"
        },
        {
          "label": "收缩左边界",
          "line": 3,
          "state": [
            { "label": "arr[mid]", "value": 7 },
            { "label": "target", "value": 11 },
            { "label": "lo", "value": 3 },
            { "label": "hi", "value": 4 }
          ],
          "explanation": "因为 7 小于 11，舍弃左半区间并将 lo 更新为 3。"
        },
        {
          "label": "命中目标",
          "line": 2,
          "state": [
            { "label": "mid", "value": 3 },
            { "label": "arr[mid]", "value": 11 },
            { "label": "found", "value": true },
            { "label": "result", "value": "返回索引 3" }
          ],
          "explanation": "新中点索引 3 恰好等于目标值 11，查找结束。"
        }
      ]
    },
    {
      "type": "flashcard",
      "id": "binary_search_invariant",
      "title": "循环不变量闪卡",
      "prompt": "每轮缩窄区间后，目标值若存在一定位于哪里？",
      "answer": "若目标值存在于有序数组中，它始终落在闭区间 [lo, hi] 内。"
    }
  ]
}
```

### 示例 9：软件发布门禁流程图（`flowchart` + `callout`）

```json
{
  "version": 2,
  "title": "PR 合并门禁流程",
  "summary": "通过有向节点与判断分支查看自动检查、评审修改与重跑回环路径，所有节点跳转仅在本地生效。",
  "blocks": [
    {
      "type": "flowchart",
      "id": "pr_release_gate",
      "title": "PR 合并门禁",
      "nodes": [
        { "id": "open_pr", "label": "提交变更 PR", "kind": "start", "detail": "完成代码改动并触发自动化流水线。" },
        { "id": "ci_check", "label": "自动化检查通过？", "kind": "decision", "detail": "核对单元测试、类型检查与构建产物。" },
        { "id": "fix_ci", "label": "修复失败项", "kind": "process", "detail": "定位失败原因、补充测试并重新推送。" },
        { "id": "code_review", "label": "评审批准？", "kind": "decision", "detail": "由维护者审查变更范围与回滚方案。" },
        { "id": "address_review", "label": "按评审意见修改", "kind": "process", "detail": "处理评审意见后回到自动化检查。" },
        { "id": "merge_pr", "label": "合并发布", "kind": "end", "detail": "所有门禁通过，允许合并到主干。" }
      ],
      "edges": [
        { "from": "open_pr", "to": "ci_check" },
        { "from": "ci_check", "to": "code_review", "label": "通过" },
        { "from": "ci_check", "to": "fix_ci", "label": "失败" },
        { "from": "fix_ci", "to": "ci_check", "label": "重跑检查" },
        { "from": "code_review", "to": "merge_pr", "label": "批准" },
        { "from": "code_review", "to": "address_review", "label": "需修改" },
        { "from": "address_review", "to": "ci_check", "label": "重新验证" }
      ]
    },
    {
      "type": "callout",
      "tone": "info",
      "title": "仅本地交互浏览",
      "text": "点击流程图节点或分支按钮只会在当前浏览器切换高亮并记忆位置，不会触发构建、合并或外部请求。"
    }
  ]
}
```

### 示例 10：旧版 `version: 1` 兼容载荷

```json
{
  "version": 1,
  "title": "发布检查（v1）",
  "summary": "历史 v1 卡片仅支持 text、table、progress、choices 四种顶层块。",
  "blocks": [
    { "type": "text", "text": "构建与基础测试已完成，等待人工确认下一步。" },
    { "type": "table", "columns": ["检查项", "状态"], "rows": [["打包构建", "通过"], ["灰度复核", "进行中"]] },
    { "type": "progress", "label": "检查进度", "value": 2, "max": 4 },
    { "type": "choices", "label": "下一步（v1 点击可填入草稿）", "options": ["继续复核", "暂缓发布"] }
  ]
}
```

## 安全与本地状态边界

### 禁止脚本、外链与自动发送

- **纯声明式数据，无脚本、无代码执行与无任意 DOM**：模型只能声明受控组件及数据，不能运行脚本、执行用户代码、调用数学求值器、加载第三方控件／Mermaid 或请求外部资产。解析器对所有对象执行严格自有键校验（`additionalProperties: false`），并拒绝稀疏数组和非普通对象原型。
- **v2 严格纯文本与活跃 TeX 过滤**：所有 v2 文本字段（含 `code`、`diff`、`textarea` 默认值及教学块字段）均禁止：
  - HTML／XML 标签或声明（如 `<img ...>`、`<script>`、`</...>`、`<!...`、`<?...`）；
  - URL 协议与协议相对链接（如 `http://`、`https://`、`ftp://`、`ws://`、`javascript:`、`vbscript:`、`data:`、`blob:`、`file:`、`mailto:`、`tel:`、`www.`、`//host/...`）；
  - Markdown 链接与引用定义（`[text](target)`、`[id]: url`）；
  - 控制字符与双向文本控制符（保留正常换行 `\n`/`\r` 与制表符 `\t`）。
  - 在 `math.latex` 与 `derivation.steps[].latex` 中，还额外拦截活跃 TeX 宏（`\href`、`\url`、`\includegraphics`、`\htmlClass`、`\htmlId`、`\htmlStyle`、`\htmlData`、`\def`、`\gdef`、`\edef`、`\xdef`、`\let`、`\futurelet`、`\global`、`\newcommand`、`\renewcommand`、`\providecommand`、`\csname`、`\endcsname`），命中即整卡拒绝。前端使用 KaTeX 以 `output: "mathml"`、`trust: false`、`maxExpand: 128`、`maxSize: 20` 渲染；符合安全策略但存在普通 LaTeX 语法错误时，仅退化显示字面源码，不提升信任级别。
- **绝不自动发送消息或调用工具**：
  - 只有 **v2 草稿表单（带 `submitLabel`）显式提交**和 **v1 `choices` 点击**会把文本追加到当前激活 Web 会话的草稿；若当前会话未激活、正在切换、输入框不可用、处于命令模式或草稿超过 200,000 字符上限，会安全拒绝并提示「未填入草稿」。
  - **v2 `previewOnly: true` 表单**、**`checklist`**、**v2 `choices`** 与全部教学块永远不会写入草稿，更不会自动发送或发起 API 写入。

### 浏览器本地状态恢复与隔离

- **仅在当前浏览器保存**：v2 卡片交互状态存在 `localStorage`（键前缀 `omo-web-genui:v2:`），不写回服务端、工具回执或 Native 历史记录。
- **按调用与内容精确隔离**：存储键绑定 `(sessionId, callId, payload 长度与哈希)`，读取时还会比对完整序列化 `payload` 是否一致（哈希冲突时 fail-closed），确保跨会话、跨工具调用、或卡片内容变化时不会串状态。
- **可恢复的状态项**：已声明且仍合法的表单字段值、`tabs` 当前页、`section` 折叠开合、`checklist` 勾选状态、v2 `choices` 选中项、`table` 搜索词与排序状态，以及 `derivation` 当前步骤、`flowchart` 当前选中节点、`algorithm-trace` 当前帧、`quiz` 所选答案、`flashcard` 展开／收起状态。
- **保留上限**：最多保留 **32 条**卡片记录，单条最长保留 **7 天**，单条序列化缓存记录不超过 **65,536 个 UTF-16 码元**；换设备、清除站点数据或过期后自动恢复为卡片声明的默认值。

## 调用限制与 CLI 排除

### 按版本与按调用的硬上限

每次 `render_genui` 调用独立按声明的 `version` 校验，不混用 v1 与 v2 字段：

| 限制项 | `version: 1` | `version: 2` |
| --- | --- | --- |
| 原始序列化 JSON（UTF-8） | ≤ 16 KiB（16,384 字节） | ≤ 16 KiB（16,384 字节） |
| 总块数（含嵌套子块） | 1–12（无嵌套） | 1–24 |
| 单层块数组（顶层及容器内） | 1–12 | 1–12 |
| 嵌套深度 | 1 层 | ≤ 4 层（顶层块为第 1 层） |
| 表单字段数 | 不支持表单 | 单表单 1–12；整卡合计 ≤ 24 |
| 文本长度（UTF-16） | `title` ≤ 120，`summary` ≤ 1,000，`text` ≤ 2,000，单元格 ≤ 256，选项 ≤ 120 | 同左，另 `detail`/`question`/`prompt`/`answer`/`explanation`/单行 `pseudocode`/字段 `text` ≤ 256，`latex` ≤ 1,024，`gauge.unit` ≤ 16，`id` ≤ 48，`algorithm-trace` 状态标量串 0–256 |
| 教学块集合上限 | 不支持教学块 | `derivation.steps` 1–12；`flowchart.nodes` 1–12 / `edges` 0–24；`algorithm-trace.pseudocode` 1–16 / `frames` 1–16 / `state` 1–8 / 扁平数组 0–16；`quiz.options` 2–8 |
| 数值范围 | `progress`：`0 ≤ value ≤ max ≤ 10¹²`（`max > 0`） | 有限数，默认 `±10¹²`；表单提交态 JSON 同样 ≤ 16 KiB |
| 纯文本回退（`content[0].text`） | 必填非空且 ≤ 16 KiB UTF-8 | 同左；仅含非教学块时超出按安全码点边界截断并附加 `\n\n[More data in the GenUI card]`；**包含任意教学块**且可读文本超限时，回退为完整已校验声明的纯 JSON（2 空格缩进能装下 16 KiB 则缩进，否则紧凑 JSON） |

> 超过载荷上限时，不要把大段原始日志直接塞进表格或文本，应先输出摘要、指标或分段标签页。

### 渲染归属与回放条件

Web 端只有在全部条件同时满足时才会渲染卡片：

1. 工具名精确为 `render_genui`，且具备合法非空 `callId`（≤ 256 字符、无控制字符）；
2. 工具调用已最终完成且成功（`tool_execution_end` 或持久化 `toolResult` 中 `isError === false`、无 `errorMessage`、未标记 `partial`/`truncated`）；
3. 回执包含合法非空纯文本回退（≤ 16 KiB UTF-8）且 `details.genui` 通过严格解析。流式中间态（`tool_execution_start`/`tool_execution_update`/`partialResult`）和失败调用不会渲染卡片。

### 普通 CLI 排除与非 Web 纯文本回退

- **普通 CLI 不加载 `render_genui`**：该工具仅由 OmO Web 服务端在启用 `renderGenui: true` 时，通过 `--extension native/web-genui.mjs` 注入到受控的私有 Native 子进程，**不会**改动本机 CLI profile，也不会通过 Web 静态路径暴露扩展源码。
- **纯文本回退**：`render_genui` 自动生成静态纯文本清单（写入 `content[0].text`），包括未激活标签页、条件隐藏块、图表数值、日程、默认值，以及教学块的全部推导步骤、流程图节点与有向边、伪代码与状态帧、测验答案与解析和闪卡答案。若展开文本超过 16 KiB，仅含非教学块的卡片会截断并标记更多数据仍在卡片中，**含教学块的卡片**则会输出完整已校验声明的纯 JSON（控制在 16 KiB 内）以防丢失公式或答案。浏览器里的交互状态不写回工具回执或 Native 历史。

## 常见校验排错

以下任一问题都会导致 `render_genui` 报错拒绝整张卡片：

| 常见错误 | 原因与修正方式 |
| --- | --- |
| `stacked-bar` 包含负数 | 堆叠柱状图所有 `values` 须 **≥ 0**；含负值请改用 `bar`、`line` 或 `area` |
| `scatter` 带了 `categories` | 散点图禁止传 `categories`，`series[].values` 须为 `[x, y]` 二元组 |
| `donut` 项数不足或出现 `0` | 须提供 **2–8** 项且每项 `value > 0` |
| `histogram` 分箱不连续或反向 | 每个分箱须 `from < to`，且相邻分箱须严格 `bins[i - 1].to === bins[i].from` |
| `range` 或 `gauge` 顺序非法 | `range` 须满足 `low ≤ value ≤ high`；`gauge` 须满足 `min < max` 且 `min ≤ value ≤ max` |
| `score-matrix` 分值越界 | 所有单元格须在 `[0, max]`，且每行长度等于 `columns.length` |
| `schedule` / `date` / `time` 格式不合法 | 日期须为真实公历 `YYYY-MM-DD`（如 `2026-02-29` 非法）；时间须为补零 24 小时制 `HH:mm`（如 `09:30`，不能写 `9:30` 或 `24:01`） |
| `previewOnly` 与 `submitLabel` 并存 | 二者互斥：预览表单只传 `previewOnly: true`，草稿表单只传 `submitLabel` |
| `form` 放在条件块内部 | `form` 不能带 `visibleWhen`，也不能嵌套在任何带 `visibleWhen` 的容器（含 `columns`/`tabs`/`group`/`section`）下 |
| 文本或 `code`/`diff` 含链接或尖括号标签 | v2 拒绝所有 URL／协议前缀、Markdown 链接及 HTML 标签（如 `<script>`、`<img>`）；需改写为纯文本说明 |
| `math` / `derivation` 含活跃 TeX 宏或超长 | `latex` 须为 1–1,024 字符的裸 LaTeX，禁止 `\href`、`\url`、`\includegraphics`、`\html*`、`\def`/`\newcommand` 等宏及链接／标签；普通语法错误不会拒卡，前端退化为字面源码 |
| `flowchart` 图结构校验失败 | 必须恰好 1 个 `start` 节点且全图从 `start` 可达；非 `end` 须有出边、`end` 禁止出边；每个 `decision` 须至少 2 条出边且均带非空 `label`（NFKC + 小写后唯一）；禁止重复 `(from, to, label)` 边 |
| `algorithm-trace` 伪代码换行、行号越界或状态不合法 | `pseudocode` 每项须为单行（不能含 `\n`/`\r`）；`frames[].line` 为 1 基行号且 `≤ pseudocode.length`；单帧 `state[].label` 不可重复；`value` 仅支持标量或 0–16 项一维扁平标量数组 |
| `quiz` 选项重复或 `answerId` 无效 | `options` 须为 2–8 项，选项 `id` 与可见 `label` 均须在题内唯一，且 `answerId` 必须匹配其中一个选项 `id` |
| 重复 `id` 或字段超限 | 块 `id` 卡片内唯一，表单字段 `id` 跨表单唯一，`checklist` 项 `id` 同清单唯一，`tabs` 页签 `id` 同组唯一，`flowchart` 节点 `id` 同图唯一，`quiz` 选项 `id` 同题唯一 |

## 相关文档

- [使用详解](usage.md)
- [Extra OmO Extension 与 Web 原生能力](extra-omo-extension.md)
- [完整可复制示例 JSON](genui-examples.json)
