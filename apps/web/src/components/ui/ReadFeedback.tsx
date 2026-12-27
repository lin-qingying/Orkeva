import { ActionButton } from './ActionButton';

/** Read-only feedback, distinct from the data surface and any mutation action.
 * Retain the retry control during its own request so focus is not lost on
 * transient loading; aria-disabled keeps that request single-interaction. */
export function ReadFeedback({ error, message, retryLabel, onRetry, className, retrying = false, comfortable = false, retryVariant = 'ghost' }: {
  error: boolean;
  message: string;
  retryLabel: string;
  onRetry: () => void;
  className?: string;
  retrying?: boolean;
  comfortable?: boolean;
  retryVariant?: 'ghost' | 'secondary';
}) {
  return <div className={className}>
    <span role={error ? 'alert' : 'status'} className="min-w-0 break-words">{message}</span>
    {(error || retrying) && <ActionButton label={retryLabel} tooltip={false} variant={retryVariant} size="sm"
      touchTarget={comfortable ? 'comfortable' : undefined}
      aria-disabled={retrying || undefined} aria-busy={retrying || undefined}
      className="aria-disabled:cursor-wait aria-disabled:opacity-60"
      onClick={() => { if (!retrying) onRetry(); }} />}
  </div>;
}
