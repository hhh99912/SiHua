<script setup lang="ts">
import { computed } from 'vue';
import { ScreenComponent, DatasetItem } from '../../types';
import EChartWidget from './EChartWidget.vue';
import RealtimeChartWidget from './RealtimeChartWidget.vue';
import FluidTank from './FluidTank.vue';
import PipeFlow from './PipeFlow.vue';
import DigitalCounter from './DigitalCounter.vue';
import FloatMetric from './FloatMetric.vue';
import DataTableWidget from './DataTableWidget.vue';
import CustomSvgWidget from './CustomSvgWidget.vue';
import CustomHtmlWidget from './CustomHtmlWidget.vue';
import StatusMatrix from './StatusMatrix.vue';
import CyberBorder from './CyberBorder.vue';
import CustomLeaferCanvas from './CustomLeaferCanvas.vue';
import ElectricalBreaker from './ElectricalBreaker.vue';
import ElectricalHandcart from './ElectricalHandcart.vue';
import ElectricalDisconnector from './ElectricalDisconnector.vue';
import ElectricalTransformer from './ElectricalTransformer.vue';
import ElectricalSensor from './ElectricalSensor.vue';
import ElectricalBusbar from './ElectricalBusbar.vue';
import ControlButton from './ControlButton.vue';
import StraightLine from './StraightLine.vue';
import PolyLine from './PolyLine.vue';
import StatusIndicator from './StatusIndicator.vue';
import CompositeSymbol from './CompositeSymbol.vue';
import TimeClockWidget from './TimeClockWidget.vue';
import MediaImageWidget from './MediaImageWidget.vue';
import { isLineComponent } from '../../utils/linePathUtils';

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

const compType = computed(() => props.component?.type || '');
const compCategory = computed(() => props.component?.category || '');
const isComposite = computed(() => props.component?.type === 'composite-symbol' || Boolean(props.component?.children?.length) || Boolean(props.component?.states?.length));
const isLineType = computed(() => isLineComponent(compType.value));
const isVectorShape = computed(() => {
  const t = compType.value;
  return t.startsWith('draw-') || compCategory.value === 'basic' || compCategory.value === 'drawing';
});

const compOpacity = computed(() => {
  const raw = props.component?.style?.opacity ?? props.component?.customProps?.opacity;
  if (raw === undefined || raw === null || raw === '') return 1;
  const n = Number(raw);
  return Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : 1;
});

const shouldOverflowVisible = computed(() => {
  const t = compType.value;
  const cat = compCategory.value;
  // All vectors, lines, composite symbols, electrical components, buttons and indicators should not clip strokes
  if (isLineType.value || isVectorShape.value || isComposite.value) return true;
  if (cat === 'electrical' || t.startsWith('elec-')) return true;
  if (cat === 'buttons' || t === 'ctrl-button' || t === 'ctrl-indicator') return true;
  if (cat === 'gb-standard' || cat === 'status' || cat === 'decoration') return true;
  return false;
});
</script>

<template>
  <div 
    v-if="component" 
    class="w-full h-full relative pointer-events-none"
    :class="{ 'overflow-visible': shouldOverflowVisible, 'overflow-hidden': !shouldOverflowVisible }"
    :style="{ opacity: compOpacity }"
  >
    <!-- 1. Float Metric Fast Route (Most Common SCADA Component - 400+ points fast-path) -->
    <FloatMetric 
      v-if="compType === 'metric-float'"
      :component="component"
      :datasets="datasets"
      :preview-mode="previewMode"
    />

    <!-- 2. Composite & Grouped SCADA Custom Symbol -->
    <CompositeSymbol
      v-else-if="isComposite"
      :component="component"
      :datasets="datasets"
      :preview-mode="previewMode"
      :canvas-scale="canvasScale"
      :preview-zoom="previewZoom"
      :origin-x="originX"
      :origin-y="originY"
      :depth="depth"
      @jump:screen="emit('jump:screen', $event)"
      class="pointer-events-auto"
    />

    <!-- 3. Control Button -->
    <ControlButton
      v-else-if="compType === 'ctrl-button'"
      :component="component"
      :datasets="datasets"
      :preview-mode="previewMode"
      @jump:screen="emit('jump:screen', $event)"
      class="pointer-events-auto"
    />

    <!-- 4. Straight Electrical Conductor Line & Arrows -->
    <StraightLine
      v-else-if="compType === 'draw-line' || compType === 'draw-arrow' || compType === 'straight-line'"
      :component="component"
      :datasets="datasets"
      :preview-mode="previewMode"
      :canvas-scale="canvasScale"
      :preview-zoom="previewZoom"
      :origin-x="originX"
      :origin-y="originY"
    />

    <!-- 5. Polyline / Orthogonal Bus Routing -->
    <PolyLine
      v-else-if="compType === 'draw-polyline' || compType === 'polyline'"
      :component="component"
      :datasets="datasets"
      :preview-mode="previewMode"
      :canvas-scale="canvasScale"
      :preview-zoom="previewZoom"
      :origin-x="originX"
      :origin-y="originY"
    />

    <!-- 6. Status Indicator / Signal LED Light (0: 停止/分闸, 1: 运行/合闸, 2: 故障/告警) -->
    <StatusIndicator
      v-else-if="compType === 'ctrl-indicator' || (compCategory === 'status' && compType !== 'ind-matrix' && compType !== 'metric-yx-board')"
      :component="component"
      :datasets="datasets"
      :preview-mode="previewMode"
    />

    <!-- 7. Digital Counter / Tabular Readout -->
    <DigitalCounter 
      v-else-if="compType === 'ind-counter' || compType === 'metric-counter' || compType === 'metric-digital'"
      :component="component"
      :datasets="datasets"
      :preview-mode="previewMode"
    />

    <!-- 7.5 SCADA Realtime Multi-Point Curve & Bar Charts (工业级高对比零动画，显式开启鼠标事件以支持悬浮提示) -->
    <RealtimeChartWidget
      v-else-if="compType === 'chart-realtime-curve' || compType === 'chart-realtime-bar'"
      :component="component"
      :datasets="datasets"
      :preview-mode="previewMode"
      :canvas-scale="canvasScale"
      :preview-zoom="previewZoom"
      :class="previewMode ? 'pointer-events-auto' : 'pointer-events-none'"
    />

    <!-- 8. ECharts Visualizations -->
    <EChartWidget 
      v-else-if="compCategory === 'charts' || compType.startsWith('chart-')"
      :component="component"
      :datasets="datasets"
      :preview-mode="previewMode"
      class="pointer-events-auto"
    />

    <!-- 9. Electrical Power Primary System Symbols -->
    <div v-else-if="compCategory === 'electrical' || compType.startsWith('elec-')" class="w-full h-full">
      <ElectricalBreaker
        v-if="compType === 'elec-breaker'"
        :component="component"
        :datasets="datasets"
        :preview-mode="previewMode"
      />
      <ElectricalHandcart
        v-else-if="compType === 'elec-handcart'"
        :component="component"
        :datasets="datasets"
        :preview-mode="previewMode"
      />
      <ElectricalDisconnector
        v-else-if="compType === 'elec-disconnector' || compType === 'elec-grounding'"
        :component="component"
        :datasets="datasets"
        :preview-mode="previewMode"
      />
      <ElectricalTransformer
        v-else-if="compType === 'elec-transformer'"
        :component="component"
        :datasets="datasets"
        :preview-mode="previewMode"
      />
      <ElectricalSensor
        v-else-if="compType === 'elec-ct' || compType === 'elec-pt' || compType === 'elec-arrester'"
        :component="component"
        :datasets="datasets"
        :preview-mode="previewMode"
      />
      <ElectricalBusbar
        v-else-if="compType === 'elec-busbar'"
        :component="component"
        :datasets="datasets"
        :preview-mode="previewMode"
      />
    </div>

    <!-- 10. Metrics & Digital Displays & Time Clocks -->
    <div v-else-if="compCategory === 'metrics' || compType.startsWith('metric-')" class="w-full h-full">
      <DataTableWidget
        v-if="compType === 'metric-data-table' || compType === 'metric-yx-board'"
        :component="component"
        :datasets="datasets"
        :preview-mode="previewMode"
      />
      <TimeClockWidget
        v-else-if="compType === 'metric-clock' || compType === 'metric-time-banner' || compType === 'metric-clock-analog'"
        :component="component"
        :datasets="datasets"
        :preview-mode="previewMode"
      />
      <DigitalCounter 
        v-else
        :component="component"
        :datasets="datasets"
        :preview-mode="previewMode"
      />
    </div>

    <!-- 11. Industrial & SCADA Components -->
    <div v-else-if="compCategory === 'industrial' || compType.startsWith('ind-')" class="w-full h-full">
      <FluidTank 
        v-if="compType === 'ind-tank'"
        :component="component"
        :datasets="datasets"
        :preview-mode="previewMode"
      />
      <PipeFlow 
        v-else-if="compType === 'ind-pipe' || compType === 'draw-pipe'"
        :component="component"
        :datasets="datasets"
        :preview-mode="previewMode"
      />
      <StatusMatrix 
        v-else-if="compType === 'ind-matrix'"
        :component="component"
        :datasets="datasets"
        :preview-mode="previewMode"
      />
      <DigitalCounter 
        v-else
        :component="component"
        :datasets="datasets"
        :preview-mode="previewMode"
      />
    </div>

    <!-- 12. Custom User Primitives & Graphics -->
    <div v-else-if="compCategory === 'custom' || compType === 'custom-svg' || compType === 'custom-html'" class="w-full h-full">
      <CustomSvgWidget 
        v-if="compType === 'custom-svg'"
        :component="component"
        :datasets="datasets"
        :preview-mode="previewMode"
      />
      <CustomHtmlWidget 
        v-else-if="compType === 'custom-html'"
        :component="component"
        :datasets="datasets"
        :preview-mode="previewMode"
      />
      <div 
        v-else
        class="w-full h-full border border-cyan-500/40 rounded flex items-center justify-center p-2 text-xs font-mono text-cyan-300 bg-cyan-950/30"
      >
        {{ component.name }}
      </div>
    </div>

    <!-- 13. Media Image (多媒体图片素材) -->
    <MediaImageWidget
      v-else-if="compType === 'media-image'"
      :component="component"
      :preview-mode="previewMode"
    />

    <!-- 14. Cyber Decorations & Borders -->
    <CyberBorder 
      v-else-if="compCategory === 'decoration' || compType.startsWith('deco-')"
      :component="component"
      :preview-mode="previewMode"
    />

    <!-- 15. Comprehensive Vector Drawing (All conventional basic primitives) -->
    <CustomLeaferCanvas 
      v-else
      :component="component"
      :preview-mode="previewMode"
      :canvas-scale="canvasScale"
      :preview-zoom="previewZoom"
      :origin-x="originX"
      :origin-y="originY"
    />
  </div>
</template>
