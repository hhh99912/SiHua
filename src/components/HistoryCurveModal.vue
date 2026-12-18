<script setup lang="ts">
import { ref, shallowRef, computed, watch, onMounted, onBeforeUnmount, nextTick } from 'vue';
import * as echarts from 'echarts';
import {
  LineChart,
  Search,
  RefreshCw,
  Download,
  Printer,
  Calendar,
  Layers,
  Check,
  X,
  ChevronDown,
  ChevronRight,
  RotateCcw,
  Square,
  BookmarkPlus,
  Trash2,
  AlertTriangle,
  PanelLeftClose,
  PanelLeftOpen,
  Table2,
  BarChart3,
  Activity
} from 'lucide-vue-next';
import {
  scadaFacilities,
  loadLocalScadaConfigFile,
  fetchScadaConfig,
  queryScadaHistorySample,
  ScadaFacilityNode,
  ScadaHistorySamplePoint,
  ScadaHistorySampleSeries,
  ScadaSampleMode
} from '../utils/scadaClient';
import {
  requestScadaPrint,
  ScadaPrintDocument,
  ScadaPrintColumn,
  ScadaPrintCellValue
} from '../utils/printerService';

interface Props {
  visible?: boolean;
  isEmbedded?: boolean;
}

const props = withDefaults(defineProps<Props>(), {
  visible: true,
  isEmbedded: true
});

const emit = defineEmits<{
  (e: 'close'): void;
}>();

// ============================================================================
// 1. 类型定义与 PRS-7000 标准调色板
// ============================================================================
type PointCategory = 'yc' | 'dd';

interface TopologyPoint {
  readonly key: string; // `${category}:${id}`
  readonly id: number;
  readonly category: PointCategory;
  readonly name: string;
  readonly alias: string;
  readonly unit: string;
  readonly facId: number;
  readonly facName: string;
  readonly bayId: number;
  readonly bayName: string;
  readonly devId: number;
  readonly devName: string;
  readonly searchText: string;
}

interface SelectedChannel {
  key: string;
  id: number;
  category: PointCategory;
  name: string;
  alias: string;
  unit: string;
  devName: string;
  color: string;
  visible: boolean;
  lineStyle: 'solid' | 'dashed';
}

interface ChannelQueryResult {
  key: string;
  id: number;
  ok: boolean;
  exceedLimit: boolean;
  msg: string;
  kind: string;
  points: ScadaHistorySamplePoint[];
}

interface ChannelStatsRow {
  key: string;
  id: number;
  name: string;
  category: PointCategory;
  unit: string;
  devName: string;
  ok: boolean;
  msg: string;
  totalPoints: number;
  validCount: number;
  nullCount: number;
  completeness: string;
  minVal: number | null;
  minTime: string;
  maxVal: number | null;
  maxTime: string;
  avgVal: number | null;
  firstVal: number | null;
  lastVal: number | null;
  deltaVal: number | null;
  exactMinVal?: number | null;
  exactMinTime?: string;
  exactMaxVal?: number | null;
  exactMaxTime?: string;
}

interface CurveScheme {
  id: string;
  name: string;
  channels: Array<{
    key: string;
    id: number;
    category: PointCategory;
    name: string;
    unit: string;
    color: string;
    lineStyle: 'solid' | 'dashed';
  }>;
}

const PRS_CURVE_COLORS = [
  '#00f2ff', // 高亮青
  '#fbbf24', // A相黄
  '#22c55e', // B相绿
  '#ef4444', // C相红
  '#38bdf8', // 天蓝
  '#c084fc', // 亮紫
  '#f97316', // 橙色
  '#f8fafc'  // 纯白
];

const MAX_CHANNELS = 8;
const SCHEMES_STORAGE_KEY = 'prs7000_history_curve_schemes_v1';
const TABLE_ROW_PAGE_SIZE = 200;

// ============================================================================
// 2. 日期时间与查询参数状态
// ============================================================================
const pad2 = (n: number) => (n < 10 ? '0' + n : String(n));

const formatDateTime = (d: Date): string => {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
};

const formatDateOnly = (d: Date): string => {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
};

const parseDateTimeMs = (str: string): number => {
  if (!str) return 0;
  const normalized = str.trim().replace(' ', 'T');
  const ms = new Date(normalized).getTime();
  return isNaN(ms) ? 0 : ms;
};

const todayStr = formatDateOnly(new Date());
const startTimeStr = ref<string>(`${todayStr} 00:00:00`);
const endTimeStr = ref<string>(`${todayStr} 23:59:59`);
const activePreset = ref<string>('today');

const queryMode = ref<ScadaSampleMode>('curve');
const timePace = ref<number>(300); // 默认 5 分钟步长
const showDataPoints = ref<boolean>(false);
const enableDataZoom = ref<boolean>(true);
const showExtremeMarks = ref<boolean>(false);

const applyTimePreset = (presetId: string) => {
  activePreset.value = presetId;
  const now = new Date();
  if (presetId === 'today') {
    const day = formatDateOnly(now);
    startTimeStr.value = `${day} 00:00:00`;
    endTimeStr.value = `${day} 23:59:59`;
  } else if (presetId === 'yesterday') {
    const yest = new Date(now.getTime() - 86400 * 1000);
    const day = formatDateOnly(yest);
    startTimeStr.value = `${day} 00:00:00`;
    endTimeStr.value = `${day} 23:59:59`;
  } else if (presetId === '1h') {
    startTimeStr.value = formatDateTime(new Date(now.getTime() - 3600 * 1000));
    endTimeStr.value = formatDateTime(now);
  } else if (presetId === '6h') {
    startTimeStr.value = formatDateTime(new Date(now.getTime() - 6 * 3600 * 1000));
    endTimeStr.value = formatDateTime(now);
  } else if (presetId === '24h') {
    startTimeStr.value = formatDateTime(new Date(now.getTime() - 24 * 3600 * 1000));
    endTimeStr.value = formatDateTime(now);
  } else if (presetId === '3d') {
    const s = new Date(now.getTime() - 2 * 86400 * 1000);
    startTimeStr.value = `${formatDateOnly(s)} 00:00:00`;
    endTimeStr.value = `${formatDateOnly(now)} 23:59:59`;
  } else if (presetId === '7d') {
    const s = new Date(now.getTime() - 6 * 86400 * 1000);
    startTimeStr.value = `${formatDateOnly(s)} 00:00:00`;
    endTimeStr.value = `${formatDateOnly(now)} 23:59:59`;
  }
  if (selectedChannels.value.length > 0) {
    executeCurveQuery();
  }
};

const singleFullDayDate = computed<string | null>(() => {
  const m1 = startTimeStr.value.trim().match(/^(\d{4}-\d{2}-\d{2})\s+00:00:00$/);
  const m2 = endTimeStr.value.trim().match(/^(\d{4}-\d{2}-\d{2})\s+23:59:(?:59|00)$/);
  if (m1 && m2 && m1[1] === m2[1]) {
    return m1[1];
  }
  return null;
});

const selectedSpanHours = computed(() => {
  const s = parseDateTimeMs(startTimeStr.value);
  const e = parseDateTimeMs(endTimeStr.value);
  if (!s || !e || e <= s) return 0;
  return (e - s) / 3600000;
});

// ============================================================================
// 3. 物理拓扑点表目录树 (厂站 / 间隔 / 设备 / 测点，移除"全部"，直接按 YC / DD 检索)
// ============================================================================
const showSidebar = ref<boolean>(true);
const pointCategoryFilter = ref<PointCategory>('yc');
const treeSearchText = ref<string>('');
const isReloadingConfig = ref<boolean>(false);

const expandedFacs = ref<Set<number>>(new Set());
const expandedBays = ref<Set<number>>(new Set());
const expandedDevs = ref<Set<number>>(new Set());

const allTopologyPoints = computed<readonly TopologyPoint[]>(() => {
  const list: TopologyPoint[] = [];
  const facs: ScadaFacilityNode[] = scadaFacilities.value || [];
  for (const fac of facs) {
    const facId = Number(fac.fac_id ?? fac.id) || 0;
    const facName = fac.fac_name || fac.name || `厂站_${facId}`;
    for (const bay of fac.bays || []) {
      const bayId = Number(bay.bay_id ?? bay.id) || 0;
      const bayName = bay.bay_name || bay.name || `间隔_${bayId}`;
      const devs = bay.devices || bay.cb_devices || [];
      for (const dev of devs) {
        const devId = Number(dev.dev_id ?? dev.id) || 0;
        const devName = dev.dev_name || dev.name || `装置_${devId}`;

        const ycs = dev.yc_list || dev.yc_points || [];
        for (const yc of ycs) {
          const id = Number(yc.id);
          if (!id || isNaN(id)) continue;
          const name = yc.name || `遥测 ${id}`;
          const alias = yc.alias || '';
          list.push(
            Object.freeze({
              key: `yc:${id}`,
              id,
              category: 'yc',
              name,
              alias,
              unit: yc.unit || '',
              facId,
              facName,
              bayId,
              bayName,
              devId,
              devName,
              searchText: `${name} ${alias} ${id} ${devName} ${bayName} ${facName}`.toLowerCase()
            })
          );
        }

        const dds = dev.dd_list || dev.dd_points || [];
        for (const dd of dds) {
          const id = Number(dd.id);
          if (!id || isNaN(id)) continue;
          const name = dd.name || `电度 ${id}`;
          const alias = dd.alias || '';
          list.push(
            Object.freeze({
              key: `dd:${id}`,
              id,
              category: 'dd',
              name,
              alias,
              unit: dd.unit || 'kWh',
              facId,
              facName,
              bayId,
              bayName,
              devId,
              devName,
              searchText: `${name} ${alias} ${id} ${devName} ${bayName} ${facName}`.toLowerCase()
            })
          );
        }
      }
    }
  }
  return list;
});

interface TreeDevNode {
  id: number;
  name: string;
  points: TopologyPoint[];
}
interface TreeBayNode {
  id: number;
  name: string;
  devices: TreeDevNode[];
  pointCount: number;
}
interface TreeFacNode {
  id: number;
  name: string;
  bays: TreeBayNode[];
  pointCount: number;
}

const filteredTopologyTree = computed<TreeFacNode[]>(() => {
  const kw = treeSearchText.value.trim().toLowerCase();
  const cat = pointCategoryFilter.value;

  const facMap = new Map<number, { id: number; name: string; bays: Map<number, { id: number; name: string; devs: Map<number, TreeDevNode> }> }>();

  for (const pt of allTopologyPoints.value) {
    if (pt.category !== cat) continue;
    if (kw && !pt.searchText.includes(kw)) continue;

    let facEntry = facMap.get(pt.facId);
    if (!facEntry) {
      facEntry = { id: pt.facId, name: pt.facName, bays: new Map() };
      facMap.set(pt.facId, facEntry);
    }

    let bayEntry = facEntry.bays.get(pt.bayId);
    if (!bayEntry) {
      bayEntry = { id: pt.bayId, name: pt.bayName, devs: new Map() };
      facEntry.bays.set(pt.bayId, bayEntry);
    }

    let devEntry = bayEntry.devs.get(pt.devId);
    if (!devEntry) {
      devEntry = { id: pt.devId, name: pt.devName, points: [] };
      bayEntry.devs.set(pt.devId, devEntry);
    }
    devEntry.points.push(pt);
  }

  const result: TreeFacNode[] = [];
  for (const fac of facMap.values()) {
    const bays: TreeBayNode[] = [];
    let facPts = 0;
    for (const bay of fac.bays.values()) {
      const devices = Array.from(bay.devs.values());
      const bayPts = devices.reduce((sum, d) => sum + d.points.length, 0);
      if (bayPts > 0) {
        bays.push({ id: bay.id, name: bay.name, devices, pointCount: bayPts });
        facPts += bayPts;
      }
    }
    if (facPts > 0) {
      result.push({ id: fac.id, name: fac.name, bays, pointCount: facPts });
    }
  }
  return result;
});

const categoryPointCount = computed(() => {
  const cat = pointCategoryFilter.value;
  let count = 0;
  for (const pt of allTopologyPoints.value) {
    if (pt.category === cat) count++;
  }
  return count;
});

const ensureDefaultTreeExpanded = () => {
  const tree = filteredTopologyTree.value;
  if (tree.length > 0 && expandedFacs.value.size === 0) {
    expandedFacs.value = new Set([tree[0].id]);
    if (tree[0].bays.length > 0) {
      expandedBays.value = new Set([tree[0].bays[0].id]);
      if (tree[0].bays[0].devices.length > 0) {
        expandedDevs.value = new Set([tree[0].bays[0].devices[0].id]);
      }
    }
  }
};

const toggleFacExpand = (id: number) => {
  const next = new Set(expandedFacs.value);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  expandedFacs.value = next;
};
const toggleBayExpand = (id: number) => {
  const next = new Set(expandedBays.value);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  expandedBays.value = next;
};
const toggleDevExpand = (id: number) => {
  const next = new Set(expandedDevs.value);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  expandedDevs.value = next;
};

watch(pointCategoryFilter, () => {
  const tree = filteredTopologyTree.value;
  if (tree.length > 0) {
    if (!tree.some(f => expandedFacs.value.has(f.id))) {
      expandedFacs.value = new Set([tree[0].id]);
    }
    const firstFac = tree[0];
    if (firstFac.bays.length > 0 && !firstFac.bays.some(b => expandedBays.value.has(b.id))) {
      expandedBays.value = new Set([firstFac.bays[0].id]);
    }
    if (firstFac.bays[0]?.devices.length > 0 && !firstFac.bays[0].devices.some(d => expandedDevs.value.has(d.id))) {
      expandedDevs.value = new Set([firstFac.bays[0].devices[0].id]);
    }
  }
});

const handleReloadConfig = async () => {
  if (isReloadingConfig.value) return;
  isReloadingConfig.value = true;
  try {
    const res = await fetchScadaConfig();
    if (!res.success) {
      await loadLocalScadaConfigFile();
    }
    ensureDefaultTreeExpanded();
  } finally {
    isReloadingConfig.value = false;
  }
};

// ============================================================================
// 4. 已选曲线通道管理 & 曲线组方案保存
// ============================================================================
const selectedChannels = ref<SelectedChannel[]>([]);
const savedSchemes = ref<CurveScheme[]>([]);
const showSchemeDialog = ref<boolean>(false);
const newSchemeName = ref<string>('');
const channelLimitHint = ref<string>('');

const selectedChannelKeysSet = computed(() => new Set(selectedChannels.value.map(c => c.key)));

const loadSavedSchemes = () => {
  try {
    const raw = localStorage.getItem(SCHEMES_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        savedSchemes.value = parsed;
      }
    }
  } catch {}
};

const persistSchemes = () => {
  try {
    localStorage.setItem(SCHEMES_STORAGE_KEY, JSON.stringify(savedSchemes.value));
  } catch {}
};

const isPointSelected = (key: string) => selectedChannelKeysSet.value.has(key);

const addOrToggleChannel = (pt: TopologyPoint) => {
  channelLimitHint.value = '';
  const idx = selectedChannels.value.findIndex(c => c.key === pt.key);
  if (idx >= 0) {
    selectedChannels.value.splice(idx, 1);
    return;
  }
  if (selectedChannels.value.length >= MAX_CHANNELS) {
    channelLimitHint.value = `最多支持同时叠加 ${MAX_CHANNELS} 条历史曲线`;
    return;
  }
  const usedColors = new Set(selectedChannels.value.map(c => c.color));
  const nextColor =
    PRS_CURVE_COLORS.find(c => !usedColors.has(c)) ||
    PRS_CURVE_COLORS[selectedChannels.value.length % PRS_CURVE_COLORS.length];

  selectedChannels.value.push({
    key: pt.key,
    id: pt.id,
    category: pt.category,
    name: pt.name,
    alias: pt.alias,
    unit: pt.unit,
    devName: pt.devName,
    color: nextColor,
    visible: true,
    lineStyle: 'solid'
  });
};

const removeChannel = (key: string) => {
  selectedChannels.value = selectedChannels.value.filter(c => c.key !== key);
  channelLimitHint.value = '';
};

const clearAllChannels = () => {
  selectedChannels.value = [];
  channelResultsMap.value = new Map();
  exactMaxMinMap.value = new Map();
  queryErrorMsg.value = '';
  queryNoticeMsg.value = '';
  updateChart();
};

const saveCurrentAsScheme = () => {
  const name = newSchemeName.value.trim();
  if (!name || selectedChannels.value.length === 0) return;
  const scheme: CurveScheme = {
    id: `scheme_${Date.now()}`,
    name,
    channels: selectedChannels.value.map(c => ({
      key: c.key,
      id: c.id,
      category: c.category,
      name: c.name,
      unit: c.unit,
      color: c.color,
      lineStyle: c.lineStyle
    }))
  };
  savedSchemes.value.unshift(scheme);
  persistSchemes();
  newSchemeName.value = '';
  showSchemeDialog.value = false;
};

const applyScheme = (scheme: CurveScheme) => {
  const next: SelectedChannel[] = [];
  for (const item of scheme.channels) {
    const pt = allTopologyPoints.value.find(p => p.key === item.key || p.id === item.id);
    next.push({
      key: pt?.key || item.key,
      id: item.id,
      category: item.category,
      name: pt?.name || item.name,
      alias: pt?.alias || '',
      unit: pt?.unit || item.unit || '',
      devName: pt?.devName || '',
      color: item.color,
      visible: true,
      lineStyle: item.lineStyle || 'solid'
    });
  }
  selectedChannels.value = next.slice(0, MAX_CHANNELS);
  if (selectedChannels.value.length > 0) {
    executeCurveQuery();
  }
};

const deleteScheme = (id: string) => {
  savedSchemes.value = savedSchemes.value.filter(s => s.id !== id);
  persistSchemes();
};

// ============================================================================
// 5. 核心历史测点采样请求 (使用 shallowRef 避免数万采样点产生 Vue Proxy 内存开销)
// ============================================================================
const isQuerying = ref<boolean>(false);
const isQueryingMaxMin = ref<boolean>(false);
const queryErrorMsg = ref<string>('');
const queryNoticeMsg = ref<string>('');
const lastQueryCostMs = ref<number>(0);
const lastExecutedMode = ref<ScadaSampleMode>('curve');
const lastRangeBoundsMs = ref<{ start: number; end: number }>({
  start: parseDateTimeMs(startTimeStr.value),
  end: parseDateTimeMs(endTimeStr.value)
});

const channelResultsMap = shallowRef<Map<string, ChannelQueryResult>>(new Map());
const exactMaxMinMap = shallowRef<Map<string, { minVal: number | null; minTime: string; maxVal: number | null; maxTime: string }>>(new Map());

let activeAbortController: AbortController | null = null;
let maxMinAbortController: AbortController | null = null;
let isDisposed = false;

const stopActiveQuery = () => {
  if (activeAbortController) {
    try { activeAbortController.abort(); } catch {}
    activeAbortController = null;
  }
  if (maxMinAbortController) {
    try { maxMinAbortController.abort(); } catch {}
    maxMinAbortController = null;
  }
  isQuerying.value = false;
  isQueryingMaxMin.value = false;
  if (!isDisposed) {
    queryNoticeMsg.value = '查询已手动取消';
  }
};

const executeCurveQuery = async () => {
  if (selectedChannels.value.length === 0) {
    queryErrorMsg.value = '请先从左侧列表勾选至少 1 个遥测或电度测点';
    return;
  }

  const startMs = parseDateTimeMs(startTimeStr.value);
  const endMs = parseDateTimeMs(endTimeStr.value);
  if (!startMs || !endMs || endMs <= startMs) {
    queryErrorMsg.value = '起止时间格式无效或结束时间早于开始时间';
    return;
  }

  if (activeAbortController) {
    try { activeAbortController.abort(); } catch {}
  }
  const controller = new AbortController();
  activeAbortController = controller;

  queryErrorMsg.value = '';
  queryNoticeMsg.value = '';
  exactMaxMinMap.value = new Map();

  const hasDd = selectedChannels.value.some(c => c.category === 'dd');
  let effectiveMode: ScadaSampleMode = queryMode.value === 'common' ? 'common' : 'curve';
  if (hasDd && effectiveMode === 'common' && (endMs - startMs) > 24 * 3600 * 1000) {
    effectiveMode = 'curve';
    queryMode.value = 'curve';
    queryNoticeMsg.value = '包含电度测点且时间跨度超过 24 小时，已按接口规范自动采用等间隔曲线模式';
  }

  const ycIds = Array.from(new Set(selectedChannels.value.filter(c => c.category === 'yc').map(c => c.id)));
  const ddIds = Array.from(new Set(selectedChannels.value.filter(c => c.category === 'dd').map(c => c.id)));

  isQuerying.value = true;
  const t0 = performance.now();

  try {
    const res = await queryScadaHistorySample({
      yc_ids: ycIds,
      dd_ids: ddIds,
      start_time: startTimeStr.value.trim(),
      end_time: endTimeStr.value.trim(),
      mode: effectiveMode,
      time_pace: effectiveMode === 'curve' ? Math.max(60, Number(timePace.value) || 300) : undefined,
      timeout_ms: 25000,
      signal: controller.signal
    });

    if (activeAbortController === controller) {
      activeAbortController = null;
    }
    if (res.aborted || isDisposed) return;

    lastQueryCostMs.value = Math.round(performance.now() - t0);
    lastExecutedMode.value = effectiveMode;
    lastRangeBoundsMs.value = { start: startMs, end: endMs };

    const nextMap = new Map<string, ChannelQueryResult>();
    const seriesList: ScadaHistorySampleSeries[] = res.series || [];

    let okCount = 0;
    let failCount = 0;
    let exceedCount = 0;

    selectedChannels.value.forEach(ch => {
      const matched =
        seriesList.find(s => Number(s.id) === ch.id && s.kind === ch.category) ||
        seriesList.find(s => Number(s.id) === ch.id);

      if (matched) {
        if (matched.ok) okCount++;
        else failCount++;
        if (matched.exceed_limit) exceedCount++;

        nextMap.set(ch.key, {
          key: ch.key,
          id: ch.id,
          ok: matched.ok,
          exceedLimit: Boolean(matched.exceed_limit),
          msg: matched.msg || (matched.ok ? 'success' : '采样查询失败'),
          kind: matched.kind || ch.category,
          points: Array.isArray(matched.points) ? matched.points : []
        });
      } else {
        failCount++;
        nextMap.set(ch.key, {
          key: ch.key,
          id: ch.id,
          ok: false,
          exceedLimit: false,
          msg: res.error || '未返回该测点数据',
          kind: ch.category,
          points: []
        });
      }
    });

    channelResultsMap.value = nextMap;
    tableDisplayLimit.value = TABLE_ROW_PAGE_SIZE;

    if (!res.success && okCount === 0) {
      queryErrorMsg.value = res.error || '所有选中测点查询均失败，请确认后台历史采样配置';
    } else if (failCount > 0) {
      queryNoticeMsg.value = `部分测点未配置历史采样（成功 ${okCount} 个，异常 ${failCount} 个）`;
    } else if (exceedCount > 0) {
      queryNoticeMsg.value = '部分曲线点数超出后台单次上限已被截断，可适当调大采样步长';
    }

    updateChart();
  } catch (err: any) {
    if (activeAbortController === controller) {
      activeAbortController = null;
    }
    if (!controller.signal.aborted && !isDisposed) {
      queryErrorMsg.value = err?.message || '历史曲线查询请求异常';
      updateChart();
    }
  } finally {
    isQuerying.value = false;
  }
};

const executeMaxMinVerify = async () => {
  if (selectedChannels.value.length === 0 || isQueryingMaxMin.value) return;
  if (maxMinAbortController) {
    try { maxMinAbortController.abort(); } catch {}
  }
  const controller = new AbortController();
  maxMinAbortController = controller;
  isQueryingMaxMin.value = true;

  const ycIds = Array.from(new Set(selectedChannels.value.filter(c => c.category === 'yc').map(c => c.id)));
  const ddIds = Array.from(new Set(selectedChannels.value.filter(c => c.category === 'dd').map(c => c.id)));

  try {
    const res = await queryScadaHistorySample({
      yc_ids: ycIds,
      dd_ids: ddIds,
      start_time: startTimeStr.value.trim(),
      end_time: endTimeStr.value.trim(),
      mode: 'max_min',
      timeout_ms: 20000,
      signal: controller.signal
    });
    if (res.aborted || isDisposed) return;

    const next = new Map<string, { minVal: number | null; minTime: string; maxVal: number | null; maxTime: string }>();
    const seriesList = res.series || [];
    selectedChannels.value.forEach(ch => {
      const matched =
        seriesList.find(s => Number(s.id) === ch.id && s.kind === ch.category) ||
        seriesList.find(s => Number(s.id) === ch.id);
      if (matched && matched.ok && Array.isArray(matched.points)) {
        const validPts = matched.points.filter(p => !p.is_null && p.value !== null && !isNaN(Number(p.value)));
        if (validPts.length > 0) {
          let minPt = validPts[0];
          let maxPt = validPts[0];
          validPts.forEach(p => {
            if (Number(p.value) < Number(minPt.value)) minPt = p;
            if (Number(p.value) > Number(maxPt.value)) maxPt = p;
          });
          next.set(ch.key, {
            minVal: Number(minPt.value),
            minTime: minPt.time || '-',
            maxVal: Number(maxPt.value),
            maxTime: maxPt.time || '-'
          });
        }
      }
    });
    exactMaxMinMap.value = next;
  } finally {
    if (maxMinAbortController === controller) {
      maxMinAbortController = null;
    }
    isQueryingMaxMin.value = false;
  }
};

// ============================================================================
// 6. 按需计算统计数据与采样明细表格 (仅切换至表格视图或导出时才构建二维对齐矩阵)
// ============================================================================
const activeViewTab = ref<'chart' | 'table' | 'stats'>('chart');
const onlyShowValidRows = ref<boolean>(false);
const tableSortDesc = ref<boolean>(false);
const tableDisplayLimit = ref<number>(TABLE_ROW_PAGE_SIZE);

const getPointTimestampMs = (pt: ScadaHistorySamplePoint): number => {
  if (pt.time) {
    const ms = parseDateTimeMs(pt.time);
    if (ms > 0) return ms;
  }
  if (typeof pt.timestamp === 'number' && pt.timestamp > 0) {
    return pt.timestamp * 1000;
  }
  return 0;
};

const channelStatsRows = computed<ChannelStatsRow[]>(() => {
  // 仅在统计页或导出/状态统计需要时遍历，依赖 shallowRef 仅在查询结果替换时触发一次
  return selectedChannels.value.map(ch => {
    const res = channelResultsMap.value.get(ch.key);
    const pts = res?.points || [];
    let validCount = 0;
    let nullCount = 0;
    let sum = 0;
    let minVal: number | null = null;
    let minTime = '-';
    let maxVal: number | null = null;
    let maxTime = '-';
    let firstVal: number | null = null;
    let lastVal: number | null = null;

    for (let i = 0; i < pts.length; i++) {
      const pt = pts[i];
      const isNull = pt.is_null || pt.value === null || pt.value === undefined || isNaN(Number(pt.value));
      if (isNull) {
        nullCount++;
        continue;
      }
      const v = Number(pt.value);
      validCount++;
      sum += v;
      if (firstVal === null) firstVal = v;
      lastVal = v;
      if (minVal === null || v < minVal) {
        minVal = v;
        minTime = pt.time || '-';
      }
      if (maxVal === null || v > maxVal) {
        maxVal = v;
        maxTime = pt.time || '-';
      }
    }

    const totalPoints = pts.length;
    const completeness = totalPoints > 0 ? ((validCount / totalPoints) * 100).toFixed(1) + '%' : '0.0%';
    const avgVal = validCount > 0 ? sum / validCount : null;
    const deltaVal = firstVal !== null && lastVal !== null ? lastVal - firstVal : null;
    const exact = exactMaxMinMap.value.get(ch.key);

    return {
      key: ch.key,
      id: ch.id,
      name: ch.name,
      category: ch.category,
      unit: ch.unit,
      devName: ch.devName,
      ok: res ? res.ok : true,
      msg: res?.msg || '',
      totalPoints,
      validCount,
      nullCount,
      completeness,
      minVal,
      minTime,
      maxVal,
      maxTime,
      avgVal,
      firstVal,
      lastVal,
      deltaVal,
      exactMinVal: exact?.minVal ?? null,
      exactMinTime: exact?.minTime || '',
      exactMaxVal: exact?.maxVal ?? null,
      exactMaxTime: exact?.maxTime || ''
    };
  });
});

interface AlignedTableRow {
  tsMs: number;
  timeStr: string;
  values: Record<string, { val: number | null; isNull: boolean }>;
  hasAnyValid: boolean;
}

const buildAlignedDetailRows = (): AlignedTableRow[] => {
  const rowMap = new Map<string, AlignedTableRow>();

  for (const ch of selectedChannels.value) {
    const res = channelResultsMap.value.get(ch.key);
    if (!res || !res.ok) continue;
    for (let i = 0; i < res.points.length; i++) {
      const pt = res.points[i];
      const tsMs = getPointTimestampMs(pt);
      const timeStr = pt.time || (tsMs > 0 ? formatDateTime(new Date(tsMs)) : '-');
      let row = rowMap.get(timeStr);
      if (!row) {
        row = {
          tsMs,
          timeStr,
          values: {},
          hasAnyValid: false
        };
        rowMap.set(timeStr, row);
      }
      const isNull = pt.is_null || pt.value === null || pt.value === undefined || isNaN(Number(pt.value));
      const numVal = isNull ? null : Number(pt.value);
      row.values[ch.key] = { val: numVal, isNull };
      if (!isNull) row.hasAnyValid = true;
    }
  }

  let list = Array.from(rowMap.values());
  if (onlyShowValidRows.value) {
    list = list.filter(r => r.hasAnyValid);
  }
  list.sort((a, b) => (tableSortDesc.value ? b.tsMs - a.tsMs : a.tsMs - b.tsMs));
  return list;
};

// 仅在切换到“采样数据明细”标签时才执行表格矩阵聚合，平时浏览曲线零计算与内存消耗
const alignedDetailRows = computed<AlignedTableRow[]>(() => {
  if (activeViewTab.value !== 'table') return [];
  return buildAlignedDetailRows();
});

const visibleTableRows = computed<AlignedTableRow[]>(() => {
  if (alignedDetailRows.value.length <= tableDisplayLimit.value) {
    return alignedDetailRows.value;
  }
  return alignedDetailRows.value.slice(0, tableDisplayLimit.value);
});

const totalValidSamples = computed(() => {
  let sum = 0;
  for (const r of channelStatsRows.value) sum += r.validCount;
  return sum;
});

const formatNumber = (val: number | null | undefined): string => {
  if (val === null || val === undefined || isNaN(val)) return '--';
  if (Math.abs(val) >= 1000) return val.toFixed(2);
  if (Math.abs(val) > 0 && Math.abs(val) < 0.01) return val.toFixed(4);
  return Number(val.toFixed(3)).toString();
};

// ============================================================================
// 7. ECharts 轻量单轴纯黑工控趋势图渲染
// ============================================================================
const chartRef = ref<HTMLDivElement | null>(null);
const chartWidth = ref<number>(900);
let chartInstance: echarts.ECharts | null = null;
let resizeObserver: ResizeObserver | null = null;
let resizeRafId: number | null = null;

const FULL_DAY_SECONDS = 86400;
const DAY_INTERVAL_CANDIDATES = [3600, 7200, 10800, 14400, 21600, 28800, 43200, 86400];

const getDayAxisInterval = (widthPx: number, fontSize: number): number => {
  const plotWidth = Math.max(120, widthPx - 120);
  const minSlotWidth = Math.max(52, fontSize * 4.8);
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
  return `${pad2(hh)}:${pad2(mm)}`;
};

const formatDayOffsetHHMMSS = (sec: number): string => {
  const clamped = Math.max(0, Math.min(FULL_DAY_SECONDS, Math.round(sec)));
  if (clamped >= FULL_DAY_SECONDS) return '24:00:00';
  const hh = Math.floor(clamped / 3600);
  const mm = Math.floor((clamped % 3600) / 60);
  const ss = clamped % 60;
  return `${pad2(hh)}:${pad2(mm)}:${pad2(ss)}`;
};

const computePointOffsetSec = (pt: ScadaHistorySamplePoint, targetDate: string, dayStartSec: number): number => {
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
  if (typeof pt.timestamp === 'number' && !isNaN(pt.timestamp) && pt.timestamp > 0 && dayStartSec > 0) {
    return Math.max(0, Math.min(FULL_DAY_SECONDS, Math.round(pt.timestamp - dayStartSec)));
  }
  return 0;
};

const getChannelDisplayName = (ch: SelectedChannel): string => {
  const unitTag = ch.unit ? ` (${ch.unit})` : '';
  return `${ch.devName ? ch.devName + ' · ' : ''}${ch.name}${unitTag}`;
};

const buildChartOptions = (): echarts.EChartsOption => {
  const visibleChannels = selectedChannels.value.filter(c => c.visible);
  const fullDay = singleFullDayDate.value;
  const dayStartSec = fullDay ? Math.floor(new Date(`${fullDay}T00:00:00`).getTime() / 1000) : 0;

  // 若所有可见通道单位一致，则在唯一 Y 轴展示单位
  const uniqueUnits = Array.from(new Set(visibleChannels.map(c => c.unit).filter(Boolean)));
  const commonUnit = uniqueUnits.length === 1 ? uniqueUnits[0] : '';

  const series: echarts.SeriesOption[] = visibleChannels.map(ch => {
    const res = channelResultsMap.value.get(ch.key);
    const pts = res && res.ok ? res.points : [];

    const data: Array<[number, number | null]> = new Array(pts.length);
    for (let i = 0; i < pts.length; i++) {
      const pt = pts[i];
      const x = fullDay ? computePointOffsetSec(pt, fullDay, dayStartSec) : getPointTimestampMs(pt);
      data[i] = [x, pt.is_null ? null : pt.value];
    }

    return {
      name: getChannelDisplayName(ch),
      type: 'line',
      smooth: false,
      showSymbol: showDataPoints.value,
      symbol: 'circle',
      symbolSize: 5,
      connectNulls: false,
      lineStyle: {
        width: 2,
        color: ch.color,
        type: ch.lineStyle
      },
      itemStyle: {
        color: ch.color
      },
      markPoint:
        showExtremeMarks.value && pts.some(p => !p.is_null && p.value !== null)
          ? {
              symbolSize: 38,
              label: {
                color: '#0f172a',
                fontSize: 10,
                fontWeight: 'bold',
                fontFamily: 'monospace'
              },
              data: [
                { type: 'max', name: '最大' },
                { type: 'min', name: '最小' }
              ]
            }
          : undefined,
      data
    };
  });

  const bounds = lastRangeBoundsMs.value;
  const multiDaySpan = !fullDay && bounds.end - bounds.start > 24 * 3600 * 1000;

  return {
    backgroundColor: '#000000',
    animation: false,
    animationDuration: 0,
    animationDurationUpdate: 0,
    grid: {
      top: visibleChannels.length > 0 ? 44 : 24,
      right: 28,
      bottom: enableDataZoom.value ? 58 : 26,
      left: 20,
      containLabel: true
    },
    legend: {
      top: 8,
      left: 16,
      right: 16,
      type: 'scroll',
      icon: 'roundRect',
      itemWidth: 14,
      itemHeight: 3,
      pageTextStyle: { color: '#cbd5e1' },
      textStyle: {
        color: '#f1f5f9',
        fontSize: 12,
        fontFamily: 'sans-serif'
      }
    },
    tooltip: {
      trigger: 'axis',
      triggerOn: 'mousemove|click',
      confine: true,
      axisPointer: {
        type: 'cross',
        snap: true,
        label: { show: false },
        lineStyle: { color: '#00f2ff', type: 'dashed', width: 1, opacity: 0.6 },
        crossStyle: { color: '#00f2ff', type: 'dashed', width: 1, opacity: 0.45 }
      },
      backgroundColor: '#141414',
      borderColor: '#525252',
      borderWidth: 1.5,
      padding: [8, 12],
      textStyle: { color: '#ffffff', fontSize: 12 },
      formatter: (params: any) => {
        if (!Array.isArray(params) || params.length === 0) return '';
        const first = params[0];
        const xVal = Number(Array.isArray(first.value) ? first.value[0] : first.axisValue ?? 0);
        const timeText = fullDay
          ? `${fullDay} ${formatDayOffsetHHMMSS(xVal)}`
          : xVal > 0
            ? formatDateTime(new Date(xVal))
            : '-';
        let html = `<div style="font-family:sans-serif;line-height:1.5;color:#ffffff;">`;
        html += `<div style="color:#94a3b8;font-size:11.5px;margin-bottom:5px;border-bottom:1px solid #334155;padding-bottom:3px;">采样时间: <span style="color:#f8fafc;font-family:monospace;">${timeText}</span></div>`;
        params.forEach((item: any) => {
          const ch = visibleChannels[item.seriesIndex];
          const rawVal = Array.isArray(item.value) ? item.value[1] : item.value;
          const u = ch?.unit || '';
          const valHtml =
            rawVal === null || rawVal === undefined || isNaN(Number(rawVal))
              ? '<span style="color:#94a3b8;">无采样数据</span>'
              : `<span style="font-weight:700;font-family:monospace;color:#00f2ff;">${formatNumber(Number(rawVal))}${u ? ' ' + u : ''}</span>`;
          html += `<div style="display:flex;align-items:center;justify-content:space-between;gap:14px;margin:2px 0;">
            <span style="display:flex;align-items:center;gap:6px;">
              <span style="display:inline-block;width:9px;height:9px;border-radius:2px;background:${item.color};"></span>
              <span style="color:#e2e8f0;font-size:12px;">${ch ? ch.name : item.seriesName}:</span>
            </span>
            ${valHtml}
          </div>`;
        });
        html += `</div>`;
        return html;
      }
    },
    dataZoom: enableDataZoom.value
      ? [
          {
            type: 'inside',
            xAxisIndex: 0,
            filterMode: 'none'
          },
          {
            type: 'slider',
            xAxisIndex: 0,
            height: 22,
            bottom: 8,
            borderColor: '#334155',
            backgroundColor: '#0f172a',
            fillerColor: 'rgba(2, 132, 199, 0.28)',
            handleStyle: { color: '#38bdf8', borderColor: '#0284c7' },
            textStyle: { color: '#cbd5e1', fontFamily: 'monospace', fontSize: 10 },
            labelFormatter: (val: number) => {
              if (fullDay) return formatDayOffsetHHMM(val);
              return val > 0 ? formatDateTime(new Date(val)).slice(5, 16) : '';
            }
          }
        ]
      : undefined,
    xAxis: fullDay
      ? {
          type: 'value',
          min: 0,
          max: FULL_DAY_SECONDS,
          interval: getDayAxisInterval(chartWidth.value, 12),
          axisLine: { show: true, lineStyle: { color: '#525252', width: 1.5 } },
          axisTick: { show: true, lineStyle: { color: '#525252' } },
          axisLabel: {
            color: '#ffffff',
            fontSize: 12,
            fontFamily: 'monospace',
            fontWeight: '500',
            showMinLabel: true,
            showMaxLabel: true,
            hideOverlap: false,
            formatter: (val: number) => formatDayOffsetHHMM(val)
          },
          splitLine: { show: true, lineStyle: { color: '#262626', type: 'dashed' } }
        }
      : {
          type: 'value',
          min: bounds.start || undefined,
          max: bounds.end || undefined,
          splitNumber: 8,
          axisLine: { show: true, lineStyle: { color: '#525252', width: 1.5 } },
          axisTick: { show: true, lineStyle: { color: '#525252' } },
          axisLabel: {
            color: '#ffffff',
            fontSize: 11.5,
            fontFamily: 'monospace',
            fontWeight: '500',
            showMinLabel: true,
            showMaxLabel: true,
            hideOverlap: true,
            formatter: (val: number) => {
              if (!val || isNaN(val)) return '';
              const d = new Date(val);
              if (multiDaySpan) {
                return `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
              }
              return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
            }
          },
          splitLine: { show: true, lineStyle: { color: '#262626', type: 'dashed' } }
        },
    yAxis: {
      type: 'value',
      name: commonUnit || undefined,
      nameTextStyle: {
        color: '#cbd5e1',
        fontSize: 11,
        fontFamily: 'monospace'
      },
      scale: true,
      axisLine: { show: true, lineStyle: { color: '#525252', width: 1.5 } },
      axisTick: { show: true, lineStyle: { color: '#525252' } },
      axisLabel: {
        color: '#ffffff',
        fontSize: 12,
        fontFamily: 'monospace',
        fontWeight: '500',
        formatter: (val: number) => (commonUnit ? `${val} ${commonUnit}` : String(val))
      },
      splitLine: { show: true, lineStyle: { color: '#262626', type: 'dashed' } }
    },
    series
  };
};

const initChart = () => {
  if (!chartRef.value || isDisposed) return;
  if (chartInstance) {
    try { chartInstance.dispose(); } catch {}
    chartInstance = null;
  }
  chartWidth.value = chartRef.value.clientWidth || 900;
  // 按系统实际 DPR（上限 1.5）初始化 Canvas，大幅减少凝思纯 CPU 软渲染内存与像素填充开销
  chartInstance = echarts.init(chartRef.value, undefined, {
    renderer: 'canvas',
    devicePixelRatio: Math.min(window.devicePixelRatio || 1, 1.5)
  });
  chartInstance.setOption(buildChartOptions(), { notMerge: true });
};

const updateChart = () => {
  if (isDisposed || !chartInstance) return;
  try {
    chartInstance.setOption(buildChartOptions(), { notMerge: true });
  } catch {}
};

watch([showDataPoints, enableDataZoom, showExtremeMarks], () => updateChart());

watch(
  () => selectedChannels.value.map(c => `${c.key}:${c.visible}:${c.color}:${c.lineStyle}`).join('|'),
  () => updateChart()
);

watch(activeViewTab, (tab) => {
  if (tab === 'chart') {
    nextTick(() => {
      if (!chartInstance && chartRef.value) {
        initChart();
      } else if (chartInstance) {
        chartInstance.resize();
        updateChart();
      }
    });
  } else if (tab === 'table') {
    tableDisplayLimit.value = TABLE_ROW_PAGE_SIZE;
  }
});

// ============================================================================
// 8. 导出 CSV 与打印
// ============================================================================
const handleExportCsv = () => {
  if (selectedChannels.value.length === 0 || channelResultsMap.value.size === 0) return;
  const exportRows = buildAlignedDetailRows();
  if (exportRows.length === 0) return;

  const headers = [
    '序号',
    '采样时间',
    ...selectedChannels.value.map(c => `${c.devName ? c.devName + '-' : ''}${c.name}(${c.unit || c.category.toUpperCase()})`)
  ];
  const rows = exportRows.map((row, idx) => {
    const cols = selectedChannels.value.map(ch => {
      const cell = row.values[ch.key];
      if (!cell || cell.isNull || cell.val === null) return '';
      return String(cell.val);
    });
    return [idx + 1, row.timeStr, ...cols].map(v => `"${String(v).replace(/"/g, '""')}"`).join(',');
  });

  const csvContent = '\uFEFF' + [headers.join(','), ...rows].join('\n');
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = objectUrl;
  link.setAttribute('download', `PRS7000_历史曲线_${startTimeStr.value.slice(0, 10)}.csv`);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
};

const handlePrint = () => {
  const timeSubtitle = `查询时段: ${startTimeStr.value} ~ ${endTimeStr.value} · 步长: ${timePace.value}s · 测点数: ${selectedChannels.value.length}`;

  if (activeViewTab.value === 'table') {
    const allRows = alignedDetailRows.value.length > 0 ? alignedDetailRows.value : buildAlignedDetailRows();
    const maxPrintRows = 2000;
    const printList = allRows.slice(0, maxPrintRows);

    const columns: ScadaPrintColumn[] = [
      { key: 'seq', label: '序号', align: 'center', width: '54px', mono: true },
      { key: 'time', label: '采样时间', align: 'center', width: '148px', mono: true },
      ...selectedChannels.value.map((ch): ScadaPrintColumn => ({
        key: ch.key,
        label: `${ch.devName ? ch.devName + ' · ' : ''}${ch.name}${ch.unit ? ` (${ch.unit})` : ''}`,
        align: 'right',
        mono: true
      }))
    ];

    const rows: Array<Record<string, ScadaPrintCellValue>> = printList.map((row, idx) => {
      const record: Record<string, ScadaPrintCellValue> = {
        seq: idx + 1,
        time: row.timeStr
      };
      for (const ch of selectedChannels.value) {
        const cell = row.values[ch.key];
        record[ch.key] = !cell || cell.isNull || cell.val === null ? '--' : formatNumber(cell.val);
      }
      return record;
    });

    const printDoc: ScadaPrintDocument = {
      title: '历史采样数据明细报表',
      subtitle: timeSubtitle,
      metaLeft: `有效采样行数: ${allRows.length} 行${printList.length < allRows.length ? ` · 本次预览/打印前 ${printList.length} 行` : ''}`,
      kind: 'table',
      columns,
      rows,
      emptyText: '暂无历史采样明细数据'
    };

    requestScadaPrint({
      title: '历史采样数据明细打印',
      landscape: true,
      document: printDoc
    });
    return;
  }

  if (activeViewTab.value === 'stats') {
    const statsList = channelStatsRows.value || [];
    const hasExact = exactMaxMinMap.value.size > 0;
    const columns: ScadaPrintColumn[] = [
      { key: 'seq', label: '序号', align: 'center', width: '48px', mono: true },
      { key: 'name', label: '测点名称', align: 'left', width: '18%' },
      { key: 'unit', label: '单位', align: 'center', width: '56px' },
      { key: 'points', label: '有效/总点', align: 'center', width: '78px', mono: true },
      { key: 'completeness', label: '完整率', align: 'center', width: '62px', mono: true },
      { key: 'maxVal', label: '最大值', align: 'right', width: '76px', mono: true },
      { key: 'maxTime', label: '最大值时刻', align: 'center', width: '132px', mono: true },
      { key: 'minVal', label: '最小值', align: 'right', width: '76px', mono: true },
      { key: 'minTime', label: '最小值时刻', align: 'center', width: '132px', mono: true },
      { key: 'avgVal', label: '均值', align: 'right', width: '74px', mono: true },
      { key: 'deltaVal', label: '首末差值', align: 'right', width: '74px', mono: true }
    ];
    if (hasExact) {
      columns.push({ key: 'exact', label: '库内极值(大/小)', align: 'center', width: '115px', mono: true });
    }
    columns.push({ key: 'status', label: '状态', align: 'center', width: '64px' });

    const rows: Array<Record<string, ScadaPrintCellValue>> = statsList.map((r, idx) => ({
      seq: idx + 1,
      name: `${r.devName ? r.devName + ' · ' : ''}${r.name}`,
      unit: r.unit || '-',
      points: `${r.validCount}/${r.totalPoints}`,
      completeness: r.completeness,
      maxVal: formatNumber(r.maxVal),
      maxTime: r.maxTime || '-',
      minVal: formatNumber(r.minVal),
      minTime: r.minTime || '-',
      avgVal: formatNumber(r.avgVal),
      deltaVal: formatNumber(r.deltaVal),
      exact: hasExact
        ? (r.exactMaxVal !== null || r.exactMinVal !== null
            ? `${formatNumber(r.exactMaxVal)} / ${formatNumber(r.exactMinVal)}`
            : '-')
        : '-',
      status: {
        text: r.ok ? '正常' : (r.msg || '异常'),
        color: r.ok ? '#15803d' : '#b91c1c',
        bold: !r.ok
      }
    }));

    const printDoc: ScadaPrintDocument = {
      title: '历史曲线统计分析报表',
      subtitle: timeSubtitle,
      metaLeft: `统计通道数: ${statsList.length} 路 · 总有效采样点: ${totalValidSamples.value}`,
      kind: 'table',
      columns,
      rows,
      emptyText: '暂无通道统计数据（请先选择测点并查询）'
    };

    requestScadaPrint({
      title: '历史曲线统计分析打印',
      landscape: true,
      document: printDoc
    });
    return;
  }

  // 默认：曲线图标签页（导出高清 ECharts 快照 + 通道极值摘要表，支持自动续页）
  let imageDataUrl = '';
  if (chartInstance) {
    try {
      imageDataUrl = chartInstance.getDataURL({
        type: 'png',
        pixelRatio: 2,
        backgroundColor: '#000000'
      });
    } catch {}
  }

  const summaryColumns: ScadaPrintColumn[] = [
    { key: 'name', label: '曲线通道名称', align: 'left', width: '24%' },
    { key: 'unit', label: '单位', align: 'center', width: '60px' },
    { key: 'points', label: '有效点数', align: 'center', width: '80px', mono: true },
    { key: 'maxVal', label: '最大值 (时刻)', align: 'right', mono: true },
    { key: 'minVal', label: '最小值 (时刻)', align: 'right', mono: true },
    { key: 'avgVal', label: '均值', align: 'right', width: '90px', mono: true }
  ];

  const summaryRows: Array<Record<string, ScadaPrintCellValue>> = (channelStatsRows.value || []).map((r) => ({
    name: `${r.devName ? r.devName + ' · ' : ''}${r.name}`,
    unit: r.unit || '-',
    points: `${r.validCount}/${r.totalPoints}`,
    maxVal: `${formatNumber(r.maxVal)} (${r.maxTime || '-'})`,
    minVal: `${formatNumber(r.minVal)} (${r.minTime || '-'})`,
    avgVal: formatNumber(r.avgVal)
  }));

  const printDoc: ScadaPrintDocument = {
    title: '历史趋势曲线分析图',
    subtitle: timeSubtitle,
    metaLeft: `总有效采样点: ${totalValidSamples.value} · 视图: 趋势曲线与极值摘要`,
    kind: 'chart',
    imageDataUrl,
    chartSummaryColumns: summaryColumns,
    chartSummaryRows: summaryRows,
    emptyText: '暂无曲线图形数据，请先选择测点并点击查询'
  };

  requestScadaPrint({
    title: '历史趋势曲线打印',
    landscape: true,
    document: printDoc
  });
};

const handleReset = () => {
  applyTimePreset('today');
  queryMode.value = 'curve';
  timePace.value = 300;
  showDataPoints.value = false;
  enableDataZoom.value = true;
  showExtremeMarks.value = false;
};

// ============================================================================
// 9. 生命周期初始化与无阻塞资源释放
// ============================================================================
onMounted(async () => {
  isDisposed = false;
  loadSavedSchemes();

  if (!scadaFacilities.value || scadaFacilities.value.length === 0) {
    await loadLocalScadaConfigFile();
  }
  ensureDefaultTreeExpanded();

  nextTick(() => {
    if (isDisposed) return;
    initChart();
    if (chartRef.value) {
      resizeObserver = new ResizeObserver(() => {
        if (resizeRafId !== null) cancelAnimationFrame(resizeRafId);
        resizeRafId = requestAnimationFrame(() => {
          resizeRafId = null;
          if (!isDisposed && chartRef.value && chartInstance) {
            const nextW = chartRef.value.clientWidth || 900;
            if (nextW !== chartWidth.value) {
              chartWidth.value = nextW;
              updateChart();
            }
            chartInstance.resize();
          }
        });
      });
      resizeObserver.observe(chartRef.value);
    }
  });
});

onBeforeUnmount(() => {
  isDisposed = true;
  if (resizeRafId !== null) {
    cancelAnimationFrame(resizeRafId);
    resizeRafId = null;
  }
  stopActiveQuery();
  if (resizeObserver) {
    try { resizeObserver.disconnect(); } catch {}
    resizeObserver = null;
  }
  if (chartInstance) {
    try {
      chartInstance.clear();
      chartInstance.dispose();
    } catch {}
    chartInstance = null;
  }
  channelResultsMap.value = new Map();
  exactMaxMinMap.value = new Map();
});
</script>

<template>
  <div
    v-if="visible"
    :class="[
      isEmbedded
        ? 'w-full h-full bg-[#f4efe4] text-slate-900 flex flex-col font-sans select-none overflow-hidden text-sm'
        : 'fixed inset-0 z-50 bg-slate-950/75 flex flex-col select-none p-1 md:p-2'
    ]"
  >
    <div
      class="w-full h-full bg-[#f4efe4] text-slate-900 flex flex-col font-sans select-none overflow-hidden text-sm"
      :class="{ 'rounded-lg shadow-2xl border-2 border-[#8c826d]': !isEmbedded }"
    >
      <!-- 非嵌入模式窗口标题栏 -->
      <div
        v-if="!isEmbedded"
        class="h-10 bg-[#ebe4d4] border-b border-[#b8ad96] px-4 flex items-center justify-between shrink-0 print:hidden"
      >
        <div class="flex items-center gap-2 font-bold text-slate-900 text-[15px]">
          <LineChart class="w-4 h-4 text-sky-700" />
          <span>PRS-7000 历史曲线分析</span>
        </div>
        <button
          @click="emit('close')"
          class="p-1 rounded hover:bg-[#ded5c0] text-slate-700 cursor-pointer"
          title="关闭窗口"
        >
          <X class="w-4 h-4" />
        </button>
      </div>

      <!-- ===================================================================== -->
      <!-- 1. PRS-7000 顶部双行检索与曲线控制栏                                    -->
      <!-- ===================================================================== -->
      <div class="bg-[#f4efe4] border-b border-[#b8ad96] px-2.5 py-2 flex flex-col gap-1.5 shrink-0 print:hidden">
        <!-- 第一行：时间预设 + 起止时间 + 模式步长 + 按钮 -->
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="flex flex-wrap items-center gap-1.5">
            <button
              @click="showSidebar = !showSidebar"
              class="h-8 px-2 bg-[#f2eee3] hover:bg-[#e4dcce] border border-[#b8ad96] text-slate-800 flex items-center gap-1 text-[12.5px] cursor-pointer"
              :title="showSidebar ? '收起测点列表' : '展开测点列表'"
            >
              <PanelLeftClose v-if="showSidebar" class="w-4 h-4" />
              <PanelLeftOpen v-else class="w-4 h-4" />
              <span class="hidden xl:inline">{{ showSidebar ? '收起测点' : '测点列表' }}</span>
            </button>

            <!-- 快捷时段按钮 -->
            <div class="flex items-center border border-[#b8ad96] bg-white">
              <button
                v-for="p in [
                  { id: 'today', label: '今日' },
                  { id: 'yesterday', label: '昨日' },
                  { id: '1h', label: '1h' },
                  { id: '6h', label: '6h' },
                  { id: '24h', label: '24h' },
                  { id: '3d', label: '3天' },
                  { id: '7d', label: '7天' }
                ]"
                :key="p.id"
                @click="applyTimePreset(p.id)"
                class="h-7 px-2 text-[12px] font-medium cursor-pointer border-r last:border-r-0 border-[#dcd3bf]"
                :class="activePreset === p.id ? 'bg-sky-700 text-white font-bold' : 'text-slate-700 hover:bg-[#ebe4d4]'"
              >
                {{ p.label }}
              </button>
            </div>

            <!-- 精确起止时间 -->
            <div class="flex items-center gap-1 h-8 px-2 bg-white border border-[#b8ad96] text-[12.5px]">
              <Calendar class="w-3.5 h-3.5 text-slate-500 shrink-0" />
              <input
                v-model="startTimeStr"
                @change="activePreset = 'custom'"
                class="w-[142px] font-mono text-slate-900 focus:outline-none text-[12.5px]"
                placeholder="YYYY-MM-DD HH:MM:SS"
              />
              <span class="text-slate-400">至</span>
              <input
                v-model="endTimeStr"
                @change="activePreset = 'custom'"
                class="w-[142px] font-mono text-slate-900 focus:outline-none text-[12.5px]"
                placeholder="YYYY-MM-DD HH:MM:SS"
              />
            </div>

            <!-- 查询模式 -->
            <select
              v-model="queryMode"
              class="h-8 px-2 bg-white border border-[#b8ad96] text-[12.5px] font-medium text-slate-900 focus:outline-none cursor-pointer"
              title="curve: 等间隔采样曲线；common: 按库内原始周期采样"
            >
              <option value="curve">等间隔曲线</option>
              <option value="common">原始采样序列</option>
            </select>

            <!-- 采样步长 (curve) -->
            <select
              v-if="queryMode === 'curve'"
              v-model.number="timePace"
              class="h-8 px-2 bg-white border border-[#b8ad96] text-[12.5px] font-mono font-bold text-sky-800 focus:outline-none cursor-pointer"
              title="等间隔采样步长"
            >
              <option :value="60">步长 1分钟</option>
              <option :value="300">步长 5分钟</option>
              <option :value="900">步长 15分钟</option>
              <option :value="3600">步长 1小时</option>
            </select>
          </div>

          <!-- 右侧核心操作 -->
          <div class="flex flex-wrap items-center gap-1.5">
            <button
              @click="executeCurveQuery"
              :disabled="isQuerying || selectedChannels.length === 0"
              class="h-8 px-3.5 bg-sky-700 hover:bg-sky-800 active:bg-sky-900 border border-sky-950 text-white text-[13px] font-bold cursor-pointer flex items-center gap-1.5 disabled:opacity-50"
            >
              <Search class="w-4 h-4" :class="{ 'animate-spin': isQuerying }" />
              <span>{{ isQuerying ? '查询中...' : '查询曲线' }}</span>
            </button>

            <button
              v-if="isQuerying || isQueryingMaxMin"
              @click="stopActiveQuery"
              class="h-8 px-2.5 bg-rose-600 hover:bg-rose-700 border border-rose-800 text-white text-[12.5px] font-medium cursor-pointer flex items-center gap-1"
            >
              <Square class="w-3.5 h-3.5 fill-current" />
              <span>停止</span>
            </button>

            <button
              @click="executeMaxMinVerify"
              :disabled="isQueryingMaxMin || selectedChannels.length === 0"
              class="h-8 px-2.5 bg-[#f2eee3] hover:bg-[#e4dcce] border border-[#8c826d] text-slate-900 text-[12.5px] font-medium cursor-pointer flex items-center gap-1 disabled:opacity-50"
              title="调用后端 mode=max_min 获取原始历史极值与精确发生时刻"
            >
              <Activity class="w-3.5 h-3.5 text-sky-700" />
              <span>{{ isQueryingMaxMin ? '核查中...' : '极值核查' }}</span>
            </button>

            <button
              @click="handleReset"
              class="h-8 px-2.5 bg-[#f2eee3] hover:bg-[#e4dcce] border border-[#b8ad96] text-slate-800 text-[12.5px] font-medium cursor-pointer flex items-center gap-1"
            >
              <RotateCcw class="w-3.5 h-3.5" />
              <span>重置</span>
            </button>

            <button
              @click="handleExportCsv"
              :disabled="selectedChannels.length === 0 || channelResultsMap.size === 0"
              class="h-8 px-2.5 bg-[#f2eee3] hover:bg-[#e4dcce] border border-[#b8ad96] text-slate-800 text-[12.5px] font-medium cursor-pointer flex items-center gap-1 disabled:opacity-40"
            >
              <Download class="w-3.5 h-3.5" />
              <span>导出</span>
            </button>

            <button
              @click="handlePrint"
              class="h-8 px-2.5 bg-[#f2eee3] hover:bg-[#e4dcce] border border-[#b8ad96] text-slate-800 text-[12.5px] font-medium cursor-pointer flex items-center gap-1"
            >
              <Printer class="w-3.5 h-3.5" />
              <span>打印</span>
            </button>
          </div>
        </div>

        <!-- 第二行：轻量显示开关 + 状态反馈条 -->
        <div class="flex flex-wrap items-center justify-between gap-2 text-[12px]">
          <div class="flex flex-wrap items-center gap-2">
            <label class="flex items-center gap-1 px-2 py-0.5 bg-white border border-[#b8ad96] cursor-pointer">
              <input type="checkbox" v-model="showDataPoints" class="accent-sky-700 cursor-pointer" />
              <span>显示采样点</span>
            </label>

            <label class="flex items-center gap-1 px-2 py-0.5 bg-white border border-[#b8ad96] cursor-pointer">
              <input type="checkbox" v-model="showExtremeMarks" class="accent-sky-700 cursor-pointer" />
              <span>极值标注</span>
            </label>

            <label class="flex items-center gap-1 px-2 py-0.5 bg-white border border-[#b8ad96] cursor-pointer">
              <input type="checkbox" v-model="enableDataZoom" class="accent-sky-700 cursor-pointer" />
              <span>区域缩放</span>
            </label>
          </div>

          <div v-if="queryErrorMsg || queryNoticeMsg" class="flex items-center gap-1.5 text-[12px] font-medium">
            <AlertTriangle class="w-3.5 h-3.5 shrink-0" :class="queryErrorMsg ? 'text-rose-600' : 'text-amber-600'" />
            <span :class="queryErrorMsg ? 'text-rose-700' : 'text-amber-800'">
              {{ queryErrorMsg || queryNoticeMsg }}
            </span>
          </div>
          <div v-else class="text-[12px] text-slate-600 font-mono">
            时间跨度: {{ selectedSpanHours.toFixed(1) }}h
          </div>
        </div>
      </div>

      <!-- ===================================================================== -->
      <!-- 2. 主体工作区 (左侧扁平测点选择 + 右侧纯黑曲线画布/明细/统计)            -->
      <!-- ===================================================================== -->
      <div class="flex-1 flex overflow-hidden min-h-0">
        <!-- 左侧栏 -->
        <div
          v-if="showSidebar"
          class="w-[300px] bg-[#f7f4eb] border-r border-[#b8ad96] flex flex-col shrink-0 min-h-0 print:hidden"
        >
          <!-- 上半部分：已选曲线通道列表 -->
          <div class="flex flex-col border-b border-[#b8ad96] max-h-[42%] shrink-0">
            <div class="h-8 px-2.5 bg-[#e5decb] border-b border-[#b8ad96] flex items-center justify-between text-[12.5px] font-bold text-slate-900">
              <span class="flex items-center gap-1.5">
                <Layers class="w-3.5 h-3.5 text-sky-700" />
                <span>曲线通道 ({{ selectedChannels.length }}/{{ MAX_CHANNELS }})</span>
              </span>
              <div class="flex items-center gap-2 text-[11.5px] font-medium">
                <button
                  @click="showSchemeDialog = !showSchemeDialog"
                  :disabled="selectedChannels.length === 0"
                  class="text-sky-800 hover:underline cursor-pointer disabled:opacity-40 flex items-center gap-0.5"
                  title="保存当前测点组合为曲线组方案"
                >
                  <BookmarkPlus class="w-3.5 h-3.5" />
                  <span>存方案</span>
                </button>
                <button
                  @click="clearAllChannels"
                  :disabled="selectedChannels.length === 0"
                  class="text-rose-700 hover:underline cursor-pointer disabled:opacity-40"
                >
                  清空
                </button>
              </div>
            </div>

            <!-- 存方案内联输入栏 -->
            <div v-if="showSchemeDialog" class="p-1.5 bg-[#ebe4d4] border-b border-[#cfc5b0] flex items-center gap-1">
              <input
                v-model="newSchemeName"
                @keyup.enter="saveCurrentAsScheme"
                placeholder="输入方案名称"
                class="flex-1 h-7 px-2 bg-white border border-[#b8ad96] text-[12px] focus:outline-none focus:border-sky-700"
              />
              <button
                @click="saveCurrentAsScheme"
                class="h-7 px-2 bg-sky-700 text-white text-[12px] cursor-pointer"
              >
                保存
              </button>
            </div>

            <!-- 已保存方案快捷条 -->
            <div
              v-if="savedSchemes.length > 0"
              class="px-2 py-1 bg-[#efe9da] border-b border-[#d5ccb6] flex items-center gap-1 overflow-x-auto"
            >
              <span class="text-[11px] text-slate-600 shrink-0">方案:</span>
              <div
                v-for="sc in savedSchemes"
                :key="sc.id"
                class="flex items-center bg-white border border-[#b8ad96] px-1.5 py-0.5 text-[11px] shrink-0 gap-1"
              >
                <button @click="applyScheme(sc)" class="text-sky-800 hover:underline font-medium cursor-pointer">
                  {{ sc.name }}
                </button>
                <button @click="deleteScheme(sc.id)" class="text-slate-400 hover:text-rose-600 cursor-pointer" title="删除方案">
                  <X class="w-3 h-3" />
                </button>
              </div>
            </div>

            <div v-if="channelLimitHint" class="px-2.5 py-1 bg-amber-50 border-b border-amber-200 text-amber-800 text-[11px]">
              {{ channelLimitHint }}
            </div>

            <!-- 通道列表 -->
            <div class="flex-1 overflow-y-auto p-1.5 space-y-1">
              <div
                v-for="ch in selectedChannels"
                :key="ch.key"
                class="p-1.5 bg-white border border-[#cfc5b0] flex flex-col gap-1 text-[12px]"
              >
                <div class="flex items-center justify-between gap-1.5">
                  <div class="flex items-center gap-1.5 min-w-0">
                    <input
                      type="checkbox"
                      v-model="ch.visible"
                      class="w-3.5 h-3.5 accent-sky-700 cursor-pointer shrink-0"
                    />
                    <input
                      type="color"
                      v-model="ch.color"
                      class="w-4 h-4 p-0 border border-slate-400 cursor-pointer shrink-0 bg-transparent"
                      title="修改曲线颜色"
                    />
                    <span class="font-bold text-slate-900 truncate" :title="`${ch.devName} - ${ch.name}`">
                      {{ ch.name }}
                    </span>
                  </div>
                  <div class="flex items-center gap-1 shrink-0">
                    <button
                      @click="ch.lineStyle = ch.lineStyle === 'solid' ? 'dashed' : 'solid'"
                      class="px-1 border border-[#cfc5b0] bg-[#f4efe4] text-[10.5px] font-mono text-slate-700 cursor-pointer"
                      title="切换实线/虚线"
                    >
                      {{ ch.lineStyle === 'solid' ? '实' : '虚' }}
                    </button>
                    <button
                      @click="removeChannel(ch.key)"
                      class="p-0.5 text-slate-400 hover:text-rose-600 cursor-pointer"
                      title="移除该通道"
                    >
                      <Trash2 class="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
                <div class="flex items-center justify-between text-[11px] text-slate-500 font-mono pl-5">
                  <span class="truncate">{{ ch.devName }} · {{ ch.id }}</span>
                  <span class="shrink-0">{{ ch.category === 'dd' ? 'DD' : 'YC' }}{{ ch.unit ? ' · ' + ch.unit : '' }}</span>
                </div>
                <div
                  v-if="channelResultsMap.get(ch.key) && !channelResultsMap.get(ch.key)!.ok"
                  class="pl-5 text-[11px] text-rose-600 truncate"
                  :title="channelResultsMap.get(ch.key)!.msg"
                >
                  未采样: {{ channelResultsMap.get(ch.key)!.msg }}
                </div>
              </div>
              <div v-if="selectedChannels.length === 0" class="py-5 text-center text-slate-400 text-xs">
                请从下方列表勾选遥测或电度测点
              </div>
            </div>
          </div>

          <!-- 下半部分：厂站 / 间隔 / 设备 / 测点多级目录树（YC / DD 直接检索） -->
          <div class="flex-1 flex flex-col min-h-0">
            <div class="h-8 px-2.5 bg-[#e5decb] border-b border-[#b8ad96] flex items-center justify-between text-[12.5px] font-bold text-slate-900 shrink-0">
              <span>测点目录树 ({{ categoryPointCount }})</span>
              <button
                @click="handleReloadConfig"
                :disabled="isReloadingConfig"
                class="text-[11.5px] font-medium text-sky-800 hover:underline flex items-center gap-1 cursor-pointer disabled:opacity-50"
                title="重新从配置文件或接口同步点表"
              >
                <RefreshCw class="w-3 h-3" :class="{ 'animate-spin': isReloadingConfig }" />
                <span>同步点表</span>
              </button>
            </div>

            <!-- 搜索与 YC / DD 分类筛选（无“全部”） -->
            <div class="p-1.5 bg-[#efe9da] border-b border-[#cfc5b0] flex flex-col gap-1.5 shrink-0">
              <div class="flex items-center border border-[#b8ad96] bg-white text-[11.5px]">
                <button
                  v-for="tab in [
                    { id: 'yc', label: '遥测 (YC)' },
                    { id: 'dd', label: '电度 (DD)' }
                  ]"
                  :key="tab.id"
                  @click="pointCategoryFilter = tab.id as PointCategory"
                  class="flex-1 py-1 cursor-pointer border-r last:border-r-0 border-[#dcd3bf]"
                  :class="pointCategoryFilter === tab.id ? 'bg-sky-700 text-white font-bold' : 'text-slate-700 hover:bg-[#f2eee3]'"
                >
                  {{ tab.label }}
                </button>
              </div>
              <div class="relative">
                <input
                  v-model="treeSearchText"
                  placeholder="搜索测点名 / 别名 / ID / 设备..."
                  class="w-full h-7 pl-6 pr-2 bg-white border border-[#b8ad96] text-[12px] focus:outline-none focus:border-sky-700"
                />
                <Search class="w-3.5 h-3.5 text-slate-400 absolute left-2 top-1.5" />
              </div>
            </div>

            <!-- 厂站 / 间隔 / 设备多级可折叠目录树 -->
            <div class="flex-1 overflow-y-auto p-1 text-[12px]">
              <div v-for="fac in filteredTopologyTree" :key="fac.id" class="mb-0.5">
                <div
                  @click="toggleFacExpand(fac.id)"
                  class="flex items-center justify-between px-1.5 py-1 hover:bg-[#e8e1d1] cursor-pointer font-bold text-slate-900"
                >
                  <span class="flex items-center gap-1 truncate">
                    <ChevronDown v-if="expandedFacs.has(fac.id) || treeSearchText.trim()" class="w-3.5 h-3.5 shrink-0" />
                    <ChevronRight v-else class="w-3.5 h-3.5 shrink-0" />
                    <span class="truncate">{{ fac.name }}</span>
                  </span>
                  <span class="text-[11px] font-mono text-slate-500">{{ fac.pointCount }}</span>
                </div>

                <div v-if="expandedFacs.has(fac.id) || treeSearchText.trim()" class="pl-3">
                  <div v-for="bay in fac.bays" :key="bay.id">
                    <div
                      @click="toggleBayExpand(bay.id)"
                      class="flex items-center justify-between px-1.5 py-1 hover:bg-[#e8e1d1] cursor-pointer font-medium text-slate-800"
                    >
                      <span class="flex items-center gap-1 truncate">
                        <ChevronDown v-if="expandedBays.has(bay.id) || treeSearchText.trim()" class="w-3.5 h-3.5 shrink-0" />
                        <ChevronRight v-else class="w-3.5 h-3.5 shrink-0" />
                        <span class="truncate">{{ bay.name }}</span>
                      </span>
                      <span class="text-[11px] font-mono text-slate-400">{{ bay.pointCount }}</span>
                    </div>

                    <div v-if="expandedBays.has(bay.id) || treeSearchText.trim()" class="pl-3">
                      <div v-for="dev in bay.devices" :key="dev.id">
                        <div
                          @click="toggleDevExpand(dev.id)"
                          class="flex items-center justify-between px-1.5 py-0.5 hover:bg-[#e8e1d1] cursor-pointer text-slate-700"
                        >
                          <span class="flex items-center gap-1 truncate">
                            <ChevronDown v-if="expandedDevs.has(dev.id) || treeSearchText.trim()" class="w-3 h-3 shrink-0" />
                            <ChevronRight v-else class="w-3 h-3 shrink-0" />
                            <span class="truncate">{{ dev.name }}</span>
                          </span>
                          <span class="text-[10.5px] font-mono text-slate-400">{{ dev.points.length }}</span>
                        </div>

                        <div v-if="expandedDevs.has(dev.id) || treeSearchText.trim()" class="pl-4 py-0.5 space-y-0.5">
                          <div
                            v-for="pt in dev.points"
                            :key="pt.key"
                            @click="addOrToggleChannel(pt)"
                            class="flex items-center justify-between gap-1.5 px-1.5 py-1 cursor-pointer border"
                            :class="isPointSelected(pt.key) ? 'bg-sky-50 border-sky-400 text-sky-900 font-bold' : 'border-transparent hover:bg-white hover:border-[#cfc5b0] text-slate-800'"
                          >
                            <div class="flex items-center gap-1.5 min-w-0">
                              <span
                                class="w-3.5 h-3.5 border flex items-center justify-center shrink-0"
                                :class="isPointSelected(pt.key) ? 'bg-sky-700 border-sky-700 text-white' : 'bg-white border-slate-400'"
                              >
                                <Check v-if="isPointSelected(pt.key)" class="w-2.5 h-2.5 stroke-[3]" />
                              </span>
                              <span class="truncate" :title="`${pt.name} (ID:${pt.id})`">{{ pt.name }}</span>
                            </div>
                            <span class="text-[10.5px] font-mono text-slate-500 shrink-0">
                              {{ pt.category === 'dd' ? 'DD' : 'YC' }}{{ pt.unit ? '·' + pt.unit : '' }}
                            </span>
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              </div>

              <div v-if="filteredTopologyTree.length === 0" class="py-10 text-center text-slate-400 text-xs">
                暂无匹配的{{ pointCategoryFilter === 'dd' ? '电度' : '遥测' }}测点
              </div>
            </div>
          </div>
        </div>

        <!-- 右侧内容视口 -->
        <div class="flex-1 flex flex-col min-w-0 min-h-0 overflow-hidden bg-white">
          <!-- 1. 趋势曲线图 -->
          <div
            v-show="activeViewTab === 'chart'"
            class="flex-1 relative bg-[#000000] min-h-0 overflow-hidden"
          >
            <div ref="chartRef" class="w-full h-full" />
            <div
              v-if="selectedChannels.length === 0"
              class="absolute inset-0 flex items-center justify-center pointer-events-none text-slate-400 text-sm"
            >
              请在左侧测点列表选择测点后点击“查询曲线”
            </div>
          </div>

          <!-- 2. 采样数据明细表 -->
          <div
            v-if="activeViewTab === 'table'"
            class="flex-1 flex flex-col min-h-0 overflow-hidden bg-white"
          >
            <div class="h-9 px-3 bg-[#f7f4eb] border-b border-[#cfc5b0] flex items-center justify-between text-[12px] shrink-0">
              <div class="flex items-center gap-3">
                <label class="flex items-center gap-1.5 cursor-pointer font-medium text-slate-800">
                  <input type="checkbox" v-model="onlyShowValidRows" class="accent-sky-700 cursor-pointer" />
                  <span>仅显示有效采样行</span>
                </label>
                <button
                  @click="tableSortDesc = !tableSortDesc"
                  class="px-2 py-0.5 bg-white border border-[#b8ad96] text-slate-800 cursor-pointer hover:bg-[#ebe4d4]"
                >
                  时间排序: {{ tableSortDesc ? '降序 (新->旧)' : '升序 (旧->新)' }}
                </button>
              </div>
              <span class="font-mono text-slate-600">
                显示 {{ visibleTableRows.length }} / 共 {{ alignedDetailRows.length }} 条时间记录
              </span>
            </div>

            <div class="flex-1 overflow-auto">
              <table class="w-full border-collapse text-[12.5px]">
                <thead class="sticky top-0 bg-[#e5decb] border-b-2 border-[#b8ad96] text-slate-900 font-bold z-10">
                  <tr>
                    <th class="py-2 px-2 border-r border-[#b8ad96] w-14 text-center">序号</th>
                    <th class="py-2 px-3 border-r border-[#b8ad96] w-44 text-center">采样时间</th>
                    <th
                      v-for="ch in selectedChannels"
                      :key="ch.key"
                      class="py-2 px-3 border-r border-[#b8ad96] text-right min-w-[130px]"
                    >
                      <div class="flex items-center justify-end gap-1.5">
                        <span class="w-2.5 h-2.5 inline-block shrink-0" :style="{ backgroundColor: ch.color }"></span>
                        <span class="truncate">{{ ch.name }}</span>
                        <span v-if="ch.unit" class="text-[11px] font-normal text-slate-600">({{ ch.unit }})</span>
                      </div>
                    </th>
                  </tr>
                </thead>
                <tbody class="divide-y divide-slate-200 font-mono">
                  <tr
                    v-for="(row, idx) in visibleTableRows"
                    :key="row.timeStr"
                    class="hover:bg-sky-50/70"
                    :class="idx % 2 === 1 ? 'bg-slate-50/60' : 'bg-white'"
                  >
                    <td class="py-1.5 px-2 border-r border-slate-200 text-center text-slate-500">{{ idx + 1 }}</td>
                    <td class="py-1.5 px-3 border-r border-slate-200 text-center text-slate-800">{{ row.timeStr }}</td>
                    <td
                      v-for="ch in selectedChannels"
                      :key="ch.key"
                      class="py-1.5 px-3 border-r border-slate-200 text-right tabular-nums"
                      :class="row.values[ch.key]?.isNull ? 'text-slate-400' : 'text-slate-900 font-semibold'"
                    >
                      {{ row.values[ch.key] && !row.values[ch.key].isNull ? formatNumber(row.values[ch.key].val) : '--' }}
                    </td>
                  </tr>
                </tbody>
              </table>
              <div v-if="alignedDetailRows.length > visibleTableRows.length" class="p-3 text-center">
                <button
                  @click="tableDisplayLimit += TABLE_ROW_PAGE_SIZE"
                  class="px-4 py-1.5 bg-[#ebe4d4] hover:bg-[#ded5c0] border border-[#b8ad96] text-sky-800 text-xs font-medium cursor-pointer"
                >
                  加载更多明细行（剩余 {{ alignedDetailRows.length - visibleTableRows.length }} 条）
                </button>
              </div>
              <div v-if="alignedDetailRows.length === 0" class="py-16 text-center text-slate-400 text-sm">
                暂无历史采样明细记录
              </div>
            </div>
          </div>

          <!-- 3. 极值与统计分析表 -->
          <div
            v-if="activeViewTab === 'stats'"
            class="flex-1 flex flex-col min-h-0 overflow-hidden bg-white"
          >
            <div class="h-9 px-3 bg-[#f7f4eb] border-b border-[#cfc5b0] flex items-center justify-between text-[12px] shrink-0">
              <span class="text-slate-700">
                统计汇总（点击上方【极值核查】可直接调用数据库 <span class="font-mono font-bold">max_min</span> 获取全量原始极值时刻）
              </span>
              <span class="font-mono text-slate-600">通道数: {{ channelStatsRows.length }}</span>
            </div>
            <div class="flex-1 overflow-auto">
              <table class="w-full border-collapse text-[12.5px]">
                <thead class="sticky top-0 bg-[#e5decb] border-b-2 border-[#b8ad96] text-slate-900 font-bold z-10">
                  <tr>
                    <th class="py-2 px-2 border-r border-[#b8ad96] text-center w-12">序号</th>
                    <th class="py-2 px-2 border-r border-[#b8ad96] text-left">测点名称</th>
                    <th class="py-2 px-2 border-r border-[#b8ad96] text-center w-24">测点ID</th>
                    <th class="py-2 px-2 border-r border-[#b8ad96] text-center w-16">单位</th>
                    <th class="py-2 px-2 border-r border-[#b8ad96] text-right">有效/总点</th>
                    <th class="py-2 px-2 border-r border-[#b8ad96] text-center">完整率</th>
                    <th class="py-2 px-2 border-r border-[#b8ad96] text-right">最大值 (曲线)</th>
                    <th class="py-2 px-2 border-r border-[#b8ad96] text-center">最大值时刻</th>
                    <th class="py-2 px-2 border-r border-[#b8ad96] text-right">最小值 (曲线)</th>
                    <th class="py-2 px-2 border-r border-[#b8ad96] text-center">最小值时刻</th>
                    <th class="py-2 px-2 border-r border-[#b8ad96] text-right">均值</th>
                    <th class="py-2 px-2 border-r border-[#b8ad96] text-right">首末差值</th>
                    <th v-if="exactMaxMinMap.size > 0" class="py-2 px-2 border-r border-[#b8ad96] text-right bg-sky-50">库内极值(大/小)</th>
                    <th class="py-2 px-2 text-left">状态</th>
                  </tr>
                </thead>
                <tbody class="divide-y divide-slate-200 font-mono">
                  <tr
                    v-for="(row, idx) in channelStatsRows"
                    :key="row.key"
                    class="hover:bg-sky-50/70"
                  >
                    <td class="py-2 px-2 border-r border-slate-200 text-center text-slate-500">{{ idx + 1 }}</td>
                    <td class="py-2 px-2 border-r border-slate-200 font-sans font-bold text-slate-900">
                      {{ row.devName ? row.devName + ' · ' : '' }}{{ row.name }}
                    </td>
                    <td class="py-2 px-2 border-r border-slate-200 text-center text-slate-600">{{ row.id }}</td>
                    <td class="py-2 px-2 border-r border-slate-200 text-center text-slate-600">{{ row.unit || '-' }}</td>
                    <td class="py-2 px-2 border-r border-slate-200 text-right">{{ row.validCount }} / {{ row.totalPoints }}</td>
                    <td class="py-2 px-2 border-r border-slate-200 text-center">{{ row.completeness }}</td>
                    <td class="py-2 px-2 border-r border-slate-200 text-right font-bold text-rose-700">{{ formatNumber(row.maxVal) }}</td>
                    <td class="py-2 px-2 border-r border-slate-200 text-center text-slate-600">{{ row.maxTime }}</td>
                    <td class="py-2 px-2 border-r border-slate-200 text-right font-bold text-sky-700">{{ formatNumber(row.minVal) }}</td>
                    <td class="py-2 px-2 border-r border-slate-200 text-center text-slate-600">{{ row.minTime }}</td>
                    <td class="py-2 px-2 border-r border-slate-200 text-right">{{ formatNumber(row.avgVal) }}</td>
                    <td class="py-2 px-2 border-r border-slate-200 text-right text-emerald-700">{{ formatNumber(row.deltaVal) }}</td>
                    <td v-if="exactMaxMinMap.size > 0" class="py-2 px-2 border-r border-slate-200 text-right bg-sky-50/40 text-[11.5px]">
                      <div v-if="row.exactMaxVal !== null">{{ formatNumber(row.exactMaxVal) }} ({{ row.exactMaxTime?.slice(11) }})</div>
                      <div v-if="row.exactMinVal !== null">{{ formatNumber(row.exactMinVal) }} ({{ row.exactMinTime?.slice(11) }})</div>
                      <span v-if="row.exactMaxVal === null && row.exactMinVal === null">--</span>
                    </td>
                    <td class="py-2 px-2 font-sans text-[12px]" :class="row.ok ? 'text-emerald-700' : 'text-rose-600'">
                      {{ row.ok ? '正常' : (row.msg || '未配置采样') }}
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </div>

      <!-- ===================================================================== -->
      <!-- 3. PRS-7000 底部视图切换标签与状态栏                                    -->
      <!-- ===================================================================== -->
      <div class="h-9 bg-[#ebe4d4] border-t border-[#b8ad96] px-2 flex items-center justify-between shrink-0 text-[12.5px] print:hidden">
        <div class="flex items-center gap-1">
          <button
            @click="activeViewTab = 'chart'"
            class="px-3 py-1 font-bold flex items-center gap-1.5 cursor-pointer border"
            :class="activeViewTab === 'chart' ? 'bg-sky-700 text-white border-sky-900' : 'bg-[#f4efe4] text-slate-800 border-[#b8ad96] hover:bg-[#e4dcce]'"
          >
            <LineChart class="w-3.5 h-3.5" />
            <span>历史趋势曲线</span>
          </button>
          <button
            @click="activeViewTab = 'table'"
            class="px-3 py-1 font-bold flex items-center gap-1.5 cursor-pointer border"
            :class="activeViewTab === 'table' ? 'bg-sky-700 text-white border-sky-900' : 'bg-[#f4efe4] text-slate-800 border-[#b8ad96] hover:bg-[#e4dcce]'"
          >
            <Table2 class="w-3.5 h-3.5" />
            <span>采样数据明细</span>
          </button>
          <button
            @click="activeViewTab = 'stats'"
            class="px-3 py-1 font-bold flex items-center gap-1.5 cursor-pointer border"
            :class="activeViewTab === 'stats' ? 'bg-sky-700 text-white border-sky-900' : 'bg-[#f4efe4] text-slate-800 border-[#b8ad96] hover:bg-[#e4dcce]'"
          >
            <BarChart3 class="w-3.5 h-3.5" />
            <span>极值与统计分析</span>
          </button>
        </div>

        <div class="flex items-center gap-4 text-slate-700 font-mono text-[12px] pr-1">
          <span>通道: <strong class="text-slate-900">{{ selectedChannels.length }}</strong></span>
          <span>模式: <strong class="text-slate-900">{{ lastExecutedMode === 'curve' ? `等间隔(${timePace}s)` : '原始采样' }}</strong></span>
          <span>有效点: <strong class="text-sky-800">{{ totalValidSamples }}</strong></span>
          <span v-if="lastQueryCostMs > 0">耗时: <strong class="text-emerald-700">{{ lastQueryCostMs }}ms</strong></span>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
@media print {
  * {
    -webkit-print-color-adjust: exact !important;
    print-color-adjust: exact !important;
  }
}
</style>
