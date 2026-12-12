import { useState, type InputHTMLAttributes, type TextareaHTMLAttributes } from 'react';
import { Eye, EyeOff } from 'lucide-react';

interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  mono?: boolean;
}

export function Input({ mono = false, type = 'text', className = '', ...props }: InputProps) {
  const [revealed, setRevealed] = useState(false);
  const isPassword = type === 'password';

  return (
    <div className="relative flex w-full items-center">
      <input
        type={isPassword && revealed ? 'text' : type}
        className={`h-8 w-full rounded-lg border border-[var(--border-default)] bg-[var(--bg-input)] px-2.5 text-[12.5px] text-[var(--text-primary)] placeholder-[var(--text-muted)] outline-none transition-all duration-120 focus:border-[var(--accent)] focus:ring-2 focus:ring-[var(--accent-soft)] ${
          mono ? 'font-mono text-[12px]' : ''
        } ${isPassword ? 'pr-8' : ''} ${className}`}
        {...props}
      />
      {isPassword && (
        <button
          type="button"
          tabIndex={-1}
          onClick={() => setRevealed((v) => !v)}
          className="absolute right-2 cursor-pointer text-[var(--text-muted)] transition hover:text-[var(--text-primary)]"
        >
          {revealed ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
        </button>
      )}
    </div>
  );
}

interface TextareaProps extends TextareaHTMLAttributes<HTMLTextAreaElement> {
  mono?: boolean;
}

export function Textarea({ mono = false, className = '', ...props }: TextareaProps) {
  return (
    <textarea
      className={`w-full resize-none rounded-lg border border-[var(--border-default)] bg-[var(--bg-input)] p-2.5 text-[12.5px] leading-relaxed text-[var(--text-primary)] placeholder-[var(--text-muted)] outline-none transition-all duration-120 focus:border-[var(--accent)] focus:ring-2 focus:ring-[var(--accent-soft)] ${
        mono ? 'font-mono text-[12px]' : ''
      } ${className}`}
      {...props}
    />
  );
}
