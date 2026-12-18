import { DatasetItem, ScreenComponent, ScadaDeviceItem } from '../types';
import {
  scadaFacilities,
  rawYcValues,
  rawYxValues,
  rawDdValues,
  rawYcQuality,
  rawYxQuality,
  rawDdQuality,
  scadaLiveTick,
  cachedRealtimeYc,
  cachedRealtimeYx,
  cachedRealtimeDd,
  getScadaPointLiveValue,
  getPointReactiveRef,
  getPointQualityReactiveRef,
  notifyPointChanged,
  notifyPointQualityChanged,
  scadaConfigVersion,
  isBadCommQuality,
  findScadaPointDef
} from './scadaClient';

export { scadaLiveTick, isBadCommQuality };

/**
 * Smart Component & Asset Unique Duplicate Name Generator
 */
export function generateUniqueDuplicateName(
  originalName: string,
  existingNames: string[] = [],
  fallbackBase: string = '组件'
): string {
  const cleanOriginal = (originalName || '').trim() || fallbackBase;

  let base = cleanOriginal
    .replace(/(?:[\s\-_]*[\(（]?(?:副本|copy)[\)）]?[\s\-_]*\d*)+$/gi, '')
    .trim();

  if (!base) {
    base = fallbackBase;
  }

  let separator = '_';
  let hasExistingIndex = false;
  let baseRoot = base;
  let startNumber = 1;

  const indexMatch = base.match(/^(.*?)([_#\s\-\(（])(\d+)[\)）]?$/);
  if (indexMatch && indexMatch[1] && indexMatch[3]) {
    baseRoot = indexMatch[1].trim() || base;
    separator = indexMatch[2] === '（' || indexMatch[2] === '(' ? '_' : indexMatch[2];
    hasExistingIndex = true;
    startNumber = parseInt(indexMatch[3], 10) + 1;
  }

  const existingSet = new Set(existingNames.map(n => (n || '').trim().toLowerCase()));

  let index = hasExistingIndex ? startNumber : 1;
  let candidate = `${baseRoot}${separator}${index}`;

  while (existingSet.has(candidate.toLowerCase())) {
    index++;
    candidate = `${baseRoot}${separator}${index}`;
  }

  return candidate;
}

/**
 * Direct Truncation Number Formatter (Direct Truncation without rounding)
 */
export function formatTruncatedNumber(num: number, decimals: number, trimZeros: boolean = true): string {
  if (isNaN(num) || !isFinite(num)) return '0';
  
  const clampedDecimals = Math.max(0, Math.min(6, decimals));
  
  if (clampedDecimals === 0) {
    const intVal = Math.trunc(num);
    return Object.is(intVal, -0) ? '0' : String(intVal);
  }

  const str = String(num);
  
  if (str.includes('e') || str.includes('E')) {
    const factor = Math.pow(10, clampedDecimals);
    const truncated = Math.trunc(num * factor) / factor;
    const s = String(truncated);
    if (!trimZeros) {
      const parts = s.split('.');
      const dec = (parts[1] || '').padEnd(clampedDecimals, '0');
      return `${parts[0]}.${dec}`;
    }
    return s;
  }

  const dotIndex = str.indexOf('.');
  if (dotIndex === -1) {
    if (trimZeros) {
      return str;
    }
    return `${str}.${'0'.repeat(clampedDecimals)}`;
  }

  const intPart = str.slice(0, dotIndex);
  const rawDecPart = str.slice(dotIndex + 1, dotIndex + 1 + clampedDecimals);

  if (trimZeros) {
    const trimmedDec = rawDecPart.replace(/0+$/, '');
    return trimmedDec.length > 0 ? `${intPart}.${trimmedDec}` : intPart;
  } else {
    const paddedDec = rawDecPart.padEnd(clampedDecimals, '0');
    return `${intPart}.${paddedDec}`;
  }
}

/**
 * Strict Numeric Sanitizer & Parser
 */
export function parseStrictNumber(val: any, fallback = 0): number {
  if (val === null || val === undefined) return fallback;
  if (typeof val === 'number') {
    return isNaN(val) ? fallback : val;
  }
  if (typeof val === 'boolean') {
    return val ? 1 : 0;
  }
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (!trimmed) return fallback;
    const parsedDirect = Number(trimmed);
    if (!isNaN(parsedDirect)) return parsedDirect;

    const sanitized = trimmed.replace(/[^0-9.-]/g, '');
    if (!sanitized || sanitized === '-' || sanitized === '.') return fallback;
    const parsed = parseFloat(sanitized);
    return isNaN(parsed) ? fallback : parsed;
  }
  return fallback;
}

/**
 * Global High-Performance SCADA Point Hash Cache (O(1) Direct Lookup)
 */
const globalPointIndex = new Map<string, any>();
const missingPointKeys = new Set<string>();
let lastIndexedDatasetsRef: DatasetItem[] | null = null;
let lastIndexedTimestamp = 0;

/**
 * Universal ultra-fast SCADA point key parser.
 * Handles all point key variations accurately without regex false-matches on device IDs:
 * - "7000001_YC_62000001" -> pointId: 62000001, category: 'yc'
 * - "7000001_YX_61000001" -> pointId: 61000001, category: 'yx'
 * - "DEV-101_YC_1" -> pointId: 1, category: 'yc'
 * - "DEV-101_YX_2" -> pointId: 2, category: 'yx'
 * - "$bind(7000001_YC_62000001)" -> pointId: 62000001, category: 'yc'
 * - "{{7000001_YC_62000001}}" -> pointId: 62000001, category: 'yc'
 * - "62000001" -> pointId: 62000001, category: 'none'
 */
export function parseScadaPointKey(keyOrId: any): {
  pointId: number;
  category: 'yc' | 'yx' | 'dd' | 'yt' | 'none';
  rawKey: string;
} {
  if (keyOrId === null || keyOrId === undefined) {
    return { pointId: -1, category: 'none', rawKey: '' };
  }
  if (typeof keyOrId === 'number') {
    return { pointId: keyOrId, category: 'none', rawKey: String(keyOrId) };
  }

  let str = String(keyOrId).trim();
  if (str.charCodeAt(0) === 36 /* '$' */ && str.startsWith('$bind(') && str.endsWith(')')) {
    str = str.slice(6, -1).trim();
  } else if (str.charCodeAt(0) === 123 /* '{' */ && str.startsWith('{{') && str.endsWith('}}')) {
    str = str.slice(2, -2).trim();
  }

  const ycMatch = str.match(/(?:^|_)YC_(\d+)/i);
  if (ycMatch && ycMatch[1]) {
    return { pointId: parseInt(ycMatch[1], 10), category: 'yc', rawKey: str };
  }
  const yxMatch = str.match(/(?:^|_)YX_(\d+)/i);
  if (yxMatch && yxMatch[1]) {
    return { pointId: parseInt(yxMatch[1], 10), category: 'yx', rawKey: str };
  }
  const ddMatch = str.match(/(?:^|_)DD_(\d+)/i);
  if (ddMatch && ddMatch[1]) {
    return { pointId: parseInt(ddMatch[1], 10), category: 'dd', rawKey: str };
  }
  const ytMatch = str.match(/(?:^|_)YT_(\d+)/i);
  if (ytMatch && ytMatch[1]) {
    return { pointId: parseInt(ytMatch[1], 10), category: 'yt', rawKey: str };
  }

  if (/^\d+$/.test(str)) {
    return { pointId: parseInt(str, 10), category: 'none', rawKey: str };
  }

  const tailMatch = str.match(/_(\d+)$/);
  if (tailMatch && tailMatch[1]) {
    return { pointId: parseInt(tailMatch[1], 10), category: 'none', rawKey: str };
  }

  return { pointId: -1, category: 'none', rawKey: str };
}

/**
 * Indexes datasets into a flat O(1) point map and populates raw memory maps
 */
export function syncDatasetFastIndex(datasets?: DatasetItem[]) {
  if (datasets && datasets === lastIndexedDatasetsRef && Date.now() - lastIndexedTimestamp < 400) {
    return;
  }

  if (datasets && datasets.length > 0) {
    missingPointKeys.clear();
    lastIndexedDatasetsRef = datasets;
    lastIndexedTimestamp = Date.now();

    for (let i = 0; i < datasets.length; i++) {
      const ds = datasets[i];
      if (!ds) continue;
      
      if (ds.data) {
        const dataKeys = Object.keys(ds.data);
        for (let k = 0; k < dataKeys.length; k++) {
          const key = dataKeys[k];
          const val = ds.data[key];
          globalPointIndex.set(key, val);
          const parsed = parseScadaPointKey(key);
          if (parsed.pointId > 0 && typeof val === 'number') {
            if (parsed.category === 'yx') {
              rawYxValues.set(parsed.pointId, val);
            } else {
              rawYcValues.set(parsed.pointId, val);
            }
          }
        }
      }

      if (Array.isArray(ds.devices)) {
        for (let d = 0; d < ds.devices.length; d++) {
          const dev = ds.devices[d];
          const devId = dev.deviceId;

          if (dev.telemetries) {
            for (let p = 0; p < dev.telemetries.length; p++) {
              const pt = dev.telemetries[p];
              const ptId = Number(pt.pointId);
              const numVal = Number(pt.value) || 0;
              globalPointIndex.set(`${devId}_YC_${pt.pointId}`, numVal);
              globalPointIndex.set(String(pt.pointId), numVal);
              if (!isNaN(ptId) && ptId > 0) {
                rawYcValues.set(ptId, numVal);
                notifyPointChanged(ptId, numVal);
                // 工业标准：仅当点表明确携带 status 或当前尚未采集到品质时才初始化，避免覆盖实时轮询得到的真实通讯品质
                if ((pt as any).status !== undefined) {
                  const quality = Number((pt as any).status);
                  rawYcQuality.set(ptId, quality);
                  notifyPointQualityChanged(ptId, quality);
                } else if (!rawYcQuality.has(ptId)) {
                  rawYcQuality.set(ptId, 0);
                  notifyPointQualityChanged(ptId, 0);
                }
              }
            }
          }
          if (dev.teleSignals) {
            for (let p = 0; p < dev.teleSignals.length; p++) {
              const pt = dev.teleSignals[p];
              const ptId = Number(pt.pointId);
              const numVal = Number(pt.value) || 0;
              globalPointIndex.set(`${devId}_YX_${pt.pointId}`, numVal);
              globalPointIndex.set(String(pt.pointId), numVal);
              if (!isNaN(ptId) && ptId > 0) {
                rawYxValues.set(ptId, numVal);
                notifyPointChanged(ptId, numVal);
                if ((pt as any).status !== undefined) {
                  const quality = Number((pt as any).status);
                  rawYxQuality.set(ptId, quality);
                  notifyPointQualityChanged(ptId, quality);
                } else if (!rawYxQuality.has(ptId)) {
                  rawYxQuality.set(ptId, 0);
                  notifyPointQualityChanged(ptId, 0);
                }
              }
            }
          }
          if (dev.energies) {
            for (let p = 0; p < dev.energies.length; p++) {
              const pt = dev.energies[p];
              const ptId = Number(pt.pointId);
              const numVal = Number(pt.value) || 0;
              globalPointIndex.set(`${devId}_DD_${pt.pointId}`, numVal);
              if (!isNaN(ptId) && ptId > 0) {
                rawDdValues.set(ptId, numVal);
                notifyPointChanged(ptId, numVal);
                if ((pt as any).status !== undefined) {
                  const quality = Number((pt as any).status);
                  rawDdQuality.set(ptId, quality);
                  notifyPointQualityChanged(ptId, quality);
                } else if (!rawDdQuality.has(ptId)) {
                  rawDdQuality.set(ptId, 0);
                  notifyPointQualityChanged(ptId, 0);
                }
              }
            }
          }
          if (dev.teleRegulations) {
            for (let p = 0; p < dev.teleRegulations.length; p++) {
              const pt = dev.teleRegulations[p];
              globalPointIndex.set(`${devId}_YT_${pt.pointId}`, pt.value);
            }
          }
        }
      }
    }
  }
}

/**
 * Resolves a telemetry/tele-signal/energy value from bound dataset or point key.
 */
export function resolveDataPointValue(
  datasets: DatasetItem[] | undefined,
  datasetId: string | undefined,
  keyOrExpr: string | undefined,
  fallbackVal: any = undefined
): any {
  if (keyOrExpr === null || keyOrExpr === undefined || keyOrExpr === '') {
    return fallbackVal;
  }

  const parsed = parseScadaPointKey(keyOrExpr);
  const cleanKey = parsed.rawKey;

  // 1. Fast direct integer lookup in raw memory maps (<10ns)
  if (parsed.pointId > 0) {
    if (parsed.category === 'yc') {
      const v = rawYcValues.get(parsed.pointId);
      if (v !== undefined) return v;
    } else if (parsed.category === 'yx') {
      const v = rawYxValues.get(parsed.pointId);
      if (v !== undefined) return v;
    } else if (parsed.category === 'dd') {
      const v = rawDdValues.get(parsed.pointId);
      if (v !== undefined) return v;
    } else {
      if (rawDdValues.has(parsed.pointId)) {
        return rawDdValues.get(parsed.pointId);
      }
      if (rawYcValues.has(parsed.pointId)) {
        return rawYcValues.get(parsed.pointId);
      }
      if (rawYxValues.has(parsed.pointId)) {
        return rawYxValues.get(parsed.pointId);
      }
    }
  }

  // 2. Fast O(1) hash map lookup & negative miss cache (prevents O(devices*points) scans on foreign point IDs)
  if (cleanKey && globalPointIndex.has(cleanKey)) {
    return globalPointIndex.get(cleanKey);
  }
  const missCacheKey = datasetId ? `${datasetId}::${cleanKey}` : cleanKey;
  if (cleanKey && missingPointKeys.has(missCacheKey)) {
    return fallbackVal;
  }

  // 3. Search in datasets
  if (datasets && datasets.length > 0) {
    const primaryDs = datasetId ? datasets.find(d => d.id === datasetId || String(d.id).includes(datasetId)) : datasets[0];
    const searchOrder = primaryDs ? [primaryDs, ...datasets.filter(d => d !== primaryDs)] : datasets;

    for (let i = 0; i < searchOrder.length; i++) {
      const ds = searchOrder[i];
      if (!ds) continue;

      if (ds.data && ds.data[cleanKey] !== undefined) {
        globalPointIndex.set(cleanKey, ds.data[cleanKey]);
        return ds.data[cleanKey];
      }

      if (Array.isArray(ds.devices)) {
        for (let d = 0; d < ds.devices.length; d++) {
          const dev = ds.devices[d];
          const devId = dev.deviceId;

          if (dev.telemetries) {
            for (let p = 0; p < dev.telemetries.length; p++) {
              const yc = dev.telemetries[p];
              if (
                cleanKey === `${devId}_YC_${yc.pointId}` ||
                cleanKey === String(yc.pointId) ||
                (parsed.pointId > 0 && yc.pointId === parsed.pointId)
              ) {
                globalPointIndex.set(cleanKey, yc.value);
                return yc.value;
              }
            }
          }

          if (dev.teleSignals) {
            for (let p = 0; p < dev.teleSignals.length; p++) {
              const yx = dev.teleSignals[p];
              if (
                cleanKey === `${devId}_YX_${yx.pointId}` ||
                cleanKey === String(yx.pointId) ||
                (parsed.pointId > 0 && yx.pointId === parsed.pointId)
              ) {
                globalPointIndex.set(cleanKey, yx.value);
                return yx.value;
              }
            }
          }

          if (dev.energies) {
            for (let p = 0; p < dev.energies.length; p++) {
              const dd = dev.energies[p];
              if (
                cleanKey === `${devId}_DD_${dd.pointId}` ||
                cleanKey === String(dd.pointId) ||
                (parsed.pointId > 0 && dd.pointId === parsed.pointId)
              ) {
                globalPointIndex.set(cleanKey, dd.value);
                return dd.value;
              }
            }
          }
        }
      }
    }
  }

  if (cleanKey && datasets && datasets.length > 0) {
    if (missingPointKeys.size > 10000) {
      missingPointKeys.clear();
    }
    missingPointKeys.add(missCacheKey);
  }

  return fallbackVal;
}

/**
 * Updates a point in datasets
 */
export function updateScadaPointTelemetry(
  datasets: DatasetItem[] | undefined,
  datasetId: string | undefined,
  pointKey: string,
  newValue: any
): boolean {
  if (!datasets || !pointKey) return false;
  let updated = false;

  const parsed = parseScadaPointKey(pointKey);
  if (parsed.pointId > 0) {
    const numVal = Number(newValue) || 0;
    if (parsed.category === 'yx') {
      rawYxValues.set(parsed.pointId, numVal);
    } else {
      rawYcValues.set(parsed.pointId, numVal);
    }
  }

  globalPointIndex.set(pointKey, newValue);
  missingPointKeys.delete(pointKey);
  if (datasetId) missingPointKeys.delete(`${datasetId}::${pointKey}`);

  datasets.forEach(ds => {
    if (!datasetId || ds.id === datasetId) {
      if (ds.data && ds.data[pointKey] !== undefined) {
        ds.data[pointKey] = newValue;
        updated = true;
      }
      if (Array.isArray(ds.devices)) {
        ds.devices.forEach(dev => {
          (dev.telemetries || []).forEach(yc => {
            if (String(yc.pointId) === pointKey || `${dev.deviceId}_YC_${yc.pointId}` === pointKey) {
              yc.value = newValue;
              updated = true;
            }
          });
          (dev.teleSignals || []).forEach(yx => {
            if (String(yx.pointId) === pointKey || `${dev.deviceId}_YX_${yx.pointId}` === pointKey) {
              yx.value = newValue;
              yx.statusText = newValue === 1 ? '合闸 (1)' : (newValue === 2 ? '故障 (2)' : '分闸 (0)');
              updated = true;
            }
          });
        });
      }
    }
  });

  return updated;
}

/**
 * Evaluates safe dynamic math/status expressions
 */
export function evaluateDynamicExpression(
  expression: string,
  datasets: DatasetItem[] | undefined,
  datasetId?: string,
  fallbackVal: any = undefined
): any {
  if (!expression || typeof expression !== 'string') return fallbackVal;

  const trimmed = expression.trim();
  if (trimmed.startsWith('$bind(') && trimmed.endsWith(')')) {
    const key = trimmed.slice(6, -1).trim();
    return resolveDataPointValue(datasets, datasetId, key, fallbackVal);
  }

  if (trimmed.startsWith('{{') && trimmed.endsWith('}}')) {
    const key = trimmed.slice(2, -2).trim();
    return resolveDataPointValue(datasets, datasetId, key, fallbackVal);
  }

  return resolveDataPointValue(datasets, datasetId, trimmed, fallbackVal);
}

/**
 * Resolves a dynamic object with property bindings
 */
export function resolveDynamicObjectValues(
  baseObject: any,
  bindings: Record<string, string> | undefined,
  datasets: DatasetItem[] | undefined,
  datasetId?: string
): any {
  if (!baseObject || typeof baseObject !== 'object') {
    return baseObject;
  }

  const result = Array.isArray(baseObject) ? [...baseObject] : { ...baseObject };

  if (bindings && typeof bindings === 'object') {
    Object.keys(bindings).forEach(propPath => {
      const bindingExpr = bindings[propPath];
      if (bindingExpr) {
        const resolvedVal = evaluateDynamicExpression(bindingExpr, datasets, datasetId, undefined);
        if (resolvedVal !== undefined) {
          result[propPath] = resolvedVal;
        }
      }
    });
  }

  return result;
}

/**
/**
 * 解析组件最终用于“画面数值/状态实时显示与局部订阅”的有效测点 ID。
 * 关键修复：对于绑定了 遥调(YT) 或 遥控(YK) 的图元，mapping.pointId 存的是控制通道号(yt_id/yk_id)，
 * 实时库不会下发 yt_id/yk_id，而是下发其关联的返校遥测(targetVerificationPointId / targetYcPointId)或返校遥信！
 * 若直接用 mapping.pointId 查 rawYcValues 或订阅 getPointReactiveRef，会导致遥调下值后画面数值永不刷新。
 */
export function resolveComponentDisplayPointId(
  component: ScreenComponent | undefined,
  candidateKeys: any[] = []
): { pointId: number; channelType: 'yc' | 'yx' | 'dd' | 'unknown' } {
  if (!component) return { pointId: -1, channelType: 'unknown' };

  const mapping: any = component.data?.mapping || {};
  const bindings: any = component.data?.bindings || {};
  const action: any = component.data?.action;
  const pCat = String(mapping.pointCategory || '').toLowerCase();

  const isYt =
    pCat === 'teleregulation' ||
    pCat === 'yt' ||
    Boolean(mapping.yt_id || mapping.ytPointId) ||
    action?.type === 'tele-regulation';

  const isYk =
    pCat === 'telecontrol' ||
    pCat === 'yk' ||
    Boolean(mapping.yk_id || mapping.ykPointId) ||
    action?.type === 'tele-control';

  // 1. 遥调 (YT) 图元优先映射到其关联反馈遥测 (YC) 点号
  if (isYt) {
    const explicitYc =
      mapping.targetVerificationPointId ||
      mapping.targetYcPointId ||
      action?.targetVerificationPointId ||
      action?.targetPointId;
    if (explicitYc !== undefined && explicitYc !== null && explicitYc !== '') {
      const parsedExplicit = parseScadaPointKey(explicitYc);
      if (parsedExplicit.pointId > 0) {
        return { pointId: parsedExplicit.pointId, channelType: 'yc' };
      }
    }

    const bindValKey = bindings.value || mapping.valueKey;
    if (bindValKey !== undefined && bindValKey !== null && bindValKey !== '') {
      const parsedVal = parseScadaPointKey(bindValKey);
      if (parsedVal.pointId > 0 && parsedVal.category !== 'yt') {
        return { pointId: parsedVal.pointId, channelType: 'yc' };
      }
    }

    const ytIdRaw = mapping.pointId ?? mapping.yt_id ?? mapping.ytPointId ?? action?.yt_id ?? action?.pointId;
    const parsedYt = parseScadaPointKey(ytIdRaw);
    if (parsedYt.pointId > 0) {
      const def = findScadaPointDef(parsedYt.pointId);
      const fbId = Number(def.point?.targetVerificationPointId || def.point?.targetYcPointId);
      if (!isNaN(fbId) && fbId > 0) {
        return { pointId: fbId, channelType: 'yc' };
      }
    }
  }

  // 2. 遥控 (YK) 图元优先映射到其关联反馈遥信 (YX) 点号
  if (isYk) {
    const explicitYx =
      mapping.targetVerificationPointId ||
      mapping.targetYxPointId ||
      action?.targetVerificationPointId ||
      action?.targetPointId;
    if (explicitYx !== undefined && explicitYx !== null && explicitYx !== '') {
      const parsedExplicit = parseScadaPointKey(explicitYx);
      if (parsedExplicit.pointId > 0) {
        return { pointId: parsedExplicit.pointId, channelType: 'yx' };
      }
    }

    const bindStateKey = bindings.state || mapping.stateKey || mapping.statusKey;
    if (bindStateKey !== undefined && bindStateKey !== null && bindStateKey !== '') {
      const parsedState = parseScadaPointKey(bindStateKey);
      if (parsedState.pointId > 0) {
        return { pointId: parsedState.pointId, channelType: 'yx' };
      }
    }

    const ykIdRaw = mapping.pointId ?? mapping.yk_id ?? mapping.ykPointId ?? action?.yk_id ?? action?.pointId;
    const parsedYk = parseScadaPointKey(ykIdRaw);
    if (parsedYk.pointId > 0) {
      const def = findScadaPointDef(parsedYk.pointId);
      const fbId = Number(def.point?.targetVerificationPointId || def.point?.targetYxPointId);
      if (!isNaN(fbId) && fbId > 0) {
        return { pointId: fbId, channelType: 'yx' };
      }
    }
  }

  // 3. 常规测点解析：先看显式绑定表达式，再看 pointId；若查表发现是 YT/YK，则自动重定向到返校点
  const keys = [
    bindings.value,
    mapping.valueKey,
    bindings.state,
    mapping.stateKey,
    mapping.statusKey,
    mapping.yc_id,
    mapping.dd_id,
    mapping.yx_id,
    mapping.pointId,
    component.customProps?.pointId,
    ...candidateKeys
  ];

  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    if (k !== undefined && k !== null && k !== '') {
      const parsed = parseScadaPointKey(k);
      if (parsed.pointId > 0) {
        const def = findScadaPointDef(parsed.pointId);
        if (def.category === 'yt') {
          const fbId = Number(def.point?.targetVerificationPointId || def.point?.targetYcPointId);
          if (!isNaN(fbId) && fbId > 0) return { pointId: fbId, channelType: 'yc' };
        }
        if (def.category === 'yk') {
          const fbId = Number(def.point?.targetVerificationPointId || def.point?.targetYxPointId);
          if (!isNaN(fbId) && fbId > 0) return { pointId: fbId, channelType: 'yx' };
        }
        const ch =
          parsed.category === 'yc' || def.category === 'yc'
            ? 'yc'
            : (parsed.category === 'yx' || def.category === 'yx'
              ? 'yx'
              : (parsed.category === 'dd' || def.category === 'dd' ? 'dd' : 'unknown'));
        return { pointId: parsed.pointId, channelType: ch };
      }
    }
  }

  return { pointId: -1, channelType: 'unknown' };
}

/**
 * 400+ 测点精准局部响应式订阅解析器 (极速硬件低载核心)
 * 无论传入纯数字 ID (62000001)、设备复合键 (7000001_YC_62000001)、遥调返校点还是绑定表达式，
 * 均能精准剥离提取出真正实时下发的测点 ID，订阅独立的轻量响应式触发器。
 * 彻底杜绝回退到全局脉冲 scadaLiveTick 引发全图 400+ 图元同时重绘！
 */
export function subscribeComponentPointReactive(component: ScreenComponent, candidateKeys: any[] = []): void {
  // 订阅配置版本号，确保 /api/scada/config 异步加载完成后能自动重新解析 YT->YC / YK->YX 返校绑定
  const _cfgVer = scadaConfigVersion.value;
  const subscribed = new Set<number>();

  // 1. 优先订阅实际显示/返校测点 ID（解决遥调 YT 图元只订阅到 ytId 而不响应反馈 YC 更新的问题）
  const effective = resolveComponentDisplayPointId(component, candidateKeys);
  if (effective.pointId > 0) {
    subscribed.add(effective.pointId);
    const _ = getPointReactiveRef(effective.pointId).value;
  }

  // 2. 同时补充订阅显式候选键中解析出的其它非控制实测点（例如同时绑定了 value 与 state）
  const keys = [
    component?.data?.bindings?.value,
    component?.data?.mapping?.valueKey,
    component?.data?.bindings?.state,
    component?.data?.mapping?.stateKey,
    component?.data?.mapping?.pointId,
    ...candidateKeys
  ];

  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    if (k !== undefined && k !== null && k !== '') {
      const parsed = parseScadaPointKey(k);
      if (parsed.pointId > 0 && !subscribed.has(parsed.pointId)) {
        const def = findScadaPointDef(parsed.pointId);
        if (def.category === 'yt' || def.category === 'yk') {
          const fbId = Number(def.point?.targetVerificationPointId || def.point?.targetYcPointId || def.point?.targetYxPointId);
          if (!isNaN(fbId) && fbId > 0 && !subscribed.has(fbId)) {
            subscribed.add(fbId);
            const _ = getPointReactiveRef(fbId).value;
          }
        } else {
          subscribed.add(parsed.pointId);
          const _ = getPointReactiveRef(parsed.pointId).value;
        }
      }
    }
  }
  // 核心优化：未绑定测点的图元属于纯静态文本/线条/装饰框，绝不挂载全局 scadaLiveTick！
  // 彻底消除变电站任一测点波动导致全图数百个静态图元每秒被动重复 diff 与重绘。
}

/**
 * Comprehensive Component Live Value Resolver
 */
export function getComponentLiveValue(
  component: ScreenComponent,
  datasets?: DatasetItem[],
  subscribeLive = false
): any {
  if (subscribeLive) {
    subscribeComponentPointReactive(component);
  }
  if (!component) return { value: 0, state: 0, unit: '', label: '', quality: 0 };

  const dataConfig = component.data;
  const mapping: any = dataConfig?.mapping || {};
  const bindings: any = dataConfig?.bindings || {};
  const datasetId = dataConfig?.datasetId;

  const effective = resolveComponentDisplayPointId(component);
  const pCat = String(mapping.pointCategory || '').toLowerCase();
  const isYtLike = pCat === 'teleregulation' || pCat === 'yt' || Boolean(mapping.yt_id || mapping.ytPointId);
  const isYkLike = pCat === 'telecontrol' || pCat === 'yk' || Boolean(mapping.yk_id || mapping.ykPointId);

  const valueKey =
    bindings.value ||
    mapping.valueKey ||
    ((pCat === 'telemetry' || pCat === 'yc' || pCat === 'energy' || pCat === 'dd')
      ? mapping.pointId
      : (isYtLike && effective.pointId > 0 ? String(effective.pointId) : undefined));
  const stateKey =
    bindings.state ||
    mapping.stateKey ||
    ((pCat === 'telesignal' || pCat === 'yx')
      ? mapping.pointId
      : (isYkLike && effective.pointId > 0 ? String(effective.pointId) : undefined));
  const unit = mapping.unit || component.customProps?.unit || '';
  const label = mapping.pointName || mapping.deviceName || component.name || '';

  let value: any = undefined;
  let state: any = undefined;

  // 1. Direct fast check using effective display point ID (handles YT->YC, YK->YX, YC, YX, DD)
  if (effective.pointId > 0) {
    if (effective.channelType === 'yx') {
      if (rawYxValues.has(effective.pointId)) {
        state = rawYxValues.get(effective.pointId);
      }
    } else {
      if (effective.channelType === 'dd' && rawDdValues.has(effective.pointId)) {
        value = rawDdValues.get(effective.pointId);
      } else if (rawYcValues.has(effective.pointId)) {
        value = rawYcValues.get(effective.pointId);
      } else if (rawDdValues.has(effective.pointId)) {
        value = rawDdValues.get(effective.pointId);
      }
      if (rawYxValues.has(effective.pointId)) {
        state = rawYxValues.get(effective.pointId);
      }
    }
  }

  // 2. Direct fallback check on mapping.pointId if not yet resolved
  if (value === undefined && state === undefined && mapping.pointId !== undefined && mapping.pointId !== null && mapping.pointId !== '') {
    const pid = Number(mapping.pointId);
    if (!isNaN(pid) && pid > 0) {
      if (rawYcValues.has(pid)) {
        value = rawYcValues.get(pid);
      } else if (rawDdValues.has(pid)) {
        value = rawDdValues.get(pid);
      }
      if (rawYxValues.has(pid)) {
        state = rawYxValues.get(pid);
      }
    }
  }

  if (value === undefined && valueKey !== undefined && valueKey !== null && valueKey !== '') {
    value = resolveDataPointValue(datasets, datasetId, String(valueKey), undefined);
  }
  if (state === undefined && stateKey !== undefined && stateKey !== null && stateKey !== '') {
    state = resolveDataPointValue(datasets, datasetId, String(stateKey), undefined);
  }

  if (value === undefined && component.customProps?.value !== undefined) {
    value = component.customProps.value;
  }
  if (state === undefined && component.customProps?.state !== undefined) {
    state = component.customProps.state;
  }

  if (value === undefined && state === undefined && dataConfig?.staticData !== undefined) {
    if (typeof dataConfig.staticData === 'object' && dataConfig.staticData !== null) {
      value = dataConfig.staticData.value;
      state = dataConfig.staticData.state;
    } else {
      value = dataConfig.staticData;
    }
  }

  if (value === undefined) value = 0;
  if (state === undefined) state = value;

  const isChart = ['chart-radar', 'gauge-dashboard', 'chart-realtime-curve', 'chart-realtime-bar'].includes(component.type);
  if (!isChart) {
    const hasBinding = !!(valueKey || stateKey || effective.pointId > 0);
    const floatVal = typeof value === 'number' ? (isNaN(value) ? 0 : value) : (parseFloat(String(value)) || 0);
    const numState = typeof state === 'number' ? (isNaN(state) ? 0 : state) : (parseFloat(String(state)) || 0);
    const quality = hasBinding ? 1 : 0;
    return {
      value: stateKey && !valueKey ? numState : floatVal,
      state: numState,
      unit,
      label,
      quality
    };
  }

  return {
    value,
    state,
    unit,
    label
  };
}

/**
 * Alias for getComponentLiveValue
 */
export const resolveComponentDynamicData = getComponentLiveValue;

/**
 * 获取组件对应遥测/电度/遥调反馈测点的通讯质量状态 (0: 正常, 1: 无效, 2: 坏数据, 3: 封锁, 4: 工况退出)
 * 当 subscribeLive 为 true 时，建立针对该测点品质的轻量 Vue 响应式订阅，确保通讯恢复后立即恢复正常颜色、质量变差时及时变灰
 */
export function getComponentPointQuality(component: ScreenComponent, subscribeLive = false): number {
  if (subscribeLive) {
    const _cfgVer = scadaConfigVersion.value;
  }

  const readQualityById = (ptId: number, channelType?: 'yc' | 'yx' | 'dd' | 'unknown'): number | undefined => {
    if (subscribeLive && ptId > 0) {
      const _q = getPointQualityReactiveRef(ptId).value;
    }
    if (channelType === 'yx') {
      if (rawYxQuality.has(ptId)) return rawYxQuality.get(ptId)!;
      const yxItem = cachedRealtimeYx.get(ptId);
      if (yxItem && yxItem.status !== undefined) return yxItem.status;
      return undefined;
    }
    if (channelType === 'dd') {
      if (rawDdQuality.has(ptId)) return rawDdQuality.get(ptId)!;
      const ddItem = cachedRealtimeDd.get(ptId);
      if (ddItem && ddItem.status !== undefined) return ddItem.status;
    }
    if (rawYcQuality.has(ptId)) {
      return rawYcQuality.get(ptId)!;
    }
    if (rawDdQuality.has(ptId)) {
      return rawDdQuality.get(ptId)!;
    }
    const ycItem = cachedRealtimeYc.get(ptId);
    if (ycItem && ycItem.status !== undefined) return ycItem.status;
    const ddItem = cachedRealtimeDd.get(ptId);
    if (ddItem && ddItem.status !== undefined) return ddItem.status;
    return undefined;
  };

  const effective = resolveComponentDisplayPointId(component);
  if (effective.pointId > 0) {
    const q = readQualityById(effective.pointId, effective.channelType);
    if (q !== undefined) return q;
    return 0;
  }

  const mapping: any = component.data?.mapping || {};
  const valKey = component.data?.bindings?.value ||
                 mapping.valueKey ||
                 mapping.pointId ||
                 mapping.yc_id ||
                 mapping.dd_id ||
                 component.customProps?.pointId;
  if (!valKey) return 0;

  const parsed = parseScadaPointKey(valKey);
  if (parsed.pointId > 0) {
    const q = readQualityById(parsed.pointId, parsed.category === 'yc' || parsed.category === 'dd' || parsed.category === 'yx' ? parsed.category : undefined);
    if (q !== undefined) return q;
  }
  return 0;
}

/**
 * Ultra-Fast Direct Numeric Extractor for Numeric Components
 * Guarantees direct O(1) integer lookup in raw memory with seamless fallback to dataset lookup.
 * 支持普通遥测(YC)、电度(DD)、以及绑定了反馈遥测的遥调(YT)测点同频实时刷新。
 */
export function getComponentLiveNumericValue(
  component: ScreenComponent,
  datasets?: DatasetItem[],
  fallback = 0,
  subscribeLive = false
): number {
  if (subscribeLive) {
    subscribeComponentPointReactive(component);
  }
  if (!component) return fallback;

  // 1. If static override mode is explicitly set
  if (component.data?.useStatic === true) {
    if (component.data.staticData !== undefined) {
      if (typeof component.data.staticData === 'object' && component.data.staticData !== null) {
        return parseStrictNumber(component.data.staticData.value ?? component.data.staticData.state, fallback);
      }
      return parseStrictNumber(component.data.staticData, fallback);
    }
    if (component.customProps?.value !== undefined) {
      return parseStrictNumber(component.customProps.value, fallback);
    }
  }

  // 2. Fast path A0: Resolve effective live display point ID (automatically maps YT -> targetVerificationYC, YK -> targetVerificationYX)
  const effective = resolveComponentDisplayPointId(component);
  if (effective.pointId > 0) {
    if (effective.channelType === 'dd' && rawDdValues.has(effective.pointId)) {
      return rawDdValues.get(effective.pointId)!;
    }
    if (effective.channelType === 'yx' && rawYxValues.has(effective.pointId)) {
      return rawYxValues.get(effective.pointId)!;
    }
    if (rawYcValues.has(effective.pointId)) {
      return rawYcValues.get(effective.pointId)!;
    }
    if (rawDdValues.has(effective.pointId)) {
      return rawDdValues.get(effective.pointId)!;
    }
    if (rawYxValues.has(effective.pointId)) {
      return rawYxValues.get(effective.pointId)!;
    }
  }

  // 3. Check for dynamic data bindings / mapping keys
  const mapping: any = component.data?.mapping || {};
  const valKey = component.data?.bindings?.value ||
                 mapping.valueKey ||
                 (effective.pointId > 0 ? String(effective.pointId) : undefined) ||
                 mapping.pointId ||
                 component.data?.bindings?.state ||
                 mapping.stateKey;
  const datasetId = component.data?.datasetId;

  if (valKey !== undefined && valKey !== null && valKey !== '') {
    // Fast path A: if numeric pointId is stored directly in mapping
    if (mapping.pointId !== undefined && mapping.pointId !== null && mapping.pointId !== '') {
      const pid = Number(mapping.pointId);
      if (!isNaN(pid) && pid > 0) {
        if (rawYcValues.has(pid)) {
          return rawYcValues.get(pid)!;
        }
        if (rawDdValues.has(pid)) {
          return rawDdValues.get(pid)!;
        }
        if (rawYxValues.has(pid)) {
          return rawYxValues.get(pid)!;
        }
      }
    }

    // Fast path B: resolve via resolveDataPointValue (if effective YC ID resolved, check it first)
    if (effective.pointId > 0) {
      const resolvedEffective = resolveDataPointValue(datasets, datasetId, String(effective.pointId), undefined);
      if (resolvedEffective !== undefined && resolvedEffective !== null) {
        return parseStrictNumber(resolvedEffective, fallback);
      }
    }

    const resolved = resolveDataPointValue(datasets, datasetId, String(valKey), undefined);
    if (resolved !== undefined && resolved !== null) {
      return parseStrictNumber(resolved, fallback);
    }
  }

  // 4. Fallback: staticData / customProps / component.data.value
  if (component.data?.staticData !== undefined && component.data?.staticData !== null) {
    if (typeof component.data.staticData === 'object') {
      if (component.data.staticData.value !== undefined) {
        return parseStrictNumber(component.data.staticData.value, fallback);
      }
      if (component.data.staticData.state !== undefined) {
        return parseStrictNumber(component.data.staticData.state, fallback);
      }
    } else {
      return parseStrictNumber(component.data.staticData, fallback);
    }
  }

  if (component.customProps?.value !== undefined) {
    return parseStrictNumber(component.customProps.value, fallback);
  }

  if ((component.data as any)?.value !== undefined) {
    return parseStrictNumber((component.data as any).value, fallback);
  }

  return fallback;
}

/**
 * Resolves device tele-signal (YX) state with strict numeric enum conversion
 */
export function resolveTeleSignalState(
  datasets: DatasetItem[] | undefined,
  datasetId: string | undefined,
  stateKey: string | undefined,
  defaultVal: number | string = 0,
  component?: ScreenComponent,
  subscribeLive = false
): {
  numericValue: number;
  statusText: string;
  isClosed: boolean;
  isOpen: boolean;
  isFault: boolean;
  isTest: boolean;
  isWorking: boolean;
  color: string;
} {
  if (subscribeLive) {
    subscribeComponentPointReactive(component, [stateKey]);
  }
  let num: number | undefined = undefined;

  const effective = component ? resolveComponentDisplayPointId(component, [stateKey]) : { pointId: -1, channelType: 'unknown' as const };
  const effStateKey = stateKey ||
                      component?.data?.bindings?.state ||
                      component?.data?.mapping?.stateKey ||
                      (effective.pointId > 0 ? String(effective.pointId) : undefined) ||
                      component?.data?.mapping?.pointId ||
                      component?.data?.bindings?.value ||
                      component?.data?.mapping?.valueKey;
  const effDatasetId = datasetId || component?.data?.datasetId;

  // 1. Direct check via effective display pointId (maps YK -> verification YX automatically)
  if (effective.pointId > 0) {
    if (rawYxValues.has(effective.pointId)) {
      num = rawYxValues.get(effective.pointId);
    } else if (rawYcValues.has(effective.pointId)) {
      num = rawYcValues.get(effective.pointId);
    }
  }

  // 1.1 Direct pointId check from component mapping
  if (num === undefined && component?.data?.mapping?.pointId !== undefined && component?.data?.mapping?.pointId !== null && component.data.mapping.pointId !== '') {
    const pid = Number(component.data.mapping.pointId);
    if (!isNaN(pid) && pid > 0) {
      if (rawYxValues.has(pid)) {
        num = rawYxValues.get(pid);
      } else if (rawYcValues.has(pid)) {
        num = rawYcValues.get(pid);
      }
    }
  }

  // 2. Resolve through resolveDataPointValue if not yet resolved
  if (num === undefined && effStateKey) {
    const raw = resolveDataPointValue(datasets, effDatasetId, String(effStateKey), undefined);
    if (raw !== undefined && raw !== null) {
      if (typeof raw === 'number') {
        num = isNaN(raw) ? 0 : raw;
      } else if (typeof raw === 'boolean') {
        num = raw ? 1 : 0;
      } else if (typeof raw === 'string') {
        const parsed = parseInt(raw, 10);
        if (!isNaN(parsed)) {
          num = parsed;
        } else {
          const lower = raw.toLowerCase();
          if (lower.includes('合') || lower.includes('close') || lower.includes('run') || lower === 'on') num = 1;
          else if (lower.includes('分') || lower.includes('open') || lower.includes('stop') || lower === 'off') num = 0;
          else if (lower.includes('障') || lower.includes('fault') || lower.includes('trip') || lower.includes('err')) num = 2;
          else if (lower.includes('试') || lower.includes('test')) num = 3;
          else if (lower.includes('工') || lower.includes('work')) num = 4;
        }
      }
    }
  }

  // 3. Fallback to customProps / staticData / defaultVal
  if (num === undefined) {
    const fallbackRaw = component?.customProps?.state ??
                        component?.customProps?.value ??
                        component?.data?.staticData?.state ??
                        component?.data?.staticData?.value ??
                        defaultVal;
    if (typeof fallbackRaw === 'number') {
      num = isNaN(fallbackRaw) ? 0 : fallbackRaw;
    } else if (typeof fallbackRaw === 'boolean') {
      num = fallbackRaw ? 1 : 0;
    } else {
      const parsed = parseInt(String(fallbackRaw), 10);
      num = isNaN(parsed) ? 0 : parsed;
    }
  }

  let statusText = `状态 (${num})`;
  const isClosed = num === 1;
  const isOpen = num === 0;
  const isFault = num === 2;
  const isTest = num === 3;
  const isWorking = num === 4 || num === 1;

  let color = '#10b981'; // Green for normal/open/0 state
  if (isClosed || isWorking) {
    color = '#ef4444'; // Red for energized/closed/1 state
  } else if (isFault) {
    color = '#f59e0b'; // Amber for fault/alarm
  } else if (isTest) {
    color = '#3b82f6'; // Blue for test position
  }

  if (num === 0) statusText = '分闸 (0)';
  else if (num === 1) statusText = '合闸 (1)';
  else if (num === 2) statusText = '故障 (2)';
  else if (num === 3) statusText = '试验位 (3)';
  else if (num === 4) statusText = '工作位 (4)';

  return {
    numericValue: num,
    statusText,
    isClosed,
    isOpen,
    isFault,
    isTest,
    isWorking,
    color
  };
}
