/** 同目录图片文件夹的命名约定：主图/轮播 main-1.jpg、详情 detail-1.jpg、规格图 sku-<编码>.jpg。
 * 也接受中文写法：主图1.jpg、详情-2.png、规格图-3633125.jpg。 */
export type SidecarPlan = {
  main: string[];
  detail: string[];
  skus: Map<string, string>;
  /** 认不出来的文件名，导入时列给用户看，而不是静默丢弃。 */
  ignored: string[];
};

const IMAGE = /\.(jpe?g|png|webp)$/i;
const MAIN = /^(?:main|轮播图?|主图)[-_]?(\d+)$/i;
const DETAIL = /^(?:detail|详情图?)[-_]?(\d+)$/i;
const SKU = /^(?:sku|规格图)[-_]([A-Za-z0-9_-]+)$/i;

export function planSidecar(names: string[]): SidecarPlan {
  const main: { n: number; file: string }[] = [];
  const detail: { n: number; file: string }[] = [];
  const skus = new Map<string, string>();
  const ignored: string[] = [];
  for (const raw of names) {
    const file = String(raw || '').trim();
    if (!file || !IMAGE.test(file)) continue;
    const base = file.replace(IMAGE, '');
    const m = MAIN.exec(base);
    const d = DETAIL.exec(base);
    const s = SKU.exec(base);
    if (m) main.push({ n: Number(m[1]), file });
    else if (d) detail.push({ n: Number(d[1]), file });
    else if (s) skus.set(s[1], file);
    else ignored.push(file);
  }
  const byOrder = (list: { n: number; file: string }[]) =>
    list.sort((a, b) => a.n - b.n).map((item) => item.file);
  return { main: byOrder(main), detail: byOrder(detail), skus, ignored };
}
