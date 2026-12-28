<p align="center">
  <a href="https://xxm222.github.io/ecommerce-batch-listing/"><img src="docs/assets/goods-workspace.svg" width="100%" alt="电商批量上架助手 · Goods Workspace · 整理一次商品资料，按店批量保存草稿"></a>
</p>

<p align="center">
  <a href="LICENSE"><img alt="Apache-2.0 License" src="https://img.shields.io/badge/License-Apache--2.0-315ED8"></a>
  <a href="https://github.com/XXm222/ecommerce-batch-listing/releases/latest"><img alt="最新正式版" src="https://img.shields.io/github/v/release/XXm222/ecommerce-batch-listing?label=Release&amp;color=315ED8"></a>
  <a href="https://github.com/XXm222/ecommerce-batch-listing/actions/workflows/ci.yml"><img alt="主分支构建与测试" src="https://img.shields.io/github/actions/workflow/status/XXm222/ecommerce-batch-listing/ci.yml?branch=main&amp;label=CI"></a>
  <a href="https://github.com/XXm222/ecommerce-batch-listing/releases"><img alt="发布附件累计下载次数" src="https://img.shields.io/github/downloads/XXm222/ecommerce-batch-listing/total?color=315ED8&amp;label=Downloads"></a>
</p>

<p align="center">
  <a href="https://xxm222.github.io/ecommerce-batch-listing/">官网</a> ·
  <a href="#核心能力一览">核心能力</a> ·
  <a href="#平台与类目覆盖">平台与模板</a> ·
  <a href="#3-分钟快速上手">快速上手</a> ·
  <a href="#mcp-与二次开发">MCP 与开发</a> ·
  <a href="#加入交流群">交流群</a> ·
  <a href="#请作者喝杯咖啡">请喝咖啡</a> ·
  <a href="#开源许可与类目适配服务">免费商用与定制</a> ·
  <a href="https://github.com/XXm222/shop-pulse">姐妹项目 ShopPulse ↗</a>
</p>

<p align="center">
  <strong>支持拼多多 · 淘宝 / 天猫 · 抖店的开源桌面批量铺货工作台</strong><br>
  基于 <strong>Apache-2.0</strong> 免费商用（原 Pro 能力已全面合并）· 本机运行资料不出电脑 · <strong>全程只保存草稿箱，绝不自动发布售卖</strong>
</p>

<p align="center">
  <a href="https://github.com/XXm222/ecommerce-batch-listing/releases/download/v0.2.2/GoodsWorkspace-0.2.2-win-x64.exe"><img src="docs/assets/download-windows.svg" alt="下载 Windows x64 安装包" width="152"></a>
  &nbsp;
  <a href="https://github.com/XXm222/ecommerce-batch-listing/releases/download/v0.2.2/GoodsWorkspace-0.2.2-mac-arm64.dmg"><img src="docs/assets/download-macos.svg" alt="下载 macOS Apple 芯片安装包" width="152"></a>
</p>

<p align="center">
  最新正式版 <a href="https://github.com/XXm222/ecommerce-batch-listing/releases/tag/v0.2.2">v0.2.2</a> ·
  <a href="https://github.com/XXm222/ecommerce-batch-listing/releases/download/v0.2.2/SHA256SUMS.txt">SHA-256 校验值</a> ·
  <a href="CHANGELOG.md">更新记录</a> ·
  <a href="项目文档/README.md">使用文档</a>
</p>

<p align="center">
  <sub>遵循 <a href="LICENSE">Apache-2.0</a> 开源协议 · <strong>个人与企业均免费商用</strong> · <strong>二次分发须在 <a href="NOTICE">NOTICE</a> 中写明本项目出处</strong> · 特定类目代适配按服务收费</sub>
</p>

> [!TIP]
> **同系列开源项目推荐 · [ShopPulse（多平台电商经营监控 + 客服聊天自动质检）](https://github.com/XXm222/shop-pulse)**
>
> 铺完货后的日常盯盘与客服复盘，推荐搭配 **[ShopPulse](https://github.com/XXm222/shop-pulse)**：已适配拼多多、淘宝/天猫、抖店、京东，内置本地指纹浏览器多店定时采集、客服聊天自动质检与只读 MCP，纯 SQLite + Docker 开箱即用，**MIT 开源免费商用**。

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="docs/assets/preview-still.webp">
  <img src="docs/assets/listing-preview.webp" width="100%" alt="电商批量上架助手桌面演示：查看三平台商品列表、选择目标平台、更换主图并逐项核对规格价格。">
</picture>
<p align="center"><sub>桌面端实拍演示（虚构商品数据）· <a href="docs/assets/preview-still.webp">查看静态大图</a></sub></p>

---

## 核心能力一览

| 模块 | 核心解决什么问题 | 关键特性 |
| :--- | :--- | :--- |
| **比特多店并发 & 一键导店** | 多店手动逐个切号、易串店、配置繁琐 | 免扩展直连比特 API（1–10 店真并发）、**一键免密批量导入比特窗口**、多店差异化调价与主图防重 |
| **AI 运营助手（`Ctrl+K` 分屏）** | 杂乱素材不会理、报错看不懂、建品慢 | 右侧非模态分屏副驾驶、**直接拖入无命名素材文件夹看图分主图/详情/SKU色图**、富文本表格与缩略图预览、确认卡一键存草稿 |
| **原生 AI 生图工作台（BYOK）** | 缺美工、换图防同质化慢、不会写提示词 | **10 套离线精选商业模板画廊**、拖拽结构化风格蒸馏（Gemini 视觉自动升舱）、积木式自由组合、4 大生图协议 + 免费模型探测 |
| **三平台新类目自适配 Agent** | 新类目必填属性/枚举值各异、人工适配慢 | 拼多多 / 抖店 / 淘宝下拉探测、**候选 → 验证通过 → 正式启用**三态缓存（0 Token 复用）、**一键导出店铺专属标准 Excel** |
| **安全排障与脱敏诊断包** | 遇到底层新规则不好反馈、担心隐私泄漏 | 白名单脱敏（绝不含账号/Cookie/密钥/手机号）、明文预览、支持**一键上报或本地导出 JSON** |
| **23 个全链路本机 MCP 工具** | 外部 Agent 无法安全联动本机铺货链路 | `127.0.0.1:19527/mcp`（Bearer 鉴权），无缝接入 Cursor / Claude Desktop / OpenClaw |

---

## 详细功能亮点

### 1. 比特浏览器免扩展直连 · 多店并发与一键防重

- **一键免密批量导店**：自动连接本机比特浏览器 API（`http://127.0.0.1:54345`），在「店铺管理」一键列出所有 Chrome 窗口，勾选即可批量建店并支持三平台**比特窗口免密浏览器态**（系统浏览器扩展模式仍保留为兼容兜底）。
- **1–10 家店铺真并发**：按比特窗口物理隔离调度，默认 3 并发（设置可调），同店严格串行、跨店互不干扰。
- **多店一键防重与差异化调价**：勾选 2 家及以上店铺时，支持自动为 2/3/… 号店错峰重排主图、追加 `S2-`/`S3-` SKU 前缀、按比例/固定金额调价及价格尾数（`.9` / `.8` / `.99`），绝不污染原商品库。

### 2. 右侧分屏「AI 运营助手」与杂乱文件夹看图整理

- **非模态分屏 + 快捷键 `Ctrl+K`**：点开时左侧工作区自动让位，一边看商品表/执行记录一边指挥 AI；长耗时任务支持随时点「停止」取消。
- **杂乱图片目录一键看图归类**：直接把本地无命名素材文件夹拖进助手面板，自动执行 **0 Token 本地初筛（SHA-256 去重、过滤 `<300px` 图标与坏图、安全目录护栏）→ 视觉模型缩略图批量看图排序**，自动选出首图、主图轮播、详情图、颜色 SKU 图并反推标题与属性，聊天区直接展示**缩略图预览卡**。
- **受控工具调用 + 确认卡**：支持排查失败任务（含是否掉进页面模式与各步耗时）、补齐本地商品属性、按店铺类目建品入库；所有跑店/导出/上报动作均以确认卡片呈现，绝不越权自动发布。

### 3. 原生桌面端「AI 生图工作台」（BYOK，软件不抽成）

- **10 套离线精选电商模板画廊**：内置首图棚拍、合规白底、卖点信息图、3D 爆炸结构、分屏对比、礼盒陈列、服饰穿搭/工艺微距、食品食欲微距、3C 科技轮廓光等 10 套可视化模板，支持主图/轮播/详情三池积木自由组合。
- **拖拽式结构化风格蒸馏**：拖入爆款参考图（或直接选商品库老图），自动剥离原商品与品牌词提取可复用风格模板；支持双图锁品复刻；Gemini 渠道做蒸馏时自动升舱至 `gemini-2.5-flash` 视觉模型并在中转不支持时优雅回退。
- **4 大主流协议 + 免费「探测模型」**：支持 Gemini / Nano Banana 原生、OpenAI 兼容中转站、火山方舟即梦 Seedream、阿里云百炼通义万相 DashScope；输入框旁新增**免费「探测模型」**（仅查 `/models` 不扣额度），自动标出「生图 / 垫图 / 识图蒸馏」能力，出图后自动居中裁切并压至 `<3MB`。

### 4. 三平台「新类目自适配 Agent」与专属标准 Excel

- **三态安全治理（候选 → 验证通过 → 正式启用）**：脚本负责读取拼多多模板、抖店 Schema 与淘宝下拉可选项，Agent 仅在首次遇到新类目时介入生成声明式 JSON 规则；草稿保存读回验证通过后可一键正式启用，后续同品类 **0 Token、0 延迟**复用，并硬拦截 3C 认证/许可证/保质期等敏感合规项。
- **一键导出店铺 × 类目专属标准 Excel**：在「设置 → 类目自动适配」或 AI 助手中探测类目后，可直接导出预填好准确类目路径、店铺运费模板、全部必填属性及合法选项提示的标准 `.xlsx`，填完 100% 原样导回。
- **双入口脱敏诊断包**：遇到平台底层结构变更或特殊规格绑定时，可在明文预览确认绝无账号/Cookie/密钥后，一键上报至自定义 HTTPS 接口或本地导出脱敏 JSON 文件。

### 5. 全链路本机 MCP 服务（23 个工具）

<details>
<summary><strong>点击展开查看全部 23 个 MCP 工具分类（127.0.0.1:19527/mcp）</strong></summary>

- **基础资料、采集与草稿（15 个）**：工作台状态、店铺列表、模板规范（`get_template_spec`）、在售商品列表与详情采集（`read_shop_listings` / `read_shop_listing_detail`）、导入与增改商品（`import_paths` / `upsert_product` / `list_products`）、保存草稿（`save_to_draft`）与任务查询（`get_tasks`）等。
- **AI 生图与审图入库（8 个）**：`ai_image_list_providers`、`ai_image_import_references`、`ai_image_generate_titles`、`ai_image_plan_slots`、`ai_image_generate_slot`、`ai_image_generate_batch`、`ai_image_preview_asset`、`ai_image_commit_product`。

完整实现见 [electron/mcp-server.ts](electron/mcp-server.ts)。

</details>

---

<a name="类目覆盖现状"></a>

## 平台与类目覆盖

> [!NOTE]
> 软件坚持**只对真店跑通的范围宣称可用**。遇到未适配的复杂规格或特殊资质流程会明确停止并引导导出脱敏诊断包，绝不盲填。

| 平台 | 已验证可保存草稿范围 | 使用前注意事项 | 标准 Excel 资料 |
| :--- | :--- | :--- | :--- |
| **拼多多** | 普通商品、服饰 `spec_module` 多规格、汽配多选与父子级联属性、到店安装 | 核对拼单价与单买价；新类目可先用「类目自动适配」导出专属 Excel | [模板](resources/templates/商品资料模板.xlsx) · [示例](resources/templates/商品资料示例.xlsx) |
| **淘宝 / 天猫** | 常规单规格、双维度多规格（含 C 店与天猫）及乘用车轮胎等标准类目 | 支持 3:4 主图、白底图、卖点图、视频 ID 与下拉选项自适配探测 | [模板](resources/templates/淘宝商品资料模板.xlsx) · [示例](resources/templates/淘宝商品资料示例.xlsx) |
| **抖店** | 乘用车轮胎（24 项属性 / 14 项必填）及新类目 Schema 自适配 | 首次需在「店铺管理」核对绑定后台店铺编号 | [模板](resources/templates/抖店商品资料模板.xlsx) · [示例](resources/templates/抖店商品资料示例.xlsx) |

<details>
<summary><strong>已有在售商品，如何一键采集复用图片和规格？</strong></summary>

打开「店铺商品采集」，选择来源店铺并勾选 1–50 件在售商品：单件导出为 Excel，多件打包为 ZIP。

- **拼多多**：可直接点击「存入资料库」，重复采集时保留已有本地修改；
- **淘宝 / 天猫、抖店**：支持导出含图 Excel 后在「商品资料」导入，或通过 MCP `read_shop_listing_detail` 直接入库；
- 支持跨平台复制独立资料（保留图片和规格，清空原店铺绑定）及批量导出交给运营同事复用。

</details>

---

## 3 分钟快速上手

1. **绑定店铺**：启动本机比特浏览器，在「店铺管理」点击 **「从比特一键导入」** 勾选店铺窗口完成免密绑定（或使用系统浏览器扩展模式），并核对登录状态。
2. **准备商品资料（3 种方式任选）**：
   - **拖拽杂乱文件夹**：按 `Ctrl+K` 打开 AI 助手，直接拖入无命名商品图片文件夹，自动看图分类排序并建品；
   - **AI 生图出套图**：在「AI 生图」选模板或蒸馏爆款风格，出图后一键入库；
   - **Excel / 店铺采集**：在「商品资料」导入 Excel，或从「店铺商品采集」复用老品。
3. **选店并发存草稿**：勾选商品 → 点「选择店铺」（支持多店并发与一键防重）→ 点击 **「开始填写并保存草稿」**。
4. **后台复核发布**：在「执行记录」确认草稿编号，前往各平台商家后台草稿箱核对后正式发布。

> [!TIP]
> 「本机检查通过」仅代表本地基础字段合规，最终仍以平台实时校验为准。若状态为「待核对」，请先在对应店铺草稿箱检查是否已存在草稿，避免重复提交。

[使用文档](项目文档/README.md) · [报告问题](https://github.com/XXm222/ecommerce-batch-listing/issues/new) · [查看 Issues](https://github.com/XXm222/ecommerce-batch-listing/issues)

---

## MCP 与二次开发

<details>
<summary><strong>通过本机 MCP 接入 Claude Desktop / Cursor / OpenClaw</strong></summary>

在「设置 → 连接与环境 → MCP 通道」开启服务并点击「复制配置」，粘贴到支持 MCP 的客户端中（内含独立 Bearer 密钥，请勿外泄）。首次接入建议先执行只读测试：

> 查看淘宝商品模板，列出必填字段和图片要求。不要修改资料或保存草稿。

</details>

<details>
<summary><strong>本地开发、测试与打包命令</strong></summary>

桌面端基于 Electron + React + TypeScript + Vite + SQLite（`sql.js`），与 [CI](.github/workflows/ci.yml) 对齐 Node.js 24.19.0 / pnpm 11.19.0：

```bash
git clone https://github.com/XXm222/ecommerce-batch-listing.git
cd ecommerce-batch-listing
pnpm install --frozen-lockfile
node node_modules/electron/install.js
pnpm dev
```

常用校验与构建命令（可用 `GOODS_WORKSPACE_DATA_DIR` 指定独立测试数据目录）：

```bash
pnpm format:check   # Prettier 格式校验
pnpm typecheck      # 前后端 TypeScript 类型检查
pnpm test           # 全仓库自动化测试（810+ 用例）
pnpm build          # 生产构建
```

</details>

---

## 加入交流群

欢迎加入 QQ 讨论群交流使用技巧、拼多多 / 淘宝 / 抖店上架经验与问题反馈：

<p align="center">
  <img src="docs/assets/qq-group.png" width="220" alt="QQ 交流群二维码 · 电商批量上架讨论群（群号 1074746140）">
  <br>
  <strong>电商批量上架讨论群</strong> · QQ 群号：<code>1074746140</code><br>
  <sub>打开手机 QQ 扫一扫二维码，或直接搜索群号加入群聊</sub>
</p>

---

## 开源许可与类目适配服务

- **免费商用（Apache-2.0）**：本项目全部代码与能力均按 [Apache License 2.0](LICENSE) 开源，**个人自营网店、企业多店运营及团队内部部署均可免费商用**。
- **类目适配政策**：
  - **自行适配免费**：欢迎依据源码自由扩展任意平台或叶子类目，也欢迎提交 PR 共建；
  - **代做类目适配收费**：若无研发团队、需要我们针对特定平台/叶子类目/特殊资质流程做专项适配与真店联调，可通过下方微信或邮箱沟通需求。
- **二次分发须注明出处**：依据 [LICENSE](LICENSE) 与 [NOTICE](NOTICE)，无论是否修改或商用，**二次分发源码、重新打包安装包或发布衍生项目时，必须清晰保留原项目名称与仓库地址**（`电商批量上架助手 / 商品运营台项目 · https://github.com/XXm222/ecommerce-batch-listing`），随附完整的 `LICENSE` 与 `NOTICE` 文件。

<p align="center">
  <a href="https://xxm222.github.io/ecommerce-batch-listing/#contact"><img src="docs/assets/contact-wechat.png" width="144" alt="微信咨询二维码一"></a>
  &nbsp;&nbsp;
  <a href="https://xxm222.github.io/ecommerce-batch-listing/#contact"><img src="docs/assets/wechat-secondary.png" width="144" alt="微信咨询二维码二"></a>
  <br>
  <sub>扫码添加微信，备注「上架助手 · 类目适配」（联系时请附经营平台、类目路径与规格示例）</sub><br>
  <a href="mailto:suhmyh@foxmail.com">suhmyh@foxmail.com</a> · <a href="https://xxm222.github.io/ecommerce-batch-listing/#contact">咨询类目适配服务</a>
</p>

---

## 请作者喝杯咖啡

如果 **电商批量上架助手** 帮你的店铺省下了大量做图、整理规格和逐店铺货的时间，欢迎点个 **Star ⭐**，也可以请作者喝杯咖啡，支持项目持续维护与适配更多平台和类目：

<p align="center">
  <img src="docs/assets/alipay-coffee.jpg" width="200" alt="支付宝赞赏码 · 请作者喝杯咖啡">
  <br>
  <sub>打开支付宝扫一扫，请作者喝杯咖啡 ☕（完全自愿，感谢支持！）</sub>
</p>

---

## 同系列开源项目

- **[ShopPulse](https://github.com/XXm222/shop-pulse)**（MIT 开源免费商用）：多平台电商经营监控与客服质检平台，已适配拼多多、淘宝 / 天猫、抖店、京东，内置本地指纹浏览器多店定时采集器、客服聊天自动质检与只读 MCP，纯 SQLite + Docker 开箱即用。

<sub>第三方依赖与浏览器组件适用各自许可，详见 [LICENSE](LICENSE) 与 [NOTICE](NOTICE)。</sub>
