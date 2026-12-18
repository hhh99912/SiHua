import type { Plugin } from 'vite';
import http from 'http';
import https from 'https';
import {
  loadAllScreensFromDisk,
  saveOneScreenToDisk,
  renameScreenOnDisk,
  deleteScreenFromDisk,
  getStorageConfig,
  ensureAtLeastOneValidScreen,
  getIndexScreenConfig,
  setIndexScreenConfig
} from './scadaScreenStorage';
import {
  loadAllModelsFromDisk,
  saveModelToDisk,
  deleteModelFromDisk,
  ensureModelDirectory
} from './scadaModelStorage';
import {
  loadAllCellsFromDisk,
  saveCellToDisk,
  deleteCellFromDisk,
  ensureCellDirectory
} from './scadaCellStorage';
import {
  loadAllDatasetsFromDisk,
  saveDatasetToDisk,
  deleteDatasetFromDisk,
  ensureDataDirectory
} from './scadaDataStorage';
import {
  ensureCfgDirectory,
  getBaseConfig,
  saveBaseConfig
} from './scadaCfgStorage';
import {
  ensureReportDirectory,
  loadAllReportsFromDisk,
  saveOneReportToDisk,
  renameReportOnDisk,
  deleteReportFromDisk
} from './scadaReportStorage';
import {
  handleGetScadaConfig,
  handleGetScadaRealtime,
  handlePostScadaYk,
  handlePostScadaYt,
  handlePostScadaUnflash,
  handleGetScadaWarnConfig,
  handleGetScadaWarnRealtime,
  handlePostScadaWarnAck,
  handlePostScadaWarnAckAll,
  handlePostScadaWarnClear,
  handleGetScadaWarnTreeMeta,
  handlePostScadaWarnHistory,
  handleGetScadaWarnReport,
  handlePostScadaHistorySample,
  handlePostScadaAlterPointName,
  startMockAlarmGenerator
} from './scadaMockBackend';

/**
 * 辅助函数：从 http.IncomingMessage 解析 JSON 请求体
 */
function parseJsonBody(req: any): Promise<any> {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk: any) => {
      raw += chunk;
    });
    req.on('end', () => {
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch (err) {
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

/**
 * 辅助函数：发送统一的 JSON 响应
 */
function sendJson(res: any, statusCode: number, data: any) {
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(data));
}

function resolveScadaUsersEndpoint(): string {
  const defaultOrigin = 'http://127.0.0.1:36581';
  try {
    const cfg = getBaseConfig() as Record<string, any> | null;
    const raw = String(cfg?.SCADA_API_URL || cfg?.scadaApiUrl || process.env.SCADA_API_URL || '').trim();
    if (raw) {
      const normalized = raw.replace(/\/+$/, '');
      if (normalized.endsWith('/api/scada/users')) return normalized;
      if (normalized.endsWith('/api/scada')) return `${normalized}/users`;
      const u = new URL(normalized);
      return `${u.origin}/api/scada/users`;
    }
  } catch {}
  return `${defaultOrigin}/api/scada/users`;
}

function proxyGetJson(targetUrl: string, timeoutMs = 5000): Promise<{ statusCode: number; body: string }> {
  return new Promise((resolve, reject) => {
    const client = targetUrl.startsWith('https://') ? https : http;
    const req = client.get(targetUrl, { timeout: timeoutMs }, (resp) => {
      let body = '';
      resp.setEncoding('utf8');
      resp.on('data', (chunk) => {
        body += chunk;
      });
      resp.on('end', () => {
        resolve({ statusCode: resp.statusCode || 200, body });
      });
    });
    req.on('timeout', () => {
      req.destroy(new Error('Request timeout'));
    });
    req.on('error', reject);
  });
}

/**
 * SCADA 大屏 JSON 磁盘文件存储 Vite 插件
 * 目录固定在运行根目录同级 graph/ 文件夹下，配置在 cfg/ 文件夹下
 * 在开发和预览服务器提供 /api/screens/*、/api/models/*、/api/cells/* 与 /api/cfg/* 系列接口
 */
export function scadaScreensPlugin(): Plugin {
  return {
    name: 'vite-plugin-scada-screens',
    configureServer(server) {
      ensureAtLeastOneValidScreen();
      ensureModelDirectory();
      ensureCellDirectory();
      ensureDataDirectory();
      ensureCfgDirectory();
      ensureReportDirectory();
      startMockAlarmGenerator();
      registerEndpoints(server.middlewares);
    },
    configurePreviewServer(server) {
      ensureAtLeastOneValidScreen();
      ensureModelDirectory();
      ensureCellDirectory();
      ensureDataDirectory();
      ensureCfgDirectory();
      ensureReportDirectory();
      startMockAlarmGenerator();
      registerEndpoints(server.middlewares);
    }
  };
}

function registerEndpoints(middlewares: any) {
  middlewares.use(async (req: any, res: any, next: any) => {
    const url = req.url || '';

    // 拦截 /api/screens、/api/templates (/api/models)、/api/cells、/api/data、/api/cfg、/api/reports 与 /api/scada 前缀的请求
    const isScreensApi = url.startsWith('/api/screens');
    const isTemplatesApi = url.startsWith('/api/templates') || url.startsWith('/api/models');
    const isCellsApi = url.startsWith('/api/cells');
    const isDataApi = url.startsWith('/api/data') || url.startsWith('/api/datasets');
    const isScadaApi = url.startsWith('/api/scada');
    const isCfgApi = url.startsWith('/api/cfg') || url.startsWith('/api/config');
    const isReportsApi = url.startsWith('/api/reports');

    if (!isScreensApi && !isTemplatesApi && !isCellsApi && !isDataApi && !isScadaApi && !isCfgApi && !isReportsApi) {
      return next();
    }

    try {
      const parsedUrl = new URL(url, 'http://localhost');
      const pathname = parsedUrl.pathname;
      const method = (req.method || 'GET').toUpperCase();

      // ==================== SCADA 开放标准接口 (/api/scada/*) ====================
      if (isScadaApi) {
        // 0. GET /api/scada/users - 代理转发至真实 C++ SCADA HTTP 用户列表接口 (user_define)
        if (method === 'GET' && pathname === '/api/scada/users') {
          const targetUrl = resolveScadaUsersEndpoint();
          try {
            const upstream = await proxyGetJson(targetUrl, 5000);
            res.statusCode = upstream.statusCode || 200;
            res.setHeader('Content-Type', 'application/json; charset=utf-8');
            return res.end(upstream.body);
          } catch (err: any) {
            return sendJson(res, 503, {
              code: 503,
              data: [],
              total: 0,
              msg: `无法连接 SCADA 用户接口 (${targetUrl}): ${err?.message || '连接失败'}`
            });
          }
        }

        // 1. GET /api/scada/config - 全站层级模型与全量配置
        if (method === 'GET' && pathname === '/api/scada/config') {
          const pretty = parsedUrl.searchParams.get('pretty') === '1';
          const result = handleGetScadaConfig(pretty);
          return sendJson(res, 200, result);
        }

        // 2. POST /api/scada/realtime - 批量查询实时数据 (YC / YX / DD)
        if (method === 'POST' && pathname === '/api/scada/realtime') {
          const body = await parseJsonBody(req);
          const result = handleGetScadaRealtime(body);
          return sendJson(res, 200, result);
        }

        // 3. POST /api/scada/control/yk - 遥控操作 (YK)
        if (method === 'POST' && pathname === '/api/scada/control/yk') {
          const body = await parseJsonBody(req);
          const result = handlePostScadaYk(body);
          return sendJson(res, result.code || 200, result);
        }

        // 4. POST /api/scada/control/yt - 遥调操作 (YT)
        if (method === 'POST' && pathname === '/api/scada/control/yt') {
          const body = await parseJsonBody(req);
          const result = handlePostScadaYt(body);
          return sendJson(res, result.code || 200, result);
        }

        // 5. POST /api/scada/control/unflash - 变位清闪 (画面清闪 / 全部清闪)
        if (method === 'POST' && pathname === '/api/scada/control/unflash') {
          const body = await parseJsonBody(req);
          const result = handlePostScadaUnflash(body);
          return sendJson(res, result.code || 200, result);
        }

        // ==================== 告警模块 HTTP API (/api/scada/warn/*) ====================
        // 6. GET /api/scada/warn/config - 获取告警元数据与配置字典
        if (method === 'GET' && pathname === '/api/scada/warn/config') {
          const result = handleGetScadaWarnConfig();
          return sendJson(res, 200, result);
        }

        // 7. GET /api/scada/warn/realtime - 获取实时告警列表 (支持增量轮询)
        if (method === 'GET' && pathname === '/api/scada/warn/realtime') {
          const limit = parsedUrl.searchParams.get('limit');
          const after_seq = parsedUrl.searchParams.get('after_seq');
          const result = handleGetScadaWarnRealtime({ limit, after_seq });
          return sendJson(res, 200, result);
        }

        // 8. POST /api/scada/warn/ack - 单条/批量告警确认 (对位复归)
        if (method === 'POST' && pathname === '/api/scada/warn/ack') {
          const body = await parseJsonBody(req);
          const result = handlePostScadaWarnAck(body);
          return sendJson(res, 200, result);
        }

        // 9. POST /api/scada/warn/ack_all - 告警全量一键确认
        if (method === 'POST' && pathname === '/api/scada/warn/ack_all') {
          const body = await parseJsonBody(req);
          const result = handlePostScadaWarnAckAll(body);
          return sendJson(res, 200, result);
        }

        // 10. POST /api/scada/warn/clear - 实时告警清屏
        if (method === 'POST' && pathname === '/api/scada/warn/clear') {
          const result = handlePostScadaWarnClear();
          return sendJson(res, 200, result);
        }

        // 10.5 GET /api/scada/warn/tree_meta - 历史告警筛选面板元数据字典
        if (method === 'GET' && pathname === '/api/scada/warn/tree_meta') {
          const result = handleGetScadaWarnTreeMeta();
          return sendJson(res, 200, result);
        }

        // 11. POST /api/scada/warn/history - 历史告警综合检索
        if (method === 'POST' && pathname === '/api/scada/warn/history') {
          const body = await parseJsonBody(req);
          const result = handlePostScadaWarnHistory(body);
          return sendJson(res, 200, result);
        }

        // 12. GET /api/scada/warn/report - 故障智能推理与诊断分析报告
        if (method === 'GET' && pathname === '/api/scada/warn/report') {
          const key_id = parsedUrl.searchParams.get('key_id');
          const timestamp = parsedUrl.searchParams.get('timestamp');
          const result = handleGetScadaWarnReport({ key_id, timestamp });
          return sendJson(res, 200, result);
        }

        // 13. POST /api/scada/history/sample - 历史测点采样 / 曲线查询
        if (method === 'POST' && pathname === '/api/scada/history/sample') {
          const body = await parseJsonBody(req);
          const result = handlePostScadaHistorySample(body);
          return sendJson(res, result.code || 200, result);
        }

        // 14. POST /api/scada/alterPointName - 批量修改设备测点名称
        if (method === 'POST' && pathname === '/api/scada/alterPointName') {
          const body = await parseJsonBody(req);
          const result = handlePostScadaAlterPointName(body);
          return sendJson(res, result.code || 200, result);
        }

        return sendJson(res, 404, { code: 404, msg: `未找到 SCADA 接口: ${method} ${pathname}` });
      }

      // ==================== 基础与环境配置 API 路由 (存储在 cfg/ 目录) ====================
      if (isCfgApi) {
        // 1. GET /api/cfg/base 或 /api/config/base - 读取 cfg/base.json
        if (method === 'GET' && (pathname === '/api/cfg/base' || pathname === '/api/cfg/base.json' || pathname === '/api/config/base')) {
          const result = getBaseConfig();
          return sendJson(res, 200, { success: true, data: result });
        }

        // 2. POST /api/cfg/base 或 /api/config/base - 保存至 cfg/base.json
        if (method === 'POST' && (pathname === '/api/cfg/base' || pathname === '/api/config/base')) {
          const body = await parseJsonBody(req);
          const result = saveBaseConfig(body);
          return sendJson(res, 200, result);
        }

        return sendJson(res, 404, { success: false, error: `未找到配置接口: ${method} ${pathname}` });
      }

      // ==================== 自由报表 JSON API 路由 (存储在 report/ 目录，与 graph 同级) ====================
      if (isReportsApi) {
        if (method === 'GET' && (pathname === '/api/reports' || pathname === '/api/reports/' || pathname === '/api/reports/load-all')) {
          const result = loadAllReportsFromDisk();
          return sendJson(res, 200, result);
        }

        if (method === 'POST' && (pathname === '/api/reports/save-one' || pathname === '/api/reports')) {
          const body = await parseJsonBody(req);
          const reportObj = body?.report || body;
          if (!reportObj || !reportObj.name) {
            return sendJson(res, 400, { success: false, error: '报表数据及名称不能为空' });
          }
          const result = saveOneReportToDisk(reportObj, body?.oldName);
          return sendJson(res, 200, result);
        }

        if (method === 'POST' && pathname === '/api/reports/rename') {
          const body = await parseJsonBody(req);
          const result = renameReportOnDisk(body?.oldName, body?.newName);
          return sendJson(res, 200, result);
        }

        if (method === 'DELETE') {
          let nameToDelete = parsedUrl.searchParams.get('name') || '';
          if (!nameToDelete) {
            const parts = pathname.split('/');
            if (parts.length >= 4) {
              nameToDelete = decodeURIComponent(parts[3]);
            }
          }
          if (!nameToDelete) {
            return sendJson(res, 400, { success: false, error: '未指定要删除的报表名称' });
          }
          const result = deleteReportFromDisk(nameToDelete);
          return sendJson(res, 200, result);
        }

        return sendJson(res, 404, { success: false, error: `未找到报表接口: ${method} ${pathname}` });
      }

      // ==================== 数据集与点表 API 路由 (存储在 data/ 目录) ====================
      if (isDataApi) {
        // 1. GET /api/data 或 /api/datasets - 获取 data/ 目录下所有数据集 JSON
        if (method === 'GET' && (pathname === '/api/data' || pathname === '/api/data/' || pathname === '/api/datasets' || pathname === '/api/datasets/')) {
          const result = loadAllDatasetsFromDisk();
          return sendJson(res, 200, result);
        }

        // 2. POST /api/data/save 或 /api/data - 保存单个数据集至 data/<name>.json
        if (method === 'POST' && (pathname === '/api/data/save' || pathname === '/api/data' || pathname === '/api/datasets/save' || pathname === '/api/datasets')) {
          const body = await parseJsonBody(req);
          if (!body.name && !body.id) {
            return sendJson(res, 400, { success: false, error: '数据集名称或ID不能为空' });
          }
          const result = saveDatasetToDisk(body);
          return sendJson(res, 200, result);
        }

        // 3. DELETE /api/data/:name - 删除指定数据集文件
        if (method === 'DELETE') {
          let nameToDelete = parsedUrl.searchParams.get('name') || parsedUrl.searchParams.get('id') || '';
          if (!nameToDelete) {
            const parts = pathname.split('/');
            if (parts.length >= 3) {
              nameToDelete = decodeURIComponent(parts[parts.length - 1]);
            }
          }
          if (!nameToDelete) {
            return sendJson(res, 400, { success: false, error: '未指定要删除的数据集标识' });
          }
          const result = deleteDatasetFromDisk(nameToDelete);
          return sendJson(res, 200, result);
        }

        return sendJson(res, 404, { success: false, error: `未找到数据集接口: ${method} ${pathname}` });
      }

      // ==================== 自定义图元 API 路由 (存储在 cell/ 目录) ====================
      if (isCellsApi) {
        // 1. GET /api/cells - 获取 cell/ 目录下所有规范图元 JSON
        if (method === 'GET' && (pathname === '/api/cells' || pathname === '/api/cells/')) {
          const result = loadAllCellsFromDisk();
          return sendJson(res, 200, result);
        }

        // 2. POST /api/cells/save 或 /api/cells - 保存单个图元至 cell/<name>.json
        if (method === 'POST' && (pathname === '/api/cells/save' || pathname === '/api/cells')) {
          const body = await parseJsonBody(req);
          if (!body.name) {
            return sendJson(res, 400, { success: false, error: '图元名称不能为空' });
          }
          const result = saveCellToDisk(body);
          return sendJson(res, 200, result);
        }

        // 3. DELETE /api/cells/:name - 删除指定图元文件
        if (method === 'DELETE') {
          let nameToDelete = parsedUrl.searchParams.get('name') || '';
          if (!nameToDelete) {
            const parts = pathname.split('/');
            if (parts.length >= 4) {
              nameToDelete = decodeURIComponent(parts[3]);
            }
          }
          if (!nameToDelete) {
            return sendJson(res, 400, { success: false, error: '未指定要删除的图元名称' });
          }
          const result = deleteCellFromDisk(nameToDelete);
          return sendJson(res, 200, result);
        }

        return sendJson(res, 404, { success: false, error: `未找到图元接口: ${method} ${pathname}` });
      }

      // ==================== 模板 API 路由 (存储在 model/ 目录) ====================
      if (isTemplatesApi) {
        // 1. GET /api/templates 或 /api/models - 获取 model/ 目录下所有模板
        if (method === 'GET' && (pathname === '/api/templates' || pathname === '/api/templates/' || pathname === '/api/models' || pathname === '/api/models/')) {
          const result = loadAllModelsFromDisk();
          return sendJson(res, 200, result);
        }

        // 2. POST /api/templates/save 或 /api/models/save - 保存单个大屏为模板至 model/<name>.json
        if (method === 'POST' && (pathname === '/api/templates/save' || pathname === '/api/models/save' || pathname === '/api/templates' || pathname === '/api/models')) {
          const body = await parseJsonBody(req);
          if (!body.name) {
            return sendJson(res, 400, { success: false, error: '模板名称不能为空' });
          }
          const result = saveModelToDisk(body);
          return sendJson(res, 200, result);
        }

        // 3. DELETE /api/templates/:name 或 /api/models/:name - 删除指定模板文件
        if (method === 'DELETE') {
          let nameToDelete = parsedUrl.searchParams.get('name') || '';
          if (!nameToDelete) {
            const parts = pathname.split('/');
            if (parts.length >= 4) {
              nameToDelete = decodeURIComponent(parts[3]);
            }
          }
          if (!nameToDelete) {
            return sendJson(res, 400, { success: false, error: '未指定要删除的模板名称' });
          }
          const result = deleteModelFromDisk(nameToDelete);
          return sendJson(res, 200, result);
        }

        return sendJson(res, 404, { success: false, error: `未找到模板接口: ${method} ${pathname}` });
      }

      // ==================== 大屏 API 路由 (存储在 graph/ 目录) ====================
      // 1. GET /api/screens/config - 获取固定 graph 存储配置、文件合法性状态与主索引大屏
      if (method === 'GET' && pathname === '/api/screens/config') {
        const config = getStorageConfig();
        return sendJson(res, 200, { success: true, ...config });
      }

      // 2. GET /api/screens/index-screen - 获取配置的登录主索引大屏
      if (method === 'GET' && pathname === '/api/screens/index-screen') {
        const indexConfig = getIndexScreenConfig();
        return sendJson(res, 200, { success: true, ...indexConfig });
      }

      // 3. POST /api/screens/index-screen - 设置用户登录成功后的主索引大屏
      if (method === 'POST' && pathname === '/api/screens/index-screen') {
        const body = await parseJsonBody(req);
        const indexScreenName = (body.indexScreenName || '').trim();
        const indexScreenId = (body.indexScreenId || '').trim();
        if (!indexScreenName && !indexScreenId) {
          return sendJson(res, 400, { success: false, error: '大屏名称或 ID 不能为空' });
        }
        const result = setIndexScreenConfig(indexScreenName, indexScreenId);
        return sendJson(res, 200, result);
      }

      // 4. POST /api/screens/reset-presets - 确保或重置写入保底合理预设大屏
      if (method === 'POST' && pathname === '/api/screens/reset-presets') {
        const created = ensureAtLeastOneValidScreen(true);
        const data = loadAllScreensFromDisk();
        return sendJson(res, 200, { success: true, createdFiles: created, ...data });
      }

      // 5. POST /api/screens/save-one - 仅保存当前选中的这一个大屏到 graph/<name>.json
      if (method === 'POST' && pathname === '/api/screens/save-one') {
        const body = await parseJsonBody(req);
        if (!body.screen || !body.screen.name) {
          return sendJson(res, 400, { success: false, error: '大屏数据及名称不能为空' });
        }
        const result = saveOneScreenToDisk(body.screen, body.oldName);
        return sendJson(res, 200, result);
      }

      // 5.5 POST /api/screens/rename - 直接重命名 graph/<oldName>.json 到 graph/<newName>.json
      if (method === 'POST' && pathname === '/api/screens/rename') {
        const body = await parseJsonBody(req);
        const result = renameScreenOnDisk(body?.oldName, body?.newName);
        return sendJson(res, 200, result);
      }

      // 6. DELETE /api/screens/:name 或 DELETE /api/screens?name=... - 删除指定大屏文件
      if (method === 'DELETE' && url.startsWith('/api/screens')) {
        let nameToDelete = parsedUrl.searchParams.get('name') || '';
        if (!nameToDelete) {
          const parts = pathname.split('/');
          if (parts.length >= 4) {
            nameToDelete = decodeURIComponent(parts[3]);
          }
        }

        if (!nameToDelete) {
          return sendJson(res, 400, { success: false, error: '未指定要删除的大屏名称' });
        }

        const result = deleteScreenFromDisk(nameToDelete);
        return sendJson(res, 200, result);
      }

      // 7. GET /api/screens 或 /api/screens/load-all - 从 graph 目录加载所有合理的大屏 JSON 文件
      if (method === 'GET' && (pathname === '/api/screens' || pathname === '/api/screens/' || pathname === '/api/screens/load-all')) {
        const result = loadAllScreensFromDisk();
        return sendJson(res, 200, result);
      }

      // 未匹配的 /api/screens 路由
      return sendJson(res, 404, { success: false, error: `未找到接口: ${method} ${pathname}` });
    } catch (err: any) {
      console.error('[Vite SCADA Plugin] 接口处理异常:', err);
      return sendJson(res, 500, { success: false, error: err?.message || '内部服务器错误' });
    }
  });
}
