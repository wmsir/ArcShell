import { UIAbility } from '@kit.AbilityKit';
import { window } from '@kit.ArkUI';

export default class EntryAbility extends UIAbility {
  onWindowStageCreate(windowStage: window.WindowStage): void {
    windowStage.loadContent('pages/Index', (err) => {
      if (err && err.code) {
        return;
      }
      try {
        const win = windowStage.getMainWindowSync();
        win.setWindowLayoutFullScreen(false);
        win.setWindowBackgroundColor('#0B0E14');
      } catch {
        // Ignore on devices where window customization is restricted
      }
    });
  }
}
