import path from "node:path";
import { test, expect } from "@playwright/test";
import { analyzeProject } from "../../packages/analyzer/dist/index.js";
import { createLocalServer } from "../../apps/local/dist/server.js";

const project = path.resolve(import.meta.dirname, "../../examples/python-order");

test("Python workbench opens the entry file and follows a call to its source evidence", async ({ page }) => {
  const baseline = analyzeProject({ rootDir: project });
  if (process.env.CODETRAIL_REQUIRE_PYTHON !== "1") {
    test.skip(baseline.diagnostics.some(item => ["PYTHON_UNAVAILABLE", "PYTHON_VERSION"].includes(item.code)), "Python 3.10+ is unavailable");
  }
  expect(baseline.status).toBe("complete");
  const cacheDirectory = test.info().outputPath("cache");
  const server = await createLocalServer({ rootDir: project, dataDirectory: cacheDirectory, ai: { apiKey: "", model: "" } });
  try {
    await page.goto(await server.listen(0));
    await expect(page.locator(".snapshot-state")).toContainText("分析完成");
    await expect(page.getByRole("heading", { level: 2, name: "main.py", exact: true })).toBeVisible();
    await page.getByRole("combobox", { name: "搜索文件或符号" }).fill("total");
    await page.getByRole("option", { name: /^total/ }).first().click();
    await expect(page.locator(".source-line.highlighted").first()).toContainText("def total");
    await page.getByRole("tab", { name: /^关系/ }).click();
    await page.getByRole("button", { name: /查看 submit 的调用证据/ }).click();
    await page.locator(".proof-row").first().click();
    await expect(page.locator(".source-line.highlighted")).toContainText("calculate_total(unit_price, quantity)");
  } finally {
    await server.app.close();
  }
});
