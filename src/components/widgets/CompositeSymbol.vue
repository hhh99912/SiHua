<script setup lang="ts">
import { computed } from 'vue';
import { ScreenComponent, DatasetItem } from '../../types';
import {
  resolveDataPointValue,
  resolveComponentDisplayPointId,
  subscribeComponentPointReactive,
  scadaLiveTick
} from '../../utils/scadaResolver';
import { rawYxValues, rawYcValues } from '../../utils/scadaClient';
import WidgetRenderer from './WidgetRenderer.vue';

interface Props {
  component: ScreenComponent;
  datasets?: DatasetItem[];
  previewMode?: boolean;
  canvasScale?: number;
  previewZoom?: number;
  originX?: number;
  originY?: number;
  depth?: number;
}

const props = withDefaults(defineProps<Props>(), {
  previewMode: false,
  canvasScale: 1,
  previewZoom: 1,
  originX: 0,
  originY: 0,
  depth: 0
});

const emit = defineEmits<{
  (e: 'jump:screen', screenId: string): void;
}>();

const children = computed<ScreenComponent[]>(() => {
  if ((props.depth ?? 0) >= 8) {
    return [];
  }
  if (props.previewMode) {
    const _tick = scadaLiveTick.value;
    subscribeComponentPointReactive(props.component);
  }
  const { states, activeState, data, customProps } = props.component;
  
  if (states && states.length > 0) {
    // 1. Check live SCADA telemetry/teleSignal/teleControl verification binding if not static override
    const effective = resolveComponentDisplayPointId(props.component);
    const ptKey =
      data?.bindings?.value ||
      data?.bindings?.state ||
      data?.mapping?.stateKey ||
      data?.mapping?.statusKey ||
      data?.mapping?.valueKey ||
      (effective.pointId > 0 ? String(effective.pointId) : undefined);
    if ((ptKey || effective.pointId > 0) && data?.useStatic !== true) {
      let live: any = undefined;
      if (effective.pointId > 0) {
        if (effective.channelType === 'yx' && rawYxValues.has(effective.pointId)) {
          live = rawYxValues.get(effective.pointId);
        } else if (effective.channelType === 'yc' && rawYcValues.has(effective.pointId)) {
          live = rawYcValues.get(effective.pointId);
        } else if (rawYxValues.has(effective.pointId)) {
          live = rawYxValues.get(effective.pointId);
        } else if (rawYcValues.has(effective.pointId)) {
          live = rawYcValues.get(effective.pointId);
        }
      }
      if (live === undefined && ptKey) {
        live = resolveDataPointValue(props.datasets, data?.datasetId, ptKey, undefined);
      }
      if (live !== undefined) {
        const match = states.find(s => 
          String(s.matchValue ?? s.id) === String(live) ||
          String(s.id) === String(live) ||
          (s.stateValue !== undefined && String(s.stateValue) === String(live))
        );
        if (match && match.children) {
          return match.children;
        }
      }
    }

    // 2. Direct activeState (simulation test or editor selection)
    if (activeState !== undefined && activeState !== null) {
      const match = states.find(s => 
        String(s.id) === String(activeState) ||
        String(s.matchValue ?? s.id) === String(activeState) ||
        (s.stateValue !== undefined && String(s.stateValue) === String(activeState))
      );
      if (match && match.children) {
        return match.children;
      }
    }

    // 3. Static JSON payload value
    let staticVal: any = undefined;
    if (data?.staticData !== undefined && data?.staticData !== null) {
      if (typeof data.staticData === 'object' && !Array.isArray(data.staticData)) {
        staticVal = data.staticData.state !== undefined ? data.staticData.state : data.staticData.value;
      } else {
        staticVal = data.staticData;
      }
    }
    if (staticVal !== undefined) {
      const match = states.find(s => 
        String(s.matchValue ?? s.id) === String(staticVal) ||
        String(s.id) === String(staticVal) ||
        (s.stateValue !== undefined && String(s.stateValue) === String(staticVal))
      );
      if (match && match.children) {
        return match.children;
      }
    }

    // 4. CustomProps fallback
    const cpVal = customProps?.state ?? customProps?.value;
    if (cpVal !== undefined) {
      const match = states.find(s => 
        String(s.matchValue ?? s.id) === String(cpVal) ||
        String(s.id) === String(cpVal) ||
        (s.stateValue !== undefined && String(s.stateValue) === String(cpVal))
      );
      if (match && match.children) {
        return match.children;
      }
    }

    return states[0]?.children || [];
  }

  return props.component.children || props.component.customProps?.children || [];
});

// Calculate canonical base bounds of children
const baseBounds = computed(() => {
  const rawDefW = Number((props.component as any).defaultWidth);
  const rawDefH = Number((props.component as any).defaultHeight);
  const defW = Number.isFinite(rawDefW) ? rawDefW : 0;
  const defH = Number.isFinite(rawDefH) ? rawDefH : 0;
  const compW = Number.isFinite(Number(props.component.width)) ? Number(props.component.width) : 40;
  const compH = Number.isFinite(Number(props.component.height)) ? Number(props.component.height) : 80;
  if (children.value.length === 0) {
    return {
      width: Math.max(10, defW || compW),
      height: Math.max(10, defH || compH)
    };
  }
  let maxX = 0;
  let maxY = 0;
  for (const c of children.value) {
    if (!c || typeof c !== 'object') continue;
    const cx = Number.isFinite(Number(c.x)) ? Number(c.x) : 0;
    const cy = Number.isFinite(Number(c.y)) ? Number(c.y) : 0;
    const cw = Number.isFinite(Number(c.width)) ? Number(c.width) : 0;
    const ch = Number.isFinite(Number(c.height)) ? Number(c.height) : 0;
    maxX = Math.max(maxX, cx + cw);
    maxY = Math.max(maxY, cy + ch);
  }
  return {
    width: Math.max(10, Math.max(maxX, defW)),
    height: Math.max(10, Math.max(maxY, defH))
  };
});

// 几何比例自适应计算：将子零件坐标精准投影到当前组件尺寸，彻底摒弃 CSS transform scale
// 从根源消除拉伸变宽时竖线变粗、拉伸变窄时横线变粗的 2D 笔触非等比畸变！
const round2 = (n: number) => Math.round(n * 100) / 100;

const resolvedChildren = computed(() => {
  const compData = props.component.data;
  const rawCompW = Number(props.component.width);
  const rawCompH = Number(props.component.height);
  const compW = Math.max(2, Number.isFinite(rawCompW) ? rawCompW : 40);
  const compH = Math.max(2, Number.isFinite(rawCompH) ? rawCompH : 80);
  const baseW = Math.max(1, baseBounds.value.width);
  const baseH = Math.max(1, baseBounds.value.height);
  const rx = compW / baseW;
  const ry = compH / baseH;
  const uniformScale = Math.min(rx, ry);
  const isNonUniform = Math.abs(rx - ry) > 0.005;

  // Precompute true 1:1 circle bounds so adjacent lines stay flush with circle edges even during 1-axis stretching
  const circleAnchors: Array<{
    rawX: number;
    rawY: number;
    rawRight: number;
    rawBottom: number;
    cLeft: number;
    cTop: number;
    cRight: number;
    cBottom: number;
  }> = [];

  if (isNonUniform) {
    for (const c of children.value) {
      if (c.type !== 'draw-circle') continue;
      const cw = c.width ?? 10;
      const ch = c.height ?? 10;
      if (Math.abs(cw - ch) > 2) continue;
      const cx0 = c.x ?? 0;
      const cy0 = c.y ?? 0;
      const circleDia = Math.max(2, round2(Math.min(cw, ch) * uniformScale));
      const centerX = round2((cx0 + cw / 2) * rx);
      const centerY = round2((cy0 + ch / 2) * ry);
      const cLeft = round2(centerX - circleDia / 2);
      const cTop = round2(centerY - circleDia / 2);
      circleAnchors.push({
        rawX: cx0,
        rawY: cy0,
        rawRight: cx0 + cw,
        rawBottom: cy0 + ch,
        cLeft,
        cTop,
        cRight: round2(cLeft + circleDia),
        cBottom: round2(cTop + circleDia)
      });
    }
  }

  const parentHasBinding = Boolean(
    compData?.mapping?.pointId ||
    compData?.mapping?.yk_id ||
    compData?.mapping?.ykPointId ||
    compData?.mapping?.yx_id ||
    compData?.mapping?.yc_id ||
    compData?.mapping?.stateKey ||
    compData?.mapping?.statusKey ||
    compData?.mapping?.valueKey ||
    compData?.bindings?.state ||
    compData?.bindings?.value ||
    compData?.action?.pointId ||
    compData?.action?.yk_id
  );

  return children.value.map(child => {
    const hasChildData = Boolean(
      child.data?.datasetId ||
      child.data?.mapping?.pointId ||
      child.data?.bindings?.state ||
      child.data?.bindings?.value
    );
    const effectiveData = parentHasBinding
      ? compData
      : (hasChildData ? child.data : (compData?.datasetId ? compData : child.data));

    // 1. Proportional position and dimension mapping (preserve exact 0.01px symmetry & edge adjacency)
    const rawX = Number.isFinite(Number(child.x)) ? Number(child.x) : 0;
    const rawY = Number.isFinite(Number(child.y)) ? Number(child.y) : 0;
    const rawW = Number.isFinite(Number(child.width)) ? Number(child.width) : 10;
    const rawH = Number.isFinite(Number(child.height)) ? Number(child.height) : 10;

    let scaledX = round2(rawX * rx);
    let scaledY = round2(rawY * ry);
    let scaledW = Math.max(1, round2(rawW * rx));
    let scaledH = Math.max(1, round2(rawH * ry));

    // For circular elements (e.g. contact points in disconnectors), preserve 1:1 circle shape centered at mapped coordinate
    const isCircle = child.type === 'draw-circle';
    if (isCircle && Math.abs(rawW - rawH) <= 2) {
      const circleDia = Math.max(2, round2(Math.min(rawW, rawH) * uniformScale));
      const centerX = round2((rawX + rawW / 2) * rx);
      const centerY = round2((rawY + rawH / 2) * ry);
      scaledX = round2(centerX - circleDia / 2);
      scaledY = round2(centerY - circleDia / 2);
      scaledW = circleDia;
      scaledH = circleDia;
    } else if (
      isNonUniform &&
      circleAnchors.length > 0 &&
      (child.type === 'draw-line' || child.type === 'draw-arrow' || child.type === 'straight-line' || child.type === 'draw-polyline' || child.type === 'polyline')
    ) {
      const rawRight = rawX + rawW;
      const rawBottom = rawY + rawH;
      const tol = 4;
      let sLeft = scaledX;
      let sTop = scaledY;
      let sRight = round2(scaledX + scaledW);
      let sBottom = round2(scaledY + scaledH);

      for (const ca of circleAnchors) {
        if (rawBottom >= ca.rawY - tol && rawY <= ca.rawBottom + tol) {
          if (Math.abs(rawX - ca.rawRight) <= tol) {
            sLeft = round2(sLeft + (ca.cRight - ca.rawRight * rx));
          }
          if (Math.abs(rawRight - ca.rawLeft) <= tol) {
            sRight = round2(sRight + (ca.cLeft - ca.rawLeft * rx));
          }
        }
        if (rawRight >= ca.rawX - tol && rawX <= ca.rawRight + tol) {
          if (Math.abs(rawY - ca.rawBottom) <= tol) {
            sTop = round2(sTop + (ca.cBottom - ca.rawBottom * ry));
          }
          if (Math.abs(rawBottom - ca.rawTop) <= tol) {
            sBottom = round2(sBottom + (ca.cTop - ca.rawTop * ry));
          }
        }
      }

      scaledX = sLeft;
      scaledY = sTop;
      scaledW = Math.max(1, round2(sRight - sLeft));
      scaledH = Math.max(1, round2(sBottom - sTop));
    }

    // 2. 参照主流 SCADA/CAD 平台矢量规范：拉伸/缩小嵌入图元时保持设定线宽恒定（Non-scaling Stroke），
    //    避免原本画好的粗线条在缩入柜体或复合图元时被同比例压成极细丝；仅当封闭图元缩到极小时做防糊底保护
    const baseStrokeW = child.style?.strokeWidth !== undefined
      ? Math.max(0.5, Number(child.style.strokeWidth))
      : 2;
    const isLineChild =
      child.type === 'draw-line' ||
      child.type === 'draw-arrow' ||
      child.type === 'straight-line' ||
      child.type === 'draw-polyline' ||
      child.type === 'polyline';
    const childMinSpan = Math.min(scaledW, scaledH);
    const strokeW = isLineChild
      ? baseStrokeW
      : (childMinSpan < baseStrokeW * 1.4
          ? Math.max(1, round2(Math.min(baseStrokeW, childMinSpan * 0.45)))
          : baseStrokeW);

    // 3. Scale typography & corner radius proportionally using uniformScale to prevent glyph distortion and text clipping/overlap
    const nextStyle: Record<string, any> = {
      ...(child.style || {}),
      strokeWidth: strokeW
    };
    let nextCustomProps = child.customProps;

    const isLeaferText = child.type === 'draw-text' || child.type === 'metric-header';
    const isFloatMetric = child.type === 'metric-float';
    const isDigitalMetric = child.type === 'metric-counter' || child.type === 'metric-digital' || child.type === 'ind-counter';
    const isButton = child.type === 'ctrl-button';

    if (isLeaferText || isFloatMetric || isDigitalMetric || isButton) {
      const explicitFs = child.style?.fontSize ?? (isFloatMetric ? child.customProps?.fontSize : undefined);
      const hasExplicitFs = explicitFs !== undefined && Number(explicitFs) > 0;
      const baseFs = hasExplicitFs
        ? Number(explicitFs)
        : (isLeaferText ? 14 : isFloatMetric ? 25 : 0);

      if (baseFs > 0) {
        const scaledFs = Math.max(4, round2(baseFs * uniformScale));
        nextStyle.fontSize = scaledFs;
        if (isFloatMetric && child.customProps?.fontSize !== undefined) {
          nextCustomProps = { ...child.customProps, fontSize: scaledFs };
        }
      }
      if (child.style?.letterSpacing !== undefined && Number.isFinite(Number(child.style.letterSpacing))) {
        nextStyle.letterSpacing = round2(Number(child.style.letterSpacing) * uniformScale);
      }
    }

    if (child.style?.borderRadius !== undefined && Number.isFinite(Number(child.style.borderRadius))) {
      nextStyle.borderRadius = round2(Number(child.style.borderRadius) * uniformScale);
    }

    return {
      child,
      renderComp: {
        ...child,
        x: scaledX,
        y: scaledY,
        width: scaledW,
        height: scaledH,
        style: nextStyle,
        customProps: nextCustomProps,
        data: effectiveData
      }
    };
  });
});
</script>

<template>
  <div 
    class="w-full h-full relative overflow-visible select-none pointer-events-none"
    :style="{
      backgroundColor: (component.customProps?.hasBackground && component.style?.fill) ? component.style.fill : 'transparent',
      borderRadius: (component.style?.borderRadius || 0) + 'px'
    }"
  >
    <!-- Geometric Proportional Canvas: 采用原生布局坐标投影，零 CSS 缩放，全向线宽物理恒定一致 -->
    <div
      v-for="item in resolvedChildren"
      :key="item.child.id"
      class="absolute pointer-events-auto"
      :style="{
        left: `${item.renderComp.x}px`,
        top: `${item.renderComp.y}px`,
        width: `${item.renderComp.width}px`,
        height: `${item.renderComp.height}px`,
        transform: item.child.rotation ? `rotate(${item.child.rotation}deg)` : 'none',
        zIndex: item.child.zIndex || 1
      }"
    >
      <WidgetRenderer
        :component="item.renderComp"
        :datasets="datasets"
        :preview-mode="previewMode"
        :canvas-scale="canvasScale"
        :preview-zoom="previewZoom"
        :origin-x="(originX || 0) + item.renderComp.x"
        :origin-y="(originY || 0) + item.renderComp.y"
        :depth="(props.depth ?? 0) + 1"
        @jump:screen="emit('jump:screen', $event)"
      />
    </div>

    <!-- Fallback when no children are inside -->
    <div 
      v-if="children.length === 0" 
      class="w-full h-full border border-dashed border-cyan-500/40 rounded flex flex-col items-center justify-center p-2 text-center text-xs font-mono text-cyan-400 bg-cyan-950/20"
    >
      <span>{{ component.name }}</span>
      <span class="text-[10px] text-slate-500 mt-0.5">复合图元 (暂无子图元)</span>
    </div>
  </div>
</template>
