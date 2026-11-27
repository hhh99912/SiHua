<script setup lang="ts">
import { ref, shallowRef, computed, onMounted, onBeforeUnmount, watch } from 'vue';
import {
  RefreshCw,
  Download,
  RotateCcw,
  AlertTriangle,
  X,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight
} from 'lucide-vue-next';
import {
  scadaFacilities,
  loadLocalScadaConfigFile,
  fetchScadaRealtime,
  rawYcValues,
  rawYxValues,
  rawDdValues,
  rawYcQuality,
  rawYxQuality,
  rawDdQuality,
  cachedRealtimeYx,
  isBadCommQuality,
  YX_STATUS_DICT,
  YC_STATUS_DICT,
  ScadaFacilityNode
} from '../utils/scadaClient';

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
// 1. 数据结构定义与实时点表项规约
// ============================================================================
export interface RealtimeTablePointItem {
  id: number;
  category: 'yc' | 'yx' | 'dd';
  categoryName: string;
  facId: number | string;
  facName: string;
  bayId: number | string;
  bayName: string;
  devId: number | string;
  devName: string;
  devAlias: string;
  pointName: string;
  pointAlias: string;
  val: number;
  status: number;
  statusName: string;
  quality: number;
}

// 统一深瑞 SCADA 米白主题色阶定义
const themeBg = 'bg-[#f4efe4]';

// 测点类型过滤 Tab: 默认遥测 (YC)
const activeCategoryTab = ref<'yc' | 'yx' | 'dd'>('yc');

// 级联筛选与关键词搜索
const selectedFacName = ref<string>('all');
const selectedBayName = ref<string>('all');
const selectedDevName = ref<string>('all');
const baySearchText = ref<string>('');
const signalSearchText = ref<string>('');

// 前端分页参数
const pageSize = ref<number>(50);
const currentPage = ref<number>(1);
const pageJumpInput = ref<string>('1');
const realtimeRenderVersion = ref<number>(0);

// 自动刷新与刷新频率 (固定 1.0 秒仅轮询当前页测点)
const isAutoRefreshEnabled = ref<boolean>(true);
const isRefreshing = ref<boolean>(false);
const isReloadingConfig = ref<boolean>(false);

// 表格列宽配置与鼠标拖动调整大小
interface ColWidthMap {
  index: number;
  facName: number;
  bayName: number;
  devName: number;
  devAlias: number;
  pointName: number;
  val: number;
  status: number;
  pointId: number;
  quality: number;
}

const DEFAULT_COL_WIDTHS: ColWidthMap = {
  index: 55,
  facName: 160,
  bayName: 150,
  devName: 130,
  devAlias: 130,
  pointName: 220,
  val: 130,
  status: 110,
  pointId: 100,
  quality: 95
};

const colWidths = ref<ColWidthMap>({ ...DEFAULT_COL_WIDTHS });

// 鼠标拖动列宽
const isResizingCol = ref(false);
let resizingColKey: keyof ColWidthMap | null = null;
let startResizeX = 0;
let startResizeWidth = 0;

const startColResize = (colKey: keyof ColWidthMap, event: MouseEvent) => {
  event.preventDefault();
  event.stopPropagation();
  isResizingCol.value = true;
  resizingColKey = colKey;
  startResizeX = event.clientX;
  startResizeWidth = colWidths.value[colKey];

  document.addEventListener('mousemove', onColResizeMove);
  document.addEventListener('mouseup', onColResizeEnd);
};

const onColResizeMove = (event: MouseEvent) => {
  if (!isResizingCol.value || !resizingColKey) return;
  const deltaX = event.clientX - startResizeX;
  const newWidth = Math.max(45, startResizeWidth + deltaX);
  colWidths.value[resizingColKey] = newWidth;
};

const onColResizeEnd = () => {
  isResizingCol.value = false;
  resizingColKey = null;
  document.removeEventListener('mousemove', onColResizeMove);
  document.removeEventListener('mouseup', onColResizeEnd);
};

// ============================================================================
// 2. 与数据集中心共享同一静态 JSON 配置 (scadaFacilities / data/scada_config.json)
// ============================================================================
const allPointList = shallowRef<RealtimeTablePointItem[]>([]);
const pointIndexMap = new Map<string, RealtimeTablePointItem>();

const buildStaticPointsFromFacilities = (facs: ScadaFacilityNode[]) => {
  const list: RealtimeTablePointItem[] = [];
  pointIndexMap.clear();

  (facs || []).forEach((fac: any) => {
    const fId = fac.fac_id ?? fac.id ?? '';
    const fName = fac.fac_name || fac.name || '变电站';

    (fac.bays || []).forEach((bay: any) => {
      const bId = bay.bay_id ?? bay.id ?? '';
      const bName = bay.bay_name || bay.name || '主接线间隔';

      const devices = bay.devices || bay.cb_devices || [];
      devices.forEach((dev: any) => {
        const dId = dev.dev_id ?? dev.id ?? '';
        const dName = dev.dev_name || dev.name || '智能装置';
        const dAlias = dev.alias || dev.dev_alias || dName || 'IED';

        // 1. 遥测 (YC)
        const ycPoints = dev.yc_list || dev.yc_points || [];
        ycPoints.forEach((yc: any) => {
          const ptId = Number(yc.id);
          const rawVal = rawYcValues.has(ptId) ? rawYcValues.get(ptId)! : Number(yc.val ?? yc.value ?? 0);
          const status = rawYcQuality.has(ptId) ? rawYcQuality.get(ptId)! : Number(yc.status ?? 0);
          const quality = isBadCommQuality(status) ? status : Number(yc.q ?? 0);
          const item: RealtimeTablePointItem = {
            id: ptId,
            category: 'yc',
            categoryName: '遥测',
            facId: fId,
            facName: fName,
            bayId: bId,
            bayName: bName,
            devId: dId,
            devName: dName,
            devAlias: dAlias,
            pointName: yc.name || `遥测测点 ${ptId}`,
            pointAlias: yc.alias || '',
            val: rawVal,
            status,
            statusName: YC_STATUS_DICT[status] || yc.status_name || '正常',
            quality
          };
          list.push(item);
          pointIndexMap.set(`yc:${ptId}`, item);
        });

        // 2. 遥信 (YX) - 实际测量值仅保留 0/1，不翻译分合闸
        const yxPoints = dev.yx_list || dev.yx_points || [];
        yxPoints.forEach((yx: any) => {
          const ptId = Number(yx.id);
          const rawVal = rawYxValues.has(ptId) ? rawYxValues.get(ptId)! : Number(yx.val ?? yx.value ?? 0);
          const status = rawYxQuality.has(ptId) ? rawYxQuality.get(ptId)! : Number(yx.status ?? 0);
          const cachedYx = cachedRealtimeYx.get(ptId);
          const quality = cachedYx?.q !== undefined ? Number(cachedYx.q) : Number(yx.q ?? (isBadCommQuality(status) ? status : 0));
          const item: RealtimeTablePointItem = {
            id: ptId,
            category: 'yx',
            categoryName: '遥信',
            facId: fId,
            facName: fName,
            bayId: bId,
            bayName: bName,
            devId: dId,
            devName: dName,
            devAlias: dAlias,
            pointName: yx.name || `遥信测点 ${ptId}`,
            pointAlias: yx.alias || '',
            val: rawVal,
            status,
            statusName: YX_STATUS_DICT[status] || yx.status_name || (status === 0 ? '正常' : `状态(${status})`),
            quality
          };
          list.push(item);
          pointIndexMap.set(`yx:${ptId}`, item);
        });

        // 3. 电度 (DD)
        const ddPoints = dev.dd_list || dev.dd_points || [];
        ddPoints.forEach((dd: any) => {
          const ptId = Number(dd.id);
          const rawVal = rawDdValues.has(ptId) ? rawDdValues.get(ptId)! : Number(dd.val ?? dd.value ?? 0);
          const status = rawDdQuality.has(ptId) ? rawDdQuality.get(ptId)! : Number(dd.status ?? 0);
          const quality = isBadCommQuality(status) ? status : Number(dd.q ?? 0);
          const item: RealtimeTablePointItem = {
            id: ptId,
            category: 'dd',
            categoryName: '电度',
            facId: fId,
            facName: fName,
            bayId: bId,
            bayName: bName,
            devId: dId,
            devName: dName,
            devAlias: dAlias,
            pointName: dd.name || `电度计量 ${ptId}`,
            pointAlias: dd.alias || '',
            val: rawVal,
            status,
            statusName: dd.status_name || (status === 0 ? '正常' : (YC_STATUS_DICT[status] || '异常')),
            quality
          };
          list.push(item);
          pointIndexMap.set(`dd:${ptId}`, item);
        });
      });
    });
  });

  allPointList.value = list;
  realtimeRenderVersion.value++;
};

// ============================================================================
// 3. 动态级联筛选可选项、过滤列表与前端分页
// ============================================================================
const availableFacilities = computed(() => {
  const set = new Set<string>();
  allPointList.value.forEach(p => {
    if (p.facName) set.add(p.facName);
  });
  return Array.from(set);
});

const availableBays = computed(() => {
  const set = new Set<string>();
  allPointList.value.forEach(p => {
    if (selectedFacName.value !== 'all' && p.facName !== selectedFacName.value) return;
    if (p.bayName) set.add(p.bayName);
  });
  return Array.from(set);
});

const availableDevices = computed(() => {
  const set = new Set<string>();
  allPointList.value.forEach(p => {
    if (selectedFacName.value !== 'all' && p.facName !== selectedFacName.value) return;
    if (selectedBayName.value !== 'all' && p.bayName !== selectedBayName.value) return;
    if (p.devName) set.add(p.devName);
  });
  return Array.from(set);
});

watch(selectedFacName, () => {
  if (selectedBayName.value !== 'all' && !availableBays.value.includes(selectedBayName.value)) {
    selectedBayName.value = 'all';
  }
  if (selectedDevName.value !== 'all' && !availableDevices.value.includes(selectedDevName.value)) {
    selectedDevName.value = 'all';
  }
});

watch(selectedBayName, () => {
  if (selectedDevName.value !== 'all' && !availableDevices.value.includes(selectedDevName.value)) {
    selectedDevName.value = 'all';
  }
});

// 重置筛选条件
const handleResetFilters = () => {
  selectedFacName.value = 'all';
  selectedBayName.value = 'all';
  selectedDevName.value = 'all';
  baySearchText.value = '';
  signalSearchText.value = '';
};

// 筛选核心过滤逻辑
const filteredPoints = computed(() => {
  let list = allPointList.value;

  // 1. 类型过滤 (仅限 yc / yx / dd)
  list = list.filter(p => p.category === activeCategoryTab.value);

  // 2. 厂站过滤
  if (selectedFacName.value !== 'all') {
    list = list.filter(p => p.facName === selectedFacName.value);
  }

  // 3. 间隔过滤
  if (selectedBayName.value !== 'all') {
    list = list.filter(p => p.bayName === selectedBayName.value);
  }

  // 4. 设备过滤
  if (selectedDevName.value !== 'all') {
    list = list.filter(p => p.devName === selectedDevName.value);
  }

  // 5. 间隔名称文本过滤
  if (baySearchText.value.trim()) {
    const kw = baySearchText.value.trim().toLowerCase();
    list = list.filter(p => p.bayName.toLowerCase().includes(kw));
  }

  // 6. 信号名称文本过滤
  if (signalSearchText.value.trim()) {
    const kw = signalSearchText.value.trim().toLowerCase();
    list = list.filter(p =>
      p.pointName.toLowerCase().includes(kw) ||
      p.pointAlias.toLowerCase().includes(kw) ||
      String(p.id).includes(kw)
    );
  }

  return list;
});

// 前端分页计算
const totalPages = computed(() => {
  const total = filteredPoints.value.length;
  return Math.max(1, Math.ceil(total / pageSize.value));
});

const paginatedRows = computed(() => {
  const _v = realtimeRenderVersion.value;
  void _v;
  const start = (currentPage.value - 1) * pageSize.value;
  return filteredPoints.value.slice(start, start + pageSize.value);
});

const pageStartItemIndex = computed(() => {
  if (filteredPoints.value.length === 0) return 0;
  return (currentPage.value - 1) * pageSize.value + 1;
});

const pageEndItemIndex = computed(() => {
  return Math.min(currentPage.value * pageSize.value, filteredPoints.value.length);
});

const goToPage = (page: number) => {
  const target = Math.max(1, Math.min(totalPages.value, Math.floor(page)));
  if (target !== currentPage.value) {
    currentPage.value = target;
  }
  pageJumpInput.value = String(currentPage.value);
};

const handleJumpPage = () => {
  const parsed = parseInt(pageJumpInput.value, 10);
  if (!isNaN(parsed)) {
    goToPage(parsed);
  } else {
    pageJumpInput.value = String(currentPage.value);
  }
};

// 统计各分类数量
const stats = computed(() => {
  const list = allPointList.value;
  let totalYc = 0;
  let totalYx = 0;
  let totalDd = 0;
  for (let i = 0; i < list.length; i++) {
    const item = list[i];
    if (item.category === 'yc') totalYc++;
    else if (item.category === 'yx') totalYx++;
    else if (item.category === 'dd') totalDd++;
  }
  return {
    total: list.length,
    yc: totalYc,
    yx: totalYx,
    dd: totalDd,
    filteredCount: filteredPoints.value.length
  };
});

// ============================================================================
// 4. 仅针对当前分页测点的 1.0 秒实时通信轮询同步逻辑
// ============================================================================
let pollTimer: ReturnType<typeof setInterval> | null = null;
let isPolling = false;
let pendingForcePoll = false;
let configSyncChannel: BroadcastChannel | null = null;

const pollRealtimeDataOnce = async (forceIfBusy = false) => {
  if (isPolling) {
    if (forceIfBusy) {
      pendingForcePoll = true;
    }
    return;
  }
  isPolling = true;

  try {
    const start = (currentPage.value - 1) * pageSize.value;
    const pageItems = filteredPoints.value.slice(start, start + pageSize.value);
    if (pageItems.length === 0) {
      return;
    }

    const ycIds: number[] = [];
    const yxIds: number[] = [];
    const ddIds: number[] = [];

    for (let i = 0; i < pageItems.length; i++) {
      const p = pageItems[i];
      if (p.category === 'yc') ycIds.push(p.id);
      else if (p.category === 'yx') yxIds.push(p.id);
      else if (p.category === 'dd') ddIds.push(p.id);
    }

    const res = await fetchScadaRealtime({
      yc_ids: ycIds,
      yx_ids: yxIds,
      dd_ids: ddIds
    });

    if (res.success && res.data) {
      (res.data.yc || []).forEach(y => {
        const item = pointIndexMap.get(`yc:${Number(y.id)}`);
        if (item) {
          const nextStatus = Number(y.status ?? 0);
          item.val = Number(y.val ?? 0);
          item.status = nextStatus;
          item.statusName = YC_STATUS_DICT[nextStatus] || '正常';
          item.quality = isBadCommQuality(nextStatus) ? nextStatus : 0;
        }
      });

      (res.data.yx || []).forEach(x => {
        const item = pointIndexMap.get(`yx:${Number(x.id)}`);
        if (item) {
          const nextVal = x.val !== undefined ? Number(x.val) : (x.value !== undefined ? Number(x.value) : 0);
          const nextStatus = Number(x.status ?? 0);
          item.val = nextVal;
          item.status = nextStatus;
          item.statusName = YX_STATUS_DICT[nextStatus] || x.status_name || (nextStatus === 0 ? '正常' : `状态(${nextStatus})`);
          item.quality = x.q !== undefined ? Number(x.q) : (isBadCommQuality(nextStatus) ? nextStatus : 0);
        }
      });

      (res.data.dd || []).forEach(d => {
        const item = pointIndexMap.get(`dd:${Number(d.id)}`);
        if (item) {
          const nextStatus = Number(d.status ?? 0);
          item.val = Number(d.val ?? 0);
          item.status = nextStatus;
          item.statusName = nextStatus === 0 ? '正常' : (YC_STATUS_DICT[nextStatus] || '异常');
          item.quality = isBadCommQuality(nextStatus) ? nextStatus : 0;
        }
      });

      realtimeRenderVersion.value++;
    }
  } catch {
    // 忽略偶发网络抖动
  } finally {
    isPolling = false;
    if (pendingForcePoll) {
      pendingForcePoll = false;
      pollRealtimeDataOnce(false);
    }
  }
};

const startPolling = () => {
  stopPolling();
  // 严格定死 1000ms (1.0秒) 恒定轮询当前页测点
  pollTimer = setInterval(() => {
    if (isAutoRefreshEnabled.value) {
      pollRealtimeDataOnce();
    }
  }, 1000);
};

const stopPolling = () => {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
  isPolling = false;
  pendingForcePoll = false;
};

// 手动强制立即刷新当前页
const handleManualRefresh = async () => {
  isRefreshing.value = true;
  await pollRealtimeDataOnce(true);
  setTimeout(() => {
    isRefreshing.value = false;
  }, 300);
};

// 重载静态点表配置文件 (data/scada_config.json)
const handleReloadStaticConfig = async () => {
  isReloadingConfig.value = true;
  try {
    await loadLocalScadaConfigFile();
    buildStaticPointsFromFacilities(scadaFacilities.value);
    await pollRealtimeDataOnce(true);
  } finally {
    setTimeout(() => {
      isReloadingConfig.value = false;
    }, 250);
  }
};

// 导出 CSV 表格 (遥信测量值仅导出 0/1)
const handleExportCsv = () => {
  try {
    const list = filteredPoints.value;
    if (list.length === 0) return;

    const headers = [
      '序号', '厂站名称', '间隔名称', '设备名称', '装置名称', '信号名称',
      '实际测量值', '状态字', '全表序号', '品质'
    ];

    const rows = list.map((item, idx) => [
      idx + 1,
      `"${item.facName}"`,
      `"${item.bayName}"`,
      `"${item.devName}"`,
      `"${item.devAlias}"`,
      `"${item.pointName}"`,
      item.category === 'yx' ? formatYxRawValue(item.val) : item.val,
      `"${item.statusName}"`,
      item.id,
      item.quality === 0 ? '0 (有效)' : `${item.quality} (异常)`
    ]);

    const csvContent = '\uFEFF' + [headers.join(','), ...rows.map(r => r.join(','))].join('\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.setAttribute('download', `SCADA_实时数据_${activeCategoryTab.value.toUpperCase()}_${new Date().toISOString().slice(0, 10)}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  } catch (err) {
    console.error('导出失败:', err);
  }
};

// ============================================================================
// 5. 表格滚动同步与测量值格式化
// ============================================================================
const tableContainerRef = ref<HTMLDivElement | null>(null);
const headerScrollRef = ref<HTMLDivElement | null>(null);
const rowHeight = 32;

const onTableScroll = (e: Event) => {
  const target = e.target as HTMLElement;
  if (!target) return;
  if (headerScrollRef.value) {
    headerScrollRef.value.scrollLeft = target.scrollLeft;
  }
};

const formatYxRawValue = (val: unknown): string => {
  const num = Number(val);
  if (num === 1) return '1';
  if (num === 0) return '0';
  return Number.isNaN(num) ? '0' : String(num);
};

// 测点数值格式化 (遥信仅显示 0/1，不翻译分合闸)
const formatDisplayValue = (item: RealtimeTablePointItem) => {
  if (item.category === 'yx') {
    return formatYxRawValue(item.val);
  }
  if (typeof item.val === 'number') {
    if (Math.abs(item.val) >= 1000) return item.val.toFixed(2);
    if (Math.abs(item.val) < 1 && item.val !== 0) return item.val.toFixed(4);
    return item.val.toFixed(2);
  }
  return item.val ?? 0;
};

// 筛选条件或 Tab 变化时重置到第 1 页并立刻拉取当前页实时数据
watch(
  [activeCategoryTab, selectedFacName, selectedBayName, selectedDevName, baySearchText, signalSearchText, pageSize],
  () => {
    const pageChanged = currentPage.value !== 1;
    currentPage.value = 1;
    pageJumpInput.value = '1';
    if (tableContainerRef.value) {
      tableContainerRef.value.scrollTop = 0;
    }
    if (!pageChanged) {
      pollRealtimeDataOnce(true);
    }
  }
);

// 翻页时立刻拉取新页实时数据并回到表头顶部
watch(currentPage, (page) => {
  pageJumpInput.value = String(page);
  if (tableContainerRef.value) {
    tableContainerRef.value.scrollTop = 0;
  }
  pollRealtimeDataOnce(true);
});

watch(totalPages, (maxPage) => {
  if (currentPage.value > maxPage) {
    currentPage.value = maxPage;
    pageJumpInput.value = String(maxPage);
  }
});

// 监听与数据集中心共享的静态点表配置变化
watch(
  scadaFacilities,
  (newFacs) => {
    buildStaticPointsFromFacilities(newFacs || []);
    if (selectedFacName.value !== 'all' && !availableFacilities.value.includes(selectedFacName.value)) {
      selectedFacName.value = 'all';
    }
  },
  { immediate: true }
);

// 挂载与卸载
onMounted(async () => {
  // 直接与数据集界面共享读取本地静态配置文件 data/scada_config.json，不再请求冗长全量配置接口
  await loadLocalScadaConfigFile();
  buildStaticPointsFromFacilities(scadaFacilities.value || []);

  if (typeof BroadcastChannel !== 'undefined') {
    try {
      configSyncChannel = new BroadcastChannel('scada_config_sync_channel');
      configSyncChannel.onmessage = async (event) => {
        if (event.data?.type === 'scada-config-updated') {
          await loadLocalScadaConfigFile();
          buildStaticPointsFromFacilities(scadaFacilities.value || []);
          pollRealtimeDataOnce(true);
        }
      };
    } catch {}
  }

  // 立即采集当前第一页实时数据，并启动 1s 轮询
  await pollRealtimeDataOnce(true);
  startPolling();
});

onBeforeUnmount(() => {
  stopPolling();
  if (configSyncChannel) {
    try {
      configSyncChannel.close();
    } catch {}
    configSyncChannel = null;
  }
});
</script>

<template>
  <div 
    v-if="visible"
    :class="[
      isEmbedded 
        ? 'w-full h-full text-slate-800 flex flex-col font-sans select-none overflow-hidden text-[13px]'
        : 'fixed inset-0 z-50 bg-slate-950/75 backdrop-blur-xs flex flex-col select-none p-1 md:p-2',
      themeBg
    ]"
  >
    <!-- ===================================================================== -->
    <!-- 1. 顶部操作栏与分类切换                                                 -->
    <!-- ===================================================================== -->
    <div class="bg-[#ebe4d4] border-b border-[#c8c0ae] px-3 py-1.5 flex items-center justify-between shrink-0 select-none">
      <!-- 左侧：仅显示 遥测 / 遥信 / 电度 三大类型切换按钮 -->
      <div class="flex items-center gap-1">
        <button
          @click="activeCategoryTab = 'yc'"
          class="px-3 py-1 text-xs font-bold border transition-colors cursor-pointer"
          :class="activeCategoryTab === 'yc' 
            ? 'bg-sky-700 text-white border-sky-800 shadow-xs' 
            : 'bg-[#dfd7c5] text-slate-800 border-[#b8af9c] hover:bg-[#d4cbba]'"
        >
          遥测 YC ({{ stats.yc }})
        </button>
        <button
          @click="activeCategoryTab = 'yx'"
          class="px-3 py-1 text-xs font-bold border transition-colors cursor-pointer"
          :class="activeCategoryTab === 'yx' 
            ? 'bg-emerald-700 text-white border-emerald-800 shadow-xs' 
            : 'bg-[#dfd7c5] text-slate-800 border-[#b8af9c] hover:bg-[#d4cbba]'"
        >
          遥信 YX ({{ stats.yx }})
        </button>
        <button
          @click="activeCategoryTab = 'dd'"
          class="px-3 py-1 text-xs font-bold border transition-colors cursor-pointer"
          :class="activeCategoryTab === 'dd' 
            ? 'bg-purple-700 text-white border-purple-800 shadow-xs' 
            : 'bg-[#dfd7c5] text-slate-800 border-[#b8af9c] hover:bg-[#d4cbba]'"
        >
          电度 DD ({{ stats.dd }})
        </button>
      </div>

      <!-- 右侧：刷新、重载配置与导出工具 -->
      <div class="flex items-center gap-2">
        <!-- 自动刷新勾选框 (恒定 1.0 秒仅轮询当前页) -->
        <label class="flex items-center gap-1.5 cursor-pointer text-xs font-bold text-slate-800 bg-[#dfd7c5] px-2 py-1 border border-[#b8af9c]">
          <input 
            type="checkbox" 
            v-model="isAutoRefreshEnabled"
            class="w-3.5 h-3.5 text-teal-600 rounded-none cursor-pointer"
          />
          <span>自动刷新 (1.0s)</span>
        </label>

        <!-- 手动刷新按钮 -->
        <button
          @click="handleManualRefresh"
          class="px-2.5 py-1 bg-[#dfd7c5] hover:bg-[#d4cbba] active:bg-[#c9bfad] border border-[#b8af9c] flex items-center gap-1.5 text-slate-900 cursor-pointer text-xs font-bold transition-colors"
          title="立即向 SCADA 接口请求当前页最新量测值"
        >
          <RefreshCw class="w-3.5 h-3.5 text-slate-700" :class="{ 'animate-spin': isRefreshing }" />
          <span>立即刷新</span>
        </button>

        <!-- 重载静态 JSON 配置 -->
        <button
          @click="handleReloadStaticConfig"
          class="px-2.5 py-1 bg-[#dfd7c5] hover:bg-[#d4cbba] active:bg-[#c9bfad] border border-[#b8af9c] flex items-center gap-1.5 text-slate-900 cursor-pointer text-xs font-bold transition-colors"
          title="重新读取本地静态配置 (data/scada_config.json)"
        >
          <RotateCcw class="w-3.5 h-3.5 text-slate-700" :class="{ 'animate-spin': isReloadingConfig }" />
          <span>重载点表</span>
        </button>

        <!-- 导出 CSV -->
        <button
          @click="handleExportCsv"
          class="px-2.5 py-1 bg-[#dfd7c5] hover:bg-[#d4cbba] active:bg-[#c9bfad] border border-[#b8af9c] flex items-center gap-1.5 text-slate-900 cursor-pointer text-xs font-bold transition-colors"
          title="导出当前筛选出的实时数据表为 CSV 格式"
        >
          <Download class="w-3.5 h-3.5 text-slate-700" />
          <span>导出表格</span>
        </button>

        <!-- 独立弹窗模式下的关闭按钮 -->
        <button
          v-if="!isEmbedded"
          @click="emit('close')"
          class="px-2 py-1 hover:bg-rose-600 hover:text-white text-slate-700 transition-colors ml-1 cursor-pointer"
          title="关闭"
        >
          <X class="w-4 h-4" />
        </button>
      </div>
    </div>

    <!-- ===================================================================== -->
    <!-- 2. 多级级联筛选栏 (参考深瑞 SCADA 实时库界面布局)                   -->
    <!-- ===================================================================== -->
    <div class="bg-[#ebe4d4] border-b border-[#c8c0ae] px-3 py-1.5 flex items-center flex-wrap gap-2.5 text-xs text-slate-800 font-bold shrink-0 select-none">
      <!-- 厂站选择 -->
      <div class="flex items-center gap-1.5">
        <span class="text-slate-700">厂站:</span>
        <select 
          v-model="selectedFacName"
          class="bg-white border border-[#b8af9c] px-2 py-0.5 text-xs font-bold text-slate-900 focus:outline-hidden focus:border-sky-600 rounded-none cursor-pointer"
        >
          <option value="all">所有厂站</option>
          <option v-for="fac in availableFacilities" :key="fac" :value="fac">{{ fac }}</option>
        </select>
      </div>

      <!-- 间隔选择 -->
      <div class="flex items-center gap-1.5">
        <span class="text-slate-700">间隔:</span>
        <select 
          v-model="selectedBayName"
          class="bg-white border border-[#b8af9c] px-2 py-0.5 text-xs font-bold text-slate-900 focus:outline-hidden focus:border-sky-600 rounded-none cursor-pointer"
        >
          <option value="all">所有间隔</option>
          <option v-for="bay in availableBays" :key="bay" :value="bay">{{ bay }}</option>
        </select>
      </div>

      <!-- 设备选择 -->
      <div class="flex items-center gap-1.5">
        <span class="text-slate-700">设备:</span>
        <select 
          v-model="selectedDevName"
          class="bg-white border border-[#b8af9c] px-2 py-0.5 text-xs font-bold text-slate-900 focus:outline-hidden focus:border-sky-600 rounded-none cursor-pointer"
        >
          <option value="all">所有设备</option>
          <option v-for="dev in availableDevices" :key="dev" :value="dev">{{ dev }}</option>
        </select>
      </div>

      <!-- 间隔名称过滤 (文本输入) -->
      <div class="flex items-center gap-1">
        <span class="text-slate-700">间隔名称过滤:</span>
        <div class="relative">
          <input 
            type="text"
            v-model="baySearchText"
            placeholder="过滤间隔..."
            class="w-32 bg-white border border-[#b8af9c] px-2 py-0.5 text-xs text-slate-900 placeholder:text-slate-400 focus:outline-hidden focus:border-sky-600 rounded-none"
          />
          <button 
            v-if="baySearchText"
            @click="baySearchText = ''"
            class="absolute right-1 top-0.5 text-slate-400 hover:text-slate-700"
          >
            <X class="w-3 h-3" />
          </button>
        </div>
      </div>

      <!-- 信号名称过滤 (文本输入) -->
      <div class="flex items-center gap-1">
        <span class="text-slate-700">信号名称过滤:</span>
        <div class="relative">
          <input 
            type="text"
            v-model="signalSearchText"
            placeholder="搜索信号/点号..."
            class="w-40 bg-white border border-[#b8af9c] px-2 py-0.5 text-xs text-slate-900 placeholder:text-slate-400 focus:outline-hidden focus:border-sky-600 rounded-none"
          />
          <button 
            v-if="signalSearchText"
            @click="signalSearchText = ''"
            class="absolute right-1 top-0.5 text-slate-400 hover:text-slate-700"
          >
            <X class="w-3 h-3" />
          </button>
        </div>
      </div>

      <!-- 重置条件 -->
      <button
        @click="handleResetFilters"
        class="px-2 py-0.5 bg-[#dfd7c5] hover:bg-[#d4cbba] border border-[#b8af9c] text-slate-800 text-xs font-bold flex items-center gap-1 cursor-pointer transition-colors"
        title="清空并重置所有筛选器条件"
      >
        <RotateCcw class="w-3 h-3 text-slate-700" />
        <span>重置</span>
      </button>

      <!-- 匹配条数提示 -->
      <div class="ml-auto text-xs text-slate-600 font-sans font-bold">
        <span>共 <strong class="text-sky-900 font-mono">{{ filteredPoints.length }}</strong> 条数据</span>
      </div>
    </div>

    <!-- ===================================================================== -->
    <!-- 3. 核心数据表格 (展示 10 个核心字段，支持列宽拖拽与分页渲染)            -->
    <!-- ===================================================================== -->
    <div class="flex-1 flex flex-col min-h-0 bg-white relative overflow-hidden">
      <!-- 表头 (独立同步水平滚动) -->
      <div 
        ref="headerScrollRef"
        class="h-8 bg-[#dfd7c5] border-b border-[#c8c0ae] flex items-center text-xs font-bold text-slate-900 shrink-0 select-none overflow-x-hidden overflow-y-hidden"
      >
        <!-- 序号 -->
        <div 
          :style="{ width: `${colWidths.index}px`, minWidth: `${colWidths.index}px` }"
          class="h-full px-2 border-r border-[#c8c0ae] flex items-center justify-center text-center relative shrink-0"
        >
          <span>序号</span>
          <div class="absolute right-0 top-0 bottom-0 w-1 cursor-col-resize hover:bg-sky-600" @mousedown="startColResize('index', $event)" />
        </div>

        <!-- 厂站名称 -->
        <div 
          :style="{ width: `${colWidths.facName}px`, minWidth: `${colWidths.facName}px` }"
          class="h-full px-2 border-r border-[#c8c0ae] flex items-center justify-between relative shrink-0"
        >
          <span>厂站名称</span>
          <div class="absolute right-0 top-0 bottom-0 w-1 cursor-col-resize hover:bg-sky-600" @mousedown="startColResize('facName', $event)" />
        </div>

        <!-- 间隔名称 -->
        <div 
          :style="{ width: `${colWidths.bayName}px`, minWidth: `${colWidths.bayName}px` }"
          class="h-full px-2 border-r border-[#c8c0ae] flex items-center justify-between relative shrink-0"
        >
          <span>间隔名称</span>
          <div class="absolute right-0 top-0 bottom-0 w-1 cursor-col-resize hover:bg-sky-600" @mousedown="startColResize('bayName', $event)" />
        </div>

        <!-- 设备名称 -->
        <div 
          :style="{ width: `${colWidths.devName}px`, minWidth: `${colWidths.devName}px` }"
          class="h-full px-2 border-r border-[#c8c0ae] flex items-center justify-between relative shrink-0"
        >
          <span>设备名称</span>
          <div class="absolute right-0 top-0 bottom-0 w-1 cursor-col-resize hover:bg-sky-600" @mousedown="startColResize('devName', $event)" />
        </div>

        <!-- 装置名称 -->
        <div 
          :style="{ width: `${colWidths.devAlias}px`, minWidth: `${colWidths.devAlias}px` }"
          class="h-full px-2 border-r border-[#c8c0ae] flex items-center justify-between relative shrink-0"
        >
          <span>装置名称</span>
          <div class="absolute right-0 top-0 bottom-0 w-1 cursor-col-resize hover:bg-sky-600" @mousedown="startColResize('devAlias', $event)" />
        </div>

        <!-- 信号名称 -->
        <div 
          :style="{ width: `${colWidths.pointName}px`, minWidth: `${colWidths.pointName}px` }"
          class="h-full px-2 border-r border-[#c8c0ae] flex items-center justify-between relative shrink-0"
        >
          <span>信号名称</span>
          <div class="absolute right-0 top-0 bottom-0 w-1 cursor-col-resize hover:bg-sky-600" @mousedown="startColResize('pointName', $event)" />
        </div>

        <!-- 实际测量值 -->
        <div 
          :style="{ width: `${colWidths.val}px`, minWidth: `${colWidths.val}px` }"
          class="h-full px-2 border-r border-[#c8c0ae] flex items-center justify-end text-right relative shrink-0 bg-[#e4dcce]"
        >
          <span class="text-sky-900 font-bold">实际测量值</span>
          <div class="absolute right-0 top-0 bottom-0 w-1 cursor-col-resize hover:bg-sky-600" @mousedown="startColResize('val', $event)" />
        </div>

        <!-- 状态字 -->
        <div 
          :style="{ width: `${colWidths.status}px`, minWidth: `${colWidths.status}px` }"
          class="h-full px-2 border-r border-[#c8c0ae] flex items-center justify-center text-center relative shrink-0"
        >
          <span>状态字</span>
          <div class="absolute right-0 top-0 bottom-0 w-1 cursor-col-resize hover:bg-sky-600" @mousedown="startColResize('status', $event)" />
        </div>

        <!-- 全表序号 -->
        <div 
          :style="{ width: `${colWidths.pointId}px`, minWidth: `${colWidths.pointId}px` }"
          class="h-full px-2 border-r border-[#c8c0ae] flex items-center justify-center text-center relative shrink-0"
        >
          <span>全表序号</span>
          <div class="absolute right-0 top-0 bottom-0 w-1 cursor-col-resize hover:bg-sky-600" @mousedown="startColResize('pointId', $event)" />
        </div>

        <!-- 品质 -->
        <div 
          :style="{ width: `${colWidths.quality}px`, minWidth: `${colWidths.quality}px` }"
          class="h-full px-2 flex items-center justify-center text-center relative shrink-0"
        >
          <span>品质</span>
        </div>
      </div>

      <!-- 表体数据行 (分页渲染当前页测点) -->
      <div 
        ref="tableContainerRef"
        @scroll="onTableScroll"
        class="flex-1 overflow-auto bg-white select-text font-mono text-xs"
      >
        <div v-if="paginatedRows.length > 0" class="min-w-max">
          <div 
            v-for="(item, idx) in paginatedRows"
            :key="`${item.category}-${item.id}`"
            :style="{ height: `${rowHeight}px` }"
            class="flex items-center border-b border-slate-200 transition-colors text-slate-800"
            :class="[
              idx % 2 === 0 ? 'bg-white' : 'bg-[#faf8f5]',
              'hover:bg-[#eaf2f8]'
            ]"
          >
            <!-- 序号 -->
            <div 
              :style="{ width: `${colWidths.index}px`, minWidth: `${colWidths.index}px` }"
              class="px-2 border-r border-slate-200 text-center text-slate-500 font-sans shrink-0 truncate"
            >
              {{ (currentPage - 1) * pageSize + idx + 1 }}
            </div>

            <!-- 厂站名称 -->
            <div 
              :style="{ width: `${colWidths.facName}px`, minWidth: `${colWidths.facName}px` }"
              class="px-2 border-r border-slate-200 truncate font-sans shrink-0 text-slate-800"
              :title="item.facName"
            >
              {{ item.facName }}
            </div>

            <!-- 间隔名称 -->
            <div 
              :style="{ width: `${colWidths.bayName}px`, minWidth: `${colWidths.bayName}px` }"
              class="px-2 border-r border-slate-200 truncate font-sans shrink-0 text-slate-800"
              :title="item.bayName"
            >
              {{ item.bayName }}
            </div>

            <!-- 设备名称 -->
            <div 
              :style="{ width: `${colWidths.devName}px`, minWidth: `${colWidths.devName}px` }"
              class="px-2 border-r border-slate-200 truncate font-sans font-bold shrink-0 text-slate-900"
              :title="item.devName"
            >
              {{ item.devName }}
            </div>

            <!-- 装置名称 -->
            <div 
              :style="{ width: `${colWidths.devAlias}px`, minWidth: `${colWidths.devAlias}px` }"
              class="px-2 border-r border-slate-200 truncate font-sans shrink-0 text-slate-600"
              :title="item.devAlias"
            >
              {{ item.devAlias }}
            </div>

            <!-- 信号名称 -->
            <div 
              :style="{ width: `${colWidths.pointName}px`, minWidth: `${colWidths.pointName}px` }"
              class="px-2 border-r border-slate-200 truncate font-sans font-bold shrink-0 text-slate-900"
              :title="`${item.pointName} (${item.pointAlias})`"
            >
              {{ item.pointName }}
            </div>

            <!-- 实际测量值 (遥信仅显示 0 / 1) -->
            <div 
              :style="{ width: `${colWidths.val}px`, minWidth: `${colWidths.val}px` }"
              class="px-2 border-r border-slate-200 text-right shrink-0 font-bold"
              :class="{
                'text-blue-700': item.category === 'yc',
                'text-emerald-700': item.category === 'yx' && Number(item.val) === 1,
                'text-amber-700': item.category === 'yx' && Number(item.val) === 0,
                'text-purple-700': item.category === 'dd'
              }"
            >
              <span>{{ formatDisplayValue(item) }}</span>
            </div>

            <!-- 状态字 -->
            <div 
              :style="{ width: `${colWidths.status}px`, minWidth: `${colWidths.status}px` }"
              class="px-2 border-r border-slate-200 text-center shrink-0 font-sans"
            >
              <span 
                class="text-xs font-bold"
                :class="{
                  'text-emerald-700': item.status === 0 || item.status === 7,
                  'text-amber-700': item.status === 8,
                  'text-rose-600': item.status >= 8 && item.category === 'yc'
                }"
              >
                {{ item.statusName }}
              </span>
            </div>

            <!-- 全表序号 -->
            <div 
              :style="{ width: `${colWidths.pointId}px`, minWidth: `${colWidths.pointId}px` }"
              class="px-2 border-r border-slate-200 text-center shrink-0 text-slate-700 font-mono"
            >
              {{ item.id }}
            </div>

            <!-- 品质 -->
            <div 
              :style="{ width: `${colWidths.quality}px`, minWidth: `${colWidths.quality}px` }"
              class="px-2 text-center shrink-0 font-sans text-xs"
              :class="item.quality === 0 ? 'text-emerald-700 font-bold' : 'text-rose-600 font-bold'"
            >
              {{ item.quality === 0 ? '有效 (0)' : `异常 (${item.quality})` }}
            </div>
          </div>
        </div>

        <!-- 空态提示 -->
        <div v-else class="h-64 flex flex-col items-center justify-center text-slate-400 gap-2 font-sans">
          <AlertTriangle class="w-8 h-8 text-amber-500" />
          <span class="text-sm font-bold text-slate-600">未检索到匹配的测点数据</span>
          <span class="text-xs text-slate-400">请切换遥测/遥信/电度分类或调整筛选条件后重试</span>
        </div>
      </div>
    </div>

    <!-- ===================================================================== -->
    <!-- 4. 底部分页栏与当前页轮询状态                                           -->
    <!-- ===================================================================== -->
    <div class="bg-[#ebe4d4] border-t border-[#c8c0ae] px-3 py-1.5 flex items-center justify-between flex-wrap gap-2 text-xs text-slate-800 shrink-0 select-none">
      <div class="flex items-center gap-3 font-sans">
        <span>
          显示第 <strong class="font-mono text-sky-900">{{ pageStartItemIndex }}</strong> - <strong class="font-mono text-sky-900">{{ pageEndItemIndex }}</strong> 条，共 <strong class="font-mono text-sky-900">{{ filteredPoints.length }}</strong> 条
        </span>
      </div>

      <div class="flex items-center gap-1.5 font-sans">
        <span class="text-slate-700">每页:</span>
        <select
          v-model.number="pageSize"
          class="bg-white border border-[#b8af9c] px-1.5 py-0.5 text-xs font-bold text-slate-900 focus:outline-hidden focus:border-sky-600 rounded-none cursor-pointer"
        >
          <option :value="20">20 条</option>
          <option :value="50">50 条</option>
          <option :value="100">100 条</option>
          <option :value="200">200 条</option>
        </select>

        <button
          @click="goToPage(1)"
          :disabled="currentPage <= 1"
          class="px-2 py-0.5 bg-[#dfd7c5] hover:bg-[#d4cbba] border border-[#b8af9c] text-slate-900 font-bold flex items-center gap-0.5 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
          title="首页"
        >
          <ChevronsLeft class="w-3.5 h-3.5" />
          <span>首页</span>
        </button>

        <button
          @click="goToPage(currentPage - 1)"
          :disabled="currentPage <= 1"
          class="px-2 py-0.5 bg-[#dfd7c5] hover:bg-[#d4cbba] border border-[#b8af9c] text-slate-900 font-bold flex items-center gap-0.5 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
          title="上一页"
        >
          <ChevronLeft class="w-3.5 h-3.5" />
          <span>上一页</span>
        </button>

        <span class="px-2 font-mono font-bold text-slate-900">
          {{ currentPage }} / {{ totalPages }}
        </span>

        <button
          @click="goToPage(currentPage + 1)"
          :disabled="currentPage >= totalPages"
          class="px-2 py-0.5 bg-[#dfd7c5] hover:bg-[#d4cbba] border border-[#b8af9c] text-slate-900 font-bold flex items-center gap-0.5 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
          title="下一页"
        >
          <span>下一页</span>
          <ChevronRight class="w-3.5 h-3.5" />
        </button>

        <button
          @click="goToPage(totalPages)"
          :disabled="currentPage >= totalPages"
          class="px-2 py-0.5 bg-[#dfd7c5] hover:bg-[#d4cbba] border border-[#b8af9c] text-slate-900 font-bold flex items-center gap-0.5 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
          title="末页"
        >
          <span>末页</span>
          <ChevronsRight class="w-3.5 h-3.5" />
        </button>

        <span class="text-slate-700 ml-1">跳至</span>
        <input
          v-model="pageJumpInput"
          type="text"
          @keyup.enter="handleJumpPage"
          class="w-12 bg-white border border-[#b8af9c] px-1.5 py-0.5 text-xs font-mono text-center text-slate-900 focus:outline-hidden focus:border-sky-600 rounded-none"
        />
        <button
          @click="handleJumpPage"
          class="px-2 py-0.5 bg-[#dfd7c5] hover:bg-[#d4cbba] border border-[#b8af9c] text-slate-900 font-bold cursor-pointer"
        >
          跳转
        </button>
      </div>
    </div>
  </div>
</template>
