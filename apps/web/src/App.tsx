import { useLayoutEffect } from 'react';
import { useI18n } from './subsystems/i18n';
import { ErrorBoundary } from './components/ui/ErrorBoundary';
import { DesktopShell } from './shell/DesktopShell';

export default function App() {
  // The document must describe the language actually rendered, including
  // an optimistic preference change and rollback when that change is rejected.
  const { locale } = useI18n();
  useLayoutEffect(() => { document.documentElement.lang = locale; }, [locale]);
  return (
    <ErrorBoundary>
      <DesktopShell />
    </ErrorBoundary>
  );
}
