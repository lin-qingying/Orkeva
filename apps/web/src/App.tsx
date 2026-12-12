import { ErrorBoundary } from './components/ui/ErrorBoundary';
import { DesktopShell } from './shell/DesktopShell';

export default function App() {
  return (
    <ErrorBoundary>
      <DesktopShell />
    </ErrorBoundary>
  );
}
