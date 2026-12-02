import type { DouyinProfile } from './douyin-profile';

/** 轮胎规格串解析结果 */
export interface TireSpec {
  raw: string;
  /** 断面宽度 205 */
  width: string;
  /** 扁平比 55 */
  aspect: string;
  /** 轮网直径 16（英寸） */
  rim: string;
  /** 负荷指数 91 */
  load: string;
  /** 速度级别 V */
  speed: string;
  /** 是否带 XL/加厚 标记 */
  extraLoad: boolean;
}

const TIRE_RE = /(\d{3})\s*\/\s*(\d{2})\s*R\s*(\d{2})\s*(\d{2,3})\s*([A-Z]{1,2})(?:\s*(XL|RF))?/i;

/** 从「205/55R16 92V XL SPORT MAXX LUX」这类串里拆出规格 */
export function parseTireSpec(text: string): TireSpec | null {
  const m = TIRE_RE.exec(String(text || ''));
  if (!m) return null;
  return {
    raw: m[0].trim(),
    width: m[1],
    aspect: m[2],
    rim: m[3],
    load: m[4],
    speed: m[5].toUpperCase(),
    extraLoad: /XL|RF/i.test(m[6] || ''),
  };
}

export interface DeriveInput {
  title?: string;
  skus?: { spec?: string }[];
}

/**
 * 用标题 + 第一条规格串去补类目属性。
 *
 * 只补「能从文本确定」的字段，其余一律不猜：
 *  - 型号 = 规格串本身（轮胎店里它同时承担型号与规格的作用）
 *  - 规格 = 205/55R16
 *  - 扁平比 = 55
 *  - 轮网直径 = 16（英寸）
 *  - 负荷指数 = 92
 *  - 速度级别 = V
 *  - 轮胎类型 = 标题含「防爆」→ 防爆轮胎；含「雪地」→ 雪地轮胎；否则不填
 *
 * 人工填的值必须优先（调用方用 {...derived, ...manual} 合并）。
 */
export function deriveTireAttributes(input: DeriveInput, cfg?: DouyinProfile): Record<string, string> {
  const out: Record<string, string> = {};
  if (cfg && cfg.attributes && cfg.attributes.derive === false) return out;

  const candidates: string[] = [];
  for (const s of input.skus || []) if (s && s.spec) candidates.push(String(s.spec));
  if (input.title) candidates.push(String(input.title));

  let spec: TireSpec | null = null;
  for (const text of candidates) {
    spec = parseTireSpec(text);
    if (spec) break;
  }
  if (spec) {
    out['型号'] = spec.raw.replace(/\s+/g, ' ').trim();
    out['规格'] = `${spec.width}/${spec.aspect}R${spec.rim}`;
    out['扁平比'] = spec.aspect;
    out['轮网直径'] = spec.rim;
    out['负荷指数'] = spec.load;
    out['速度级别'] = spec.speed;
  }

  const title = String(input.title || '');
  if (/防爆/.test(title)) out['轮胎类型'] = '防爆轮胎';
  else if (/雪地/.test(title)) out['轮胎类型'] = '雪地轮胎';

  return out;
}

/**
 * 轮网直径（英寸）→ 到店安装模板里「乘用车轮胎尺寸」的四个档位。
 *
 * 实测站点选项只有四个（value_id 已固定，名字不能改）：
 *  15寸及以下 / 16-17寸 / 18-19寸 / 20寸及以上
 */
export function tireSizeBucket(rim: string | number): string {
  const n = Number(String(rim).replace(/[^\d]/g, ''));
  if (!Number.isFinite(n) || n <= 0) return '';
  if (n <= 15) return '15寸及以下';
  if (n <= 17) return '16-17寸';
  if (n <= 19) return '18-19寸';
  return '20寸及以上';
}

/** 从「205/45R17 88W XL …」这种规格串直接给出尺寸档位 */
export function sizeBucketFromSpec(text: string): string {
  const spec = parseTireSpec(text);
  return spec ? tireSizeBucket(spec.rim) : '';
}
