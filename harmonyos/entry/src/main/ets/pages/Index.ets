import { ArcShellWebContainer } from '../components/ArcShellWebContainer';
import { handleBackPressFor } from '../common/OhosHostState';

@Entry
@Component
struct Index {
  onBackPress(): boolean {
    return handleBackPressFor('main');
  }

  build() {
    ArcShellWebContainer({
      launchMode: 'main',
      clientId: 'main'
    })
  }
}
