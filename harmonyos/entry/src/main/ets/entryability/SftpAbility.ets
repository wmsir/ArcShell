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

export default class SftpAbility extends UIAbility {
  onCreate(want: Want, _launchParam: AbilityConstant.LaunchParam): void {
    ensureNativeInitialized(this.context, true);
    ohosHostState.initialSftpSession = extractSessionId(want);
  }

  onNewWant(want: Want, _launchParam: AbilityConstant.LaunchParam): void {
    const sid: string = extractSessionId(want);
    ohosHostState.initialSftpSession = sid;
    if (sid) {
      try {
        nativeCore.emitClientEvent('sftp', 'sftp-select-session', JSON.stringify(sid));
      } catch {
        // Ignore if native runtime unavailable
      }
    }
  }

  onWindowStageCreate(windowStage: window.WindowStage): void {
    ensureNativeInitialized(this.context, true);
    windowStage.loadContent('pages/SftpPage', (err) => {
      if (err && err.code) {
        return;
      }
      try {
        const win: window.Window = windowStage.getMainWindowSync();
        ohosHostState.sftpWindow = win;
        win.setWindowLayoutFullScreen(false);
        applyWindowTheme(win, ohosHostState.currentTheme);
      } catch {
        // Ignore on devices where window customization is restricted
      }
    });
  }
}
