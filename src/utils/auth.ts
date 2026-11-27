import { ref } from 'vue';
import { UserProfile } from '../types';

export const PRESET_USERS: Array<UserProfile & { passwordHash: string }> = [
  {
    id: 'user-111',
    username: '111',
    passwordHash: '',
    name: '111',
    role: 'system_admin',
    roleName: '',
    description: '',
    permissions: ['view_preview', 'edit_canvas', 'custom_symbol', 'scada_control', 'batch_points', 'export_schema', 'history_curves']
  },
  {
    id: 'user-222',
    username: '222',
    passwordHash: '',
    name: '222',
    role: 'system_admin',
    roleName: '',
    description: '',
    permissions: ['view_preview', 'edit_canvas', 'custom_symbol', 'scada_control', 'batch_points', 'export_schema', 'history_curves']
  },
  {
    id: 'user-zzz',
    username: 'zzz',
    passwordHash: '',
    name: 'zzz',
    role: 'system_admin',
    roleName: '',
    description: '',
    permissions: ['view_preview', 'edit_canvas', 'custom_symbol', 'scada_control', 'batch_points', 'export_schema', 'history_curves']
  }
];

export const GUEST_USER: UserProfile = {
  id: 'guest',
  username: '',
  name: '未登录',
  role: 'viewer',
  roleName: '',
  description: '',
  permissions: ['view_preview']
};

export const ALLOWED_GUEST_MODULES = new Set<string>(['monitor-screen', 'alarm-window']);

const AUTH_STORAGE_KEY = 'ge_scada_auth_session_v2';
const AUTH_BROADCAST_CHANNEL = 'scada_auth_sync_channel';

const getInitialSession = (): { loggedIn: boolean; user: UserProfile } => {
  try {
    const cached = localStorage.getItem(AUTH_STORAGE_KEY);
    if (cached) {
      const parsed = JSON.parse(cached);
      if (parsed && parsed.isLoggedIn === true && parsed.username) {
        const match = PRESET_USERS.find(u => u.username === parsed.username);
        if (match) {
          const { passwordHash, ...clean } = match;
          return { loggedIn: true, user: clean };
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

let authChannel: BroadcastChannel | null = null;
if (typeof window !== 'undefined' && typeof BroadcastChannel !== 'undefined') {
  try {
    authChannel = new BroadcastChannel(AUTH_BROADCAST_CHANNEL);
    authChannel.onmessage = (ev) => {
      const payload = ev?.data;
      if (!payload) return;
      if (payload.isLoggedIn && payload.username) {
        const match = PRESET_USERS.find(u => u.username === payload.username);
        if (match) {
          const { passwordHash, ...clean } = match;
          currentUser.value = clean;
          isLoggedIn.value = true;
          return;
        }
      }
      isLoggedIn.value = false;
      currentUser.value = { ...GUEST_USER };
    };
  } catch {}
}

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => {
    if (e.key === AUTH_STORAGE_KEY) {
      const next = getInitialSession();
      isLoggedIn.value = next.loggedIn;
      currentUser.value = next.user;
    }
  });
}

const broadcastAuthState = (loggedIn: boolean, username: string) => {
  if (authChannel) {
    try {
      authChannel.postMessage({ isLoggedIn: loggedIn, username });
    } catch {}
  }
};

export const loginUser = (username: string, _password: string = ''): { success: boolean; message: string; user?: UserProfile } => {
  const match = PRESET_USERS.find(u => u.username.toLowerCase() === username.trim().toLowerCase());
  if (!match) {
    return { success: false, message: '用户不存在，请检查选择' };
  }

  // 不做密码校验，无论输入什么（包括空密码）都算成功
  const { passwordHash, ...cleanUser } = match;
  currentUser.value = cleanUser;
  isLoggedIn.value = true;
  try {
    localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify({ isLoggedIn: true, username: cleanUser.username }));
  } catch (e) {}
  broadcastAuthState(true, cleanUser.username);

  return { success: true, message: '登录成功', user: cleanUser };
};

export const switchQuickUser = (_role: 'system_admin' | 'viewer'): UserProfile => {
  const target = PRESET_USERS[0];
  const { passwordHash, ...cleanUser } = target;
  currentUser.value = cleanUser;
  isLoggedIn.value = true;
  try {
    localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify({ isLoggedIn: true, username: cleanUser.username }));
  } catch (e) {}
  broadcastAuthState(true, cleanUser.username);
  return cleanUser;
};

export const logoutUser = () => {
  isLoggedIn.value = false;
  currentUser.value = { ...GUEST_USER };
  try {
    localStorage.removeItem(AUTH_STORAGE_KEY);
    localStorage.removeItem('ge_scada_current_user_v1');
    localStorage.removeItem('scada_current_user');
  } catch (e) {}
  broadcastAuthState(false, '');
};

export const applyExternalUserSync = (user: any) => {
  if (user && user.username) {
    const match = PRESET_USERS.find(u => u.username === user.username);
    if (match) {
      const { passwordHash, ...clean } = match;
      currentUser.value = clean;
      isLoggedIn.value = true;
      try {
        localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify({ isLoggedIn: true, username: clean.username }));
      } catch {}
      return;
    }
  }
  isLoggedIn.value = false;
  currentUser.value = { ...GUEST_USER };
  try {
    localStorage.removeItem(AUTH_STORAGE_KEY);
  } catch {}
};

export const canAccessModule = (moduleId: string): boolean => {
  return isLoggedIn.value || ALLOWED_GUEST_MODULES.has(moduleId);
};

export const checkPermission = (perm: string): boolean => {
  return isLoggedIn.value && currentUser.value.permissions.includes(perm);
};

export const canEditCanvas = (): boolean => {
  return isLoggedIn.value && currentUser.value.role === 'system_admin';
};
