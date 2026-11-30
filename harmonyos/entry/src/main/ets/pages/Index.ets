import { webview } from '@kit.ArkWeb';
import nativeCore from 'libarcshell_ohos.so';

class OhosBridgeProxy {
  invokeCommand(cmd: string, payloadJson: string): string {
    try {
      return nativeCore.invokeCommand(cmd, payloadJson);
    } catch (e) {
      return JSON.stringify({ ok: false, error: String(e) });
    }
  }

  pollEvents(): string {
    try {
      return nativeCore.pollEvents();
    } catch {
      return '[]';
    }
  }
}

@Entry
@Component
struct Index {
  private webviewController: webview.WebviewController = new webview.WebviewController();
  private bridgeProxy: OhosBridgeProxy = new OhosBridgeProxy();

  build() {
    Column() {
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
        .backgroundColor('#0B0E14')
        .javaScriptProxy({
          object: this.bridgeProxy,
          name: '__ARCSHELL_OHOS__',
          methodList: ['invokeCommand', 'pollEvents'],
          controller: this.webviewController
        })
    }
    .width('100%')
    .height('100%')
    .backgroundColor('#0B0E14')
  }
}
