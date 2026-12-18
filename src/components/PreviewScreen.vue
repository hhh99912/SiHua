<script setup lang="ts">
import { ref, computed, watch, onMounted, onBeforeUnmount, nextTick } from 'vue';
import {
  X,
  Play,
  Pause,
  Monitor,
  Scaling,
  Sparkles,
  Layers,
  Layout,
  ChevronRight,
  ChevronDown,
  ChevronUp,
  Zap,
  ShieldCheck,
  UserCheck,
  User,
  Edit3,
  RefreshCw,
  Eye,
  Info,
  CheckCircle2,
  Tv,
  Bell,
  PanelBottom,
  CheckSquare,
  Square,
  Flame,
  Radio,
  Cpu,
  Clock,
  Volume2,
  VolumeX,
  Activity,
  FolderTree,
  PanelLeftClose,
  PanelLeftOpen,
  ChevronLeft,
  ZoomIn,
  ZoomOut,
  Home,
  Folder,
  Terminal,
  Database,
  SlidersHorizontal,
  TrendingUp,
  CheckCheck,
  LineChart,
  History,
  FileSpreadsheet
} from 'lucide-vue-next';
import { ScreenConfig, ScreenComponent, DatasetItem, ScreenItem, ScadaDeviceItem } from '../types';
import { PRESET_SCADA_DEVICES } from '../data/presetDatasets';
import { currentUser, canEditCanvas, isLoggedIn } from '../utils/auth';
import {
  fetchScadaRealtime,
  getAssociatedPointIdsFromComponents,
  invalidateAssociatedPointsCache,
  isComponentBoundToControlOrRegulation,
  findScadaPointDef,
  findScadaDeviceById,
  scadaConfigVersion,
  getFastLiveYc,
  getFastLiveYx,
  getFastLiveDd,
  scadaLiveTick,
  flashingYxPoints,
  flashingVersion,
  clearScreenFlash,
  clearAllFlash,
  isPointFlashing,
  isYxFlashingStatus,
  globalUnconfirmedAlarmCount
} from '../utils/scadaClient';
import WidgetRenderer from './widgets/WidgetRenderer.vue';
import RealtimeAlarmModal from './RealtimeAlarmModal.vue';
import LoginModal from './LoginModal.vue';
import ScadaTeleControlModal from './ScadaTeleControlModal.vue';
import ScadaTeleRegulationModal from './ScadaTeleRegulationModal.vue';
import ScadaRealtimeCurveModal from './ScadaRealtimeCurveModal.vue';
import ScadaHistoryCurveModal from './ScadaHistoryCurveModal.vue';
import { windowToggleFullscreen } from '../utils/platform';
import {
  getSystemMuteState,
  setSystemMuteState,
  subscribeSystemMuteChanged
} from '../utils/systemAudio';
import { configuredIconName, isBaseConfigLoaded, fetchBaseConfig } from '../utils/cfgFileService';
import BrandLogoIcon from './BrandLogoIcon.vue';

interface Props {
  screen?: ScreenConfig;
  components?: ScreenComponent[];
  datasets?: DatasetItem[];
  isStreaming?: boolean;
  screens?: ScreenItem[];
  activeScreenId?: string;
  indexScreenId?: string;
  indexScreenName?: string;
  isEmbedded?: boolean;
  reloadKey?: number;
}

const props = withDefaults(defineProps<Props>(), {
  screens: () => [],
  isEmbedded: false,
  isStreaming: true,
  datasets: () => [],
  components: () => [],
  reloadKey: 0,
  screen: () => ({
    id: 'default-screen',
    name: '监控运行',
    width: 1920,
    height: 1080,
    backgroundColor: '#080f1e'
  })
});

const localReloadGen = ref(0);

// 安全大屏与图元计算属性：保证即便外部延迟传入，视图也绝不报错白屏
const currentActiveScreen = computed(() => {
  if (props.screens && props.screens.length > 0) {
    const target = props.screens.find(s => s.id === props.activeScreenId);
    if (target) return target;
    return props.screens[0];
  }
  return null;
});

const effectiveScreen = computed<ScreenConfig>(() => {
  if (props.screen && props.screen.name) {
    return props.screen;
  }
  if (currentActiveScreen.value) {
    return currentActiveScreen.value.screen;
  }
  return {
    id: 'screen-fallback',
    name: '监控运行',
    width: 1920,
    height: 1080,
    backgroundColor: '#080f1e'
  };
});

const effectiveComponents = computed<ScreenComponent[]>(() => {
  if (props.screen && props.screen.id && Array.isArray(props.components)) {
    return props.components;
  }
  if (props.components && props.components.length > 0) {
    return props.components;
  }
  if (currentActiveScreen.value && currentActiveScreen.value.components) {
    return currentActiveScreen.value.components;
  }
  return [];
});

const effectiveReloadKey = computed(() => `${props.reloadKey || 0}-${localReloadGen.value}-${effectiveScreen.value?.id || ''}`);

const emit = defineEmits<{
  (e: 'close'): void;
  (e: 'exit:to-editor'): void;
  (e: 'toggle:streaming'): void;
  (e: 'switch:screen', screenId: string): void;
  (e: 'reload:current-screen'): void;
  (e: 'logout'): void;
  (e: 'open:alarm'): void;
  (e: 'open:window', id: string): void;
  (e: 'open:control', devId: string, pointId: any, type: 'control' | 'regulation', targetPointId?: any): void;
  (e: 'reorder:screens', screens: ScreenItem[]): void;
}>();

// 画面上下顺序调整
const handleMoveScreen = (fromIdx: number, toIdx: number) => {
  if (!props.screens || fromIdx < 0 || toIdx < 0 || fromIdx >= props.screens.length || toIdx >= props.screens.length) {
    return;
  }
  const cloned = [...props.screens];
  const [target] = cloned.splice(fromIdx, 1);
  cloned.splice(toIdx, 0, target);
  emit('reorder:screens', cloned);
};

// 工业遥控/遥调模态框状态与参数
const showTeleControlModal = ref(false);
const showTeleRegulationModal = ref(false);
const controlDeviceId = ref<string>('7000001');
const controlInitialPointId = ref<string | number | null>(null);
const controlInitialTargetVerificationPointId = ref<string | number | null>(null);

const containerRef = ref<HTMLDivElement | null>(null);
const windowWidth = ref(window.innerWidth);
const windowHeight = ref(window.innerHeight);
const scaleMode = ref<'fit' | 'original'>('fit');
const isBrowserFullscreen = ref(false);

// 仿照片：五防主机状态与顶部菜单
const interlockStatus = ref<'退出' | '投入'>('退出');
const toggleInterlock = () => {
  interlockStatus.value = interlockStatus.value === '退出' ? '投入' : '退出';
};

const activeTopMenu = ref<'func' | 'config' | 'app' | 'view' | null>(null);
const toggleTopMenu = (menu: 'func' | 'config' | 'app' | 'view') => {
  activeTopMenu.value = activeTopMenu.value === menu ? null : menu;
};
const closeTopMenus = () => {
  activeTopMenu.value = null;
};

// 仿照片：顶部动态时间格式 (例如 10月9日星期五 14:19)
const scadaClockStr = ref('');
const updateScadaClock = () => {
  const now = new Date();
  const m = now.getMonth() + 1;
  const d = now.getDate();
  const weekdays = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];
  const w = weekdays[now.getDay()];
  const hh = String(now.getHours()).padStart(2, '0');
  const mm = String(now.getMinutes()).padStart(2, '0');
  scadaClockStr.value = `${m}月${d}日${w} ${hh}:${mm}`;
};

// 画面切换快速导航 (上一画面 / 下一画面 / 主画面)
const handlePrevScreen = () => {
  if (!props.screens || props.screens.length <= 1) return;
  const idx = props.screens.findIndex(s => s.id === props.activeScreenId);
  const prevIdx = (idx - 1 + props.screens.length) % props.screens.length;
  emit('switch:screen', props.screens[prevIdx].name || props.screens[prevIdx].id);
};

const handleNextScreen = () => {
  if (!props.screens || props.screens.length <= 1) return;
  const idx = props.screens.findIndex(s => s.id === props.activeScreenId);
  const nextIdx = (idx + 1) % props.screens.length;
  emit('switch:screen', props.screens[nextIdx].name || props.screens[nextIdx].id);
};

const handleHomeScreen = () => {
  let targetScreen = null;
  if (props.indexScreenName) {
    const targetName = props.indexScreenName.trim().toLowerCase();
    targetScreen = props.screens?.find(s => s.name.trim().toLowerCase() === targetName);
  }
  if (!targetScreen && props.indexScreenId) {
    targetScreen = props.screens?.find(s => s.id === props.indexScreenId);
  }
  if (!targetScreen) {
    targetScreen = props.screens?.find(s => 
      (s as any).isIndex || 
      s.name.includes('主索引') || 
      s.name.includes('主接线') ||
      s.name.includes('主网')
    );
  }
  if (!targetScreen && props.screens && props.screens.length > 0) {
    targetScreen = props.screens[0];
  }
  if (targetScreen) {
    emit('switch:screen', targetScreen.name || targetScreen.id);
  }
};

// 缩放操作与缩放系数 (1:1等比无拉伸)
const userZoomFactor = ref(1);
const panOffset = ref({ x: 0, y: 0 });
const isPanning = ref(false);
const isSpacePressed = ref(false);
const isCtrlPressed = ref(false);
const hasDraggedDuringCtrl = ref(false);
const panStart = ref({ x: 0, y: 0, startOffsetX: 0, startOffsetY: 0 });

const handleZoomIn = () => {
  userZoomFactor.value = Math.min(5, +(userZoomFactor.value * 1.15).toFixed(2));
};
const handleZoomOut = () => {
  userZoomFactor.value = Math.max(0.2, +(userZoomFactor.value / 1.15).toFixed(2));
};
const handleResetZoom = () => {
  userZoomFactor.value = 1;
  panOffset.value = { x: 0, y: 0 };
  scaleMode.value = 'fit';
};

// Ctrl + 滚轮缩放画布
const handleViewportWheel = (e: WheelEvent) => {
  if (e.ctrlKey) {
    e.preventDefault();
    const zoomStep = 1.1;
    if (e.deltaY < 0) {
      userZoomFactor.value = Math.min(5, +(userZoomFactor.value * zoomStep).toFixed(2));
    } else {
      userZoomFactor.value = Math.max(0.2, +(userZoomFactor.value / zoomStep).toFixed(2));
    }
  }
};

// 画布平移交互 (按住Ctrl+单机拖拽、按住空格拖拽、中键拖拽、或在空白区域拖拽)
const handleViewportMouseDown = (e: MouseEvent) => {
  const isMiddleClick = e.button === 1;
  const isCtrlLeft = e.button === 0 && e.ctrlKey;
  const isSpaceLeft = e.button === 0 && isSpacePressed.value;
  const isBgLeft = e.button === 0 && (e.target === mainViewportRef.value || (e.target as HTMLElement)?.classList?.contains('canvas-bg-target'));

  if (isMiddleClick || isCtrlLeft || isSpaceLeft || isBgLeft) {
    e.preventDefault();
    isPanning.value = true;
    hasDraggedDuringCtrl.value = false;
    panStart.value = {
      x: e.clientX,
      y: e.clientY,
      startOffsetX: panOffset.value.x,
      startOffsetY: panOffset.value.y
    };
  }
};

// 图元鼠标按下：如果按下了 Ctrl 键并点击左键，直接开启移动画布平移
const handleCompMouseDown = (e: MouseEvent) => {
  if (e.ctrlKey && e.button === 0) {
    e.preventDefault();
    e.stopPropagation();
    isPanning.value = true;
    hasDraggedDuringCtrl.value = false;
    panStart.value = {
      x: e.clientX,
      y: e.clientY,
      startOffsetX: panOffset.value.x,
      startOffsetY: panOffset.value.y
    };
  }
};

const handleViewportMouseMove = (e: MouseEvent) => {
  if (isPanning.value) {
    const dx = e.clientX - panStart.value.x;
    const dy = e.clientY - panStart.value.y;
    if (Math.abs(dx) > 2 || Math.abs(dy) > 2) {
      hasDraggedDuringCtrl.value = true;
    }
    panOffset.value = {
      x: panStart.value.startOffsetX + dx,
      y: panStart.value.startOffsetY + dy
    };
  }
};

const handleViewportMouseUp = () => {
  isPanning.value = false;
  setTimeout(() => {
    hasDraggedDuringCtrl.value = false;
  }, 60);
};

const handleViewportMouseLeave = () => {
  isPanning.value = false;
  setTimeout(() => {
    hasDraggedDuringCtrl.value = false;
  }, 60);
};

// 组件单击：若处于 Ctrl 拖拽移动状态，阻止触发展示/跳转动作；移除原本的选中逻辑
const handleCompClick = (e: MouseEvent, comp: ScreenComponent) => {
  if (e.ctrlKey || hasDraggedDuringCtrl.value) {
    e.stopPropagation();
    e.preventDefault();
    return;
  }
  handlePreviewCompClick(comp);
};

// 测点与遥信变位闪烁提取 (严格支持单图元、复合图元、电气图元与返校点所有关联遥信)
const getComponentAllYxIds = (comp: ScreenComponent, visited = new WeakSet<object>()): number[] => {
  if (!comp || typeof comp !== 'object' || visited.has(comp)) return [];
  visited.add(comp);
  const ids = new Set<number>();
  const mapping = comp.data?.mapping || {};
  const customProps = comp.customProps || {};
  const bindings = comp.data?.bindings || {};
  const action = comp.data?.action;

  const tryAdd = (val: any) => {
    if (val === undefined || val === null || val === '') return;
    const num = typeof val === 'number' ? val : Number(String(val).replace(/[^0-9]/g, ''));
    if (!isNaN(num) && num > 0) {
      // 61xxxxxx 为国标/行业 SCADA 标准遥信编号区间
      if (num >= 61000000 && num <= 61999999) {
        ids.add(num);
        return;
      }
      const def = findScadaPointDef(num);
      if (def.category === 'yx') {
        ids.add(num);
        return;
      }
      if (def.category === 'yk' && def.point?.targetVerificationPointId) {
        ids.add(Number(def.point.targetVerificationPointId));
        return;
      }
      // 其它显式遥信类别标记
      if (
        mapping.pointCategory === 'teleSignal' ||
        mapping.pointCategory === 'yx' ||
        customProps.pointCategory === 'teleSignal' ||
        customProps.category === 'yx'
      ) {
        ids.add(num);
      }
    }
  };

  // 1. 明确的 yx_id / yxId / yxPointId
  tryAdd(mapping.yx_id);
  tryAdd(mapping.yxId);
  tryAdd(mapping.yxPointId);
  tryAdd(customProps.yx_id);
  tryAdd(customProps.yxId);
  tryAdd(customProps.pointId);

  // 2. 核心 mapping.pointId
  tryAdd(mapping.pointId);

  // 3. 关联返校校验点 targetVerificationPointId / targetYxPointId / action
  tryAdd(mapping.targetVerificationPointId);
  tryAdd(mapping.targetYxPointId);
  tryAdd(action?.targetVerificationPointId);
  tryAdd(action?.targetPointId);
  tryAdd(action?.pointId);
  tryAdd(action?.yx_id);

  // 4. 字符串绑定 stateKey / bindings.state / statusKey / valueKey (支持 YX_xxx 与 61xxxxxx)
  for (const candidate of [mapping.stateKey, bindings.state, mapping.statusKey, mapping.valueKey, bindings.value]) {
    if (!candidate) continue;
    const str = String(candidate);
    const m = str.match(/(?:^|_)YX_(\d+)/i);
    if (m && m[1]) {
      ids.add(Number(m[1]));
    } else {
      const numMatch = str.match(/(61\d{6})/);
      if (numMatch && numMatch[1]) {
        ids.add(Number(numMatch[1]));
      }
    }
  }

  // 5. 电气开关类图元设备关联返校点
  const compTypeStr = typeof comp.type === 'string' ? comp.type : String(comp.type || '');
  if (['elec-breaker', 'elec-disconnector', 'elec-grounding', 'elec-handcart'].includes(compTypeStr) || compTypeStr.startsWith('elec-')) {
    const bound = isComponentBoundToControlOrRegulation(comp);
    if (bound.targetVerificationPointId) {
      ids.add(bound.targetVerificationPointId);
    }
  }

  // 6. 复合图元子部件 (递归提取子部件关联遥信)
  if (Array.isArray(comp.children) && comp.children.length > 0) {
    for (const child of comp.children) {
      const childIds = getComponentAllYxIds(child as ScreenComponent, visited);
      childIds.forEach(id => ids.add(id));
    }
  }

  return Array.from(ids);
};

const getComponentYxPointId = (comp: ScreenComponent): number | null => {
  const all = getComponentAllYxIds(comp);
  return all.length > 0 ? all[0] : null;
};

// 表格/光子牌组件内部单元格关联的遥信点（各自独立闪烁，整表容器不整体闪烁，但参与【画面清闪】与闪烁计数）
const getTableComponentYxIds = (comp: ScreenComponent): number[] => {
  if (!comp) return [];
  const cells = comp.customProps?.cells;
  if (!Array.isArray(cells)) return [];
  const isBoard = comp.type === 'metric-yx-board';
  const ids: number[] = [];
  for (let r = 0; r < cells.length; r++) {
    const row = cells[r];
    if (!Array.isArray(row)) continue;
    for (let c = 0; c < row.length; c++) {
      const cell = row[c];
      if (!cell || cell.mode !== 'point' || !cell.pointId) continue;
      const pid = Number(cell.pointId);
      if (isNaN(pid) || pid <= 0) continue;
      if (
        isBoard ||
        cell.category === 'yx' ||
        (pid >= 61000000 && pid <= 61999999) ||
        findScadaPointDef(pid).category === 'yx'
      ) {
        ids.push(pid);
      }
    }
  }
  return ids;
};

// 缓存每个图元关联的遥信 ID 映射表，避免 1s 时钟刷新或鼠标移动时在模板 v-for 中反复解析返校点
const compAllYxIdsMap = computed(() => {
  const _cfgVer = scadaConfigVersion.value;
  const map = new Map<string, number[]>();
  for (const comp of effectiveComponents.value) {
    if (!comp || !comp.id) continue;
    if (comp.type === 'metric-yx-board' || comp.type === 'metric-data-table') continue;
    map.set(comp.id, getComponentAllYxIds(comp));
  }
  return map;
});

/**
 * 判断图元当前是否闪烁：严格依据遥信信息中的 status (status 7~12 闪烁，0 正常)
 * 具备响应式 flashingVersion 追踪，确保清闪与变位时 100% 触发 Vue 视图重绘
 * 注意：表格/光子牌由内部单元格各自独立闪烁，避免整张表一起闪烁
 */
const isCompFlashing = (comp: ScreenComponent): boolean => {
  if (comp.type === 'metric-yx-board' || comp.type === 'metric-data-table') {
    return false;
  }
  // 关键：强制读取 flashingVersion 建立 Vue 响应式依赖追踪
  const _ = flashingVersion.value;
  const yxIds = compAllYxIdsMap.value.get(comp.id) || [];
  for (let i = 0; i < yxIds.length; i++) {
    if (isPointFlashing(yxIds[i])) return true;
  }
  // 兼顾图元本身附带的直接状态值
  if (isYxFlashingStatus(comp.status)) return true;
  if (isYxFlashingStatus(comp.customProps?.status)) return true;
  if (isYxFlashingStatus(comp.data?.status)) return true;
  return false;
};

// 收集本画面展示的所有遥信 ID (当前画面打开时按需汇聚，复用 compAllYxIdsMap 避免重复递归遍历)
const currentScreenYxIds = computed(() => {
  const set = new Set<number>();
  for (const comp of effectiveComponents.value) {
    if (!comp) continue;
    const ids = (comp.id ? compAllYxIdsMap.value.get(comp.id) : undefined) || getComponentAllYxIds(comp);
    ids.forEach(id => set.add(id));
    if (comp.type === 'metric-yx-board' || comp.type === 'metric-data-table') {
      const tableYxIds = getTableComponentYxIds(comp);
      tableYxIds.forEach(id => set.add(id));
    }
  }
  return Array.from(set);
});

const currentScreenFlashingCount = computed(() => {
  return currentScreenYxIds.value.filter(id => isPointFlashing(id)).length;
});

const totalFlashingCount = computed(() => {
  return flashingYxPoints.value.size;
});

// 模式一：【画面清闪】（前端当前画面的遥信点清闪）下发 { "yx_ids": [...] }
const handleClearScreenFlash = async () => {
  const ids = currentScreenYxIds.value;
  await clearScreenFlash(ids);
  closeContextMenu();
};

// 模式二：【全部清闪】（全站全局一键清闪）下发 { "all": true }
const handleClearAllFlash = async () => {
  await clearAllFlash();
  closeContextMenu();
};

// GE-SCADA Left Bay Tree Navigation
const isTreeCollapsed = ref(false);
const treeSearchQuery = ref('');

// 实时全站告警弹窗状态 (支持嵌入 MDI 模式和独立预览模式)
const showAlarmModal = ref(false);
const isMuted = ref(false);
let isTogglingSound = false;
let isSyncingAudio = false;

const syncPreviewAudioState = async () => {
  if (isTogglingSound || isSyncingAudio) return;
  isSyncingAudio = true;
  try {
    const res = await getSystemMuteState();
    if (!isTogglingSound && (res.success || res.method === 'web-local')) {
      isMuted.value = res.muted;
    }
  } finally {
    isSyncingAudio = false;
  }
};

const handleToggleSound = async () => {
  if (isTogglingSound) return;
  isTogglingSound = true;
  const nextMuted = !isMuted.value;
  isMuted.value = nextMuted;
  try {
    const res = await setSystemMuteState(nextMuted);
    isMuted.value = res.muted;
    if (!res.success && res.error) {
      const actual = await getSystemMuteState();
      if (actual.success) {
        isMuted.value = actual.muted;
      }
    }
  } finally {
    isTogglingSound = false;
  }
};

const handleWindowFocusAudioSync = () => {
  void syncPreviewAudioState();
};

const handleOpenAlarm = () => {
  if (props.isEmbedded) {
    emit('open:alarm');
  } else {
    showAlarmModal.value = true;
  }
};

const showLoginModal = ref(false);
const loginNotice = ref('');

// Trigger SCADA Realtime Refresh state
const isTriggeringScada = ref(false);
const scadaTriggerStatus = ref<string>('');

// GE-SCADA Realtime Grid Total Metrics
const gridTotalPowerP = computed(() => {
  const p1 = getFastLiveYc(62000003) ?? 120.0;
  const p2 = getFastLiveYc(62000061) ?? 22.1;
  const total = ((p1 + p2) / 10).toFixed(2);
  return `${total} MW`;
});

const gridTotalPowerQ = computed(() => {
  const q1 = getFastLiveYc(62000004) ?? 12.0;
  return `${(q1 / 4).toFixed(2)} Mvar`;
});

const gridFrequency = computed(() => {
  const f = getFastLiveYc(62000020) ?? 50.01;
  return `${f.toFixed(2)} Hz`;
});

const gridPowerFactor = computed(() => {
  const pf = getFastLiveYc(62000021) ?? 0.985;
  return pf.toFixed(3);
});

// Latest Rolling SOE Alarm Banner (仿 GE-SCADA 底部跑马灯)
const latestRollingAlarm = ref({
  time: '20:18:32.145',
  level: 'critical',
  bay: '10kV 苏州晟高一体柜',
  message: '【事故SOE】10kV一体柜 6#开关 速断保护I段动作，断路器事故跳闸！(时标 1ms)'
});

// GE-SCADA 底部状态栏核心指标
const safetyDays = ref(1428); // 变电站安全运行天数
const unconfirmedAlarmCount = computed(() => globalUnconfirmedAlarmCount.value); // 未复归告警数量 (实时同步全局状态)
const showScreenMenu = ref(false); // 底部画面快速切换菜单

// Precision Clock (时间到秒，1000ms 频率避免高频重绘卡顿)
const currentTimeStr = ref('');
const currentTimeSecondStr = ref('');
let clockTimer: any = null;
const updateClock = () => {
  const d = new Date();
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  currentTimeSecondStr.value = `${year}-${month}-${day} ${hh}:${mm}:${ss}`;
  currentTimeStr.value = currentTimeSecondStr.value;
};

// Context Menu State (支持遥控遥调、实时曲线与直接退出编辑)
const contextMenu = ref<{
  visible: boolean;
  x: number;
  y: number;
  targetComponent: ScreenComponent | null;
  hasControl: boolean;
  hasRegulation: boolean;
  isTelemetry: boolean;
  hierarchyText: string;
  pointType: string;
}>({
  visible: false,
  x: 0,
  y: 0,
  targetComponent: null,
  hasControl: false,
  hasRegulation: false,
  isTelemetry: false,
  hierarchyText: '',
  pointType: ''
});

// 实时曲线模态框状态 (遥测组件专用)
const showRealtimeCurveModal = ref(false);
const realtimeCurveTargetComp = ref<ScreenComponent | null>(null);

const openRealtimeCurve = (comp: ScreenComponent | null) => {
  if (!comp) return;
  realtimeCurveTargetComp.value = comp;
  showRealtimeCurveModal.value = true;
  closeContextMenu();
};

// 单测点日历史曲线模态框状态 (遥测组件专用：今日/昨日/自选某天，单次拉取无实时刷新)
const showHistoryCurveModal = ref(false);
const historyCurveTargetComp = ref<ScreenComponent | null>(null);

const openHistoryCurve = (comp: ScreenComponent | null) => {
  if (!comp) return;
  historyCurveTargetComp.value = comp;
  showHistoryCurveModal.value = true;
  closeContextMenu();
};

// Hovered Point Tooltip State (浮标格式: 间隔-设备-测点名称，简洁紧凑)
const hoverTooltip = ref<{
  visible: boolean;
  x: number;
  y: number;
  comp: ScreenComponent;
  pointId: number | string;
  pointType: 'YC' | 'YX' | 'YK' | 'YT' | 'DD';
  hierarchyText: string;
  displayValueText: string;
} | null>(null);

let hoverTimer: any = null;
let realtimePollingTimer: any = null;

const handleResize = () => {
  windowWidth.value = window.innerWidth;
  windowHeight.value = window.innerHeight;
};

// 严格工业级实时轮询：自适应抗雪崩间隔（测点少 1000ms，400+ 测点 1500~2000ms），链式防堆积调度，杜绝工控机 CPU 跑满引发看门狗饿死
let isPollingRealtime = false;
let isUnmounted = false;

const scheduleNextPoll = (delayMs: number = 1000) => {
  if (isUnmounted) return;
  if (realtimePollingTimer) {
    clearTimeout(realtimePollingTimer);
    realtimePollingTimer = null;
  }
  realtimePollingTimer = setTimeout(pollAssociatedRealtimeData, delayMs);
};

const pollAssociatedRealtimeData = async () => {
  if (isPollingRealtime || isUnmounted) return;
  // 关键优化：仅提取当前激活画面的测点，严禁将全工程全部画面的几千个测点全量叠加发送
  const { yc_ids, yx_ids, dd_ids } = getAssociatedPointIdsFromComponents(effectiveComponents.value);
  const totalPoints = yc_ids.length + yx_ids.length + (dd_ids ? dd_ids.length : 0);
  if (totalPoints === 0) {
    scheduleNextPoll(2000);
    return;
  }
  isPollingRealtime = true;
  try {
    await fetchScadaRealtime({ yc_ids, yx_ids, dd_ids });
  } catch (err) {
    // Background polling silent failure
  } finally {
    isPollingRealtime = false;
    // 400+ 测点平滑机制：根据点位量自适应调节轮询节奏，消除每秒密集高并发对 C++ 服务端与 Linux 看门狗的压力
    const nextInterval = totalPoints > 200 ? 2000 : (totalPoints > 80 ? 1500 : 1000);
    scheduleNextPoll(nextInterval);
  }
};

// 遥控/遥调下发成功后立即主动拉取一次最新实时数值，消除等待下一轮轮询的延迟
const triggerImmediateRealtimePoll = () => {
  scadaLiveTick.value++;
  if (isUnmounted) return;
  if (!isPollingRealtime) {
    pollAssociatedRealtimeData();
  } else {
    setTimeout(() => {
      if (!isUnmounted && !isPollingRealtime) {
        pollAssociatedRealtimeData();
      }
    }, 180);
  }
};

// Handle Reload Current Screen (完全重新加载当前画面：先同步读取最新磁盘画面，再单次重建画布并仅刷新当前画面测点)
const handleReloadCurrentScreen = async () => {
  if (isTriggeringScada.value) return;
  isTriggeringScada.value = true;
  scadaTriggerStatus.value = '正在完全重新加载当前画面...';
  const prevReloadKey = props.reloadKey;
  try {
    hoverTooltip.value = null;
    contextMenu.value.visible = false;
    clearTimeout(hoverTimer);
    invalidateAssociatedPointsCache();

    if (props.isEmbedded) {
      emit('reload:current-screen');
      if (props.reloadKey === prevReloadKey) {
        await new Promise<void>((resolve) => {
          let settled = false;
          let stopWatch: (() => void) | null = null;
          const finish = () => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            if (stopWatch) {
              const fn = stopWatch;
              queueMicrotask(() => fn());
            }
            resolve();
          };
          const timer = setTimeout(finish, 3000);
          stopWatch = watch(
            () => props.reloadKey,
            (val) => {
              if (val !== prevReloadKey) {
                finish();
              }
            }
          );
        });
      }
      await nextTick();
      if (props.reloadKey === prevReloadKey) {
        localReloadGen.value++;
        await nextTick();
        const { yc_ids, yx_ids, dd_ids } = getAssociatedPointIdsFromComponents(effectiveComponents.value);
        if (yc_ids.length + yx_ids.length + dd_ids.length > 0) {
          await fetchScadaRealtime({ yc_ids, yx_ids, dd_ids });
        }
      }
      scadaTriggerStatus.value = '画面重新加载完成';
    } else {
      localReloadGen.value++;
      await nextTick();
      const { yc_ids, yx_ids, dd_ids } = getAssociatedPointIdsFromComponents(effectiveComponents.value);
      if (yc_ids.length + yx_ids.length + dd_ids.length > 0) {
        const res = await fetchScadaRealtime({ yc_ids, yx_ids, dd_ids });
        scadaTriggerStatus.value = res.success ? '画面重新加载完成' : (res.error || '重新加载完成');
      } else {
        scadaTriggerStatus.value = '画面重新加载完成';
      }
    }
  } catch (err) {
    scadaTriggerStatus.value = '重新加载完成';
  } finally {
    setTimeout(() => {
      if (!isUnmounted) {
        isTriggeringScada.value = false;
        scadaTriggerStatus.value = '';
      }
    }, 600);
  }
};
const handleTriggerScadaRealtime = handleReloadCurrentScreen;

// Fixed Canvas Dimensions
const canvasWidth = computed(() => effectiveScreen.value?.width || 1920);
const canvasHeight = computed(() => effectiveScreen.value?.height || 1080);

// Viewport container measurement
const mainViewportRef = ref<HTMLElement | null>(null);
const viewportWidth = ref(1200);
const viewportHeight = ref(800);
let resizeObserver: ResizeObserver | null = null;
let resizeRafId: number | null = null;

// 1. 严格计算可见图元的实际外接矩形 (Bounding Box) 避免留白过大
const contentBoundingBox = computed(() => {
  const comps = effectiveComponents.value.filter(c => c.visible !== false);
  if (comps.length === 0) {
    return {
      minX: 0,
      minY: 0,
      maxX: canvasWidth.value,
      maxY: canvasHeight.value,
      width: canvasWidth.value,
      height: canvasHeight.value
    };
  }

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (const c of comps) {
    const x = typeof c.x === 'number' && Number.isFinite(c.x) ? c.x : 0;
    const y = typeof c.y === 'number' && Number.isFinite(c.y) ? c.y : 0;
    const w = typeof c.width === 'number' && Number.isFinite(c.width) && c.width > 0 ? c.width : 40;
    const h = typeof c.height === 'number' && Number.isFinite(c.height) && c.height > 0 ? c.height : 40;

    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x + w > maxX) maxX = x + w;
    if (y + h > maxY) maxY = y + h;
  }

  if (!isFinite(minX) || !isFinite(minY) || maxX <= minX || maxY <= minY) {
    return {
      minX: 0,
      minY: 0,
      maxX: canvasWidth.value,
      maxY: canvasHeight.value,
      width: canvasWidth.value,
      height: canvasHeight.value
    };
  }

  // 四周预留合理呼吸边距 (24px 宽, 20px 高)，确保最外侧线条和文字不贴边
  const padX = 24;
  const padY = 20;

  const cMinX = Math.floor(minX - padX);
  const cMinY = Math.floor(minY - padY);
  const cMaxX = Math.ceil(maxX + padX);
  const cMaxY = Math.ceil(maxY + padY);

  return {
    minX: cMinX,
    minY: cMinY,
    maxX: cMaxX,
    maxY: cMaxY,
    width: Math.max(160, cMaxX - cMinX),
    height: Math.max(120, cMaxY - cMinY)
  };
});

// 2. 等比例无拉伸缩放计算 (严禁 scaleX != scaleY，彻底解决拉伸失真)
const fitScale = computed(() => {
  if (scaleMode.value === 'original') {
    return userZoomFactor.value;
  }

  const bbox = contentBoundingBox.value;
  // 可用视口空间，留出安全边距
  const availW = Math.max(300, viewportWidth.value - 24);
  const availH = Math.max(200, viewportHeight.value - 24);

  const sx = availW / bbox.width;
  const sy = availH / bbox.height;

  // 核心：Math.min 保证横纵等比同比例缩放，绝不拉伸失真
  const uniformScale = Math.min(sx, sy) * userZoomFactor.value;
  return Math.max(0.1, uniformScale);
});

// 兼容旧接口的 scaleRatio
const scaleRatio = computed(() => {
  const s = fitScale.value;
  return { scaleX: s, scaleY: s };
});

const effectivePreviewScale = computed(() => (Math.abs(fitScale.value - 1) > 0.002 ? fitScale.value : 1));
const scaledStageWidth = computed(() => Math.round(contentBoundingBox.value.width * fitScale.value));
const scaledStageLeftMargin = computed(() => {
  const innerAvailW = Math.max(0, viewportWidth.value - 16);
  return Math.floor((innerAvailW - scaledStageWidth.value) / 2);
});

const toggleBrowserFullscreen = async () => {
  if (typeof window !== 'undefined' && (window as any).electronAPI?.isElectron) {
    const res = await windowToggleFullscreen();
    isBrowserFullscreen.value = Boolean(res);
  } else {
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen().catch(() => {});
      isBrowserFullscreen.value = true;
    } else {
      document.exitFullscreen().catch(() => {});
      isBrowserFullscreen.value = false;
    }
  }
};

const handleKeyDown = (e: KeyboardEvent) => {
  if (e.key === 'F11') {
    e.preventDefault();
    toggleBrowserFullscreen();
    return;
  }
  if (e.code === 'Space' && !['INPUT', 'TEXTAREA'].includes((e.target as HTMLElement)?.tagName)) {
    isSpacePressed.value = true;
  }
  if (e.key === 'Control') {
    isCtrlPressed.value = true;
  }
};

const handleKeyUp = (e: KeyboardEvent) => {
  if (e.code === 'Space') {
    isSpacePressed.value = false;
  }
  if (e.key === 'Control') {
    isCtrlPressed.value = false;
  }
};

const handleWindowBlur = () => {
  isSpacePressed.value = false;
  isCtrlPressed.value = false;
  isPanning.value = false;
};

// Exit Preview Handler (退出监控运行)
const handleExitPreview = () => {
  emit('close');
};

// Exit Preview and Jump to Graphic Editor (右击菜单: 退出监控 / 跳转编辑界面)
const handleExitToEditor = () => {
  if (!isLoggedIn.value) {
    loginNotice.value = '当前未登录，仅可查看监控预览与实时告警，请先登录后再打开图形编辑模块！';
    showLoginModal.value = true;
    return;
  }
  emit('exit:to-editor');
};

// Component click handler for screen jump & interaction actions (单击仅处理画面跳转与超链接，遥控遥调通过右键菜单执行)
const handlePreviewCompClick = (comp: ScreenComponent) => {
  if (comp.type === 'ctrl-button') return;
  const act = comp.data?.action;
  const jumpTarget = String(act?.targetScreenName || comp.customProps?.targetScreenName || act?.targetScreenId || '').trim();

  if ((act?.type === 'jump-screen' || act?.type === 'switch-screen') && jumpTarget) {
    emit('switch:screen', jumpTarget);
    return;
  } else if (act?.type === 'link' && act.url) {
    try {
      window.open(act.url, '_blank', 'noopener,noreferrer');
    } catch (err) {
      console.warn('[PreviewScreen] window.open blocked by sandbox environment:', err);
    }
    return;
  }
};

// Helper: Resolve Point Info from Component Data (只有关联好测点的才显示浮标，按钮等都不显示)
// 浮标格式: 间隔-设备-测点名称
const resolveComponentPointInfo = (comp: ScreenComponent) => {
  if (!comp) return null;

  // 1. 明确排除按钮与多测点图表组件（图表使用内置 ECharts 悬浮浮标）
  if (comp.type === 'ctrl-button' || comp.type === 'chart-realtime-curve' || comp.type === 'chart-realtime-bar') {
    return null;
  }

  const mapping = comp.data?.mapping || {};
  const action = comp.data?.action;
  const customProps = comp.customProps || {};

  // 2. 检查是否确实已关联有效测点 (未关联测点绝不显示浮标)
  let pointId: number | string | null = null;
  let pointCategory: 'yc' | 'yx' | 'yk' | 'yt' | 'dd' | null = null;
  let deviceId: string | number | null = mapping.deviceId || action?.deviceId || customProps.deviceId || null;

  if (mapping.pointId !== undefined && mapping.pointId !== null && mapping.pointId !== '') {
    pointId = mapping.pointId;
    if (mapping.pointCategory === 'teleSignal' || mapping.pointCategory === 'yx' || ['elec-breaker', 'elec-disconnector', 'elec-grounding', 'elec-handcart', 'ctrl-indicator'].includes(comp.type)) {
      pointCategory = 'yx';
    } else if (mapping.pointCategory === 'energy' || mapping.pointCategory === 'dd') {
      pointCategory = 'dd';
    } else if (mapping.pointCategory === 'teleControl' || mapping.pointCategory === 'yk') {
      pointCategory = 'yk';
    } else if (mapping.pointCategory === 'teleRegulation' || mapping.pointCategory === 'yt') {
      pointCategory = 'yt';
    } else {
      pointCategory = 'yc';
    }
  } else if (mapping.yk_id || mapping.ykPointId) {
    pointId = mapping.yk_id || mapping.ykPointId;
    pointCategory = 'yk';
  } else if (mapping.yt_id || mapping.ytPointId) {
    pointId = mapping.yt_id || mapping.ytPointId;
    pointCategory = 'yt';
  } else if (mapping.yc_id || mapping.ycPointId) {
    pointId = mapping.yc_id || mapping.ycPointId;
    pointCategory = 'yc';
  } else if (mapping.yx_id || mapping.yxPointId) {
    pointId = mapping.yx_id || mapping.yxPointId;
    pointCategory = 'yx';
  } else if (mapping.valueKey) {
    const m = String(mapping.valueKey).match(/^(?:([A-Za-z0-9_-]+)_)?(YC|YX|YK|YT|DD)_(\d+)/i);
    if (m) {
      if (m[1]) deviceId = m[1];
      pointCategory = m[2].toLowerCase() as any;
      pointId = Number(m[3]);
    }
  } else if (mapping.stateKey) {
    const m = String(mapping.stateKey).match(/^(?:([A-Za-z0-9_-]+)_)?(YC|YX|YK|YT|DD)_(\d+)/i);
    if (m) {
      if (m[1]) deviceId = m[1];
      pointCategory = m[2].toLowerCase() as any;
      pointId = Number(m[3]);
    }
  } else if (mapping.pointKey) {
    const m = String(mapping.pointKey).match(/^(?:([A-Za-z0-9_-]+)_)?(YC|YX|YK|YT|DD)_(\d+)/i);
    if (m) {
      if (m[1]) deviceId = m[1];
      pointCategory = m[2].toLowerCase() as any;
      pointId = Number(m[3]);
    }
  } else if (customProps.pointId) {
    pointId = customProps.pointId;
    pointCategory = customProps.category || 'yc';
  }

  // 若未关联具体测点 ID，直接返回 null，不展示任何浮标
  if (!pointId) {
    return null;
  }

  // 3. 高精度解析: 间隔 - 设备 - 测点名称
  let bayName = '';
  let devName = '';
  let pointName = '';
  let unit = mapping.unit || '';

  const pointDef = findScadaPointDef(pointId);
  if (pointDef && pointDef.category !== 'none') {
    bayName = pointDef.bay?.name || pointDef.bay?.bay_name || '';
    devName = pointDef.device?.name || pointDef.device?.dev_name || '';
    pointName = pointDef.point?.name || '';
    if (pointDef.point?.unit) unit = pointDef.point.unit;
    if (!pointCategory) pointCategory = pointDef.category;
  }

  if ((!bayName || !devName) && deviceId) {
    const devHit = findScadaDeviceById(deviceId);
    if (devHit) {
      if (!bayName) bayName = devHit.bay?.name || devHit.bay?.bay_name || '';
      if (!devName) devName = devHit.device?.name || devHit.device?.dev_name || '';
    }
  }

  if (!devName) devName = mapping.deviceName || (deviceId ? `装置${deviceId}` : '测控装置');
  if (!pointName) pointName = mapping.pointName || comp.name || `测点${pointId}`;
  if (!bayName) bayName = mapping.bayName || '';

  // 严格格式: 间隔-设备-测点名称
  const hierarchyText = bayName ? `${bayName}-${devName}-${pointName}` : `${devName}-${pointName}`;

  // 实时数值/状态转换
  const pCat = (pointCategory || 'yc').toUpperCase() as 'YC' | 'YX' | 'YK' | 'YT' | 'DD';
  let displayValueText = '';
  if (pCat === 'YC') {
    const num = getFastLiveYc(Number(pointId));
    displayValueText = `${typeof num === 'number' ? num.toFixed(2) : num}${unit ? ' ' + unit : ''}`;
  } else if (pCat === 'DD') {
    const num = getFastLiveDd(Number(pointId));
    displayValueText = `${typeof num === 'number' ? num.toFixed(2) : num}${unit ? ' ' + unit : ''}`;
  } else if (pCat === 'YX') {
    const yxVal = getFastLiveYx(Number(pointId));
    displayValueText = yxVal === 1 ? '合闸' : (yxVal === 2 ? '故障' : '分闸');
  } else if (pCat === 'YT') {
    const verifId = Number(
      mapping.targetVerificationPointId ||
      mapping.targetYcPointId ||
      action?.targetVerificationPointId ||
      action?.targetPointId ||
      pointDef?.point?.targetVerificationPointId ||
      pointDef?.point?.targetYcPointId
    );
    if (!isNaN(verifId) && verifId > 0) {
      const fbDef = findScadaPointDef(verifId);
      const fbUnit = unit || fbDef.point?.unit || '';
      const num = getFastLiveYc(verifId);
      displayValueText = `${typeof num === 'number' ? num.toFixed(2) : num}${fbUnit ? ' ' + fbUnit : ''}`;
    }
  } else if (pCat === 'YK') {
    const verifId = Number(
      mapping.targetVerificationPointId ||
      mapping.targetYxPointId ||
      action?.targetVerificationPointId ||
      action?.targetPointId ||
      pointDef?.point?.targetVerificationPointId ||
      pointDef?.point?.targetYxPointId
    );
    if (!isNaN(verifId) && verifId > 0) {
      const yxVal = getFastLiveYx(verifId);
      displayValueText = yxVal === 1 ? '合闸' : (yxVal === 2 ? '故障' : '分闸');
    }
  }

  return {
    comp,
    pointId,
    pointType: pCat,
    hierarchyText,
    displayValueText
  };
};

// Component Mouse Enter & Move -> Tooltip (简洁紧凑工业浮标)
const updateTooltipPosition = (e: MouseEvent) => {
  const tooltipWidth = 280;
  const tooltipHeight = 36;
  let posX = e.clientX + 14;
  let posY = e.clientY + 14;

  if (posX + tooltipWidth > window.innerWidth) {
    posX = e.clientX - tooltipWidth - 10;
  }
  if (posY + tooltipHeight > window.innerHeight) {
    posY = e.clientY - tooltipHeight - 10;
  }

  return {
    x: Math.max(10, posX),
    y: Math.max(10, posY)
  };
};

const resolveEffectiveTargetComponent = (e: MouseEvent, comp: ScreenComponent): ScreenComponent | null => {
  if (!comp) return null;
  if (comp.type !== 'metric-data-table' && comp.type !== 'metric-yx-board') return comp;

  const cellEl = (e.target as HTMLElement | null)?.closest?.('[data-table-point-id]') as HTMLElement | null;
  if (!cellEl) return null;

  const pid = Number(cellEl.getAttribute('data-table-point-id'));
  if (!Number.isFinite(pid) || pid <= 0) return null;

  const rawCat = (cellEl.getAttribute('data-table-point-category') || 'yc') as 'yc' | 'yx' | 'dd';
  const ptName = cellEl.getAttribute('data-table-point-name') || '';

  return {
    ...comp,
    type: rawCat === 'yx' ? 'ctrl-indicator' : (rawCat === 'dd' ? 'metric-counter' : 'metric-float'),
    category: rawCat === 'yx' ? 'status' : 'metrics',
    name: ptName || comp.name,
    data: {
      ...(comp.data || {}),
      mapping: {
        pointId: pid,
        pointCategory: rawCat === 'yx' ? 'teleSignal' : (rawCat === 'dd' ? 'dd' : 'telemetry'),
        pointName: ptName
      }
    },
    customProps: {
      ...(comp.customProps || {}),
      pointId: pid,
      category: rawCat
    }
  };
};

const handleCompMouseEnter = (e: MouseEvent, comp: ScreenComponent) => {
  clearTimeout(hoverTimer);
  const effectiveComp = resolveEffectiveTargetComponent(e, comp);
  const info = effectiveComp ? resolveComponentPointInfo(effectiveComp) : null;
  if (!info) {
    hoverTooltip.value = null;
    return;
  }

  const pos = updateTooltipPosition(e);
  hoverTooltip.value = {
    ...info,
    visible: true,
    x: pos.x,
    y: pos.y
  };
};

let tooltipRaf: number | null = null;

const handleCompMouseMove = (e: MouseEvent, comp: ScreenComponent) => {
  if (comp.type === 'metric-data-table' || comp.type === 'metric-yx-board') {
    const effectiveComp = resolveEffectiveTargetComponent(e, comp);
    const info = effectiveComp ? resolveComponentPointInfo(effectiveComp) : null;
    if (!info) {
      hoverTooltip.value = null;
      return;
    }
    if (
      !hoverTooltip.value ||
      !hoverTooltip.value.visible ||
      String(hoverTooltip.value.pointId) !== String(info.pointId) ||
      hoverTooltip.value.pointType !== info.pointType
    ) {
      const pos = updateTooltipPosition(e);
      hoverTooltip.value = { ...info, visible: true, x: pos.x, y: pos.y };
      return;
    }
  } else if (!hoverTooltip.value || !hoverTooltip.value.visible) {
    const info = resolveComponentPointInfo(comp);
    if (!info) {
      hoverTooltip.value = null;
      return;
    }
    const pos = updateTooltipPosition(e);
    hoverTooltip.value = { ...info, visible: true, x: pos.x, y: pos.y };
    return;
  }
  if (tooltipRaf === null) {
    const clientX = e.clientX;
    const clientY = e.clientY;
    tooltipRaf = requestAnimationFrame(() => {
      tooltipRaf = null;
      if (hoverTooltip.value && hoverTooltip.value.visible) {
        const pos = updateTooltipPosition({ clientX, clientY } as MouseEvent);
        if (Math.abs(hoverTooltip.value.x - pos.x) > 2 || Math.abs(hoverTooltip.value.y - pos.y) > 2) {
          hoverTooltip.value.x = pos.x;
          hoverTooltip.value.y = pos.y;
        }
      }
    });
  }
};

const handleCompMouseLeave = () => {
  if (tooltipRaf !== null) {
    cancelAnimationFrame(tooltipRaf);
    tooltipRaf = null;
  }
  clearTimeout(hoverTimer);
  hoverTooltip.value = null;
};

// 判断组件是否属于遥测组件 (具备遥测数据流、数值指标或映射了 YC/YT反馈 测点)
const isTelemetryComponent = (comp?: ScreenComponent | null, info?: any): boolean => {
  if (!comp) return false;
  if (comp.type === 'metric-data-table' || comp.type === 'metric-yx-board') return false;
  if (info?.pointType === 'YC' || info?.pointType === 'YT') return true;
  if (comp.type === 'metric-float' || comp.type === 'metric-digital' || comp.type === 'metric-counter') return true;
  if (comp.category === 'metrics' && !comp.type.includes('clock') && !comp.type.includes('date') && !comp.type.includes('time')) return true;
  const pCat = comp.data?.mapping?.pointCategory || (comp.customProps as any)?.category;
  if (pCat === 'telemetry' || pCat === 'yc' || pCat === 'teleRegulation' || pCat === 'yt') return true;
  return false;
};

// Right-click Context Menu (右击菜单承接全部遥控遥调操作、实时曲线，退出监控直接跳转编辑界面)
const handlePreviewContextMenu = (e: MouseEvent, comp?: ScreenComponent) => {
  e.preventDefault();
  e.stopPropagation();

  let hasControl = false;
  let hasRegulation = false;
  let isTelemetry = false;
  let hierarchyText = '';
  let pointType = '';
  let resolvedTargetComp: ScreenComponent | null = comp || null;

  if (comp) {
    const effectiveComp = resolveEffectiveTargetComponent(e, comp);
    resolvedTargetComp = effectiveComp || comp;
    const info = effectiveComp ? resolveComponentPointInfo(effectiveComp) : null;
    if (info) {
      hierarchyText = info.hierarchyText;
      pointType = info.pointType;
    }

    const bound = effectiveComp ? isComponentBoundToControlOrRegulation(effectiveComp) : { isBound: false, type: '' };
    const act = resolvedTargetComp.data?.action;
    const mapping = resolvedTargetComp.data?.mapping || {};

    // 严谨过滤：只有关联遥控的组件，右击菜单才能出现遥控
    hasControl = Boolean(
      effectiveComp && (
        (bound.isBound && bound.type === 'yk') ||
        mapping.pointCategory === 'teleControl' ||
        mapping.pointCategory === 'yk' ||
        mapping.yk_id ||
        mapping.ykPointId ||
        (act?.type === 'tele-control' && (act.yk_id || act.pointId))
      )
    );

    // 严谨过滤：只有关联遥调的组件，右击菜单才能出现遥调
    hasRegulation = Boolean(
      effectiveComp && (
        (bound.isBound && bound.type === 'yt') ||
        mapping.pointCategory === 'teleRegulation' ||
        mapping.pointCategory === 'yt' ||
        mapping.yt_id ||
        mapping.ytPointId ||
        (act?.type === 'tele-regulation' && (act.yt_id || act.pointId))
      )
    );

    isTelemetry = effectiveComp ? isTelemetryComponent(effectiveComp, info) : false;
  }

  const menuWidth = 288;
  const menuHeight = (hasControl ? 45 : 0) + (hasRegulation ? 45 : 0) + (isTelemetry ? 88 : 0) + 195;
  const x = Math.min(window.innerWidth - menuWidth - 10, Math.max(10, e.clientX));
  const y = Math.min(window.innerHeight - menuHeight - 54, Math.max(10, e.clientY));

  contextMenu.value = {
    visible: true,
    x,
    y,
    targetComponent: resolvedTargetComp,
    hasControl,
    hasRegulation,
    isTelemetry,
    hierarchyText,
    pointType
  };
};

const executeContextMenuControl = (type: 'control' | 'regulation') => {
  const comp = contextMenu.value.targetComponent;
  if (!comp) return;

  const bound = isComponentBoundToControlOrRegulation(comp);
  const data = comp?.data || {};
  const mapping = data.mapping || {};
  const action = data.action;

  const devId = String(bound.device?.dev_id || bound.device?.id || action?.deviceId || mapping.deviceId || '7000001');
  const ptId = bound.pointId || action?.pointId || (type === 'regulation' ? action?.yt_id || mapping.yt_id : action?.yk_id || mapping.yk_id) || mapping.pointId || 1;
  const targetPtId = bound.targetVerificationPointId || action?.targetVerificationPointId || action?.targetPointId || mapping.targetVerificationPointId || (type === 'regulation' ? mapping.targetYcPointId : mapping.targetYxPointId) || null;

  controlDeviceId.value = devId;
  controlInitialPointId.value = ptId;
  controlInitialTargetVerificationPointId.value = targetPtId;

  if (type === 'regulation') {
    showTeleRegulationModal.value = true;
    emit('open:control', devId, ptId, 'regulation', targetPtId);
  } else {
    showTeleControlModal.value = true;
    emit('open:control', devId, ptId, 'control', targetPtId);
  }
  closeContextMenu();
};

const closeContextMenu = () => {
  contextMenu.value.visible = false;
};


const handleContainerClick = (e: MouseEvent) => {
  closeContextMenu();
  const target = e.target as HTMLElement;
  if (!target.closest('.scada-top-menu-item')) {
    closeTopMenus();
  }
};

let scadaClockTimer: any = null;

// Watch activeScreenId changes - auto reset zoom and pan to fit new screen
watch(
  () => props.activeScreenId,
  () => {
    userZoomFactor.value = 1;
    panOffset.value = { x: 0, y: 0 };
    scaleMode.value = 'fit';
    hoverTooltip.value = null;
    contextMenu.value.visible = false;
    clearTimeout(hoverTimer);
    invalidateAssociatedPointsCache();
    scheduleNextPoll(100);
  }
);

watch(
  () => props.reloadKey,
  async (newVal, oldVal) => {
    if (newVal !== oldVal && newVal !== undefined) {
      localReloadGen.value++;
      hoverTooltip.value = null;
      contextMenu.value.visible = false;
      clearTimeout(hoverTimer);
      invalidateAssociatedPointsCache();
      await nextTick();
      triggerImmediateRealtimePoll();
    }
  }
);

let unlistenPreviewFullscreen: (() => void) | null = null;
let unlistenPreviewAudioSync: (() => void) | null = null;

onMounted(() => {
  window.addEventListener('resize', handleResize);
  window.addEventListener('keydown', handleKeyDown);
  window.addEventListener('keyup', handleKeyUp);
  window.addEventListener('blur', handleWindowBlur);
  window.addEventListener('focus', handleWindowFocusAudioSync);

  if (typeof window !== 'undefined' && (window as any).electronAPI?.onFullscreenState) {
    unlistenPreviewFullscreen = (window as any).electronAPI.onFullscreenState((isFull: boolean) => {
      isBrowserFullscreen.value = isFull;
    });
  }
  void syncPreviewAudioState();
  void fetchBaseConfig();
  unlistenPreviewAudioSync = subscribeSystemMuteChanged((muted) => {
    if (!isTogglingSound) {
      isMuted.value = muted;
    }
  });
  updateClock();
  updateScadaClock();
  clockTimer = setInterval(() => {
    updateClock();
    updateScadaClock();
  }, 1000);

  // ResizeObserver for main viewport with requestAnimationFrame debouncing
  nextTick(() => {
    if (mainViewportRef.value) {
      viewportWidth.value = mainViewportRef.value.clientWidth || 1200;
      viewportHeight.value = mainViewportRef.value.clientHeight || 800;

      resizeObserver = new ResizeObserver((entries) => {
        if (resizeRafId) cancelAnimationFrame(resizeRafId);
        resizeRafId = requestAnimationFrame(() => {
          for (const entry of entries) {
            if (entry.contentRect) {
              const newW = Math.round(entry.contentRect.width);
              const newH = Math.round(entry.contentRect.height);
              if (newW > 0 && newH > 0 && (newW !== viewportWidth.value || newH !== viewportHeight.value)) {
                viewportWidth.value = newW;
                viewportHeight.value = newH;
              }
            }
          }
        });
      });
      resizeObserver.observe(mainViewportRef.value);
    }
  });

  // 工业级自适应自平衡轮询（消除 CPU 持续满载，避免看门狗超时）
  scheduleNextPoll(150);
});

onBeforeUnmount(() => {
  isUnmounted = true;
  if (unlistenPreviewFullscreen) {
    unlistenPreviewFullscreen();
    unlistenPreviewFullscreen = null;
  }
  if (unlistenPreviewAudioSync) {
    unlistenPreviewAudioSync();
    unlistenPreviewAudioSync = null;
  }
  window.removeEventListener('resize', handleResize);
  window.removeEventListener('keydown', handleKeyDown);
  window.removeEventListener('keyup', handleKeyUp);
  window.removeEventListener('blur', handleWindowBlur);
  window.removeEventListener('focus', handleWindowFocusAudioSync);
  if (clockTimer) clearInterval(clockTimer);
  if (scadaClockTimer) clearInterval(scadaClockTimer);
  if (realtimePollingTimer) {
    clearTimeout(realtimePollingTimer);
    realtimePollingTimer = null;
  }
  if (resizeRafId) {
    cancelAnimationFrame(resizeRafId);
    resizeRafId = null;
  }
  if (resizeObserver) {
    resizeObserver.disconnect();
    resizeObserver = null;
  }
});
</script>

<template>
  <div
    ref="containerRef"
    class="bg-[#060c18] text-slate-100 flex flex-col overflow-hidden select-none font-sans"
    :class="isEmbedded ? 'w-full h-full relative' : 'fixed inset-0 z-50'"
    @contextmenu.prevent="handlePreviewContextMenu($event)"
    @click="handleContainerClick"
  >
    <!-- ===================================================================== -->
    <!-- 1. KND科能达 SCADA 顶部主应用导航栏与快捷操作工具条 (护眼暖白/米白高质感单行顶栏)   -->
    <!-- ===================================================================== -->
    <!-- ===================================================================== -->
    <!-- 1. KND科能达 SCADA 顶部主应用导航栏与快捷操作工具条 (护眼暖白/米白高质感单行顶栏)   -->
    <!-- ===================================================================== -->
    <header class="h-11 bg-[#ebe4d4] border-b border-[#cfc5b0] px-3 flex items-center justify-between shrink-0 shadow-2xs z-30 text-slate-800 font-sans select-none tracking-wide">
      <!-- Left: KND科能达品牌标识 + 功能/配置/应用/视图菜单 + 快捷小工具群 -->
      <div class="flex items-center gap-2.5 min-w-0">
        <!-- 品牌标识：cfg/base.json 配置 ICON_NAME(2~4汉字或8位以下英文) 时仅显示名称，默认显示 透明SVG + 科能达 -->
        <div class="flex items-center justify-center h-7 gap-2 pr-3 border-r border-[#cfc5b0] select-none shrink-0">
          <div v-if="!isBaseConfigLoaded" class="w-[82px] h-[26px] shrink-0" />
          <span
            v-else-if="configuredIconName"
            class="inline-flex items-center justify-center h-[22px] text-[#d81e06] font-bold tracking-wide text-[17px] leading-none whitespace-nowrap"
          >
            {{ configuredIconName }}
          </span>
          <template v-else>
            <div class="inline-flex items-center justify-center w-[26px] h-[26px] shrink-0">
              <BrandLogoIcon class="w-full h-full block" />
            </div>
            <span class="inline-flex items-center justify-center h-[22px] text-[#d81e06] font-bold tracking-wide text-[17px] leading-none">
              科能达
            </span>
          </template>
        </div>

        <!-- SCADA 主下拉菜单群：功能、配置、应用、视图 (删除英文后缀) -->
        <nav class="flex items-center gap-1 text-[15px] font-medium shrink-0 tracking-wide text-slate-800">
          <!-- 功能 -->
          <div class="relative scada-top-menu-item">
            <button
              @click.stop="toggleTopMenu('func')"
              class="px-3 py-1.5 rounded hover:bg-[#e4dcce] text-slate-800 font-medium transition-colors cursor-pointer tracking-wide text-[15px]"
              :class="{ 'bg-[#e4dcce] text-sky-700': activeTopMenu === 'func' }"
            >
              功能
            </button>
            <div
              v-if="activeTopMenu === 'func'"
              class="absolute left-0 top-full mt-1 w-56 bg-[#f2eee3] border border-[#cfc5b0] rounded-lg shadow-xl py-1 z-50 text-[14px] text-slate-800 divide-y divide-[#ded5bf] tracking-wide"
            >
              <div class="py-1">
                <button
                  @click="handlePrevScreen(); closeTopMenus();"
                  class="w-full px-3.5 py-2 text-left hover:bg-[#e4dcce] hover:text-sky-700 flex items-center justify-between cursor-pointer"
                >
                  <span>切换上一画面</span>
                  <span class="text-xs text-slate-400 font-mono">Alt+←</span>
                </button>
                <button
                  @click="handleNextScreen(); closeTopMenus();"
                  class="w-full px-3.5 py-2 text-left hover:bg-[#e4dcce] hover:text-sky-700 flex items-center justify-between cursor-pointer"
                >
                  <span>切换下一画面</span>
                  <span class="text-xs text-slate-400 font-mono">Alt+→</span>
                </button>
                <button
                  @click="handleHomeScreen(); closeTopMenus();"
                  class="w-full px-3.5 py-2 text-left hover:bg-[#e4dcce] hover:text-sky-700 flex items-center justify-between cursor-pointer"
                >
                  <span>返回主索引画面</span>
                  <span class="text-xs text-slate-400 font-mono">Home</span>
                </button>
              </div>
              <div class="py-1">
                <button
                  @click="handleReloadCurrentScreen(); closeTopMenus();"
                  class="w-full px-3.5 py-2 text-left hover:bg-[#e4dcce] hover:text-sky-700 flex items-center justify-between cursor-pointer"
                >
                  <span>重新加载当前画面</span>
                  <span class="text-xs text-slate-400 font-mono">F5</span>
                </button>
              </div>
              <div class="py-1">
                <button
                  @click="handleExitPreview(); closeTopMenus();"
                  class="w-full px-3.5 py-2 text-left hover:bg-rose-50 text-rose-600 flex items-center justify-between cursor-pointer"
                >
                  <span>退出监控运行</span>
                </button>
              </div>
            </div>
          </div>

          <!-- 配置 -->
          <div class="relative scada-top-menu-item">
            <button
              @click.stop="toggleTopMenu('config')"
              class="px-3 py-1.5 rounded hover:bg-[#e4dcce] text-slate-800 font-medium transition-colors cursor-pointer tracking-wide text-[15px]"
              :class="{ 'bg-[#e4dcce] text-sky-700': activeTopMenu === 'config' }"
            >
              配置
            </button>
            <div
              v-if="activeTopMenu === 'config'"
              class="absolute left-0 top-full mt-1 w-56 bg-[#f2eee3] border border-[#cfc5b0] rounded-lg shadow-xl py-1 z-50 text-[14px] text-slate-800 divide-y divide-[#ded5bf] tracking-wide"
            >
              <div class="py-1">
                <button
                  @click="scaleMode = 'fit'; userZoomFactor = 1; closeTopMenus();"
                  class="w-full px-3.5 py-2 text-left hover:bg-[#e4dcce] hover:text-sky-700 flex items-center justify-between cursor-pointer"
                >
                  <span>画面自动适应</span>
                  <span v-if="scaleMode === 'fit'" class="text-sky-600 font-medium">✓</span>
                </button>
                <button
                  @click="scaleMode = 'original'; userZoomFactor = 1; closeTopMenus();"
                  class="w-full px-3.5 py-2 text-left hover:bg-[#e4dcce] hover:text-sky-700 flex items-center justify-between cursor-pointer"
                >
                  <span>原始比例 1:1</span>
                  <span v-if="scaleMode === 'original'" class="text-sky-600 font-medium">✓</span>
                </button>
              </div>
              <div class="py-1">
                <button
                  @click="toggleInterlock(); closeTopMenus();"
                  class="w-full px-3.5 py-2 text-left hover:bg-[#e4dcce] hover:text-sky-700 flex items-center justify-between cursor-pointer"
                >
                  <span>五防主机 ({{ interlockStatus }})</span>
                </button>
                <button
                  @click="handleToggleSound(); closeTopMenus();"
                  class="w-full px-3.5 py-2 text-left hover:bg-[#e4dcce] hover:text-sky-700 flex items-center justify-between cursor-pointer"
                >
                  <span>声音告警 ({{ isMuted ? '已静音' : '开启' }})</span>
                </button>
              </div>
            </div>
          </div>

          <!-- 应用 -->
          <div class="relative scada-top-menu-item">
            <button
              @click.stop="toggleTopMenu('app')"
              class="px-3 py-1.5 rounded hover:bg-[#e4dcce] text-slate-800 font-medium transition-colors cursor-pointer tracking-wide text-[15px]"
              :class="{ 'bg-[#e4dcce] text-sky-700': activeTopMenu === 'app' }"
            >
              应用
            </button>
            <div
              v-if="activeTopMenu === 'app'"
              class="absolute left-0 top-full mt-1 w-56 bg-[#f2eee3] border border-[#cfc5b0] rounded-lg shadow-xl py-1 z-50 text-[14px] text-slate-800 divide-y divide-[#ded5bf] tracking-wide"
            >
              <div class="py-1">
                <button
                  @click="handleHomeScreen(); closeTopMenus();"
                  class="w-full px-3.5 py-2 text-left hover:bg-[#e4dcce] hover:text-sky-700 flex items-center gap-2.5 cursor-pointer font-medium text-sky-800"
                >
                  <Zap class="w-4.5 h-4.5 text-amber-500" />
                  <span>实时监控主接线</span>
                </button>
                <button
                  @click="handleOpenAlarm(); closeTopMenus();"
                  class="w-full px-3.5 py-2 text-left hover:bg-[#e4dcce] hover:text-sky-700 flex items-center gap-2.5 cursor-pointer"
                >
                  <Bell class="w-4.5 h-4.5 text-rose-500" />
                  <span>全站告警窗 (独立可拖)</span>
                </button>
              </div>
            </div>
          </div>

          <!-- 视图 -->
          <div class="relative scada-top-menu-item">
            <button
              @click.stop="toggleTopMenu('view')"
              class="px-3 py-1.5 rounded hover:bg-[#e4dcce] text-slate-800 font-medium transition-colors cursor-pointer tracking-wide text-[15px]"
              :class="{ 'bg-[#e4dcce] text-sky-700': activeTopMenu === 'view' }"
            >
              视图
            </button>
            <div
              v-if="activeTopMenu === 'view'"
              class="absolute left-0 top-full mt-1 w-56 bg-[#f2eee3] border border-[#cfc5b0] rounded-lg shadow-xl py-1 z-50 text-[14px] text-slate-800 divide-y divide-[#ded5bf] tracking-wide"
            >
              <div class="py-1">
                <button
                  @click="isTreeCollapsed = !isTreeCollapsed; closeTopMenus();"
                  class="w-full px-3.5 py-2 text-left hover:bg-[#e4dcce] hover:text-sky-700 flex items-center justify-between cursor-pointer"
                >
                  <span>画面目录树</span>
                  <span class="text-sky-600 font-medium">{{ !isTreeCollapsed ? '显示' : '隐藏' }}</span>
                </button>
                <button
                  @click="scaleMode = 'fit'; closeTopMenus();"
                  class="w-full px-3.5 py-2 text-left hover:bg-[#e4dcce] hover:text-sky-700 flex items-center justify-between cursor-pointer"
                >
                  <span>自动适应画布</span>
                </button>
              </div>
            </div>
          </div>
        </nav>

        <div class="h-4 w-[1px] bg-[#cfc5b0] mx-1 shrink-0" />

        <!-- 快捷小工具单图标按钮组 (无卡片包裹，纯净单图标) -->
        <div class="flex items-center gap-1 shrink-0">
          <!-- 目录折叠/展开 -->
          <button
            @click="isTreeCollapsed = !isTreeCollapsed"
            class="p-1.5 rounded hover:bg-[#e4dcce] text-slate-600 hover:text-slate-900 transition-colors cursor-pointer"
            :title="isTreeCollapsed ? '展开左侧目录' : '收起左侧目录'"
          >
            <component :is="isTreeCollapsed ? PanelLeftOpen : PanelLeftClose" class="w-4.5 h-4.5 text-slate-700" />
          </button>

          <!-- 主索引画面 (Home) -->
          <button
            @click="handleHomeScreen"
            class="p-1.5 rounded hover:bg-[#e4dcce] text-slate-600 hover:text-sky-700 transition-colors cursor-pointer"
            title="返回主索引画面 (Home)"
          >
            <Home class="w-4.5 h-4.5 text-sky-600" />
          </button>

          <!-- 上一画面 (<) -->
          <button
            @click="handlePrevScreen"
            class="p-1.5 rounded hover:bg-[#e4dcce] text-slate-600 hover:text-sky-700 transition-colors cursor-pointer"
            title="上一画面"
          >
            <ChevronLeft class="w-4.5 h-4.5" />
          </button>

          <!-- 下一画面 (>) -->
          <button
            @click="handleNextScreen"
            class="p-1.5 rounded hover:bg-[#e4dcce] text-slate-600 hover:text-sky-700 transition-colors cursor-pointer"
            title="下一画面"
          >
            <ChevronRight class="w-4.5 h-4.5" />
          </button>

          <!-- 放大 (+) -->
          <button
            @click="handleZoomIn"
            class="p-1.5 rounded hover:bg-[#e4dcce] text-slate-600 hover:text-sky-700 transition-colors cursor-pointer"
            title="放大接线图 (+)"
          >
            <ZoomIn class="w-4.5 h-4.5" />
          </button>

          <!-- 恢复 (恢复视图大小并居中) -->
          <button
            @click="handleResetZoom"
            class="p-1.5 rounded hover:bg-[#e4dcce] text-slate-600 hover:text-sky-700 transition-colors cursor-pointer"
            title="恢复视图大小并居中"
          >
            <svg
              width="24"
              height="24"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="square"
              stroke-linejoin="miter"
            >
              <path d="M5 10H10V5" />
              <path d="M14 5V10H19" />
              <path d="M5 14H10V19" />
              <path d="M14 19V14H19" />
            </svg>
          </button>

          <!-- 缩小 (-) -->
          <button
            @click="handleZoomOut"
            class="p-1.5 rounded hover:bg-[#e4dcce] text-slate-600 hover:text-sky-700 transition-colors cursor-pointer"
            title="缩小接线图 (-)"
          >
            <ZoomOut class="w-4.5 h-4.5" />
          </button>

          <!-- 重新加载当前画面 -->
          <button
            @click="handleReloadCurrentScreen"
            class="p-1.5 rounded hover:bg-[#e4dcce] text-slate-600 hover:text-sky-700 transition-colors cursor-pointer"
            title="重新加载当前画面"
          >
            <RefreshCw class="w-4.5 h-4.5 text-sky-600" :class="{ 'animate-spin': isTriggeringScada }" />
          </button>
        </div>
      </div>

      <!-- Center: 当前工况状态 (与周边文字保持相同大小 text-[14px]，无卡片包裹) -->
      <div class="hidden lg:flex items-center gap-3.5 text-[14px] text-slate-700 select-none tracking-wide font-normal">
        <!-- 实时态标志 -->
        <div class="flex items-center gap-1.5">
          <span class="w-2.5 h-2.5 rounded-full bg-emerald-500 inline-block shrink-0" />
          <span>当前状态: <span class="text-slate-800 font-medium">实时态</span></span>
        </div>
        <span class="text-slate-300">|</span>
        <!-- 五防主机状态标志 (支持点击投入/退出) -->
        <button
          @click="toggleInterlock"
          class="flex items-center gap-1 hover:text-sky-700 cursor-pointer transition-colors text-[14px]"
          title="点击切换五防主机投入/退出状态"
        >
          <span>五防主机: <span class="font-medium" :class="interlockStatus === '投入' ? 'text-amber-600' : 'text-slate-800'">{{ interlockStatus }}</span></span>
        </button>
      </div>

      <!-- Right: 电站名称 -->
      <div class="flex items-center gap-2 shrink-0">
        <!-- 电站/大屏名称标牌 (无卡片包裹，纯净文本) -->
        <div class="text-slate-800 font-medium text-[14px] tracking-wide truncate max-w-[200px] px-1">
          {{ effectiveScreen.name || '监控运行' }}
        </div>
      </div>
    </header>

    <!-- ===================================================================== -->
    <!-- 2. 中间主体：左侧画面目录树 + 中央电气主接线画布 (Workspace)            -->
    <!-- ===================================================================== -->
    <div class="flex-1 flex overflow-hidden relative">
      <!-- 2.1 左侧画面目录导航栏 (非白背景，与顶栏相同背景色，极简非卡片行) -->
      <aside
        v-if="!isTreeCollapsed"
        class="w-60 bg-[#ebe4d4] border-r border-[#cfc5b0] flex flex-col shrink-0 text-slate-800 z-20 select-none tracking-wide"
      >
        <!-- 侧栏顶标 -->
        <div class="px-3.5 py-2.5 border-b border-[#cfc5b0] flex items-center justify-between bg-[#ebe4d4]">
          <div class="flex items-center gap-2 text-[14px] font-medium text-slate-800">
            <FolderTree class="w-4.5 h-4.5 text-sky-600" />
            <span>画面列表 ({{ screens.length }})</span>
          </div>
          <button
            @click="isTreeCollapsed = true"
            class="p-1 rounded hover:bg-[#e4dcce] text-slate-500 hover:text-slate-800 transition-colors cursor-pointer"
            title="收起目录"
          >
            <PanelLeftClose class="w-4 h-4" />
          </button>
        </div>

        <!-- 画面列表 (极简纯净单行，支持上下顺序微调，无卡片，字号一致) -->
        <div class="flex-1 overflow-y-auto py-1 text-[14px]" style="scrollbar-gutter: stable;">
          <div
            v-for="(s, index) in screens"
            :key="s.id"
            @click="emit('switch:screen', s.name || s.id)"
            class="px-3 py-2 cursor-pointer transition-colors flex items-center justify-between text-[14px] border-b border-[#ded5bf] group"
            :class="s.id === activeScreenId 
              ? 'bg-[#e4dcce] text-sky-800 font-medium border-l-3 border-sky-600' 
              : 'text-slate-800 hover:bg-[#e4dcce] font-normal border-l-3 border-transparent'"
          >
            <div class="truncate min-w-0 mr-1.5">
              <span class="truncate text-[14px]">{{ s.name }}</span>
            </div>

            <div class="flex items-center gap-1 shrink-0">
              <!-- 顺序控制：上移 / 下移按钮 (悬浮时呈现，简洁轻量，点击即自动持久化到 cfg/base.json) -->
              <div class="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 transition-opacity">
                <button
                  v-if="index > 0"
                  @click.stop="handleMoveScreen(index, index - 1)"
                  class="p-0.5 rounded hover:bg-[#d5ccba] text-slate-500 hover:text-sky-700 transition-colors cursor-pointer"
                  title="上移此画面"
                >
                  <ChevronUp class="w-3.5 h-3.5 stroke-[2.5]" />
                </button>
                <button
                  v-if="index < screens.length - 1"
                  @click.stop="handleMoveScreen(index, index + 1)"
                  class="p-0.5 rounded hover:bg-[#d5ccba] text-slate-500 hover:text-sky-700 transition-colors cursor-pointer"
                  title="下移此画面"
                >
                  <ChevronDown class="w-3.5 h-3.5 stroke-[2.5]" />
                </button>
              </div>

              <span
                v-if="s.id === activeScreenId"
                class="w-2 h-2 rounded-full bg-sky-600 shrink-0 ml-0.5"
              />
            </div>
          </div>
        </div>
      </aside>

      <!-- 2.2 中央电气主接线工作画布 (Canvas Viewport) -->
      <!-- 留白部分直接继续用背景色填充，绝不拉伸失真，裁剪放大到适屏尺寸，左右居中，上对齐，支持快捷键缩放与平移 -->
      <main
        ref="mainViewportRef"
        class="flex-1 relative overflow-hidden select-none flex flex-col items-start justify-start p-2 transition-colors canvas-bg-target"
        :class="{
          'cursor-grab': (isSpacePressed || isCtrlPressed) && !isPanning,
          'cursor-grabbing': isPanning
        }"
        :style="{
          backgroundColor: effectiveScreen.backgroundColor || '#080f1e'
        }"
        @wheel="handleViewportWheel"
        @mousedown="handleViewportMouseDown"
        @mousemove="handleViewportMouseMove"
        @mouseup="handleViewportMouseUp"
        @mouseleave="handleViewportMouseLeave"
      >
        <!-- 外层定寸包裹容器：横向居中取整到精确整数物理像素，内部与图形编辑界面同步采用统一 2D 仿射变换矩阵，确保短小线条在预览态与编辑态拥有完全一致的像素网格对齐与清晰度 -->
        <div
          class="relative shrink-0"
          :style="{
            marginLeft: `${scaledStageLeftMargin}px`,
            width: `${scaledStageWidth}px`,
            height: `${Math.round(contentBoundingBox.height * fitScale)}px`
          }"
        >
          <!-- 统一 2D 仿射变换矩阵缩放层（同步 CanvasEditor 渲染管线，消除 Blink CSS zoom 对短小线段边界的量化发虚与粗细不均） -->
          <div
            class="absolute top-0 left-0 origin-top-left transition-none"
            :style="{
              width: `${contentBoundingBox.width}px`,
              height: `${contentBoundingBox.height}px`,
              transform: (panOffset.x !== 0 || panOffset.y !== 0 || effectivePreviewScale !== 1)
                ? `translate(${Math.round(panOffset.x)}px, ${Math.round(panOffset.y)}px) scale(${effectivePreviewScale})`
                : undefined,
              transformOrigin: '0 0',
              backgroundColor: effectiveScreen.backgroundColor || '#080f1e',
              backgroundImage: effectiveScreen.backgroundImage ? `url(${effectiveScreen.backgroundImage})` : undefined,
              backgroundSize: 'cover',
              backgroundPosition: 'center'
            }"
          >
            <!-- 逐图元精准渲染 (按 contentBoundingBox.minX, minY 平移对齐，reloadKey 变更时整层彻底卸载重建所有图元) -->
            <div :key="effectiveReloadKey" class="absolute inset-0">
              <div
                v-for="comp in effectiveComponents"
                :key="`${effectiveReloadKey}-${comp.id}`"
                class="absolute scada-comp-item select-none"
                :class="{
                  'opacity-0 pointer-events-none': comp.visible === false,
                  'cursor-pointer': !isCtrlPressed && comp.data?.action && comp.data.action.type !== 'none',
                  'cursor-grab': isCtrlPressed && !isPanning,
                  'cursor-grabbing': isPanning,
                  'scada-yx-flashing': isCompFlashing(comp)
                }"
                :style="{
                  left: `${(Number.isFinite(Number(comp.x)) ? Number(comp.x) : 0) - contentBoundingBox.minX}px`,
                  top: `${(Number.isFinite(Number(comp.y)) ? Number(comp.y) : 0) - contentBoundingBox.minY}px`,
                  width: `${Math.max(1, Number.isFinite(Number(comp.width)) ? Number(comp.width) : 10)}px`,
                  height: `${Math.max(1, Number.isFinite(Number(comp.height)) ? Number(comp.height) : 10)}px`,
                  transform: comp.rotation ? `rotate(${comp.rotation}deg)` : undefined,
                  transformOrigin: 'center center',
                  zIndex: comp.zIndex || 1
                }"
                @mousedown="handleCompMouseDown($event)"
                @click="handleCompClick($event, comp)"
                @mouseenter="handleCompMouseEnter($event, comp)"
                @mousemove="handleCompMouseMove($event, comp)"
                @mouseleave="handleCompMouseLeave"
                @contextmenu.stop="handlePreviewContextMenu($event, comp)"
              >
                <WidgetRenderer
                  :component="comp"
                  :datasets="datasets"
                  :preview-mode="true"
                  :canvas-scale="effectivePreviewScale"
                  :preview-zoom="1"
                  :origin-x="(Number.isFinite(Number(comp.x)) ? Number(comp.x) : 0) - contentBoundingBox.minX"
                  :origin-y="(Number.isFinite(Number(comp.y)) ? Number(comp.y) : 0) - contentBoundingBox.minY"
                  @jump:screen="emit('switch:screen', $event)"
                />
              </div>
            </div>
          </div>
        </div>

        <!-- 悬浮测点浮标 (极简工业提示：无卡片包裹、无蓝色边框、字号放大清晰直观) -->
        <div
          v-if="hoverTooltip && hoverTooltip.visible"
          class="fixed z-50 pointer-events-none px-2 py-0.5 rounded bg-black/80 flex items-center gap-2 text-sm font-sans whitespace-nowrap select-none drop-shadow-md"
          :style="{
            left: `${Math.round(hoverTooltip.x)}px`,
            top: `${Math.round(hoverTooltip.y)}px`
          }"
        >
          <span
            v-if="hoverTooltip.pointType"
            class="text-[13px] font-mono font-bold shrink-0"
            :class="{
              'text-cyan-300': hoverTooltip.pointType === 'YC',
              'text-emerald-300': hoverTooltip.pointType === 'YX',
              'text-amber-300': hoverTooltip.pointType === 'YT',
              'text-purple-300': hoverTooltip.pointType === 'YK',
              'text-sky-300': hoverTooltip.pointType === 'DD'
            }"
          >
            [{{ hoverTooltip.pointType }}]
          </span>
          <span class="text-slate-100 font-sans text-sm font-medium tracking-wide">
            {{ hoverTooltip.hierarchyText }}
          </span>
        </div>

        <!-- 右键操作菜单 (凝思工控米白风格，纯黑清晰字体与天蓝高亮) -->
        <div
          v-if="contextMenu.visible"
          @mousedown.stop
          @click.stop
          @contextmenu.stop.prevent
          class="scada-context-menu fixed z-50 bg-[#f2eee3] border-2 border-[#8c826d] rounded-md shadow-[0_8px_30px_rgba(0,0,0,0.35)] p-1.5 w-72 max-h-[calc(100vh-20px)] overflow-y-auto text-[13px] divide-y divide-[#cfc5b0] text-black"
          :style="{
            left: `${Math.round(contextMenu.x)}px`,
            top: `${Math.round(contextMenu.y)}px`
          }"
        >

          <!-- 遥测/遥控/遥调功能区 (只有确实关联的测点才显示对应项) -->
          <div v-if="contextMenu.isTelemetry || contextMenu.hasControl || contextMenu.hasRegulation" class="py-1 space-y-0.5">
            <!-- 遥测组件实时曲线 -->
            <button
              v-if="contextMenu.isTelemetry"
              @click="openRealtimeCurve(contextMenu.targetComponent)"
              class="w-full text-left px-2.5 py-1.5 rounded text-black hover:bg-sky-700 hover:text-white cursor-pointer flex items-center gap-2 group transition-colors"
            >
              <TrendingUp class="w-4 h-4 text-sky-700 group-hover:text-white stroke-[2]" />
              <span class="font-medium text-[13px]">实时曲线</span>
            </button>

            <!-- 遥测组件历史曲线 (按天查看：今日/昨日/自选日期) -->
            <button
              v-if="contextMenu.isTelemetry"
              @click="openHistoryCurve(contextMenu.targetComponent)"
              class="w-full text-left px-2.5 py-1.5 rounded text-black hover:bg-sky-700 hover:text-white cursor-pointer flex items-center gap-2 group transition-colors"
            >
              <LineChart class="w-4 h-4 text-indigo-700 group-hover:text-white stroke-[2]" />
              <span class="font-medium text-[13px]">历史曲线</span>
            </button>

            <!-- 执行遥控 (YK) - 严格仅在组件关联了遥控时出现 -->
            <button
              v-if="contextMenu.hasControl"
              @click="executeContextMenuControl('control')"
              class="w-full text-left px-2.5 py-1.5 rounded text-amber-900 hover:bg-sky-700 hover:text-white cursor-pointer flex items-center gap-2 group transition-colors"
            >
              <Radio class="w-4 h-4 text-amber-700 group-hover:text-white stroke-[2]" />
              <span class="font-medium text-[13px]">执行工业遥控 (YK)</span>
            </button>

            <!-- 执行遥调 (YT) - 严格仅在组件关联了遥调时出现 -->
            <button
              v-if="contextMenu.hasRegulation"
              @click="executeContextMenuControl('regulation')"
              class="w-full text-left px-2.5 py-1.5 rounded text-sky-900 hover:bg-sky-700 hover:text-white cursor-pointer flex items-center gap-2 group transition-colors"
            >
              <SlidersHorizontal class="w-4 h-4 text-sky-700 group-hover:text-white stroke-[2]" />
              <span class="font-medium text-[13px]">执行工业遥调 (YT)</span>
            </button>
          </div>

          <!-- 变位清闪功能区 (画面清闪 / 全部清闪) -->
          <div class="py-1 space-y-0.5">
            <!-- 画面清闪 -->
            <button
              @click="handleClearScreenFlash"
              class="w-full text-left px-2.5 py-1.5 rounded text-black hover:bg-sky-700 hover:text-white cursor-pointer flex items-center gap-2 group transition-colors"
            >
              <Sparkles class="w-4 h-4 text-amber-600 group-hover:text-white stroke-[2]" />
              <span class="font-medium text-[13px]">画面清闪</span>
            </button>

            <!-- 全部清闪 -->
            <button
              @click="handleClearAllFlash"
              class="w-full text-left px-2.5 py-1.5 rounded text-black hover:bg-sky-700 hover:text-white cursor-pointer flex items-center gap-2 group transition-colors"
            >
              <RefreshCw class="w-4 h-4 text-amber-600 group-hover:text-white stroke-[2]" />
              <span class="font-medium text-[13px]">全部清闪</span>
            </button>
          </div>

          <!-- 退出监控直接跳转编辑界面 -->
          <div class="pt-1">
            <button
              @click.stop="closeContextMenu(); handleExitToEditor();"
              class="w-full text-left px-2.5 py-1.5 rounded text-rose-800 hover:bg-rose-700 hover:text-white cursor-pointer flex items-center gap-2 group transition-colors"
            >
              <Edit3 class="w-4 h-4 text-rose-700 group-hover:text-white stroke-[2]" />
              <span class="font-medium text-[13px]">退出监控 / 跳转编辑界面</span>
            </button>
          </div>
        </div>
      </main>
    </div>

    <!-- ===================================================================== -->
    <!-- 3. GE-SCADA 底部功能菜单栏 (白色主题，按用户要求一切功能按钮简洁显示)  -->
    <!-- ===================================================================== -->
    <footer 
      v-if="!isEmbedded" 
      class="bg-[#ebe4d4] border-t border-[#cfc5b0] flex flex-col shrink-0 select-none z-40 font-sans relative shadow-xs text-slate-800"
    >
      <!-- 3.1 简洁底部主控制与状态菜单栏 (护眼暖白/米白背景，字号放大更清晰) -->
      <div class="h-9 px-3 flex items-center justify-between text-[13px] bg-[#ebe4d4] tracking-wide">
        <!-- 左侧：基础功能按钮群 (简洁显示) -->
        <div class="flex items-center gap-1.5">
          <!-- 1. 一次主接线 -->
          <button
            @click="scaleMode = 'fill'"
            class="px-3 py-1.5 rounded-md text-[13px] font-bold transition-colors flex items-center gap-2 cursor-pointer bg-sky-50 border border-sky-300 text-sky-800 shadow-2xs"
            title="一次电气主接线图 (当前画面)"
          >
            <Zap class="w-4 h-4 text-sky-600" />
            <span>主接线图</span>
          </button>

          <!-- 2. 全站告警 (含未确认数量角标) -->
          <button
            @click="handleOpenAlarm"
            class="px-3 py-1.5 rounded-md text-[13px] font-bold text-slate-800 hover:text-sky-700 hover:bg-[#e4dcce] border border-[#cfc5b0] transition-colors flex items-center gap-2 cursor-pointer relative"
            title="查看全站 SOE 事件与实时告警窗"
          >
            <Bell class="w-4 h-4 text-rose-500" :class="{ 'animate-pulse': unconfirmedAlarmCount > 0 }" />
            <span>全站告警</span>
            <span
              v-if="unconfirmedAlarmCount > 0"
              class="px-1.5 py-0.2 rounded-full bg-rose-600 text-white text-[10px] font-mono font-bold leading-none animate-pulse"
            >
              {{ unconfirmedAlarmCount }}
            </span>
          </button>

          <!-- 3. 历史曲线 -->
          <button
            @click="emit('open:window', 'history-curve')"
            class="px-3 py-1.5 rounded-md text-[13px] font-bold text-slate-800 hover:text-sky-700 hover:bg-[#e4dcce] border border-[#cfc5b0] transition-colors flex items-center gap-2 cursor-pointer"
            title="查看历史时序趋势曲线"
          >
            <LineChart class="w-4 h-4 text-indigo-600" />
            <span>历史曲线</span>
          </button>

          <!-- 4. 历史告警 -->
          <button
            @click="emit('open:window', 'history-alarm')"
            class="px-3 py-1.5 rounded-md text-[13px] font-bold text-slate-800 hover:text-sky-700 hover:bg-[#e4dcce] border border-[#cfc5b0] transition-colors flex items-center gap-2 cursor-pointer"
            title="查看历史告警与 SOE 事件归档"
          >
            <History class="w-4 h-4 text-orange-500" />
            <span>历史告警</span>
          </button>

          <!-- 5. 报表 -->
          <button
            @click="emit('open:window', 'report-window')"
            class="px-3 py-1.5 rounded-md text-[13px] font-bold text-slate-800 hover:text-sky-700 hover:bg-[#e4dcce] border border-[#cfc5b0] transition-colors flex items-center gap-2 cursor-pointer"
            title="查看电量与运行综合报表"
          >
            <FileSpreadsheet class="w-4 h-4 text-emerald-600" />
            <span>报表</span>
          </button>

          <!-- 6. 画面切换快捷菜单 -->
          <div class="relative">
            <button
              @click="showScreenMenu = !showScreenMenu"
              class="px-3 py-1.5 rounded-md text-[13px] font-bold text-slate-800 hover:bg-[#e4dcce] border border-[#cfc5b0] transition-colors flex items-center gap-1.5 cursor-pointer"
              title="快速切换监控画面"
            >
              <Layout class="w-4 h-4 text-sky-600" />
              <span>画面切换</span>
              <ChevronDown class="w-3.5 h-3.5 text-slate-400" />
            </button>

            <!-- 画面切换悬浮列表 (暖白米白高质感) -->
            <div
              v-if="showScreenMenu"
              class="absolute left-0 bottom-full mb-2 w-64 bg-[#f2eee3] border border-[#cfc5b0] rounded-xl shadow-xl py-1.5 z-50 text-[13px] text-slate-800 divide-y divide-[#ded5bf] tracking-wide"
            >
              <div class="px-3.5 py-1.5 text-[11px] text-slate-500 font-bold font-mono uppercase flex items-center justify-between">
                <span>变电站大屏画面 ({{ screens.length }})</span>
                <button @click="showScreenMenu = false" class="text-slate-400 hover:text-slate-700">✕</button>
              </div>
              <div class="max-h-64 overflow-y-auto py-1">
                <button
                  v-for="s in screens"
                  :key="s.id"
                  @click="emit('switch:screen', s.name || s.id); showScreenMenu = false;"
                  class="w-full px-3.5 py-2 text-left hover:bg-[#e4dcce] hover:text-sky-700 flex items-center justify-between transition-colors cursor-pointer"
                  :class="{ 'bg-sky-50 text-sky-800 font-bold': s.id === activeScreenId }"
                >
                  <div class="flex items-center gap-2.5 truncate">
                    <Zap class="w-4 h-4 text-sky-600 shrink-0" />
                    <span class="truncate">{{ s.name }}</span>
                  </div>
                  <span v-if="s.id === activeScreenId" class="w-2 h-2 rounded-full bg-sky-500 shrink-0" />
                </button>
              </div>
            </div>
          </div>
        </div>

        <!-- 右侧：简洁状态与时钟 (与底栏规范一致) -->
        <div class="flex items-center gap-3.5 text-[13px]">
          <!-- 消音按钮 -->
          <button
            @click="handleToggleSound"
            class="flex items-center justify-center p-1 hover:bg-black/5 rounded cursor-pointer transition-colors"
            :class="isMuted ? 'text-sky-600' : 'text-sky-600'"
            :title="isMuted ? '警报音已消音 (点击开启)' : '警报音正常 (点击消音)'"
          >
            <component :is="isMuted ? VolumeX : Volume2" class="w-4.5 h-4.5 stroke-[2]" />
          </button>

          <!-- 全站告警状态指示：原版纯实心圆，稍微缩小 (w-7 h-7) -->
          <button
            @click="showAlarmModal = true"
            class="w-7 h-7 rounded-full cursor-pointer transition-transform hover:scale-105 active:scale-95 shrink-0 border-0 p-0 focus:outline-none shadow-xs"
            :class="unconfirmedAlarmCount > 0 ? 'scada-alarm-dot-blinking' : 'bg-emerald-500'"
            title="实时告警 (点击打开告警窗)"
          />

          <!-- 账号 (简化：就一个用户图标+用户名，无卡片底色) -->
          <button
            @click="showLoginModal = true"
            class="flex items-center gap-1.5 text-slate-800 hover:text-sky-700 font-mono transition-colors cursor-pointer text-[13px]"
            :title="isLoggedIn ? `当前账号: ${currentUser.name}` : '当前未登录 (点击登录)'"
          >
            <User class="w-4 h-4 text-slate-600 shrink-0 stroke-[1.8]" />
            <span>{{ isLoggedIn ? currentUser.name : '未登录' }}</span>
          </button>

          <!-- 安全天数 (图标/卡片/背景色全部删掉，只留纯文本) -->
          <span
            class="hidden md:inline text-slate-800 text-[13px] whitespace-nowrap"
            title="变电站连续安全运行天数"
          >
            安全运行{{ safetyDays }}天
          </span>

          <!-- 秒时钟 (卡片/图标删掉，只留下时间) -->
          <span class="font-mono text-[13px] text-slate-800 tracking-tight whitespace-nowrap" title="系统时间">
            {{ currentTimeSecondStr }}
          </span>
        </div>
      </div>
    </footer>

    <!-- ===================================================================== -->
    <!-- 4. 模态窗口与服务集成 (独立全站告警窗与认证)                       -->
    <!-- ===================================================================== -->
    <!-- 4.1 SOE 实时告警窗 (独立或嵌入式) -->
    <RealtimeAlarmModal
      v-if="showAlarmModal"
      :visible="showAlarmModal"
      @close="showAlarmModal = false"
    />

    <!-- 4.2 用户认证弹窗 -->
    <LoginModal
      v-if="showLoginModal"
      :notice="loginNotice"
      @close="showLoginModal = false; loginNotice = '';"
      @success="showLoginModal = false; loginNotice = '';"
    />

    <!-- 4.3 工业遥控操作弹窗 (YK) -->
    <ScadaTeleControlModal
      v-if="showTeleControlModal"
      :visible="showTeleControlModal"
      :initialDeviceId="controlDeviceId"
      :initialPointId="controlInitialPointId"
      :initialTargetVerificationPointId="controlInitialTargetVerificationPointId"
      @close="showTeleControlModal = false"
      @success="() => { showTeleControlModal = false; triggerImmediateRealtimePoll(); }"
    />

    <!-- 4.4 工业遥调操作弹窗 (YT) -->
    <ScadaTeleRegulationModal
      v-if="showTeleRegulationModal"
      :visible="showTeleRegulationModal"
      :initialDeviceId="controlDeviceId"
      :initialPointId="controlInitialPointId"
      :initialTargetVerificationPointId="controlInitialTargetVerificationPointId"
      @close="showTeleRegulationModal = false"
      @success="() => { showTeleRegulationModal = false; triggerImmediateRealtimePoll(); }"
    />

    <!-- 4.5 遥测组件实时曲线弹窗 (用户要求：黑底、大字体、1s一点、最新10min数据、支持启动暂停清空、简洁无冗余) -->
    <ScadaRealtimeCurveModal
      v-if="showRealtimeCurveModal && realtimeCurveTargetComp"
      :visible="showRealtimeCurveModal"
      :component="realtimeCurveTargetComp"
      :datasets="datasets"
      @close="showRealtimeCurveModal = false; realtimeCurveTargetComp = null;"
    />

    <!-- 4.6 遥测组件单点日历史曲线弹窗 (今日/昨日/自选某天，黑底高对比风格与实时曲线一致，打开拉取一次无轮询) -->
    <ScadaHistoryCurveModal
      v-if="showHistoryCurveModal && historyCurveTargetComp"
      :key="historyCurveTargetComp.id"
      :visible="showHistoryCurveModal"
      :component="historyCurveTargetComp"
      @close="showHistoryCurveModal = false; historyCurveTargetComp = null;"
    />
  </div>
</template>
