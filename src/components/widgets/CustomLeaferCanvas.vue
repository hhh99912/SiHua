<script setup lang="ts">
import { computed } from 'vue';
import { ScreenComponent } from '../../types';
import {
  getPixelScale,
  getAlignedOrthogonalStroke,
  snapOrthogonalAxis
} from '../../utils/pixelAlign';

interface Props {
  component: ScreenComponent;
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

const type = computed(() => props.component.type || 'draw-rect');
const width = computed(() => Math.max(1, Number(props.component.width) || 100));
const height = computed(() => Math.max(1, Number(props.component.height) || 100));
const style = computed(() => props.component.style || {});

const effectiveZoom = computed(() => {
  const c = Number(props.canvasScale);
  const p = Number(props.previewZoom);
  const z = Number.isFinite(c) && Math.abs(c - 1) > 0.002
    ? c
    : (props.previewMode && Number.isFinite(p) && p > 0 ? p : c);
  return Number.isFinite(z) && z > 0 ? z : 1;
});
const pixelScale = computed(() => getPixelScale(effectiveZoom.value));

const stroke = computed(() => style.value.stroke || '#00f2ff');
const strokeWidth = computed(() => style.value.strokeWidth !== undefined ? Number(style.value.strokeWidth) : 2);
const fill = computed(() => style.value.fill || '#00f2ff');
const fillOpacity = computed(() => {
  if (style.value.fillOpacity !== undefined) return Math.max(0, Math.min(1, Number(style.value.fillOpacity)));
  if (style.value.bgOpacity !== undefined) return Math.max(0, Math.min(1, Number(style.value.bgOpacity)));
  return 1;
});
const borderRadius = computed(() => style.value.borderRadius ?? 6);
const gradientId = computed(() => `custom-grad-${String(props.component.id || 'default').replace(/[^a-zA-Z0-9_-]/g, '_')}`);

const hasVisibleStroke = computed(() => {
  const s = String(stroke.value || '').trim().toLowerCase();
  return strokeWidth.value > 0 && s !== '' && s !== 'transparent' && s !== 'none';
});

const rectGeom = computed(() => {
  const w = width.value;
  const h = height.value;
  const isRoundedType = type.value === 'draw-rounded-rect';
  const rawR = isRoundedType
    ? Math.max(0, Number(style.value.borderRadius ?? 8) || 0)
    : Math.max(0, Number(style.value.borderRadius ?? 0) || 0);

  if (!hasVisibleStroke.value) {
    const r = Math.min(rawR, w / 2, h / 2);
    return { x: 0, y: 0, w, h, rx: r, sw: 0 };
  }

  const scale = pixelScale.value;
  const { devicePx, svgStrokeWidth } = getAlignedOrthogonalStroke(strokeWidth.value, scale);
  const half = svgStrokeWidth / 2;
  const rotNorm = Math.abs(Number(props.component.rotation || 0)) % 360;
  const isUnrotated = rotNorm <= 0.5 || Math.abs(rotNorm - 360) <= 0.5;

  let x = half;
  let y = half;
  let right = Math.max(half + 0.5, w - half);
  let bottom = Math.max(half + 0.5, h - half);

  if (isUnrotated) {
    const ox = Number(props.originX) || 0;
    const oy = Number(props.originY) || 0;
    x = snapOrthogonalAxis(half, ox, devicePx, scale);
    y = snapOrthogonalAxis(half, oy, devicePx, scale);
    right = snapOrthogonalAxis(Math.max(half, w - half), ox, devicePx, scale);
    bottom = snapOrthogonalAxis(Math.max(half, h - half), oy, devicePx, scale);
  }

  const rw = Math.max(0.5, Math.round((right - x) * 1000) / 1000);
  const rh = Math.max(0.5, Math.round((bottom - y) * 1000) / 1000);
  const r = Math.min(rawR, rw / 2, rh / 2);

  return { x, y, w: rw, h: rh, rx: r, sw: svgStrokeWidth };
});

const applyColorOpacity = (color: string, op: number): string => {
  if (!color || color === 'transparent' || color === 'none') return 'transparent';
  if (op <= 0) return 'transparent';
  if (op >= 1) return color;
  const c = color.trim();
  if (c.startsWith('#')) {
    let hex = c.slice(1);
    if (hex.length === 3) hex = hex.split('').map(ch => ch + ch).join('');
    if (hex.length === 6) {
      const r = parseInt(hex.substring(0, 2), 16);
      const g = parseInt(hex.substring(2, 4), 16);
      const b = parseInt(hex.substring(4, 6), 16);
      return `rgba(${r}, ${g}, ${b}, ${op.toFixed(2)})`;
    }
  }
  const rgbMatch = c.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
  if (rgbMatch) {
    return `rgba(${rgbMatch[1]}, ${rgbMatch[2]}, ${rgbMatch[3]}, ${op.toFixed(2)})`;
  }
  return c;
};

// Accurate background color with custom fillOpacity (0 to 1.0)
const effectiveBgColor = computed(() => {
  return applyColorOpacity(fill.value, fillOpacity.value);
});

// Dash array mapping
const strokeDasharray = computed(() => {
  if (style.value.lineStyle === 'dashed') return '6 4';
  if (style.value.lineStyle === 'dotted') return '2 3';
  if (style.value.strokeDash && style.value.strokeDash.length > 0) return style.value.strokeDash.join(' ');
  return undefined;
});

// 3. Static Text & Industrial Placard Properties
const isTextType = computed(() => type.value === 'draw-text' || type.value === 'metric-header');

const displayText = computed(() => {
  if (style.value.text !== undefined && style.value.text !== '') return String(style.value.text);
  if (props.component.customProps?.text !== undefined && props.component.customProps.text !== '') return String(props.component.customProps.text);
  if (props.component.customProps?.title) return String(props.component.customProps.title);
  return props.component.name || '文本标签';
});

const textColor = computed(() => {
  return style.value.textColor || style.value.color || style.value.stroke || '#00f2ff';
});

const textFontSize = computed(() => {
  if (style.value.fontSize !== undefined && Number(style.value.fontSize) > 0) {
    return Number(style.value.fontSize);
  }
  return 14;
});

const textFontWeight = computed(() => {
  const w = style.value.fontWeight;
  if (!w) return 'normal';
  if (w === 'bold' || w === '700' || w === 700) return '700';
  if (w === 'normal' || w === '400' || w === 400) return 'normal';
  return String(w);
});

const textFontFamily = computed(() => {
  return style.value.fontFamily || "var(--scada-font-family), 'WenQuanYi Zen Hei', 'WenQuanYi Micro Hei', 'SimSun', 'Noto Sans CJK SC', 'Microsoft YaHei', sans-serif";
});

const textAlign = computed(() => {
  return style.value.textAlign || 'center';
});

const textVerticalAlign = computed(() => {
  return style.value.verticalAlign || 'center';
});

const textJustifyContent = computed(() => {
  const a = textAlign.value;
  if (a === 'left') return 'flex-start';
  if (a === 'right') return 'flex-end';
  if (a === 'justify') return 'space-between';
  return 'center';
});

const textItemsAlign = computed(() => {
  const v = textVerticalAlign.value;
  if (v === 'top') return 'flex-start';
  if (v === 'bottom') return 'flex-end';
  return 'center';
});

const textBgColor = computed(() => {
  const bg = style.value.fill || style.value.bgColor;
  if (!bg || bg === 'transparent') return 'transparent';
  return bg;
});

const textBgOpacity = computed(() => {
  if (style.value.fillOpacity !== undefined) return Math.max(0, Math.min(1, Number(style.value.fillOpacity)));
  if (style.value.bgOpacity !== undefined) return Math.max(0, Math.min(1, Number(style.value.bgOpacity)));
  return 1;
});

const effectiveTextBgColor = computed(() => {
  return applyColorOpacity(textBgColor.value, textBgOpacity.value);
});

const textLetterSpacing = computed(() => {
  return style.value.letterSpacing !== undefined ? `${style.value.letterSpacing}px` : 'normal';
});

const textPadX = computed(() => (width.value < 28 ? 0 : (width.value < 40 ? 1 : 2)));
const textPadY = computed(() => (height.value < 22 ? 0 : (height.value < 30 ? 1 : 2)));

const textLineHeight = computed(() => {
  if (style.value.lineHeight) return style.value.lineHeight;
  return height.value < textFontSize.value * 1.4 ? 1.05 : 1.3;
});

// Helper calculations only when non-rectangular vector shape is active
const pad = computed(() => Math.max(1, Math.ceil(strokeWidth.value / 2)));
const innerW = computed(() => Math.max(1, width.value - pad.value * 2));
const innerH = computed(() => Math.max(1, height.value - pad.value * 2));

// Helper to compute polygon points for regular N-gon
const getRegularPolygonPoints = (sides: number) => {
  const w = width.value;
  const h = height.value;
  const p = pad.value;
  const cx = w / 2;
  const cy = h / 2;
  const rx = (w - p * 2) / 2;
  const ry = (h - p * 2) / 2;
  const pts: string[] = [];
  for (let i = 0; i < sides; i++) {
    const angle = -Math.PI / 2 + (i * 2 * Math.PI) / sides;
    const x = cx + rx * Math.cos(angle);
    const y = cy + ry * Math.sin(angle);
    pts.push(`${x.toFixed(2)},${y.toFixed(2)}`);
  }
  return pts.join(' ');
};

// Helper to compute N-pointed star points
const getStarPoints = (pointsCount: number, innerRatio: number) => {
  const w = width.value;
  const h = height.value;
  const p = pad.value;
  const cx = w / 2;
  const cy = h / 2;
  const rxOuter = (w - p * 2) / 2;
  const ryOuter = (h - p * 2) / 2;
  const rxInner = rxOuter * innerRatio;
  const ryInner = ryOuter * innerRatio;
  const pts: string[] = [];
  const total = pointsCount * 2;
  
  for (let i = 0; i < total; i++) {
    const angle = -Math.PI / 2 + (i * Math.PI) / pointsCount;
    const isOuter = i % 2 === 0;
    const rx = isOuter ? rxOuter : rxInner;
    const ry = isOuter ? ryOuter : ryInner;
    const x = cx + rx * Math.cos(angle);
    const y = cy + ry * Math.sin(angle);
    pts.push(`${x.toFixed(2)},${y.toFixed(2)}`);
  }
  return pts.join(' ');
};

// On-demand path string calculation for specific complex shapes
const shapePath = computed(() => {
  const t = type.value;
  const w = width.value;
  const h = height.value;
  const p = pad.value;
  const iw = innerW.value;
  const ih = innerH.value;

  if (t === 'draw-trapezoid') {
    const trapTopMargin = iw * 0.22;
    return `M ${p + trapTopMargin} ${p} L ${w - p - trapTopMargin} ${p} L ${w - p} ${h - p} L ${p} ${h - p} Z`;
  }
  if (t === 'draw-parallelogram') {
    const paraSkew = iw * 0.25;
    return `M ${p + paraSkew} ${p} L ${w - p} ${p} L ${w - p - paraSkew} ${h - p} L ${p} ${h - p} Z`;
  }
  if (t === 'draw-cross') {
    const x1 = p + iw * 0.33;
    const x2 = p + iw * 0.67;
    const y1 = p + ih * 0.33;
    const y2 = p + ih * 0.67;
    return `M ${x1} ${p} L ${x2} ${p} L ${x2} ${y1} L ${w - p} ${y1} L ${w - p} ${y2} L ${x2} ${y2} L ${x2} ${h - p} L ${x1} ${h - p} L ${x1} ${y2} L ${p} ${y2} L ${p} ${y1} L ${x1} ${y1} Z`;
  }
  if (t === 'draw-heart') {
    return `M ${w / 2} ${h - p - ih * 0.1} C ${p} ${h * 0.6} ${p} ${p + ih * 0.2} ${w / 2 - iw * 0.15} ${p} C ${w / 2} ${p} ${w / 2} ${p + ih * 0.25} ${w / 2} ${p + ih * 0.25} C ${w / 2} ${p + ih * 0.25} ${w / 2} ${p} ${w / 2 + iw * 0.15} ${p} C ${w - p} ${p + ih * 0.2} ${w - p} ${h * 0.6} ${w / 2} ${h - p - ih * 0.1} Z`;
  }
  if (t === 'draw-bubble') {
    const bubbleTailW = Math.min(24, iw * 0.2);
    const bubbleTailH = Math.min(16, ih * 0.2);
    const bR = Math.min(borderRadius.value, (ih - bubbleTailH) / 2);
    return `M ${p + bR} ${p} L ${w - p - bR} ${p} Q ${w - p} ${p} ${w - p} ${p + bR} L ${w - p} ${h - p - bubbleTailH - bR} Q ${w - p} ${h - p - bubbleTailH} ${w - p - bR} ${h - p - bubbleTailH} L ${p + iw * 0.4 + bubbleTailW} ${h - p - bubbleTailH} L ${p + iw * 0.3} ${h - p} L ${p + iw * 0.4} ${h - p - bubbleTailH} L ${p + bR} ${h - p - bubbleTailH} Q ${p} ${h - p - bubbleTailH} ${p} ${h - p - bubbleTailH - bR} L ${p} ${p + bR} Q ${p} ${p} ${p + bR} ${p} Z`;
  }
  if (t === 'draw-sector') {
    return `M ${p} ${h - p} L ${w - p} ${h - p} A ${iw} ${ih} 0 0 0 ${p} ${p} Z`;
  }
  if (t === 'draw-arc') {
    return `M ${p} ${h - p} Q ${w / 2} ${p} ${w - p} ${h - p}`;
  }
  if (t === 'draw-double-arrow') {
    const arrowHead = Math.min(24, iw * 0.25, ih * 0.4);
    const arrowStemH = Math.max(4, ih * 0.3);
    const midY = h / 2;
    return `M ${p} ${midY} L ${p + arrowHead} ${midY - arrowHead} L ${p + arrowHead} ${midY - arrowStemH / 2} L ${w - p - arrowHead} ${midY - arrowStemH / 2} L ${w - p - arrowHead} ${midY - arrowHead} L ${w - p} ${midY} L ${w - p - arrowHead} ${midY + arrowHead} L ${w - p - arrowHead} ${midY + arrowStemH / 2} L ${p + arrowHead} ${midY + arrowStemH / 2} L ${p + arrowHead} ${midY + arrowHead} Z`;
  }
  if (t === 'draw-arrow') {
    const arrowHead = Math.min(24, iw * 0.25, ih * 0.4);
    const arrowStemH = Math.max(4, ih * 0.3);
    const midY = h / 2;
    return `M ${p} ${midY - arrowStemH / 2} L ${w - p - arrowHead} ${midY - arrowStemH / 2} L ${w - p - arrowHead} ${midY - arrowHead} L ${w - p} ${midY} L ${w - p - arrowHead} ${midY + arrowHead} L ${w - p - arrowHead} ${midY + arrowStemH / 2} L ${p} ${midY + arrowStemH / 2} Z`;
  }
  if (t === 'draw-elbow') {
    const elbowThick = Math.min(28, Math.min(iw, ih) * 0.35);
    return `M ${p} ${p + elbowThick} L ${w - p - elbowThick} ${p + elbowThick} L ${w - p - elbowThick} ${h - p} L ${w - p} ${h - p} L ${w - p} ${p} L ${p} ${p} Z`;
  }
  return '';
});

// Cube 3D Paths
const cubePaths = computed(() => {
  if (type.value !== 'draw-cube') return null;
  const w = width.value;
  const h = height.value;
  const p = pad.value;
  const ih = innerH.value;
  const cubeTopH = ih * 0.3;
  const cubeMidX = w / 2;
  return {
    top: `M ${cubeMidX} ${p} L ${w - p} ${p + cubeTopH * 0.6} L ${cubeMidX} ${p + cubeTopH * 1.2} L ${p} ${p + cubeTopH * 0.6} Z`,
    left: `M ${p} ${p + cubeTopH * 0.6} L ${cubeMidX} ${p + cubeTopH * 1.2} L ${cubeMidX} ${h - p} L ${p} ${h - p - cubeTopH * 0.6} Z`,
    right: `M ${cubeMidX} ${p + cubeTopH * 1.2} L ${w - p} ${p + cubeTopH * 0.6} L ${w - p} ${h - p - cubeTopH * 0.6} L ${cubeMidX} ${h - p} Z`
  };
});

// Cylinder 3D Paths
const cylPaths = computed(() => {
  if (type.value !== 'draw-cylinder') return null;
  const w = width.value;
  const h = height.value;
  const p = pad.value;
  const iw = innerW.value;
  const ih = innerH.value;
  const cylCapH = Math.min(30, ih * 0.22);
  return {
    top: `M ${p} ${p + cylCapH / 2} A ${iw / 2} ${cylCapH / 2} 0 1 0 ${w - p} ${p + cylCapH / 2} A ${iw / 2} ${cylCapH / 2} 0 1 0 ${p} ${p + cylCapH / 2}`,
    body: `M ${p} ${p + cylCapH / 2} L ${p} ${h - p - cylCapH / 2} A ${iw / 2} ${cylCapH / 2} 0 0 0 ${w - p} ${h - p - cylCapH / 2} L ${w - p} ${p + cylCapH / 2} Z`
  };
});
</script>

<template>
  <div 
    class="w-full h-full relative select-none flex items-center justify-center pointer-events-none"
    :class="{ 'overflow-hidden': isTextType, 'overflow-visible': !isTextType }"
    :style="{ 
      contain: isTextType ? 'layout style' : 'none'
    }"
  >
    <!-- 1. Static Text (Zero SVG clipping, subpixel crisp typography, flex layout, background) -->
    <div
      v-if="isTextType"
      class="w-full h-full box-border flex select-none pointer-events-none"
      :style="{
        backgroundColor: effectiveTextBgColor,
        border: 'none',
        boxSizing: 'border-box',
        justifyContent: textJustifyContent,
        alignItems: textItemsAlign,
        paddingLeft: `${textPadX}px`,
        paddingRight: `${textPadX}px`,
        paddingTop: `${textPadY}px`,
        paddingBottom: `${textPadY}px`,
        color: textColor,
        fontSize: `${textFontSize}px`,
        fontWeight: textFontWeight,
        fontFamily: textFontFamily,
        letterSpacing: textLetterSpacing,
        lineHeight: textLineHeight,
        textDecoration: style.textDecoration || 'none',
        fontStyle: style.fontStyle || 'normal',
        textShadow: style.textShadow || 'none',
        whiteSpace: style.whiteSpace || 'pre-wrap',
        wordBreak: 'break-word',
        overflow: 'hidden'
      }"
    >
      <span
        class="inline-block max-w-full"
        :style="{
          textAlign: textAlign,
          width: (textAlign === 'justify' || textAlign === 'center') ? '100%' : 'auto'
        }"
      >
        {{ displayText }}
      </span>
    </div>

    <!-- 2. VECTOR PATHS (SVG Unified Rendering: Rect/Square/RoundedRect 与直线共享同款物理像素对齐光栅管线，杜绝缩放边框发细差异) -->
    <svg 
      v-else
      class="w-full h-full overflow-visible"
      :viewBox="`0 0 ${width} ${height}`"
      preserveAspectRatio="none"
      shape-rendering="geometricPrecision"
      text-rendering="geometricPrecision"
    >
      <defs v-if="style.gradient">
        <!-- Linear gradient if enabled -->
        <linearGradient 
          :id="gradientId" 
          :x1="style.gradient.type === 'linear' ? '0%' : '50%'" 
          :y1="style.gradient.type === 'linear' ? '0%' : '50%'" 
          :x2="style.gradient.type === 'linear' ? '100%' : '100%'" 
          :y2="style.gradient.type === 'linear' ? '0%' : '100%'"
        >
          <stop 
            v-for="(gColor, idx) in (style.gradient.colors || [style.gradient.from || '#00f2ff', style.gradient.to || '#0284c7'])" 
            :key="idx" 
            :offset="`${(idx / (Math.max(1, (style.gradient.colors?.length || 2) - 1))) * 100}%`" 
            :stop-color="gColor" 
          />
        </linearGradient>
      </defs>

      <!-- 1 & 2. Rectangle, Square & Rounded Rectangle (像素对齐 SVG 描边，与导线段完全一致) -->
      <rect
        v-if="type === 'draw-rect' || type === 'draw-square' || type === 'draw-rounded-rect'"
        :x="rectGeom.x"
        :y="rectGeom.y"
        :width="rectGeom.w"
        :height="rectGeom.h"
        :rx="rectGeom.rx"
        :ry="rectGeom.rx"
        :fill="style.gradient ? `url(#${gradientId})` : fill"
        :fill-opacity="fillOpacity"
        :stroke="hasVisibleStroke ? stroke : 'none'"
        :stroke-width="rectGeom.sw"
        :stroke-dasharray="hasVisibleStroke ? strokeDasharray : undefined"
      />

      <!-- 3. Circle (支持1:1正圆与自由拉伸椭圆) -->
      <ellipse
        v-else-if="type === 'draw-circle'"
        :cx="width / 2"
        :cy="height / 2"
        :rx="innerW / 2"
        :ry="innerH / 2"
        :fill="style.gradient ? `url(#${gradientId})` : fill"
        :fill-opacity="fillOpacity"
        :stroke="stroke"
        :stroke-width="strokeWidth"
        :stroke-dasharray="strokeDasharray"
      />

      <!-- 3.1 Ellipse (椭圆) -->
      <ellipse
        v-else-if="type === 'draw-ellipse'"
        :cx="width / 2"
        :cy="height / 2"
        :rx="innerW / 2"
        :ry="innerH / 2"
        :fill="style.gradient ? `url(#${gradientId})` : fill"
        :fill-opacity="fillOpacity"
        :stroke="stroke"
        :stroke-width="strokeWidth"
        :stroke-dasharray="strokeDasharray"
      />

      <!-- 4. Triangle (向上三角形) -->
      <polygon
        v-else-if="type === 'draw-triangle'"
        :points="`${width / 2},${pad} ${width - pad},${height - pad} ${pad},${height - pad}`"
        :fill="fill"
        :fill-opacity="fillOpacity"
        :stroke="stroke"
        :stroke-width="strokeWidth"
        :stroke-dasharray="strokeDasharray"
      />

      <!-- 5. Triangle Down (倒三角形) -->
      <polygon
        v-else-if="type === 'draw-triangle-down'"
        :points="`${pad},${pad} ${width - pad},${pad} ${width / 2},${height - pad}`"
        :fill="fill"
        :fill-opacity="fillOpacity"
        :stroke="stroke"
        :stroke-width="strokeWidth"
        :stroke-dasharray="strokeDasharray"
      />

      <!-- 6. Triangle Right (向右三角形) -->
      <polygon
        v-else-if="type === 'draw-triangle-right'"
        :points="`${pad},${pad} ${width - pad},${height / 2} ${pad},${height - pad}`"
        :fill="fill"
        :fill-opacity="fillOpacity"
        :stroke="stroke"
        :stroke-width="strokeWidth"
        :stroke-dasharray="strokeDasharray"
      />

      <!-- 7. Diamond (菱形) -->
      <polygon
        v-else-if="type === 'draw-diamond'"
        :points="`${width / 2},${pad} ${width - pad},${height / 2} ${width / 2},${height - pad} ${pad},${height / 2}`"
        :fill="fill"
        :fill-opacity="fillOpacity"
        :stroke="stroke"
        :stroke-width="strokeWidth"
        :stroke-dasharray="strokeDasharray"
      />

      <!-- 8. Pentagon (正五边形) -->
      <polygon
        v-else-if="type === 'draw-pentagon'"
        :points="getRegularPolygonPoints(5)"
        :fill="fill"
        :fill-opacity="fillOpacity"
        :stroke="stroke"
        :stroke-width="strokeWidth"
        :stroke-dasharray="strokeDasharray"
      />

      <!-- 9. Hexagon (正六边形 / 蜂窝) -->
      <polygon
        v-else-if="type === 'draw-hexagon' || type === 'draw-polygon'"
        :points="getRegularPolygonPoints(6)"
        :fill="fill"
        :fill-opacity="fillOpacity"
        :stroke="stroke"
        :stroke-width="strokeWidth"
        :stroke-dasharray="strokeDasharray"
      />

      <!-- 10. Octagon (正八边形) -->
      <polygon
        v-else-if="type === 'draw-octagon'"
        :points="getRegularPolygonPoints(8)"
        :fill="fill"
        :fill-opacity="fillOpacity"
        :stroke="stroke"
        :stroke-width="strokeWidth"
        :stroke-dasharray="strokeDasharray"
      />

      <!-- 11. Five-pointed Star (五角星) -->
      <polygon
        v-else-if="type === 'draw-star'"
        :points="getStarPoints(5, 0.42)"
        :fill="fill"
        :fill-opacity="fillOpacity"
        :stroke="stroke"
        :stroke-width="strokeWidth"
        :stroke-dasharray="strokeDasharray"
      />

      <!-- 12. Four-pointed Star (四角芒星) -->
      <polygon
        v-else-if="type === 'draw-star4'"
        :points="getStarPoints(4, 0.35)"
        :fill="fill"
        :fill-opacity="fillOpacity"
        :stroke="stroke"
        :stroke-width="strokeWidth"
        :stroke-dasharray="strokeDasharray"
      />

      <!-- 13. Ring / Donut (同心圆环) -->
      <g v-else-if="type === 'draw-ring'">
        <ellipse
          :cx="width / 2"
          :cy="height / 2"
          :rx="innerW / 2"
          :ry="innerH / 2"
          fill="none"
          :stroke="stroke"
          :stroke-width="strokeWidth * 1.5"
          :stroke-dasharray="strokeDasharray"
        />
        <ellipse
          :cx="width / 2"
          :cy="height / 2"
          :rx="innerW * 0.32"
          :ry="innerH * 0.32"
          :fill="fill"
          :fill-opacity="fillOpacity"
          :stroke="stroke"
          :stroke-width="strokeWidth"
        />
      </g>

      <!-- 14. 3D Cube (等轴立方体) -->
      <g v-else-if="type === 'draw-cube' && cubePaths">
        <path :d="cubePaths.top" :fill="fill" :fill-opacity="Math.min(1, fillOpacity + 0.25)" :stroke="stroke" :stroke-width="strokeWidth" />
        <path :d="cubePaths.left" :fill="fill" :fill-opacity="fillOpacity" :stroke="stroke" :stroke-width="strokeWidth" />
        <path :d="cubePaths.right" :fill="fill" :fill-opacity="Math.max(0.05, fillOpacity - 0.1)" :stroke="stroke" :stroke-width="strokeWidth" />
      </g>

      <!-- 15. Cylinder (圆柱体) -->
      <g v-else-if="type === 'draw-cylinder' && cylPaths">
        <path :d="cylPaths.body" :fill="fill" :fill-opacity="fillOpacity" :stroke="stroke" :stroke-width="strokeWidth" />
        <path :d="cylPaths.top" :fill="fill" :fill-opacity="Math.min(1, fillOpacity + 0.2)" :stroke="stroke" :stroke-width="strokeWidth" />
      </g>

      <!-- 16. Generic Calculated SVG Shape Path -->
      <path
        v-else-if="shapePath"
        :d="shapePath"
        :fill="type === 'draw-arc' ? 'none' : fill"
        :fill-opacity="fillOpacity"
        :stroke="stroke"
        :stroke-width="strokeWidth"
        :stroke-dasharray="strokeDasharray"
        :stroke-linecap="type === 'draw-arc' ? 'round' : 'butt'"
      />

      <!-- 18. Custom Pen Path / SVG Icon -->
      <path
        v-else
        :d="style.customSvgPath || `M 10 10 L ${width - 10} 10 L ${width - 10} ${height - 10} L 10 ${height - 10} Z`"
        :fill="fill"
        :fill-opacity="fillOpacity"
        :stroke="stroke"
        :stroke-width="strokeWidth"
        :stroke-dasharray="strokeDasharray"
      />
    </svg>
  </div>
</template>
