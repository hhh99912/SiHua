import { app, BrowserWindow, ipcMain, dialog, shell, Menu, powerSaveBlocker } from 'electron';
import path from 'path';
import fs from 'fs';
import os from 'os';
import net from 'net';
import { exec, execFile } from 'child_process';
import http from 'http';
import https from 'https';
import { crashMonitor } from './crash-monitor';

// ==============================================================================
// 工业 SCADA 永远常亮保护系统 (防止凝思 Linux / X11 DPMS 熄屏、屏幕保护与系统休眠)
// ==============================================================================
let powerBlockerId: number | null = null;

const enableIndustrialStayAwake = () => {
  try {
    if (powerBlockerId === null || !powerSaveBlocker.isStarted(powerBlockerId)) {
      powerBlockerId = powerSaveBlocker.start('prevent-display-sleep');
      console.log(`[SCADA Power] 工业常亮模式已开启, powerSaveBlocker ID: ${powerBlockerId}`);
    }
  } catch (err: any) {
    console.warn('[SCADA Power] 开启 powerSaveBlocker 失败:', err?.message);
  }

  // 凝思安全操作系统 (Linx OS 4.9.x / Linux X11) 核心修复：
  // 即使凝思系统设置了永不休眠，X11 底层的 DPMS 节能协议与 xscreensaver 定时器仍会在长时间无物理键鼠输入时强制熄屏黑屏！
  // 通过主动执行 xset 彻底关闭 DPMS 与屏保超时，确保永远常亮！
  if (process.platform === 'linux') {
    try {
      exec('xset s off -dpms; xset s 0 0; xset dpms 0 0 0; xset s reset', (error) => {
        if (error) {
          console.warn('[SCADA Power] xset 命令执行提示 (非关键):', error.message);
        } else {
          console.log('[SCADA Power] 凝思 X11 DPMS 硬件节能与屏幕保护已彻底关闭，锁定屏幕永远常亮');
        }
      });
    } catch {}
  }
};

// Linux 凝思环境下每 60 秒发送一次心跳重置 X11 屏保计时器 (安全单例执行，绝不堆积子进程)
let isXsetResetRunning = false;
if (process.platform === 'linux' && typeof setInterval !== 'undefined') {
  setInterval(() => {
    if (isXsetResetRunning) return;
    isXsetResetRunning = true;
    try {
      exec('xset s reset', { timeout: 3000 }, () => {
        isXsetResetRunning = false;
      });
    } catch {
      isXsetResetRunning = false;
    }
  }, 60000);
}


// ==============================================================================
// 凝思安全操作系统 (Linx OS 4.9.x) / Intel 2代核显 (i915) / 96DPI VGA 屏幕高清抗模糊与输入法专用配置
// ==============================================================================
if (process.platform === 'linux') {
  // 1. 基础安全沙箱与共享内存稳定性
  app.commandLine.appendSwitch('no-sandbox');
  app.commandLine.appendSwitch('disable-gpu-sandbox');
  app.commandLine.appendSwitch('disable-dev-shm-usage'); // 解决共享内存不足导致的渲染器崩溃
  app.commandLine.appendSwitch('disable-gpu-process-crash-limit');
  app.commandLine.appendSwitch('disable-gpu-watchdog'); // 彻底禁用 GPU 看门狗，防止图形渲染超时引发崩溃连锁反应导致 Linux 4.9 内核震荡重启

  // 2. 核心抗模糊：锁定 1:1 像素比，彻底防止 VGA 480x270mm EDID 导致 Chromium 自动计算 1.05x/1.1x 模糊缩放
  const customScale = process.env.SCADA_SCALE_FACTOR || '1';
  app.commandLine.appendSwitch('force-device-scale-factor', customScale);
  app.commandLine.appendSwitch('high-dpi-support', '1');
  app.commandLine.appendSwitch('force-color-profile', 'srgb');

  // 3. Linux (凝思 OS 4.9 / 96DPI 液晶屏) 终极高清字体调优：
  // 保留 LCD RGB 次像素抗锯齿（默认开启，与桌面 Chrome 浏览器完全一致的 3 倍水平锐度；仅当远程 VNC/RDP 显式指定 SCADA_DISABLE_LCD=1 时关闭）
  // 同时采用 medium 级别 FreeType Hinting 强制笔画贴合 96DPI 整数物理像素网格，消除文字发虚模糊
  app.commandLine.appendSwitch('enable-font-antialiasing');
  if (process.env.SCADA_DISABLE_LCD === '1') {
    app.commandLine.appendSwitch('disable-lcd-text');
  }
  app.commandLine.appendSwitch('disable-font-subpixel-positioning');
  const hintingMode = process.env.SCADA_FONT_HINTING || 'medium';
  app.commandLine.appendSwitch('font-render-hinting', hintingMode);

  // 4. 显卡与图形光栅化调优 (严格适配 Intel 2代核显 i915 / Linux 4.9 内核稳定防护)
  // Linux 凝思工控机环境下默认彻底禁用 GPU 硬件加速 (纯 CPU 软渲染)，彻底消除 i915 DRM Ring 挂死与内核 Panic
  // 除非用户显式传入 --enable-gpu 或 --hardware-gpu
  const isEnableGpuRequested = process.argv.includes('--enable-gpu') || process.argv.includes('--hardware-gpu');
  const isDisableGpuRequested = !isEnableGpuRequested || 
    process.argv.includes('--disable-gpu') || 
    process.argv.includes('--software-render') || 
    process.argv.includes('--cpu-render') || 
    process.argv.includes('--soft-render') || 
    process.env.SCADA_DISABLE_GPU === '1';

  if (isDisableGpuRequested) {
    app.disableHardwareAcceleration();
    app.commandLine.appendSwitch('disable-gpu');
    app.commandLine.appendSwitch('disable-gpu-compositing');
    app.commandLine.appendSwitch('disable-gpu-rasterization');
  } else {
    // 未禁用 GPU 时的安全防线：严禁 zero-copy 防范 i915 DRM ring 挂死导致系统重启
    app.commandLine.appendSwitch('ignore-gpu-blocklist');
    app.commandLine.appendSwitch('disable-gpu-vsync');
    app.commandLine.appendSwitch('disable-gpu-rasterization');
    app.commandLine.appendSwitch('disable-zero-copy');
    app.commandLine.appendSwitch('disable-accelerated-video-decode');
    app.commandLine.appendSwitch('disable-accelerated-video-encode');
    app.commandLine.appendSwitch('use-cmd-decoder', 'validating');
  }

  app.commandLine.appendSwitch('enable-features', 'OverlayScrollbar');

  // 5. Linux 凝思安全系统 (X11/Xorg) / Fcitx / IBus 中文输入法唤醒支持 (Ctrl+Space / 候选框)
  if (!process.env.XMODIFIERS) process.env.XMODIFIERS = '@im=fcitx';
  if (!process.env.GTK_IM_MODULE) {
    const hasGtk3Fcitx = fs.existsSync('/usr/lib/x86_64-linux-gnu/gtk-3.0/3.0.0/immodules/im-fcitx.so') ||
                         fs.existsSync('/usr/lib/gtk-3.0/3.0.0/immodules/im-fcitx.so') ||
                         fs.existsSync('/usr/lib64/gtk-3.0/3.0.0/immodules/im-fcitx.so');
    process.env.GTK_IM_MODULE = hasGtk3Fcitx ? 'fcitx' : 'xim';
  }
  if (!process.env.QT_IM_MODULE) process.env.QT_IM_MODULE = 'fcitx';

  app.commandLine.appendSwitch('gtk-version', '3');
}

// 全平台防后台挂起/休眠节流优化：彻底解决窗口最小化或后台运行时被 Chromium 挂起、重新放大时界面假死卡顿的问题
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch('disable-features', 'CanvasOopRasterization,UseSkiaRendererByDefaultForOOPR,CalculateNativeWinOcclusion,Translate,AutofillServerCommunication');
app.commandLine.appendSwitch('disable-component-update');
app.commandLine.appendSwitch('disable-domain-reliability');
app.commandLine.appendSwitch('disable-background-networking');
// 保留 Breakpad 崩溃转储能力，杜绝闪退后无迹可寻
app.commandLine.appendSwitch('disable-sync');
app.commandLine.appendSwitch('disable-speech-api');
app.commandLine.appendSwitch('disable-print-preview');
app.commandLine.appendSwitch('disable-client-side-phishing-detection');
app.commandLine.appendSwitch('no-pings');

// V8 与 Chromium 内存配置：彻底消除人工 512MB 封顶与内存挤占引起的系统崩溃！
// 智能根据系统物理内存动态分配：严禁超出物理内存上限触发 Linux OOM-Killer！
// 若工控机物理内存 <= 2.5GB (2GB工控机)，V8 限制在 800MB；4GB工控机限制在 1400MB；8GB+ 限制在 2048MB
const totalHostMemMb = Math.floor(os.totalmem() / 1024 / 1024);
let v8MaxOldSpaceMb = 1400;
if (totalHostMemMb <= 2500) {
  v8MaxOldSpaceMb = 800;
} else if (totalHostMemMb <= 4500) {
  v8MaxOldSpaceMb = 1400;
} else {
  v8MaxOldSpaceMb = 2048;
}

app.commandLine.appendSwitch('js-flags', `--max-old-space-size=${v8MaxOldSpaceMb} --max-semi-space-size=64`);
// 核心冷启动优化与防磁盘卡死：在 SCADA 工业模式下彻底禁用 HTTP 磁盘缓存与 GPU 着色器缓存
// SCADA 数据全部为实时接口流，彻底杜绝 Chromium 将数十万次增量告警轮询写入机械磁盘导致第二天启动扫描索引严重卡死
app.commandLine.appendSwitch('disable-http-cache');
app.commandLine.appendSwitch('disable-gpu-shader-disk-cache');
app.commandLine.appendSwitch('disk-cache-size', '1');
app.commandLine.appendSwitch('media-cache-size', '1');

// Linux 凝思安全操作系统底层内核防重启加固：关闭内核 Panic-on-OOM 与 Softlockup Panic
if (process.platform === 'linux') {
  try {
    exec('sysctl -w vm.panic_on_oom=0 kernel.panic=0 kernel.panic_on_oops=0 kernel.hung_task_panic=0 kernel.softlockup_panic=0 2>/dev/null || true');
  } catch {}
}

let mainWindow: BrowserWindow | null = null;

const isDev = process.env.NODE_ENV === 'development' || !app.isPackaged;

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1920,
    height: 1080,
    minWidth: 1200,
    minHeight: 760,
    backgroundColor: '#080f1e', // 与工业 SCADA 背景色完全一致，彻底杜绝白屏闪烁
    title: 'KND科能达 SCADA 工业组态大屏工作台',
    frame: true,
    autoHideMenuBar: true,
    show: false, // 严格保持隐藏，直到首屏真实渲染完毕才显示，彻底杜绝冷启动白屏
    paintWhenInitiallyHidden: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: false,
      webSecurity: false,
      nativeWindowOpen: true,
      backgroundThrottling: false,
      spellcheck: false
    }
  });

  // 绑定黑匣子窗口崩溃与卡顿监控
  crashMonitor.attachWindow(mainWindow);

  // Remove default menu for clean SCADA workstation feel
  Menu.setApplicationMenu(null);

  // 消除冷启动白屏核心：等待前端 Vue 完成挂载首帧（通过 app:renderer-ready 握手），再呼出窗口
  const showWindowFast = () => {
    if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.isVisible()) {
      mainWindow.show();
      mainWindow.focus();
    }
  };

  // 1. 优先等待前端 Vue 首帧挂载完成握手（彻底告别 did-finish-load 阶段过早弹出 X11 白色空窗的问题）
  ipcMain.once('app:renderer-ready', showWindowFast);

  // 2. Chromium 内部 ready-to-show：配合 250ms 短暂缓冲，确保首帧像素提交到 X11
  mainWindow.once('ready-to-show', () => {
    setTimeout(showWindowFast, 250);
  });

  // 3. 保底超时：冷启动极端低速磁盘 I/O 异常时保底 4500ms
  setTimeout(showWindowFast, 4500);

  // 监听窗口恢复与显示事件，瞬间触发渲染重绘，消除后台唤醒时的视觉停顿
  mainWindow.on('restore', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.invalidate();
    }
  });

  mainWindow.on('show', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.invalidate();
    }
  });

  // Load URL or built file
  const devUrl = process.env.VITE_DEV_SERVER_URL || 'http://localhost:3000';
  if (isDev && process.env.VITE_DEV_SERVER_URL) {
    mainWindow.loadURL(devUrl);
    mainWindow.webContents.openDevTools({ mode: 'detach' });
  } else {
    // Production built distribution
    const indexPath = path.join(__dirname, '../dist/index.html');
    if (fs.existsSync(indexPath)) {
      mainWindow.loadFile(indexPath);
    } else {
      mainWindow.loadURL(devUrl);
    }

    // 如果通过命令行参数 --debug 或环境变量 SCADA_DEBUG=1 启动，则开启 DevTools
    if (process.argv.includes('--debug') || process.env.SCADA_DEBUG === '1') {
      mainWindow.webContents.openDevTools({ mode: 'detach' });
    }
  }

  // External links opened in default browser
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('http:') || url.startsWith('https:')) {
      shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

// ==============================================================================
// 深瑞 (Shenrui) SCADA 独立子模块窗口架构 (凝思安全操作系统原生进程/线程窗口)
// 每个子模块 (监控运行/图形编辑/全站告警/历史告警/历史曲线/报表/系统健康) 拥有独立原生窗口，
// 窗口标签严格显示在凝思系统应用面板 (OS taskbar) 中，总管底栏永驻系统底部作为统一守护守护进程。
// ==============================================================================
interface ModuleWindowConfig {
  title: string;
  width: number;
  height: number;
  minWidth?: number;
  minHeight?: number;
  maximized?: boolean;
}

const MODULE_CONFIGS: Record<string, ModuleWindowConfig> = {
  'monitor-screen': {
    title: '监控运行',
    width: 1920,
    height: 1080,
    minWidth: 1280,
    minHeight: 768,
    maximized: true
  },
  'graphic-editor': {
    title: '图形编辑',
    width: 1600,
    height: 960,
    minWidth: 1200,
    minHeight: 720
  },
  'alarm-window': {
    title: '全站告警',
    width: 1450,
    height: 850,
    minWidth: 1100,
    minHeight: 650
  },
  'history-alarm': {
    title: '历史告警',
    width: 1400,
    height: 820,
    minWidth: 1000,
    minHeight: 600
  },
  'history-curve': {
    title: '历史曲线',
    width: 1400,
    height: 820,
    minWidth: 1000,
    minHeight: 600
  },
  'report-window': {
    title: '综合报表',
    width: 1400,
    height: 820,
    minWidth: 1000,
    minHeight: 600
  },
  'realtime-data': {
    title: '实时数据',
    width: 1450,
    height: 860,
    minWidth: 1050,
    minHeight: 650
  },
  'health-monitor': {
    title: '系统健康',
    width: 1200,
    height: 750,
    minWidth: 900,
    minHeight: 550
  }
};

const moduleWindows = new Map<string, BrowserWindow>();
let daemonBarWindow: BrowserWindow | null = null;
let startMenuWindow: BrowserWindow | null = null;
let userMenuWindow: BrowserWindow | null = null;
let isGlobalScadaFullscreen = false;
let currentLoggedInUser: any = null;
let cachedScadaUsers: any[] = [];
let startupUsersFetchPromise: Promise<any[]> | null = null;

function broadcastScadaUsers(users: any[]) {
  if (daemonBarWindow && !daemonBarWindow.isDestroyed()) {
    daemonBarWindow.webContents.send('scada:users-updated', users);
  }
  if (startMenuWindow && !startMenuWindow.isDestroyed()) {
    startMenuWindow.webContents.send('scada:users-updated', users);
  }
  if (userMenuWindow && !userMenuWindow.isDestroyed()) {
    userMenuWindow.webContents.send('scada:users-updated', users);
  }
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('scada:users-updated', users);
  }
  moduleWindows.forEach((win) => {
    if (!win.isDestroyed()) {
      win.webContents.send('scada:users-updated', users);
    }
  });
}

function getStartupScadaBaseUrl(): string {
  try {
    const execDir = app.isPackaged ? path.dirname(process.execPath) : process.cwd();
    const baseCfgPath = path.resolve(execDir, 'cfg', 'base.json');
    if (fs.existsSync(baseCfgPath)) {
      const parsed = JSON.parse(fs.readFileSync(baseCfgPath, 'utf-8'));
      const custom = String(parsed?.SCADA_API_URL || parsed?.scadaApiUrl || '').trim();
      if (custom) return custom.replace(/\/+$/, '');
    }
  } catch {}
  return 'http://127.0.0.1:36581';
}

function fetchScadaUsersOnceOnStartup(): Promise<any[]> {
  const baseUrl = getStartupScadaBaseUrl();
  const targetUrl = `${baseUrl}/api/scada/users`;

  return new Promise((resolve) => {
    try {
      const client = targetUrl.startsWith('https://') ? https : http;
      const req = client.get(targetUrl, { timeout: 4000 }, (res) => {
        if (!res || res.statusCode !== 200) {
          res?.resume();
          resolve(cachedScadaUsers);
          return;
        }
        let raw = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          raw += chunk;
        });
        res.on('end', () => {
          try {
            const json = JSON.parse(raw);
            if (json && json.code === 200 && Array.isArray(json.data)) {
              cachedScadaUsers = json.data.map((u: any) => ({
                user_id: Number(u.user_id) || 0,
                user_name: String(u.user_name ?? '').trim(),
                user_alias: String(u.user_alias ?? '').trim(),
                user_privilege: String(u.user_privilege ?? '').trim()
              }));
              broadcastScadaUsers(cachedScadaUsers);
              console.log(`[SCADA Auth] 启动获取用户列表成功，共 ${cachedScadaUsers.length} 条`);
            }
          } catch (err: any) {
            console.warn('[SCADA Auth] 解析启动用户列表失败:', err?.message);
          }
          resolve(cachedScadaUsers);
        });
      });

      req.on('timeout', () => {
        try { req.destroy(); } catch {}
        resolve(cachedScadaUsers);
      });

      req.on('error', (err: any) => {
        console.warn('[SCADA Auth] 启动请求用户列表未就绪:', err?.message);
        resolve(cachedScadaUsers);
      });
    } catch {
      resolve(cachedScadaUsers);
    }
  });
}

// 锁定点对点物理 1:1 像素直出，防止 Chromium 偶发缩放导致双线性插值全屏模糊与毛刺
function lockCrispDisplay(win: BrowserWindow) {
  try {
    win.webContents.on('did-finish-load', () => {
      try {
        win.webContents.setVisualZoomLevelLimits(1, 1);
        win.webContents.setZoomFactor(1);
      } catch {}
    });
    win.webContents.on('zoom-changed', () => {
      try {
        win.webContents.setZoomLevel(0);
      } catch {}
    });
  } catch {}
}

// 统一的页面 URL 加载器，在开发环境优先直连 Vite 端口，打包后加载 dist/index.html
function loadAppUrl(win: BrowserWindow, queryParams?: Record<string, string>) {
  lockCrispDisplay(win);
  const queryStr = queryParams ? '?' + new URLSearchParams(queryParams).toString() : '';
  const devUrl = process.env.VITE_DEV_SERVER_URL || (isDev ? 'http://localhost:3000' : '');

  if (devUrl) {
    win.loadURL(`${devUrl}${queryStr}`);
  } else {
    const indexPath = path.join(__dirname, '../dist/index.html');
    if (fs.existsSync(indexPath)) {
      win.loadFile(indexPath, { query: queryParams || {} });
    } else {
      win.loadURL(`http://localhost:3000${queryStr}`);
    }
  }
}

// 创建并锁定凝思系统桌面底部的“总管底栏进程” (深瑞架构：常驻屏幕底部，只有底栏，不遮挡凝思系统)
function createDaemonBarWindow(): BrowserWindow {
  if (daemonBarWindow && !daemonBarWindow.isDestroyed()) {
    daemonBarWindow.show();
    daemonBarWindow.focus();
    return daemonBarWindow;
  }

  const { screen } = require('electron');
  const primaryDisplay = screen.getPrimaryDisplay();
  const { width: screenWidth, height: screenHeight } = primaryDisplay.bounds;
  const barHeight = 44;

  daemonBarWindow = new BrowserWindow({
    width: screenWidth,
    height: barHeight,
    x: 0,
    y: screenHeight - barHeight,
    minWidth: 1000,
    minHeight: barHeight,
    maxHeight: barHeight,
    backgroundColor: '#ebe4d4',
    title: '总管进程',
    frame: false, // 无边框底栏，纯净贴合桌面底部
    resizable: false,
    movable: false,
    alwaysOnTop: true, // 工业总管底栏永远常驻最前端
    show: false,
    skipTaskbar: true, // 核心：从凝思系统栏/任务栏彻底隐藏，系统栏只展示子模块进程！
    type: process.platform === 'linux' ? 'dock' : 'toolbar',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: false,
      webSecurity: false,
      nativeWindowOpen: true,
      backgroundThrottling: false,
      spellcheck: false
    }
  });

  Menu.setApplicationMenu(null);
  crashMonitor.attachWindow(daemonBarWindow);
  daemonBarWindow.setAlwaysOnTop(true, 'screen-saver');
  daemonBarWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });

  daemonBarWindow.once('ready-to-show', () => {
    daemonBarWindow?.setSkipTaskbar(true);
    daemonBarWindow?.setAlwaysOnTop(true, 'screen-saver');
    daemonBarWindow?.show();
    daemonBarWindow?.moveTop();
  });

  // 总管底栏已通过 type:'dock'/'toolbar' + setAlwaysOnTop(true, 'screen-saver') 锁定置顶层，无需在每次失焦时反复 moveTop() 引发重排闪烁

  daemonBarWindow.on('closed', () => {
    daemonBarWindow = null;
    exitAllScadaProcesses();
  });

  daemonBarWindow.webContents.on('did-finish-load', () => {
    if (currentLoggedInUser && currentLoggedInUser.username) {
      daemonBarWindow?.webContents.send('scada:user-updated', currentLoggedInUser);
    }
  });

  loadAppUrl(daemonBarWindow, { mode: 'daemon-bar' });
  return daemonBarWindow;
}

// 创建向上弹出的系统菜单独立无边框窗口 (解决底栏高度44px导致DOM菜单被裁剪弹不出来的问题)
// 矩形直角 + 纯色背景 + 永远置顶，彻底杜绝Linux X11透明圆角四角发黑漏色
function createStartMenuWindow(): BrowserWindow {
  if (startMenuWindow && !startMenuWindow.isDestroyed()) {
    return startMenuWindow;
  }

  const { screen } = require('electron');
  const primaryDisplay = screen.getPrimaryDisplay();
  const { height: screenHeight } = primaryDisplay.bounds;
  const menuWidth = 240;
  const menuHeight = 470;
  const barHeight = 44;

  startMenuWindow = new BrowserWindow({
    width: menuWidth,
    height: menuHeight,
    x: 6,
    y: screenHeight - barHeight - menuHeight - 4,
    resizable: false,
    movable: false,
    frame: false,
    alwaysOnTop: true,
    show: false,
    skipTaskbar: true,
    backgroundColor: '#f2eee3',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: false,
      webSecurity: false,
      nativeWindowOpen: true,
      backgroundThrottling: false,
      spellcheck: false
    }
  });

  Menu.setApplicationMenu(null);
  startMenuWindow.setAlwaysOnTop(true, 'screen-saver');

  // 失去焦点时延迟收起菜单，避免 Linux X11 点击瞬间焦点切换导致吞掉首次点击
  startMenuWindow.on('blur', () => {
    setTimeout(() => {
      if (startMenuWindow && !startMenuWindow.isDestroyed() && !startMenuWindow.isFocused()) {
        startMenuWindow.hide();
      }
    }, 120);
  });

  startMenuWindow.webContents.on('did-finish-load', () => {
    if (currentLoggedInUser && currentLoggedInUser.username) {
      startMenuWindow?.webContents.send('scada:user-updated', currentLoggedInUser);
    }
  });

  loadAppUrl(startMenuWindow, { mode: 'start-menu' });
  return startMenuWindow;
}

// 创建向上弹出的用户菜单独立无边框窗口 (最上层显示，居中对齐底栏“未登录/用户名”按钮正上方)
function createUserMenuWindow(): BrowserWindow {
  if (userMenuWindow && !userMenuWindow.isDestroyed()) {
    return userMenuWindow;
  }

  const { screen } = require('electron');
  const primaryDisplay = screen.getPrimaryDisplay();
  const { width: screenWidth, height: screenHeight } = primaryDisplay.bounds;
  const menuWidth = 210;
  const menuHeight = (currentLoggedInUser && currentLoggedInUser.username) ? 136 : 92;
  const barHeight = 44;

  userMenuWindow = new BrowserWindow({
    width: menuWidth,
    height: menuHeight,
    x: Math.max(10, screenWidth - menuWidth - 340),
    y: screenHeight - barHeight - menuHeight - 4,
    resizable: false,
    movable: false,
    frame: false,
    alwaysOnTop: true,
    show: false,
    skipTaskbar: true,
    backgroundColor: '#f2eee3',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: false,
      webSecurity: false,
      nativeWindowOpen: true,
      backgroundThrottling: false,
      spellcheck: false
    }
  });

  Menu.setApplicationMenu(null);
  userMenuWindow.setAlwaysOnTop(true, 'screen-saver');

  // 失去焦点时延迟收起菜单，避免 Linux X11 点击瞬间焦点切换导致吞掉首次点击
  userMenuWindow.on('blur', () => {
    setTimeout(() => {
      if (userMenuWindow && !userMenuWindow.isDestroyed() && !userMenuWindow.isFocused()) {
        userMenuWindow.hide();
      }
    }, 120);
  });

  userMenuWindow.webContents.on('did-finish-load', () => {
    if (currentLoggedInUser && currentLoggedInUser.username) {
      userMenuWindow?.webContents.send('scada:user-updated', currentLoggedInUser);
    }
  });

  loadAppUrl(userMenuWindow, { mode: 'user-menu' });
  return userMenuWindow;
}

let isAppQuitting = false;

// 退出总管进程：推掉所有子进程并彻底退出系统
function exitAllScadaProcesses() {
  if (isAppQuitting) return;
  isAppQuitting = true;
  crashMonitor.markCleanExit();
  if (startMenuWindow && !startMenuWindow.isDestroyed()) {
    startMenuWindow.destroy();
    startMenuWindow = null;
  }
  if (userMenuWindow && !userMenuWindow.isDestroyed()) {
    userMenuWindow.destroy();
    userMenuWindow = null;
  }
  moduleWindows.forEach((win) => {
    if (!win.isDestroyed()) {
      win.destroy();
    }
  });
  moduleWindows.clear();
  if (daemonBarWindow && !daemonBarWindow.isDestroyed()) {
    daemonBarWindow.destroy();
    daemonBarWindow = null;
  }
  app.quit();
}

const noFocusOnInitialShow = new WeakSet<BrowserWindow>();

// 子模块窗口置顶与焦点切换：仅在普通窗口层内唤起并聚焦目标窗口，绝不临时提升为 alwaysOnTop 遮挡或重排总管底栏
function bringModuleWindowToFront(win: BrowserWindow) {
  if (!win || win.isDestroyed()) return;
  noFocusOnInitialShow.delete(win);
  try {
    const wasVisible = win.isVisible();
    if (!wasVisible) {
      win.setSkipTaskbar(false);
    }
    if (win.isMinimized()) {
      win.restore();
    }
    if (!wasVisible) {
      win.show();
    }
    if (!win.isMaximized()) {
      win.maximize();
    }

    if (!win.isFocused()) {
      win.moveTop();
      app.focus({ steal: true });
      win.focus();
    }

    if (isGlobalScadaFullscreen) {
      win.webContents.send('scada:fullscreen-state', true);
    }
  } catch (err) {
    console.warn('[SCADA] bringModuleWindowToFront warning:', err);
  }
}

// 首次启动展现子模块窗口：当 focusOnShow=false 时（如启动自启的常驻全站告警），显示在任务栏中但不抢占监控运行主窗口焦点
function showModuleWindowInitial(win: BrowserWindow) {
  if (!win || win.isDestroyed()) return;
  if (noFocusOnInitialShow.has(win)) {
    noFocusOnInitialShow.delete(win);
    try {
      win.setSkipTaskbar(false);
      if (win.isMinimized()) {
        win.restore();
      }
      if (!win.isVisible()) {
        win.showInactive();
      }
      if (!win.isMaximized()) {
        win.maximize();
      }
      if (isGlobalScadaFullscreen) {
        win.webContents.send('scada:fullscreen-state', true);
      }
      const monitorWin = moduleWindows.get('monitor-screen');
      if (monitorWin && !monitorWin.isDestroyed() && monitorWin.isVisible()) {
        monitorWin.moveTop();
        monitorWin.focus();
      }
    } catch (err) {
      console.warn('[SCADA] showModuleWindowInitial warning:', err);
    }
    return;
  }
  bringModuleWindowToFront(win);
}

function openModuleWindow(moduleId: string, silentBackground = false, focusOnShow = true): BrowserWindow {
  if (!silentBackground && focusOnShow) {
    if (startMenuWindow && !startMenuWindow.isDestroyed()) {
      startMenuWindow.hide();
    }
    if (userMenuWindow && !userMenuWindow.isDestroyed()) {
      userMenuWindow.hide();
    }
  }

  const existing = moduleWindows.get(moduleId);
  if (existing && !existing.isDestroyed()) {
    if (!silentBackground) {
      if (focusOnShow) {
        bringModuleWindowToFront(existing);
      } else {
        existing.setSkipTaskbar(false);
        if (!existing.isVisible()) {
          existing.showInactive();
        }
      }
    }
    return existing;
  }

  const { screen } = require('electron');
  const primaryDisplay = screen.getPrimaryDisplay();
  const workArea = primaryDisplay.workArea || primaryDisplay.bounds;

  const conf = MODULE_CONFIGS[moduleId] || {
    title: moduleId,
    width: workArea.width,
    height: workArea.height
  };

  const targetBg = moduleId === 'graphic-editor' ? '#0b132b' : '#080f1e';

  // 核心优化：初始窗口尺寸直接采用全屏工作区尺寸，并且背景设为与子模块主题完全一致的深色，
  // 彻底根除浅色/白色闪烁以及窗口最初显示为较小矩形随后被 maximize 撑大的跳跃效果
  const win = new BrowserWindow({
    x: workArea.x,
    y: workArea.y,
    width: workArea.width,
    height: workArea.height,
    minWidth: conf.minWidth || 900,
    minHeight: conf.minHeight || 600,
    title: conf.title, // 核心：严格为子模块中文名称，在凝思系统应用面板显示为'监控运行'、'图形编辑'等
    frame: true, // 凝思系统原生窗口标题栏与操作按键
    autoHideMenuBar: true,
    backgroundColor: targetBg, // 与子模块工作区底色严格一致，彻底杜绝白屏闪烁
    show: false,
    paintWhenInitiallyHidden: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: false,
      webSecurity: false,
      nativeWindowOpen: true,
      backgroundThrottling: false,
      spellcheck: false
    }
  });

  crashMonitor.attachWindow(win);

  // 后台静默预启动模式（如全站告警后台常驻服务）：先隐藏任务栏图标，待用户点击打开时再显示
  let isWinClosing = false;
  let initialShowTimer: NodeJS.Timeout | null = null;
  let fallbackShowTimer: NodeJS.Timeout | null = null;

  if (silentBackground) {
    win.setSkipTaskbar(true);
  } else {
    if (!focusOnShow) {
      noFocusOnInitialShow.add(win);
    }
    let hasShown = false;
    const showWin = () => {
      if (hasShown || isWinClosing) return;
      hasShown = true;
      if (win && !win.isDestroyed() && !win.isVisible()) {
        showModuleWindowInitial(win);
      }
    };

    // 优先等待前端 DOM 装载与首帧提交，消除任何空白白屏过渡
    win.webContents.once('did-finish-load', () => {
      if (isWinClosing || win.isDestroyed()) return;
      if (isGlobalScadaFullscreen) {
        win.webContents.send('scada:fullscreen-state', true);
      }
      if (currentLoggedInUser && currentLoggedInUser.username) {
        win.webContents.send('scada:user-updated', currentLoggedInUser);
      }
      initialShowTimer = setTimeout(showWin, 80);
    });

    win.once('ready-to-show', () => {
      if (isWinClosing || win.isDestroyed()) return;
      if (!initialShowTimer) initialShowTimer = setTimeout(showWin, 100);
    });

    // 保底：即使 ready-to-show 触发受阻，在 1200ms 后强制呼出窗口
    fallbackShowTimer = setTimeout(showWin, 1200);
  }

  // 全站告警窗口采用南瑞后台常驻机制：点击关闭按钮仅隐藏到后台继续 100ms 轮询记录，不销毁进程
  win.on('close', (e) => {
    if (moduleId === 'alarm-window') {
      if (!isAppQuitting) {
        e.preventDefault();
        win.setSkipTaskbar(true);
        win.hide();
      }
      return;
    }
    isWinClosing = true;
    if (initialShowTimer) {
      clearTimeout(initialShowTimer);
      initialShowTimer = null;
    }
    if (fallbackShowTimer) {
      clearTimeout(fallbackShowTimer);
      fallbackShowTimer = null;
    }
  });

  win.on('closed', () => {
    moduleWindows.delete(moduleId);
    // 即使挨个关闭所有子模块窗口，总管进程底栏也一直存在，绝不自动退出！
  });

  loadAppUrl(win, { module: moduleId });

  moduleWindows.set(moduleId, win);
  return win;
}

// ---------------- IPC Handlers for Windows & Linux ----------------
function setupIpcHandlers() {
  // 子模块独立多窗口 IPC 调度 (深瑞架构：不污染底栏，交由凝思桌面管理)
  ipcMain.handle('scada:open-module', (_event, moduleId: string) => {
    try {
      openModuleWindow(moduleId);
      return { success: true };
    } catch (err: any) {
      console.error(`[SCADA] Failed to open module ${moduleId}:`, err);
      return { success: false, error: err?.message };
    }
  });

  ipcMain.handle('scada:close-module', (event, moduleId: string) => {
    const win = moduleWindows.get(moduleId);
    const callerWin = BrowserWindow.fromWebContents(event.sender);
    const target =
      win && !win.isDestroyed()
        ? win
        : callerWin && !callerWin.isDestroyed() && callerWin !== daemonBarWindow
          ? callerWin
          : null;
    if (target) {
      // 延后到 IPC 返回之后再关闭窗口，防止在 Linux Electron 14 中关闭发送方渲染器引发 IPC/窗口销毁竞态段错误
      setImmediate(() => {
        if (!target.isDestroyed()) {
          target.close();
        }
      });
    }
    return { success: true };
  });

  ipcMain.handle('scada:get-open-modules', () => {
    const openIds: string[] = [];
    moduleWindows.forEach((win, id) => {
      if (!win.isDestroyed()) openIds.push(id);
    });
    return openIds;
  });

  // 向上弹出/隐藏系统菜单窗口 (解决底层44px窗口无法向外展示溢出菜单的难题，保证最上层显示)
  ipcMain.handle('scada:toggle-start-menu', () => {
    if (!startMenuWindow || startMenuWindow.isDestroyed()) {
      createStartMenuWindow();
    }
    if (startMenuWindow.isVisible()) {
      startMenuWindow.hide();
    } else {
      const { screen } = require('electron');
      const primaryDisplay = screen.getPrimaryDisplay();
      const { height: screenHeight } = primaryDisplay.bounds;
      const menuWidth = 240;
      const menuHeight = 470;
      const barHeight = 44;
      startMenuWindow.webContents.send('scada:user-updated', currentLoggedInUser || null);
      startMenuWindow.setBounds({
        x: 8,
        y: screenHeight - barHeight - menuHeight - 4,
        width: menuWidth,
        height: menuHeight
      });
      startMenuWindow.setAlwaysOnTop(true, 'screen-saver');
      startMenuWindow.moveTop();
      startMenuWindow.show();
      app.focus({ steal: true });
      startMenuWindow.focus();
    }
    return { success: true };
  });

  ipcMain.handle('scada:close-start-menu', () => {
    if (startMenuWindow && !startMenuWindow.isDestroyed()) {
      startMenuWindow.hide();
    }
    return { success: true };
  });

  // 向上弹出/隐藏用户菜单窗口 (保证最上层显示，正对底栏“未登录/用户名”按钮上方居中展示)
  ipcMain.handle('scada:toggle-user-menu', (_event, anchor?: { anchorCenterX?: number; anchorLeft?: number; anchorRight?: number }) => {
    if (!userMenuWindow || userMenuWindow.isDestroyed()) {
      createUserMenuWindow();
    }
    if (userMenuWindow.isVisible()) {
      userMenuWindow.hide();
    } else {
      const { screen } = require('electron');
      const primaryDisplay = screen.getPrimaryDisplay();
      const { width: screenWidth, height: screenHeight, x: displayX } = primaryDisplay.bounds;
      const barBounds = (daemonBarWindow && !daemonBarWindow.isDestroyed())
        ? daemonBarWindow.getBounds()
        : { x: displayX, y: screenHeight - 44, width: screenWidth, height: 44 };
      const menuWidth = 210;
      const isUserLogged = Boolean(currentLoggedInUser && currentLoggedInUser.username);
      const menuHeight = isUserLogged ? 136 : 92;
      let targetX = Math.max(10, barBounds.x + barBounds.width - menuWidth - 340);
      if (anchor && typeof anchor.anchorCenterX === 'number' && Number.isFinite(anchor.anchorCenterX)) {
        const centerOnScreen = barBounds.x + anchor.anchorCenterX;
        targetX = Math.round(centerOnScreen - menuWidth / 2);
      }
      const minX = barBounds.x + 10;
      const maxX = barBounds.x + barBounds.width - menuWidth - 10;
      targetX = Math.max(minX, Math.min(maxX, targetX));
      const targetY = barBounds.y - menuHeight - 4;

      userMenuWindow.webContents.send('scada:user-updated', currentLoggedInUser || null);
      userMenuWindow.setBounds({
        x: targetX,
        y: targetY,
        width: menuWidth,
        height: menuHeight
      });
      userMenuWindow.setAlwaysOnTop(true, 'screen-saver');
      userMenuWindow.moveTop();
      userMenuWindow.show();
      userMenuWindow.focus();
    }
    return { success: true };
  });

  ipcMain.handle('scada:close-user-menu', () => {
    if (userMenuWindow && !userMenuWindow.isDestroyed()) {
      userMenuWindow.hide();
    }
    return { success: true };
  });

  // 监听所有渲染进程首帧就绪通知，立即呈现窗口消除黑屏白屏
  ipcMain.on('app:renderer-ready', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || win.isDestroyed()) return;
    // 系统菜单、用户菜单、总控底栏窗口绝不由 renderer-ready 自动最大化或弹出
    if (win === startMenuWindow || win === userMenuWindow || win === daemonBarWindow) {
      return;
    }
    if (!win.isVisible()) {
      showModuleWindowInitial(win);
    }
  });

  ipcMain.handle('scada:open-login', () => {
    // 广播 open:login 到当前焦点窗口或活动模块窗口，作为窗口内最上层普通弹框展示
    let targetWin = BrowserWindow.getFocusedWindow();
    if (!targetWin || targetWin === userMenuWindow || targetWin === startMenuWindow || targetWin === daemonBarWindow) {
      targetWin = moduleWindows.get('monitor-screen') || moduleWindows.get('graphic-editor') || mainWindow;
    }
    if (targetWin && !targetWin.isDestroyed()) {
      targetWin.webContents.send('scada:user-action', 'open:login');
      targetWin.focus();
    } else {
      moduleWindows.forEach((w) => {
        if (!w.isDestroyed()) w.webContents.send('scada:user-action', 'open:login');
      });
    }
    return { success: true };
  });

  ipcMain.handle('scada:close-login', () => {
    return { success: true };
  });

  ipcMain.handle('scada:get-users', async () => {
    if (startupUsersFetchPromise) {
      try {
        await startupUsersFetchPromise;
      } catch {}
    }
    return {
      success: cachedScadaUsers.length > 0,
      users: cachedScadaUsers
    };
  });

  ipcMain.handle('scada:set-users', (_event, users: any[]) => {
    if (Array.isArray(users) && users.length > 0) {
      cachedScadaUsers = users.map((u: any) => ({
        user_id: Number(u.user_id) || 0,
        user_name: String(u.user_name ?? '').trim(),
        user_alias: String(u.user_alias ?? '').trim(),
        user_privilege: String(u.user_privilege ?? '').trim()
      }));
      broadcastScadaUsers(cachedScadaUsers);
    }
    return { success: true, count: cachedScadaUsers.length };
  });

  ipcMain.handle('scada:get-current-user', () => {
    return currentLoggedInUser && currentLoggedInUser.username ? currentLoggedInUser : null;
  });

  ipcMain.handle('scada:user-logged-in', (_event, user: any) => {
    currentLoggedInUser = (user && user.username) ? user : null;
    if (daemonBarWindow && !daemonBarWindow.isDestroyed()) {
      daemonBarWindow.webContents.send('scada:user-updated', user);
    }
    if (startMenuWindow && !startMenuWindow.isDestroyed()) {
      startMenuWindow.webContents.send('scada:user-updated', user);
    }
    if (userMenuWindow && !userMenuWindow.isDestroyed()) {
      userMenuWindow.webContents.send('scada:user-updated', user);
    }
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('scada:user-updated', user);
    }
    moduleWindows.forEach((win) => {
      if (!win.isDestroyed()) {
        win.webContents.send('scada:user-updated', user);
      }
    });
    return { success: true };
  });

  ipcMain.handle('scada:user-action', (_event, action: string) => {
    if (userMenuWindow && !userMenuWindow.isDestroyed()) {
      userMenuWindow.hide();
    }
    if (startMenuWindow && !startMenuWindow.isDestroyed()) {
      startMenuWindow.hide();
    }
    if (action === 'open:login') {
      let targetWin = BrowserWindow.getFocusedWindow();
      if (!targetWin || targetWin === userMenuWindow || targetWin === startMenuWindow || targetWin === daemonBarWindow) {
        targetWin = moduleWindows.get('monitor-screen') || moduleWindows.get('graphic-editor') || mainWindow;
        if (!targetWin || targetWin.isDestroyed()) {
          for (const w of moduleWindows.values()) {
            if (!w.isDestroyed() && w.isVisible()) {
              targetWin = w;
              break;
            }
          }
        }
      }
      if (targetWin && !targetWin.isDestroyed()) {
        targetWin.webContents.send('scada:user-action', 'open:login');
        targetWin.focus();
      } else {
        moduleWindows.forEach((w) => {
          if (!w.isDestroyed()) w.webContents.send('scada:user-action', 'open:login');
        });
      }
      return { success: true };
    }
    if (action === 'logout') {
      currentLoggedInUser = null;
      if (daemonBarWindow && !daemonBarWindow.isDestroyed()) {
        daemonBarWindow.webContents.send('scada:user-action', 'logout');
      }
      if (startMenuWindow && !startMenuWindow.isDestroyed()) {
        startMenuWindow.webContents.send('scada:user-action', 'logout');
      }
      if (userMenuWindow && !userMenuWindow.isDestroyed()) {
        userMenuWindow.webContents.send('scada:user-action', 'logout');
      }
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('scada:user-action', 'logout');
      }
      moduleWindows.forEach((win) => {
        if (!win.isDestroyed()) {
          win.webContents.send('scada:user-action', 'logout');
        }
      });
      return { success: true };
    }
    return { success: true };
  });

  ipcMain.handle('scada:exit-app', () => {
    exitAllScadaProcesses();
  });

  // System Info
  ipcMain.handle('app:get-system-info', () => {
    return {
      isElectron: true,
      platform: process.platform, // 'win32' | 'linux' | 'darwin'
      arch: process.arch,
      electronVersion: process.versions.electron,
      chromeVersion: process.versions.chrome,
      nodeVersion: process.versions.node,
      appVersion: app.getVersion()
    };
  });

  // Native Save File Dialog
  ipcMain.handle('dialog:save-file', async (event, payload: { data: string; defaultName?: string; filters?: any[] }) => {
    const callerWin = BrowserWindow.fromWebContents(event.sender) || mainWindow;
    if (!callerWin) return { success: false, error: 'No active window' };

    const { defaultName = 'scada-project.json', filters = [{ name: 'JSON Project', extensions: ['json'] }] } = payload;

    const result = await dialog.showSaveDialog(callerWin, {
      title: '导出大屏工程文件',
      defaultPath: defaultName,
      filters
    });

    if (result.canceled || !result.filePath) {
      return { success: false, canceled: true };
    }

    try {
      await fs.promises.writeFile(result.filePath, payload.data, 'utf-8');
      return { success: true, filePath: result.filePath };
    } catch (err: any) {
      return { success: false, error: err?.message || 'Failed to write file' };
    }
  });

  // Native Open File Dialog
  ipcMain.handle('dialog:open-file', async (event, payload?: { filters?: any[] }) => {
    const callerWin = BrowserWindow.fromWebContents(event.sender) || mainWindow;
    if (!callerWin) return { success: false, error: 'No active window' };

    const { filters = [{ name: 'SCADA JSON Project', extensions: ['json', 'txt'] }] } = payload || {};

    const result = await dialog.showOpenDialog(callerWin, {
      title: '打开大屏工程文件',
      properties: ['openFile'],
      filters
    });

    if (result.canceled || result.filePaths.length === 0) {
      return { success: false, canceled: true };
    }

    try {
      const filePath = result.filePaths[0];
      const content = await fs.promises.readFile(filePath, 'utf-8');
      return { success: true, filePath, content };
    } catch (err: any) {
      return { success: false, error: err?.message || 'Failed to read file' };
    }
  });

  // Window Controls
  ipcMain.handle('window:minimize', (event) => {
    const callerWin = BrowserWindow.fromWebContents(event.sender) || mainWindow;
    if (callerWin && !callerWin.isDestroyed()) callerWin.minimize();
  });

  ipcMain.handle('window:maximize', (event) => {
    const callerWin = BrowserWindow.fromWebContents(event.sender) || mainWindow;
    if (callerWin && !callerWin.isDestroyed()) {
      if (callerWin.isMaximized()) {
        callerWin.unmaximize();
      } else {
        callerWin.maximize();
      }
    }
  });

  ipcMain.handle('window:is-maximized', (event) => {
    const callerWin = BrowserWindow.fromWebContents(event.sender) || mainWindow;
    return callerWin && !callerWin.isDestroyed() ? callerWin.isMaximized() : false;
  });

  ipcMain.handle('window:close', (event) => {
    const callerWin = BrowserWindow.fromWebContents(event.sender) || mainWindow;
    if (callerWin && !callerWin.isDestroyed()) {
      setImmediate(() => {
        if (!callerWin.isDestroyed()) callerWin.close();
      });
    }
  });

  ipcMain.handle('window:toggle-fullscreen', (event) => {
    isGlobalScadaFullscreen = !isGlobalScadaFullscreen;

    const { screen } = require('electron');
    const primaryDisplay = screen.getPrimaryDisplay();
    const { width: screenWidth, height: screenHeight } = primaryDisplay.bounds;
    const barHeight = 44;

    // 核心保证：总控底栏永远固定在最底部 (0, screenHeight - 44, screenWidth, 44)，且保持最上层显示
    if (daemonBarWindow && !daemonBarWindow.isDestroyed()) {
      daemonBarWindow.setBounds({
        x: 0,
        y: screenHeight - barHeight,
        width: screenWidth,
        height: barHeight
      });
      daemonBarWindow.setAlwaysOnTop(true, 'screen-saver');
      daemonBarWindow.show();
    }

    // 联动调整所有打开的子模块窗口，并广播全局全屏状态
    moduleWindows.forEach((win) => {
      if (!win.isDestroyed()) {
        if (isGlobalScadaFullscreen) {
          if (!win.isMaximized()) {
            win.maximize();
          }
        }
        win.webContents.send('scada:fullscreen-state', isGlobalScadaFullscreen);
      }
    });

    if (mainWindow && !mainWindow.isDestroyed()) {
      if (isGlobalScadaFullscreen && !mainWindow.isMaximized()) {
        mainWindow.maximize();
      }
      mainWindow.webContents.send('scada:fullscreen-state', isGlobalScadaFullscreen);
    }

    return isGlobalScadaFullscreen;
  });

  // External shell opener
  ipcMain.handle('app:open-external', (_event, url: string) => {
    shell.openExternal(url);
  });

  // ---------------- SCADA Screen JSON Files Disk Storage IPC (graph/ 路径写死) ----------------
  const getScreensDir = () => {
    const execDir = app.isPackaged ? path.dirname(process.execPath) : process.cwd();
    const dir = path.resolve(execDir, 'graph');
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    return dir;
  };

  const getGraphConfigFile = () => {
    return path.join(getScreensDir(), '.graph_config.json');
  };

  const isValidScreenJson = (parsed: any, filename: string): boolean => {
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false;
    if (filename.startsWith('.')) return false;
    const hasScreen = parsed.screen && typeof parsed.screen === 'object';
    const hasComps = Array.isArray(parsed.components);
    if (!hasScreen && !hasComps) return false;
    if (hasScreen) {
      if (typeof parsed.screen.width === 'number' && (isNaN(parsed.screen.width) || parsed.screen.width <= 0)) return false;
      if (typeof parsed.screen.height === 'number' && (isNaN(parsed.screen.height) || parsed.screen.height <= 0)) return false;
    }
    const name = (parsed.name || parsed.screen?.name || filename.replace(/\.json$/i, '')).trim();
    if (!name) return false;
    return true;
  };

  ipcMain.handle('screens:get-config', () => {
    const dir = getScreensDir();
    let files: any[] = [];
    try {
      files = fs.readdirSync(dir)
        .filter(f => f.toLowerCase().endsWith('.json') && !f.startsWith('.'))
        .map(f => {
          const stat = fs.statSync(path.join(dir, f));
          let isValid = false;
          try {
            const raw = fs.readFileSync(path.join(dir, f), 'utf-8');
            isValid = isValidScreenJson(JSON.parse(raw), f);
          } catch {}
          return {
            filename: f,
            screenName: f.replace(/\.json$/i, ''),
            sizeBytes: stat.size,
            updatedAt: stat.mtime.toISOString(),
            isValid
          };
        });
    } catch {}

    let indexScreen = { indexScreenName: '', indexScreenId: '' };
    try {
      const cfgPath = getGraphConfigFile();
      if (fs.existsSync(cfgPath)) {
        indexScreen = JSON.parse(fs.readFileSync(cfgPath, 'utf-8'));
      }
    } catch {}

    return {
      storageDir: 'graph',
      absolutePath: dir,
      fileCount: files.filter(f => f.isValid).length,
      files,
      indexScreen
    };
  });

  ipcMain.handle('screens:get-index-screen', () => {
    try {
      const cfgPath = getGraphConfigFile();
      if (fs.existsSync(cfgPath)) {
        return JSON.parse(fs.readFileSync(cfgPath, 'utf-8'));
      }
    } catch {}
    return { indexScreenName: '', indexScreenId: '' };
  });

  ipcMain.handle('screens:set-index-screen', (_event, payload: { indexScreenName: string; indexScreenId: string }) => {
    try {
      const cfgPath = getGraphConfigFile();
      fs.writeFileSync(cfgPath, JSON.stringify({
        indexScreenName: payload.indexScreenName || '',
        indexScreenId: payload.indexScreenId || '',
        updatedAt: new Date().toISOString()
      }, null, 2), 'utf-8');
      return { success: true };
    } catch (e: any) {
      return { success: false, error: e?.message };
    }
  });

  ipcMain.handle('screens:load-all', async () => {
    const dir = getScreensDir();
    const loadedScreens: any[] = [];
    const validFiles: string[] = [];
    const renamedHints: Record<string, string> = {};
    const usedIds = new Set<string>();
    try {
      const files = fs.readdirSync(dir)
        .filter(f => f.toLowerCase().endsWith('.json') && !f.startsWith('.'))
        .sort((a, b) => a.localeCompare(b, 'zh-CN'));
      for (const file of files) {
        try {
          const content = await fs.promises.readFile(path.join(dir, file), 'utf-8');
          const parsed = JSON.parse(content);
          if (!isValidScreenJson(parsed, file)) {
            continue;
          }
          const fileBaseName = file.replace(/\.json$/i, '').trim();
          const internalName = String(parsed.name || parsed.screen?.name || '').trim();
          // 一切以 graph 目录下的真实文件名为准
          const screenName = fileBaseName || internalName;
          if (internalName && screenName && internalName !== screenName) {
            renamedHints[screenName] = internalName;
          }
          let screenId = String(parsed.id || parsed.screen?.id || `screen-${Date.now()}`).trim();
          if (!screenId || usedIds.has(screenId)) {
            screenId = `${screenId || 'screen'}__${fileBaseName}`;
          }
          usedIds.add(screenId);
          const screenConfig = parsed.screen || { id: screenId, name: screenName, width: 1920, height: 1080 };
          screenConfig.id = screenId;
          screenConfig.name = screenName;
          loadedScreens.push({
            id: screenId,
            name: screenName,
            description: parsed.description || '',
            screen: screenConfig,
            components: Array.isArray(parsed.components) ? parsed.components : []
          });
          validFiles.push(file);
        } catch {}
      }
    } catch {}

    // 确保 graph 下至少有一个合理的 JSON
    if (loadedScreens.length === 0) {
      const defaultScreen = {
        id: 'screen-10kv-main',
        name: '10kV配电室一次系统接线图',
        description: '系统默认保底标准大屏',
        version: '2.0.0',
        updatedAt: new Date().toISOString(),
        screen: {
          id: 'screen-10kv-main',
          name: '10kV配电室一次系统接线图',
          width: 1920,
          height: 1080,
          backgroundColor: '#040914',
          backgroundGrid: true,
          gridSize: 20,
          gridColor: 'rgba(0, 242, 255, 0.22)',
          theme: 'cyber-dark'
        },
        components: []
      };
      try {
        const p = path.join(dir, '10kV配电室一次系统接线图.json');
        await fs.promises.writeFile(p, JSON.stringify(defaultScreen, null, 2), 'utf-8');
        loadedScreens.push(defaultScreen);
        validFiles.push('10kV配电室一次系统接线图.json');
      } catch {}
    }

    // 同步校对 .graph_config.json 中的主索引画面名称
    try {
      const cfgPath = getGraphConfigFile();
      if (fs.existsSync(cfgPath)) {
        const idxCfg = JSON.parse(fs.readFileSync(cfgPath, 'utf-8'));
        const matched = loadedScreens.find(
          (s: any) =>
            (idxCfg.indexScreenId && s.id === idxCfg.indexScreenId) ||
            (idxCfg.indexScreenName && renamedHints[s.name]?.toLowerCase() === String(idxCfg.indexScreenName).trim().toLowerCase())
        );
        if (matched && matched.name !== idxCfg.indexScreenName) {
          fs.writeFileSync(cfgPath, JSON.stringify({
            indexScreenName: matched.name,
            indexScreenId: matched.id,
            updatedAt: new Date().toISOString()
          }, null, 2), 'utf-8');
        }
      }
    } catch {}

    return { success: true, screens: loadedScreens, storageDir: dir, count: loadedScreens.length, files: validFiles, renamedHints };
  });

  const broadcastScreensUpdated = (senderId: number | undefined, info: { screenId?: string; screenName?: string }) => {
    if (mainWindow && !mainWindow.isDestroyed() && mainWindow.webContents.id !== senderId) {
      mainWindow.webContents.send('scada:screens-updated', info);
    }
    moduleWindows.forEach((w) => {
      if (!w.isDestroyed() && w.webContents.id !== senderId) {
        w.webContents.send('scada:screens-updated', info);
      }
    });
  };

  ipcMain.handle('screens:save-all', async (_event, screens: any) => {
    return { success: true, count: Array.isArray(screens) ? screens.length : 0 };
  });

  ipcMain.handle('screens:rename', async (event, payload: { oldName: string; newName: string; screenId?: string }) => {
    try {
      const dir = getScreensDir();
      const rawOld = String(payload?.oldName || '').trim();
      const rawNew = String(payload?.newName || '').trim();
      if (!rawOld || !rawNew) {
        return { success: false, error: '原名称与新名称不能为空' };
      }
      const oldFname = `${rawOld.replace(/[\\/:*?"<>|]/g, '_').trim()}.json`;
      const newFname = `${rawNew.replace(/[\\/:*?"<>|]/g, '_').trim()}.json`;
      const oldPath = path.join(dir, oldFname);
      const newPath = path.join(dir, newFname);

      if (!fs.existsSync(oldPath)) {
        return { success: true, skipped: true, filename: newFname };
      }

      const isSameCaseInsensitive = path.resolve(oldPath).toLowerCase() === path.resolve(newPath).toLowerCase();
      if (!isSameCaseInsensitive && fs.existsSync(newPath)) {
        return { success: false, error: `目标画面文件「${newFname}」已存在` };
      }

      let parsed: any = null;
      try {
        parsed = JSON.parse(await fs.promises.readFile(oldPath, 'utf-8'));
      } catch {
        return { success: false, error: '原画面文件读取或解析失败' };
      }

      parsed.name = rawNew;
      if (parsed.screen && typeof parsed.screen === 'object') {
        parsed.screen.name = rawNew;
      }
      parsed.updatedAt = new Date().toISOString();

      if (oldPath !== newPath) {
        fs.renameSync(oldPath, newPath);
      }
      await fs.promises.writeFile(newPath, JSON.stringify(parsed, null, 2), 'utf-8');

      broadcastScreensUpdated(event.sender?.id, {
        screenId: payload?.screenId || parsed.id,
        screenName: rawNew
      });

      return { success: true, filename: newFname, storageDir: dir };
    } catch (err: any) {
      console.error('[Electron Main] 重命名画面文件失败:', err);
      return { success: false, error: err?.message || '重命名画面文件异常' };
    }
  });

  ipcMain.handle('screens:notify-updated', async (event, info?: { screenId?: string; screenName?: string }) => {
    broadcastScreensUpdated(event.sender?.id, info || {});
    return { success: true };
  });

  ipcMain.handle('screens:save-one', async (event, payload: { screen?: any; screenJson?: string; oldName?: string }) => {
    try {
      const dir = getScreensDir();
      let s = payload?.screen;
      if (!s && payload?.screenJson) {
        try {
          s = JSON.parse(payload.screenJson);
        } catch (pe: any) {
          return { success: false, error: 'screenJson 解析失败: ' + pe.message };
        }
      } else if (typeof s === 'string') {
        try {
          s = JSON.parse(s);
        } catch (pe: any) {
          return { success: false, error: 'screen 字符串解析失败: ' + pe.message };
        }
      }

      if (!s || typeof s !== 'object') {
        return { success: false, error: '大屏数据格式无效' };
      }

      const rawName = s.name || s.screen?.name || '未命名大屏';
      const safeName = rawName.replace(/[\\/:*?"<>|]/g, '_').trim();
      const newFname = `${safeName}.json`;
      const newPath = path.join(dir, newFname);

      if (payload.oldName && payload.oldName.trim() !== rawName.trim()) {
        const oldFname = `${payload.oldName.replace(/[\\/:*?"<>|]/g, '_').trim()}.json`;
        const oldPath = path.join(dir, oldFname);
        if (fs.existsSync(oldPath) && oldPath !== newPath) {
          try {
            if (path.resolve(oldPath).toLowerCase() === path.resolve(newPath).toLowerCase()) {
              fs.renameSync(oldPath, newPath);
            } else {
              fs.unlinkSync(oldPath);
            }
          } catch {}
        }
      }

      const data = {
        id: s.id || s.screen?.id || `screen-${Date.now()}`,
        name: rawName.trim(),
        description: s.description || '',
        version: s.screen?.version || '2.0.0',
        updatedAt: new Date().toISOString(),
        screen: {
          ...(s.screen || { id: s.id, width: 1920, height: 1080 }),
          id: s.id || s.screen?.id || `screen-${Date.now()}`,
          name: rawName.trim()
        },
        components: Array.isArray(s.components) ? s.components : []
      };

      await fs.promises.writeFile(newPath, JSON.stringify(data, null, 2), 'utf-8');

      // 核心 SCADA 跨模块同步：保存大屏后向其他子模块窗口广播画面更新通知（跳过当前发起保存的窗口自身）
      broadcastScreensUpdated(event.sender?.id, { screenId: data.id, screenName: data.name });

      return { success: true, filename: newFname, storageDir: dir };
    } catch (err: any) {
      console.error('[Electron Main] 保存大屏发生异常:', err);
      return { success: false, error: err?.message || '写入大屏文件异常' };
    }
  });

  ipcMain.handle('screens:delete-one', async (event, name: string) => {
    const dir = getScreensDir();
    const fname = `${(name || '').replace(/[\\/:*?"<>|]/g, '_').trim()}.json`;
    const fpath = path.join(dir, fname);
    if (fs.existsSync(fpath)) {
      try {
        fs.unlinkSync(fpath);
        broadcastScreensUpdated(event.sender?.id, { screenName: name });
        return { success: true, filename: fname };
      } catch {}
    }
    return { success: false, filename: fname };
  });

  ipcMain.handle('screens:open-dir', async () => {
    const dir = getScreensDir();
    try {
      await shell.openPath(dir);
      return { success: true, dir };
    } catch (e: any) {
      return { success: false, error: e?.message };
    }
  });

  // ---------------- SCADA Base Config Disk Storage IPC (cfg/base.json 与 graph 同级) ----------------
  const getCfgDir = () => {
    const execDir = app.isPackaged ? path.dirname(process.execPath) : process.cwd();
    const dir = path.resolve(execDir, 'cfg');
    if (!fs.existsSync(dir)) {
      try { fs.mkdirSync(dir, { recursive: true }); } catch {}
    }
    return dir;
  };

  const getBaseConfigFile = () => {
    const cfgDir = getCfgDir();
    const baseFile = path.join(cfgDir, 'base.json');
    if (!fs.existsSync(baseFile)) {
      try {
        fs.writeFileSync(baseFile, JSON.stringify({
          SAFE_DATA_START: "2025-05-06",
          ICON_NAME: "",
          description: "GE-SCADA 现场基础运行配置文件 (支持工程师现场配置安全运行起始日期与站所基础参数)",
          station_name: "智能变电站"
        }, null, 2), 'utf-8');
      } catch (err) {
        console.warn('[Electron] 初始化 cfg/base.json 失败:', err);
      }
    }
    return baseFile;
  };

  // 凝思与桌面运行启动时，自动在磁盘 graph 同级目录下确保 cfg 目录与 base.json
  getBaseConfigFile();

  ipcMain.handle('cfg:get-base', () => {
    try {
      const baseFile = getBaseConfigFile();
      if (fs.existsSync(baseFile)) {
        const raw = fs.readFileSync(baseFile, 'utf-8');
        return { success: true, data: JSON.parse(raw) };
      }
    } catch (err: any) {
      return { success: false, error: err?.message || '读取 base.json 失败' };
    }
    return { success: true, data: { SAFE_DATA_START: "2025-05-06" } };
  });

  ipcMain.handle('cfg:save-base', (_event: any, payload: any) => {
    try {
      const baseFile = getBaseConfigFile();
      let current: any = { SAFE_DATA_START: "2025-05-06" };
      if (fs.existsSync(baseFile)) {
        try { current = JSON.parse(fs.readFileSync(baseFile, 'utf-8')); } catch {}
      }
      const merged = { ...current, ...payload };
      fs.writeFileSync(baseFile, JSON.stringify(merged, null, 2), 'utf-8');
      return { success: true, data: merged };
    } catch (err: any) {
      return { success: false, error: err?.message || '写入 base.json 失败' };
    }
  });

  // ---------------- SCADA Report JSON Files Disk Storage IPC (report/ 目录，与 graph 同级) ----------------
  const getReportsDir = () => {
    const execDir = app.isPackaged ? path.dirname(process.execPath) : process.cwd();
    const dir = path.resolve(execDir, 'report');
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    return dir;
  };
  getReportsDir();

  const sanitizeReportName = (name: string) => {
    const cleaned = String(name || '').replace(/[\\/:*?"<>|]/g, '_').trim();
    return cleaned || '未命名报表';
  };

  ipcMain.handle('reports:load-all', async () => {
    const dir = getReportsDir();
    const reports: any[] = [];
    const files: string[] = [];
    try {
      const entries = fs.readdirSync(dir).filter(f => f.toLowerCase().endsWith('.json') && !f.startsWith('.'));
      for (const filename of entries) {
        const fullPath = path.join(dir, filename);
        try {
          const raw = await fs.promises.readFile(fullPath, 'utf-8');
          const parsed = JSON.parse(raw);
          if (
            parsed &&
            typeof parsed === 'object' &&
            !Array.isArray(parsed) &&
            typeof parsed.rowCount === 'number' &&
            typeof parsed.colCount === 'number' &&
            parsed.cells &&
            typeof parsed.cells === 'object'
          ) {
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
          }
        } catch {}
      }
      reports.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
      return { success: true, reports, storageDir: 'report', absolutePath: dir, count: reports.length, files };
    } catch (err: any) {
      return { success: false, reports: [], storageDir: 'report', absolutePath: dir, count: 0, files: [], error: err?.message || '读取 report 目录失败' };
    }
  });

  ipcMain.handle('reports:save-one', async (_event, payload: { report?: any; oldName?: string }) => {
    try {
      const dir = getReportsDir();
      const doc = payload?.report;
      if (!doc || typeof doc !== 'object') {
        return { success: false, error: '报表数据无效' };
      }
      const currentName = String(doc.name || '').trim();
      if (!currentName) {
        return { success: false, error: '报表名称不能为空' };
      }
      const newFilename = `${sanitizeReportName(currentName)}.json`;
      const newPath = path.join(dir, newFilename);

      if (payload?.oldName && payload.oldName.trim() && payload.oldName.trim() !== currentName) {
        const oldFilename = `${sanitizeReportName(payload.oldName.trim())}.json`;
        const oldPath = path.join(dir, oldFilename);
        if (fs.existsSync(oldPath) && oldPath !== newPath) {
          try { fs.unlinkSync(oldPath); } catch {}
        }
      }

      const dataToSave = {
        ...doc,
        id: doc.id || `report_${Date.now()}`,
        name: currentName,
        filename: newFilename,
        updatedAt: new Date().toISOString()
      };
      await fs.promises.writeFile(newPath, JSON.stringify(dataToSave, null, 2), 'utf-8');
      return { success: true, filename: newFilename, filePath: newPath, report: dataToSave };
    } catch (err: any) {
      return { success: false, error: err?.message || '保存报表文件失败' };
    }
  });

  ipcMain.handle('reports:rename', async (_event, payload: { oldName: string; newName: string }) => {
    try {
      const dir = getReportsDir();
      const oldName = String(payload?.oldName || '').trim();
      const newName = String(payload?.newName || '').trim();
      if (!oldName || !newName) {
        return { success: false, error: '原名称与新名称均不能为空' };
      }
      const oldFilename = `${sanitizeReportName(oldName)}.json`;
      const newFilename = `${sanitizeReportName(newName)}.json`;
      const oldPath = path.join(dir, oldFilename);
      const newPath = path.join(dir, newFilename);
      if (!fs.existsSync(oldPath)) {
        return { success: false, error: `未找到原报表文件: ${oldFilename}` };
      }
      if (oldPath !== newPath && fs.existsSync(newPath)) {
        return { success: false, error: `报表「${newName}」已存在` };
      }
      const raw = await fs.promises.readFile(oldPath, 'utf-8');
      const parsed = JSON.parse(raw);
      parsed.name = newName;
      parsed.filename = newFilename;
      parsed.updatedAt = new Date().toISOString();
      await fs.promises.writeFile(newPath, JSON.stringify(parsed, null, 2), 'utf-8');
      if (oldPath !== newPath && fs.existsSync(oldPath)) {
        await fs.promises.unlink(oldPath);
      }
      return { success: true, filename: newFilename };
    } catch (err: any) {
      return { success: false, error: err?.message || '重命名报表失败' };
    }
  });

  ipcMain.handle('reports:delete-one', async (_event, reportName: string) => {
    try {
      const dir = getReportsDir();
      const trimmed = String(reportName || '').trim();
      if (!trimmed) return { success: false, error: '未指定报表名称' };
      const fname = trimmed.toLowerCase().endsWith('.json') ? trimmed : `${sanitizeReportName(trimmed)}.json`;
      const fullPath = path.join(dir, fname);
      if (fs.existsSync(fullPath)) {
        await fs.promises.unlink(fullPath);
      }
      return { success: true, filename: fname };
    } catch (err: any) {
      return { success: false, error: err?.message || '删除报表失败' };
    }
  });

  ipcMain.handle('reports:open-dir', async () => {
    const dir = getReportsDir();
    try {
      await shell.openPath(dir);
      return { success: true, dir };
    } catch (err: any) {
      return { success: false, error: err?.message };
    }
  });

  // ---------------- SCADA Template JSON Files Disk Storage IPC (model/ 目录) ----------------
  const getModelsDir = () => {
    const execDir = app.isPackaged ? path.dirname(process.execPath) : process.cwd();
    const dir = path.resolve(execDir, 'model');
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    return dir;
  };

  ipcMain.handle('models:load-all', async () => {
    const dir = getModelsDir();
    const models: any[] = [];
    const files: string[] = [];

    try {
      const list = fs.readdirSync(dir).filter(f => f.toLowerCase().endsWith('.json') && !f.startsWith('.'));
      for (const filename of list) {
        const filePath = path.join(dir, filename);
        try {
          const raw = await fs.promises.readFile(filePath, 'utf-8');
          const parsed = JSON.parse(raw);
          if (parsed && typeof parsed === 'object') {
            const name = (parsed.name || parsed.screen?.name || filename.replace(/\.json$/i, '')).trim();
            const id = parsed.id || `model-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
            models.push({
              id,
              name,
              description: parsed.description || '',
              category: parsed.category || '自定义模板',
              tags: Array.isArray(parsed.tags) ? parsed.tags : ['自定义模板'],
              version: parsed.version || '2.0.0',
              updatedAt: parsed.updatedAt || new Date().toISOString(),
              filename,
              screen: parsed.screen || {
                id: `screen-${id}`,
                name,
                width: 1920,
                height: 1080,
                backgroundColor: '#040914'
              },
              components: Array.isArray(parsed.components) ? parsed.components : [],
              datasets: Array.isArray(parsed.datasets) ? parsed.datasets : []
            });
            files.push(filename);
          }
        } catch (e) {
          console.warn(`[Electron Main] 解析模板文件失败: ${filename}`, e);
        }
      }
    } catch (err) {
      console.error('[Electron Main] 读取 model 目录失败:', err);
    }

    return {
      success: true,
      models,
      storageDir: dir,
      count: models.length,
      files
    };
  });

  ipcMain.handle('models:save-one', async (_event, payload: any) => {
    try {
      const dir = getModelsDir();
      const name = (payload?.name || '').trim();
      if (!name) {
        return { success: false, error: '模板名称不能为空' };
      }

      const safeName = name.replace(/[\\/:*?"<>|]/g, '_').trim();
      const filename = `${safeName}.json`;
      const filePath = path.join(dir, filename);

      const modelToSave = {
        id: payload.id || `model-${Date.now()}`,
        name,
        description: payload.description || '自定义模板',
        category: payload.category || '自定义模板',
        tags: Array.isArray(payload.tags) && payload.tags.length > 0 ? payload.tags : ['自定义模板'],
        version: payload.version || '2.0.0',
        updatedAt: new Date().toISOString(),
        filename,
        screen: {
          ...(payload.screen || {}),
          name
        },
        components: Array.isArray(payload.components) ? payload.components : [],
        datasets: Array.isArray(payload.datasets) ? payload.datasets : []
      };

      await fs.promises.writeFile(filePath, JSON.stringify(modelToSave, null, 2), 'utf-8');
      return { success: true, filename, name, model: modelToSave };
    } catch (err: any) {
      console.error('[Electron Main] 保存模板失败:', err);
      return { success: false, error: err?.message || '保存模板异常' };
    }
  });

  ipcMain.handle('models:delete-one', async (_event, name: string) => {
    try {
      const dir = getModelsDir();
      const safeName = (name || '').replace(/[\\/:*?"<>|]/g, '_').trim();
      const filename = `${safeName}.json`;
      const filePath = path.join(dir, filename);
      if (fs.existsSync(filePath)) {
        await fs.promises.unlink(filePath);
        return { success: true, filename };
      }
      return { success: false, error: `未找到模板文件: ${filename}` };
    } catch (err: any) {
      return { success: false, error: err?.message || '删除模板异常' };
    }
  });

  // ---------------- SCADA Custom Cells JSON Files Disk Storage IPC (cell/ 目录) ----------------
  const getCellsDir = () => {
    const execDir = app.isPackaged ? path.dirname(process.execPath) : process.cwd();
    const dir = path.resolve(execDir, 'cell');
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    return dir;
  };

  ipcMain.handle('cells:load-all', async () => {
    const dir = getCellsDir();
    const cells: any[] = [];
    const files: string[] = [];

    try {
      const list = fs.readdirSync(dir).filter(f => f.toLowerCase().endsWith('.json') && !f.startsWith('.'));
      for (const filename of list) {
        const fullPath = path.join(dir, filename);
        try {
          const content = await fs.promises.readFile(fullPath, 'utf-8');
          const parsed = JSON.parse(content);
          if (parsed && (parsed.id || parsed.name)) {
            parsed.filename = filename;
            cells.push(parsed);
            files.push(filename);
          }
        } catch (e: any) {
          console.warn(`[Electron Main] 读取图元文件失败: ${filename}`, e.message);
        }
      }
    } catch (err: any) {
      console.error('[Electron Main] 读取 cell 目录失败:', err);
    }

    return {
      success: true,
      cells,
      storageDir: dir,
      count: cells.length,
      files
    };
  });

  ipcMain.handle('cells:save-one', async (_event, cellData: any) => {
    try {
      const dir = getCellsDir();
      if (!cellData || !cellData.name) {
        return { success: false, error: '图元名称不能为空' };
      }

      const rawName = String(cellData.name).trim();
      const safeName = rawName.replace(/[\\/:*?"<>|]/g, '_').trim();
      const filename = `${safeName}.json`;
      const fullPath = path.join(dir, filename);

      const payloadToSave = {
        ...cellData,
        id: cellData.id || `cell-${Date.now()}`,
        name: rawName,
        filename,
        updatedAt: new Date().toISOString()
      };

      await fs.promises.writeFile(fullPath, JSON.stringify(payloadToSave, null, 2), 'utf-8');
      return { success: true, filename, cell: payloadToSave };
    } catch (err: any) {
      console.error('[Electron Main] 保存图元失败:', err);
      return { success: false, error: err?.message || '保存图元失败' };
    }
  });

  ipcMain.handle('cells:delete-one', async (_event, cellIdentifier: string) => {
    try {
      const dir = getCellsDir();
      if (!cellIdentifier) {
        return { success: false, error: '未指定图元名称或ID' };
      }
      if (!fs.existsSync(dir)) {
        return { success: true };
      }

      const trimmed = String(cellIdentifier).trim();
      const raw = trimmed.replace(/\.json$/i, '');
      const safeName = raw.replace(/[\\/:*?"<>|]/g, '_').trim();

      // 1. 尝试直接文件名匹配
      const candidateFilenames = [
        trimmed,
        trimmed.toLowerCase().endsWith('.json') ? trimmed : `${trimmed}.json`,
        `${safeName}.json`
      ];

      for (const fn of candidateFilenames) {
        const fullPath = path.join(dir, fn);
        if (fs.existsSync(fullPath)) {
          await fs.promises.unlink(fullPath);
          return { success: true, filename: fn };
        }
      }

      // 2. 遍历匹配 JSON 内部结构
      const files = fs.readdirSync(dir).filter(f => f.toLowerCase().endsWith('.json') && !f.startsWith('.'));
      for (const file of files) {
        const fullPath = path.join(dir, file);
        try {
          const content = await fs.promises.readFile(fullPath, 'utf-8');
          const parsed = JSON.parse(content);
          const nameWithoutExt = file.replace(/\.json$/i, '').trim();
          if (
            parsed.id === trimmed ||
            parsed.name === trimmed ||
            parsed.filename === trimmed ||
            nameWithoutExt === trimmed ||
            nameWithoutExt.toLowerCase() === trimmed.toLowerCase()
          ) {
            await fs.promises.unlink(fullPath);
            return { success: true, filename: file };
          }
        } catch {}
      }

      return { success: true };
    } catch (err: any) {
      return { success: false, error: err?.message || '删除图元失败' };
    }
  });

  // ---------------- SCADA Dynamic Datasets & Tag Tables JSON Disk Storage IPC (data/ 目录) ----------------
  const getDataDir = () => {
    const execDir = app.isPackaged ? path.dirname(process.execPath) : process.cwd();
    const dir = path.resolve(execDir, 'data');
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    return dir;
  };

  ipcMain.handle('data:load-all', async () => {
    const dir = getDataDir();
    const datasets: any[] = [];
    const files: string[] = [];

    try {
      const list = fs.readdirSync(dir).filter(f => f.toLowerCase().endsWith('.json') && !f.startsWith('.'));
      for (const filename of list) {
        const fullPath = path.join(dir, filename);
        try {
          const content = await fs.promises.readFile(fullPath, 'utf-8');
          const parsed = JSON.parse(content);
          if (parsed && (parsed.id || parsed.name || Array.isArray(parsed.devices))) {
            parsed.filename = filename;
            datasets.push(parsed);
            files.push(filename);
          }
        } catch (e: any) {
          console.warn(`[Electron Main] 解析数据集文件 ${filename} 失败:`, e.message);
        }
      }

      return {
        success: true,
        datasets,
        files,
        storageDir: dir
      };
    } catch (err: any) {
      return { success: false, datasets: [], files: [], error: err?.message || '读取 data 目录异常' };
    }
  });

  ipcMain.handle('data:save-one', async (_event, datasetData: any) => {
    try {
      const dir = getDataDir();
      if (!datasetData || typeof datasetData !== 'object') {
        return { success: false, error: '数据集数据无效' };
      }
      const rawName = (datasetData.name || datasetData.id || '数据集').trim();
      const safeName = rawName.replace(/[\\/:*?"<>|]/g, '_').trim();
      const filename = `${safeName}.json`;
      const fullPath = path.join(dir, filename);

      const datasetToSave = {
        ...datasetData,
        filename,
        updatedAt: new Date().toISOString()
      };

      await fs.promises.writeFile(fullPath, JSON.stringify(datasetToSave, null, 2), 'utf-8');
      return { success: true, filename, dataset: datasetToSave };
    } catch (err: any) {
      return { success: false, error: err?.message || '保存数据集文件异常' };
    }
  });

  ipcMain.handle('data:delete-one', async (_event, identifier: string) => {
    try {
      const dir = getDataDir();
      if (!identifier) {
        return { success: false, error: '未指定数据集标识' };
      }
      if (!fs.existsSync(dir)) return { success: true };

      const trimmed = String(identifier).trim();
      const safeName = trimmed.replace(/\.json$/i, '').replace(/[\\/:*?"<>|]/g, '_').trim();

      const candidateFilenames = [
        trimmed,
        trimmed.toLowerCase().endsWith('.json') ? trimmed : `${trimmed}.json`,
        `${safeName}.json`
      ];

      for (const fn of candidateFilenames) {
        const fullPath = path.join(dir, fn);
        if (fs.existsSync(fullPath)) {
          await fs.promises.unlink(fullPath);
          return { success: true, filename: fn };
        }
      }

      const files = fs.readdirSync(dir).filter(f => f.toLowerCase().endsWith('.json') && !f.startsWith('.'));
      for (const file of files) {
        const fullPath = path.join(dir, file);
        try {
          const content = await fs.promises.readFile(fullPath, 'utf-8');
          const parsed = JSON.parse(content);
          const nameWithoutExt = file.replace(/\.json$/i, '').trim();
          if (
            parsed.id === trimmed ||
            parsed.name === trimmed ||
            nameWithoutExt === trimmed ||
            nameWithoutExt.toLowerCase() === trimmed.toLowerCase()
          ) {
            await fs.promises.unlink(fullPath);
            return { success: true, filename: file };
          }
        } catch {}
      }

      return { success: true };
    } catch (err: any) {
      return { success: false, error: err?.message || '删除数据集失败' };
    }
  });

  // ---------------- SCADA Global Config JSON File Storage IPC (data/scada_config.json) ----------------
  const getScadaConfigFilePath = () => {
    const dir = getDataDir();
    return path.join(dir, 'scada_config.json');
  };

  ipcMain.handle('scada:get-config-file', async () => {
    try {
      const p = getScadaConfigFilePath();
      if (fs.existsSync(p)) {
        const content = await fs.promises.readFile(p, 'utf-8');
        return { success: true, data: JSON.parse(content), path: p };
      }
      return { success: false, message: 'scada_config.json not found' };
    } catch (e: any) {
      return { success: false, error: e?.message };
    }
  });

  ipcMain.handle('scada:save-config-file', async (_event, payload: any) => {
    try {
      const p = getScadaConfigFilePath();
      let raw = '';
      if (typeof payload === 'string') {
        raw = payload;
      } else if (payload && payload.data) {
        raw = typeof payload.data === 'string' ? payload.data : JSON.stringify(payload.data, null, 2);
      } else {
        raw = JSON.stringify(payload, null, 2);
      }
      await fs.promises.writeFile(p, raw, 'utf-8');
      return { success: true, path: p };
    } catch (e: any) {
      return { success: false, error: e?.message };
    }
  });

  // ================= UDS (Unix Domain Socket / Named Pipe) IPC with C++ Program A =================
  const getUdsSocketPath = () => {
    if (process.platform === 'win32') {
      return process.env.SCADA_NAMED_PIPE || '\\\\.\\pipe\\scada_service_a';
    }
    return process.env.SCADA_UDS_SOCK || '/tmp/scada_service_a.sock';
  };

  // Helper function to send one-off request to C++ Program A via UDS
  const sendUdsRequest = (action: string, payload: any = {}): Promise<any> => {
    return new Promise((resolve, reject) => {
      const socketPath = getUdsSocketPath();
      const client = net.createConnection({ path: socketPath }, () => {
        const msg = JSON.stringify({ action, ...payload, timestamp: Date.now() }) + '\n';
        client.write(msg);
      });

      let buffer = '';
      client.on('data', (data) => {
        buffer += data.toString();
        if (buffer.includes('\n')) {
          const lines = buffer.split('\n');
          try {
            const parsed = JSON.parse(lines[0]);
            client.end();
            resolve(parsed);
          } catch (e) {
            client.end();
            resolve({ raw: lines[0] });
          }
        }
      });

      client.on('error', (err) => {
        // Program A is not running or socket does not exist -> reject to let fallback activate
        reject(err);
      });

      client.setTimeout(2500, () => {
        client.destroy();
        reject(new Error('UDS socket request timeout'));
      });
    });
  };

  // 1. 触发获取装置点表信息 (Get Devices & Points via UDS)
  ipcMain.handle('uds:get-devices', async (_event, options) => {
    try {
      const res = await sendUdsRequest('get_devices', options);
      return { success: true, source: 'native_uds', data: res.devices || res.data || res };
    } catch (err: any) {
      // Fallback if C++ program A is offline
      return { 
        success: true, 
        source: 'fallback', 
        error: err.message,
        data: null 
      };
    }
  });

  // 2. 触发获取实时数据 (Trigger Realtime Data via UDS)
  ipcMain.handle('uds:get-realtime', async (_event, options) => {
    try {
      const res = await sendUdsRequest('get_realtime', options);
      return { success: true, source: 'native_uds', data: res.telemetries || res.data || res };
    } catch (err: any) {
      return { 
        success: true, 
        source: 'fallback', 
        error: err.message,
        data: null 
      };
    }
  });

  // 3. 触发获取测点历史数据 (Trigger History Data via UDS)
  ipcMain.handle('uds:get-history', async (_event, payload) => {
    try {
      const res = await sendUdsRequest('get_history', payload);
      return { success: true, source: 'native_uds', data: res.points || res.data || res };
    } catch (err: any) {
      return { 
        success: true, 
        source: 'fallback', 
        error: err.message,
        data: null 
      };
    }
  });

  // 4. 开启/关闭 告警流 (Alarm Stream)
  let alarmStreamClient: net.Socket | null = null;
  ipcMain.handle('uds:start-alarm-stream', async () => {
    if (alarmStreamClient) {
      return { success: true, message: 'Alarm stream already running' };
    }

    const socketPath = getUdsSocketPath();
    try {
      alarmStreamClient = net.createConnection({ path: socketPath }, () => {
        alarmStreamClient?.write(JSON.stringify({ action: 'subscribe_alarms' }) + '\n');
      });

      let buf = '';
      alarmStreamClient.on('data', (chunk) => {
        buf += chunk.toString();
        const lines = buf.split('\n');
        buf = lines.pop() || '';
        for (const line of lines) {
          if (!line.trim()) continue;
          try {
            const alarmEvent = JSON.parse(line);
            if (mainWindow && !mainWindow.isDestroyed()) {
              mainWindow.webContents.send('uds:alarm-event', alarmEvent);
            }
          } catch {}
        }
      });

      alarmStreamClient.on('error', () => {
        alarmStreamClient = null;
      });

      alarmStreamClient.on('close', () => {
        alarmStreamClient = null;
      });

      return { success: true, source: 'native_uds' };
    } catch (err: any) {
      alarmStreamClient = null;
      return { success: false, error: err?.message };
    }
  });

  ipcMain.handle('uds:stop-alarm-stream', async () => {
    if (alarmStreamClient) {
      try {
        alarmStreamClient.write(JSON.stringify({ action: 'unsubscribe_alarms' }) + '\n');
        alarmStreamClient.destroy();
      } catch {}
      alarmStreamClient = null;
    }
    return { success: true };
  });

  // ---------------- 工业常亮防熄屏电源管理 IPC ----------------
  ipcMain.handle('power:get-stay-awake', () => {
    return {
      success: true,
      stayAwake: powerBlockerId !== null && powerSaveBlocker.isStarted(powerBlockerId),
      blockerId: powerBlockerId,
      platform: process.platform,
      isLinxLinux: process.platform === 'linux'
    };
  });

  ipcMain.handle('power:set-stay-awake', (_event, enabled: boolean) => {
    if (enabled) {
      enableIndustrialStayAwake();
    } else {
      if (powerBlockerId !== null && powerSaveBlocker.isStarted(powerBlockerId)) {
        try {
          powerSaveBlocker.stop(powerBlockerId);
        } catch {}
        powerBlockerId = null;
      }
    }
    return {
      success: true,
      stayAwake: powerBlockerId !== null && powerSaveBlocker.isStarted(powerBlockerId)
    };
  });

  // ---------------- 工业黑匣子与重启崩溃诊断 IPC ----------------
  ipcMain.handle('diagnostics:get-status', () => {
    return {
      success: true,
      data: crashMonitor.getDiagnosticData()
    };
  });

  ipcMain.handle('diagnostics:open-logs-dir', async () => {
    const dir = crashMonitor.getLogsDirectoryPath();
    try {
      await shell.openPath(dir);
      return { success: true, dir };
    } catch (e: any) {
      return { success: false, error: e?.message };
    }
  });

  ipcMain.handle('diagnostics:read-report', async () => {
    try {
      const p = path.join(crashMonitor.getLogsDirectoryPath(), 'reboot_diagnosis_report.txt');
      if (fs.existsSync(p)) {
        const content = await fs.promises.readFile(p, 'utf-8');
        return { success: true, content };
      }
      return { success: false, message: '诊断报告尚未生成' };
    } catch (e: any) {
      return { success: false, error: e?.message };
    }
  });

  // ---------------- 系统打印机检索与静默/指定打印 IPC (Electron 原生 CUPS / Win32 Spooler) ----------------
  let isPrintJobInFlight = false;

  ipcMain.handle('printer:list', async (event) => {
    try {
      const callerWin =
        BrowserWindow.fromWebContents(event.sender) ||
        mainWindow ||
        BrowserWindow.getAllWindows().find((w) => !w.isDestroyed()) ||
        null;
      if (!callerWin || callerWin.isDestroyed()) {
        return { success: false, printers: [], error: '未找到可用窗口上下文' };
      }

      const wc: any = callerWin.webContents;
      const listPromise: Promise<any[]> =
        typeof wc.getPrintersAsync === 'function'
          ? wc.getPrintersAsync()
          : Promise.resolve(typeof wc.getPrinters === 'function' ? wc.getPrinters() : []);

      const rawPrinters: any[] = await Promise.race([
        listPromise,
        new Promise<any[]>((_, reject) => setTimeout(() => reject(new Error('检索打印机列表超时')), 5000))
      ]);

      const printers = (Array.isArray(rawPrinters) ? rawPrinters : [])
        .map((p: any) => {
          const opts = p?.options || {};
          const cupsState = String(opts['printer-state'] ?? '');
          const accepting = opts['printer-is-accepting-jobs'];
          const statusNum = Number(p?.status ?? 0);

          let online = true;
          if (process.platform === 'linux') {
            if (
              cupsState === '5' ||
              accepting === 'false' ||
              accepting === false ||
              statusNum === 5
            ) {
              online = false;
            }
          } else if (process.platform === 'win32') {
            // Win32 PRINTER_STATUS flags: PAUSED(0x1) | ERROR(0x2) | OFFLINE(0x80) | NOT_AVAILABLE(0x1000)
            if ((statusNum & (0x1 | 0x2 | 0x80 | 0x1000)) !== 0) {
              online = false;
            }
          }

          return {
            name: String(p?.name || ''),
            displayName: String(p?.displayName || p?.name || ''),
            description: String(p?.description || ''),
            isDefault: Boolean(p?.isDefault),
            status: statusNum,
            online
          };
        })
        .filter((p) => p.name.length > 0)
        .sort((a, b) => {
          if (a.online !== b.online) return a.online ? -1 : 1;
          if (a.isDefault !== b.isDefault) return a.isDefault ? -1 : 1;
          return a.displayName.localeCompare(b.displayName, 'zh-CN');
        });

      return { success: true, printers };
    } catch (e: any) {
      return { success: false, printers: [], error: e?.message || '获取系统打印机列表失败' };
    }
  });

  ipcMain.handle(
    'printer:print',
    async (
      event,
      payload?: {
        deviceName?: string;
        silent?: boolean;
        landscape?: boolean;
        printBackground?: boolean;
        pageSize?: 'A4' | 'A3' | 'Letter';
        copies?: number;
        pageRanges?: Array<{ from: number; to: number }>;
        htmlContent?: string;
      }
    ) => {
      if (isPrintJobInFlight) {
        return { success: false, error: '当前有打印指令正在发送，请稍候勿重复提交' };
      }
      isPrintJobInFlight = true;

      let printWin: BrowserWindow | null = null;
      let tmpHtmlPath: string | null = null;

      try {
        const callerWin =
          BrowserWindow.fromWebContents(event.sender) ||
          mainWindow ||
          BrowserWindow.getAllWindows().find((w) => !w.isDestroyed()) ||
          null;

        const deviceName = typeof payload?.deviceName === 'string' ? payload.deviceName.trim() : '';
        const silent = typeof payload?.silent === 'boolean' ? payload.silent : Boolean(deviceName);
        const printOptions: any = {
          silent,
          printBackground: payload?.printBackground ?? true
        };
        if (deviceName) {
          printOptions.deviceName = deviceName;
        }
        if (typeof payload?.landscape === 'boolean') {
          printOptions.landscape = payload.landscape;
        }
        if (payload?.pageSize) {
          printOptions.pageSize = payload.pageSize;
        }
        if (typeof payload?.copies === 'number' && Number.isFinite(payload.copies) && payload.copies > 1) {
          printOptions.copies = Math.min(20, Math.max(1, Math.round(payload.copies)));
        }
        if (Array.isArray(payload?.pageRanges) && payload.pageRanges.length > 0) {
          printOptions.pageRanges = payload.pageRanges;
        }

        let targetWebContents: any = null;

        if (typeof payload?.htmlContent === 'string' && payload.htmlContent.trim().length > 0) {
          // 专用离屏轻量化打印窗口：彻底摆脱主界面 fixed/overflow-hidden 裁剪，快速完整输出多页文档
          printOptions.margins = { marginType: 'none' };
          tmpHtmlPath = path.join(
            os.tmpdir(),
            `knd-scada-print-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.html`
          );
          fs.writeFileSync(tmpHtmlPath, payload.htmlContent, 'utf8');

          printWin = new BrowserWindow({
            show: false,
            width: 1200,
            height: 900,
            backgroundColor: '#ffffff',
            webPreferences: {
              nodeIntegration: false,
              contextIsolation: true,
              sandbox: true,
              backgroundThrottling: false
            }
          });

          await Promise.race([
            printWin.loadFile(tmpHtmlPath),
            new Promise<void>((_, reject) => setTimeout(() => reject(new Error('加载打印文档超时')), 10000))
          ]);

          try {
            await Promise.race([
              printWin.webContents.executeJavaScript(
                `Promise.all([...document.images].map(img => img.complete ? Promise.resolve() : new Promise(r => { img.onload = r; img.onerror = r; }))).then(() => (document.fonts ? document.fonts.ready : true)).then(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))))`
              ),
              new Promise<void>((resolve) => setTimeout(resolve, 1500))
            ]);
          } catch {}

          targetWebContents = printWin.webContents;
        } else {
          if (!callerWin || callerWin.isDestroyed()) {
            return { success: false, error: '未找到可用打印窗口' };
          }
          targetWebContents = callerWin.webContents;
        }

        const timeoutMs = silent ? 20000 : 60000;
        return await new Promise<{ success: boolean; error?: string }>((resolve) => {
          let settled = false;
          const timer = setTimeout(() => {
            if (!settled) {
              settled = true;
              resolve({ success: false, error: '打印驱动响应超时，请检查打印机队列状态' });
            }
          }, timeoutMs);

          try {
            targetWebContents.print(printOptions, (success: boolean, failureReason?: string) => {
              if (settled) return;
              settled = true;
              clearTimeout(timer);
              if (success) {
                resolve({ success: true });
              } else {
                const reason = failureReason || '打印已取消或打印机未就绪';
                resolve({ success: false, error: reason });
              }
            });
          } catch (err: any) {
            if (!settled) {
              settled = true;
              clearTimeout(timer);
              resolve({ success: false, error: err?.message || '调用打印接口失败' });
            }
          }
        });
      } catch (e: any) {
        return { success: false, error: e?.message || '打印执行异常' };
      } finally {
        isPrintJobInFlight = false;
        if (printWin && !printWin.isDestroyed()) {
          try {
            printWin.destroy();
          } catch {}
        }
        if (tmpHtmlPath) {
          try {
            if (fs.existsSync(tmpHtmlPath)) fs.unlinkSync(tmpHtmlPath);
          } catch {}
        }
      }
    }
  );
  // ---------------- 系统声音静音控制 IPC (凝思 Linx OS PulseAudio / PipeWire / ALSA 原生控制) ----------------
  let currentSystemMuted: boolean | null = null;

  const runAudioCommand = (
    file: string,
    args: string[],
    timeoutMs = 2500,
    extraEnv?: Record<string, string>
  ): Promise<{ ok: boolean; stdout: string; stderr: string }> => {
    return new Promise((resolve) => {
      try {
        execFile(
          file,
          args,
          {
            timeout: timeoutMs,
            env: {
              ...process.env,
              LC_ALL: 'C',
              LANG: 'C',
              ...(extraEnv || {})
            }
          },
          (error, stdout, stderr) => {
            resolve({
              ok: !error,
              stdout: String(stdout || ''),
              stderr: String(stderr || '')
            });
          }
        );
      } catch (err: any) {
        resolve({ ok: false, stdout: '', stderr: err?.message || 'execFile error' });
      }
    });
  };

  const getPulseExtraEnvCandidates = (): Array<Record<string, string> | undefined> => {
    const candidates: Array<Record<string, string> | undefined> = [undefined];
    if (process.platform === 'linux') {
      try {
        const runUserDir = '/run/user';
        if (fs.existsSync(runUserDir)) {
          const uidDirs = fs.readdirSync(runUserDir);
          for (const uid of uidDirs) {
            const pulseSocket = path.join(runUserDir, uid, 'pulse', 'native');
            if (fs.existsSync(pulseSocket)) {
              candidates.push({
                XDG_RUNTIME_DIR: path.join(runUserDir, uid),
                PULSE_SERVER: `unix:${pulseSocket}`
              });
            }
          }
        }
      } catch {}
    }
    return candidates;
  };

  const parsePactlListSinksMute = (listOut: string, defaultSinkName: string): boolean | null => {
    if (!listOut) return null;
    const blocks = listOut.split(/(?=^Sink\s+#)/m).filter((b) => b.trim().length > 0);
    if (blocks.length === 0) {
      const m = listOut.match(/Mute:\s*(yes|no)/i);
      return m ? /yes/i.test(m[1]) : null;
    }

    let targetBlock = defaultSinkName
      ? blocks.find((b) => {
          const nameMatch = b.match(/^\s*Name:\s*(.+)$/m);
          return nameMatch && nameMatch[1].trim() === defaultSinkName.trim();
        })
      : undefined;

    if (!targetBlock) {
      targetBlock = blocks.find((b) => /^\s*State:\s*RUNNING/m.test(b)) || blocks[0];
    }

    const muteMatch = targetBlock.match(/^\s*Mute:\s*(yes|no)/im);
    return muteMatch ? /yes/i.test(muteMatch[1]) : null;
  };

  const getLinuxSystemMute = async (): Promise<{ success: boolean; muted: boolean; method?: string; error?: string }> => {
    const envCandidates = getPulseExtraEnvCandidates();

    // 1. PulseAudio / PipeWire-pulse (pactl)
    for (const extraEnv of envCandidates) {
      const quickRes = await runAudioCommand('pactl', ['get-sink-mute', '@DEFAULT_SINK@'], 2000, extraEnv);
      if (quickRes.ok) {
        const m = quickRes.stdout.match(/Mute:\s*(yes|no)/i);
        if (m) {
          return { success: true, muted: /yes/i.test(m[1]), method: 'pactl' };
        }
      }

      // 兼容凝思 OS 4.9 / Debian 旧版 PulseAudio (无 get-sink-mute 子命令)
      const [infoRes, listRes] = await Promise.all([
        runAudioCommand('pactl', ['info'], 2000, extraEnv),
        runAudioCommand('pactl', ['list', 'sinks'], 2500, extraEnv)
      ]);
      if (listRes.ok) {
        const defMatch = infoRes.ok ? infoRes.stdout.match(/^Default Sink:\s*(.+)$/im) : null;
        const parsed = parsePactlListSinksMute(listRes.stdout, defMatch ? defMatch[1].trim() : '');
        if (parsed !== null) {
          return { success: true, muted: parsed, method: 'pactl-list' };
        }
      }
    }

    // 2. PipeWire (wpctl)
    const wpRes = await runAudioCommand('wpctl', ['get-volume', '@DEFAULT_AUDIO_SINK@'], 2000);
    if (wpRes.ok && wpRes.stdout.trim()) {
      return {
        success: true,
        muted: /\[MUTED\]/i.test(wpRes.stdout),
        method: 'wpctl'
      };
    }

    // 3. ALSA 硬件混音器兜底 (amixer)
    const amixerQueries: string[][] = [
      ['-D', 'pulse', 'get', 'Master'],
      ['get', 'Master'],
      ['-c', '0', 'get', 'Master'],
      ['-c', '1', 'get', 'Master'],
      ['get', 'PCM'],
      ['-c', '0', 'get', 'PCM'],
      ['-c', '0', 'get', 'Speaker']
    ];
    for (const args of amixerQueries) {
      const res = await runAudioCommand('amixer', args, 2000);
      if (res.ok && /\[(on|off)\]/i.test(res.stdout)) {
        const hasOn = /\[on\]/i.test(res.stdout);
        const hasOff = /\[off\]/i.test(res.stdout);
        return {
          success: true,
          muted: hasOff && !hasOn,
          method: 'amixer'
        };
      }
    }

    return {
      success: false,
      muted: currentSystemMuted ?? false,
      error: '未检测到可用的 Linux 音频控制接口 (pactl / wpctl / amixer)'
    };
  };

  const setLinuxSystemMute = async (muted: boolean): Promise<{ success: boolean; muted: boolean; method?: string; error?: string }> => {
    const muteVal = muted ? '1' : '0';
    const amixerState = muted ? 'mute' : 'unmute';
    const methods: string[] = [];

    // 1. PipeWire (wpctl)
    const wpRes = await runAudioCommand('wpctl', ['set-mute', '@DEFAULT_AUDIO_SINK@', muteVal], 2000);
    if (wpRes.ok) {
      methods.push('wpctl');
    }

    // 2. PulseAudio (pactl) - 静音/取消静音默认输出及所有输出设备
    let pactlSucceeded = false;
    const envCandidates = getPulseExtraEnvCandidates();
    for (const extraEnv of envCandidates) {
      const defRes = await runAudioCommand('pactl', ['set-sink-mute', '@DEFAULT_SINK@', muteVal], 2000, extraEnv);
      const listShort = await runAudioCommand('pactl', ['list', 'short', 'sinks'], 2000, extraEnv);

      let anySinkOk = defRes.ok;
      if (listShort.ok && listShort.stdout.trim()) {
        const lines = listShort.stdout
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean);
        for (const line of lines) {
          const sinkId = line.split(/\s+/)[0];
          if (sinkId) {
            const r = await runAudioCommand('pactl', ['set-sink-mute', sinkId, muteVal], 2000, extraEnv);
            if (r.ok) anySinkOk = true;
          }
        }
      }

      if (anySinkOk) {
        pactlSucceeded = true;
        methods.push('pactl');
        // 若为取消静音，额外兜底确保 ALSA 底层 Master/Speaker 未处于硬件静音锁定状态
        if (!muted) {
          const hwCheck = await runAudioCommand('amixer', ['-c', '0', 'get', 'Master'], 1500);
          if (hwCheck.ok && /\[off\]/i.test(hwCheck.stdout) && !/\[on\]/i.test(hwCheck.stdout)) {
            await runAudioCommand('amixer', ['-q', '-c', '0', 'sset', 'Master', 'unmute'], 1500);
            await runAudioCommand('amixer', ['-q', '-c', '0', 'sset', 'Speaker', 'unmute'], 1500);
            await runAudioCommand('amixer', ['-q', '-c', '0', 'sset', 'Headphone', 'unmute'], 1500);
          }
        }
        break;
      }
    }

    // 3. 纯 ALSA 或未连接 PulseAudio 时，使用 amixer 直接控制声卡硬件静音
    if (!pactlSucceeded && methods.length === 0) {
      const amixerTargets: string[][] = [
        ['-D', 'pulse', 'sset', 'Master', amixerState],
        ['sset', 'Master', amixerState],
        ['-c', '0', 'sset', 'Master', amixerState],
        ['-c', '1', 'sset', 'Master', amixerState],
        ['-c', '0', 'sset', 'PCM', amixerState]
      ];
      let amixerOk = false;
      for (const args of amixerTargets) {
        const r = await runAudioCommand('amixer', args, 2000);
        if (r.ok) {
          amixerOk = true;
          if (args[0] === '-D' || args[0] === 'sset') break;
        }
      }
      if (amixerOk) {
        if (!muted) {
          await runAudioCommand('amixer', ['-q', '-c', '0', 'sset', 'Speaker', 'unmute'], 1500);
          await runAudioCommand('amixer', ['-q', '-c', '0', 'sset', 'Headphone', 'unmute'], 1500);
        }
        methods.push('amixer');
      }
    }

    if (methods.length === 0) {
      return {
        success: false,
        muted,
        error: '系统声音静音控制失败，请检查系统是否安装 pactl 或 amixer'
      };
    }

    return {
      success: true,
      muted,
      method: methods.join('+')
    };
  };

  const getWindowsAudioScript = (action: 'get' | 'mute' | 'unmute') => {
    const coreAudio = [
      '$ErrorActionPreference = "Stop"',
      'Add-Type -TypeDefinition @"',
      'using System;',
      'using System.Runtime.InteropServices;',
      '[Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]',
      'interface IAudioEndpointVolume {',
      '  int _0(); int _1(); int _2(); int _3();',
      '  int _4(); int _5(); int _6(); int _7();',
      '  int _8(); int _9(); int _10();',
      '  int SetMute([MarshalAs(UnmanagedType.Bool)] bool bMute, ref Guid pguidEventContext);',
      '  int GetMute(out bool pbMute);',
      '}',
      '[Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]',
      'interface IMMDevice {',
      '  int Activate(ref Guid iid, int dwClsCtx, IntPtr pActivationParams, [MarshalAs(UnmanagedType.IUnknown)] out object ppInterface);',
      '}',
      '[Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]',
      'interface IMMDeviceEnumerator {',
      '  int _0();',
      '  int GetDefaultAudioEndpoint(int dataFlow, int role, out IMMDevice ppDevice);',
      '}',
      '[ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]',
      'class MMDeviceEnumerator {}',
      'public class ScadaAudioHelper {',
      '  private static IAudioEndpointVolume GetEndpoint() {',
      '    var enumerator = (IMMDeviceEnumerator)(new MMDeviceEnumerator());',
      '    IMMDevice dev;',
      '    Marshal.ThrowExceptionForHR(enumerator.GetDefaultAudioEndpoint(0, 0, out dev));',
      '    Guid iid = typeof(IAudioEndpointVolume).GUID;',
      '    object epObj;',
      '    Marshal.ThrowExceptionForHR(dev.Activate(ref iid, 23, IntPtr.Zero, out epObj));',
      '    return (IAudioEndpointVolume)epObj;',
      '  }',
      '  public static bool GetMute() { bool m; Marshal.ThrowExceptionForHR(GetEndpoint().GetMute(out m)); return m; }',
      '  public static void SetMute(bool m) { Guid g = Guid.Empty; Marshal.ThrowExceptionForHR(GetEndpoint().SetMute(m, ref g)); }',
      '}',
      '"@'
    ];
    if (action === 'get') {
      coreAudio.push('if ([ScadaAudioHelper]::GetMute()) { "MUTED" } else { "UNMUTED" }');
    } else if (action === 'mute') {
      coreAudio.push('[ScadaAudioHelper]::SetMute($true); "MUTED"');
    } else {
      coreAudio.push('[ScadaAudioHelper]::SetMute($false); "UNMUTED"');
    }
    return coreAudio.join('\n');
  };

  const getSystemMuteState = async (): Promise<{ success: boolean; muted: boolean; method?: string; error?: string }> => {
    if (process.platform === 'linux') {
      const res = await getLinuxSystemMute();
      if (res.success) currentSystemMuted = res.muted;
      return res;
    }
    if (process.platform === 'win32') {
      const encoded = Buffer.from(getWindowsAudioScript('get'), 'utf16le').toString('base64');
      const res = await runAudioCommand('powershell', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], 3500);
      if (res.ok) {
        const muted = /\bMUTED\b/i.test(res.stdout) && !/\bUNMUTED\b/i.test(res.stdout);
        currentSystemMuted = muted;
        return { success: true, muted, method: 'win32-coreaudio' };
      }
      return { success: false, muted: currentSystemMuted ?? false, error: res.stderr || 'Windows 音频状态查询失败' };
    }
    if (process.platform === 'darwin') {
      const res = await runAudioCommand('osascript', ['-e', 'output muted of (get volume settings)'], 2000);
      if (res.ok) {
        const muted = /true/i.test(res.stdout);
        currentSystemMuted = muted;
        return { success: true, muted, method: 'osascript' };
      }
      return { success: false, muted: currentSystemMuted ?? false, error: res.stderr || 'macOS 音频状态查询失败' };
    }
    return { success: false, muted: currentSystemMuted ?? false, error: `不支持的系统平台: ${process.platform}` };
  };

  const setSystemMuteState = async (muted: boolean): Promise<{ success: boolean; muted: boolean; method?: string; error?: string }> => {
    const targetMuted = Boolean(muted);
    if (process.platform === 'linux') {
      const res = await setLinuxSystemMute(targetMuted);
      if (res.success) currentSystemMuted = res.muted;
      return res;
    }
    if (process.platform === 'win32') {
      const encoded = Buffer.from(getWindowsAudioScript(targetMuted ? 'mute' : 'unmute'), 'utf16le').toString('base64');
      const res = await runAudioCommand('powershell', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], 3500);
      if (res.ok) {
        currentSystemMuted = targetMuted;
        return { success: true, muted: targetMuted, method: 'win32-coreaudio' };
      }
      return { success: false, muted: targetMuted, error: res.stderr || 'Windows 静音设置失败' };
    }
    if (process.platform === 'darwin') {
      const expr = targetMuted ? 'set volume with output muted' : 'set volume without output muted';
      const res = await runAudioCommand('osascript', ['-e', expr], 2000);
      if (res.ok) {
        currentSystemMuted = targetMuted;
        return { success: true, muted: targetMuted, method: 'osascript' };
      }
      return { success: false, muted: targetMuted, error: res.stderr || 'macOS 静音设置失败' };
    }
    return { success: false, muted: targetMuted, error: `不支持的系统平台: ${process.platform}` };
  };

  const broadcastSystemAudioState = (payload: { muted: boolean; method?: string; success?: boolean }) => {
    if (daemonBarWindow && !daemonBarWindow.isDestroyed()) {
      daemonBarWindow.webContents.send('scada:audio-updated', payload);
    }
    if (startMenuWindow && !startMenuWindow.isDestroyed()) {
      startMenuWindow.webContents.send('scada:audio-updated', payload);
    }
    if (userMenuWindow && !userMenuWindow.isDestroyed()) {
      userMenuWindow.webContents.send('scada:audio-updated', payload);
    }
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('scada:audio-updated', payload);
    }
    moduleWindows.forEach((win) => {
      if (!win.isDestroyed()) {
        win.webContents.send('scada:audio-updated', payload);
      }
    });
  };

  ipcMain.handle('audio:get-mute', async () => {
    return await getSystemMuteState();
  });

  ipcMain.handle('audio:set-mute', async (_event, muted: boolean) => {
    const res = await setSystemMuteState(Boolean(muted));
    if (res.success) {
      broadcastSystemAudioState({ muted: res.muted, method: res.method, success: true });
    }
    return res;
  });

  ipcMain.handle('audio:toggle-mute', async () => {
    const current = await getSystemMuteState();
    const baseMuted = current.success ? current.muted : (currentSystemMuted ?? false);
    const nextMuted = !baseMuted;
    const res = await setSystemMuteState(nextMuted);
    if (res.success) {
      broadcastSystemAudioState({ muted: res.muted, method: res.method, success: true });
    }
    return res;
  });
}

// App lifecycle with Single Instance Lock for Windows & Linux
const gotTheLock = app.requestSingleInstanceLock();

if (!gotTheLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (daemonBarWindow && !daemonBarWindow.isDestroyed()) {
      daemonBarWindow.show();
      daemonBarWindow.focus();
    }
  });

  app.whenReady().then(() => {
    crashMonitor.init(() => daemonBarWindow, () => exitAllScadaProcesses());
    enableIndustrialStayAwake();
    setupIpcHandlers();
    startupUsersFetchPromise = fetchScadaUsersOnceOnStartup();
    
    // 1. 创建常驻系统底部的“总管底栏进程” (深瑞模式：常驻桌面底部，不遮挡凝思桌面，没有多余大窗口)
    createDaemonBarWindow();

    // 异步清理历史累积的 Chromium 磁盘缓存与临时碎片，彻底消除第二天开机冷启动缓慢
    try {
      const { session } = require('electron');
      session.defaultSession.clearCache().catch(() => {});
    } catch {}

    // 2. 错峰启动主监控渲染窗口，避免多渲染进程在冷启动瞬间同时抢占凝思工控机 CPU 与 Mesa 软渲染线程
    let secondaryStarted = false;
    const startSecondaryWindows = () => {
      if (secondaryStarted || isAppQuitting) return;
      secondaryStarted = true;
      setTimeout(() => {
        if (!isAppQuitting) openModuleWindow('alarm-window', false, false);
      }, 400);
      setTimeout(() => {
        if (!isAppQuitting && (!startMenuWindow || startMenuWindow.isDestroyed())) {
          createStartMenuWindow();
        }
      }, 900);
      setTimeout(() => {
        if (!isAppQuitting && (!userMenuWindow || userMenuWindow.isDestroyed())) {
          createUserMenuWindow();
        }
      }, 1200);
    };

    setTimeout(() => {
      if (isAppQuitting) return;
      const monitorWin = openModuleWindow('monitor-screen', false, true);
      if (monitorWin && !monitorWin.isDestroyed()) {
        monitorWin.once('ready-to-show', () => startSecondaryWindows());
      }
      // 保底：即使首屏加载较慢，1800ms 后依然拉起常驻全站告警与菜单预热
      setTimeout(startSecondaryWindows, 1800);
    }, 150);

    // 4. 凝思 X11 桌面防遮挡守护：仅在需要时轻量置顶，避免每秒高频刷新 _NET_WM_STATE 引发窗口关闭竞态
    setInterval(() => {
      if (isAppQuitting) return;
      if (daemonBarWindow && !daemonBarWindow.isDestroyed() && daemonBarWindow.isVisible()) {
        daemonBarWindow.moveTop();
        if (startMenuWindow && !startMenuWindow.isDestroyed() && startMenuWindow.isVisible()) {
          startMenuWindow.moveTop();
        }
        if (userMenuWindow && !userMenuWindow.isDestroyed() && userMenuWindow.isVisible()) {
          userMenuWindow.moveTop();
        }
      }
    }, 3000);

    // 无需在每次窗口焦点切换时反复对总管底栏执行 moveTop()，避免子模块切换或重复点击底栏时底栏闪烁

    app.on('activate', () => {
      if (!daemonBarWindow || daemonBarWindow.isDestroyed()) {
        createDaemonBarWindow();
      }
    });
  });

  app.on('before-quit', () => {
    isAppQuitting = true;
    crashMonitor.markCleanExit();
  });

  app.on('window-all-closed', () => {
    // 关键：即使挨个关闭所有子模块窗口，只要总管进程底栏还在，就绝不退出！
    if (!daemonBarWindow || daemonBarWindow.isDestroyed()) {
      if (process.platform !== 'darwin') {
        app.quit();
      }
    }
  });
}

