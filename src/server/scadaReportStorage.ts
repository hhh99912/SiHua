import fs from 'fs';
import path from 'path';
import { sanitizeScreenFilename } from './scadaScreenStorage';

/**
 * 获取可执行根目录（支持 Electron 打包环境与 Node/Vite 开发/预览环境）
 */
const getExecutableRootDir = (): string => {
  if (typeof process !== 'undefined') {
    if ((process as any).versions?.electron && (global as any).app?.isPackaged) {
      return path.dirname(process.execPath);
    }
  }
  return process.cwd();
};

/**
 * 报表 JSON 独立磁盘存储目录：与 graph 同级的 report 目录
 */
export const REPORT_DIR = path.resolve(getExecutableRootDir(), 'report');

export function sanitizeReportFilename(name: string): string {
  const s = sanitizeScreenFilename(name);
  return s === '未命名大屏' ? '未命名报表' : s;
}

/**
 * 确保 report 目录存在（不自动写入虚假或未保存的报表文件，仅在用户保存时写入）
 */
export function ensureReportDirectory(): string {
  if (!fs.existsSync(REPORT_DIR)) {
    fs.mkdirSync(REPORT_DIR, { recursive: true });
  }
  return REPORT_DIR;
}

export function validateReportJson(parsed: any, filename: string): { valid: boolean; reason?: string } {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { valid: false, reason: '文件内容不是合法的 JSON 对象' };
  }
  if (filename.startsWith('.')) {
    return { valid: false, reason: '隐藏或内部配置文件' };
  }
  if (typeof parsed.rowCount !== 'number' || typeof parsed.colCount !== 'number' || parsed.rowCount <= 0 || parsed.colCount <= 0) {
    return { valid: false, reason: '缺少有效的 rowCount / colCount 行列定义' };
  }
  if (!parsed.cells || typeof parsed.cells !== 'object' || Array.isArray(parsed.cells)) {
    return { valid: false, reason: '缺少有效的 cells 单元格字典' };
  }
  const fallbackName = filename.replace(/\.json$/i, '');
  const reportName = String(parsed.name || fallbackName).trim();
  if (!reportName) {
    return { valid: false, reason: '报表名称为空' };
  }
  return { valid: true };
}

/**
 * 从 report 目录扫描并加载所有合规报表 JSON
 */
export function loadAllReportsFromDisk(): {
  success: boolean;
  reports: any[];
  storageDir: string;
  absolutePath: string;
  count: number;
  files: string[];
  error?: string;
} {
  const dir = ensureReportDirectory();
  const reports: any[] = [];
  const files: string[] = [];

  try {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    const jsonFiles = entries
      .filter(e => e.isFile() && e.name.toLowerCase().endsWith('.json') && !e.name.startsWith('.'))
      .map(e => e.name);

    for (const filename of jsonFiles) {
      const fullPath = path.join(dir, filename);
      try {
        const raw = fs.readFileSync(fullPath, 'utf-8');
        const parsed = JSON.parse(raw);
        const check = validateReportJson(parsed, filename);
        if (!check.valid) {
          console.warn(`[ReportStorage] 跳过非合规报表文件「${filename}」: ${check.reason}`);
          continue;
        }
        const stat = fs.statSync(fullPath);
        const name = String(parsed.name || filename.replace(/\.json$/i, '')).trim();
        reports.push({
          ...parsed,
          id: parsed.id || `report_${filename.replace(/\.json$/i, '')}`,
          name,
          filename,
          updatedAt: parsed.updatedAt || stat.mtime.toISOString()
        });
        files.push(filename);
      } catch (err: any) {
        console.warn(`[ReportStorage] 解析报表文件失败「${filename}」:`, err?.message);
      }
    }

    reports.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));

    return {
      success: true,
      reports,
      storageDir: 'report',
      absolutePath: dir,
      count: reports.length,
      files
    };
  } catch (err: any) {
    console.error('[ReportStorage] 扫描 report 目录失败:', err);
    return {
      success: false,
      reports: [],
      storageDir: 'report',
      absolutePath: dir,
      count: 0,
      files: [],
      error: err?.message || '读取 report 目录失败'
    };
  }
}

/**
 * 仅在用户点击保存时将单个报表写入 report/<name>.json
 */
export function saveOneReportToDisk(
  reportDoc: any,
  oldName?: string
): { success: boolean; filename: string; filePath: string; report?: any; error?: string } {
  const dir = ensureReportDirectory();
  try {
    if (!reportDoc || typeof reportDoc !== 'object') {
      return { success: false, filename: '', filePath: '', error: '报表数据无效' };
    }
    const currentName = String(reportDoc.name || '').trim();
    if (!currentName) {
      return { success: false, filename: '', filePath: '', error: '报表名称不能为空' };
    }

    const newFilename = `${sanitizeReportFilename(currentName)}.json`;
    const newFilePath = path.join(dir, newFilename);

    if (oldName && oldName.trim() && oldName.trim() !== currentName) {
      const oldFilename = `${sanitizeReportFilename(oldName.trim())}.json`;
      const oldFilePath = path.join(dir, oldFilename);
      if (fs.existsSync(oldFilePath) && oldFilePath !== newFilePath) {
        try {
          fs.unlinkSync(oldFilePath);
        } catch {}
      }
    }

    const dataToSave = {
      ...reportDoc,
      id: reportDoc.id || `report_${Date.now()}`,
      name: currentName,
      filename: newFilename,
      updatedAt: new Date().toISOString()
    };

    fs.writeFileSync(newFilePath, JSON.stringify(dataToSave, null, 2), 'utf-8');
    return { success: true, filename: newFilename, filePath: newFilePath, report: dataToSave };
  } catch (err: any) {
    console.error('[ReportStorage] 保存报表文件失败:', err);
    return { success: false, filename: '', filePath: '', error: err?.message || '保存报表文件失败' };
  }
}

/**
 * 重命名磁盘上的报表 JSON 文件
 */
export function renameReportOnDisk(
  oldName: string,
  newName: string
): { success: boolean; filename?: string; error?: string } {
  const dir = ensureReportDirectory();
  const cleanOld = String(oldName || '').trim();
  const cleanNew = String(newName || '').trim();
  if (!cleanOld || !cleanNew) {
    return { success: false, error: '原名称与新名称均不能为空' };
  }

  const oldFilename = `${sanitizeReportFilename(cleanOld)}.json`;
  const newFilename = `${sanitizeReportFilename(cleanNew)}.json`;
  const oldPath = path.join(dir, oldFilename);
  const newPath = path.join(dir, newFilename);

  if (!fs.existsSync(oldPath)) {
    return { success: false, error: `未找到原报表文件: ${oldFilename}` };
  }
  if (oldPath !== newPath && fs.existsSync(newPath)) {
    return { success: false, error: `目标报表名称「${cleanNew}」已存在` };
  }

  try {
    const raw = fs.readFileSync(oldPath, 'utf-8');
    const parsed = JSON.parse(raw);
    parsed.name = cleanNew;
    parsed.filename = newFilename;
    parsed.updatedAt = new Date().toISOString();
    fs.writeFileSync(newPath, JSON.stringify(parsed, null, 2), 'utf-8');
    if (oldPath !== newPath && fs.existsSync(oldPath)) {
      fs.unlinkSync(oldPath);
    }
    return { success: true, filename: newFilename };
  } catch (err: any) {
    return { success: false, error: err?.message || '重命名报表失败' };
  }
}

/**
 * 删除磁盘上的报表 JSON 文件
 */
export function deleteReportFromDisk(reportName: string): { success: boolean; filename: string; error?: string } {
  const dir = ensureReportDirectory();
  const trimmed = String(reportName || '').trim();
  if (!trimmed) {
    return { success: false, filename: '', error: '未指定报表名称' };
  }
  const safeName = trimmed.toLowerCase().endsWith('.json')
    ? trimmed
    : `${sanitizeReportFilename(trimmed)}.json`;
  const filePath = path.join(dir, safeName);

  try {
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
      return { success: true, filename: safeName };
    }
    return { success: true, filename: safeName };
  } catch (err: any) {
    return { success: false, filename: safeName, error: err?.message || '删除报表文件失败' };
  }
}
