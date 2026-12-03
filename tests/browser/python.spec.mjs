import path from "node:path";
import { test, expect } from "@playwright/test";
import { analyzeProject } from "../../packages/analyzer/dist/index.js";
import { createLocalServer } from "../../apps/local/dist/server.js";

const project = path.resolve(import.meta.dirname, "../../examples/python-order");

test("Python workbench follows call evidence and shows source-backed module analysis on a phone", async ({ page }) => {
  const baseline = analyzeProject({ rootDir: project });
  if (process.env.CODETRAIL_REQUIRE_PYTHON !== "1") {
    test.skip(baseline.diagnostics.some(item => ["PYTHON_UNAVAILABLE", "PYTHON_VERSION"].includes(item.code)), "Python 3.10+ is unavailable");
  }
  expect(baseline.status).toBe("complete");
  const cacheDirectory = test.info().outputPath("cache");
  const server = await createLocalServer({ rootDir: project, dataDirectory: cacheDirectory, ai: { apiKey: "", model: "" } });
  try {
    const url = await server.listen(0);
    await page.goto(url);
    await expect(page.locator(".snapshot-state")).toContainText("分析完成");
    await expect(page.getByRole("heading", { level: 2, name: "main.py", exact: true })).toBeVisible();
    await page.getByRole("combobox", { name: "搜索文件或符号" }).fill("total");
    await page.getByRole("option", { name: /^total/ }).first().click();
    await expect(page.locator(".source-line.highlighted").first()).toContainText("def total");
    await page.getByRole("tab", { name: /^关系/ }).click();
    await page.getByRole("button", { name: /查看 submit 的调用证据/ }).click();
    await page.locator(".proof-row").first().click();
    await expect(page.locator(".source-line.highlighted")).toContainText("calculate_total(unit_price, quantity)");

    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    await page.locator(".graph-list-row").filter({ has: page.getByText("orders", { exact: true }) }).locator(".node-list-name").click();
    const module = page.getByRole("region", { name: "模块分析" });
    await expect(module).toContainText("3 个文件");
    await expect(module).toContainText("orders/service.py:9");
    await expect(page.locator(".graph-list-row").filter({ hasText: "pricing.py" })).toBeVisible();
    await module.getByRole("button", { name: "查看 submit 调用 total 的源码依据" }).click();
    await expect(page.locator(".source-line.highlighted")).toContainText("calculate_total");
    await page.keyboard.press("Escape");
    await expect(page.locator(".inspector")).toBeHidden();
    await module.getByRole("button", { name: "查看详情" }).click();
    await expect(module.getByRole("heading", { name: /^谁依赖它/ })).toBeVisible();
    await module.getByRole("button", { name: "查看与 项目根目录 关联的源码依据" }).click();
    await expect(page.locator(".source-line.highlighted")).toContainText("submit(12, 2)");
    await page.keyboard.press("Escape");
    await expect(page.locator(".inspector")).toBeHidden();
    await module.getByText("解释模块职责", { exact: true }).click();
    await expect(module.locator(".local-facts")).toContainText("submit");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  } finally {
    await server.app.close();
  }
});
