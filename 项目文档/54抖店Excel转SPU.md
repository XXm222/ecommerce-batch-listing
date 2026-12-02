# 抖店 Excel 模板 → 1 个 SPU（N 个 SKU）

> 口径纠正：那份 `邓禄普黑豆专卖店(1).xlsx` 的 53 行「规格清单」**属于同一个商品**，即 **1 SPU × 53 SKU**，不是 53 个商品。
> 本文记录这条链路怎么跑、字段怎么映射、哪些地方是"凑合"的。

## 一、跑通结果（真店铺实测）

| 项 | 值 |
| --- | --- |
| 商品 | 邓禄普(DUNLOP)汽车轮胎【新品上市】SPORT MAXX LUX（35 字） |
| SKU 数 | **53**（读回 `skuCount: 53`、`spec: 型号 / 53 个值`） |
| 价格 | 857.58 ~ 1695.96（取自「单买价」列，四舍五入到 2 位） |
| 库存 | 全部 0（模板里就是 0） |
| 规格维度 | 1 个：型号（值 = `205/45R17 88W XL SPORT MAXX LUX SC`） |
| 耗时 | **27.3 s**（一次建成 53 个 SKU，仍是一次保存） |
| 结果 | 草稿 `3855958592616268138`（待提交，未发布） |

做 5 SKU 的对照组耗时 29.6 s —— 说明 SKU 行数对耗时几乎没影响，瓶颈仍是"等站点算类目 + 等图片处理"。

## 二、字段映射（Excel → 抖店）

| Excel 位置 | 抖店字段 | 说明 |
| --- | --- | --- |
| 商品资料!B5 商品标题 | `title` | 15–60 字符（抖店按字符算，"1 汉字 = 1 字符"） |
| 商品资料 品牌 | `category_properties[1687]` 品牌 | `Dunlop/邓禄普` → value_id `400565334` |
| 商品资料 类目 | 类目叶子 | **Excel 里是 pdd 路径**（汽车/用品/配件/改装），抖店需 `整车及配件 > 汽车零配件 > 轮胎 > 乘用车轮胎`，用 `category.pinnedLeafId=1000010524` 直接钉住 |
| 规格清单 具体选项1 | `spec_detail` 的 spec_value | 维度名取「区分方式1」= 型号 |
| 规格清单 拼单价/单买价 | `sku_detail[].price` | 默认取单买价（`sku.priceSource='single'`） |
| 规格清单 库存 | `sku_detail[].stock_info.stock_num` | 0 允许（`sku.zeroStockAllowed=true`） |
| 规格清单 规格编码 | `sku_detail[].sku_id` 候选 | 目前没用上，抖店自己重排 SKU id |
| 图片清单 1–10（轮播图） | `pic` | 取前 3 张（抖店要求 3–5 张，1:1，≤3MB） |
| 商品资料 参考价 | 不填 | 抖店草稿不要求；如需 `reference_price_enable` 单独开 |

## 三、属性怎么来

53 个规格共用**一组 SPU 级属性**，所以：

- **自动推导**（`douyin-parse.ts`）：从首条规格串 `205/45R17 88W` 推 型号 / 规格 / 扁平比 45 / 轮网直径 17 / 负荷指数 88 / 速度级别 W；标题含「防爆/雪地」才补轮胎类型；
- **人工优先**：Excel 里写了值的（品牌、产地、花纹）永远覆盖自动推导；
- **硬编码默认**：产地=中国大陆、花纹=`SPORT MAXX LUX`（可改 `attributes` 覆盖）。

⚠️ 这是**妥协**：53 个尺寸的扁平比/轮网直径其实各不相同，但抖店的这些字段是 SPU 级单选，只能填一个。真实店铺通常靠"型号"这一维度区分，其余属性填代表性值。要更精确就得拆成多个 SPU（一个尺寸一个商品），那是另一种业务口径。

## 四、跑法

```powershell
cd build

# 先解析 Excel（openpyxl，本机已有）
python xlsx_skus.py          # → build/xlsx/skus.json（53 条）

# 建 1 个 SPU（53 SKU），留在草稿箱
node dy_spu_run.cjs

# 试水 5 个 SKU
node dy_spu_run.cjs --limit 5

# 建完自动删掉
node dy_spu_run.cjs --cleanup
```

产出：`build/e2e/spu_run.json`（耗时 / pid / 每步 ms / 读回结果）。

## 四点半、到店安装（已在 site 模式验证）

Excel 里没有这一列，属于店铺级配置（`build/dy_api/userdata/douyin/shops/216893465.json` 的 `services` 段）：

```json
"services": {
  "privilegeCode": "store_installation",
  "defaultTemplate": "none",
  "templateId": "7637900460272713999",
  "skuProps": { "1365": "单条", "5608": "普通轮胎" },
  "sizeProp": "5663",
  "sizeByRim": true,
  "skuPropFallback": "none"
},
"site": { "extraNodes": ["privilege_service"] }
```

商品侧只要 `services: { storeInstallation: true }` 就会带上。

### 尺寸（乘用车轮胎尺寸）按 SKU 自动分档

`sizeByRim: true` 时，尺寸属性不再写死一个值，而是**按每条 SKU 规格串里的轮网直径自动分档**：

| 轮网 | 档位（站点固定四个值名） |
| --- | --- |
| ≤15 | 15寸及以下 |
| 16–17 | 16-17寸 |
| 18–19 | 18-19寸 |
| ≥20 | 20寸及以上 |

实测（53 SKU 草稿 `3855960199017922955` 读回）：

```
到店安装 = { option_id: "7637900460272713999", selected: true }
尺寸档位分布：16-17寸 ×5 ｜ 18-19寸 ×34 ｜ 20寸及以上 ×14
示例：205/45R17 → 16-17寸 ；215/50R18 → 18-19寸
每条 SKU 的 service_pricing_prop = 条数=单条 / 轮胎类型=普通轮胎 / 乘用车轮胎尺寸=<按轮网>
```

规格串解析不出轮网时会直接抛 `invalid_product`（不会静默填错档）；想固定一个值就设 `sizeByRim: false` 并在 `skuProps["5663"]` 里写死。

⚠️ **一个必须记住的顺序约束**：`privilege_service` 这类服务节点必须**在写 SKU 之前**注入。先写 SKU 再写到店安装，站点会因服务属性重渲染 SKU 表，把我们的 spec/sku 冲掉，最后只存下种子行（`默认 / 价格 0`，SKU 数 1）——已踩过并修掉（`douyin-site-save.ts` 的 6.5 步）。

## 五、还没解决
1. **Excel 解析在 Python 侧**（`build/xlsx_skus.py`）。项目内已有 `electron/importer.ts` 能解析同一套模板（认「模板版本 3/4」），但**还没把 importer 的输出接到 `douyin-api-draft`** —— 现在靠中间文件 `skus.json`。
2. **多维度规格不支持**（`sku.maxDims=1`）：模板里「区分方式2」整列为空，所以这份数据没问题，但别的模板如果有两个维度会直接报错。
3. **未做「一个 Excel 多个 SPU」**：现在假设一个工作簿一个商品。
4. **发布链路仍然不做**（按 m07398 定的口径，只进草稿箱）。
