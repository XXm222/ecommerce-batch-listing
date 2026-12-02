# 抖店（fxg.jinritemai.com）接口与 SDK 分析

> 全部结论都是在本机真店铺「邓禄普Dunlop官方旗舰店」的登录态页面上实测出来的，
> 产物在 `build/dy_sdk/`。本文只记录**事实**，不含猜测；猜测集中在第 8 节。

---

## 1. 结论速览

| 问题 | 结论 |
| --- | --- |
| 签名要自己算吗 | **不用**。`sdk-glue.js` 劫持 `fetch` / `XMLHttpRequest`，把 `a_bogus`、`msToken`、`verifyFp`、`fp` 自动补进 URL query |
| 在 Node 里能直接调吗 | 不能。签名值随页面环境变化，只能**在页面上下文**里发请求 |
| 页面里 `fetch` 能用吗 | **能**，已实测：`/product/tproduct/canCreateGood?is_create=1` 返回 `200 {"errno":0,"data":{"can_create":1}}` |
| 商品表单是什么 | **服务端下发的 schema**：`POST /product/tproduct/getSchema` 返回 `{context, global, model}`，130 KB |
| 保存草稿走哪个接口 | `POST /product/tproduct/addWithSchema?check_status=N`（新建）/ `editWithSchema`（编辑），body 就是 schema 的 model |
| 类目怎么查 | `GET /product/tproduct/getGoodsCategoryN?cid=<父类目ID>`，返回本店**已开通**的类目 |
| 还差什么 | `check_status` 取值语义、图片上传的完整两段式流程、发布（非草稿）链 |

---

## 2. 接口清单（149 条，自动抽取）

`build/dy_sdk/api_paths.txt` 是从页面加载的 **152 个 JS bundle** 里正则抽出的全部接口路径，
每条带命中它的 bundle 名（用来回溯调用方）。按域分组：

### 2.1 商品核心（创建 / 编辑 / schema）

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| POST | `/product/tproduct/getSchema` | 取表单 schema，参数 `category_id`（必传）、`product_id`（编辑时）、`operation_type`、`version` |
| POST | `/product/tproduct/refetchSchema?action=xxx` | 字段级重算，`action` 见下方表格 |
| POST | `/product/tproduct/asyncRefetchSchema?action=xxx` | 异步字段级重算（类目预填等） |
| POST | `/product/tproduct/addWithSchema?check_status=N` | **新建**商品/草稿 |
| POST | `/product/tproduct/editWithSchema?check_status=N` | 编辑已存在商品（`product_id`） |
| POST | `/product/tproduct/partialEditWithSchema?check_status=N` | 局部编辑 |
| POST | `/product/attribute/check_can_save` | 保存前校验 |
| POST | `/product/riskTextCheck` | 文本风控 |
| POST | `/product/prettify/formatPrettifyForProduct` | 详情美化 |
| GET | `/product/tproduct/canCreateGood` | 能否建品（实测 `can_create:1`） |
| GET | `/product/tproduct/publishClickStat` | 发布点击埋点 |
| GET | `/product/tproduct/createSpuReport` | SPU 报告 |
| GET | `/product/tproduct/getBadWordHint` | 违禁词提示 |
| GET | `/product/tproduct/isInAllowlist` | 白名单 |
| GET | `/product/tproduct/getGoodsCategoryN` | 类目树（见 6 节） |

`refetchSchema` 的 `action` 取值（从 schema 里直接读出来的，共 40+ 个依赖声明）：

- `pic_fmt_convert`：主图格式转换
- `category_prefill_check`：按「标题 + 主图」预填类目（**这就是类目胶囊怎么来的**）
- `property_refresh`：类目属性重算
- `spec_detail` / `sku_detail`：规格与 SKU 结构重算
- `qualification_refresh`：资质项重算
- `weight_unit_refresh`：重量单位随运费模板变

### 2.2 图片与素材

- `POST /product/common/upload`（通用上传）
- `POST /product/img/batchupload`（批量图片）
- `POST /product/tproduct/spuImgUpload`（SPU 图）
- `POST /product/tproduct/saveMaterial` / `batchSaveMaterial` / `batchDelMaterials`
- `GET /product/tproduct/material/generateMaterialTraceId`（素材溯源 ID）
- `GET /product/tproduct/material/imageTextVideo/getOptimizationToolsSchema`（图生文/图生视频工具）
- `GET /product/tproduct/ai_publish/get_config`、`POST ai_publish/notify_material_change`

### 2.3 类目属性与反馈

- `POST /product/tproduct/propertyFeedback`、`appealPropertyFeedback`、`getFeedbackParentProperty`
- `GET /product/tproduct/brandPrefix`

### 2.4 店铺与资质

- `GET /center/qualification/shop/info` → 实测返回 `shop_name`、`qual_id`、`shop_type`、`brand_src`、`shop_logo`
- `GET /product/contract/status`、`POST /product/contract/sign`
- `GET /product/shop_pay/ping_an_status`、`account_rule`、`enable_account_rule`
- `POST /shopuser/cb/tax/preGetTax`

### 2.5 平台外壳（与商品无关，但会混进抓包）

`/byteshop/menu/list/v2`、`/byteshop/menu/navigate`、`/byteshop/helpdesk/*`、`/b/m/api/home/*`、
`/b/a/api/v1/*`（pinpoint / reach / navigation）、`/monitor_web/*`、`/monitor_browser/collect/batch/`。

---

## 3. 签名链（实测调用栈）

在页面注入 `fetch` / `XHR.open` 钩子记录调用栈，抓到 22 条带签名的请求。典型栈：

```
at XMLHttpRequest.open (<anonymous>)
at XMLHttpRequest.<anonymous> (sdk-glue.js:2:12020)          ← glue 劫持
at XMLHttpRequest.<anonymous> (50042.6cebac30.js:2:647855)    ← 业务请求库
at XMLHttpRequest.l           (50042.6cebac30.js:2:637019)
at y                         (bdms.js:2:133080)              ← 真正算签名
at X                         (bdms.js:2:130739)
at n                         (bdms.js:2:130608)
```

**参数事实**：

- `a_bogus` 长度 **180 字符**（URL 里是 `%2F` `%3D` 转义后的形态），每次请求都不同
- 同一请求还会带 `msToken`（184 字符，带 `%3D%3D` 结尾）、`verifyFp` / `fp`（`verify_xxx` 形式）、
  `appid`、`__token`、`_bid`、`_lid`
- 业务头：`X-TT-From-Appid`、`X-TT-From-End`、`X-TT-From-Page`、`X-TT-From-Version`
- 会被 glue 纳入签名/清洗的参数名清单（从 bundle 里直接读出的字符串数组）：
  `["_","_token","__token","_lid","msToken","a_bogus","appid","a_bogus","_signature","X-Bogus","_bid","fxg-admin-version","fxg-admin-canary"]`

**SDK 三件套**：

| 脚本 | 体积 | 角色 |
| --- | --- | --- |
| `lf-c-flwb.bytetos.com/obj/rc-client-security/web/glue/<ver>/sdk-glue.js` | 103 KB | 劫持 `fetch`/XHR，注册并调度签名器；暴露 `_SdkGlueInit`、`_sdkGlueVersionMap` |
| `.../web/stable/1.0.1.20/bdms.js` | 148 KB | 真正计算 `a_bogus`；暴露 `window.bdms = {init, getReferer}` |
| `lf1-cdn-tos.bytegoofy.com/obj/goofy/secsdk/secsdk-lastest.umd.js` | 190 KB | secsdk 主体（环境指纹采集）；暴露 `window.secsdk`（当前只有 `csrf`） |

> 三个文件里**都搜不到字面量 `a_bogus`**（bundle `src_init.62c24b9a.js` 里的两处是参数名清理清单，
> 不是生成逻辑）——所以别指望静态逆出算法，直接让页面算。

版本漂移：登录页用 `sdk-glue 1.0.0.66`，创建页用 `1.0.0.65`，`_sdkGlueVersionMap` 报
`{bdmsVersion: 1.0.1.20, captchaVersion: 4.0.10, sdkGlueVersion: 1.0.0.65}`。

---

## 4. 页面上下文 fetch 的实测证据

在创建页的 `evaluate` 里直接发请求，**完全不用自己签名**：

```js
// 1) 需要登录态的商品接口
await fetch('/product/tproduct/canCreateGood?is_create=1').then(r => r.json())
// → { errno: 0, st: 0, code: 0, data: { can_create: 1, banner_reason: {...} } }

// 2) 店铺资质
await fetch('/center/qualification/shop/info?version=1').then(r => r.json())
// → { data: { shop_name: "邓禄普Dunlop官方旗舰店", qual_id: "7488297073914282259", shop_type: 7, ... } }

// 3) 反向验证：POST 到只接受 GET 的接口，签名照样被补上
await fetch('/product/tproduct/canCreateGood', { method: 'POST', body: '{}' })
// → 404 {"Code":404,"Msg":"路由错误"}   ← 签名通过了，是方法不对
// 抓到的实际 URL 带 verifyFp/fp/msToken/a_bogus（见 build/dy_sdk/fetch_test.json）
```

第三条是关键：**glue 对页面里任何 `fetch` 都生效**，不是只对业务自己的请求库生效。

---

## 5. Schema 协议（重点）

`POST /product/tproduct/getSchema?category_id=1000010524` → `{context, global, model}`，130 KB。

### 5.1 `context`（本次会话的上下文）

```
ability, biz_identity("xiaodian"), business_code, capability_codes, category_id,
fast_publish_type, feature, gray_components, identity_extension, model_type,
n_token, operation_list, operation_type("normal"), product_id, shop_id, token,
version("v1_v8_v9_v10_v11_v12_v13")
```

`token` / `n_token` 是从服务端带回来的会话令牌，**保存时必须原样回传**。

### 5.2 `global`（服务端下发的开关）

```
audit_pre_rules, disabled_publish(false), disabled_save_draft(false), predict_publish_by_pic_tips,
predict_publish_unfilled_cmp_ids, show_draft_box(false), show_save_draft_box(false),
top_info_tips_extra, top_tips
```

`disabled_save_draft` / `disabled_publish` 是服务端说了算的——代码里必须读它，不能假设能存。

### 5.3 `model`（表单本体，100+ 字段）

关键字段（实测结构）：

| 字段 | 结构要点 |
| --- | --- |
| `title` | `{value, label:"商品标题", placeholder:"请输入15-60个字符（8-30个汉字）", required:true, rules:[{type:"min_length", value:15, calc_value:"$model.title_prefix + $model.title + $model.title_suffix"}]}` |
| `pic` | 主图数组；`additions.min_length: 3`；`actions` 里声明 `refetchSchema?action=pic_fmt_convert` |
| `goods_category` | 类目对象；`actions` 声明 `asyncRefetchSchema?action=category_prefill_check`，依赖 `title/title_prefix/title_suffix/pic` |
| `category_properties` | **按属性 ID 索引的字典**：`category_properties.778`、`.1481`、`.1493[0].value_name`，每个属性有自己的 refetch 依赖 |
| `spec_detail` / `sku_detail` | 规格与 SKU 矩阵；空态就是「未设置价格」，`sku_detail[0].price` 可被 `js_handler` 覆写（如定金价） |
| `freight_id` | 运费模板；随 `pickup_method` 变 `available` |
| `after_sale` | 售后，`supply_day_return_selector` 等 |
| `qualification` | 资质项，`actions` 声明 `refetchSchema?action=qualification_refresh` |
| `description` | 商品详情，`required:true`，`required_tips:"该项为必填项，请上传图片"` |
| `product_type` | `options:[普通商品:0, 虚拟商品:3(disabled)]`，默认 `"0"` |
| `reduce_type` | 订单库存计数：`下单减库存:1` / `付款减库存:2` |
| `start_sale_type` | 商品状态：`上架:0` / `下架:1` |
| `weight_value` / `weight_unit` | 重量；`available:false` 直到选了运费模板 |

**每个字段都可能带 `actions`**，`actions[].content.type` 有 `refetch`（重拉 schema）和
`js_handler`（前端算值）；`when` 用 `$model.xxx` 表达式描述触发条件。这就解释了为什么
「填标题 + 传主图 → 类目自动出现」：那是 `goods_category` 字段声明的 `category_prefill_check`。

### 5.4 保存草稿的正确姿势（未实测，按代码推出）

```js
// 1) 拿 schema（同时拿到 token/n_token）
const schema = await (await fetch('/product/tproduct/getSchema?category_id=' + leafId, {method:'POST'})).json();
// 2) 改 model（title / pic / category_properties / sku_detail / freight_id / ...）
// 3) 回传
await fetch('/product/tproduct/addWithSchema?check_status=1', {
  method: 'POST',
  headers: {'content-type': 'application/json'},
  body: JSON.stringify({ schema: schema.data }),
});
```

body 里还有一层 `d(schema)` 展开（bundle `71582` 里 `(0,o._)({schema:t}, d(t), n, e)`），
`d()` 是把 schema 的 `context` 字段（token/n_token/version/operation_type 等）平铺到请求里。
`check_status` 走 query，取值 1/2（保存前校验 vs 正式保存）——**这个语义还没实测确认**。

---

## 6. 类目 API（实测）

```js
// 一级类目（不传 cid 时返回本店已开通的全部一级类目）
await (await fetch('/product/tproduct/getGoodsCategoryN')).json()
// → 整车及配件 1000007248、3C数码及配件 1000007020     ← 只有这两个

// 逐级下钻：参数名是 cid（parent_id / parent_cid / category_id 都无效）
1000007248 → 汽车零配件 1000007251
1000007251 → 轮胎     1000007304
1000007304 → 乘用车轮胎 1000010524 (leaf) / 非乘用车轮胎
```

返回项：`{id, name, parent_cid, level, enable, is_leaf, industry_status, extra:{is_lack_qualification, lack_qualification_text, is_zero_entry}}`。

这条很有用：**接口直接告诉你这家店能卖什么**，不用去 UI 里点类目申请。

---

## 7. 图片上传

已知三条上传口：`/product/common/upload`、`/product/img/batchupload`、`/product/tproduct/spuImgUpload`，
以及素材落库 `/product/tproduct/saveMaterial`、`batchSaveMaterial`。
返回的素材 URI 会被写进 `model.pic[]`。

目前 UI 走的是 `bridge.upload`（CDP 塞文件到隐藏 `input[type=file]`），**没逆过上传口的多段格式**；
要走纯接口，得先抓一次 `/product/img/batchupload` 的 multipart 结构。

---

## 8. 还没搞清的（诚实清单）

1. `check_status` 的 1/2 语义，以及「草稿 vs 提交审核」到底差在哪个字段（`global.disabled_publish`？`operation_type`？）
2. 图片上传口的多段体结构（要抓一次真实上传）
3. 发布链：`addWithSchema` 之后是否还有独立的 `publish` 调用
4. `category_properties` 里每个属性的选项从哪个接口来（应该在 schema 的 `options` 里，但部分属性是 `search` 型，需要 `property_refresh`）
5. 风控：`riskTextCheck` 的返回结构与拦截文案
6. 人机验证（`captcha 4.0.10`）：只在登录/异常时出现，接口提交通常不触发，但抖店会按 `secsdk` 指纹判风险

---

## 9. 复现命令

```pwsh
# 1) 列出页面加载的全部 JS（152 个）
node build\dy_js_list.cjs

# 2) 抽全部接口路径 → build/dy_sdk/api_paths.txt
node build\dy_api_scan.cjs

# 3) 注入钩子抓签名调用栈 → build/dy_sdk/sig_stacks.json
node build\dy_sig_stack2.cjs

# 4) 证明页面 fetch 自动补签 → build/dy_sdk/api_proof.json
node build\dy_api_proof.cjs

# 5) 类目树 + schema 落盘 → build/dy_sdk/schema_leaf.json
node build\dy_schema_walk.cjs
```

桥接要求：`kimi-webbridge` 在 `127.0.0.1:10086` 跑着，浏览器里抖店已登录，session 名固定（本机用 `dy-sdk`）。

---

## 10. 风险

- **签名靠页面现算**：一旦抖店升级 glue/bdms，页面自动跟着升，我们反而安全；但**脱离页面就死**。
- `msToken` / `a_bogus` 有有效期，抓下来的 URL 不能重放，必须每次现场发。
- `addWithSchema` 是**真写库**的接口，测试要用「保存草稿」路径，且务必确认 `global.disabled_save_draft === false`。
- 接口提交流量如果异常（高频、非人类节奏），抖店会升级到人机验证甚至封店，节奏要像人。
