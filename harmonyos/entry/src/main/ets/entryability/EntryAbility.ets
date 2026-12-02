import { AbilityConstant, UIAbility, Want } from '@kit.AbilityKit';
import { window } from '@kit.ArkUI';
import {
  applyWindowTheme,
  ensureNativeInitialized,
  ohosHostState
} from '../common/OhosHostState';

export default class EntryAbility extends UIAbility {
  onCreate(_want: Want, _launchParam: AbilityConstant.LaunchParam): void {
    ensureNativeInitialized(this.context);
  }

  onWindowStageCreate(windowStage: window.WindowStage): void {
    ensureNativeInitialized(this.context);
    windowStage.loadContent('pages/Index', (err) => {
      if (err && err.code) {
        return;
      }
      try {
        const win: window.Window = windowStage.getMainWindowSync();
        ohosHostState.mainWindow = win;
        win.setWindowLayoutFullScreen(false);
        applyWindowTheme(win, ohosHostState.currentTheme);
      } catch {
        // Ignore on devices where window customization is restricted
      }
    });
  }
}
