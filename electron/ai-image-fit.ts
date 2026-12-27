import { imageSize } from 'image-size';
import { MAIN_IMAGE_MAX_BYTES, imageProblems } from '../src/domain';
import { saveImageBytes } from './importer';
import type { AiImageSlotGroup, Asset } from '../src/types';
import type { PlatformId } from '../src/platforms';

export type CropRect = { x: number; y: number; width: number; height: number };

export interface ImageProcessor {
  fitToDimensions(
    rawBytes: Buffer,
    targetWidth: number,
    targetHeight: number,
    options: { jpegQuality: number },
  ): Buffer;
}

export function computeCenterCropRect(
  srcW: number,
  srcH: number,
  targetW: number,
  targetH: number,
): CropRect {
  const srcRatio = srcW / srcH;
  const targetRatio = targetW / targetH;
  if (Math.abs(srcRatio - targetRatio) < 0.002) {
    return { x: 0, y: 0, width: srcW, height: srcH };
  }
  if (srcRatio > targetRatio) {
    const width = Math.max(1, Math.round(srcH * targetRatio));
    const x = Math.max(0, Math.floor((srcW - width) / 2));
    return { x, y: 0, width: Math.min(width, srcW - x), height: srcH };
  }
  const height = Math.max(1, Math.round(srcW / targetRatio));
  const y = Math.max(0, Math.floor((srcH - height) / 2));
  return { x: 0, y, width: srcW, height: Math.min(height, srcH - y) };
}

function createElectronNativeImageProcessor(): ImageProcessor | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const electron = require('electron') as {
      nativeImage?: { createFromBuffer: (b: Buffer) => any };
    };
    const nativeImage = electron?.nativeImage;
    if (!nativeImage?.createFromBuffer) return null;
    return {
      fitToDimensions(rawBytes, targetWidth, targetHeight, { jpegQuality }) {
        let img = nativeImage.createFromBuffer(rawBytes);
        if (!img || img.isEmpty()) {
          throw new Error('无法解码生成的图片数据');
        }
        const size = img.getSize();
        if (size.width > 0 && size.height > 0) {
          const rect = computeCenterCropRect(size.width, size.height, targetWidth, targetHeight);
          if (rect.width !== size.width || rect.height !== size.height) {
            img = img.crop(rect);
          }
          const cropped = img.getSize();
          if (cropped.width !== targetWidth || cropped.height !== targetHeight) {
            img = img.resize({
              width: targetWidth,
              height: targetHeight,
              quality: 'best',
            });
          }
        }
        return Buffer.from(img.toJPEG(jpegQuality));
      },
    };
  } catch {
    return null;
  }
}

export type FitImageInput = {
  rawBytes: Buffer;
  fileName: string;
  slotGroup: AiImageSlotGroup;
  platform: PlatformId;
  targetWidth: number;
  targetHeight: number;
  assetsDir: string;
};

export async function fitGeneratedImageToAsset(
  input: FitImageInput,
  deps: { processor?: ImageProcessor } = {},
): Promise<Asset> {
  const processor = deps.processor ?? createElectronNativeImageProcessor();
  const isMainLike = input.slotGroup === 'main';
  const isTaobao = input.platform === 'taobao';

  // 先检查原图是否已经天然合规
  let candidate = input.rawBytes;
  let alreadyValid = false;
  try {
    const info = imageSize(candidate);
    if (info.width && info.height && ['png', 'jpg'].includes(info.type || '')) {
      const mockAsset: Asset = {
        id: 'check',
        name: input.fileName,
        url: '',
        width: info.width,
        height: info.height,
        bytes: candidate.length,
        format: info.type === 'png' ? 'png' : 'jpg',
      };
      const exactRatio =
        Math.abs(info.width / info.height - input.targetWidth / input.targetHeight) < 0.004;
      const problems = imageProblems(mockAsset, isMainLike ? 'main' : 'detail', isTaobao);
      if (problems.length === 0 && exactRatio && info.width >= input.targetWidth) {
        alreadyValid = true;
      }
    }
  } catch {
    alreadyValid = false;
  }

  let finalName = input.fileName;
  if (!alreadyValid && processor) {
    const qualitySteps = [92, 85, 78, 70];
    // 主图和详情图均做单张体积上限保护（3MB 内），避免详情大图超限落盘或上传失败
    const maxBytes = MAIN_IMAGE_MAX_BYTES;
    let fitted: Buffer | null = null;
    for (const jpegQuality of qualitySteps) {
      const attempt = processor.fitToDimensions(
        input.rawBytes,
        input.targetWidth,
        input.targetHeight,
        { jpegQuality },
      );
      fitted = attempt;
      if (attempt.length < maxBytes) break;
    }
    if (fitted) {
      candidate = fitted;
      finalName = input.fileName.replace(/\.[a-z0-9]+$/i, '') + '.jpg';
    }
  }

  const asset = await saveImageBytes(candidate, finalName, input.assetsDir);
  if (isMainLike) {
    const issues = imageProblems(asset, 'main', isTaobao);
    if (issues.length > 0) {
      throw new Error(`生成的图片未通过平台规格校验：${issues.join('；')}`);
    }
  }
  return asset;
}
