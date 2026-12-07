import { ArcShellWebContainer } from '../components/ArcShellWebContainer';
import { handleBackPressFor } from '../common/OhosHostState';

@Entry
@Component
struct SftpPage {
  onBackPress(): boolean {
    return handleBackPressFor('sftp');
  }

  build() {
    Column() {
      ArcShellWebContainer({
        launchMode: 'sftp',
        clientId: 'sftp'
      })
    }
    .width('100%')
    .height('100%')
  }
}
