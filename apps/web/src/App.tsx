import { ErrorBoundary } from './components/ui/ErrorBoundary';
import { SessionGate } from './shell/SessionGate';
import { DesktopShell } from './shell/DesktopShell';

// A standard production build is legacy even if its environment contains
// the dev flag. Build a separate, explicit preview artifact to opt in.
const verifiedCanvas = import.meta.env.VITE_VERIFIED_CANVAS === '1' &&
  (import.meta.env.DEV || import.meta.env.MODE === 'verified-canvas-preview');

export default function App() {
  return (
    <ErrorBoundary>
      <SessionGate>
        <DesktopShell verifiedCanvas={verifiedCanvas} />
      </SessionGate>
    </ErrorBoundary>
  );
}
