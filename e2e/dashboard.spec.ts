import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

/**
 * Runs against the sandbox: real server + built dashboard + simulated Discord (FakeDiscord).
 * Tests share one server and run in order; later tests rely on earlier ones (e.g. the warning).
 */
test.describe.configure({ mode: 'serial' });

const ROUTES = [
  '',
  'builder',
  'members',
  'roles',
  'roles?tab=access',
  'roles?tab=temporary',
  'security',
  'security/antiraid',
  'security/antinuke',
  'security/antiscam',
  'security/automod',
  'security/lockdown',
  'security/incidents',
  'moderation/cases',
  'moderation/cases?tab=settings',
  'moderation/warnings',
  'moderation/bans',
  'moderation/appeals',
  'moderation/appeals?tab=settings',
  'moderation/moderators',
  'moderation/audit',
  'community/welcome',
  'community/welcome?tab=dm',
  'community/welcome?tab=goodbye',
  'community/roles',
  'community/roles?tab=auto',
  'community/roles?tab=groups',
  'community/verification',
  'community/verification?tab=review',
  'community/tickets',
  'community/tickets?tab=panels',
  'community/tickets?tab=settings',
  'community/levels',
  'community/levels?tab=settings',
  'community/levels?tab=seasons',
  'community/levels?tab=birthdays',
  'community/levels?tab=polls',
  'community/giveaways',
  'community/giveaways?tab=settings',
  'community/events',
  'community/events?tab=settings',
  'community/suggestions',
  'community/suggestions?tab=settings',
  'automation/embeds',
  'automation/commands',
  'automation/scheduled',
  'automation/builder',
  'automation/integrations',
  'automation/integrations?tab=settings',
  'management/analytics',
  'management/backups',
  'management/backups?tab=settings',
  'management/health',
  'management/settings',
  'management/settings?tab=logging',
  'management/settings?tab=privacy',
  'management/settings?tab=sessions',
];

/** Collects page crashes, console errors and failed API calls; returns the list to assert on. */
function watch(page: Page): string[] {
  const problems: string[] = [];
  const allowed = [/cdn\.discordapp\.com/, /status of 401.*\/api\/auth\/me|\/api\/auth\/me.*401/];
  page.on('pageerror', (e) => problems.push(`page error: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const text = `${m.text()} ${m.location().url ?? ''}`;
    if (!allowed.some((r) => r.test(text)) && !text.includes('/api/')) problems.push(`console: ${text}`);
  });
  page.on('response', (r) => {
    if (!r.url().includes('/api/') || r.status() < 400) return;
    if (r.status() === 401 && r.url().endsWith('/api/auth/me')) return;
    problems.push(`api ${r.status()} ${r.request().method()} ${new URL(r.url()).pathname}`);
  });
  return problems;
}

async function signIn(page: Page): Promise<string> {
  await page.goto('/login');
  await page.getByRole('link', { name: 'Sign in with Discord' }).click();
  await page.waitForURL('**/servers');
  // The builder test renames the server, so open the first server card rather than a name.
  await page.locator('main a[href^="/g/"]').first().click();
  await page.waitForURL(/\/g\/\d+$/);
  return /\/g\/(\d+)/.exec(page.url())![1]!;
}

async function axe(page: Page, label: string) {
  const result = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  const serious = result.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  expect(serious.map((v) => `${label}: ${v.id} (${v.impact}) ${v.help} → ${v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(' | ')}`)).toEqual([]);
}

let guildId = '';

test('sign-in page is accessible and signing in works', async ({ page }) => {
  const problems = watch(page);
  await page.goto('/login');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await axe(page, 'login');
  guildId = await signIn(page);
  await expect(page.getByRole('heading', { name: 'Overview' })).toBeVisible();
  expect(problems).toEqual([]);
});

test('every dashboard page loads without errors', async ({ page }) => {
  test.setTimeout(240_000);
  const problems = watch(page);
  guildId = await signIn(page);
  for (const route of ROUTES) {
    await page.goto(`/g/${guildId}/${route}`);
    await expect(page.locator('main h1'), route).toBeVisible();
    await page.waitForLoadState('networkidle');
    await expect(page.getByText('Could not load this data'), route).toHaveCount(0);
  }
  expect(problems).toEqual([]);
});

test('key pages pass automated accessibility checks (light and dark)', async ({ page }) => {
  test.setTimeout(180_000);
  guildId = await signIn(page);
  for (const theme of ['light', 'dark'] as const) {
    await page.evaluate((t) => localStorage.setItem('fs-theme', t), theme);
    for (const route of ['', 'members', 'security', 'security/antiraid', 'community/welcome', 'builder', 'moderation/cases', 'management/settings']) {
      await page.goto(`/g/${guildId}/${route}`);
      await expect(page.locator('main h1')).toBeVisible();
      await page.waitForLoadState('networkidle');
      await axe(page, `${theme} /${route}`);
    }
  }
  await page.evaluate(() => localStorage.removeItem('fs-theme'));
});

test('settings are saved, survive a reload and appear in the audit log', async ({ page }) => {
  const problems = watch(page);
  guildId = await signIn(page);
  await page.goto(`/g/${guildId}/management/settings`);
  await page.getByLabel('Time zone').fill('Europe/Istanbul');
  await expect(page.getByText('You have unsaved changes')).toBeVisible();
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByText('Changes saved')).toBeVisible();
  await page.reload();
  await expect(page.getByLabel('Time zone')).toHaveValue('Europe/Istanbul');
  await page.goto(`/g/${guildId}/moderation/audit`);
  await expect(page.getByText('config.general.update').first()).toBeVisible();
  expect(problems).toEqual([]);
});

test('a moderator can warn a member and the case is recorded', async ({ page }) => {
  const problems = watch(page);
  guildId = await signIn(page);
  await page.goto(`/g/${guildId}/members`);
  await page.getByRole('row', { name: /ada/ }).click();
  const drawer = page.getByRole('dialog', { name: 'ada' });
  await expect(drawer).toBeVisible();
  await drawer.getByRole('button', { name: 'Warn' }).click();
  const dialog = page.getByRole('dialog', { name: 'Moderation action' });
  await dialog.getByLabel('Reason').fill('E2E: please keep it friendly');
  await dialog.getByRole('button', { name: 'Warn' }).click();
  await expect(page.getByText(/Case #\d+ recorded/)).toBeVisible();
  await page.goto(`/g/${guildId}/moderation/warnings`);
  await expect(page.getByRole('row', { name: /ada/ })).toBeVisible();
  expect(problems).toEqual([]);
});

test('command palette, theme and language switch work', async ({ page }) => {
  const problems = watch(page);
  guildId = await signIn(page);
  await expect(page.getByRole('heading', { name: 'Overview' })).toBeVisible();
  await page.keyboard.press('Control+k');
  await page.getByRole('combobox').fill('lockdown');
  await page.keyboard.press('Enter');
  await page.waitForURL(/\/security\/lockdown$/);
  await page.getByRole('button', { name: 'Theme' }).click();
  await page.getByRole('menuitemradio', { name: 'Dark' }).click();
  await expect(page.locator('html')).toHaveClass(/dark/);
  await page.getByRole('button', { name: 'Language: EN' }).click();
  await expect(page.locator('html')).toHaveAttribute('lang', 'tr');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Kilitleme');
  expect(problems).toEqual([]);
});

test('the welcome card preview renders an image', async ({ page }) => {
  const problems = watch(page);
  guildId = await signIn(page);
  await page.evaluate(() => localStorage.setItem('fs-lang', 'en'));
  await page.goto(`/g/${guildId}/community/welcome`);
  const card = page.getByRole('img', { name: 'Welcome card preview' });
  await expect(card).toBeVisible({ timeout: 20_000 });
  expect(await card.getAttribute('src')).toMatch(/^data:image\/png;base64,/);
  expect(problems).toEqual([]);
});

test('the Survivor Forge template previews and builds the server', async ({ page }) => {
  test.setTimeout(180_000);
  const problems = watch(page);
  guildId = await signIn(page);
  await page.goto(`/g/${guildId}/builder`);
  await page.getByRole('button', { name: 'Preview changes' }).click();
  await expect(page.getByText('To create')).toBeVisible({ timeout: 30_000 });
  await page.getByRole('button', { name: /^Apply \d+ change/ }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Apply changes' }).click();
  await expect(page.getByText('Build started')).toBeVisible();
  // When the build finishes, its result opens automatically.
  const result = page.getByRole('dialog', { name: /Build #\d+/ });
  await expect(result).toContainText('Completed', { timeout: 150_000 });
  await expect(result).toContainText(/\d+ done, 0 failed/);
  await result.getByRole('button', { name: 'Close' }).click();
  await expect(page.getByRole('row', { name: /survivor-forge/ })).toContainText('Completed');
  // The automatic pre-build backup now exists.
  await page.goto(`/g/${guildId}/management/backups`);
  await expect(page.getByText('Before a build').first()).toBeVisible();
  expect(problems).toEqual([]);
});

test('phone-sized screens get the navigation drawer and no sideways scrolling', async ({ page }) => {
  const problems = watch(page);
  guildId = await signIn(page);
  await page.setViewportSize({ width: 390, height: 844 });
  for (const route of ['', 'members', 'builder', 'security', 'security/lockdown', 'moderation/cases', 'community/welcome', 'community/tickets', 'community/levels', 'automation/embeds', 'automation/builder', 'management/analytics', 'management/health', 'management/settings']) {
    await page.goto(`/g/${guildId}/${route}`);
    await expect(page.locator('main h1')).toBeVisible();
    await page.waitForLoadState('networkidle');
    const overflow = await page.evaluate(() => {
      const extra = document.documentElement.scrollWidth - window.innerWidth;
      // Name the outermost elements that stick out, so a failure points at the culprit.
      const wide = [...document.querySelectorAll('body *')].filter((el) => el.getBoundingClientRect().right > window.innerWidth + 1 && !el.parentElement?.closest('[data-overflow-reported]'));
      const culprits = wide.filter((el) => !wide.includes(el.parentElement!)).slice(0, 5).map((el) => `${el.tagName.toLowerCase()}.${String(el.className).split(' ').slice(0, 4).join('.')} right=${Math.round(el.getBoundingClientRect().right)}`);
      return { extra, culprits };
    });
    expect(overflow.extra, `horizontal overflow on /${route}: ${overflow.culprits.join(' | ')}`).toBeLessThanOrEqual(1);
  }
  await page.getByRole('button', { name: 'Open navigation' }).click();
  await page.getByRole('dialog', { name: 'Navigation' }).getByRole('link', { name: 'Security center' }).click();
  await page.waitForURL(/\/security$/);
  expect(problems).toEqual([]);
});

// Opt-in visual review: SCREENSHOTS=1 npx playwright test -g "screenshots"
test('screenshots of key pages for visual review', async ({ page }) => {
  test.skip(!process.env.SCREENSHOTS, 'Set SCREENSHOTS=1 to capture review screenshots.');
  test.setTimeout(180_000);
  guildId = await signIn(page);
  for (const theme of ['dark', 'light'] as const) {
    await page.evaluate((t) => localStorage.setItem('fs-theme', t), theme);
    for (const route of ['', 'security', 'builder', 'community/welcome', 'management/analytics', 'moderation/cases']) {
      await page.goto(`/g/${guildId}/${route}`);
      await expect(page.locator('main h1')).toBeVisible();
      await page.waitForLoadState('networkidle');
      await page.screenshot({ path: `test-results/screens/${theme}-${route.replace(/\//g, '_') || 'overview'}.png`, fullPage: false });
    }
  }
});
