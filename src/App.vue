<script setup lang="ts">
import { ref, reactive, onMounted, onBeforeUnmount, computed, watch, nextTick } from 'vue';
import { 
  ScreenConfig, 
  ScreenComponent, 
  DatasetItem, 
  MultiScreenProjectSchema, 
  HistorySnapshot,
  ScreenItem,
  CustomSymbolDef
} from './types';
import { INITIAL_DATASETS, tickDataset, executeSimulatedTeleControl, executeSimulatedTeleRegulation } from './data/presetDatasets';
import { syncDatasetFastIndex, generateUniqueDuplicateName, resolveDataPointValue, scadaLiveTick } from './utils/scadaResolver';
import { PRESET_MULTI_SCREENS } from './data/presetMultiScreens';
import { PRESET_TEMPLATES } from './data/templates';
import { COMPONENT_DEFINITIONS } from './data/componentLibrary';
import { getCustomSymbols, addCustomSymbol, refreshCustomSymbolsFromDisk } from './utils/customSymbolStorage';
import Navbar from './components/Navbar.vue';
import ComponentPalette from './components/ComponentPalette.vue';
import LayerManager from './components/LayerManager.vue';
import CanvasEditor from './components/CanvasEditor.vue';
import PropertyInspector from './components/PropertyInspector.vue';
import ScreenManagerBar from './components/ScreenManagerBar.vue';
import CustomSymbolModal from './components/CustomSymbolModal.vue';
import SaveSymbolModal from './components/SaveSymbolModal.vue';
import DatasetManagerModal from './components/DatasetManagerModal.vue';
import DataAssociationModal from './components/DataAssociationModal.vue';
import BatchDataAssociationModal from './components/BatchDataAssociationModal.vue';
import ScadaTeleControlModal from './components/ScadaTeleControlModal.vue';
import ScadaTeleRegulationModal from './components/ScadaTeleRegulationModal.vue';
import ScadaBatchPointModal from './components/ScadaBatchPointModal.vue';
import DesktopPlatformModal from './components/DesktopPlatformModal.vue';
import PreviewScreen from './components/PreviewScreen.vue';
import RealtimeAlarmModal from './components/RealtimeAlarmModal.vue';
import { startBackgroundAlarmPolling } from './utils/realtimeAlarmStore';
import HistoryCurveModal from './components/HistoryCurveModal.vue';
import HistoryAlarmModal from './components/HistoryAlarmModal.vue';
import ReportManagerModal from './components/ReportManagerModal.vue';
import RealtimeDataModal from './components/RealtimeDataModal.vue';
import MdiWindow from './components/MdiWindow.vue';
import PrsBottomBar, { BottomWindowItem } from './components/PrsBottomBar.vue';
import LoginModal from './components/LoginModal.vue';
import DiskStorageModal from './components/DiskStorageModal.vue';
import SystemHealthModal from './components/SystemHealthModal.vue';
import PrinterSelectModal from './components/PrinterSelectModal.vue';
import { windowClose, safeConfirm } from './utils/platform';
import { 
  loadScreensFromDisk, 
  saveScreenToDisk, 
  renameScreenOnDisk,
  notifyScreensUpdatedOnDisk,
  deleteScreenFromDisk, 
  getDiskStorageConfig,
  getIndexScreen,
  setIndexScreen,
  saveScreensToLocalCache
} from './utils/screenFileService';
import { fetchAllDatasetsFromDisk } from './utils/datasetFileService';
import { 
  loadLocalScadaConfigFile, 
  invalidateAssociatedPointsCache, 
  globalUnconfirmedAlarmCount, 
  syncRealtimeAlarms,
  SCADA_ALARM_BROADCAST_CHANNEL,
  markExternalAlarmHeartbeat,
  hasRecentExternalAlarmHeartbeat,
  applyLocalSyncRealtimeAck,
  fetchScadaConfig,
  convertFacilitiesToDatasets,
  scadaFacilities,
  rawYcValues,
  rawYxValues
} from './utils/scadaClient';
import { fetchBaseConfig, computeSafetyDays, scheduleMidnightTask, saveScreenOrder, applyScreenOrder, reconcileScreenOrder } from './utils/cfgFileService';
import { currentUser, canEditCanvas, isLoggedIn, isAuthReady, ensureElectronAuthSynced, logoutUser, canAccessModule, applyExternalUserSync } from './utils/auth';
import { 
  Sparkles, 
  Layers, 
  Box, 
  Zap, 
  HardDrive,
  PenTool,
  TrendingUp,
  ShieldAlert,
  LineChart,
  History,
  FileSpreadsheet,
  Network,
  Lightbulb,
  Sliders,
  Tv,
  Activity,
  Power,
  Bell
} from 'lucide-vue-next';

// ---------------- 深瑞 (Shenrui) SCADA 独立子模块窗口与总管底栏进程检测 ----------------
// 在凝思系统 Electron 模式下，底栏是唯一常驻的总管进程；每个子模块拥有独立原生线程窗口
const urlParams = typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : null;
const standaloneModuleId = ref<string | null>(urlParams?.get('module') || null);
const isDaemonBarOnly = computed(() => urlParams?.get('mode') === 'daemon-bar');
const isStartMenuOnly = computed(() => urlParams?.get('mode') === 'start-menu');
const isUserMenuOnly = computed(() => urlParams?.get('mode') === 'user-menu');

const bootModeParam = urlParams?.get('mode') || '';
const bootModuleParam = urlParams?.get('module') || '';
const isMinimalBootProcess =
  bootModeParam === 'daemon-bar' ||
  bootModeParam === 'start-menu' ||
  bootModeParam === 'user-menu' ||
  bootModuleParam === 'alarm-window' ||
  bootModuleParam === 'history-curve' ||
  bootModuleParam === 'history-alarm' ||
  bootModuleParam === 'report-window' ||
  bootModuleParam === 'realtime-data' ||
  bootModuleParam === 'health-monitor';

// 1. Initial State: Load Multi-Screen Electrical Project (快速本地缓存引导与主索引初态加载，非画面进程跳过重型大屏序列化)
function getInitialBootstrapData(): { screens: ScreenItem[]; initialScreen: ScreenItem; indexId: string; indexName: string } {
  const isElectronEnv = typeof window !== 'undefined' && Boolean((window as any).electronAPI?.isElectron);
  if (isMinimalBootProcess || isElectronEnv) {
    const emptyScreen: ScreenItem = {
      id: 'default-screen',
      name: '监控运行',
      screen: { id: 'default-screen', name: '监控运行', width: 1920, height: 1080, backgroundColor: '#080f1e' },
      components: []
    };
    return { screens: [], initialScreen: emptyScreen, indexId: '', indexName: '' };
  }
  try {
    const cached = localStorage.getItem('ge_scada_screens_cache_v3');
    const cachedIndexId = localStorage.getItem('scada_index_screen_id') || 'screen-transformer-detail';
    const cachedIndexName = localStorage.getItem('scada_index_screen_name') || '#1主变压器及测控画面';
    if (cached) {
      const parsed = JSON.parse(cached);
      if (Array.isArray(parsed) && parsed.length > 0) {
        const target = parsed.find((s: ScreenItem) => 
          (cachedIndexId && s.id === cachedIndexId) || 
          (cachedIndexName && s.name.trim().toLowerCase() === cachedIndexName.trim().toLowerCase())
        ) || parsed.find((s: ScreenItem) => s.id === 'screen-transformer-detail') || parsed[0];
        return { screens: parsed, initialScreen: target, indexId: cachedIndexId, indexName: cachedIndexName };
      }
    }
  } catch {}

  const defaultIndex = PRESET_MULTI_SCREENS.find(s => s.name === '#1主变压器及测控画面' || s.id === 'screen-transformer-detail') || PRESET_MULTI_SCREENS[0];
  return { 
    screens: JSON.parse(JSON.stringify(PRESET_MULTI_SCREENS)), 
    initialScreen: JSON.parse(JSON.stringify(defaultIndex)), 
    indexId: defaultIndex.id, 
    indexName: defaultIndex.name 
  };
}

const bootstrapData = getInitialBootstrapData();
const screens = ref<ScreenItem[]>(bootstrapData.screens);
const activeScreenId = ref<string>(bootstrapData.initialScreen.id);

// Current active screen object & components ref
const currentScreenItem = computed(() => {
  return screens.value.find(s => s.id === activeScreenId.value) || screens.value[0];
});

const screen = ref<ScreenConfig>({
  ...bootstrapData.initialScreen.screen,
  updatedAt: new Date().toISOString()
});

const components = ref<ScreenComponent[]>(
  isMinimalBootProcess || bootModuleParam === 'monitor-screen'
    ? []
    : JSON.parse(JSON.stringify(bootstrapData.initialScreen.components))
);

// 实时监控运行大屏独立状态（启动时严格同步主索引大屏，杜绝一次系统图闪烁）
const monitorActiveScreenId = ref<string>(bootstrapData.initialScreen.id);
const monitorScreen = ref<ScreenConfig>({
  ...bootstrapData.initialScreen.screen,
  updatedAt: new Date().toISOString()
});
const monitorComponents = ref<ScreenComponent[]>(
  isMinimalBootProcess || bootModuleParam === 'graphic-editor'
    ? []
    : JSON.parse(JSON.stringify(bootstrapData.initialScreen.components))
);
const monitorReloadKey = ref<number>(0);
const isBootLoading = ref<boolean>(!isMinimalBootProcess);
const datasets = ref<DatasetItem[]>(isMinimalBootProcess ? [] : [...INITIAL_DATASETS]);
const selectedIds = ref<string[]>([]);
const zoom = ref<number>(0.62);
const isStreaming = ref<boolean>(true);
const leftSidebarTab = ref<'palette' | 'layers'>('palette');
const drawTool = ref<string>('select');
const activePlacementDef = ref<any>(null);
const activeShapeType = ref<string>('');

// Infinite Canvas & Snapping Controls
const showGrid = ref<boolean>(true);
const gridSize = ref<number>(40);
const snapToGrid = ref<boolean>(false);
const orthogonalLock = ref<boolean>(false);
const showRuler = ref<boolean>(false);
const canvasEditorRef = ref<any>(null);
const propertyInspectorRef = ref<any>(null);
const showPropertyInspector = ref<boolean>(false);

// Watch selectedIds: if selection is cleared, close property inspector.
// 单击组件仅选中，不弹出属性面板；必须右击 -> "查看/编辑属性面板" 才能弹出
watch(selectedIds, (newIds) => {
  if (!newIds || newIds.length === 0) {
    showPropertyInspector.value = false;
  }
});

// Modals
const showDatasetsModal = ref(false);
const showControlModal = ref(false);
const showRegulationModal = ref(false);
const controlInitialDeviceId = ref<string | undefined>(undefined);
const controlInitialPointId = ref<number | string | null>(null);
const controlInitialTargetVerificationPointId = ref<number | string | null>(null);
const showPreviewModal = ref(false); // Controlled via monitor-screen MdiWindow

const LOGIN_NOTICE_STORAGE_KEY = 'scada_pending_login_notice';
const pendingModuleAfterLogin = ref<string | null>(null);

const handleOpenLoginModal = async (noticeMsg: string = '') => {
  if (noticeMsg) {
    loginNotice.value = noticeMsg;
    try {
      localStorage.setItem(LOGIN_NOTICE_STORAGE_KEY, noticeMsg);
    } catch {}
  }
  if (typeof window !== 'undefined' && (window as any).electronAPI?.sendUserAction) {
    try {
      await (window as any).electronAPI.sendUserAction('open:login');
    } catch {}
  }
  if (!isDaemonBarOnly.value && !isStartMenuOnly.value && !isUserMenuOnly.value) {
    showLoginModal.value = true;
  }
};

const MODULE_TITLES: Record<string, string> = {
  'monitor-screen': '监控运行',
  'graphic-editor': '图形编辑',
  'realtime-data': '实时数据',
  'alarm-window': '全站告警',
  'history-alarm': '历史告警',
  'history-curve': '历史曲线',
  'report-window': '综合报表',
  'health-monitor': '系统健康'
};

onMounted(() => {
  // 菜单与底栏窗口立即设置米白底色并隐藏首屏加载盾，杜绝黑角与黑屏
  if (isStartMenuOnly.value || isUserMenuOnly.value || isDaemonBarOnly.value) {
    document.body.style.backgroundColor = '#f2eee3';
    document.documentElement.style.backgroundColor = '#f2eee3';
    const splash = document.getElementById('scada-boot-splash');
    if (splash) splash.style.display = 'none';
  }

  if (isDaemonBarOnly.value) {
    document.title = '总管进程';
  } else if (isStartMenuOnly.value) {
    document.title = '系统菜单';
  } else if (isUserMenuOnly.value) {
    document.title = '用户菜单';
  } else if (standaloneModuleId.value && MODULE_TITLES[standaloneModuleId.value]) {
    document.title = MODULE_TITLES[standaloneModuleId.value];
  }

  // 跨窗口同步登录用户信息（仅同步当前运行期主进程内存态，重启后默认未登录）
  void ensureElectronAuthSynced();
  if (typeof window !== 'undefined' && (window as any).electronAPI?.onUserUpdated) {
    (window as any).electronAPI.onUserUpdated((user: any) => {
      applyExternalUserSync(user);
    });
  }

  // 跨窗口广播用户操作 (切换用户 / 注销)
  if (typeof window !== 'undefined' && (window as any).electronAPI?.onUserAction) {
    (window as any).electronAPI.onUserAction((action: string) => {
      if (action === 'open:login') {
        if (!isDaemonBarOnly.value && !isStartMenuOnly.value && !isUserMenuOnly.value) {
          try {
            const pendingNotice = localStorage.getItem(LOGIN_NOTICE_STORAGE_KEY);
            if (pendingNotice) {
              loginNotice.value = pendingNotice;
              localStorage.removeItem(LOGIN_NOTICE_STORAGE_KEY);
            }
          } catch {}
          showLoginModal.value = true;
        }
      } else if (action === 'logout') {
        handleLogout();
      }
    });
  }

  // 通知 Electron 窗口前端首帧已上屏渲染就绪，立即呼出消除白屏
  nextTick(async () => {
    await ensureElectronAuthSynced();
    if (typeof window !== 'undefined' && (window as any).electronAPI?.notifyAppReady) {
      try {
        (window as any).electronAPI.notifyAppReady();
      } catch {}
    }
  });
});

// ---------------- GE-SCADA 多组态 MDI 独立窗口系统状态 ----------------
export interface MdiWindowItem {
  id: string;
  title: string;
  subtitle?: string;
  icon: any;
  isOpen: boolean;
  isMinimized: boolean;
  isMaximized: boolean;
  zIndex: number;
  x: number;
  y: number;
  width: number;
  height: number;
  minWidth?: number;
  minHeight?: number;
  headerTheme?: 'white' | 'dark';
}

const highestZIndex = ref(30);
const activeWindowId = ref<string>('monitor-screen');

const mdiWindows = ref<MdiWindowItem[]>([
  {
    id: 'graphic-editor',
    title: '图形编辑',
    subtitle: '',
    icon: PenTool,
    isOpen: isLoggedIn.value,
    isMinimized: false,
    isMaximized: true,
    zIndex: 10,
    x: 0,
    y: 0,
    width: 1200,
    height: 780,
    headerTheme: 'white'
  },
  {
    id: 'monitor-screen',
    title: '实时监控',
    subtitle: '',
    icon: Zap,
    isOpen: true,
    isMinimized: false,
    isMaximized: true,
    zIndex: 30,
    x: 0,
    y: 0,
    width: 1200,
    height: 780,
    headerTheme: 'white'
  },
  {
    id: 'alarm-window',
    title: '全站告警',
    subtitle: '',
    icon: ShieldAlert,
    isOpen: true,
    isMinimized: false,
    isMaximized: true,
    zIndex: 25,
    x: 0,
    y: 0,
    width: 1400,
    height: 860,
    headerTheme: 'white'
  },
  {
    id: 'history-curve',
    title: '历史曲线',
    subtitle: '',
    icon: LineChart,
    isOpen: false,
    isMinimized: false,
    isMaximized: true,
    zIndex: 36,
    x: 0,
    y: 0,
    width: 1400,
    height: 860,
    headerTheme: 'white'
  },
  {
    id: 'history-alarm',
    title: '历史告警',
    subtitle: '',
    icon: History,
    isOpen: false,
    isMinimized: false,
    isMaximized: true,
    zIndex: 37,
    x: 0,
    y: 0,
    width: 1400,
    height: 860,
    headerTheme: 'white'
  },
  {
    id: 'report-window',
    title: '报表',
    subtitle: '',
    icon: FileSpreadsheet,
    isOpen: false,
    isMinimized: false,
    isMaximized: true,
    zIndex: 38,
    x: 0,
    y: 0,
    width: 1400,
    height: 860,
    headerTheme: 'white'
  },
  {
    id: 'realtime-data',
    title: '实时数据',
    subtitle: '',
    icon: Activity,
    isOpen: false,
    isMinimized: false,
    isMaximized: true,
    zIndex: 39,
    x: 0,
    y: 0,
    width: 1450,
    height: 860,
    headerTheme: 'white'
  }
]);

const getWindow = (id: string): MdiWindowItem => {
  return mdiWindows.value.find(w => w.id === id) || mdiWindows.value[0];
};

// 以 graph/ 真实文件为准，结合 cfg/base.json 中的 SCREEN_ORDER 进行排序和自动纠偏
const applyReconciledGraphScreens = async (
  rawScreens: ScreenItem[],
  idxCfg?: { indexScreenName?: string; indexScreenId?: string },
  renamedHints?: Record<string, string>
): Promise<ScreenItem[]> => {
  let nextScreens: ScreenItem[] = [...(rawScreens || [])];
  try {
    const cfg = await fetchBaseConfig().catch(() => null);
    const reconciled = reconcileScreenOrder(nextScreens, cfg?.SCREEN_ORDER, renamedHints);
    nextScreens = reconciled.screens;
    if (reconciled.orderChanged) {
      await saveScreenOrder(reconciled.screenOrder);
    }
  } catch (err) {
    console.warn('[SCADA] 同步 cfg/base.json 画面顺序失败:', err);
  }
  screens.value = nextScreens;
  diskFileCount.value = nextScreens.length;
  saveScreensToLocalCache(nextScreens);
  if (idxCfg?.indexScreenId || idxCfg?.indexScreenName) {
    indexScreenId.value = idxCfg.indexScreenId || '';
    indexScreenName.value = idxCfg.indexScreenName || '';
    try {
      localStorage.setItem('scada_index_screen_id', indexScreenId.value);
      localStorage.setItem('scada_index_screen_name', indexScreenName.value);
    } catch {}
  }
  return nextScreens;
};

// 从 cfg/base.json 检索并重排画面顺序 (支持热更新与冷启动检索)
const reloadAndApplyScreenOrder = async () => {
  try {
    const cfg = await fetchBaseConfig();
    if (cfg && Array.isArray(cfg.SCREEN_ORDER)) {
      const reconciled = reconcileScreenOrder(screens.value, cfg.SCREEN_ORDER);
      screens.value = reconciled.screens;
      if (reconciled.orderChanged) {
        await saveScreenOrder(reconciled.screenOrder);
      }
    }
  } catch (err) {
    console.warn('[SCADA] 检索 cfg/base.json 画面顺序失败:', err);
  }
};

// 画面上下顺序调整并自动持久化到 cfg/base.json
const handleReorderScreens = async (newScreens: ScreenItem[]) => {
  screens.value = newScreens;
  const names = newScreens.map(s => s.name);
  await saveScreenOrder(names);
  showDiskNotification('已保存画面显示顺序至 cfg/base.json');
};

const openWindow = async (id: string) => {
  if (!canAccessModule(id)) {
    pendingModuleAfterLogin.value = id;
    await handleOpenLoginModal(`当前未登录，仅支持监控预览与实时告警，请先登录后再打开${MODULE_TITLES[id] || '该模块'}！`);
    return;
  }

  // 1. 在 Electron 凝思系统模式下，由主进程开辟独立的操作系统原生窗口 (深瑞架构：各子模块独立线程/进程窗口，在凝思系统应用面板显示原生任务标签)
  if (typeof window !== 'undefined' && (window as any).electronAPI?.openModule) {
    try {
      const res = await (window as any).electronAPI.openModule(id);
      if (res?.success) return;
    } catch (e) {
      console.warn('调用 Electron openModule 失败，降级为内置窗口展示:', e);
    }
  }

  // 2. 浏览器网页端模式回退：在工作区内展示模块窗口 (同时保持总管底栏清洁，不在底栏堆积模块标签)
  const win = mdiWindows.value.find(w => w.id === id);
  if (win) {
    win.isOpen = true;
    win.isMinimized = false;
    win.isMaximized = true; // 所有子模块打开时默认最大化！
    focusWindow(id);

    // 每次打开 图形编辑界面(graphic-editor) / 实时监控界面(monitor-screen) 就在此检索画面顺序并应用
    if (id === 'graphic-editor') {
      await reloadAndApplyScreenOrder();
    } else if (id === 'monitor-screen') {
      await reloadMonitorFromDiskInternal(undefined, false);
    }
  }
};

// 专用系统菜单项点击调度 (Electron 环境下打开独立模块原生窗口并自动收起菜单，Web 模式直接打开)
let lastStartMenuTriggerTime = 0;
const handleStartMenuItemClick = async (id: string) => {
  const now = Date.now();
  if (now - lastStartMenuTriggerTime < 250) return;
  lastStartMenuTriggerTime = now;

  if (!canAccessModule(id)) {
    if (typeof window !== 'undefined' && (window as any).electronAPI?.closeStartMenu) {
      try {
        await (window as any).electronAPI.closeStartMenu();
      } catch {}
    }
    pendingModuleAfterLogin.value = id;
    await handleOpenLoginModal(`当前未登录，仅支持监控预览与实时告警，请先登录后再打开${MODULE_TITLES[id] || '该模块'}！`);
    return;
  }

  if (typeof window !== 'undefined' && (window as any).electronAPI?.openModule) {
    try {
      await (window as any).electronAPI.closeStartMenu?.();
      await (window as any).electronAPI.openModule(id);
      return;
    } catch (e) {
      console.warn('打开模块失败:', e);
    }
  }
  openWindow(id);
};

// 专用用户菜单项点击调度 (Electron 环境下广播用户操作并自动收起菜单，Web 模式直接执行)
let lastUserMenuTriggerTime = 0;
const handleUserActionFromMenu = async (action: string) => {
  const now = Date.now();
  if (now - lastUserMenuTriggerTime < 250) return;
  lastUserMenuTriggerTime = now;

  if (typeof window !== 'undefined' && (window as any).electronAPI?.sendUserAction) {
    try {
      await (window as any).electronAPI.sendUserAction(action);
      await (window as any).electronAPI.closeUserMenu?.();
      await (window as any).electronAPI.closeStartMenu?.();
      return;
    } catch (e) {
      console.warn('发送用户操作失败:', e);
    }
  }
  if (action === 'open:login') {
    showLoginModal.value = true;
  } else if (action === 'logout') {
    handleLogout();
  }
};

const closeWindow = (id: string) => {
  const win = mdiWindows.value.find(w => w.id === id);
  if (win) {
    win.isOpen = false;
  }
};

const minimizeWindow = (id: string) => {
  const win = mdiWindows.value.find(w => w.id === id);
  if (win) {
    win.isMinimized = true;
  }
};

const maximizeWindow = (id: string) => {
  const win = mdiWindows.value.find(w => w.id === id);
  if (win) {
    win.isMaximized = true;
    focusWindow(id);
  }
};

const restoreWindow = (id: string) => {
  const win = mdiWindows.value.find(w => w.id === id);
  if (win) {
    win.isMaximized = false;
    focusWindow(id);
  }
};

const toggleWindow = (id: string) => {
  const win = mdiWindows.value.find(w => w.id === id);
  if (!win) return;
  if (!win.isOpen) {
    win.isOpen = true;
    win.isMinimized = false;
    focusWindow(id);
  } else if (win.isMinimized) {
    win.isMinimized = false;
    focusWindow(id);
  } else if (activeWindowId.value === id) {
    win.isMinimized = true;
  } else {
    focusWindow(id);
  }
};

const focusWindow = (id: string) => {
  activeWindowId.value = id;
  const win = mdiWindows.value.find(w => w.id === id);
  if (win) {
    highestZIndex.value += 1;
    win.zIndex = highestZIndex.value;
  }
};

const updateWindowCoord = (id: string, prop: 'x' | 'y' | 'width' | 'height', val: number) => {
  const win = mdiWindows.value.find(w => w.id === id);
  if (win) {
    win[prop] = val;
  }
};

const updateWindowProp = (id: string, prop: 'isMaximized' | 'isMinimized', val: boolean) => {
  const win = mdiWindows.value.find(w => w.id === id);
  if (win) {
    win[prop] = val;
    if (prop === 'isMaximized' && val) {
      focusWindow(id);
    }
  }
};

const tileWindows = () => {
  const openWins = mdiWindows.value.filter(w => w.isOpen && !w.isMinimized);
  if (openWins.length === 0) return;
  const availW = window.innerWidth;
  const availH = window.innerHeight - 40;

  if (openWins.length === 1) {
    openWins[0].isMaximized = true;
    focusWindow(openWins[0].id);
    return;
  }

  openWins.forEach(w => { w.isMaximized = false; });

  if (openWins.length === 2) {
    openWins[0].x = 0;
    openWins[0].y = 0;
    openWins[0].width = Math.floor(availW / 2);
    openWins[0].height = availH;

    openWins[1].x = Math.floor(availW / 2);
    openWins[1].y = 0;
    openWins[1].width = Math.ceil(availW / 2);
    openWins[1].height = availH;
  } else if (openWins.length <= 4) {
    const halfW = Math.floor(availW / 2);
    const halfH = Math.floor(availH / 2);
    openWins.forEach((w, idx) => {
      const col = idx % 2;
      const row = Math.floor(idx / 2);
      w.x = col * halfW;
      w.y = row * halfH;
      w.width = halfW;
      w.height = halfH;
    });
  } else {
    const cols = 3;
    const colW = Math.floor(availW / cols);
    const rows = Math.ceil(openWins.length / cols);
    const rowH = Math.floor(availH / rows);
    openWins.forEach((w, idx) => {
      const col = idx % cols;
      const row = Math.floor(idx / cols);
      w.x = col * colW;
      w.y = row * rowH;
      w.width = colW;
      w.height = rowH;
    });
  }
};

const cascadeWindows = () => {
  const openWins = mdiWindows.value.filter(w => w.isOpen && !w.isMinimized);
  openWins.forEach(w => { w.isMaximized = false; });
  const baseW = Math.min(1080, Math.floor(window.innerWidth * 0.78));
  const baseH = Math.min(680, Math.floor((window.innerHeight - 40) * 0.78));
  openWins.forEach((w, idx) => {
    w.x = Math.min(window.innerWidth - baseW, 30 + idx * 35);
    w.y = Math.min(window.innerHeight - 40 - baseH, 20 + idx * 30);
    w.width = baseW;
    w.height = baseH;
    highestZIndex.value += 1;
    w.zIndex = highestZIndex.value;
  });
};

const minimizeAll = () => {
  mdiWindows.value.forEach(w => {
    if (w.isOpen) w.isMinimized = true;
  });
};

const restoreAll = () => {
  mdiWindows.value.forEach(w => {
    if (w.isOpen) w.isMinimized = false;
  });
};

const bottomBarWindows = computed<BottomWindowItem[]>(() => {
  return mdiWindows.value.map(w => ({
    id: w.id,
    title: w.title.split(' ')[0],
    icon: w.icon,
    isOpen: w.isOpen,
    isMinimized: w.isMinimized,
    isMaximized: w.isMaximized,
    isActive: activeWindowId.value === w.id
  }));
});
const showSymbolModal = ref(false);
const showSaveSymbolModal = ref(false);
const showPlatformModal = ref(false);
const showBatchPointModal = ref(false);
const showDataAssociationModal = ref(false);
const associationTargetComponent = ref<ScreenComponent | null>(null);
const showBatchAssociationModal = ref(false);
const batchAssociationComponents = ref<ScreenComponent[]>([]);
const batchAssociationCategory = ref<'yc' | 'yx'>('yc');
const showLoginModal = ref(false);
const showDiskStorageModal = ref(false);
const showSystemHealthModal = ref(false);
const loginNotice = ref('');
const componentsToSave = ref<ScreenComponent[]>([]);

// ---------------- Disk Storage Engine State (graph/) ----------------
const storageDirectory = ref('graph');
const diskFileCount = ref(PRESET_MULTI_SCREENS.length);
const isSavingDisk = ref(false);
const indexScreenId = ref<string>(bootstrapData.indexId);
const indexScreenName = ref<string>(bootstrapData.indexName);
const diskNotification = ref('');
let diskNotificationTimer: any = null;

// 底栏安全运行天数 (严格从 cfg/base.json 读取 SAFE_DATA_START 并在启动及每日零点计算)
const safetyDays = ref<number>(computeSafetyDays('2025-05-06'));
let cleanupMidnightTask: (() => void) | null = null;
let cleanupScreensUpdated: (() => void) | null = null;
let screensBroadcastChannel: BroadcastChannel | null = null;

const showDiskNotification = (msg: string) => {
  diskNotification.value = String(msg || '').replace(/大屏/g, '画面');
  if (diskNotificationTimer) clearTimeout(diskNotificationTimer);
  diskNotificationTimer = setTimeout(() => {
    diskNotification.value = '';
  }, 3500);
};

// Synchronize current components & screen configuration back to screens array
const syncActiveScreenToProject = () => {
  const target = screens.value.find(s => s.id === activeScreenId.value);
  if (target) {
    target.screen = { ...screen.value };
    target.components = components.value;
  }
};

// Switch active screen (in-memory only; no automatic disk saving)
const handleSwitchScreen = async (screenRef: string) => {
  const key = String(screenRef || '').trim();
  if (!key) return;
  const target =
    screens.value.find(s => s.id === key) ||
    screens.value.find(s => s.name.trim() === key) ||
    screens.value.find(s => s.name.trim().toLowerCase() === key.toLowerCase());
  if (!target || target.id === activeScreenId.value) return;
  syncActiveScreenToProject();

  activeScreenId.value = target.id;
  screen.value = { ...target.screen };
  components.value = target.components || [];
  selectedIds.value = [];

  invalidateAssociatedPointsCache();

  // If in editor mode, fitToScreen and recordHistory; if in preview mode, don't spam history stack with deep clones
  if (!showPreviewModal.value) {
    fitToScreen();
    recordHistory();
  }
};

// Helper to enforce strictly unique screen names across the system
const getUniqueScreenName = (baseName: string, excludeId?: string): string => {
  let name = baseName.trim() || '新建画面';
  let counter = 1;
  const exists = (n: string) => screens.value.some(s => s.id !== excludeId && s.name.trim().toLowerCase() === n.trim().toLowerCase());
  
  if (!exists(name)) return name;
  
  while (exists(`${name} (${counter})`)) {
    counter++;
  }
  return `${name} (${counter})`;
};

// Add new screen (names must be unique, persistence on manual save)
const handleAddScreen = async (payload: { 
  name: string; 
  width: number; 
  height: number; 
  templateId?: string;
  templateModel?: any;
}) => {
  syncActiveScreenToProject();
  const newId = `screen-${Date.now()}`;
  const uniqueName = getUniqueScreenName(payload.name);
  const screenWidth = payload.width || 1980;
  const screenHeight = payload.height || 1100;

  let componentsToUse: ScreenComponent[] = [];
  let screenConfigFromTemplate: Partial<ScreenConfig> = {};

  // 1. 无模板创建：自动添加极简工控方框 (用户明确要求)
  if (!payload.templateId || payload.templateId === '__blank_minimal__') {
    const minimalBorder: ScreenComponent = {
      id: `comp-border-${Date.now()}`,
      name: '极简工控方框',
      type: 'deco-border-minimal',
      category: 'decoration',
      x: 20,
      y: 20,
      width: screenWidth - 40,
      height: screenHeight - 40,
      rotation: 0,
      zIndex: 1,
      style: {
        borderColor: 'rgba(0, 242, 255, 0.4)',
        borderWidth: 1,
        backgroundColor: 'transparent'
      },
      data: { mapping: {} }
    };
    componentsToUse = [minimalBorder];
  } else {
    // 2. 按模板创建：优先使用从 model/ 检索到的 templateModel，或从 PRESET_TEMPLATES 查找
    let rawComponents: any[] = [];
    let rawScreen: any = null;
    let rawDatasets: any[] = [];

    if (payload.templateModel) {
      rawComponents = payload.templateModel.components || [];
      rawScreen = payload.templateModel.screen;
      rawDatasets = payload.templateModel.datasets || [];
    } else {
      const tpl = PRESET_TEMPLATES.find(t => t.id === payload.templateId);
      if (tpl) {
        rawComponents = tpl.schema.components || [];
        rawScreen = tpl.schema.screen;
        rawDatasets = tpl.schema.datasets || [];
      }
    }

    if (rawComponents.length > 0) {
      // 深度拷贝并重新分配组件 ID
      componentsToUse = rawComponents.map((c, idx) => ({
        ...JSON.parse(JSON.stringify(c)),
        id: `comp-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 6)}`
      }));
    }

    if (rawScreen) {
      screenConfigFromTemplate = JSON.parse(JSON.stringify(rawScreen));
    }

    // 合并数据集配置（如有）
    if (rawDatasets && rawDatasets.length > 0) {
      rawDatasets.forEach(tplDs => {
        const existingDs = datasets.value.find(d => d.id === tplDs.id);
        if (existingDs) {
          (tplDs.devices || []).forEach((dev: any) => {
            if (!existingDs.devices.some(d => d.id === dev.id)) {
              existingDs.devices.push(JSON.parse(JSON.stringify(dev)));
            }
          });
        } else {
          datasets.value.push(JSON.parse(JSON.stringify(tplDs)));
        }
      });
      syncDatasetFastIndex(datasets.value);
    }
  }

  // 严格过滤掉任何已废弃的旧版组件
  componentsToUse = componentsToUse.filter(c => (c.type as string) !== 'nav-tabs' && (c.type as string) !== 'metric-card');

  const newScreenItem: ScreenItem = {
    id: newId,
    name: uniqueName,
    screen: {
      id: newId,
      name: uniqueName,
      width: screenWidth,
      height: screenHeight,
      backgroundColor: screenConfigFromTemplate.backgroundColor || '#000000',
      backgroundGrid: true,
      gridSize: 20,
      gridColor: screenConfigFromTemplate.gridColor || 'rgba(255, 255, 255, 0.05)',
      theme: screenConfigFromTemplate.theme || 'cyber-dark',
      version: '2.0.0',
      updatedAt: new Date().toISOString()
    },
    components: componentsToUse
  };

  screens.value.push(newScreenItem);
  await handleSwitchScreen(newId);
  showDiskNotification(`已新建画面「${uniqueName}」，点击保存按钮可同步至 graph/ 目录`);
};

// Duplicate screen (names must be unique)
const handleDuplicateScreen = async (screenId: string) => {
  syncActiveScreenToProject();
  const source = screens.value.find(s => s.id === screenId);
  if (!source) return;

  const newId = `screen-${Date.now()}`;
  const existingNames = screens.value.map(s => s.name);
  const uniqueName = generateUniqueDuplicateName(source.name, existingNames, '画面');
  const cloned: ScreenItem = {
    id: newId,
    name: uniqueName,
    description: source.description,
    screen: {
      ...JSON.parse(JSON.stringify(source.screen)),
      id: newId,
      name: uniqueName
    },
    components: JSON.parse(JSON.stringify(source.components))
  };

  screens.value.push(cloned);
  await handleSwitchScreen(newId);
  showDiskNotification(`已克隆画面「${uniqueName}」，点击保存按钮可同步至 graph/ 目录`);
};

// 记录尚未同步到磁盘的画面原始文件名（防止重命名后保存残留旧 JSON 文件）
const pendingRenameOldNames = new Map<string, string>();

// Rename screen (names must be unique; immediately syncs graph/ file & cfg/base.json SCREEN_ORDER)
const handleRenameScreen = async (payload: { screenId: string; newName: string }) => {
  const target = screens.value.find(s => s.id === payload.screenId);
  if (!target) return;

  const oldName = target.name;
  const trimmed = payload.newName.trim();
  if (!trimmed || trimmed === oldName) return;
  if (/[\\/:*?"<>|]/.test(trimmed)) {
    showDiskNotification('画面名称不能包含 \\ / : * ? " < > | 等非法文件名字符');
    return;
  }

  const isTaken = screens.value.some(
    s => s.id !== payload.screenId && s.name.trim().toLowerCase() === trimmed.toLowerCase()
  );
  if (isTaken) {
    showDiskNotification(`画面「${trimmed}」已存在，画面名称为唯一识别标识，不可重复！`);
    return;
  }

  if (!pendingRenameOldNames.has(target.id)) {
    pendingRenameOldNames.set(target.id, oldName);
  }

  target.name = trimmed;
  target.screen.name = trimmed;
  if (target.id === activeScreenId.value) {
    screen.value.name = trimmed;
  }
  if (monitorActiveScreenId.value === target.id) {
    monitorScreen.value.name = trimmed;
  }

  if (
    target.id === indexScreenId.value ||
    oldName.trim().toLowerCase() === indexScreenName.value.trim().toLowerCase()
  ) {
    indexScreenName.value = trimmed;
    try {
      localStorage.setItem('scada_index_screen_name', trimmed);
      localStorage.setItem('scada_index_screen_id', target.id);
    } catch {}
    await setIndexScreen(trimmed, target.id);
  }

  // 原地替换 cfg/base.json 的 SCREEN_ORDER，确保与 graph/ 真实文件名一致
  try {
    const baseCfg = await fetchBaseConfig().catch(() => null);
    if (baseCfg && Array.isArray(baseCfg.SCREEN_ORDER) && baseCfg.SCREEN_ORDER.length > 0) {
      const oldLow = oldName.trim().toLowerCase();
      let replaced = false;
      const nextOrder = baseCfg.SCREEN_ORDER.map((entry: string) => {
        if (String(entry || '').trim().toLowerCase() === oldLow) {
          replaced = true;
          return trimmed;
        }
        return entry;
      });
      if (!replaced) nextOrder.push(trimmed);
      await saveScreenOrder(nextOrder);
    } else {
      await saveScreenOrder(screens.value.map(s => s.name));
    }
  } catch {}

  const diskOldName = pendingRenameOldNames.get(target.id) || oldName;
  const renameRes = await renameScreenOnDisk(diskOldName, trimmed, target.id);
  saveScreensToLocalCache(screens.value);

  if (renameRes.success) {
    pendingRenameOldNames.delete(target.id);
    try {
      screensBroadcastChannel?.postMessage({
        type: 'screen-saved',
        screenId: target.id,
        screenName: trimmed
      });
    } catch {}
    showDiskNotification(
      renameRes.skipped
        ? `已重命名画面: ${oldName} -> ${trimmed} (保存时将写入新文件)`
        : `已重命名画面及文件: ${oldName} -> ${trimmed}`
    );
  } else {
    showDiskNotification(`重命名文件失败: ${renameRes.error || '将在保存时同步'}`);
  }
};

// Delete screen and its JSON file
const handleDeleteScreen = async (screenId: string) => {
  if (screens.value.length <= 1) {
    showDiskNotification('至少需要保留一个画面。');
    return;
  }
  const toDelete = screens.value.find(s => s.id === screenId);
  if (!safeConfirm(`确定要删除画面「${toDelete?.name || ''}」及其磁盘 JSON 文件吗？`)) return;

  pendingRenameOldNames.delete(screenId);
  if (toDelete) {
    await deleteScreenFromDisk(toDelete.name);
    showDiskNotification(`已删除磁盘画面文件: ${toDelete.name}.json`);
  }

  screens.value = screens.value.filter(s => s.id !== screenId);
  try {
    const baseCfg = await fetchBaseConfig().catch(() => null);
    const reconciled = reconcileScreenOrder(screens.value, baseCfg?.SCREEN_ORDER);
    screens.value = reconciled.screens;
    if (reconciled.orderChanged) {
      await saveScreenOrder(reconciled.screenOrder);
    }
  } catch {}

  if (
    toDelete &&
    (toDelete.id === indexScreenId.value ||
      toDelete.name.trim().toLowerCase() === indexScreenName.value.trim().toLowerCase())
  ) {
    const fallbackIdx = screens.value[0];
    if (fallbackIdx) {
      indexScreenId.value = fallbackIdx.id;
      indexScreenName.value = fallbackIdx.name;
      try {
        localStorage.setItem('scada_index_screen_id', fallbackIdx.id);
        localStorage.setItem('scada_index_screen_name', fallbackIdx.name);
      } catch {}
      await setIndexScreen(fallbackIdx.name, fallbackIdx.id);
    }
  }

  saveScreensToLocalCache(screens.value);
  diskFileCount.value = screens.value.length;
  try {
    screensBroadcastChannel?.postMessage({
      type: 'screen-saved',
      screenId,
      screenName: toDelete?.name
    });
  } catch {}
  if (activeScreenId.value === screenId) {
    const nextScreen = screens.value[0];
    activeScreenId.value = nextScreen.id;
    screen.value = JSON.parse(JSON.stringify(nextScreen.screen));
    components.value = JSON.parse(JSON.stringify(nextScreen.components));
    selectedIds.value = [];
  }
  recordHistory();
};

// Manual Save: Save ONLY the current active screen to graph/<name>.json
const handleSaveCurrentScreenToDisk = async () => {
  // 先确保右侧属性面板尚未点“保存修改”的草稿被提交合并到画布组件
  try {
    propertyInspectorRef.value?.commitIfDirty?.();
  } catch {}
  syncActiveScreenToProject();
  const cur = screens.value.find(s => s.id === activeScreenId.value);
  if (!cur) return;
  cur.screen = JSON.parse(JSON.stringify(screen.value));
  cur.components = JSON.parse(JSON.stringify(components.value));
  saveScreensToLocalCache(screens.value);

  const pendingOldName = pendingRenameOldNames.get(cur.id);
  isSavingDisk.value = true;
  try {
    const res = await saveScreenToDisk(cur, pendingOldName);
    if (res.success) {
      pendingRenameOldNames.delete(cur.id);
      try {
        const baseCfg = await fetchBaseConfig().catch(() => null);
        if (baseCfg) {
          const reconciled = reconcileScreenOrder(
            screens.value,
            baseCfg.SCREEN_ORDER,
            pendingOldName ? { [cur.name]: pendingOldName } : undefined
          );
          if (reconciled.orderChanged) {
            await saveScreenOrder(reconciled.screenOrder);
          }
        }
      } catch {}

      diskFileCount.value = screens.value.length;
      showDiskNotification(`已保存当前画面「${cur.name}」到 graph/${res.filename || cur.name + '.json'}`);

      // 关键 SCADA 规则：保存后，修改在实时监控中同步体现并广播至所有窗口
      if (monitorActiveScreenId.value === cur.id) {
        monitorScreen.value = JSON.parse(JSON.stringify(cur.screen));
        monitorComponents.value = JSON.parse(JSON.stringify(cur.components));
        monitorReloadKey.value++;
      }
      try {
        screensBroadcastChannel?.postMessage({
          type: 'screen-saved',
          screenId: cur.id,
          screenName: cur.name
        });
      } catch {}
    } else {
      showDiskNotification(`保存失败: ${res.error || ''}`);
    }
  } catch (err: any) {
    showDiskNotification(`保存异常: ${err?.message || ''}`);
  } finally {
    isSavingDisk.value = false;
  }
};

// 监控大屏独立切换与重载控制：每次按画面名称跳转时强制从磁盘重新加载最新工程，并从 0 完整卸载重建渲染
let monitorSwitchSeq = 0;

const resolveScreenByNameOrId = (list: ScreenItem[], targetKey: string, fallbackName = ''): ScreenItem | undefined => {
  const k = String(targetKey || '').trim();
  if (!k && !fallbackName) return undefined;
  const kLower = k.toLowerCase();

  // 1. 优先按界面名称精确匹配（忽略首尾空格）
  if (k) {
    const exactByName = list.find(s => s.name.trim() === k);
    if (exactByName) return exactByName;
    const ciByName = list.find(s => s.name.trim().toLowerCase() === kLower);
    if (ciByName) return ciByName;
  }

  // 2. 若旧按钮仅保存了历史 screenId，且原界面已被同名新界面 A 替换，使用旧 ID 反查到的名称匹配最新 A
  if (fallbackName) {
    const leg = fallbackName.trim();
    const legLower = leg.toLowerCase();
    const byLegName = list.find(s => s.name.trim() === leg) || list.find(s => s.name.trim().toLowerCase() === legLower);
    if (byLegName) return byLegName;
  }

  // 3. 兼容兜底：按 screenId 匹配
  if (k) {
    return list.find(s => s.id === k);
  }
  return undefined;
};

const handleMonitorSwitchScreen = async (targetKey: string) => {
  const trimmedKey = String(targetKey || '').trim();
  if (!trimmedKey) return;

  const seq = ++monitorSwitchSeq;
  const previousMatchedById = screens.value.find(s => s.id === trimmedKey);
  const fallbackLegacyName = previousMatchedById?.name?.trim() || '';
  let renamedHints: Record<string, string> | undefined;

  try {
    const [res] = await Promise.all([
      loadScreensFromDisk(),
      standaloneModuleId.value === 'monitor-screen'
        ? Promise.resolve(null)
        : refreshCustomSymbolsFromDisk().catch(() => null)
    ]);
    if (seq !== monitorSwitchSeq) return;

    if (res.success && res.screens && res.screens.length > 0 && res.source !== 'local_fallback') {
      renamedHints = res.renamedHints;
      await applyReconciledGraphScreens(res.screens, res.indexScreen, res.renamedHints);
    }
  } catch (err) {
    console.warn('[SCADA] 跳转画面时从磁盘重载失败，将使用当前工程列表:', err);
  }

  if (seq !== monitorSwitchSeq) return;
  let renamedTargetName = '';
  if (renamedHints) {
    const keyLow = trimmedKey.toLowerCase();
    const legLow = fallbackLegacyName.toLowerCase();
    for (const [newN, oldN] of Object.entries(renamedHints)) {
      const oldLow = String(oldN || '').trim().toLowerCase();
      if (oldLow === keyLow || (legLow && oldLow === legLow)) {
        renamedTargetName = newN;
        break;
      }
    }
  }
  const target = resolveScreenByNameOrId(
    screens.value,
    trimmedKey,
    renamedTargetName || fallbackLegacyName
  );
  if (!target) return;

  invalidateAssociatedPointsCache();
  monitorActiveScreenId.value = target.id;
  if (standaloneModuleId.value === 'monitor-screen') {
    monitorScreen.value = target.screen;
    monitorComponents.value = target.components;
  } else {
    monitorScreen.value = JSON.parse(JSON.stringify(target.screen));
    monitorComponents.value = JSON.parse(JSON.stringify(target.components));
  }
  monitorReloadKey.value++;
};

let monitorReloadInFlight: Promise<void> | null = null;

const reloadMonitorFromDiskInternal = async (explicitScreenId?: string, notify = false) => {
  if (monitorReloadInFlight) {
    await monitorReloadInFlight;
    return;
  }

  const run = async () => {
    const prevMonitorName = monitorScreen.value?.name?.trim() || '';
    let renamedPrevTargetName = '';
    invalidateAssociatedPointsCache();
    try {
      await Promise.all([
        standaloneModuleId.value === 'monitor-screen'
          ? Promise.resolve()
          : refreshCustomSymbolsFromDisk().catch(() => {}),
        fetchAllDatasetsFromDisk()
          .then((loadedDatasets) => {
            if (loadedDatasets && loadedDatasets.length > 0) {
              datasets.value = loadedDatasets;
              syncDatasetFastIndex(loadedDatasets);
            }
          })
          .catch(() => {})
      ]);

      const res = await loadScreensFromDisk();
      if (res.success && res.screens && res.screens.length > 0) {
        if (prevMonitorName && res.renamedHints) {
          const prevLow = prevMonitorName.toLowerCase();
          for (const [newN, oldN] of Object.entries(res.renamedHints)) {
            if (String(oldN || '').trim().toLowerCase() === prevLow) {
              renamedPrevTargetName = newN;
              break;
            }
          }
        }
        await applyReconciledGraphScreens(res.screens, res.indexScreen, res.renamedHints);
      }
    } catch (err) {
      console.warn('[SCADA] 重新加载画面失败:', err);
    }
    const curId = explicitScreenId || monitorActiveScreenId.value || activeScreenId.value;
    const target =
      screens.value.find(s => s.id === curId) ||
      (prevMonitorName ? screens.value.find(s => s.name.trim().toLowerCase() === prevMonitorName.toLowerCase()) : undefined) ||
      (renamedPrevTargetName ? screens.value.find(s => s.name.trim().toLowerCase() === renamedPrevTargetName.toLowerCase()) : undefined) ||
      screens.value[0];
    if (target) {
      monitorActiveScreenId.value = target.id;
      if (standaloneModuleId.value === 'monitor-screen') {
        monitorScreen.value = target.screen;
        monitorComponents.value = target.components;
      } else {
        monitorScreen.value = JSON.parse(JSON.stringify(target.screen));
        monitorComponents.value = JSON.parse(JSON.stringify(target.components));
      }
      monitorReloadKey.value++;
      if (notify) {
        showDiskNotification(`已完全重新加载画面「${target.name}」`);
      }
    }
  };

  monitorReloadInFlight = run().finally(() => {
    monitorReloadInFlight = null;
  });
  await monitorReloadInFlight;
};

const handleReloadCurrentMonitorScreen = async () => {
  await reloadMonitorFromDiskInternal(undefined, true);
};

// Set screen as main index screen for post-login display
const handleSetIndexScreen = async (screenId: string) => {
  const target = screens.value.find(s => s.id === screenId);
  if (!target) return;
  try {
    const res = await setIndexScreen(target.name, target.id);
    if (res.success) {
      indexScreenId.value = target.id;
      indexScreenName.value = target.name;
      showDiskNotification(`已配置「${target.name}」为用户登录成功后显示的主索引画面`);
    } else {
      showDiskNotification(`配置主索引失败: ${res.error || ''}`);
    }
  } catch (e: any) {
    showDiskNotification(`配置异常: ${e?.message || ''}`);
  }
};

// Reload screens from disk files
const handleReloadScreensFromDisk = async (
  newScreens: ScreenItem[],
  idxCfg?: { indexScreenName?: string; indexScreenId?: string },
  renamedHints?: Record<string, string>
) => {
  if (!newScreens || newScreens.length === 0) return;
  const prevActiveName = screen.value?.name?.trim() || '';
  const prevMonitorName = monitorScreen.value?.name?.trim() || '';
  pendingRenameOldNames.clear();

  const reconciledScreens = await applyReconciledGraphScreens(newScreens, idxCfg, renamedHints);

  let renamedActiveTarget = '';
  let renamedMonitorTarget = '';
  if (renamedHints) {
    for (const [newN, oldN] of Object.entries(renamedHints)) {
      const oldLow = String(oldN || '').trim().toLowerCase();
      if (prevActiveName && oldLow === prevActiveName.toLowerCase()) renamedActiveTarget = newN;
      if (prevMonitorName && oldLow === prevMonitorName.toLowerCase()) renamedMonitorTarget = newN;
    }
  }

  const found =
    reconciledScreens.find(s => s.id === activeScreenId.value) ||
    (prevActiveName ? reconciledScreens.find(s => s.name.trim().toLowerCase() === prevActiveName.toLowerCase()) : undefined) ||
    (renamedActiveTarget ? reconciledScreens.find(s => s.name.trim().toLowerCase() === renamedActiveTarget.toLowerCase()) : undefined) ||
    reconciledScreens[0];
  activeScreenId.value = found.id;
  screen.value = JSON.parse(JSON.stringify(found.screen));
  components.value = JSON.parse(JSON.stringify(found.components));
  selectedIds.value = [];
  fitToScreen();
  recordHistory();

  // 同时也刷新监控运行画面独立状态
  const monitorFound =
    reconciledScreens.find(s => s.id === monitorActiveScreenId.value) ||
    (prevMonitorName ? reconciledScreens.find(s => s.name.trim().toLowerCase() === prevMonitorName.toLowerCase()) : undefined) ||
    (renamedMonitorTarget ? reconciledScreens.find(s => s.name.trim().toLowerCase() === renamedMonitorTarget.toLowerCase()) : undefined) ||
    found;
  monitorActiveScreenId.value = monitorFound.id;
  monitorScreen.value = JSON.parse(JSON.stringify(monitorFound.screen));
  monitorComponents.value = JSON.parse(JSON.stringify(monitorFound.components));
  monitorReloadKey.value++;

  await notifyScreensUpdatedOnDisk({ screenId: found.id, screenName: found.name });
  try {
    screensBroadcastChannel?.postMessage({
      type: 'screen-saved',
      screenId: found.id,
      screenName: found.name
    });
  } catch {}

  showDiskNotification(`已从 graph/ 目录重新加载 ${reconciledScreens.length} 个画面文件`);
};

// 2. Undo / Redo History System
interface HistorySnapshot {
  screen: ScreenConfig;
  components: ScreenComponent[];
  datasets: DatasetItem[];
  selectedId: string | null;
}

const historyStack = ref<HistorySnapshot[]>([]);
const historyIndex = ref<number>(-1);
const isPerformingHistory = ref(false);

const recordHistory = () => {
  if (isPerformingHistory.value || showPreviewModal.value) return;
  syncActiveScreenToProject();

  const snapshot: HistorySnapshot = {
    screen: { ...screen.value },
    components: components.value.map(c => ({ ...c })),
    datasets: datasets.value,
    selectedId: selectedIds.value[0] || null
  };

  if (historyIndex.value < historyStack.value.length - 1) {
    historyStack.value = historyStack.value.slice(0, historyIndex.value + 1);
  }

  historyStack.value.push(snapshot);
  if (historyStack.value.length > 25) {
    historyStack.value.shift();
  }
  historyIndex.value = historyStack.value.length - 1;
};

const handleUndo = () => {
  if (historyIndex.value > 0) {
    isPerformingHistory.value = true;
    historyIndex.value -= 1;
    const snapshot = historyStack.value[historyIndex.value];
    screen.value = JSON.parse(JSON.stringify(snapshot.screen));
    components.value = JSON.parse(JSON.stringify(snapshot.components));
    datasets.value = JSON.parse(JSON.stringify(snapshot.datasets));
    selectedIds.value = snapshot.selectedId ? [snapshot.selectedId] : [];
    syncActiveScreenToProject();
    setTimeout(() => {
      isPerformingHistory.value = false;
    }, 50);
  }
};

const handleRedo = () => {
  if (historyIndex.value < historyStack.value.length - 1) {
    isPerformingHistory.value = true;
    historyIndex.value += 1;
    const snapshot = historyStack.value[historyIndex.value];
    screen.value = JSON.parse(JSON.stringify(snapshot.screen));
    components.value = JSON.parse(JSON.stringify(snapshot.components));
    datasets.value = JSON.parse(JSON.stringify(snapshot.datasets));
    selectedIds.value = snapshot.selectedId ? [snapshot.selectedId] : [];
    syncActiveScreenToProject();
    setTimeout(() => {
      isPerformingHistory.value = false;
    }, 50);
  }
};

const canUndo = computed(() => historyIndex.value > 0);
const canRedo = computed(() => historyIndex.value < historyStack.value.length - 1);

// 3. Auto Fit to Screen helper: 严格计算包含所有组件的最小外接矩形，移至 (0,0) 并自适应缩放铺满视口
const fitToScreen = () => {
  nextTick(() => {
    if (canvasEditorRef.value?.fitAndCenter) {
      canvasEditorRef.value.fitAndCenter();
    } else if (canvasEditorRef.value?.centerView) {
      canvasEditorRef.value.centerView();
    }
  });
};

// 4. Component Operations (Click to select, then click & drag in canvas to determine start and end points)
const handleAddComponentFromPalette = (def: any) => {
  activePlacementDef.value = JSON.parse(JSON.stringify(def));
  activeShapeType.value = def.type;
  drawTool.value = 'place-component';
};

const handleSelectBasicShape = (shapeType: string) => {
  if (shapeType === 'select') {
    drawTool.value = 'select';
    activePlacementDef.value = null;
    activeShapeType.value = '';
    return;
  }
  if (shapeType === 'draw-polyline') {
    drawTool.value = 'draw-polyline';
    activePlacementDef.value = null;
    activeShapeType.value = 'draw-polyline';
    return;
  }
  if (shapeType === 'draw-arrow') {
    drawTool.value = 'draw-arrow';
    activePlacementDef.value = null;
    activeShapeType.value = 'draw-arrow';
    return;
  }

  const def = COMPONENT_DEFINITIONS.find(d => d.type === shapeType) || {
    type: shapeType,
    category: 'basic',
    name: shapeType.replace('draw-', ''),
    defaultWidth: 160,
    defaultHeight: 120,
    defaultStyle: {
      fill: drawingPreset.value.fill || 'transparent',
      fillOpacity: drawingPreset.value.fillOpacity !== undefined ? drawingPreset.value.fillOpacity : 1,
      stroke: drawingPreset.value.stroke || '#00f2ff',
      strokeWidth: drawingPreset.value.strokeWidth || 2,
      lineStyle: drawingPreset.value.lineStyle || 'solid'
    }
  };

  activePlacementDef.value = JSON.parse(JSON.stringify(def));
  activeShapeType.value = shapeType;
  drawTool.value = 'place-component';
};

const handleAddComponentAt = (def: any, x: number, y: number) => {
  const maxZ = components.value.reduce((max, c) => Math.max(max, c.zIndex || 1), 0);
  const compWidth = def.width || def.defaultWidth || 200;
  const compHeight = def.height || def.defaultHeight || 150;

  const newComp: ScreenComponent = {
    id: `comp-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`,
    name: `${def.name} #${components.value.length + 1}`,
    type: def.type,
    category: def.category,
    x,
    y,
    width: compWidth,
    height: compHeight,
    rotation: 0,
    zIndex: maxZ + 1,
    locked: false,
    visible: true,
    states: def.states ? JSON.parse(JSON.stringify(def.states)) : undefined,
    activeState: def.activeState || (def.states?.[0]?.id ?? '1'),
    children: def.children ? JSON.parse(JSON.stringify(def.children)) : (def.states?.[0]?.children ? JSON.parse(JSON.stringify(def.states[0].children)) : undefined),
    style: (() => {
      const st = JSON.parse(JSON.stringify(def.style || def.defaultStyle || {}));
      if (def.type === 'composite-symbol' || def.category === 'gb-standard' || def.category === 'electrical' || def.customProps?.isCustomSymbol || (def.children && def.children.length > 0) || (def.states && def.states.length > 0)) {
        st.fill = 'transparent';
        st.bgColor = 'transparent';
      }
      return st;
    })(),
    animation: def.animation ? JSON.parse(JSON.stringify(def.animation)) : (def.defaultAnimation ? JSON.parse(JSON.stringify(def.defaultAnimation)) : undefined),
    data: JSON.parse(JSON.stringify(def.data || def.defaultData || { mapping: {} })),
    customProps: def.customProps ? JSON.parse(JSON.stringify(def.customProps)) : (def.defaultCustomProps ? JSON.parse(JSON.stringify(def.defaultCustomProps)) : undefined)
  };

  components.value.push(newComp);
  // 绘制工具激活时保持清空选中，避免选框与手柄阻挡后续连续绘制的起始点点击
  if (drawTool.value === 'select') {
    selectedIds.value = [newComp.id];
  } else {
    selectedIds.value = [];
  }
  recordHistory();
};

const handleFinishDraw = () => {
  if (drawTool.value === 'place-component') {
    drawTool.value = 'select';
    activePlacementDef.value = null;
    activeShapeType.value = '';
  }
  // 折线与箭头工具绘制完一条后保持工具激活状态，支持连续快速画第二条线；按 ESC / 右击画布即可随时切回指针
};

const handleAddCustomSymbolToCanvas = (sym: CustomSymbolDef) => {
  const centerX = Math.max(0, Math.round((screen.value.width - sym.defaultWidth) / 2));
  const centerY = Math.max(0, Math.round((screen.value.height - sym.defaultHeight) / 2));
  const maxZ = components.value.reduce((max, c) => Math.max(max, c.zIndex || 1), 0);

  const newComp: ScreenComponent = {
    id: `comp-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`,
    name: `${sym.name}`,
    type: sym.type,
    category: sym.category,
    x: centerX,
    y: centerY,
    width: sym.defaultWidth,
    height: sym.defaultHeight,
    rotation: 0,
    zIndex: maxZ + 1,
    locked: false,
    visible: true,
    states: sym.states ? JSON.parse(JSON.stringify(sym.states)) : undefined,
    activeState: sym.activeState || (sym.states?.[0]?.id ?? '1'),
    children: sym.children ? JSON.parse(JSON.stringify(sym.children)) : undefined,
    style: (() => {
      const st = JSON.parse(JSON.stringify(sym.defaultStyle || {}));
      st.fill = 'transparent';
      st.bgColor = 'transparent';
      return st;
    })(),
    data: JSON.parse(JSON.stringify(sym.defaultData || { mapping: {} })),
    customProps: sym.defaultCustomProps ? JSON.parse(JSON.stringify(sym.defaultCustomProps)) : undefined
  };

  components.value.push(newComp);
  selectedIds.value = [newComp.id];
  recordHistory();
};

const handleUpdateComponent = (comp: ScreenComponent, record = false) => {
  const idx = components.value.findIndex(c => c.id === comp.id);
  if (idx !== -1) {
    const nextList = [...components.value];
    nextList[idx] = JSON.parse(JSON.stringify(comp));
    components.value = nextList;
    if (record) recordHistory();
  }
};

const handleUpdateComponents = (updatedComps: ScreenComponent[], record = false) => {
  if (!Array.isArray(updatedComps) || updatedComps.length === 0) return;
  const map = new Map(updatedComps.map(c => [c.id, c]));
  const nextList = components.value.map(item => {
    const updated = map.get(item.id);
    return updated ? JSON.parse(JSON.stringify(updated)) : item;
  });
  components.value = nextList;
  if (record) recordHistory();
};

// =========================================================================
// 顶栏动态属性与画笔全局预设 (预设模式与选中模式双逻辑)
// =========================================================================
const drawingPreset = ref({
  stroke: '#00f2ff',
  fill: 'transparent',
  fillOpacity: 1,
  opacity: 1,
  strokeWidth: 2,
  lineStyle: 'solid' as 'solid' | 'dashed' | 'dotted',
  fontSize: 14,
  fontWeight: 'bold' as 'normal' | 'bold'
});

const handleUpdateDrawingStyle = (payload: { key: string; value: any }) => {
  const { key, value } = payload;
  (drawingPreset.value as any)[key] = value;

  // 当有选中图元时：即时批量同步生效至选中的图元，并压入撤销历史栈
  if (selectedIds.value.length > 0) {
    const updatedList = selectedComponents.value.map(comp => {
      const st = { ...(comp.style || {}) };
      const isButtonComp = comp.type === 'ctrl-button' || comp.category === 'buttons';
      const isTextOrTelemetry = comp.type === 'draw-text' || 
        comp.type === 'metric-header' || 
        comp.type === 'metric-float' || 
        comp.type === 'metric-counter' || 
        comp.type === 'metric-digital' || 
        comp.type.includes('text') || 
        comp.type.includes('sign') || 
        comp.type.includes('metric');
      if (key === 'stroke') {
        if (isButtonComp) {
          st.textColor = value;
          st.color = value;
        } else {
          st.stroke = value;
          st.borderColor = value;
          if (isTextOrTelemetry) {
            st.textColor = value;
            st.color = value;
          }
        }
      } else if (key === 'fill') {
        const prevFill = st.fill ?? st.bgColor;
        st.fill = value;
        st.bgColor = value;
        if (value !== 'transparent' && value !== 'none' && (!prevFill || prevFill === 'transparent' || prevFill === 'none')) {
          st.fillOpacity = drawingPreset.value.fillOpacity ?? 1;
          st.bgOpacity = st.fillOpacity;
        }
      } else if (key === 'fillOpacity') {
        st.fillOpacity = value;
        st.bgOpacity = value;
      } else if (key === 'opacity') {
        const clamped = Math.max(0, Math.min(1, Number(value)));
        st.opacity = Number.isFinite(clamped) ? clamped : 1;
      } else if (key === 'strokeWidth') {
        st.strokeWidth = value;
        st.borderWidth = value;
      } else if (key === 'lineStyle') {
        st.lineStyle = value;
      } else if (key === 'fontSize') {
        st.fontSize = value;
        delete st.fontSizeMode;
      } else if (key === 'fontWeight') {
        st.fontWeight = value;
      }
      const nextComp: ScreenComponent = {
        ...comp,
        style: st
      };
      if (key === 'fontSize' && nextComp.customProps && nextComp.customProps.fontSize !== undefined) {
        nextComp.customProps = { ...nextComp.customProps, fontSize: value };
      }
      if (key === 'opacity' && nextComp.customProps && nextComp.customProps.opacity !== undefined) {
        nextComp.customProps = { ...nextComp.customProps, opacity: st.opacity };
      }
      return nextComp;
    });
    handleUpdateComponents(updatedList, true);
  }
};

// Component Clipboard Buffer
const clipboard = ref<ScreenComponent[]>([]);

const handleCopy = (target?: ScreenComponent | ScreenComponent[]) => {
  const items = target 
    ? (Array.isArray(target) ? target : [target]) 
    : selectedComponents.value;
  if (!items || items.length === 0) return;
  clipboard.value = JSON.parse(JSON.stringify(items));
};

const handleCut = (target?: ScreenComponent | ScreenComponent[]) => {
  const items = target 
    ? (Array.isArray(target) ? target : [target]) 
    : selectedComponents.value;
  if (!items || items.length === 0) return;
  handleCopy(items);
  handleDelete(items.map(c => c.id));
};

const handlePaste = (pos?: { x: number; y: number }) => {
  if (!clipboard.value || clipboard.value.length === 0) return;
  
  const maxZ = components.value.reduce((max, c) => Math.max(max, c.zIndex || 1), 0);
  
  let minX = Infinity;
  let minY = Infinity;
  clipboard.value.forEach(c => {
    if (c.x < minX) minX = c.x;
    if (c.y < minY) minY = c.y;
  });

  const isSnap = snapToGrid.value && gridSize.value > 0;
  const gs = isSnap ? gridSize.value : 20;

  // 严格基于网格基准点进行位移计算：无论多选还是单选，严格保证对齐到物理格点
  let baseTargetX = 0;
  let baseTargetY = 0;
  if (pos) {
    baseTargetX = isSnap ? Math.round(pos.x / gs) * gs : pos.x;
    baseTargetY = isSnap ? Math.round(pos.y / gs) * gs : pos.y;
  } else {
    baseTargetX = isSnap ? Math.round((minX + gs) / gs) * gs : (minX + gs);
    baseTargetY = isSnap ? Math.round((minY + gs) / gs) * gs : (minY + gs);
  }

  const shiftX = baseTargetX - minX;
  const shiftY = baseTargetY - minY;

  const existingNames = components.value.map(c => c.name);
  const pasted: ScreenComponent[] = clipboard.value.map((comp, idx) => {
    const targetX = Math.round(comp.x + shiftX);
    const targetY = Math.round(comp.y + shiftY);

    const uniqueName = generateUniqueDuplicateName(comp.name, existingNames, '组件');
    existingNames.push(uniqueName);
    return {
      ...JSON.parse(JSON.stringify(comp)),
      id: `comp-${Date.now()}-${idx}-${Math.random().toString(36).substr(2, 4)}`,
      name: uniqueName,
      x: targetX,
      y: targetY,
      zIndex: maxZ + idx + 1
    };
  });

  components.value.push(...pasted);
  selectedIds.value = pasted.map(p => p.id);
  recordHistory();
};

const handleDuplicate = (target: ScreenComponent | ScreenComponent[]) => {
  const items = Array.isArray(target) ? target : [target];
  if (!items || items.length === 0) return;

  const isSnap = snapToGrid.value && gridSize.value > 0;
  const gs = isSnap ? gridSize.value : 20;

  const maxZ = components.value.reduce((max, c) => Math.max(max, c.zIndex || 1), 0);
  const existingNames = components.value.map(c => c.name);

  // 以首个组件为吸附锚点，整体平移精确的格点步长，杜绝多选组件内部相对位置错位
  const anchor = items[0];
  const targetAnchorX = isSnap ? Math.round((anchor.x + gs) / gs) * gs : (anchor.x + gs);
  const targetAnchorY = isSnap ? Math.round((anchor.y + gs) / gs) * gs : (anchor.y + gs);
  const shiftX = targetAnchorX - anchor.x;
  const shiftY = targetAnchorY - anchor.y;

  const duplicates: ScreenComponent[] = items.map((comp, idx) => {
    const targetX = Math.round(comp.x + shiftX);
    const targetY = Math.round(comp.y + shiftY);

    const uniqueName = generateUniqueDuplicateName(comp.name, existingNames, '组件');
    existingNames.push(uniqueName);
    return {
      ...JSON.parse(JSON.stringify(comp)),
      id: `comp-${Date.now()}-${idx}-${Math.random().toString(36).substr(2, 4)}`,
      name: uniqueName,
      x: targetX,
      y: targetY,
      zIndex: maxZ + idx + 1
    };
  });

  components.value.push(...duplicates);
  selectedIds.value = duplicates.map(d => d.id);
  recordHistory();
};

const handleDelete = (target: string | string[]) => {
  const idsToDelete = Array.isArray(target) ? target : [target];
  const set = new Set(idsToDelete);
  components.value = components.value.filter(c => !set.has(c.id));
  selectedIds.value = selectedIds.value.filter(i => !set.has(i));
  recordHistory();
};

const handleDeleteBatch = (ids: string[]) => {
  handleDelete(ids);
};

const handleClearCanvas = () => {
  if (safeConfirm('确定要清空当前画面中的所有组件吗？')) {
    components.value = [];
    selectedIds.value = [];
    recordHistory();
  }
};

// Z-index layer order (Normalized Stack Sequencing)
const handleBringToFront = (ids: string | string[]) => {
  const targetIds = Array.isArray(ids) ? ids : [ids];
  if (targetIds.length === 0) return;

  const currentStack = [...components.value].sort((a, b) => (a.zIndex ?? 1) - (b.zIndex ?? 1));
  const nonTargets = currentStack.filter(c => !targetIds.includes(c.id));
  const targets = currentStack.filter(c => targetIds.includes(c.id));

  const newStack = [...nonTargets, ...targets];
  newStack.forEach((c, idx) => {
    c.zIndex = idx + 1;
  });
  components.value = newStack;
  recordHistory();
};

const handleSendToBack = (ids: string | string[]) => {
  const targetIds = Array.isArray(ids) ? ids : [ids];
  if (targetIds.length === 0) return;

  const currentStack = [...components.value].sort((a, b) => (a.zIndex ?? 1) - (b.zIndex ?? 1));
  const nonTargets = currentStack.filter(c => !targetIds.includes(c.id));
  const targets = currentStack.filter(c => targetIds.includes(c.id));

  const newStack = [...targets, ...nonTargets];
  newStack.forEach((c, idx) => {
    c.zIndex = idx + 1;
  });
  components.value = newStack;
  recordHistory();
};

const handleMoveUp = (ids: string | string[]) => {
  const targetIds = Array.isArray(ids) ? ids : [ids];
  if (targetIds.length === 0) return;

  const currentStack = [...components.value].sort((a, b) => (a.zIndex ?? 1) - (b.zIndex ?? 1));
  for (let i = currentStack.length - 2; i >= 0; i--) {
    if (targetIds.includes(currentStack[i].id) && !targetIds.includes(currentStack[i + 1].id)) {
      const temp = currentStack[i];
      currentStack[i] = currentStack[i + 1];
      currentStack[i + 1] = temp;
    }
  }

  currentStack.forEach((c, idx) => {
    c.zIndex = idx + 1;
  });
  components.value = currentStack;
  recordHistory();
};

const handleMoveDown = (ids: string | string[]) => {
  const targetIds = Array.isArray(ids) ? ids : [ids];
  if (targetIds.length === 0) return;

  const currentStack = [...components.value].sort((a, b) => (a.zIndex ?? 1) - (b.zIndex ?? 1));
  for (let i = 1; i < currentStack.length; i++) {
    if (targetIds.includes(currentStack[i].id) && !targetIds.includes(currentStack[i - 1].id)) {
      const temp = currentStack[i];
      currentStack[i] = currentStack[i - 1];
      currentStack[i - 1] = temp;
    }
  }

  currentStack.forEach((c, idx) => {
    c.zIndex = idx + 1;
  });
  components.value = currentStack;
  recordHistory();
};

// Alignment & Equal Sizing tools (Supports single, multi-selection, equal sizing, and even distribution)
const handleAlignComponent = (type: 'left' | 'center' | 'right' | 'top' | 'middle' | 'bottom' | 'distribute-h' | 'distribute-v' | 'equal-width' | 'equal-height' | 'equal-size' | 'equal-max-size' | 'equal-min-size' | 'make-square') => {
  const targets = components.value.filter(c => selectedIds.value.includes(c.id) && !c.locked);
  if (targets.length === 0) return;

  if (targets.length === 1 && !type.startsWith('distribute') && !type.startsWith('equal') && type !== 'make-square') {
    const target = targets[0];
    if (type === 'left') target.x = 0;
    if (type === 'center') target.x = Math.round((screen.value.width - target.width) / 2);
    if (type === 'right') target.x = Math.round(screen.value.width - target.width);
    if (type === 'top') target.y = 0;
    if (type === 'middle') target.y = Math.round((screen.value.height - target.height) / 2);
    if (type === 'bottom') target.y = Math.round(screen.value.height - target.height);
  } else if (targets.length >= 1 && (type.startsWith('equal') || type === 'make-square')) {
    // Equal Sizing features
    if (type === 'equal-width') {
      const baseW = targets[0].width;
      targets.forEach(c => { c.width = baseW; });
    } else if (type === 'equal-height') {
      const baseH = targets[0].height;
      targets.forEach(c => { c.height = baseH; });
    } else if (type === 'equal-size') {
      const baseW = targets[0].width;
      const baseH = targets[0].height;
      targets.forEach(c => { c.width = baseW; c.height = baseH; });
    } else if (type === 'equal-max-size') {
      const maxW = Math.max(...targets.map(c => c.width));
      const maxH = Math.max(...targets.map(c => c.height));
      targets.forEach(c => { c.width = maxW; c.height = maxH; });
    } else if (type === 'equal-min-size') {
      const minW = Math.min(...targets.map(c => c.width));
      const minH = Math.min(...targets.map(c => c.height));
      targets.forEach(c => { c.width = minW; c.height = minH; });
    } else if (type === 'make-square') {
      targets.forEach(c => {
        const sz = Math.max(c.width, c.height);
        c.width = sz;
        c.height = sz;
      });
    }
    components.value = [...components.value];
  } else if (targets.length >= 2) {
    if (type === 'distribute-h') {
      if (targets.length >= 3) {
        const sorted = [...targets].sort((a, b) => a.x - b.x);
        const first = sorted[0];
        const last = sorted[sorted.length - 1];
        const totalSpan = (last.x + last.width) - first.x;
        const totalElemWidths = sorted.reduce((sum, c) => sum + c.width, 0);
        const availableGap = totalSpan - totalElemWidths;
        const gap = availableGap / (sorted.length - 1);
        
        let currX = first.x + first.width + gap;
        for (let i = 1; i < sorted.length - 1; i++) {
          sorted[i].x = Math.round(currX);
          currX += sorted[i].width + gap;
        }
      }
    } else if (type === 'distribute-v') {
      if (targets.length >= 3) {
        const sorted = [...targets].sort((a, b) => a.y - b.y);
        const first = sorted[0];
        const last = sorted[sorted.length - 1];
        const totalSpan = (last.y + last.height) - first.y;
        const totalElemHeights = sorted.reduce((sum, c) => sum + c.height, 0);
        const availableGap = totalSpan - totalElemHeights;
        const gap = availableGap / (sorted.length - 1);

        let currY = first.y + first.height + gap;
        for (let i = 1; i < sorted.length - 1; i++) {
          sorted[i].y = Math.round(currY);
          currY += sorted[i].height + gap;
        }
      }
    } else {
      // Multi-selection alignment
      const minX = Math.min(...targets.map(c => c.x));
      const maxX = Math.max(...targets.map(c => c.x + c.width));
      const minY = Math.min(...targets.map(c => c.y));
      const maxY = Math.max(...targets.map(c => c.y + c.height));
      const midX = minX + (maxX - minX) / 2;
      const midY = minY + (maxY - minY) / 2;

      targets.forEach(c => {
        if (type === 'left') c.x = minX;
        if (type === 'center') c.x = Math.round(midX - c.width / 2);
        if (type === 'right') c.x = Math.round(maxX - c.width);
        if (type === 'top') c.y = minY;
        if (type === 'middle') c.y = Math.round(midY - c.height / 2);
        if (type === 'bottom') c.y = Math.round(maxY - c.height);
      });
    }
  }

  recordHistory();
};

// Re-snap all components to grid nodes (吸附到点格)
const handleSnapAllToGrid = () => {
  const gs = gridSize.value || 40;
  components.value = components.value.map(c => ({
    ...c,
    x: Math.round(c.x / gs) * gs,
    y: Math.round(c.y / gs) * gs
  }));
  recordHistory();
};

// Group Components (组合多选图元为复合组件)
const handleGroup = (targets?: ScreenComponent[]) => {
  const compsToGroup = targets && targets.length > 0
    ? targets
    : components.value.filter(c => selectedIds.value.includes(c.id) && !c.locked);
  if (compsToGroup.length < 2) return;

  const minX = Math.min(...compsToGroup.map(c => c.x));
  const minY = Math.min(...compsToGroup.map(c => c.y));
  const maxX = Math.max(...compsToGroup.map(c => c.x + c.width));
  const maxY = Math.max(...compsToGroup.map(c => c.y + c.height));
  const groupW = Math.max(1, Math.round(maxX - minX));
  const groupH = Math.max(1, Math.round(maxY - minY));
  const maxZ = Math.max(...compsToGroup.map(c => c.zIndex || 1));

  const relativeChildren: ScreenComponent[] = compsToGroup.map(c => ({
    ...JSON.parse(JSON.stringify(c)),
    x: Math.round(c.x - minX),
    y: Math.round(c.y - minY)
  }));

  const groupComp: ScreenComponent = {
    id: `comp-group-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`,
    name: `组合图元 (${compsToGroup.length}项)`,
    type: 'composite-symbol',
    category: 'custom',
    x: minX,
    y: minY,
    width: groupW,
    height: groupH,
    rotation: 0,
    zIndex: maxZ,
    locked: false,
    visible: true,
    children: relativeChildren,
    style: {},
    data: { mapping: {} }
  };

  const toRemoveIds = new Set(compsToGroup.map(c => c.id));
  const remaining = components.value.filter(c => !toRemoveIds.has(c.id));
  components.value = [...remaining, groupComp];
  selectedIds.value = [groupComp.id];
  recordHistory();
};

// Ungroup Component (解散组合复合组件为散装图元)
const handleUngroup = (groupTarget?: ScreenComponent) => {
  const target = groupTarget || components.value.find(c => selectedIds.value.includes(c.id));
  if (!target || !target.children || target.children.length === 0) return;

  const baseMinX = Math.min(...target.children.map(c => c.x));
  const baseMinY = Math.min(...target.children.map(c => c.y));
  const baseMaxX = Math.max(...target.children.map(c => c.x + c.width));
  const baseMaxY = Math.max(...target.children.map(c => c.y + c.height));
  const baseW = Math.max(1, baseMaxX - baseMinX);
  const baseH = Math.max(1, baseMaxY - baseMinY);

  const scaleX = target.width / baseW;
  const scaleY = target.height / baseH;
  const uniformScale = Math.min(scaleX, scaleY);

  const unpackedChildren: ScreenComponent[] = target.children.map((c, idx) => {
    const cloned: ScreenComponent = JSON.parse(JSON.stringify(c));
    if (cloned.type === 'draw-text' || cloned.type === 'metric-header' || cloned.type === 'metric-float' || cloned.type === 'metric-counter' || cloned.type === 'metric-digital' || cloned.type === 'ctrl-button') {
      const baseFs = cloned.style?.fontSize ?? (cloned.type === 'draw-text' || cloned.type === 'metric-header' ? 14 : cloned.type === 'metric-float' ? 25 : 0);
      if (baseFs > 0) {
        cloned.style = { ...(cloned.style || {}), fontSize: Math.max(4, Math.round(Number(baseFs) * uniformScale * 100) / 100) };
      }
    }
    return {
      ...cloned,
      id: `comp-ungrouped-${Date.now()}-${idx}-${Math.random().toString(36).substr(2, 4)}`,
      x: Math.round(target.x + (c.x - baseMinX) * scaleX),
      y: Math.round(target.y + (c.y - baseMinY) * scaleY),
      width: Math.max(1, Math.round(c.width * scaleX)),
      height: Math.max(1, Math.round(c.height * scaleY)),
      zIndex: (target.zIndex || 1) + idx
    };
  });

  const remaining = components.value.filter(c => c.id !== target.id);
  components.value = [...remaining, ...unpackedChildren];
  selectedIds.value = unpackedChildren.map(c => c.id);
  recordHistory();
};

const handleLockSelected = () => {
  if (selectedIds.value.length === 0) return;
  let changed = false;
  components.value.forEach(c => {
    if (selectedIds.value.includes(c.id) && !c.locked) {
      c.locked = true;
      changed = true;
    }
  });
  if (changed) recordHistory();
};

const handleUnlockSelected = () => {
  if (selectedIds.value.length === 0) return;
  let changed = false;
  components.value.forEach(c => {
    if (selectedIds.value.includes(c.id) && c.locked) {
      c.locked = false;
      changed = true;
    }
  });
  if (changed) recordHistory();
};

// Batch Point Generation & Binding Handlers (批量生成与批量绑定生效)
const handleBatchGenerateComps = (newComps: ScreenComponent[]) => {
  if (!newComps || newComps.length === 0) return;
  components.value.push(...newComps);
  selectedIds.value = newComps.map(c => c.id);
  recordHistory();
};

const handleBatchBindPoints = (bindings: Array<{ compId: string; point: any; category: string; deviceId: string; datasetId?: string }>) => {
  if (!bindings || bindings.length === 0) return;
  bindings.forEach(b => {
    const comp = components.value.find(c => c.id === b.compId);
    if (comp) {
      const pointKey = `${b.deviceId}_${b.category.toUpperCase()}_${b.point.pointId}`;
      if (!comp.data) comp.data = { mapping: {} };
      comp.data.useStatic = false;
      comp.data.datasetId = b.datasetId || 'ds-substation-scada';
      comp.data.mapping = {
        ...comp.data.mapping,
        deviceId: b.deviceId,
        pointCategory: b.category === 'yc' ? 'telemetry' : (b.category === 'yx' ? 'teleSignal' : 'energy'),
        pointId: b.point.pointId,
        valueKey: pointKey,
        stateKey: pointKey,
        statusKey: pointKey
      };
      if (comp.customProps) {
        delete comp.customProps.pointId;
        delete comp.customProps.pointKey;
        delete comp.customProps.yx_id;
        delete comp.customProps.yxId;
        delete comp.customProps.deviceId;
      }
    }
  });
  recordHistory();
};

// Component Data Association Modal Flow (右键菜单级联关联测点：厂站/装置/五遥/测点)
const handleOpenDataAssociation = (comp?: ScreenComponent) => {
  if (comp) {
    associationTargetComponent.value = comp;
  } else if (selectedComponent.value) {
    associationTargetComponent.value = selectedComponent.value;
  } else if (components.value.length > 0) {
    associationTargetComponent.value = components.value[0];
  } else {
    associationTargetComponent.value = null;
  }
  if (associationTargetComponent.value) {
    showDataAssociationModal.value = true;
  }
};

const handleDataAssociationSubmit = (payload: {
  componentId: string;
  unbind?: boolean;
  datasetId?: string;
  deviceId?: string;
  deviceName?: string;
  category?: 'yc' | 'yx' | 'dd' | 'yk' | 'yt';
  point?: any;
  targetVerificationPointId?: number | string;
  verificationTimeout?: number;
}) => {
  const comp = components.value.find(c => c.id === payload.componentId);
  if (!comp) {
    showDataAssociationModal.value = false;
    return;
  }

  if (payload.unbind) {
    // 解绑测点
    if (!comp.data) comp.data = { mapping: {} };
    comp.data.mapping = {};
    comp.data.useStatic = false;
    if (comp.data.bindings) {
      delete comp.data.bindings.value;
      delete comp.data.bindings.state;
      delete comp.data.bindings.energy;
    }
    if (comp.data.action && (comp.data.action.type === 'tele-control' || comp.data.action.type === 'tele-regulation')) {
      delete comp.data.action;
    }
    if ((comp.data as any).control) {
      delete (comp.data as any).control;
    }
    if (comp.customProps) {
      const staleKeys = [
        'pointId', 'pointKey', 'yx_id', 'yxId', 'yxPointId',
        'yc_id', 'ycId', 'ycPointId', 'dd_id', 'ddPointId',
        'yk_id', 'ykPointId', 'yt_id', 'ytPointId',
        'category', 'pointCategory', 'deviceId'
      ];
      for (const k of staleKeys) {
        if (k in comp.customProps) delete (comp.customProps as any)[k];
      }
    }
    showDataAssociationModal.value = false;
    invalidateAssociatedPointsCache();
    syncDatasetFastIndex(datasets.value);
    scadaLiveTick.value++;
    recordHistory();
    return;
  }

  if (!comp.data) comp.data = { mapping: {} };
  if (!comp.data.bindings) comp.data.bindings = {};

  const datasetId = payload.datasetId || 'ds-substation-scada';
  const deviceId = payload.deviceId || '';
  const point = payload.point || {};
  const pointId = point.pointId;
  const pointName = point.name || '';
  const category = payload.category || 'yc';

  comp.data.datasetId = datasetId;
  comp.data.useStatic = false;
  delete comp.data.bindings.energy;

  if (comp.customProps) {
    const staleKeys = [
      'pointId', 'pointKey', 'yx_id', 'yxId', 'yxPointId',
      'yc_id', 'ycId', 'ycPointId', 'dd_id', 'ddPointId',
      'yk_id', 'ykPointId', 'yt_id', 'ytPointId',
      'category', 'pointCategory', 'deviceId'
    ];
    for (const k of staleKeys) {
      if (k in comp.customProps) delete (comp.customProps as any)[k];
    }
  }

  const clearActionAndControl = () => {
    if (comp.data?.action && (comp.data.action.type === 'tele-control' || comp.data.action.type === 'tele-regulation')) {
      delete comp.data.action;
    }
    if ((comp.data as any)?.control) {
      delete (comp.data as any).control;
    }
  };

  if (category === 'yc') {
    const pointKey = `${deviceId}_YC_${pointId}`;
    comp.data.mapping = {
      deviceId,
      deviceName: payload.deviceName,
      pointCategory: 'telemetry',
      pointId,
      pointName,
      valueKey: pointKey,
      unit: ''
    };
    delete comp.data.bindings.state;
    comp.data.bindings.value = pointKey;
    clearActionAndControl();
    const initialVal = resolveDataPointValue(datasets.value, datasetId, pointKey, 0);
    comp.data.value = initialVal;
    if (comp.customProps) {
      comp.customProps.value = initialVal;
    }
  } else if (category === 'yx') {
    const pointKey = `${deviceId}_YX_${pointId}`;
    comp.data.mapping = {
      deviceId,
      deviceName: payload.deviceName,
      pointCategory: 'teleSignal',
      pointId,
      pointName,
      stateKey: pointKey
    };
    delete comp.data.bindings.value;
    comp.data.bindings.state = pointKey;
    clearActionAndControl();
    const initialVal = resolveDataPointValue(datasets.value, datasetId, pointKey, 0);
    comp.data.state = initialVal;
    comp.data.value = initialVal;
    if (comp.customProps) {
      comp.customProps.state = initialVal;
      comp.customProps.value = initialVal;
    }
    if (comp.states && comp.states.length > 0) {
      comp.activeState = String(initialVal);
    }
  } else if (category === 'dd') {
    const pointKey = `${deviceId}_DD_${pointId}`;
    comp.data.mapping = {
      deviceId,
      deviceName: payload.deviceName,
      pointCategory: 'energy',
      pointId,
      pointName,
      valueKey: pointKey,
      unit: ''
    };
    delete comp.data.bindings.state;
    comp.data.bindings.value = pointKey;
    clearActionAndControl();
    const initialVal = resolveDataPointValue(datasets.value, datasetId, pointKey, 0);
    comp.data.value = initialVal;
    if (comp.customProps) {
      comp.customProps.value = initialVal;
    }
  } else if (category === 'yk') {
    comp.data.mapping = {
      deviceId,
      deviceName: payload.deviceName,
      pointCategory: 'teleControl',
      pointId,
      ykPointId: pointId,
      yk_id: pointId,
      pointName,
      targetVerificationPointId: payload.targetVerificationPointId,
      targetVerificationType: 'yx',
      verificationTimeout: payload.verificationTimeout || 10
    };
    comp.data.action = {
      type: 'tele-control',
      deviceId,
      pointId,
      yk_id: pointId,
      targetPointId: payload.targetVerificationPointId,
      targetVerificationPointId: payload.targetVerificationPointId,
      targetVerificationType: 'yx',
      verificationTimeout: payload.verificationTimeout || 10
    };
    if ((comp.data as any).control) {
      delete (comp.data as any).control;
    }
    delete comp.data.bindings.value;
    if (payload.targetVerificationPointId) {
      const fbYxId = Number(payload.targetVerificationPointId);
      const yxKey = `${deviceId}_YX_${payload.targetVerificationPointId}`;
      comp.data.mapping.targetYxPointId = fbYxId;
      comp.data.mapping.stateKey = yxKey;
      comp.data.bindings.state = yxKey;
      const initialVal = rawYxValues.has(fbYxId)
        ? rawYxValues.get(fbYxId)
        : resolveDataPointValue(datasets.value, datasetId, yxKey, 0);
      comp.data.state = initialVal;
      comp.data.value = initialVal;
      if (comp.customProps) {
        comp.customProps.state = initialVal;
        comp.customProps.value = initialVal;
      }
      if (comp.states && comp.states.length > 0) {
        comp.activeState = String(initialVal);
      }
    } else {
      delete comp.data.bindings.state;
    }
  } else if (category === 'yt') {
    comp.data.mapping = {
      deviceId,
      deviceName: payload.deviceName,
      pointCategory: 'teleRegulation',
      pointId,
      ytPointId: pointId,
      yt_id: pointId,
      pointName,
      targetVerificationPointId: payload.targetVerificationPointId,
      targetVerificationType: 'yc',
      verificationTimeout: payload.verificationTimeout || 10
    };
    comp.data.action = {
      type: 'tele-regulation',
      deviceId,
      pointId,
      yt_id: pointId,
      targetPointId: payload.targetVerificationPointId,
      targetVerificationPointId: payload.targetVerificationPointId,
      targetVerificationType: 'yc',
      verificationTimeout: payload.verificationTimeout || 10
    };
    if ((comp.data as any).control) {
      delete (comp.data as any).control;
    }
    comp.data.useStatic = false;
    delete comp.data.bindings.state;
    if (payload.targetVerificationPointId) {
      const fbYcId = Number(payload.targetVerificationPointId);
      const ycKey = `${deviceId}_YC_${payload.targetVerificationPointId}`;
      comp.data.mapping.targetYcPointId = fbYcId;
      comp.data.mapping.valueKey = ycKey;
      comp.data.bindings.value = ycKey;
      const initialVal = rawYcValues.has(fbYcId)
        ? rawYcValues.get(fbYcId)
        : resolveDataPointValue(datasets.value, datasetId, ycKey, 0);
      comp.data.value = initialVal;
      if (comp.customProps) {
        comp.customProps.value = initialVal;
      }
    } else {
      delete comp.data.bindings.value;
    }
  }

  showDataAssociationModal.value = false;
  invalidateAssociatedPointsCache();
  syncDatasetFastIndex(datasets.value);
  scadaLiveTick.value++;
  recordHistory();
};

// Open Batch Data Association Modal (右键菜单批量关联遥测/遥信)
const handleOpenBatchAssociation = (payload: { components: ScreenComponent[]; category: 'yc' | 'yx' }) => {
  batchAssociationComponents.value = payload.components;
  batchAssociationCategory.value = payload.category;
  showBatchAssociationModal.value = true;
};

// Batch Data Association Submit
const handleBatchAssociationSubmit = (mappings: Array<{
  componentId: string;
  point: { pointId: number; name: string };
  deviceId: string;
  deviceName: string;
  datasetId: string;
  category: 'yc' | 'yx';
}>) => {
  if (!mappings || mappings.length === 0) {
    showBatchAssociationModal.value = false;
    return;
  }

  mappings.forEach(m => {
    const comp = components.value.find(c => c.id === m.componentId);
    if (!comp) return;

    if (!comp.data) comp.data = { mapping: {} };
    if (!comp.data.mapping) comp.data.mapping = {};
    if (!comp.data.bindings) comp.data.bindings = {};

    const datasetId = m.datasetId || 'ds-substation-scada';
    const deviceId = m.deviceId || '';
    const pointId = m.point.pointId;
    const pointName = m.point.name || '';
    const category = m.category;

    comp.data.datasetId = datasetId;
    comp.data.useStatic = false;
    if (comp.customProps) {
      delete comp.customProps.pointId;
      delete comp.customProps.pointKey;
      delete comp.customProps.yx_id;
      delete comp.customProps.yxId;
      delete comp.customProps.deviceId;
    }

    if (category === 'yc') {
      const pointKey = `${deviceId}_YC_${pointId}`;
      comp.data.mapping = {
        ...comp.data.mapping,
        deviceId,
        deviceName: m.deviceName,
        pointCategory: 'telemetry',
        pointId,
        pointName,
        valueKey: pointKey,
        unit: ''
      };
      comp.data.bindings = {
        ...comp.data.bindings,
        value: pointKey
      };
      const initialVal = resolveDataPointValue(datasets.value, datasetId, pointKey, 0);
      comp.data.value = initialVal;
      if (comp.customProps) {
        comp.customProps.value = initialVal;
      }
    } else if (category === 'yx') {
      const pointKey = `${deviceId}_YX_${pointId}`;
      comp.data.mapping = {
        ...comp.data.mapping,
        deviceId,
        deviceName: m.deviceName,
        pointCategory: 'teleSignal',
        pointId,
        pointName,
        stateKey: pointKey
      };
      comp.data.bindings = {
        ...comp.data.bindings,
        state: pointKey
      };
      const initialVal = resolveDataPointValue(datasets.value, datasetId, pointKey, 0);
      comp.data.state = initialVal;
      comp.data.value = initialVal;
      if (comp.customProps) {
        comp.customProps.state = initialVal;
        comp.customProps.value = initialVal;
      }
      if (comp.states && comp.states.length > 0) {
        comp.activeState = String(initialVal);
      }
    }
  });

  showBatchAssociationModal.value = false;
  invalidateAssociatedPointsCache();
  syncDatasetFastIndex(datasets.value);
  scadaLiveTick.value++;
  recordHistory();
  showDiskNotification(`已成功批量关联 ${mappings.length} 个 ${batchAssociationCategory.value === 'yc' ? '遥测' : '遥信'} 测点`);
};

// Save as Custom Symbol Flow
const handleOpenSaveSymbolModal = (comps: ScreenComponent[]) => {
  if (comps.length === 0) return;
  componentsToSave.value = comps;
  showSaveSymbolModal.value = true;
};

const handleSymbolSaved = (sym: CustomSymbolDef) => {
  showDiskNotification(`图元「${sym.name}」已封装成功并保存至电力一次系统物料库`);
};

// Selected Components reactive computed
const selectedComponents = computed(() => {
  return components.value.filter(c => selectedIds.value.includes(c.id));
});

const selectedComponent = computed(() => {
  return selectedComponents.value.length === 1 ? selectedComponents.value[0] : null;
});

// Dynamic Dataset Simulation Loop & Jump Screen Event Listener
let simulationTimer: any = null;
let alarmSyncTimer: any = null;
let daemonAlarmChannel: BroadcastChannel | null = null;

// Tele-Control Execution (YK 遥控指令执行与遥信联动刷新)
const handleExecuteControl = (deviceId: string, pointId: number | string, targetValue: number) => {
  if (!Array.isArray(datasets.value)) return;
  datasets.value = datasets.value.map(ds => {
    const hasDevice = ds.devices?.some(d => d.deviceId === deviceId);
    if (hasDevice) {
      const res = executeSimulatedTeleControl(ds, deviceId, pointId, targetValue);
      return res.updatedDataset;
    }
    return ds;
  });
  recordHistory();
};

// Tele-Regulation Execution (YT 遥调定值下发与遥测联动)
const handleExecuteRegulation = (deviceId: string, pointId: number | string, targetValue: number) => {
  if (!Array.isArray(datasets.value)) return;
  datasets.value = datasets.value.map(ds => {
    const hasDevice = ds.devices?.some(d => d.deviceId === deviceId);
    if (hasDevice) {
      const res = executeSimulatedTeleRegulation(ds, deviceId, pointId, targetValue);
      return res.updatedDataset;
    }
    return ds;
  });
  recordHistory();
};

const handleGlobalJumpEvent = (e: any) => {
  if (e.detail) {
    handleSwitchScreen(e.detail);
  }
};

const handleGlobalScadaControlEvent = (e: any) => {
  controlInitialDeviceId.value = e.detail?.deviceId || undefined;
  controlInitialPointId.value = e.detail?.pointId || null;
  controlInitialTargetVerificationPointId.value = e.detail?.targetVerificationPointId || null;
  if (e.detail?.type === 'yt' || e.detail?.type === 'regulation') {
    showRegulationModal.value = true;
  } else {
    showControlModal.value = true;
  }
};

const handleOpenControlModalFromApp = (payload: any) => {
  if (typeof payload === 'string') {
    controlInitialDeviceId.value = payload;
    controlInitialPointId.value = null;
    controlInitialTargetVerificationPointId.value = null;
    showControlModal.value = true;
  } else if (payload) {
    controlInitialDeviceId.value = payload.deviceId || undefined;
    controlInitialPointId.value = payload.pointId || null;
    controlInitialTargetVerificationPointId.value = payload.targetVerificationPointId || null;
    if (payload.type === 'yt' || payload.type === 'regulation') {
      showRegulationModal.value = true;
    } else {
      showControlModal.value = true;
    }
  }
};

// Global keyboard shortcut: Ctrl+S to save active screen, F8 to toggle orthogonal lock
const handleKeyDown = (e: KeyboardEvent) => {
  if (e.isComposing || e.keyCode === 229) return;
  if ((e.code === 'Space' || e.key === ' ' || e.keyCode === 32) && (e.ctrlKey || e.metaKey || e.altKey)) return;

  if (e.key === 'F8') {
    e.preventDefault();
    orthogonalLock.value = !orthogonalLock.value;
    showDiskNotification(orthogonalLock.value ? '已开启正交锁定模式 (F8)' : '已关闭正交锁定，可在任意格点自由连线 (F8)');
    return;
  }

  if ((e.ctrlKey || e.metaKey) && e.key?.toLowerCase() === 's') {
    e.preventDefault();
    handleSaveCurrentScreenToDisk();
  }
};

onMounted(async () => {
  // 关键防整机重启与冷启动优化：底栏进程、系统菜单、用户菜单仅承担轻量渲染，严禁挂载重型大屏与告警轮询
  if (isStartMenuOnly.value || isUserMenuOnly.value) {
    isBootLoading.value = false;
    return;
  }

  if (isDaemonBarOnly.value) {
    isBootLoading.value = false;
    if (typeof BroadcastChannel !== 'undefined') {
      try {
        daemonAlarmChannel = new BroadcastChannel(SCADA_ALARM_BROADCAST_CHANNEL);
        daemonAlarmChannel.onmessage = (event) => {
          const msg = event.data;
          if (!msg) return;
          if (msg.type === 'alarm-sync-state') {
            markExternalAlarmHeartbeat(msg.unconfirmedCount, msg.latestSeqId);
          } else if (msg.type === 'alarm-ack') {
            applyLocalSyncRealtimeAck(Array.isArray(msg.seqIds) ? msg.seqIds : null);
          }
        };
      } catch {}
    }

    // 总管底栏：优先接收监控运行/全站告警窗口的 BroadcastChannel 心跳，仅当无活跃轮询窗口时兜底拉取（且内部已改为增量游标）
    syncRealtimeAlarms({ forceSnapshot: true }).catch(() => {});
    alarmSyncTimer = setInterval(() => {
      if (!hasRecentExternalAlarmHeartbeat(8000)) {
        syncRealtimeAlarms().catch(() => {});
      }
    }, 3000);

    try {
      const cfg = await fetchBaseConfig();
      if (cfg?.SAFE_DATA_START) {
        safetyDays.value = computeSafetyDays(cfg.SAFE_DATA_START);
      }
    } catch {}
    return;
  }

  // 仅在真实主监控画面、全站告警独立窗口或 Web 单页工作台模式中启动后台实时告警轮询服务
  const shouldPollAlarmsInThisWindow =
    !standaloneModuleId.value ||
    standaloneModuleId.value === 'alarm-window' ||
    standaloneModuleId.value === 'monitor-screen';
  if (shouldPollAlarmsInThisWindow) {
    startBackgroundAlarmPolling();
  }

  // 轻量级独立分析/工具窗口（全站告警/历史曲线/历史告警/综合报表/系统健康）仅需测点配置树，无需加载全量大屏 JSON / 图元 / 实时数据集，大幅降低内存与 CPU 占用
  const isLightweightStandalone =
    standaloneModuleId.value === 'alarm-window' ||
    standaloneModuleId.value === 'history-curve' ||
    standaloneModuleId.value === 'history-alarm' ||
    standaloneModuleId.value === 'report-window' ||
    standaloneModuleId.value === 'health-monitor';

  if (isLightweightStandalone) {
    isBootLoading.value = false;
    try {
      await loadLocalScadaConfigFile();
    } catch {}
    if (!scadaFacilities.value || scadaFacilities.value.length === 0) {
      try {
        await fetchScadaConfig();
      } catch {}
    }
    return;
  }

  const yieldMainThread = () => new Promise<void>(resolve => setTimeout(resolve, 0));

  // 1. 启动时并行拉取 cfg/base.json 与 graph 目录真实大屏 JSON（避免首次渲染闪现默认画面或默认图标）
  try {
    const [res] = await Promise.all([
      loadScreensFromDisk(),
      fetchBaseConfig().catch(() => null)
    ]);
    if (res.success && res.screens && res.screens.length > 0) {
      storageDirectory.value = res.storageDir || 'graph';
      const reconciledScreens = await applyReconciledGraphScreens(res.screens, res.indexScreen, res.renamedHints);

      // 匹配已配置的主索引大屏作为初始界面，否则取排序后的首个真实画面
      let targetScreen = reconciledScreens[0];
      if (indexScreenId.value || indexScreenName.value) {
        const matched = reconciledScreens.find(s =>
          (indexScreenId.value && s.id === indexScreenId.value) ||
          (indexScreenName.value && s.name.trim().toLowerCase() === indexScreenName.value.trim().toLowerCase())
        );
        if (matched) targetScreen = matched;
      }
      activeScreenId.value = targetScreen.id;
      selectedIds.value = [];

      if (standaloneModuleId.value === 'monitor-screen') {
        // 监控运行独立进程仅需初始化监控视图，无需额外深拷贝编辑器大屏数据
        monitorActiveScreenId.value = targetScreen.id;
        monitorScreen.value = targetScreen.screen;
        monitorComponents.value = targetScreen.components;
      } else if (standaloneModuleId.value === 'graphic-editor') {
        screen.value = JSON.parse(JSON.stringify(targetScreen.screen));
        components.value = JSON.parse(JSON.stringify(targetScreen.components));
      } else {
        screen.value = JSON.parse(JSON.stringify(targetScreen.screen));
        components.value = JSON.parse(JSON.stringify(targetScreen.components));
        monitorActiveScreenId.value = targetScreen.id;
        monitorScreen.value = JSON.parse(JSON.stringify(targetScreen.screen));
        monitorComponents.value = JSON.parse(JSON.stringify(targetScreen.components));
      }

      showDiskNotification(`已自动加载 graph/ 目录: 共 ${reconciledScreens.length} 个合规 JSON 画面`);
    }
  } catch (err) {
    console.warn('[SCADA] 扫描 graph 磁盘大屏失败，回退到默认大屏:', err);
  } finally {
    isBootLoading.value = false;
  }

  await yieldMainThread();

  // 2. 启动时自动检索并加载 cell/ 目录下的所有独立自定义图元 JSON 文件（仅编辑工作台需要，避免监控运行冗余 IPC/克隆）
  if (standaloneModuleId.value !== 'monitor-screen') {
    try {
      const loadedCells = await refreshCustomSymbolsFromDisk();
      if (loadedCells && loadedCells.length > 0) {
        console.log(`[SCADA] 启动已检索并同步 cell/ 目录: 共 ${loadedCells.length} 个规范化图元 JSON`);
      }
    } catch (err) {
      console.warn('[SCADA] 自动检索 cell/ 目录图元失败:', err);
    }
  }

  await yieldMainThread();

  // 3. 启动时自动检索并加载 data/ 目录下的所有独立数据集与装置点表 JSON 文件 (支持 C++ 程序 A 写入持久化)
  try {
    const loadedDatasets = await fetchAllDatasetsFromDisk();
    if (loadedDatasets && loadedDatasets.length > 0) {
      datasets.value = loadedDatasets;
      syncDatasetFastIndex(loadedDatasets);
      console.log(`[SCADA] 启动已成功从 data/ 目录加载 ${loadedDatasets.length} 个数据集与装置点表配置`);
    }
  } catch (err) {
    console.warn('[SCADA] 自动加载 data/ 目录数据集失败:', err);
  }

  await yieldMainThread();

  // 4. 启动时加载本地持久化 scada_config.json 测点配置树，并自动发起请求向后台接口获取最新测点配置同步点表
  try {
    await loadLocalScadaConfigFile();
  } catch (err) {
    console.warn('[SCADA] 启动加载本地 scada_config.json 失败:', err);
  }

  await yieldMainThread();

  // 每次程序启动时，自动调用发起一次获取配置请求，自动同步后台点表 (免去工程师手动点击获取配置)
  // 注：实时数据独立子模块严格从静态 scada_config.json 读取点表配置，不在启动时重复拉取全量 /api/scada/config
  if (standaloneModuleId.value !== 'realtime-data') {
    try {
      const cfgRes = await fetchScadaConfig();
      if (cfgRes.success && cfgRes.data && cfgRes.data.length > 0) {
        await yieldMainThread();
        const syncedDatasets = convertFacilitiesToDatasets(scadaFacilities.value);
        if (syncedDatasets && syncedDatasets.length > 0) {
          datasets.value = syncedDatasets;
          syncDatasetFastIndex(syncedDatasets);
          console.log(`[SCADA] 启动已自动向后台接口同步测点配置点表: 共 ${cfgRes.data.length} 个厂站`);
        }
      }
    } catch (err) {
      console.warn('[SCADA] 启动自动同步后台点表配置失败 (保持本地已加载点表):', err);
    }
  }

  if (standaloneModuleId.value !== 'monitor-screen') {
    recordHistory();
    fitToScreen();
  }

  simulationTimer = null;

  // 5. 启动时自动检索磁盘 cfg/base.json，并计算安全运行天数 (并在夜里 00:00:00 准时检索磁盘条目重新计算)
  const updateSafetyDaysFromDisk = async () => {
    try {
      const cfg = await fetchBaseConfig();
      if (cfg?.SAFE_DATA_START) {
        safetyDays.value = computeSafetyDays(cfg.SAFE_DATA_START);
      }
    } catch (err) {
      console.warn('[SCADA] 读取 cfg/base.json 失败:', err);
    }
  };
  updateSafetyDaysFromDisk();
  cleanupMidnightTask = scheduleMidnightTask(() => {
    updateSafetyDaysFromDisk();
  });

  window.addEventListener('resize', fitToScreen);
  window.addEventListener('keydown', handleKeyDown);
  window.addEventListener('datav:jump:screen', handleGlobalJumpEvent);
  window.addEventListener('scada:open:control', handleGlobalScadaControlEvent);

  // 跨窗口/跨模块画面变更同步监听：图形编辑界面保存/重命名后，实时监控运行模块自动彻底重载最新画面
  if (typeof window !== 'undefined' && (window as any).electronAPI?.onScreensUpdated) {
    cleanupScreensUpdated = (window as any).electronAPI.onScreensUpdated(async (info: any) => {
      console.log('[SCADA] 监听到全局大屏工程更新通知:', info);
      if (standaloneModuleId.value !== 'graphic-editor') {
        await reloadMonitorFromDiskInternal(undefined, false);
      }
    });
  }

  // Web 端多标签页/窗口 BroadcastChannel 同步支持
  if (typeof BroadcastChannel !== 'undefined') {
    try {
      screensBroadcastChannel = new BroadcastChannel('scada-screens-sync');
      screensBroadcastChannel.onmessage = async (event) => {
        if (event.data?.type === 'screen-saved') {
          console.log('[SCADA Web] 收到 BroadcastChannel 画面保存通知:', event.data);
          if (standaloneModuleId.value !== 'graphic-editor') {
            await reloadMonitorFromDiskInternal(undefined, false);
          }
        }
      };
    } catch {}
  }
});

// Login and Logout Handlers
// 选个json大屏作为用户登陆成功后显示的主索引大屏界面 (手动预览不触发此逻辑)
const handleLoginSuccess = async () => {
  isLoggedIn.value = true;
  try {
    const idxCfg = await getIndexScreen();
    if (idxCfg && (idxCfg.indexScreenId || idxCfg.indexScreenName)) {
      indexScreenId.value = idxCfg.indexScreenId || '';
      indexScreenName.value = idxCfg.indexScreenName || '';
    }
    if (indexScreenId.value || indexScreenName.value) {
      const target = screens.value.find(s => 
        (indexScreenId.value && s.id === indexScreenId.value) ||
        (indexScreenName.value && s.name.trim().toLowerCase() === indexScreenName.value.trim().toLowerCase())
      );
      if (target) {
        activeScreenId.value = target.id;
        screen.value = JSON.parse(JSON.stringify(target.screen));
        components.value = JSON.parse(JSON.stringify(target.components));
        selectedIds.value = [];
      }
    }
  } catch (err) {
    console.warn('[SCADA] 登录获取主索引大屏配置失败:', err);
  }
  openWindow('graphic-editor');
  fitToScreen();
};

// 进入实时大屏监控：从磁盘完全加载当前画面的已保存版本至监控窗口 (修改需保存后才在实时监控中体现)
const handleOpenPreview = async () => {
  await reloadMonitorFromDiskInternal(activeScreenId.value, false);
  openWindow('monitor-screen');
  fitToScreen();
};

const handleLogout = () => {
  logoutUser();
  pendingModuleAfterLogin.value = null;
  mdiWindows.value.forEach((w) => {
    if (!canAccessModule(w.id)) {
      w.isOpen = false;
      w.isMinimized = false;
    }
  });
  showDatasetsModal.value = false;
  showSymbolModal.value = false;
  showSaveSymbolModal.value = false;
  showPlatformModal.value = false;
  showBatchPointModal.value = false;
  showDataAssociationModal.value = false;
  showBatchAssociationModal.value = false;
  showControlModal.value = false;
  showRegulationModal.value = false;
  showDiskStorageModal.value = false;
  showSystemHealthModal.value = false;

  if (!canAccessModule(activeWindowId.value)) {
    const mon = mdiWindows.value.find(w => w.id === 'monitor-screen');
    if (mon) {
      mon.isOpen = true;
      mon.isMinimized = false;
      focusWindow('monitor-screen');
    }
  }
};

const handleModalLoginSuccess = async () => {
  showLoginModal.value = false;
  loginNotice.value = '';
  const pending = pendingModuleAfterLogin.value;
  pendingModuleAfterLogin.value = null;
  if (pending) {
    await openWindow(pending);
  }
};

const openHealthMonitor = async () => {
  if (!canAccessModule('health-monitor')) {
    pendingModuleAfterLogin.value = 'health-monitor';
    await handleOpenLoginModal('当前未登录，仅支持监控预览与实时告警，请先登录后再打开系统健康！');
    return;
  }
  showSystemHealthModal.value = true;
};

const closeStandaloneModule = async (moduleId: string) => {
  if (typeof window !== 'undefined' && (window as any).electronAPI?.isElectron) {
    try {
      if ((window as any).electronAPI?.closeModule) {
        await (window as any).electronAPI.closeModule(moduleId);
        return;
      }
    } catch (err) {
      console.warn(`[SCADA] 关闭独立模块 ${moduleId} 失败:`, err);
    }
    try {
      await windowClose();
      return;
    } catch (err) {
      console.warn(`[SCADA] 调用 windowClose 关闭模块 ${moduleId} 失败:`, err);
    }
  }
  closeWindow(moduleId);
};

const handleExitMonitorToEditor = async () => {
  if (!canAccessModule('graphic-editor')) {
    pendingModuleAfterLogin.value = 'graphic-editor';
    await handleOpenLoginModal('当前未登录，仅支持监控预览与实时告警，请先登录后再打开图形编辑模块！');
    return;
  }
  if (typeof window !== 'undefined' && (window as any).electronAPI?.isElectron) {
    try {
      if ((window as any).electronAPI?.openModule) {
        await (window as any).electronAPI.openModule('graphic-editor');
      }
    } catch (err) {
      console.warn('[SCADA] 跳转图形编辑窗口失败:', err);
    }
    await closeStandaloneModule('monitor-screen');
    return;
  }
  closeWindow('monitor-screen');
  await openWindow('graphic-editor');
};

const handleExitApp = async () => {
  if (typeof window !== 'undefined' && (window as any).electronAPI?.exitApp) {
    try {
      await (window as any).electronAPI.exitApp();
      return;
    } catch (err) {
      console.warn('[SCADA] 退出 Electron 进程失败:', err);
    }
  }
  try {
    await windowClose();
  } catch (err) {
    console.warn('[SCADA] 退出程序调用失败:', err);
  }
  logoutUser();
};

onBeforeUnmount(() => {
  if (simulationTimer) clearInterval(simulationTimer);
  if (alarmSyncTimer) clearInterval(alarmSyncTimer);
  if (daemonAlarmChannel) {
    daemonAlarmChannel.close();
    daemonAlarmChannel = null;
  }
  if (cleanupMidnightTask) cleanupMidnightTask();
  if (cleanupScreensUpdated) cleanupScreensUpdated();
  if (screensBroadcastChannel) screensBroadcastChannel.close();
  window.removeEventListener('resize', fitToScreen);
  window.removeEventListener('keydown', handleKeyDown);
  window.removeEventListener('datav:jump:screen', handleGlobalJumpEvent);
  window.removeEventListener('scada:open:control', handleGlobalScadaControlEvent);
});
</script>

<template>
  <!-- -1. 专用系统菜单弹出窗口模式 (深瑞架构：由 Electron 向上弹出的独立轻量级无边框窗口，直角设计杜绝Linux X11透明圆角四角发黑漏色) -->
  <div v-if="isStartMenuOnly" class="h-screen w-screen bg-[#f2eee3] border-2 border-[#b8ad96] rounded-none shadow-2xl text-slate-800 flex flex-col justify-between overflow-hidden select-none p-0 box-border font-sans">
    <!-- 菜单顶栏：简洁标题 -->
    <div class="px-3.5 py-2.5 bg-[#e5decb] border-b border-[#ded5bf] flex items-center justify-between text-[13.5px] font-bold text-slate-700 shrink-0">
      <span class="flex items-center gap-2 text-slate-900 font-bold">
        <span class="w-2.5 h-2.5 rounded-full bg-sky-600"></span>
        <span>系统菜单</span>
      </span>
    </div>

    <!-- 菜单项列表 (监控运行 / 图形编辑 / 全站告警 / 历史曲线 / 历史告警 / 综合报表) -->
    <div class="py-1 flex-1 overflow-y-auto divide-y divide-[#ded5bf]/40">
      <button
        v-for="item in [
          { id: 'monitor-screen', title: '监控运行', icon: Zap, color: 'text-amber-500' },
          { id: 'graphic-editor', title: '图形编辑', icon: PenTool, color: 'text-sky-600' },
          { id: 'realtime-data', title: '实时数据', icon: Activity, color: 'text-teal-600' },
          { id: 'alarm-window', title: '全站告警', icon: Bell, color: 'text-rose-500' },
          { id: 'history-curve', title: '历史曲线', icon: LineChart, color: 'text-indigo-600' },
          { id: 'history-alarm', title: '历史告警', icon: History, color: 'text-orange-500' },
          { id: 'report-window', title: '综合报表', icon: FileSpreadsheet, color: 'text-emerald-600' }
        ]"
        :key="item.id"
        @mousedown.left.prevent="handleStartMenuItemClick(item.id)"
        @click="handleStartMenuItemClick(item.id)"
        class="w-full px-3.5 py-2.5 text-left hover:bg-[#e4dcce] flex items-center justify-between transition-colors cursor-pointer text-[15px] font-medium text-slate-800 hover:text-sky-700"
      >
        <div class="flex items-center gap-3">
          <component
            :is="item.icon"
            class="w-5 h-5 shrink-0 stroke-[2]"
            :class="item.color"
          />
          <span>{{ item.title }}</span>
        </div>
      </button>
    </div>

    <!-- 底部操作区：用户登录 / 退出登录 + 退出程序 -->
    <div class="bg-[#e5decb] border-t border-[#ded5bf] divide-y divide-[#ded5bf] shrink-0">
      <button
        @mousedown.left.prevent="handleUserActionFromMenu(isLoggedIn ? 'logout' : 'open:login')"
        @click="handleUserActionFromMenu(isLoggedIn ? 'logout' : 'open:login')"
        class="w-full px-3.5 py-2.5 text-left flex items-center justify-between transition-colors cursor-pointer text-[14px] font-medium whitespace-nowrap"
        :class="isLoggedIn ? 'hover:bg-amber-50 text-amber-700 hover:text-amber-800' : 'hover:bg-[#dcd3bc] text-sky-700 hover:text-sky-800'"
        :title="isLoggedIn ? `退出当前登录 (${currentUser.name})` : '打开用户登录窗口'"
      >
        <div class="flex items-center gap-2.5 min-w-0">
          <LogOut v-if="isLoggedIn" class="w-4 h-4 shrink-0 text-amber-600" />
          <User v-else class="w-4 h-4 shrink-0 text-sky-600" />
          <span class="whitespace-nowrap">{{ isLoggedIn ? '退出登录' : '用户登录' }}</span>
        </div>
        <span v-if="isLoggedIn" class="text-[12px] text-slate-600 truncate max-w-[96px]">{{ currentUser.name }}</span>
      </button>
      <button
        @click="handleExitApp"
        class="w-full px-3.5 py-2.5 text-left hover:bg-rose-50 text-rose-600 hover:text-rose-700 flex items-center justify-between transition-colors cursor-pointer text-[14px] font-medium whitespace-nowrap"
        title="安全退出系统"
      >
        <div class="flex items-center gap-2.5">
          <Power class="w-4 h-4 shrink-0 text-rose-500" />
          <span class="whitespace-nowrap">退出程序</span>
        </div>
        <span class="text-[12px] text-rose-400 font-mono">Alt+F4</span>
      </button>
    </div>
  </div>

  <!-- -2. 专用用户菜单弹出窗口模式 (深瑞架构：由 Electron 向上弹出的独立轻量级无边框窗口，位于右下角，保证最上层显示，直角设计杜绝黑角) -->
  <div v-else-if="isUserMenuOnly" class="h-screen w-screen bg-[#f2eee3] border-2 border-[#b8ad96] rounded-none shadow-2xl text-slate-800 flex flex-col overflow-hidden select-none p-0 box-border tracking-wide font-sans">
    <div class="px-3.5 py-2.5 bg-[#e5decb] border-b border-[#ded5bf] shrink-0">
      <div class="font-bold text-[14px] leading-5 text-slate-900 whitespace-nowrap truncate">{{ isLoggedIn ? currentUser.name : '未登录' }}</div>
    </div>
    <div class="divide-y divide-[#ded5bf]">
      <button
        @mousedown.left.prevent="handleUserActionFromMenu('open:login')"
        @click="handleUserActionFromMenu('open:login')"
        class="w-full h-11 px-3.5 text-left hover:bg-[#e4dcce] flex items-center gap-2.5 cursor-pointer text-slate-800 font-medium text-[14px] whitespace-nowrap"
      >
        <User class="w-4 h-4 shrink-0 text-sky-600 stroke-[2]" />
        <span class="whitespace-nowrap">{{ isLoggedIn ? '切换用户' : '用户登录' }}</span>
      </button>
      <button
        v-if="isLoggedIn"
        @mousedown.left.prevent="handleUserActionFromMenu('logout')"
        @click="handleUserActionFromMenu('logout')"
        class="w-full h-11 px-3.5 text-left hover:bg-rose-50 text-rose-600 flex items-center gap-2.5 cursor-pointer font-medium text-[14px] whitespace-nowrap"
      >
        <LogOut class="w-4 h-4 shrink-0 text-rose-500 stroke-[2]" />
        <span class="whitespace-nowrap">注销登录</span>
      </button>
    </div>
  </div>

  <!-- 0. 总管底栏进程模式 (深瑞架构：常驻系统底部，只有一个底栏，纯净无遮挡) -->
  <div v-else-if="isDaemonBarOnly" class="h-full w-full overflow-hidden bg-[#ebe4d4]">
    <PrsBottomBar
      :activeWindowId="activeWindowId"
      :unconfirmedAlarmCount="globalUnconfirmedAlarmCount"
      :safetyDays="safetyDays"
      @open:window="openWindow"
      @toggle:window="openWindow"
      @close:window="closeWindow"
      @logout="handleLogout"
      @open:login="handleOpenLoginModal('')"
      @open:health="openWindow('health-monitor')"
      @exit:app="handleExitApp"
    />
  </div>

  <!-- 1. 独立子模块窗口模式 (深瑞架构：由 Electron 打开独立操作系统窗口时直接全屏渲染对应子模块，留出底栏 44px 空间，彻底防止画面列表被遮挡) -->
  <div v-else-if="standaloneModuleId" class="fixed top-0 left-0 right-0 bottom-11 overflow-hidden bg-[#edf0f5] text-slate-900 font-sans select-none">
    <!-- 等待 Electron 主进程登录态同步完成，杜绝已登录打开子模块时登录/切换用户弹框一闪而过 -->
    <div
      v-if="!isAuthReady && !canAccessModule(standaloneModuleId)"
      class="w-full h-full"
      :style="{ backgroundColor: standaloneModuleId === 'graphic-editor' ? '#0b132b' : '#080f1e' }"
    />
    <!-- 未登录时除监控预览与实时告警外均提示需登录 -->
    <LoginModal
      v-else-if="!canAccessModule(standaloneModuleId)"
      :notice="`当前未登录，仅支持监控预览与实时告警，请先登录后再打开${MODULE_TITLES[standaloneModuleId] || '该模块'}！`"
      @close="closeStandaloneModule(standaloneModuleId)"
      @success="() => {}"
      @logout="handleLogout"
    />

    <!-- 监控运行 -->
    <div v-else-if="standaloneModuleId === 'monitor-screen'" class="w-full h-full relative bg-[#080f1e] overflow-hidden">
      <PreviewScreen
        v-if="!isBootLoading"
        :screen="monitorScreen"
        :components="monitorComponents"
        :datasets="datasets"
        :isStreaming="isStreaming"
        :screens="screens"
        :activeScreenId="monitorActiveScreenId"
        :indexScreenId="indexScreenId"
        :indexScreenName="indexScreenName"
        :isEmbedded="true"
        :reloadKey="monitorReloadKey"
        @close="closeStandaloneModule('monitor-screen')"
        @exit:to-editor="handleExitMonitorToEditor"
        @toggle:streaming="isStreaming = !isStreaming"
        @switch:screen="handleMonitorSwitchScreen"
        @reload:current-screen="handleReloadCurrentMonitorScreen"
        @logout="handleLogout"
        @open:alarm="openWindow('alarm-window')"
        @open:window="openWindow"
        @reorder:screens="handleReorderScreens"
      />
      <div
        v-if="isBootLoading"
        class="absolute inset-0 bg-[#080f1e] z-50 flex flex-col items-center justify-center select-none pointer-events-none"
      >
        <div class="text-sm font-medium tracking-wider text-slate-300 mb-3">系统就绪载入中...</div>
        <div class="w-48 h-1 bg-[#1e293b] rounded-full overflow-hidden relative">
          <div class="absolute inset-y-0 left-0 bg-[#0284c7] rounded-full w-2/5 animate-pulse" />
        </div>
      </div>
    </div>

    <!-- 图形编辑工作台 -->
    <div v-else-if="standaloneModuleId === 'graphic-editor'" class="w-full h-full flex flex-col bg-slate-100 text-slate-800 overflow-hidden font-sans select-none">
      <Navbar
        :screen="screen"
        :zoom="zoom"
        :isStreaming="isStreaming"
        :canUndo="canUndo"
        :canRedo="canRedo"
        :drawTool="drawTool"
        :activeShapeType="activeShapeType"
        :selectedIds="selectedIds"
        :selectedComponents="selectedComponents"
        :showGrid="showGrid"
        :gridSize="gridSize"
        :snapToGrid="snapToGrid"
        :orthogonalLock="orthogonalLock"
        :showRuler="showRuler"
        :isMaximized="true"
        :drawingPreset="drawingPreset"
        @update:drawing-style="handleUpdateDrawingStyle"
        @update:screen="screen = $event; recordHistory();"
        @update:zoom="zoom = $event"
        @update:drawTool="drawTool = $event"
        @select:shape="handleSelectBasicShape"
        @update:showGrid="showGrid = $event"
        @update:gridSize="gridSize = $event"
        @update:snapToGrid="snapToGrid = $event"
        @update:orthogonalLock="orthogonalLock = $event"
        @update:showRuler="showRuler = $event"
        @toggle:streaming="isStreaming = !isStreaming"
        @save:screen="handleSaveCurrentScreenToDisk"
        @open:preview="handleOpenPreview"
        @open:datasets="showDatasetsModal = true"
        @open:control="showControlModal = true; controlInitialDeviceId = undefined;"
        @open:disk-storage="showDiskStorageModal = true"
        @open:symbols="showSymbolModal = true"
        @open:platform="showPlatformModal = true"
        @open:login="showLoginModal = true"
        @open:window="openWindow"
        @exit:app="handleExitApp"
        @tile:windows="() => {}"
        @cascade:windows="() => {}"
        @load:template="handleSwitchScreen"
        @clear:canvas="handleClearCanvas"
        @fit:screen="fitToScreen"
        @undo="handleUndo"
        @redo="handleRedo"
        @align="handleAlignComponent"
        @group="handleGroup"
        @ungroup="handleUngroup"
        @lock="handleLockSelected"
        @unlock="handleUnlockSelected"
        @save:symbol="() => handleOpenSaveSymbolModal(selectedComponents)"
        @center:all="fitToScreen"
        @snap:all="handleSnapAllToGrid"
      />

      <!-- Main Workspace Studio (Sidebar + Canvas + ScreenManagerBar) -->
      <div class="flex-1 flex overflow-hidden relative">
        <!-- Left Sidebar Navigation Tabs -->
        <div class="w-11 shrink-0 bg-[#f7f5ef] border-r border-[#e1ddd4] flex flex-col items-center py-2.5 gap-2.5 z-30">
          <button
            @click="leftSidebarTab = 'palette'"
            class="w-8 h-8 rounded-lg flex items-center justify-center transition-all cursor-pointer"
            :class="leftSidebarTab === 'palette' 
              ? 'bg-[#efeae0] text-sky-700 border border-[#ded8cc] font-medium' 
              : 'text-slate-500 hover:text-slate-900 hover:bg-[#e4ded2]'"
            title="图元浏览器"
          >
            <Box class="w-4.5 h-4.5 stroke-[2]" />
          </button>
          <button
            @click="leftSidebarTab = 'layers'"
            class="w-8 h-8 rounded-lg flex items-center justify-center transition-all cursor-pointer relative"
            :class="leftSidebarTab === 'layers' 
              ? 'bg-[#efeae0] text-sky-700 border border-[#ded8cc] font-medium' 
              : 'text-slate-500 hover:text-slate-900 hover:bg-[#e4ded2]'"
            title="图层管理"
          >
            <Layers class="w-4.5 h-4.5 stroke-[2]" />
            <span 
              v-if="components.length > 0" 
              class="absolute -top-1 -right-1 w-3.5 h-3.5 rounded-full bg-sky-600 text-white text-[8px] font-mono font-medium flex items-center justify-center"
            >
              {{ components.length }}
            </span>
          </button>
        </div>

        <!-- Left Tab Pane -->
        <ComponentPalette
          v-if="leftSidebarTab === 'palette'"
          @add:component="handleAddComponentFromPalette"
          @open:symbol-modal="showSymbolModal = true"
        />
        <LayerManager
          v-else
          :components="components"
          :selectedIds="selectedIds"
          @select="selectedIds = $event"
          @update:component="c => handleUpdateComponent(c, true)"
          @duplicate="handleDuplicate"
          @delete="handleDelete"
          @bring:front="handleBringToFront"
          @send:back="handleSendToBack"
          @move:up="handleMoveUp"
          @move:down="handleMoveDown"
        />

        <!-- Center Workspace Canvas + Bottom ScreenManagerBar -->
        <div class="flex-1 min-w-0 flex flex-col overflow-hidden relative bg-black">
          <CanvasEditor
            ref="canvasEditorRef"
            :screen="screen"
            :components="components"
            :selectedIds="selectedIds"
            :zoom="zoom"
            :datasets="datasets"
            :drawTool="drawTool"
            :activeComponentDef="activePlacementDef"
            :canPaste="clipboard.length > 0"
            :showGrid="showGrid"
            :gridSize="gridSize"
            :snapToGrid="snapToGrid"
            :orthogonalLock="orthogonalLock"
            :showRuler="showRuler"
            :drawingPreset="drawingPreset"
            @update:zoom="zoom = $event"
            @update:screen="screen = $event; recordHistory();"
            @update:drawTool="drawTool = $event"
            @select="selectedIds = $event"
            @update:component="c => handleUpdateComponent(c, false)"
            @update:components="cs => handleUpdateComponents(cs, false)"
            @add:component:at="handleAddComponentAt"
            @copy="handleCopy"
            @cut="handleCut"
            @paste="handlePaste"
            @duplicate="handleDuplicate"
            @delete="handleDelete"
            @bring:front="handleBringToFront"
            @send:back="handleSendToBack"
            @move:up="handleMoveUp"
            @move:down="handleMoveDown"
            @align="handleAlignComponent"
            @group="handleGroup"
            @ungroup="handleUngroup"
            @save:symbol="handleOpenSaveSymbolModal"
            @undo="handleUndo"
            @redo="handleRedo"
            @finish:draw="handleFinishDraw"
            @open:property-inspector="showPropertyInspector = true"
            @open:data-association="handleOpenDataAssociation"
            @open:batch-association="handleOpenBatchAssociation"
            @open:control-modal="handleOpenControlModalFromApp"
            @commit:history="recordHistory"
          />

          <ScreenManagerBar
            :screens="screens"
            :activeScreenId="activeScreenId"
            :storageDir="storageDirectory"
            :diskFileCount="diskFileCount"
            :isSavingDisk="isSavingDisk"
            :indexScreenId="indexScreenId"
            :indexScreenName="indexScreenName"
            @switch:screen="handleSwitchScreen"
            @add:screen="handleAddScreen"
            @duplicate:screen="handleDuplicateScreen"
            @rename:screen="handleRenameScreen"
            @delete:screen="handleDeleteScreen"
            @open:disk-storage="showDiskStorageModal = true"
            @save:current-disk="handleSaveCurrentScreenToDisk"
            @set:index-screen="handleSetIndexScreen"
            @reorder:screens="handleReorderScreens"
          />
        </div>

        <!-- Right PropertyInspector -->
        <PropertyInspector
          v-if="showPropertyInspector && selectedIds.length > 0"
          ref="propertyInspectorRef"
          :component="selectedComponent"
          :selectedComponents="selectedComponents"
          :screen="screen"
          :datasets="datasets"
          :screens="screens"
          @close="showPropertyInspector = false"
          @update:component="c => handleUpdateComponent(c, true)"
          @update:components="cs => handleUpdateComponents(cs, true)"
          @update:datasets="datasets = $event"
          @update:screen="screen = $event; recordHistory();"
          @align:component="handleAlignComponent"
          @group="handleGroup"
          @ungroup="handleUngroup"
          @save:symbol="handleOpenSaveSymbolModal"
          @delete="handleDeleteBatch"
          @open:batch:points="showBatchPointModal = true"
          @open:data-association="handleOpenDataAssociation"
          @open:control="(devId) => { controlInitialDeviceId = devId; showControlModal = true; }"
        />
      </div>
    </div>

    <!-- 全站实时告警中心 -->
    <RealtimeAlarmModal
      v-else-if="standaloneModuleId === 'alarm-window'"
      :visible="true"
      :isEmbedded="true"
      @close="closeStandaloneModule('alarm-window')"
    />

    <!-- 历史告警检索 -->
    <HistoryAlarmModal
      v-else-if="standaloneModuleId === 'history-alarm'"
      :visible="true"
      :isEmbedded="true"
      @close="closeStandaloneModule('history-alarm')"
    />

    <!-- 历史曲线分析 -->
    <HistoryCurveModal
      v-else-if="standaloneModuleId === 'history-curve'"
      :visible="true"
      :isEmbedded="true"
      @close="closeStandaloneModule('history-curve')"
    />

    <!-- 综合运行报表 -->
    <ReportManagerModal
      v-else-if="standaloneModuleId === 'report-window'"
      :visible="true"
      :isEmbedded="true"
      @close="closeStandaloneModule('report-window')"
    />

    <!-- 实时数据 (深瑞微机监控与实时库) -->
    <RealtimeDataModal
      v-else-if="standaloneModuleId === 'realtime-data'"
      :visible="true"
      :isEmbedded="true"
      @close="closeStandaloneModule('realtime-data')"
    />

    <!-- 系统健康与黑匣子 -->
    <SystemHealthModal
      v-else-if="standaloneModuleId === 'health-monitor'"
      :visible="true"
      @close="closeStandaloneModule('health-monitor')"
    />
  </div>

  <!-- 2. SCADA Master Studio Workspace - GE-SCADA 多组态 MDI 独立窗口系统 (护眼偏暖白底色，未登录默认可看监控预览和实时告警) -->
  <div v-else class="h-screen w-screen fixed inset-0 overflow-hidden bg-[#e5e7eb] text-slate-900 font-sans select-none">
    <!-- Desktop Area (from top to calc(100vh - 44px)) 护眼柔和暖白底色，杜绝刺眼纯白与冷黑大背景 -->
    <div class="fixed top-0 left-0 right-0 bottom-11 overflow-hidden bg-[#edf0f5]">
      <!-- ======================================================== -->
      <!-- A. 组态窗口 1: 图形编辑界面 (Graphic Editor)             -->
      <!-- ======================================================== -->
      <MdiWindow
        :id="'graphic-editor'"
        :title="'图形编辑界面 (SCADA Studio)'"
        :subtitle="currentScreenItem.name"
        :icon="PenTool"
        :isOpen="getWindow('graphic-editor').isOpen"
        :isMinimized="getWindow('graphic-editor').isMinimized"
        :isMaximized="getWindow('graphic-editor').isMaximized"
        :zIndex="getWindow('graphic-editor').zIndex"
        :x="getWindow('graphic-editor').x"
        :y="getWindow('graphic-editor').y"
        :width="getWindow('graphic-editor').width"
        :height="getWindow('graphic-editor').height"
        :headerTheme="'white'"
        :hideHeaderWhenMaximized="true"
        @focus="focusWindow('graphic-editor')"
        @close="closeWindow('graphic-editor')"
        @minimize="minimizeWindow('graphic-editor')"
        @maximize="maximizeWindow('graphic-editor')"
        @restore="restoreWindow('graphic-editor')"
        @update:x="val => updateWindowCoord('graphic-editor', 'x', val)"
        @update:y="val => updateWindowCoord('graphic-editor', 'y', val)"
        @update:width="val => updateWindowCoord('graphic-editor', 'width', val)"
        @update:height="val => updateWindowCoord('graphic-editor', 'height', val)"
        @update:isMaximized="val => updateWindowProp('graphic-editor', 'isMaximized', val)"
        @update:isMinimized="val => updateWindowProp('graphic-editor', 'isMinimized', val)"
      >
        <div class="w-full h-full flex flex-col bg-slate-100 text-slate-800 overflow-hidden font-sans select-none">
          <!-- Top Navbar (KND科能达 白色主题菜单与工具栏，最大化时自动平衡 Electron 顶栏) -->
          <Navbar
            :screen="screen"
            :zoom="zoom"
            :isStreaming="isStreaming"
            :canUndo="canUndo"
            :canRedo="canRedo"
            :drawTool="drawTool"
            :activeShapeType="activeShapeType"
            :selectedIds="selectedIds"
            :selectedComponents="selectedComponents"
            :showGrid="showGrid"
            :gridSize="gridSize"
            :snapToGrid="snapToGrid"
            :orthogonalLock="orthogonalLock"
            :showRuler="showRuler"
            :isMaximized="getWindow('graphic-editor').isMaximized"
            :drawingPreset="drawingPreset"
            @update:drawing-style="handleUpdateDrawingStyle"
            @minimize:window="minimizeWindow('graphic-editor')"
            @restore:window="restoreWindow('graphic-editor')"
            @maximize:window="maximizeWindow('graphic-editor')"
            @close:window="closeWindow('graphic-editor')"
            @update:screen="screen = $event; recordHistory();"
            @update:zoom="zoom = $event"
            @update:drawTool="drawTool = $event"
            @select:shape="handleSelectBasicShape"
            @update:showGrid="showGrid = $event"
            @update:gridSize="gridSize = $event"
            @update:snapToGrid="snapToGrid = $event"
            @update:orthogonalLock="orthogonalLock = $event"
            @update:showRuler="showRuler = $event"
            @toggle:streaming="isStreaming = !isStreaming"
            @save:screen="handleSaveCurrentScreenToDisk"
            @open:preview="handleOpenPreview"
            @open:datasets="showDatasetsModal = true"
            @open:control="showControlModal = true; controlInitialDeviceId = undefined;"
            @open:disk-storage="showDiskStorageModal = true"
            @open:symbols="showSymbolModal = true"
            @open:platform="showPlatformModal = true"
            @open:login="showLoginModal = true"
            @open:window="openWindow"
            @exit:app="handleExitApp"
            @tile:windows="tileWindows"
            @cascade:windows="cascadeWindows"
            @load:template="handleSwitchScreen"
            @clear:canvas="handleClearCanvas"
            @fit:screen="fitToScreen"
            @undo="handleUndo"
            @redo="handleRedo"
            @align="handleAlignComponent"
            @group="handleGroup"
            @ungroup="handleUngroup"
            @lock="handleLockSelected"
            @unlock="handleUnlockSelected"
            @save:symbol="() => handleOpenSaveSymbolModal(selectedComponents)"
            @center:all="fitToScreen"
            @snap:all="handleSnapAllToGrid"
          />

          <!-- Main Workspace Studio (Sidebar + Canvas + ScreenManagerBar) -->
          <div class="flex-1 flex overflow-hidden relative">
            <!-- Left Sidebar Navigation Tabs -->
            <div class="w-11 shrink-0 bg-[#f7f5ef] border-r border-[#e1ddd4] flex flex-col items-center py-2.5 gap-2.5 z-30">
              <button
                @click="leftSidebarTab = 'palette'"
                class="w-8 h-8 rounded-lg flex items-center justify-center transition-all cursor-pointer"
                :class="leftSidebarTab === 'palette' 
                  ? 'bg-[#efeae0] text-sky-700 border border-[#ded8cc] font-medium' 
                  : 'text-slate-500 hover:text-slate-900 hover:bg-[#e4ded2]'"
                title="图元浏览器"
              >
                <Box class="w-4.5 h-4.5 stroke-[2]" />
              </button>
              <button
                @click="leftSidebarTab = 'layers'"
                class="w-8 h-8 rounded-lg flex items-center justify-center transition-all cursor-pointer relative"
                :class="leftSidebarTab === 'layers' 
                  ? 'bg-[#efeae0] text-sky-700 border border-[#ded8cc] font-medium' 
                  : 'text-slate-500 hover:text-slate-900 hover:bg-[#e4ded2]'"
                title="图层管理"
              >
                <Layers class="w-4.5 h-4.5 stroke-[2]" />
                <span 
                  v-if="components.length > 0" 
                  class="absolute -top-1 -right-1 w-3.5 h-3.5 rounded-full bg-sky-600 text-white text-[8px] font-mono font-medium flex items-center justify-center"
                >
                  {{ components.length }}
                </span>
              </button>
            </div>

            <!-- Left Tab Pane -->
            <ComponentPalette
              v-if="leftSidebarTab === 'palette'"
              @add:component="handleAddComponentFromPalette"
              @open:symbol-modal="showSymbolModal = true"
            />
            <LayerManager
              v-else
              :components="components"
              :selectedIds="selectedIds"
              @select="selectedIds = $event"
              @update:component="c => handleUpdateComponent(c, true)"
              @duplicate="handleDuplicate"
              @delete="handleDelete"
              @bring:front="handleBringToFront"
              @send:back="handleSendToBack"
              @move:up="handleMoveUp"
              @move:down="handleMoveDown"
            />

            <!-- Center Workspace Canvas + Bottom ScreenManagerBar -->
            <div class="flex-1 min-w-0 flex flex-col overflow-hidden relative bg-black">
              <CanvasEditor
                ref="canvasEditorRef"
                :screen="screen"
                :components="components"
                :selectedIds="selectedIds"
                :zoom="zoom"
                :datasets="datasets"
                :drawTool="drawTool"
                :activeComponentDef="activePlacementDef"
                :canPaste="clipboard.length > 0"
                :showGrid="showGrid"
                :gridSize="gridSize"
                :snapToGrid="snapToGrid"
                :orthogonalLock="orthogonalLock"
                :showRuler="showRuler"
                :drawingPreset="drawingPreset"
                @update:zoom="zoom = $event"
                @update:screen="screen = $event; recordHistory();"
                @update:drawTool="drawTool = $event"
                @select="selectedIds = $event"
                @update:component="c => handleUpdateComponent(c, false)"
                @update:components="cs => handleUpdateComponents(cs, false)"
                @add:component:at="handleAddComponentAt"
                @copy="handleCopy"
                @cut="handleCut"
                @paste="handlePaste"
                @duplicate="handleDuplicate"
                @delete="handleDelete"
                @bring:front="handleBringToFront"
                @send:back="handleSendToBack"
                @move:up="handleMoveUp"
                @move:down="handleMoveDown"
                @align="handleAlignComponent"
                @group="handleGroup"
                @ungroup="handleUngroup"
                @save:symbol="handleOpenSaveSymbolModal"
                @undo="handleUndo"
                @redo="handleRedo"
                @finish:draw="handleFinishDraw"
                @open:property-inspector="showPropertyInspector = true"
                @open:data-association="handleOpenDataAssociation"
                @open:batch-association="handleOpenBatchAssociation"
                @open:control-modal="handleOpenControlModalFromApp"
                @commit:history="recordHistory"
              />

              <ScreenManagerBar
                :screens="screens"
                :activeScreenId="activeScreenId"
                :storageDir="storageDirectory"
                :diskFileCount="diskFileCount"
                :isSavingDisk="isSavingDisk"
                :indexScreenId="indexScreenId"
                :indexScreenName="indexScreenName"
                @switch:screen="handleSwitchScreen"
                @add:screen="handleAddScreen"
                @duplicate:screen="handleDuplicateScreen"
                @rename:screen="handleRenameScreen"
                @delete:screen="handleDeleteScreen"
                @open:disk-storage="showDiskStorageModal = true"
                @save:current-disk="handleSaveCurrentScreenToDisk"
                @set:index-screen="handleSetIndexScreen"
                @reorder:screens="handleReorderScreens"
              />
            </div>

            <!-- Right PropertyInspector -->
            <PropertyInspector
              v-if="showPropertyInspector && selectedIds.length > 0"
              ref="propertyInspectorRef"
              :component="selectedComponent"
              :selectedComponents="selectedComponents"
              :screen="screen"
              :datasets="datasets"
              :screens="screens"
              @close="showPropertyInspector = false"
              @update:component="c => handleUpdateComponent(c, true)"
              @update:components="cs => handleUpdateComponents(cs, true)"
              @update:datasets="datasets = $event"
              @update:screen="screen = $event; recordHistory();"
              @align:component="handleAlignComponent"
              @group="handleGroup"
              @ungroup="handleUngroup"
              @save:symbol="handleOpenSaveSymbolModal"
              @delete="handleDeleteBatch"
              @open:batch:points="showBatchPointModal = true"
              @open:data-association="handleOpenDataAssociation"
              @open:control="(devId) => { controlInitialDeviceId = devId; showControlModal = true; }"
            />
          </div>
        </div>
      </MdiWindow>

      <!-- ======================================================== -->
      <!-- B. 组态窗口 2: 实时监控主接线 (SCADA Monitoring)         -->
      <!-- ======================================================== -->
      <MdiWindow
        :id="'monitor-screen'"
        :title="'实时监控'"
        :subtitle="''"
        :icon="Zap"
        :isOpen="getWindow('monitor-screen').isOpen"
        :isMinimized="getWindow('monitor-screen').isMinimized"
        :isMaximized="getWindow('monitor-screen').isMaximized"
        :zIndex="getWindow('monitor-screen').zIndex"
        :x="getWindow('monitor-screen').x"
        :y="getWindow('monitor-screen').y"
        :width="getWindow('monitor-screen').width"
        :height="getWindow('monitor-screen').height"
        :headerTheme="'white'"
        @focus="focusWindow('monitor-screen')"
        @close="closeWindow('monitor-screen')"
        @minimize="minimizeWindow('monitor-screen')"
        @maximize="maximizeWindow('monitor-screen')"
        @restore="restoreWindow('monitor-screen')"
        @update:x="val => updateWindowCoord('monitor-screen', 'x', val)"
        @update:y="val => updateWindowCoord('monitor-screen', 'y', val)"
        @update:width="val => updateWindowCoord('monitor-screen', 'width', val)"
        @update:height="val => updateWindowCoord('monitor-screen', 'height', val)"
        @update:isMaximized="val => updateWindowProp('monitor-screen', 'isMaximized', val)"
        @update:isMinimized="val => updateWindowProp('monitor-screen', 'isMinimized', val)"
      >
        <div class="w-full h-full relative overflow-hidden bg-[#080f1e]">
          <PreviewScreen
            :screen="monitorScreen"
            :components="monitorComponents"
            :datasets="datasets"
            :isStreaming="isStreaming"
            :screens="screens"
            :activeScreenId="monitorActiveScreenId"
            :indexScreenId="indexScreenId"
            :indexScreenName="indexScreenName"
            :isEmbedded="true"
            :reloadKey="monitorReloadKey"
            @close="closeWindow('monitor-screen')"
            @exit:to-editor="handleExitMonitorToEditor"
            @toggle:streaming="isStreaming = !isStreaming"
            @switch:screen="handleMonitorSwitchScreen"
            @reload:current-screen="handleReloadCurrentMonitorScreen"
            @logout="handleLogout"
            @open:alarm="openWindow('alarm-window')"
            @open:window="openWindow"
            @reorder:screens="handleReorderScreens"
          />
          <!-- 极速冷启动闪烁屏蔽帘：在确认真实主索引大屏解析完成前提供平滑暗黑背景，彻底杜绝一次系统图一闪而过 -->
          <div 
            v-if="isBootLoading"
            class="absolute inset-0 bg-[#080f1e] z-50 flex flex-col items-center justify-center select-none pointer-events-none transition-opacity duration-300"
          >
            <div class="flex items-center gap-3 mb-4">
              <div class="w-7 h-7 rounded-md bg-[#d81e06] text-white flex items-center justify-center font-bold text-sm shadow-[0_0_10px_rgba(216,30,6,0.5)]">K</div>
              <span class="text-sm font-bold tracking-wider text-slate-200">系统就绪载入中...</span>
            </div>
            <div class="w-48 h-1 bg-[#1e293b] rounded-full overflow-hidden relative">
              <div class="absolute inset-y-0 left-0 bg-[#0284c7] rounded-full w-2/5 animate-pulse" />
            </div>
          </div>
        </div>
      </MdiWindow>

      <!-- ======================================================== -->
      <!-- C. 独立告警窗口: 全站告警 (可任意拖动/独立打开关闭/白色主题) -->
      <!-- ======================================================== -->
      <MdiWindow
        :id="'alarm-window'"
        :title="'全站告警'"
        :subtitle="''"
        :icon="Bell"
        :isOpen="getWindow('alarm-window').isOpen"
        :isMinimized="getWindow('alarm-window').isMinimized"
        :isMaximized="getWindow('alarm-window').isMaximized"
        :zIndex="getWindow('alarm-window').zIndex"
        :x="getWindow('alarm-window').x"
        :y="getWindow('alarm-window').y"
        :width="getWindow('alarm-window').width"
        :height="getWindow('alarm-window').height"
        :headerTheme="'white'"
        @focus="focusWindow('alarm-window')"
        @close="closeWindow('alarm-window')"
        @minimize="minimizeWindow('alarm-window')"
        @maximize="maximizeWindow('alarm-window')"
        @restore="restoreWindow('alarm-window')"
        @update:x="val => updateWindowCoord('alarm-window', 'x', val)"
        @update:y="val => updateWindowCoord('alarm-window', 'y', val)"
        @update:width="val => updateWindowCoord('alarm-window', 'width', val)"
        @update:height="val => updateWindowCoord('alarm-window', 'height', val)"
        @update:isMaximized="val => updateWindowProp('alarm-window', 'isMaximized', val)"
        @update:isMinimized="val => updateWindowProp('alarm-window', 'isMinimized', val)"
      >
        <RealtimeAlarmModal
          :visible="getWindow('alarm-window').isOpen && !getWindow('alarm-window').isMinimized"
          :isEmbedded="true"
          @close="closeWindow('alarm-window')"
        />
      </MdiWindow>

      <!-- ======================================================== -->
      <!-- D. 独立窗口: 历史曲线 (可任意拖动/独立打开关闭/白色主题)    -->
      <!-- ======================================================== -->
      <MdiWindow
        :id="'history-curve'"
        :title="'历史曲线'"
        :subtitle="''"
        :icon="LineChart"
        :isOpen="getWindow('history-curve').isOpen"
        :isMinimized="getWindow('history-curve').isMinimized"
        :isMaximized="getWindow('history-curve').isMaximized"
        :zIndex="getWindow('history-curve').zIndex"
        :x="getWindow('history-curve').x"
        :y="getWindow('history-curve').y"
        :width="getWindow('history-curve').width"
        :height="getWindow('history-curve').height"
        :headerTheme="'white'"
        @focus="focusWindow('history-curve')"
        @close="closeWindow('history-curve')"
        @minimize="minimizeWindow('history-curve')"
        @maximize="maximizeWindow('history-curve')"
        @restore="restoreWindow('history-curve')"
        @update:x="val => updateWindowCoord('history-curve', 'x', val)"
        @update:y="val => updateWindowCoord('history-curve', 'y', val)"
        @update:width="val => updateWindowCoord('history-curve', 'width', val)"
        @update:height="val => updateWindowCoord('history-curve', 'height', val)"
        @update:isMaximized="val => updateWindowProp('history-curve', 'isMaximized', val)"
        @update:isMinimized="val => updateWindowProp('history-curve', 'isMinimized', val)"
      >
        <HistoryCurveModal
          :visible="true"
          :isEmbedded="true"
          @close="closeWindow('history-curve')"
        />
      </MdiWindow>

      <!-- ======================================================== -->
      <!-- E. 独立窗口: 历史告警 (可任意拖动/独立打开关闭/白色主题)    -->
      <!-- ======================================================== -->
      <MdiWindow
        :id="'history-alarm'"
        :title="'历史告警'"
        :subtitle="''"
        :icon="History"
        :isOpen="getWindow('history-alarm').isOpen"
        :isMinimized="getWindow('history-alarm').isMinimized"
        :isMaximized="getWindow('history-alarm').isMaximized"
        :zIndex="getWindow('history-alarm').zIndex"
        :x="getWindow('history-alarm').x"
        :y="getWindow('history-alarm').y"
        :width="getWindow('history-alarm').width"
        :height="getWindow('history-alarm').height"
        :headerTheme="'white'"
        @focus="focusWindow('history-alarm')"
        @close="closeWindow('history-alarm')"
        @minimize="minimizeWindow('history-alarm')"
        @maximize="maximizeWindow('history-alarm')"
        @restore="restoreWindow('history-alarm')"
        @update:x="val => updateWindowCoord('history-alarm', 'x', val)"
        @update:y="val => updateWindowCoord('history-alarm', 'y', val)"
        @update:width="val => updateWindowCoord('history-alarm', 'width', val)"
        @update:height="val => updateWindowCoord('history-alarm', 'height', val)"
        @update:isMaximized="val => updateWindowProp('history-alarm', 'isMaximized', val)"
        @update:isMinimized="val => updateWindowProp('history-alarm', 'isMinimized', val)"
      >
        <HistoryAlarmModal
          :visible="true"
          :isEmbedded="true"
          @close="closeWindow('history-alarm')"
        />
      </MdiWindow>

      <!-- ======================================================== -->
      <!-- F. 独立窗口: 报表 (可任意拖动/独立打开关闭/白色主题)        -->
      <!-- ======================================================== -->
      <MdiWindow
        :id="'report-window'"
        :title="'报表'"
        :subtitle="''"
        :icon="FileSpreadsheet"
        :isOpen="getWindow('report-window').isOpen"
        :isMinimized="getWindow('report-window').isMinimized"
        :isMaximized="getWindow('report-window').isMaximized"
        :zIndex="getWindow('report-window').zIndex"
        :x="getWindow('report-window').x"
        :y="getWindow('report-window').y"
        :width="getWindow('report-window').width"
        :height="getWindow('report-window').height"
        :headerTheme="'white'"
        @focus="focusWindow('report-window')"
        @close="closeWindow('report-window')"
        @minimize="minimizeWindow('report-window')"
        @maximize="maximizeWindow('report-window')"
        @restore="restoreWindow('report-window')"
        @update:x="val => updateWindowCoord('report-window', 'x', val)"
        @update:y="val => updateWindowCoord('report-window', 'y', val)"
        @update:width="val => updateWindowCoord('report-window', 'width', val)"
        @update:height="val => updateWindowCoord('report-window', 'height', val)"
        @update:isMaximized="val => updateWindowProp('report-window', 'isMaximized', val)"
        @update:isMinimized="val => updateWindowProp('report-window', 'isMinimized', val)"
      >
        <ReportManagerModal
          :visible="true"
          :isEmbedded="true"
          @close="closeWindow('report-window')"
        />
      </MdiWindow>

      <!-- ======================================================== -->
      <!-- G. 独立窗口: 实时数据 (深瑞实时库风格/米白主题)              -->
      <!-- ======================================================== -->
      <MdiWindow
        :id="'realtime-data'"
        :title="'实时数据'"
        :subtitle="''"
        :icon="Activity"
        :isOpen="getWindow('realtime-data').isOpen"
        :isMinimized="getWindow('realtime-data').isMinimized"
        :isMaximized="getWindow('realtime-data').isMaximized"
        :zIndex="getWindow('realtime-data').zIndex"
        :x="getWindow('realtime-data').x"
        :y="getWindow('realtime-data').y"
        :width="getWindow('realtime-data').width"
        :height="getWindow('realtime-data').height"
        :headerTheme="'white'"
        @focus="focusWindow('realtime-data')"
        @close="closeWindow('realtime-data')"
        @minimize="minimizeWindow('realtime-data')"
        @maximize="maximizeWindow('realtime-data')"
        @restore="restoreWindow('realtime-data')"
        @update:x="val => updateWindowCoord('realtime-data', 'x', val)"
        @update:y="val => updateWindowCoord('realtime-data', 'y', val)"
        @update:width="val => updateWindowCoord('realtime-data', 'width', val)"
        @update:height="val => updateWindowCoord('realtime-data', 'height', val)"
        @update:isMaximized="val => updateWindowProp('realtime-data', 'isMaximized', val)"
        @update:isMinimized="val => updateWindowProp('realtime-data', 'isMinimized', val)"
      >
        <RealtimeDataModal
          :visible="true"
          :isEmbedded="true"
          @close="closeWindow('realtime-data')"
        />
      </MdiWindow>
    </div>

    <!-- ======================================================== -->
    <!-- 3. GE-SCADA 底部常驻功能栏 (定死在底部不会消失，纯白主题)  -->
    <!-- ======================================================== -->
    <PrsBottomBar
      :windows="bottomBarWindows"
      :activeWindowId="activeWindowId"
      :unconfirmedAlarmCount="globalUnconfirmedAlarmCount"
      :safetyDays="safetyDays"
      @open:window="openWindow"
      @toggle:window="toggleWindow"
      @close:window="closeWindow"
      @tile:windows="tileWindows"
      @cascade:windows="cascadeWindows"
      @minimize:all="minimizeAll"
      @restore:all="restoreAll"
      @logout="handleLogout"
      @switch:user="showLoginModal = true"
      @open:login="showLoginModal = true"
      @open:health="openHealthMonitor"
      @exit:app="handleExitApp"
    />
  </div>

  <!-- ===================================================================== -->
  <!-- 4. 全局弹窗模态框群 (对工作台主界面及所有独立子模块窗口全局可用，杜绝底栏污染与无法弹出问题) -->
  <!-- ===================================================================== -->
  <div v-if="!isDaemonBarOnly && !isStartMenuOnly && !isUserMenuOnly" id="scada-global-modals">
    <!-- 4.1 数据集与测点配置中心 -->
      <DatasetManagerModal
        v-if="showDatasetsModal"
        :visible="showDatasetsModal"
        :datasets="datasets"
        @close="showDatasetsModal = false"
        @update:datasets="datasets = $event"
      />

      <!-- 4.2 自定义多态图元工坊 (资产库与编辑器) -->
      <CustomSymbolModal
        v-if="showSymbolModal"
        :visible="showSymbolModal"
        @close="showSymbolModal = false"
        @use:symbol="handleAddCustomSymbolToCanvas"
        @update:symbols="() => {}"
      />

      <!-- 4.3 封装为自定义图元弹窗 -->
      <SaveSymbolModal
        v-if="showSaveSymbolModal"
        :visible="showSaveSymbolModal"
        :selectedComponents="componentsToSave"
        @close="showSaveSymbolModal = false"
        @saved="handleSymbolSaved"
      />

      <!-- 4.4 单图元测点数据关联配置 -->
      <DataAssociationModal
        v-if="showDataAssociationModal"
        :visible="showDataAssociationModal"
        :component="associationTargetComponent"
        @close="showDataAssociationModal = false"
        @submit="handleDataAssociationSubmit"
      />

      <!-- 4.5 批量图元测点关联配置 -->
      <BatchDataAssociationModal
        v-if="showBatchAssociationModal"
        :visible="showBatchAssociationModal"
        :components="batchAssociationComponents"
        :category="batchAssociationCategory"
        :datasets="datasets"
        @close="showBatchAssociationModal = false"
        @submit="handleBatchAssociationSubmit"
      />

      <!-- 4.6 工业遥控闭环操作弹窗 (YK) -->
      <ScadaTeleControlModal
        v-if="showControlModal"
        :visible="showControlModal"
        :initialDeviceId="controlInitialDeviceId"
        :initialPointId="controlInitialPointId"
        :initialTargetVerificationPointId="controlInitialTargetVerificationPointId"
        @close="showControlModal = false"
        @success="() => { showControlModal = false; scadaLiveTick++; }"
      />

      <!-- 4.7 工业遥调闭环操作弹窗 (YT) -->
      <ScadaTeleRegulationModal
        v-if="showRegulationModal"
        :visible="showRegulationModal"
        :initialDeviceId="controlInitialDeviceId"
        :initialPointId="controlInitialPointId"
        :initialTargetVerificationPointId="controlInitialTargetVerificationPointId"
        @close="showRegulationModal = false"
        @success="() => { showRegulationModal = false; scadaLiveTick++; }"
      />

      <!-- 4.8 批量测点总览管理与自动生成看板 -->
      <ScadaBatchPointModal
        v-if="showBatchPointModal"
        :visible="showBatchPointModal"
        :datasets="datasets"
        :selectedComponents="selectedComponents"
        @close="showBatchPointModal = false"
        @update:datasets="datasets = $event"
        @open:control="(devId, ptId, type) => {
          controlInitialDeviceId = devId;
          controlInitialPointId = ptId;
          if (type === 'regulation') {
            showRegulationModal = true;
          } else {
            showControlModal = true;
          }
        }"
      />

      <!-- 4.9 多平台工控机打包与适配中心 -->
      <DesktopPlatformModal
        v-if="showPlatformModal"
        :visible="showPlatformModal"
        @close="showPlatformModal = false"
      />

      <!-- 4.10 登录与身份鉴权弹窗 -->
      <LoginModal
        v-if="showLoginModal"
        :notice="loginNotice"
        @close="showLoginModal = false; loginNotice = ''; pendingModuleAfterLogin = null;"
        @success="handleModalLoginSuccess"
        @logout="handleLogout"
      />

      <!-- 4.11 大屏磁盘工程存储与管理弹窗 -->
      <DiskStorageModal
        v-if="showDiskStorageModal"
        :visible="showDiskStorageModal"
        :screens="screens"
        :activeScreenId="activeScreenId"
        :indexScreenId="indexScreenId"
        :indexScreenName="indexScreenName"
        @close="showDiskStorageModal = false"
        @reload:screens="handleReloadScreensFromDisk"
        @update:index-screen="payload => { indexScreenName = payload.indexScreenName; indexScreenId = payload.indexScreenId; }"
        @notify="showDiskNotification"
      />

      <!-- 4.12 系统运行健康与重启黑匣子监控模态框 -->
      <SystemHealthModal
        v-if="showSystemHealthModal"
        :visible="showSystemHealthModal"
        @close="showSystemHealthModal = false"
      />

      <!-- 浮动磁盘同步通知状态 Toast -->
      <transition
        enter-active-class="transition duration-200 ease-out"
        enter-from-class="opacity-0 translate-y-2"
        enter-to-class="opacity-100 translate-y-0"
        leave-active-class="transition duration-200 ease-in"
        leave-from-class="opacity-100"
        leave-to-class="opacity-0 translate-y-2"
      >
        <div
          v-if="diskNotification"
          class="fixed bottom-14 right-6 z-[999999] px-5 py-3.5 min-w-[300px] max-w-[540px] rounded-md bg-[#f2eee3] border-2 border-[#8c826d] border-l-4 border-l-sky-700 shadow-xl flex items-center gap-3 font-sans select-none"
        >
          <HardDrive class="w-5 h-5 text-sky-700 shrink-0 stroke-[2]" />
          <span class="text-[14px] leading-snug font-medium text-slate-900 tracking-normal">{{ diskNotification }}</span>
        </div>
      </transition>
    </div>

    <!-- 全局打印机检索与选择弹窗 (支持独立子窗口与 MDI 工作区所有模块，自带 print:hidden) -->
    <PrinterSelectModal />
</template>
