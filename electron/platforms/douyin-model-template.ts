// 抖店商品模型里「与商品无关的默认字段」。
// 生成脚本：tools/dy_gen_model_template.cjs（换类目后重跑，然后按下面注释清掉样例值）。
//
// 交接审计判错第 3 条：这份表原来是直接从一次真机抓包生成的，把别人的样例值也带进来了
// （detail_prettify_uri、别人那张 description 图、interest_free_open + 活动 id、
// 本店运费模板 1087657858）。这些值会随每条草稿真发出去，必须清成「中性空值」：
//   - description / detail_prettify_uri：空，让站点自己生成（我们不写别人图）
//   - freight_id：空，改用 profile / Excel「运费模板」；空就是站点默认
//   - interest_free_open：false，不替商家开免息活动
// 真正随商品变化的值（title / pic / category_properties / spec_detail / sku_detail /
// privilege_service / main_image_three_to_four / white_background_pic …）不在这张表里，由 execute() 现填。
export const DOUYIN_TOP_KEYS = ["product_id","category_id","context","pass_through_extra","request_extra","check_status","session","appid","__token","_bid","_lid"] as const;

export const DOUYIN_MODEL_DEFAULTS: Record<string, { value: unknown }> = JSON.parse(`{"ai_spec_assistant":{"value":{"task_results":null}},"alli_promotion_plan_switch":{"value":false},"goods_category_appeal":{"value":false},"reference_price_enable":{"value":false},"after_sale":{"value":{"quality_problem_return":{"option_id":null,"selected":true},"supply_day_return_selector":{"option_id":"7-3","selected":true}}},"area_stock_switcher":{"value":false},"delivery_delay_day":{"value":"1"},"description":{"value":""},"detail_prettify_uri":{"value":""},"field_appeals":{"value":{"freight_appeal":{"appealed":false},"title_appeal":{"appealed":false,"block_reason":""}}},"freight_id":{"value":""},"interest_free_activity":{"value":[]},"interest_free_activity_id":{"value":{}},"interest_free_open":{"value":false},"main_image_three_to_four":{"value":[]},"pickup_method":{"value":"0"},"poi_notification":{"value":""},"poi_service_num":{"value":""},"poi_total_can_use_count":{"value":1},"poi_valid_type":{"value":"0"},"presell_type":{"value":"0"},"product_type":{"value":"0"},"published_warning_alerts":{"value":{}},"qualification":{"value":{}},"reduce_type":{"value":"1"},"start_sale_type":{"value":"0"},"support_c_preview":{"value":true},"title_use_brand_name":{"value":false}}`);
