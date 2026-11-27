import * as XLSX from 'xlsx';
import type { ScadaDeviceNode } from '../types';
import type { ScadaAlterPointItem } from './scadaClient';

export type PointCategoryKey = 'yc' | 'yx' | 'dd' | 'yk' | 'yt';

export interface CategoryPointsPayload {
  yc: ScadaAlterPointItem[];
  yx: ScadaAlterPointItem[];
  dd: ScadaAlterPointItem[];
  yk: ScadaAlterPointItem[];
  yt: ScadaAlterPointItem[];
}

export interface ParsedExcelPointDiff {
  category: PointCategoryKey;
  categoryLabel: string;
  id: number;
  oldName: string;
  newName: string;
}

export interface ParseDeviceExcelResult {
  updates: CategoryPointsPayload;
  diffs: ParsedExcelPointDiff[];
  parsedCount: number;
  matchedCount: number;
  changedCount: number;
  unchangedCount: number;
  unmatchedCount: number;
  unmatchedIds: number[];
}

const CATEGORY_DEFS: Array<{
  key: PointCategoryKey;
  label: string;
  sheetAliases: string[];
}> = [
  { key: 'yc', label: '遥测', sheetAliases: ['遥测', 'yc'] },
  { key: 'yx', label: '遥信', sheetAliases: ['遥信', 'yx'] },
  { key: 'dd', label: '电度', sheetAliases: ['电度', 'dd', '电度量'] },
  { key: 'yk', label: '遥控', sheetAliases: ['遥控', 'yk'] },
  { key: 'yt', label: '遥调', sheetAliases: ['遥调', 'yt'] }
];

function sanitizeFilenamePart(raw: string): string {
  return String(raw || 'device')
    .replace(/[\\/:*?"<>|]/g, '_')
    .replace(/\s+/g, ' ')
    .trim() || 'device';
}

function getDevicePointsByCategory(dev: ScadaDeviceNode, cat: PointCategoryKey): Array<{ id: number; name: string }> {
  const raw =
    cat === 'yc' ? (dev.yc_list || dev.yc_points || []) :
    cat === 'yx' ? (dev.yx_list || dev.yx_points || []) :
    cat === 'dd' ? (dev.dd_list || dev.dd_points || []) :
    cat === 'yk' ? (dev.yk_list || dev.yk_points || []) :
    (dev.yt_list || dev.yt_points || []);
  return raw
    .map(p => ({ id: Number(p.id), name: String(p.name ?? '') }))
    .sort((a, b) => a.id - b.id);
}

/**
 * 导出单个设备的测点名称 Excel：
 * 单个 Sheet 内包含 遥测、遥信、电度、遥控、遥调 5 个类别，每个类别占两列（ID、名称）
 */
export function exportDevicePointsToExcel(options: {
  facName?: string;
  bayName?: string;
  device: ScadaDeviceNode;
}): { filename: string; totalPoints: number } {
  const { facName, device } = options;

  const yc = getDevicePointsByCategory(device, 'yc');
  const yx = getDevicePointsByCategory(device, 'yx');
  const dd = getDevicePointsByCategory(device, 'dd');
  const yk = getDevicePointsByCategory(device, 'yk');
  const yt = getDevicePointsByCategory(device, 'yt');

  const maxRows = Math.max(yc.length, yx.length, dd.length, yk.length, yt.length, 1);

  const aoa: any[][] = [
    ['遥测', '', '遥信', '', '电度', '', '遥控', '', '遥调', ''],
    ['ID', '名称', 'ID', '名称', 'ID', '名称', 'ID', '名称', 'ID', '名称']
  ];

  for (let i = 0; i < maxRows; i++) {
    aoa.push([
      yc[i] ? yc[i].id : '',
      yc[i] ? yc[i].name : '',
      yx[i] ? yx[i].id : '',
      yx[i] ? yx[i].name : '',
      dd[i] ? dd[i].id : '',
      dd[i] ? dd[i].name : '',
      yk[i] ? yk[i].id : '',
      yk[i] ? yk[i].name : '',
      yt[i] ? yt[i].id : '',
      yt[i] ? yt[i].name : ''
    ]);
  }

  const ws = XLSX.utils.aoa_to_sheet(aoa);
  ws['!merges'] = [
    { s: { r: 0, c: 0 }, e: { r: 0, c: 1 } },
    { s: { r: 0, c: 2 }, e: { r: 0, c: 3 } },
    { s: { r: 0, c: 4 }, e: { r: 0, c: 5 } },
    { s: { r: 0, c: 6 }, e: { r: 0, c: 7 } },
    { s: { r: 0, c: 8 }, e: { r: 0, c: 9 } }
  ];
  ws['!cols'] = [
    { wch: 14 }, { wch: 28 },
    { wch: 14 }, { wch: 28 },
    { wch: 14 }, { wch: 28 },
    { wch: 14 }, { wch: 28 },
    { wch: 14 }, { wch: 28 }
  ];

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, '测点名称');

  const wbArray = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
  const blob = new Blob([wbArray], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  });

  const devNamePart = sanitizeFilenamePart(device.dev_name || device.name || String(device.dev_id));
  const facNamePart = facName ? `${sanitizeFilenamePart(facName)}_` : '';
  const filename = `${facNamePart}${devNamePart}_测点名称.xlsx`;

  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);

  return {
    filename,
    totalPoints: yc.length + yx.length + dd.length + yk.length + yt.length
  };
}

function normalizeCellText(val: any): string {
  return String(val ?? '').trim();
}

function parsePointId(raw: any): number | null {
  if (raw === undefined || raw === null || raw === '') return null;
  if (typeof raw === 'number') {
    return Number.isFinite(raw) && raw > 0 ? Math.trunc(raw) : null;
  }
  const str = String(raw).trim();
  if (!str || !/^\d+(\.0+)?$/.test(str)) return null;
  const num = Number(str);
  return Number.isFinite(num) && num > 0 ? Math.trunc(num) : null;
}

function detectCategoryKey(text: string): PointCategoryKey | null {
  const lower = text.trim().toLowerCase();
  if (!lower) return null;
  for (const def of CATEGORY_DEFS) {
    if (def.sheetAliases.some(alias => lower === alias || lower.includes(alias))) {
      return def.key;
    }
  }
  return null;
}

function isIdHeader(text: string): boolean {
  const lower = text.trim().toLowerCase();
  return lower === 'id' || lower.endsWith('id') || lower.includes('编号') || lower.includes('测点id');
}

function isNameHeader(text: string): boolean {
  const lower = text.trim().toLowerCase();
  return lower === 'name' || lower.includes('名称') || lower.includes('name');
}

function parseSinglePairedSheet(rows: any[][]): Record<PointCategoryKey, Map<number, string>> | null {
  const result: Record<PointCategoryKey, Map<number, string>> = {
    yc: new Map(),
    yx: new Map(),
    dd: new Map(),
    yk: new Map(),
    yt: new Map()
  };

  if (!rows || rows.length === 0) return null;

  // 模式 1：两行表头（第 r 行为分类名：遥测/遥信/电度/遥控/遥调，第 r+1 行为 ID / 名称）
  for (let r = 0; r < Math.min(rows.length - 1, 5); r++) {
    const groupRow = rows[r] || [];
    const subRow = rows[r + 1] || [];
    const pairs: Array<{ cat: PointCategoryKey; idCol: number; nameCol: number }> = [];

    for (let c = 0; c < groupRow.length; c++) {
      const cat = detectCategoryKey(normalizeCellText(groupRow[c]));
      if (!cat) continue;
      if (pairs.some(p => p.cat === cat)) continue;

      const sub0 = normalizeCellText(subRow[c]);
      const sub1 = normalizeCellText(subRow[c + 1]);
      if (isIdHeader(sub0) && isNameHeader(sub1)) {
        pairs.push({ cat, idCol: c, nameCol: c + 1 });
      } else if (isNameHeader(sub0) && isIdHeader(sub1)) {
        pairs.push({ cat, idCol: c + 1, nameCol: c });
      } else if (!sub0 && !sub1) {
        pairs.push({ cat, idCol: c, nameCol: c + 1 });
      } else {
        pairs.push({ cat, idCol: c, nameCol: c + 1 });
      }
    }

    if (pairs.length >= 1) {
      for (let i = r + 2; i < rows.length; i++) {
        const row = rows[i] || [];
        for (const pair of pairs) {
          const id = parsePointId(row[pair.idCol]);
          const name = normalizeCellText(row[pair.nameCol]);
          if (id !== null && name) {
            result[pair.cat].set(id, name);
          }
        }
      }
      return result;
    }
  }

  // 模式 2：单行组合表头（如 遥测ID、遥测名称、遥信ID、遥信名称...）
  for (let r = 0; r < Math.min(rows.length, 5); r++) {
    const headerRow = rows[r] || [];
    const colMap: Partial<Record<PointCategoryKey, { idCol?: number; nameCol?: number }>> = {};
    let hitCount = 0;

    for (let c = 0; c < headerRow.length; c++) {
      const text = normalizeCellText(headerRow[c]);
      const cat = detectCategoryKey(text);
      if (!cat) continue;
      if (!colMap[cat]) colMap[cat] = {};
      if (isIdHeader(text)) {
        colMap[cat]!.idCol = c;
        hitCount++;
      } else if (isNameHeader(text)) {
        colMap[cat]!.nameCol = c;
        hitCount++;
      }
    }

    const validPairs: Array<{ cat: PointCategoryKey; idCol: number; nameCol: number }> = [];
    for (const def of CATEGORY_DEFS) {
      const entry = colMap[def.key];
      if (entry && entry.idCol !== undefined && entry.nameCol !== undefined) {
        validPairs.push({ cat: def.key, idCol: entry.idCol, nameCol: entry.nameCol });
      }
    }

    if (hitCount >= 2 && validPairs.length >= 1) {
      for (let i = r + 1; i < rows.length; i++) {
        const row = rows[i] || [];
        for (const pair of validPairs) {
          const id = parsePointId(row[pair.idCol]);
          const name = normalizeCellText(row[pair.nameCol]);
          if (id !== null && name) {
            result[pair.cat].set(id, name);
          }
        }
      }
      return result;
    }
  }

  // 模式 3：首行直接为 5 对 [ID, 名称]（按 遥测/遥信/电度/遥控/遥调 固定顺序）
  const row0 = rows[0] || [];
  let pairHeaderMatches = 0;
  for (let idx = 0; idx < 5; idx++) {
    const hId = normalizeCellText(row0[idx * 2]);
    const hName = normalizeCellText(row0[idx * 2 + 1]);
    if (isIdHeader(hId) && isNameHeader(hName)) {
      pairHeaderMatches++;
    }
  }
  if (pairHeaderMatches >= 3) {
    const order: PointCategoryKey[] = ['yc', 'yx', 'dd', 'yk', 'yt'];
    for (let i = 1; i < rows.length; i++) {
      const row = rows[i] || [];
      for (let idx = 0; idx < order.length; idx++) {
        const id = parsePointId(row[idx * 2]);
        const name = normalizeCellText(row[idx * 2 + 1]);
        if (id !== null && name) {
          result[order[idx]].set(id, name);
        }
      }
    }
    return result;
  }

  return null;
}

function parseCategorySheet(rows: any[][]): Map<number, string> {
  const map = new Map<number, string>();
  if (!rows || rows.length === 0) return map;

  let idCol = 0;
  let nameCol = 1;
  let dataStartRow = 0;

  for (let r = 0; r < Math.min(rows.length, 3); r++) {
    const row = rows[r] || [];
    let foundId = -1;
    let foundName = -1;
    for (let c = 0; c < row.length; c++) {
      const txt = normalizeCellText(row[c]);
      if (foundId < 0 && isIdHeader(txt)) foundId = c;
      else if (foundName < 0 && isNameHeader(txt)) foundName = c;
    }
    if (foundId >= 0 && foundName >= 0) {
      idCol = foundId;
      nameCol = foundName;
      dataStartRow = r + 1;
      break;
    }
  }

  for (let i = dataStartRow; i < rows.length; i++) {
    const row = rows[i] || [];
    const id = parsePointId(row[idCol]);
    const name = normalizeCellText(row[nameCol]);
    if (id !== null && name) {
      map.set(id, name);
    }
  }

  return map;
}

/**
 * 解析上传的设备测点 Excel 文件，并严格按当前设备的同 ID 进行比对匹配
 */
export async function parseDevicePointsFromExcel(
  file: File,
  device: ScadaDeviceNode
): Promise<ParseDeviceExcelResult> {
  const buffer = await file.arrayBuffer();
  const wb = XLSX.read(buffer, { type: 'array' });

  const parsedMap: Record<PointCategoryKey, Map<number, string>> = {
    yc: new Map(),
    yx: new Map(),
    dd: new Map(),
    yk: new Map(),
    yt: new Map()
  };

  let parsedAnySheet = false;

  // 优先检查是否按 遥测/遥信/电度/遥控/遥调 分 Sheet
  for (const sheetName of wb.SheetNames) {
    const sheetCat = detectCategoryKey(sheetName);
    if (sheetCat) {
      const ws = wb.Sheets[sheetName];
      const rows = XLSX.utils.sheet_to_json<any[]>(ws, { header: 1, defval: '' });
      const sheetEntries = parseCategorySheet(rows);
      sheetEntries.forEach((name, id) => {
        parsedMap[sheetCat].set(id, name);
      });
      if (sheetEntries.size > 0) {
        parsedAnySheet = true;
      }
    }
  }

  // 若未按分 Sheet 命名，则解析首张（或各张）多分类并排 Sheet
  if (!parsedAnySheet) {
    for (const sheetName of wb.SheetNames) {
      const ws = wb.Sheets[sheetName];
      const rows = XLSX.utils.sheet_to_json<any[]>(ws, { header: 1, defval: '' });
      const paired = parseSinglePairedSheet(rows);
      if (paired) {
        for (const def of CATEGORY_DEFS) {
          paired[def.key].forEach((name, id) => {
            parsedMap[def.key].set(id, name);
          });
        }
        parsedAnySheet = true;
        break;
      }
    }
  }

  // 构建当前设备已有测点映射 (同类别同 ID)
  const existingMap: Record<PointCategoryKey, Map<number, string>> = {
    yc: new Map(getDevicePointsByCategory(device, 'yc').map(p => [p.id, p.name])),
    yx: new Map(getDevicePointsByCategory(device, 'yx').map(p => [p.id, p.name])),
    dd: new Map(getDevicePointsByCategory(device, 'dd').map(p => [p.id, p.name])),
    yk: new Map(getDevicePointsByCategory(device, 'yk').map(p => [p.id, p.name])),
    yt: new Map(getDevicePointsByCategory(device, 'yt').map(p => [p.id, p.name]))
  };

  const updates: CategoryPointsPayload = {
    yc: [],
    yx: [],
    dd: [],
    yk: [],
    yt: []
  };
  const diffs: ParsedExcelPointDiff[] = [];
  const unmatchedIds: number[] = [];

  let parsedCount = 0;
  let matchedCount = 0;
  let changedCount = 0;
  let unchangedCount = 0;
  let unmatchedCount = 0;

  for (const def of CATEGORY_DEFS) {
    const importedEntries = Array.from(parsedMap[def.key].entries()).sort(([idA], [idB]) => idA - idB);
    const currentEntries = existingMap[def.key];

    importedEntries.forEach(([id, newName]) => {
      parsedCount++;
      if (!currentEntries.has(id)) {
        unmatchedCount++;
        if (unmatchedIds.length < 20) unmatchedIds.push(id);
        return;
      }

      matchedCount++;
      const oldName = currentEntries.get(id) ?? '';
      if (newName !== oldName) {
        changedCount++;
        updates[def.key].push({ id, name: newName });
        diffs.push({
          category: def.key,
          categoryLabel: def.label,
          id,
          oldName,
          newName
        });
      } else {
        unchangedCount++;
      }
    });
  }

  return {
    updates,
    diffs,
    parsedCount,
    matchedCount,
    changedCount,
    unchangedCount,
    unmatchedCount,
    unmatchedIds
  };
}
