<script setup lang="ts">
import { ref, computed, watch, onMounted, onBeforeUnmount, nextTick } from 'vue';
import * as echarts from 'echarts';
import { Calendar, X, Maximize2, Minimize2, RotateCw } from 'lucide-vue-next';
import { ScreenComponent } from '../types';
import {
  findScadaPointDef,
  scadaFacilities,
  queryScadaHistorySample,
  ScadaHistorySamplePoint
} from '../utils/scadaClient';
import { resolveComponentDisplayPointId } from '../utils/scadaResolver';

interface Props {
  visible: boolean;
  component: ScreenComponent;
}

const props = defineProps<Props>();

const emit = defineEmits<{
  (e: 'close'): void;
}>();

// ============================================================================
// 1. 解析遥测组件绑定的测点元数据 (顶栏严格格式: 厂站名-间隔-设备-点号)
// ============================================================================
const resolvedPointInfo = computed(() => {
  const comp = props.component;
  const mapping: any = comp.data?.mapping || {};
  const customProps: any = comp.customProps || {};

  let pointId: number | null = null;
  let deviceId: string | number | null = mapping.deviceId || null;
  let unit = mapping.unit || customProps.unit || (comp.style as any)?.unit || '';

  const effective = resolveComponentDisplayPointId(comp);
  if (effective.pointId > 0) {
    pointId = effective.pointId;
  } else if (mapping.pointId) {
    pointId = Number(mapping.pointId);
  } else if (mapping.valueKey) {
    const m = String(mapping.valueKey).match(/^(?:([A-Za-z0-9_-]+)_)?(YC|YX|YK|YT|DD)_(\d+)/i);
    if (m) {
      if (m[1]) deviceId = m[1];
      pointId = Number(m[3]);
    }
  } else if (mapping.stateKey) {
    const m = String(mapping.stateKey).match(/^(?:([A-Za-z0-9_-]+)_)?(YC|YX|YK|YT|DD)_(\d+)/i);
    if (m) {
      if (m[1]) deviceId = m[1];
      pointId = Number(m[3]);
    }
  } else if (mapping.pointKey) {
    const m = String(mapping.pointKey).match(/^(?:([A-Za-z0-9_-]+)_)?(YC|YX|YK|YT|DD)_(\d+)/i);
    if (m) {
      if (m[1]) deviceId = m[1];
      pointId = Number(m[3]);
    }
  } else if (customProps.pointId) {
    pointId = Number(customProps.pointId);
  }

  let facName = '';
  let bayName = '';
  let devName = '';
  let pointName = '';

  if (pointId && !isNaN(pointId)) {
    const pDef = findScadaPointDef(pointId);
    if (pDef && pDef.category !== 'none') {
      facName = pDef.facility?.fac_name || pDef.facility?.name || '';
      bayName = pDef.bay?.name || pDef.bay?.bay_name || '';
      devName = pDef.device?.name || pDef.device?.dev_name || '';
      pointName = pDef.point?.name || '';
      if (pDef.point?.unit && !unit) unit = pDef.point.unit;
    }
  }

  if (!bayName || !devName || !facName) {
    for (const fac of scadaFacilities.value || []) {
      for (const b of fac.bays || []) {
        for (const d of b.devices || b.cb_devices || []) {
          if (deviceId && String(d.dev_id || d.id) === String(deviceId)) {
            if (!facName) facName = fac.fac_name || fac.name || '';
            if (!bayName) bayName = b.name || b.bay_name || '';
            if (!devName) devName = d.name || d.dev_name || '';
          }
          if (pointId && !isNaN(pointId)) {
            const pts = [
              ...(d.yc_list || d.yc_points || []),
              ...(d.yx_list || d.yx_points || []),
              ...(d.yk_list || d.yk_points || []),
              ...(d.yt_list || d.yt_points || []),
              ...(d.dd_list || d.dd_points || [])
            ];
            const found = pts.find(p => p.id === Number(pointId));
            if (found) {
              if (!facName) facName = fac.fac_name || fac.name || '';
              if (!bayName) bayName = b.name || b.bay_name || '';
              if (!devName) devName = d.name || d.dev_name || '';
              if (!pointName) pointName = found.name || '';
              if (found.unit && !unit) unit = found.unit;
              break;
            }
          }
        }
      }
    }
  }

  if (!facName) facName = '示范站';
  if (!bayName) bayName = mapping.bayName || '10kV进线';
  if (!devName) devName = mapping.deviceName || (deviceId ? `设备${deviceId}` : '测控装置');
  if (!pointName) pointName = mapping.pointName || '';

  const validPointId = pointId && !isNaN(pointId) && pointId > 0 ? pointId : null;
  const pointIdentifier = validPointId ? `${validPointId}${pointName ? ` (${pointName})` : ''}` : (pointName || '测点');
  const fullHierarchyTitle = `${facName}-${bayName}-${devName}-${pointIdentifier}`;

  return {
    pointId: validPointId,
    unit,
    title: fullHierarchyTitle
  };
});

// ============================================================================
// 2. 日期选择（以天为单位：今日 / 昨日 / 自定义某天，不自动实时刷新）
// ============================================================================
const formatLocalDate = (d: Date): string => {
  const pad = (n: number) => (n < 10 ? '0' + n : String(n));
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

const getTodayStr = (): string => formatLocalDate(new Date());
const getYesterdayStr = (): string => {
  const d = new Date();
  d.setDate(d.getDate() - 1);
  return formatLocalDate(d);
};

const todayStr = ref<string>(getTodayStr());
const yesterdayStr = ref<string>(getYesterdayStr());
const selectedDate = ref<string>(todayStr.value);
const timePace = ref<number>(300); // 默认 5 分钟步长 (300s)

const isTodaySelected = computed(() => selectedDate.value === todayStr.value);
const isYesterdaySelected = computed(() => selectedDate.value === yesterdayStr.value);

// ============================================================================
// 3. 单次历史曲线查询状态（严格一次只查看打开的那一条曲线，无轮询定时器）
// ============================================================================
const samplePoints = ref<ScadaHistorySamplePoint[]>([]);
const isLoading = ref(false);
const errorMsg = ref('');
const statusHint = ref('');

let activeAbortController: AbortController | null = null;
const chartRef = ref<HTMLDivElement | null>(null);
const modalRef = ref<HTMLDivElement | null>(null);
const chartWidth = ref<number>(760);
let chartInstance: echarts.ECharts | null = null;
let resizeObserver: ResizeObserver | null = null;

const validPointCount = computed(() => {
  return samplePoints.value.filter(pt => !pt.is_null && pt.value !== null && pt.value !== undefined).length;
});

const fetchDailyCurve = async () => {
  const pId = resolvedPointInfo.value.pointId;
  if (!pId) {
    samplePoints.value = [];
    errorMsg.value = '当前组件未绑定有效的遥测测点 ID，无法查询历史曲线';
    statusHint.value = '';
    updateChart();
    return;
  }

  if (!selectedDate.value) {
    selectedDate.value = getTodayStr();
    return;
  }
  const targetDate = selectedDate.value.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(targetDate)) {
    errorMsg.value = '日期格式无效，请选择有效日期';
    return;
  }

  if (activeAbortController) {
    try { activeAbortController.abort(); } catch {}
    activeAbortController = null;
  }
  const controller = new AbortController();
  activeAbortController = controller;

  isLoading.value = true;
  errorMsg.value = '';
  statusHint.value = '';

  const startTimeStr = `${targetDate} 00:00:00`;
  const endTimeStr = `${targetDate} 23:59:59`;

  try {
    const res = await queryScadaHistorySample({
      ids: [pId],
      start_time: startTimeStr,
      end_time: endTimeStr,
      mode: 'curve',
      time_pace: timePace.value,
      signal: controller.signal
    });

    if (activeAbortController === controller) {
      activeAbortController = null;
    }

    if (res.aborted) return;

    if (!res.success) {
      samplePoints.value = [];
      errorMsg.value = res.error || '查询历史曲线失败';
      updateChart();
      return;
    }

    const seriesList = res.series || [];
    const targetSeries = seriesList.find(s => Number(s.id) === pId) || seriesList[0];

    if (!targetSeries) {
      samplePoints.value = [];
      statusHint.value = `${targetDate} 暂无历史采样数据`;
      updateChart();
      return;
    }

    if (!targetSeries.ok) {
      samplePoints.value = [];
      errorMsg.value = targetSeries.msg || '该测点未配置历史采样或查询失败';
      updateChart();
      return;
    }

    const pts = Array.isArray(targetSeries.points) ? targetSeries.points : [];
    samplePoints.value = pts;

    const validCount = pts.filter(pt => !pt.is_null && pt.value !== null && pt.value !== undefined).length;
    if (pts.length === 0 || validCount === 0) {
      statusHint.value = `${targetDate} 暂无有效历史采样数据`;
    } else if (targetSeries.exceed_limit) {
      statusHint.value = '点数超出后台单次上限，已返回截断后数据';
    }

    updateChart();
  } catch {
    if (!controller.signal.aborted) {
      samplePoints.value = [];
      errorMsg.value = '查询历史曲线异常，请检查网络或后台服务状态';
      updateChart();
    }
  } finally {
    if (activeAbortController === controller) {
      activeAbortController = null;
    }
    isLoading.value = false;
  }
};

const selectQuickDay = (dayType: 'today' | 'yesterday') => {
  todayStr.value = getTodayStr();
  yesterdayStr.value = getYesterdayStr();
  const nextDate = dayType === 'today' ? todayStr.value : yesterdayStr.value;
  if (selectedDate.value === nextDate) {
    // 若用户点击当前已选预设日，主动重新拉取一次当前日曲线
    fetchDailyCurve();
  } else {
    selectedDate.value = nextDate;
  }
};

watch([selectedDate, timePace], () => {
  fetchDailyCurve();
});

// ============================================================================
// 4. ECharts 纯黑高对比渲染 (00:00~24:00 全天时间轴、自适应稀化且首尾必显、全量点数)
// ============================================================================
const FULL_DAY_SECONDS = 86400;
const DAY_INTERVAL_CANDIDATES = [3600, 7200, 10800, 14400, 21600, 28800, 43200, 86400];

const getDayAxisInterval = (widthPx: number, fontSize: number): number => {
  const plotWidth = Math.max(80, widthPx - 105);
  const minSlotWidth = Math.max(46, fontSize * 4.5);
  for (const step of DAY_INTERVAL_CANDIDATES) {
    const labelCount = Math.floor(FULL_DAY_SECONDS / step) + 1;
    if (labelCount * minSlotWidth <= plotWidth) {
      return step;
    }
  }
  return 86400;
};

const formatDayOffsetHHMM = (sec: number): string => {
  const clamped = Math.max(0, Math.min(FULL_DAY_SECONDS, Math.round(sec)));
  if (clamped >= FULL_DAY_SECONDS) return '24:00';
  const hh = Math.floor(clamped / 3600);
  const mm = Math.floor((clamped % 3600) / 60);
  const pad = (n: number) => (n < 10 ? '0' + n : String(n));
  return `${pad(hh)}:${pad(mm)}`;
};

const formatDayOffsetHHMMSS = (sec: number): string => {
  const clamped = Math.max(0, Math.min(FULL_DAY_SECONDS, Math.round(sec)));
  if (clamped >= FULL_DAY_SECONDS) return '24:00:00';
  const hh = Math.floor(clamped / 3600);
  const mm = Math.floor((clamped % 3600) / 60);
  const ss = clamped % 60;
  const pad = (n: number) => (n < 10 ? '0' + n : String(n));
  return `${pad(hh)}:${pad(mm)}:${pad(ss)}`;
};

const computePointOffsetSec = (pt: ScadaHistorySamplePoint, targetDate: string): number => {
  if (pt.time) {
    const match = String(pt.time).trim().match(/^(\d{4}-\d{2}-\d{2})\s+(\d{2}):(\d{2})(?::(\d{2}))?/);
    if (match) {
      const datePart = match[1];
      const hh = Number(match[2]);
      const mm = Number(match[3]);
      const ss = Number(match[4] || 0);
      if (datePart === targetDate) {
        return Math.max(0, Math.min(FULL_DAY_SECONDS, hh * 3600 + mm * 60 + ss));
      }
      if (hh === 0 && mm === 0 && ss === 0 && datePart > targetDate) {
        return FULL_DAY_SECONDS;
      }
    }
  }
  if (typeof pt.timestamp === 'number' && !isNaN(pt.timestamp) && pt.timestamp > 0) {
    const dayStartMs = new Date(`${targetDate}T00:00:00`).getTime();
    if (!isNaN(dayStartMs)) {
      const offset = Math.round(pt.timestamp - dayStartMs / 1000);
      return Math.max(0, Math.min(FULL_DAY_SECONDS, offset));
    }
  }
  return 0;
};

interface HistorySeriesEntry {
  offsetSec: number;
  time: string;
  isNull: boolean;
  value: number | null;
}

const normalizedEntries = computed<HistorySeriesEntry[]>(() => {
  const targetDate = selectedDate.value || todayStr.value;
  return samplePoints.value.map(pt => {
    const offsetSec = computePointOffsetSec(pt, targetDate);
    const isNull = Boolean(pt.is_null || pt.value === null || pt.value === undefined);
    const numVal = isNull ? null : Number(pt.value);
    return {
      offsetSec,
      time: pt.time || `${targetDate} ${formatDayOffsetHHMMSS(offsetSec)}`,
      isNull: isNull || numVal === null || isNaN(numVal),
      value: isNull || numVal === null || isNaN(numVal) ? null : numVal
    };
  });
});

const buildChartSeriesData = (): Array<[number, number | null]> => {
  return normalizedEntries.value.map(item => [item.offsetSec, item.value]);
};

const analyzeModalConnectivity = () => {
  const entries = normalizedEntries.value;
  let validCount = 0;
  let hasAdjacentValidPair = false;
  let hasIsolatedValidPoint = false;
  for (let i = 0; i < entries.length; i++) {
    const curValid = !entries[i].isNull && entries[i].value !== null;
    if (!curValid) continue;
    validCount++;
    const prevValid = i > 0 && !entries[i - 1].isNull && entries[i - 1].value !== null;
    const nextValid = i < entries.length - 1 && !entries[i + 1].isNull && entries[i + 1].value !== null;
    if (prevValid || nextValid) {
      hasAdjacentValidPair = true;
    } else {
      hasIsolatedValidPoint = true;
    }
  }
  const connectNulls = !hasAdjacentValidPair && validCount >= 2;
  const showSymbol = validCount > 0 && (validCount <= 2 || (!connectNulls && hasIsolatedValidPoint));
  return { connectNulls, showSymbol };
};

const initChart = () => {
  if (!chartRef.value) return;

  if (chartInstance) {
    chartInstance.dispose();
    chartInstance = null;
  }

  chartWidth.value = chartRef.value.clientWidth || 760;

  const modalFontFamily = '"Noto Sans CJK SC", "WenQuanYi Micro Hei", "Liberation Sans", sans-serif';

  chartInstance = echarts.init(chartRef.value, undefined, {
    renderer: 'svg'
  });

  const option: echarts.EChartsOption = {
    backgroundColor: '#000000',
    animation: false,
    animationDuration: 0,
    animationDurationUpdate: 0,
    textStyle: {
      fontFamily: modalFontFamily
    },
    grid: {
      top: 28,
      right: 34,
      bottom: 28,
      left: 65,
      containLabel: true
    },
    tooltip: {
      trigger: 'axis',
      confine: true,
      axisPointer: {
        type: 'cross',
        label: {
          show: false
        },
        lineStyle: {
          color: '#737373',
          type: 'dashed',
          width: 1
        },
        crossStyle: {
          color: '#737373',
          type: 'dashed',
          width: 1
        }
      },
      backgroundColor: '#141414',
      borderColor: '#525252',
      borderWidth: 1.5,
      padding: [8, 12],
      textStyle: {
        color: '#ffffff',
        fontSize: 13,
        fontFamily: modalFontFamily
      },
      formatter: (params: any) => {
        if (!Array.isArray(params) || !params[0]) return '';
        const item = params[0];
        const entry = normalizedEntries.value[item.dataIndex];
        const rawVal = Array.isArray(item.value) ? item.value[1] : item.value;
        const offsetSec = Number(Array.isArray(item.value) ? item.value[0] : (item.axisValue ?? 0));
        const targetDate = selectedDate.value || todayStr.value;
        const fullTime = entry?.time || `${targetDate} ${formatDayOffsetHHMMSS(offsetSec)}`;
        const u = resolvedPointInfo.value.unit;
        const isNull = (entry ? entry.isNull : false) || rawVal === null || rawVal === undefined;
        const valText = isNull
          ? '<span style="color:#a3a3a3;">无采样数据</span>'
          : `${Number(rawVal)}${u ? ' ' + u : ''}`;
        return `<div style="line-height:1.5;color:#ffffff;">
          <div style="color:#d4d4d4;font-size:12px;margin-bottom:3px;">时间: ${fullTime}</div>
          <div style="color:#ffffff;font-weight:600;font-size:15px;">${valText}</div>
        </div>`;
      }
    },
    xAxis: {
      type: 'value',
      min: 0,
      max: FULL_DAY_SECONDS,
      interval: getDayAxisInterval(chartWidth.value, 12),
      axisLine: {
        show: true,
        lineStyle: { color: '#525252', width: 1.5 }
      },
      axisTick: {
        show: true,
        lineStyle: { color: '#525252' }
      },
      axisLabel: {
        color: '#ffffff',
        fontSize: 12,
        fontFamily: modalFontFamily,
        fontWeight: 'normal',
        showMinLabel: true,
        showMaxLabel: true,
        hideOverlap: false,
        formatter: (val: number) => formatDayOffsetHHMM(val)
      },
      splitLine: {
        show: true,
        lineStyle: { color: '#262626', type: 'dashed' }
      }
    },
    yAxis: {
      type: 'value',
      scale: true,
      axisLine: {
        lineStyle: { color: '#525252', width: 1.5 }
      },
      axisLabel: {
        color: '#ffffff',
        fontSize: 12,
        fontFamily: modalFontFamily,
        fontWeight: 'normal',
        formatter: (val: number) => {
          const u = resolvedPointInfo.value.unit;
          return u ? `${val} ${u}` : String(val);
        }
      },
      splitLine: {
        show: true,
        lineStyle: { color: '#262626', type: 'dashed' }
      }
    },
    series: [
      {
        name: resolvedPointInfo.value.title,
        type: 'line',
        data: buildChartSeriesData(),
        smooth: false,
        showSymbol: analyzeModalConnectivity().showSymbol,
        symbolSize: 5,
        connectNulls: analyzeModalConnectivity().connectNulls,
        lineStyle: {
          color: '#ffffff',
          width: 2
        },
        itemStyle: {
          color: '#ffffff'
        },
        areaStyle: {
          color: 'rgba(255, 255, 255, 0.05)'
        }
      }
    ]
  };

  chartInstance.setOption(option);

  if (resizeObserver) {
    resizeObserver.disconnect();
  }
  let resizeRaf: number | null = null;
  resizeObserver = new ResizeObserver(() => {
    if (resizeRaf) cancelAnimationFrame(resizeRaf);
    resizeRaf = requestAnimationFrame(() => {
      if (!chartRef.value || !chartInstance) {
        resizeRaf = null;
        return;
      }
      const nextW = chartRef.value.clientWidth || 760;
      if (nextW !== chartWidth.value) {
        chartWidth.value = nextW;
        chartInstance.setOption({
          xAxis: {
            interval: getDayAxisInterval(nextW, 12)
          }
        }, { lazyUpdate: true, silent: true });
      }
      chartInstance.resize();
      resizeRaf = null;
    });
  });
  resizeObserver.observe(chartRef.value);
};

const updateChart = () => {
  if (!chartInstance) return;
  const conn = analyzeModalConnectivity();
  chartInstance.setOption({
    animation: false,
    xAxis: {
      min: 0,
      max: FULL_DAY_SECONDS,
      interval: getDayAxisInterval(chartWidth.value, 12)
    },
    series: [
      {
        name: resolvedPointInfo.value.title,
        data: buildChartSeriesData(),
        showSymbol: conn.showSymbol,
        connectNulls: conn.connectNulls
      }
    ]
  });
};

// ============================================================================
// 5. 可拖拽 / 可拉伸 / 最大化浮窗逻辑 (与 ScadaRealtimeCurveModal 完全一致)
// ============================================================================
const modalPos = ref<{ x: number; y: number }>({ x: 0, y: 0 });
const modalSize = ref<{ width: number; height: number }>({ width: 820, height: 500 });
const isMaximized = ref(false);
let preMaxState = { x: 0, y: 0, width: 820, height: 500 };

const isDragging = ref(false);
let dragStart = { mouseX: 0, mouseY: 0, posX: 0, posY: 0 };

const isResizing = ref(false);
let resizeStart = { mouseX: 0, mouseY: 0, width: 0, height: 0 };
let currentResizeDir: 'e' | 's' | 'se' = 'se';

const initModalPosition = () => {
  const modalW = Math.min(860, window.innerWidth - 32);
  const modalH = Math.min(520, window.innerHeight - 32);
  modalSize.value = { width: modalW, height: modalH };
  modalPos.value = {
    x: Math.max(16, Math.round((window.innerWidth - modalW) / 2)),
    y: Math.max(16, Math.round((window.innerHeight - modalH) / 2))
  };
  preMaxState = { ...modalPos.value, ...modalSize.value };
};

const toggleMaximize = () => {
  if (!isMaximized.value) {
    preMaxState = {
      x: modalPos.value.x,
      y: modalPos.value.y,
      width: modalSize.value.width,
      height: modalSize.value.height
    };
    isMaximized.value = true;
  } else {
    isMaximized.value = false;
    modalPos.value = { x: preMaxState.x, y: preMaxState.y };
    modalSize.value = { width: preMaxState.width, height: preMaxState.height };
  }
};

const onHeaderMouseDown = (e: MouseEvent) => {
  if ((e.target as HTMLElement).closest('button, input, select, label')) return;

  if (isMaximized.value) {
    const restoreW = preMaxState.width;
    const restoreH = preMaxState.height;
    isMaximized.value = false;
    modalSize.value = { width: restoreW, height: restoreH };
    modalPos.value = {
      x: Math.max(8, Math.min(window.innerWidth - restoreW - 8, e.clientX - restoreW / 2)),
      y: Math.max(8, Math.min(window.innerHeight - restoreH - 8, e.clientY - 18))
    };
  }

  isDragging.value = true;
  dragStart = {
    mouseX: e.clientX,
    mouseY: e.clientY,
    posX: modalPos.value.x,
    posY: modalPos.value.y
  };

  const onMouseMove = (ev: MouseEvent) => {
    if (!isDragging.value) return;
    const dx = ev.clientX - dragStart.mouseX;
    const dy = ev.clientY - dragStart.mouseY;
    const modalW = modalSize.value.width;
    const modalH = modalSize.value.height;
    const maxX = Math.max(0, window.innerWidth - modalW - 8);
    const maxY = Math.max(0, window.innerHeight - modalH - 8);

    modalPos.value = {
      x: Math.min(maxX, Math.max(8, dragStart.posX + dx)),
      y: Math.min(maxY, Math.max(8, dragStart.posY + dy))
    };
  };

  const onMouseUp = () => {
    isDragging.value = false;
    window.removeEventListener('mousemove', onMouseMove);
    window.removeEventListener('mouseup', onMouseUp);
  };

  window.addEventListener('mousemove', onMouseMove);
  window.addEventListener('mouseup', onMouseUp);
};

const startResize = (dir: 'e' | 's' | 'se', e: MouseEvent) => {
  if (isMaximized.value) return;
  e.preventDefault();
  e.stopPropagation();

  isResizing.value = true;
  currentResizeDir = dir;
  resizeStart = {
    mouseX: e.clientX,
    mouseY: e.clientY,
    width: modalSize.value.width,
    height: modalSize.value.height
  };

  const onMouseMove = (ev: MouseEvent) => {
    if (!isResizing.value) return;
    const dx = ev.clientX - resizeStart.mouseX;
    const dy = ev.clientY - resizeStart.mouseY;

    let newW = resizeStart.width;
    let newH = resizeStart.height;

    if (currentResizeDir === 'e' || currentResizeDir === 'se') {
      newW = Math.max(460, Math.min(window.innerWidth - modalPos.value.x - 8, resizeStart.width + dx));
    }
    if (currentResizeDir === 's' || currentResizeDir === 'se') {
      newH = Math.max(280, Math.min(window.innerHeight - modalPos.value.y - 8, resizeStart.height + dy));
    }

    modalSize.value = { width: newW, height: newH };
  };

  const onMouseUp = () => {
    isResizing.value = false;
    window.removeEventListener('mousemove', onMouseMove);
    window.removeEventListener('mouseup', onMouseUp);
  };

  window.addEventListener('mousemove', onMouseMove);
  window.addEventListener('mouseup', onMouseUp);
};

onMounted(() => {
  initModalPosition();
  nextTick(() => {
    initChart();
    fetchDailyCurve();
  });
});

onBeforeUnmount(() => {
  if (activeAbortController) {
    try { activeAbortController.abort(); } catch {}
    activeAbortController = null;
  }
  if (resizeObserver) {
    resizeObserver.disconnect();
    resizeObserver = null;
  }
  if (chartInstance) {
    chartInstance.dispose();
    chartInstance = null;
  }
});
</script>

<template>
  <!-- 可拖动/可拉伸浮动弹框层 (对齐 ScadaRealtimeCurveModal 风格) -->
  <div
    v-if="visible"
    class="fixed inset-0 z-50 pointer-events-none select-none"
  >
    <div
      ref="modalRef"
      class="scada-modal-body pointer-events-auto absolute bg-black text-white rounded-lg border border-neutral-700 shadow-2xl flex flex-col overflow-hidden"
      :style="isMaximized ? {
        left: '8px',
        top: '8px',
        width: 'calc(100vw - 16px)',
        height: 'calc(100vh - 16px)'
      } : {
        left: `${modalPos.x}px`,
        top: `${modalPos.y}px`,
        width: `${modalSize.width}px`,
        height: `${modalSize.height}px`
      }"
    >
      <!-- 顶栏：点名称(厂站名-间隔-设备-点号) + 今日/昨日/日期选择 + 步长 + 最大化/关闭 -->
      <header
        @mousedown="onHeaderMouseDown"
        @dblclick="toggleMaximize"
        class="h-11 px-3.5 bg-[#111111] border-b border-[#2a2a2a] flex items-center justify-between gap-2 shrink-0 cursor-move select-none"
        title="按住鼠标左键可拖动，双击可最大化/还原"
      >
        <!-- 顶栏点名称：亮白色文字 -->
        <div class="flex items-center min-w-0 pr-2">
          <span class="text-[15px] font-semibold text-white truncate">
            {{ resolvedPointInfo.title }}
          </span>
        </div>

        <!-- 日期切换与窗口控制区 -->
        <div class="flex items-center gap-1.5 shrink-0">
          <button
            @click="selectQuickDay('today')"
            :disabled="isLoading"
            class="px-2.5 py-1 rounded text-[13px] font-medium border transition-colors cursor-pointer disabled:opacity-60"
            :class="isTodaySelected
              ? 'border-white bg-neutral-800 text-white'
              : 'border-neutral-600 bg-neutral-900 hover:bg-neutral-800 text-neutral-300 hover:text-white'"
            title="查看今日历史曲线"
          >
            今日曲线
          </button>

          <button
            @click="selectQuickDay('yesterday')"
            :disabled="isLoading"
            class="px-2.5 py-1 rounded text-[13px] font-medium border transition-colors cursor-pointer disabled:opacity-60"
            :class="isYesterdaySelected
              ? 'border-white bg-neutral-800 text-white'
              : 'border-neutral-600 bg-neutral-900 hover:bg-neutral-800 text-neutral-300 hover:text-white'"
            title="查看昨日历史曲线"
          >
            昨日曲线
          </button>

          <div
            class="flex items-center gap-1 px-2 py-0.5 rounded border border-neutral-600 bg-neutral-900 text-white"
            title="选择指定日期查看单日历史曲线"
          >
            <Calendar class="w-3.5 h-3.5 text-neutral-300 shrink-0" />
            <input
              v-model="selectedDate"
              type="date"
              :max="todayStr"
              class="bg-transparent text-[13px] text-white focus:outline-none cursor-pointer"
              style="color-scheme: dark;"
            />
          </div>

          <select
            v-model.number="timePace"
            class="px-1.5 py-1 rounded text-[13px] font-medium border border-neutral-600 bg-neutral-900 hover:bg-neutral-800 text-white focus:outline-none cursor-pointer"
            title="历史采样步长"
          >
            <option :value="60">1分钟</option>
            <option :value="300">5分钟</option>
            <option :value="900">15分钟</option>
            <option :value="3600">1小时</option>
          </select>

          <button
            @click="toggleMaximize"
            class="w-7 h-7 rounded flex items-center justify-center text-neutral-300 hover:text-white hover:bg-neutral-800 border border-transparent hover:border-neutral-600 transition-colors cursor-pointer"
            :title="isMaximized ? '还原窗口' : '最大化窗口'"
          >
            <component :is="isMaximized ? Minimize2 : Maximize2" class="w-3.5 h-3.5" />
          </button>

          <button
            @click="emit('close')"
            class="w-7 h-7 rounded flex items-center justify-center text-neutral-300 hover:text-white hover:bg-neutral-800 border border-transparent hover:border-neutral-600 transition-colors cursor-pointer"
            title="关闭窗口"
          >
            <X class="w-4 h-4" />
          </button>
        </div>
      </header>

      <!-- 纯黑历史曲线绘制区 -->
      <div class="flex-1 w-full p-2.5 relative min-h-0 bg-black history-chart-host">
        <div ref="chartRef" class="w-full h-full"></div>

        <!-- 单次加载提示浮层 -->
        <div
          v-if="isLoading"
          class="absolute inset-0 flex items-center justify-center bg-black/55 pointer-events-none"
        >
          <div class="px-4 py-2 rounded border border-neutral-600 bg-[#111111] text-white text-xs font-mono flex items-center gap-2">
            <RotateCw class="w-3.5 h-3.5 animate-spin" />
            <span>正在加载 {{ selectedDate }} 历史曲线...</span>
          </div>
        </div>

        <!-- 错误或无数据提示浮层 -->
        <div
          v-else-if="errorMsg || statusHint"
          class="absolute inset-0 flex items-center justify-center pointer-events-none"
        >
          <div class="pointer-events-auto px-4 py-2.5 rounded border border-neutral-700 bg-[#111111]/95 text-center max-w-md space-y-2">
            <div class="text-xs font-medium" :class="errorMsg ? 'text-rose-300' : 'text-neutral-300'">
              {{ errorMsg || statusHint }}
            </div>
            <button
              v-if="errorMsg && resolvedPointInfo.pointId"
              @click="fetchDailyCurve"
              class="px-3 py-1 rounded text-xs font-semibold border border-neutral-600 bg-neutral-900 hover:bg-neutral-800 text-white cursor-pointer"
            >
              重新查询
            </button>
          </div>
        </div>
      </div>

      <!-- 窗体拉伸控制边缘 (未最大化时有效) -->
      <template v-if="!isMaximized">
        <div
          @mousedown="startResize('e', $event)"
          class="absolute top-0 right-0 w-2 h-full cursor-ew-resize hover:bg-white/10 transition-colors"
          title="左右拖动调整宽度"
        ></div>

        <div
          @mousedown="startResize('s', $event)"
          class="absolute bottom-0 left-0 w-full h-2 cursor-ns-resize hover:bg-white/10 transition-colors"
          title="上下拖动调整高度"
        ></div>

        <div
          @mousedown="startResize('se', $event)"
          class="absolute bottom-0 right-0 w-4 h-4 cursor-nwse-resize flex items-end justify-end p-0.5 text-neutral-400 hover:text-white hover:bg-white/15 rounded-br transition-colors"
          title="拖动右下角调整大小"
        >
          <svg class="w-2.5 h-2.5" viewBox="0 0 10 10" fill="currentColor">
            <path d="M8 8H9V9H8V8ZM5 8H6V9H5V8ZM8 5H9V6H8V5ZM2 8H3V9H2V8ZM5 5H6V6H5V5ZM8 2H9V3H8V2Z" />
          </svg>
        </div>
      </template>
    </div>
  </div>
</template>

<style scoped>
.history-chart-host :deep(canvas) {
  image-rendering: auto !important;
}
</style>
