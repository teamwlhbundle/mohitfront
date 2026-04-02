const fs = require("fs/promises");
const path = require("path");
const { chromium } = require("playwright");

const AMAZON_LOGIN_URL = "https://www.amazon.in/ap/signin";
const AMAZON_ORDERS_URL = "https://www.amazon.in/gp/your-account/order-history";

function sanitizeAccountName(accountName) {
  return String(accountName || "")
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, "_")
    .toLowerCase();
}

function sessionFilePath(sessionDir, accountName) {
  const safe = sanitizeAccountName(accountName);
  return path.join(sessionDir, `amazon_${safe}.json`);
}

async function ensureSessionDir(sessionDir) {
  await fs.mkdir(sessionDir, { recursive: true });
}

async function hasSession(sessionDir, accountName) {
  try {
    await fs.access(sessionFilePath(sessionDir, accountName));
    return true;
  } catch {
    return false;
  }
}

function createLogger(logger) {
  return typeof logger === "function" ? logger : () => {};
}

async function loginAmazon(accountName, options = {}) {
  const { sessionDir = path.join(__dirname, "..", "sessions"), logger } = options;
  const log = createLogger(logger);
  const safeAccount = sanitizeAccountName(accountName);

  if (!safeAccount) {
    throw new Error("Account name is required for Amazon login.");
  }

  await ensureSessionDir(sessionDir);
  log("Launching Amazon login browser...");

  const browser = await chromium.launch({
    headless: false,
    slowMo: 50,
  });

  const context = await browser.newContext();
  const page = await context.newPage();

  try {
    await page.goto(AMAZON_LOGIN_URL, { waitUntil: "domcontentloaded", timeout: 60000 });
    log("Amazon login page opened. Please complete email/password/OTP manually.");

    await page.waitForURL(
      (url) => !/ap\/signin|signin|auth\/sign-in|challenge/i.test(url.href),
      { timeout: 300000 }
    );
    await page.goto(AMAZON_ORDERS_URL, { waitUntil: "domcontentloaded", timeout: 60000 });
    await page.waitForLoadState("networkidle", { timeout: 45000 });

    const currentUrl = page.url();
    if (/signin|ap\/signin|challenge/i.test(currentUrl)) {
      throw new Error(
        "Amazon login is not complete. Please complete authentication and retry."
      );
    }

    const sessionPath = sessionFilePath(sessionDir, safeAccount);
    await context.storageState({ path: sessionPath });
    log(`Amazon session saved: ${path.basename(sessionPath)}`);
  } finally {
    await browser.close();
  }
}

async function withAmazonContext(accountName, options = {}) {
  const { sessionDir = path.join(__dirname, "..", "sessions"), logger } = options;
  const log = createLogger(logger);
  const safeAccount = sanitizeAccountName(accountName);
  const sessionPath = sessionFilePath(sessionDir, safeAccount);

  if (!(await hasSession(sessionDir, safeAccount))) {
    throw new Error("Amazon session file not found. Please login first.");
  }

  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ storageState: sessionPath });
  const page = await context.newPage();

  log("Opening Amazon order history...");
  await page.goto(AMAZON_ORDERS_URL, { waitUntil: "domcontentloaded", timeout: 60000 });
  await page.waitForLoadState("networkidle", { timeout: 45000 });

  const currentUrl = page.url();
  if (/signin|ap\/signin|challenge/i.test(currentUrl)) {
    await browser.close();
    throw new Error("Amazon session expired. Please login again.");
  }

  return { browser, page };
}

async function getAmazonOrders(accountName, options = {}) {
  const { logger } = options;
  const log = createLogger(logger);
  const { browser, page } = await withAmazonContext(accountName, options);

  try {
    await page.waitForSelector("div.order, .order-card, [data-order-id], .a-box-group", {
      timeout: 30000,
    });

    // Selector fallback strategy to handle Amazon layout changes.
    const orders = await page.evaluate(() => {
      const textOrEmpty = (element) =>
        element && element.textContent ? element.textContent.trim().replace(/\s+/g, " ") : "";

      const candidateCards = Array.from(
        document.querySelectorAll("div.order, .order-card, [data-order-id], .a-box-group")
      ).filter((el) => {
        const txt = (el.textContent || "").toLowerCase();
        return txt.includes("order") || txt.includes("delivered") || txt.includes("arriving");
      });

      const parsed = [];
      for (const card of candidateCards) {
        const title =
          textOrEmpty(
            card.querySelector(
              "a.a-link-normal.yohtmlc-product-title, a.a-link-normal[href*='/product/'], .a-fixed-left-grid-col .a-link-normal"
            )
          ) ||
          textOrEmpty(card.querySelector("img + div a")) ||
          textOrEmpty(card.querySelector("a"));

        const price =
          textOrEmpty(card.querySelector(".a-color-price")) ||
          textOrEmpty(
            Array.from(card.querySelectorAll("span")).find((s) =>
              /₹|rs\.?|inr/i.test(s.textContent || "")
            )
          );

        const dateSource =
          textOrEmpty(
            Array.from(card.querySelectorAll("span, div")).find((node) =>
              /ordered on|order placed|delivered on|arriving/i.test(node.textContent || "")
            )
          ) || "";

        const orderIdSource =
          textOrEmpty(
            Array.from(card.querySelectorAll("span, div, b")).find((node) =>
              /order #|order id/i.test(node.textContent || "")
            )
          ) || "";

        const dateMatch = dateSource.match(
          /(\d{1,2}\s+[a-zA-Z]+\s+\d{4}|[a-zA-Z]+\s+\d{1,2},\s*\d{4})/
        );
        const orderIdMatch = orderIdSource.match(
          /([0-9]{3}-[0-9]{7}-[0-9]{7}|[A-Z0-9-]{8,})/
        );

        if (title || price || dateMatch || orderIdMatch) {
          parsed.push({
            productTitle: title || "",
            price: price || "",
            orderDate: dateMatch ? dateMatch[1] : "",
            orderId: orderIdMatch ? orderIdMatch[1] : "",
          });
        }
      }

      const unique = [];
      const seen = new Set();
      for (const item of parsed) {
        const key = `${item.productTitle}|${item.price}|${item.orderDate}|${item.orderId}`;
        if (!seen.has(key)) {
          unique.push(item);
          seen.add(key);
        }
      }
      return unique;
    });

    log(`Amazon orders extracted: ${orders.length}`);
    return orders;
  } finally {
    await browser.close();
  }
}

module.exports = {
  loginAmazon,
  getAmazonOrders,
};
