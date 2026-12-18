<script setup lang="ts">
import { ref, computed, watch } from 'vue';
import {
  X,
  Search,
  Check,
  Sparkles,
  Plus,
  Trash2,
  Table2,
  Eraser,
  RefreshCw,
  Columns
} from 'lucide-vue-next';
import {
  ScadaFacilityNode,
  ScadaBayNode,
  ScadaDeviceNode,
  ScreenComponent
} from '../types';
import {
  scadaFacilities,
  findScadaPointDef,
  rawYcValues,
  rawDdValues
} from '../utils/scadaClient';
import { formatTruncatedNumber } from '../utils/scadaResolver';
import DataTableWidget, { stripChineseTablePrefix, type TableCellConfig } from './widgets/DataTableWidget.vue';

interface Props {
  visible: boolean;
  tableMode?: 'telemetry' | 'yx';
  initialRows?: number;
  initialCols?: number;
  initialShowHeader?: boolean;
  initialHeaders?: string[];
  initialColWidths?: number[];
  initialTableWidth?: number;
  initialTableHeight?: number;
  initialRowGap?: number;
  initialFontSize?: number;
  initialDecimals?: number;
  initialTrimZeros?: boolean;
  initialBgColor?: string;
  initialBorderColor?: string;
  initialTextColor?: string;
  initialCells?: TableCellConfig[][];
}

const props = withDefaults(defineProps<Props>(), {
  visible: false,
  tableMode: 'telemetry',
  initialRows: 4,
  initialCols: 3,
  initialShowHeader: true,
  initialHeaders: () => ['测点名称', '实时数值', '单位'],
  initialColWidths: () => [],
  initialTableWidth: 520,
  initialTableHeight: 240,
  initialRowGap: undefined,
  initialFontSize: 25,
  initialDecimals: 2,
  initialTrimZeros: true,
  initialBgColor: '#000000',
  initialBorderColor: '#000000',
  initialTextColor: '#ffffff',
  initialCells: () => []
});

const emit = defineEmits<{
  (e: 'close'): void;
  (e: 'submit', payload: {
    rows: number;
    cols: number;
    showHeader: boolean;
    colHeaders: string[];
    colWidths: number[];
    rowGap?: number;
    tableHeight?: number;
    cells: TableCellConfig[][];
  }): void;
}>();

// 弹窗拖拽定位状态
const modalPos = ref<{ x: number; y: number }>({ x: 0, y: 0 });
const modalSize = ref<{ width: number; height: number }>({ width: 1140, height: 720 });
const isDragging = ref(false);
let dragStart = { mouseX: 0, mouseY: 0, posX: 0, posY: 0 };

const initModalPosition = () => {
  const modalW = Math.min(1160, window.innerWidth - 32);
  const modalH = Math.min(740, window.innerHeight - 32);
  modalSize.value = { width: modalW, height: modalH };
  modalPos.value = {
    x: Math.max(16, Math.round((window.innerWidth - modalW) / 2)),
    y: Math.max(16, Math.round((window.innerHeight - modalH) / 2))
  };
};

const onHeaderMouseDown = (e: MouseEvent) => {
  if ((e.target as HTMLElement).closest('button, input, select, a')) return;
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
    const maxX = Math.max(0, window.innerWidth - modalSize.value.width - 8);
    const maxY = Math.max(0, window.innerHeight - modalSize.value.height - 8);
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

// 表格编辑草稿状态
const rows = ref(4);
const cols = ref(3);
const showHeader = ref(true);
const colHeaders = ref<string[]>([]);
const colWidths = ref<number[]>([]);
const rowGap = ref<number>(8);
const rowGapTouched = ref(false);
const hasCustomRowGap = ref(false);
const cells = ref<TableCellConfig[][]>([]);

const activeCell = ref<{ r: number; c: number }>({ r: 0, c: 1 });
const autoFillLeftName = ref(false);
const batchIdOffset = ref<number | ''>('');
const batchColWidth = ref<number | ''>('');

const totalTableWidth = computed(() => {
  return colWidths.value.reduce((sum, w) => sum + (Number.isFinite(Number(w)) ? Math.max(1, Math.round(Number(w))) : 150), 0);
});

const baseRowLineHeight = computed(() => {
  const fs = Math.max(10, Math.min(64, Number(props.initialFontSize) || 25));
  return Math.ceil(fs * 1.2);
});

const effectivePreviewHeight = computed(() => {
  if (props.tableMode === 'yx' || !rowGapTouched.value) {
    return Math.max(24, Number(props.initialTableHeight) || 240);
  }
  const totalRows = (showHeader.value ? 1 : 0) + rows.value;
  return Math.max(24, 2 + totalRows * (baseRowLineHeight.value + Math.max(0, rowGap.value)));
});

const onRowGapInput = (rawVal: string) => {
  const trimmed = rawVal.trim();
  if (trimmed === '') return;
  const n = Number(trimmed);
  if (!Number.isFinite(n)) return;
  rowGap.value = Math.max(0, Math.min(80, Math.round(n)));
  rowGapTouched.value = true;
  hasCustomRowGap.value = true;
};

const draggingColIdx = ref<number | null>(null);

const livePreviewComponent = computed<ScreenComponent>(() => ({
  id: 'modal-table-preview',
  type: 'metric-data-table',
  name: '1:1预览',
  x: 0,
  y: 0,
  width: Math.max(4, totalTableWidth.value),
  height: effectivePreviewHeight.value,
  style: {
    fill: props.initialBgColor || '#000000',
    stroke: props.initialBorderColor || '#000000',
    strokeWidth: 1,
    textColor: props.initialTextColor || '#ffffff',
    fontSize: Math.max(10, Math.min(64, Number(props.initialFontSize) || 25)),
    decimals: Math.max(0, Math.min(6, Number(props.initialDecimals ?? 2))),
    trimZeros: props.initialTrimZeros !== false
  },
  customProps: {
    rows: rows.value,
    cols: cols.value,
    showHeader: showHeader.value,
    colHeaders: colHeaders.value,
    colWidths: colWidths.value,
    ...(hasCustomRowGap.value ? { rowGap: rowGap.value } : {}),
    cells: cells.value,
    decimals: Math.max(0, Math.min(6, Number(props.initialDecimals ?? 2))),
    trimZeros: props.initialTrimZeros !== false
  }
}));

const previewDividerOffsets = computed(() => {
  const total = Math.max(1, totalTableWidth.value);
  let acc = 0;
  return colWidths.value.map((w, idx) => {
    const safeW = Math.max(1, Math.round(Number(w) || 1));
    acc += safeW;
    return {
      colIdx: idx,
      width: safeW,
      pct: (acc / total) * 100
    };
  });
});

// 根据画布上表格当前实际总宽度与各列宽，计算打开弹窗时每列的实际像素宽度（不设人工最小值限制）
const computeActualColWidths = (colsCount: number, tableWidth: number, rawColWidths?: number[]): number[] => {
  const safeCols = Math.max(1, colsCount);
  const minColW = 1;
  const maxColW = 2000;
  const raw = Array.from({ length: safeCols }, (_, c) => {
    const v = Number(rawColWidths?.[c]);
    return Number.isFinite(v) && v > 0 ? v : 150;
  });
  const targetTotal = Number.isFinite(tableWidth) && tableWidth >= safeCols * minColW
    ? Math.round(tableWidth)
    : Math.round(raw.reduce((s, v) => s + v, 0));

  const rawSum = raw.reduce((s, v) => s + v, 0) || (safeCols * 150);
  const exact = raw.map(w => (w / rawSum) * targetTotal);
  const widths = exact.map(v => Math.max(minColW, Math.min(maxColW, Math.floor(v))));
  let diff = targetTotal - widths.reduce((s, v) => s + v, 0);

  if (diff > 0) {
    const order = exact
      .map((v, i) => ({ i, frac: v - Math.floor(v) }))
      .sort((a, b) => b.frac - a.frac);
    let idx = 0;
    while (diff > 0 && idx < order.length * 4) {
      const targetIdx = order[idx % order.length].i;
      if (widths[targetIdx] < maxColW) {
        widths[targetIdx]++;
        diff--;
      }
      idx++;
    }
  } else if (diff < 0) {
    let guard = 0;
    while (diff < 0 && guard < safeCols * 100) {
      let maxIdx = -1;
      let maxVal = minColW;
      for (let i = 0; i < widths.length; i++) {
        if (widths[i] > maxVal) {
          maxVal = widths[i];
          maxIdx = i;
        }
      }
      if (maxIdx === -1) break;
      widths[maxIdx]--;
      diff++;
      guard++;
    }
  }
  return widths;
};

// 1:1 真实字号文字宽度测量，用于一键紧凑适配列宽 / 双击单列自适应
let measureCanvasCtx: CanvasRenderingContext2D | null = null;
const measureColumnCompactWidth = (colIdx: number): number => {
  if (typeof document === 'undefined') return colWidths.value[colIdx] || 100;
  if (!measureCanvasCtx) {
    const canvas = document.createElement('canvas');
    measureCanvasCtx = canvas.getContext('2d');
  }
  const ctx = measureCanvasCtx;
  if (!ctx) return colWidths.value[colIdx] || 100;

  const fontSize = Math.max(10, Math.min(64, Number(props.initialFontSize) || 25));
  const bodyFont = getComputedStyle(document.body).fontFamily || 'system-ui, sans-serif';
  const sansFont = `${fontSize}px ${bodyFont}`;
  const boldSansFont = `bold ${fontSize}px ${bodyFont}`;
  const monoBoldFont = `bold ${fontSize}px "JetBrains Mono", Consolas, monospace`;
  const placeholderFont = `italic ${Math.round(fontSize * 0.85)}px ${bodyFont}`;

  let maxTextWidth = 0;

  if (showHeader.value) {
    ctx.font = boldSansFont;
    const hdrText = String(colHeaders.value[colIdx] ?? '');
    maxTextWidth = Math.max(maxTextWidth, ctx.measureText(hdrText).width);
  }

  const dec = Math.max(0, Math.min(6, Number(props.initialDecimals ?? 2)));
  const trimZ = props.initialTrimZeros !== false;
  const sampleNum = dec > 0 ? Number(`88.${'8'.repeat(dec)}`) : 888;
  const sampleFormatted = formatTruncatedNumber(sampleNum, dec, trimZ);

  for (let r = 0; r < rows.value; r++) {
    const cell = cells.value[r]?.[colIdx];
    if (!cell) continue;
    if (cell.mode === 'point') {
      const pid = Number(cell.pointId);
      if (Number.isFinite(pid) && pid > 0) {
        ctx.font = monoBoldFont;
        const liveVal = rawYcValues.get(pid) ?? rawDdValues.get(pid);
        const liveStr = liveVal !== undefined && !isNaN(Number(liveVal))
          ? formatTruncatedNumber(Number(liveVal), dec, trimZ)
          : '';
        maxTextWidth = Math.max(
          maxTextWidth,
          ctx.measureText(sampleFormatted).width,
          liveStr ? ctx.measureText(liveStr).width : 0
        );
      } else {
        ctx.font = placeholderFont;
        maxTextWidth = Math.max(maxTextWidth, ctx.measureText('未关联').width);
      }
    } else {
      ctx.font = sansFont;
      const txt = String(cell.text ?? '');
      if (txt) {
        maxTextWidth = Math.max(maxTextWidth, ctx.measureText(txt).width);
      }
    }
  }

  // DataTableWidget 水平内边距 px-2 (16px) + 网格边框与亚像素余量 (7px)
  return Math.max(1, Math.ceil(maxTextWidth + 23));
};

const autoFitColumnWidth = (colIdx: number) => {
  if (colIdx < 0 || colIdx >= cols.value) return;
  colWidths.value[colIdx] = measureColumnCompactWidth(colIdx);
};

const handleAutoFitAllColumns = () => {
  const next: number[] = [];
  for (let c = 0; c < cols.value; c++) {
    next.push(measureColumnCompactWidth(c));
  }
  colWidths.value = next;
};

// 列宽拖拽调整 (直接调整该列实际像素宽度，无人工最小值限制)
const startResizeColumn = (e: MouseEvent, colIdx: number) => {
  e.preventDefault();
  e.stopPropagation();
  const startX = e.clientX;
  const startW = colWidths.value[colIdx] || 1;
  draggingColIdx.value = colIdx;

  const onMove = (ev: MouseEvent) => {
    const nextW = Math.max(1, Math.min(2000, Math.round(startW + (ev.clientX - startX))));
    colWidths.value[colIdx] = nextW;
  };

  const onUp = () => {
    draggingColIdx.value = null;
    window.removeEventListener('mousemove', onMove);
    window.removeEventListener('mouseup', onUp);
  };

  window.addEventListener('mousemove', onMove);
  window.addEventListener('mouseup', onUp);
};

// 左侧 4 级级联测点池状态
const pointCategory = ref<'yc' | 'yx' | 'dd'>('yc');
const selectedFacId = ref<number | string>(scadaFacilities.value[0]?.fac_id || '');
const selectedBayId = ref<number | string>(scadaFacilities.value[0]?.bays?.[0]?.bay_id || '');
const selectedDevId = ref<number | string>(scadaFacilities.value[0]?.bays?.[0]?.devices?.[0]?.dev_id || '');
const searchQuery = ref('');

const currentFacility = computed<ScadaFacilityNode | undefined>(() => {
  return scadaFacilities.value.find(f => String(f.fac_id) === String(selectedFacId.value)) || scadaFacilities.value[0];
});

const currentBay = computed<ScadaBayNode | undefined>(() => {
  const fac = currentFacility.value;
  if (!fac?.bays?.length) return undefined;
  return fac.bays.find(b => String(b.bay_id) === String(selectedBayId.value)) || fac.bays[0];
});

const currentDevice = computed<ScadaDeviceNode | undefined>(() => {
  const bay = currentBay.value;
  if (!bay?.devices?.length) return undefined;
  return bay.devices.find(d => String(d.dev_id) === String(selectedDevId.value)) || bay.devices[0];
});

watch(selectedFacId, () => {
  const bays = currentFacility.value?.bays || [];
  selectedBayId.value = bays[0]?.bay_id ?? '';
});

watch(selectedBayId, () => {
  const devs = currentBay.value?.devices || [];
  selectedDevId.value = devs[0]?.dev_id ?? '';
});

const pointsList = computed(() => {
  const dev = currentDevice.value;
  if (!dev) return [];
  if (pointCategory.value === 'yc') return dev.yc_list || [];
  if (pointCategory.value === 'yx') return dev.yx_list || [];
  return dev.dd_list || [];
});

const filteredPoints = computed(() => {
  const list = pointsList.value;
  const q = searchQuery.value.trim().toLowerCase();
  if (!q) return list;
  return list.filter(
    item =>
      String(item.id).toLowerCase().includes(q) ||
      (item.name && item.name.toLowerCase().includes(q))
  );
});

const resizeGrid = (nextR: number, nextC: number) => {
  const clampedR = Math.max(1, Math.min(30, Math.round(Number(nextR) || 1)));
  const clampedC = Math.max(1, Math.min(30, Math.round(Number(nextC) || 1)));
  rows.value = clampedR;
  cols.value = clampedC;

  const nextHeaders: string[] = [];
  const nextWidths: number[] = [];
  for (let c = 0; c < clampedC; c++) {
    nextHeaders.push(colHeaders.value[c] !== undefined ? colHeaders.value[c] : `列 ${c + 1}`);
    const w = Number(colWidths.value[c]);
    nextWidths.push(Number.isFinite(w) && w >= 1 ? Math.round(w) : 150);
  }
  colHeaders.value = nextHeaders;
  colWidths.value = nextWidths;

  const nextCells: TableCellConfig[][] = [];
  for (let r = 0; r < clampedR; r++) {
    const rowArr: TableCellConfig[] = [];
    const oldRow = cells.value[r] || [];
    for (let c = 0; c < clampedC; c++) {
      if (oldRow[c]) {
        rowArr.push({ ...oldRow[c] });
      } else {
        rowArr.push(props.tableMode === 'yx' ? { mode: 'point', category: 'yx' } : { mode: 'text', text: '' });
      }
    }
    nextCells.push(rowArr);
  }
  cells.value = nextCells;

  if (activeCell.value.r >= clampedR) activeCell.value.r = clampedR - 1;
  if (activeCell.value.c >= clampedC) activeCell.value.c = clampedC - 1;
};

const onRowsInputChange = (e: Event) => {
  const input = e.target as HTMLInputElement;
  const raw = input.valueAsNumber;
  resizeGrid(Number.isFinite(raw) ? raw : 1, cols.value);
  input.value = String(rows.value);
};

const onColsInputChange = (e: Event) => {
  const input = e.target as HTMLInputElement;
  const raw = input.valueAsNumber;
  resizeGrid(rows.value, Number.isFinite(raw) ? raw : 1);
  input.value = String(cols.value);
};

watch(
  () => props.visible,
  (isOpen) => {
    if (!isOpen) return;
    initModalPosition();

    const isYx = props.tableMode === 'yx';
    pointCategory.value = isYx ? 'yx' : 'yc';
    autoFillLeftName.value = false;

    const initR = Math.max(1, Math.min(30, Number(props.initialRows) || 4));
    const initC = Math.max(1, Math.min(30, Number(props.initialCols) || 3));
    rows.value = initR;
    cols.value = initC;
    showHeader.value = isYx
      ? (props.initialShowHeader === true)
      : (props.initialShowHeader !== false);

    const hdrs: string[] = [];
    for (let c = 0; c < initC; c++) {
      hdrs.push(props.initialHeaders?.[c] !== undefined ? String(props.initialHeaders[c]) : `列 ${c + 1}`);
    }
    colHeaders.value = hdrs;
    colWidths.value = isYx
      ? Array.from({ length: initC }, () => 180)
      : computeActualColWidths(initC, Number(props.initialTableWidth) || 520, props.initialColWidths);

    const totalInitRows = (showHeader.value ? 1 : 0) + initR;
    const initH = Math.max(24, Number(props.initialTableHeight) || 240);
    rowGap.value = Math.max(0, Math.min(80, Math.round((initH - 2) / totalInitRows - baseRowLineHeight.value)));
    rowGapTouched.value = false;
    hasCustomRowGap.value = props.initialRowGap !== undefined && Number.isFinite(Number(props.initialRowGap));

    const matrix: TableCellConfig[][] = [];
    for (let r = 0; r < initR; r++) {
      const rowArr: TableCellConfig[] = [];
      const srcRow = props.initialCells?.[r] || [];
      for (let c = 0; c < initC; c++) {
        const src = srcRow[c];
        if (src) {
          const cloned: TableCellConfig = { ...src };
          if (isYx && cloned.mode === 'point' && cloned.pointId && cloned.displayText === undefined) {
            cloned.displayText = cloned.pointName || '';
          }
          rowArr.push(cloned);
        } else {
          rowArr.push(isYx ? { mode: 'point', category: 'yx' } : { mode: 'text', text: '' });
        }
      }
      matrix.push(rowArr);
    }
    cells.value = matrix;

    let found = { r: 0, c: isYx ? 0 : Math.min(1, initC - 1) };
    outer: for (let r = 0; r < initR; r++) {
      for (let c = 0; c < initC; c++) {
        if (matrix[r][c]?.mode === 'point' && !matrix[r][c]?.pointId) {
          found = { r, c };
          break outer;
        }
      }
    }
    activeCell.value = found;
    searchQuery.value = '';
    batchIdOffset.value = '';
    batchColWidth.value = '';

    if (scadaFacilities.value.length > 0 && !selectedFacId.value) {
      const f = scadaFacilities.value[0];
      selectedFacId.value = f.fac_id ?? f.id ?? '';
      const b = f.bays?.[0];
      selectedBayId.value = b?.bay_id ?? b?.id ?? '';
      const d = b?.devices?.[0];
      selectedDevId.value = d?.dev_id ?? d?.id ?? '';
    }
  },
  { immediate: true }
);

const bindPointToCell = (r: number, c: number, pt: { id: number; name: string }, cat: 'yc' | 'yx' | 'dd') => {
  if (!cells.value[r]?.[c]) return;
  const ptLabel = pt.name || `测点${pt.id}`;
  cells.value[r][c] = {
    mode: 'point',
    pointId: Number(pt.id),
    pointName: ptLabel,
    ...(props.tableMode === 'yx' ? { displayText: ptLabel } : {}),
    category: cat
  };
  if (props.tableMode !== 'yx' && autoFillLeftName.value && c > 0) {
    const leftCell = cells.value[r][c - 1];
    if (leftCell && leftCell.mode !== 'point') {
      cells.value[r][c - 1] = {
        mode: 'text',
        text: ptLabel
      };
    }
  }
};

const handlePickPoint = (pt: { id: number; name: string }) => {
  const { r, c } = activeCell.value;
  bindPointToCell(r, c, pt, pointCategory.value);
  if (r + 1 < rows.value) {
    activeCell.value = { r: r + 1, c };
  }
};

const handleContinuousPick = (startIndexInFiltered: number) => {
  const list = filteredPoints.value;
  if (!list.length) return;
  const startRow = activeCell.value.r;
  const col = activeCell.value.c;

  let listIdx = startIndexInFiltered;
  let lastRow = startRow;
  for (let r = startRow; r < rows.value && listIdx < list.length; r++) {
    const pt = list[listIdx];
    bindPointToCell(r, col, pt, pointCategory.value);
    listIdx++;
    lastRow = r;
  }
  activeCell.value = { r: Math.min(rows.value - 1, lastRow + 1), c: col };
};

const clearCell = (r: number, c: number) => {
  if (!cells.value[r]?.[c]) return;
  cells.value[r][c] = props.tableMode === 'yx'
    ? { mode: 'point', category: 'yx' }
    : { mode: 'text', text: '' };
};

const handleClearColumn = () => {
  const col = activeCell.value.c;
  for (let r = 0; r < rows.value; r++) {
    cells.value[r][col] = props.tableMode === 'yx'
      ? { mode: 'point', category: 'yx' }
      : { mode: 'text', text: '' };
  }
};

const handleBatchAdjustIds = () => {
  const delta = Math.trunc(Number(batchIdOffset.value));
  if (!Number.isFinite(delta) || delta === 0) {
    return;
  }

  for (let r = 0; r < rows.value; r++) {
    const row = cells.value[r];
    if (!row) continue;
    for (let c = 0; c < cols.value; c++) {
      const cell = row[c];
      if (!cell || cell.mode !== 'point' || !cell.pointId) continue;

      const oldId = Number(cell.pointId);
      if (!Number.isFinite(oldId) || oldId <= 0) continue;

      const newId = oldId + delta;
      if (!Number.isFinite(newId) || newId <= 0) continue;

      const def = findScadaPointDef(newId);
      cell.pointId = newId;

      if (def.point?.name) {
        cell.pointName = def.point.name;
        if (props.tableMode === 'yx') {
          cell.displayText = def.point.name;
        } else if (autoFillLeftName.value && c > 0) {
          const leftCell = row[c - 1];
          if (leftCell && leftCell.mode !== 'point') {
            row[c - 1] = { mode: 'text', text: def.point.name };
          }
        }
      } else if (!cell.pointName || cell.pointName === `测点${oldId}`) {
        cell.pointName = `测点${newId}`;
        if (props.tableMode === 'yx' && (!cell.displayText || cell.displayText === `测点${oldId}`)) {
          cell.displayText = `测点${newId}`;
        }
      }

      if (props.tableMode === 'yx') {
        cell.category = 'yx';
      } else if (def.category === 'dd' || def.category === 'yc') {
        cell.category = def.category;
      }
    }
  }
};

const handleBatchAdjustColWidths = () => {
  const raw = Math.round(Number(batchColWidth.value));
  if (!Number.isFinite(raw) || raw < 1) {
    return;
  }
  const clampedW = Math.max(1, Math.min(2000, raw));
  batchColWidth.value = clampedW;
  colWidths.value = Array.from({ length: cols.value }, () => clampedW);
};

const handleStripPrefix = () => {
  if (showHeader.value) {
    colHeaders.value = colHeaders.value.map(h => stripChineseTablePrefix(String(h ?? '')));
  }
  for (let r = 0; r < rows.value; r++) {
    const row = cells.value[r];
    if (!row) continue;
    for (let c = 0; c < cols.value; c++) {
      const cell = row[c];
      if (!cell) continue;
      if (cell.mode === 'point') {
        if (props.tableMode === 'yx') {
          const base = cell.displayText !== undefined ? String(cell.displayText) : String(cell.pointName || '');
          cell.displayText = stripChineseTablePrefix(base);
        } else {
          if (cell.displayText !== undefined) {
            cell.displayText = stripChineseTablePrefix(String(cell.displayText));
          }
          if (typeof cell.pointName === 'string') {
            cell.pointName = stripChineseTablePrefix(cell.pointName);
          }
        }
      } else if (typeof cell.text === 'string') {
        cell.text = stripChineseTablePrefix(cell.text);
      }
    }
  }
};

const handleCellPaste = (e: ClipboardEvent, startR: number, startC: number) => {
  const rawText = e.clipboardData?.getData('text/plain');
  if (!rawText || (!rawText.includes('\n') && !rawText.includes('\t'))) return;

  e.preventDefault();
  const pastedRows = rawText
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .filter((line, idx, arr) => !(idx === arr.length - 1 && line === ''));

  for (let dr = 0; dr < pastedRows.length && startR + dr < rows.value; dr++) {
    const colsData = pastedRows[dr].split('\t');
    for (let dc = 0; dc < colsData.length && startC + dc < cols.value; dc++) {
      cells.value[startR + dr][startC + dc] = {
        mode: 'text',
        text: colsData[dc].trim()
      };
    }
  }
};

const handleConfirm = () => {
  emit('submit', {
    rows: rows.value,
    cols: cols.value,
    showHeader: showHeader.value,
    colHeaders: [...colHeaders.value],
    colWidths: [...colWidths.value],
    ...(props.tableMode !== 'yx' && rowGapTouched.value
      ? { rowGap: rowGap.value, tableHeight: effectivePreviewHeight.value }
      : {}),
    cells: JSON.parse(JSON.stringify(cells.value))
  });
};
</script>

<template>
  <Teleport to="body">
    <div
      v-if="visible"
      class="fixed inset-0 z-[9999] pointer-events-none select-none font-sans"
    >
      <div
        class="pointer-events-auto absolute bg-[#f2eee3] text-black rounded-lg border-2 border-[#8c826d] shadow-2xl flex flex-col overflow-hidden"
        :style="{
          left: `${modalPos.x}px`,
          top: `${modalPos.y}px`,
          width: `${modalSize.width}px`,
          height: `${modalSize.height}px`
        }"
      >
        <!-- 顶栏 (可按住拖拽) -->
        <header
          @mousedown="onHeaderMouseDown"
          class="h-11 px-4 bg-[#e5decb] border-b border-[#cfc5b0] flex items-center justify-between shrink-0 cursor-move"
          title="按住鼠标左键可拖动弹窗"
        >
          <div class="flex items-center gap-2.5">
            <Table2 class="w-4 h-4 text-sky-800 stroke-[2.2]" />
            <span class="text-sm font-extrabold text-black">
              {{ tableMode === 'yx' ? '遥信光子牌内容编辑与批量关联' : '遥测电度表格编辑与测点关联' }}
            </span>
            <span class="px-2 py-0.5 rounded bg-[#dfd6bf] border border-[#b8ad96] text-xs font-mono font-bold text-black">
              {{ rows }} 行 × {{ cols }} 列
            </span>
          </div>
          <button
            type="button"
            @click="emit('close')"
            class="w-7 h-7 rounded flex items-center justify-center text-black hover:bg-rose-100 hover:text-rose-700 border border-transparent hover:border-rose-300 transition-colors cursor-pointer"
          >
            <X class="w-4 h-4" />
          </button>
        </header>

        <!-- 主体双栏 -->
        <div class="flex-1 min-h-0 flex overflow-hidden bg-[#ebe4d4]">
          <!-- 左栏：测点级联选择池 -->
          <div class="w-[370px] shrink-0 min-h-0 overflow-hidden border-r border-[#cfc5b0] bg-[#ebe4d4] flex flex-col">
            <div class="p-2.5 border-b border-[#cfc5b0] bg-[#e5decb] space-y-2">
              <div
                v-if="tableMode === 'yx'"
                class="bg-[#dfd6bf] p-1 rounded border border-[#b8ad96]"
              >
                <div class="py-1 rounded text-xs font-extrabold text-center bg-emerald-700 text-white shadow-xs">
                  遥信光子牌测点池 (YX)
                </div>
              </div>
              <div
                v-else
                class="grid grid-cols-2 gap-1 bg-[#dfd6bf] p-1 rounded border border-[#b8ad96]"
              >
                <button
                  type="button"
                  @click="pointCategory = 'yc'"
                  class="py-1 rounded text-xs font-extrabold transition-colors cursor-pointer"
                  :class="pointCategory === 'yc' ? 'bg-sky-700 text-white shadow-xs' : 'text-black hover:bg-[#e8e1ce]'"
                >
                  遥测 (YC)
                </button>
                <button
                  type="button"
                  @click="pointCategory = 'dd'"
                  class="py-1 rounded text-xs font-extrabold transition-colors cursor-pointer"
                  :class="pointCategory === 'dd' ? 'bg-amber-700 text-white shadow-xs' : 'text-black hover:bg-[#e8e1ce]'"
                >
                  电度 (DD)
                </button>
              </div>

              <div class="grid grid-cols-3 gap-1.5">
                <select
                  v-model="selectedFacId"
                  class="bg-white border border-[#b8ad96] rounded px-1.5 py-1 text-xs font-bold text-black truncate cursor-pointer"
                  title="选择厂站"
                >
                  <option
                    v-for="fac in scadaFacilities"
                    :key="fac.fac_id ?? fac.id"
                    :value="fac.fac_id ?? fac.id"
                  >
                    {{ fac.fac_name || fac.name }}
                  </option>
                </select>
                <select
                  v-model="selectedBayId"
                  class="bg-white border border-[#b8ad96] rounded px-1.5 py-1 text-xs font-bold text-black truncate cursor-pointer"
                  title="选择间隔"
                >
                  <option
                    v-for="bay in (currentFacility?.bays || [])"
                    :key="bay.bay_id ?? bay.id"
                    :value="bay.bay_id ?? bay.id"
                  >
                    {{ bay.bay_name || bay.name }}
                  </option>
                </select>
                <select
                  v-model="selectedDevId"
                  class="bg-white border border-[#b8ad96] rounded px-1.5 py-1 text-xs font-bold text-black truncate cursor-pointer"
                  title="选择装置"
                >
                  <option
                    v-for="dev in (currentBay?.devices || [])"
                    :key="dev.dev_id ?? dev.id"
                    :value="dev.dev_id ?? dev.id"
                  >
                    {{ dev.dev_name || dev.name }}
                  </option>
                </select>
              </div>

              <div class="relative">
                <Search class="w-3.5 h-3.5 text-[#5c5446] absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  v-model="searchQuery"
                  type="text"
                  placeholder="搜索测点名称或 ID..."
                  class="w-full bg-white border border-[#b8ad96] rounded pl-8 pr-2.5 py-1 text-xs font-bold text-black focus:outline-hidden focus:border-sky-700"
                />
              </div>

              <label
                v-if="tableMode !== 'yx'"
                class="flex items-center gap-1.5 text-[11px] font-bold text-black cursor-pointer"
              >
                <input
                  v-model="autoFillLeftName"
                  type="checkbox"
                  class="rounded border-[#b8ad96] text-sky-700 cursor-pointer"
                />
                <span>关联测点时自动将点名填入左侧相邻列</span>
              </label>
            </div>

            <div class="flex-1 min-h-0 overflow-y-auto bg-white table-modal-scrollbar">
              <table class="w-full border-collapse text-xs">
                <thead class="sticky top-0 bg-[#e5decb] border-b border-[#cfc5b0] z-10">
                  <tr>
                    <th class="px-2 py-1.5 text-left font-extrabold text-black w-9">#</th>
                    <th class="px-2 py-1.5 text-left font-extrabold text-black">测点名称</th>
                    <th class="px-2 py-1.5 text-right font-extrabold text-black w-28">操作</th>
                  </tr>
                </thead>
                <tbody>
                  <tr
                    v-for="(pt, idx) in filteredPoints"
                    :key="pt.id"
                    class="border-b border-[#ece6d8] hover:bg-sky-50/70 transition-colors"
                  >
                    <td class="px-2 py-1.5 font-mono text-[#5c5446]">{{ idx + 1 }}</td>
                    <td class="px-2 py-1.5">
                      <div class="font-bold text-black truncate max-w-[165px]" :title="pt.name">{{ pt.name }}</div>
                      <div class="text-[10px] font-mono text-[#6e6556]">ID: {{ pt.id }}</div>
                    </td>
                    <td class="px-2 py-1.5 text-right">
                      <div class="inline-flex items-center gap-1">
                        <button
                          type="button"
                          @click="handlePickPoint(pt)"
                          class="px-1.5 py-0.5 rounded bg-sky-700 hover:bg-sky-800 text-white text-[11px] font-bold flex items-center gap-0.5 cursor-pointer"
                          title="关联到当前选中单元格并下移"
                        >
                          <Plus class="w-3 h-3" />
                          <span>选入</span>
                        </button>
                        <button
                          type="button"
                          @click="handleContinuousPick(idx)"
                          class="px-1.5 py-0.5 rounded bg-[#dfd6bf] hover:bg-[#d2c6a9] border border-[#b8ad96] text-black text-[11px] font-bold flex items-center gap-0.5 cursor-pointer"
                          title="从当前单元格起沿该列向下连续关联"
                        >
                          <Sparkles class="w-3 h-3 text-amber-700" />
                          <span>连选</span>
                        </button>
                      </div>
                    </td>
                  </tr>
                  <tr v-if="filteredPoints.length === 0">
                    <td colspan="3" class="py-10 text-center text-[#6e6556] text-xs font-bold">
                      当前装置下暂无匹配测点
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>

          <!-- 右栏：可视化表格编辑区 -->
          <div class="flex-1 min-w-0 min-h-0 flex flex-col overflow-hidden bg-[#f2eee3]">
            <!-- 顶部便捷操作条 -->
            <div class="p-2.5 border-b border-[#cfc5b0] bg-[#e5decb] flex flex-wrap items-center justify-between gap-2 shrink-0">
              <div class="flex items-center gap-3">
                <div class="flex items-center gap-1">
                  <span class="text-xs font-extrabold text-black">行数</span>
                  <input
                    :value="rows"
                    @change="onRowsInputChange"
                    type="number"
                    min="1"
                    max="30"
                    class="w-14 bg-white border border-[#b8ad96] rounded px-1.5 py-1 text-xs font-mono font-bold text-black text-center"
                  />
                </div>
                <div class="flex items-center gap-1">
                  <span class="text-xs font-extrabold text-black">列数</span>
                  <input
                    :value="cols"
                    @change="onColsInputChange"
                    type="number"
                    min="1"
                    max="30"
                    class="w-14 bg-white border border-[#b8ad96] rounded px-1.5 py-1 text-xs font-mono font-bold text-black text-center"
                  />
                </div>
                <div v-if="tableMode !== 'yx'" class="flex items-center gap-1" title="调整表格每行间距(px)">
                  <span class="text-xs font-extrabold text-black">行间距</span>
                  <input
                    :value="rowGap"
                    @input="onRowGapInput(($event.target as HTMLInputElement).value)"
                    type="number"
                    min="0"
                    max="80"
                    step="1"
                    class="w-14 bg-white border border-[#b8ad96] rounded px-1.5 py-1 text-xs font-mono font-bold text-black text-center"
                  />
                </div>
                <label class="flex items-center gap-1 text-xs font-extrabold text-black cursor-pointer">
                  <input v-model="showHeader" type="checkbox" class="rounded border-[#b8ad96] cursor-pointer" />
                  <span>显示表头</span>
                </label>
              </div>

              <!-- 批量调整ID、清空列、清除前缀 -->
              <div class="flex items-center gap-1.5 flex-wrap">
                <div class="flex items-center gap-1 bg-[#dfd6bf] px-1.5 py-0.5 rounded border border-[#b8ad96]">
                  <input
                    v-model.number="batchIdOffset"
                    type="number"
                    step="1"
                    placeholder="ID加减(如 10 / -10)"
                    class="w-32 bg-white border border-[#b8ad96] rounded px-1.5 py-0.5 text-xs font-mono font-bold text-black focus:outline-hidden focus:border-sky-700"
                    title="输入对表格所有关联测点 ID 进行统一加减的整数偏移量"
                  />
                  <button
                    type="button"
                    @click="handleBatchAdjustIds"
                    class="px-2 py-0.5 rounded bg-white hover:bg-[#f2eee3] border border-[#b8ad96] text-black text-xs font-extrabold flex items-center gap-1 cursor-pointer transition-colors"
                    title="对该表格所有关联测点 ID 统一加减并替换测点"
                  >
                    <RefreshCw class="w-3 h-3 text-sky-800" />
                    <span>批量调整</span>
                  </button>
                </div>
                <div
                  v-if="tableMode !== 'yx'"
                  class="flex items-center gap-1 bg-[#dfd6bf] px-1.5 py-0.5 rounded border border-[#b8ad96]"
                >
                  <input
                    v-model.number="batchColWidth"
                    type="number"
                    min="1"
                    max="2000"
                    step="10"
                    placeholder="列宽px(如120)"
                    @keydown.enter.prevent="handleBatchAdjustColWidths"
                    class="w-28 bg-white border border-[#b8ad96] rounded px-1.5 py-0.5 text-xs font-mono font-bold text-black focus:outline-hidden focus:border-sky-700"
                    title="输入目标像素宽度 (1~2000)，将所有列批量调整为该宽度"
                  />
                  <button
                    type="button"
                    @click="handleBatchAdjustColWidths"
                    class="px-2 py-0.5 rounded bg-white hover:bg-[#f2eee3] border border-[#b8ad96] text-black text-xs font-extrabold flex items-center gap-1 cursor-pointer transition-colors"
                    title="将表格所有列宽度批量设置为指定像素值"
                  >
                    <Columns class="w-3 h-3 text-sky-800" />
                    <span>批量调列宽</span>
                  </button>
                </div>
                <button
                  v-if="tableMode !== 'yx'"
                  type="button"
                  @click="handleAutoFitAllColumns"
                  class="px-2.5 py-1 rounded bg-sky-50 hover:bg-sky-100 border border-sky-400 text-xs font-extrabold text-sky-900 flex items-center gap-1 cursor-pointer"
                  title="按画板真实字号与字段内容自动计算最紧凑的列宽（无截断且不浪费空白）"
                >
                  <Columns class="w-3.5 h-3.5 text-sky-700" />
                  <span>紧凑适配列宽</span>
                </button>
                <button
                  type="button"
                  @click="handleClearColumn"
                  class="px-2 py-1 rounded bg-white hover:bg-rose-50 border border-[#b8ad96] text-xs font-bold text-rose-700 flex items-center gap-1 cursor-pointer"
                  title="清空当前选中整列"
                >
                  <Trash2 class="w-3.5 h-3.5" />
                  <span>清空列</span>
                </button>
                <button
                  type="button"
                  @click="handleStripPrefix"
                  class="px-2.5 py-1 rounded bg-amber-100 hover:bg-amber-200 border border-amber-500/70 text-xs font-extrabold text-amber-950 flex items-center gap-1 cursor-pointer"
                  title="将当前表格所有文字中第一个空格之前（含第一个空格）的内容删掉"
                >
                  <Eraser class="w-3.5 h-3.5 text-amber-800" />
                  <span>清除前缀</span>
                </button>
              </div>
            </div>

            <!-- 1:1 画板实际效果实时预览与列宽直接拖拽区（遥测电度表格专用） -->
            <div v-if="tableMode !== 'yx'" class="px-3 py-2 border-b border-[#cfc5b0] bg-[#e9e2d2] shrink-0">
              <div class="max-h-[195px] overflow-auto bg-[#080f1e] p-2 rounded border border-[#9e947e] table-modal-scrollbar-dark">
                <div
                  class="relative shrink-0"
                  :style="{
                    width: `${Math.max(4, totalTableWidth)}px`,
                    height: `${effectivePreviewHeight}px`
                  }"
                >
                  <DataTableWidget :component="livePreviewComponent" :preview-mode="false" />
                  <!-- 1:1 列分割线拖拽手柄 -->
                  <div class="absolute top-0 bottom-0 left-[1px] right-[1px] pointer-events-none">
                    <div
                      v-for="divItem in previewDividerOffsets"
                      :key="divItem.colIdx"
                      @mousedown="startResizeColumn($event, divItem.colIdx)"
                      @dblclick.stop.prevent="autoFitColumnWidth(divItem.colIdx)"
                      class="absolute top-0 bottom-0 w-2.5 -ml-[5px] pointer-events-auto cursor-col-resize group flex justify-center z-20"
                      :style="{ left: `${divItem.pct}%` }"
                      :title="`拖动调整第${divItem.colIdx + 1}列宽度 (当前 ${divItem.width}px)，双击自动贴合内容`"
                    >
                      <div
                        class="w-[2px] h-full transition-colors"
                        :class="draggingColIdx === divItem.colIdx ? 'bg-cyan-400 shadow-[0_0_6px_#22d3ee]' : 'bg-transparent group-hover:bg-cyan-400/90'"
                      />
                      <span
                        v-if="draggingColIdx === divItem.colIdx"
                        class="absolute top-1 left-2 px-1.5 py-0.5 rounded bg-slate-900/95 border border-cyan-400 text-[10px] font-mono font-bold text-cyan-300 whitespace-nowrap pointer-events-none"
                      >
                        第{{ divItem.colIdx + 1 }}列: {{ divItem.width }}px
                      </span>
                    </div>
                  </div>
                </div>
              </div>
            </div>

            <!-- 表格编辑网格 -->
            <div class="flex-1 min-h-0 min-w-0 overflow-auto p-3 table-modal-scrollbar">
              <table class="w-max min-w-full border-collapse bg-white border border-[#b8ad96] text-xs table-fixed">
                <colgroup>
                  <col style="width: 44px" />
                  <col v-for="cIdx in cols" :key="cIdx" style="width: 170px" />
                </colgroup>
                <thead>
                  <!-- 表头标题行 -->
                  <tr v-if="showHeader" class="bg-[#e5decb]">
                    <th class="px-1 py-1.5 border border-[#b8ad96] text-center font-mono font-bold text-[#5c5446]">
                      表头
                    </th>
                    <th
                      v-for="(h, cIdx) in colHeaders"
                      :key="cIdx"
                      class="p-1 border border-[#b8ad96]"
                      :class="activeCell.c === cIdx ? 'bg-sky-100/80' : ''"
                    >
                      <input
                        v-model="colHeaders[cIdx]"
                        @focus="activeCell = { r: 0, c: cIdx }"
                        type="text"
                        placeholder="列标题"
                        class="w-full bg-transparent px-1.5 py-0.5 text-center font-extrabold text-black focus:bg-white focus:outline-hidden rounded"
                      />
                    </th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="(row, rIdx) in cells" :key="rIdx">
                    <td class="px-1 py-1.5 border border-[#cfc5b0] bg-[#f7f4ec] text-center font-mono font-bold text-[#5c5446]">
                      {{ rIdx + 1 }}
                    </td>
                    <td
                      v-for="(cell, cIdx) in row"
                      :key="cIdx"
                      @click="activeCell = { r: rIdx, c: cIdx }"
                      class="p-1 border border-[#cfc5b0] align-middle transition-colors cursor-pointer"
                      :class="activeCell.r === rIdx && activeCell.c === cIdx ? 'ring-2 ring-inset ring-sky-600 bg-sky-50/40' : 'hover:bg-[#faf7f0]'"
                    >
                      <div
                        v-if="cell.mode === 'point'"
                        class="flex items-center justify-between gap-1 px-1.5 py-1 rounded border"
                        :class="cell.pointId
                          ? (tableMode === 'yx' ? 'bg-emerald-50 border-emerald-400 text-black' : 'bg-sky-50 border-sky-300 text-black')
                          : 'bg-amber-50/70 border-dashed border-amber-400 text-amber-800'"
                      >
                        <div class="flex items-center gap-1 min-w-0 flex-1">
                          <span
                            v-if="cell.pointId"
                            class="px-1 py-0.2 rounded text-[10px] font-mono font-extrabold shrink-0"
                            :class="cell.category === 'yx'
                              ? 'bg-emerald-700 text-white'
                              : (cell.category === 'dd' ? 'bg-amber-700 text-white' : 'bg-sky-700 text-white')"
                          >
                            {{ (cell.category || 'yc').toUpperCase() }}
                          </span>
                          <input
                            v-if="tableMode === 'yx' && cell.pointId"
                            v-model="cell.displayText"
                            @focus="activeCell = { r: rIdx, c: cIdx }"
                            @click.stop="activeCell = { r: rIdx, c: cIdx }"
                            type="text"
                            placeholder="编辑光子牌文字"
                            :title="`关联测点: ${cell.pointName || cell.pointId} (可直接编辑光子牌显示文字)`"
                            class="w-full min-w-0 bg-white/90 border border-emerald-300 focus:border-emerald-700 rounded px-1.5 py-0.5 text-xs font-bold text-black focus:outline-hidden"
                          />
                          <span v-else class="truncate font-bold text-xs" :title="cell.pointName || '待关联测点'">
                            {{ cell.pointId ? (cell.pointName || `测点 #${cell.pointId}`) : (tableMode === 'yx' ? '待关联遥信' : '待关联') }}
                          </span>
                        </div>
                        <button
                          v-if="cell.pointId"
                          type="button"
                          @click.stop="clearCell(rIdx, cIdx)"
                          class="p-0.5 rounded hover:bg-rose-100 text-[#6e6556] hover:text-rose-700 shrink-0 cursor-pointer"
                          title="解除测点关联"
                        >
                          <X class="w-3 h-3" />
                        </button>
                      </div>

                      <input
                        v-else
                        v-model="cell.text"
                        @focus="activeCell = { r: rIdx, c: cIdx }"
                        @paste="handleCellPaste($event, rIdx, cIdx)"
                        type="text"
                        placeholder="输入文本或选入测点"
                        class="w-full bg-transparent px-1.5 py-1 text-xs font-bold text-black focus:bg-white focus:outline-hidden rounded"
                      />
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>

            <!-- 底部确认操作栏 -->
            <footer class="h-12 px-4 bg-[#e5decb] border-t border-[#cfc5b0] flex items-center justify-end gap-2 shrink-0">
              <button
                type="button"
                @click="emit('close')"
                class="px-3.5 py-1.5 rounded bg-[#dfd6bf] hover:bg-[#d2c6a9] border border-[#b8ad96] text-xs font-extrabold text-black cursor-pointer"
              >
                取消
              </button>
              <button
                type="button"
                @click="handleConfirm"
                class="px-4 py-1.5 rounded bg-sky-700 hover:bg-sky-800 border border-sky-900 text-xs font-extrabold text-white flex items-center gap-1.5 cursor-pointer shadow-xs"
              >
                <Check class="w-3.5 h-3.5" />
                <span>保存表格配置</span>
              </button>
            </footer>
          </div>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
/* 禁用 Chromium/Electron OverlayScrollbar 自动隐藏行为，确保内容超出时横竖滚动条始终清晰常显 */
.table-modal-scrollbar::-webkit-scrollbar {
  width: 10px;
  height: 10px;
}
.table-modal-scrollbar::-webkit-scrollbar-track {
  background: #e5decb;
}
.table-modal-scrollbar::-webkit-scrollbar-thumb {
  background: #9e947e;
  border-radius: 5px;
  border: 2px solid #e5decb;
}
.table-modal-scrollbar::-webkit-scrollbar-thumb:hover {
  background: #756b57;
}
.table-modal-scrollbar::-webkit-scrollbar-corner {
  background: #e5decb;
}

.table-modal-scrollbar-dark::-webkit-scrollbar {
  width: 9px;
  height: 9px;
}
.table-modal-scrollbar-dark::-webkit-scrollbar-track {
  background: #0f172a;
}
.table-modal-scrollbar-dark::-webkit-scrollbar-thumb {
  background: #475569;
  border-radius: 5px;
  border: 2px solid #0f172a;
}
.table-modal-scrollbar-dark::-webkit-scrollbar-thumb:hover {
  background: #64748b;
}
.table-modal-scrollbar-dark::-webkit-scrollbar-corner {
  background: #0f172a;
}
</style>
