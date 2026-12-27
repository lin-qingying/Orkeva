import { Component, type ErrorInfo, type ReactNode } from 'react';
import { Button } from './Button';

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends Component<Props, State> {
  public state: State = { hasError: false, message: '' };

  public static getDerivedStateFromError(error: Error): State {
    return { hasError: true, message: error.message || 'Unexpected render error' };
  }

  public componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('[orkeva:ui] error boundary caught:', error, info);
  }

  public render() {
    if (this.state.hasError) {
      return (
        <div className="flex h-screen w-screen flex-col items-center justify-center bg-[var(--bg-app)] p-6 text-center">
          <p className="text-ui-14px font-medium text-[var(--text-primary)]">
            界面渲染出现异常
          </p>
          <p className="mt-1 max-w-[420px] font-mono text-ui-12px text-[var(--text-muted)]">
            {this.state.message}
          </p>
          <Button
            variant="primary"
            className="mt-4"
            onClick={() => this.setState({ hasError: false, message: '' })}
          >
            恢复视图
          </Button>
        </div>
      );
    }
    return this.props.children;
  }
}
