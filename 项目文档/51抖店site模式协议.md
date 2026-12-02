# 51 抖店 site 模式协议（页面节点注入 + 站点自查自存）

> 2026-11-24 实测结论。这份文档只讲**抖店（fxg.jinritemai.com）**，
> 对应代码：`electron/platforms/douyin-site-save.ts`、`electron/platforms/douyin-api-draft.ts`（`save.mode = 'site'` 分支）。

## 一、为什么必须走 site 模式

抖店对「发品」有独立风控，返回 `code 10013 / error_detail.error_code 110102164`：

> 系统检测到您的发品方式可能存在异常，疑似通过非官方途径操作，请通过抖店开放平台正规流程及工具发布商品

被拦的**只有我们自己发的请求**，站点自己发的同一个端点能过。证据链（全部实测）：

| 实验 | 结果 |
| --- | --- |
| 我们的 body + 我们的请求 | 110102164 |
| UI 保存抓到的 body **原样重放**（只改标题、`product_id: "0"`） | `code 0`，建出草稿 |
| UI body 逐步替换成我们的字段（属性/标题/图片/SKU/到店安装/杂项，S0→S6） | 六步全部 `code 0` |
| 我们的 body 只把 `schema.context.token/n_token` 换成 UI 的（O3） | `code 0` |
| 我们现场调 `getSchema` 拿新 token 填进去 | 仍然 110102164 |
| 补齐 `X-TT-From-*` 六头 + 真 `__token` + 12 位 `_lid` | 仍然 110102164 |
| `_aToken`（页面现算，141 字符）与 UI 那次保存**逐字符相同** | 仍然 110102164 |
| 顶层 `request_extra` 换成空的（其他全按 UI） | 110102164 |
| 在页面里调 `publishStore.saveGoods()` | `code 0` |

按变量逐个回代后能过的组合只有一种：**让页面自己组包、自己签名、自己发**。
逐字段重放能过、逐字段回代不能过，说明判据不是某一个字段值，而是「请求是不是站点自己在真实表单状态下发出来的」。

## 二、site 模式的完整流程

```
navigate site.createPath        // 每次都导航：停在上次的第 3 步会让类目块不渲染
  ↓ 等标题输入框
title 节点 setValue（DOM 兜底）
  ↓ bridge.upload(首图)         // 必须真实过一次 DOM 上传，类目推荐靠上传事件触发
  ↓ 轮询 7~20s
类目胶囊出现 [class*=itemSelected] = 可用；[class*=disableCategory] = 还没算好
  ↓ 轮询点「下一步」（图片处理期间按钮 disabled，不能一次判定）
主表单（出现「保存草稿」）
  ↓ 节点注入 title / pic / category_properties / measure / freight
  ↓ SKU：DOM 点「价格库存」→「切换手动填写」→ 填种子行 → 再节点写 spec/sku
  ↓ await publishStore.saveGoods()
钩 XHR+fetch 抓 *WithSchema* 响应 → { code, msg, pid }
```

实测八步耗时（`build/dy_api_run.cjs`）：resources 850 / form 837 / images 229 / services 187 /
basic 2 / pre_save 8 / **save 18130** / saved_fields 309 ms。

## 三、节点与值形状（`publishStore.schemaForm.children`）

| 节点 | 值形状 | 备注 |
| --- | --- | --- |
| `title` | 字符串 | 15–60 字符（汉字按 2 算） |
| `pic` | `[{ url }]` | 3–5 张，1:1，单张 ≤3MB |
| `category_properties` | `{ "propId": [{ value_id, value_name }] }` | 24 项，`value_id` 用字符串服务端也接受 |
| `category_properties_measure_form` | `{ "4420": [{ template_id: 172, values: [{ module_id: 422, prefix, suffix, value, unit_id: 45, unit_name: "英寸" }] }] }` | measure 型要写**两处**：这里 + `category_properties['4420']` |
| `freight_id` | **字符串** `"1087657858"` | 写数字 → `10013 组件数据解析失败`；写对象 → `10013 token非法` |
| `spec_detail` | `[{ is_default, name, spec_values: [{ id, name }] }]` | 单维度先只支持 `型号` |
| `sku_detail` | `[{ id, price, stock_info:{ stock_num }, sku_status, confirm_no_barcode, spec_detail_ids }]` | `price` 字符串、`stock_num` 数字 |

**两个顺序约束（踩过）**

1. SKU 必须先用 DOM 点「切换手动填写」把编辑器初始化，否则节点写进去站点不认（检查报「请完成规格和SKU设置」）。
2. 类目块要「标题 + 主图」都到位才会自动算出来；否则 `getSchema` 也拿不到对应类目的 model。

## 四、保存判据

- 「填写检查」只调一次 `POST /product/tproduct/asyncCheck` → `{"code":0,"data":{}}`。
- 面板上那 5 条「组件数据解析失败」是**前端渲染瑕疵**：把 8 个可疑字段逐个置 null 后命中数恒为 5。
- 自动化判据：`asyncCheck` 的 `code === 0` + 页面出现「必填项已完成，可提交发布商品」。
  **不要**去解析面板条目文案。

## 五、配置项（`douyin-profile.ts` → `site` 段 + `save.mode`）

```jsonc
{
  "save": { "mode": "site" },              // site=本项目默认；direct=手工 POST，实测必被 110102164
  "site": {
    "createPath": "/ffa/g/create",
    "maxSteps": 3,
    "extraNodes": [],                      // 别把整个 model 灌进节点
    "nodes": { "title": "title", "pic": "pic", "props": "category_properties",
               "measure": "category_properties_measure_form", "spec": "spec_detail",
               "sku": "sku_detail", "freight": "freight_id" },
    "dom": { "titleInput": "input[placeholder*=\"字符\"]", "imageInput": "input[type=file][accept*=\"image\"]",
             "categoryChip": "[class*=categorySelector]", "nextButtonText": "下一步",
             "priceTabText": "价格库存", "skuToggleText": "切换手动填写",
             "stockPlaceholder": "请输入库存", "checkButtonText": "填写检查",
             "saveButtonText": "保存草稿" },
    "timeouts": { "navigate": 30000, "category": 90000, "step": 40000, "save": 120000 }
  }
}
```

## 六、已知缺口

1. **删除草稿**：商品列表与草稿箱都是 garfish 微前端，`/product/tproduct/list` 一律 `500 商品查询失败`，
   列表页的 XHR 也抓不到（0 条）。目前只能人工在「草稿箱」删。
2. **多维规格**：只验证过单维度（`型号`）；多维度需要矩阵展开 + `spec_detail` 多 `spec_values` 组合，未测。
3. **标题 → 属性解析**：`型号/规格/负荷指数/速度级别` 可以从标题里正则拆出来，目前靠 Excel 列直接给。
4. **限速**：连续建草稿会不会触发别的风控未系统测；平台硬限制「草稿每店每日 1,000 个、15 天自动清理」。

## 七、复现

```powershell
# 1) 编译 TS → CJS（工作区 build\ 下）
node build\dy_api_build.cjs
# 2) 跑完整 execute()（真店铺、真桥接）
node build\dy_api_run.cjs
# 3) 只跑 site 流程（单脚本，便于调试）
node build\dy_site_save_v3.cjs
# 4) 节点逐项 bisect（哪一项让保存报 10013）
node build\dy_site_bisect_nodes.cjs
# 5) 运费模板写法的三种变体
node build\dy_site_freight_test.cjs
```
