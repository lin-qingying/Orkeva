/** Render the complete filesystem value, never an ellipsis or a shortened
 * display name. Let long path segments wrap without inserting characters
 * into the selectable text (including spaces in valid filenames). */
export function FullPathText({ path, className = '' }: { path: string; className?: string }) {
  return <span dir="ltr" className={'min-w-0 max-w-full select-text whitespace-break-spaces [overflow-wrap:anywhere] ' + className}>{path}</span>;
}
