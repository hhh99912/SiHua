import { ref, shallowRef } from 'vue';
import {
  fetchScadaWarnConfig,
  fetchScadaWarnRealtime,
  globalUnconfirmedAlarmCount,
  ScadaRealtimeWarnItem,
  SCADA_ALARM_BROADCAST_CHANNEL,
  markExternalAlarmHeartbeat
} from './scadaClient';

// ============================================================================
// 南瑞 (NARI) / 深瑞 SCADA 工业级实时告警环形缓存与低功耗自适应轮询引擎
// ============================================================================

export const realtimeAlarms = shallowRef<ScadaRealtimeWarnItem[]>([]);
export const realtimeLastSeqId = ref<number>(0);
export const realtimeKnownSeqIds = new Set<number>();
export const realtimeIsPaused = ref<boolean>(false);
export const realtimeSoundEnabled = ref<boolean>(false);
// 凝思工控机默认容量 1000 条
export const realtimeMaxCapacity = ref<number>(1000);
// 工业级推荐默认轮询刷新率：1000ms (1.0秒)
export const realtimePollIntervalMs = ref<number>(1000);
export const realtimeIsLoading = ref<boolean>(false);

let pollTimer: ReturnType<typeof setInterval> | null = null;
let isPollingActive = false;
let isBackgroundStarted = false;
let gcCheckCounter = 0;
let onNewAlarmsHook: (() => void) | null = null;

const windowInstanceId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
let alarmChannel: BroadcastChannel | null = null;

function ensureAlarmBroadcastChannel(): BroadcastChannel | null {
  if (alarmChannel) return alarmChannel;
  if (typeof BroadcastChannel === 'undefined') return null;
  try {
    alarmChannel = new BroadcastChannel(SCADA_ALARM_BROADCAST_CHANNEL);
    alarmChannel.onmessage = (event) => {
      const msg = event.data;
      if (!msg || msg.sourceId === windowInstanceId) return;
      if (msg.type === 'alarm-ack') {
        const ids = Array.isArray(msg.seqIds) ? msg.seqIds : undefined;
        applyLocalAlarmAck(ids, { broadcast: false });
      } else if (msg.type === 'alarm-sync-state') {
        markExternalAlarmHeartbeat(msg.unconfirmedCount, msg.latestSeqId);
      }
    };
  } catch {
    alarmChannel = null;
  }
  return alarmChannel;
}

function broadcastAlarmSyncState(): void {
  const ch = ensureAlarmBroadcastChannel();
  if (!ch) return;
  try {
    ch.postMessage({
      type: 'alarm-sync-state',
      sourceId: windowInstanceId,
      unconfirmedCount: globalUnconfirmedAlarmCount.value,
      latestSeqId: realtimeLastSeqId.value,
      timestamp: Date.now()
    });
  } catch {}
}

export function setOnNewAlarmsHook(cb: (() => void) | null) {
  onNewAlarmsHook = cb;
}

// 声音蜂鸣提醒试听
export function playAlarmBeepSound() {
  try {
    const ctx = new (window.AudioContext || (window as any).webkitAudioContext)();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(880, ctx.currentTime);
    gain.gain.setValueAtTime(0.15, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.35);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.35);
  } catch {}
}

function isTeleControlOrOperationAlarm(item: ScadaRealtimeWarnItem): boolean {
  return (
    item.type === 8 ||
    item.type === 9 ||
    item.type_name === '遥控' ||
    item.type_name === '遥调' ||
    item.type_name === '人工操作' ||
    (Array.isArray(item.tabs) && (item.tabs.includes('遥控') || item.tabs.includes('遥调') || item.tabs.includes('人工操作')))
  );
}

// 规范化后端条目 (Object.freeze 彻底杜绝深层 Proxy 产生的巨量堆分配与 GC 暂停)
export function normalizeRealtimeAlarmItem(item: ScadaRealtimeWarnItem): ScadaRealtimeWarnItem {
  const levelName =
    item.level_name ||
    (item.level === 3
      ? '事故信息'
      : item.level === 2
        ? '告警信息'
        : item.level === 1
          ? '提示信息'
          : '操作记录');
  const levelColor =
    item.level_color ||
    (item.level === 3
      ? '#FF0000'
      : item.level === 2
        ? '#E6A23C'
        : item.level === 1
          ? '#67C23A'
          : '#00FFFF');
  const typeName =
    item.type_name ||
    (item.type === 28
      ? '保护动作'
      : item.type === 10
        ? '事件SOE'
        : item.type === 1
          ? '遥信变位'
          : item.type === 2
            ? '遥测越限'
            : item.type === 3
              ? '厂站工况'
              : item.type === 4
                ? '结点工况'
                : item.type === 8
                  ? '遥控'
                  : item.type === 9
                    ? '遥调'
                    : '系统');

  const isTeleControl =
    typeName === '遥控' ||
    typeName === '遥调' ||
    item.type === 8 ||
    item.type === 9 ||
    (typeof item.content === 'string' && (item.content.includes('遥控') || item.content.includes('遥调')));

  const rawTabs =
    Array.isArray(item.tabs) && item.tabs.length > 0
      ? [...item.tabs]
      : [
          '时序信息',
          ...(levelName === '提示信息' || item.level === 1 ? ['提示信息'] : []),
          ...(levelName === '告警信息' || item.level === 2 ? ['告警信息'] : []),
          ...(levelName === '事故信息' || item.level === 3 ? ['事故信息'] : []),
          ...(typeName === '遥信变位' || item.type === 1 ? ['遥信变位'] : []),
          ...(typeName === '遥测越限' || item.type === 2 ? ['遥测越限'] : []),
          ...(typeName === '厂站工况' || item.type === 3 ? ['厂站工况'] : []),
          ...(typeName === '结点工况' || item.type === 4 ? ['结点工况'] : []),
          ...(isTeleControl ? ['遥控'] : []),
          ...(typeName === '人工操作' ? ['人工操作'] : []),
          ...(item.is_examine === true ? ['检修信息'] : []),
          ...(item.is_revert === false && item.is_examine === false ? ['未复归信息'] : [])
        ];

  if (isTeleControl && !rawTabs.includes('遥控')) {
    rawTabs.push('遥控');
  }

  const fullText = item.full_text || `${levelName}  ${item.time}  ${item.content || ''}`;

  return Object.freeze({
    ...item,
    level_name: levelName,
    level_color: levelColor,
    type_name: typeName,
    tabs: Object.freeze(rawTabs) as string[],
    full_text: fullText,
    is_examine: Boolean(item.is_examine),
    fac_name: item.fac_name || '苏州晟高',
    bay_name: item.bay_name || '苏州晟高一体柜',
    dev_name: item.dev_name || '6',
    key_name: item.key_name || (item.key_id ? `KEY_${item.key_id}` : '开关位置'),
    val_desc: item.val_desc || (item.val === 1 ? '合' : '分'),
    status_desc: item.status_desc || item.val_desc || (item.val === 1 ? '合' : '分'),
    confirm: Number(item.confirm) === 1 ? 1 : 0,
    confirm_desc: Number(item.confirm) === 1 ? '已确认' : (item.confirm_desc || '未确认')
  }) as unknown as ScadaRealtimeWarnItem;
}

let lastLocalAckAt = 0;

/**
 * 在本地环形缓存中不可变地更新告警确认状态 (因为告警条目经过 Object.freeze 冻结，禁止原地修改属性)
 * @param seqIds 若传入则仅更新指定的 seq_id 集合；若不传则将所有未确认记录置为已确认
 */
export function applyLocalAlarmAck(
  seqIds?: Set<number> | number[],
  options?: { broadcast?: boolean }
): number {
  lastLocalAckAt = Date.now();
  const idSet = seqIds ? (seqIds instanceof Set ? seqIds : new Set(seqIds)) : null;
  const list = realtimeAlarms.value;
  let updatedCount = 0;

  const next = list.map((item) => {
    const shouldAck = idSet ? idSet.has(item.seq_id) : item.confirm === 0;
    if (shouldAck && (item.confirm !== 1 || item.confirm_desc !== '已确认')) {
      updatedCount++;
      return Object.freeze({
        ...item,
        confirm: 1,
        confirm_desc: '已确认'
      }) as unknown as ScadaRealtimeWarnItem;
    }
    return item;
  });

  if (updatedCount > 0) {
    realtimeAlarms.value = next;
  }
  syncGlobalUnconfirmedCount();

  if (options?.broadcast !== false) {
    const ch = ensureAlarmBroadcastChannel();
    if (ch) {
      try {
        ch.postMessage({
          type: 'alarm-ack',
          sourceId: windowInstanceId,
          seqIds: idSet ? Array.from(idSet) : null,
          timestamp: Date.now()
        });
      } catch {}
    }
    broadcastAlarmSyncState();
  }
  return updatedCount;
}

/**
 * 南瑞 (NARI) SCADA 环形缓存淘汰策略：
 * 1. 严格保护最新到达的尾部窗口 (至少保留最近 200 条/25% 容量) 及最新遥控/遥调操作记录，
 *    彻底修复缓存接近上限时“新进遥控/遥调因默认 confirm===1 在同帧被淘汰消失”的缺陷！
 * 2. 优先淘汰头部最早的普通已确认记录，再淘汰头部最早的已确认记录，最后兜底淘汰最早记录。
 */
function trimAlarmsToCapacity(list: ScadaRealtimeWarnItem[], cap: number): ScadaRealtimeWarnItem[] {
  if (list.length <= cap) return list;
  let needDrop = list.length - cap;
  const dropIndices = new Set<number>();
  const protectedTailStart = Math.max(0, list.length - Math.min(200, Math.floor(cap * 0.25)));

  // 第一轮：优先淘汰头部最早的普通已确认告警 (confirm === 1 且非遥控/人工操作，绝不误删尾部新到达记录)
  for (let i = 0; i < protectedTailStart && needDrop > 0; i++) {
    if (list[i].confirm === 1 && !isTeleControlOrOperationAlarm(list[i])) {
      dropIndices.add(i);
      needDrop--;
    }
  }

  // 第二轮：若仍超出容量，淘汰头部最早的其它已确认告警（含早期遥控/人工操作）
  for (let i = 0; i < protectedTailStart && needDrop > 0; i++) {
    if (!dropIndices.has(i) && list[i].confirm === 1) {
      dropIndices.add(i);
      needDrop--;
    }
  }

  // 第三轮：若缓存全为未确认导致头部已确认不足，优先淘汰头部最早的普通记录，尽量保留最新遥控/遥调
  for (let i = 0; i < list.length && needDrop > 0; i++) {
    if (!dropIndices.has(i) && !(i >= protectedTailStart && isTeleControlOrOperationAlarm(list[i]))) {
      dropIndices.add(i);
      needDrop--;
    }
  }

  // 第四轮：极限兜底，从最早索引开始淘汰
  for (let i = 0; i < list.length && needDrop > 0; i++) {
    if (!dropIndices.has(i)) {
      dropIndices.add(i);
      needDrop--;
    }
  }

  const result: ScadaRealtimeWarnItem[] = [];
  realtimeKnownSeqIds.clear();
  for (let i = 0; i < list.length; i++) {
    if (!dropIndices.has(i)) {
      result.push(list[i]);
      realtimeKnownSeqIds.add(list[i].seq_id);
    }
  }
  return result;
}

export function syncGlobalUnconfirmedCount() {
  const list = realtimeAlarms.value;
  let count = 0;
  for (let i = 0; i < list.length; i++) {
    if (list[i].confirm === 0) count++;
  }
  globalUnconfirmedAlarmCount.value = count;
}

let isSnapshotSyncing = false;
let snapshotTickCounter = 0;

/**
 * 多端同步兜底：仅当本地存在未确认告警时，低频调用快照接口 GET /api/scada/warn/realtime?limit=300&after_seq=0
 * 按 seq_id 将后端真实的 confirm / confirm_desc 状态同步刷新到本地列表中（不复活已清屏记录）
 */
export async function syncAlarmConfirmSnapshot(): Promise<void> {
  if (isSnapshotSyncing || realtimeAlarms.value.length === 0) return;
  const hasLocalUnconfirmed = realtimeAlarms.value.some((a) => a.confirm === 0);
  if (!hasLocalUnconfirmed) return;

  const startedAt = Date.now();
  isSnapshotSyncing = true;

  try {
    const res = await fetchScadaWarnRealtime({ limit: 300, after_seq: 0 });
    if (lastLocalAckAt > startedAt) return;
    if (!res.success || !Array.isArray(res.data) || res.data.length === 0) return;

    const snapshotMap = new Map<number, { confirm: number; confirm_desc: string }>();
    for (let i = 0; i < res.data.length; i++) {
      const row = res.data[i];
      const confirmVal = Number(row.confirm) === 1 ? 1 : 0;
      const confirmDesc = confirmVal === 1 ? '已确认' : (row.confirm_desc || '未确认');
      snapshotMap.set(row.seq_id, { confirm: confirmVal, confirm_desc: confirmDesc });
    }

    const list = realtimeAlarms.value;
    let changed = false;
    const next = list.map((item) => {
      const snap = snapshotMap.get(item.seq_id);
      if (snap && (snap.confirm !== item.confirm || snap.confirm_desc !== item.confirm_desc)) {
        changed = true;
        return Object.freeze({
          ...item,
          confirm: snap.confirm,
          confirm_desc: snap.confirm_desc
        }) as unknown as ScadaRealtimeWarnItem;
      }
      return item;
    });

    if (changed) {
      realtimeAlarms.value = next;
      syncGlobalUnconfirmedCount();
      broadcastAlarmSyncState();
    }
  } catch {
    // 忽略偶发网络异常
  } finally {
    isSnapshotSyncing = false;
  }
}

export async function pollRealtimeAlarmsOnce(): Promise<void> {
  if (realtimeIsPaused.value || isPollingActive) return;
  isPollingActive = true;

  try {
    const res = await fetchScadaWarnRealtime({
      limit: 100,
      after_seq: realtimeLastSeqId.value
    });

    if (res.success && res.data && res.data.length > 0) {
      const newItems = res.data.map(normalizeRealtimeAlarmItem);
      let latestSeq = realtimeLastSeqId.value;
      for (let i = 0; i < newItems.length; i++) {
        const seq = Number(newItems[i].seq_id) || 0;
        if (seq > latestSeq) latestSeq = seq;
      }
      if (latestSeq > realtimeLastSeqId.value) {
        realtimeLastSeqId.value = latestSeq;
      }

      const filteredNew: ScadaRealtimeWarnItem[] = [];
      for (let i = 0; i < newItems.length; i++) {
        const item = newItems[i];
        if (!realtimeKnownSeqIds.has(item.seq_id)) {
          realtimeKnownSeqIds.add(item.seq_id);
          filteredNew.push(item);
        }
      }

      if (filteredNew.length > 0) {
        if (realtimeSoundEnabled.value) {
          playAlarmBeepSound();
        }

        const cap = realtimeMaxCapacity.value || 1000;
        const merged = trimAlarmsToCapacity([...realtimeAlarms.value, ...filteredNew], cap);
        realtimeAlarms.value = merged;
        syncGlobalUnconfirmedCount();

        if (onNewAlarmsHook) {
          onNewAlarmsHook();
        }
      }
    }

    broadcastAlarmSyncState();

    // 每 30 秒且存在未确认告警时，执行一次按需快照确认状态兜底同步（避免高频 after_seq=0 刷屏）
    snapshotTickCounter++;
    if (snapshotTickCounter >= 30) {
      snapshotTickCounter = 0;
      syncAlarmConfirmSnapshot().catch(() => {});
    }

    gcCheckCounter++;
    if (gcCheckCounter >= 120) {
      gcCheckCounter = 0;
      if (typeof window !== 'undefined' && (window as any).gc) {
        try {
          (window as any).gc();
        } catch {}
      }
    }
  } catch {
    // 忽略偶发网络波动
  } finally {
    isPollingActive = false;
  }
}

export function restartRealtimePollingTimer() {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
  isPollingActive = false;

  // 严格保持 1000ms (1.0秒) 增量游标轮询
  pollTimer = setInterval(() => {
    pollRealtimeAlarmsOnce();
  }, 1000);
}

export async function startBackgroundAlarmPolling(): Promise<void> {
  if (isBackgroundStarted) return;
  isBackgroundStarted = true;
  ensureAlarmBroadcastChannel();
  realtimeIsLoading.value = true;

  try {
    await fetchScadaWarnConfig().catch(() => {});
    const res = await fetchScadaWarnRealtime({ limit: 200, after_seq: 0 });
    if (res.success && res.data && res.data.length > 0) {
      const mapped = res.data.map(normalizeRealtimeAlarmItem);
      let maxSeq = 0;
      for (let i = 0; i < mapped.length; i++) {
        const seq = Number(mapped[i].seq_id) || 0;
        if (seq > maxSeq) maxSeq = seq;
      }
      realtimeLastSeqId.value = maxSeq;

      const cap = realtimeMaxCapacity.value || 1000;
      const sliced = mapped.slice(-cap);
      realtimeKnownSeqIds.clear();
      for (const item of sliced) {
        realtimeKnownSeqIds.add(item.seq_id);
      }
      realtimeAlarms.value = sliced;
      syncGlobalUnconfirmedCount();
      broadcastAlarmSyncState();
    }
  } catch (err) {
    console.warn('初始化后台实时告警服务失败:', err);
  } finally {
    realtimeIsLoading.value = false;
  }

  restartRealtimePollingTimer();
}
