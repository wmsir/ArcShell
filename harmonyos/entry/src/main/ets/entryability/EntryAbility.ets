import { AbilityConstant, UIAbility, Want, wantAgent } from '@kit.AbilityKit';
import { backgroundTaskManager } from '@kit.BackgroundTasksKit';
import { window } from '@kit.ArkUI';
import {
  applyWindowTheme,
  ensureNativeInitialized,
  hasActiveRemoteSessions,
  ohosHostState
} from '../common/OhosHostState';

export default class EntryAbility extends UIAbility {
  private bgKeepaliveRunning: boolean = false;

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

  onBackground(): void {
    // Huawei AGC compliance: only request DATA_TRANSFER continuous background task
    // when at least one live SSH / Telnet session is active.
    if (hasActiveRemoteSessions()) {
      void this.startSshBackgroundKeepalive();
    }
  }

  onForeground(): void {
    void this.stopSshBackgroundKeepalive();
  }

  onDestroy(): void {
    void this.stopSshBackgroundKeepalive();
  }

  private async startSshBackgroundKeepalive(): Promise<void> {
    if (this.bgKeepaliveRunning) {
      return;
    }
    try {
      const info: wantAgent.WantAgentInfo = {
        wants: [
          {
            bundleName: this.context.abilityInfo.bundleName,
            abilityName: this.context.abilityInfo.name
          }
        ],
        actionType: wantAgent.OperationType.START_ABILITY,
        requestCode: 0,
        wantAgentFlags: [wantAgent.WantAgentFlags.UPDATE_PRESENT_FLAG]
      };
      const agent = await wantAgent.getWantAgent(info);
      await backgroundTaskManager.startBackgroundRunning(
        this.context,
        backgroundTaskManager.BackgroundMode.DATA_TRANSFER,
        agent
      );
      this.bgKeepaliveRunning = true;
    } catch {
      // Gracefully ignore on emulators or devices without background permission granted
    }
  }

  private async stopSshBackgroundKeepalive(): Promise<void> {
    if (!this.bgKeepaliveRunning) {
      return;
    }
    this.bgKeepaliveRunning = false;
    try {
      await backgroundTaskManager.stopBackgroundRunning(this.context);
    } catch {
      // Ignore if already stopped by system
    }
  }
}
