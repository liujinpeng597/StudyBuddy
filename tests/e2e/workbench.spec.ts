import { execFileSync } from "node:child_process";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";

async function login(page: Page) {
  await page.goto("/login");
  await page.getByLabel("邮箱").fill("test@studybuddy.local");
  await page.getByLabel("密码").fill("studybuddy-local-test-2026");
  await page.getByRole("button", { name: "登录" }).click();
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

test("login knowledge map follows the pointer", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "Pointer interaction is desktop-only");
  await page.goto("/login");
  await expect(
    page.getByRole("heading", { name: /把今天的笔记.*整理成明天还会用的知识/ })
  ).toBeVisible();
  const visual = page.locator(".login-visual");
  const box = await visual.boundingBox();
  if (!box) throw new Error("Login visual did not render");
  await page.mouse.move(box.x + box.width * 0.45, box.y + box.height * 0.5);
  await page.waitForTimeout(180);
  const cursor = page.locator(".login-companion-cursor");
  await expect(cursor).toBeVisible();
  const before = await cursor.getAttribute("transform");
  await page.mouse.move(box.x + box.width * 0.75, box.y + box.height * 0.28);
  await page.waitForTimeout(180);
  await expect(cursor).not.toHaveAttribute("transform", before ?? "");
  await expect(page.locator(".login-footprint").first()).toBeVisible();
});

test("opens the workbench on all viewports", async ({ page }, testInfo) => {
  await login(page);
  await expect(page.getByRole("heading", { name: /今日整合/ })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "工作区" })).toBeVisible();
  const wovenNodes = page.locator("details.today-disclosure").filter({ hasText: "今日织入" });
  const wovenRelations = page
    .locator("details.today-disclosure")
    .filter({ hasText: "串起来的联系" });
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
  const brandRoot =
    testInfo.project.name === "mobile"
      ? page.locator(".mobile-sidebar-brand")
      : page.locator(".brand-bar");
  await expect(brandRoot.locator(".brand-name")).toHaveText("Kvali");
  const tagline = brandRoot.locator(".brand-tagline");
  await expect(tagline).toHaveText("让知识有迹可循");
  await expect(page.getByText("知伴")).toHaveCount(0);
  await page.evaluate(() => document.fonts.ready);
  const brandFont = await tagline.evaluate((element) => {
    const style = getComputedStyle(element);
    return {
      family: style.fontFamily,
      weight: style.fontWeight,
      spacing: parseFloat(style.letterSpacing),
      loaded: document.fonts.check(
        `600 ${style.fontSize} "Noto Serif SC"`,
        "让知识有迹可循"
      )
    };
  });
  expect(brandFont.family).toContain("Noto Serif SC");
  expect(brandFont.weight).toBe("600");
  expect(brandFont.spacing).toBeGreaterThan(0.2);
  expect(brandFont.loaded).toBe(true);
  const workspaceNav = page.getByRole("navigation", { name: "工作区" });
  await expect(workspaceNav.locator(".rail-nav .rail-link")).toHaveCount(3);
  await expect(page.locator(".topbar")).toHaveCount(0);
  await expect(workspaceNav.getByRole("button", { name: "总设置" })).toBeVisible();
  await expect(workspaceNav.getByRole("button", { name: "账户菜单" })).toBeVisible();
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
  await expect(page.getByText("知识库", { exact: true })).toBeInViewport();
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
  await login(page);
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
  await login(page);
  const collapseButton = page.getByRole("button", { name: "折叠侧边栏" });
  const brandHome = page.locator(".brand-bar .brand-home");
  const sidebar = page.getByLabel("知识目录");
  const main = page.locator(".main-area");
  await expect(collapseButton).toBeVisible();
  await expect(sidebar).toBeVisible();
  const toggleBox = await collapseButton.boundingBox();
  const brandBox = await brandHome.boundingBox();
  const mainBefore = await main.boundingBox();
  if (!toggleBox || !brandBox || !mainBefore) throw new Error("Sidebar layout did not render");
  expect(brandBox.x).toBeGreaterThan(toggleBox.x + toggleBox.width);

  await collapseButton.click();
  await expect(page.getByRole("button", { name: "展开侧边栏" })).toBeVisible();
  await expect(sidebar).toBeHidden();
  await expect(brandHome).toBeHidden();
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
  await login(page);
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
  await login(page);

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
  const tabMask = await page.locator(".document-tab.active").evaluate((element) => {
    const style = getComputedStyle(element, "::after");
    return {
      background: style.backgroundColor,
      bottom: style.bottom,
      height: style.height
    };
  });
  expect(tabMask.background).toBe("rgb(251, 252, 251)");
  expect(tabMask.bottom).toBe("-2px");
  expect(tabMask.height).toBe("3px");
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
  await login(page);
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
  await login(page);
  async function ensureCardPanel() {
    const toggle = page.getByRole("button", { name: /AI 卡片/ });
    await expect(toggle).toBeVisible();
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
  await expect(filledPanel.getByText("干什么", { exact: true })).toBeVisible();
  await expect(filledPanel.getByText("概念理解", { exact: true })).toBeVisible();
  await expect(filledPanel.getByText("实现什么功能（为什么用、怎么用）", { exact: true })).toBeVisible();
  await expect(filledPanel.getByText("使用常犯错误", { exact: true })).toBeVisible();
  await expect(filledPanel.getByText("注意事项", { exact: true })).toBeVisible();
  await expect(filledPanel.getByText("是否可优化", { exact: true })).toBeVisible();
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
  await login(page);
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
  await expect(page.locator(".obsidian-node-inspector")).toContainText("C++ 虚函数");
  await expect(page.locator(".obsidian-graph-edge").first()).toBeVisible();

  const radius = Number(
    await page.locator(".obsidian-node-dot").first().getAttribute("r")
  );
  expect(radius).toBeLessThanOrEqual(9);
  const dotColor = await page
    .locator(".obsidian-node-dot")
    .first()
    .evaluate((element) => getComputedStyle(element).fill);
  expect(dotColor).toBe("rgb(31, 78, 74)");
});

test("renders per-file groups without boxes and indexes automatic relations", async ({
  page
}, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "Automatic graph indexing only needs desktop");
  await login(page);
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
  await expect(page.locator('[data-edge-origin="relation-index"]').first()).toBeVisible();

  await page
    .getByLabel("知识目录")
    .getByRole("link", { name: "C++ 模板基础", exact: true })
    .click();
  await expect(page.getByRole("heading", { name: "双链与自动关联" })).toBeVisible();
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
  await login(page);
  if (testInfo.project.name === "mobile") {
    await page.getByRole("button", { name: "打开目录" }).click();
  }
  const tree = page.getByRole("navigation", { name: "知识树" });
  const cppToggle = tree.getByRole("button", { name: "C++", exact: true });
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
  await login(page);
  await page.getByRole("link", { name: "知识图", exact: true }).click();
  await expect(page.getByRole("heading", { name: "知识关系图" })).toBeVisible();
  await expect(page.locator(".obsidian-node").first()).toBeVisible();
  const zoomLabel = page.locator(".obsidian-graph-zoom .mono");
  const zoomBefore = await zoomLabel.textContent();
  await page.getByLabel("Obsidian 风格知识关系图").hover();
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
  await expect(page.getByText("随机全库", { exact: true })).toBeVisible();
  await expect(page.getByText("以下哪项最符合虚函数的作用？")).toBeVisible();
  await page.getByRole("button", { name: "总设置" }).click();
  await expect(page.getByRole("menuitem", { name: "模型设置" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "显示与展开" })).toBeVisible();
  await page.getByRole("menuitem", { name: "模型设置" }).click();
  await expect(page.getByRole("heading", { name: "模型设置" })).toBeVisible();
  await expect(page.getByText("DeepSeek V4.1 Flash")).toBeVisible();
  await page.getByRole("button", { name: "总设置" }).click();
  await page.getByRole("menuitem", { name: "显示与展开" }).click();
  await expect(page.getByRole("heading", { name: "显示与展开" })).toBeVisible();
  await expect(page.getByText("左侧知识目录", { exact: true })).toBeVisible();
  await expect(page.getByText("知识思维导图", { exact: true })).toBeVisible();
});

test("supports folder-scoped quiz requests without overlapping controls", async ({
  page
}, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "Quiz scope layout regression is desktop-only");
  await login(page);
  const longNoteName = "C++智能指针：unique_ptr,shared_ptr,weak_ptr";
  const created = await page.request.post("/api/notes", {
    data: { name: longNoteName, parentPath: "C++" }
  });
  expect(created.ok()).toBe(true);
  await page.goto("/review");
  await expect(page.getByRole("heading", { name: "测试与错题" })).toBeVisible();

  const typeButton = page.getByRole("button", { name: "单选", exact: true });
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
  await login(page);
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
  await page.getByPlaceholder("填写答案").fill("哈希表；平衡树");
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
  await login(page);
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
  await login(page);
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
  await login(page);
  await page.getByRole("button", { name: "总设置" }).click();
  await page.getByRole("menuitem", { name: "显示与展开" }).click();
  await page.getByRole("button", { name: "保存设置" }).click();
  const toast = page.locator(".toast-item").filter({ hasText: "设置已保存" });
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
  await login(page);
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
  await login(page);
  await page.getByRole("link", { name: "知识图", exact: true }).click();
  await expect(page.locator(".obsidian-node").first()).toBeVisible();
  await page.screenshot({
    path: testInfo.outputPath(`${testInfo.project.name}-graph.png`),
    fullPage: true
  });
  await page.getByRole("link", { name: "测试" }).click();
  await expect(page.getByRole("heading", { name: "测试与错题" })).toBeVisible();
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
  await page.goto("/settings/account");
  await expect(page.getByRole("heading", { name: "账户与数据" })).toBeVisible();
  await page.screenshot({
    path: testInfo.outputPath(`${testInfo.project.name}-account.png`),
    fullPage: true
  });
});

test("shows the directory drop overlay and moves Markdown like a file manager", async ({
  page
}, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "File drag and drop is desktop-only");
  await login(page);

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
  await sidebar.getByRole("button", { name: "重命名 未命名文件夹" }).click();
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
  await login(page);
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
  await sidebar.getByRole("button", { name: "重命名 未命名 2" }).click();
  const renameDialog = page.getByRole("dialog");
  await expect(renameDialog).toBeVisible();
  const longNoteName = "C++智能指针：unique_ptr,shared_ptr,weak_ptr";
  await page.getByLabel("文件名").fill(longNoteName);
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(renameDialog).toBeHidden();
  const renamedNote = sidebar.getByRole("link", { name: longNoteName, exact: true });
  await expect(renamedNote).toBeVisible();
  const noteRow = renamedNote.locator("xpath=..");
  await noteRow.hover();
  const noteLinkBox = await renamedNote.boundingBox();
  const noteActionsBox = await noteRow.locator(".tree-row-actions").boundingBox();
  if (!noteLinkBox || !noteActionsBox) throw new Error("Note row did not render");
  expect(noteActionsBox.x).toBeGreaterThanOrEqual(noteLinkBox.x + noteLinkBox.width - 1);
  await expect(page.locator("main article > header h1")).toHaveText(longNoteName);

  await sidebar.getByRole("button", { name: "新建文件夹" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  const newFolder = sidebar.getByRole("button", { name: "未命名文件夹", exact: true });
  await expect(newFolder).toBeVisible();
  await sidebar.getByRole("button", { name: "新建 Markdown 文件" }).click();
  await expect(page.locator("main article > header h1")).toHaveText("未命名");

  await openDirectoryIfMobile();
  await sidebar.getByRole("button", { name: "重命名 未命名文件夹" }).click();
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

  await page.goto("/review");
  await expect(page.getByRole("heading", { name: "测试与错题" })).toBeVisible();
  await expect(page.getByText("以下哪项最符合虚函数的作用？")).toBeVisible();
});

test("edits Markdown in a Typora-style single editor with automatic saving", async ({
  page
}, testInfo) => {
  await login(page);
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
  await expect(editToggle).toHaveAttribute("data-tooltip", /阅读视图/);
  await expect(editToggle.locator("xpath=..")).toHaveClass(/note-header-actions/);
  await expect(editToggle.locator("xpath=following-sibling::button[1]")).toContainText("AI 卡片");
  await editToggle.click();
  const readToggle = page.getByRole("button", { name: "切换到阅读视图", exact: true });
  await expect(readToggle).toBeVisible();
  await expect(readToggle).toHaveAttribute("data-tooltip", /编辑视图/);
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
    origin: "http://localhost:3000"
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
