import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { imageSize } from 'image-size';
import { resolveGeminiVisionModel, type DistillVisionBackend } from './ai-image-style-distill';

export type ScannedFolderImage = {
  index: number; // 1-based stable index
  filePath: string;
  relPath: string;
  fileName: string;
  width: number;
  height: number;
  bytes: number;
  format: 'jpeg' | 'png' | 'webp';
  aspectCategory: 'square' | 'portrait_3_4' | 'long_detail' | 'landscape';
  folderHint?: 'main' | 'detail' | 'sku';
  sha256: string;
};

export type FolderScanSummary = {
  folderPath: string;
  images: ScannedFolderImage[];
  totalFilesFound: number;
  duplicateCount: number;
  skippedSmallCount: number;
  skippedInvalidCount: number;
  truncatedCount: number;
};

export type OrganizedFolderResult = {
  folderPath: string;
  usedVision: boolean;
  visionNotice?: string;
  stats: {
    totalFilesFound: number;
    validCount: number;
    duplicateCount: number;
    skippedSmallCount: number;
    skippedInvalidCount: number;
    truncatedCount: number;
  };
  titleDraft: string;
  categoryHint: string;
  sellingPoints: string[];
  inferredAttributes: Record<string, string>;
  main: ScannedFolderImage[];
  detail: ScannedFolderImage[];
  skuColors: { color: string; image: ScannedFolderImage }[];
  discarded: { image: ScannedFolderImage; reason: string }[];
};

const SUPPORTED_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp']);
const SKIP_DIRS = new Set(['node_modules', '.git', '__macosx', '.ds_store', 'thumbs']);
const MAX_SCAN_IMAGES = 60;
const MAX_VISION_BATCH = 24;
const MIN_DIMENSION_PX = 300;

function naturalCompare(a: string, b: string): number {
  return a.localeCompare(b, 'zh-CN', { numeric: true, sensitivity: 'base' });
}

function detectFolderHint(relPath: string): 'main' | 'detail' | 'sku' | undefined {
  const norm = relPath.toLowerCase();
  if (/(?:^|[\\/])(?:sku|颜色|规格|色卡)/.test(norm) || /(?:sku|色卡)/i.test(path.basename(norm))) {
    return 'sku';
  }
  if (
    /(?:^|[\\/])(?:详情|detail|desc|宝贝详情)/.test(norm) ||
    /(?:detail|详情|长图)/i.test(path.basename(norm))
  ) {
    return 'detail';
  }
  if (
    /(?:^|[\\/])(?:主图|首图|轮播|main|hero)/.test(norm) ||
    /(?:main|hero|首图|主图)/i.test(path.basename(norm))
  ) {
    return 'main';
  }
  return undefined;
}

function classifyAspect(width: number, height: number): ScannedFolderImage['aspectCategory'] {
  const ratio = height / Math.max(1, width);
  if (ratio >= 1.55) return 'long_detail';
  if (ratio >= 1.18) return 'portrait_3_4';
  if (ratio >= 0.82) return 'square';
  return 'landscape';
}

const FORBIDDEN_PATH_SEGMENTS = new Set([
  'windows',
  'system32',
  'program files',
  'program files (x86)',
  'programdata',
  'appdata',
  '.ssh',
  '.git',
  '.gemini',
  '.aws',
  '.gnupg',
]);

/** 路径安全护栏：拒绝盘符/系统根目录与敏感配置目录，防止提示词注入或误填导致越权扫描（跨 Windows / macOS）。 */
export function assertSafeMediaFolder(resolvedRoot: string): void {
  const raw = String(resolvedRoot || '').trim();
  if (!raw || /^[a-z]:[\\/]*$/i.test(raw) || /^[\\/]+$/.test(raw)) {
    throw new Error('安全限制：不允许直接扫描磁盘根目录，请选择具体的商品素材文件夹');
  }
  const normalized = path.resolve(raw);
  const parsed = path.parse(normalized);
  if (normalized === parsed.root) {
    throw new Error('安全限制：不允许直接扫描磁盘根目录，请选择具体的商品素材文件夹');
  }
  const segments = raw
    .replace(/^[a-z]:/i, '')
    .split(/[\\/]+/)
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  const isWindowsTemp =
    segments.includes('appdata') && segments.includes('local') && segments.includes('temp');
  if (
    segments.some(
      (seg) => FORBIDDEN_PATH_SEGMENTS.has(seg) && !(seg === 'appdata' && isWindowsTemp),
    )
  ) {
    throw new Error('安全限制：不允许扫描系统目录或敏感配置目录，请选择业务商品素材文件夹');
  }
}

/**
 * 第一层（0 Token）：安全扫描本地目录（最多 2 层子目录、最多 60 张有效图），
 * 自动过滤损坏图/过小图标、按 SHA-256 去重并计算像素比例与路径弱提示。
 */
export async function scanFolderImages(folderPath: string): Promise<FolderScanSummary> {
  const resolvedRoot = path.resolve(String(folderPath || '').trim());
  if (!resolvedRoot) throw new Error('请提供要整理的本地素材文件夹路径');
  assertSafeMediaFolder(resolvedRoot);

  let stat;
  try {
    stat = await fs.stat(resolvedRoot);
  } catch {
    throw new Error(`找不到文件夹：${resolvedRoot}`);
  }
  if (!stat.isDirectory()) {
    throw new Error(`路径不是文件夹：${resolvedRoot}`);
  }

  const candidateFiles: string[] = [];
  const walk = async (dir: string, depth: number) => {
    if (depth > 2) return;
    const entries = await fs.readdir(dir, { withFileTypes: true });
    entries.sort((a, b) => naturalCompare(a.name, b.name));
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name.toLowerCase())) {
          await walk(full, depth + 1);
        }
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase();
        if (SUPPORTED_EXTS.has(ext)) candidateFiles.push(full);
      }
    }
  };
  await walk(resolvedRoot, 0);

  const totalFilesFound = candidateFiles.length;
  const seenHashes = new Set<string>();
  const images: ScannedFolderImage[] = [];
  let duplicateCount = 0;
  let skippedSmallCount = 0;
  let skippedInvalidCount = 0;
  let truncatedCount = 0;

  for (const filePath of candidateFiles) {
    if (images.length >= MAX_SCAN_IMAGES) {
      truncatedCount += 1;
      continue;
    }
    try {
      const bytes = await fs.readFile(filePath);
      if (!bytes.length) {
        skippedInvalidCount += 1;
        continue;
      }
      const sha256 = createHash('sha256').update(bytes).digest('hex');
      if (seenHashes.has(sha256)) {
        duplicateCount += 1;
        continue;
      }
      const dims = imageSize(bytes);
      const width = Number(dims.width || 0);
      const height = Number(dims.height || 0);
      if (!width || !height) {
        skippedInvalidCount += 1;
        continue;
      }
      if (Math.min(width, height) < MIN_DIMENSION_PX) {
        skippedSmallCount += 1;
        continue;
      }
      seenHashes.add(sha256);
      const relPath = path.relative(resolvedRoot, filePath);
      const ext = path.extname(filePath).toLowerCase();
      const format: ScannedFolderImage['format'] =
        ext === '.png' ? 'png' : ext === '.webp' ? 'webp' : 'jpeg';
      images.push({
        index: images.length + 1,
        filePath,
        relPath,
        fileName: path.basename(filePath),
        width,
        height,
        bytes: bytes.length,
        format,
        aspectCategory: classifyAspect(width, height),
        folderHint: detectFolderHint(relPath),
        sha256,
      });
    } catch {
      skippedInvalidCount += 1;
    }
  }

  return {
    folderPath: resolvedRoot,
    images,
    totalFilesFound,
    duplicateCount,
    skippedSmallCount,
    skippedInvalidCount,
    truncatedCount,
  };
}

/** 仅按物理像素宽高比与子目录提示做确定性兜底分类（未配置视觉模型或识图失败时使用）。 */
export function fallbackOrganizeByHeuristics(
  scan: FolderScanSummary,
  notice?: string,
): OrganizedFolderResult {
  const main: ScannedFolderImage[] = [];
  const detail: ScannedFolderImage[] = [];
  const skuColors: { color: string; image: ScannedFolderImage }[] = [];

  for (const img of scan.images) {
    if (img.folderHint === 'detail' || img.aspectCategory === 'long_detail') {
      detail.push(img);
    } else if (img.folderHint === 'main') {
      main.push(img);
    } else if (img.aspectCategory === 'square') {
      main.push(img);
    } else {
      detail.push(img);
    }
  }

  // 若全部都是竖图导致主图为空，自动取前几张最接近方图的作为主图候选
  if (main.length === 0 && detail.length > 0) {
    const promoted = detail.splice(0, Math.min(5, detail.length));
    main.push(...promoted);
  }

  // 主图超过 10 张时，多余的顺延归入详情图
  if (main.length > 10) {
    detail.unshift(...main.splice(10));
  }

  const folderName = path.basename(scan.folderPath);
  return {
    folderPath: scan.folderPath,
    usedVision: false,
    visionNotice:
      notice ||
      '当前未配置视觉识图模型，已按图片像素比例与子目录名称完成基础归类（配置 Gemini / Qwen-VL / GPT-4o 后可看图自动选首图、排顺序并识别颜色 SKU）',
    stats: {
      totalFilesFound: scan.totalFilesFound,
      validCount: scan.images.length,
      duplicateCount: scan.duplicateCount,
      skippedSmallCount: scan.skippedSmallCount,
      skippedInvalidCount: scan.skippedInvalidCount,
      truncatedCount: scan.truncatedCount,
    },
    titleDraft: folderName,
    categoryHint: '',
    sellingPoints: [],
    inferredAttributes: {},
    main: main.slice(0, 10),
    detail: detail.slice(0, 20),
    skuColors,
    discarded: [],
  };
}

/** 将单张图片压成 <=384px JPEG 缩略图供视觉模型批量看图，大幅节省 Token。 */
async function makeVisionThumbnail(
  filePath: string,
  format: ScannedFolderImage['format'],
): Promise<{ base64: string; mimeType: 'image/jpeg' | 'image/png' }> {
  const raw = await fs.readFile(filePath);
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const electron = require('electron') as {
      nativeImage?: { createFromBuffer: (b: Buffer) => any };
    };
    const nativeImage = electron?.nativeImage;
    if (nativeImage?.createFromBuffer) {
      let img = nativeImage.createFromBuffer(raw);
      if (img && !img.isEmpty()) {
        const size = img.getSize();
        const maxDim = Math.max(size.width, size.height);
        if (maxDim > 384) {
          const ratio = 384 / maxDim;
          img = img.resize({
            width: Math.max(1, Math.round(size.width * ratio)),
            height: Math.max(1, Math.round(size.height * ratio)),
            quality: 'good',
          });
        }
        return { base64: Buffer.from(img.toJPEG(75)).toString('base64'), mimeType: 'image/jpeg' };
      }
    }
  } catch {
    // 非 Electron 测试环境直接返回原图
  }
  return {
    base64: raw.toString('base64'),
    mimeType: format === 'png' ? 'image/png' : 'image/jpeg',
  };
}

const FOLDER_VISION_SYSTEM_PROMPT = `你是资深电商视觉运营专家。用户会按编号（图1、图2...）提供同一个商品文件夹里杂乱无命名的多张图片。
请仔细看每一张图的内容，完成电商上架素材的智能归类、排序与商品信息反推：

严格规则：
1. 【主图 main】：挑选 1~8 张最适合做商品主图的编号并按顺序排列。第 1 张（首图）必须选主体最清晰、构图最吸睛、无杂乱文字边框的图；第 2~8 张按「正面/全身 → 场景上身 → 核心卖点/细节 → 组合展示」排序。
2. 【详情图 detail】：挑选适合做宝贝详情页的编号（如长图、卖点图、材质微距、工艺展示、尺码参数表），按「首屏展示 → 卖点/面料 → 细节工艺 → 尺码/参数」合理排序。
3. 【颜色 SKU 图 skuColors】：如果看到同款不同颜色的实拍展示，请标出颜色名称和对应图片编号（如 { "color": "黑色", "imageIndex": 4 }）。
4. 【废弃图 discard】：如果发现带明显竞品水印/牛皮癣、模糊废片、与商品无关的图，放入 discard 并说明原因。
5. 【严格索引】：所有编号必须是用户提供的合法整数（1..N），不要编造不存在的编号，也不要把同一张图同时放进 discard 和 main/detail。
6. 严格只输出一个合法 JSON 对象，不要附加任何解释：
{
  "titleDraft": "从图片推断的简洁中文商品标题（30字内，不含竞品品牌）",
  "categoryHint": "推断的商品类目（如：男装 > 羽绒服）",
  "sellingPoints": ["从图中肉眼可见的核心卖点1", "卖点2"],
  "inferredAttributes": { "材质": "棉", "版型": "宽松" },
  "main": [3, 1, 2],
  "detail": [4, 5, 6],
  "skuColors": [{ "color": "黑色", "imageIndex": 1 }],
  "discard": [{ "index": 7, "reason": "含明显他店水印" }]
}`;

export function parseVisionOrganizeReply(
  rawText: string,
  batchImages: ScannedFolderImage[],
  overflowImages: ScannedFolderImage[],
  scan: FolderScanSummary,
): OrganizedFolderResult {
  const cleaned = String(rawText || '').trim();
  const fenced = cleaned.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = (fenced ? fenced[1] : cleaned).trim();
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start < 0 || end <= start) {
    throw new Error('视觉模型未返回合法 JSON');
  }
  const parsed = JSON.parse(candidate.slice(start, end + 1)) as Record<string, unknown>;
  const byIndex = new Map(batchImages.map((img) => [img.index, img]));

  const discardMap = new Map<number, string>();
  if (Array.isArray(parsed.discard)) {
    for (const item of parsed.discard) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as { index?: unknown; reason?: unknown };
      const idx = Number(rec.index);
      if (byIndex.has(idx) && !discardMap.has(idx)) {
        discardMap.set(
          idx,
          String(rec.reason || '不适合上架')
            .trim()
            .slice(0, 60),
        );
      }
    }
  }

  const main: ScannedFolderImage[] = [];
  const mainIds = new Set<number>();
  if (Array.isArray(parsed.main)) {
    for (const rawIdx of parsed.main) {
      const idx = Number(rawIdx);
      const img = byIndex.get(idx);
      if (img && !mainIds.has(idx) && !discardMap.has(idx) && main.length < 10) {
        main.push(img);
        mainIds.add(idx);
      }
    }
  }

  const detail: ScannedFolderImage[] = [];
  const detailIds = new Set<number>();
  if (Array.isArray(parsed.detail)) {
    for (const rawIdx of parsed.detail) {
      const idx = Number(rawIdx);
      const img = byIndex.get(idx);
      if (img && !detailIds.has(idx) && !discardMap.has(idx) && detail.length < 20) {
        detail.push(img);
        detailIds.add(idx);
      }
    }
  }

  const skuColors: { color: string; image: ScannedFolderImage }[] = [];
  const seenColors = new Set<string>();
  if (Array.isArray(parsed.skuColors)) {
    for (const item of parsed.skuColors) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as { color?: unknown; imageIndex?: unknown };
      const color = String(rec.color || '')
        .trim()
        .slice(0, 24);
      const idx = Number(rec.imageIndex);
      const img = byIndex.get(idx);
      if (color && img && !discardMap.has(idx) && !seenColors.has(color)) {
        seenColors.add(color);
        skuColors.push({ color, image: img });
      }
    }
  }

  // 把视觉模型漏排的合法图片按物理比例安全兜底，不静默丢图
  for (const img of batchImages) {
    if (mainIds.has(img.index) || detailIds.has(img.index) || discardMap.has(img.index)) continue;
    if (img.aspectCategory === 'square' && main.length < 5) {
      main.push(img);
      mainIds.add(img.index);
    } else if (detail.length < 20) {
      detail.push(img);
      detailIds.add(img.index);
    }
  }
  // 超出单批 24 张上限的剩余图片按自然顺序补入详情图
  for (const img of overflowImages) {
    if (detail.length < 20) detail.push(img);
  }

  if (main.length === 0 && detail.length > 0) {
    main.push(...detail.splice(0, Math.min(5, detail.length)));
  }

  const discarded = [...discardMap.entries()].map(([idx, reason]) => ({
    image: byIndex.get(idx)!,
    reason,
  }));

  const inferredAttributes: Record<string, string> = {};
  if (parsed.inferredAttributes && typeof parsed.inferredAttributes === 'object') {
    for (const [k, v] of Object.entries(parsed.inferredAttributes as Record<string, unknown>)) {
      const ck = String(k || '')
        .trim()
        .slice(0, 40);
      const cv = String(v || '')
        .trim()
        .slice(0, 80);
      if (ck && cv) inferredAttributes[ck] = cv;
    }
  }

  const sellingPoints = Array.isArray(parsed.sellingPoints)
    ? parsed.sellingPoints
        .map((s) =>
          String(s || '')
            .trim()
            .slice(0, 60),
        )
        .filter(Boolean)
        .slice(0, 8)
    : [];

  return {
    folderPath: scan.folderPath,
    usedVision: true,
    stats: {
      totalFilesFound: scan.totalFilesFound,
      validCount: scan.images.length,
      duplicateCount: scan.duplicateCount,
      skippedSmallCount: scan.skippedSmallCount,
      skippedInvalidCount: scan.skippedInvalidCount,
      truncatedCount: scan.truncatedCount,
    },
    titleDraft:
      String(parsed.titleDraft || '')
        .trim()
        .slice(0, 60) || path.basename(scan.folderPath),
    categoryHint: String(parsed.categoryHint || '')
      .trim()
      .slice(0, 120),
    sellingPoints,
    inferredAttributes,
    main,
    detail,
    skuColors,
    discarded,
  };
}

/**
 * 完整流水线：本地扫描去重 -> 优先调视觉模型看图分类排序 -> 不可用时优雅降级物理规则。
 */
export async function organizeFolderImages(
  folderPath: string,
  options: {
    visionBackend?: DistillVisionBackend | null;
    fetch?: typeof globalThis.fetch;
    timeoutMs?: number;
  } = {},
): Promise<OrganizedFolderResult> {
  const scan = await scanFolderImages(folderPath);
  if (!scan.images.length) {
    throw new Error(
      `文件夹「${scan.folderPath}」中没有找到可用的商品图片（支持 JPG/PNG/WebP 且宽高 ≥ ${MIN_DIMENSION_PX}px）`,
    );
  }

  const backend = options.visionBackend;
  if (!backend) {
    return fallbackOrganizeByHeuristics(scan);
  }

  // 若有效图超过 24 张，优先挑选方图 + 3:4 + 前排详情图进视觉批处理，其余顺延
  const batchImages = scan.images.slice(0, MAX_VISION_BATCH);
  const overflowImages = scan.images.slice(MAX_VISION_BATCH);

  try {
    const thumbs = await Promise.all(
      batchImages.map(async (img) => ({
        img,
        ...(await makeVisionThumbnail(img.filePath, img.format)),
      })),
    );
    const manifest = batchImages
      .map(
        (img) =>
          `图${img.index}: ${img.width}×${img.height}(${img.aspectCategory}${img.folderHint ? `,路径提示:${img.folderHint}` : ''})`,
      )
      .join('\n');
    const userPrompt = `文件夹名：${path.basename(scan.folderPath)}\n共提供 ${batchImages.length} 张按顺序编号的图片：\n${manifest}\n请看图输出严格 JSON，完成主图(首图优先)、详情图排序、颜色SKU图识别与商品信息反推。`;

    const fetchFn = options.fetch ?? globalThis.fetch;
    const signal = AbortSignal.timeout(options.timeoutMs ?? 60_000);
    let replyText = '';

    if (backend.kind === 'gemini') {
      const base = backend.baseUrl.replace(/\/+$/, '');
      const { primary, fallback } = resolveGeminiVisionModel(backend.model);
      const parts: Record<string, unknown>[] = [
        { text: `${FOLDER_VISION_SYSTEM_PROMPT}\n\n${userPrompt}` },
        ...thumbs.map((t) => ({
          inlineData: { mimeType: t.mimeType, data: t.base64 },
        })),
      ];
      const callGemini = async (modelName: string) => {
        const modelPath = modelName.startsWith('models/') ? modelName : `models/${modelName}`;
        return fetchFn(`${base}/${modelPath}:generateContent`, {
          method: 'POST',
          signal,
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': backend.apiKey,
          },
          body: JSON.stringify({
            contents: [{ role: 'user', parts }],
            generationConfig: { responseModalities: ['TEXT'] },
          }),
        });
      };
      let resp = await callGemini(primary);
      if (
        !resp.ok &&
        (resp.status === 400 || resp.status === 404) &&
        fallback &&
        fallback !== primary
      ) {
        resp = await callGemini(fallback);
      }
      if (!resp.ok) throw new Error(`Gemini 视觉整理失败（HTTP ${resp.status}）`);
      const payload = (await resp.json()) as {
        candidates?: { content?: { parts?: { text?: string }[] } }[];
      };
      replyText = (payload?.candidates?.[0]?.content?.parts || [])
        .map((p) => p.text || '')
        .join('\n')
        .trim();
    } else {
      const base = backend.baseUrl.replace(/\/+$/, '');
      const resp = await fetchFn(`${base}/chat/completions`, {
        method: 'POST',
        signal,
        headers: {
          'Content-Type': 'application/json',
          ...(backend.apiKey ? { Authorization: `Bearer ${backend.apiKey}` } : {}),
        },
        body: JSON.stringify({
          model: backend.model,
          stream: false,
          max_tokens: 1800,
          messages: [
            { role: 'system', content: FOLDER_VISION_SYSTEM_PROMPT },
            {
              role: 'user',
              content: [
                { type: 'text', text: userPrompt },
                ...thumbs.map((t) => ({
                  type: 'image_url',
                  image_url: { url: `data:${t.mimeType};base64,${t.base64}` },
                })),
              ],
            },
          ],
        }),
      });
      if (!resp.ok) throw new Error(`视觉模型接口失败（HTTP ${resp.status}）`);
      const payload = (await resp.json()) as {
        choices?: { message?: { content?: string | { text?: string }[] } }[];
      };
      const content = payload?.choices?.[0]?.message?.content;
      replyText =
        typeof content === 'string'
          ? content
          : Array.isArray(content)
            ? content.map((c) => c.text || '').join('\n')
            : '';
    }

    return parseVisionOrganizeReply(replyText, batchImages, overflowImages, scan);
  } catch (err) {
    return fallbackOrganizeByHeuristics(
      scan,
      `视觉模型识图未成功（${err instanceof Error ? err.message : String(err)}），已自动降级为按像素尺寸与目录规则分类`,
    );
  }
}
