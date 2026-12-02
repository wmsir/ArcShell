import { ArcShellWebContainer } from '../components/ArcShellWebContainer';
import { handleBackPressFor } from '../common/OhosHostState';

@Entry
@Component
struct XftpPage {
  onBackPress(): boolean {
    return handleBackPressFor('xftp');
  }

  build() {
    Column() {
      ArcShellWebContainer({
        launchMode: 'xftp',
        clientId: 'xftp'
      })
    }
    .width('100%')
    .height('100%')
  }
}
