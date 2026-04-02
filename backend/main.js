// backend safe
const { app, BrowserWindow, dialog, ipcMain } = require("electron");
const fs = require("fs/promises");
const path = require("path");

const { loginAmazon, getAmazonOrders } = require("./scraper/amazon");
const { loginFlipkart, getFlipkartOrders } = require("./scraper/flipkart");

const isPackaged = app.isPackaged;
const storageRoot = isPackaged ? app.getPath("userData") : path.join(__dirname, "..");
const sessionsDir = path.join(storageRoot, "sessions");
const dataDir = path.join(storageRoot, "data");
const ordersFile = path.join(dataDir, "orders.json");

function sanitizeAccountName(accountName) {
  return String(accountName || "")
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, "_")
    .toLowerCase();
}

function sessionFilePath(platform, accountName) {
  const safe = sanitizeAccountName(accountName);
  return path.join(sessionsDir, `${platform}_${safe}.json`);
}

async function ensureRuntimeDirectories() {
  await fs.mkdir(sessionsDir, { recursive: true });
  await fs.mkdir(dataDir, { recursive: true });
  try {
    await fs.access(ordersFile);
  } catch {
    await fs.writeFile(
      ordersFile,
      JSON.stringify({ updatedAt: null, orders: [] }, null, 2),
      "utf-8"
    );
  }
}

async function readOrdersStore() {
  await ensureRuntimeDirectories();
  try {
    const raw = await fs.readFile(ordersFile, "utf-8");
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed.orders)) {
      return { updatedAt: null, orders: [] };
    }
    return parsed;
  } catch {
    return { updatedAt: null, orders: [] };
  }
}

async function writeOrdersStore(store) {
  await fs.writeFile(ordersFile, JSON.stringify(store, null, 2), "utf-8");
}

async function upsertOrders(platform, accountName, orders) {
  const safeAccount = sanitizeAccountName(accountName);
  const store = await readOrdersStore();

  const remaining = store.orders.filter(
    (item) =>
      !(
        item.platform === platform &&
        sanitizeAccountName(item.accountName) === safeAccount
      )
  );

  const normalized = orders.map((item) => ({
    platform,
    accountName: safeAccount,
    productTitle: item.productTitle || "",
    price: item.price || "",
    orderDate: item.orderDate || "",
    orderId: item.orderId || "",
  }));

  const updatedStore = {
    updatedAt: new Date().toISOString(),
    orders: [...remaining, ...normalized],
  };

  await writeOrdersStore(updatedStore);
  return normalized;
}

async function listAccounts() {
  await ensureRuntimeDirectories();
  const files = await fs.readdir(sessionsDir);
  const index = new Map();

  for (const fileName of files) {
    const match = fileName.match(/^(amazon|flipkart)_(.+)\.json$/i);
    if (!match) continue;
    const platform = match[1].toLowerCase();
    const accountName = match[2].toLowerCase();
    if (!index.has(accountName)) {
      index.set(accountName, {
        accountName,
        amazon: false,
        flipkart: false,
      });
    }
    index.get(accountName)[platform] = true;
  }

  return Array.from(index.values()).sort((a, b) =>
    a.accountName.localeCompare(b.accountName)
  );
}

async function hasSession(platform, accountName) {
  try {
    await fs.access(sessionFilePath(platform, accountName));
    return true;
  } catch {
    return false;
  }
}

async function fetchOrdersForAccount(accountName) {
  const safeAccount = sanitizeAccountName(accountName);
  if (!safeAccount) {
    throw new Error("Please provide a valid account name.");
  }

  const logs = [];
  const logger = (message) => logs.push(message);
  const platformResults = [];
  const errors = [];

  const amazonSessionExists = await hasSession("amazon", safeAccount);
  const flipkartSessionExists = await hasSession("flipkart", safeAccount);

  if (!amazonSessionExists && !flipkartSessionExists) {
    throw new Error(
      "No saved session found for this account. Please login first."
    );
  }

  if (amazonSessionExists) {
    try {
      const amazonOrders = await getAmazonOrders(safeAccount, {
        sessionDir: sessionsDir,
        logger,
      });
      const saved = await upsertOrders("amazon", safeAccount, amazonOrders);
      platformResults.push({
        platform: "amazon",
        count: saved.length,
      });
    } catch (error) {
      errors.push(`Amazon: ${error.message}`);
    }
  }

  if (flipkartSessionExists) {
    try {
      const flipkartOrders = await getFlipkartOrders(safeAccount, {
        sessionDir: sessionsDir,
        logger,
      });
      const saved = await upsertOrders("flipkart", safeAccount, flipkartOrders);
      platformResults.push({
        platform: "flipkart",
        count: saved.length,
      });
    } catch (error) {
      errors.push(`Flipkart: ${error.message}`);
    }
  }

  const store = await readOrdersStore();
  const orders = store.orders.filter(
    (item) => sanitizeAccountName(item.accountName) === safeAccount
  );

  return {
    success: orders.length > 0 || platformResults.length > 0,
    accountName: safeAccount,
    logs,
    errors,
    platformResults,
    orders,
  };
}

function createWindow() {
  const window = new BrowserWindow({
    width: 1200,
    height: 800,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  window.loadFile(path.join(__dirname, "..", "frontend", "index.html"));
}

app.whenReady().then(async () => {
  await ensureRuntimeDirectories();
  createWindow();

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

ipcMain.handle("accounts:list", async () => {
  return listAccounts();
});

ipcMain.handle("orders:get-saved", async (_event, accountName) => {
  const store = await readOrdersStore();
  if (!accountName) return store.orders;
  const safeAccount = sanitizeAccountName(accountName);
  return store.orders.filter(
    (item) => sanitizeAccountName(item.accountName) === safeAccount
  );
});

ipcMain.handle("amazon:login", async (_event, accountName) => {
  const safeAccount = sanitizeAccountName(accountName);
  const logs = [];
  const logger = (message) => logs.push(message);

  if (!safeAccount) {
    return { success: false, logs, error: "Account name is required." };
  }

  try {
    await loginAmazon(safeAccount, { sessionDir: sessionsDir, logger });
    return {
      success: true,
      logs,
      message: "Amazon session saved successfully.",
      accounts: await listAccounts(),
    };
  } catch (error) {
    return {
      success: false,
      logs,
      error: error.message,
    };
  }
});

ipcMain.handle("flipkart:login", async (_event, accountName) => {
  const safeAccount = sanitizeAccountName(accountName);
  const logs = [];
  const logger = (message) => logs.push(message);

  if (!safeAccount) {
    return { success: false, logs, error: "Account name is required." };
  }

  try {
    await loginFlipkart(safeAccount, { sessionDir: sessionsDir, logger });
    return {
      success: true,
      logs,
      message: "Flipkart session saved successfully.",
      accounts: await listAccounts(),
    };
  } catch (error) {
    return {
      success: false,
      logs,
      error: error.message,
    };
  }
});

ipcMain.handle("orders:fetch", async (_event, accountName) => {
  try {
    return await fetchOrdersForAccount(accountName);
  } catch (error) {
    return {
      success: false,
      accountName,
      logs: [],
      errors: [error.message],
      platformResults: [],
      orders: [],
    };
  }
});

ipcMain.handle("orders:export-json", async (_event, payload) => {
  const { accountName, orders } = payload || {};
  if (!Array.isArray(orders) || orders.length === 0) {
    return { success: false, error: "No orders available to export." };
  }

  const result = await dialog.showSaveDialog({
    title: "Export Orders to JSON",
    defaultPath: `orders-${sanitizeAccountName(accountName || "account")}.json`,
    filters: [{ name: "JSON Files", extensions: ["json"] }],
  });

  if (result.canceled || !result.filePath) {
    return { success: false, cancelled: true };
  }

  await fs.writeFile(result.filePath, JSON.stringify(orders, null, 2), "utf-8");
  return { success: true, filePath: result.filePath };
});
