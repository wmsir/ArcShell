import { common } from '@kit.AbilityKit';
import { window } from '@kit.ArkUI';
import { fileIo } from '@kit.CoreFileKit';
import { webview } from '@kit.ArkWeb';
import nativeCore from 'libarcshell_ohos.so';

interface BackHandlerEntry {
  canConsume: boolean;
  controller: webview.WebviewController | undefined;
}

class HostStateStore {
  mainContext: common.UIAbilityContext | undefined = undefined;
  xftpContext: common.UIAbilityContext | undefined = undefined;
  mainWindow: window.Window | undefined = undefined;
  xftpWindow: window.Window | undefined = undefined;
  dataDir: string = '';
  downloadDir: string = '';
  cacheDir: string = '';
  initialXftpSession: string = '';
  initialized: boolean = false;
  currentTheme: string = 'light';
  mainBack: BackHandlerEntry = { canConsume: false, controller: undefined };
  xftpBack: BackHandlerEntry = { canConsume: false, controller: undefined };
}

export const ohosHostState: HostStateStore = new HostStateStore();

function ensureDir(dirPath: string): void {
  if (!dirPath) {
    return;
  }
  try {
    if (!fileIo.accessSync(dirPath)) {
      fileIo.mkdirSync(dirPath, true);
    }
  } catch {
    try {
      fileIo.mkdirSync(dirPath);
    } catch {
      // Directory already exists or parent inaccessible
    }
  }
}

export function getAbilityContext(clientId: string): common.UIAbilityContext | undefined {
  if (clientId === 'xftp') {
    return ohosHostState.xftpContext || ohosHostState.mainContext;
  }
  return ohosHostState.mainContext || ohosHostState.xftpContext;
}

export function ensureNativeInitialized(
  context: common.UIAbilityContext,
  isXftp: boolean = false
): void {
  if (isXftp) {
    ohosHostState.xftpContext = context;
  } else {
    ohosHostState.mainContext = context;
  }
  if (ohosHostState.initialized) {
    return;
  }
  const filesDir: string = context.filesDir;
  const baseCache: string = context.cacheDir;
  const dataDir: string = `${filesDir}/config`;
  const downloadDir: string = `${filesDir}/downloads`;
  const cacheDir: string = `${baseCache}/picked`;

  ensureDir(dataDir);
  ensureDir(downloadDir);
  ensureDir(`${dataDir}/exports`);
  ensureDir(cacheDir);

  ohosHostState.dataDir = dataDir;
  ohosHostState.downloadDir = downloadDir;
  ohosHostState.cacheDir = cacheDir;

  try {
    nativeCore.initRuntime(dataDir, downloadDir, cacheDir);
    ohosHostState.initialized = true;
  } catch {
    // Will retry on next command call if needed
  }
}

export function getThemeBgColor(theme: string): string {
  if (theme === 'obsidian') {
    return '#0B0E14';
  }
  if (theme === 'amber') {
    return '#07080B';
  }
  return '#EEF2F6';
}

export function applyWindowTheme(win: window.Window | undefined, theme: string): void {
  ohosHostState.currentTheme = theme || 'light';
  if (!win) {
    return;
  }
  const bgColor: string = getThemeBgColor(ohosHostState.currentTheme);
  const isLight: boolean = ohosHostState.currentTheme !== 'obsidian' && ohosHostState.currentTheme !== 'amber';
  const barBg: string = isLight ? '#FFFFFF' : (ohosHostState.currentTheme === 'amber' ? '#0D0F14' : '#10141D');
  const barContentColor: string = isLight ? '#0F172A' : '#E6EDF7';
  try {
    win.setWindowBackgroundColor(bgColor);
  } catch {
    // Ignore on devices restricting background updates
  }
  try {
    const props: window.SystemBarProperties = {
      statusBarColor: barBg,
      navigationBarColor: barBg,
      statusBarContentColor: barContentColor,
      navigationBarContentColor: barContentColor,
      isStatusBarLightIcon: !isLight,
      isNavigationBarLightIcon: !isLight
    };
    win.setWindowSystemBarProperties(props).catch(() => {
      // Ignore on unsupported 2in1/desktop bar modes
    });
  } catch {
    // Ignore on unsupported window types
  }
}

export function registerBackHandler(clientId: string, controller: webview.WebviewController): void {
  if (clientId === 'xftp') {
    ohosHostState.xftpBack.controller = controller;
  } else {
    ohosHostState.mainBack.controller = controller;
  }
}

export function unregisterBackHandler(clientId: string): void {
  if (clientId === 'xftp') {
    ohosHostState.xftpBack.canConsume = false;
    ohosHostState.xftpBack.controller = undefined;
  } else {
    ohosHostState.mainBack.canConsume = false;
    ohosHostState.mainBack.controller = undefined;
  }
}

export function setBackConsumable(clientId: string, canConsume: boolean): void {
  if (clientId === 'xftp') {
    ohosHostState.xftpBack.canConsume = canConsume;
  } else {
    ohosHostState.mainBack.canConsume = canConsume;
  }
}

export function handleBackPressFor(clientId: string): boolean {
  const entry: BackHandlerEntry = clientId === 'xftp' ? ohosHostState.xftpBack : ohosHostState.mainBack;
  if (!entry.canConsume || !entry.controller) {
    return false;
  }
  try {
    entry.controller.runJavaScript(
      'window.__ARCSHELL_HANDLE_BACK__ && window.__ARCSHELL_HANDLE_BACK__()'
    );
    return true;
  } catch {
    return false;
  }
}
