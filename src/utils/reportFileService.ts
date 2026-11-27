import { isElectron } from './platform';
import type { ReportTemplateDoc } from './prsReportEngine';

export interface DiskReportDoc extends ReportTemplateDoc {
  filename?: string;
  updatedAt?: string;
}

/**
 * 客户端报表 JSON 磁盘文件存储服务 (目录固定在可执行目录同级 report/ 文件夹下，与 graph/ 同级)
 * 规则：
 * 1. 新建报表时仅保存在内存中，点击“保存”后才写入 report/<name>.json
 * 2. Electron 桌面端通过 IPC 读写本地文件系统；Web 端通过 /api/reports/* 接口读写服务器磁盘
 */
export async function loadReportsFromDisk(): Promise<{
  success: boolean;
  reports: DiskReportDoc[];
  storageDir: string;
  absolutePath?: string;
  files: string[];
  error?: string;
}> {
  if (isElectron()) {
    if (window.electronAPI?.reports?.loadAll) {
      try {
        const res = await window.electronAPI.reports.loadAll();
        if (res && res.success) {
          return {
            success: true,
            reports: Array.isArray(res.reports) ? res.reports : [],
            storageDir: res.storageDir || 'report',
            absolutePath: res.absolutePath,
            files: res.files || []
          };
        }
        return {
          success: false,
          reports: [],
          storageDir: 'report',
          files: [],
          error: res?.error || '读取磁盘报表目录失败'
        };
      } catch (err: any) {
        return {
          success: false,
          reports: [],
          storageDir: 'report',
          files: [],
          error: err?.message || '读取磁盘报表异常'
        };
      }
    }
  } else {
    try {
      const response = await fetch('/api/reports', {
        method: 'GET',
        headers: { Accept: 'application/json' }
      });
      if (response.ok) {
        const data = await response.json();
        if (data && data.success) {
          return {
            success: true,
            reports: Array.isArray(data.reports) ? data.reports : [],
            storageDir: data.storageDir || 'report',
            absolutePath: data.absolutePath,
            files: data.files || []
          };
        }
        return {
          success: false,
          reports: [],
          storageDir: 'report',
          files: [],
          error: data?.error || '服务端读取磁盘报表失败'
        };
      }
    } catch (err: any) {
      return {
        success: false,
        reports: [],
        storageDir: 'report',
        files: [],
        error: err?.message || '加载磁盘报表请求失败'
      };
    }
  }

  return {
    success: false,
    reports: [],
    storageDir: 'report',
    files: [],
    error: '未找到可用的报表存储通道'
  };
}

export async function saveReportToDisk(
  report: ReportTemplateDoc,
  oldName?: string
): Promise<{ success: boolean; filename?: string; report?: DiskReportDoc; error?: string }> {
  if (!report || !report.name || !report.name.trim()) {
    return { success: false, error: '报表名称不能为空' };
  }

  let cleanReport: ReportTemplateDoc;
  try {
    cleanReport = JSON.parse(JSON.stringify(report));
  } catch (err: any) {
    return { success: false, error: '报表数据序列化失败: ' + (err?.message || err) };
  }

  if (isElectron()) {
    if (window.electronAPI?.reports?.saveOne) {
      try {
        return await window.electronAPI.reports.saveOne({
          report: cleanReport,
          oldName: oldName ? String(oldName) : undefined
        });
      } catch (err: any) {
        return { success: false, error: err?.message || 'Electron 保存报表失败' };
      }
    }
    return { success: false, error: '未找到 Electron 报表保存接口' };
  }

  try {
    const response = await fetch('/api/reports/save-one', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ report: cleanReport, oldName })
    });
    const data = await response.json().catch(() => ({}));
    if (response.ok && data?.success) {
      return data;
    }
    return { success: false, error: data?.error || `保存失败 (${response.status})` };
  } catch (err: any) {
    return { success: false, error: err?.message || '保存报表网络请求失败' };
  }
}

export async function renameReportOnDisk(
  oldName: string,
  newName: string
): Promise<{ success: boolean; filename?: string; error?: string }> {
  if (!oldName?.trim() || !newName?.trim()) {
    return { success: false, error: '原名称与新名称均不能为空' };
  }

  if (isElectron()) {
    if (window.electronAPI?.reports?.rename) {
      try {
        return await window.electronAPI.reports.rename({
          oldName: oldName.trim(),
          newName: newName.trim()
        });
      } catch (err: any) {
        return { success: false, error: err?.message || 'Electron 重命名失败' };
      }
    }
    return { success: false, error: '未找到 Electron 重命名接口' };
  }

  try {
    const response = await fetch('/api/reports/rename', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ oldName: oldName.trim(), newName: newName.trim() })
    });
    const data = await response.json().catch(() => ({}));
    if (response.ok && data?.success) return data;
    return { success: false, error: data?.error || `重命名失败 (${response.status})` };
  } catch (err: any) {
    return { success: false, error: err?.message || '重命名请求失败' };
  }
}

export async function deleteReportFromDisk(
  reportName: string
): Promise<{ success: boolean; filename?: string; error?: string }> {
  if (!reportName?.trim()) return { success: false, error: '未指定报表名称' };

  if (isElectron()) {
    if (window.electronAPI?.reports?.deleteOne) {
      try {
        return await window.electronAPI.reports.deleteOne(reportName.trim());
      } catch (err: any) {
        return { success: false, error: err?.message || 'Electron 删除失败' };
      }
    }
    return { success: false, error: '未找到 Electron 删除接口' };
  }

  try {
    const response = await fetch(`/api/reports?name=${encodeURIComponent(reportName.trim())}`, {
      method: 'DELETE'
    });
    const data = await response.json().catch(() => ({}));
    if (response.ok && data?.success) return data;
    return { success: false, error: data?.error || `删除失败 (${response.status})` };
  } catch (err: any) {
    return { success: false, error: err?.message || '删除请求失败' };
  }
}

export async function openReportStorageDir(): Promise<boolean> {
  if (isElectron() && window.electronAPI?.reports?.openDir) {
    const res = await window.electronAPI.reports.openDir();
    return Boolean(res?.success);
  }
  return false;
}
