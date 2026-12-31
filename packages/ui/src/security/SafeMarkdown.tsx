import ReactMarkdown from 'react-markdown';

const SAFE_PROTOCOLS = new Set(['http:', 'https:', 'mailto:']);

export function sanitizeLinkUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('#') || (trimmed.startsWith('/') && !trimmed.startsWith('//'))) {
    return trimmed;
  }
  try {
    const parsed = new URL(trimmed);
    if (SAFE_PROTOCOLS.has(parsed.protocol.toLowerCase())) {
      return parsed.toString();
    }
    return '';
  } catch {
    return '';
  }
}

export interface SafeMarkdownProps {
  content: string;
  className?: string;
}

/**
 * XSS-safe Markdown renderer: raw HTML is never parsed (`rehype-raw` forbidden),
 * `javascript:` / `data:` links are neutralized, and external links enforce
 * `rel="noopener noreferrer"`.
 */
export function SafeMarkdown({ content, className }: SafeMarkdownProps) {
  return (
    <div className={className ? `zen-markdown ${className}` : 'zen-markdown'}>
      <ReactMarkdown
        urlTransform={(url) => sanitizeLinkUrl(url)}
        components={{
          a({ href, children }) {
            const safeHref = href ? sanitizeLinkUrl(href) : '';
            if (!safeHref) {
              return <span className="underline decoration-dotted opacity-80">{children}</span>;
            }
            return (
              <a
                href={safeHref}
                target="_blank"
                rel="noopener noreferrer"
                className="text-sky-600 underline hover:text-sky-700 dark:text-sky-400 dark:hover:text-sky-300"
              >
                {children}
              </a>
            );
          },
          pre({ children }) {
            return (
              <pre className="my-2 overflow-x-auto rounded-md bg-slate-900 p-3 text-xs text-slate-100 dark:bg-slate-950">
                {children}
              </pre>
            );
          },
          code({ children, className: codeClass }) {
            return (
              <code
                className={
                  codeClass
                    ? codeClass
                    : 'rounded bg-slate-100 px-1 py-0.5 font-mono text-xs text-slate-800 dark:bg-slate-800 dark:text-slate-100'
                }
              >
                {children}
              </code>
            );
          },
        }}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
}
