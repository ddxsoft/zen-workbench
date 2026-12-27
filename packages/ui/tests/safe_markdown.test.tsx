import { describe, expect, it } from 'vitest';
import { render } from '@testing-library/react';
import { SafeMarkdown } from '../src/security/SafeMarkdown.js';

describe('SafeMarkdown XSS neutralization', () => {
  it('escapes raw HTML tags instead of rendering executable DOM elements', () => {
    const payload = 'Hello <script>alert(1)</script> and <img src="x" onerror="alert(1)" /> world';
    const { container } = render(<SafeMarkdown content={payload} />);
    expect(container.querySelector('script')).toBeNull();
    expect(container.querySelector('img')).toBeNull();
    expect(container.textContent).toContain('<script>alert(1)</script>');
  });

  it('neutralizes javascript: and data: links while enforcing rel=noopener noreferrer on https links', () => {
    const payload = [
      '[click-js](javascript:alert(1))',
      '[click-data](data:text/html,<script>alert(1)</script>)',
      '[safe-site](https://example.com/docs)',
    ].join('\n\n');

    const { container } = render(<SafeMarkdown content={payload} />);
    const links = Array.from(container.querySelectorAll('a'));

    for (const link of links) {
      const href = link.getAttribute('href') ?? '';
      expect(href.toLowerCase().startsWith('javascript:')).toBe(false);
      expect(href.toLowerCase().startsWith('data:')).toBe(false);
    }

    const safeLink = links.find((a) => a.textContent === 'safe-site');
    expect(safeLink).toBeTruthy();
    expect(safeLink?.getAttribute('href')).toBe('https://example.com/docs');
    expect(safeLink?.getAttribute('rel')).toBe('noopener noreferrer');
    expect(safeLink?.getAttribute('target')).toBe('_blank');
  });
});
