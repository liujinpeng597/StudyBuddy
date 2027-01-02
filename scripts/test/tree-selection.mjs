import assert from "node:assert/strict";
import { mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { chromium, expect } from "@playwright/test";
import { at, session, grant, cleanup } from "./desktop-session.mjs";

try {
  await session(async (api, url, token) => {
    const browser = await chromium.launch({ channel: "msedge", headless: true });
    try {
      const page = await browser.newPage({ extraHTTPHeaders: { "x-kvali-session": token } });
      page.setDefaultTimeout(12000);
      await page.addInitScript(() => {
        window.kvali = { openFolder: async () => null };
      });
      const root = at("测试库");
      mkdirSync(at("测试库", "归档"), { recursive: true });
      mkdirSync(at("测试库", "冲突"));
      for (const name of ["A", "B", "C", "D"]) writeFileSync(at("测试库", name + ".md"), name);
      writeFileSync(at("测试库", "冲突", "D.md"), "keep");
      await api("vault/local", grant((await api("workspace")).id, root));
      await page.goto(url + "/today");
      const tree = page.locator(".tree-wrap");
      const picked = tree.locator("[data-picked]");
      const row = (name) => tree.getByRole("link", { name, exact: true });
      const count = async (n) => {
        await expect(picked).toHaveCount(n, { timeout: 3000 });
      };
      await tree.getByRole("button", { name: "冲突" }).click();
      await expect(tree.locator(".tree-children-collapse:not(.expanded) a").first()).toBeHidden();
      const bounds = await tree.boundingBox();
      const last = await row("D").last().boundingBox();
      const a = await row("C").boundingBox();
      await page.mouse.move(bounds.x + 100, last.y + last.height + 45);
      await page.mouse.down();
      await page.mouse.move(a.x + 24, a.y + 10, { steps: 12 });
      await page.locator(".tree-marquee").waitFor({ state: "visible" });
      await page.mouse.up();
      await count(2);
      assert.ok(page.url().endsWith("/today"));
      await row("A").click({ modifiers: ["Control"] });
      await count(3);
      await row("A").click({ modifiers: ["Control"] });
      await count(2);
      await row("C").click({ button: "right" });
      await page.getByRole("menuitem", { name: /移动到/ }).click();
      await page.getByLabel("目标文件夹").selectOption({ value: "测试库/冲突" });
      await page.getByRole("button", { name: "移动", exact: true }).click();
      await count(1);
      assert.equal(readFileSync(at("测试库", "冲突", "D.md"), "utf8"), "keep");
      assert.equal(readFileSync(at("测试库", "冲突", "C.md"), "utf8"), "C");
      await tree.press("Escape");
      await count(0);
      await row("A").click({ modifiers: ["Control"] });
      await row("B").click({ modifiers: ["Shift"] });
      await count(2);
      await row("A").dragTo(tree.getByRole("button", { name: "归档" }));
      await count(0);
      for (const name of ["A", "B"])
        assert.equal(readFileSync(at("测试库", "归档", name + ".md"), "utf8"), name);
      const archive = tree.getByRole("button", { name: "归档" });
      if ((await archive.getAttribute("aria-expanded")) === "false") await archive.click();
      await row("A").click({ modifiers: ["Control"] });
      await row("B").click({ modifiers: ["Control"] });
      await count(2);
      await row("B").click({ button: "right" });
      await page.getByRole("menuitem", { name: /移入回收站/ }).click();
      await page.getByRole("button", { name: "取消", exact: true }).click();
      await count(2);
      await tree.press("Delete");
      await page.getByRole("button", { name: "移入回收站", exact: true }).click();
      await count(0);
      await expect(row("A")).toHaveCount(0);
      await expect(row("B")).toHaveCount(0);
      assert.equal(readFileSync(at("测试库", "D.md"), "utf8"), "D");
      console.log("Tree selection, conflict, drag, cancel and trash passed");
    } finally {
      await browser.close();
    }
  });
} finally {
  cleanup();
}
