# 56 抖店：Excel 直连 / 前置检查 / 单测

> 目标：把「一份运营资料 Excel 丢进去 → 抖店草稿」做成项目内的能力，并在动手前就能判断这单会不会白跑。
> 时间：2026-11-24。全部在真实店铺「邓禄普Dunlop官方旗舰店」（shop_id `216893465`）实测过。

## 一、Excel 链路（不再有 Python 中间文件）

解析走项目自己的 `electron/importer.ts`（`parseWorkbook(file, assetsDir) → Product[]`），不再用外部脚本中转。

三步：

1. **拍平公式**：`electron/importer.ts` 明确拒绝含公式的工作簿（`请将公式转换成填写值后再导入`）。
   用户的模板里 `规格清单` G 列 53 行是 `=F/0.99`，所以先用 `build/xlsx_flatten.cjs` 把 `<f>` 去掉、留缓存值 `<v>`；
   **DISPIMG 单元格图片公式必须保留**（图片靠它定位）。
2. **解析**：`parseWorkbook` 直接吃拍平后的文件，输出 1 个 Product：
   `skus=53`（`options:[{name:'型号',value:'205/45R17 88W XL SPORT MAXX LUX SC'}]`、`group=849`、`single=857.57…`、`stock=0`）、
   `main=5`、`detail=11`、`images=69`（素材落在 `build/xlsx/app_assets/<sha256>`，**无扩展名**）。
3. **上传**：素材是无扩展名 sha256 文件，所以 `uploadImages()` 现在会**嗅文件头**（`\x89PNG` / `\xFF\xD8`）判 mime；
   站点限制一次最多 10 张（`10002 一次上传不可超过10张`），所以按 **10 张一批**分批传。
   另外删掉了 `return urls.slice(0, maxMain)` 的截断——它会连详情图一起丢掉。

一条命令跑完：

```bash
node build/dy_excel_run.cjs <xlsx> [--limit N] [--cleanup]
```

实测（`--limit 3 --cleanup`）：`OK 29.1s pid=3855972184124162089`，
读回 `pics:5 / install selected:true / prices 857.58,887.88,867.68 / skuCount:3`。

## 二、前置检查（`DouyinApiDraft.precheck`）

`execute()` 第一步就跑它，也可以在动手前单独跑。返回 `{key,label,status:'ok'|'warn'|'fail',detail}[]`，八项：

| key | 查什么 | 失败会怎样 |
| --- | --- | --- |
| `profile` | `validateProfile`（createPath 前导斜杠、sizeByRim 要 sizeProp…） | `invalid_product`，直接不跑 |
| `identity` | 页面 origin / 登录态 / `__token` / 12 位 `_lid` | `shop_changed`：先让人登录 |
| `category` | 类目逐级下钻到叶子，拿四个 cid | 类目未开通 / 路径写错 |
| `schema` | 字段数、类目属性数、与服务端规则交叉核对 | 规则漂移要改 profile |
| `images` | 主图本地文件可读数 ≥ `images.minMain` | 上传必然失败 |
| `skus` | 价格全 > 0；可选库存、轮网分档能不能解析 | 少一条就整单失败 |
| `attributes` | 必填类目属性缺几项 | **warn**：存草稿不受影响，发布前必须补 |
| `services` | 到店安装模板拉到几个 | 没模板说明店铺没开通 |

单独跑：

```bash
node build/dy_precheck.cjs <xlsx> [--limit N]     # 有 fail 时退出码 2
```

实测输出：店铺配置 ✓ / 页面身份 ✓ / 类目 `1000010524` ✓ / schema 71 字段 24 属性 ✓ /
主图 5/5 ✓ / SKU 价格 53 条异常 0 ✓ / 尺寸分档 53 条解析不出 0 ✓ /
`! 必填类目属性 缺 7 项：花纹/类型/数量/CCC证书编号/产品标准编号/生产企业地址/生产企业统一社会信用代码` / 模板 2 个 ✓。

那 7 项是**店铺级常量**（同一批轮胎都一样），应该进店铺覆盖配置，不该逐条填。

## 三、直发 vs 站点自查自存（`save.mode`）

| 模式 | 耗时 | 稳定性 | 说明 |
| --- | --- | --- | --- |
| `site`（默认） | 25~29s | 稳 | 页面注入 model + 站点自己签名发请求，绕过风控 |
| `direct` | 3.3~4.3s | 概率性被拦 | 我们自己拼 body + 页面侧签名；同一天 5/5 过，之后又被 `110102164` 拦 |

`save.fallbackSite`（默认 true）：direct 撞到 `110102164` 自动改走 site 重存，并打日志
`直发撞到风控，自动改走 site 通道重存`。

⚠️ 实测过一个坑：direct 失败后回退 site，**同一页面状态**下 site 流程会静默产出坏草稿
（`install selected:false`、`price ["0"]`、`skuCount:1` 只剩种子行）。
所以 `dy_excel_run.cjs` 建完必须做深核对，任一命中就判失败（退出码 1）：
`SKU 行数 ≠ 期望` / `有 SKU 价格=0` / `到店安装没选上`。

另：`previewDetail` **不返回** `store_installation` 字段，拿它查到店安装会误报；
深核对一律用 `getSchema?category_id=..&product_id=..`。

## 四、单测

```bash
node --test build/dy_unit.test.cjs      # 11 个用例，全过
```

覆盖：`parseTireSpec`（规格拆分、XL 加强载重、解析不了返回 null）、`tireSizeBucket` / `sizeBucketFromSpec`（四档分界）、
`deriveTireAttributes`（只补能确定的属性、标题含「雪地」才补轮胎类型）、
`validateProfile`（默认配置无错、createPath 缺斜杠、sizeByRim 缺 sizeProp）、`mergeProfile` 深合并。

## 五、稳定性（12 连测）

跑法：`node build/dy_soak.cjs <xlsx> --runs N [--limit N] [--keep]`，每次都从「导航 → 第 1 段 → 注入 → 保存 → 读回核对 → 清理」完整走一遍。

| 批次 | 条数 | 成功率 | 单条均值 | 保存阶段均值 |
| --- | --- | --- | --- | --- |
| 第 1 批 | 5 | 5/5 | 35.5s | 28.5s |
| 第 2 批（加重试后） | 3 | 3/3 | 44.8s（1 条首跑失败、重试成功） | 37.9s |
| 第 3 批 | 4 | 4/4 | 35.0s | 27.7s |

**合计 12/12 全部产出正确草稿**（每次都用 `getSchema` 核对 SKU 行数 / 价格 / 到店安装）。

稳定性靠三件事兜：

1. **前置检查闸门**：`dy_excel_run.cjs` 默认先跑 `precheck`，有 `fail` 直接中止（退出码 3，`--force` 可跳过）。省掉「跑到 27 秒才发现没图」的浪费。
2. **失败自动重试一次**：`--retries N`（默认 1 次重试）。首次失败会**先删掉半成品草稿**再重来，避免攒垃圾；
   重试时清空 `goodsId/saveAttemptedAt/formUrl`，从干净页面重新走。
3. **失败留痕**：每次失败写一行到 `build/e2e/attempts.log`（时间/第几次/耗时/pid/错误码），事后能判断是脚本问题还是站点抖动。

已知的瓶颈是保存阶段那 27~28 秒（站点自己的 `saveGoods()` 内部要跑属性校验 + 详情美化 + 审核预检），
想快只能走 `save.mode=direct`（3.5~4.3s），但它会被风控概率性拦，所以默认仍是 `site`。

## 六、还没做

1. **详情图**：站点保存时用「详情美化」按主图重新生成 `description` 并重写 `detail_prettify_uri`，
   我们注入的 HTML 会被覆盖（见文档 55）。唯一可能的路是「图文信息」tab 自己的上传控件，未实测跑通。
2. **店铺级属性模板**：那 7 项必填常量还没落进配置。
3. **多维度规格**（宽 × 扁平比 两个维度当成两组规格）：现在只用单维「型号」。
4. **发布**：按用户口径不做，只到草稿箱。
