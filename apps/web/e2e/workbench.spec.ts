import { expect, test } from '@playwright/test';

const TOKEN = '0123456789abcdef'.repeat(4);

test.describe('Zen Workbench E2E', () => {
  test.beforeEach(async ({ request }) => {
    await request.post('/__test/reset-token');
  });

  test('1. extracts #zen_bootstrap, strips URL immediately, writes zero localStorage, and handles 401 reconnect', async ({
    page,
    request,
  }) => {
    await page.goto(`/#zen_bootstrap=${TOKEN}`);
    await expect(page.getByText('Zen Workbench')).toBeVisible();
    expect(page.url()).not.toContain('zen_bootstrap');

    const storageKeys = await page.evaluate(() => ({
      local: Object.keys(window.localStorage).length,
      session: Object.keys(window.sessionStorage).length,
    }));
    expect(storageKeys).toEqual({ local: 0, session: 0 });

    // Wait for the initial snapshot and stream so only the New request sees the rotated token.
    const stream = page.locator('[title="SSE: connected"]');
    await expect(stream).toBeVisible();
    const rotated = await (await request.post('/__test/rotate-token')).json();
    await page.getByRole('button', { name: 'New' }).click();
    await expect(page.getByText('Unlock Workbench')).toBeVisible();

    await page.getByLabel('Bootstrap Token (64-hex from workbench.json)').fill(rotated.token);
    await page.getByRole('button', { name: 'Unlock Workbench' }).click();
    await expect(page.getByText('Zen Workbench')).toBeVisible();
    await expect(stream).toBeVisible();
  });

  test('2. creates session, renders chat transcript with XSS neutralized, and submits turn', async ({
    page,
  }) => {
    // A pending approval or plan locks Send. Keep the shared governance fixture for case 3.
    await page.route('**/sessions/sess-demo-1/approvals?state=pending', (route) =>
      route.fulfill({ json: { schema_version: 'zen.workbench/v1', items: [] } }));
    await page.route('**/sessions/sess-demo-1/interaction', (route) =>
      route.fulfill({ json: { schema_version: 'zen.workbench/v1', interaction: null } }));
    await page.goto(`/#zen_bootstrap=${TOKEN}`);
    await expect(page.getByTestId('chat-timeline')).toBeVisible();
    await expect(page.getByText('Safe reply', { exact: false })).toBeVisible();

    // Verify XSS script tag did not execute and was neutralized
    const xssFlag = await page.evaluate(() => (window as unknown as { __xss?: number }).__xss);
    expect(xssFlag).toBeUndefined();

    await page.getByPlaceholder('Send a message to zen-personal...').fill('Hello from E2E');
    await page.getByRole('button', { name: 'Send' }).click();
    await expect(page.getByText('Echo: Hello from E2E')).toBeVisible();
  });

  test('3. enforces Once-only approval lock, StopDirectiveBanner, StagePillBar switch, and shell cancel', async ({
    page,
  }) => {
    await page.goto(`/#zen_bootstrap=${TOKEN}`);

    await expect(page.getByTestId('stop-directive-banner')).toBeVisible();
    await expect(page.getByTestId('stop-directive-banner')).toContainText('blocker_stop');

    const approvalCard = page.getByTestId('approval-card-apr-write-1');
    await expect(approvalCard).toBeVisible();
    await expect(approvalCard.getByRole('button', { name: 'Approve (once)' })).toBeVisible();
    await expect(approvalCard.getByRole('button', { name: /session/i })).toHaveCount(0);

    const planCard = page.getByTestId('plan-review-card');
    await expect(planCard).toBeVisible();
    await expect(planCard).toContainText('Inspect workspace');
    await planCard.getByRole('button', { name: 'Approve Plan' }).click();
    await expect(planCard).toBeHidden();

    await page.getByTestId('stage-pill-bar').getByRole('button', { name: 'plan' }).click();

    const strip = page.getByTestId('live-multi-handle-strip');
    await expect(strip).toBeVisible();
    await strip.getByRole('button', { name: /Live Handles/i }).click();
    await strip.getByRole('button', { name: 'Cancel Shell' }).click();
    await expect(strip).toBeHidden();
  });

  test('4. browses readonly files tree, binary badge, and literal search', async ({ page }) => {
    await page.goto(`/#zen_bootstrap=${TOKEN}`);

    const filesPanel = page.getByTestId('readonly-files-panel');
    await expect(filesPanel).toBeVisible();
    await filesPanel.getByRole('button', { name: 'sub', exact: true }).click();
    await expect(filesPanel.getByRole('button', { name: 'sub/nested.txt' })).toBeVisible();
    await filesPanel.getByRole('button', { name: '.. (workspace root)' }).click();
    await filesPanel.getByRole('button', { name: 'README.md' }).click();
    await expect(filesPanel).toContainText('# Zen Workbench Readme Line');

    await filesPanel.getByRole('button', { name: 'image.bin' }).click();
    await expect(filesPanel).toContainText('Binary file (64 bytes)');

    await filesPanel.getByPlaceholder('Literal search...').fill('Readme');
    await filesPanel.getByRole('button', { name: 'Find' }).click();
    await expect(filesPanel).toContainText('Matched: Readme');
  });

  test('5. runs Skills 2-step attach, MCP grants view, Memory recall/delete, and Ops metrics dashboard', async ({
    page,
  }) => {
    await page.goto(`/#zen_bootstrap=${TOKEN}`);

    // Skills 2-step
    await page.getByRole('button', { name: 'Skills' }).click();
    const skillsPanel = page.getByTestId('skills-panel');
    await skillsPanel.getByRole('button', { name: 'Prepare Attach' }).click();
    await skillsPanel.getByRole('button', { name: 'Confirm' }).click();
    await expect(skillsPanel).toContainText('Attached Skills (1)');

    // MCP grants & controlled check/revoke actions
    await page.getByRole('button', { name: 'MCP' }).click();
    const mcpPanel = page.getByTestId('mcp-panel');
    await expect(mcpPanel).toContainText('Stdio Write (Docker): Ready');
    await expect(mcpPanel).toContainText('Remote Write (HTTP/SSE): Ready');
    const localCard = mcpPanel.getByTestId('mcp-server-srv-local');
    await localCard.getByRole('button', { name: 'Inspect Grants' }).click();
    await expect(mcpPanel).toContainText('srv-local.write_doc');

    const remoteCard = mcpPanel.getByTestId('mcp-server-github_remote');
    await expect(remoteCard).toContainText('write_external');
    await expect(remoteCard).toContainText('https://mcp.github.example');
    await remoteCard.getByRole('button', { name: 'Check / Refresh' }).click();
    await expect(mcpPanel.getByTestId('mcp-status-banner')).toContainText(
      'Remote MCP probe succeeded'
    );
    await expect(mcpPanel).toContainText('mcp.github_remote.create_issue');
    await mcpPanel.getByRole('button', { name: 'Revoke', exact: true }).click();
    await expect(mcpPanel.getByTestId('mcp-status-banner')).toContainText(
      'Revoked grant mcp.github_remote.create_issue'
    );
    await expect(mcpPanel).toContainText('No tool grants recorded for this server.');

    // Memory & Ops/Metrics
    await page.getByRole('button', { name: 'Memory & Ops' }).click();
    const opsPanel = page.getByTestId('ops-metrics-panel');
    await expect(opsPanel.getByTestId('ops-metrics-dashboard')).toContainText('420ms / 1200ms');
    await expect(opsPanel.getByTestId('ops-metrics-dashboard')).toContainText('runs:4');
    await expect(opsPanel.getByTestId('ops-metrics-dashboard')).toContainText('approval_required: 2');
    await expect(opsPanel.getByTestId('ops-metrics-dashboard')).toContainText('skill.demo@1.0.0');
    await expect(opsPanel).toContainText('sha256:demo');
    await expect(opsPanel).toContainText('canonical');
    await opsPanel.getByPlaceholder('Recall memories...').fill('deterministic');
    await opsPanel.getByRole('button', { name: 'Recall' }).click();
    await expect(opsPanel).toContainText('Recalled canonical workspace guidance');
    await opsPanel.getByLabel('Delete memory Alpha Rule').click();
    await expect(opsPanel).not.toContainText('Alpha Rule');
  });

  test('reads context only while open and discards a delayed response', async ({ page }, info) => {
    const path = '/api/workbench/v1/sessions/sess-demo-1/context';
    const reads: string[] = [];
    const writes: string[] = [];
    page.on('request', (req) => {
      const url = new URL(req.url());
      if (req.method() !== 'GET') writes.push(req.method() + ' ' + url.pathname);
      if (url.pathname.endsWith('/context')) reads.push(url.pathname + url.search);
    });
    await page.goto(`/#zen_bootstrap=${TOKEN}`);
    const trigger = page.getByRole('button', { name: 'Session context' });
    const dialog = page.getByRole('dialog', { name: 'Session context' });
    await expect(trigger).toBeVisible();
    expect(reads).toEqual([]);

    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    let finished!: () => void;
    const settled = new Promise<void>((resolve) => { finished = resolve; });
    await page.route(path, async (route) => {
      await held;
      await route.fulfill({ json: {
        state: 'partial', estimated_input_units: 991, hard_input_limit_units: 8192,
        source_units: null, actual_input_tokens: null, saved_units: null,
        constraint_coverage: null, drop_reasons: [],
      } });
      finished();
    }, { times: 1 });
    await trigger.press('Enter');
    await expect(dialog).toContainText('Loading');
    await expect.poll(() => reads.length).toBe(1);
    await page.keyboard.press('Escape');
    await expect(trigger).toBeFocused();

    for (const width of [1280, 360]) {
      await page.setViewportSize({ width, height: 800 });
      await trigger.click();
      await expect(dialog).toContainText('5,279 tokens');
      if (width === 1280) {
        release();
        await settled;
      }
      await expect(dialog).toContainText('-42 units');
      await expect(dialog).toContainText('History removed');
      await expect(dialog).not.toContainText('991 units');
      const bounds = await dialog.boundingBox();
      expect(bounds!.x).toBeGreaterThanOrEqual(0);
      expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(width);
      expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      await page.screenshot({ path: info.outputPath(`context-${width}.png`) });
      await dialog.getByRole('button', { name: 'Close' }).click();
      await expect(dialog).toBeHidden();
    }
    expect(reads).toEqual([path, path, path]);
    expect(writes).toEqual([]);
  });

  test('6. renders compact /embed ZenCopilotPanel route', async ({ page }) => {
    await page.goto(`/embed?external_scope=proj-alpha#zen_bootstrap=${TOKEN}`);
    const copilot = page.getByTestId('zen-copilot-panel');
    await expect(copilot).toBeVisible();
    await expect(copilot).toContainText('Zen Copilot');
    await expect(copilot).toContainText('scope:proj-alpha');
  });

  test('7. verifies packaged style isolation and the scoped runs portal', async ({ page }) => {
    // Load only the shipped stylesheet, without the standalone app's Tailwind reset.
    await page.route('**/assets/*.css', (route) => route.fulfill({ contentType: 'text/css', body: '' }));
    await page.goto(`/embed?embedded=1#zen_bootstrap=${TOKEN}`);
    const panel = page.getByTestId('zen-copilot-panel');
    await expect(panel.getByText('Zen Copilot')).toBeVisible();
    await page.evaluate(() => {
      document.getElementById('root')!.style.height = '420px';
      const outside = document.createElement('div');
      outside.id = 'outside';
      outside.className = 'flex h-full bg-white';
      document.body.append(outside);
    });
    const hostStyle = () => page.locator('#outside').evaluate((el) => {
      const style = getComputedStyle(el);
      return [style.display, style.backgroundColor, style.getPropertyValue('--color-white'),
        getComputedStyle(document.body).margin];
    });
    const before = await hostStyle();
    await page.addStyleTag({ path: '../../packages/ui/dist/styles.css' });
    expect(await hostStyle()).toEqual(before);
    await expect(panel).toHaveCSS('height', '420px');
    await expect(panel).toHaveCSS('display', 'flex');
    await expect(panel).toHaveCSS('background-color', 'rgb(255, 255, 255)');
    await panel.getByRole('button', { name: 'Open Program Runs' }).click();
    const drawer = panel.getByRole('dialog');
    await expect(drawer).toHaveCSS('position', 'fixed');
    await expect(drawer).toHaveCSS('display', 'flex');
    await expect(panel.locator('[data-testid="copilot-overlay"]')).toHaveCSS('position', 'fixed');
    await drawer.getByRole('button', { name: 'Close Drawer' }).click();
    await expect(drawer).toBeHidden();
  });
});
