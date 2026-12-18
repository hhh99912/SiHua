<script setup lang="ts">
import { ref, onMounted, watch, onBeforeUnmount, nextTick } from 'vue';
import * as echarts from 'echarts';
import { ScreenComponent, DatasetItem } from '../../types';
import { withAlpha } from '../../utils/color';
import { resolveComponentDynamicData } from '../../utils/scadaResolver';

interface Props {
  component: ScreenComponent;
  datasets?: DatasetItem[];
}

const props = defineProps<Props>();
const chartRef = ref<HTMLDivElement | null>(null);
let chartInstance: echarts.ECharts | null = null;
let isDisposed = false;

const buildChartOptions = () => {
  const { type, data, style } = props.component;
  const boundDataset = props.datasets?.find(d => d.id === data.datasetId);
  const dynamicPayload = resolveComponentDynamicData(props.component, props.datasets);
  const activeData = { ...(boundDataset?.data || {}), ...(data.staticData || {}), ...dynamicPayload };

  const themeColor = style.fill || style.stroke || '#00f2ff';
  const textColor = style.textColor || '#cbd5e1';

  // Radar Chart
  if (type === 'chart-radar') {
    const indicators = activeData.indicators || [
      { name: '综合能效', max: 100 },
      { name: '良品率', max: 100 },
      { name: '稼动率', max: 100 },
      { name: '安全指数', max: 100 },
      { name: '维护健康', max: 100 }
    ];

    const radarValues = activeData.radarValues || [88, 96, 91, 99, 85];

    return {
      backgroundColor: 'transparent',
      radar: {
        indicator: indicators,
        radius: '65%',
        splitNumber: 4,
        axisName: { color: textColor, fontSize: 10 },
        splitLine: { lineStyle: { color: '#1e293b' } },
        splitArea: { areaStyle: { color: ['rgba(0,242,255,0.02)', 'rgba(0,242,255,0.06)'] } },
        axisLine: { lineStyle: { color: '#334155' } }
      },
      series: [
        {
          type: 'radar',
          data: [
            {
              value: radarValues,
              name: props.component.name || '综合指标',
              itemStyle: { color: themeColor },
              areaStyle: { color: withAlpha(themeColor, 0.3) }
            }
          ]
        }
      ]
    };
  }

  // 6. Scatter / Default
  return {
    backgroundColor: 'transparent',
    grid: { top: 20, right: 20, bottom: 20, left: 30 },
    xAxis: { splitLine: { lineStyle: { color: '#1e293b' } } },
    yAxis: { splitLine: { lineStyle: { color: '#1e293b' } } },
    series: [
      {
        symbolSize: 8,
        data: [[10.0, 8.04], [8.07, 6.95], [13.0, 7.58], [9.05, 8.81], [11.0, 8.33], [14.0, 7.66]],
        type: 'scatter',
        itemStyle: { color: themeColor }
      }
    ]
  };
};

let renderScheduled = false;

const renderChart = () => {
  if (isDisposed || !chartRef.value) return;
  if (renderScheduled) return;

  renderScheduled = true;
  nextTick(() => {
    renderScheduled = false;
    if (isDisposed || !chartRef.value) return;

    try {
      if (!chartInstance) {
        chartInstance = echarts.init(chartRef.value, undefined, {
          renderer: 'svg'
        });
      }
      const options = buildChartOptions();
      // Ensure global text font family is crisp
      if (!options.textStyle) {
        options.textStyle = {
          fontFamily: 'Noto Sans CJK SC, WenQuanYi Micro Hei, WenQuanYi Zen Hei, PingFang SC, Microsoft YaHei, sans-serif'
        };
      }
      chartInstance.setOption(options, {
        notMerge: true,
        lazyUpdate: true,
        silent: true
      });
    } catch (err) {
      console.warn('ECharts render warning:', err);
    }
  });
};

let resizeObserver: ResizeObserver | null = null;
let resizeRafId: number | null = null;

onMounted(() => {
  isDisposed = false;
  renderChart();

  if (chartRef.value) {
    resizeObserver = new ResizeObserver(() => {
      if (resizeRafId) cancelAnimationFrame(resizeRafId);
      resizeRafId = requestAnimationFrame(() => {
        if (!isDisposed && chartInstance) {
          try {
            chartInstance.resize();
          } catch {}
        }
      });
    });
    resizeObserver.observe(chartRef.value);
  }
});

watch(
  () => [props.component, props.datasets?.length, props.component?.data?.datasetId],
  () => {
    renderChart();
  },
  { deep: true }
);

onBeforeUnmount(() => {
  isDisposed = true;
  if (resizeRafId) {
    cancelAnimationFrame(resizeRafId);
    resizeRafId = null;
  }
  resizeObserver?.disconnect();
  resizeObserver = null;
  if (chartInstance) {
    try {
      chartInstance.dispose();
    } catch {}
    chartInstance = null;
  }
});
</script>

<template>
  <div class="w-full h-full p-1 relative flex flex-col select-none overflow-hidden">
    <!-- ECharts Container -->
    <div ref="chartRef" class="flex-1 w-full h-full min-h-16" />
  </div>
</template>
