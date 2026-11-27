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
  RefreshCw
} from 'lucide-vue-next';
import {
  ScadaFacilityNode,
  ScadaBayNode,
  ScadaDeviceNode
} from '../types';
import { scadaFacilities, findScadaPointDef } from '../utils/scadaClient';
import { stripChineseTablePrefix, type TableCellConfig } from './widgets/DataTableWidget.vue';

interface Props {
  visible: boolean;
  tableMode?: 'telemetry' | 'yx';
  initialRows?: number;
  initialCols?: number;
  initialShowHeader?: boolean;
  initialHeaders?: string[];
  initialColWidths?: number[];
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
const cells = ref<TableCellConfig[][]>([]);

const activeCell = ref<{ r: number; c: number }>({ r: 0, c: 1 });
const autoFillLeftName = ref(true);
const batchIdOffset = ref<number | ''>('');

// 列宽拖拽调整
const startResizeColumn = (e: MouseEvent, colIdx: number) => {
  e.preventDefault();
  e.stopPropagation();
  const startX = e.clientX;
  const startW = colWidths.value[colIdx] || 150;

  const onMove = (ev: MouseEvent) => {
    const nextW = Math.max(50, Math.min(600, Math.round(startW + (ev.clientX - startX))));
    colWidths.value[colIdx] = nextW;
  };

  const onUp = () => {
    window.removeEventListener('mousemove', onMove);
    window.removeEventListener('mouseup', onUp);
  };

  window.addEventListener('mousemove', onMove);
  window.addEventListener('mouseup', onUp);
};

const normalizeColWidth = (colIdx: number, raw: number) => {
  const n = Number(raw);
  colWidths.value[colIdx] = Number.isFinite(n) ? Math.max(50, Math.min(600, Math.round(n))) : 150;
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
  const clampedC = Math.max(1, Math.min(10, Math.round(Number(nextC) || 1)));
  rows.value = clampedR;
  cols.value = clampedC;

  const nextHeaders: string[] = [];
  const nextWidths: number[] = [];
  for (let c = 0; c < clampedC; c++) {
    nextHeaders.push(colHeaders.value[c] !== undefined ? colHeaders.value[c] : `列 ${c + 1}`);
    const w = Number(colWidths.value[c]);
    nextWidths.push(Number.isFinite(w) && w >= 50 ? w : 150);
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

watch(
  () => props.visible,
  (isOpen) => {
    if (!isOpen) return;
    initModalPosition();

    const isYx = props.tableMode === 'yx';
    pointCategory.value = isYx ? 'yx' : 'yc';
    autoFillLeftName.value = !isYx;

    const initR = Math.max(1, Math.min(30, Number(props.initialRows) || 4));
    const initC = Math.max(1, Math.min(10, Number(props.initialCols) || 3));
    rows.value = initR;
    cols.value = initC;
    showHeader.value = isYx
      ? (props.initialShowHeader === true)
      : (props.initialShowHeader !== false);

    const hdrs: string[] = [];
    const widths: number[] = [];
    for (let c = 0; c < initC; c++) {
      hdrs.push(props.initialHeaders?.[c] !== undefined ? String(props.initialHeaders[c]) : `列 ${c + 1}`);
      const w = Number(props.initialColWidths?.[c]);
      widths.push(Number.isFinite(w) && w >= 50 ? w : 150);
    }
    colHeaders.value = hdrs;
    colWidths.value = widths;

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
        <div class="flex-1 flex overflow-hidden bg-[#ebe4d4]">
          <!-- 左栏：测点级联选择池 -->
          <div class="w-[370px] shrink-0 border-r border-[#cfc5b0] bg-[#ebe4d4] flex flex-col">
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

            <div class="flex-1 overflow-y-auto bg-white">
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
          <div class="flex-1 flex flex-col overflow-hidden bg-[#f2eee3]">
            <!-- 顶部便捷操作条 -->
            <div class="p-2.5 border-b border-[#cfc5b0] bg-[#e5decb] flex flex-wrap items-center justify-between gap-2">
              <div class="flex items-center gap-3">
                <div class="flex items-center gap-1">
                  <span class="text-xs font-extrabold text-black">行数</span>
                  <input
                    :value="rows"
                    @change="resizeGrid(($event.target as HTMLInputElement).valueAsNumber, cols)"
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
                    @change="resizeGrid(rows, ($event.target as HTMLInputElement).valueAsNumber)"
                    type="number"
                    min="1"
                    max="10"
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

            <!-- 表格编辑网格 -->
            <div class="flex-1 overflow-auto p-3">
              <table class="w-max min-w-full border-collapse bg-white border border-[#b8ad96] text-xs table-fixed">
                <colgroup>
                  <col style="width: 44px" />
                  <col v-for="(w, cIdx) in colWidths" :key="cIdx" :style="{ width: tableMode === 'yx' ? '180px' : `${w}px` }" />
                </colgroup>
                <thead>
                  <!-- 列宽调整行 (遥测电度表格支持拖拽列边缘或输入像素值，遥信光子牌默认等宽) -->
                  <tr v-if="tableMode !== 'yx'" class="bg-[#ebe4d4] border-b border-[#b8ad96]">
                    <th class="px-1 py-1 border-r border-[#b8ad96] text-center text-[10px] font-bold text-[#5c5446]">
                      列宽
                    </th>
                    <th
                      v-for="(w, cIdx) in colWidths"
                      :key="cIdx"
                      class="relative px-1.5 py-1 border-r border-[#b8ad96] font-normal"
                      :class="activeCell.c === cIdx ? 'bg-sky-50' : ''"
                    >
                      <div class="flex items-center justify-center gap-1">
                        <span class="text-[10px] font-bold text-[#5c5446]">第{{ cIdx + 1 }}列</span>
                        <input
                          :value="w"
                          @change="normalizeColWidth(cIdx, ($event.target as HTMLInputElement).valueAsNumber)"
                          type="number"
                          min="50"
                          max="600"
                          class="w-12 bg-white border border-[#b8ad96] rounded px-1 py-0.5 text-[11px] font-mono font-bold text-black text-center focus:outline-hidden focus:border-sky-700"
                          title="输入列宽 (px)"
                        />
                        <span class="text-[10px] font-mono text-[#6e6556]">px</span>
                      </div>
                      <!-- 右边缘列宽拖拽把手 -->
                      <div
                        @mousedown="startResizeColumn($event, cIdx)"
                        class="absolute top-0 right-0 w-1.5 h-full cursor-col-resize hover:bg-sky-600/50 transition-colors"
                        title="按住左右拖动调整该列宽度"
                      ></div>
                    </th>
                  </tr>

                  <!-- 表头标题行 -->
                  <tr v-if="showHeader" class="bg-[#e5decb]">
                    <th class="px-1 py-1.5 border border-[#b8ad96] text-center font-mono font-bold text-[#5c5446]">
                      表头
                    </th>
                    <th
                      v-for="(h, cIdx) in colHeaders"
                      :key="cIdx"
                      class="relative p-1 border border-[#b8ad96]"
                      :class="activeCell.c === cIdx ? 'bg-sky-100/80' : ''"
                    >
                      <input
                        v-model="colHeaders[cIdx]"
                        @focus="activeCell = { r: 0, c: cIdx }"
                        type="text"
                        placeholder="列标题"
                        class="w-full bg-transparent px-1.5 py-0.5 text-center font-extrabold text-black focus:bg-white focus:outline-hidden rounded"
                      />
                      <div
                        @mousedown="startResizeColumn($event, cIdx)"
                        class="absolute top-0 right-0 w-1.5 h-full cursor-col-resize hover:bg-sky-600/50 transition-colors"
                        title="按住左右拖动调整该列宽度"
                      ></div>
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
            <footer class="h-13 px-4 bg-[#e5decb] border-t border-[#cfc5b0] flex items-center justify-end gap-2 shrink-0">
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
