export interface ElectronSystemInfo {
  isElectron: boolean;
  platform: 'win32' | 'linux' | 'darwin' | string;
  arch: string;
  electronVersion: string;
  chromeVersion: string;
  nodeVersion: string;
  appVersion: string;
}

export interface ElectronAPI {
  isElectron: boolean;
  getSystemInfo: () => Promise<ElectronSystemInfo>;
  saveFile: (payload: { data: string; defaultName?: string; filters?: any[] }) => Promise<{
    success: boolean;
    filePath?: string;
    canceled?: boolean;
    error?: string;
  }>;
  openFile: (payload?: { filters?: any[] }) => Promise<{
    success: boolean;
    filePath?: string;
    content?: string;
    canceled?: boolean;
    error?: string;
  }>;
  minimize: () => Promise<void>;
  maximize: () => Promise<void>;
  isMaximized: () => Promise<boolean>;
  close: () => Promise<void>;
  toggleFullscreen: () => Promise<boolean>;
  openExternal: (url: string) => Promise<void>;
  openModule?: (moduleId: string) => Promise<{ success: boolean; error?: string }>;
  closeModule?: (moduleId: string) => Promise<{ success: boolean; error?: string }>;
  getOpenModules?: () => Promise<string[]>;
  exitApp?: () => Promise<void>;
  toggleStartMenu?: () => Promise<{ success: boolean }>;
  closeStartMenu?: () => Promise<{ success: boolean }>;
  toggleUserMenu?: (anchor?: { anchorCenterX?: number; anchorLeft?: number; anchorRight?: number }) => Promise<{ success: boolean }>;
  closeUserMenu?: () => Promise<{ success: boolean }>;
  openLogin?: () => Promise<{ success: boolean }>;
  closeLogin?: () => Promise<{ success: boolean }>;
  getCurrentUser?: () => Promise<any>;
  userLoggedIn?: (user: any) => Promise<{ success: boolean }>;
  onUserUpdated?: (callback: (user: any) => void) => () => void;
  sendUserAction?: (action: string) => Promise<{ success: boolean }>;
  onUserAction?: (callback: (action: string) => void) => () => void;
  onFullscreenState?: (callback: (isFull: boolean) => void) => () => void;
  onScreensUpdated?: (callback: (info: { screenId?: string; screenName?: string }) => void) => () => void;
  screens?: {
    loadAll: () => Promise<{ success: boolean; screens: any[]; storageDir: string; count: number; files: string[]; renamedHints?: Record<string, string> }>;
    saveAll: (screens: any[]) => Promise<{ success: boolean; count: number; storageDir: string; savedFiles: string[] }>;
    saveOne: (payload: { screen?: any; screenJson?: string; oldName?: string }) => Promise<{ success: boolean; filename?: string; storageDir?: string; error?: string }>;
    rename?: (payload: { oldName: string; newName: string; screenId?: string }) => Promise<{ success: boolean; skipped?: boolean; filename?: string; storageDir?: string; error?: string }>;
    notifyUpdated?: (info?: { screenId?: string; screenName?: string }) => Promise<{ success: boolean }>;
    deleteOne: (name: string) => Promise<{ success: boolean; filename: string }>;
    getConfig: () => Promise<{ storageDir: string; absolutePath: string; fileCount: number; files: any[]; indexScreen?: { indexScreenName: string; indexScreenId: string } }>;
    getIndexScreen: () => Promise<{ indexScreenName: string; indexScreenId: string }>;
    setIndexScreen: (payload: { indexScreenName: string; indexScreenId: string }) => Promise<{ success: boolean; error?: string }>;
    openDir: () => Promise<{ success: boolean; dir?: string; error?: string }>;
  };
  reports?: {
    loadAll: () => Promise<{ success: boolean; reports: any[]; storageDir: string; absolutePath?: string; count: number; files: string[]; error?: string }>;
    saveOne: (payload: { report: any; oldName?: string }) => Promise<{ success: boolean; filename?: string; filePath?: string; report?: any; error?: string }>;
    rename: (payload: { oldName: string; newName: string }) => Promise<{ success: boolean; filename?: string; error?: string }>;
    deleteOne: (name: string) => Promise<{ success: boolean; filename?: string; error?: string }>;
    openDir: () => Promise<{ success: boolean; dir?: string; error?: string }>;
  };
  models?: {
    loadAll: () => Promise<{ success: boolean; models?: any[]; templates?: any[]; storageDir: string; count: number; files: string[] }>;
    saveOne: (payload: any) => Promise<{ success: boolean; filename?: string; storageDir?: string; error?: string }>;
    deleteOne: (name: string) => Promise<{ success: boolean; filename?: string; error?: string }>;
  };
  cells?: {
    loadAll: () => Promise<{ success: boolean; cells: any[]; storageDir: string; count: number; files: string[] }>;
    saveOne: (cellData: any) => Promise<{ success: boolean; filename?: string; cell?: any; error?: string }>;
    deleteOne: (name: string) => Promise<{ success: boolean; filename?: string; error?: string }>;
  };
  cfg?: {
    getBaseConfig: () => Promise<{ success: boolean; data?: any; error?: string }>;
    saveBaseConfig: (payload: any) => Promise<{ success: boolean; data?: any; error?: string }>;
  };
  power?: {
    getStayAwake: () => Promise<{ success: boolean; stayAwake: boolean; blockerId: number | null; platform: string; isLinxLinux: boolean }>;
    setStayAwake: (enabled: boolean) => Promise<{ success: boolean; stayAwake: boolean }>;
  };
  diagnostics?: {
    getStatus: () => Promise<{ success: boolean; data: any }>;
    openLogsDir: () => Promise<{ success: boolean; dir?: string; error?: string }>;
    readReport: () => Promise<{ success: boolean; content?: string; message?: string; error?: string }>;
  };
  printer?: {
    list: () => Promise<{
      success: boolean;
      printers: Array<{
        name: string;
        displayName: string;
        description?: string;
        isDefault?: boolean;
        status?: number;
        online?: boolean;
      }>;
      error?: string;
    }>;
    print: (options?: {
      deviceName?: string;
      silent?: boolean;
      landscape?: boolean;
      printBackground?: boolean;
      pageSize?: 'A4' | 'A3' | 'Letter';
      copies?: number;
      pageRanges?: Array<{ from: number; to: number }>;
      htmlContent?: string;
    }) => Promise<{ success: boolean; error?: string }>;
  };
  audio?: {
    getMute: () => Promise<{ success: boolean; muted: boolean; method?: string; error?: string }>;
    setMute: (muted: boolean) => Promise<{ success: boolean; muted: boolean; method?: string; error?: string }>;
    toggleMute: () => Promise<{ success: boolean; muted: boolean; method?: string; error?: string }>;
    onAudioUpdated?: (callback: (info: { muted: boolean; method?: string; success?: boolean }) => void) => () => void;
  };
}

declare global {
  interface Window {
    electronAPI?: ElectronAPI;
  }
}

declare module 'electron' {
  export const app: any;
  export const BrowserWindow: any;
  export const ipcMain: any;
  export const ipcRenderer: any;
  export const dialog: any;
  export const shell: any;
  export const Menu: any;
  export const contextBridge: any;
}
