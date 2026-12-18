<script setup lang="ts">
import { ref, computed, watch, onMounted, onBeforeUnmount, nextTick } from 'vue';
import {
  FileSpreadsheet,
  Calendar,
  Download,
  Printer,
  RefreshCw,
  Search,
  X,
  ChevronDown,
  ChevronRight,
  Square,
  Save,
  Trash2,
  AlertTriangle,
  PanelLeftClose,
  PanelLeftOpen,
  Play,
  Pencil,
  Bold,
  Italic,
  AlignLeft,
  AlignCenter,
  AlignRight,
  Merge,
  Split,
  Plus,
  Minus,
  ArrowDownToLine,
  ArrowRightToLine,
  Copy,
  ClipboardPaste,
  Eraser,
  BookOpen,
  FilePlus2,
  Edit3,
  Check,
  Move
} from 'lucide-vue-next';
import {
  scadaFacilities,
  loadLocalScadaConfigFile,
  fetchScadaConfig
} from '../utils/scadaClient';
import {
  requestScadaPrint,
  ScadaPrintDocument,
  ScadaPrintReportRow,
  ScadaPrintReportCell
} from '../utils/printerService';
import {
  ReportTemplateDoc,
  CellData,
  CellStyle,
  MergeRange,
  EvaluatedCell,
  ReportEvalResult,
  colIndexToLetter,
  cellCoordToLabel,
  cellKey,
  shiftFormulaReferences,
  evaluateReportDocument,
  evaluateStaticPreview,
  buildStarterTemplate,
  StarterTemplateKey,
  findMergeCovering,
  exportReportToExcelXml,
  exportReportToCsv,
  validateDocumentFunctions,
  REPORT_FUNCTION_DOCS,
  REPORT_SYNTAX_RULES,
  FunctionDocCategory
} from '../utils/prsReportEngine';
import {
  DiskReportDoc,
  loadReportsFromDisk,
  saveReportToDisk,
  renameReportOnDisk,
  deleteReportFromDisk
} from '../utils/reportFileService';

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
// 1. 基础运行参数、默认预览模式 & 召唤状态控制
// ============================================================================
const pad2 = (n: number) => (n < 10 ? '0' + n : String(n));
const formatDateOnly = (d: Date): string => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
const formatMonthOnly = (d: Date): string => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}`;

const todayStr = formatDateOnly(new Date());
const currentMonthStr = formatMonthOnly(new Date());

// 默认进入预览界面
const viewMode = ref<'preview' | 'design'>('preview');
const showFormulasInDesign = ref<boolean>(true);
const showSidebar = ref<boolean>(true);
const sidebarTab = ref<'reports' | 'wizard'>('reports');

const periodMode = ref<'daily' | 'monthly'>('daily');
const selectedDate = ref<string>(todayStr);
const selectedMonth = ref<string>(currentMonthStr);

watch(viewMode, (mode) => {
  if (mode === 'preview') {
    sidebarTab.value = 'reports';
  }
});

const effectiveWindow = computed(() => {
  if (periodMode.value === 'monthly') {
    const ym = selectedMonth.value || currentMonthStr;
    const [yStr, mStr] = ym.split('-');
    const y = Number(yStr) || new Date().getFullYear();
    const m = Number(mStr) || new Date().getMonth() + 1;
    const lastDay = new Date(y, m, 0).getDate();
    return {
      startStr: `${y}-${pad2(m)}-01 00:00:00`,
      endStr: `${y}-${pad2(m)}-${pad2(lastDay)} 23:59:59`,
      baseDate: `${y}-${pad2(m)}-01`,
      periodLabel: `${y}-${pad2(m)}`
    };
  }
  const d = selectedDate.value || todayStr;
  return {
    startStr: `${d} 00:00:00`,
    endStr: `${d} 23:59:59`,
    baseDate: d,
    periodLabel: d
  };
});

// ============================================================================
// 2. 磁盘报表文件管理（查看、新建、保存、重命名、删除）
// ============================================================================
const createEmptyReportDoc = (): ReportTemplateDoc => ({
  id: '',
  name: '',
  rowCount: 0,
  colCount: 0,
  colWidths: [],
  rowHeights: [],
  cells: {},
  merges: []
});

const doc = ref<ReportTemplateDoc>(createEmptyReportDoc());
const hasActiveReport = ref<boolean>(false);
const diskReports = ref<DiskReportDoc[]>([]);
const savedDiskName = ref<string | null>(null); // null 表示当前尚未保存到磁盘
const isDirty = ref<boolean>(false);
const isLoadingDiskList = ref<boolean>(false);
const isSavingDisk = ref<boolean>(false);

// 新建报表弹窗状态（先选模板，再命名，仅在内存新建，点击保存才写入磁盘）
const showNewReportModal = ref<boolean>(false);
const newReportStep = ref<1 | 2>(1);
const newReportName = ref<string>('');
const newReportNameError = ref<string>('');
const newReportStarter = ref<StarterTemplateKey>('yc-hourly');
const newReportNameInputRef = ref<HTMLInputElement | null>(null);

// 重命名状态（禁止 window.prompt）
const renamingTargetName = ref<string | null>(null); // 磁盘列表项 name
const renameInputText = ref<string>('');

// 删除确认状态（禁止 window.confirm）
const pendingDeleteName = ref<string | null>(null);

const generateUniqueDraftName = (base: string): string => {
  const existing = new Set(diskReports.value.map(r => r.name));
  if (!existing.has(base) && (!hasActiveReport.value || doc.value.name !== base)) return base;
  let idx = 1;
  while (existing.has(`${base}_${idx}`)) idx++;
  return `${base}_${idx}`;
};

const clearWorkspaceToEmpty = () => {
  stopCalculation();
  hasActiveReport.value = false;
  doc.value = createEmptyReportDoc();
  savedDiskName.value = null;
  isDirty.value = false;
  evalResult.value = null;
  editingCell.value = null;
  renamingTargetName.value = null;
  pendingDeleteName.value = null;
  errorNotice.value = '';
  viewMode.value = 'preview';
};

const refreshDiskReports = async () => {
  isLoadingDiskList.value = true;
  try {
    const res = await loadReportsFromDisk();
    if (res.success) {
      diskReports.value = res.reports;
    } else if (res.error) {
      errorNotice.value = res.error;
    }
  } finally {
    isLoadingDiskList.value = false;
  }
};

const reloadDiskReports = async () => {
  errorNotice.value = '';
  await refreshDiskReports();
  if (diskReports.value.length === 0) {
    if (!hasActiveReport.value || savedDiskName.value) {
      clearWorkspaceToEmpty();
    }
    return;
  }
  if (savedDiskName.value) {
    const matched = diskReports.value.find(r => r.name === savedDiskName.value);
    if (matched) {
      loadDiskReportIntoWorkspace(matched, viewMode.value === 'preview');
      return;
    }
    loadDiskReportIntoWorkspace(diskReports.value[0], viewMode.value === 'preview');
    return;
  }
  if (!hasActiveReport.value) {
    loadDiskReportIntoWorkspace(diskReports.value[0], true);
  }
};

const loadDiskReportIntoWorkspace = (tpl: DiskReportDoc, switchToPreview: boolean = true) => {
  stopCalculation();
  doc.value = JSON.parse(JSON.stringify(tpl));
  hasActiveReport.value = true;
  savedDiskName.value = tpl.name;
  isDirty.value = false;
  evalResult.value = null; // 不自动发 HTTP，等待点击「召唤数据」
  selectionStart.value = { r: 0, c: 0 };
  selectionEnd.value = { r: 0, c: 0 };
  editingCell.value = null;
  errorNotice.value = '';
  if (switchToPreview) {
    viewMode.value = 'preview';
  }
  if (tpl.defaultPeriodMode) {
    periodMode.value = tpl.defaultPeriodMode;
  }
};

const newReportStarterMeta = [
  { id: 'yc-hourly' as StarterTemplateKey, title: '遥测整点运行日报', desc: '预置 00:00~23:00 遥测 =YC 与日极值均值行' },
  { id: 'dd-hourly' as StarterTemplateKey, title: '电度分时电量核算表', desc: '预置 =DD 表底码与相邻时段净电量公式' },
  { id: 'extreme-summary' as StarterTemplateKey, title: '设备运行极值综合表', desc: '多设备 =MAX_PT / =MIN_PT / =AVG_PT 汇总' },
  { id: 'yc-monthly' as StarterTemplateKey, title: '遥测月度运行统计报（01日~31日）', desc: '按日展示日最大/日最小/日均/日峰谷差及全月极值' },
  { id: 'dd-monthly' as StarterTemplateKey, title: '电度月度电量汇总表（01日~31日）', desc: '每日 =DD 起码/止码、日电量及月累计汇总' },
  { id: 'voltage-monthly' as StarterTemplateKey, title: '月度运行考核与合格率统计表', desc: '全月极值、=OVER_LIMIT_CNT 越限点次与 =PASS_RATE 合格率' },
  { id: 'blank' as StarterTemplateKey, title: '空白自由表格', desc: '自定义单元格样式与公式' }
];

const selectedStarterTitle = computed(() => {
  return newReportStarterMeta.find(item => item.id === newReportStarter.value)?.title || '报表模板';
});

const openNewReportDialog = () => {
  newReportStarter.value = 'yc-hourly';
  newReportName.value = generateUniqueDraftName('新建运行报表');
  newReportNameError.value = '';
  newReportStep.value = 1;
  showNewReportModal.value = true;
};

const goToNewReportNameStep = () => {
  newReportNameError.value = '';
  if (!newReportName.value.trim()) {
    newReportName.value = generateUniqueDraftName('新建运行报表');
  }
  newReportStep.value = 2;
  nextTick(() => {
    if (newReportNameInputRef.value) {
      newReportNameInputRef.value.focus();
      newReportNameInputRef.value.select();
    }
  });
};

const confirmCreateNewReport = () => {
  const name = newReportName.value.trim();
  if (!name) {
    newReportNameError.value = '请输入报表名称';
    nextTick(() => newReportNameInputRef.value?.focus());
    return;
  }
  if (diskReports.value.some(r => r.name === name)) {
    newReportNameError.value = '磁盘已存在同名报表，请更换名称';
    nextTick(() => {
      newReportNameInputRef.value?.focus();
      newReportNameInputRef.value?.select();
    });
    return;
  }
  const tpl = buildStarterTemplate(newReportStarter.value, scadaFacilities.value || []);
  tpl.id = `report_${Date.now()}`;
  tpl.name = name;

  stopCalculation();
  doc.value = tpl;
  hasActiveReport.value = true;
  savedDiskName.value = null; // 尚未保存至磁盘
  isDirty.value = true;
  evalResult.value = null;
  selectionStart.value = { r: 0, c: 0 };
  selectionEnd.value = { r: 0, c: 0 };
  editingCell.value = null;
  newReportNameError.value = '';
  showNewReportModal.value = false;
  viewMode.value = 'design'; // 新建报表方便用户直接组态，也可随时切到预览
  if (tpl.defaultPeriodMode) {
    periodMode.value = tpl.defaultPeriodMode;
  }
  errorNotice.value = '';
};

const handleSaveReportToDisk = async () => {
  if (!hasActiveReport.value || isSavingDisk.value) return;
  commitFormulaBar();
  commitInlineEdit(false);

  const name = (doc.value.name || '').trim();
  if (!name) {
    errorNotice.value = '报表名称不能为空，请先重命名';
    return;
  }

  // 检查是否使用了未定义虚假函数
  const invalidFuncs = validateDocumentFunctions(doc.value);
  if (invalidFuncs.length > 0) {
    errorNotice.value = `存在不规范公式（${invalidFuncs[0].coord}: ${invalidFuncs[0].error}），请修正后再保存`;
    return;
  }

  isSavingDisk.value = true;
  errorNotice.value = '';
  try {
    const res = await saveReportToDisk(doc.value, savedDiskName.value || undefined);
    if (res.success) {
      savedDiskName.value = name;
      isDirty.value = false;
      await refreshDiskReports();
    } else {
      errorNotice.value = res.error || '保存报表到磁盘失败';
    }
  } finally {
    isSavingDisk.value = false;
  }
};

const startRename = (target: string, currentName: string) => {
  renamingTargetName.value = target;
  renameInputText.value = currentName;
};

const cancelRename = () => {
  renamingTargetName.value = null;
  renameInputText.value = '';
};

const confirmRename = async () => {
  const target = renamingTargetName.value;
  const newName = renameInputText.value.trim();
  if (!target || !newName) {
    errorNotice.value = '新报表名称不能为空';
    return;
  }

  // 重命名磁盘列表项
  if (newName === target) {
    cancelRename();
    return;
  }
  const res = await renameReportOnDisk(target, newName);
  if (!res.success) {
    errorNotice.value = res.error || '重命名磁盘报表失败';
    return;
  }
  if (savedDiskName.value === target) {
    savedDiskName.value = newName;
    doc.value.name = newName;
  }
  await refreshDiskReports();
  cancelRename();
};

const confirmDeleteDiskReport = async (reportName: string) => {
  const res = await deleteReportFromDisk(reportName);
  pendingDeleteName.value = null;
  if (!res.success) {
    errorNotice.value = res.error || '删除磁盘报表失败';
    return;
  }
  await refreshDiskReports();
  if (savedDiskName.value === reportName) {
    if (diskReports.value.length > 0) {
      loadDiskReportIntoWorkspace(diskReports.value[0], viewMode.value === 'preview');
    } else {
      clearWorkspaceToEmpty();
    }
  }
};

// ============================================================================
// 3. 单元格选区、编辑、公式栏、拖拽阴影与拖拽移动
// ============================================================================
const selectionStart = ref<{ r: number; c: number }>({ r: 0, c: 0 });
const selectionEnd = ref<{ r: number; c: number }>({ r: 0, c: 0 });
const isDraggingSelection = ref<boolean>(false);
const isDraggingFillHandle = ref<boolean>(false);
const fillTargetEnd = ref<{ r: number; c: number } | null>(null);

// 单元格拖拽移动（带悬浮拖拽阴影）
const isDraggingMoveCells = ref<boolean>(false);
const moveHoverTarget = ref<{ r: number; c: number } | null>(null);
const dragCursor = ref<{ x: number; y: number }>({ x: 0, y: 0 });

const editingCell = ref<{ r: number; c: number } | null>(null);
const editingBuffer = ref<string>('');
const inlineInputRef = ref<HTMLInputElement | HTMLInputElement[] | null>(null);
const formulaInputRef = ref<HTMLInputElement | null>(null);

const markModified = () => {
  isDirty.value = true;
  evalResult.value = null;
};

const normalizedSel = computed(() => {
  const r1 = Math.min(selectionStart.value.r, selectionEnd.value.r);
  const r2 = Math.max(selectionStart.value.r, selectionEnd.value.r);
  const c1 = Math.min(selectionStart.value.c, selectionEnd.value.c);
  const c2 = Math.max(selectionStart.value.c, selectionEnd.value.c);
  return { r1, r2, c1, c2 };
});

const activeCoordLabel = computed(() => {
  const { r1, r2, c1, c2 } = normalizedSel.value;
  if (r1 === r2 && c1 === c2) return cellCoordToLabel(r1, c1);
  return `${cellCoordToLabel(r1, c1)}:${cellCoordToLabel(r2, c2)}`;
});

const activeCell = computed<CellData>(() => {
  const k = cellKey(selectionStart.value.r, selectionStart.value.c);
  return doc.value.cells[k] || { raw: '', style: { border: true, fontSize: 12, align: 'center', vAlign: 'middle' } };
});

const formulaBarText = ref<string>('');
watch(
  () => [selectionStart.value.r, selectionStart.value.c, doc.value.cells[cellKey(selectionStart.value.r, selectionStart.value.c)]?.raw],
  () => {
    formulaBarText.value = activeCell.value.raw || '';
  },
  { immediate: true }
);

const setCellRaw = (r: number, c: number, raw: string) => {
  const k = cellKey(r, c);
  const prev = doc.value.cells[k];
  if ((prev?.raw ?? '') === raw) return;
  if (!raw && (!prev || !prev.style)) {
    delete doc.value.cells[k];
    markModified();
    return;
  }
  doc.value.cells[k] = {
    raw,
    style: prev?.style ? { ...prev.style } : { border: true, fontSize: 12, align: 'center', vAlign: 'middle' }
  };
  markModified();
};

const commitFormulaBar = () => {
  if (!hasActiveReport.value || viewMode.value !== 'design') return;
  const { r, c } = selectionStart.value;
  setCellRaw(r, c, formulaBarText.value);
};

const startInlineEdit = (r: number, c: number, initialChar?: string) => {
  if (!hasActiveReport.value || viewMode.value !== 'design') return;
  const m = findMergeCovering(doc.value.merges, r, c);
  const tr = m ? m.startRow : r;
  const tc = m ? m.startCol : c;
  selectionStart.value = { r: tr, c: tc };
  selectionEnd.value = { r: tr, c: tc };

  const curRaw = doc.value.cells[cellKey(tr, tc)]?.raw || '';
  editingCell.value = { r: tr, c: tc };
  editingBuffer.value = initialChar !== undefined ? initialChar : curRaw;
  nextTick(() => {
    const raw = inlineInputRef.value;
    const inputEl = Array.isArray(raw) ? raw.find(Boolean) : raw;
    if (inputEl && typeof inputEl.focus === 'function') {
      inputEl.focus();
    }
  });
};

const commitInlineEdit = (moveDown: boolean = false) => {
  if (!editingCell.value) return;
  const { r, c } = editingCell.value;
  setCellRaw(r, c, editingBuffer.value);
  editingCell.value = null;
  if (moveDown && r + 1 < doc.value.rowCount) {
    selectionStart.value = { r: r + 1, c };
    selectionEnd.value = { r: r + 1, c };
  }
};

const cancelInlineEdit = () => {
  editingCell.value = null;
};

const startMoveSelectedCells = (e: MouseEvent) => {
  if (viewMode.value !== 'design') return;
  e.preventDefault();
  e.stopPropagation();
  commitInlineEdit(false);
  isDraggingMoveCells.value = true;
  moveHoverTarget.value = { r: normalizedSel.value.r1, c: normalizedSel.value.c1 };
  dragCursor.value = { x: e.clientX, y: e.clientY };
};

const onCellMouseDown = (r: number, c: number, e: MouseEvent) => {
  if (e.button !== 0) return;
  closeContextMenu();
  if (editingCell.value && (editingCell.value.r !== r || editingCell.value.c !== c)) {
    commitInlineEdit(false);
  }
  const m = findMergeCovering(doc.value.merges, r, c);
  const tr = m ? m.startRow : r;
  const tc = m ? m.startCol : c;

  if (viewMode.value === 'design' && e.altKey) {
    // Alt + 按住左键可直接拖拽移动单元格选区
    if (!isCellSelected(tr, tc)) {
      selectionStart.value = { r: tr, c: tc };
      selectionEnd.value = { r: m ? m.endRow : tr, c: m ? m.endCol : tc };
    }
    startMoveSelectedCells(e);
    return;
  }

  if (e.shiftKey) {
    selectionEnd.value = { r: m ? m.endRow : r, c: m ? m.endCol : c };
    return;
  }
  selectionStart.value = { r: tr, c: tc };
  selectionEnd.value = { r: m ? m.endRow : tr, c: m ? m.endCol : tc };
  if (viewMode.value === 'design') {
    dragCursor.value = { x: e.clientX, y: e.clientY };
    isDraggingSelection.value = true;
  }
};

const onCellMouseEnter = (r: number, c: number) => {
  if (isDraggingMoveCells.value) {
    if (moveHoverTarget.value?.r === r && moveHoverTarget.value?.c === c) return;
    moveHoverTarget.value = { r, c };
    return;
  }
  if (isDraggingFillHandle.value) {
    if (fillTargetEnd.value?.r === r && fillTargetEnd.value?.c === c) return;
    fillTargetEnd.value = { r, c };
    return;
  }
  if (!isDraggingSelection.value) return;
  const m = mergeIndex.value.map.get(cellKey(r, c));
  const nr = m ? m.endRow : r;
  const nc = m ? m.endCol : c;
  if (selectionEnd.value.r === nr && selectionEnd.value.c === nc) return;
  selectionEnd.value = { r: nr, c: nc };
};

const onGridMouseMove = (e: MouseEvent) => {
  if (isDraggingSelection.value || isDraggingFillHandle.value || isDraggingMoveCells.value) {
    dragCursor.value = { x: e.clientX, y: e.clientY };
  }
};

const applyMoveSelectionToTarget = (targetTopLeft: { r: number; c: number }) => {
  const { r1, r2, c1, c2 } = normalizedSel.value;
  const dRow = targetTopLeft.r - r1;
  const dCol = targetTopLeft.c - c1;
  if (dRow === 0 && dCol === 0) return;

  const snapshot: Array<{ dr: number; dc: number; cell: CellData | null }> = [];
  for (let r = r1; r <= r2; r++) {
    for (let c = c1; c <= c2; c++) {
      const src = doc.value.cells[cellKey(r, c)];
      snapshot.push({ dr: r - r1, dc: c - c1, cell: src ? JSON.parse(JSON.stringify(src)) : null });
      delete doc.value.cells[cellKey(r, c)];
    }
  }
  for (const item of snapshot) {
    const nr = targetTopLeft.r + item.dr;
    const nc = targetTopLeft.c + item.dc;
    if (nr >= 0 && nr < doc.value.rowCount && nc >= 0 && nc < doc.value.colCount && item.cell) {
      doc.value.cells[cellKey(nr, nc)] = item.cell;
    }
  }
  selectionStart.value = { r: targetTopLeft.r, c: targetTopLeft.c };
  selectionEnd.value = {
    r: Math.min(doc.value.rowCount - 1, targetTopLeft.r + (r2 - r1)),
    c: Math.min(doc.value.colCount - 1, targetTopLeft.c + (c2 - c1))
  };
  markModified();
};

const onGlobalMouseUp = () => {
  if (isDraggingFillHandle.value && fillTargetEnd.value) {
    applyFillToTarget(fillTargetEnd.value);
  }
  if (isDraggingMoveCells.value && moveHoverTarget.value) {
    applyMoveSelectionToTarget(moveHoverTarget.value);
  }
  isDraggingSelection.value = false;
  isDraggingFillHandle.value = false;
  isDraggingMoveCells.value = false;
  fillTargetEnd.value = null;
  moveHoverTarget.value = null;
};

const startFillHandleDrag = (e: MouseEvent) => {
  e.preventDefault();
  e.stopPropagation();
  isDraggingFillHandle.value = true;
  fillTargetEnd.value = { ...selectionEnd.value };
  dragCursor.value = { x: e.clientX, y: e.clientY };
};

const applyFillToTarget = (target: { r: number; c: number }) => {
  const { r1, r2, c1, c2 } = normalizedSel.value;
  if (target.r > r2) {
    for (let r = r2 + 1; r <= target.r; r++) {
      const srcRow = r1 + ((r - r1) % (r2 - r1 + 1));
      const dRow = r - srcRow;
      for (let c = c1; c <= c2; c++) {
        const srcCell = doc.value.cells[cellKey(srcRow, c)];
        if (srcCell) {
          doc.value.cells[cellKey(r, c)] = {
            raw: shiftFormulaReferences(srcCell.raw, dRow, 0),
            style: srcCell.style ? { ...srcCell.style } : undefined
          };
        }
      }
    }
    selectionEnd.value = { r: target.r, c: c2 };
    markModified();
  } else if (target.c > c2) {
    for (let c = c2 + 1; c <= target.c; c++) {
      const srcCol = c1 + ((c - c1) % (c2 - c1 + 1));
      const dCol = c - srcCol;
      for (let r = r1; r <= r2; r++) {
        const srcCell = doc.value.cells[cellKey(r, srcCol)];
        if (srcCell) {
          doc.value.cells[cellKey(r, c)] = {
            raw: shiftFormulaReferences(srcCell.raw, 0, dCol),
            style: srcCell.style ? { ...srcCell.style } : undefined
          };
        }
      }
    }
    selectionEnd.value = { r: r2, c: target.c };
    markModified();
  }
};

const fillDownOneOrTable = () => {
  const { r1, r2, c1, c2 } = normalizedSel.value;
  let targetRow = Math.min(doc.value.rowCount - 1, r2 + 1);
  if (r1 === r2 && c1 > 0) {
    let probe = r2 + 1;
    while (probe < doc.value.rowCount && (doc.value.cells[cellKey(probe, 0)]?.raw || '').trim() !== '') {
      probe++;
    }
    if (probe - 1 > r2) targetRow = probe - 1;
  }
  if (targetRow > r2) applyFillToTarget({ r: targetRow, c: c2 });
};

const fillRightOne = () => {
  const { r2, c2 } = normalizedSel.value;
  const targetCol = Math.min(doc.value.colCount - 1, c2 + 1);
  if (targetCol > c2) applyFillToTarget({ r: r2, c: targetCol });
};

interface ClipboardBlock {
  rows: number;
  cols: number;
  data: Array<Array<CellData | null>>;
}
const clipboardBlock = ref<ClipboardBlock | null>(null);

const copySelection = () => {
  const { r1, r2, c1, c2 } = normalizedSel.value;
  const data: Array<Array<CellData | null>> = [];
  for (let r = r1; r <= r2; r++) {
    const rowArr: Array<CellData | null> = [];
    for (let c = c1; c <= c2; c++) {
      const cell = doc.value.cells[cellKey(r, c)];
      rowArr.push(cell ? JSON.parse(JSON.stringify(cell)) : null);
    }
    data.push(rowArr);
  }
  clipboardBlock.value = { rows: r2 - r1 + 1, cols: c2 - c1 + 1, data };
};

const pasteSelection = () => {
  if (!clipboardBlock.value) return;
  const { r1, c1 } = normalizedSel.value;
  const blk = clipboardBlock.value;
  for (let dr = 0; dr < blk.rows; dr++) {
    const tr = r1 + dr;
    if (tr >= doc.value.rowCount) break;
    for (let dc = 0; dc < blk.cols; dc++) {
      const tc = c1 + dc;
      if (tc >= doc.value.colCount) break;
      const src = blk.data[dr][dc];
      if (src) {
        doc.value.cells[cellKey(tr, tc)] = {
          raw: src.raw,
          style: src.style ? { ...src.style } : undefined
        };
      }
    }
  }
  markModified();
};

const clearSelectionCells = () => {
  const { r1, r2, c1, c2 } = normalizedSel.value;
  for (let r = r1; r <= r2; r++) {
    for (let c = c1; c <= c2; c++) {
      delete doc.value.cells[cellKey(r, c)];
    }
  }
  markModified();
};

// ============================================================================
// 4. 单元格样式、合并拆分、行列增删与单边精准列宽调整
// ============================================================================
const applyStyleToSelection = (patch: Partial<CellStyle>) => {
  const { r1, r2, c1, c2 } = normalizedSel.value;
  for (let r = r1; r <= r2; r++) {
    for (let c = c1; c <= c2; c++) {
      const k = cellKey(r, c);
      const prev = doc.value.cells[k] || { raw: '', style: { border: true, fontSize: 12, align: 'center', vAlign: 'middle' } };
      doc.value.cells[k] = {
        raw: prev.raw,
        style: { ...(prev.style || { border: true, fontSize: 12, align: 'center', vAlign: 'middle' }), ...patch }
      };
    }
  }
  markModified();
};

const toggleBold = () => applyStyleToSelection({ bold: !activeCell.value.style?.bold });
const toggleItalic = () => applyStyleToSelection({ italic: !activeCell.value.style?.italic });
const toggleBorder = () => applyStyleToSelection({ border: activeCell.value.style?.border === false });

const mergeSelection = () => {
  const { r1, r2, c1, c2 } = normalizedSel.value;
  if (r1 === r2 && c1 === c2) return;
  doc.value.merges = doc.value.merges.filter(
    m => m.endRow < r1 || m.startRow > r2 || m.endCol < c1 || m.startCol > c2
  );
  doc.value.merges.push({ startRow: r1, startCol: c1, endRow: r2, endCol: c2 });
  markModified();
};

const unmergeSelection = () => {
  const { r1, r2, c1, c2 } = normalizedSel.value;
  doc.value.merges = doc.value.merges.filter(
    m => m.endRow < r1 || m.startRow > r2 || m.endCol < c1 || m.startCol > c2
  );
  markModified();
};

const insertRowAt = (atRow: number) => {
  const nextCells: Record<string, CellData> = {};
  for (const [k, cell] of Object.entries(doc.value.cells)) {
    const [rStr, cStr] = k.split(',');
    const r = Number(rStr);
    const c = Number(cStr);
    nextCells[cellKey(r >= atRow ? r + 1 : r, c)] = cell;
  }
  doc.value.cells = nextCells;
  doc.value.merges = doc.value.merges.map(m => ({
    startRow: m.startRow >= atRow ? m.startRow + 1 : m.startRow,
    endRow: m.endRow >= atRow ? m.endRow + 1 : m.endRow,
    startCol: m.startCol,
    endCol: m.endCol
  }));
  doc.value.rowHeights.splice(atRow, 0, 26);
  doc.value.rowCount++;
  markModified();
};

const deleteRowAt = (atRow: number) => {
  if (doc.value.rowCount <= 3) return;
  const nextCells: Record<string, CellData> = {};
  for (const [k, cell] of Object.entries(doc.value.cells)) {
    const [rStr, cStr] = k.split(',');
    const r = Number(rStr);
    const c = Number(cStr);
    if (r === atRow) continue;
    nextCells[cellKey(r > atRow ? r - 1 : r, c)] = cell;
  }
  doc.value.cells = nextCells;
  doc.value.merges = doc.value.merges
    .map(m => {
      if (m.startRow === atRow && m.endRow === atRow) return null;
      return {
        startRow: m.startRow > atRow ? m.startRow - 1 : m.startRow,
        endRow: m.endRow >= atRow ? m.endRow - 1 : m.endRow,
        startCol: m.startCol,
        endCol: m.endCol
      };
    })
    .filter((m): m is MergeRange => m !== null && m.endRow >= m.startRow);
  doc.value.rowHeights.splice(atRow, 1);
  doc.value.rowCount--;
  selectionStart.value.r = Math.min(selectionStart.value.r, doc.value.rowCount - 1);
  selectionEnd.value.r = Math.min(selectionEnd.value.r, doc.value.rowCount - 1);
  markModified();
};

const insertColAt = (atCol: number) => {
  const nextCells: Record<string, CellData> = {};
  for (const [k, cell] of Object.entries(doc.value.cells)) {
    const [rStr, cStr] = k.split(',');
    const r = Number(rStr);
    const c = Number(cStr);
    nextCells[cellKey(r, c >= atCol ? c + 1 : c)] = cell;
  }
  doc.value.cells = nextCells;
  doc.value.merges = doc.value.merges.map(m => ({
    startRow: m.startRow,
    endRow: m.endRow,
    startCol: m.startCol >= atCol ? m.startCol + 1 : m.startCol,
    endCol: m.endCol >= atCol ? m.endCol + 1 : m.endCol
  }));
  doc.value.colWidths.splice(atCol, 0, 120);
  doc.value.colCount++;
  markModified();
};

const deleteColAt = (atCol: number) => {
  if (doc.value.colCount <= 2) return;
  const nextCells: Record<string, CellData> = {};
  for (const [k, cell] of Object.entries(doc.value.cells)) {
    const [rStr, cStr] = k.split(',');
    const r = Number(rStr);
    const c = Number(cStr);
    if (c === atCol) continue;
    nextCells[cellKey(r, c > atCol ? c - 1 : c)] = cell;
  }
  doc.value.cells = nextCells;
  doc.value.merges = doc.value.merges
    .map(m => {
      if (m.startCol === atCol && m.endCol === atCol) return null;
      return {
        startRow: m.startRow,
        endRow: m.endRow,
        startCol: m.startCol > atCol ? m.startCol - 1 : m.startCol,
        endCol: m.endCol >= atCol ? m.endCol - 1 : m.endCol
      };
    })
    .filter((m): m is MergeRange => m !== null && m.endCol >= m.startCol);
  doc.value.colWidths.splice(atCol, 1);
  doc.value.colCount--;
  selectionStart.value.c = Math.min(selectionStart.value.c, doc.value.colCount - 1);
  selectionEnd.value.c = Math.min(selectionEnd.value.c, doc.value.colCount - 1);
  markModified();
};

const totalDataWidth = computed<number>(() => {
  const sum = doc.value.colWidths.reduce((acc, w) => acc + (Number(w) || 120), 0);
  return sum > 0 ? sum : 1;
});

// 严格固定表格总宽（设计态下 CSS table-layout: fixed 必须显式指定 table 宽度，拖动一列右边框时仅该列变宽，其余列像素宽绝对固定）
const totalTableWidth = computed<number>(() => {
  const rowNumColW = viewMode.value === 'design' ? 40 : 0;
  return rowNumColW + totalDataWidth.value;
});

const activeResizingColIdx = ref<number | null>(null);
const activeResizingRowIdx = ref<number | null>(null);
let resizeStartPos = 0;
let resizeStartSize = 0;

const startResizeCol = (c: number, e: MouseEvent) => {
  e.preventDefault();
  e.stopPropagation();
  activeResizingColIdx.value = c;
  resizeStartPos = e.clientX;
  resizeStartSize = doc.value.colWidths[c] || 120;
  document.addEventListener('mousemove', onResizeDimMove);
  document.addEventListener('mouseup', stopResizeDim);
};

const startResizeRow = (r: number, e: MouseEvent) => {
  e.preventDefault();
  e.stopPropagation();
  activeResizingRowIdx.value = r;
  resizeStartPos = e.clientY;
  resizeStartSize = doc.value.rowHeights[r] || 26;
  document.addEventListener('mousemove', onResizeDimMove);
  document.addEventListener('mouseup', stopResizeDim);
};

const onResizeDimMove = (e: MouseEvent) => {
  if (activeResizingColIdx.value !== null) {
    const nextW = Math.max(44, Math.round(resizeStartSize + (e.clientX - resizeStartPos)));
    doc.value.colWidths[activeResizingColIdx.value] = nextW;
    isDirty.value = true;
  }
  if (activeResizingRowIdx.value !== null) {
    const nextH = Math.max(20, Math.round(resizeStartSize + (e.clientY - resizeStartPos)));
    doc.value.rowHeights[activeResizingRowIdx.value] = nextH;
    isDirty.value = true;
  }
};

const stopResizeDim = () => {
  activeResizingColIdx.value = null;
  activeResizingRowIdx.value = null;
  document.removeEventListener('mousemove', onResizeDimMove);
  document.removeEventListener('mouseup', stopResizeDim);
};

// 右键菜单
const ctxMenu = ref<{ visible: boolean; x: number; y: number }>({ visible: false, x: 0, y: 0 });
const openContextMenu = (r: number, c: number, e: MouseEvent) => {
  if (viewMode.value !== 'design') return;
  e.preventDefault();
  e.stopPropagation();
  const { r1, r2, c1, c2 } = normalizedSel.value;
  if (r < r1 || r > r2 || c < c1 || c > c2) {
    selectionStart.value = { r, c };
    selectionEnd.value = { r, c };
  }
  ctxMenu.value = {
    visible: true,
    x: Math.min(window.innerWidth - 190, e.clientX),
    y: Math.min(window.innerHeight - 300, e.clientY)
  };
};
const closeContextMenu = () => {
  ctxMenu.value.visible = false;
};

// ============================================================================
// 5. 物理拓扑点表树 & 规范化函数向导
// ============================================================================
interface WizardPoint {
  key: string;
  id: number;
  category: 'yc' | 'dd';
  name: string;
  alias: string;
  unit: string;
  facId: number;
  facName: string;
  bayId: number;
  bayName: string;
  devId: number;
  devName: string;
}

const wizardCatFilter = ref<'yc' | 'dd'>('yc');
const wizardSearch = ref<string>('');
const isReloadingConfig = ref<boolean>(false);

const selectedWizardFunc = ref<string>('YC_ROW');
const wizardTimeArg = ref<string>('12:00');
const wizardLowLimit = ref<string>('0');
const wizardHighLimit = ref<string>('1000');
const wizardRatedCap = ref<string>('500');

const WIZARD_FUNCTIONS = [
  { id: 'YC_ROW', label: '遥测按行时刻 =YC(id,"@ROW")', desc: '取行首时间标签时刻遥测值（日报按整点，月报按每日末）' },
  { id: 'YC_TIME', label: '遥测指定时刻 =YC(id,"HH:MM")', desc: '取当日指定时刻遥测值' },
  { id: 'DD_ROW', label: '电度按行底码 =DD(id,"@ROW")', desc: '取行首时间标签时刻电度底码' },
  { id: 'DD_START_ROW', label: '电度日起码 =DD(id,"@ROW","START")', desc: '月报取行首日期 00:00 起始底码' },
  { id: 'DD_END_ROW', label: '电度日止码 =DD(id,"@ROW","END")', desc: '月报取行首日期 24:00 终止底码' },
  { id: 'DD_INC', label: '电度周期电量 =DD_INC(id)', desc: '统计当前周期末码减初码净电量' },
  { id: 'DD_INC_ROW', label: '电度按行日电量 =DD_INC(id,"@ROW")', desc: '月报按左列日期(01日~31日)统计当日净电量' },
  { id: 'MAX_PT', label: '周期最大值 =MAX_PT(id)', desc: '统计所选周期（日/月）精确最大值' },
  { id: 'MAX_PT_ROW', label: '按日最大值 =MAX_PT(id,"@ROW")', desc: '月报按左列日期统计当日最大值' },
  { id: 'MAX_TIME', label: '最大时刻 =MAX_TIME(id)', desc: '最大值发生时刻（跨天月报显示 月-日 时:分）' },
  { id: 'MIN_PT', label: '周期最小值 =MIN_PT(id)', desc: '统计所选周期（日/月）精确最小值' },
  { id: 'MIN_PT_ROW', label: '按日最小值 =MIN_PT(id,"@ROW")', desc: '月报按左列日期统计当日最小值' },
  { id: 'MIN_TIME', label: '最小时刻 =MIN_TIME(id)', desc: '最小值发生时刻（跨天月报显示 月-日 时:分）' },
  { id: 'AVG_PT', label: '周期平均值 =AVG_PT(id)', desc: '所选周期内有效采样算术平均值' },
  { id: 'AVG_PT_ROW', label: '按日平均值 =AVG_PT(id,"@ROW")', desc: '月报按左列日期统计当日算术平均值' },
  { id: 'PEAK_VALLEY_DIFF', label: '峰谷差 =PEAK_VALLEY_DIFF(id)', desc: '统计区间最大值减去最小值之差' },
  { id: 'LOAD_RATE', label: '平均负载率 =LOAD_RATE(id, 额定值)', desc: '按给定额定容量/额定电流计算负载率%' },
  { id: 'PASS_RATE', label: '越限合格率 =PASS_RATE(id, 下, 上)', desc: '按给定上下限统计合格率%' },
  { id: 'OVER_LIMIT_CNT', label: '越限点次 =OVER_LIMIT_CNT(id, 下, 上)', desc: '统计超出正常上下限的采样点数' },
  { id: 'COUNT_PT', label: '有效样本数 =COUNT_PT(id)', desc: '统计区间内有效采样点总数' }
];

const expandedFacs = ref<Set<number>>(new Set());
const expandedBays = ref<Set<number>>(new Set());
const expandedDevs = ref<Set<number>>(new Set());

const allWizardPoints = computed<WizardPoint[]>(() => {
  const list: WizardPoint[] = [];
  for (const fac of scadaFacilities.value || []) {
    const facId = Number(fac.fac_id ?? fac.id) || 0;
    const facName = fac.fac_name || fac.name || `厂站_${facId}`;
    for (const bay of fac.bays || []) {
      const bayId = Number(bay.bay_id ?? bay.id) || 0;
      const bayName = bay.bay_name || bay.name || `间隔_${bayId}`;
      for (const dev of bay.devices || bay.cb_devices || []) {
        const devId = Number(dev.dev_id ?? dev.id) || 0;
        const devName = dev.dev_name || dev.name || `装置_${devId}`;
        for (const yc of dev.yc_list || dev.yc_points || []) {
          const id = Number(yc.id);
          if (!id || isNaN(id)) continue;
          list.push({
            key: `yc:${id}`,
            id,
            category: 'yc',
            name: yc.name || `YC_${id}`,
            alias: yc.alias || '',
            unit: yc.unit || '',
            facId,
            facName,
            bayId,
            bayName,
            devId,
            devName
          });
        }
        for (const dd of dev.dd_list || dev.dd_points || []) {
          const id = Number(dd.id);
          if (!id || isNaN(id)) continue;
          list.push({
            key: `dd:${id}`,
            id,
            category: 'dd',
            name: dd.name || `DD_${id}`,
            alias: dd.alias || '',
            unit: dd.unit || 'kWh',
            facId,
            facName,
            bayId,
            bayName,
            devId,
            devName
          });
        }
      }
    }
  }
  return list;
});

const wizardTree = computed(() => {
  const kw = wizardSearch.value.trim().toLowerCase();
  const cat = wizardCatFilter.value;
  const facMap = new Map<number, { id: number; name: string; bays: Map<number, { id: number; name: string; devs: Map<number, { id: number; name: string; points: WizardPoint[] }> }> }>();

  for (const pt of allWizardPoints.value) {
    if (pt.category !== cat) continue;
    if (kw && !`${pt.name} ${pt.alias} ${pt.id} ${pt.devName} ${pt.bayName}`.toLowerCase().includes(kw)) continue;
    let f = facMap.get(pt.facId);
    if (!f) {
      f = { id: pt.facId, name: pt.facName, bays: new Map() };
      facMap.set(pt.facId, f);
    }
    let b = f.bays.get(pt.bayId);
    if (!b) {
      b = { id: pt.bayId, name: pt.bayName, devs: new Map() };
      f.bays.set(pt.bayId, b);
    }
    let d = b.devs.get(pt.devId);
    if (!d) {
      d = { id: pt.devId, name: pt.devName, points: [] };
      b.devs.set(pt.devId, d);
    }
    d.points.push(pt);
  }

  return Array.from(facMap.values()).map(f => ({
    id: f.id,
    name: f.name,
    bays: Array.from(f.bays.values()).map(b => ({
      id: b.id,
      name: b.name,
      devices: Array.from(b.devs.values())
    }))
  }));
});

const ensureTreeExpanded = () => {
  const tree = wizardTree.value;
  if (tree.length === 0) return;
  if (expandedFacs.value.size === 0 || !tree.some(f => expandedFacs.value.has(f.id))) {
    expandedFacs.value = new Set([tree[0].id]);
    if (tree[0].bays.length > 0) {
      expandedBays.value = new Set([tree[0].bays[0].id]);
      if (tree[0].bays[0].devices.length > 0) {
        expandedDevs.value = new Set([tree[0].bays[0].devices[0].id]);
      }
    }
  }
};

watch(wizardCatFilter, () => {
  ensureTreeExpanded();
});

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

const handleReloadConfig = async () => {
  if (isReloadingConfig.value) return;
  isReloadingConfig.value = true;
  try {
    const res = await fetchScadaConfig();
    if (!res.success) await loadLocalScadaConfigFile();
    ensureTreeExpanded();
  } finally {
    isReloadingConfig.value = false;
  }
};

const buildFormulaForPoint = (pt: WizardPoint): string => {
  switch (selectedWizardFunc.value) {
    case 'YC_ROW':
      return pt.category === 'dd' ? `=DD(${pt.id}, "@ROW")` : `=YC(${pt.id}, "@ROW")`;
    case 'YC_TIME':
      return pt.category === 'dd' ? `=DD(${pt.id}, "${wizardTimeArg.value || '12:00'}")` : `=YC(${pt.id}, "${wizardTimeArg.value || '12:00'}")`;
    case 'DD_ROW':
      return `=DD(${pt.id}, "@ROW")`;
    case 'DD_START_ROW':
      return `=DD(${pt.id}, "@ROW", "START")`;
    case 'DD_END_ROW':
      return `=DD(${pt.id}, "@ROW", "END")`;
    case 'DD_INC':
      return `=DD_INC(${pt.id})`;
    case 'DD_INC_ROW':
      return `=DD_INC(${pt.id}, "@ROW")`;
    case 'MAX_PT':
      return `=MAX_PT(${pt.id})`;
    case 'MAX_PT_ROW':
      return `=MAX_PT(${pt.id}, "@ROW")`;
    case 'MAX_TIME':
      return `=MAX_TIME(${pt.id})`;
    case 'MIN_PT':
      return `=MIN_PT(${pt.id})`;
    case 'MIN_PT_ROW':
      return `=MIN_PT(${pt.id}, "@ROW")`;
    case 'MIN_TIME':
      return `=MIN_TIME(${pt.id})`;
    case 'AVG_PT':
      return `=AVG_PT(${pt.id})`;
    case 'AVG_PT_ROW':
      return `=AVG_PT(${pt.id}, "@ROW")`;
    case 'PEAK_VALLEY_DIFF':
      return `=PEAK_VALLEY_DIFF(${pt.id})`;
    case 'LOAD_RATE':
      return `=LOAD_RATE(${pt.id}, ${wizardRatedCap.value || 500})`;
    case 'COUNT_PT':
      return `=COUNT_PT(${pt.id})`;
    case 'PASS_RATE':
      return `=PASS_RATE(${pt.id}, ${wizardLowLimit.value || 0}, ${wizardHighLimit.value || 1000})`;
    case 'OVER_LIMIT_CNT':
      return `=OVER_LIMIT_CNT(${pt.id}, ${wizardLowLimit.value || 0}, ${wizardHighLimit.value || 1000})`;
    default:
      return `=YC(${pt.id}, "@ROW")`;
  }
};

const insertPointFormulaToSelection = (pt: WizardPoint) => {
  if (!hasActiveReport.value) return;
  if (viewMode.value !== 'design') {
    viewMode.value = 'design';
  }
  const formula = buildFormulaForPoint(pt);
  const { r1, r2, c1, c2 } = normalizedSel.value;
  for (let r = r1; r <= r2; r++) {
    for (let c = c1; c <= c2; c++) {
      const prev = doc.value.cells[cellKey(r, c)];
      doc.value.cells[cellKey(r, c)] = {
        raw: formula,
        style: prev?.style ? { ...prev.style } : { border: true, align: 'center', decimals: 2, fontSize: 12, vAlign: 'middle' }
      };
    }
  }
  formulaBarText.value = formula;
  markModified();
};

const appendHourlyColumnForPoint = (pt: WizardPoint) => {
  if (!hasActiveReport.value) return;
  if (viewMode.value !== 'design') {
    viewMode.value = 'design';
  }
  const startR = selectionStart.value.r;
  const startC = selectionStart.value.c;
  const neededRows = startR + 28;
  while (doc.value.rowCount < neededRows) {
    doc.value.rowHeights.push(26);
    doc.value.rowCount++;
  }
  if (startC > 0 && !(doc.value.cells[cellKey(startR + 1, 0)]?.raw || '').trim()) {
    doc.value.cells[cellKey(startR, 0)] = { raw: '时刻', style: { bold: true, align: 'center', bgColor: '#eae4d6', border: true } };
    for (let h = 0; h < 24; h++) {
      doc.value.cells[cellKey(startR + 1 + h, 0)] = { raw: `${pad2(h)}:00`, style: { bold: true, align: 'center', bgColor: '#f8fafc', border: true } };
    }
    doc.value.cells[cellKey(startR + 25, 0)] = { raw: '最大值', style: { bold: true, align: 'center', bgColor: '#fffbeb', border: true } };
    doc.value.cells[cellKey(startR + 26, 0)] = { raw: '最小值', style: { bold: true, align: 'center', bgColor: '#f0f9ff', border: true } };
    doc.value.cells[cellKey(startR + 27, 0)] = { raw: '平均值', style: { bold: true, align: 'center', bgColor: '#f1f5f9', border: true } };
  }

  doc.value.cells[cellKey(startR, startC)] = {
    raw: `${pt.name}${pt.unit ? ` (${pt.unit})` : ''}`,
    style: { bold: true, align: 'center', bgColor: '#eae4d6', border: true }
  };
  const fnName = pt.category === 'dd' ? 'DD' : 'YC';
  for (let h = 0; h < 24; h++) {
    doc.value.cells[cellKey(startR + 1 + h, startC)] = {
      raw: `=${fnName}(${pt.id}, "@ROW")`,
      style: { align: 'center', decimals: 2, border: true }
    };
  }
  doc.value.cells[cellKey(startR + 25, startC)] = { raw: `=MAX_PT(${pt.id})`, style: { bold: true, align: 'center', bgColor: '#fffbeb', color: '#be123c', decimals: 2, border: true } };
  doc.value.cells[cellKey(startR + 26, startC)] = { raw: `=MIN_PT(${pt.id})`, style: { bold: true, align: 'center', bgColor: '#f0f9ff', color: '#0369a1', decimals: 2, border: true } };
  doc.value.cells[cellKey(startR + 27, startC)] = { raw: `=AVG_PT(${pt.id})`, style: { bold: true, align: 'center', bgColor: '#f1f5f9', decimals: 2, border: true } };

  selectionStart.value = { r: startR, c: startC };
  selectionEnd.value = { r: startR + 27, c: startC };
  markModified();
};

const appendMonthlyColumnForPoint = (pt: WizardPoint) => {
  if (!hasActiveReport.value) return;
  if (viewMode.value !== 'design') {
    viewMode.value = 'design';
  }
  if (periodMode.value === 'daily') {
    periodMode.value = 'monthly';
  }
  const startR = selectionStart.value.r;
  const startC = selectionStart.value.c;
  const neededRows = startR + 35; // 1头 + 31日 + 3汇总
  while (doc.value.rowCount < neededRows) {
    doc.value.rowHeights.push(28);
    doc.value.rowCount++;
  }
  if (startC > 0 && !(doc.value.cells[cellKey(startR + 1, 0)]?.raw || '').trim()) {
    doc.value.cells[cellKey(startR, 0)] = { raw: '日期', style: { bold: true, align: 'center', bgColor: '#eae4d6', border: true } };
    for (let d = 1; d <= 31; d++) {
      doc.value.cells[cellKey(startR + d, 0)] = { raw: `${pad2(d)}日`, style: { bold: true, align: 'center', bgColor: '#f8fafc', border: true } };
    }
    doc.value.cells[cellKey(startR + 32, 0)] = { raw: pt.category === 'dd' ? '月累计' : '月最大值', style: { bold: true, align: 'center', bgColor: '#fffbeb', border: true } };
    doc.value.cells[cellKey(startR + 33, 0)] = { raw: pt.category === 'dd' ? '日均电量' : '月最小值', style: { bold: true, align: 'center', bgColor: '#f0f9ff', border: true } };
    doc.value.cells[cellKey(startR + 34, 0)] = { raw: pt.category === 'dd' ? '单日最高' : '月平均值', style: { bold: true, align: 'center', bgColor: '#f1f5f9', border: true } };
  }

  doc.value.cells[cellKey(startR, startC)] = {
    raw: `${pt.name}${pt.unit ? ` (${pt.unit})` : ''}`,
    style: { bold: true, align: 'center', bgColor: '#eae4d6', border: true }
  };

  const colL = colIndexToLetter(startC);
  const firstDataRow1 = startR + 2;
  const lastDataRow1 = startR + 32;

  for (let d = 1; d <= 31; d++) {
    const rawFormula =
      pt.category === 'dd'
        ? `=DD_INC(${pt.id}, "@ROW")`
        : `=AVG_PT(${pt.id}, "@ROW")`;
    doc.value.cells[cellKey(startR + d, startC)] = {
      raw: rawFormula,
      style: { align: 'center', decimals: 2, border: true }
    };
  }

  if (pt.category === 'dd') {
    doc.value.cells[cellKey(startR + 32, startC)] = { raw: `=SUM(${colL}${firstDataRow1}:${colL}${lastDataRow1})`, style: { bold: true, align: 'center', bgColor: '#ecfdf5', color: '#047857', decimals: 2, border: true } };
    doc.value.cells[cellKey(startR + 33, startC)] = { raw: `=AVERAGE(${colL}${firstDataRow1}:${colL}${lastDataRow1})`, style: { bold: true, align: 'center', bgColor: '#f1f5f9', decimals: 2, border: true } };
    doc.value.cells[cellKey(startR + 34, startC)] = { raw: `=MAX(${colL}${firstDataRow1}:${colL}${lastDataRow1})`, style: { bold: true, align: 'center', bgColor: '#fffbeb', color: '#be123c', decimals: 2, border: true } };
  } else {
    doc.value.cells[cellKey(startR + 32, startC)] = { raw: `=MAX_PT(${pt.id})`, style: { bold: true, align: 'center', bgColor: '#fffbeb', color: '#be123c', decimals: 2, border: true } };
    doc.value.cells[cellKey(startR + 33, startC)] = { raw: `=MIN_PT(${pt.id})`, style: { bold: true, align: 'center', bgColor: '#f0f9ff', color: '#0369a1', decimals: 2, border: true } };
    doc.value.cells[cellKey(startR + 34, startC)] = { raw: `=AVG_PT(${pt.id})`, style: { bold: true, align: 'center', bgColor: '#f1f5f9', decimals: 2, border: true } };
  }

  selectionStart.value = { r: startR, c: startC };
  selectionEnd.value = { r: startR + 34, c: startC };
  markModified();
};

const insertQuickFormulaSnippet = (snippet: string) => {
  if (!hasActiveReport.value) return;
  viewMode.value = 'design';
  const { r, c } = selectionStart.value;
  setCellRaw(r, c, snippet);
  formulaBarText.value = snippet;
};

// ============================================================================
// 6. 召唤数据计算（仅当用户主动点击「召唤数据」按钮才执行查询）
// ============================================================================
const isCalculating = ref<boolean>(false);
const evalResult = ref<ReportEvalResult | null>(null);
const errorNotice = ref<string>('');
let activeAbortController: AbortController | null = null;
let isDisposed = false;

// 切换统计周期时清空已过期的召唤结果
watch([periodMode, selectedDate, selectedMonth], () => {
  evalResult.value = null;
});

const staticPreviewMap = computed<Record<string, EvaluatedCell>>(() => {
  if (!hasActiveReport.value) return {};
  if (viewMode.value === 'design' && showFormulasInDesign.value) return {};
  if (evalResult.value) return {};
  return evaluateStaticPreview(doc.value);
});

const stopCalculation = () => {
  if (activeAbortController) {
    try { activeAbortController.abort(); } catch {}
    activeAbortController = null;
  }
  isCalculating.value = false;
};

// 只有点击「召唤数据」按钮才会执行
const summonReportData = async () => {
  if (!hasActiveReport.value) return;
  commitFormulaBar();
  commitInlineEdit(false);

  const invalidFuncs = validateDocumentFunctions(doc.value);
  if (invalidFuncs.length > 0) {
    errorNotice.value = `发现未定义或语法错误的公式（${invalidFuncs[0].coord}: ${invalidFuncs[0].error}），请先修正或查阅“函数说明”`;
    return;
  }

  if (activeAbortController) {
    try { activeAbortController.abort(); } catch {}
  }
  const controller = new AbortController();
  activeAbortController = controller;

  errorNotice.value = '';
  isCalculating.value = true;

  try {
    const win = effectiveWindow.value;
    const res = await evaluateReportDocument(
      doc.value,
      {
        startStr: win.startStr,
        endStr: win.endStr,
        baseDate: win.baseDate,
        periodLabel: win.periodLabel
      },
      controller.signal
    );

    if (controller.signal.aborted || isDisposed) return;

    evalResult.value = res;
    viewMode.value = 'preview';
  } catch (err: any) {
    if (!controller.signal.aborted && !isDisposed) {
      errorNotice.value = err?.message || '召唤报表数据发生异常';
    }
  } finally {
    if (activeAbortController === controller) {
      activeAbortController = null;
    }
    isCalculating.value = false;
  }
};

// ============================================================================
// 7. 渲染视图构建（默认居中、合并格、拖拽阴影高亮）
// ============================================================================
const mergeIndex = computed(() => {
  const map = new Map<string, MergeRange>();
  const hidden = new Set<string>();
  for (const m of doc.value.merges) {
    for (let rr = m.startRow; rr <= m.endRow; rr++) {
      for (let cc = m.startCol; cc <= m.endCol; cc++) {
        const k = cellKey(rr, cc);
        map.set(k, m);
        if (rr !== m.startRow || cc !== m.startCol) {
          hidden.add(k);
        }
      }
    }
  }
  return { map, hidden };
});

const isCellSelected = (r: number, c: number): boolean => {
  const { r1, r2, c1, c2 } = normalizedSel.value;
  return r >= r1 && r <= r2 && c >= c1 && c <= c2;
};

const isCellActiveAnchor = (r: number, c: number): boolean => {
  return selectionStart.value.r === r && selectionStart.value.c === c;
};

const isCellInFillPreview = (r: number, c: number): boolean => {
  if (!isDraggingFillHandle.value || !fillTargetEnd.value) return false;
  const { r1, r2, c1, c2 } = normalizedSel.value;
  const t = fillTargetEnd.value;
  if (t.r > r2) {
    return r > r2 && r <= t.r && c >= c1 && c <= c2;
  }
  if (t.c > c2) {
    return c > c2 && c <= t.c && r >= r1 && r <= r2;
  }
  return false;
};

const isCellInMoveDropPreview = (r: number, c: number): boolean => {
  if (!isDraggingMoveCells.value || !moveHoverTarget.value) return false;
  const { r1, r2, c1, c2 } = normalizedSel.value;
  const h = moveHoverTarget.value;
  const rows = r2 - r1;
  const cols = c2 - c1;
  return r >= h.r && r <= h.r + rows && c >= h.c && c <= h.c + cols;
};

interface CachedCellRender {
  hidden: boolean;
  rowspan: number;
  colspan: number;
  endCol: number;
  text: string;
  isError: boolean;
  isFormula: boolean;
  title: string;
  tdStyle: Record<string, string | undefined>;
}

const cellRenderGrid = computed<CachedCellRender[]>(() => {
  if (!hasActiveReport.value) return [];
  const d = doc.value;
  const rowCount = d.rowCount;
  const colCount = d.colCount;
  const cells = d.cells;
  const rowHeights = d.rowHeights;
  const { map: mMap, hidden: mHidden } = mergeIndex.value;
  const isPreview = viewMode.value === 'preview';
  const showSource = !isPreview && showFormulasInDesign.value;
  const evCells = evalResult.value?.cells;
  const staticCells = staticPreviewMap.value;

  const solidEdge = '1px solid #334155';
  const dashedEdge = '1px dashed #94a3b8';

  const hasCellBorderFast = (rr: number, cc: number): boolean => {
    if (rr < 0 || cc < 0 || rr >= rowCount || cc >= colCount) return false;
    const k = cellKey(rr, cc);
    const m = mMap.get(k);
    const tk = m ? cellKey(m.startRow, m.startCol) : k;
    return cells[tk]?.style?.border !== false;
  };

  const result: CachedCellRender[] = new Array(rowCount * colCount);
  for (let r = 0; r < rowCount; r++) {
    const baseH = rowHeights[r] || 26;
    const h = isPreview ? Math.max(32, Math.round(baseH * 1.22)) : Math.round(baseH);
    const rowOffset = r * colCount;

    for (let c = 0; c < colCount; c++) {
      const k = cellKey(r, c);
      if (mHidden.has(k)) {
        result[rowOffset + c] = {
          hidden: true,
          rowspan: 1,
          colspan: 1,
          endCol: c,
          text: '',
          isError: false,
          isFormula: false,
          title: '',
          tdStyle: {}
        };
        continue;
      }

      const m = mMap.get(k);
      const rowspan = m && m.startRow === r && m.startCol === c ? m.endRow - m.startRow + 1 : 1;
      const colspan = m && m.startRow === r && m.startCol === c ? m.endCol - m.startCol + 1 : 1;

      const rawCell = cells[k];
      const raw = rawCell?.raw ?? '';
      let style: CellStyle = rawCell?.style
        ? { border: true, fontSize: 12, align: 'center', vAlign: 'middle', ...rawCell.style }
        : { border: true, fontSize: 12, align: 'center', vAlign: 'middle' };

      let text: string;
      let isError = false;
      let isFormula = raw.startsWith('=');
      let title = raw;

      if (showSource) {
        text = raw;
      } else {
        const ev = evCells?.[k] || staticCells[k];
        if (ev) {
          text = ev.displayText;
          isError = Boolean(ev.error);
          isFormula = ev.isFormula;
          title = ev.error ? `公式错误 ${ev.error}\n公式: ${ev.raw}` : (ev.isFormula ? `公式: ${ev.raw}` : ev.displayText);
          style = ev.style;
        } else {
          text = isFormula ? '--' : raw;
        }
      }

      const baseFont = style.fontSize || 12;
      const fontSize = isPreview ? (baseFont >= 15 ? baseFont + 2 : baseFont + 1) : baseFont;
      const hasBorder = style.border !== false;

      let borderTop = 'none';
      let borderRight = 'none';
      let borderBottom = 'none';
      let borderLeft = 'none';

      if (hasBorder) {
        borderRight = solidEdge;
        borderBottom = solidEdge;

        let topNeedsBorder = r === 0;
        if (!topNeedsBorder) {
          for (let cc = c; cc < c + colspan; cc++) {
            if (!hasCellBorderFast(r - 1, cc)) {
              topNeedsBorder = true;
              break;
            }
          }
        }
        if (topNeedsBorder) borderTop = solidEdge;

        let leftNeedsBorder = c === 0;
        if (!leftNeedsBorder) {
          for (let rr = r; rr < r + rowspan; rr++) {
            if (!hasCellBorderFast(rr, c - 1)) {
              leftNeedsBorder = true;
              break;
            }
          }
        }
        if (leftNeedsBorder) borderLeft = solidEdge;
      } else if (!isPreview) {
        if (r === 0) borderTop = dashedEdge;
        if (c === 0) borderLeft = dashedEdge;

        let rightAdjHasBorder = false;
        for (let rr = r; rr < r + rowspan; rr++) {
          if (hasCellBorderFast(rr, c + colspan)) {
            rightAdjHasBorder = true;
            break;
          }
        }
        borderRight = rightAdjHasBorder ? 'none' : dashedEdge;

        let bottomAdjHasBorder = false;
        for (let cc = c; cc < c + colspan; cc++) {
          if (hasCellBorderFast(r + rowspan, cc)) {
            bottomAdjHasBorder = true;
            break;
          }
        }
        borderBottom = bottomAdjHasBorder ? 'none' : dashedEdge;
      }

      result[rowOffset + c] = {
        hidden: false,
        rowspan,
        colspan,
        endCol: c + colspan - 1,
        text,
        isError,
        isFormula,
        title,
        tdStyle: {
          height: `${h}px`,
          fontSize: `${fontSize}px`,
          fontWeight: style.bold ? '700' : '400',
          fontStyle: style.italic ? 'italic' : 'normal',
          textAlign: style.align || 'center',
          verticalAlign: style.vAlign || 'middle',
          color: style.color || '#000000',
          backgroundColor: style.bgColor || undefined,
          borderTop,
          borderRight,
          borderBottom,
          borderLeft
        }
      };
    }
  }
  return result;
});

const dragBadgeText = computed<string>(() => {
  if (isDraggingMoveCells.value && moveHoverTarget.value) {
    const dest = cellCoordToLabel(moveHoverTarget.value.r, moveHoverTarget.value.c);
    const sample = activeCell.value.raw || '(空白)';
    return `移动 ${activeCoordLabel.value} → ${dest} ｜ ${sample.slice(0, 26)}`;
  }
  if (isDraggingFillHandle.value && fillTargetEnd.value) {
    return `公式自动填充至 ${cellCoordToLabel(fillTargetEnd.value.r, fillTargetEnd.value.c)}`;
  }
  if (isDraggingSelection.value) {
    const { r1, r2, c1, c2 } = normalizedSel.value;
    return `框选 ${activeCoordLabel.value} (${r2 - r1 + 1}行 × ${c2 - c1 + 1}列)`;
  }
  return '';
});

// 键盘快捷键
const onGridKeyDown = (e: KeyboardEvent) => {
  if (!hasActiveReport.value || viewMode.value !== 'design') return;
  const tag = (e.target as HTMLElement)?.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

  const { r, c } = selectionStart.value;
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
    e.preventDefault();
    handleSaveReportToDisk();
    return;
  }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c') {
    e.preventDefault();
    copySelection();
    return;
  }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'v') {
    e.preventDefault();
    pasteSelection();
    return;
  }
  if (e.key === 'Delete' || e.key === 'Backspace') {
    e.preventDefault();
    clearSelectionCells();
    return;
  }
  if (e.key === 'F2' || e.key === 'Enter') {
    e.preventDefault();
    startInlineEdit(r, c);
    return;
  }
  if (e.key === 'ArrowUp') {
    e.preventDefault();
    const nr = Math.max(0, r - 1);
    selectionStart.value = { r: nr, c };
    selectionEnd.value = { r: nr, c };
  } else if (e.key === 'ArrowDown') {
    e.preventDefault();
    const nr = Math.min(doc.value.rowCount - 1, r + 1);
    selectionStart.value = { r: nr, c };
    selectionEnd.value = { r: nr, c };
  } else if (e.key === 'ArrowLeft') {
    e.preventDefault();
    const nc = Math.max(0, c - 1);
    selectionStart.value = { r, c: nc };
    selectionEnd.value = { r, c: nc };
  } else if (e.key === 'ArrowRight' || e.key === 'Tab') {
    e.preventDefault();
    const nc = Math.min(doc.value.colCount - 1, c + 1);
    selectionStart.value = { r, c: nc };
    selectionEnd.value = { r, c: nc };
  } else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
    startInlineEdit(r, c, e.key);
  }
};

// ============================================================================
// 8. 可拖拽函数说明提示弹框状态
// ============================================================================
const showDocsModal = ref<boolean>(false);
const docsModalPos = ref<{ x: number; y: number }>({ x: 160, y: 76 });
let isDraggingDocsModal = false;
let docsDragOffset = { x: 0, y: 0 };

const openDocsModal = () => {
  if (!showDocsModal.value && typeof window !== 'undefined') {
    const modalW = Math.min(840, window.innerWidth - 32);
    const modalH = Math.min(Math.round(window.innerHeight * 0.76), 660);
    docsModalPos.value = {
      x: Math.max(16, Math.round((window.innerWidth - modalW) / 2)),
      y: Math.max(24, Math.min(80, window.innerHeight - modalH - 24))
    };
  }
  showDocsModal.value = true;
};

const toggleDocsModal = () => {
  if (showDocsModal.value) showDocsModal.value = false;
  else openDocsModal();
};

const onDragDocsModalMove = (e: MouseEvent) => {
  if (!isDraggingDocsModal) return;
  const maxX = Math.max(16, window.innerWidth - 260);
  const maxY = Math.max(16, window.innerHeight - 60);
  docsModalPos.value = {
    x: Math.max(0, Math.min(maxX, e.clientX - docsDragOffset.x)),
    y: Math.max(0, Math.min(maxY, e.clientY - docsDragOffset.y))
  };
};

const stopDragDocsModal = () => {
  if (!isDraggingDocsModal) return;
  isDraggingDocsModal = false;
  document.removeEventListener('mousemove', onDragDocsModalMove);
  document.removeEventListener('mouseup', stopDragDocsModal);
};

const startDragDocsModal = (e: MouseEvent) => {
  if ((e.target as HTMLElement)?.closest('button, input')) return;
  isDraggingDocsModal = true;
  docsDragOffset = {
    x: e.clientX - docsModalPos.value.x,
    y: e.clientY - docsModalPos.value.y
  };
  document.addEventListener('mousemove', onDragDocsModalMove);
  document.addEventListener('mouseup', stopDragDocsModal);
};

const docSearchQuery = ref<string>('');
const docCatFilter = ref<'all' | FunctionDocCategory>('all');
const copiedFuncExample = ref<string>('');

const filteredFunctionDocs = computed(() => {
  const kw = docSearchQuery.value.trim().toLowerCase();
  const cat = docCatFilter.value;
  return REPORT_FUNCTION_DOCS.filter(fn => {
    if (cat !== 'all' && fn.category !== cat) return false;
    if (!kw) return true;
    const blob = `${fn.name} ${(fn.aliases || []).join(' ')} ${fn.signature} ${fn.summary} ${fn.params.map(p => `${p.name} ${p.meaning}`).join(' ')}`.toLowerCase();
    return blob.includes(kw);
  });
});

const copyFuncExample = async (example: string) => {
  try {
    await navigator.clipboard.writeText(example);
    copiedFuncExample.value = example;
    setTimeout(() => {
      if (copiedFuncExample.value === example) copiedFuncExample.value = '';
    }, 1500);
  } catch {}
};

// ============================================================================
// 9. 导出 & 打印
// ============================================================================
const ensureEvaluatedMap = (): Record<string, EvaluatedCell> => {
  return evalResult.value?.cells || staticPreviewMap.value;
};

const handleExportExcel = () => {
  if (!hasActiveReport.value) return;
  exportReportToExcelXml(
    doc.value,
    ensureEvaluatedMap(),
    `${doc.value.name || 'PRS7000报表'}_${effectiveWindow.value.periodLabel}`
  );
};

const handleExportCsv = () => {
  if (!hasActiveReport.value) return;
  exportReportToCsv(
    doc.value,
    ensureEvaluatedMap(),
    `${doc.value.name || 'PRS7000报表'}_${effectiveWindow.value.periodLabel}`
  );
};

const buildReportPrintDocument = (): ScadaPrintDocument => {
  const rDoc = doc.value;
  const grid = cellRenderGrid.value;
  const rowCount = Math.max(0, rDoc.rowCount || 0);
  const colCount = Math.max(1, rDoc.colCount || 1);

  const rawWidths = Array.from({ length: colCount }, (_, c) => Math.max(24, Number(rDoc.colWidths?.[c]) || 80));
  const totalW = rawWidths.reduce((sum, w) => sum + w, 0) || 1;
  const reportColWidthsPct = rawWidths.map((w) => (w / totalW) * 100);

  const reportRows: ScadaPrintReportRow[] = [];
  for (let r = 0; r < rowCount; r++) {
    const rowCells: ScadaPrintReportCell[] = [];
    const rowOffset = r * colCount;
    const rawH = Math.max(20, Math.round(Number(rDoc.rowHeights?.[r]) || 28));

    for (let c = 0; c < colCount; c++) {
      const cell = grid[rowOffset + c];
      if (!cell || cell.hidden) continue;

      const s = cell.tdStyle || {};
      const styles: string[] = [];
      if (s.fontSize) styles.push(`font-size:${s.fontSize}`);
      if (s.fontWeight) styles.push(`font-weight:${s.fontWeight}`);
      if (s.fontStyle && s.fontStyle !== 'normal') styles.push(`font-style:${s.fontStyle}`);
      if (s.textAlign) styles.push(`text-align:${s.textAlign}`);
      if (s.verticalAlign) styles.push(`vertical-align:${s.verticalAlign}`);
      if (s.color) styles.push(`color:${s.color}`);
      if (s.backgroundColor) styles.push(`background-color:${s.backgroundColor}`);
      if (s.borderTop) styles.push(`border-top:${s.borderTop}`);
      if (s.borderRight) styles.push(`border-right:${s.borderRight}`);
      if (s.borderBottom) styles.push(`border-bottom:${s.borderBottom}`);
      if (s.borderLeft) styles.push(`border-left:${s.borderLeft}`);

      rowCells.push({
        text: cell.text || '',
        rowspan: cell.rowspan || 1,
        colspan: cell.colspan || 1,
        styleText: styles.length > 0 ? `${styles.join(';')};` : '',
        isError: cell.isError
      });
    }

    reportRows.push({
      rowIndex: r,
      heightPx: rawH,
      cells: rowCells
    });
  }

  return {
    title: rDoc.name || '综合运行报表',
    subtitle: `统计时段: ${effectiveWindow.value.periodLabel} · 规格: ${rowCount} 行 × ${colCount} 列`,
    metaLeft: `报表周期类型: ${rDoc.periodType || 'custom'}`,
    kind: 'report',
    reportColWidthsPct,
    reportRows,
    emptyText: '当前报表无有效单元格内容'
  };
};

const handlePrint = () => {
  if (!hasActiveReport.value) return;
  const title = `报表打印 - ${doc.value.name || '综合报表'}`;
  const openPrint = () => {
    const printDoc = buildReportPrintDocument();
    requestScadaPrint({ title, landscape: true, document: printDoc });
  };
  if (viewMode.value !== 'preview') {
    viewMode.value = 'preview';
    nextTick(openPrint);
  } else {
    openPrint();
  }
};

// ============================================================================
// 10. 生命周期（仅扫描磁盘报表，绝不自动生成或加载不存在的报表，也绝不自动召唤数据）
// ============================================================================
onMounted(async () => {
  isDisposed = false;
  document.addEventListener('mouseup', onGlobalMouseUp);
  document.addEventListener('click', closeContextMenu);

  if (!scadaFacilities.value || scadaFacilities.value.length === 0) {
    await loadLocalScadaConfigFile();
  }
  ensureTreeExpanded();

  await refreshDiskReports();
  if (diskReports.value.length > 0) {
    loadDiskReportIntoWorkspace(diskReports.value[0], true);
  } else {
    clearWorkspaceToEmpty();
  }
});

onBeforeUnmount(() => {
  isDisposed = true;
  stopCalculation();
  stopDragDocsModal();
  document.removeEventListener('mouseup', onGlobalMouseUp);
  document.removeEventListener('click', closeContextMenu);
  document.removeEventListener('mousemove', onResizeDimMove);
  document.removeEventListener('mouseup', stopResizeDim);
});
</script>

<template>
  <div
    v-if="visible"
    tabindex="0"
    @keydown="onGridKeyDown"
    :class="[
      isEmbedded
        ? 'w-full h-full bg-[#f4efe4] text-black flex flex-col font-sans select-none overflow-hidden text-sm focus:outline-none'
        : 'fixed inset-0 z-50 bg-slate-950/75 flex flex-col select-none p-1 md:p-2 focus:outline-none'
    ]"
  >
    <div
      class="w-full h-full bg-[#f4efe4] text-black flex flex-col font-sans select-none overflow-hidden text-sm"
      :class="{ 'rounded-lg shadow-2xl border-2 border-[#8c826d]': !isEmbedded }"
    >
      <!-- 非嵌入模式窗口头 -->
      <div
        v-if="!isEmbedded"
        class="h-10 bg-[#ebe4d4] border-b border-[#b8ad96] px-4 flex items-center justify-between shrink-0 print:hidden"
      >
        <div class="flex items-center gap-2 font-bold text-black text-[15px]">
          <FileSpreadsheet class="w-4 h-4 text-emerald-700" />
          <span>PRS-7000 自由报表系统</span>
        </div>
        <button @click="emit('close')" class="p-1 rounded hover:bg-[#ded5c0] text-black cursor-pointer">
          <X class="w-4 h-4" />
        </button>
      </div>

      <!-- ===================================================================== -->
      <!-- 1. 主功能工具栏                                                         -->
      <!-- ===================================================================== -->
      <div class="bg-[#f4efe4] border-b border-[#b8ad96] px-2.5 py-1.5 flex flex-col gap-1.5 shrink-0 print:hidden">
        <!-- 第一行：视图切换、周期设置、召唤数据、磁盘保存、导出打印 -->
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="flex flex-wrap items-center gap-1.5">
            <button
              @click="showSidebar = !showSidebar"
              class="h-8 px-2 bg-[#f2eee3] hover:bg-[#e4dcce] border border-[#b8ad96] text-black flex items-center gap-1 text-[12px] cursor-pointer"
            >
              <PanelLeftClose v-if="showSidebar" class="w-4 h-4" />
              <PanelLeftOpen v-else class="w-4 h-4" />
              <span>{{ showSidebar ? '收起侧栏' : '报表/向导' }}</span>
            </button>

            <!-- 核心模式切换：运行预览（默认） / 设计编辑 -->
            <div class="flex items-center border border-[#8c826d] bg-white">
              <button
                @click="viewMode = 'preview'"
                :disabled="!hasActiveReport"
                class="h-7 px-2.5 text-[12.5px] font-bold flex items-center gap-1 cursor-pointer border-r border-[#cfc5b0] disabled:opacity-45"
                :class="viewMode === 'preview' ? 'bg-sky-700 text-white' : 'text-black hover:bg-[#ebe4d4]'"
              >
                <FileSpreadsheet class="w-3.5 h-3.5" />
                <span>运行预览</span>
              </button>
              <button
                @click="viewMode = 'design'"
                :disabled="!hasActiveReport"
                class="h-7 px-2.5 text-[12.5px] font-bold flex items-center gap-1 cursor-pointer disabled:opacity-45"
                :class="viewMode === 'design' ? 'bg-amber-600 text-white' : 'text-black hover:bg-[#ebe4d4]'"
              >
                <Pencil class="w-3.5 h-3.5" />
                <span>设计编辑</span>
              </button>
            </div>

            <!-- 统计周期 -->
            <div class="flex items-center border border-[#b8ad96] bg-white">
              <button
                v-for="p in [
                  { id: 'daily', label: '日报' },
                  { id: 'monthly', label: '月报' }
                ]"
                :key="p.id"
                @click="periodMode = p.id as any"
                class="h-7 px-2.5 text-[12px] cursor-pointer border-r last:border-r-0 border-[#dcd3bf]"
                :class="periodMode === p.id ? 'bg-sky-700 text-white font-bold' : 'text-black hover:bg-[#ebe4d4]'"
              >
                {{ p.label }}
              </button>
            </div>

            <div class="flex items-center gap-1 h-8 px-2 bg-white border border-[#b8ad96] text-[12px] text-black">
              <Calendar class="w-3.5 h-3.5 text-slate-900 shrink-0" />
              <input v-if="periodMode === 'daily'" type="date" v-model="selectedDate" class="font-mono text-black focus:outline-none cursor-pointer" />
              <input v-else type="month" v-model="selectedMonth" class="font-mono text-black focus:outline-none cursor-pointer" />
            </div>
          </div>

          <!-- 右侧核心操作按钮：函数说明放在召唤数据前面 -->
          <div class="flex flex-wrap items-center gap-1.5">
            <button
              @click="toggleDocsModal"
              class="h-8 px-2.5 border text-[12px] font-bold cursor-pointer flex items-center gap-1"
              :class="showDocsModal ? 'bg-emerald-700 hover:bg-emerald-800 border-emerald-900 text-white' : 'bg-[#f2eee3] hover:bg-[#e4dcce] border-[#b8ad96] text-black'"
            >
              <BookOpen class="w-3.5 h-3.5" :class="showDocsModal ? 'text-white' : 'text-emerald-700'" />
              <span>函数说明</span>
            </button>

            <button
              @click="summonReportData"
              :disabled="!hasActiveReport || isCalculating"
              class="h-8 px-3.5 bg-sky-700 hover:bg-sky-800 active:bg-sky-900 border border-sky-950 text-white text-[13px] font-bold cursor-pointer flex items-center gap-1.5 disabled:opacity-45"
            >
              <Play v-if="!isCalculating" class="w-3.5 h-3.5 fill-current" />
              <RefreshCw v-else class="w-3.5 h-3.5 animate-spin" />
              <span>{{ isCalculating ? '召唤中...' : '召唤数据' }}</span>
            </button>

            <button
              v-if="isCalculating"
              @click="stopCalculation"
              class="h-8 px-2.5 bg-rose-600 hover:bg-rose-700 border border-rose-800 text-white text-[12px] font-medium cursor-pointer flex items-center gap-1"
            >
              <Square class="w-3 h-3 fill-current" />
              <span>停止</span>
            </button>

            <button
              @click="openNewReportDialog"
              class="h-8 px-2.5 bg-[#f2eee3] hover:bg-[#e4dcce] border border-[#b8ad96] text-black text-[12px] font-medium cursor-pointer flex items-center gap-1"
            >
              <FilePlus2 class="w-3.5 h-3.5 text-emerald-700" />
              <span>新建报表</span>
            </button>

            <button
              @click="handleSaveReportToDisk"
              :disabled="!hasActiveReport || isSavingDisk"
              class="h-8 px-2.5 border text-[12px] font-bold cursor-pointer flex items-center gap-1 disabled:opacity-45"
              :class="hasActiveReport && (isDirty || !savedDiskName) ? 'bg-emerald-700 hover:bg-emerald-800 border-emerald-900 text-white' : 'bg-[#f2eee3] hover:bg-[#e4dcce] border-[#b8ad96] text-black'"
            >
              <Save class="w-3.5 h-3.5" />
              <span>{{ isSavingDisk ? '保存中...' : '保存报表' }}</span>
            </button>

            <button
              @click="handleExportExcel"
              :disabled="!hasActiveReport"
              class="h-8 px-2.5 bg-[#f2eee3] hover:bg-[#e4dcce] border border-[#b8ad96] text-black text-[12px] font-medium cursor-pointer flex items-center gap-1 disabled:opacity-45"
            >
              <Download class="w-3.5 h-3.5 text-emerald-700" />
              <span>导出XLS</span>
            </button>

            <button
              @click="handleExportCsv"
              :disabled="!hasActiveReport"
              class="h-8 px-2 bg-[#f2eee3] hover:bg-[#e4dcce] border border-[#b8ad96] text-black text-[12px] cursor-pointer disabled:opacity-45"
            >
              CSV
            </button>

            <button
              @click="handlePrint"
              :disabled="!hasActiveReport"
              class="h-8 px-2.5 bg-[#f2eee3] hover:bg-[#e4dcce] border border-[#b8ad96] text-black text-[12px] font-medium cursor-pointer flex items-center gap-1 disabled:opacity-45"
            >
              <Printer class="w-3.5 h-3.5 text-black" />
              <span>打印</span>
            </button>
          </div>
        </div>

        <!-- 第二行：设计态格式化工具栏 -->
        <div
          v-if="hasActiveReport && viewMode === 'design'"
          class="flex flex-wrap items-center gap-1.5 pt-1 border-t border-[#d8ceb8] text-[12px]"
        >
          <div class="flex items-center border border-[#b8ad96] bg-white">
            <button
              @click="toggleBold"
              class="h-7 w-7 flex items-center justify-center border-r border-[#dcd3bf] cursor-pointer"
              :class="activeCell.style?.bold ? 'bg-sky-700 text-white' : 'hover:bg-[#ebe4d4]'"
              title="加粗"
            >
              <Bold class="w-3.5 h-3.5" />
            </button>
            <button
              @click="toggleItalic"
              class="h-7 w-7 flex items-center justify-center border-r border-[#dcd3bf] cursor-pointer"
              :class="activeCell.style?.italic ? 'bg-sky-700 text-white' : 'hover:bg-[#ebe4d4]'"
              title="斜体"
            >
              <Italic class="w-3.5 h-3.5" />
            </button>
            <select
              :value="activeCell.style?.fontSize || 12"
              @change="applyStyleToSelection({ fontSize: Number(($event.target as HTMLSelectElement).value) })"
              class="h-7 px-1 bg-white text-[11.5px] font-mono focus:outline-none cursor-pointer border-r border-[#dcd3bf]"
              title="字号"
            >
              <option :value="11">11</option>
              <option :value="12">12</option>
              <option :value="13">13</option>
              <option :value="14">14</option>
              <option :value="16">16</option>
              <option :value="18">18</option>
            </select>
            <select
              :value="activeCell.style?.decimals ?? 'auto'"
              @change="applyStyleToSelection({ decimals: ($event.target as HTMLSelectElement).value === 'auto' ? 'auto' : Number(($event.target as HTMLSelectElement).value) })"
              class="h-7 px-1 bg-white text-[11.5px] focus:outline-none cursor-pointer"
              title="小数位数"
            >
              <option value="auto">小数:自动</option>
              <option :value="0">0位整数</option>
              <option :value="1">1位小数</option>
              <option :value="2">2位小数</option>
              <option :value="3">3位小数</option>
              <option :value="4">4位小数</option>
            </select>
          </div>

          <div class="flex items-center border border-[#b8ad96] bg-white">
            <button
              @click="applyStyleToSelection({ align: 'left' })"
              class="h-7 w-7 flex items-center justify-center border-r border-[#dcd3bf] cursor-pointer"
              :class="activeCell.style?.align === 'left' ? 'bg-sky-700 text-white' : 'hover:bg-[#ebe4d4]'"
              title="左对齐"
            >
              <AlignLeft class="w-3.5 h-3.5" />
            </button>
            <button
              @click="applyStyleToSelection({ align: 'center' })"
              class="h-7 w-7 flex items-center justify-center border-r border-[#dcd3bf] cursor-pointer"
              :class="(activeCell.style?.align || 'center') === 'center' ? 'bg-sky-700 text-white' : 'hover:bg-[#ebe4d4]'"
              title="居中对齐（默认）"
            >
              <AlignCenter class="w-3.5 h-3.5" />
            </button>
            <button
              @click="applyStyleToSelection({ align: 'right' })"
              class="h-7 w-7 flex items-center justify-center cursor-pointer"
              :class="activeCell.style?.align === 'right' ? 'bg-sky-700 text-white' : 'hover:bg-[#ebe4d4]'"
              title="右对齐"
            >
              <AlignRight class="w-3.5 h-3.5" />
            </button>
          </div>

          <div class="flex items-center gap-1 px-1.5 h-7 bg-white border border-[#b8ad96]">
            <label class="flex items-center gap-1 cursor-pointer" title="文字颜色">
              <span class="text-[11px] font-bold">A</span>
              <input
                type="color"
                :value="activeCell.style?.color || '#0f172a'"
                @input="applyStyleToSelection({ color: ($event.target as HTMLInputElement).value })"
                class="w-4 h-4 p-0 border-0 cursor-pointer bg-transparent"
              />
            </label>
            <span class="text-[#9a8f79]">|</span>
            <label class="flex items-center gap-1 cursor-pointer" title="单元格填充背景色">
              <span class="text-[11px]">底</span>
              <input
                type="color"
                :value="activeCell.style?.bgColor || '#ffffff'"
                @input="applyStyleToSelection({ bgColor: ($event.target as HTMLInputElement).value })"
                class="w-4 h-4 p-0 border-0 cursor-pointer bg-transparent"
              />
            </label>
            <button
              @click="toggleBorder"
              class="ml-1 px-1.5 py-0.5 text-[11px] border border-[#cfc5b0] cursor-pointer"
              :class="activeCell.style?.border !== false ? 'bg-[#ebe4d4] font-bold text-black' : 'bg-white text-slate-900'"
            >
              框线
            </button>
          </div>

          <div class="flex items-center border border-[#b8ad96] bg-white">
            <button @click="mergeSelection" class="h-7 px-2 flex items-center gap-1 border-r border-[#dcd3bf] hover:bg-[#ebe4d4] cursor-pointer">
              <Merge class="w-3.5 h-3.5" /><span>合并</span>
            </button>
            <button @click="unmergeSelection" class="h-7 px-2 flex items-center gap-1 hover:bg-[#ebe4d4] cursor-pointer">
              <Split class="w-3.5 h-3.5" /><span>拆分</span>
            </button>
          </div>

          <div class="flex items-center border border-[#b8ad96] bg-white">
            <button @click="insertRowAt(normalizedSel.r1)" class="h-7 px-1.5 flex items-center gap-0.5 border-r border-[#dcd3bf] hover:bg-[#ebe4d4] cursor-pointer" title="上方插入行">
              <Plus class="w-3 h-3" /><span>行</span>
            </button>
            <button @click="deleteRowAt(normalizedSel.r1)" class="h-7 px-1.5 flex items-center gap-0.5 border-r border-[#dcd3bf] hover:bg-rose-50 text-rose-700 cursor-pointer" title="删除当前行">
              <Minus class="w-3 h-3" /><span>行</span>
            </button>
            <button @click="insertColAt(normalizedSel.c1)" class="h-7 px-1.5 flex items-center gap-0.5 border-r border-[#dcd3bf] hover:bg-[#ebe4d4] cursor-pointer" title="左侧插入列">
              <Plus class="w-3 h-3" /><span>列</span>
            </button>
            <button @click="deleteColAt(normalizedSel.c1)" class="h-7 px-1.5 flex items-center gap-0.5 hover:bg-rose-50 text-rose-700 cursor-pointer" title="删除当前列">
              <Minus class="w-3 h-3" /><span>列</span>
            </button>
          </div>

          <div class="flex items-center border border-[#b8ad96] bg-white">
            <button @click="fillDownOneOrTable" class="h-7 px-2 flex items-center gap-1 border-r border-[#dcd3bf] hover:bg-[#ebe4d4] cursor-pointer text-sky-900 font-medium">
              <ArrowDownToLine class="w-3.5 h-3.5" /><span>向下填充</span>
            </button>
            <button @click="fillRightOne" class="h-7 px-2 flex items-center gap-1 hover:bg-[#ebe4d4] cursor-pointer text-sky-900 font-medium">
              <ArrowRightToLine class="w-3.5 h-3.5" /><span>向右填充</span>
            </button>
          </div>

          <label class="flex items-center gap-1 px-2 h-7 bg-white border border-[#b8ad96] cursor-pointer ml-auto text-black">
            <input type="checkbox" v-model="showFormulasInDesign" class="accent-sky-700 cursor-pointer" />
            <span>显示公式源码</span>
          </label>
        </div>

        <!-- 第三行：公式编辑栏 (设计态) / 报表名称栏 (预览态) -->
        <div
          v-if="hasActiveReport && viewMode === 'design'"
          class="flex items-center gap-1.5 pt-1 border-t border-[#d8ceb8]"
        >
          <div class="h-7 w-20 bg-white border border-[#b8ad96] flex items-center justify-center font-mono font-bold text-black text-[12px] shrink-0">
            {{ activeCoordLabel }}
          </div>
          <div class="h-7 px-2 bg-[#ebe4d4] border border-[#b8ad96] flex items-center font-serif italic font-bold text-sky-900 shrink-0">
            fx
          </div>
          <input
            ref="formulaInputRef"
            v-model="formulaBarText"
            @keydown.enter.prevent="commitFormulaBar"
            @blur="commitFormulaBar"
            placeholder='=YC(62000001, "@ROW")'
            class="flex-1 h-7 px-2.5 bg-white border border-[#b8ad96] font-mono text-[12.5px] text-black placeholder:text-slate-600 focus:outline-none focus:border-sky-700"
          />
          <div v-if="errorNotice" class="flex items-center gap-1.5 text-[12px] font-medium text-rose-700 shrink-0">
            <AlertTriangle class="w-3.5 h-3.5 shrink-0" />
            <span>{{ errorNotice }}</span>
            <button @click="errorNotice = ''" class="text-black cursor-pointer"><X class="w-3 h-3" /></button>
          </div>
        </div>

        <div
          v-else-if="errorNotice"
          class="flex items-center gap-1.5 pt-1 border-t border-[#d8ceb8] text-[12px] font-medium text-rose-700"
        >
          <AlertTriangle class="w-3.5 h-3.5 shrink-0" />
          <span>{{ errorNotice }}</span>
          <button @click="errorNotice = ''" class="text-black cursor-pointer"><X class="w-3 h-3" /></button>
        </div>
      </div>

      <!-- ===================================================================== -->
      <!-- 2. 主体工作区：左侧磁盘报表/测点向导 + 右侧表格工作区                 -->
      <!-- ===================================================================== -->
      <div class="flex-1 flex overflow-hidden min-h-0">
        <!-- 左侧栏：磁盘报表管理 / 测点与函数向导 -->
        <div
          v-if="showSidebar"
          class="w-[320px] bg-[#f7f4eb] border-r border-[#b8ad96] flex flex-col shrink-0 min-h-0 print:hidden"
        >
          <!-- 运行预览态只显示「磁盘报表」；设计编辑态支持切换「磁盘报表 / 测点与函数向导」 -->
          <div
            v-if="viewMode === 'preview'"
            class="h-8 bg-[#e5decb] border-b border-[#b8ad96] px-3 flex items-center shrink-0 text-[12.5px] font-bold text-sky-900"
          >
            磁盘报表
          </div>
          <div v-else class="h-8 bg-[#e5decb] border-b border-[#b8ad96] flex shrink-0 text-[12.5px] font-bold">
            <button
              @click="sidebarTab = 'reports'"
              class="flex-1 cursor-pointer border-r border-[#b8ad96]"
              :class="sidebarTab === 'reports' ? 'bg-[#f7f4eb] text-sky-900 border-t-2 border-t-sky-700' : 'text-black hover:bg-[#ddd4be]'"
            >
              磁盘报表
            </button>
            <button
              @click="sidebarTab = 'wizard'"
              class="flex-1 cursor-pointer"
              :class="sidebarTab === 'wizard' ? 'bg-[#f7f4eb] text-sky-900 border-t-2 border-t-sky-700' : 'text-black hover:bg-[#ddd4be]'"
            >
              测点与函数向导
            </button>
          </div>

          <!-- Tab 1：磁盘报表文件管理 -->
          <div v-if="viewMode === 'preview' || sidebarTab === 'reports'" class="flex-1 flex flex-col min-h-0 overflow-y-auto p-2 space-y-2.5 text-[12px]">
            <button
              @click="reloadDiskReports"
              :disabled="isLoadingDiskList"
              class="w-full h-8 bg-sky-700 hover:bg-sky-800 text-white font-bold flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <RefreshCw class="w-3.5 h-3.5" :class="{ 'animate-spin': isLoadingDiskList }" />
              <span>{{ isLoadingDiskList ? '加载中...' : '重新加载' }}</span>
            </button>

            <!-- 已保存磁盘报表列表 -->
            <div>
              <div class="font-bold text-black mb-1.5 flex items-center justify-between">
                <span>磁盘报表 ({{ diskReports.length }})</span>
              </div>

              <div v-if="diskReports.length > 0" class="space-y-1.5">
                <div
                  v-for="rp in diskReports"
                  :key="rp.name"
                  class="p-2 bg-white border"
                  :class="savedDiskName === rp.name ? 'border-sky-700 bg-sky-50/50' : 'border-[#b8ad96] hover:border-sky-500'"
                >
                  <!-- 行内重命名编辑 -->
                  <div v-if="renamingTargetName === rp.name" class="flex items-center gap-1">
                    <input
                      v-model="renameInputText"
                      @keyup.enter="confirmRename"
                      @keyup.esc="cancelRename"
                      class="flex-1 h-6 px-1.5 border border-sky-700 bg-white text-[12px] text-black focus:outline-none"
                    />
                    <button @click="confirmRename" class="p-1 bg-emerald-700 text-white cursor-pointer" title="确认"><Check class="w-3 h-3" /></button>
                    <button @click="cancelRename" class="p-1 bg-slate-200 text-black cursor-pointer" title="取消"><X class="w-3 h-3" /></button>
                  </div>

                  <!-- 删除行内二次确认 -->
                  <div v-else-if="pendingDeleteName === rp.name" class="flex items-center justify-between gap-2 text-[11.5px]">
                    <span class="text-rose-700 font-bold truncate">确认删除「{{ rp.name }}」？</span>
                    <div class="flex items-center gap-1 shrink-0">
                      <button @click="confirmDeleteDiskReport(rp.name)" class="px-2 py-0.5 bg-rose-600 text-white cursor-pointer">删除</button>
                      <button @click="pendingDeleteName = null" class="px-2 py-0.5 bg-slate-200 text-black cursor-pointer">取消</button>
                    </div>
                  </div>

                  <!-- 正常列表条目 -->
                  <div v-else class="flex items-center justify-between gap-1.5">
                    <div @click="loadDiskReportIntoWorkspace(rp, true)" class="flex-1 min-w-0 cursor-pointer" title="点击查看此报表">
                      <div class="font-bold text-black truncate">{{ rp.name }}</div>
                      <div class="text-[10.5px] font-mono text-slate-900 truncate">
                        {{ rp.rowCount }} 行 × {{ rp.colCount }} 列
                      </div>
                    </div>
                    <div class="flex items-center gap-0.5 shrink-0">
                      <button
                        @click="loadDiskReportIntoWorkspace(rp, false); viewMode = 'design'"
                        class="p-1 text-slate-900 hover:text-amber-700 cursor-pointer"
                        title="打开并设计编辑"
                      >
                        <Pencil class="w-3.5 h-3.5" />
                      </button>
                      <button
                        @click="startRename(rp.name, rp.name)"
                        class="p-1 text-slate-900 hover:text-sky-700 cursor-pointer"
                        title="重命名报表"
                      >
                        <Edit3 class="w-3.5 h-3.5" />
                      </button>
                      <button
                        @click="pendingDeleteName = rp.name"
                        class="p-1 text-slate-900 hover:text-rose-600 cursor-pointer"
                        title="删除磁盘报表"
                      >
                        <Trash2 class="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                </div>
              </div>

              <div v-else class="py-6 px-3 text-center text-slate-900 font-medium text-[12px] bg-white border border-dashed border-[#b8ad96]">
                暂无磁盘报表
              </div>
            </div>
          </div>

          <!-- Tab 2：测点与取数函数向导 -->
          <div v-else class="flex-1 flex flex-col min-h-0">
            <div class="p-2 bg-[#efe9da] border-b border-[#cfc5b0] flex flex-col gap-1.5 shrink-0 text-[12px]">
              <div class="font-bold text-black flex items-center justify-between">
                <span>1. 选择规范函数 (目标: {{ activeCoordLabel }})</span>
                <button @click="openDocsModal" class="text-[11px] text-emerald-800 font-bold hover:underline cursor-pointer">
                  函数说明书
                </button>
              </div>
              <select
                v-model="selectedWizardFunc"
                class="h-7 px-2 bg-white border border-[#b8ad96] font-mono text-[11.5px] text-black focus:outline-none cursor-pointer"
              >
                <option v-for="fn in WIZARD_FUNCTIONS" :key="fn.id" :value="fn.id">{{ fn.label }}</option>
              </select>
              <div class="text-[11px] text-slate-950">
                {{ WIZARD_FUNCTIONS.find(f => f.id === selectedWizardFunc)?.desc }}
              </div>

              <div v-if="selectedWizardFunc === 'YC_TIME'" class="flex items-center gap-1.5">
                <span class="text-black font-medium shrink-0">指定时刻:</span>
                <input v-model="wizardTimeArg" placeholder="12:00" class="flex-1 h-6 px-2 bg-white border border-[#b8ad96] font-mono text-[11.5px] text-black" />
              </div>
              <div v-if="selectedWizardFunc === 'LOAD_RATE'" class="flex items-center gap-1.5">
                <span class="text-black font-medium shrink-0">额定容量/电流:</span>
                <input v-model="wizardRatedCap" placeholder="500" class="flex-1 h-6 px-2 bg-white border border-[#b8ad96] font-mono text-[11.5px] text-black" />
              </div>
              <div v-if="selectedWizardFunc === 'PASS_RATE' || selectedWizardFunc === 'OVER_LIMIT_CNT'" class="flex items-center gap-1.5">
                <span class="text-black font-medium">下限:</span>
                <input v-model="wizardLowLimit" class="w-16 h-6 px-1.5 bg-white border border-[#b8ad96] font-mono text-[11.5px] text-black" />
                <span class="text-black font-medium">上限:</span>
                <input v-model="wizardHighLimit" class="w-16 h-6 px-1.5 bg-white border border-[#b8ad96] font-mono text-[11.5px] text-black" />
              </div>
            </div>

            <div class="p-1.5 bg-[#f4efe4] border-b border-[#cfc5b0] flex flex-col gap-1.5 shrink-0">
              <div class="flex items-center justify-between text-[11.5px]">
                <span class="font-bold text-black">2. 点击测点写入或生成列</span>
                <button
                  @click="handleReloadConfig"
                  class="text-sky-900 font-bold hover:underline flex items-center gap-0.5 cursor-pointer"
                >
                  <RefreshCw class="w-3 h-3" :class="{ 'animate-spin': isReloadingConfig }" />
                  <span>同步点表</span>
                </button>
              </div>
              <div class="flex items-center border border-[#b8ad96] bg-white text-[11.5px]">
                <button
                  v-for="tab in [
                    { id: 'yc', label: '遥测 (YC)' },
                    { id: 'dd', label: '电度 (DD)' }
                  ]"
                  :key="tab.id"
                  @click="wizardCatFilter = tab.id as any"
                  class="flex-1 py-0.5 cursor-pointer border-r last:border-r-0 border-[#dcd3bf]"
                  :class="wizardCatFilter === tab.id ? 'bg-sky-700 text-white font-bold' : 'text-black hover:bg-[#f2eee3]'"
                >
                  {{ tab.label }}
                </button>
              </div>
              <div class="relative">
                <input
                  v-model="wizardSearch"
                  placeholder="搜索测点名 / ID / 设备..."
                  class="w-full h-7 pl-6 pr-2 bg-white border border-[#b8ad96] text-[12px] text-black placeholder:text-slate-600 focus:outline-none focus:border-sky-700"
                />
                <Search class="w-3.5 h-3.5 text-slate-900 absolute left-2 top-1.5" />
              </div>
            </div>

            <div class="flex-1 overflow-y-auto p-1 text-[12px]">
              <div v-for="fac in wizardTree" :key="fac.id" class="mb-0.5">
                <div
                  @click="toggleFacExpand(fac.id)"
                  class="flex items-center gap-1 px-1.5 py-1 hover:bg-[#e8e1d1] cursor-pointer font-bold text-black"
                >
                  <ChevronDown v-if="expandedFacs.has(fac.id) || wizardSearch.trim()" class="w-3.5 h-3.5 shrink-0" />
                  <ChevronRight v-else class="w-3.5 h-3.5 shrink-0" />
                  <span class="truncate">{{ fac.name }}</span>
                </div>
                <div v-if="expandedFacs.has(fac.id) || wizardSearch.trim()" class="pl-3">
                  <div v-for="bay in fac.bays" :key="bay.id">
                    <div
                      @click="toggleBayExpand(bay.id)"
                      class="flex items-center gap-1 px-1.5 py-1 hover:bg-[#e8e1d1] cursor-pointer font-medium text-black"
                    >
                      <ChevronDown v-if="expandedBays.has(bay.id) || wizardSearch.trim()" class="w-3.5 h-3.5 shrink-0" />
                      <ChevronRight v-else class="w-3.5 h-3.5 shrink-0" />
                      <span class="truncate">{{ bay.name }}</span>
                    </div>
                    <div v-if="expandedBays.has(bay.id) || wizardSearch.trim()" class="pl-3">
                      <div v-for="dev in bay.devices" :key="dev.id">
                        <div
                          @click="toggleDevExpand(dev.id)"
                          class="flex items-center gap-1 px-1.5 py-0.5 hover:bg-[#e8e1d1] cursor-pointer text-slate-950 font-medium"
                        >
                          <ChevronDown v-if="expandedDevs.has(dev.id) || wizardSearch.trim()" class="w-3 h-3 shrink-0" />
                          <ChevronRight v-else class="w-3 h-3 shrink-0" />
                          <span class="truncate">{{ dev.name }}</span>
                        </div>
                        <div v-if="expandedDevs.has(dev.id) || wizardSearch.trim()" class="pl-3 py-0.5 space-y-0.5">
                          <div
                            v-for="pt in dev.points"
                            :key="pt.key"
                            class="flex items-center justify-between gap-1 px-1.5 py-1 bg-white border border-[#ddd4bf] hover:border-sky-500 text-[11.5px]"
                          >
                            <div
                              @click="insertPointFormulaToSelection(pt)"
                              class="flex-1 min-w-0 cursor-pointer"
                              :title="`点击将 ${buildFormulaForPoint(pt)} 插入 ${activeCoordLabel}`"
                            >
                              <div class="font-medium text-black truncate">{{ pt.name }}</div>
                              <div class="text-[10.5px] font-mono text-slate-900">
                                {{ pt.category.toUpperCase() }}·{{ pt.id }}{{ pt.unit ? ' (' + pt.unit + ')' : '' }}
                              </div>
                            </div>
                            <div class="flex items-center gap-1 shrink-0">
                              <button
                                @click="appendHourlyColumnForPoint(pt)"
                                class="px-1.5 py-0.5 bg-[#f2eee3] hover:bg-sky-700 hover:text-white border border-[#b8ad96] text-[10.5px] text-sky-800 cursor-pointer"
                                title="从当前选定格向下生成 00:00~23:00 日报整点列"
                              >
                                日报列
                              </button>
                              <button
                                @click="appendMonthlyColumnForPoint(pt)"
                                class="px-1.5 py-0.5 bg-[#e6f4ea] hover:bg-emerald-700 hover:text-white border border-[#9ac7a9] text-[10.5px] text-emerald-800 cursor-pointer"
                                title="从当前选定格向下生成 01日~31日 月报逐日统计列"
                              >
                                月报列
                              </button>
                            </div>
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>

            <div class="p-2 bg-[#ebe4d4] border-t border-[#b8ad96] text-[11px] space-y-1 shrink-0">
              <div class="font-bold text-black flex items-center justify-between">
                <span>常用计算公式（点击插入）:</span>
              </div>
              <div class="flex flex-wrap gap-1 font-mono">
                <button
                  v-for="ex in ['=SUM(B4:B27)', '=AVERAGE(B5:B35)', '=MAX(B5:B35)', '=DAYS_IN_MONTH()', '=PERIOD_TEXT()', '=IF(B4>0,B4,0)']"
                  :key="ex"
                  @click="insertQuickFormulaSnippet(ex)"
                  class="px-1.5 py-0.5 bg-white hover:bg-sky-50 border border-[#b8ad96] text-sky-900 cursor-pointer text-[10.5px]"
                >
                  {{ ex }}
                </button>
              </div>
            </div>
          </div>
        </div>

        <!-- =================================================================== -->
        <!-- 右侧主工作表画布                                                      -->
        <!-- =================================================================== -->
        <div
          @mousemove="onGridMouseMove"
          class="flex-1 overflow-auto min-w-0 min-h-0 relative report-scroll-viewport print:bg-white print:p-0 print:overflow-visible"
          :class="!hasActiveReport ? 'p-4 bg-[#e6e0d2]' : (viewMode === 'design' ? 'p-3 bg-[#e6e0d2]' : 'p-2 bg-[#d4cdbe]')"
        >
          <div
            v-if="!hasActiveReport"
            class="w-full h-full bg-[#faf8f3] border border-[#b8ad96] flex flex-col items-center justify-center gap-3 text-black"
          >
            <FileSpreadsheet class="w-10 h-10 text-slate-900" />
            <div class="text-[14px] font-bold">暂无报表文件</div>
            <button
              @click="openNewReportDialog"
              class="h-8 px-4 bg-sky-700 hover:bg-sky-800 text-white text-[12.5px] font-bold cursor-pointer flex items-center gap-1.5"
            >
              <FilePlus2 class="w-4 h-4" />
              <span>新建报表</span>
            </button>
          </div>

          <div
            v-else
            class="w-fit min-w-full bg-white border border-[#8c826d] print:border-none print:p-0"
            :class="viewMode === 'design' ? 'p-3' : 'p-2.5'"
          >
            <table
              class="border-separate table-fixed report-grid-table"
              :style="
                viewMode === 'preview'
                  ? { width: '100%', minWidth: `${totalTableWidth}px`, borderSpacing: 0 }
                  : { width: `${totalTableWidth}px`, borderSpacing: 0 }
              "
            >
              <colgroup>
                <col v-if="viewMode === 'design'" style="width: 40px;" />
                <col
                  v-for="(w, cIdx) in doc.colWidths"
                  :key="'col-' + cIdx"
                  :style="
                    viewMode === 'preview'
                      ? { width: `${((Number(w) || 120) / totalDataWidth) * 100}%` }
                      : { width: `${w}px` }
                  "
                />
              </colgroup>

              <!-- 设计态列标头 A, B, C... -->
              <thead v-if="viewMode === 'design'" class="print:hidden">
                <tr>
                  <th class="h-6 bg-[#e5decb] border border-[#b8ad96] text-[11px] font-mono text-black" style="width: 40px;"></th>
                  <th
                    v-for="cIdx in doc.colCount"
                    :key="'hdr-' + (cIdx - 1)"
                    @click="selectionStart = { r: 0, c: cIdx - 1 }; selectionEnd = { r: doc.rowCount - 1, c: cIdx - 1 }"
                    class="relative h-6 bg-[#e5decb] hover:bg-[#d8ceb8] border-t border-r border-b border-[#b8ad96] text-[11.5px] font-mono font-bold text-black cursor-pointer text-center"
                    :class="cIdx - 1 >= normalizedSel.c1 && cIdx - 1 <= normalizedSel.c2 ? 'bg-sky-200/80 text-sky-950' : ''"
                    :style="{ width: `${doc.colWidths[cIdx - 1] || 120}px` }"
                  >
                    {{ colIndexToLetter(cIdx - 1) }}
                    <!-- 单边拖拽列宽柄（仅调整左侧这一列自身宽度） -->
                    <div
                      @mousedown.stop.prevent="startResizeCol(cIdx - 1, $event)"
                      class="absolute right-0 top-0 bottom-0 w-1.5 cursor-col-resize hover:bg-sky-600 z-20"
                      :class="activeResizingColIdx === cIdx - 1 ? 'bg-sky-600' : ''"
                      title="拖动调整本列宽度"
                    ></div>
                  </th>
                </tr>
              </thead>

              <tbody>
                <tr v-for="rIdx in doc.rowCount" :key="'row-' + (rIdx - 1)">
                  <!-- 设计态行号 -->
                  <th
                    v-if="viewMode === 'design'"
                    @click="selectionStart = { r: rIdx - 1, c: 0 }; selectionEnd = { r: rIdx - 1, c: doc.colCount - 1 }"
                    class="relative bg-[#e5decb] hover:bg-[#d8ceb8] border-l border-r border-b border-[#b8ad96] text-[11px] font-mono font-bold text-black text-center cursor-pointer print:hidden"
                    :class="rIdx - 1 >= normalizedSel.r1 && rIdx - 1 <= normalizedSel.r2 ? 'bg-sky-200/80 text-sky-950' : ''"
                    :style="{ height: `${doc.rowHeights[rIdx - 1] || 26}px` }"
                  >
                    {{ rIdx }}
                    <div
                      @mousedown.stop.prevent="startResizeRow(rIdx - 1, $event)"
                      class="absolute left-0 right-0 bottom-0 h-1.5 cursor-row-resize hover:bg-sky-600 z-20"
                      :class="activeResizingRowIdx === rIdx - 1 ? 'bg-sky-600' : ''"
                    ></div>
                  </th>

                  <template v-for="cIdx in doc.colCount" :key="'cell-' + (rIdx - 1) + '-' + (cIdx - 1)">
                    <template v-for="cellVm in [cellRenderGrid[(rIdx - 1) * doc.colCount + (cIdx - 1)]]" :key="'vm-' + (rIdx - 1) + '-' + (cIdx - 1)">
                      <td
                        v-if="cellVm && !cellVm.hidden"
                        :rowspan="cellVm.rowspan"
                        :colspan="cellVm.colspan"
                        @mousedown="onCellMouseDown(rIdx - 1, cIdx - 1, $event)"
                        @mouseenter="onCellMouseEnter(rIdx - 1, cIdx - 1)"
                        @dblclick="startInlineEdit(rIdx - 1, cIdx - 1)"
                        @contextmenu="openContextMenu(rIdx - 1, cIdx - 1, $event)"
                        class="overflow-hidden whitespace-nowrap text-ellipsis tabular-nums"
                        :class="[
                          viewMode === 'design' ? 'relative px-1.5 py-0.5' : 'px-2.5 py-1',
                          viewMode === 'design' && isCellActiveAnchor(rIdx - 1, cIdx - 1) ? 'outline-2 outline-sky-700 -outline-offset-2 z-10' : '',
                          viewMode === 'design' && activeResizingColIdx === cellVm.endCol ? 'shadow-[inset_-2px_0_0_#0284c7]' : '',
                          cellVm.isError ? 'text-rose-700 font-bold bg-rose-50' : '',
                          cellVm.isFormula && viewMode === 'design' && showFormulasInDesign ? 'font-mono text-sky-900' : ''
                        ]"
                        :style="cellVm.tdStyle"
                        :title="cellVm.title"
                      >
                        <!-- 选区/拖拽阴影覆盖层（仅设计态） -->
                        <div
                          v-if="viewMode === 'design' && isCellSelected(rIdx - 1, cIdx - 1)"
                          class="absolute inset-0 pointer-events-none"
                          :class="isDraggingSelection || isDraggingMoveCells ? 'bg-sky-500/20 ring-1 ring-inset ring-sky-600' : 'bg-sky-500/12 ring-1 ring-inset ring-sky-500/70'"
                        ></div>

                        <!-- 填充柄拖拽目标阴影预览 -->
                        <div
                          v-if="viewMode === 'design' && isCellInFillPreview(rIdx - 1, cIdx - 1)"
                          class="absolute inset-0 pointer-events-none bg-amber-400/20 border border-dashed border-amber-600"
                        ></div>

                        <!-- 单元格拖拽移动目标落点阴影预览 -->
                        <div
                          v-if="viewMode === 'design' && isCellInMoveDropPreview(rIdx - 1, cIdx - 1)"
                          class="absolute inset-0 pointer-events-none bg-emerald-500/22 border-2 border-dashed border-emerald-600"
                        ></div>

                        <!-- 就地编辑输入框 -->
                        <input
                          v-if="editingCell && editingCell.r === rIdx - 1 && editingCell.c === cIdx - 1"
                          ref="inlineInputRef"
                          v-model="editingBuffer"
                          @keydown.enter.prevent="commitInlineEdit(true)"
                          @keydown.esc.prevent="cancelInlineEdit"
                          @blur="commitInlineEdit(false)"
                          @mousedown.stop
                          class="relative z-30 w-full h-full bg-white text-black font-mono text-[12px] px-1 focus:outline-none border border-sky-700 text-center"
                        />

                        <!-- 文本或计算结果展示 -->
                        <span v-else class="block w-full truncate" :class="viewMode === 'design' ? 'relative z-10' : ''">
                          {{ cellVm.text }}
                        </span>

                        <!-- 选中区域左上角移动抓取柄 -->
                        <div
                          v-if="
                            viewMode === 'design' &&
                            !editingCell &&
                            rIdx - 1 === normalizedSel.r1 &&
                            cIdx - 1 === normalizedSel.c1
                          "
                          @mousedown="startMoveSelectedCells"
                          class="absolute left-0 top-0 w-3.5 h-3.5 bg-sky-700/90 hover:bg-sky-800 text-white flex items-center justify-center cursor-move z-20 rounded-br-xs"
                          title="拖动选区"
                        >
                          <Move class="w-2.5 h-2.5" />
                        </div>

                        <!-- 选中区域右下角自动填充柄 (+) -->
                        <div
                          v-if="
                            viewMode === 'design' &&
                            !editingCell &&
                            rIdx - 1 === normalizedSel.r2 &&
                            cIdx - 1 === normalizedSel.c2
                          "
                          @mousedown="startFillHandleDrag"
                          class="absolute right-0 bottom-0 w-2.5 h-2.5 bg-sky-700 border border-white cursor-crosshair z-20"
                          title="向下或向右拖拽自动填充"
                        ></div>
                      </td>
                    </template>
                  </template>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      </div>

      <!-- ===================================================================== -->
      <!-- 3. 底部状态栏                                                          -->
      <!-- ===================================================================== -->
      <div class="h-7 bg-[#ebe4d4] border-t border-[#b8ad96] px-3 flex items-center justify-between shrink-0 text-[12px] text-black print:hidden">
        <div v-if="hasActiveReport" class="flex items-center gap-4 truncate">
          <strong>{{ doc.name }}</strong>
          <span v-if="viewMode === 'design'">活动格: <strong class="font-mono text-sky-900">{{ activeCoordLabel }}</strong></span>
          <span v-if="viewMode === 'design' && activeCell.raw" class="truncate max-w-[420px] font-mono text-slate-950">
            {{ activeCell.raw }}
          </span>
        </div>
        <div v-else></div>
        <div v-if="hasActiveReport && evalResult" class="flex items-center gap-4 font-mono shrink-0">
          <span>测点数: <strong>{{ evalResult.totalPointsQueried }}</strong></span>
          <span>耗时: <strong class="text-emerald-800">{{ evalResult.costMs }}ms</strong></span>
        </div>
      </div>

      <!-- ===================================================================== -->
      <!-- 4. 鼠标跟随拖拽阴影浮层（框选 / 填充 / 移动单元格时显示实时阴影卡）     -->
      <!-- =================================================================== -->
      <div
        v-if="dragBadgeText"
        :style="{ left: `${dragCursor.x + 14}px`, top: `${dragCursor.y + 14}px` }"
        class="fixed z-[80] pointer-events-none px-2.5 py-1.5 bg-slate-900/90 text-white text-[12px] font-mono rounded shadow-2xl border border-sky-400/70 backdrop-blur-xs"
      >
        {{ dragBadgeText }}
      </div>

      <!-- ===================================================================== -->
      <!-- 5. 新建报表弹窗（仅创建内存草稿，点击保存后写入磁盘）                  -->
      <!-- =================================================================== -->
      <div
        v-if="showNewReportModal"
        class="fixed inset-0 z-[75] bg-slate-950/50 flex items-start justify-center pt-14 px-4 pb-4 print:hidden"
        @click.self="showNewReportModal = false"
      >
        <div class="w-full max-w-xl bg-[#f7f4eb] border-2 border-[#8c826d] shadow-lg p-4 space-y-3 text-[13px] font-normal max-h-[84vh] flex flex-col text-black">
          <div class="flex items-center justify-between pb-2 border-b border-[#cfc5b0] shrink-0">
            <div class="flex items-center gap-2">
              <span class="font-medium text-black text-[15px]">新建报表</span>
              <span class="text-[12px] text-sky-900 bg-[#e8e1d1] px-2 py-0.5 border border-[#cfc5b0]">
                {{ newReportStep === 1 ? '步骤 1/2：选择模板' : '步骤 2/2：命名报表' }}
              </span>
            </div>
            <button @click="showNewReportModal = false" class="text-black cursor-pointer"><X class="w-4 h-4" /></button>
          </div>

          <template v-if="newReportStep === 1">
            <div class="space-y-2 overflow-y-auto pr-1 flex-1">
              <div class="text-[12px] font-medium text-sky-950 bg-[#e8e1d1] px-2.5 py-1">日报与极值模板</div>
              <div class="grid grid-cols-1 gap-1.5">
                <label
                  v-for="opt in newReportStarterMeta.slice(0, 3)"
                  :key="opt.id"
                  @dblclick="goToNewReportNameStep"
                  class="flex items-start gap-2.5 px-2.5 py-2 border cursor-pointer"
                  :class="newReportStarter === opt.id ? 'border-sky-700 bg-sky-50' : 'border-[#cfc5b0] bg-white'"
                >
                  <input type="radio" :value="opt.id" v-model="newReportStarter" class="mt-1 accent-sky-700" />
                  <div>
                    <div class="text-[13.5px] font-normal text-black leading-snug">{{ opt.title }}</div>
                    <div class="text-[12px] font-normal text-slate-800 leading-snug mt-0.5">{{ opt.desc }}</div>
                  </div>
                </label>
              </div>

              <div class="text-[12px] font-medium text-emerald-950 bg-[#dfeee4] px-2.5 py-1 mt-1">月报模板</div>
              <div class="grid grid-cols-1 gap-1.5">
                <label
                  v-for="opt in newReportStarterMeta.slice(3, 6)"
                  :key="opt.id"
                  @dblclick="goToNewReportNameStep"
                  class="flex items-start gap-2.5 px-2.5 py-2 border cursor-pointer"
                  :class="newReportStarter === opt.id ? 'border-emerald-700 bg-emerald-50' : 'border-[#cfc5b0] bg-white'"
                >
                  <input type="radio" :value="opt.id" v-model="newReportStarter" class="mt-1 accent-emerald-700" />
                  <div>
                    <div class="text-[13.5px] font-normal text-black leading-snug">{{ opt.title }}</div>
                    <div class="text-[12px] font-normal text-slate-800 leading-snug mt-0.5">{{ opt.desc }}</div>
                  </div>
                </label>
              </div>

              <div class="grid grid-cols-1 gap-1.5 pt-1">
                <label
                  @dblclick="goToNewReportNameStep"
                  class="flex items-start gap-2.5 px-2.5 py-2 border cursor-pointer"
                  :class="newReportStarter === 'blank' ? 'border-sky-700 bg-sky-50' : 'border-[#cfc5b0] bg-white'"
                >
                  <input type="radio" value="blank" v-model="newReportStarter" class="mt-1 accent-sky-700" />
                  <div>
                    <div class="text-[13.5px] font-normal text-black leading-snug">空白自由表格</div>
                    <div class="text-[12px] font-normal text-slate-800 leading-snug mt-0.5">自定义单元格样式与公式</div>
                  </div>
                </label>
              </div>
            </div>

            <div class="flex justify-end gap-2 pt-2 border-t border-[#cfc5b0] shrink-0">
              <button @click="showNewReportModal = false" class="h-8 px-3.5 bg-white border border-[#b8ad96] text-[13px] font-normal text-black cursor-pointer">取消</button>
              <button @click="goToNewReportNameStep" class="h-8 px-4 bg-sky-700 hover:bg-sky-800 text-[13px] text-white font-medium cursor-pointer">下一步</button>
            </div>
          </template>

          <template v-else>
            <div class="space-y-3 py-1">
              <div class="px-3 py-2 bg-white border border-[#cfc5b0] text-[12.5px] text-black">
                已选模板：<span class="font-medium text-sky-900">{{ selectedStarterTitle }}</span>
              </div>

              <div class="space-y-1.5">
                <label class="font-medium text-[13px] text-black block">请输入报表名称</label>
                <input
                  ref="newReportNameInputRef"
                  v-model="newReportName"
                  @input="newReportNameError = ''"
                  @keyup.enter="confirmCreateNewReport"
                  placeholder="例如：110kV母线运行月报"
                  class="w-full h-9 px-3 bg-white border border-[#b8ad96] text-[13.5px] font-normal text-black placeholder:text-slate-600 focus:outline-none focus:border-sky-700"
                />
                <div v-if="newReportNameError" class="text-[12px] text-rose-700 font-medium">
                  {{ newReportNameError }}
                </div>
              </div>
            </div>

            <div class="flex justify-between items-center gap-2 pt-2 border-t border-[#cfc5b0] shrink-0">
              <button @click="newReportStep = 1; newReportNameError = ''" class="h-8 px-3.5 bg-white border border-[#b8ad96] text-[13px] font-normal text-black cursor-pointer">上一步</button>
              <div class="flex gap-2">
                <button @click="showNewReportModal = false" class="h-8 px-3.5 bg-white border border-[#b8ad96] text-[13px] font-normal text-black cursor-pointer">取消</button>
                <button @click="confirmCreateNewReport" class="h-8 px-4 bg-emerald-700 hover:bg-emerald-800 text-[13px] text-white font-medium cursor-pointer">确定创建</button>
              </div>
            </div>
          </template>
        </div>
      </div>

      <!-- ===================================================================== -->
      <!-- 6. 设计态右键菜单                                                      -->
      <!-- ===================================================================== -->
      <div
        v-if="ctxMenu.visible"
        :style="{ left: `${ctxMenu.x}px`, top: `${ctxMenu.y}px` }"
        @click.stop
        class="fixed z-[70] w-44 bg-white border-2 border-slate-800 shadow-2xl py-1 text-[12.5px] text-black"
      >
        <button @click="copySelection(); closeContextMenu()" class="w-full px-3 py-1.5 text-left hover:bg-sky-50 flex items-center gap-2 cursor-pointer">
          <Copy class="w-3.5 h-3.5" /><span>复制选区</span>
        </button>
        <button @click="pasteSelection(); closeContextMenu()" class="w-full px-3 py-1.5 text-left hover:bg-sky-50 flex items-center gap-2 cursor-pointer">
          <ClipboardPaste class="w-3.5 h-3.5" /><span>粘贴</span>
        </button>
        <button @click="fillDownOneOrTable(); closeContextMenu()" class="w-full px-3 py-1.5 text-left hover:bg-sky-50 flex items-center gap-2 cursor-pointer">
          <ArrowDownToLine class="w-3.5 h-3.5 text-sky-700" /><span>向下填充公式</span>
        </button>
        <div class="my-1 border-t border-[#cfc5b0]"></div>
        <button @click="mergeSelection(); closeContextMenu()" class="w-full px-3 py-1.5 text-left hover:bg-sky-50 flex items-center gap-2 cursor-pointer">
          <Merge class="w-3.5 h-3.5" /><span>合并单元格</span>
        </button>
        <button @click="unmergeSelection(); closeContextMenu()" class="w-full px-3 py-1.5 text-left hover:bg-sky-50 flex items-center gap-2 cursor-pointer">
          <Split class="w-3.5 h-3.5" /><span>取消合并</span>
        </button>
        <div class="my-1 border-t border-[#cfc5b0]"></div>
        <button @click="insertRowAt(normalizedSel.r1); closeContextMenu()" class="w-full px-3 py-1.5 text-left hover:bg-sky-50 flex items-center gap-2 cursor-pointer">
          <Plus class="w-3.5 h-3.5" /><span>上方插入行</span>
        </button>
        <button @click="insertColAt(normalizedSel.c1); closeContextMenu()" class="w-full px-3 py-1.5 text-left hover:bg-sky-50 flex items-center gap-2 cursor-pointer">
          <Plus class="w-3.5 h-3.5" /><span>左侧插入列</span>
        </button>
        <button @click="deleteRowAt(normalizedSel.r1); closeContextMenu()" class="w-full px-3 py-1.5 text-left hover:bg-rose-50 text-rose-700 flex items-center gap-2 cursor-pointer">
          <Minus class="w-3.5 h-3.5" /><span>删除当前行</span>
        </button>
        <button @click="deleteColAt(normalizedSel.c1); closeContextMenu()" class="w-full px-3 py-1.5 text-left hover:bg-rose-50 text-rose-700 flex items-center gap-2 cursor-pointer">
          <Minus class="w-3.5 h-3.5" /><span>删除当前列</span>
        </button>
        <button @click="clearSelectionCells(); closeContextMenu()" class="w-full px-3 py-1.5 text-left hover:bg-rose-50 text-rose-700 flex items-center gap-2 cursor-pointer">
          <Eraser class="w-3.5 h-3.5" /><span>清空内容</span>
        </button>
      </div>

      <!-- ===================================================================== -->
      <!-- 7. 可拖拽函数说明弹框（高对比黑字，适配凝思清晰显示）                   -->
      <!-- ===================================================================== -->
      <div
        v-if="showDocsModal"
        :style="{ left: `${docsModalPos.x}px`, top: `${docsModalPos.y}px` }"
        class="fixed z-[85] w-[min(840px,calc(100vw-32px))] h-[min(76vh,660px)] bg-[#faf8f3] border-2 border-[#7b705b] shadow-2xl flex flex-col overflow-hidden text-black print:hidden"
      >
        <!-- 可拖拽标题栏 -->
        <div
          @mousedown="startDragDocsModal"
          class="h-10 bg-[#e5decb] border-b border-[#b8ad96] px-3 flex items-center justify-between shrink-0 cursor-move select-none"
        >
          <div class="flex items-center gap-2 font-bold text-black text-[13.5px]">
            <Move class="w-3.5 h-3.5 text-black" />
            <BookOpen class="w-4 h-4 text-emerald-700" />
            <span>报表函数说明</span>
          </div>
          <button
            @click="showDocsModal = false"
            class="p-1 hover:bg-[#d5ccb6] text-black cursor-pointer"
            title="关闭"
          >
            <X class="w-4 h-4" />
          </button>
        </div>

        <!-- 筛选与搜索栏 -->
        <div class="bg-white border-b border-[#cfc5b0] px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 shrink-0">
          <div class="flex flex-wrap gap-1.5 text-[11.5px]">
            <button
              v-for="cat in [
                { id: 'all', label: `全部函数 (${REPORT_FUNCTION_DOCS.length})` },
                { id: 'scada', label: 'SCADA 历史取数函数' },
                { id: 'aggregate', label: '表格统计聚合函数' },
                { id: 'math_logic', label: '数学与逻辑函数' }
              ]"
              :key="cat.id"
              @click="docCatFilter = cat.id as any"
              class="px-2.5 py-1 border cursor-pointer font-bold"
              :class="docCatFilter === cat.id ? 'bg-sky-700 border-sky-800 text-white' : 'bg-[#f4efe4] border-[#b8ad96] text-black hover:bg-[#e8e0cf]'"
            >
              {{ cat.label }}
            </button>
          </div>
          <div class="relative w-56">
            <input
              v-model="docSearchQuery"
              placeholder="搜索函数名、参数或用途..."
              class="w-full h-7 pl-7 pr-2 bg-white border border-[#b8ad96] text-[12px] text-black placeholder:text-slate-600 focus:outline-none focus:border-sky-700"
            />
            <Search class="w-3.5 h-3.5 text-black absolute left-2 top-1.5" />
          </div>
        </div>

        <!-- 弹框滚动正文 -->
        <div class="flex-1 overflow-y-auto p-4 space-y-4 text-black">
          <!-- 语法与引用基础规范 -->
          <div class="bg-white border border-[#b8ad96] p-3.5">
            <h3 class="text-[13px] font-bold text-black mb-2">一、公式编写与坐标引用通用规范</h3>
            <div class="grid grid-cols-1 md:grid-cols-2 gap-2.5">
              <div v-for="rule in REPORT_SYNTAX_RULES" :key="rule.title" class="p-2.5 bg-[#f9f6ef] border border-[#dcd3bf]">
                <div class="font-bold text-black text-[12.5px]">{{ rule.title }}</div>
                <div class="font-mono text-[11.5px] font-bold text-sky-900 bg-white border border-[#b8ad96] px-2 py-0.5 my-1">{{ rule.syntax }}</div>
                <div class="text-[11.5px] text-black leading-relaxed">{{ rule.desc }}</div>
              </div>
            </div>
          </div>

          <!-- 逐函数详表 -->
          <div class="space-y-2.5">
            <h3 class="text-[13px] font-bold text-black">二、支持函数逐项参数说明书（共 {{ filteredFunctionDocs.length }} 项）</h3>
            <div
              v-for="fn in filteredFunctionDocs"
              :key="fn.name"
              class="bg-white border border-[#b8ad96] p-3.5"
            >
              <div class="flex flex-wrap items-center justify-between gap-2 pb-1.5 border-b border-[#cfc5b0]">
                <div class="flex flex-wrap items-center gap-2">
                  <span class="font-mono text-[14px] font-bold text-sky-900">{{ fn.name }}</span>
                  <span v-if="fn.aliases && fn.aliases.length" class="text-[10.5px] font-mono font-bold bg-[#f4efe4] border border-[#b8ad96] px-1.5 py-0.5 text-black">
                    别名: {{ fn.aliases.join(', ') }}
                  </span>
                  <span
                    class="text-[10.5px] px-2 py-0.5 font-bold border"
                    :class="{
                      'bg-sky-50 border-sky-400 text-sky-950': fn.category === 'scada',
                      'bg-indigo-50 border-indigo-400 text-indigo-950': fn.category === 'aggregate',
                      'bg-amber-50 border-amber-400 text-amber-950': fn.category === 'math_logic'
                    }"
                  >
                    {{
                      fn.category === 'scada' ? 'SCADA 历史取数'
                      : fn.category === 'aggregate' ? '统计聚合'
                      : '数学逻辑'
                    }}
                  </span>
                </div>
                <code class="font-mono text-[12px] font-bold bg-[#f4efe4] border border-[#b8ad96] px-2 py-0.5 text-black">
                  {{ fn.signature }}
                </code>
              </div>

              <p class="text-[12.5px] text-black font-medium mt-1.5">{{ fn.summary }}</p>

              <div class="mt-2 overflow-x-auto">
                <table class="w-full border-collapse text-[11.5px] text-black">
                  <thead>
                    <tr class="bg-[#efe9da] text-black">
                      <th class="border border-[#b8ad96] px-2 py-1 text-left w-24">参数名</th>
                      <th class="border border-[#b8ad96] px-2 py-1 text-center w-24">类型</th>
                      <th class="border border-[#b8ad96] px-2 py-1 text-center w-14">必填</th>
                      <th class="border border-[#b8ad96] px-2 py-1 text-center w-24">默认值</th>
                      <th class="border border-[#b8ad96] px-2 py-1 text-left">参数含义与用法</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr v-for="p in fn.params" :key="p.name">
                      <td class="border border-[#cfc5b0] px-2 py-1 font-mono font-bold text-sky-950">{{ p.name }}</td>
                      <td class="border border-[#cfc5b0] px-2 py-1 text-center text-black font-medium">{{ p.type }}</td>
                      <td class="border border-[#cfc5b0] px-2 py-1 text-center">
                        <span :class="p.required ? 'text-rose-700 font-bold' : 'text-black font-medium'">{{ p.required ? '必填' : '可选' }}</span>
                      </td>
                      <td class="border border-[#cfc5b0] px-2 py-1 text-center font-mono text-black">{{ p.defaultVal }}</td>
                      <td class="border border-[#cfc5b0] px-2 py-1 text-black">{{ p.meaning }}</td>
                    </tr>
                  </tbody>
                </table>
              </div>

              <div class="mt-2 flex flex-wrap items-center justify-between gap-2 text-[11.5px] bg-[#f8f5ee] border border-[#cfc5b0] px-2.5 py-1.5">
                <div class="space-y-0.5 text-black">
                  <div><strong class="text-black">返回值：</strong><span class="text-black">{{ fn.returns }}</span></div>
                  <div v-if="fn.notes"><strong class="text-black">注意事项：</strong><span class="text-black">{{ fn.notes }}</span></div>
                </div>
                <div class="flex items-center gap-1.5 shrink-0">
                  <code class="font-mono font-bold bg-white border border-[#b8ad96] px-2 py-0.5 text-sky-950">{{ fn.example }}</code>
                  <button
                    @click="copyFuncExample(fn.example)"
                    class="px-2 py-0.5 bg-white hover:bg-[#ebe4d4] border border-[#b8ad96] text-black font-medium cursor-pointer"
                  >
                    {{ copiedFuncExample === fn.example ? '已复制' : '复制' }}
                  </button>
                  <button
                    v-if="hasActiveReport"
                    @click="insertQuickFormulaSnippet(fn.example)"
                    class="px-2 py-0.5 bg-sky-700 hover:bg-sky-800 text-white font-medium cursor-pointer"
                  >
                    插入当前格({{ activeCoordLabel }})
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
@media screen {
  .report-scroll-viewport {
    contain: layout paint;
    will-change: scroll-position;
    scrollbar-gutter: stable;
    overscroll-behavior: contain;
  }
  .report-grid-table {
    transform: translateZ(0);
    backface-visibility: hidden;
  }
}

.report-grid-table th,
.report-grid-table td {
  box-sizing: border-box;
}

@media print {
  * {
    -webkit-print-color-adjust: exact !important;
    print-color-adjust: exact !important;
  }
}
</style>
