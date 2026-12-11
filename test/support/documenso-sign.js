// Signs a Documenso document as the recipient, in a browser tab, the way a client would:
// draw a signature, tap the field, Complete, confirm. Used by the e2e test against a real server.
export async function signOnDocumenso(browser, link, { shots } = {}) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
  try {
    await page.goto(link);
    await page.waitForLoadState('networkidle');
    const draw = async (canvas) => {
      const bb = await canvas.boundingBox();
      await page.mouse.move(bb.x + 20, bb.y + bb.height * 0.6);
      await page.mouse.down();
      for (let i = 1; i <= 30; i++) await page.mouse.move(bb.x + 20 + i * (bb.width - 40) / 30, bb.y + bb.height * (0.6 - Math.sin(i / 2) * 0.3));
      await page.mouse.up();
    };
    const remaining = () => page.locator('text=/\\d+ Fields? Remaining/').first().innerText().catch(() => '');
    for (let i = 0; i < 6 && /[1-9]\d* Fields? Remaining/.test(await remaining()); i++) {
      await page.locator('button:visible', { hasText: 'Next Field' }).first().click();
      await page.waitForTimeout(600);
      // fields are drawn on a canvas: click just under the "Click to insert field" tooltip
      const tip = page.getByText('Click to insert field').first();
      const bb = await tip.boundingBox();
      await page.mouse.click(bb.x + bb.width / 2, bb.y + bb.height + 22);
      const dlg = page.locator('[role=dialog]');
      await dlg.waitFor({ timeout: 3000 }).catch(() => {});
      if (await dlg.count()) {
        await draw(dlg.locator('canvas').first());
        await dlg.locator('button', { hasText: /^(Next|Save|Done|Sign|Insert|Confirm)$/ }).last().click();
        await dlg.waitFor({ state: 'detached' });
      }
      await page.waitForTimeout(800);
    }
    if (shots) await page.screenshot({ path: shots + '-signing.png' });
    await page.locator('button:visible', { hasText: /^Complete$/ }).first().click();
    const confirm = page.locator('[role=dialog]');
    await confirm.waitFor();
    await confirm.locator('button', { hasText: /^Sign$/ }).click();
    await page.waitForURL(/\/complete/, { timeout: 30000 });
    await page.getByText('Document Signed').first().waitFor();
    if (shots) await page.screenshot({ path: shots + '-signed.png' });
  } finally {
    await page.close();
  }
}
