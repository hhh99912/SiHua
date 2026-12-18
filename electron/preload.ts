import { contextBridge, ipcRenderer } from 'electron';

// Safe sanitization helper for structured cloning across context bridge / IPC
// Strips Vue 3 reactive Proxies, internal symbols (__v_raw, etc.), DOM nodes, and non-cloneables
const safePojo = (obj: any) => {
  if (obj === undefined || obj === null) return obj;
  if (typeof obj !== 'object') return obj;
  try {
    return JSON.parse(JSON.stringify(obj));
  } catch {
    return obj;
  }
};

// Expose safe, strongly typed Electron APIs to Vue renderer
const apiBridge = {
  isElectron: true,
  getSystemInfo: () => ipcRenderer.invoke('app:get-system-info'),
  saveFile: (payload: { data: string; defaultName?: string; filters?: any[] }) => 
    ipcRenderer.invoke('dialog:save-file', safePojo(payload)),
  openFile: (payload?: { filters?: any[] }) => 
    ipcRenderer.invoke('dialog:open-file', safePojo(payload)),
  minimize: () => ipcRenderer.invoke('window:minimize'),
  maximize: () => ipcRenderer.invoke('window:maximize'),
  isMaximized: () => ipcRenderer.invoke('window:is-maximized'),
  close: () => ipcRenderer.invoke('window:close'),
  toggleFullscreen: () => ipcRenderer.invoke('window:toggle-fullscreen'),
  openExternal: (url: string) => ipcRenderer.invoke('app:open-external', url),
  openModule: (moduleId: string) => ipcRenderer.invoke('scada:open-module', String(moduleId)),
  closeModule: (moduleId: string) => ipcRenderer.invoke('scada:close-module', String(moduleId)),
  getOpenModules: () => ipcRenderer.invoke('scada:get-open-modules'),
  exitApp: () => ipcRenderer.invoke('scada:exit-app'),
  toggleStartMenu: () => ipcRenderer.invoke('scada:toggle-start-menu'),
  closeStartMenu: () => ipcRenderer.invoke('scada:close-start-menu'),
  toggleUserMenu: (anchor?: { anchorCenterX?: number; anchorLeft?: number; anchorRight?: number }) =>
    ipcRenderer.invoke('scada:toggle-user-menu', safePojo(anchor)),
  closeUserMenu: () => ipcRenderer.invoke('scada:close-user-menu'),
  openLogin: () => ipcRenderer.invoke('scada:open-login'),
  closeLogin: () => ipcRenderer.invoke('scada:close-login'),
  getCurrentUser: () => ipcRenderer.invoke('scada:get-current-user'),
  userLoggedIn: (user: any) => ipcRenderer.invoke('scada:user-logged-in', safePojo(user)),
  onUserUpdated: (callback: (user: any) => void) => {
    const handler = (_e: any, user: any) => callback(user);
    ipcRenderer.on('scada:user-updated', handler);
    return () => {
      ipcRenderer.removeListener('scada:user-updated', handler);
    };
  },
  sendUserAction: (action: string) => ipcRenderer.invoke('scada:user-action', String(action)),
  onUserAction: (callback: (action: string) => void) => {
    const handler = (_e: any, action: string) => callback(action);
    ipcRenderer.on('scada:user-action', handler);
    return () => {
      ipcRenderer.removeListener('scada:user-action', handler);
    };
  },
  onFullscreenState: (callback: (isFull: boolean) => void) => {
    const handler = (_e: any, isFull: boolean) => callback(isFull);
    ipcRenderer.on('scada:fullscreen-state', handler);
    return () => {
      ipcRenderer.removeListener('scada:fullscreen-state', handler);
    };
  },
  onScreensUpdated: (callback: (info: { screenId?: string; screenName?: string }) => void) => {
    const handler = (_e: any, info: any) => callback(info);
    ipcRenderer.on('scada:screens-updated', handler);
    return () => {
      ipcRenderer.removeListener('scada:screens-updated', handler);
    };
  },
  notifyAppReady: () => ipcRenderer.send('app:renderer-ready'),
  screens: {
    loadAll: () => ipcRenderer.invoke('screens:load-all'),
    saveAll: (screens: any) => ipcRenderer.invoke('screens:save-all', safePojo(screens)),
    saveOne: (payload: { screen?: any; screenJson?: string; oldName?: string }) => 
      ipcRenderer.invoke('screens:save-one', safePojo(payload)),
    rename: (payload: { oldName: string; newName: string; screenId?: string }) =>
      ipcRenderer.invoke('screens:rename', safePojo(payload)),
    notifyUpdated: (info?: { screenId?: string; screenName?: string }) =>
      ipcRenderer.invoke('screens:notify-updated', safePojo(info)),
    deleteOne: (name: string) => ipcRenderer.invoke('screens:delete-one', String(name)),
    getConfig: () => ipcRenderer.invoke('screens:get-config'),
    getIndexScreen: () => ipcRenderer.invoke('screens:get-index-screen'),
    setIndexScreen: (payload: { indexScreenName: string; indexScreenId: string }) => 
      ipcRenderer.invoke('screens:set-index-screen', safePojo(payload)),
    openDir: () => ipcRenderer.invoke('screens:open-dir')
  },
  reports: {
    loadAll: () => ipcRenderer.invoke('reports:load-all'),
    saveOne: (payload: { report: any; oldName?: string }) =>
      ipcRenderer.invoke('reports:save-one', safePojo(payload)),
    rename: (payload: { oldName: string; newName: string }) =>
      ipcRenderer.invoke('reports:rename', safePojo(payload)),
    deleteOne: (name: string) => ipcRenderer.invoke('reports:delete-one', String(name)),
    openDir: () => ipcRenderer.invoke('reports:open-dir')
  },
  models: {
    loadAll: () => ipcRenderer.invoke('models:load-all'),
    saveOne: (payload: any) => ipcRenderer.invoke('models:save-one', safePojo(payload)),
    deleteOne: (name: string) => ipcRenderer.invoke('models:delete-one', String(name))
  },
  cells: {
    loadAll: () => ipcRenderer.invoke('cells:load-all'),
    saveOne: (cellData: any) => ipcRenderer.invoke('cells:save-one', safePojo(cellData)),
    deleteOne: (name: string) => ipcRenderer.invoke('cells:delete-one', String(name))
  },
  datasets: {
    loadAll: () => ipcRenderer.invoke('data:load-all'),
    saveOne: (datasetData: any) => ipcRenderer.invoke('data:save-one', safePojo(datasetData)),
    deleteOne: (identifier: string) => ipcRenderer.invoke('data:delete-one', String(identifier))
  },
  scada: {
    getConfigFile: () => ipcRenderer.invoke('scada:get-config-file'),
    saveConfigFile: (payload: any) => ipcRenderer.invoke('scada:save-config-file', safePojo(payload)),
    getUsers: () => ipcRenderer.invoke('scada:get-users'),
    setUsers: (users: any[]) => ipcRenderer.invoke('scada:set-users', safePojo(users)),
    onUsersUpdated: (callback: (users: any[]) => void) => {
      const handler = (_e: any, users: any[]) => callback(users);
      ipcRenderer.on('scada:users-updated', handler);
      return () => {
        ipcRenderer.removeListener('scada:users-updated', handler);
      };
    }
  },
  cfg: {
    getBaseConfig: () => ipcRenderer.invoke('cfg:get-base'),
    saveBaseConfig: (payload: any) => ipcRenderer.invoke('cfg:save-base', safePojo(payload))
  },
  uds: {
    getDevices: (options?: any) => ipcRenderer.invoke('uds:get-devices', safePojo(options)),
    getRealtimeData: (options?: any) => ipcRenderer.invoke('uds:get-realtime', safePojo(options)),
    getHistoryData: (payload: any) => ipcRenderer.invoke('uds:get-history', safePojo(payload)),
    startAlarmStream: () => ipcRenderer.invoke('uds:start-alarm-stream'),
    stopAlarmStream: () => ipcRenderer.invoke('uds:stop-alarm-stream'),
    onAlarmEvent: (callback: (event: any) => void) => {
      const handler = (_e: any, data: any) => callback(data);
      ipcRenderer.on('uds:alarm-event', handler);
      return () => {
        ipcRenderer.removeListener('uds:alarm-event', handler);
      };
    },
    onRealtimePush: (callback: (data: any) => void) => {
      const handler = (_e: any, data: any) => callback(data);
      ipcRenderer.on('uds:realtime-push', handler);
      return () => {
        ipcRenderer.removeListener('uds:realtime-push', handler);
      };
    }
  },
  power: {
    getStayAwake: () => ipcRenderer.invoke('power:get-stay-awake'),
    setStayAwake: (enabled: boolean) => ipcRenderer.invoke('power:set-stay-awake', Boolean(enabled))
  },
  diagnostics: {
    getStatus: () => ipcRenderer.invoke('diagnostics:get-status'),
    openLogsDir: () => ipcRenderer.invoke('diagnostics:open-logs-dir'),
    readReport: () => ipcRenderer.invoke('diagnostics:read-report')
  },
  printer: {
    list: () => ipcRenderer.invoke('printer:list'),
    print: (options?: {
      deviceName?: string;
      silent?: boolean;
      landscape?: boolean;
      printBackground?: boolean;
      pageSize?: 'A4' | 'A3' | 'Letter';
      copies?: number;
      pageRanges?: Array<{ from: number; to: number }>;
      htmlContent?: string;
    }) => ipcRenderer.invoke('printer:print', safePojo(options || {}))
  },
  audio: {
    getMute: () => ipcRenderer.invoke('audio:get-mute'),
    setMute: (muted: boolean) => ipcRenderer.invoke('audio:set-mute', Boolean(muted)),
    toggleMute: () => ipcRenderer.invoke('audio:toggle-mute'),
    onAudioUpdated: (callback: (info: { muted: boolean; method?: string; success?: boolean }) => void) => {
      const handler = (_e: any, info: any) => callback(info);
      ipcRenderer.on('scada:audio-updated', handler);
      return () => {
        ipcRenderer.removeListener('scada:audio-updated', handler);
      };
    }
  }
};

contextBridge.exposeInMainWorld('electronAPI', apiBridge);
contextBridge.exposeInMainWorld('electron', apiBridge);

