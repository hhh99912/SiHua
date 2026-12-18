import { realtimeSoundEnabled } from './realtimeAlarmStore';

const AUDIO_BROADCAST_CHANNEL = 'scada-audio-sync';

let audioChannel: BroadcastChannel | null = null;
const instanceId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

function getAudioChannel(): BroadcastChannel | null {
  if (audioChannel) return audioChannel;
  if (typeof BroadcastChannel === 'undefined') return null;
  try {
    audioChannel = new BroadcastChannel(AUDIO_BROADCAST_CHANNEL);
  } catch {
    audioChannel = null;
  }
  return audioChannel;
}

export async function getSystemMuteState(): Promise<{
  success: boolean;
  muted: boolean;
  method?: string;
  error?: string;
}> {
  if (typeof window !== 'undefined' && window.electronAPI?.audio?.getMute) {
    try {
      const res = await window.electronAPI.audio.getMute();
      if (res && typeof res.muted === 'boolean') {
        realtimeSoundEnabled.value = !res.muted;
      }
      return res;
    } catch (err: any) {
      return {
        success: false,
        muted: !realtimeSoundEnabled.value,
        error: err?.message || '获取系统静音状态失败'
      };
    }
  }
  return {
    success: true,
    muted: !realtimeSoundEnabled.value,
    method: 'web-local'
  };
}

export async function setSystemMuteState(muted: boolean): Promise<{
  success: boolean;
  muted: boolean;
  method?: string;
  error?: string;
}> {
  const targetMuted = Boolean(muted);
  realtimeSoundEnabled.value = !targetMuted;

  try {
    getAudioChannel()?.postMessage({
      type: 'audio-mute-updated',
      sourceId: instanceId,
      muted: targetMuted
    });
  } catch {}

  if (typeof window !== 'undefined' && window.electronAPI?.audio?.setMute) {
    try {
      const res = await window.electronAPI.audio.setMute(targetMuted);
      if (res && typeof res.muted === 'boolean') {
        realtimeSoundEnabled.value = !res.muted;
      }
      return res;
    } catch (err: any) {
      return {
        success: false,
        muted: targetMuted,
        error: err?.message || '设置系统静音失败'
      };
    }
  }

  return {
    success: true,
    muted: targetMuted,
    method: 'web-local'
  };
}

export function subscribeSystemMuteChanged(callback: (muted: boolean) => void): () => void {
  const unsubs: Array<() => void> = [];

  if (typeof window !== 'undefined' && window.electronAPI?.audio?.onAudioUpdated) {
    const unsubIpc = window.electronAPI.audio.onAudioUpdated((info) => {
      if (info && typeof info.muted === 'boolean') {
        realtimeSoundEnabled.value = !info.muted;
        callback(info.muted);
      }
    });
    unsubs.push(unsubIpc);
  }

  const ch = getAudioChannel();
  if (ch) {
    const onMessage = (event: MessageEvent) => {
      const msg = event.data;
      if (!msg || msg.sourceId === instanceId) return;
      if (msg.type === 'audio-mute-updated' && typeof msg.muted === 'boolean') {
        realtimeSoundEnabled.value = !msg.muted;
        callback(msg.muted);
      }
    };
    ch.addEventListener('message', onMessage);
    unsubs.push(() => ch.removeEventListener('message', onMessage));
  }

  return () => {
    for (const fn of unsubs) {
      try {
        fn();
      } catch {}
    }
  };
}
