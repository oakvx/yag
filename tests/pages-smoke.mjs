import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { chromium, expect } from "@playwright/test";

const basePath = (process.env.PAGES_BASE_PATH ?? "/yag").replace(/\/$/, "");
const site = new URL(`${basePath}/`, "https://pages.example");
const document = await readFile(new URL("../dist/index.html", import.meta.url));

test("the Pages build keeps navigation, reloads and shared links under its mount path", async () => {
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE });
  try {
    const context = await browser.newContext({ reducedMotion: "reduce" });
    await context.addInitScript(() => sessionStorage.setItem("yag-xmb-boot-seen", "1"));
    // A static host serves the entry document only at its real path.
    await context.route("**/*", route => route.request().url().startsWith(site.href)
      && new URL(route.request().url()).pathname === site.pathname
      ? route.fulfill({ contentType: "text/html", body: document })
      : route.fulfill({ status: 404 }));

    const page = await context.newPage();
    await page.goto(site.href);
    const console = page.locator(".console-environment");
    await expect(console).toHaveAttribute("data-surface", "menu");
    await page.keyboard.press("Control+k");
    await page.getByRole("textbox", { name: "Search destinations" }).fill("native  ARCHITECTURE");
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(new URL("#/architecture", site).href);
    await expect(console).toHaveAttribute("data-surface", "app");
    await page.reload();
    await expect(console).toHaveAttribute("data-surface", "app");
    await page.goBack();
    await expect(console).toHaveAttribute("data-surface", "menu");
    await page.goForward();
    await expect(console).toHaveAttribute("data-surface", "app");
    await page.keyboard.press("Escape");
    await expect(console).toHaveAttribute("data-surface", "menu");

    const newTab = await context.newPage();
    await newTab.goto(new URL("#/deploy?view=configuration", site).href);
    const configuration = newTab.getByRole("region", { name: "Configuration", exact: true });
    await expect(configuration).toBeVisible();
    await newTab.goto(new URL("#//deploy?view=configuration", site).href);
    await newTab.reload();
    await expect(configuration).toBeVisible();

    await page.goto(new URL("?workspace=1", site).href);
    const link = page.getByRole("link", { name: "Explore the gateway", exact: true });
    const target = new URL(await link.getAttribute("href"), page.url());
    await newTab.goto(target.href);
    await expect(newTab).toHaveURL(new URL("#/architecture", site).href);
    await expect(newTab.locator(".console-environment")).toHaveAttribute("data-surface", "app");
  } finally {
    await browser.close();
  }
});
