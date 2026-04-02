const fs = require("fs/promises");
const path = require("path");
const { chromium } = require("playwright");

const FLIPKART_LOGIN_URL = "https://www.flipkart.com/account/login";
const FLIPKART_ORDERS_URL = "https://www.flipkart.com/orders";

function sanitizeAccountName(accountName) {
  return String(accountName || "")
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, "_")
    .toLowerCase();
}

function buildSessionPath(sessionDir, accountName) {
  return path.join(sessionDir, `flipkart_${sanitizeAccountName(accountName)}.json`);
}

async function ensureSessionDir(sessionDir) {
  await fs.mkdir(sessionDir, { recursive: true });
}

async function loginFlipkart(accountName, options = {}) {
  const sessionDir = options.sessionDir || path.join(process.cwd(), "sessions");
  const logger = options.logger || (() => {});
  const safeAccount = sanitizeAccountName(accountName);
  const sessionPath = buildSessionPath(sessionDir, safeAccount);

  if (!safeAccount) {
    throw new Error("Account name is required for Flipkart login.");
  }

  await ensureSessionDir(sessionDir);
  logger(`Opening Flipkart login page for account: ${safeAccount}`);

  const browser = await chromium.launch({
    headless: false,
    slowMo: 50,
  });
  const context = await browser.newContext();
  const page = await context.newPage();

  try {
    await page.goto(FLIPKART_LOGIN_URL, { waitUntil: "domcontentloaded", timeout: 60000 });
    logger("Please complete Flipkart login manually (including OTP if prompted).");
    await page.waitForURL("**/orders**", { timeout: 0 });
    await context.storageState({ path: sessionPath });
    logger(`Flipkart session saved: ${sessionPath}`);
  } catch (error) {
    logger(`Flipkart login failed: ${error.message}`);
    throw new Error(
      "Unable to save Flipkart session. Make sure you completed manual login and reached a logged-in page."
    );
  } finally {
    await browser.close();
  }
}

async function getFlipkartOrders(accountName, options = {}) {
  const sessionDir = options.sessionDir || path.join(process.cwd(), "sessions");
  const logger = options.logger || (() => {});
  const safeAccount = sanitizeAccountName(accountName);
  const sessionPath = buildSessionPath(sessionDir, safeAccount);

  if (!safeAccount) {
    throw new Error("Account name is required for Flipkart scraping.");
  }

  try {
    await fs.access(sessionPath);
  } catch {
    throw new Error("No Flipkart session found. Please login again.");
  }

  logger(`Using Flipkart session file: ${sessionPath}`);
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ storageState: sessionPath });
  const page = await context.newPage();

  try {
    await page.goto(FLIPKART_ORDERS_URL, { waitUntil: "domcontentloaded", timeout: 60000 });
    await page.waitForTimeout(3000);

    const loginVisible = await page.locator("input[type='text']").first().isVisible().catch(() => false);
    if (loginVisible && page.url().includes("login")) {
      throw new Error("Flipkart session expired. Please login again.");
    }

    await page.evaluate(async () => {
      let totalHeight = 0;
      const distance = 1200;
      for (let i = 0; i < 5; i += 1) {
        window.scrollBy(0, distance);
        totalHeight += distance;
        await new Promise((resolve) => setTimeout(resolve, 700));
      }
      window.scrollTo(0, 0);
      return totalHeight;
    });

    const orders = await page.$$eval("div._1AtVbE", (rows) => {
      const collected = [];

      for (const row of rows) {
        const title =
          row.querySelector("a._2Kn22P.gBNbID")?.textContent?.trim() ||
          row.querySelector("a._2Kn22P")?.textContent?.trim() ||
          row.querySelector("div.col.col-7-12")?.textContent?.split("\n")?.[0]?.trim() ||
          "";

        const price =
          row.querySelector("div._1Y9Lgu")?.textContent?.trim() ||
          row.querySelector("div._3LxTgx")?.textContent?.trim() ||
          "";

        const detailsText = row.textContent || "";
        const dateMatch = detailsText.match(/(Ordered on|Order placed on)\s*([A-Za-z]{3,9}\s+\d{1,2},?\s+\d{4})/i);
        const idMatch = detailsText.match(/Order ID[:\s]+([A-Z0-9]+)/i);

        if (title) {
          collected.push({
            productTitle: title,
            price,
            orderDate: dateMatch ? dateMatch[2] : "",
            orderId: idMatch ? idMatch[1] : "",
          });
        }
      }

      return collected;
    });

    const uniqueMap = new Map();
    for (const item of orders) {
      const key = `${item.productTitle}|${item.price}|${item.orderDate}|${item.orderId}`;
      if (!uniqueMap.has(key)) uniqueMap.set(key, item);
    }

    const uniqueOrders = Array.from(uniqueMap.values());
    logger(`Flipkart orders scraped: ${uniqueOrders.length}`);
    return uniqueOrders;
  } catch (error) {
    logger(`Flipkart scraping failed: ${error.message}`);
    throw error;
  } finally {
    await browser.close();
  }
}

module.exports = {
  loginFlipkart,
  getFlipkartOrders,
};
