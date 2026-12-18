import { ref, computed } from 'vue';
import { ScadaUserItem, UserProfile } from '../types';
import { fetchScadaUsers } from './scadaClient';

/**
 * 南瑞 SCADA `user_define.USER_PRIVILEGE` 遥控/遥调权限位提取：
 * 对照实际库表 200 位权限位串（111, 222, zzz, ddd, 1211111 均置 '1' 的公共位）：
 * 0-based 下标 [10, 21, 23]；超级管理标识 "1" 长度为 1，不作为遥控/遥调操作员与监护人显示。
 */
export const TELE_CONTROL_PRIVILEGE_BITS = [10, 21, 23] as const;

export const hasTeleControlPrivilege = (userPrivilege?: string): boolean => {
  const priv = String(userPrivilege || '').trim();
  if (!priv || priv === '1' || priv.length < 24) {
    return false;
  }
  return TELE_CONTROL_PRIVILEGE_BITS.every((idx) => priv[idx] === '1');
};

export const mapScadaUserToProfile = (raw: ScadaUserItem): UserProfile => {
  const userName = String(raw.user_name || '').trim();
  const userAlias = String(raw.user_alias || '').trim();
  const userPrivilege = String(raw.user_privilege || '').trim();
  const canControl = hasTeleControlPrivilege(userPrivilege);

  const username = userName || userAlias || String(raw.user_id);
  const displayName = userAlias || userName || String(raw.user_id);

  const permissions = [
    'view_preview',
    'edit_canvas',
    'custom_symbol',
    'batch_points',
    'export_schema',
    'history_curves'
  ];
  if (canControl) {
    permissions.push('scada_control');
  }

  return {
    id: `user-${raw.user_id || username}`,
    userId: Number(raw.user_id) || 0,
    username,
    userName: userName || username,
    userAlias: userAlias || displayName,
    userPrivilege,
    canControl,
    name: displayName,
    role: 'system_admin',
    roleName: userAlias || userName || '',
    description: '',
    permissions
  };
};

export const GUEST_USER: UserProfile = {
  id: 'guest',
  username: '',
  userName: '',
  userAlias: '',
  userPrivilege: '',
  canControl: false,
  name: '未登录',
  role: 'viewer',
  roleName: '',
  description: '',
  permissions: ['view_preview']
};

/** 获取后端用户失败时兜底使用的默认调试用户 (111，具备遥控/遥调权限) */
export const FALLBACK_DEBUG_USER: ScadaUserItem = {
  user_id: 100000164,
  user_name: '111',
  user_alias: '111',
  user_privilege:
    '011111111111111111111111111111111111000001100111111111111111111111000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000'
};

export const ALLOWED_GUEST_MODULES = new Set<string>(['monitor-screen', 'alarm-window']);

const AUTH_STORAGE_KEY = 'ge_scada_auth_session_v2';
const AUTH_BROADCAST_CHANNEL = 'scada_auth_sync_channel';

export const scadaUserList = ref<UserProfile[]>([]);
export const teleControlUsers = computed<UserProfile[]>(() =>
  scadaUserList.value.filter((u) => Boolean(u.canControl))
);
export const isUsersLoaded = ref<boolean>(false);
export const isUsersLoading = ref<boolean>(false);
export const isUsingFallbackUsers = ref<boolean>(false);
export const usersLoadError = ref<string>('');

const findUserByIdentifier = (identifier: string): UserProfile | undefined => {
  const key = String(identifier || '').trim().toLowerCase();
  if (!key) return undefined;
  return scadaUserList.value.find(
    (u) =>
      u.username.toLowerCase() === key ||
      (u.userName || '').toLowerCase() === key ||
      (u.userAlias || '').toLowerCase() === key ||
      String(u.userId || '') === key
  );
};

const isElectronRuntime = (): boolean => {
  if (typeof window === 'undefined') return false;
  return Boolean(
    (window as any).electronAPI?.isElectron ||
    (window as any).electron?.isElectron ||
    /Electron/i.test(navigator.userAgent || '')
  );
};

const clearPersistedAuthStorage = () => {
  try {
    localStorage.removeItem(AUTH_STORAGE_KEY);
    localStorage.removeItem('ge_scada_current_user_v1');
    localStorage.removeItem('scada_current_user');
  } catch {}
};

const getInitialSession = (): { loggedIn: boolean; user: UserProfile } => {
  if (isElectronRuntime()) {
    clearPersistedAuthStorage();
    return { loggedIn: false, user: { ...GUEST_USER } };
  }
  try {
    const cached = localStorage.getItem(AUTH_STORAGE_KEY);
    if (cached) {
      const parsed = JSON.parse(cached);
      if (parsed && parsed.isLoggedIn === true && parsed.username) {
        if (parsed.profile && typeof parsed.profile === 'object' && parsed.profile.username) {
          return { loggedIn: true, user: parsed.profile as UserProfile };
        }
        const match = findUserByIdentifier(parsed.username);
        if (match) {
          return { loggedIn: true, user: match };
        }
      }
    }
  } catch (e) {
    console.error('Failed to parse cached auth session:', e);
  }
  return { loggedIn: false, user: { ...GUEST_USER } };
};

const initialSession = getInitialSession();
export const currentUser = ref<UserProfile>(initialSession.user);
export const isLoggedIn = ref<boolean>(initialSession.loggedIn);
export const isAuthReady = ref<boolean>(
  !isElectronRuntime() ||
  typeof window === 'undefined' ||
  !((window as any).electronAPI?.getCurrentUser || (window as any).electron?.getCurrentUser)
);

let pendingAuthSyncPromise: Promise<void> | null = null;
export const ensureElectronAuthSynced = (): Promise<void> => {
  if (isAuthReady.value || typeof window === 'undefined') {
    isAuthReady.value = true;
    return Promise.resolve();
  }
  const api = (window as any).electronAPI || (window as any).electron;
  if (!api?.getCurrentUser) {
    isAuthReady.value = true;
    return Promise.resolve();
  }
  if (!pendingAuthSyncPromise) {
    pendingAuthSyncPromise = Promise.resolve(api.getCurrentUser())
      .then((user: any) => {
        if (user && user.username) {
          applyExternalUserSync(user);
        }
      })
      .catch(() => {})
      .finally(() => {
        isAuthReady.value = true;
        pendingAuthSyncPromise = null;
      });
  }
  return pendingAuthSyncPromise;
};

const applyScadaUsersList = (rawList: ScadaUserItem[], isFallback: boolean = false): UserProfile[] => {
  const mapped = rawList.map(mapScadaUserToProfile);
  scadaUserList.value = mapped;
  isUsingFallbackUsers.value = isFallback;
  isUsersLoaded.value = !isFallback && mapped.length > 0;
  if (!isFallback && mapped.length > 0) {
    usersLoadError.value = '';
  }

  // 若当前已登录，用最新用户档案对齐权限与别名字段（不要因外部列表未包含/兜底回退而清空已同步的登录态）
  if (isLoggedIn.value && currentUser.value?.username && mapped.length > 0) {
    const matched = findUserByIdentifier(currentUser.value.username);
    if (matched) {
      currentUser.value = matched;
      if (!isElectronRuntime()) {
        try {
          localStorage.setItem(
            AUTH_STORAGE_KEY,
            JSON.stringify({ isLoggedIn: true, username: matched.username, profile: matched })
          );
        } catch {}
      }
    }
  }

  return mapped;
};

let pendingUsersInitPromise: Promise<UserProfile[]> | null = null;
let hasRegisteredElectronUsersListener = false;

const bindElectronUsersListener = () => {
  if (hasRegisteredElectronUsersListener) return;
  if (typeof window !== 'undefined' && (window as any).electronAPI?.scada?.onUsersUpdated) {
    hasRegisteredElectronUsersListener = true;
    (window as any).electronAPI.scada.onUsersUpdated((users: any[]) => {
      if (Array.isArray(users) && users.length > 0) {
        applyScadaUsersList(users as ScadaUserItem[]);
      }
    });
  }
};

/**
 * 启动获取并全局缓存真实用户列表：
 * - 在 Electron 下优先复用主进程启动时一次性拉取并缓存的列表；
 * - 若主进程尚未拿到（例如后端稍晚启动或自定义了接口地址），则由当前窗口兜底拉取一次并同步回主进程缓存；
 * - 一旦加载成功，整个运行周期内直接复用内存列表，不再重复请求。
 */
export const initScadaUsers = async (forceRefresh: boolean = false): Promise<UserProfile[]> => {
  bindElectronUsersListener();

  const electronApi =
    typeof window !== 'undefined'
      ? ((window as any).electronAPI || (window as any).electron)
      : null;

  const syncElectronActiveUser = async () => {
    if (!isElectronRuntime() || !electronApi?.getCurrentUser) return;
    try {
      const activeUser = await electronApi.getCurrentUser();
      if (activeUser && activeUser.username) {
        applyExternalUserSync(activeUser);
      }
    } catch {}
  };

  if (!forceRefresh && (isUsersLoaded.value || isUsingFallbackUsers.value) && scadaUserList.value.length > 0) {
    await syncElectronActiveUser();
    return scadaUserList.value;
  }

  if (pendingUsersInitPromise) {
    return pendingUsersInitPromise;
  }

  pendingUsersInitPromise = (async () => {
    isUsersLoading.value = true;
    try {
      const electronScada = electronApi?.scada || null;

      // 1. 优先读取 Electron 主进程在启动阶段获取并缓存的用户列表
      if (!forceRefresh && electronScada?.getUsers) {
        try {
          const ipcRes = await electronScada.getUsers();
          if (ipcRes && Array.isArray(ipcRes.users) && ipcRes.users.length > 0) {
            const list = applyScadaUsersList(ipcRes.users as ScadaUserItem[], false);
            await syncElectronActiveUser();
            return list;
          }
        } catch (err) {
          console.warn('[SCADA Auth] 读取 Electron 启动用户缓存失败:', err);
        }
      }

      // 2. 兜底通过 HTTP 接口获取一次并回写 Electron 主进程缓存
      try {
        const httpRes = await fetchScadaUsers();
        if (httpRes.success && Array.isArray(httpRes.data) && httpRes.data.length > 0) {
          if (electronScada?.setUsers) {
            try {
              await electronScada.setUsers(httpRes.data);
            } catch {}
          }
          const list = applyScadaUsersList(httpRes.data, false);
          await syncElectronActiveUser();
          return list;
        }
        usersLoadError.value = httpRes.error || '未能从 SCADA 服务获取用户列表，已启用默认调试用户 111';
      } catch (err: any) {
        usersLoadError.value = err?.message || '获取用户列表异常，已启用默认调试用户 111';
      }

      // 3. 获取用户失败时，启用默认调试用户 111，方便网页端或离线调试
      const fallbackList = applyScadaUsersList([FALLBACK_DEBUG_USER], true);
      await syncElectronActiveUser();
      return fallbackList;
    } finally {
      isUsersLoading.value = false;
      pendingUsersInitPromise = null;
    }
  })();

  return pendingUsersInitPromise;
};

export const ensureScadaUsersLoaded = async (): Promise<UserProfile[]> => {
  if (scadaUserList.value.length > 0) {
    return scadaUserList.value;
  }
  return initScadaUsers(true);
};

let authChannel: BroadcastChannel | null = null;
if (typeof window !== 'undefined' && typeof BroadcastChannel !== 'undefined') {
  try {
    authChannel = new BroadcastChannel(AUTH_BROADCAST_CHANNEL);
    authChannel.onmessage = (ev) => {
      const payload = ev?.data;
      if (!payload) return;
      if (payload.isLoggedIn && payload.username) {
        const match = findUserByIdentifier(payload.username) || (payload.profile as UserProfile | undefined);
        if (match && match.username) {
          currentUser.value = match;
          isLoggedIn.value = true;
          return;
        }
      }
      isLoggedIn.value = false;
      currentUser.value = { ...GUEST_USER };
    };
  } catch {}
}

if (typeof window !== 'undefined' && !isElectronRuntime()) {
  window.addEventListener('storage', (e) => {
    if (e.key === AUTH_STORAGE_KEY) {
      const next = getInitialSession();
      isLoggedIn.value = next.loggedIn;
      currentUser.value = next.user;
    }
  });
}

const broadcastAuthState = (loggedIn: boolean, username: string, profile?: UserProfile) => {
  if (authChannel) {
    try {
      const plainProfile = profile ? JSON.parse(JSON.stringify(profile)) : undefined;
      authChannel.postMessage({ isLoggedIn: loggedIn, username, profile: plainProfile });
    } catch {}
  }
};

export const loginUser = (
  username: string,
  _password: string = ''
): { success: boolean; message: string; user?: UserProfile } => {
  const match = findUserByIdentifier(username);
  if (!match) {
    return { success: false, message: '用户不存在或用户列表尚未加载，请重试' };
  }

  currentUser.value = match;
  isLoggedIn.value = true;
  if (!isElectronRuntime()) {
    try {
      localStorage.setItem(
        AUTH_STORAGE_KEY,
        JSON.stringify({ isLoggedIn: true, username: match.username, profile: match })
      );
    } catch (e) {}
  }
  broadcastAuthState(true, match.username, match);

  return { success: true, message: '登录成功', user: match };
};

export const logoutUser = () => {
  isLoggedIn.value = false;
  currentUser.value = { ...GUEST_USER };
  clearPersistedAuthStorage();
  broadcastAuthState(false, '');
};

export const applyExternalUserSync = (user: any) => {
  isAuthReady.value = true;
  if (user && user.username) {
    const match = findUserByIdentifier(user.username) || (user as UserProfile);
    if (match && match.username) {
      currentUser.value = match;
      isLoggedIn.value = true;
      if (!isElectronRuntime()) {
        try {
          localStorage.setItem(
            AUTH_STORAGE_KEY,
            JSON.stringify({ isLoggedIn: true, username: match.username, profile: match })
          );
        } catch {}
      }
      return;
    }
  }
  isLoggedIn.value = false;
  currentUser.value = { ...GUEST_USER };
  clearPersistedAuthStorage();
};

// Electron 子窗口启动时立即同步一次主进程当前登录态，避免新窗口首帧误判为未登录
if (typeof window !== 'undefined' && isElectronRuntime()) {
  void ensureElectronAuthSynced();
}

export const canAccessModule = (moduleId: string): boolean => {
  return isLoggedIn.value || ALLOWED_GUEST_MODULES.has(moduleId);
};

export const checkPermission = (perm: string): boolean => {
  return isLoggedIn.value && currentUser.value.permissions.includes(perm);
};

export const canEditCanvas = (): boolean => {
  return isLoggedIn.value && currentUser.value.role === 'system_admin';
};
