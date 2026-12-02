import { AbilityConstant, UIAbility, Want } from '@kit.AbilityKit';
import { window } from '@kit.ArkUI';
import nativeCore from 'libarcshell_ohos.so';
import {
  applyWindowTheme,
  ensureNativeInitialized,
  ohosHostState
} from '../common/OhosHostState';

function extractSessionId(want: Want): string {
  if (want.parameters && want.parameters['sessionId'] !== undefined) {
    return String(want.parameters['sessionId']).trim();
  }
  return '';
}

export default class XftpAbility extends UIAbility {
  onCreate(want: Want, _launchParam: AbilityConstant.LaunchParam): void {
    ensureNativeInitialized(this.context, true);
    ohosHostState.initialXftpSession = extractSessionId(want);
  }

  onNewWant(want: Want, _launchParam: AbilityConstant.LaunchParam): void {
    const sid: string = extractSessionId(want);
    ohosHostState.initialXftpSession = sid;
    if (sid) {
      try {
        nativeCore.emitClientEvent('xftp', 'xftp-select-session', JSON.stringify(sid));
      } catch {
        // Ignore if native runtime unavailable
      }
    }
  }

  onWindowStageCreate(windowStage: window.WindowStage): void {
    ensureNativeInitialized(this.context, true);
    windowStage.loadContent('pages/XftpPage', (err) => {
      if (err && err.code) {
        return;
      }
      try {
        const win: window.Window = windowStage.getMainWindowSync();
        ohosHostState.xftpWindow = win;
        win.setWindowLayoutFullScreen(false);
        applyWindowTheme(win, ohosHostState.currentTheme);
      } catch {
        // Ignore on devices where window customization is restricted
      }
    });
  }
}
