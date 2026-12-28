import { expect, test, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

/**
 * For every device project: screenshot each screen, fail on serious/critical axe violations
 * and on horizontal overflow (content wider than the viewport).
 */
const SCREENS: { name: string; path: string; axe: boolean }[] = [
  { name: 'menu', path: '/', axe: true },
  { name: 'decks', path: '/decks', axe: true },
  { name: 'styles', path: '/styles', axe: true },
  { name: 'profile', path: '/profile', axe: true },
  // 3D mock scene (no server). Canvas content is not auditable by axe; HUD DOM still is.
  { name: 'game-mock', path: '/?scene=1', axe: false },
];

async function settle(page: Page): Promise<void> {
  await page.waitForLoadState('networkidle');
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(800);
}

for (const screen of SCREENS) {
  test(`${screen.name}`, async ({ page }, info) => {
    await page.addInitScript(() => localStorage.setItem('cw-nickname', 'Тестер'));
    await page.goto(screen.path);
    await settle(page);

    await page.screenshot({ path: `e2e-results/screens/${info.project.name}/${screen.name}.png`, fullPage: false });

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect.soft(overflow, 'horizontal overflow (px)').toBeLessThanOrEqual(1);

    const overflowY = await page.evaluate(
      () => document.documentElement.scrollHeight - document.documentElement.clientHeight,
    );
    expect.soft(overflowY, 'vertical overflow (px)').toBeLessThanOrEqual(1);

    if (screen.axe) {
      const result = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze();
      const blocking = result.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
      await info.attach('axe.json', { body: JSON.stringify(result.violations, null, 2), contentType: 'application/json' });
      expect
        .soft(
          blocking.map((v) => `${v.impact}: ${v.id} — ${v.help} (${v.nodes.length})`),
          'serious/critical axe violations',
        )
        .toEqual([]);
    }
  });
}
