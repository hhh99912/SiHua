<script setup lang="ts">
import { computed } from 'vue';
import { ScreenComponent, DatasetItem } from '../../types';
import { getPolylinePoints } from '../../utils/linePathUtils';
import {
  getPixelScale,
  getAlignedOrthogonalStroke,
  getDiagonalStrokeWidth,
  snapOrthogonalAxis,
  snapOrthogonalSpan
} from '../../utils/pixelAlign';

interface Props {
  component: ScreenComponent;
  datasets?: DatasetItem[];
  previewMode?: boolean;
  canvasScale?: number;
  previewZoom?: number;
  originX?: number;
  originY?: number;
}

const props = withDefaults(defineProps<Props>(), {
  previewMode: false,
  canvasScale: 1,
  previewZoom: 1,
  originX: 0,
  originY: 0
});

const style = computed(() => props.component.style || {});

// Respect the user's custom chosen stroke color directly
const strokeColor = computed(() => {
  return style.value.stroke || '#00f2ff';
});

const baseStrokeWidth = computed(() => {
  const raw = style.value.strokeWidth;
  if (raw !== undefined && raw !== null) {
    const n = Number(raw);
    if (Number.isFinite(n) && n > 0) return n;
  }
  return 3;
});
const isDashed = computed(() => style.value.lineStyle === 'dashed');
const isDotted = computed(() => style.value.lineStyle === 'dotted');

const resolvedPoints = computed(() => getPolylinePoints(props.component));

const isAllOrthogonal = computed(() => {
  const pts = resolvedPoints.value;
  if (!Array.isArray(pts) || pts.length < 2) return true;
  for (let i = 1; i < pts.length; i++) {
    const p1 = pts[i - 1];
    const p2 = pts[i];
    const isHoriz = Math.abs(p1.y - p2.y) < 0.5;
    const isVert = Math.abs(p1.x - p2.x) < 0.5;
    if (!isHoriz && !isVert) return false;
  }
  return true;
});

const normalizedRot90 = computed(() => {
  const raw = Number(props.component.rotation || 0);
  const norm = ((raw % 360) + 360) % 360;
  const nearest90 = Math.round(norm / 90) * 90;
  if (Math.abs(norm - nearest90) <= 0.5) {
    return nearest90 % 360;
  }
  return null;
});

const isScreenOrthogonal = computed(() => {
  if (normalizedRot90.value === null) return false;
  return isAllOrthogonal.value;
});

const effectiveZoom = computed(() => {
  const c = Number(props.canvasScale);
  const p = Number(props.previewZoom);
  const z = Number.isFinite(c) && Math.abs(c - 1) > 0.002
    ? c
    : (props.previewMode && Number.isFinite(p) && p > 0 ? p : c);
  return Number.isFinite(z) && z > 0 ? z : 1;
});

const pixelScale = computed(() => getPixelScale(effectiveZoom.value));

const orthoStrokeInfo = computed(() =>
  getAlignedOrthogonalStroke(baseStrokeWidth.value, pixelScale.value)
);

const strokeWidth = computed(() => {
  if (isScreenOrthogonal.value) {
    return orthoStrokeInfo.value.svgStrokeWidth;
  }
  return getDiagonalStrokeWidth(baseStrokeWidth.value, pixelScale.value);
});

const showHairlineCore = computed(() => {
  if (isScreenOrthogonal.value || isDashed.value || isDotted.value) return false;
  return baseStrokeWidth.value * pixelScale.value < 1.25;
});

const coreStrokeWidth = computed(() =>
  Math.max(0.85, Math.round(strokeWidth.value * 0.65 * 100) / 100)
);

const alignedPoints = computed(() => {
  const pts = resolvedPoints.value;
  if (!Array.isArray(pts) || pts.length === 0) return [];
  if (!isScreenOrthogonal.value) return pts;

  const scale = pixelScale.value;
  const devPx = orthoStrokeInfo.value.devicePx;
  const ox = Number(props.originX) || 0;
  const oy = Number(props.originY) || 0;
  const rot = normalizedRot90.value ?? 0;

  // 若未旋转 (rot === 0) 对每个正交顶点按物理像素奇偶网格精确对齐；对于 2 点短直线段同时对齐两端点
  if (rot === 0) {
    if (pts.length === 2 && !isDashed.value && !isDotted.value) {
      const p0 = pts[0];
      const p1 = pts[1];
      if (Math.abs(p0.y - p1.y) <= Math.abs(p0.x - p1.x)) {
        const sy = snapOrthogonalAxis((p0.y + p1.y) / 2, oy, devPx, scale);
        const span = snapOrthogonalSpan(p0.x, p1.x, ox, scale);
        return [
          { x: span.start, y: sy },
          { x: span.end, y: sy }
        ];
      } else {
        const sx = snapOrthogonalAxis((p0.x + p1.x) / 2, ox, devPx, scale);
        const span = snapOrthogonalSpan(p0.y, p1.y, oy, scale);
        return [
          { x: sx, y: span.start },
          { x: sx, y: span.end }
        ];
      }
    }

    return pts.map((p) => ({
      x: snapOrthogonalAxis(p.x, ox, devPx, scale),
      y: snapOrthogonalAxis(p.y, oy, devPx, scale)
    }));
  }

  return pts;
});

const svgPath = computed(() => {
  const pts = alignedPoints.value;
  if (!pts || pts.length === 0) return '';
  let d = `M ${pts[0].x} ${pts[0].y}`;
  for (let i = 1; i < pts.length; i++) {
    d += ` L ${pts[i].x} ${pts[i].y}`;
  }
  return d;
});

const isSingleTwoPointSegment = computed(
  () => isScreenOrthogonal.value && alignedPoints.value.length === 2 && normalizedRot90.value === 0
);
</script>

<template>
  <div class="w-full h-full relative overflow-visible select-none pointer-events-none">
    <svg 
      class="w-full h-full overflow-visible pointer-events-none"
      :viewBox="`0 0 ${Math.max(1, component.width)} ${Math.max(1, component.height)}`"
      preserveAspectRatio="none"
      shape-rendering="geometricPrecision"
    >
      <!-- Precise hit corridor on the actual polyline stroke only: must click the line entity to trigger selection -->
      <path
        :d="svgPath"
        fill="none"
        stroke="transparent"
        :stroke-width="Math.max(10, strokeWidth + 6)"
        stroke-linecap="round"
        stroke-linejoin="round"
        class="pointer-events-auto cursor-move"
      />

      <!-- Clean Polyline Path dynamically stretched to width and height -->
      <path
        :d="svgPath"
        fill="none"
        :stroke="strokeColor"
        :stroke-width="strokeWidth"
        :stroke-dasharray="isDashed ? '6 4' : (isDotted ? '2 3' : 'none')"
        :stroke-linecap="isScreenOrthogonal ? ((isSingleTwoPointSegment || isDashed || isDotted) ? 'butt' : 'square') : ((isDashed || isDotted) ? 'butt' : 'round')"
        :stroke-linejoin="isScreenOrthogonal ? 'miter' : 'round'"
        class="pointer-events-none"
      />

      <!-- 极细斜折线超低缩放清晰度兜底 -->
      <path
        v-if="showHairlineCore"
        :d="svgPath"
        fill="none"
        :stroke="strokeColor"
        :stroke-width="coreStrokeWidth"
        stroke-opacity="0.28"
        stroke-linecap="round"
        stroke-linejoin="round"
        class="pointer-events-none"
      />
    </svg>
  </div>
</template>
