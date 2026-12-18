<script setup lang="ts">
import { ref, computed, onMounted, onBeforeUnmount, watch, nextTick } from 'vue';
import * as echarts from 'echarts';
import { ScreenComponent, DatasetItem, ScadaChartPoint } from '../../types';
import {
  getFastLiveYc,
  getFastLiveDd,
  findScadaPointDef,
  queryScadaHistorySample,
  ScadaHistorySamplePoint
} from '../../utils/scadaClient';

interface Props {
  component: ScreenComponent;
  datasets?: DatasetItem[];
  previewMode?: boolean;
  canvasScale?: number;
  previewZoom?: number;
}

const props = withDefaults(defineProps<Props>(), {
  previewMode: false,
  canvasScale: 1,
  previewZoom: 1
});

const hostRef = ref<HTMLDivElement | null>(null);
const chartRef = ref<HTMLDivElement | null>(null);
const chartWidth = ref<number>(360);
const measuredScale = ref<number>(1);

const effectiveScale = computed(() => {
  const explicit = Number(props.canvasScale);
  if (Number.isFinite(explicit) && explicit > 0.05 && explicit < 20) {
    return explicit;
  }
  return measuredScale.value;
});

const previewZoomScale = computed(() => {
  const z = Number(props.previewZoom);
  return Number.isFinite(z) && z > 0.1 && z < 10 ? z : 1;
});

const zoomComp = computed(() => (
  Math.abs(previewZoomScale.value - 1) > 0.002 ? 1 / previewZoomScale.value : 1
));

const scalePx = (px: number) => Math.round(px * zoomComp.value * 10) / 10;

const needsCounterScale = computed(() => Math.abs(effectiveScale.value - 1) > 0.005);

// 反向抵消外部画布 fitScale/zoom 的 CSS 缩放，让 ECharts Canvas 以 1:1 原生屏幕像素光栅化，彻底消除凝思 Electron 模糊
const chartSurfaceStyle = computed<Record<string, string>>(() => {
  if (!needsCounterScale.value) {
    return {
      width: '100%',
      height: '100%'
    };
  }
  const s = effectiveScale.value;
  return {
    width: `${(s * 100).toFixed(4)}%`,
    height: `${(s * 100).toFixed(4)}%`,
    transform: `scale(${(1 / s).toFixed(6)})`,
    transformOrigin: '0 0'
  };
});

const measureHostScale = () => {
  if (!hostRef.value) return;
  const lw = hostRef.value.offsetWidth;
  if (lw > 0) {
    const rw = hostRef.value.getBoundingClientRect().width;
    if (rw > 0) {
      const ratio = rw / lw;
      if (Number.isFinite(ratio) && ratio > 0.05 && ratio < 20) {
        measuredScale.value = ratio;
      }
    }
  }
};
let chartInstance: echarts.ECharts | null = null;
let sampleTimer: ReturnType<typeof setInterval> | null = null;
let resizeObserver: ResizeObserver | null = null;
let activeAbortController: AbortController | null = null;
let isDisposed = false;
let lastPointerClient = { x: 0, y: 0 };
let pointerBoundEl: HTMLElement | null = null;
let cachedEffectiveCssZoom = 1;
let cachedRectDividesByCssZoom: boolean | null = null;

// 特性检测：Chromium <= 127（含凝思 Electron 14 / Chromium 93）下 getBoundingClientRect() 会被祖先 CSS zoom 除小，
// 而 Chrome 128+ 已按标准返回真实视觉像素。仅在首次调用时探测一次并缓存。
const doesBoundingRectDivideByCssZoom = (): boolean => {
  if (cachedRectDividesByCssZoom !== null) return cachedRectDividesByCssZoom;
  if (typeof document === 'undefined') return false;
  const root = document.body || document.documentElement;
  if (!root) return false;
  const probe = document.createElement('div');
  probe.style.cssText =
    'position:fixed;left:-9999px;top:0;width:20px;height:20px;zoom:2;visibility:hidden;pointer-events:none;margin:0;padding:0;border:0;';
  root.appendChild(probe);
  const r = probe.getBoundingClientRect();
  const ow = probe.offsetWidth || 20;
  root.removeChild(probe);
  cachedRectDividesByCssZoom = ow > 0 && r.width > 0 && Math.abs(r.width / ow - 1) < 0.25;
  return cachedRectDividesByCssZoom;
};

const getEffectiveCssZoom = (el: HTMLElement | null): number => {
  if (typeof window === 'undefined' || !el) return 1;
  let total = 1;
  let cur: HTMLElement | null = el;
  while (cur && cur.nodeType === 1) {
    const raw = (window.getComputedStyle(cur) as CSSStyleDeclaration & { zoom?: string }).zoom;
    if (raw && raw !== 'normal') {
      const z = raw.endsWith('%') ? parseFloat(raw) / 100 : parseFloat(raw);
      if (Number.isFinite(z) && z > 0) {
        total *= z;
      }
    }
    cur = cur.parentElement;
  }
  return total;
};

const refreshEffectiveCssZoom = () => {
  cachedEffectiveCssZoom = getEffectiveCssZoom(chartRef.value);
};

interface ChartHoverTipItem {
  typeLabel: string;
  name: string;
  valueText: string;
  color: string;
}

interface ChartHoverTipState {
  x: number;
  y: number;
  timeText?: string;
  items: ChartHoverTipItem[];
}

const hoverTip = ref<ChartHoverTipState | null>(null);

const computeHoverTipPos = (clientX: number, clientY: number, itemCount: number) => {
  const estW = 300;
  const estH = 38 + Math.max(1, itemCount) * 24;
  let x = clientX + 14;
  let y = clientY + 14;
  if (x + estW > window.innerWidth) {
    x = clientX - estW - 10;
  }
  if (y + estH > window.innerHeight) {
    y = clientY - estH - 10;
  }
  return {
    x: Math.round(Math.max(10, x)),
    y: Math.round(Math.max(10, y))
  };
};

const syncPointerToChartCoords = (e: MouseEvent) => {
  lastPointerClient = { x: e.clientX, y: e.clientY };
  if (hoverTip.value) {
    const pos = computeHoverTipPos(e.clientX, e.clientY, hoverTip.value.items.length);
    hoverTip.value.x = pos.x;
    hoverTip.value.y = pos.y;
  }
  const el = chartRef.value;
  if (!el) return;
  const rect = el.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return;

  // 还原真实视觉视口矩形：Chromium 93 下 rect.left/top/width/height 被 EffectiveZoom 除过，需乘回以对齐 clientX/clientY
  const cssZoom = doesBoundingRectDivideByCssZoom() ? cachedEffectiveCssZoom : 1;
  const visualLeft = rect.left * cssZoom;
  const visualTop = rect.top * cssZoom;
  const visualWidth = rect.width * cssZoom;
  const visualHeight = rect.height * cssZoom;

  const w = el.clientWidth || visualWidth;
  const h = el.clientHeight || visualHeight;
  (e as any).zrX = ((e.clientX - visualLeft) * w) / visualWidth;
  (e as any).zrY = ((e.clientY - visualTop) * h) / visualHeight;
};

const clearHoverTip = () => {
  hoverTip.value = null;
};

const POINTER_SYNC_EVENTS = [
  'pointermove',
  'mousemove',
  'pointerdown',
  'mousedown',
  'pointerup',
  'mouseup',
  'click',
  'dblclick',
  'contextmenu',
  'wheel',
  'mousewheel'
] as const;

const detachPointerSync = () => {
  if (!pointerBoundEl) return;
  POINTER_SYNC_EVENTS.forEach(evt => {
    pointerBoundEl!.removeEventListener(evt, syncPointerToChartCoords as EventListener, true);
  });
  pointerBoundEl.removeEventListener('pointerenter', refreshEffectiveCssZoom, true);
  pointerBoundEl.removeEventListener('mouseenter', refreshEffectiveCssZoom, true);
  pointerBoundEl.removeEventListener('mouseleave', clearHoverTip);
  pointerBoundEl = null;
};

const attachPointerSync = (el: HTMLElement | null) => {
  if (pointerBoundEl === el) return;
  detachPointerSync();
  if (!el) return;
  refreshEffectiveCssZoom();
  POINTER_SYNC_EVENTS.forEach(evt => {
    el.addEventListener(evt, syncPointerToChartCoords as EventListener, { capture: true, passive: true });
  });
  el.addEventListener('pointerenter', refreshEffectiveCssZoom, { capture: true, passive: true });
  el.addEventListener('mouseenter', refreshEffectiveCssZoom, { capture: true, passive: true });
  el.addEventListener('mouseleave', clearHoverTip);
  pointerBoundEl = el;
};

const FULL_DAY_SECONDS = 86400;
const DAY_INTERVAL_CANDIDATES = [3600, 7200, 10800, 14400, 21600, 28800, 43200, 86400];

// 南瑞 SCADA 工控标准高对比调色板 (A黄-B绿-C红 规约，单相主测点为高亮青白)
const nariPhaseColors = [
  '#00f2ff', // 1. 高亮青 (南瑞主测控/单相高对比色)
  '#fbbf24', // 2. A相黄色 (国网/南瑞 A 相规约色)
  '#22c55e', // 3. B相绿色 (国网/南瑞 B 相规约色)
  '#ef4444', // 4. C相红色 (国网/南瑞 C 相规约色)
  '#38bdf8', // 5. 天蓝色
  '#c084fc', // 6. 浅紫色
  '#f97316', // 7. 亮橙色
  '#ffffff'  // 8. 亮纯白
];

// 归一化提取当前组件配置的多测点
const configuredPoints = computed<ScadaChartPoint[]>(() => {
  const cp = props.component.customProps || {};
  const mapping = props.component.data?.mapping || {};

  if (Array.isArray(cp.points) && cp.points.length > 0) {
    return cp.points.map((p: any, idx: number) => ({
      id: Number(p.id || p.pointId || 101),
      name: p.name || `测点 ${idx + 1}`,
      category: (p.category || 'yc').toLowerCase() as 'yc' | 'dd',
      color: p.color || nariPhaseColors[idx % nariPhaseColors.length],
      unit: p.unit || cp.unit || '',
      facName: p.facName,
      bayName: p.bayName,
      devName: p.devName
    }));
  }

  // 单点兜底
  const fallbackId = Number(mapping.pointId || cp.pointId || 101);
  const def = findScadaPointDef(fallbackId);
  const cat = (mapping.pointCategory === 'dd' || def.category === 'dd' ? 'dd' : 'yc') as 'yc' | 'dd';

  return [
    {
      id: fallbackId,
      name: mapping.pointName || cp.pointName || def.point?.name || 'A相电流',
      category: cat,
      color: '#00f2ff',
      unit: mapping.unit || cp.unit || def.point?.unit || 'A'
    }
  ];
});

const formatLocalDate = (d: Date): string => {
  const pad = (n: number) => (n < 10 ? '0' + n : String(n));
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

const getTodayStr = (): string => formatLocalDate(new Date());

const getDayAxisInterval = (widthPx: number, fontSize: number): number => {
  const plotWidth = Math.max(80, widthPx - 70);
  const minSlotWidth = Math.max(40, fontSize * 4.5);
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

// 今日曲线历史数据映射 (key: 测点ID, value: 全量 [0..86400] 点集)
interface TodayCurveEntry {
  offsetSec: number;
  time: string;
  isNull: boolean;
  value: number | null;
}

const todayCurveMap = ref<Map<string, TodayCurveEntry[]>>(new Map());
const currentDayStr = ref<string>(getTodayStr());
const runtimeStatusHint = ref<string>('');
const getPointMapKey = (pt: Pick<ScadaChartPoint, 'id' | 'category'>): string =>
  `${(pt.category || 'yc').toLowerCase()}:${Number(pt.id)}`;

const getUniqueSeriesNames = (pts: ScadaChartPoint[]): string[] => {
  const baseNames = pts.map(p => (p.name || `#${p.id}`).trim());
  const counts = new Map<string, number>();
  baseNames.forEach(n => counts.set(n, (counts.get(n) || 0) + 1));

  const used = new Map<string, number>();
  return pts.map((pt, idx) => {
    const base = baseNames[idx];
    let candidate = (counts.get(base) || 0) > 1
      ? `${base} (${pt.devName ? `${pt.devName}-` : ''}#${pt.id})`
      : base;
    const seen = used.get(candidate) || 0;
    used.set(candidate, seen + 1);
    if (seen > 0) {
      candidate = `${candidate} [${seen + 1}]`;
    }
    return candidate;
  });
};

// 读取单个测点瞬时值 (用于实时柱状图及编辑态基线参考值)
const readPointLiveValue = (pt: ScadaChartPoint, fallbackIndex: number = 0): number => {
  let val: number | undefined;
  if (pt.category === 'dd') {
    val = getFastLiveDd(pt.id);
  } else {
    val = getFastLiveYc(pt.id);
  }

  if (val !== undefined && typeof val === 'number' && !isNaN(val)) {
    return Number(val.toFixed(2));
  }

  // 基线拟真稳定工模值
  const base = 220 + (fallbackIndex * 35) + ((pt.id % 17) * 4.2);
  return Number(base.toFixed(2));
};

// 生成静态编辑态今日预览曲线 (编辑界面完全静态，X 轴固定展示今日 00:00~24:00)
const generateStaticEditorPoints = () => {
  const pts = configuredPoints.value;
  const today = getTodayStr();
  currentDayStr.value = today;
  runtimeStatusHint.value = '';

  const now = new Date();
  const nowOffsetSec = Math.max(3600, now.getHours() * 3600 + now.getMinutes() * 60 + now.getSeconds());
  const pace = Math.max(60, Number(props.component.customProps?.timePace) || 300);

  const nextMap = new Map<string, TodayCurveEntry[]>();

  pts.forEach((pt, idx) => {
    const list: TodayCurveEntry[] = [];
    const rawLive = readPointLiveValue(pt, idx);
    const baseVal = rawLive === 0 ? (220 + idx * 35) : rawLive;
    const phaseOffset = idx * (Math.PI / 3);

    for (let sec = 0; sec <= nowOffsetSec; sec += pace) {
      const angle = (sec / FULL_DAY_SECONDS) * Math.PI * 4 + phaseOffset;
      const delta = Math.sin(angle) * (Math.max(10, Math.abs(baseVal)) * 0.06);
      const val = Number((baseVal + delta).toFixed(2));
      list.push({
        offsetSec: sec,
        time: `${today} ${formatDayOffsetHHMMSS(sec)}`,
        isNull: false,
        value: val
      });
    }
    nextMap.set(getPointMapKey(pt), list);
  });

  todayCurveMap.value = nextMap;
};

// 1. 今日曲线运行态查询：批量拉取今日 00:00:00~23:59:59 全部配置曲线，每分钟刷新一次
const fetchTodayCurves = async () => {
  if (isDisposed || !props.previewMode || props.component.type !== 'chart-realtime-curve') return;

  const pts = configuredPoints.value;
  const uniqueIds = Array.from(new Set(pts.map(p => Number(p.id)).filter(id => !isNaN(id) && id > 0)));
  if (uniqueIds.length === 0) {
    todayCurveMap.value = new Map();
    runtimeStatusHint.value = '未配置关联测点';
    updateChart();
    return;
  }

  if (activeAbortController) {
    try { activeAbortController.abort(); } catch {}
    activeAbortController = null;
  }
  const controller = new AbortController();
  activeAbortController = controller;

  const today = getTodayStr();
  currentDayStr.value = today;
  const cp = props.component.customProps || {};
  const paceSec = Math.max(60, Number(cp.timePace) || 300);

  try {
    const res = await queryScadaHistorySample({
      ids: uniqueIds,
      start_time: `${today} 00:00:00`,
      end_time: `${today} 23:59:59`,
      mode: 'curve',
      time_pace: paceSec,
      signal: controller.signal
    });

    if (activeAbortController === controller) {
      activeAbortController = null;
    }

    if (res.aborted || isDisposed) return;

    if (!res.success) {
      runtimeStatusHint.value = res.error || '今日曲线数据获取失败';
      updateChart();
      return;
    }

    const seriesList = res.series || [];
    const nextMap = new Map<string, TodayCurveEntry[]>();
    let totalValidCount = 0;

    pts.forEach(pt => {
      const targetSeries =
        seriesList.find(s => Number(s.id) === Number(pt.id) && s.kind === pt.category) ||
        seriesList.find(s => Number(s.id) === Number(pt.id));

      if (targetSeries && targetSeries.ok && Array.isArray(targetSeries.points)) {
        // 仅保留有效数值节点并按时间排序，减少 DOM/内存占用并彻底消除空值断档造成的虚浮
        const entries: TodayCurveEntry[] = [];
        targetSeries.points.forEach(rawPt => {
          const offsetSec = computePointOffsetSec(rawPt, today);
          const isNull = Boolean(rawPt.is_null || rawPt.value === null || rawPt.value === undefined);
          const numVal = isNull ? null : Number(rawPt.value);
          if (!isNull && numVal !== null && !isNaN(numVal)) {
            totalValidCount++;
            entries.push({
              offsetSec,
              time: rawPt.time || `${today} ${formatDayOffsetHHMMSS(offsetSec)}`,
              isNull: false,
              value: numVal
            });
          }
        });
        entries.sort((a, b) => a.offsetSec - b.offsetSec);
        nextMap.set(getPointMapKey(pt), entries);
      } else {
        nextMap.set(getPointMapKey(pt), []);
      }
    });

    todayCurveMap.value = nextMap;
    runtimeStatusHint.value = totalValidCount === 0 ? '今日暂无有效历史采样数据' : '';
    updateChart();
  } catch {
    if (activeAbortController === controller) {
      activeAbortController = null;
    }
    if (!controller.signal.aborted && !isDisposed) {
      runtimeStatusHint.value = '今日曲线请求异常';
      updateChart();
    }
  }
};

// 2. 实时柱状图采样刷新
const sampleBarTick = () => {
  if (isDisposed || !props.previewMode) return;
  updateChart();
};

// 构建纯图形 ECharts 配置：今日曲线全天 00:00~24:00，横纵坐标紧挨边框，亮白色高清文字
const buildOptions = (): echarts.EChartsOption => {
  const comp = props.component;
  const cp = comp.customProps || {};
  const style = comp.style || {};
  const isCurve = comp.type === 'chart-realtime-curve';
  const pts = configuredPoints.value;
  const seriesNames = getUniqueSeriesNames(pts);
  const primaryUnit = cp.unit || style.unit || (pts[0]?.unit) || '';

  // 纯黑背景或自定义背景
  const bgColor = style.fill && style.fill !== 'transparent' ? style.fill : '#000000';
  const gridLineColor = '#1f293d';
  const axisLineColor = '#64748b';
  const axisFontFamily = '"Noto Sans CJK SC", "WenQuanYi Micro Hei", "Liberation Sans", sans-serif';

  // Y 轴范围自适应或固定（严格排除 null / NaN / 非法倒挂区间）
  const rawYMin = cp.yAxisMin;
  const rawYMax = cp.yAxisMax;
  let yMin = rawYMin !== undefined && rawYMin !== null && rawYMin !== '' && !isNaN(Number(rawYMin))
    ? Number(rawYMin)
    : undefined;
  let yMax = rawYMax !== undefined && rawYMax !== null && rawYMax !== '' && !isNaN(Number(rawYMax))
    ? Number(rawYMax)
    : undefined;
  if (yMin !== undefined && yMax !== undefined && yMin >= yMax) {
    yMin = undefined;
    yMax = undefined;
  }

  if (isCurve) {
    const baseAxisFontSize = Math.max(11, Number(cp.axisFontSize || 12));
    const axisFontSize = scalePx(baseAxisFontSize);
    const axisInterval = getDayAxisInterval(chartWidth.value * previewZoomScale.value, baseAxisFontSize);

    const series: echarts.SeriesOption[] = pts.map((pt, idx) => {
      const entries = todayCurveMap.value.get(getPointMapKey(pt)) || [];
      const dataPairs: Array<[number, number | null]> = entries.map(item => [item.offsetSec, item.value]);
      const color = pt.color || nariPhaseColors[idx % nariPhaseColors.length];
      const isHex6 = /^#[0-9a-fA-F]{6}$/.test(color);

      return {
        name: seriesNames[idx],
        type: 'line',
        // 直接直线连接所有真实数据节点：无样条过冲虚浮，大幅降低 SVG 贝塞尔计算开销
        smooth: cp.smooth === true ? 0.25 : false,
        showSymbol: entries.length === 1,
        symbol: 'circle',
        symbolSize: 5,
        emphasis: {
          focus: 'none',
          scale: false
        },
        connectNulls: true,
        lineStyle: {
          width: Number(cp.lineWidth) || 2,
          color
        },
        itemStyle: {
          color
        },
        areaStyle: cp.showArea === true ? {
          color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
            { offset: 0, color: isHex6 ? `${color}35` : 'rgba(0, 242, 255, 0.22)' },
            { offset: 1, color: isHex6 ? `${color}03` : 'rgba(0, 242, 255, 0.01)' }
          ])
        } : undefined,
        data: dataPairs
      };
    });

    return {
      backgroundColor: bgColor,
      animation: false,
      animationDuration: 0,
      animationDurationUpdate: 0,
      textStyle: {
        fontFamily: axisFontFamily
      },
      // 横纵坐标紧挨边框，右侧预留少量边距确保 24:00 尾刻度完整显示
      grid: {
        top: pts.length > 1 && cp.showLegend === true ? Math.round(scalePx(26)) : Math.round(scalePx(12)),
        right: Math.max(24, Math.round(axisFontSize * 2.2)),
        bottom: Math.max(8, Math.round(axisFontSize - 2)),
        left: Math.max(8, Math.round(axisFontSize - 2)),
        containLabel: true
      },
      // 多测点且显式开启时紧凑右上角显示微型图例
      legend: pts.length > 1 && cp.showLegend === true ? {
        top: 2,
        right: 6,
        icon: 'roundRect',
        itemWidth: Math.round(scalePx(10)),
        itemHeight: 3,
        textStyle: {
          color: '#ffffff',
          fontSize: scalePx(11),
          fontFamily: axisFontFamily,
          fontWeight: 'normal'
        }
      } : undefined,
      tooltip: {
        trigger: 'axis',
        triggerOn: 'mousemove|click',
        alwaysShowContent: false,
        enterable: false,
        transitionDuration: 0,
        backgroundColor: 'transparent',
        borderWidth: 0,
        padding: 0,
        axisPointer: {
          type: 'cross',
          snap: true,
          label: {
            show: false
          },
          lineStyle: {
            color: 'rgba(0, 242, 255, 0.65)',
            type: 'dashed',
            width: 1
          },
          crossStyle: {
            color: 'rgba(0, 242, 255, 0.45)',
            type: 'dashed',
            width: 1
          }
        },
        formatter: (params: any) => {
          if (!props.previewMode || !Array.isArray(params) || params.length === 0) {
            hoverTip.value = null;
            return '';
          }
          const first = params[0];
          const offsetSec = Number(
            Array.isArray(first.value) ? first.value[0] : (first.axisValue ?? 0)
          );
          const firstPt = pts[first.seriesIndex] || pts[0];
          const matchedEntry = firstPt
            ? (todayCurveMap.value.get(getPointMapKey(firstPt)) || [])[first.dataIndex]
            : undefined;
          const timeText = matchedEntry?.time || `${currentDayStr.value} ${formatDayOffsetHHMMSS(offsetSec)}`;

          const items: ChartHoverTipItem[] = params.map((item: any) => {
            const pt = pts[item.seriesIndex] || pts[0];
            const u = pt?.unit || primaryUnit;
            const rawVal = Array.isArray(item.value) ? item.value[1] : item.value;
            const catLabel = (pt?.category || 'yc').toUpperCase();
            return {
              typeLabel: catLabel,
              name: item.seriesName || pt?.name || `#${pt?.id ?? ''}`,
              valueText: rawVal === null || rawVal === undefined ? '--' : `${rawVal}${u ? ' ' + u : ''}`,
              color: typeof item.color === 'string' ? item.color : (pt?.color || '#00f2ff')
            };
          });

          const pos = computeHoverTipPos(lastPointerClient.x, lastPointerClient.y, items.length);
          hoverTip.value = {
            x: pos.x,
            y: pos.y,
            timeText,
            items
          };
          return '';
        }
      },
      xAxis: {
        type: 'value',
        min: 0,
        max: FULL_DAY_SECONDS,
        interval: axisInterval,
        axisLine: {
          show: true,
          lineStyle: { color: axisLineColor, width: 1 }
        },
        axisTick: {
          show: true,
          length: 3,
          lineStyle: { color: axisLineColor }
        },
        // 全天 00:00~24:00：按宽度自适应稀化，首尾(00:00 与 24:00)始终强制显示
        axisLabel: {
          color: '#ffffff',
          fontSize: axisFontSize,
          fontFamily: axisFontFamily,
          fontWeight: 'normal',
          margin: Math.round(scalePx(6)),
          showMinLabel: true,
          showMaxLabel: true,
          hideOverlap: false,
          formatter: (val: number) => formatDayOffsetHHMM(val)
        },
        splitLine: {
          show: true,
          lineStyle: { color: gridLineColor, type: 'dashed' }
        }
      },
      yAxis: {
        type: 'value',
        scale: true,
        splitNumber: 4,
        min: yMin,
        max: yMax,
        axisLine: {
          show: true,
          lineStyle: { color: axisLineColor, width: 1 }
        },
        axisTick: {
          show: true,
          length: 3,
          lineStyle: { color: axisLineColor }
        },
        axisLabel: {
          color: '#ffffff',
          fontSize: axisFontSize,
          fontFamily: axisFontFamily,
          fontWeight: 'normal',
          margin: Math.round(scalePx(6))
        },
        splitLine: {
          show: true,
          lineStyle: { color: gridLineColor, type: 'dashed' }
        }
      },
      series
    };
  } else {
    // 实时多测点柱状图 (纯图形，无标题头，横纵坐标紧挨边框，防遮挡恰当间距，亮白色高对比文字)
    const categoryNames = pts.map(p => p.name || `#${p.id}`);
    const xFontSize = scalePx(Math.max(11, Number(cp.xAxisFontSize || cp.axisFontSize || 12)));
    const yFontSize = scalePx(Math.max(11, Number(cp.yAxisFontSize || cp.axisFontSize || 12)));
    const valFontSize = scalePx(Number(cp.valueFontSize || 11));

    const barData = pts.map((pt, idx) => {
      const curVal = readPointLiveValue(pt, idx);
      const color = pt.color || nariPhaseColors[idx % nariPhaseColors.length];
      const isHex6 = /^#[0-9a-fA-F]{6}$/.test(color);
      return {
        value: curVal,
        itemStyle: {
          color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
            { offset: 0, color },
            { offset: 1, color: isHex6 ? `${color}40` : 'rgba(0, 242, 255, 0.2)' }
          ]),
          borderRadius: [2, 2, 0, 0],
          borderColor: color,
          borderWidth: 1
        }
      };
    });

    return {
      backgroundColor: bgColor,
      animation: false,
      textStyle: {
        fontFamily: axisFontFamily
      },
      // 适当增加边框间距，恰好不遮挡柱顶数字与横纵轴标签
      grid: {
        top: cp.showValueLabel !== false ? Math.max(26, Math.round(valFontSize + scalePx(14))) : Math.round(scalePx(12)),
        right: Math.round(scalePx(14)),
        bottom: Math.max(22, Math.round(xFontSize + scalePx(10))),
        left: Math.round(scalePx(12)),
        containLabel: true
      },
      tooltip: {
        trigger: 'item',
        triggerOn: 'mousemove|click',
        transitionDuration: 0,
        backgroundColor: 'transparent',
        borderWidth: 0,
        padding: 0,
        formatter: (params: any) => {
          if (!props.previewMode || !params) {
            hoverTip.value = null;
            return '';
          }
          const pt = pts[params.dataIndex];
          const ptName = pt?.name || params.name;
          const ptUnit = pt?.unit || '';
          const catLabel = (pt?.category || 'yc').toUpperCase();
          const items: ChartHoverTipItem[] = [{
            typeLabel: catLabel,
            name: ptName,
            valueText: `${params.value}${ptUnit ? ' ' + ptUnit : ''}`,
            color: pt?.color || '#00f2ff'
          }];
          const pos = computeHoverTipPos(lastPointerClient.x, lastPointerClient.y, 1);
          hoverTip.value = {
            x: pos.x,
            y: pos.y,
            items
          };
          return '';
        }
      },
      xAxis: {
        type: 'category',
        data: categoryNames,
        axisLine: {
          show: true,
          lineStyle: { color: axisLineColor, width: 1 }
        },
        axisTick: {
          show: true,
          alignWithLabel: true,
          length: 4,
          lineStyle: { color: axisLineColor }
        },
        axisLabel: {
          color: '#ffffff',
          fontSize: xFontSize,
          fontFamily: axisFontFamily,
          fontWeight: 'normal',
          interval: 0,
          margin: Math.round(scalePx(6)),
          hideOverlap: true
        }
      },
      yAxis: {
        type: 'value',
        scale: true,
        splitNumber: 4,
        min: yMin,
        max: yMax,
        axisLine: {
          show: true,
          lineStyle: { color: axisLineColor, width: 1 }
        },
        axisTick: {
          show: true,
          length: 3,
          lineStyle: { color: axisLineColor }
        },
        axisLabel: {
          color: '#ffffff',
          fontSize: yFontSize,
          fontFamily: axisFontFamily,
          fontWeight: 'normal',
          margin: Math.round(scalePx(6))
        },
        splitLine: {
          show: true,
          lineStyle: { color: gridLineColor, type: 'dashed' }
        }
      },
      series: [
        {
          name: comp.customProps?.title || comp.name,
          type: 'bar',
          barWidth: Number(cp.barWidth) || 26,
          label: {
            show: cp.showValueLabel !== false,
            position: 'top',
            color: '#ffffff',
            fontSize: valFontSize,
            fontFamily: axisFontFamily,
            fontWeight: 'normal',
            distance: Math.round(scalePx(4)),
            formatter: (params: any) => {
              return `${params.value}`;
            }
          },
          data: barData
        }
      ]
    };
  }
};

// 更新图表 (始终采用同步 notMerge: true，确保点集更新即时重绘不丢帧)
const updateChart = () => {
  if (isDisposed || !chartInstance) return;
  try {
    const opt = buildOptions();
    chartInstance.setOption(opt, {
      notMerge: true
    });
  } catch {
    // ECharts update guard
  }
};

  // 初始化图表 (采用原生 SVG 矢量渲染器，在凝思 Electron 软渲染与 CSS zoom 下文字/坐标轴 1:1 矢量光栅化，彻底消除 2x Canvas 降采样模糊)
  const initChart = () => {
    if (!chartRef.value || isDisposed) return;
    if (chartInstance) {
      chartInstance.dispose();
      chartInstance = null;
    }

    chartWidth.value = chartRef.value.clientWidth || 360;
    attachPointerSync(chartRef.value);

    chartInstance = echarts.init(chartRef.value, undefined, {
      renderer: 'svg'
    });

    chartInstance.on('hideTip', clearHoverTip);
    chartInstance.on('globalout', clearHoverTip);

    const opt = buildOptions();
    chartInstance.setOption(opt, { notMerge: true });
  };

// 启动或停止采样定时器 (编辑态绝不启动定时器；今日曲线运行态固定每 1 分钟查询一次历史库)
const setupSamplingLifecycle = () => {
  if (sampleTimer) {
    clearInterval(sampleTimer);
    sampleTimer = null;
  }
  if (activeAbortController) {
    try { activeAbortController.abort(); } catch {}
    activeAbortController = null;
  }

  const isCurve = props.component.type === 'chart-realtime-curve';

  if (!props.previewMode) {
    runtimeStatusHint.value = '';
    if (isCurve) {
      generateStaticEditorPoints();
    }
    updateChart();
    return;
  }

  if (isCurve) {
    fetchTodayCurves();
    sampleTimer = setInterval(fetchTodayCurves, 60_000);
  } else {
    runtimeStatusHint.value = '';
    updateChart();
    const intervalMs = Math.max(500, (Number(props.component.customProps?.sampleInterval) || 1) * 1000);
    sampleTimer = setInterval(sampleBarTick, intervalMs);
  }
};

const getQuerySignature = (): string => {
  const cp = props.component.customProps || {};
  return JSON.stringify([
    props.previewMode,
    props.component.type,
    Number(cp.timePace || 300),
    props.component.type === 'chart-realtime-bar' ? Number(cp.sampleInterval || 1) : 0,
    configuredPoints.value.map(p => `${p.id}:${p.category}`)
  ]);
};

let lastQuerySignature = '';

onMounted(() => {
  isDisposed = false;
  lastQuerySignature = getQuerySignature();
  setupSamplingLifecycle();

  nextTick(() => {
    measureHostScale();
    nextTick(() => {
      initChart();
      if (chartInstance) {
        chartInstance.resize();
      }

      if (chartRef.value || hostRef.value) {
        let resizeRaf: number | null = null;
        resizeObserver = new ResizeObserver(() => {
          if (resizeRaf) cancelAnimationFrame(resizeRaf);
          resizeRaf = requestAnimationFrame(() => {
            if (!isDisposed && chartRef.value && chartInstance) {
              try {
                measureHostScale();
                refreshEffectiveCssZoom();
                const nextW = chartRef.value.clientWidth || 360;
                if (nextW !== chartWidth.value) {
                  chartWidth.value = nextW;
                  if (props.component.type === 'chart-realtime-curve') {
                    const axisFontSize = Math.max(11, Number(props.component.customProps?.axisFontSize || 12));
                    chartInstance.setOption({
                      xAxis: {
                        interval: getDayAxisInterval(nextW * previewZoomScale.value, axisFontSize)
                      }
                    });
                  }
                }
                chartInstance.resize();
              } catch {}
            }
            resizeRaf = null;
          });
        });
        if (chartRef.value) resizeObserver.observe(chartRef.value);
        if (hostRef.value) resizeObserver.observe(hostRef.value);
      }
    });
  });
});

// 监听画布缩放比例与预览缩放变化，实时同步 1:1 物理像素字体与 X 轴刻度稀疏度
watch(
  () => [effectiveScale.value, previewZoomScale.value],
  () => {
    nextTick(() => {
      if (isDisposed || !chartRef.value || !chartInstance) return;
      try {
        refreshEffectiveCssZoom();
        const nextW = chartRef.value.clientWidth || 360;
        chartWidth.value = nextW;
        updateChart();
        chartInstance.resize();
      } catch {}
    });
  }
);

// 统一监听配置与预览态变更：仅在查询签名变化时重启采集，纯视觉参数变更直接即时重绘
watch(
  () => [
    props.previewMode,
    props.component.type,
    props.component.customProps,
    props.component.style,
    props.component.data
  ],
  () => {
    const nextSig = getQuerySignature();
    if (nextSig !== lastQuerySignature) {
      lastQuerySignature = nextSig;
      setupSamplingLifecycle();
      return;
    }
    if (!props.previewMode && props.component.type === 'chart-realtime-curve') {
      generateStaticEditorPoints();
    }
    updateChart();
  },
  { deep: true }
);

onBeforeUnmount(() => {
  isDisposed = true;
  clearHoverTip();
  detachPointerSync();
  if (sampleTimer) {
    clearInterval(sampleTimer);
    sampleTimer = null;
  }
  if (activeAbortController) {
    try { activeAbortController.abort(); } catch {}
    activeAbortController = null;
  }
  if (resizeObserver) {
    resizeObserver.disconnect();
    resizeObserver = null;
  }
  if (chartInstance) {
    try {
      chartInstance.off('hideTip', clearHoverTip);
      chartInstance.off('globalout', clearHoverTip);
      chartInstance.dispose();
    } catch {}
    chartInstance = null;
  }
});
</script>

<template>
  <!-- 纯图形呈现：原生 SVG 渲染 + 缩放字号补偿 + 1:1 悬浮浮标 -->
  <div
    ref="hostRef"
    class="w-full h-full bg-[#000000] overflow-hidden select-none relative realtime-chart-host"
    @mouseleave="clearHoverTip"
  >
    <div ref="chartRef" class="origin-top-left" :style="chartSurfaceStyle" />
    <div
      v-if="previewMode && component.type === 'chart-realtime-curve' && runtimeStatusHint"
      class="absolute top-2 left-14 px-2 py-0.5 rounded bg-black/75 border border-slate-700 text-[11px] text-slate-300 pointer-events-none"
    >
      {{ runtimeStatusHint }}
    </div>

    <!-- 与遥测组件悬浮浮标完全一致的 1:1 原生高清浮标 (Teleport 到 body 彻底规避 CSS zoom 缩小与模糊) -->
    <Teleport to="body">
      <div
        v-if="previewMode && hoverTip"
        class="fixed z-[9999] pointer-events-none px-2.5 py-1.5 rounded bg-black/85 border border-slate-700/80 flex flex-col gap-1 text-sm font-sans whitespace-nowrap select-none"
        :style="{
          left: `${hoverTip.x}px`,
          top: `${hoverTip.y}px`
        }"
      >
        <div v-if="hoverTip.timeText" class="text-[13px] text-slate-300 font-normal">
          {{ hoverTip.timeText }}
        </div>
        <div
          v-for="(item, idx) in hoverTip.items"
          :key="idx"
          class="flex items-center gap-2 text-sm"
        >
          <span
            v-if="hoverTip.items.length > 1"
            class="inline-block w-2.5 h-2.5 rounded-xs shrink-0"
            :style="{ backgroundColor: item.color }"
          />
          <span class="text-[13px] font-mono font-bold shrink-0 text-cyan-300">
            [{{ item.typeLabel }}]
          </span>
          <span class="text-slate-100 text-sm font-medium">
            {{ item.name }}
          </span>
          <span class="text-cyan-300 text-sm font-mono font-bold ml-1">
            {{ item.valueText }}
          </span>
        </div>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
.realtime-chart-host :deep(canvas) {
  image-rendering: auto !important;
}
</style>
