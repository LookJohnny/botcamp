import assert from "node:assert/strict";
import { URL } from "node:url";

// Supply a Playwright page at a disposable local workspace, signed in with
// a synthetic user and no dialogs open. This test does not switch accounts.
export async function verifyRailKeyboard(page) {
  assert.equal(new URL(page.url()).hostname, "127.0.0.1");
  const item = id => page.getByTestId(id);
  const focused = locator => locator.evaluate(el => el === el.ownerDocument.activeElement);
  const failures = [];
  for (const [triggerId, menuId] of [
    ["rail-settings-btn", "rail-settings-popover"],
    ["account-switcher-btn", "account-switcher-menu"],
  ]) {
    const trigger = item(triggerId);
    const menu = item(menuId);
    await trigger.focus();
    await page.keyboard.press("Enter");
    await menu.waitFor();
    const inside = () => menu.evaluate(el => el.contains(el.ownerDocument.activeElement));
    for (let i = 0; i < 4 && !(await inside()); i++) {
      await page.keyboard.press("Tab");
    }
    assert(await inside(), "Could not reach " + menuId + " from the keyboard");
    await page.keyboard.press("Escape");
    await menu.waitFor({ state: "hidden" });
    if (!(await focused(trigger))) failures.push(triggerId);
    if (triggerId === "rail-settings-btn") {
      await page.keyboard.press("Tab");
      if (!(await focused(item("account-switcher-btn")))) failures.push("next Tab");
    }
  }
  assert.deepEqual(failures, [], "Incorrect focus after Escape");
}
