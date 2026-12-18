import { reactive } from 'vue';

export interface SystemPrinterItem {
  name: string;
  displayName: string;
  description?: string;
  isDefault?: boolean;
  status?: number;
  online?: boolean;
}

export type ScadaPrintPaperSize = 'A4' | 'A3' | 'Letter';
export type ScadaPrintMarginPreset = 'normal' | 'narrow' | 'minimal';
export type ScadaPrintPageMode = 'all' | 'count' | 'range';

export interface ScadaPrintColumn {
  key: string;
  label: string;
  align?: 'left' | 'center' | 'right';
  width?: string;
  mono?: boolean;
}

export type ScadaPrintCellValue =
  | { text: string; color?: string; bold?: boolean; bg?: string }
  | string
  | number
  | null
  | undefined;

export interface ScadaPrintReportCell {
  text: string;
  rowspan: number;
  colspan: number;
  styleText: string;
  isError?: boolean;
}

export interface ScadaPrintReportRow {
  cells: ScadaPrintReportCell[];
  heightPx: number;
  rowIndex: number;
}

export interface ScadaPrintDocument {
  title: string;
  subtitle?: string;
  metaLeft?: string;
  metaRight?: string;
  kind: 'table' | 'chart' | 'report';
  columns?: ScadaPrintColumn[];
  rows?: Array<Record<string, ScadaPrintCellValue>>;
  imageDataUrl?: string;
  chartSummaryColumns?: ScadaPrintColumn[];
  chartSummaryRows?: Array<Record<string, ScadaPrintCellValue>>;
  reportColWidthsPct?: number[];
  reportRows?: ScadaPrintReportRow[];
  emptyText?: string;
}

export interface PaginatedSheetItem {
  pageNumber: number;
  innerHtml: string;
}

export interface PaperGeometry {
  paperWidthMm: number;
  paperHeightMm: number;
  marginMm: number;
  paperWidthPx: number;
  paperHeightPx: number;
  contentWidthPx: number;
  contentHeightPx: number;
}

const MM_TO_PX = 96 / 25.4;

const PAPER_MM_MAP: Record<ScadaPrintPaperSize, { w: number; h: number }> = {
  A4: { w: 210, h: 297 },
  A3: { w: 297, h: 420 },
  Letter: { w: 215.9, h: 279.4 }
};

const MARGIN_MM_MAP: Record<ScadaPrintMarginPreset, number> = {
  normal: 12,
  narrow: 7,
  minimal: 4
};

export const getPaperGeometry = (
  paperSize: ScadaPrintPaperSize,
  landscape: boolean,
  marginPreset: ScadaPrintMarginPreset
): PaperGeometry => {
  const base = PAPER_MM_MAP[paperSize] || PAPER_MM_MAP.A4;
  const paperWidthMm = landscape ? base.h : base.w;
  const paperHeightMm = landscape ? base.w : base.h;
  const marginMm = MARGIN_MM_MAP[marginPreset] ?? 7;

  const paperWidthPx = Math.round(paperWidthMm * MM_TO_PX);
  const paperHeightPx = Math.round(paperHeightMm * MM_TO_PX);
  const contentWidthPx = Math.max(200, Math.round((paperWidthMm - marginMm * 2) * MM_TO_PX));
  // 预留 10px 换页安全缓冲，防止 Chromium 亚像素舍入导致空白尾页
  const contentHeightPx = Math.max(200, Math.round((paperHeightMm - marginMm * 2) * MM_TO_PX) - 10);

  return {
    paperWidthMm,
    paperHeightMm,
    marginMm,
    paperWidthPx,
    paperHeightPx,
    contentWidthPx,
    contentHeightPx
  };
};

const escapeHtml = (input: unknown): string => {
  const str = String(input ?? '');
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
};

const normalizeCell = (val: ScadaPrintCellValue): { text: string; color?: string; bold?: boolean; bg?: string } => {
  if (val !== null && typeof val === 'object') {
    return {
      text: String(val.text ?? ''),
      color: val.color,
      bold: val.bold,
      bg: val.bg
    };
  }
  return { text: String(val ?? '') };
};

export const parsePageRangeInput = (
  mode: ScadaPrintPageMode,
  maxPageCount: number,
  rangeText: string,
  totalPages: number
): { pages: number[]; error: string } => {
  const safeTotal = Math.max(1, totalPages);
  if (mode === 'all') {
    return {
      pages: Array.from({ length: safeTotal }, (_, i) => i + 1),
      error: ''
    };
  }
  if (mode === 'count') {
    const count = Math.floor(Number(maxPageCount) || 1);
    if (count < 1) {
      return { pages: [], error: '打印页数至少为 1 页' };
    }
    const capped = Math.min(safeTotal, count);
    return {
      pages: Array.from({ length: capped }, (_, i) => i + 1),
      error: ''
    };
  }

  const cleaned = (rangeText || '').trim().replace(/，/g, ',').replace(/[～~—]/g, '-');
  if (!cleaned) {
    return { pages: [], error: '请输入页码范围，如 1-3 或 1,3,5' };
  }

  const pageSet = new Set<number>();
  const parts = cleaned.split(',').map((p) => p.trim()).filter(Boolean);
  for (const part of parts) {
    if (/^\d+$/.test(part)) {
      const n = Number(part);
      if (n < 1 || n > safeTotal) {
        return { pages: [], error: `页码 ${n} 超出总页数范围 (1-${safeTotal})` };
      }
      pageSet.add(n);
    } else if (/^(\d+)\s*-\s*(\d+)$/.test(part)) {
      const m = part.match(/^(\d+)\s*-\s*(\d+)$/)!;
      const start = Number(m[1]);
      const end = Number(m[2]);
      if (start < 1 || end < 1 || start > end || end > safeTotal) {
        return { pages: [], error: `页码范围 ${part} 无效，允许范围 1-${safeTotal}` };
      }
      for (let k = start; k <= end; k++) pageSet.add(k);
    } else {
      return { pages: [], error: `无法识别页码格式 "${part}"，示例: 1-3 或 1,3,5` };
    }
  }

  const pages = Array.from(pageSet).sort((a, b) => a - b);
  if (pages.length === 0) {
    return { pages: [], error: '未选择任何有效页码' };
  }
  return { pages, error: '' };
};

export const formatPrintTimestamp = (d = new Date()): string => {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
};

const getBasePrintCss = (fontSizePx: number, scalePercent: number): string => {
  const scale = Math.max(0.55, Math.min(1.4, (scalePercent || 100) / 100));
  const scaledFont = Math.max(8.5, Number((fontSizePx * scale).toFixed(2)));
  const titleFont = Math.max(13, Number((17 * scale).toFixed(2)));
  const subFont = Math.max(9, Number((11.5 * scale).toFixed(2)));
  const cellPadV = Math.max(2, Number((4.5 * scale).toFixed(2)));
  const cellPadH = Math.max(3, Number((6 * scale).toFixed(2)));

  return `
    .scada-print-root {
      font-family: "Noto Sans CJK SC", "WenQuanYi Micro Hei", "Microsoft YaHei", "PingFang SC", system-ui, sans-serif;
      color: #0f172a;
      font-size: ${scaledFont}px;
      line-height: 1.38;
      -webkit-print-color-adjust: exact !important;
      print-color-adjust: exact !important;
    }
    .sp-header {
      border-bottom: 1.5px solid #334155;
      padding-bottom: 6px;
      margin-bottom: 8px;
    }
    .sp-title {
      font-size: ${titleFont}px;
      font-weight: 700;
      color: #0f172a;
      text-align: center;
      margin: 0;
    }
    .sp-subtitle {
      font-size: ${subFont}px;
      color: #475569;
      text-align: center;
      margin-top: 2px;
    }
    .sp-meta-row {
      display: flex;
      justify-content: space-between;
      align-items: center;
      font-size: ${subFont}px;
      color: #334155;
      margin-top: 4px;
      gap: 12px;
    }
    .sp-running-header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      font-size: ${subFont}px;
      color: #475569;
      border-bottom: 1px solid #cbd5e1;
      padding-bottom: 3px;
      margin-bottom: 6px;
    }
    .sp-footer {
      border-top: 1px solid #cbd5e1;
      padding-top: 4px;
      margin-top: 6px;
      display: flex;
      justify-content: space-between;
      align-items: center;
      font-size: ${Math.max(8.5, Number((10.5 * scale).toFixed(2)))}px;
      color: #64748b;
    }
    .sp-table {
      width: 100%;
      border-collapse: collapse;
      table-layout: fixed;
      font-size: ${scaledFont}px;
    }
    .sp-table th,
    .sp-table td {
      border: 1px solid #94a3b8;
      padding: ${cellPadV}px ${cellPadH}px;
      vertical-align: middle;
      word-break: break-word;
      overflow-wrap: anywhere;
    }
    .sp-table thead th {
      background-color: #e2e8f0;
      color: #0f172a;
      font-weight: 700;
    }
    .sp-table tbody tr:nth-child(even) {
      background-color: #f8fafc;
    }
    .sp-mono {
      font-family: "JetBrains Mono", Consolas, "Liberation Mono", monospace;
      font-variant-numeric: tabular-nums;
    }
    .sp-chart-wrap {
      border: 1px solid #94a3b8;
      background: #000000;
      padding: 4px;
      text-align: center;
      margin-bottom: 8px;
    }
    .sp-chart-img {
      max-width: 100%;
      height: auto;
      display: block;
      margin: 0 auto;
    }
    .sp-report-table {
      width: 100%;
      border-collapse: separate;
      border-spacing: 0;
      table-layout: fixed;
    }
    .sp-report-table td {
      box-sizing: border-box;
      padding: ${Math.max(1.5, Number((3 * scale).toFixed(2)))}px ${Math.max(2.5, Number((4.5 * scale).toFixed(2)))}px;
      word-break: break-word;
      overflow-wrap: anywhere;
      line-height: 1.28;
    }
    .sp-empty {
      padding: 28px 12px;
      text-align: center;
      color: #64748b;
      border: 1px dashed #cbd5e1;
      font-size: ${Math.max(11, scaledFont)}px;
    }
  `;
};

const renderTableHeaderHtml = (columns: ScadaPrintColumn[]): string => {
  const ths = columns
    .map((col) => {
      const wStyle = col.width ? `width:${col.width};` : '';
      const align = col.align || 'left';
      return `<th style="${wStyle}text-align:${align};">${escapeHtml(col.label)}</th>`;
    })
    .join('');
  return `<thead><tr>${ths}</tr></thead>`;
};

const renderTableRowHtml = (columns: ScadaPrintColumn[], row: Record<string, ScadaPrintCellValue>): string => {
  const tds = columns
    .map((col) => {
      const cell = normalizeCell(row[col.key]);
      const align = col.align || 'left';
      const styles: string[] = [`text-align:${align}`];
      if (cell.color) styles.push(`color:${cell.color}`);
      if (cell.bold) styles.push('font-weight:700');
      if (cell.bg) styles.push(`background-color:${cell.bg}`);
      const cls = col.mono ? ' class="sp-mono"' : '';
      return `<td${cls} style="${styles.join(';')};">${escapeHtml(cell.text)}</td>`;
    })
    .join('');
  return `<tr>${tds}</tr>`;
};

const renderReportRowHtml = (row: ScadaPrintReportRow, scale: number): string => {
  const scaledHeight = Math.max(16, Math.round(row.heightPx * scale));
  const tds = row.cells
    .map((cell) => {
      const errCls = cell.isError ? ' style="color:#b91c1c;font-weight:700;background:#fef2f2;"' : '';
      const baseStyle = cell.styleText ? `${cell.styleText}height:${scaledHeight}px;` : `height:${scaledHeight}px;`;
      return `<td rowspan="${cell.rowspan}" colspan="${cell.colspan}" style="${baseStyle}"${errCls}>${escapeHtml(cell.text)}</td>`;
    })
    .join('');
  return `<tr>${tds}</tr>`;
};

const groupAtomicReportRows = (rows: ScadaPrintReportRow[]): ScadaPrintReportRow[][] => {
  const groups: ScadaPrintReportRow[][] = [];
  let idx = 0;
  while (idx < rows.length) {
    let groupEnd = idx;
    let cursor = idx;
    while (cursor <= groupEnd && cursor < rows.length) {
      const maxSpan = rows[cursor].cells.reduce((acc, c) => Math.max(acc, Number(c.rowspan) || 1), 1);
      const spanEnd = Math.min(rows.length - 1, cursor + maxSpan - 1);
      if (spanEnd > groupEnd) groupEnd = spanEnd;
      cursor++;
    }
    groups.push(rows.slice(idx, groupEnd + 1));
    idx = groupEnd + 1;
  }
  return groups;
};

export const paginateScadaPrintDocument = (
  doc: ScadaPrintDocument | null,
  options: {
    paperSize: ScadaPrintPaperSize;
    landscape: boolean;
    marginPreset: ScadaPrintMarginPreset;
    scalePercent: number;
    fontSizePx: number;
    showHeaderFooter: boolean;
    repeatTableHeader: boolean;
  }
): { pages: PaginatedSheetItem[]; geometry: PaperGeometry } => {
  const geometry = getPaperGeometry(options.paperSize, options.landscape, options.marginPreset);

  if (!doc) {
    return {
      geometry,
      pages: [{ pageNumber: 1, innerHtml: '<div class="sp-empty">暂无可打印内容</div>' }]
    };
  }

  const scale = Math.max(0.55, Math.min(1.4, (options.scalePercent || 100) / 100));
  const printTime = formatPrintTimestamp();
  const metaRight = doc.metaRight || `打印时间: ${printTime}`;

  const fullHeaderHtml = options.showHeaderFooter
    ? `
      <div class="sp-header">
        <div class="sp-title">${escapeHtml(doc.title)}</div>
        ${doc.subtitle ? `<div class="sp-subtitle">${escapeHtml(doc.subtitle)}</div>` : ''}
        <div class="sp-meta-row">
          <span>${escapeHtml(doc.metaLeft || '')}</span>
          <span>${escapeHtml(metaRight)}</span>
        </div>
      </div>`
    : '';

  const runningHeaderHtml = options.showHeaderFooter
    ? `
      <div class="sp-running-header">
        <span><strong>${escapeHtml(doc.title)}</strong>${doc.subtitle ? ' · ' + escapeHtml(doc.subtitle) : ''}</span>
        <span>${escapeHtml(metaRight)}</span>
      </div>`
    : '';

  const makeFooterHtml = (pageNum: number, totalNum: number) =>
    options.showHeaderFooter
      ? `
        <div class="sp-footer">
          <span>KND SCADA 调度监控系统</span>
          <span class="sp-mono">第 ${pageNum} 页 / 共 ${totalNum} 页</span>
        </div>`
      : '';

  // 非浏览器环境安全兜底
  if (typeof document === 'undefined') {
    return {
      geometry,
      pages: [{ pageNumber: 1, innerHtml: `<div class="scada-print-root">${fullHeaderHtml}</div>` }]
    };
  }

  // 创建隐藏测高沙盒，与真实纸张可打印区域同宽，100% 精准测量每一行真实物理高度
  const measurer = document.createElement('div');
  measurer.style.cssText = [
    'position:fixed',
    'left:-99999px',
    'top:0',
    `width:${geometry.contentWidthPx}px`,
    'visibility:hidden',
    'pointer-events:none',
    'background:#ffffff',
    'box-sizing:border-box'
  ].join(';');

  const cssBlock = `<style>${getBasePrintCss(options.fontSizePx, options.scalePercent)}</style>`;

  const rawPagesContent: string[] = [];

  try {
    if (doc.kind === 'table') {
      const columns = doc.columns || [];
      const rows = doc.rows || [];

      if (rows.length === 0) {
        const emptyHtml = `
          <div class="sp-content">
            ${fullHeaderHtml}
            ${columns.length > 0 ? `<table class="sp-table">${renderTableHeaderHtml(columns)}</table>` : ''}
            <div class="sp-empty">${escapeHtml(doc.emptyText || '暂无可打印记录')}</div>
          </div>`;
        rawPagesContent.push(emptyHtml);
      } else {
        const theadHtml = renderTableHeaderHtml(columns);
        const rowsHtmlList = rows.map((r) => renderTableRowHtml(columns, r));
        measurer.innerHTML = `
          ${cssBlock}
          <div class="scada-print-root">
            <div data-measure="full-header">${fullHeaderHtml}</div>
            <div data-measure="run-header">${runningHeaderHtml}</div>
            <div data-measure="footer">${makeFooterHtml(1, 1)}</div>
            <table class="sp-table">
              ${theadHtml}
              <tbody>${rowsHtmlList.join('')}</tbody>
            </table>
          </div>`;
        document.body.appendChild(measurer);

        const fullHeaderH = measurer.querySelector('[data-measure="full-header"]')?.getBoundingClientRect().height || 0;
        const runHeaderH = measurer.querySelector('[data-measure="run-header"]')?.getBoundingClientRect().height || 0;
        const footerH = measurer.querySelector('[data-measure="footer"]')?.getBoundingClientRect().height || 0;
        const theadH = measurer.querySelector('thead')?.getBoundingClientRect().height || 0;
        const trHeights = Array.from(measurer.querySelectorAll('tbody tr')).map((tr) =>
          Math.max(16, tr.getBoundingClientRect().height)
        );

        const maxFirstPageBodyH = Math.max(80, geometry.contentHeightPx - fullHeaderH - footerH - theadH);
        const maxLaterPageBodyH = Math.max(
          80,
          geometry.contentHeightPx - runHeaderH - footerH - (options.repeatTableHeader ? theadH : 0)
        );

        let pageIdx = 0;
        let usedH = 0;
        let currentRows: string[] = [];

        for (let i = 0; i < rowsHtmlList.length; i++) {
          const rowH = trHeights[i] || 24;
          const budget = pageIdx === 0 ? maxFirstPageBodyH : maxLaterPageBodyH;
          if (currentRows.length > 0 && usedH + rowH > budget) {
            const hdr = pageIdx === 0 ? fullHeaderHtml : runningHeaderHtml;
            const useThead = pageIdx === 0 || options.repeatTableHeader ? theadHtml : '';
            rawPagesContent.push(
              `<div class="sp-content">${hdr}<table class="sp-table">${useThead}<tbody>${currentRows.join('')}</tbody></table></div>`
            );
            pageIdx++;
            currentRows = [];
            usedH = 0;
          }
          currentRows.push(rowsHtmlList[i]);
          usedH += rowH;
        }
        if (currentRows.length > 0) {
          const hdr = pageIdx === 0 ? fullHeaderHtml : runningHeaderHtml;
          const useThead = pageIdx === 0 || options.repeatTableHeader ? theadHtml : '';
          rawPagesContent.push(
            `<div class="sp-content">${hdr}<table class="sp-table">${useThead}<tbody>${currentRows.join('')}</tbody></table></div>`
          );
        }
      }
    } else if (doc.kind === 'report') {
      const colWidthsPct = doc.reportColWidthsPct || [];
      const reportRows = doc.reportRows || [];
      const colgroupHtml =
        colWidthsPct.length > 0
          ? `<colgroup>${colWidthsPct.map((pct) => `<col style="width:${pct.toFixed(4)}%;" />`).join('')}</colgroup>`
          : '';

      if (reportRows.length === 0) {
        rawPagesContent.push(
          `<div class="sp-content">${fullHeaderHtml}<div class="sp-empty">${escapeHtml(doc.emptyText || '报表内容为空')}</div></div>`
        );
      } else {
        const atomicGroups = groupAtomicReportRows(reportRows);
        const groupHtmls = atomicGroups.map((grp) => grp.map((r) => renderReportRowHtml(r, scale)).join(''));

        measurer.innerHTML = `
          ${cssBlock}
          <div class="scada-print-root">
            <div data-measure="full-header">${fullHeaderHtml}</div>
            <div data-measure="run-header">${runningHeaderHtml}</div>
            <div data-measure="footer">${makeFooterHtml(1, 1)}</div>
            <table class="sp-report-table">
              ${colgroupHtml}
              ${atomicGroups.map((grp, gIdx) => `<tbody data-grp="${gIdx}">${grp.map((r) => renderReportRowHtml(r, scale)).join('')}</tbody>`).join('')}
            </table>
          </div>`;
        document.body.appendChild(measurer);

        const fullHeaderH = measurer.querySelector('[data-measure="full-header"]')?.getBoundingClientRect().height || 0;
        const runHeaderH = measurer.querySelector('[data-measure="run-header"]')?.getBoundingClientRect().height || 0;
        const footerH = measurer.querySelector('[data-measure="footer"]')?.getBoundingClientRect().height || 0;
        const groupHeights = Array.from(measurer.querySelectorAll('tbody[data-grp]')).map((tb) =>
          Math.max(16, tb.getBoundingClientRect().height)
        );

        const maxFirstH = Math.max(100, geometry.contentHeightPx - fullHeaderH - footerH);
        const maxLaterH = Math.max(100, geometry.contentHeightPx - runHeaderH - footerH);

        let pageIdx = 0;
        let usedH = 0;
        let currentGroups: string[] = [];

        for (let i = 0; i < groupHtmls.length; i++) {
          const gH = groupHeights[i] || 24;
          const budget = pageIdx === 0 ? maxFirstH : maxLaterH;
          if (currentGroups.length > 0 && usedH + gH > budget) {
            const hdr = pageIdx === 0 ? fullHeaderHtml : runningHeaderHtml;
            rawPagesContent.push(
              `<div class="sp-content">${hdr}<table class="sp-report-table">${colgroupHtml}<tbody>${currentGroups.join('')}</tbody></table></div>`
            );
            pageIdx++;
            currentGroups = [];
            usedH = 0;
          }
          currentGroups.push(groupHtmls[i]);
          usedH += gH;
        }
        if (currentGroups.length > 0) {
          const hdr = pageIdx === 0 ? fullHeaderHtml : runningHeaderHtml;
          rawPagesContent.push(
            `<div class="sp-content">${hdr}<table class="sp-report-table">${colgroupHtml}<tbody>${currentGroups.join('')}</tbody></table></div>`
          );
        }
      }
    } else if (doc.kind === 'chart') {
      const summaryCols = doc.chartSummaryColumns || [];
      const summaryRows = doc.chartSummaryRows || [];
      const hasSummary = summaryCols.length > 0 && summaryRows.length > 0;

      measurer.innerHTML = `
        ${cssBlock}
        <div class="scada-print-root">
          <div data-measure="full-header">${fullHeaderHtml}</div>
          <div data-measure="run-header">${runningHeaderHtml}</div>
          <div data-measure="footer">${makeFooterHtml(1, 1)}</div>
          ${hasSummary ? `<table class="sp-table">${renderTableHeaderHtml(summaryCols)}<tbody>${summaryRows.map((r) => renderTableRowHtml(summaryCols, r)).join('')}</tbody></table>` : ''}
        </div>`;
      document.body.appendChild(measurer);

      const fullHeaderH = measurer.querySelector('[data-measure="full-header"]')?.getBoundingClientRect().height || 0;
      const runHeaderH = measurer.querySelector('[data-measure="run-header"]')?.getBoundingClientRect().height || 0;
      const footerH = measurer.querySelector('[data-measure="footer"]')?.getBoundingClientRect().height || 0;
      const theadH = hasSummary ? measurer.querySelector('thead')?.getBoundingClientRect().height || 0 : 0;
      const trHeights = hasSummary
        ? Array.from(measurer.querySelectorAll('tbody tr')).map((tr) => Math.max(16, tr.getBoundingClientRect().height))
        : [];

      const availPage1H = Math.max(160, geometry.contentHeightPx - fullHeaderH - footerH);
      const maxImgHeightPx = Math.max(
        140,
        Math.round(availPage1H * (hasSummary ? 0.56 : 0.88) * Math.min(1.15, scale))
      );
      const imgBlockHtml = doc.imageDataUrl
        ? `<div class="sp-chart-wrap"><img class="sp-chart-img" style="max-height:${maxImgHeightPx}px;" src="${doc.imageDataUrl}" alt="历史趋势曲线" /></div>`
        : `<div class="sp-empty">暂无曲线图形快照</div>`;

      if (!hasSummary) {
        rawPagesContent.push(`<div class="sp-content">${fullHeaderHtml}${imgBlockHtml}</div>`);
      } else {
        const theadHtml = renderTableHeaderHtml(summaryCols);
        const rowsHtmlList = summaryRows.map((r) => renderTableRowHtml(summaryCols, r));
        const estImgBlockH = maxImgHeightPx + 18;
        const page1TableBudget = availPage1H - estImgBlockH - theadH;
        const laterTableBudget = Math.max(
          80,
          geometry.contentHeightPx - runHeaderH - footerH - (options.repeatTableHeader ? theadH : 0)
        );

        let pageIdx = 0;
        let usedH = 0;
        let currentRows: string[] = [];
        let page1HasTable = page1TableBudget >= (trHeights[0] || 24) + 12;

        if (!page1HasTable) {
          rawPagesContent.push(`<div class="sp-content">${fullHeaderHtml}${imgBlockHtml}</div>`);
          pageIdx = 1;
        }

        for (let i = 0; i < rowsHtmlList.length; i++) {
          const rowH = trHeights[i] || 24;
          const budget = pageIdx === 0 ? page1TableBudget : laterTableBudget;
          if (currentRows.length > 0 && usedH + rowH > budget) {
            const hdr = pageIdx === 0 ? `${fullHeaderHtml}${imgBlockHtml}` : runningHeaderHtml;
            const useThead = pageIdx === 0 || options.repeatTableHeader ? theadHtml : '';
            rawPagesContent.push(
              `<div class="sp-content">${hdr}<table class="sp-table">${useThead}<tbody>${currentRows.join('')}</tbody></table></div>`
            );
            pageIdx++;
            currentRows = [];
            usedH = 0;
          }
          currentRows.push(rowsHtmlList[i]);
          usedH += rowH;
        }
        if (currentRows.length > 0) {
          const hdr = pageIdx === 0 ? `${fullHeaderHtml}${imgBlockHtml}` : runningHeaderHtml;
          const useThead = pageIdx === 0 || options.repeatTableHeader ? theadHtml : '';
          rawPagesContent.push(
            `<div class="sp-content">${hdr}<table class="sp-table">${useThead}<tbody>${currentRows.join('')}</tbody></table></div>`
          );
        }
      }
    }
  } finally {
    if (measurer.parentNode) {
      measurer.parentNode.removeChild(measurer);
    }
  }

  if (rawPagesContent.length === 0) {
    rawPagesContent.push(`<div class="sp-content">${fullHeaderHtml}<div class="sp-empty">暂无可打印内容</div></div>`);
  }

  const totalPages = rawPagesContent.length;
  const pages: PaginatedSheetItem[] = rawPagesContent.map((bodyHtml, idx) => {
    const pageNumber = idx + 1;
    const footerHtml = makeFooterHtml(pageNumber, totalPages);
    return {
      pageNumber,
      innerHtml: `<div class="scada-print-root" style="display:flex;flex-direction:column;justify-content:space-between;height:100%;box-sizing:border-box;"><div>${bodyHtml}</div>${footerHtml}</div>`
    };
  });

  return { geometry, pages };
};

export const buildFullPrintHtmlDocument = (
  pages: PaginatedSheetItem[],
  selectedPageNumbers: number[],
  options: {
    title: string;
    paperSize: ScadaPrintPaperSize;
    landscape: boolean;
    marginPreset: ScadaPrintMarginPreset;
    scalePercent: number;
    fontSizePx: number;
  }
): string => {
  const geometry = getPaperGeometry(options.paperSize, options.landscape, options.marginPreset);
  const selectedSet = new Set(selectedPageNumbers);
  const activePages = pages.filter((p) => selectedSet.has(p.pageNumber));
  const finalPages = activePages.length > 0 ? activePages : pages.slice(0, 1);

  const sheetsHtml = finalPages
    .map((p) => `<section class="scada-print-sheet">${p.innerHtml}</section>`)
    .join('\n');

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <title>${escapeHtml(options.title || 'SCADA 打印文档')}</title>
  <style>
    @page {
      size: ${geometry.paperWidthMm}mm ${geometry.paperHeightMm}mm;
      margin: 0;
    }
    * {
      box-sizing: border-box;
    }
    html, body {
      margin: 0;
      padding: 0;
      background: #ffffff;
      -webkit-print-color-adjust: exact !important;
      print-color-adjust: exact !important;
    }
    .scada-print-sheet {
      width: ${geometry.paperWidthMm}mm;
      height: ${(geometry.paperHeightMm - 0.6).toFixed(2)}mm;
      padding: ${geometry.marginMm}mm;
      background: #ffffff;
      overflow: hidden;
      page-break-after: always;
      break-after: page;
    }
    .scada-print-sheet:last-child {
      page-break-after: auto;
      break-after: auto;
    }
    ${getBasePrintCss(options.fontSizePx, options.scalePercent)}
  </style>
</head>
<body>
  ${sheetsHtml}
</body>
</html>`;
};

export const getPreviewCssForScale = (fontSizePx: number, scalePercent: number): string => {
  return getBasePrintCss(fontSizePx, scalePercent);
};

// ============================================================================
// 打印机弹窗全局响应式状态与快速去重下发服务
// ============================================================================
export const printerModalState = reactive({
  visible: false,
  title: '打印预览与设置',
  loading: false,
  printing: false,
  statusMsg: '',
  error: '',
  printers: [] as SystemPrinterItem[],
  selectedDeviceName: '',
  // 页面排版与格式参数
  paperSize: 'A4' as ScadaPrintPaperSize,
  landscape: true,
  marginPreset: 'narrow' as ScadaPrintMarginPreset,
  scalePercent: 100,
  fontSizePx: 11,
  showHeaderFooter: true,
  repeatTableHeader: true,
  // 页数与范围控制
  pageMode: 'all' as ScadaPrintPageMode,
  maxPageCount: 1,
  pageRangeText: '1-2',
  copies: 1,
  // 预览状态
  previewZoom: 0.72,
  currentPreviewPage: 1,
  document: null as ScadaPrintDocument | null
});

let lastSelectedPrinterName = '';
let cachedPrinters: SystemPrinterItem[] = [];
let lastPrinterFetchTime = 0;
let isPrintDispatching = false;

const getElectronPrinterApi = () => {
  if (typeof window === 'undefined') return null;
  const api = (window as any).electronAPI || (window as any).electron;
  return api?.printer || null;
};

const pickDefaultPrinter = (list: SystemPrinterItem[]): string => {
  if (list.length === 0) return '';
  if (lastSelectedPrinterName && list.some((p) => p.name === lastSelectedPrinterName)) {
    return lastSelectedPrinterName;
  }
  const preferred =
    list.find((p) => p.isDefault && p.online !== false) ||
    list.find((p) => p.online !== false) ||
    list.find((p) => p.isDefault) ||
    list[0];
  return preferred?.name || '';
};

export const refreshPrinterList = async (force = true) => {
  const api = getElectronPrinterApi();
  if (!api?.list) return;

  if (!force && cachedPrinters.length > 0 && Date.now() - lastPrinterFetchTime < 15000) {
    printerModalState.printers = cachedPrinters;
    if (!printerModalState.selectedDeviceName) {
      printerModalState.selectedDeviceName = pickDefaultPrinter(cachedPrinters);
    }
    return;
  }

  // 若已有缓存，不清空当前选项，静默后台刷新以消除打开延迟
  const hasExisting = printerModalState.printers.length > 0;
  if (!hasExisting) {
    printerModalState.loading = true;
  }
  printerModalState.error = '';

  try {
    const res = await api.list();
    if (!res?.success) {
      if (!hasExisting) {
        printerModalState.printers = [];
        printerModalState.error = res?.error || '未能读取系统打印机列表';
      }
      return;
    }

    const list: SystemPrinterItem[] = Array.isArray(res.printers) ? res.printers : [];
    cachedPrinters = list;
    lastPrinterFetchTime = Date.now();
    printerModalState.printers = list;
    printerModalState.selectedDeviceName = pickDefaultPrinter(list);
  } catch (err: any) {
    if (!hasExisting) {
      printerModalState.printers = [];
      printerModalState.error = err?.message || '检索打印机失败';
    }
  } finally {
    printerModalState.loading = false;
  }
};

export const requestScadaPrint = async (options?: {
  title?: string;
  landscape?: boolean;
  paperSize?: ScadaPrintPaperSize;
  fontSizePx?: number;
  document?: ScadaPrintDocument;
}) => {
  const api = getElectronPrinterApi();

  printerModalState.title = options?.title || options?.document?.title || '打印预览与设置';
  printerModalState.landscape = options?.landscape ?? true;
  printerModalState.paperSize = options?.paperSize || 'A4';
  printerModalState.fontSizePx = options?.fontSizePx || 11;
  printerModalState.scalePercent = 100;
  printerModalState.marginPreset = 'narrow';
  printerModalState.showHeaderFooter = true;
  printerModalState.repeatTableHeader = true;
  printerModalState.pageMode = 'all';
  printerModalState.maxPageCount = 1;
  printerModalState.pageRangeText = '1-2';
  printerModalState.copies = 1;
  printerModalState.currentPreviewPage = 1;
  printerModalState.document = options?.document || null;
  printerModalState.error = '';
  printerModalState.statusMsg = '';
  printerModalState.printing = false;

  // 秒开弹窗，若有缓存立即可用
  if (cachedPrinters.length > 0) {
    printerModalState.printers = cachedPrinters;
    printerModalState.selectedDeviceName = pickDefaultPrinter(cachedPrinters);
  }

  printerModalState.visible = true;

  if (api?.list) {
    void refreshPrinterList(false);
  }
};

export const closePrinterModal = () => {
  if (printerModalState.printing) return;
  printerModalState.visible = false;
  printerModalState.error = '';
  printerModalState.statusMsg = '';
};

const printHtmlInBrowser = (htmlContent: string): Promise<void> => {
  return new Promise((resolve, reject) => {
    try {
      const iframe = document.createElement('iframe');
      iframe.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden;';
      document.body.appendChild(iframe);

      const doc = iframe.contentDocument || iframe.contentWindow?.document;
      if (!doc || !iframe.contentWindow) {
        if (iframe.parentNode) iframe.parentNode.removeChild(iframe);
        reject(new Error('浏览器打印上下文不可用'));
        return;
      }

      doc.open();
      doc.write(htmlContent);
      doc.close();

      let cleaned = false;
      const cleanup = () => {
        if (cleaned) return;
        cleaned = true;
        setTimeout(() => {
          if (iframe.parentNode) iframe.parentNode.removeChild(iframe);
        }, 300);
        resolve();
      };

      setTimeout(() => {
        try {
          iframe.contentWindow?.focus();
          iframe.contentWindow?.addEventListener('afterprint', cleanup, { once: true });
          iframe.contentWindow?.print();
          setTimeout(cleanup, 1200);
        } catch (err) {
          cleanup();
          reject(err);
        }
      }, 150);
    } catch (e) {
      reject(e);
    }
  });
};

export const confirmScadaPrint = async (
  pages: PaginatedSheetItem[],
  selectedPageNumbers: number[]
) => {
  // 严格前端同步去重锁：杜绝连点或重入导致的重复打印指令
  if (isPrintDispatching || printerModalState.printing) return;

  if (!selectedPageNumbers || selectedPageNumbers.length === 0) {
    printerModalState.error = '请检查打印页数或页码范围设置';
    return;
  }

  const api = getElectronPrinterApi();
  const htmlContent = buildFullPrintHtmlDocument(pages, selectedPageNumbers, {
    title: printerModalState.title,
    paperSize: printerModalState.paperSize,
    landscape: printerModalState.landscape,
    marginPreset: printerModalState.marginPreset,
    scalePercent: printerModalState.scalePercent,
    fontSizePx: printerModalState.fontSizePx
  });

  if (!api?.print) {
    isPrintDispatching = true;
    printerModalState.printing = true;
    printerModalState.error = '';
    try {
      await printHtmlInBrowser(htmlContent);
      printerModalState.visible = false;
    } catch (err: any) {
      printerModalState.error = err?.message || '调用浏览器打印失败';
    } finally {
      printerModalState.printing = false;
      isPrintDispatching = false;
    }
    return;
  }

  const deviceName = printerModalState.selectedDeviceName;
  if (!deviceName) {
    printerModalState.error = '请先选择一台打印机，或点击“系统打印弹窗”';
    return;
  }

  lastSelectedPrinterName = deviceName;
  isPrintDispatching = true;
  printerModalState.printing = true;
  printerModalState.error = '';
  printerModalState.statusMsg = `正在发送 ${selectedPageNumbers.length} 页打印指令...`;

  try {
    const res = await api.print({
      deviceName,
      silent: true,
      landscape: printerModalState.landscape,
      pageSize: printerModalState.paperSize,
      copies: Math.max(1, Math.min(20, Math.round(Number(printerModalState.copies) || 1))),
      printBackground: true,
      htmlContent
    });

    if (!res?.success) {
      printerModalState.statusMsg = '';
      printerModalState.error = res?.error || '打印任务下发失败，请检查打印机是否联机';
    } else {
      printerModalState.statusMsg = `已发送 ${selectedPageNumbers.length} 页至 ${deviceName}`;
      printerModalState.visible = false;
    }
  } catch (err: any) {
    printerModalState.statusMsg = '';
    printerModalState.error = err?.message || '打印调用异常';
  } finally {
    printerModalState.printing = false;
    isPrintDispatching = false;
  }
};

export const openSystemPrintDialog = async (
  pages: PaginatedSheetItem[],
  selectedPageNumbers: number[]
) => {
  if (isPrintDispatching || printerModalState.printing) return;
  if (!selectedPageNumbers || selectedPageNumbers.length === 0) {
    printerModalState.error = '请检查打印页数或页码范围设置';
    return;
  }

  const api = getElectronPrinterApi();
  const htmlContent = buildFullPrintHtmlDocument(pages, selectedPageNumbers, {
    title: printerModalState.title,
    paperSize: printerModalState.paperSize,
    landscape: printerModalState.landscape,
    marginPreset: printerModalState.marginPreset,
    scalePercent: printerModalState.scalePercent,
    fontSizePx: printerModalState.fontSizePx
  });

  isPrintDispatching = true;
  printerModalState.printing = true;
  printerModalState.error = '';

  try {
    if (api?.print) {
      const res = await api.print({
        silent: false,
        landscape: printerModalState.landscape,
        pageSize: printerModalState.paperSize,
        copies: Math.max(1, Math.min(20, Math.round(Number(printerModalState.copies) || 1))),
        printBackground: true,
        htmlContent
      });
      if (res?.success) {
        printerModalState.visible = false;
      } else if (res?.error && !res.error.includes('取消')) {
        printerModalState.error = res.error;
      }
      return;
    }
    await printHtmlInBrowser(htmlContent);
    printerModalState.visible = false;
  } catch (err: any) {
    printerModalState.error = err?.message || '打开系统打印弹窗失败';
  } finally {
    printerModalState.printing = false;
    isPrintDispatching = false;
  }
};
