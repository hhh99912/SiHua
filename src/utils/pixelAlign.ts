export function getPixelScale(effectiveZoom?: number): number {
  const z = Number(effectiveZoom);
  const safeZoom = Number.isFinite(z) && z > 0 ? z : 1;
  const dpr = typeof window !== 'undefined' && Number.isFinite(window.devicePixelRatio) && window.devicePixelRatio > 0
    ? window.devicePixelRatio
    : 1;
  return Math.max(0.1, safeZoom * dpr);
}

/**
 * 将正交线段/边框线宽量化为精确的整数物理像素，确保同规格线宽在任意缩放率下粗细绝对一致。
 */
export function getAlignedOrthogonalStroke(
  rawStrokeWidth: number,
  scale: number
): { devicePx: number; svgStrokeWidth: number } {
  const safeRaw = Number.isFinite(rawStrokeWidth) && rawStrokeWidth > 0 ? rawStrokeWidth : 1;
  const devicePx = Math.max(1, Math.round(safeRaw * scale));
  const svgStrokeWidth = Math.round((devicePx / scale) * 1000) / 1000;
  return { devicePx, svgStrokeWidth };
}

/**
 * 斜线/非正交线宽：保持与正交线一致的视觉粗细，仅在物理像素过细 (<1.25px) 时做轻微清晰度保护，
 * 避免对正常线宽过度加粗导致如 Y 标记斜边与竖边粗细、亮度不一致。
 */
export function getDiagonalStrokeWidth(rawStrokeWidth: number, scale: number): number {
  const safeRaw = Number.isFinite(rawStrokeWidth) && rawStrokeWidth > 0 ? rawStrokeWidth : 1;
  const screenPx = safeRaw * scale;
  if (screenPx >= 1.25) return safeRaw;
  const boosted = Math.min(safeRaw * 1.25, 1.25 / scale);
  return Math.round(Math.max(safeRaw, boosted) * 1000) / 1000;
}

/**
 * 根据物理线宽奇偶性将正交中心坐标对齐到物理像素网格：
 * - 偶数物理像素 (2, 4, ...) 对齐到整数像素中心 (k.0)，使左右/上下边缘落在 k ± N/2 整数像素边界
 * - 奇数物理像素 (1, 3, ...) 对齐到半像素中心 (k.5)，使左右/上下边缘落在 k + 0.5 ± N/2 整数像素边界
 * 从根本上消除 96DPI Linux/Electron 下水平/垂直短线发灰暗淡或同规格线忽粗忽细的问题。
 */
export function snapOrthogonalAxis(
  localPos: number,
  origin: number,
  deviceStrokePx: number,
  scale: number
): number {
  const worldPos = origin + localPos;
  const px = worldPos * scale;
  const snappedPx =
    deviceStrokePx % 2 === 1
      ? Math.round(px - 0.5) + 0.5
      : Math.round(px);
  return Math.round(((snappedPx / scale) - origin) * 1000) / 1000;
}

/**
 * 将正交线段的起止端点坐标对齐到整数物理像素边界 (用于 stroke-linecap="butt")，
 * 保证短小线段两端同样锐利齐整且不会坍缩为 0 长度。
 */
export function snapOrthogonalSpan(
  localStart: number,
  localEnd: number,
  origin: number,
  scale: number
): { start: number; end: number } {
  const px1 = (origin + localStart) * scale;
  const px2 = (origin + localEnd) * scale;
  let s1 = Math.round(px1);
  let s2 = Math.round(px2);
  if (s1 === s2 && Math.abs(localEnd - localStart) > 0.05) {
    s2 = localEnd >= localStart ? s1 + 1 : s1 - 1;
  }
  return {
    start: Math.round(((s1 / scale) - origin) * 1000) / 1000,
    end: Math.round(((s2 / scale) - origin) * 1000) / 1000
  };
}
