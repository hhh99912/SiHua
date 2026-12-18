<script lang="ts">
export const stripChineseTablePrefix = (raw: string): string => {
  if (typeof raw !== 'string' || !raw) return raw;
  const spaceIdx = raw.indexOf(' ');
  if (spaceIdx === -1) return raw;
  return raw.slice(spaceIdx + 1);
};
</script>

<script setup lang="ts">
import { computed } from 'vue';
import { ScreenComponent, DatasetItem } from '../../types';
import {
  rawYcValues,
  rawYxValues,
  rawDdValues,
  rawYcQuality,
  rawYxQuality,
  rawDdQuality,
  cachedRealtimeYc,
  cachedRealtimeYx,
  cachedRealtimeDd,
  scadaConfigVersion,
  getPointReactiveRef,
  getPointQualityReactiveRef,
  isBadCommQuality,
  isPointFlashing,
  findScadaPointDef
} from '../../utils/scadaClient';
import { formatTruncatedNumber } from '../../utils/scadaResolver';

export interface TableCellConfig {
  mode?: 'text' | 'point';
  text?: string;
  pointId?: number;
  pointName?: string;
  displayText?: string;
  category?: 'yc' | 'yx' | 'dd';
}

interface Props {
  component: ScreenComponent;
  datasets?: DatasetItem[];
  previewMode?: boolean;
}

const props = withDefaults(defineProps<Props>(), {
  previewMode: false
});

const isYxBoard = computed(() => props.component.type === 'metric-yx-board');

const tableStyle = computed(() => {
  const s = props.component.style || {};
  const cp = props.component.customProps || {};
  const decimalsRaw = typeof s.decimals === 'number' ? s.decimals : (typeof cp.decimals === 'number' ? cp.decimals : 2);
  const trimZeros = s.trimZeros !== undefined ? Boolean(s.trimZeros) : (cp.trimZeros !== undefined ? Boolean(cp.trimZeros) : true);
  const rawTileGap = Number(cp.tileGap ?? cp.tilePadding ?? 0);
  const tileGap = Number.isFinite(rawTileGap) ? Math.max(0, Math.min(32, Math.round(rawTileGap))) : 0;
  const hasRowGap = cp.rowGap !== undefined && cp.rowGap !== null && Number.isFinite(Number(cp.rowGap));
  return {
    bgColor: s.fill && s.fill !== 'transparent' ? s.fill : '#000000',
    borderColor: s.stroke && s.stroke !== 'transparent' ? s.stroke : '#000000',
    textColor: s.textColor || '#ffffff',
    fontSize: Math.max(10, Math.min(64, Number(s.fontSize) || 25)),
    decimals: Math.max(0, Math.min(6, decimalsRaw)),
    trimZeros,
    tileGap,
    hasRowGap,
    yxOnText: cp.yxOnText || '合',
    yxOffText: cp.yxOffText || '分',
    yxOnColor: cp.yxOnColor || '#dc2626',
    yxOnTextColor: cp.yxOnTextColor || '#ffffff',
    yxOffColor: cp.yxOffColor || '#15803d',
    yxOffTextColor: cp.yxOffTextColor || '#ffffff'
  };
});

const rowCount = computed(() => {
  const n = Number(props.component.customProps?.rows);
  return Number.isFinite(n) ? Math.max(1, Math.min(30, Math.round(n))) : 4;
});

const colCount = computed(() => {
  const n = Number(props.component.customProps?.cols);
  return Number.isFinite(n) ? Math.max(1, Math.min(30, Math.round(n))) : 3;
});

const showHeader = computed(() => {
  if (props.component.customProps?.showHeader === undefined && isYxBoard.value) return false;
  return props.component.customProps?.showHeader !== false;
});

const headers = computed<string[]>(() => {
  const raw = Array.isArray(props.component.customProps?.colHeaders)
    ? props.component.customProps.colHeaders
    : [];
  const res: string[] = [];
  for (let c = 0; c < colCount.value; c++) {
    res.push(raw[c] !== undefined ? String(raw[c]) : `列 ${c + 1}`);
  }
  return res;
});

const colWidthPercents = computed<string[]>(() => {
  const raw = Array.isArray(props.component.customProps?.colWidths)
    ? props.component.customProps.colWidths
    : [];
  const widths: number[] = [];
  let sum = 0;
  for (let c = 0; c < colCount.value; c++) {
    const val = Number(raw[c]);
    const w = Number.isFinite(val) && val > 0 ? val : 150;
    widths.push(w);
    sum += w;
  }
  return widths.map(w => `${((w / sum) * 100).toFixed(4)}%`);
});

interface ResolvedCell {
  text: string;
  color: string;
  bgColor?: string;
  tileBorderColor?: string;
  isMono: boolean;
  isPlaceholder?: boolean;
  isTile?: boolean;
  isLit?: boolean;
  isFlashing?: boolean;
  pointAttrs: {
    pointId: number;
    category: 'yc' | 'yx' | 'dd';
    pointName: string;
  } | null;
}

const getCellPointAttrs = (cell: TableCellConfig): ResolvedCell['pointAttrs'] => {
  if (!props.previewMode || cell.mode !== 'point') return null;
  const pid = Number(cell.pointId);
  if (!Number.isFinite(pid) || pid <= 0) return null;
  let cat = cell.category;
  if (!cat) {
    const def = findScadaPointDef(pid);
    cat = (def.category === 'yx' || def.category === 'dd' || def.category === 'yc')
      ? def.category
      : (isYxBoard.value ? 'yx' : 'yc');
  }
  return {
    pointId: pid,
    category: cat,
    pointName: cell.displayText || cell.pointName || ''
  };
};

const resolveCellDisplay = (cell: TableCellConfig): ResolvedCell => {
  const _cfgVer = scadaConfigVersion.value;
  void _cfgVer;

  const pointAttrs = getCellPointAttrs(cell);

  // 遥信光子牌矩阵模式
  if (isYxBoard.value) {
    if (cell.mode === 'point') {
      const pid = Number(cell.pointId);
      if (!Number.isFinite(pid) || pid <= 0) {
        const fallbackText = cell.displayText !== undefined && cell.displayText !== ''
          ? cell.displayText
          : (props.previewMode ? '' : '未关联');
        return {
          text: fallbackText,
          color: '#64748b',
          bgColor: '#0f172a',
          tileBorderColor: 'rgba(148, 163, 184, 0.25)',
          isMono: false,
          isPlaceholder: !props.previewMode && !(cell.displayText && cell.displayText !== ''),
          isTile: true,
          isLit: false,
          isFlashing: false,
          pointAttrs: null
        };
      }

      const _valTick = getPointReactiveRef(pid).value;
      const _qualTick = getPointQualityReactiveRef(pid).value;
      void _valTick;
      void _qualTick;

      const labelText = cell.displayText !== undefined
        ? cell.displayText
        : (cell.pointName || `测点${pid}`);

      const cachedYx = cachedRealtimeYx.get(pid);
      const val = rawYxValues.has(pid) ? rawYxValues.get(pid) : cachedYx?.val;
      const q = rawYxQuality.has(pid) ? rawYxQuality.get(pid)! : cachedYx?.status;
      const badQ = props.previewMode && (isBadCommQuality(q) || isBadCommQuality(cachedYx?.q));
      const isFlashing = props.previewMode && !badQ && isPointFlashing(pid);

      if (!props.previewMode) {
        const isOne = val !== undefined && val !== null && Number(val) === 1;
        return {
          text: labelText,
          color: isOne ? tableStyle.value.yxOnTextColor : tableStyle.value.yxOffTextColor,
          bgColor: isOne ? tableStyle.value.yxOnColor : tableStyle.value.yxOffColor,
          tileBorderColor: 'rgba(255, 255, 255, 0.22)',
          isMono: false,
          isTile: true,
          isLit: true,
          isFlashing: false,
          pointAttrs
        };
      }

      if (badQ) {
        return {
          text: labelText,
          color: '#94a3b8',
          bgColor: '#334155',
          tileBorderColor: 'rgba(148, 163, 184, 0.35)',
          isMono: false,
          isTile: true,
          isLit: false,
          isFlashing: false,
          pointAttrs
        };
      }

      if (val === undefined || val === null) {
        return {
          text: labelText,
          color: '#cbd5e1',
          bgColor: '#1e293b',
          tileBorderColor: 'rgba(148, 163, 184, 0.3)',
          isMono: false,
          isTile: true,
          isLit: false,
          isFlashing,
          pointAttrs
        };
      }

      const numVal = Number(val);
      if (numVal === 1) {
        return {
          text: labelText,
          color: tableStyle.value.yxOnTextColor,
          bgColor: tableStyle.value.yxOnColor,
          tileBorderColor: 'rgba(255, 255, 255, 0.28)',
          isMono: false,
          isTile: true,
          isLit: true,
          isFlashing,
          pointAttrs
        };
      }

      return {
        text: labelText,
        color: tableStyle.value.yxOffTextColor,
        bgColor: tableStyle.value.yxOffColor,
        tileBorderColor: 'rgba(255, 255, 255, 0.2)',
        isMono: false,
        isTile: true,
        isLit: true,
        isFlashing,
        pointAttrs
      };
    }

    return {
      text: cell.text ?? '',
      color: tableStyle.value.textColor,
      isMono: false,
      isTile: false,
      isFlashing: false,
      pointAttrs: null
    };
  }

  // 遥测 / 电度表格模式
  if (cell.mode === 'point') {
    const pid = Number(cell.pointId);
    if (!Number.isFinite(pid) || pid <= 0) {
      return {
        text: props.previewMode ? '--' : '未关联',
        color: '#64748b',
        isMono: false,
        isPlaceholder: true,
        isFlashing: false,
        pointAttrs: null
      };
    }

    // 响应式订阅该测点数值与通讯质量
    const _valTick = getPointReactiveRef(pid).value;
    const _qualTick = getPointQualityReactiveRef(pid).value;
    void _valTick;
    void _qualTick;

    let cat = cell.category;
    const def = findScadaPointDef(pid);
    if (def.category === 'yx' || def.category === 'dd' || def.category === 'yc') {
      cat = def.category;
    } else if (!cat) {
      cat = 'yc';
    }

    if (cat === 'yx') {
      const cachedYx = cachedRealtimeYx.get(pid);
      const val = rawYxValues.has(pid) ? rawYxValues.get(pid) : cachedYx?.val;
      const q = rawYxQuality.has(pid) ? rawYxQuality.get(pid)! : cachedYx?.status;
      const badQ = props.previewMode && (isBadCommQuality(q) || isBadCommQuality(cachedYx?.q));
      const isFlashing = props.previewMode && !badQ && isPointFlashing(pid);
      if (val === undefined || val === null) {
        return { text: '--', color: badQ ? '#94a3b8' : '#64748b', isMono: true, isFlashing, pointAttrs };
      }
      const numVal = Number(val);
      if (numVal === 1) {
        return {
          text: tableStyle.value.yxOnText,
          color: badQ ? '#94a3b8' : '#f87171',
          isMono: false,
          isFlashing,
          pointAttrs
        };
      }
      return {
        text: tableStyle.value.yxOffText,
        color: badQ ? '#94a3b8' : '#34d399',
        isMono: false,
        isFlashing,
        pointAttrs
      };
    }

    const cachedYc = cachedRealtimeYc.get(pid);
    const cachedDd = cachedRealtimeDd.get(pid);
    const val = cat === 'dd'
      ? (rawDdValues.has(pid) ? rawDdValues.get(pid) : cachedDd?.val)
      : (rawYcValues.has(pid)
          ? rawYcValues.get(pid)
          : (rawDdValues.has(pid) ? rawDdValues.get(pid) : (cachedYc?.val ?? cachedDd?.val)));
    const q = cat === 'dd'
      ? (rawDdQuality.has(pid) ? rawDdQuality.get(pid)! : cachedDd?.status)
      : (rawYcQuality.has(pid)
          ? rawYcQuality.get(pid)!
          : (rawDdQuality.has(pid) ? rawDdQuality.get(pid)! : (cachedYc?.status ?? cachedDd?.status)));
    const badQ = props.previewMode && isBadCommQuality(q);

    if (val === undefined || val === null || isNaN(Number(val))) {
      return { text: '--', color: badQ ? '#94a3b8' : '#64748b', isMono: true, isFlashing: false, pointAttrs };
    }

    return {
      text: formatTruncatedNumber(Number(val), tableStyle.value.decimals, tableStyle.value.trimZeros),
      color: badQ ? '#94a3b8' : '#00f2ff',
      isMono: true,
      isFlashing: false,
      pointAttrs
    };
  }

  return {
    text: cell.text ?? '',
    color: tableStyle.value.textColor,
    isMono: false,
    isFlashing: false,
    pointAttrs: null
  };
};

const displayGrid = computed<ResolvedCell[][]>(() => {
  const rawCells = Array.isArray(props.component.customProps?.cells)
    ? props.component.customProps.cells
    : [];
  const matrix: ResolvedCell[][] = [];
  for (let r = 0; r < rowCount.value; r++) {
    const rowArr: ResolvedCell[] = [];
    const srcRow = Array.isArray(rawCells[r]) ? rawCells[r] : [];
    for (let c = 0; c < colCount.value; c++) {
      const cell = srcRow[c];
      const normalized: TableCellConfig = (cell && typeof cell === 'object')
        ? cell
        : (isYxBoard.value ? { mode: 'point', category: 'yx' } : { mode: 'text', text: '' });
      rowArr.push(resolveCellDisplay(normalized));
    }
    matrix.push(rowArr);
  }
  return matrix;
});
</script>

<template>
  <!-- 1. 遥信光子牌矩阵 (严格等分宽高的独立卡片网格，支持内间距设置) -->
  <div
    v-if="isYxBoard"
    class="w-full h-full flex flex-col overflow-hidden box-border select-none"
    :style="{
      backgroundColor: tableStyle.bgColor,
      border: `1px solid ${tableStyle.borderColor}`,
      borderRadius: '4px',
      fontSize: `${tableStyle.fontSize}px`,
      color: tableStyle.textColor
    }"
  >
    <div
      v-if="showHeader"
      class="grid shrink-0"
      :style="{
        gridTemplateColumns: `repeat(${colCount}, minmax(0, 1fr))`,
        borderBottom: `1px solid ${tableStyle.borderColor}`
      }"
    >
      <div
        v-for="(h, cIdx) in headers"
        :key="cIdx"
        class="px-2 py-1 font-bold text-center truncate"
        :style="{
          borderRight: cIdx < colCount - 1 ? `1px solid ${tableStyle.borderColor}` : 'none',
          color: tableStyle.textColor
        }"
      >
        {{ h }}
      </div>
    </div>
    <div
      class="flex-1 min-h-0 grid"
      :style="{
        gridTemplateColumns: `repeat(${colCount}, minmax(0, 1fr))`,
        gridTemplateRows: `repeat(${rowCount}, minmax(0, 1fr))`,
        gap: `${tableStyle.tileGap}px`,
        padding: `${tableStyle.tileGap}px`
      }"
    >
      <template v-for="(row, rIdx) in displayGrid" :key="rIdx">
        <div
          v-for="(cellDisp, cIdx) in row"
          :key="`${rIdx}-${cIdx}`"
          class="w-full h-full min-w-0 min-h-0 px-1.5 flex items-center justify-center text-center rounded-[3px] border overflow-hidden font-medium"
          :class="{
            'italic text-[0.85em]': cellDisp.isPlaceholder,
            'pointer-events-auto': Boolean(cellDisp.pointAttrs),
            'scada-yx-flashing': Boolean(cellDisp.isFlashing)
          }"
          :data-table-point-id="cellDisp.pointAttrs?.pointId"
          :data-table-point-category="cellDisp.pointAttrs?.category"
          :data-table-point-name="cellDisp.pointAttrs?.pointName"
          :style="{
            backgroundColor: cellDisp.isTile ? cellDisp.bgColor : 'transparent',
            color: cellDisp.color,
            borderColor: cellDisp.isTile ? cellDisp.tileBorderColor : tableStyle.borderColor,
            boxShadow: cellDisp.isLit ? 'inset 0 1px 0 rgba(255,255,255,0.22), inset 0 -1px 0 rgba(0,0,0,0.32)' : undefined
          }"
        >
          <span class="truncate">{{ cellDisp.text }}</span>
        </div>
      </template>
    </div>
  </div>

  <!-- 2. 遥测 / 电度数据表格 -->
  <div
    v-else
    class="w-full h-full overflow-hidden box-border select-none"
    :style="{
      backgroundColor: tableStyle.bgColor,
      border: `1px solid ${tableStyle.borderColor}`,
      borderRadius: '4px'
    }"
  >
    <table
      class="w-full h-full border-collapse table-fixed"
      :style="{
        fontSize: `${tableStyle.fontSize}px`,
        color: tableStyle.textColor
      }"
    >
      <colgroup>
        <col v-for="(wPct, cIdx) in colWidthPercents" :key="cIdx" :style="{ width: wPct }" />
      </colgroup>
      <thead v-if="showHeader">
        <tr>
          <th
            v-for="(h, cIdx) in headers"
            :key="cIdx"
            class="font-bold text-center truncate"
            :class="[previewMode ? 'px-1' : 'px-2', tableStyle.hasRowGap ? 'py-0' : 'py-1']"
            :style="{
              borderBottom: `1px solid ${tableStyle.borderColor}`,
              borderRight: cIdx < colCount - 1 ? `1px solid ${tableStyle.borderColor}` : 'none',
              color: tableStyle.textColor,
              lineHeight: tableStyle.hasRowGap ? 1.2 : undefined
            }"
          >
            {{ h }}
          </th>
        </tr>
      </thead>
      <tbody>
        <tr
          v-for="(row, rIdx) in displayGrid"
          :key="rIdx"
        >
          <td
            v-for="(cellDisp, cIdx) in row"
            :key="cIdx"
            class="truncate text-center align-middle"
            :class="{
              'py-0': tableStyle.hasRowGap,
              'py-0.5': !tableStyle.hasRowGap,
              'px-1': previewMode,
              'px-2': !previewMode,
              'font-mono font-bold': cellDisp.isMono,
              'italic text-[0.85em]': cellDisp.isPlaceholder,
              'pointer-events-auto': Boolean(cellDisp.pointAttrs)
            }"
            :data-table-point-id="cellDisp.pointAttrs?.pointId"
            :data-table-point-category="cellDisp.pointAttrs?.category"
            :data-table-point-name="cellDisp.pointAttrs?.pointName"
            :style="{
              borderBottom: rIdx < rowCount - 1 ? `1px solid ${tableStyle.borderColor}` : 'none',
              borderRight: cIdx < colCount - 1 ? `1px solid ${tableStyle.borderColor}` : 'none',
              color: cellDisp.color,
              lineHeight: tableStyle.hasRowGap ? 1.2 : undefined,
              fontVariantNumeric: cellDisp.isMono ? 'tabular-nums' : undefined
            }"
          >
            <span :class="{ 'scada-yx-flashing': Boolean(cellDisp.isFlashing) }">{{ cellDisp.text }}</span>
          </td>
        </tr>
      </tbody>
    </table>
  </div>
</template>
