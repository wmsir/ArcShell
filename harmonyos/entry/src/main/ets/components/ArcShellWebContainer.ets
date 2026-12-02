import { common, Want } from '@kit.AbilityKit';
import { window } from '@kit.ArkUI';
import { BusinessError, deviceInfo, pasteboard } from '@kit.BasicServicesKit';
import { fileIo, picker } from '@kit.CoreFileKit';
import { webview } from '@kit.ArkWeb';
import nativeCore from 'libarcshell_ohos.so';
import {
  applyWindowTheme,
  ensureNativeInitialized,
  getAbilityContext,
  getThemeBgColor,
  ohosHostState,
  registerBackHandler,
  setBackConsumable,
  unregisterBackHandler
} from '../common/OhosHostState';

interface PickFilesOptions {
  multiple?: boolean;
  directory?: boolean;
  extensions?: Array<string>;
}

interface PlatformInfoPayload {
  platform: string;
  deviceType: string;
  launchMode: string;
  initialSession: string;
  clientId: string;
  dataDir: string;
  downloadDir: string;
}

interface SimpleAck {
  ok: boolean;
  error?: string;
}

interface PickDialogResult {
  id: string;
  ok: boolean;
  paths?: Array<string>;
  error?: string;
}

interface SaveDialogResult {
  id: string;
  ok: boolean;
  path?: string | null;
  error?: string;
}

interface ClipboardDialogResult {
  id: string;
  ok: boolean;
  text?: string;
  error?: string;
}

function sanitizeLocalFilename(raw: string, fallbackIndex: number): string {
  let candidate: string = raw.split('/').pop() || `file_${fallbackIndex}`;
  try {
    candidate = decodeURIComponent(candidate);
  } catch {
    // Keep raw segment if percent decoding fails
  }
  let cleaned: string = candidate.replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').trim();
  if (!cleaned || cleaned === '.' || cleaned === '..') {
    cleaned = `file_${fallbackIndex}`;
  }
  return cleaned;
}

function ensureSubDir(dirPath: string): void {
  try {
    if (!fileIo.accessSync(dirPath)) {
      fileIo.mkdirSync(dirPath, true);
    }
  } catch {
    try {
      fileIo.mkdirSync(dirPath);
    } catch {
      // Directory already exists
    }
  }
}

class OhosBridgeProxy {
  private clientId: string;
  private launchMode: string;
  private onThemeChanged: (theme: string) => void;

  constructor(clientId: string, launchMode: string, onThemeChanged: (theme: string) => void) {
    this.clientId = clientId;
    this.launchMode = launchMode;
    this.onThemeChanged = onThemeChanged;
  }

  private getWindow(): window.Window | undefined {
    return this.clientId === 'xftp' ? ohosHostState.xftpWindow : ohosHostState.mainWindow;
  }

  private getContext(): common.UIAbilityContext | undefined {
    return getAbilityContext(this.clientId);
  }

  startCommand(requestId: string, cmd: string, payloadJson: string): string {
    try {
      return nativeCore.startCommand(this.clientId, requestId, cmd, payloadJson);
    } catch (e) {
      const errAck: SimpleAck = { ok: false, error: String(e) };
      return JSON.stringify(errAck);
    }
  }

  invokeCommand(cmd: string, payloadJson: string): string {
    try {
      return nativeCore.invokeCommand(cmd, payloadJson);
    } catch (e) {
      const errAck: SimpleAck = { ok: false, error: String(e) };
      return JSON.stringify(errAck);
    }
  }

  pollEvents(): string {
    try {
      return nativeCore.pollEventsFor(this.clientId);
    } catch {
      return '[]';
    }
  }

  getPlatformInfo(): string {
    const info: PlatformInfoPayload = {
      platform: 'harmonyos',
      deviceType: deviceInfo.deviceType || 'default',
      launchMode: this.launchMode,
      initialSession: this.launchMode === 'xftp' ? ohosHostState.initialXftpSession : '',
      clientId: this.clientId,
      dataDir: ohosHostState.dataDir,
      downloadDir: ohosHostState.downloadDir
    };
    return JSON.stringify(info);
  }

  setWindowTheme(theme: string): void {
    const cleanTheme: string = theme || 'light';
    this.onThemeChanged(cleanTheme);
    applyWindowTheme(this.getWindow(), cleanTheme);
  }

  copyText(text: string): boolean {
    try {
      const pasteData: pasteboard.PasteData = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, text);
      const sysPasteboard: pasteboard.SystemPasteboard = pasteboard.getSystemPasteboard();
      sysPasteboard.setData(pasteData).catch(() => {
        // Ignore async pasteboard write error
      });
      return true;
    } catch {
      return false;
    }
  }

  startReadClipboard(requestId: string): string {
    try {
      const sysPasteboard: pasteboard.SystemPasteboard = pasteboard.getSystemPasteboard();
      sysPasteboard.getData()
        .then((pasteData: pasteboard.PasteData) => {
          const text: string = pasteData.getPrimaryText() || '';
          const payload: ClipboardDialogResult = { id: requestId, ok: true, text: text };
          nativeCore.emitClientEvent(this.clientId, 'ohos-dialog-result', JSON.stringify(payload));
        })
        .catch((err: BusinessError) => {
          const payload: ClipboardDialogResult = {
            id: requestId,
            ok: false,
            error: err?.message || `clipboard read failed (${err?.code ?? -1})`
          };
          nativeCore.emitClientEvent(this.clientId, 'ohos-dialog-result', JSON.stringify(payload));
        });
      const ack: SimpleAck = { ok: true };
      return JSON.stringify(ack);
    } catch (e) {
      const errAck: SimpleAck = { ok: false, error: String(e) };
      return JSON.stringify(errAck);
    }
  }

  openUrl(url: string): boolean {
    const clean: string = (url || '').trim();
    if (!clean.startsWith('http://') && !clean.startsWith('https://')) {
      return false;
    }
    const ctx: common.UIAbilityContext | undefined = this.getContext();
    if (!ctx) {
      return false;
    }
    try {
      const wantInfo: Want = {
        action: 'ohos.want.action.viewData',
        entities: ['entity.system.browsable'],
        uri: clean
      };
      ctx.startAbility(wantInfo).catch(() => {
        // Ignore browser launch errors
      });
      return true;
    } catch {
      return false;
    }
  }

  openXftpWindow(sessionId: string): boolean {
    const dt: string = deviceInfo.deviceType || '';
    if (dt !== '2in1' && dt !== 'tablet') {
      return false;
    }
    const ctx: common.UIAbilityContext | undefined = this.getContext();
    if (!ctx) {
      return false;
    }
    try {
      const bundleName: string = ctx.abilityInfo.bundleName;
      const cleanSession: string = (sessionId || '').trim();
      ohosHostState.initialXftpSession = cleanSession;
      const wantParams: Record<string, Object> = {
        'sessionId': cleanSession
      };
      const wantInfo: Want = {
        bundleName: bundleName,
        abilityName: 'XftpAbility',
        parameters: wantParams
      };
      ctx.startAbility(wantInfo).catch(() => {
        // Ignore launch failure
      });
      return true;
    } catch {
      return false;
    }
  }

  closeWindow(): void {
    const ctx: common.UIAbilityContext | undefined = this.getContext();
    if (!ctx) {
      return;
    }
    try {
      ctx.terminateSelf().catch(() => {
        // Ignore terminate error
      });
    } catch {
      // Ignore
    }
  }

  setCanConsumeBack(canConsume: boolean): void {
    setBackConsumable(this.clientId, canConsume);
  }

  startPickFiles(requestId: string, optionsJson: string): string {
    const ctx: common.UIAbilityContext | undefined = this.getContext();
    if (!ctx) {
      const errAck: SimpleAck = { ok: false, error: 'UIAbilityContext unavailable' };
      return JSON.stringify(errAck);
    }
    try {
      let opts: PickFilesOptions = {};
      if (optionsJson) {
        opts = JSON.parse(optionsJson) as PickFilesOptions;
      }
      const directoryMode: boolean = Boolean(opts.directory);
      const multipleMode: boolean = opts.multiple !== undefined ? Boolean(opts.multiple) : !directoryMode;
      const docOpts: picker.DocumentSelectOptions = new picker.DocumentSelectOptions();
      docOpts.maxSelectNumber = directoryMode ? 1 : (multipleMode ? 32 : 1);
      if (directoryMode) {
        try {
          docOpts.selectMode = picker.DocumentSelectMode.FOLDER;
        } catch {
          // Fallback if device restricts folder select mode
        }
      } else if (opts.extensions && opts.extensions.length > 0) {
        const normalizedExts: Array<string> = [];
        for (let i = 0; i < opts.extensions.length; i++) {
          const rawExt: string = (opts.extensions[i] || '').trim();
          if (rawExt.length > 0) {
            normalizedExts.push(rawExt.startsWith('.') ? rawExt : `.${rawExt}`);
          }
        }
        if (normalizedExts.length > 0) {
          docOpts.fileSuffixFilters = normalizedExts;
        }
      }

      const viewPicker: picker.DocumentViewPicker = new picker.DocumentViewPicker(ctx);
      viewPicker.select(docOpts)
        .then((uris: Array<string>) => {
          if (!uris || uris.length === 0) {
            const emptyRes: PickDialogResult = { id: requestId, ok: true, paths: [] };
            nativeCore.emitClientEvent(this.clientId, 'ohos-dialog-result', JSON.stringify(emptyRes));
            return;
          }
          const stageDir: string = `${ohosHostState.cacheDir}/${requestId}`;
          ensureSubDir(ohosHostState.cacheDir);
          ensureSubDir(stageDir);

          const localPaths: Array<string> = [];
          for (let i = 0; i < uris.length; i++) {
            const uri: string = uris[i];
            const safeName: string = sanitizeLocalFilename(uri, i);
            const destPath: string = `${stageDir}/${i}_${safeName}`;
            let srcFile: fileIo.File | undefined = undefined;
            try {
              srcFile = fileIo.openSync(uri, fileIo.OpenMode.READ_ONLY);
              fileIo.copyFileSync(srcFile.fd, destPath);
              localPaths.push(destPath);
            } catch (copyErr) {
              const failRes: PickDialogResult = {
                id: requestId,
                ok: false,
                error: `copy picked file failed: ${String(copyErr)}`
              };
              nativeCore.emitClientEvent(this.clientId, 'ohos-dialog-result', JSON.stringify(failRes));
              return;
            } finally {
              if (srcFile !== undefined) {
                try {
                  fileIo.closeSync(srcFile);
                } catch {
                  // Ignore close error
                }
              }
            }
          }
          const okRes: PickDialogResult = { id: requestId, ok: true, paths: localPaths };
          nativeCore.emitClientEvent(this.clientId, 'ohos-dialog-result', JSON.stringify(okRes));
        })
        .catch((err: BusinessError) => {
          const failRes: PickDialogResult = {
            id: requestId,
            ok: false,
            error: err?.message || `DocumentViewPicker failed (${err?.code ?? -1})`
          };
          nativeCore.emitClientEvent(this.clientId, 'ohos-dialog-result', JSON.stringify(failRes));
        });

      const ack: SimpleAck = { ok: true };
      return JSON.stringify(ack);
    } catch (e) {
      const errAck: SimpleAck = { ok: false, error: String(e) };
      return JSON.stringify(errAck);
    }
  }

  startPickSaveText(requestId: string, defaultName: string, content: string): string {
    const ctx: common.UIAbilityContext | undefined = this.getContext();
    if (!ctx) {
      const errAck: SimpleAck = { ok: false, error: 'UIAbilityContext unavailable' };
      return JSON.stringify(errAck);
    }
    try {
      const saveOpts: picker.DocumentSaveOptions = new picker.DocumentSaveOptions();
      saveOpts.newFileNames = [sanitizeLocalFilename(defaultName || 'export.txt', 0)];
      const viewPicker: picker.DocumentViewPicker = new picker.DocumentViewPicker(ctx);
      viewPicker.save(saveOpts)
        .then((uris: Array<string>) => {
          if (!uris || uris.length === 0) {
            const cancelled: SaveDialogResult = { id: requestId, ok: true, path: null };
            nativeCore.emitClientEvent(this.clientId, 'ohos-dialog-result', JSON.stringify(cancelled));
            return;
          }
          const targetUri: string = uris[0];
          let outFile: fileIo.File | undefined = undefined;
          try {
            try {
              outFile = fileIo.openSync(
                targetUri,
                fileIo.OpenMode.READ_WRITE | fileIo.OpenMode.TRUNC
              );
            } catch {
              outFile = fileIo.openSync(targetUri, fileIo.OpenMode.READ_WRITE);
            }
            fileIo.writeSync(outFile.fd, content);
            const okRes: SaveDialogResult = { id: requestId, ok: true, path: targetUri };
            nativeCore.emitClientEvent(this.clientId, 'ohos-dialog-result', JSON.stringify(okRes));
          } catch (writeErr) {
            const failRes: SaveDialogResult = {
              id: requestId,
              ok: false,
              error: `write saved file failed: ${String(writeErr)}`
            };
            nativeCore.emitClientEvent(this.clientId, 'ohos-dialog-result', JSON.stringify(failRes));
          } finally {
            if (outFile !== undefined) {
              try {
                fileIo.closeSync(outFile);
              } catch {
                // Ignore
              }
            }
          }
        })
        .catch((err: BusinessError) => {
          const failRes: SaveDialogResult = {
            id: requestId,
            ok: false,
            error: err?.message || `DocumentViewPicker.save failed (${err?.code ?? -1})`
          };
          nativeCore.emitClientEvent(this.clientId, 'ohos-dialog-result', JSON.stringify(failRes));
        });

      const ack: SimpleAck = { ok: true };
      return JSON.stringify(ack);
    } catch (e) {
      const errAck: SimpleAck = { ok: false, error: String(e) };
      return JSON.stringify(errAck);
    }
  }

  startExportLocalFile(requestId: string, sourcePath: string, defaultName: string): string {
    const ctx: common.UIAbilityContext | undefined = this.getContext();
    if (!ctx) {
      const errAck: SimpleAck = { ok: false, error: 'UIAbilityContext unavailable' };
      return JSON.stringify(errAck);
    }
    try {
      const saveOpts: picker.DocumentSaveOptions = new picker.DocumentSaveOptions();
      saveOpts.newFileNames = [sanitizeLocalFilename(defaultName || sourcePath, 0)];
      const viewPicker: picker.DocumentViewPicker = new picker.DocumentViewPicker(ctx);
      viewPicker.save(saveOpts)
        .then((uris: Array<string>) => {
          if (!uris || uris.length === 0) {
            const cancelled: SaveDialogResult = { id: requestId, ok: true, path: null };
            nativeCore.emitClientEvent(this.clientId, 'ohos-dialog-result', JSON.stringify(cancelled));
            return;
          }
          const targetUri: string = uris[0];
          let srcFile: fileIo.File | undefined = undefined;
          let dstFile: fileIo.File | undefined = undefined;
          try {
            srcFile = fileIo.openSync(sourcePath, fileIo.OpenMode.READ_ONLY);
            try {
              dstFile = fileIo.openSync(
                targetUri,
                fileIo.OpenMode.READ_WRITE | fileIo.OpenMode.TRUNC
              );
            } catch {
              dstFile = fileIo.openSync(targetUri, fileIo.OpenMode.READ_WRITE);
            }
            fileIo.copyFileSync(srcFile.fd, dstFile.fd);
            const okRes: SaveDialogResult = { id: requestId, ok: true, path: targetUri };
            nativeCore.emitClientEvent(this.clientId, 'ohos-dialog-result', JSON.stringify(okRes));
          } catch (copyErr) {
            const failRes: SaveDialogResult = {
              id: requestId,
              ok: false,
              error: `export file failed: ${String(copyErr)}`
            };
            nativeCore.emitClientEvent(this.clientId, 'ohos-dialog-result', JSON.stringify(failRes));
          } finally {
            if (dstFile !== undefined) {
              try {
                fileIo.closeSync(dstFile);
              } catch {
                // Ignore
              }
            }
            if (srcFile !== undefined) {
              try {
                fileIo.closeSync(srcFile);
              } catch {
                // Ignore
              }
            }
          }
        })
        .catch((err: BusinessError) => {
          const failRes: SaveDialogResult = {
            id: requestId,
            ok: false,
            error: err?.message || `DocumentViewPicker.save failed (${err?.code ?? -1})`
          };
          nativeCore.emitClientEvent(this.clientId, 'ohos-dialog-result', JSON.stringify(failRes));
        });

      const ack: SimpleAck = { ok: true };
      return JSON.stringify(ack);
    } catch (e) {
      const errAck: SimpleAck = { ok: false, error: String(e) };
      return JSON.stringify(errAck);
    }
  }
}

@Component
export struct ArcShellWebContainer {
  @Prop launchMode: string = 'main';
  @Prop clientId: string = 'main';
  @State pageBgColor: string = getThemeBgColor(ohosHostState.currentTheme);
  private webviewController: webview.WebviewController = new webview.WebviewController();
  private bridgeProxy: OhosBridgeProxy | undefined = undefined;

  aboutToAppear(): void {
    const ctx: common.UIAbilityContext = getContext(this) as common.UIAbilityContext;
    ensureNativeInitialized(ctx, this.clientId === 'xftp');
    try {
      nativeCore.registerClient(this.clientId);
    } catch {
      // Ignore
    }
    registerBackHandler(this.clientId, this.webviewController);
    this.bridgeProxy = new OhosBridgeProxy(this.clientId, this.launchMode, (theme: string) => {
      this.pageBgColor = getThemeBgColor(theme);
    });
  }

  aboutToDisappear(): void {
    unregisterBackHandler(this.clientId);
    try {
      nativeCore.unregisterClient(this.clientId);
    } catch {
      // Ignore
    }
    try {
      this.webviewController.deleteJavaScriptRegister('__ARCSHELL_OHOS__');
    } catch {
      // Ignore cleanup failures
    }
  }

  build() {
    Column() {
      if (this.bridgeProxy) {
        Web({
          src: $rawfile('web/index.html'),
          controller: this.webviewController
        })
          .width('100%')
          .height('100%')
          .javaScriptAccess(true)
          .domStorageAccess(true)
          .fileAccess(true)
          .databaseAccess(true)
          .zoomAccess(false)
          .keyboardAvoidMode(WebKeyboardAvoidMode.RESIZE_CONTENT)
          .backgroundColor(this.pageBgColor)
          .javaScriptProxy({
            object: this.bridgeProxy,
            name: '__ARCSHELL_OHOS__',
            methodList: [
              'startCommand',
              'invokeCommand',
              'pollEvents',
              'getPlatformInfo',
              'setWindowTheme',
              'copyText',
              'startReadClipboard',
              'openUrl',
              'openXftpWindow',
              'closeWindow',
              'setCanConsumeBack',
              'startPickFiles',
              'startPickSaveText',
              'startExportLocalFile'
            ],
            controller: this.webviewController
          })
          .onShowFileSelector((event): boolean => {
            if (!event) {
              return false;
            }
            const ctx: common.UIAbilityContext = getContext(this) as common.UIAbilityContext;
            const mode: FileSelectorMode = event.fileSelector.getMode();
            const docOpts: picker.DocumentSelectOptions = new picker.DocumentSelectOptions();
            docOpts.maxSelectNumber = mode === FileSelectorMode.FileOpenMultipleMode ? 32 : 1;
            const viewPicker: picker.DocumentViewPicker = new picker.DocumentViewPicker(ctx);
            viewPicker.select(docOpts)
              .then((uris: Array<string>) => {
                event.result.handleFileList(uris || []);
              })
              .catch(() => {
                event.result.handleFileList([]);
              });
            return true;
          })
          .onRenderExited(() => {
            try {
              this.webviewController.refresh();
            } catch {
              // Ignore recovery errors
            }
          })
      }
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.pageBgColor)
  }
}
