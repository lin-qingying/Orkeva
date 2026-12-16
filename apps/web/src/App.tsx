import { ErrorBoundary } from './components/ui/ErrorBoundary';
import { SessionGate } from './shell/SessionGate';
import { DesktopShell } from './shell/DesktopShell';

export default function App() {
  return (
    <ErrorBoundary>
      <SessionGate>
        <DesktopShell />
      </SessionGate>
    </ErrorBoundary>
  );
}
