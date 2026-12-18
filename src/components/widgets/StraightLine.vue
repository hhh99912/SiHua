<script setup lang="ts">
import { computed } from 'vue';
import { ScreenComponent, DatasetItem } from '../../types';
import { getStraightLinePoints } from '../../utils/linePathUtils';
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

const startArrow = computed(() => style.value.startArrow || false);
const endArrow = computed(() => style.value.endArrow || props.component.type === 'draw-arrow');

const rawPoints = computed(() => getStraightLinePoints(props.component));

const isOrthogonal = computed(() => {
  const p = rawPoints.value;
  return Math.abs(p.y1 - p.y2) < 0.5 || Math.abs(p.x1 - p.x2) < 0.5;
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

// 仅当线条在屏幕坐标系中真正横平竖直（自身正交且旋转角度为 90° 倍数）时进行物理像素网格对齐
const isScreenOrthogonal = computed(() => {
  if (normalizedRot90.value === null) return false;
  return isOrthogonal.value;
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

// 统一线条视觉粗细：正交线锁定到精确整数物理像素，斜线保持同等粗细不随意过度放大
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

// 对齐后的局部端点坐标（正交短线/长线均精确对齐物理像素边界，彻底解决发暗、粗细不均）
const points = computed(() => {
  const p = rawPoints.value;
  if (!isScreenOrthogonal.value) return p;

  const scale = pixelScale.value;
  const devPx = orthoStrokeInfo.value.devicePx;
  const rot = normalizedRot90.value ?? 0;
  const w = Math.max(1, Number(props.component.width) || 1);
  const h = Math.max(1, Number(props.component.height) || 1);
  const ox = Number(props.originX) || 0;
  const oy = Number(props.originY) || 0;
  const snapEndpoints = !startArrow.value && !endArrow.value && !isDashed.value && !isDotted.value;

  const isLocalHoriz = Math.abs(p.y1 - p.y2) <= Math.abs(p.x1 - p.x2);

  if (rot === 0) {
    if (isLocalHoriz) {
      const avgY = (p.y1 + p.y2) / 2;
      const sy = snapOrthogonalAxis(avgY, oy, devPx, scale);
      if (snapEndpoints) {
        const span = snapOrthogonalSpan(p.x1, p.x2, ox, scale);
        return { x1: span.start, y1: sy, x2: span.end, y2: sy };
      }
      return { x1: p.x1, y1: sy, x2: p.x2, y2: sy };
    } else {
      const avgX = (p.x1 + p.x2) / 2;
      const sx = snapOrthogonalAxis(avgX, ox, devPx, scale);
      if (snapEndpoints) {
        const span = snapOrthogonalSpan(p.y1, p.y2, oy, scale);
        return { x1: sx, y1: span.start, x2: sx, y2: span.end };
      }
      return { x1: sx, y1: p.y1, x2: sx, y2: p.y2 };
    }
  }

  // 旋转 90/180/270 度：映射中心偏移到屏幕坐标系完成对齐后再逆映射回局部坐标
  if (rot === 180) {
    if (isLocalHoriz) {
      const avgY = (p.y1 + p.y2) / 2;
      const screenLocalY = h - avgY;
      const snappedScreenLocalY = snapOrthogonalAxis(screenLocalY, oy, devPx, scale);
      const sy = Math.round((h - snappedScreenLocalY) * 1000) / 1000;
      return { x1: p.x1, y1: sy, x2: p.x2, y2: sy };
    } else {
      const avgX = (p.x1 + p.x2) / 2;
      const screenLocalX = w - avgX;
      const snappedScreenLocalX = snapOrthogonalAxis(screenLocalX, ox, devPx, scale);
      const sx = Math.round((w - snappedScreenLocalX) * 1000) / 1000;
      return { x1: sx, y1: p.y1, x2: sx, y2: p.y2 };
    }
  }

  // 90° 或 270°：局部横线对应屏幕竖线，局部竖线对应屏幕横线
  if (isLocalHoriz) {
    const avgY = (p.y1 + p.y2) / 2;
    const effOx = rot === 90 ? ox + w / 2 + h / 2 : ox + w / 2 - h / 2;
    const screenLocalX = rot === 90 ? -avgY : avgY;
    const snappedScreenLocalX = snapOrthogonalAxis(screenLocalX, effOx, devPx, scale);
    const sy = Math.round((rot === 90 ? -snappedScreenLocalX : snappedScreenLocalX) * 1000) / 1000;
    return { x1: p.x1, y1: sy, x2: p.x2, y2: sy };
  } else {
    const avgX = (p.x1 + p.x2) / 2;
    const effOy = rot === 90 ? oy + h / 2 - w / 2 : oy + h / 2 + w / 2;
    const screenLocalY = rot === 90 ? avgX : -avgX;
    const snappedScreenLocalY = snapOrthogonalAxis(screenLocalY, effOy, devPx, scale);
    const sx = Math.round((rot === 90 ? snappedScreenLocalY : -snappedScreenLocalY) * 1000) / 1000;
    return { x1: sx, y1: p.y1, x2: sx, y2: p.y2 };
  }
});

// 直接在 SVG 主坐标系计算精准矢量箭头多边形并回缩线杆端点，彻底消除 SVG <marker> 缩放模糊与线帽穿刺
const lineGeometry = computed(() => {
  const { x1, y1, x2, y2 } = points.value;
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len = Math.hypot(dx, dy);

  if (len < 1 || (!startArrow.value && !endArrow.value)) {
    return {
      shaftX1: x1,
      shaftY1: y1,
      shaftX2: x2,
      shaftY2: y2,
      startPoly: '',
      endPoly: ''
    };
  }

  const ux = dx / len;
  const uy = dy / len;
  const nx = -uy;
  const ny = ux;

  const maxHead = len * (startArrow.value && endArrow.value ? 0.42 : 0.72);
  const headLen = Math.min(maxHead, Math.max(10, Math.min(26, strokeWidth.value * 3.4)));
  const headHalfW = headLen * 0.46;
  const notchLen = headLen * 0.74;

  const fmt = (n: number) => (Math.round(n * 100) / 100).toString();
  let shaftX1 = x1;
  let shaftY1 = y1;
  let shaftX2 = x2;
  let shaftY2 = y2;
  let startPoly = '';
  let endPoly = '';

  if (endArrow.value) {
    const tipX = x2;
    const tipY = y2;
    const baseLeftX = x2 - ux * headLen + nx * headHalfW;
    const baseLeftY = y2 - uy * headLen + ny * headHalfW;
    const notchX = x2 - ux * notchLen;
    const notchY = y2 - uy * notchLen;
    const baseRightX = x2 - ux * headLen - nx * headHalfW;
    const baseRightY = y2 - uy * headLen - ny * headHalfW;
    endPoly = `${fmt(tipX)},${fmt(tipY)} ${fmt(baseLeftX)},${fmt(baseLeftY)} ${fmt(notchX)},${fmt(notchY)} ${fmt(baseRightX)},${fmt(baseRightY)}`;
    shaftX2 = notchX;
    shaftY2 = notchY;
  }

  if (startArrow.value) {
    const tipX = x1;
    const tipY = y1;
    const baseLeftX = x1 + ux * headLen + nx * headHalfW;
    const baseLeftY = y1 + uy * headLen + ny * headHalfW;
    const notchX = x1 + ux * notchLen;
    const notchY = y1 + uy * notchLen;
    const baseRightX = x1 + ux * headLen - nx * headHalfW;
    const baseRightY = y1 + uy * headLen - ny * headHalfW;
    startPoly = `${fmt(tipX)},${fmt(tipY)} ${fmt(baseLeftX)},${fmt(baseLeftY)} ${fmt(notchX)},${fmt(notchY)} ${fmt(baseRightX)},${fmt(baseRightY)}`;
    shaftX1 = notchX;
    shaftY1 = notchY;
  }

  return {
    shaftX1,
    shaftY1,
    shaftX2,
    shaftY2,
    startPoly,
    endPoly
  };
});
</script>

<template>
  <div class="w-full h-full relative overflow-visible select-none pointer-events-none">
    <svg 
      class="w-full h-full overflow-visible pointer-events-none"
      :viewBox="`0 0 ${Math.max(1, component.width)} ${Math.max(1, component.height)}`"
      preserveAspectRatio="none"
      shape-rendering="geometricPrecision"
    >
      <!-- Precise invisible hit line for actual line entity only -->
      <line
        :x1="points.x1"
        :y1="points.y1"
        :x2="points.x2"
        :y2="points.y2"
        stroke="transparent"
        :stroke-width="Math.max(10, strokeWidth + 6)"
        stroke-linecap="round"
        class="pointer-events-auto cursor-move"
      />

      <!-- Clean SCADA Line dynamically stretched to component width & height -->
      <line
        :x1="lineGeometry.shaftX1"
        :y1="lineGeometry.shaftY1"
        :x2="lineGeometry.shaftX2"
        :y2="lineGeometry.shaftY2"
        :stroke="strokeColor"
        :stroke-width="strokeWidth"
        :stroke-dasharray="isDashed ? '6 4' : (isDotted ? '2 3' : 'none')"
        :stroke-linecap="(isScreenOrthogonal || startArrow || endArrow || isDashed || isDotted) ? 'butt' : 'round'"
        class="pointer-events-none"
      />

      <!-- 极细斜线超低缩放清晰度兜底，正常线宽不再双层叠加避免斜线比竖线更亮更粗 -->
      <line
        v-if="showHairlineCore"
        :x1="lineGeometry.shaftX1"
        :y1="lineGeometry.shaftY1"
        :x2="lineGeometry.shaftX2"
        :y2="lineGeometry.shaftY2"
        :stroke="strokeColor"
        :stroke-width="coreStrokeWidth"
        stroke-opacity="0.28"
        :stroke-linecap="(startArrow || endArrow) ? 'butt' : 'round'"
        class="pointer-events-none"
      />

      <!-- Direct Vector Arrowheads (无 <marker> 光栅降采样模糊) -->
      <polygon
        v-if="lineGeometry.endPoly"
        :points="lineGeometry.endPoly"
        :fill="strokeColor"
        stroke-linejoin="miter"
        class="pointer-events-none"
      />
      <polygon
        v-if="lineGeometry.startPoly"
        :points="lineGeometry.startPoly"
        :fill="strokeColor"
        stroke-linejoin="miter"
        class="pointer-events-none"
      />
    </svg>
  </div>
</template>
