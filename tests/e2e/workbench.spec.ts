import { execFileSync } from "node:child_process";
import path from "node:path";
import { createHmac } from "node:crypto";
import { mkdir, readFile, readdir, writeFile, rename, unlink, rmdir } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";

async function openWorkbench(page: Page) {
  await page.goto("/");
  await expect(page).toHaveURL(/\/today$/);
}

function seedTestUser() {
  const tsxCli = path.resolve("node_modules", "tsx", "dist", "cli.mjs");
  execFileSync(process.execPath, [tsxCli, "scripts/test/seed-test-user.ts"], {
    cwd: process.cwd(),
    env: process.env,
    stdio: "pipe"
  });
}

test.beforeEach(() => {
  if (!process.env.KVALI_SESSION || process.env.STUDYBUDDY_TEST_MODE !== "true") throw Error("请运行 pnpm test:e2e");
  seedTestUser();
});

function rectanglesOverlap(
  left: { x: number; y: number; width: number; height: number },
  right: { x: number; y: number; width: number; height: number }
) {
  return !(
    left.x + left.width <= right.x ||
    right.x + right.width <= left.x ||
    left.y + left.height <= right.y ||
    right.y + right.height <= left.y
  );
}

test("local vault manages Markdown on disk and protects external edits", async ({ page }, info) => {
  const root = info.outputPath("知识目录");
  await mkdir(path.join(root, ".obsidian"), { recursive: true });
  await mkdir(path.join(root, "C++"));
  const file = path.join(root, "C++", "示例.md");
  await writeFile(file, "# 测试");
  await writeFile(path.join(root, ".obsidian", "忽略.md"), "hidden");
  await page.exposeFunction("pickFolder", (userId: string) => {
    const expires = Date.now() + 60000;
    const signature = createHmac("sha256", Buffer.from(process.env.KVALI_FOLDER_KEY!, "hex"))
      .update(JSON.stringify([userId, root, expires]))
      .digest("hex");
    return { root, expires, signature };
  });
  await page.addInitScript("window.kvali={openFolder:window.pickFolder}");
  await openWorkbench(page);
  const api = page.request;
  const endpoint = "/api/vault/local";
  expect(
    (
      await api.post(endpoint, {
        data: { root, expires: Date.now() + 60000, signature: "0".repeat(64) }
      })
    ).status()
  ).toBe(403);
  const opened = page.waitForResponse(
    (r) => r.url().endsWith(endpoint) && r.request().postData()?.includes("signature") === true
  );
  await page.getByRole("button", { name: "打开知识文件夹" }).click();
  expect(await (await opened).json()).toMatchObject({ added: 1 });
  await expect(page.getByRole("link", { name: "示例", exact: true })).toBeVisible();
  const directory = page.getByRole("navigation", { name: "知识树" });
  await expect(directory.getByRole("button", { name: "知识目录", exact: true })).toHaveCount(0);
  await expect(directory.locator(".tree-list > li > button").filter({ hasText: "C++" }).first()).toBeVisible();
  expect(JSON.parse(await readFile(path.join(root, ".kvali", "vault.json"), "utf8")).version).toBe(
    1
  );
  const notes = (await (await api.get("/api/notes")).json()).notes;
  const id = notes.find((n: { title: string }) => n.title === "示例").id;
  const url = "/api/notes/" + id;
  expect((await api.patch(url, { data: { content: "保存" } })).ok()).toBeTruthy();
  expect(await readFile(file, "utf8")).toBe("保存");
  await writeFile(file, "外部修改");
  expect((await api.patch(url, { data: { content: "旧草稿" } })).ok()).toBeFalsy();
  expect(await readFile(file, "utf8")).toBe("外部修改");
  expect(await (await api.post(endpoint, { data: { action: "refresh" } })).json()).toMatchObject({
    updated: 1,
    added: 0
  });
  expect((await (await api.get(url)).json()).note.content).toBe("外部修改");
  const parentPath = "知识目录";
  expect(
    (await api.post("/api/folders", { data: { parentPath, name: "笔记" } })).ok()
  ).toBeTruthy();
  expect((await api.post("/api/notes", { data: { parentPath, name: "新增" } })).ok()).toBeTruthy();
  expect(await readFile(path.join(root, "新增.md"), "utf8")).toContain("# 新增");
  expect(
    (await api.post("/api/vault/rename", { data: { kind: "note", id, newName: "改名" } })).ok()
  ).toBeTruthy();
  expect(
    (
      await api.post("/api/vault/move", {
        data: { kind: "note", id, destinationPath: "知识目录/笔记" }
      })
    ).ok()
  ).toBeTruthy();
  expect(await readFile(path.join(root, "笔记", "改名.md"), "utf8")).toBe("外部修改");
  expect((await api.delete(url)).ok()).toBeTruthy();
  expect(await readdir(path.join(root, "笔记"))).toEqual([]);
  expect(await readdir(path.join(root, ".kvali", "trash"))).toHaveLength(1);
  expect(await readFile(path.join(root, ".obsidian", "忽略.md"), "utf8")).toBe("hidden");
  expect((await api.delete("/api/folders", { data: { path: parentPath, ids: [] } })).status()).toBe(409);
  await writeFile(path.join(root, "笔记", "附件.txt"), "keep");
  expect((await api.delete("/api/folders", { data: { path: parentPath + "/笔记", ids: [] } })).ok()).toBeTruthy();
  const trashed = (await readdir(path.join(root, ".kvali", "trash"))).find(name => name.endsWith("-笔记"));
  expect(await readFile(path.join(root, ".kvali", "trash", trashed!, "附件.txt"), "utf8")).toBe("keep");
  const external = path.join(root, "外部目录");
  await mkdir(external);
  await writeFile(path.join(external, "外部新增.md"), "## 新增内容");
  const added = page.getByRole("link", { name: "外部新增", exact: true });
  await expect(added).toBeVisible({ timeout: 10000 });
  const href = await added.getAttribute("href");
  await rename(path.join(external, "外部新增.md"), path.join(external, "外部改名.md"));
  const renamed = page.getByRole("link", { name: "外部改名", exact: true });
  await expect(renamed).toHaveAttribute("href", href!);
  await renamed.click();
  await expect(page.getByRole("heading", { name: "新增内容" }).first()).toBeVisible();
  await writeFile(path.join(external, "外部改名.md"), "## 外部新内容");
  await expect(page.getByRole("heading", { name: "外部新内容" }).first()).toBeVisible();
  await unlink(path.join(external, "外部改名.md"));
  await rmdir(external);
  await expect(renamed).toHaveCount(0);
  await expect(page.getByLabel("知识树").getByText("外部目录")).toHaveCount(0);
  await expect(page.getByRole("tab", { name: /外部改名/ })).toHaveCount(0);
  await page.goto("/today");
  await expect(directory.locator('.tree-list > li > a').filter({ hasText: "新增" })).toBeVisible();
  await page.getByRole("button", { name: "新建 Markdown 文件" }).click();
  await expect(directory.getByRole("link", { name: "未命名", exact: true })).toBeVisible();
  expect(await readdir(root)).toContain("未命名.md");
  await page.goto("/graph");
  await expect(page.locator(".obsidian-node.is-note-root").filter({hasText:"新增"})).toBeVisible();
  await expect(page.locator('[data-note-node="folder:知识目录"]')).toHaveCount(0);
  await page.getByRole("button", {name:"按目录选择"}).click();
  await expect(page.getByRole("treeitem", {name:"选择文档 新增.md"})).toBeVisible();
  await expect(page.getByRole("button", {name:"选择文件夹 知识目录",exact:true})).toHaveCount(0);
  await expect(page.getByRole("heading",{name:"知识目录", exact:true})).toBeVisible();
  await expect(page.getByRole("tree",{name:"图谱目录树"}).locator("button").first()).toHaveCSS("border-top-width","0px");
  await page.locator(".graph-scope-menu").screenshot({path:info.outputPath("scope.png")});
  await expect(page.locator(".vault-name")).toHaveText("知识目录");
  const moved = info.outputPath("重命名后的知识库");
  await rename(root, moved);
  await page.getByRole("button", { name: "刷新知识文件夹" }).click();
  await expect(page.locator(".vault-name")).toHaveText("重命名后的知识库");
  await expect(page.locator(".vault-name")).toHaveAttribute("title", "重命名后的知识库");
  await page.reload();
  await expect(page.locator(".vault-name")).toHaveText("重命名后的知识库");
  const meta = path.join(moved, ".kvali", "vault.json");
  await rename(meta, meta + ".offline");
  await unlink(path.join(moved, "新增.md"));
  expect((await (await api.post(endpoint, { data: { action: "refresh" } })).json()).offline).toBe(
    1
  );
  expect(
    (await (await api.get("/api/notes")).json()).notes.some(
      (n: { title: string }) => n.title === "新增"
    )
  ).toBe(true);
});

test("desktop update button follows availability, download progress and restart", async ({
  page
}) => {
  await page.addInitScript(() => {
    const current = "0.1.5";
    const version = "0.1.6";
    window.kvali = {
      openFolder: async () => null,
      onUpdate(callback) {
        const ready = () => callback({ phase: "ready", current, version });
        const progress = () => callback({ phase: "downloading", current, version, progress: 42 });
        const available = () => callback({ phase: "available", current, version });
        window.addEventListener("test:available", available);
        window.addEventListener("test:progress", progress);
        window.addEventListener("test:ready", ready);
        return () => {
          window.removeEventListener("test:available", available);
          window.removeEventListener("test:progress", progress);
          window.removeEventListener("test:ready", ready);
        };
      },
      async update(action) {
        if (action === "install") window.dispatchEvent(new Event("test:progress"));
        return { current, phase: action === "install" ? "downloading" : "latest" };
      }
    };
  });
  await openWorkbench(page);
  await page.getByRole("button", { name: "总设置" }).click();
  await page.getByRole("menuitem", { name: "检查更新" }).click();
  await expect(page.getByText("当前已是最新版本 0.1.5")).toBeVisible();
  const download = page.getByRole("button", { name: "下载更新 0.1.6" });
  await expect(download).toHaveCount(0);
  await page.evaluate(() => window.dispatchEvent(new Event("test:available")));
  await download.click();
  await expect(page.getByRole("button", { name: "正在下载 42%" })).toBeDisabled();
  await page.evaluate(() => window.dispatchEvent(new Event("test:ready")));
  await expect(page.getByRole("button", { name: "重启并更新至 0.1.6" })).toBeEnabled();
});

test("desktop opens saved data without an account menu", async ({ page }) => {
  await openWorkbench(page);
  await expect(page.getByRole("button", { name: "账户菜单" })).toHaveCount(0);
  await page.getByRole("button", { name: "总设置" }).click();
  await expect(page.getByRole("menuitem", { name: "模型设置" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: /显示与展开|本地数据/ })).toHaveCount(0);
  for (const path of ["/settings/account", "/settings/display", "/api/preferences", "/api/account/export"]) {
    expect((await page.request.get(path)).status()).toBe(404);
  }
  expect((await page.request.post("/api/auth/login")).status()).toBe(404);
});

test("opens the workbench on all viewports", async ({ page }, testInfo) => {
  await openWorkbench(page);
  await expect(page.getByRole("heading", { name: /今日整合/ })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "工作区" })).toBeVisible();
  const wovenNodes = page.locator("details.today-disclosure").filter({ hasText: "最近导入的知识点" });
  const wovenRelations = page
    .locator("details.today-disclosure")
    .filter({ hasText: "最近导入的关联" });
  await expect(wovenNodes.locator(".surface-list-item").first()).toBeHidden();
  await wovenNodes.locator("summary").click();
  await expect(wovenNodes.locator(".surface-list-item").first()).toBeVisible();
  await expect(wovenNodes.locator(".panel-body")).toHaveCSS(
    "animation-name",
    "disclosure-content-in"
  );
  await expect(wovenRelations.locator(".surface-list-item").first()).toBeHidden();
  await wovenRelations.locator("summary").click();
  await expect(wovenRelations.locator(".surface-list-item").first()).toBeVisible();
  if (testInfo.project.name === "mobile") {
    await page.getByRole("button", { name: "打开目录" }).click();
  }
  await expect(page.getByText("让知识有迹可循")).toHaveCount(0);
  await expect(page.locator(".shell img[src='/icons/kvali-64.png']")).toHaveCount(0);
  const workspaceNav = page.getByRole("navigation", { name: "工作区" });
  await expect(workspaceNav.locator(".rail-nav .rail-link")).toHaveCount(3);
  await expect(page.locator(".topbar")).toHaveCount(0);
  await expect(workspaceNav.getByRole("button", { name: "总设置" })).toBeVisible();
  await expect(workspaceNav.getByRole("button", { name: "账户菜单" })).toHaveCount(0);
  await expect(
    page.getByLabel("知识目录").getByRole("button", { name: "搜索知识" })
  ).toBeVisible();
  await expect(page.locator(".inline-search.in-sidebar")).toHaveCount(0);
  await expect(page.getByRole("link", { name: "导入记录" })).toHaveCount(0);
  await expect(page.locator(".inline-search.topbar")).toHaveCount(0);
  await expect(page.locator(".mobile-search-row")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "新建 Markdown 文件" })).toBeVisible();
  await expect(page.getByRole("button", { name: "新建文件夹" })).toBeVisible();
  await expect(page.getByRole("button", { name: "导入 Markdown 文件" })).toBeVisible();
  await expect(page.getByText("知识库", { exact: true })).toHaveCount(0);
  await page.screenshot({
    path: testInfo.outputPath(`${testInfo.project.name}-today.png`),
    fullPage: true
  });
  if (testInfo.project.name === "mobile") {
    await expect(page.getByLabel("知识目录")).toBeVisible();
  }
});

test("resizes the directory by dragging its content boundary", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "Directory resizing is desktop-only");
  await openWorkbench(page);
  const resizer = page.getByRole("separator", { name: "调整目录与正文宽度" });
  const sidebar = page.getByLabel("知识目录");
  const main = page.locator(".main-area");
  await expect(resizer).toBeVisible();
  const resizerBox = await resizer.boundingBox();
  const sidebarBefore = await sidebar.boundingBox();
  const mainBefore = await main.boundingBox();
  if (!resizerBox || !sidebarBefore || !mainBefore) {
    throw new Error("Directory layout did not render");
  }

  await page.mouse.move(
    resizerBox.x + resizerBox.width / 2,
    resizerBox.y + resizerBox.height / 2
  );
  await page.mouse.down();
  await page.mouse.move(
    resizerBox.x - 60,
    resizerBox.y + resizerBox.height / 2,
    { steps: 6 }
  );
  await page.mouse.up();

  await expect.poll(async () => Number(await resizer.getAttribute("aria-valuenow"))).toBeLessThan(230);
  const sidebarAfter = await sidebar.boundingBox();
  const mainAfter = await main.boundingBox();
  if (!sidebarAfter || !mainAfter) throw new Error("Resized layout did not render");
  expect(sidebarAfter.width).toBeLessThan(sidebarBefore.width - 40);
  expect(mainAfter.x).toBeLessThan(mainBefore.x - 40);
  expect(await page.evaluate(() => localStorage.getItem("kvali:sidebar-width:v1"))).not.toBeNull();

  await resizer.focus();
  const beforeKey = Number(await resizer.getAttribute("aria-valuenow"));
  await page.keyboard.press("ArrowRight");
  await expect.poll(async () => Number(await resizer.getAttribute("aria-valuenow"))).toBeGreaterThan(
    beforeKey
  );

  await resizer.dblclick();
  await expect(resizer).toHaveAttribute("aria-valuenow", "280");
});

test("collapses and expands the directory sidebar", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "Desktop sidebar collapsing only");
  await openWorkbench(page);
  const collapseButton = page.getByRole("button", { name: "折叠侧边栏" });
  const toolbar = page.locator(".sidebar-toolbar");
  const sidebar = page.getByLabel("知识目录");
  const main = page.locator(".main-area");
  await expect(collapseButton).toBeVisible();
  await expect(sidebar).toBeVisible();
  const toggleBox = await collapseButton.boundingBox();
  const toolbarBox = await toolbar.boundingBox();
  const mainBefore = await main.boundingBox();
  if (!toggleBox || !toolbarBox || !mainBefore) throw new Error("Sidebar layout did not render");
  expect(toolbarBox.x).toBeGreaterThan(toggleBox.x + toggleBox.width);
  expect(toolbarBox.y).toBe(0);
  expect(toolbarBox.y + toolbarBox.height / 2).toBeCloseTo(toggleBox.y + toggleBox.height / 2, 0);
  await page.screenshot({path:testInfo.outputPath("sidebar-top.png"),clip:{x:0,y:0,width:336,height:170}});

  await collapseButton.click();
  await expect(page.getByRole("button", { name: "展开侧边栏" })).toBeVisible();
  await expect(sidebar).toBeHidden();
  await expect(toolbar).toBeHidden();
  await expect(page.getByRole("separator", { name: "调整目录与正文宽度" })).toBeHidden();
  await page.screenshot({
    path: testInfo.outputPath("desktop-sidebar-collapsed.png"),
    fullPage: false
  });
  const mainCollapsed = await main.boundingBox();
  if (!mainCollapsed) throw new Error("Collapsed layout did not render");
  expect(mainCollapsed.x).toBeLessThan(mainBefore.x - 200);
  expect(await page.evaluate(() => localStorage.getItem("kvali:sidebar-collapsed:v1"))).toBe("1");
  await expect(page.locator(".shell")).toHaveCSS("transition-property", /grid-template-columns/);

  await page.reload();
  await expect(page.getByRole("button", { name: "展开侧边栏" })).toBeVisible();
  await expect(sidebar).toBeHidden();
  await page.getByRole("button", { name: "展开侧边栏" }).click();
  await expect(page.getByRole("button", { name: "折叠侧边栏" })).toBeVisible();
  await expect(sidebar).toBeVisible();
  const mainExpanded = await main.boundingBox();
  if (!mainExpanded) throw new Error("Expanded layout did not render");
  expect(mainExpanded.x).toBeGreaterThan(mainCollapsed.x + 200);
  expect(await page.evaluate(() => localStorage.getItem("kvali:sidebar-collapsed:v1"))).toBe("0");
});

test("searches knowledge and opens a result", async ({ page }, testInfo) => {
  await openWorkbench(page);
  if (testInfo.project.name === "mobile") {
    await page.getByRole("button", { name: "打开目录" }).click();
  }
  const sidebar = page.getByLabel("知识目录");
  await expect(sidebar.locator(".inline-search.in-sidebar")).toHaveCount(0);
  await sidebar.getByRole("button", { name: "搜索知识" }).click();
  const sidebarSearch = sidebar.locator(".inline-search.in-sidebar");
  await expect(sidebarSearch).toBeVisible();
  const input = sidebarSearch.getByRole("combobox");
  await expect(input).toBeFocused();
  await input.click();
  await input.fill("虚函数");
  await expect(page.getByRole("option").first()).toBeVisible();
  await page.screenshot({
    path: testInfo.outputPath(`${testInfo.project.name}-inline-search.png`),
    fullPage: false
  });
  await page.getByRole("option").first().click();
  await expect(page).toHaveURL(/\/notes\//);
  await expect(page.locator("main article > header h1")).toHaveText("C++ 虚函数");
  await expect(page.getByRole("button", { name: "删除笔记" })).toHaveCount(0);
  await expect(page.locator(".vault-note-markdown")).toContainText("虚函数允许");
  await expect(page.getByRole("link", { name: "C++ 多态" }).first()).toBeVisible();
});

test("opens notes as tabs and supports split panes", async ({ page }, testInfo) => {
  await openWorkbench(page);

  async function openFromDirectory(title: string) {
    if (testInfo.project.name === "mobile") {
      await page.getByRole("button", { name: "打开目录" }).click();
    }
    await page
      .getByLabel("知识目录")
      .getByRole("link", { name: title, exact: true })
      .click();
  }

  await openFromDirectory("C++ 虚函数");
  await expect(page.locator(".document-workspace")).toBeVisible();
  await expect(page.locator(".document-workspace")).toHaveClass(/has-note-tab/);
  const noteTabBorder = await page
    .locator(".document-tabsbar")
    .evaluate((element) => getComputedStyle(element).borderBottomColor);
  expect(noteTabBorder).toBe("rgb(215, 222, 217)");
  const noteTabBarBackground = await page
    .locator(".document-tabsbar")
    .evaluate((element) => getComputedStyle(element).backgroundColor);
  expect(noteTabBarBackground).toBe("rgb(237, 241, 239)");
  const activeTabStyle = await page.locator(".document-tab.active").evaluate((element) => {
    const style = getComputedStyle(element);
    return {
      background: style.backgroundColor,
      borderBottom: style.borderBottomWidth,
      position: style.position,
      zIndex: Number(style.zIndex)
    };
  });
  expect(activeTabStyle.background).toBe("rgb(251, 252, 251)");
  expect(activeTabStyle.borderBottom).toBe("0px");
  expect(activeTabStyle.position).toBe("relative");
  expect(activeTabStyle.zIndex).toBeGreaterThan(0);
  async function checkTabJoin() {
    const join = await page.locator(".document-tab.active").evaluate(tab => {
      const box = tab.getBoundingClientRect();
      const strip = tab.parentElement!.getBoundingClientRect();
      const bar = tab.closest(".document-tabsbar")!.getBoundingClientRect();
      return {bottom:box.bottom, visibleBottom:strip.bottom, divider:bar.bottom, radius:getComputedStyle(tab).borderBottomLeftRadius};
    });
    expect(join.bottom).toBeCloseTo(join.divider,1);
    expect(join.visibleBottom).toBeGreaterThanOrEqual(join.divider);
    expect(join.radius).toBe("0px");
  }
  await checkTabJoin();
  await expect(page.getByRole("tab", { name: /C\+\+ 虚函数/ })).toHaveAttribute(
    "aria-selected",
    "true"
  );
  await expect(page.locator(".document-breadcrumb")).toContainText("C++ 虚函数");
  await expect(page.getByRole("button", { name: "后退" })).toBeVisible();
  await expect(page.getByRole("button", { name: "前进" })).toBeVisible();

  await openFromDirectory("C++ 多态");
  await expect(page.getByRole("tab", { name: /C\+\+ 多态/ })).toHaveAttribute(
    "aria-selected",
    "true"
  );
  await expect(page.getByRole("tab")).toHaveCount(1);
  await expect(page.locator("main article > header h1")).toHaveText("C++ 多态");

  await page.getByRole("button", { name: "新建标签页" }).click();
  await expect(page.locator(".document-workspace")).not.toHaveClass(/has-note-tab/);
  const blankTabBorder = await page
    .locator(".document-tabsbar")
    .evaluate((element) => getComputedStyle(element).borderBottomColor);
  expect(blankTabBorder).not.toBe("rgba(0, 0, 0, 0)");
  const blankTabBarBackground = await page
    .locator(".document-tabsbar")
    .evaluate((element) => getComputedStyle(element).backgroundColor);
  expect(blankTabBarBackground).toBe("rgb(237, 241, 239)");
  await expect(page.getByRole("tab")).toHaveCount(2);
  await checkTabJoin();
  await page.locator(".document-tabsbar").screenshot({path:testInfo.outputPath("tabs.png")});
  await expect(page.getByRole("tab", { name: "新标签页" })).toHaveAttribute(
    "aria-selected",
    "true"
  );
  await expect(page.locator(".document-empty-state")).toBeVisible();
  await expect(page.getByRole("button", { name: /新建笔记/ })).toBeVisible();

  await openFromDirectory("C++ 虚函数");
  await expect(page.getByRole("tab")).toHaveCount(2);
  await expect(page.getByRole("tab", { name: /C\+\+ 虚函数/ })).toHaveAttribute(
    "aria-selected",
    "true"
  );
  await expect(page.locator("main article > header h1")).toHaveText("C++ 虚函数");
  await page.getByRole("button", { name: "左右分屏" }).click();
  await expect(page.locator(".document-panes.is-split.split-vertical")).toBeVisible();
  await expect(page.locator(".document-pane")).toHaveCount(2);
  await expect(page.locator(".document-pane").first()).toHaveCSS(
    "animation-name",
    "split-pane-in"
  );
  let draggedRatio: number | null = null;
  if (testInfo.project.name !== "mobile") {
    const splitter = page.getByRole("separator", { name: "调整左右窗格比例" });
    await expect(splitter).toBeVisible();
    const panes = page.locator(".document-panes");
    const splitterBox = await splitter.boundingBox();
    if (!splitterBox) throw new Error("Splitter did not render");
    const widthsBefore = await panes
      .locator(".document-pane")
      .evaluateAll((elements) => elements.map((element) => element.getBoundingClientRect().width));
    await page.mouse.move(
      splitterBox.x + splitterBox.width / 2,
      splitterBox.y + splitterBox.height / 2
    );
    await page.mouse.down();
    await page.mouse.move(
      splitterBox.x - 110,
      splitterBox.y + splitterBox.height / 2,
      { steps: 6 }
    );
    await page.mouse.up();
    await expect.poll(async () => Number(await splitter.getAttribute("aria-valuenow"))).toBeLessThan(48);
    const widthsAfter = await panes
      .locator(".document-pane")
      .evaluateAll((elements) => elements.map((element) => element.getBoundingClientRect().width));
    expect(widthsAfter[0]!).toBeLessThan(widthsBefore[0]! - 50);

    draggedRatio = Number(await splitter.getAttribute("aria-valuenow"));
    await splitter.focus();
    await page.keyboard.press("ArrowRight");
    await expect
      .poll(async () => Number(await splitter.getAttribute("aria-valuenow")))
      .toBeGreaterThan(draggedRatio);
    draggedRatio = Number(await splitter.getAttribute("aria-valuenow"));
  }

  await page.getByRole("tab", { name: /C\+\+ 多态/ }).click();
  await expect(page.locator(".document-pane article > header h1")).toHaveText([
    "C++ 虚函数",
    "C++ 多态"
  ]);

  await page.reload();
  await expect(page.getByRole("tab")).toHaveCount(3);
  await expect(page.locator(".document-panes.is-split.split-vertical")).toBeVisible();
  if (draggedRatio !== null) {
    await expect(page.getByRole("separator", { name: "调整左右窗格比例" })).toHaveAttribute(
      "aria-valuenow",
      String(draggedRatio)
    );
  }
  await expect(page.locator(".document-pane article > header h1")).toHaveText([
    "C++ 虚函数",
    "C++ 多态"
  ]);

  await page.getByRole("button", { name: "上下分屏" }).click();
  await expect(page.locator(".document-panes.is-split.split-horizontal")).toBeVisible();
  await page.screenshot({
    path: testInfo.outputPath(`${testInfo.project.name}-note-tabs-split.png`),
    fullPage: false
  });

  await page.getByRole("button", { name: "上下分屏" }).click();
  await expect(page.locator(".document-pane")).toHaveCount(1);
});

test("shows the new tab page after closing the last tab", async ({ page }, testInfo) => {
  await openWorkbench(page);
  if (testInfo.project.name === "mobile") {
    await page.getByRole("button", { name: "打开目录" }).click();
  }
  await page
    .getByLabel("知识目录")
    .getByRole("link", { name: "C++ 虚函数", exact: true })
    .click();
  await page.getByRole("button", { name: "关闭 C++ 虚函数" }).click();
  await expect(page).toHaveURL(/\/notes$/);
  await expect(page.getByRole("tab", { name: "新标签页" })).toBeVisible();
  const emptyState = page.locator(".document-empty-state");
  await expect(emptyState).toBeVisible();
  await expect(page.getByRole("button", { name: "新建标签页" })).toBeVisible();
  await expect(emptyState.getByRole("button", { name: /打开文件/ })).toBeVisible();
  await expect(emptyState.getByRole("button", { name: /搜索知识/ })).toBeVisible();
  await expect(emptyState.getByRole("button", { name: /打开知识图/ })).toBeVisible();

  await page.keyboard.press("Control+k");
  await expect(
    page.getByLabel("知识目录").locator(".inline-search.in-sidebar")
  ).toBeVisible();
  await page.keyboard.press("Escape");
});

test("shows on-demand AI knowledge cards", async ({ page }, testInfo) => {
  await openWorkbench(page);
  async function ensureCardPanel() {
    const toggle = page.getByRole("button", { name: /AI 卡片/ });
    await expect(toggle).toBeVisible({ timeout: 15000 });
    await page.waitForTimeout(150);
    if ((await toggle.getAttribute("aria-expanded")) !== "true") {
      await toggle.click();
    }
    const panel = page.locator(".note-card-panel");
    await expect(panel).toBeVisible();
    return panel;
  }

  await expect(page.getByRole("link", { name: "知识卡片", exact: true })).toHaveCount(0);
  if (page.viewportSize()?.width && page.viewportSize()!.width < 768) {
    await page.getByRole("button", { name: "打开目录" }).click();
  }
  await page
    .getByLabel("知识目录")
    .getByRole("link", { name: "C++ 模板基础", exact: true })
    .click();
  const emptyPanel = await ensureCardPanel();
  await expect(emptyPanel.getByText("当前没有知识卡片", { exact: true })).toBeVisible();
  await expect(emptyPanel.getByRole("button", { name: "AI 总结此笔记" })).toBeVisible();

  if (page.viewportSize()?.width && page.viewportSize()!.width < 768) {
    await page.getByRole("button", { name: "打开目录" }).click();
  }
  await page
    .getByLabel("知识目录")
    .getByRole("link", { name: "C++ 虚函数", exact: true })
    .click();
  await expect(page.locator("main article > header h1")).toHaveText("C++ 虚函数");
  const filledPanel = await ensureCardPanel();
  await expect(filledPanel).toHaveCSS("animation-name", "note-card-panel-in");
  await expect(filledPanel.getByRole("heading", { name: "知识卡片" })).toBeVisible();
  await expect(filledPanel.locator(".note-card-panel-card ul > li").first()).toBeVisible();
  await expect(filledPanel.getByText("1. 该知识点名称", { exact: true })).toBeVisible();
  await expect(filledPanel.locator(".note-card-panel-card h4")).toHaveText([
    "2. 干什么", "3. 概念的理解", "4. 实现什么功能", "5. 优缺点 / 与其他知识点的区别",
    "6. 使用常犯错误", "7. 注意事项", "8. 是否可优化"
  ]);
  for (const label of ["为什么用", "怎么用", "优点", "缺点", "区别"])
    await expect(filledPanel.getByText(label, {exact:true})).toBeVisible();
  await filledPanel.getByRole("button", { name: "收起知识卡片" }).click();
  await expect(filledPanel).toBeHidden();
  await page.getByRole("button", { name: /AI 卡片/ }).click();
  await expect(filledPanel).toBeVisible();
  if (testInfo.project.name === "desktop") {
    const articleBox = await page.locator(".vault-note-article").boundingBox();
    const panelBox = await filledPanel.boundingBox();
    if (!articleBox || !panelBox) throw new Error("Note layout did not render");
    expect(panelBox.x).toBeGreaterThan(articleBox.x + 100);
  }
  await page.screenshot({
    path: testInfo.outputPath(`${testInfo.project.name}-note-inline-card.png`),
    fullPage: true
  });
});

test("jumps through related knowledge and focuses it in the graph", async ({
  page
}, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "Cross-page graph focus only needs desktop");
  await openWorkbench(page);
  const notesResponse = await page.request.get("/api/notes");
  const notesBody = (await notesResponse.json()) as {
    notes: Array<{ id: string; relativePath: string }>;
  };
  const virtualNote = notesBody.notes.find((note) =>
    note.relativePath.includes("虚函数")
  );
  if (!virtualNote) throw new Error("Virtual function note fixture is missing");
  const noteResponse = await page.request.get(`/api/notes/${virtualNote.id}`);
  const noteBody = (await noteResponse.json()) as {
    note: { cards: Array<{ id: string }> };
  };
  const cardId = noteBody.note.cards[0]?.id;
  if (!cardId) throw new Error("Virtual function card fixture is missing");
  await page.goto(`/knowledge/${cardId}`);

  const relatedSection = page
    .locator("section")
    .filter({ has: page.getByRole("heading", { name: "相关知识点" }) });
  await expect(relatedSection).toBeVisible();
  const relatedCard = relatedSection
    .locator('a[href^="/knowledge/"]')
    .filter({ hasText: "C++ 多态" });
  await expect(relatedCard).toBeVisible();
  await page.screenshot({
    path: testInfo.outputPath("desktop-related-knowledge.png"),
    fullPage: true
  });
  await relatedCard.click();
  await expect(page).toHaveURL(/\/knowledge\//);
  await expect(page.locator("main article > header h1")).toHaveText("C++ 多态");

  await page.goBack();
  await expect(page.locator("main article > header h1")).toHaveText("C++ 虚函数");
  await page.getByRole("link", { name: "在图谱中定位" }).click();
  await expect(page).toHaveURL(/\/graph\?focus=/);
  await page.mouse.move(1, 1);
  await expect(page.getByRole("button", { name: /^C\+\+ 虚函数，/ })).toBeInViewport();
  await expect(page.getByLabel("知识点预览")).toHaveCount(0);
  await expect(page.locator(".obsidian-graph-edge").first()).toBeVisible();

  const radius = Number(
    await page.locator(".obsidian-node-dot").first().getAttribute("r")
  );
  expect(radius).toBeLessThanOrEqual(9);
  const dotColor = await page
    .locator(".is-note-root .obsidian-node-dot")
    .first()
    .evaluate((element) => getComputedStyle(element).fill);
  expect(dotColor).toBe("rgb(146, 150, 148)");
});

test("renders directory membership and internal edges while keeping automatic links in the note", async ({
  page
}, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "Automatic graph indexing only needs desktop");
  await openWorkbench(page);
  await page.getByRole("link", { name: "知识图", exact: true }).click();
  await expect(page.locator(".obsidian-node").first()).toBeVisible();

  await expect(page.locator(".obsidian-cluster")).toHaveCount(0);
  await expect(page.locator(".obsidian-node.is-note-root")).toHaveCount(3);
  await expect(page.locator(".obsidian-node.is-section-node")).toHaveCount(2);
  const virtualRoot = page
    .locator(".obsidian-node.is-note-root")
    .filter({ hasText: "C++ 虚函数" });
  await expect(virtualRoot).toBeVisible();
  const labelGap = await virtualRoot.evaluate((element) => {
    const dot = element.querySelector(".obsidian-node-dot")?.getBoundingClientRect();
    const label = element.querySelector(".obsidian-node-label")?.getBoundingClientRect();
    if (!dot || !label) return Number.NaN;
    return label.top - dot.bottom;
  });
  expect(labelGap).toBeGreaterThan(0);
  await expect(page.locator('[data-edge-origin="structure"]')).toHaveCount(2);
  await expect(page.locator('[data-edge-origin="folder"]')).toHaveCount(3);
  await expect(page.locator('[data-edge-type="wikilink"]')).toHaveCount(1);
  const radii = await page.locator(".obsidian-node-dot").evaluateAll(dots =>
    dots.map(dot => ({ file: dot.parentElement!.classList.contains("is-note-root"), r: Number(dot.getAttribute("r")) }))
  );
  const ordinary = radii.find(dot => !dot.file)!.r;
  for (const dot of radii) expect(dot.r).toBeCloseTo(ordinary * (dot.file ? 1.2 : 1));
  await expect(page.locator(".obsidian-graph-edge:not([d*=' L '])")).toHaveCount(0);
  await virtualRoot.locator(".obsidian-node-hit").hover();
  const accent = "rgb(31, 78, 74)";
  await expect(virtualRoot.locator(".obsidian-node-dot")).toHaveCSS("fill", accent);
  await expect(page.locator(".is-neighbor .obsidian-node-dot").first()).toHaveCSS("fill", accent);
  await expect(page.locator('[data-edge-type="wikilink"]')).toHaveCSS("stroke", accent);
  await expect(page.locator(".graph-related-list")).toContainText("C++ 多态");
  await expect(page.locator(".graph-related-list")).toContainText("引用了");
  const toggle = page.getByRole("button", { name: "知识关联", exact: true });
  await toggle.click();
  await expect(page.locator('[data-edge-origin="knowledge"]')).toHaveCount(0);
  await expect(page.locator('[data-edge-origin="folder"]')).toHaveCount(3);
  await toggle.click();
  await expect(page.locator('[data-edge-type="wikilink"]')).toHaveCount(1);
  await page.getByRole("button",{name:"按目录选择"}).click();
  await page.getByLabel("搜索图谱目录").fill("虚函数");
  await page.getByRole("treeitem",{name:"选择文档 C++/C++ 虚函数.md",exact:true}).click();
  await expect(page.locator(".is-note-root")).toHaveCount(1);
  await expect(page.locator(".is-folder-node")).toHaveCount(0);
  await expect(page.locator(".is-section-node")).toHaveCount(2);
  await page.getByRole("button",{name:"整个知识库"}).click();
  await expect(page.locator(".is-note-root")).toHaveCount(3);

  await page
    .getByLabel("知识目录")
    .getByRole("link", { name: "C++ 模板基础", exact: true })
    .click();
  await expect(page.getByRole("heading", { name: "双链与自动关联" })).toBeVisible({ timeout: 15000 });
  const relationSection = page
    .locator("section")
    .filter({ has: page.getByRole("heading", { name: "双链与自动关联" }) });
  const automaticLink = relationSection
    .locator('a[href^="/notes/"]')
    .filter({ hasText: "C++ 虚函数" });
  await expect(automaticLink).toBeVisible();
  await expect(automaticLink).toContainText("自动关联");
});

test("collapses and expands directory groups", async ({ page }, testInfo) => {
  await openWorkbench(page);
  if (testInfo.project.name === "mobile") {
    await page.getByRole("button", { name: "打开目录" }).click();
  }
  const tree = page.getByRole("navigation", { name: "知识树" });
  const cppToggle = tree.getByRole("button", { name: "C++", exact: true });
  for (const entry of [cppToggle, tree.getByRole("link", { name: "C++ 多态", exact: true })]) {
    await entry.hover();
    await expect(entry).toHaveCSS("cursor", "default");
    await expect(entry).toHaveAttribute("draggable", "true");
  }
  await expect(tree.getByText("C++ 多态", { exact: true })).toBeVisible();
  await expect(tree.locator(".tree-children-collapse.expanded").first()).toHaveCSS(
    "transition-property",
    /grid-template-rows/
  );
  await cppToggle.evaluate((button) => (button as HTMLButtonElement).click());
  await expect(tree.getByText("C++ 多态", { exact: true })).toBeHidden();
  await cppToggle.evaluate((button) => (button as HTMLButtonElement).click());
  await expect(tree.getByText("C++ 多态", { exact: true })).toBeVisible();
});

test("shows graph, review and model settings", async ({ page }, testInfo) => {
  await openWorkbench(page);
  await page.getByRole("link", { name: "知识图", exact: true }).click();
  await expect(page.getByRole("heading", { name: "知识关系图" })).toBeVisible();
  await expect(page.locator(".obsidian-node").first()).toBeVisible();
  const zoomLabel = page.locator(".obsidian-graph-zoom .mono");
  const zoomBefore = await zoomLabel.textContent();
  await page.getByLabel("知识关系图").hover();
  await page.mouse.wheel(0, -320);
  await expect(zoomLabel).not.toHaveText(zoomBefore ?? "");
  await page.locator(".obsidian-node circle").first().hover();
  await expect(page.locator(".obsidian-node-inspector")).toBeVisible();
  await expect(page.locator(".obsidian-node.is-active .obsidian-node-ring")).toHaveCSS(
    "animation-name",
    "obsidian-node-ring"
  );
  await page.getByRole("button", { name: "进入沉浸模式" }).click();
  await expect(page.locator(".obsidian-graph-workspace.is-immersive")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator(".obsidian-graph-workspace.is-immersive")).toBeHidden();
  if (testInfo.project.name === "mobile") {
    await page.getByRole("button", { name: "打开目录" }).click();
  }
  await page
    .getByLabel("知识目录")
    .getByRole("link", { name: "C++ 虚函数", exact: true })
    .click();
  await expect(page).toHaveURL(/\/notes\//);
  await expect(page.locator("main article > header h1")).toHaveText("C++ 虚函数");
  await page.getByRole("link", { name: "测试" }).click();
  await expect(page.getByRole("heading", { name: "测试与错题" })).toBeVisible();
  await expect(page.getByRole("tab", { name: /^做题 \d+$/ })).toBeVisible();
  await expect(page.getByRole("tab", { name: /错题表/ })).toBeVisible();
  await expect(page.getByRole("tab", { name: /做题记录/ })).toBeVisible();
  await expect(page.getByRole("button", { name: "出题设置" })).toHaveAttribute("aria-expanded", "false");
  await expect(page.getByRole("button", { name: "提交答案" })).toBeInViewport();
  await page.locator(".review-page").screenshot({path:testInfo.outputPath("review031.png")});
  await expect(page.getByText("以下哪项最符合虚函数的作用？")).toBeVisible();
  await page.getByRole("button", { name: "总设置" }).click();
  await expect(page.getByRole("menuitem", { name: "模型设置" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "显示与展开" })).toHaveCount(0);
  await page.getByRole("menuitem", { name: "模型设置" }).click();
  await expect(page.getByRole("heading", { name: "模型设置" })).toBeVisible();
  await page.getByRole("button", { name: "接入模型", exact: true }).click();
  await expect(page.getByLabel("显示名称")).toHaveValue("DeepSeek V4.1 Flash");
});

test("empty quiz opens settings and collapses them after generation", async ({ page }) => {
  await openWorkbench(page);
  let generated = false;
  await page.route(/\/api\/questions(?:\?.*)?$/, route =>
    generated ? route.continue() : route.fulfill({ json: { questions: [] } }));
  await page.route("**/api/questions/generate", route => {
    generated = true;
    return route.fulfill({ json: { created: 2 } });
  });
  await page.goto("/review");
  await expect(page.getByText("今天还没有测试题")).toBeVisible();
  await expect(page.getByRole("button", { name: "整个知识库" })).toBeVisible();
  await page.getByRole("button", { name: "生成一套题" }).click();
  await expect(page.getByRole("button", { name: "出题设置" })).toHaveAttribute("aria-expanded", "false");
  await expect(page.getByRole("button", { name: "提交答案" })).toBeVisible();
  await page.setViewportSize({ width: 960, height: 720 });
  const panel = page.locator(".review-page");
  await expect.poll(() => panel.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
});

test("supports folder-scoped quiz requests without overlapping controls", async ({
  page
}, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "Quiz scope layout regression is desktop-only");
  await openWorkbench(page);
  const longNoteName = "C++智能指针：unique_ptr,shared_ptr,weak_ptr";
  const created = await page.request.post("/api/notes", {
    data: { name: longNoteName, parentPath: "C++" }
  });
  expect(created.ok()).toBe(true);
  await page.goto("/review");
  await expect(page.getByRole("heading", { name: "测试与错题" })).toBeVisible();

  const settings = page.getByRole("button", { name: "出题设置" });
  await settings.click();
  await expect(page.getByRole("button", { name: "整个知识库" })).toBeVisible();
  const typeButton = page.getByRole("button", { name: /^题型，/ });
  await expect(typeButton).toHaveText("全部题型");
  await typeButton.click();
  const menu = page.getByRole("group", { name: "选择题型" });
  await menu.getByRole("button", { name: "清空" }).click();
  await expect(page.getByRole("button", { name: "生成一套题" })).toBeDisabled();
  await menu.getByRole("button", { name: "全选" }).click();
  await expect(menu.getByRole("checkbox", { checked: true })).toHaveCount(5);
  await menu.getByRole("button", { name: "清空" }).click();
  await menu.getByLabel("单选").check();
  await menu.getByLabel("问答").check();
  await expect(typeButton).toHaveText("单选、问答");
  await page.locator(".review-page").screenshot({path:testInfo.outputPath("types032.png")});
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await page.getByRole("button", { name: "按目录选择", exact: true }).click();
  const scopeTree = page.getByRole("tree", { name: "出题目录树" });
  await expect(scopeTree).toBeVisible();
  const cppFolder = page.getByRole("button", { name: "选择文件夹 C++", exact: true });
  const longNote = page.getByRole("treeitem", {
    name: `选择文档 C++/${longNoteName}.md`,
    exact: true
  });
  await expect(cppFolder).toBeVisible();
  await expect(longNote).toBeVisible();
  await expect(page.getByText(/将使用「C\+\+」及子文件夹中的 \d+ 篇笔记出题/)).toBeVisible();

  const scopeTreeBox = await scopeTree.boundingBox();
  const typeButtonBox = await typeButton.boundingBox();
  if (!scopeTreeBox || !typeButtonBox) throw new Error("Quiz controls did not render");
  expect(rectanglesOverlap(scopeTreeBox, typeButtonBox)).toBe(false);

  const scopeSearch = page.getByLabel("搜索出题目录");
  await scopeSearch.fill("智能指针");
  await expect(longNote).toBeVisible();
  await expect(
    page.getByRole("treeitem", { name: "选择文档 C++/C++ 虚函数.md", exact: true })
  ).toHaveCount(0);
  await scopeSearch.fill("");

  await longNote.click();
  await expect(
    page.getByText(`将只使用「C++/${longNoteName}.md」出题`)
  ).toBeVisible();

  await settings.click();
  await expect(scopeTree).toBeHidden();
  await settings.click();
  await expect(scopeTree).toBeVisible();
  const payloads: unknown[] = [];
  await page.route("**/api/questions/generate", async (route) => {
    payloads.push(route.request().postDataJSON());
    await route.fulfill({
      status: 400,
      contentType: "application/json",
      body: JSON.stringify({ error: "测试拦截" })
    });
  });
  await page.getByRole("button", { name: "生成一套题", exact: true }).click();
  await expect.poll(() => payloads[0]).toMatchObject({
    mode: "note",
    types: ["single_choice", "short_answer"],
    count: 10
  });
  expect((payloads[0] as { noteId?: string }).noteId).toBeTruthy();
  await expect(page.getByRole("button", { name: "生成一套题", exact: true })).toBeEnabled();

  await cppFolder.click();
  await expect(page.getByText(/将使用「C\+\+」及子文件夹中的 \d+ 篇笔记出题/)).toBeVisible();
  await page.getByRole("button", { name: "生成一套题", exact: true }).click();
  await expect.poll(() => payloads[1]).toMatchObject({
    mode: "folder",
    folderPath: "C++",
    count: 10
  });
});

test("shows AI semantic grading for fill-in-blank answers", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "AI grading presentation is desktop-only");
  await openWorkbench(page);
  let submitted: unknown = null;

  await page.route(/\/api\/questions(?:\?.*)?$/, async (route) => {
    if (route.request().method() !== "GET") {
      await route.continue();
      return;
    }
    const response = await route.fetch();
    const body = (await response.json()) as {
      questions?: Array<Record<string, unknown>>;
    };
    if (body.questions?.[0]) {
      body.questions[0] = {
        ...body.questions[0],
        type: "fill_blank",
        prompt: "unordered_map 的底层通常采用____实现，而 map 的底层通常采用____实现。",
        options: [],
        answerKey: "哈希表；红黑树（或平衡树）",
        correctIndexes: [],
        explanation: "unordered_map 通常基于哈希表，map 通常基于红黑树等平衡树。",
        rubric: []
      };
    }
    await route.fulfill({ response, json: body });
  });

  await page.route(/\/api\/attempts(?:\?.*)?$/, async (route) => {
    if (route.request().method() !== "POST") {
      await route.continue();
      return;
    }
    submitted = route.request().postDataJSON();
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ai: true,
        evaluation: {
          coveredPoints: ["哈希表", "平衡树"],
          missingPoints: [],
          incorrectPoints: [],
          clarityFeedback: "等价表达，回答正确。",
          score: 5,
          confidence: 0.98,
          usedSourceNodeIds: []
        },
        lowConfidence: false
      })
    });
  });

  await page.goto("/review");
  await page.getByLabel("填空题答案").fill("哈希表；平衡树");
  await page.getByRole("button", { name: "提交答案", exact: true }).click();
  await expect(page.getByText("AI 评卷 5 / 5 · 通过")).toBeVisible();
  await expect(page.getByText("等价表达，回答正确。")).toBeVisible();
  await expect.poll(() => submitted).toMatchObject({
    answer: "哈希表；平衡树"
  });
});

test("removes individual mistakes and clears the mistake book", async ({
  page
}, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "Mistake book controls are desktop-only");
  await openWorkbench(page);
  await page.goto("/review");
  await page.getByRole("tab", { name: /错题表/ }).click();
  await expect(
    page.getByRole("button", { name: "移除错题：以下哪项最符合虚函数的作用？" })
  ).toBeVisible();
  await page
    .getByRole("button", { name: "移除错题：以下哪项最符合虚函数的作用？" })
    .click();
  await expect(page.locator(".toast-item").filter({ hasText: "已从错题本移除。" })).toBeVisible();
  await expect(page.getByText("当前没有错题", { exact: true })).toBeVisible();

  await page.getByRole("tab", { name: /^做题 \d+$/ }).click();
  await page.getByRole("radio", { name: "让变量自动变为常量" }).check();
  await page.getByRole("button", { name: "提交答案", exact: true }).click();
  await expect(
    page.locator(".toast-item").filter({ hasText: "本题已加入错题表" })
  ).toBeVisible();

  await page.getByRole("tab", { name: /错题表/ }).click();
  await expect(
    page.getByRole("button", { name: "移除错题：以下哪项最符合虚函数的作用？" })
  ).toBeVisible();
  page.once("dialog", (dialog) => void dialog.accept());
  await page.getByRole("button", { name: "清空错题本", exact: true }).click();
  await expect(page.locator(".toast-item").filter({ hasText: "已清空 1 道错题。" })).toBeVisible();
  await expect(page.getByText("当前没有错题", { exact: true })).toBeVisible();
});

test("deletes a saved quiz set from history", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "Quiz deletion is desktop-only");
  await openWorkbench(page);
  await page.goto("/review");
  await expect(page.getByRole("button", { name: "删除当前试卷", exact: true })).toBeVisible();
  await page.getByRole("tab", { name: /做题记录/ }).click();
  const deleteButton = page.getByRole("button", {
    name: "删除试卷 C++ 基础综合练习",
    exact: true
  });
  await expect(deleteButton).toBeVisible();
  page.once("dialog", (dialog) => void dialog.accept());
  await deleteButton.click();
  await expect(page.locator(".toast-item").filter({ hasText: "试卷已删除。" })).toBeVisible();
  await expect(page.getByText("还没有作答记录", { exact: true })).toBeVisible();
});

test("shows transient feedback as an auto-dismissing toast", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "Toast timing only needs one viewport");
  await openWorkbench(page);
  await page.getByRole("button", { name: "新建 Markdown 文件" }).click();
  const toast = page.locator(".toast-item").filter({ hasText: "创建 未命名.md" });
  await expect(toast).toBeVisible();
  await expect(toast).toBeHidden({ timeout: 6_000 });
});

test("deduplicates repeated module breadcrumbs without duplicate-key errors", async ({
  page
}, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "Breadcrumb regression only needs one viewport");
  const duplicateKeyErrors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error" && message.text().includes("same key")) {
      duplicateKeyErrors.push(message.text());
    }
  });
  await openWorkbench(page);
  const notesResponse = await page.request.get("/api/notes");
  const notesBody = (await notesResponse.json()) as {
    notes: Array<{ id: string; relativePath: string }>;
  };
  const virtualNote = notesBody.notes.find((note) =>
    note.relativePath.includes("虚函数")
  );
  if (!virtualNote) throw new Error("Virtual function note fixture is missing");
  const noteResponse = await page.request.get(`/api/notes/${virtualNote.id}`);
  const noteBody = (await noteResponse.json()) as {
    note: { cards: Array<{ id: string }> };
  };
  const cardId = noteBody.note.cards[0]?.id;
  if (!cardId) throw new Error("Virtual function card fixture is missing");
  await page.route("**/api/knowledge/*", async (route) => {
    const response = await route.fetch();
    if (!response.ok()) {
      await route.fulfill({ response });
      return;
    }
    const body = (await response.json()) as {
      node?: { module_path?: string[] };
    };
    if (body.node) {
      body.node.module_path = ["C++", "C++", "内存管理", "智能指针"];
    }
    await route.fulfill({ response, json: body });
  });
  await page.goto(`/knowledge/${cardId}`);
  const breadcrumb = page.getByRole("navigation", { name: "面包屑" });
  await expect(breadcrumb).toContainText("智能指针");
  expect((await breadcrumb.textContent())?.match(/C\+\+/g)).toHaveLength(1);
  await page.waitForTimeout(100);
  expect(duplicateKeyErrors).toEqual([]);
});

test("captures visual states", async ({ page }, testInfo) => {
  await openWorkbench(page);
  await page.getByRole("link", { name: "知识图", exact: true }).click();
  await expect(page.locator(".obsidian-node").first()).toBeVisible();
  await page.screenshot({
    path: testInfo.outputPath(`${testInfo.project.name}-graph.png`),
    fullPage: true
  });
  await page.getByRole("link", { name: "测试" }).click();
  await expect(page.getByRole("heading", { name: "测试与错题" })).toBeVisible();
  await page.getByRole("button", { name: "出题设置" }).click();
  await expect(page.getByRole("button", { name: "生成一套题" })).toBeVisible();
  await page.screenshot({
    path: testInfo.outputPath(`${testInfo.project.name}-review.png`),
    fullPage: true
  });
  await page.goto("/settings/models");
  await page.screenshot({
    path: testInfo.outputPath(`${testInfo.project.name}-models.png`),
    fullPage: true
  });
});

test("shows the directory drop overlay and moves Markdown like a file manager", async ({
  page
}, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "File drag and drop is desktop-only");
  await openWorkbench(page);

  const sidebar = page.getByLabel("知识目录");
  const folder = sidebar.getByRole("button", { name: "C++", exact: true });
  const sidebarBox = await sidebar.boundingBox();
  const folderBox = await folder.boundingBox();
  if (!sidebarBox || !folderBox) throw new Error("Directory elements did not render");

  async function dragMarkdown(
    target: typeof sidebar | typeof folder,
    x: number,
    y: number,
    fileName = "拖拽测试.md",
    shouldDrop = false,
    content = "# 拖拽测试"
  ) {
    await target.evaluate(
      (element, { point, fileName, shouldDrop, content }) => {
        const dataTransfer = new DataTransfer();
        dataTransfer.items.add(
          new File([content], fileName, { type: "text/markdown" })
        );
        const types = shouldDrop ? ["dragenter", "dragover", "drop"] : ["dragenter", "dragover"];
        for (const type of types) {
          element.dispatchEvent(
            new DragEvent(type, {
              bubbles: true,
              cancelable: true,
              dataTransfer,
              clientX: point.x,
              clientY: point.y
            })
          );
        }
      },
      { point: { x, y }, fileName, shouldDrop, content }
    );
  }

  await dragMarkdown(
    sidebar,
    sidebarBox.x + sidebarBox.width / 2,
    sidebarBox.y + sidebarBox.height / 2
  );
  const overlay = page.locator(".sidebar-drop-overlay");
  await expect(overlay).toBeVisible();
  await expect(overlay).toContainText("松开即可导入");
  await expect(overlay).toContainText("导入到：根目录");

  await dragMarkdown(
    folder,
    folderBox.x + folderBox.width / 2,
    folderBox.y + folderBox.height / 2
  );
  await expect(overlay).toContainText("导入到：C++");
  await expect(folder).toHaveClass(/is-drop-target/);
  await page.screenshot({
    path: testInfo.outputPath("desktop-directory-drop-overlay.png"),
    fullPage: false
  });

  await dragMarkdown(
    sidebar,
    sidebarBox.x + sidebarBox.width / 2,
    sidebarBox.y + sidebarBox.height / 2
  );
  await expect(overlay).toContainText("导入到：根目录");
  await expect(folder).not.toHaveClass(/is-drop-target/);

  await sidebar.dispatchEvent("dragleave", {
    clientX: -10,
    clientY: -10,
    relatedTarget: null
  });
  await expect(overlay).toBeHidden();

  await dragMarkdown(
    folder,
    folderBox.x + folderBox.width / 2,
    folderBox.y + folderBox.height / 2,
    "拖拽导入测试.md",
    true,
    "# 拖拽导入测试\n\n## 虚函数机制\n虚函数通过基类接口实现运行时多态，派生类通过 override 完成动态分派。"
  );
  await expect(page.locator(".toast-item").filter({ hasText: "已导入 1 篇 Markdown 笔记" })).toBeVisible({
    timeout: 20_000
  });
  const importedNote = sidebar.getByRole("link", { name: "拖拽导入测试", exact: true });
  await expect(importedNote).toBeVisible();
  await importedNote.click();
  await expect(page.getByRole("heading", { name: "双链与自动关联" })).toBeVisible();
  const autoRelation = page
    .locator("section")
    .filter({ has: page.getByRole("heading", { name: "双链与自动关联" }) })
    .locator('a[href^="/notes/"]')
    .filter({ hasText: "C++ 虚函数" });
  await expect(autoRelation).toContainText("自动关联");
  await page.goBack();
  await expect(importedNote).toBeVisible();

  await sidebar.getByRole("button", { name: "新建文件夹" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(
    sidebar.getByRole("button", { name: "未命名文件夹", exact: true })
  ).toBeVisible();
  await sidebar.getByRole("button", { name: "未命名文件夹", exact: true }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "重命名" }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.getByLabel("文件夹名称").fill("拖拽归档");
  await page.getByRole("button", { name: "保存", exact: true }).click();
  const archiveFolder = sidebar.getByRole("button", { name: "拖拽归档", exact: true });
  await expect(archiveFolder).toBeVisible();

  await importedNote.dragTo(archiveFolder);
  await expect(page.locator(".toast-item").filter({ hasText: "文件已移动。" })).toBeVisible({
    timeout: 10_000
  });
  await expect(
    archiveFolder.locator("xpath=..").getByRole("link", { name: "拖拽导入测试", exact: true })
  ).toBeVisible();
});

test("creates unnamed Markdown files directly in the selected directory", async ({
  page
}, testInfo) => {
  await openWorkbench(page);
  const sidebar = page.getByLabel("知识目录");
  async function openDirectoryIfMobile() {
    if (testInfo.project.name === "mobile") {
      await page.getByRole("button", { name: "打开目录" }).click();
    }
  }

  await openDirectoryIfMobile();
  const cppFolder = sidebar.getByRole("button", { name: "C++", exact: true });
  await cppFolder.click();
  await cppFolder.click();
  await sidebar.getByRole("button", { name: "新建 Markdown 文件" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page).toHaveURL(/\/notes\//);
  await expect(page.locator("main article > header h1")).toHaveText("未命名");

  await openDirectoryIfMobile();
  await sidebar.getByRole("button", { name: "新建 Markdown 文件" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.locator("main article > header h1")).toHaveText("未命名 2");

  await openDirectoryIfMobile();
  await sidebar.getByRole("link", { name: "未命名 2", exact: true }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "重命名" }).click();
  const renameDialog = page.getByRole("dialog");
  await expect(renameDialog).toBeVisible();
  const longNoteName = "C++智能指针：unique_ptr,shared_ptr,weak_ptr";
  await renameDialog.getByLabel("文件名").fill(longNoteName);
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(renameDialog).toBeHidden();
  const renamedNote = sidebar.getByRole("link", { name: longNoteName, exact: true });
  await expect(renamedNote).toBeVisible();
  const noteRow = renamedNote.locator("xpath=..");
  await noteRow.hover();
  await expect(noteRow.locator(".tree-row-actions")).toHaveCount(0);
  await renamedNote.click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: "删除" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect(page.locator("main article > header h1")).toHaveText(longNoteName);

  await sidebar.getByRole("button", { name: "新建文件夹" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  const newFolder = sidebar.getByRole("button", { name: "未命名文件夹", exact: true });
  await expect(newFolder).toBeVisible();
  await sidebar.getByRole("button", { name: "新建 Markdown 文件" }).click();
  await expect(page.locator("main article > header h1")).toHaveText("未命名");

  await openDirectoryIfMobile();
  await sidebar.getByRole("button", { name: "未命名文件夹", exact: true }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "重命名" }).click();
  await expect(renameDialog).toBeVisible();
  await page.getByLabel("文件夹名称").fill("C++进阶");
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(renameDialog).toBeHidden();
  await expect(sidebar.getByRole("button", { name: "C++进阶", exact: true })).toBeVisible();

  const notesResponse = await page.request.get("/api/notes");
  const notesBody = (await notesResponse.json()) as {
    notes: Array<{ title: string; relativePath: string }>;
  };
  expect(notesBody.notes.some((note) => note.relativePath === "C++/未命名.md")).toBe(true);
  expect(
    notesBody.notes.some((note) => note.relativePath === `C++/${longNoteName}.md`)
  ).toBe(true);
  expect(
    notesBody.notes.some((note) => note.relativePath === "C++/C++进阶/未命名.md")
  ).toBe(true);
  const treeResponse = await page.request.get("/api/tree");
  const treeBody = (await treeResponse.json()) as {
    tree: Array<{ name: string; children?: unknown[] }>;
  };
  expect(JSON.stringify(treeBody.tree)).toContain("C++进阶");
  expect(JSON.stringify(treeBody.tree)).not.toContain("未命名文件夹");

  const duplicateStatuses = await page.evaluate(async () => {
    const noteResponse = await fetch("/api/notes", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "未命名.MD", parentPath: "C++" })
    });
    const folderResponse = await fetch("/api/folders", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "c++进阶", parentPath: "C++" })
    });
    return { note: noteResponse.status, folder: folderResponse.status };
  });
  expect(duplicateStatuses).toEqual({ note: 409, folder: 409 });
  const folder = sidebar.getByRole("button", { name: "C++进阶", exact: true });
  await folder.click({ button: "right" });
  page.once("dialog", dialog => dialog.accept());
  await page.getByRole("menuitem", { name: "删除" }).click();
  await expect(folder).toHaveCount(0);
  await expect(renamedNote).toBeVisible();

  await page.goto("/review");
  await expect(page.getByRole("heading", { name: "测试与错题" })).toBeVisible();
  await expect(page.getByText("以下哪项最符合虚函数的作用？")).toBeVisible();
});

test("edits Markdown in a Typora-style single editor with automatic saving", async ({
  page
}, testInfo) => {
  await openWorkbench(page);
  const markdown = [
    "# 一级标题",
    "## 二级标题",
    "",
    "**粗体内容** 和 *斜体内容* 以及 ~~删除线~~",
    "",
    "- 无序列表",
    "1. 有序列表",
    "- [x] 已完成任务",
    "",
    "> 引用内容",
    "",
    "`行内代码`",
    "",
    "```js",
    "const answer = 42;",
    "```",
    "",
    "| 列一 | 列二 |",
    "| --- | --- |",
    "| A | B |",
    "",
    "[外部链接](https://example.com)",
    "",
    "---",
    "",
    "[[C++ 多态]]"
  ].join("\n");
  const noteId = await page.evaluate(async (content) => {
    const listResponse = await fetch("/api/notes", { cache: "no-store" });
    const list = (await listResponse.json()) as {
      notes: Array<{ id: string; relativePath: string }>;
    };
    const note = list.notes.find((item) => item.relativePath.includes("虚函数"));
    if (!note) throw new Error("Virtual function note fixture is missing");
    await fetch(`/api/notes/${note.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content })
    });
    return note.id;
  }, markdown);
  if (testInfo.project.name === "mobile") {
    await page.getByRole("button", { name: "打开目录" }).click();
  }
  await page
    .getByLabel("知识目录")
    .getByRole("link", { name: "C++ 虚函数", exact: true })
    .click();
  await expect(page.locator("main article > header h1")).toHaveText("C++ 虚函数");
  const editToggle = page.getByRole("button", { name: "切换到编辑视图", exact: true });
  await expect(editToggle).toHaveText("阅读");
  await expect(editToggle).toHaveAttribute("data-tooltip", "当前为阅读视图");
  await expect(editToggle.locator("xpath=..")).toHaveClass(/note-header-actions/);
  await expect(editToggle.locator("xpath=following-sibling::button[1]")).toContainText("AI 卡片");
  await editToggle.click();
  const readToggle = page.getByRole("button", { name: "切换到阅读视图", exact: true });
  await expect(readToggle).toBeVisible();
  await expect(readToggle).toHaveText("编辑");
  await expect(readToggle).toHaveAttribute("data-tooltip", "当前为编辑视图");
  const editor = page.locator(".markdown-wysiwyg-surface .ProseMirror");
  await expect(editor).toBeVisible();
  await expect(page.locator(".markdown-wysiwyg-surface textarea")).toHaveCount(0);
  await expect(page.locator(".markdown-editor-preview")).toHaveCount(0);
  await expect(editor.locator("h1")).toHaveText("一级标题");
  await expect(editor.locator("h2")).toHaveText("二级标题");
  await expect(editor.locator("strong")).toHaveText("粗体内容");
  await expect(editor.locator("em")).toHaveText("斜体内容");
  await expect(editor.locator("del")).toHaveText("删除线");
  await expect(editor.locator("ul").filter({ hasText: "无序列表" })).toBeVisible();
  const unorderedItem = editor
    .locator(".milkdown-list-item-block > .list-item")
    .filter({ hasText: "无序列表" });
  await expect(unorderedItem).toBeVisible();
  await expect(unorderedItem).toHaveCSS("border-top-width", "0px");
  await expect(unorderedItem).toHaveCSS("padding-top", "0px");
  await expect(editor.locator("ol")).toContainText("有序列表");
  await expect(editor.locator(".label-wrapper .checked")).toBeVisible();
  await expect(editor.locator("li").filter({ hasText: "已完成任务" })).toBeVisible();
  await expect(editor.locator("blockquote")).toHaveText("引用内容");
  await expect(editor).toContainText("const answer = 42;");
  await expect(editor.locator("table.children")).toContainText("列一");
  await expect(editor.locator('a[href="https://example.com"]')).toBeVisible();
  await expect(editor.locator("hr")).toBeVisible();
  await expect(editor).toContainText("[[C++ 多态]]");

  await page.context().grantPermissions(["clipboard-read", "clipboard-write"], {
    origin: new URL(page.url()).origin
  });
  await editor.locator("p").last().click();
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await page.evaluate(() => navigator.clipboard.writeText("**可优化**"));
  await page.keyboard.press("Control+V");
  const pastedParagraph = editor.locator("p").filter({ hasText: "可优化" }).last();
  await expect(pastedParagraph.locator("strong")).toHaveText("可优化");

  const wikilinkLine = editor.locator("p").filter({ hasText: "[[C++ 多态]]" });
  await wikilinkLine.click();
  await page.keyboard.press("End");
  await page.keyboard.type(" 已编辑");
  await page.screenshot({
    path: testInfo.outputPath(`${testInfo.project.name}-markdown-editor.png`),
    fullPage: false
  });

  await expect
    .poll(
      async () =>
        await page.evaluate(async (id) => {
          const response = await fetch(`/api/notes/${id}`, { cache: "no-store" });
          return ((await response.json()) as { note: { content: string } }).note.content;
        }, noteId),
      { timeout: 6_000 }
    )
    .toContain("[[C++ 多态]] 已编辑");
  await expect(page.getByRole("status")).toHaveText("已保存");

  await page.getByRole("button", { name: "切换到阅读视图", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "切换到编辑视图", exact: true })
  ).toBeVisible();
  await expect(page.locator(".vault-note-article .vault-note-markdown h1")).toHaveText(
    "一级标题"
  );
  await expect(page.locator(".vault-note-article .note-wikilink")).toHaveText("C++ 多态");

  const titleHeading = page.locator("main article > header h1");
  await titleHeading.fill("C++ 虚函数重命名");
  await titleHeading.press("Enter");
  await expect(page.locator(".toast-item").filter({ hasText: "文件名已更新。" })).toBeVisible();
  await expect(titleHeading).toHaveText("C++ 虚函数重命名");
  await expect(page.getByText("C++/C++ 虚函数重命名.md", { exact: true })).toBeVisible();
  await expect(page.getByRole("tab", { name: /C\+\+ 虚函数重命名/ })).toBeVisible();
  await expect(
    page.getByLabel("知识目录").getByRole("link", { name: "C++ 虚函数重命名", exact: true })
  ).toBeVisible();
});

test("keeps edits when switching to reading fails and retries the save", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "Desktop editor");
  await openWorkbench(page);
  await page.getByLabel("知识目录").getByRole("link", { name: "C++ 虚函数", exact: true }).click();
  await page.getByRole("button", { name: "切换到编辑视图" }).click();
  const editor = page.locator(".markdown-wysiwyg-surface .ProseMirror");
  await expect(editor).toBeVisible();
  let offline = true;
  await page.route("**/api/notes/*", async (route) => {
    if (offline && route.request().method() === "PATCH") {
      await route.fulfill({ status: 500, json: {error: "offline"} });
    } else {
      await route.continue();
    }
  });
  await editor.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.insertText("保留待保存的内容");
  await expect(page.getByRole("status")).toContainText("保存失败");
  const toggle = page.getByRole("button", { name: "切换到阅读视图" });
  await toggle.click();
  await expect(editor).toContainText("保留待保存的内容");
  await expect(page.getByRole("status")).toContainText("保存失败");
  offline = false;
  await toggle.click();
  await expect(page.locator(".vault-note-markdown")).toContainText("保留待保存的内容");
  await page.reload();
  await expect(page.locator(".vault-note-markdown")).toContainText("保留待保存的内容");
});

test("today resumes the next unanswered question and links to the mistake book", async ({
  page,
}, testInfo) => {
  await openWorkbench(page);
  const main = page.getByRole("main");
  await expect(main.getByRole("heading", { name: "最近更新" })).toBeVisible();
  await expect(main.getByText("已答 1 / 2 题")).toBeVisible();
  await expect(main.getByText("今日正确率")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
  await page.screenshot({
    path: testInfo.outputPath("overview.png"),
    fullPage: testInfo.project.name !== "mobile",
  });
  await main.getByRole("link", { name: "继续练习" }).click();
  await expect(page.getByText("请解释虚函数和多态的关系。", { exact: true })).toBeVisible();
  await page.goto("/today");
  await main.getByRole("link", { name: "查看全部" }).click();
  await expect(page.getByRole("button", { name: "清空错题本" })).toBeVisible();
  await page.goto("/today");
  await main.getByRole("link", { name: /以下哪项最符合虚函数的作用/ }).click();
  await expect(page.getByRole("radio", { name: "通过动态类型选择实现" })).toBeVisible();
});

test("today adapts to a notes-only library with a long title", async ({ page }, testInfo) => {
  await openWorkbench(page);
  const sets = await (await page.request.get("/api/quiz-sets")).json();
  const removed = await page.request.delete("/api/quiz-sets/" + sets.sets[0].id);
  expect(removed.ok()).toBe(true);
  const title = "C++ 智能指针：unique_ptr、shared_ptr 和 weak_ptr 的所有权有什么区别？";
  const created = await page.request.post("/api/notes", {
    data: { name: title, parentPath: "C++" },
  });
  expect(created.ok()).toBe(true);
  await page.reload();
  const main = page.getByRole("main");
  await expect(main.getByRole("heading", { name: "知识库概览" })).toBeVisible();
  await expect(main.getByRole("heading", { name: title })).toBeVisible();
  await expect(main.getByText("暂无待复习的错题")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
  await page.screenshot({
    path: testInfo.outputPath("notes-only.png"),
    fullPage: testInfo.project.name !== "mobile",
  });
  await main.getByRole("link", { name: "继续阅读" }).click();
  await expect(page.locator("main article > header h1")).toHaveText(title);
});

test("formats Markdown as typed and keeps the card panel independent", async ({ page }) => {
  await openWorkbench(page);
  await page.goto("/notes/" + (await (await page.request.get("/api/notes")).json()).notes[0].id);
  const panel = page.locator(".note-card-toggle");
  const open = page.getByLabel("切换到编辑视图");
  const close = page.getByLabel("切换到阅读视图");
  await expect(panel).toBeVisible();
  const initial = (await panel.getAttribute("aria-expanded"))!;
  await open.click();
  const editor = page.locator(".markdown-wysiwyg-surface .ProseMirror");
  await expect(editor).toBeVisible();
  await editor.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.press("Enter");
  await page.keyboard.type("**");
  // Exercise the browser composition path used by Chinese input methods.
  const ime = await page.context().newCDPSession(page);
  await ime.send("Input.imeSetComposition", { text: "heiti", selectionStart: 5, selectionEnd: 5 });
  await ime.send("Input.insertText", { text: "黑体" });
  await ime.detach();
  await page.keyboard.type("**");
  const line = editor.locator("p").last();
  expect(await line.innerHTML()).toContain("<strong>黑体</strong>");
  await expect(line.locator("strong")).toHaveCSS("font-weight", "700");
  await page.keyboard.insertText("普通");
  await expect(line.locator("strong")).toHaveText("黑体");
  await expect(panel).toHaveAttribute("aria-expanded", initial);
  await page.keyboard.press("Enter");
  await page.keyboard.insertText("**unique_ptr**");
  expect(await line.innerHTML()).toContain("<strong>unique_ptr</strong>");
  await close.click();
  await expect(page.locator(".vault-note-markdown strong").last()).toHaveText("unique_ptr");
  await expect(page.locator(".vault-note-markdown")).toContainText("黑体普通");
  await expect(panel).toHaveAttribute("aria-expanded", initial);
  if (initial === "true") await panel.click();
  await open.click();
  await expect(panel).toHaveAttribute("aria-expanded", "false");
  await expect(line).toHaveText("unique_ptr");
  await page.keyboard.insertText("后续");
  await expect(line).toHaveText("unique_ptr后续");
  await expect(line.locator("strong")).toHaveText("unique_ptr");
  await close.click();
  await expect(panel).toHaveAttribute("aria-expanded", "false");
});

test("Enter formats the completed paragraph and keeps the next line plain", async ({ page }) => {
  await openWorkbench(page);
  const notes = await (await page.request.get("/api/notes")).json();
  const id = notes.notes[0].id;
  const seed = await page.request.patch("/api/notes/" + id, {
    data: { content: "# 这是一个新的markdown\n\n正文" },
  });
  expect(seed.ok()).toBe(true);
  await page.goto("/notes/" + id);
  await page.getByLabel("切换到编辑视图").click();
  const editor = page.locator(".markdown-wysiwyg-surface .ProseMirror");
  await expect(editor).toBeVisible();
  await page.keyboard.press("Control+End");
  await page.keyboard.press("Enter");
  await expect(editor.locator(".crepe-placeholder, [data-placeholder]")).toHaveCount(0);
  // Fill the inside of an existing delimiter pair, then leave the paragraph.
  await page.keyboard.insertText("**占位** ");
  await page.keyboard.press("Home");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Shift+ArrowRight");
  await page.keyboard.press("Shift+ArrowRight");
  await page.keyboard.insertText("测试");
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  const previous = editor.locator("p").filter({ hasText: "测试" });
  expect(await previous.innerHTML()).toContain("<strong>测试</strong>");
  await page.keyboard.insertText("**第二段**下一行");
  await page.keyboard.press("End");
  for (let i = 0; i < 3; i++) await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("Enter");
  await expect(editor.locator("strong").last()).toHaveText("第二段");
  await expect(editor.locator("p").last()).toHaveText("下一行");
  await expect(editor.locator("p").last().locator("strong")).toHaveCount(0);
  await page.keyboard.press("End");
  await page.keyboard.insertText("正文");
  const saved = page.waitForResponse(
    (r) =>
      r.url().endsWith("/api/notes/" + id) &&
      r.request().method() === "PATCH" &&
      !!r.request().postData()?.includes("下一行正文"),
  );
  await page.getByLabel("切换到阅读视图").click();
  expect((await saved).ok()).toBe(true);
  await page.reload();
  await expect(page.locator(".vault-note-markdown strong")).toHaveText(["测试", "第二段"]);
  await expect(page.locator(".vault-note-markdown p").last()).toHaveText("下一行正文");
});

test("extended Markdown source round-trips through editing and reading", async ({ page }) => {
  await openWorkbench(page);
  const id = (await (await page.request.get("/api/notes")).json()).notes[0].id;
  await page.goto("/notes/" + id);
  const source = page.getByRole("button", { name: "Markdown 源码" });
  await source.click();
  const sample =
    '# 一级\n## 二级\n### 三级\n#### 四级\n##### 五级\n###### 六级\n\n**粗体** *斜体* ***粗斜体*** ~~删除~~ `code`\n\n空格换行  \n反斜线换行\\\n下一行\n\n- 项目\n  - 子项目\n\n1. 有序\n2. 有序二\n\n[链接](https://example.org) [引用][id]\n\n[id]: https://example.org/docs "可选标题"\n\n![示例图片](/icons/kvali-64.png)\n\n```python\nprint("Hello")\n```\n\n    const x = 42;\n\n> 引用\n>> 嵌套引用\n\n| 左 | 中 | 右 |\n|:---|:---:|---:|\n| 1 | 2 | 3 |\n\n---\n\n\\*不是斜体\\*\n\n<u>下划线</u> <span style="color:red">红色文字</span> <mark>重点</mark>\n\n<center>居中</center>\n\n<span style="color:red;position:fixed">过滤</span> <script>void 0</script>';
  const field = page.getByLabel("Markdown 源码编辑器");
  await expect(source).toHaveAttribute("data-tooltip", "源码模式已开启");
  await expect(page.locator(".note-current-mode")).toHaveText("源码");
  await field.fill(sample);
  await source.click();
  await expect(source).toHaveAttribute("data-tooltip", "源码模式已关闭");
  await expect(page.locator(".note-current-mode")).toHaveText("编辑");
  const editor = page.locator(".markdown-wysiwyg-surface .ProseMirror");
  await expect(editor.locator("h6")).toHaveText("六级");
  await expect(editor.getByText("居中", { exact: true })).toHaveCSS("text-align", "center");
  await expect(editor.locator("strong em, em strong")).toHaveText("粗斜体");
  await expect(editor.locator("u")).toHaveText("下划线");
  await expect(editor.getByText("红色文字", { exact: true })).toHaveCSS("color", "rgb(255, 0, 0)");
  await expect(editor.locator("a[href='https://example.org/docs']")).toBeVisible();
  await expect(editor.locator("blockquote blockquote")).toContainText("嵌套引用");
  await page.getByLabel("切换到阅读视图").click();
  const preview = page.locator(".vault-note-markdown");
  await expect(preview.locator("h1,h2,h3,h4,h5,h6")).toHaveCount(6);
  await expect(preview.locator("br")).toHaveCount(2);
  await expect(preview.locator("ul ul")).toContainText("子项目");
  await expect(preview.locator("ol li")).toHaveCount(2);
  await expect(preview.locator("a[title='可选标题']")).toHaveText("引用");
  await expect(preview.locator("img")).toHaveAttribute("alt", "示例图片");
  await expect(preview.locator("pre code")).toHaveCount(2);
  await expect(preview.locator("hr")).toHaveCount(1);
  await expect(preview.locator("td").nth(1)).toHaveCSS("text-align", "center");
  await expect(preview.locator("td").nth(2)).toHaveCSS("text-align", "right");
  await expect(preview).toContainText("*不是斜体*");
  await expect(preview.locator("u")).toHaveText("下划线");
  await expect(preview.getByText("红色文字", { exact: true })).toHaveCSS("color", "rgb(255, 0, 0)");
  await expect(preview.getByText("居中", { exact: true })).toHaveCSS("text-align", "center");
  await expect(preview.locator("script, [style*='fixed']")).toHaveCount(0);
  await expect
    .poll(async () => (await (await page.request.get("/api/notes/" + id)).json()).note.content)
    .toBe(sample);
  await page.reload();
  await source.click();
  await expect(field).toHaveValue(sample);
});

test("extended Markdown typed shortcuts format without losing the caret", async ({ page }) => {
  await openWorkbench(page);
  const id = (await (await page.request.get("/api/notes")).json()).notes[0].id;
  await page.goto("/notes/" + id);
  await page.getByLabel("切换到编辑视图").click();
  const editor = page.locator(".markdown-wysiwyg-surface .ProseMirror");
  await expect(editor).toBeVisible();
  const enter = () => page.keyboard.press("Enter");
  await page.keyboard.press("Control+End");
  await enter();
  await page.keyboard.type("***");
  await page.keyboard.insertText("粗斜体");
  await page.keyboard.type("***");
  await expect(editor.locator("strong em, em strong").last()).toHaveText("粗斜体");
  await enter();
  await page.keyboard.type("[Docs](https://example.org)");
  await expect(editor.locator("a[href='https://example.org']")).toHaveText("Docs");
  await enter();
  await page.keyboard.type("a  ");
  await enter();
  await page.keyboard.type("b\\");
  await enter();
  await page.keyboard.type("c");
  await expect(editor.locator("p").last().locator("br[data-type=hardbreak]")).toHaveCount(2);
  await enter();
  await page.keyboard.type("\\*plain\\*");
  await enter();
  await expect(editor).toContainText("*plain*");
  await page.keyboard.type("<u>under</u>");
  await expect(editor.locator("u")).toHaveText("under");
  await enter();
  await page.keyboard.type("![demo](/icons/kvali-64.png)");
  await expect(editor.locator('img[src="/icons/kvali-64.png"]')).toBeVisible();
  await enter();
  await page.keyboard.type("| a | b |");
  await enter();
  await page.keyboard.type("| :--- | ---: |");
  await enter();
  await expect(editor.locator("table.children").last()).toContainText("a");
  await page.keyboard.type("cell");
  await expect(editor.locator("table.children").last()).toContainText("cell");
  await page.getByLabel("切换到阅读视图").click();
  const reading = page.locator(".vault-note-markdown");
  await expect(reading).toContainText("*plain*");
  await expect(reading.locator("u")).toHaveText("under");
  await expect(reading.locator("strong em, em strong").last()).toHaveText("粗斜体");
});

test("extended Markdown paste and fenced code", async ({ page }) => {
  await openWorkbench(page);
  const notes = (await (await page.request.get("/api/notes")).json()).notes;
  await page.goto("/notes/" + notes[0].id);
  await page.getByLabel("切换到编辑视图").click();
  const editor = page.locator(".markdown-wysiwyg-surface .ProseMirror");
  await expect(editor).toBeVisible();
  await page.keyboard.press("Control+End");
  await page.keyboard.press("Enter");
  await page
    .context()
    .grantPermissions(["clipboard-read", "clipboard-write"], {
      origin: new URL(page.url()).origin,
    });
  await page.evaluate(() =>
    navigator.clipboard.writeText(
      "###### 最小标题\n\n> 引用\n>> 子引用\n\n***\n\n    const n = 9;\n\n结束",
    ),
  );
  await page.keyboard.press("Control+v");
  await expect(editor.locator("h6")).toHaveText("最小标题");
  await expect(editor.locator("blockquote blockquote")).toContainText("子引用");
  await expect(editor.locator("hr")).toBeVisible();
  await expect(editor).toContainText("const n = 9;");
  await page.keyboard.press("Enter");
  await page.keyboard.type("\x60\x60\x60python");
  await page.keyboard.press("Enter");
  await page.keyboard.type("print(42)");
  await expect(editor.locator(".cm-content").last()).toContainText("print(42)");
  await page.getByLabel("切换到阅读视图").click();
  await expect(page.locator(".vault-note-markdown pre").last()).toContainText("print(42)");
});

test("graph previews only on hover and opens nodes directly", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "Pointer interaction");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openWorkbench(page);
  await page.goto("/graph");
  const node = page.locator(".obsidian-node-hit").filter({ visible: true });
  const root = page.getByRole("button", { name: /^C\+\+ 虚函数，/ });
  const preview = page.getByLabel("知识点预览");
  await expect(node.first()).toBeVisible();
  await expect(preview).toHaveCount(0);
  await root.hover();
  await expect(preview.locator("strong")).toHaveText("C++ 虚函数");
  await expect(preview.locator("button,a")).toHaveCount(0);
  await page.mouse.move(1, 1);
  await expect(preview).toHaveCount(0);
  await root.hover();
  await expect(preview).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(preview).toHaveCount(0);
  const box = await root.boundingBox();
  if (!box) throw new Error("missing node");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 35, box.y + box.height / 2, { steps: 5 });
  await page.mouse.up();
  await expect(page).toHaveURL(/\/graph$/);
  await root.click();
  await expect(page.locator("main article > header h1")).toHaveText("C++ 虚函数", { timeout: 15000 });
  await page.goto("/graph");
  const section = page.getByRole("button", { name: /^运行时机制，/ });
  await section.hover();
  await expect(preview.locator("strong")).toHaveText("运行时机制");
  await section.click();
  await expect(page).toHaveURL(/#section=/);
  await expect(page.getByRole("heading", { name: "运行时机制", exact: true })).toBeInViewport();
});

test("large graph keeps file outlines separate and culls nodes on zoom", async ({ page }, info) => {
  await openWorkbench(page);
  const nodes: Record<string, string>[] = [],
    edges: Record<string, string>[] = [];
  for (let i = 0; i < 240; i++) {
    const noteId = "file-" + i;
    const note = {
      id: noteId,
      title: "知识笔记 " + i,
      kind: "note",
      noteId,
      module: "测试",
      summary: "摘要"
    };
    nodes.push(note);
    for (let j = 0; j < 4; j++) {
      const id = noteId + "::section:" + j;
      nodes.push({ ...note, kind: "section", title: "知识点 " + j, id });
      edges.push({ source: noteId, target: id, origin: "structure", type: "section" });
    }
  }
  await page.route("**/api/graph", (route) => route.fulfill({ json: { nodes, edges } }));
  await page.goto("/graph");
  await expect(page.locator(".obsidian-node")).toHaveCount(1200, { timeout: 10000 });
  await expect(page.locator(".obsidian-graph-edge")).toHaveCount(960);
  await expect(page.locator(".obsidian-node-label")).toHaveCount(0);
  const board = page.locator(".obsidian-graph-board");
  await board.screenshot({ path: info.outputPath("large-graph.png") });
  await board.hover();
  await page.mouse.wheel(0, -1600);
  await expect.poll(() => page.locator(".obsidian-node").count()).toBeLessThan(300);
  await expect(page.locator(".obsidian-node-label").first()).toBeVisible();
  await page.getByRole("button", { name: "适应", exact: true }).click();
  await expect(page.locator(".obsidian-node")).toHaveCount(1200);
});

test("graph free drag persists and hides the preview on pointer leave", async ({
  page,
}, testInfo) => {
  test.skip(
    testInfo.project.name !== "desktop",
    "Mouse and animation sampling",
  );
  await openWorkbench(page);
  await page.route("**/api/graph", (route) =>
    route.fulfill({
      json: {
        nodes: [
          "智能指针",
          "所有权",
          "资源管理",
          "安全类型",
          "容器",
          "生命周期",
          "内存分配",
          "栈与堆",
        ].map((title, i) => ({
          title,
          id: String(i),
          clusterId: i === 4 ? "4" : "0",
          module: "C++",
          kind: i === 0 || i === 4 ? "note" : "section",
          noteId: i === 4 ? "4" : "0",
          summary: "C++ · " + title,
        })),
        edges: [
          [0, 1],
          [1, 2],
          [0, 3],
          [1, 5],
          [2, 6],
          [6, 7],
          [0, 4], // Cross-file edges from an older service must never be drawn.
        ].map(([a, b]) => ({
          source: String(a),
          target: String(b),
          type: "link",
          origin: "relation-index",
        })),
      },
    }),
  );
  await page.goto("/graph");
  const board = page.locator(".obsidian-graph-board");
  const root = page.locator('[data-note-node="0"] .obsidian-node-hit');
  await expect(root).toBeVisible();
  await page.mouse.move(1, 1);
  await page.waitForTimeout(1000);
  const edges = page.locator(".obsidian-graph-edge");
  await expect(edges).toHaveCount(6);
  await expect(edges.first()).toHaveCSS("stroke-dasharray", "none");
  const rest = await root.getAttribute("cx");
  expect(await root.getAttribute("cx")).toEqual(rest);
  await board.screenshot({ path: testInfo.outputPath("graph-default.png") });
  await root.hover();
  await expect(page.locator(".obsidian-graph-edge.is-active")).toHaveCount(2);
  await expect(page.locator(".obsidian-graph-edge.is-dimmed")).toHaveCount(4);
  await expect(page.locator(".obsidian-node.is-neighbor")).toHaveCount(2);
  await expect(page.locator(".obsidian-node.is-dimmed")).toHaveCount(5);
  await page.waitForTimeout(250);
  const held = await root.getAttribute("cx");
  await board.screenshot({ path: testInfo.outputPath("graph-hover.png") });
  expect(await root.getAttribute("cx")).toBe(held);
  await page.mouse.move(1, 1);
  await expect(
    board.locator(".is-dimmed, .is-active, .is-neighbor"),
  ).toHaveCount(0);
  await expect(page.getByLabel("知识点预览")).toHaveCount(0);
  const sample = () =>
    page
      .locator(".obsidian-node-hit")
      .evaluateAll((dots) =>
        dots.map((dot) => ({
          x: Number(dot.getAttribute("cx")),
          y: Number(dot.getAttribute("cy")),
        })),
      );
  await root.hover();
  const start = await sample();
  const box = await root.boundingBox();
  if (!box) throw Error("missing node");
  const x = box.x + box.width / 2,
    y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  const angle = Math.atan2(
    start[0]!.y - start[1]!.y,
    start[0]!.x - start[1]!.x,
  );
  const pull = (r: number) =>
    page.mouse.move(x + r * Math.cos(angle), y + r * Math.sin(angle), {
      steps: 3,
    });
  await pull(80);
  await page.waitForTimeout(175);
  const during = await sample();
  const offset = (i:number) => Math.hypot(during[i]!.x-start[i]!.x,during[i]!.y-start[i]!.y);
  expect(offset(1)).toBeGreaterThan(offset(2));
  expect(offset(2)).toBeGreaterThan(offset(6));
  expect(offset(6)).toBeGreaterThan(0);
  expect(offset(4)).toBe(0);
  await page.mouse.up();
  await page.mouse.move(1,1);
  await expect.poll(async () => (await sample()).slice(1)).toEqual(start.slice(1));
  const end = await sample();
  expect(end[0]).not.toEqual(start[0]);
  expect(end.slice(1)).toEqual(start.slice(1));
  await page.waitForTimeout(900);
  expect(await sample()).toEqual(end);
  await page.reload();
  await expect(root).toBeVisible();
  expect(await sample()).toEqual(end);
  await expect(page).toHaveURL(/\/graph$/);
});

test("reuses the workbench snapshot and pauses idle polling", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "Shared layout");
  const requests: string[] = [];
  page.on("request", request => {
    const path = new URL(request.url()).pathname;
    if (["/api/tree", "/api/preferences", "/api/imports/latest", "/api/today"].includes(path)) requests.push(path);
  });
  await openWorkbench(page);
  await expect(page.getByRole("heading", { name: /今日整合/ })).toBeVisible();
  await expect.poll(() => requests.length).toBeGreaterThan(0);
  await page.getByRole("link", { name: "知识图", exact: true }).click();
  await expect(page.locator(".obsidian-node").first()).toBeVisible();
  await page.waitForTimeout(4200);
  expect(requests).toEqual(["/api/today"]);
  await page.evaluate(() => window.dispatchEvent(new Event("kvali:import-submitted")));
  await expect.poll(() => requests.at(-1)).toBe("/api/imports/latest");
});

test("Markdown source shortcuts preserve selections and continue lists", async ({page}) => {
  await openWorkbench(page);
  const id = (await (await page.request.get("/api/notes")).json()).notes[0].id;
  await page.goto("/notes/" + id);
  await page.getByRole("button", { name: "Markdown 源码" }).click();
  const field = page.getByLabel("Markdown 源码编辑器");
  await field.fill("任务");
  await field.selectText();
  await field.press("Control+b");
  await expect(field).toHaveValue("**任务**");
  await field.fill("1. 第一项");
  await field.press("End");
  await field.press("Enter");
  await expect(field).toHaveValue("1. 第一项\n2. ");
  await field.press("Enter");
  await expect(field).toHaveValue("1. 第一项\n");
  await field.fill("甲\n乙");
  await field.selectText();
  await field.press("Tab");
  await expect(field).toHaveValue("  甲\n  乙");
  await field.press("Shift+Tab");
  await expect(field).toHaveValue("甲\n乙");
});

test("new notes without headings are connected to their exact directory", async ({ page }) => {
  await openWorkbench(page);
  await page.goto("/graph");
  await expect(page.locator(".is-note-root")).toHaveCount(3);
  for (const parentPath of ["C++", "其他/C++", ""]) {
    const note = await page.evaluate(async (parentPath) => {
      const response = await fetch("/api/notes", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "新建节点", parentPath })
      });
      const result = await response.json();
      window.dispatchEvent(new Event("kvali:tree-updated"));
      return result.note;
    }, parentPath);
    const node = page.locator(`[data-note-node="${note.id}"] .obsidian-node-hit`);
    await expect(node).toHaveAttribute("aria-label", "新建节点，1 条关联");
    await node.hover();
    await expect(page.locator(`[data-note-node="folder:${parentPath}"]`)).toHaveClass(/is-neighbor/);
    await expect(page.locator(".obsidian-graph-edge.is-active")).toHaveCount(1);
    await page.mouse.move(0, 0);
  }
});

test("AI graph asks before sending and only builds the selected note", async ({page}) => {
  await openWorkbench(page);
  await page.goto("/graph");
  await page.getByRole("button",{name:"按目录选择"}).click();
  await page.getByRole("treeitem",{name:"选择文档 C++/C++ 虚函数.md", exact:true}).click();
  const build = page.getByRole("button",{name:"AI 构建图谱"});
  await expect(page.locator(".obsidian-node.is-note-root")).toHaveCount(1);
  const id = await page.locator(".obsidian-node.is-note-root").getAttribute("data-note-node");
  const sent:string[] = [];
  page.on("request", r => {
    if (r.url().endsWith("/api/graph/build")) sent.push(r.postDataJSON().noteId);
  });
  page.once("dialog", d => void d.dismiss());
  await build.click();
  expect(sent).toEqual([]);
  page.once("dialog", d => void d.accept());
  await build.click();
  await expect(page.getByText(/请先在模型设置中配置并测试/)).toBeVisible();
  expect(sent).toEqual([id]);
});

test("large scope pickers keep the vault title out and reveal matching branches", async ({page}, info) => {
  await openWorkbench(page);
  const notes = ["操作系统","计算机网络","数据库","扩展知识","面试总结","C++"].map((name, i) => ({
    id: String(i), title: "笔记" + i, vaultPrefix: "27秋招（2）",
    relativePath: "27秋招（2）/" + name + "/笔记" + i + ".md"
  }));
  await page.route("**/api/notes", route => route.fulfill({json: {notes}}));
  for (const [path, label] of [["/review","出题"],["/graph","图谱"]] as const) {
    await page.goto(path);
    if (path === "/review") await page.getByRole("button",{name:"出题设置"}).click();
    await page.getByRole("button",{name:"按目录选择"}).click();
    const tree = page.getByRole("tree",{name:label + "目录树"});
    await expect(tree.getByRole("button",{name:"选择文件夹 计算机网络"})).toBeVisible();
    await expect(tree).not.toContainText("27秋招");
    await expect(tree.getByRole("button",{name:/展开 /})).toHaveCount(label === "出题" ? 5 : 6);
    const search = page.getByLabel("搜索" + label + "目录");
    await search.fill("笔记1");
    await expect(tree.getByText("笔记1")).toBeVisible();
    await expect(tree.getByText("操作系统")).toHaveCount(0);
    await search.clear();
    await expect(tree.getByRole("button",{name:"展开 计算机网络"})).toBeVisible();
    await tree.getByRole("button",{name:"展开 计算机网络"}).click();
    await page.locator(".scope-browser").screenshot({path:info.outputPath(label + ".png")});
  }
});

test("nested graph keeps the video meeting branch together", async ({page}, info) => {
  await openWorkbench(page);
  const titles = ["视频会议项目", "视频会议", "基本功能", "客户端五层架构", "服务器架构", "虚拟机网络", "MD5 摘要", "Reactor模型", "epoll模型与阻塞socket", "EPOLLONESHOT事件", "MD5消息摘要算法", "客户端五层架构概述", "同步异步与阻塞非阻塞"];
  const nodes = titles.map((title,i) => ({
    title, id:String(i), kind:i ? "section" : "note", noteId:"0", module:"项目", summary:title
  }));
  const edges = nodes.slice(1).map(({id}) => ({
    source: Number(id) >= 2 && Number(id) <= 6 ? "1" : "0", target:id, type:"section", origin:"structure"
  }));
  for (const [a,b] of [[4,8],[7,8],[7,9],[8,12],[10,12],[11,12]]) {
    edges.push({source:String(a), target:String(b), type:"reference",origin:"structure"});
  }
  await page.route("**/api/graph", route => route.fulfill({json:{nodes, edges}}));
  await page.goto("/graph");
  const dots = page.locator(".obsidian-node-hit");
  await expect(dots).toHaveCount(nodes.length);
  await page.mouse.move(1,1);
  await page.waitForTimeout(1150);
  await expect(page.locator(".obsidian-node-label")).toHaveCount(nodes.length);
  const points = await dots.evaluateAll(items => items.map(item => [Number(item.getAttribute("cx")), Number(item.getAttribute("cy"))]));
  const distance = (i:number,j:number) => Math.hypot(points[i]![0]!-points[j]![0]!,points[i]![1]!-points[j]![1]!);
  for (let i=2; i<=6; i++) expect(distance(i,1)).toBeLessThan(distance(i,0));
  await page.locator(".obsidian-graph-board").screenshot({path:info.outputPath("branches.png")});
});

test("AI star layout groups related concepts and persists individual edits",async ({page},info)=>{
  await openWorkbench(page);
  const nodes = ["内存管理","所有权","独占指针","引用计数","弱引用"].map((title,i)=>({
    id:String(i),title,noteId:"0",kind:i?"section":"note",ai:!!i,summary:title,module:"C++",
    hint:[undefined,{x:145,y:50},{x:255,y:155},{x:-155,y:-40},{x:-235,y:-160}][i]
  }));
  const edges=[[0,1],[1,2],[0,3],[3,4]].map(([a,b])=>({source:String(a),target:String(b),type:"ai",origin:"knowledge"}));
  await page.route("**/api/graph",r=>r.fulfill({json:{nodes,edges}}));
  await page.goto("/graph");
  const dots=page.locator(".obsidian-node-hit");
  await expect(dots).toHaveCount(5);
  const sample=()=>dots.evaluateAll(items=>items.map(i=>({x:Number(i.getAttribute("cx")),y:Number(i.getAttribute("cy"))})));
  const p=await sample();
  const d=(i:number,j:number)=>Math.hypot(p[i]!.x-p[j]!.x,p[i]!.y-p[j]!.y);
  expect(d(1,2)).toBeLessThan(d(1,4));
  expect(d(3,4)).toBeLessThan(d(3,2));
  await page.mouse.move(1,1);
  await page.locator(".obsidian-graph-board").screenshot({path:info.outputPath("stars.png")});
  const box=(await dots.nth(2).boundingBox())!;
  await page.mouse.move(box.x+box.width/2,box.y+box.height/2);
  await page.mouse.down();
  await page.mouse.move(box.x-80,box.y-40,{steps:5});
  await page.mouse.up();
  await expect.poll(async () => (await sample())[1]).toEqual(p[1]);
  const end=await sample();
  expect(end[2]).not.toEqual(p[2]);
  expect(end.filter((_,i)=>i!==2)).toEqual(p.filter((_,i)=>i!==2));
  await page.reload();
  await expect(dots).toHaveCount(5);
  expect(await sample()).toEqual(end);
});

test("Markdown Tab creates bullets and Shift Tab only lifts the continuation", async ({page})=>{
  await openWorkbench(page);
  const id = (await (await page.request.get("/api/notes")).json()).notes[0].id;
  await page.request.patch("/api/notes/"+id,{data:{content:"前言"}});
  await page.goto("/notes/"+id);
  await page.getByLabel("切换到编辑视图").click();
  const editor=page.locator(".markdown-wysiwyg-surface .ProseMirror");
  await expect(editor).toBeVisible();
  const key=page.keyboard;
  await key.press("Control+End");
  await key.press("Shift+Tab");
  await expect(editor).toBeFocused();
  await key.press("Enter");
  await key.insertText("*");
  await key.press("Tab");
  await key.insertText("RAII");
  await expect(editor.locator("ul")).toHaveText("RAII");
  await key.press("Enter");
  await key.insertText("*");
  await key.press("Tab");
  await key.insertText("子项");
  await expect(editor.locator("ul ul")).toContainText("子项");
  await key.press("Shift+Tab");
  await expect(editor.locator("ul ul")).toHaveCount(0);
  await key.press("Shift+Enter");
  await key.press("Shift+Tab");
  await expect(editor.locator("ul")).toContainText("子项");
  const insideList = () => editor.evaluate(el => el.querySelector("ul")!.contains(document.getSelection()!.anchorNode));
  expect(await insideList()).toBe(false);
  await key.press("Control+z");
  expect(await insideList()).toBe(true);
  await expect(editor.locator("ul")).toContainText("子项");
  await key.press("Control+y");
  await key.press("Shift+Tab");
  await expect(editor).toBeFocused();
  await key.insertText("独立正文");
  await expect(editor.locator(":scope > p").filter({hasText:"独立正文"})).toHaveText("独立正文");
  const saved=page.waitForResponse(r=>r.url().endsWith("/api/notes/"+id)&&r.request().method()==="PATCH"&&!!r.request().postData()?.includes("独立正文"));
  await page.getByLabel("切换到阅读视图").click();
  expect((await saved).ok()).toBe(true);
  await page.reload();
  await expect(page.locator(".vault-note-markdown ul")).toContainText("子项");
  await expect(page.locator(".vault-note-markdown ul")).not.toContainText("独立正文");
});

test("Markdown light code and list continuation paragraphs",async ({page},info)=>{
  await openWorkbench(page);
  const id = (await (await page.request.get("/api/notes")).json()).notes[0].id;
  await page.request.patch("/api/notes/"+id,{data:{content:"~~~cpp\n#include <memory>\nint n = 42; // 数字\n~~~\n\n* **RAII**\n\n  续行"}});
  await page.goto("/notes/"+id);
  await expect(page.locator(".vault-note-markdown pre > code")).toHaveCSS("background-color","rgb(245, 248, 247)");
  await page.getByLabel("切换到编辑视图").click();
  const editor=page.locator(".markdown-wysiwyg-surface .ProseMirror");
  await expect(editor.locator(".cm-editor")).toHaveCSS("background-color","rgb(245, 248, 247)");
  await editor.locator("ul p").last().click();
  await page.keyboard.press("End");
  await page.keyboard.press("Shift+Tab");
  await expect(editor.locator("ul strong")).toHaveText("RAII");
  await expect(editor.locator(":scope > p").filter({hasText:"续行"})).toHaveText("续行");
  await editor.screenshot({path:info.outputPath("light.png")});
});

test("overflowing tabs stay joined to the document while scrolling",async ({page})=>{
  await openWorkbench(page);
  const id = (await (await page.request.get("/api/notes")).json()).notes[0].id;
  await page.goto("/notes/"+id);
  const add = page.getByRole("button",{name:"新建标签页",exact:true});
  for(let i=0;i<11;i++) await add.click();
  const strip=page.locator(".document-tabs-scroll");
  await expect.poll(()=>strip.evaluate(el=>el.scrollLeft)).toBeGreaterThan(0);
  for(const tab of [page.getByRole("tab").first(),page.getByRole("tab").last()]) {
    await tab.click();
    await expect(tab).toHaveAttribute("aria-selected","true");
    await expect.poll(()=>strip.evaluate(el=>{
      const box=el.querySelector(".document-tab.active")!.getBoundingClientRect();
      const clip=el.getBoundingClientRect();
      return box.left>=clip.left && box.right<=clip.right && box.bottom===clip.bottom;
    })).toBe(true);
  }
});

test("reorders tabs both ways without selecting the dragged note", async ({page},info)=>{
  await openWorkbench(page);
  const directory=page.getByLabel("知识目录");
  const a="C++ 多态", b="C++ 虚函数";
  const note=(title:string)=>directory.getByRole("link",{name:title,exact:true});
  await note(a).click({button:"right"});
  const menu=page.locator(".kvali-menu");
  await expect(menu.getByRole("menuitem",{name:"重命名"})).toHaveCSS("border-top-width","0px");
  await expect(menu.getByRole("menuitem",{name:"删除"})).toHaveCSS("background-color","rgba(0, 0, 0, 0)");
  await menu.screenshot({path:info.outputPath("menu.png")});
  await page.keyboard.press("Escape");
  await note(a).click();
  const tab=(title:string)=>page.getByRole("tab",{name:title,exact:true});
  await expect(tab(a)).toBeVisible();
  await page.getByRole("button",{name:"新建标签页"}).click();
  await note(b).click();
  const tabs=page.getByRole("tab");
  await expect(tabs).toHaveText([a,b]);
  await tab(a).dragTo(tab(b));
  await expect(tabs).toHaveText([b,a]);
  await expect(tab(b)).toHaveAttribute("aria-selected","true");
  const box=(await tab(a).boundingBox())!;
  await page.mouse.move(box.x+20,box.y+15);
  await page.mouse.down();
  await page.mouse.move(box.x-90,box.y+15,{steps:4});
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await expect(tabs).toHaveText([b,a]);
  await expect(tab(b)).toHaveAttribute("aria-selected","true");
  await page.reload();
  await expect(tabs).toHaveText([b,a]);
  await page.getByRole("button",{name:"左右分屏"}).click();
  const panes=page.locator(".document-pane");
  await expect(panes).toHaveCount(2);
  const selected=await page.getByRole("tab",{selected:true}).innerText();
  await tab(a).dragTo(tab(b).first());
  await expect(tabs).toHaveText([a,b,b]);
  await expect(page.getByRole("tab",{selected:true})).toHaveText(selected);
  await expect(panes).toHaveCount(2);
});

test("tab context menu closes ranges relative to the clicked tab and saves drafts",async ({page},info)=>{
  await openWorkbench(page);
  const tabs=page.getByRole("tab");
  const open=async(title:string)=>page.getByLabel("知识目录").getByRole("link",{name:title,exact:true}).click();
  const add=async()=>page.getByRole("button",{name:"新建标签页",exact:true}).click();
  const item=(name:string)=>page.getByRole("menuitem",{name,exact:true});
  const right=async(i:number)=>tabs.nth(i).click({button:"right"});
  const a="C++ 多态", b="C++ 虚函数";
  await open(a);
  await expect(tabs).toHaveText([a]);
  await right(0);
  for(const name of ["关闭其他标签页","关闭左侧标签页","关闭右侧标签页"]) await expect(item(name)).toBeDisabled();
  await page.keyboard.press("Escape");
  await add();
  await open(b);
  await expect(tabs).toHaveText([a,b]);
  await add();
  await right(1);
  await page.locator(".kvali-menu").screenshot({path:info.outputPath("tab-menu.png")});
  await item("关闭右侧标签页").click();
  await expect(tabs).toHaveText([a,b]);
  await expect(tabs.last()).toHaveAttribute("aria-selected","true");
  await add();
  await right(1);
  await item("关闭左侧标签页").click();
  await expect(tabs).toHaveText([b,"新标签页"]);
  await expect(tabs.last()).toHaveAttribute("aria-selected","true");
  await right(0);
  await item("关闭其他标签页").click();
  await expect(tabs).toHaveText([b]);
  await page.reload();
  await expect(tabs).toHaveText([b]);
  await page.getByRole("button",{name:"左右分屏"}).click();
  await expect(tabs).toHaveCount(2);
  await right(1);
  await item("关闭其他标签页").click();
  await expect(page.locator(".document-pane")).toHaveCount(1);
  await page.getByRole("button",{name:"Markdown 源码"}).click();
  await page.getByLabel("Markdown 源码编辑器").fill("批量关闭前的草稿");
  const saved=page.waitForResponse(r=>r.request().method()==="PATCH" && !!r.request().postData()?.includes("批量关闭前的草稿"));
  await right(0);
  await item("关闭所有标签页").click();
  expect((await saved).ok()).toBe(true);
  await expect(page).toHaveURL(/\/notes$/);
  await expect(page.locator(".document-empty-state")).toBeVisible();
  await open(b);
  await expect(page.locator(".vault-note-markdown")).toContainText("批量关闭前的草稿");
});
