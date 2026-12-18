import { ErrorBoundary } from './components/ui/ErrorBoundary';
import { SessionGate } from './shell/SessionGate';
import { DesktopShell } from './shell/DesktopShell';

export default function App() {
  return (
    <ErrorBoundary>
      <SessionGate>
        <DesktopShell verifiedCanvas={import.meta.env.DEV && import.meta.env.VITE_VERIFIED_CANVAS === '1'} />
      </SessionGate>
    </ErrorBoundary>
  );
}
