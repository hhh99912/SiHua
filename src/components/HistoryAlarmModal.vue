<script setup lang="ts">
import { ref, computed, watch, onMounted, onBeforeUnmount } from 'vue';
import {
  History,
  Search,
  Download,
  Printer,
  Calendar,
  RotateCcw,
  ChevronDown,
  ChevronRight,
  X,
  Copy,
  AlertTriangle
} from 'lucide-vue-next';
import {
  scadaFacilities,
  fetchScadaConfig,
  fetchScadaWarnTreeMeta,
  queryScadaWarnHistory,
  ScadaHistoryWarnItem,
  ScadaWarnTreeMetaLevel,
  ScadaWarnTreeMetaType,
  SCADA_HISTORY_LEVEL_DICT,
  SCADA_HISTORY_TABLE_DICT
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
// 1. 表格列宽拖动调整 (参考实时告警界面，杜绝行宽抖动)
// ============================================================================
interface HistoryColWidthMap {
  index: number;
  time: number;
  msec: number;
  tableName: number;
  level: number;
  content: number;
}

const DEFAULT_COL_WIDTHS: HistoryColWidthMap = {
  index: 60,
  time: 180,
  msec: 80,
  tableName: 140,
  level: 100,
  content: 680
};

const COL_WIDTHS_STORAGE_KEY = 'scada_history_alarm_col_widths_v1';

const loadColWidths = (): HistoryColWidthMap => {
  try {
    const saved = localStorage.getItem(COL_WIDTHS_STORAGE_KEY);
    if (saved) {
      const parsed = JSON.parse(saved);
      return { ...DEFAULT_COL_WIDTHS, ...parsed };
    }
  } catch {}
  return { ...DEFAULT_COL_WIDTHS };
};

const colWidths = ref<HistoryColWidthMap>(loadColWidths());
const isResizingCol = ref(false);
let resizingColKey: keyof HistoryColWidthMap | null = null;
let startResizeX = 0;
let startResizeWidth = 0;

const startColResize = (colKey: keyof HistoryColWidthMap, event: MouseEvent) => {
  event.preventDefault();
  event.stopPropagation();
  isResizingCol.value = true;
  resizingColKey = colKey;
  startResizeX = event.clientX;
  startResizeWidth = colWidths.value[colKey];

  document.addEventListener('mousemove', onColResizeMove);
  document.addEventListener('mouseup', stopColResize);
  document.body.style.cursor = 'col-resize';
  document.body.style.userSelect = 'none';
};

const onColResizeMove = (event: MouseEvent) => {
  if (!isResizingCol.value || !resizingColKey) return;
  const deltaX = event.clientX - startResizeX;
  const minW = resizingColKey === 'index' ? 50 : (resizingColKey === 'content' ? 200 : 60);
  colWidths.value[resizingColKey] = Math.max(minW, startResizeWidth + deltaX);
};

const stopColResize = () => {
  if (!isResizingCol.value) return;
  isResizingCol.value = false;
  resizingColKey = null;
  document.removeEventListener('mousemove', onColResizeMove);
  document.removeEventListener('mouseup', stopColResize);
  document.body.style.cursor = '';
  document.body.style.userSelect = '';
  try {
    localStorage.setItem(COL_WIDTHS_STORAGE_KEY, JSON.stringify(colWidths.value));
  } catch {}
};

const totalTableWidth = computed(() => {
  return (
    colWidths.value.index +
    colWidths.value.time +
    colWidths.value.msec +
    colWidths.value.tableName +
    colWidths.value.level +
    colWidths.value.content
  );
});

// ============================================================================
// 2. 时间区间格式化与默认范围 (默认：最近 2 小时，避免一次拉取数天全表卡死凝思 MySQL)
// ============================================================================
const DEFAULT_HOURS_RANGE = 2;

const formatDateTime = (date: Date): string => {
  const pad = (n: number) => String(n).padStart(2, '0');
  const y = date.getFullYear();
  const m = pad(date.getMonth() + 1);
  const d = pad(date.getDate());
  const h = pad(date.getHours());
  const min = pad(date.getMinutes());
  const s = pad(date.getSeconds());
  return `${y}-${m}-${d} ${h}:${min}:${s}`;
};

const parseTimestamp = (dtStr: string): number => {
  if (!dtStr) return 0;
  const normalized = dtStr.trim().replace(' ', 'T');
  const ts = new Date(normalized).getTime();
  return isNaN(ts) ? 0 : Math.floor(ts / 1000);
};

const initNow = new Date();
const initStart = new Date(initNow.getTime() - DEFAULT_HOURS_RANGE * 3600 * 1000);

const startDate = ref(formatDateTime(initStart));
const endDate = ref(formatDateTime(initNow));

const selectedSpanHours = computed(() => {
  const s = parseTimestamp(startDate.value);
  const e = parseTimestamp(endDate.value);
  if (!s || !e || e <= s) return 0;
  return (e - s) / 3600;
});

const applyQuickTimeRange = (hours: number) => {
  const n = new Date();
  const s = new Date(n.getTime() - hours * 3600 * 1000);
  startDate.value = formatDateTime(s);
  endDate.value = formatDateTime(n);
};

// ============================================================================
// 3. 元数据字典 (GET /api/scada/warn/tree_meta，过滤掉 308 故障推理结果)
//    参照深瑞后台：默认优先勾选核心告警表，排除遥测越限/工况等高频刷屏巨表，按需再全选
// ============================================================================
const CORE_ALARM_TABLE_NOS = [43, 55, 362, 50, 51, 47, 48, 49, 167, 365];

const levelOptions = ref<ScadaWarnTreeMetaLevel[]>([...SCADA_HISTORY_LEVEL_DICT]);
const typeOptions = ref<ScadaWarnTreeMetaType[]>([...SCADA_HISTORY_TABLE_DICT]);

const selectedLevelIds = ref<number[]>(SCADA_HISTORY_LEVEL_DICT.map(l => l.id));
const getDefaultCoreTables = (list: ScadaWarnTreeMetaType[]): number[] => {
  const availableSet = new Set(list.map(t => t.table_no));
  const core = CORE_ALARM_TABLE_NOS.filter(no => availableSet.has(no));
  return core.length > 0 ? core : list.map(t => t.table_no);
};
const selectedTableNos = ref<number[]>(getDefaultCoreTables(SCADA_HISTORY_TABLE_DICT));

const loadTreeMeta = async () => {
  const res = await fetchScadaWarnTreeMeta();
  if (res.success && res.data) {
    if (Array.isArray(res.data.levels) && res.data.levels.length > 0) {
      levelOptions.value = res.data.levels;
      selectedLevelIds.value = res.data.levels.map(l => l.id);
    }
    if (Array.isArray(res.data.types) && res.data.types.length > 0) {
      const presetMap = new Map(SCADA_HISTORY_TABLE_DICT.map(t => [t.table_no, t]));
      typeOptions.value = res.data.types
        .filter(t => Number(t.table_no) !== 308)
        .map(t => ({
          table_no: t.table_no,
          name: t.name,
          group: t.group || presetMap.get(t.table_no)?.group || '其它业务大类'
        }));
      selectedTableNos.value = getDefaultCoreTables(typeOptions.value);
    }
  }
};

// ============================================================================
// 4. 电网物理拓扑级联体系 (厂站 -> 间隔 -> 设备，严格“选什么就是什么”)
// ============================================================================
const selectedFacIds = ref<number[]>([]);
const selectedBayIds = ref<number[]>([]);
const selectedDevIds = ref<number[]>([]);

const facilityList = computed(() => {
  return (scadaFacilities.value || []).map(f => ({
    id: Number(f.fac_id ?? f.id),
    name: f.fac_name || f.name || `厂站_${f.id}`,
    bays: f.bays || []
  })).filter(f => !isNaN(f.id));
});

const selectAllTopology = () => {
  selectedFacIds.value = facilityList.value.map(f => f.id);
  selectedBayIds.value = availableBays.value.map(b => b.id);
  selectedDevIds.value = availableDevices.value.map(d => d.id);
};

const availableBays = computed(() => {
  const facs = selectedFacIds.value.length > 0
    ? facilityList.value.filter(f => selectedFacIds.value.includes(f.id))
    : facilityList.value;

  const list: Array<{ id: number; name: string; facName: string; devices: any[] }> = [];
  for (const fac of facs) {
    for (const bay of fac.bays) {
      const bId = Number(bay.bay_id ?? bay.id);
      if (!isNaN(bId)) {
        list.push({
          id: bId,
          name: bay.bay_name || bay.name || `间隔_${bId}`,
          facName: fac.name,
          devices: bay.devices || []
        });
      }
    }
  }
  return list;
});

const availableDevices = computed(() => {
  const bays = selectedBayIds.value.length > 0
    ? availableBays.value.filter(b => selectedBayIds.value.includes(b.id))
    : availableBays.value;

  const list: Array<{ id: number; name: string; bayName: string }> = [];
  for (const bay of bays) {
    for (const dev of bay.devices) {
      const dId = Number(dev.dev_id ?? dev.id);
      if (!isNaN(dId)) {
        list.push({
          id: dId,
          name: dev.dev_name || dev.name || `设备_${dId}`,
          bayName: bay.name
        });
      }
    }
  }
  return list;
});

// 级联联动：厂站变化时，自动清理不属于当前可选间隔的已选间隔
watch(availableBays, (newBays) => {
  if (selectedBayIds.value.length > 0) {
    const validIds = new Set(newBays.map(b => b.id));
    selectedBayIds.value = selectedBayIds.value.filter(id => validIds.has(id));
  }
});

// 级联联动：间隔变化时，自动清理不属于当前可选设备的已选设备
watch(availableDevices, (newDevs) => {
  if (selectedDevIds.value.length > 0) {
    const validIds = new Set(newDevs.map(d => d.id));
    selectedDevIds.value = selectedDevIds.value.filter(id => validIds.has(id));
  }
});

// ============================================================================
// 5. 下拉复选菜单控制 (严格选什么就是什么，取消最后一项保持空数组)
// ============================================================================
type DropdownKey = 'fac' | 'bay' | 'dev' | 'level' | 'type' | null;
const openDropdown = ref<DropdownKey>(null);

const toggleDropdown = (key: DropdownKey) => {
  openDropdown.value = openDropdown.value === key ? null : key;
};

const closeAllDropdowns = () => {
  openDropdown.value = null;
};

const toggleFacId = (id: number) => {
  const idx = selectedFacIds.value.indexOf(id);
  if (idx >= 0) selectedFacIds.value.splice(idx, 1);
  else selectedFacIds.value.push(id);
};

const toggleBayId = (id: number) => {
  const idx = selectedBayIds.value.indexOf(id);
  if (idx >= 0) selectedBayIds.value.splice(idx, 1);
  else selectedBayIds.value.push(id);
};

const toggleDevId = (id: number) => {
  const idx = selectedDevIds.value.indexOf(id);
  if (idx >= 0) selectedDevIds.value.splice(idx, 1);
  else selectedDevIds.value.push(id);
};

const toggleLevelId = (id: number) => {
  const idx = selectedLevelIds.value.indexOf(id);
  if (idx >= 0) selectedLevelIds.value.splice(idx, 1);
  else selectedLevelIds.value.push(id);
};

const toggleTableNo = (no: number) => {
  const idx = selectedTableNos.value.indexOf(no);
  if (idx >= 0) selectedTableNos.value.splice(idx, 1);
  else selectedTableNos.value.push(no);
};

// 厂站多选摘要
const facSummaryText = computed(() => {
  if (selectedFacIds.value.length === 0) return '全部厂站 (未限)';
  if (selectedFacIds.value.length === facilityList.value.length) {
    return `全部厂站 (${facilityList.value.length})`;
  }
  if (selectedFacIds.value.length === 1) {
    return facilityList.value.find(f => f.id === selectedFacIds.value[0])?.name || '已选1个厂站';
  }
  return `已选 ${selectedFacIds.value.length} 个厂站`;
});

// 间隔多选摘要
const baySummaryText = computed(() => {
  if (selectedBayIds.value.length === 0) return '全部间隔 (未限)';
  if (selectedBayIds.value.length === availableBays.value.length) {
    return `全部间隔 (${availableBays.value.length})`;
  }
  if (selectedBayIds.value.length === 1) {
    return availableBays.value.find(b => b.id === selectedBayIds.value[0])?.name || '已选1个间隔';
  }
  return `已选 ${selectedBayIds.value.length} 个间隔`;
});

// 设备多选摘要
const devSummaryText = computed(() => {
  if (selectedDevIds.value.length === 0) return '全部设备 (未限)';
  if (selectedDevIds.value.length === availableDevices.value.length) {
    return `全部设备 (${availableDevices.value.length})`;
  }
  if (selectedDevIds.value.length === 1) {
    return availableDevices.value.find(d => d.id === selectedDevIds.value[0])?.name || '已选1个设备';
  }
  return `已选 ${selectedDevIds.value.length} 个设备`;
});

// 等级多选摘要
const levelSummaryText = computed(() => {
  if (selectedLevelIds.value.length === 0) return '未选等级 (默认全选)';
  if (selectedLevelIds.value.length === levelOptions.value.length) return '全部等级 (3)';
  return levelOptions.value
    .filter(l => selectedLevelIds.value.includes(l.id))
    .map(l => l.name.replace('信息', ''))
    .join(' / ');
});

// 树状类型分组与展开状态
const expandedTypeGroups = ref<Set<string>>(
  new Set(['量测与事件', '继电保护', '遥控与人工操作', '工况与系统审计', '其它业务大类'])
);

const toggleTypeGroupExpand = (groupName: string) => {
  if (expandedTypeGroups.value.has(groupName)) {
    expandedTypeGroups.value.delete(groupName);
  } else {
    expandedTypeGroups.value.add(groupName);
  }
};

const groupedTypeTree = computed(() => {
  const groups = new Map<string, ScadaWarnTreeMetaType[]>();
  for (const t of typeOptions.value) {
    const g = t.group || '其它业务大类';
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g)!.push(t);
  }
  return Array.from(groups.entries()).map(([groupName, items]) => {
    const selectedCount = items.filter(i => selectedTableNos.value.includes(i.table_no)).length;
    return {
      groupName,
      items,
      allSelected: items.length > 0 && selectedCount === items.length,
      partialSelected: selectedCount > 0 && selectedCount < items.length
    };
  });
});

const toggleTypeGroupSelection = (items: ScadaWarnTreeMetaType[], allSelected: boolean) => {
  const itemNos = items.map(i => i.table_no);
  if (allSelected) {
    selectedTableNos.value = selectedTableNos.value.filter(no => !itemNos.includes(no));
  } else {
    const set = new Set([...selectedTableNos.value, ...itemNos]);
    selectedTableNos.value = Array.from(set);
  }
};

const selectCoreTypes = () => {
  selectedTableNos.value = getDefaultCoreTables(typeOptions.value);
};

const selectAllTypes = () => {
  selectedTableNos.value = typeOptions.value.map(t => t.table_no);
};

const clearAllTypes = () => {
  selectedTableNos.value = [];
};

const typeSummaryText = computed(() => {
  if (selectedTableNos.value.length === 0) return '未选类型 (请勾选)';
  if (selectedTableNos.value.length === typeOptions.value.length) {
    return `全部类型 (${typeOptions.value.length})`;
  }
  const coreSet = getDefaultCoreTables(typeOptions.value);
  if (
    selectedTableNos.value.length === coreSet.length &&
    coreSet.every(no => selectedTableNos.value.includes(no))
  ) {
    return `核心告警 (${coreSet.length}类·快)`;
  }
  if (selectedTableNos.value.length === 1) {
    const found = typeOptions.value.find(t => t.table_no === selectedTableNos.value[0]);
    return found ? `${found.name} (${found.table_no})` : `表号 ${selectedTableNos.value[0]}`;
  }
  return `已选 ${selectedTableNos.value.length}/${typeOptions.value.length} 类`;
});

// ============================================================================
// 6. 极简单并发批查 + 前端纯内存秒切分页 (POST /api/scada/warn/history)
//    每次【查询】仅发 1 次请求拉取最多 500 条，页码切换全在前端内存毫秒级完成；
//    翻到末尾且服务端仍有更早记录(has_more)时，点击【下一页】再单次游标接力加载。
// ============================================================================
const BATCH_FETCH_SIZE = 500;
const MAX_CACHED_RECORDS = 5000;

const searchText = ref('');
const currentPage = ref<number>(1);
const pageSize = ref<number>(100);
const jumpPageInput = ref<string>('1');
const isSearching = ref(false);
const loadedRecords = ref<ScadaHistoryWarnItem[]>([]);
const hasSearched = ref(false);
const hasMoreFromBackend = ref(false);
const nextCursorEndSec = ref<number>(0);
const activeWindowStartSec = ref<number>(0);
const activeWindowEndSec = ref<number>(0);
const queryErrorMsg = ref<string>('');

interface HistoryFilterSnapshot {
  startSec: number;
  endSec: number;
  facIds: number[];
  bayIds: number[];
  devIds: number[];
  levelIds: number[];
  tableNos: number[];
  keyword: string;
}

let lastQuerySnapshot: HistoryFilterSnapshot | null = null;
let activeQueryAbortController: AbortController | null = null;
let activeRequestSeq = 0;

const abortLocalHistoryQuery = () => {
  activeRequestSeq++;
  if (activeQueryAbortController) {
    try { activeQueryAbortController.abort(); } catch {}
    activeQueryAbortController = null;
  }
};

const totalLoadedCount = computed<number>(() => loadedRecords.value.length);

const totalPages = computed<number>(() => {
  return Math.max(1, Math.ceil(loadedRecords.value.length / Math.max(1, pageSize.value)));
});

const pagedHistoryRecords = computed<ScadaHistoryWarnItem[]>(() => {
  const safePage = Math.min(Math.max(1, currentPage.value), totalPages.value);
  const start = (safePage - 1) * pageSize.value;
  return loadedRecords.value.slice(start, start + pageSize.value);
});

const hasPrevPage = computed<boolean>(() => {
  return hasSearched.value && currentPage.value > 1;
});

const hasMoreEarlier = computed<boolean>(() => {
  return (
    hasSearched.value &&
    hasMoreFromBackend.value &&
    nextCursorEndSec.value > 0 &&
    loadedRecords.value.length < MAX_CACHED_RECORDS
  );
});

const hasNextPage = computed<boolean>(() => {
  if (!hasSearched.value) return false;
  return currentPage.value < totalPages.value || hasMoreEarlier.value;
});

const formatShortWindow = (startSec: number, endSec: number): string => {
  return `[${formatDateTime(new Date(startSec * 1000)).slice(5)} ~ ${formatDateTime(new Date(endSec * 1000)).slice(5)}]`;
};

const scrollTableToTop = () => {
  scrollTop.value = 0;
  if (tableContainerRef.value) {
    tableContainerRef.value.scrollTop = 0;
  }
};

const resolveNextCursorEnd = (
  minStartSec: number,
  currentEndSec: number,
  backendNextEnd?: number,
  items?: ScadaHistoryWarnItem[]
): number => {
  if (backendNextEnd && backendNextEnd > 0 && backendNextEnd < currentEndSec) {
    return minStartSec > 0 ? Math.max(minStartSec, backendNextEnd) : backendNextEnd;
  }
  if (items && items.length > 0) {
    let oldestSec = Infinity;
    for (const item of items) {
      const ts = (item.record_time && item.record_time > 0)
        ? item.record_time
        : ((item.timestamp && item.timestamp > 0) ? item.timestamp : parseTimestamp(item.time));
      if (ts > 0 && ts < oldestSec) oldestSec = ts;
    }
    if (oldestSec < currentEndSec) {
      return minStartSec > 0 ? Math.max(minStartSec, oldestSec) : oldestSec;
    }
  }
  if (currentEndSec > 1 && (minStartSec <= 0 || currentEndSec - 1 >= minStartSec)) {
    return currentEndSec - 1;
  }
  return 0;
};

const mergeDedupHistoryRecords = (
  existing: ScadaHistoryWarnItem[],
  incoming: ScadaHistoryWarnItem[]
): ScadaHistoryWarnItem[] => {
  const seen = new Set<string>();
  const merged: ScadaHistoryWarnItem[] = [];
  const pushUnique = (item: ScadaHistoryWarnItem) => {
    const timeKey = item.record_time && item.record_time > 0 ? item.record_time : item.time;
    const key = `${timeKey}|${item.msec ?? 0}|${item.table_no}|${item.alias || ''}|${item.content}`;
    if (!seen.has(key)) {
      seen.add(key);
      merged.push({
        ...item,
        index: merged.length + 1
      });
    }
  };
  for (const item of existing) pushUnique(item);
  for (const item of incoming) {
    if (merged.length >= MAX_CACHED_RECORDS) break;
    pushUnique(item);
  }
  return merged;
};

const createFilterSnapshot = (startSec: number, endSec: number): HistoryFilterSnapshot => ({
  startSec,
  endSec,
  facIds: selectedFacIds.value.length === facilityList.value.length ? [] : [...selectedFacIds.value],
  bayIds: selectedBayIds.value.length === availableBays.value.length ? [] : [...selectedBayIds.value],
  devIds: selectedDevIds.value.length === availableDevices.value.length ? [] : [...selectedDevIds.value],
  levelIds: selectedLevelIds.value.length === levelOptions.value.length ? [] : [...selectedLevelIds.value],
  tableNos: [...selectedTableNos.value],
  keyword: searchText.value.trim()
});

// 【查询】：严格单并发，一次向后台请求最多 500 条并在前端分页展示
const executeHistorySearch = async () => {
  if (isSearching.value) return;

  if (selectedTableNos.value.length === 0) {
    queryErrorMsg.value = '请至少勾选 1 种告警类型后再查询';
    return;
  }

  const userStartSec = parseTimestamp(startDate.value);
  const userEndSec = parseTimestamp(endDate.value) || Math.floor(Date.now() / 1000);
  if (userStartSec > 0 && userEndSec > 0 && userStartSec > userEndSec) {
    queryErrorMsg.value = '开始时间不能晚于结束时间，请重新选择时间范围';
    return;
  }

  abortLocalHistoryQuery();
  const reqSeq = activeRequestSeq;
  const controller = new AbortController();
  activeQueryAbortController = controller;

  const snapshot = createFilterSnapshot(userStartSec, userEndSec);
  lastQuerySnapshot = snapshot;

  isSearching.value = true;
  hasSearched.value = true;
  queryErrorMsg.value = '';
  closeAllDropdowns();

  try {
    const res = await queryScadaWarnHistory({
      start_time: snapshot.startSec > 0 ? snapshot.startSec : undefined,
      end_time: snapshot.endSec > 0 ? snapshot.endSec : undefined,
      search_type: 0,
      page: 1,
      page_size: BATCH_FETCH_SIZE,
      max_rows: BATCH_FETCH_SIZE,
      fac_ids: snapshot.facIds,
      bay_ids: snapshot.bayIds,
      dev_ids: snapshot.devIds,
      level_ids: snapshot.levelIds,
      table_nos: snapshot.tableNos,
      keyword: snapshot.keyword,
      timeout_ms: 10000,
      signal: controller.signal
    });

    if (reqSeq !== activeRequestSeq) return;
    if (activeQueryAbortController === controller) {
      activeQueryAbortController = null;
    }

    if (!res.success || !res.data) {
      if (!res.aborted) {
        queryErrorMsg.value = res.error || '查询失败，请缩小时间范围或减少勾选表';
      }
      return;
    }

    loadedRecords.value = mergeDedupHistoryRecords([], res.data);
    currentPage.value = 1;
    jumpPageInput.value = '1';
    activeWindowStartSec.value = snapshot.startSec;
    activeWindowEndSec.value = snapshot.endSec;

    const nextEnd = res.has_more
      ? resolveNextCursorEnd(snapshot.startSec, snapshot.endSec, res.next_end_time, res.data)
      : 0;
    hasMoreFromBackend.value = Boolean(res.has_more && nextEnd > 0 && nextEnd < snapshot.endSec);
    nextCursorEndSec.value = hasMoreFromBackend.value ? nextEnd : 0;

    scrollTableToTop();
  } catch {
    if (reqSeq === activeRequestSeq && !controller.signal.aborted) {
      queryErrorMsg.value = '查询异常，请检查网络或后台服务状态';
    }
  } finally {
    if (reqSeq === activeRequestSeq) {
      if (activeQueryAbortController === controller) {
        activeQueryAbortController = null;
      }
      isSearching.value = false;
    }
  }
};

// 【加载更早一批】：当用户翻到已缓存最后一页且后端还有更早数据时，单次请求续查并追加
const loadNextEarlierBatch = async () => {
  if (isSearching.value || !lastQuerySnapshot || !hasMoreEarlier.value) return;

  const cursorEnd = nextCursorEndSec.value;
  if (!cursorEnd || (lastQuerySnapshot.startSec > 0 && cursorEnd < lastQuerySnapshot.startSec)) {
    hasMoreFromBackend.value = false;
    nextCursorEndSec.value = 0;
    return;
  }

  abortLocalHistoryQuery();
  const reqSeq = activeRequestSeq;
  const controller = new AbortController();
  activeQueryAbortController = controller;

  isSearching.value = true;
  queryErrorMsg.value = '';
  closeAllDropdowns();

  try {
    const res = await queryScadaWarnHistory({
      start_time: lastQuerySnapshot.startSec > 0 ? lastQuerySnapshot.startSec : undefined,
      end_time: cursorEnd,
      search_type: 0,
      page: 1,
      page_size: BATCH_FETCH_SIZE,
      max_rows: BATCH_FETCH_SIZE,
      fac_ids: lastQuerySnapshot.facIds,
      bay_ids: lastQuerySnapshot.bayIds,
      dev_ids: lastQuerySnapshot.devIds,
      level_ids: lastQuerySnapshot.levelIds,
      table_nos: lastQuerySnapshot.tableNos,
      keyword: lastQuerySnapshot.keyword,
      timeout_ms: 10000,
      signal: controller.signal
    });

    if (reqSeq !== activeRequestSeq) return;
    if (activeQueryAbortController === controller) {
      activeQueryAbortController = null;
    }

    if (!res.success || !res.data) {
      if (!res.aborted) {
        queryErrorMsg.value = res.error || '继续向更早加载失败，请稍后重试';
      }
      return;
    }

    const prevCount = loadedRecords.value.length;
    const merged = mergeDedupHistoryRecords(loadedRecords.value, res.data);
    const addedCount = merged.length - prevCount;
    loadedRecords.value = merged;

    const nextEnd = res.has_more
      ? resolveNextCursorEnd(lastQuerySnapshot.startSec, cursorEnd, res.next_end_time, res.data)
      : 0;
    const canContinue = Boolean(
      res.has_more &&
      nextEnd > 0 &&
      nextEnd < cursorEnd &&
      merged.length < MAX_CACHED_RECORDS
    );
    hasMoreFromBackend.value = canContinue;
    nextCursorEndSec.value = canContinue ? nextEnd : 0;

    if (addedCount > 0) {
      const targetNewPage = Math.min(
        totalPages.value,
        Math.floor(prevCount / Math.max(1, pageSize.value)) + 1
      );
      currentPage.value = Math.max(1, targetNewPage);
      jumpPageInput.value = String(currentPage.value);
      scrollTableToTop();
    }
  } catch {
    if (reqSeq === activeRequestSeq && !controller.signal.aborted) {
      queryErrorMsg.value = '继续加载异常，请检查网络或后台服务状态';
    }
  } finally {
    if (reqSeq === activeRequestSeq) {
      if (activeQueryAbortController === controller) {
        activeQueryAbortController = null;
      }
      isSearching.value = false;
    }
  }
};

// 底部纯内存瞬时翻页控制（不发任何多余 HTTP 请求）
const handleFirstPage = () => {
  if (isSearching.value || !hasPrevPage.value) return;
  currentPage.value = 1;
  jumpPageInput.value = '1';
  scrollTableToTop();
};

const handlePrevPage = () => {
  if (isSearching.value || !hasPrevPage.value) return;
  currentPage.value = Math.max(1, currentPage.value - 1);
  jumpPageInput.value = String(currentPage.value);
  scrollTableToTop();
};

const handleNextPage = async () => {
  if (isSearching.value || !hasNextPage.value) return;
  if (currentPage.value < totalPages.value) {
    currentPage.value += 1;
    jumpPageInput.value = String(currentPage.value);
    scrollTableToTop();
    return;
  }
  await loadNextEarlierBatch();
};

const handleLastPage = () => {
  if (isSearching.value || loadedRecords.value.length === 0) return;
  if (currentPage.value >= totalPages.value) return;
  currentPage.value = totalPages.value;
  jumpPageInput.value = String(currentPage.value);
  scrollTableToTop();
};

const handleJumpPage = () => {
  if (isSearching.value || loadedRecords.value.length === 0) {
    jumpPageInput.value = String(currentPage.value);
    return;
  }
  const parsed = parseInt(jumpPageInput.value, 10);
  if (isNaN(parsed)) {
    jumpPageInput.value = String(currentPage.value);
    return;
  }
  const clamped = Math.min(Math.max(1, parsed), totalPages.value);
  currentPage.value = clamped;
  jumpPageInput.value = String(clamped);
  scrollTableToTop();
};

const handlePageSizeChange = () => {
  currentPage.value = 1;
  jumpPageInput.value = '1';
  scrollTableToTop();
};

// 重置筛选条件（回到安全默认的最近 2 小时 + 核心告警表）
const handleReset = () => {
  if (isSearching.value) return;
  const n = new Date();
  const s = new Date(n.getTime() - DEFAULT_HOURS_RANGE * 3600 * 1000);
  startDate.value = formatDateTime(s);
  endDate.value = formatDateTime(n);
  selectAllTopology();
  selectedLevelIds.value = levelOptions.value.map(l => l.id);
  selectedTableNos.value = getDefaultCoreTables(typeOptions.value);
  searchText.value = '';
  queryErrorMsg.value = '';
  void executeHistorySearch();
};

// ============================================================================
// 7. 等级颜色与样式解析 (严格对齐 SCADA 规范)
//    事故信息 (Level 3): 红底/红字 #FF0000
//    告警信息 (Level 2): 黄底/橙黄字 #E6A23C
//    提示信息 (Level 1): 绿底/白字 #67C23A
// ============================================================================
const resolveLevelInfo = (item: ScadaHistoryWarnItem) => {
  const lvl = item.level ?? (
    (item.level_name && item.level_name.includes('事故')) || item.table_no === 362 || item.table_no === 55
      ? 3
      : ((item.level_name && item.level_name.includes('告警')) || item.table_no === 44 ? 2 : 1)
  );

  if (lvl === 3) {
    return {
      level: 3,
      name: item.level_name || '事故信息',
      color: item.level_color || '#FF0000',
      badgeStyle: {
        backgroundColor: '#FFE5E5',
        color: '#FF0000',
        borderColor: '#FF0000'
      },
      rowClass: 'bg-[#FFF5F5] hover:bg-[#FFE8E8] text-slate-900',
      contentClass: 'text-[#CC0000] font-bold'
    };
  }
  if (lvl === 2) {
    return {
      level: 2,
      name: item.level_name || '告警信息',
      color: item.level_color || '#E6A23C',
      badgeStyle: {
        backgroundColor: '#FDF6EC',
        color: '#E6A23C',
        borderColor: '#E6A23C'
      },
      rowClass: 'bg-[#FFFDF6] hover:bg-[#FDF5E2] text-slate-900',
      contentClass: 'text-[#B87A14] font-semibold'
    };
  }
  return {
    level: 1,
    name: item.level_name || '提示信息',
    color: item.level_color || '#67C23A',
    badgeStyle: {
      backgroundColor: '#67C23A',
      color: '#FFFFFF',
      borderColor: '#529B2E'
    },
    rowClass: 'bg-white hover:bg-slate-100 text-slate-900',
    contentClass: 'text-slate-900 font-medium'
  };
};

const formatOperatorHost = (item: ScadaHistoryWarnItem): string => {
  const op = (item.operator || '').trim();
  const host = (item.host || '').trim();
  if (op && host) return `${op} / ${host}`;
  if (op) return op;
  if (host) return host;
  return '--';
};

// ============================================================================
// 8. 右键菜单、导出与打印
// ============================================================================
const contextMenuVisible = ref(false);
const contextMenuX = ref(0);
const contextMenuY = ref(0);
const contextMenuItem = ref<ScadaHistoryWarnItem | null>(null);

const handleRowContextMenu = (e: MouseEvent, item: ScadaHistoryWarnItem) => {
  e.preventDefault();
  contextMenuItem.value = item;
  contextMenuX.value = Math.min(window.innerWidth - 220, e.clientX);
  contextMenuY.value = Math.min(window.innerHeight - 130, e.clientY);
  contextMenuVisible.value = true;
};

const closeContextMenu = () => {
  contextMenuVisible.value = false;
};

const copyText = (text?: string) => {
  closeContextMenu();
  if (text && navigator.clipboard) {
    navigator.clipboard.writeText(text).catch(() => {});
  }
};

const handleExportCsv = () => {
  const headers = ['序号', '时间', '毫秒数', '表名', '等级', '告警内容', '操作员/机器', '测点别名'];
  const rows = loadedRecords.value.map((item, idx) => {
    const lvl = resolveLevelInfo(item);
    return [
      item.index ?? idx + 1,
      item.time,
      item.msec ?? 0,
      item.table_name,
      lvl.name,
      `"${(item.content || '').replace(/"/g, '""')}"`,
      `"${formatOperatorHost(item).replace(/"/g, '""')}"`,
      item.alias || ''
    ];
  });

  const csvContent = 'data:text/csv;charset=utf-8,\uFEFF' + [headers.join(','), ...rows.map(r => r.join(','))].join('\n');
  const encodedUri = encodeURI(csvContent);
  const link = document.createElement('a');
  link.setAttribute('href', encodedUri);
  link.setAttribute('download', `SCADA_历史告警_${new Date().toISOString().slice(0, 10)}.csv`);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
};

const handlePrint = () => {
  const columns: ScadaPrintColumn[] = [
    { key: 'index', label: '序号', align: 'center', width: '54px', mono: true },
    { key: 'time', label: '时间', align: 'center', width: '146px', mono: true },
    { key: 'msec', label: '毫秒', align: 'center', width: '48px', mono: true },
    { key: 'tableName', label: '类型表名', align: 'center', width: '104px' },
    { key: 'level', label: '等级', align: 'center', width: '74px' },
    { key: 'content', label: '告警内容', align: 'left' },
    { key: 'operator', label: '操作员/机器', align: 'left', width: '115px' }
  ];

  const allList = loadedRecords.value || [];
  const maxPrintRows = 2000;
  const printList = allList.slice(0, maxPrintRows);

  const rows: Array<Record<string, ScadaPrintCellValue>> = printList.map((item, idx) => {
    const lvl = resolveLevelInfo(item);
    const lvlColor = lvl.level === 3 ? '#b91c1c' : lvl.level === 2 ? '#b45309' : '#15803d';
    return {
      index: item.index ?? idx + 1,
      time: item.time || '-',
      msec: item.msec ?? 0,
      tableName: item.table_name || '-',
      level: {
        text: lvl.name,
        color: lvlColor,
        bold: true
      },
      content: {
        text: item.content || '-',
        color: lvl.level === 3 ? '#b91c1c' : lvl.level === 2 ? '#92400e' : '#0f172a',
        bold: lvl.level === 3
      },
      operator: formatOperatorHost(item)
    };
  });

  const printDoc: ScadaPrintDocument = {
    title: '历史告警检索报告',
    subtitle: `检索时段: ${startDate.value} ~ ${endDate.value} · 类型: ${typeSummaryText.value}`,
    metaLeft: `已检索共 ${allList.length} 条记录（当前列表第 ${currentPage.value}/${totalPages.value} 页，每页 ${pageSize.value} 条）${printList.length < allList.length ? ` · 本次预览/打印前 ${printList.length} 条` : ''}`,
    kind: 'table',
    columns,
    rows,
    emptyText: '暂无历史告警记录（请先执行检索或调整筛选条件）'
  };

  requestScadaPrint({
    title: '历史告警检索打印',
    landscape: true,
    document: printDoc
  });
};

// ============================================================================
// 9. 虚拟视口滚动计算 (GPU合成 translate3d + 固定表头，杜绝凝思 Electron 行高抖动与白屏页)
// ============================================================================
const ROW_HEIGHT = 34;
const OVERSCAN = 45;
const headerRef = ref<HTMLDivElement | null>(null);
const tableContainerRef = ref<HTMLDivElement | null>(null);
const scrollTop = ref(0);
const containerHeight = ref(650);

const startIndex = computed(() => {
  const raw = Math.floor(scrollTop.value / ROW_HEIGHT);
  return Math.max(0, raw - OVERSCAN);
});

const endIndex = computed(() => {
  const raw = Math.floor(scrollTop.value / ROW_HEIGHT);
  const visibleCount = Math.ceil(containerHeight.value / ROW_HEIGHT);
  return Math.min(pagedHistoryRecords.value.length, raw + visibleCount + OVERSCAN);
});

const visibleHistoryRecords = computed(() => {
  return pagedHistoryRecords.value.slice(startIndex.value, endIndex.value);
});

const onTableScroll = (e: Event) => {
  const target = e.target as HTMLElement;
  if (!target) return;
  scrollTop.value = target.scrollTop;
  if (headerRef.value) {
    headerRef.value.scrollLeft = target.scrollLeft;
  }
};

const updateContainerHeight = () => {
  if (tableContainerRef.value) {
    containerHeight.value = tableContainerRef.value.clientHeight || 650;
  }
};

const handleGlobalClick = () => {
  closeContextMenu();
  closeAllDropdowns();
};

onMounted(async () => {
  window.addEventListener('click', handleGlobalClick);
  window.addEventListener('resize', updateContainerHeight);
  updateContainerHeight();
  if ((scadaFacilities.value?.length || 0) <= 1) {
    await fetchScadaConfig().catch(() => {});
  }
  selectAllTopology();
  await loadTreeMeta();
  updateContainerHeight();
});

watch(() => props.visible, (val) => {
  if (!val) {
    abortLocalHistoryQuery();
    isSearching.value = false;
  }
});

onBeforeUnmount(() => {
  abortLocalHistoryQuery();
  window.removeEventListener('click', handleGlobalClick);
  window.removeEventListener('resize', updateContainerHeight);
  document.removeEventListener('mousemove', onColResizeMove);
  document.removeEventListener('mouseup', stopColResize);
});
</script>

<template>
  <div
    v-if="visible"
    :class="[
      isEmbedded
        ? 'w-full h-full bg-[#f5f2eb] text-slate-900 flex flex-col font-sans select-none overflow-hidden text-[14px]'
        : 'fixed inset-0 z-50 bg-slate-950/75 backdrop-blur-xs flex flex-col select-none p-1 md:p-2 text-[14px]'
    ]"
  >
    <div class="w-full h-full bg-white text-slate-900 flex flex-col font-sans select-none overflow-hidden border border-[#b8ad96]">
      <!-- 非嵌入模式下的顶部标题栏 -->
      <div
        v-if="!isEmbedded"
        class="h-10 bg-[#ebe4d4] border-b border-[#cfc5b0] px-3.5 flex items-center justify-between shrink-0 select-none"
      >
        <div class="flex items-center gap-2 font-bold text-slate-900 text-[15px]">
          <History class="w-4.5 h-4.5 text-orange-600" />
          <span>SCADA 历史告警综合检索中心</span>
        </div>
        <button
          @click="emit('close')"
          class="p-1 rounded hover:bg-[#dfd6bf] text-slate-700 hover:text-slate-900 cursor-pointer"
          title="关闭历史告警窗"
        >
          <X class="w-4.5 h-4.5" />
        </button>
      </div>

      <!-- ===================================================================== -->
      <!-- 1. 顶部多维级联筛选面板 (对齐南瑞 / 深瑞 SCADA 历史告警工具条)           -->
      <!-- ===================================================================== -->
      <div class="bg-[#ebe4d4] border-b border-[#cfc5b0] px-3 py-2 flex flex-col gap-2 shrink-0 select-none z-30">
        <!-- 第一行：时间区间选择 + 拓扑三级级联 (厂站 -> 间隔 -> 设备) -->
        <div class="flex flex-wrap items-center gap-2">
          <!-- 时间区间选择 (精确到秒) -->
          <div class="flex items-center gap-1.5 bg-white border border-[#b8ad96] px-2 h-8 shrink-0">
            <Calendar class="w-4 h-4 text-sky-700 shrink-0" />
            <span class="text-[13px] font-medium text-slate-700">时间:</span>
            <input
              v-model="startDate"
              class="w-[152px] font-mono text-[13px] font-medium text-slate-900 focus:outline-none bg-transparent"
              placeholder="YYYY-MM-DD HH:mm:ss"
              title="开始时间 (精确到秒)"
            />
            <span class="text-slate-400 font-medium">至</span>
            <input
              v-model="endDate"
              class="w-[152px] font-mono text-[13px] font-medium text-slate-900 focus:outline-none bg-transparent"
              placeholder="YYYY-MM-DD HH:mm:ss"
              title="结束时间 (精确到秒)"
            />
            <div class="flex items-center gap-1 border-l border-slate-200 pl-1.5 ml-0.5">
              <button
                @click="applyQuickTimeRange(0.5)"
                class="px-1.5 py-0.5 text-[11.5px] font-medium bg-[#f2eee3] hover:bg-[#e4dcce] border border-[#cfc5b0] text-slate-700 cursor-pointer"
              >
                30分
              </button>
              <button
                @click="applyQuickTimeRange(1)"
                class="px-1.5 py-0.5 text-[11.5px] font-medium bg-[#f2eee3] hover:bg-[#e4dcce] border border-[#cfc5b0] text-slate-700 cursor-pointer"
              >
                1小时
              </button>
              <button
                @click="applyQuickTimeRange(2)"
                class="px-1.5 py-0.5 text-[11.5px] font-medium bg-[#f2eee3] hover:bg-[#e4dcce] border border-[#cfc5b0] text-slate-700 cursor-pointer"
              >
                2小时
              </button>
              <button
                @click="applyQuickTimeRange(6)"
                class="px-1.5 py-0.5 text-[11.5px] font-medium bg-[#f2eee3] hover:bg-[#e4dcce] border border-[#cfc5b0] text-slate-700 cursor-pointer"
              >
                6小时
              </button>
              <button
                @click="applyQuickTimeRange(24)"
                class="px-1.5 py-0.5 text-[11.5px] font-medium bg-[#f2eee3] hover:bg-[#e4dcce] border border-[#cfc5b0] text-slate-700 cursor-pointer"
              >
                24小时
              </button>
              <button
                @click="applyQuickTimeRange(72)"
                class="px-1.5 py-0.5 text-[11.5px] font-medium bg-[#f2eee3] hover:bg-[#e4dcce] border border-[#cfc5b0] text-slate-700 cursor-pointer"
                title="跨度较大，建议配合分段查询与核心表筛选"
              >
                近3天
              </button>
            </div>
          </div>

          <!-- 1. 选择厂站 (下拉多选，联动间隔，选什么就是什么) -->
          <div class="relative" @click.stop>
            <button
              @click="toggleDropdown('fac')"
              class="h-8 px-2.5 bg-white hover:bg-slate-50 border border-[#b8ad96] flex items-center gap-1.5 text-[13px] font-medium text-slate-900 cursor-pointer min-w-[150px] justify-between"
              :class="{ 'ring-1 ring-sky-600 border-sky-600': openDropdown === 'fac' }"
            >
              <span class="truncate"><span class="text-slate-500 mr-1">厂站:</span>{{ facSummaryText }}</span>
              <ChevronDown class="w-4 h-4 text-slate-500 shrink-0" />
            </button>

            <div
              v-if="openDropdown === 'fac'"
              class="absolute left-0 top-full mt-1 w-64 bg-white border-2 border-slate-600 shadow-2xl z-50 flex flex-col max-h-72"
            >
              <div class="px-2.5 py-1.5 bg-[#ebe4d4] border-b border-[#cfc5b0] flex items-center justify-between text-[12px] font-bold">
                <span>选择厂站</span>
                <div class="flex items-center gap-2">
                  <button @click="selectedFacIds = facilityList.map(f => f.id)" class="text-sky-700 hover:underline cursor-pointer">全选</button>
                  <button @click="selectedFacIds = []" class="text-rose-600 hover:underline cursor-pointer">全消</button>
                </div>
              </div>
              <div class="overflow-y-auto p-1 divide-y divide-slate-100">
                <label
                  v-for="fac in facilityList"
                  :key="fac.id"
                  class="flex items-center gap-2 px-2 py-1.5 hover:bg-sky-50 cursor-pointer text-[13px] font-bold"
                >
                  <input
                    type="checkbox"
                    :checked="selectedFacIds.includes(fac.id)"
                    @change="toggleFacId(fac.id)"
                    class="w-4 h-4 accent-sky-700 cursor-pointer"
                  />
                  <span class="truncate">{{ fac.name }}</span>
                </label>
                <div v-if="facilityList.length === 0" class="py-4 text-center text-slate-400 text-xs">暂无厂站数据</div>
              </div>
            </div>
          </div>

          <!-- 2. 选择间隔 (下拉多选，受厂站联动，联动设备) -->
          <div class="relative" @click.stop>
            <button
              @click="toggleDropdown('bay')"
              class="h-8 px-2.5 bg-white hover:bg-slate-50 border border-[#b8ad96] flex items-center gap-1.5 text-[13px] font-medium text-slate-900 cursor-pointer min-w-[160px] justify-between"
              :class="{ 'ring-1 ring-sky-600 border-sky-600': openDropdown === 'bay' }"
            >
              <span class="truncate"><span class="text-slate-500 mr-1">间隔:</span>{{ baySummaryText }}</span>
              <ChevronDown class="w-4 h-4 text-slate-500 shrink-0" />
            </button>

            <div
              v-if="openDropdown === 'bay'"
              class="absolute left-0 top-full mt-1 w-72 bg-white border-2 border-slate-600 shadow-2xl z-50 flex flex-col max-h-72"
            >
              <div class="px-2.5 py-1.5 bg-[#ebe4d4] border-b border-[#cfc5b0] flex items-center justify-between text-[12px] font-medium">
                <span>选择间隔 (已联动厂站)</span>
                <div class="flex items-center gap-2">
                  <button @click="selectedBayIds = availableBays.map(b => b.id)" class="text-sky-700 hover:underline cursor-pointer">全选</button>
                  <button @click="selectedBayIds = []" class="text-rose-600 hover:underline cursor-pointer">全消</button>
                </div>
              </div>
              <div class="overflow-y-auto p-1 divide-y divide-slate-100">
                <label
                  v-for="bay in availableBays"
                  :key="bay.id"
                  class="flex items-center justify-between gap-2 px-2 py-1.5 hover:bg-sky-50 cursor-pointer text-[13px] font-medium"
                >
                  <div class="flex items-center gap-2 min-w-0">
                    <input
                      type="checkbox"
                      :checked="selectedBayIds.includes(bay.id)"
                      @change="toggleBayId(bay.id)"
                      class="w-4 h-4 accent-sky-700 cursor-pointer shrink-0"
                    />
                    <span class="truncate">{{ bay.name }}</span>
                  </div>
                  <span class="text-[11px] text-slate-400 shrink-0">{{ bay.facName }}</span>
                </label>
                <div v-if="availableBays.length === 0" class="py-4 text-center text-slate-400 text-xs">当前厂站下无间隔</div>
              </div>
            </div>
          </div>

          <!-- 3. 选择设备 (下拉多选，受间隔联动) -->
          <div class="relative" @click.stop>
            <button
              @click="toggleDropdown('dev')"
              class="h-8 px-2.5 bg-white hover:bg-slate-50 border border-[#b8ad96] flex items-center gap-1.5 text-[13px] font-medium text-slate-900 cursor-pointer min-w-[160px] justify-between"
              :class="{ 'ring-1 ring-sky-600 border-sky-600': openDropdown === 'dev' }"
            >
              <span class="truncate"><span class="text-slate-500 mr-1">设备:</span>{{ devSummaryText }}</span>
              <ChevronDown class="w-4 h-4 text-slate-500 shrink-0" />
            </button>

            <div
              v-if="openDropdown === 'dev'"
              class="absolute left-0 top-full mt-1 w-72 bg-white border-2 border-slate-600 shadow-2xl z-50 flex flex-col max-h-72"
            >
              <div class="px-2.5 py-1.5 bg-[#ebe4d4] border-b border-[#cfc5b0] flex items-center justify-between text-[12px] font-medium">
                <span>选择设备 (已联动间隔)</span>
                <div class="flex items-center gap-2">
                  <button @click="selectedDevIds = availableDevices.map(d => d.id)" class="text-sky-700 hover:underline cursor-pointer">全选</button>
                  <button @click="selectedDevIds = []" class="text-rose-600 hover:underline cursor-pointer">全消</button>
                </div>
              </div>
              <div class="overflow-y-auto p-1 divide-y divide-slate-100">
                <label
                  v-for="dev in availableDevices"
                  :key="dev.id"
                  class="flex items-center justify-between gap-2 px-2 py-1.5 hover:bg-sky-50 cursor-pointer text-[13px] font-medium"
                >
                  <div class="flex items-center gap-2 min-w-0">
                    <input
                      type="checkbox"
                      :checked="selectedDevIds.includes(dev.id)"
                      @change="toggleDevId(dev.id)"
                      class="w-4 h-4 accent-sky-700 cursor-pointer shrink-0"
                    />
                    <span class="truncate">{{ dev.name }}</span>
                  </div>
                  <span class="text-[11px] text-slate-400 shrink-0">{{ dev.bayName }}</span>
                </label>
                <div v-if="availableDevices.length === 0" class="py-4 text-center text-slate-400 text-xs">当前间隔下无设备</div>
              </div>
            </div>
          </div>
        </div>

        <!-- 第二行：选择等级复选下拉 + 选择类型树状复选下拉 + 关键字 + 【查询】/【继续查询】/导出打印 -->
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="flex flex-wrap items-center gap-2">
            <!-- 4. 选择等级 (复选框下拉菜单：提示信息 / 告警信息 / 事故信息) -->
            <div class="relative" @click.stop>
              <button
                @click="toggleDropdown('level')"
                class="h-8 px-2.5 bg-white hover:bg-slate-50 border border-[#b8ad96] flex items-center gap-1.5 text-[13px] font-normal text-slate-900 cursor-pointer min-w-[170px] justify-between"
                :class="{ 'ring-1 ring-sky-600 border-sky-600': openDropdown === 'level' }"
              >
                <span class="truncate"><span class="text-slate-500 mr-1">等级:</span>{{ levelSummaryText }}</span>
                <ChevronDown class="w-4 h-4 text-slate-500 shrink-0" />
              </button>

              <div
                v-if="openDropdown === 'level'"
                class="absolute left-0 top-full mt-1 w-56 bg-white border-2 border-slate-600 shadow-2xl z-50 flex flex-col"
              >
                <div class="px-2.5 py-1.5 bg-[#ebe4d4] border-b border-[#cfc5b0] flex items-center justify-between text-[12px] font-normal">
                  <span>选择告警严重等级</span>
                  <div class="flex items-center gap-2">
                    <button
                      @click="selectedLevelIds = levelOptions.map(l => l.id)"
                      class="text-sky-700 hover:underline cursor-pointer"
                    >
                      全选
                    </button>
                    <button
                      @click="selectedLevelIds = []"
                      class="text-rose-600 hover:underline cursor-pointer"
                    >
                      全消
                    </button>
                  </div>
                </div>
                <div class="p-1.5 flex flex-col gap-0.5">
                  <label
                    v-for="lvl in levelOptions"
                    :key="lvl.id"
                    class="flex items-center gap-2 px-2 py-1.5 hover:bg-slate-100 cursor-pointer text-[13px] font-normal text-slate-800"
                  >
                    <input
                      type="checkbox"
                      :checked="selectedLevelIds.includes(lvl.id)"
                      @change="toggleLevelId(lvl.id)"
                      class="w-4 h-4 accent-sky-700 cursor-pointer"
                    />
                    <span>{{ lvl.name }}</span>
                  </label>
                </div>
              </div>
            </div>

            <!-- 5. 选择类型 (树状复选框下拉菜单，列出 18 个业务大类，支持全选/全消) -->
            <div class="relative" @click.stop>
              <button
                @click="toggleDropdown('type')"
                class="h-8 px-2.5 bg-white hover:bg-slate-50 border border-[#b8ad96] flex items-center gap-1.5 text-[13px] font-medium text-slate-900 cursor-pointer min-w-[185px] justify-between"
                :class="{ 'ring-1 ring-sky-600 border-sky-600': openDropdown === 'type' }"
              >
                <span class="truncate"><span class="text-slate-500 mr-1">类型:</span>{{ typeSummaryText }}</span>
                <ChevronDown class="w-4 h-4 text-slate-500 shrink-0" />
              </button>

              <div
                v-if="openDropdown === 'type'"
                class="absolute left-0 top-full mt-1 w-80 bg-white border-2 border-slate-600 shadow-2xl z-50 flex flex-col max-h-[420px]"
              >
                <div class="px-2.5 py-1.5 bg-[#ebe4d4] border-b border-[#cfc5b0] flex items-center justify-between text-[12px] font-medium shrink-0">
                  <span>选择业务大类</span>
                  <div class="flex items-center gap-2">
                    <button @click="selectCoreTypes" class="text-emerald-700 hover:underline cursor-pointer" title="仅选重要告警/变位/保护/遥控遥调表，跳过高频遥测越限巨表">核心(快)</button>
                    <button @click="selectAllTypes" class="text-sky-700 hover:underline cursor-pointer">全选</button>
                    <button @click="clearAllTypes" class="text-rose-600 hover:underline cursor-pointer">全消</button>
                  </div>
                </div>

                <!-- 树状复选列表 -->
                <div class="overflow-y-auto p-1.5 space-y-1">
                  <div
                    v-for="grp in groupedTypeTree"
                    :key="grp.groupName"
                    class="border border-slate-200 bg-slate-50/60"
                  >
                    <!-- 父节点：业务分组 -->
                    <div class="flex items-center justify-between px-2 py-1 bg-[#f2eee3] hover:bg-[#e8e1d1] text-[12.5px] font-medium text-slate-800">
                      <div class="flex items-center gap-1.5">
                        <button
                          @click="toggleTypeGroupExpand(grp.groupName)"
                          class="p-0.5 text-slate-600 hover:text-slate-900 cursor-pointer"
                        >
                          <ChevronDown v-if="expandedTypeGroups.has(grp.groupName)" class="w-3.5 h-3.5" />
                          <ChevronRight v-else class="w-3.5 h-3.5" />
                        </button>
                        <input
                          type="checkbox"
                          :checked="grp.allSelected"
                          :indeterminate="grp.partialSelected"
                          @change="toggleTypeGroupSelection(grp.items, grp.allSelected)"
                          class="w-3.5 h-3.5 accent-sky-700 cursor-pointer"
                        />
                        <span @click="toggleTypeGroupExpand(grp.groupName)" class="cursor-pointer">{{ grp.groupName }}</span>
                      </div>
                      <span class="text-[11px] text-slate-500 font-mono">
                        {{ grp.items.filter(i => selectedTableNos.includes(i.table_no)).length }}/{{ grp.items.length }}
                      </span>
                    </div>

                    <!-- 子节点：具体物理子表 -->
                    <div
                      v-if="expandedTypeGroups.has(grp.groupName)"
                      class="pl-6 pr-2 py-1 space-y-0.5 bg-white"
                    >
                      <div
                        v-for="item in grp.items"
                        :key="item.table_no"
                        class="flex items-center justify-between py-1 hover:bg-sky-50 px-1.5 text-[13px] font-medium"
                      >
                        <label class="flex items-center gap-2 cursor-pointer flex-1 min-w-0">
                          <input
                            type="checkbox"
                            :checked="selectedTableNos.includes(item.table_no)"
                            @change="toggleTableNo(item.table_no)"
                            class="w-3.5 h-3.5 accent-sky-700 cursor-pointer shrink-0"
                          />
                          <span class="truncate">{{ item.name }}</span>
                          <span class="text-[11px] text-slate-400 font-mono shrink-0">({{ item.table_no }})</span>
                        </label>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>

            <!-- 6. 模糊检索关键字 -->
            <div class="relative">
              <input
                v-model="searchText"
                @keyup.enter="executeHistorySearch()"
                placeholder="关键字 (如 yx10 / 断路器 / 遥控)..."
                class="h-8 w-56 pl-7 pr-2 bg-white border border-[#b8ad96] text-[13px] font-medium text-slate-900 focus:outline-none focus:border-sky-700"
              />
              <Search class="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-2.5" />
            </div>
          </div>

          <!-- 右侧：极简查询操作栏 (单并发【查询】 / 重置 / 导出 / 打印) -->
          <div class="flex flex-wrap items-center gap-1.5 shrink-0">
            <button
              @click="executeHistorySearch()"
              :disabled="isSearching"
              class="h-8 px-4 bg-sky-700 hover:bg-sky-800 active:bg-sky-900 border border-sky-950 text-white text-[13.5px] font-medium transition-colors cursor-pointer flex items-center gap-1.5 shadow-2xs disabled:opacity-50 disabled:cursor-not-allowed"
              title="按当前条件检索历史告警 (单次拉取最多 500 条并在前端瞬时分页)"
            >
              <Search class="w-4 h-4" :class="{ 'animate-spin': isSearching }" />
              <span>{{ isSearching ? '查询中...' : '查询' }}</span>
            </button>

            <div class="h-5 w-[1px] bg-[#cfc5b0] mx-0.5" />

            <button
              @click="handleReset"
              :disabled="isSearching"
              class="h-8 px-2.5 bg-[#f2eee3] hover:bg-[#e4dcce] border border-[#b8ad96] text-slate-800 text-[13px] font-medium transition-colors cursor-pointer flex items-center gap-1 disabled:opacity-50 disabled:cursor-not-allowed"
              title="重置为最近2小时与核心告警表"
            >
              <RotateCcw class="w-3.5 h-3.5 text-slate-700" />
              <span>重置</span>
            </button>

            <button
              @click="handleExportCsv"
              class="h-8 px-2.5 bg-[#f2eee3] hover:bg-[#e4dcce] border border-[#b8ad96] text-slate-800 text-[13px] font-medium transition-colors cursor-pointer flex items-center gap-1"
              title="导出当前结果到 CSV 文件"
            >
              <Download class="w-3.5 h-3.5 text-slate-700" />
              <span>导出</span>
            </button>

            <button
              @click="handlePrint"
              class="h-8 px-2.5 bg-[#f2eee3] hover:bg-[#e4dcce] border border-[#b8ad96] text-slate-800 text-[13px] font-medium transition-colors cursor-pointer flex items-center gap-1"
              title="打印历史告警列表"
            >
              <Printer class="w-3.5 h-3.5 text-slate-700" />
              <span>打印</span>
            </button>
          </div>
        </div>

        <!-- 错误与大跨度提醒提示条 -->
        <div
          v-if="queryErrorMsg || selectedSpanHours > 24"
          class="flex items-center justify-between gap-2 px-2.5 py-1 text-[12px] border"
          :class="queryErrorMsg ? 'bg-rose-50 border-rose-300 text-rose-800' : 'bg-amber-50 border-amber-300 text-amber-900'"
        >
          <div class="flex items-center gap-1.5 truncate">
            <AlertTriangle class="w-3.5 h-3.5 shrink-0" :class="queryErrorMsg ? 'text-rose-600' : 'text-amber-600'" />
            <span class="truncate">
              {{ queryErrorMsg || `当前所选时间跨度 ${selectedSpanHours.toFixed(0)} 小时（每次最多加载 ${BATCH_FETCH_SIZE} 条，可按页向更早续查）` }}
            </span>
          </div>
        </div>
      </div>

      <!-- ===================================================================== -->
      <!-- 2. 主体表格数据区 (固定表头 + GPU合成 translate3d 虚拟视口，彻底杜绝凝思 Electron 行高抖动与白屏页) -->
      <!-- ===================================================================== -->
      <div class="flex-1 flex flex-col overflow-hidden bg-white">
        <!-- 固定表头 -->
        <div
          ref="headerRef"
          class="overflow-hidden shrink-0 bg-[#e5decb] border-b-2 border-[#b8ad96] text-slate-900 font-bold select-none text-[14px]"
          style="scrollbar-gutter: stable;"
        >
          <div
            class="flex items-center box-border"
            :style="{ width: `${totalTableWidth}px`, minWidth: '100%' }"
          >
            <!-- 1. 序号 -->
            <div
              :style="{ width: `${colWidths.index}px`, minWidth: `${colWidths.index}px`, maxWidth: `${colWidths.index}px`, flexShrink: 0 }"
              class="relative py-2 px-2 text-center border-r border-[#b8ad96] box-border"
            >
              <span>序号</span>
              <div
                @mousedown.stop.prevent="startColResize('index', $event)"
                class="absolute right-0 top-0 bottom-0 w-2 cursor-col-resize hover:bg-sky-500/50 active:bg-sky-600 transition-colors z-20"
                title="拖动调整列宽"
              ></div>
            </div>

            <!-- 2. 时间 -->
            <div
              :style="{ width: `${colWidths.time}px`, minWidth: `${colWidths.time}px`, maxWidth: `${colWidths.time}px`, flexShrink: 0 }"
              class="relative py-2 px-2 text-center border-r border-[#b8ad96] box-border"
            >
              <span>时间</span>
              <div
                @mousedown.stop.prevent="startColResize('time', $event)"
                class="absolute right-0 top-0 bottom-0 w-2 cursor-col-resize hover:bg-sky-500/50 active:bg-sky-600 transition-colors z-20"
                title="拖动调整列宽"
              ></div>
            </div>

            <!-- 3. 毫秒数 -->
            <div
              :style="{ width: `${colWidths.msec}px`, minWidth: `${colWidths.msec}px`, maxWidth: `${colWidths.msec}px`, flexShrink: 0 }"
              class="relative py-2 px-2 text-center border-r border-[#b8ad96] box-border"
            >
              <span>毫秒数</span>
              <div
                @mousedown.stop.prevent="startColResize('msec', $event)"
                class="absolute right-0 top-0 bottom-0 w-2 cursor-col-resize hover:bg-sky-500/50 active:bg-sky-600 transition-colors z-20"
                title="拖动调整列宽"
              ></div>
            </div>

            <!-- 4. 表名 -->
            <div
              :style="{ width: `${colWidths.tableName}px`, minWidth: `${colWidths.tableName}px`, maxWidth: `${colWidths.tableName}px`, flexShrink: 0 }"
              class="relative py-2 px-2 text-center border-r border-[#b8ad96] box-border"
            >
              <span>表名</span>
              <div
                @mousedown.stop.prevent="startColResize('tableName', $event)"
                class="absolute right-0 top-0 bottom-0 w-2 cursor-col-resize hover:bg-sky-500/50 active:bg-sky-600 transition-colors z-20"
                title="拖动调整列宽"
              ></div>
            </div>

            <!-- 5. 等级 -->
            <div
              :style="{ width: `${colWidths.level}px`, minWidth: `${colWidths.level}px`, maxWidth: `${colWidths.level}px`, flexShrink: 0 }"
              class="relative py-2 px-2 text-center border-r border-[#b8ad96] box-border"
            >
              <span>等级</span>
              <div
                @mousedown.stop.prevent="startColResize('level', $event)"
                class="absolute right-0 top-0 bottom-0 w-2 cursor-col-resize hover:bg-sky-500/50 active:bg-sky-600 transition-colors z-20"
                title="拖动调整列宽"
              ></div>
            </div>

            <!-- 6. 告警内容 -->
            <div
              :style="{ flex: `1 1 ${colWidths.content}px`, minWidth: `${colWidths.content}px` }"
              class="relative py-2 px-3 text-left box-border"
            >
              <span>告警内容</span>
              <div
                @mousedown.stop.prevent="startColResize('content', $event)"
                class="absolute right-0 top-0 bottom-0 w-2 cursor-col-resize hover:bg-sky-500/50 active:bg-sky-600 transition-colors z-20"
                title="拖动调整列宽"
              ></div>
            </div>
          </div>
        </div>

        <!-- 虚拟滚动视口容器 -->
        <div
          ref="tableContainerRef"
          @scroll.passive="onTableScroll"
          class="flex-1 overflow-auto bg-white relative"
          style="scrollbar-gutter: stable; overflow-anchor: none;"
        >
          <div
            v-if="pagedHistoryRecords.length > 0"
            :style="{
              height: `${pagedHistoryRecords.length * ROW_HEIGHT}px`,
              width: `${totalTableWidth}px`,
              minWidth: '100%',
              position: 'relative'
            }"
          >
            <div
              v-for="(item, localIdx) in visibleHistoryRecords"
              :key="`${item.time}_${item.msec ?? 0}_${item.table_no}_${startIndex + localIdx}`"
              @contextmenu="handleRowContextMenu($event, item)"
              :style="{
                position: 'absolute',
                top: 0,
                left: 0,
                width: '100%',
                height: `${ROW_HEIGHT}px`,
                transform: `translate3d(0, ${(startIndex + localIdx) * ROW_HEIGHT}px, 0)`,
                contain: 'layout style paint'
              }"
              class="flex items-center text-[14px] select-none box-border"
              :class="resolveLevelInfo(item).rowClass"
            >
              <!-- 1. 序号 -->
              <div
                :style="{ width: `${colWidths.index}px`, minWidth: `${colWidths.index}px`, maxWidth: `${colWidths.index}px`, height: '34px', flexShrink: 0 }"
                class="px-2 text-center border-r border-b border-slate-200 font-mono font-bold text-slate-600 whitespace-nowrap overflow-hidden text-ellipsis box-border leading-[34px]"
              >
                {{ item.index ?? startIndex + localIdx + 1 }}
              </div>

              <!-- 2. 时间 -->
              <div
                :style="{ width: `${colWidths.time}px`, minWidth: `${colWidths.time}px`, maxWidth: `${colWidths.time}px`, height: '34px', flexShrink: 0 }"
                class="px-2 text-center border-r border-b border-slate-200 font-mono font-bold text-slate-800 whitespace-nowrap overflow-hidden text-ellipsis box-border leading-[34px]"
              >
                {{ item.time }}
              </div>

              <!-- 3. 毫秒数 -->
              <div
                :style="{ width: `${colWidths.msec}px`, minWidth: `${colWidths.msec}px`, maxWidth: `${colWidths.msec}px`, height: '34px', flexShrink: 0 }"
                class="px-2 text-center border-r border-b border-slate-200 font-mono font-bold text-slate-700 whitespace-nowrap overflow-hidden text-ellipsis box-border leading-[34px]"
              >
                {{ item.msec ?? 0 }}
              </div>

              <!-- 4. 表名 -->
              <div
                :style="{ width: `${colWidths.tableName}px`, minWidth: `${colWidths.tableName}px`, maxWidth: `${colWidths.tableName}px`, height: '34px', flexShrink: 0 }"
                class="px-2 text-center border-r border-b border-slate-200 font-bold text-slate-800 whitespace-nowrap overflow-hidden text-ellipsis box-border leading-[34px]"
                :title="item.table_name"
              >
                {{ item.table_name }}
              </div>

              <!-- 5. 等级 (纯文本显示，不使用卡片/边框包裹) -->
              <div
                :style="{
                  width: `${colWidths.level}px`,
                  minWidth: `${colWidths.level}px`,
                  maxWidth: `${colWidths.level}px`,
                  height: '34px',
                  flexShrink: 0,
                  color: resolveLevelInfo(item).color
                }"
                class="px-2 text-center border-r border-b border-slate-200 font-bold whitespace-nowrap overflow-hidden text-ellipsis box-border leading-[34px]"
              >
                {{ resolveLevelInfo(item).name }}
              </div>

              <!-- 6. 告警内容 -->
              <div
                :style="{ flex: `1 1 ${colWidths.content}px`, minWidth: `${colWidths.content}px`, height: '34px' }"
                class="px-3 text-left border-b border-slate-200 whitespace-nowrap overflow-hidden text-ellipsis box-border leading-[34px]"
                :class="resolveLevelInfo(item).contentClass"
                :title="`${item.content}${item.alias ? '\n测点别名: ' + item.alias : ''}`"
              >
                {{ item.content }}
              </div>
            </div>
          </div>

          <!-- 空状态提示 -->
          <div v-else class="py-20 text-center text-slate-500 text-[15px] font-medium">
            {{
              isSearching
                ? '正在向 SCADA 历史库检索数据，请稍候...'
                : (hasSearched
                    ? (hasMoreEarlier
                        ? '本批扫描未命中过滤条件，仍有更早记录，可点击下方【下一页】继续向更早检索'
                        : '未检索到符合条件的历史告警记录')
                    : '请设置筛选条件后点击【查询】按钮检索历史告警')
            }}
          </div>
        </div>
      </div>

      <!-- ===================================================================== -->
      <!-- 3. 底部状态栏与纯本地瞬时分页控制条                                     -->
      <!-- ===================================================================== -->
      <div class="h-10 bg-[#ebe4d4] border-t border-[#cfc5b0] px-3 flex items-center justify-between gap-2 shrink-0 select-none text-[13px] font-medium text-slate-800">
        <!-- 左侧统计 -->
        <div class="flex items-center gap-3 truncate">
          <span>本页: <span class="text-sky-800 font-mono">{{ pagedHistoryRecords.length }}</span> 条</span>
          <span>已加载: <span class="text-sky-800 font-mono">{{ totalLoadedCount }}{{ hasMoreEarlier ? '+' : '' }}</span> 条</span>
          <span v-if="activeWindowStartSec && activeWindowEndSec" class="hidden xl:inline text-slate-500 text-[12px] font-mono">
            {{ formatShortWindow(activeWindowStartSec, activeWindowEndSec) }}
          </span>
        </div>

        <!-- 中间分页器 -->
        <div class="flex items-center gap-1.5 shrink-0">
          <select
            v-model.number="pageSize"
            @change="handlePageSizeChange"
            class="h-7 px-1.5 bg-white border border-[#b8ad96] text-[12.5px] font-medium text-slate-800 focus:outline-none cursor-pointer"
            title="每页前端展示条数 (本地瞬时切换，不重复请求后端)"
          >
            <option :value="50">50 条/页</option>
            <option :value="100">100 条/页</option>
            <option :value="200">200 条/页</option>
            <option :value="500">500 条/页</option>
          </select>

          <button
            @click="handleFirstPage"
            :disabled="isSearching || !hasPrevPage"
            class="h-7 px-2 bg-[#f2eee3] hover:bg-[#e4dcce] border border-[#b8ad96] text-[12.5px] text-slate-800 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
          >
            首页
          </button>
          <button
            @click="handlePrevPage"
            :disabled="isSearching || !hasPrevPage"
            class="h-7 px-2 bg-[#f2eee3] hover:bg-[#e4dcce] border border-[#b8ad96] text-[12.5px] text-slate-800 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
          >
            上一页
          </button>

          <span class="px-2 font-mono text-[12.5px] text-slate-900">
            第 {{ currentPage }} / {{ totalPages }} 页{{ hasMoreEarlier ? ' (仍有更早)' : '' }}
          </span>

          <button
            @click="handleNextPage"
            :disabled="isSearching || !hasNextPage"
            class="h-7 px-2 bg-[#f2eee3] hover:bg-[#e4dcce] border border-[#b8ad96] text-[12.5px] text-slate-800 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
            :title="currentPage >= totalPages && hasMoreEarlier ? '拉取更早一批记录' : '下一页'"
          >
            {{ isSearching ? '加载中...' : (currentPage >= totalPages && hasMoreEarlier ? '下一页(更早)' : '下一页') }}
          </button>
          <button
            @click="handleLastPage"
            :disabled="isSearching || loadedRecords.length === 0 || currentPage >= totalPages"
            class="h-7 px-2 bg-[#f2eee3] hover:bg-[#e4dcce] border border-[#b8ad96] text-[12.5px] text-slate-800 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
            title="跳至当前已加载记录的最后一页"
          >
            末页
          </button>

          <div class="flex items-center gap-1 ml-1">
            <span class="text-[12px] text-slate-600">跳至</span>
            <input
              v-model="jumpPageInput"
              @keyup.enter="handleJumpPage"
              class="w-12 h-7 px-1 text-center font-mono text-[12.5px] bg-white border border-[#b8ad96] text-slate-900 focus:outline-none focus:border-sky-700"
            />
            <button
              @click="handleJumpPage"
              :disabled="isSearching || loadedRecords.length === 0"
              class="h-7 px-2 bg-[#f2eee3] hover:bg-[#e4dcce] border border-[#b8ad96] text-[12px] text-slate-800 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
            >
              确定
            </button>
          </div>
        </div>

        <!-- 右侧等级图例 -->
        <div class="hidden md:flex items-center gap-3 text-[12.5px] text-slate-600 shrink-0">
          <span class="flex items-center gap-1">
            <span class="w-2.5 h-2.5 inline-block bg-[#FF0000]"></span> 事故信息
          </span>
          <span class="flex items-center gap-1">
            <span class="w-2.5 h-2.5 inline-block bg-[#E6A23C]"></span> 告警信息
          </span>
          <span class="flex items-center gap-1">
            <span class="w-2.5 h-2.5 inline-block bg-[#67C23A]"></span> 提示信息
          </span>
        </div>
      </div>
    </div>

    <!-- ===================================================================== -->
    <!-- 4. 右键快捷菜单                                                        -->
    <!-- ===================================================================== -->
    <div
      v-if="contextMenuVisible && contextMenuItem"
      class="fixed z-70 bg-white border-2 border-slate-600 shadow-2xl py-1 text-[13.5px] font-bold text-slate-900 w-52 select-none"
      :style="{ left: `${contextMenuX}px`, top: `${contextMenuY}px` }"
      @click.stop
    >
      <div class="px-3 py-1.5 bg-[#ebe4d4] border-b border-[#cfc5b0] text-slate-700 text-[12px] font-bold">
        历史告警操作
      </div>
      <button
        @click="copyText(contextMenuItem.content)"
        class="w-full px-3 py-2 text-left hover:bg-slate-100 flex items-center gap-2 cursor-pointer text-slate-800"
      >
        <Copy class="w-4 h-4 text-slate-600" />
        <span>复制告警内容</span>
      </button>
      <button
        v-if="contextMenuItem.alias"
        @click="copyText(contextMenuItem.alias)"
        class="w-full px-3 py-2 text-left hover:bg-slate-100 flex items-center gap-2 cursor-pointer text-slate-800"
      >
        <Copy class="w-4 h-4 text-slate-600" />
        <span>复制测点别名</span>
      </button>
    </div>
  </div>
</template>
