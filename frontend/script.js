"use strict";

const accountInput = document.getElementById("accountInput");
const accountSelect = document.getElementById("accountSelect");
const amazonLoginBtn = document.getElementById("amazonLoginBtn");
const flipkartLoginBtn = document.getElementById("flipkartLoginBtn");
const fetchOrdersBtn = document.getElementById("fetchOrdersBtn");
const exportBtn = document.getElementById("exportBtn");
const refreshAccountsBtn = document.getElementById("refreshAccountsBtn");
const loadingIndicator = document.getElementById("loadingIndicator");
const summaryText = document.getElementById("summaryText");
const ordersTableBody = document.getElementById("ordersTableBody");
const logPanel = document.getElementById("logPanel");

let currentOrders = [];

function sanitizeAccountName(input) {
  return String(input || "")
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, "_")
    .toLowerCase();
}

function appendLog(message, level = "info") {
  const now = new Date().toLocaleTimeString();
  const prefix = level === "error" ? "ERROR" : "INFO";
  logPanel.textContent = `[${now}] [${prefix}] ${message}\n${logPanel.textContent}`;
}

function setLoading(isLoading, message = "Loading...") {
  loadingIndicator.classList.toggle("hidden", !isLoading);
  loadingIndicator.textContent = message;
  const buttons = [amazonLoginBtn, flipkartLoginBtn, fetchOrdersBtn, exportBtn];
  for (const button of buttons) button.disabled = isLoading;
}

function setSummary(message) {
  summaryText.textContent = message;
}

function resolveAccountName() {
  const inputName = sanitizeAccountName(accountInput.value);
  if (inputName) return inputName;
  return sanitizeAccountName(accountSelect.value);
}

function accountLabel(account) {
  const platforms = [];
  if (account.amazon) platforms.push("Amazon");
  if (account.flipkart) platforms.push("Flipkart");
  return `${account.accountName} (${platforms.join(" + ") || "No session"})`;
}

function renderAccounts(accounts) {
  const selected = accountSelect.value;
  accountSelect.innerHTML = '<option value="">-- Choose account --</option>';
  for (const account of accounts || []) {
    const option = document.createElement("option");
    option.value = account.accountName;
    option.textContent = accountLabel(account);
    accountSelect.appendChild(option);
  }
  if (selected) {
    accountSelect.value = selected;
  }
}

function renderOrders(orders) {
  currentOrders = Array.isArray(orders) ? orders : [];
  exportBtn.disabled = currentOrders.length === 0;
  ordersTableBody.innerHTML = "";

  if (currentOrders.length === 0) {
    ordersTableBody.innerHTML =
      '<tr><td colspan="6" class="empty-row">No orders available.</td></tr>';
    return;
  }

  for (const order of currentOrders) {
    const row = document.createElement("tr");
    const cells = [
      order.platform || "-",
      order.accountName || "-",
      order.productTitle || "-",
      order.price || "-",
      order.orderDate || "-",
      order.orderId || "-",
    ];
    for (const value of cells) {
      const td = document.createElement("td");
      td.textContent = value;
      row.appendChild(td);
    }
    ordersTableBody.appendChild(row);
  }
}

async function refreshAccounts() {
  const accounts = await window.orderApp.listAccounts();
  renderAccounts(accounts);
}

async function loadSavedOrders() {
  const accountName = resolveAccountName();
  if (!accountName) {
    renderOrders([]);
    return;
  }
  const orders = await window.orderApp.getSavedOrders(accountName);
  renderOrders(orders);
}

async function handleLogin(platform) {
  const accountName = sanitizeAccountName(accountInput.value);
  if (!accountName) {
    setSummary("Account name required before login.");
    appendLog("Login blocked: account name missing.", "error");
    return;
  }

  setLoading(true, `Opening ${platform} login...`);
  setSummary(`${platform} login in progress. Browser window mein OTP manually enter karo.`);
  appendLog(`Starting ${platform} login for account: ${accountName}`);

  try {
    const result =
      platform === "amazon"
        ? await window.orderApp.loginAmazon(accountName)
        : await window.orderApp.loginFlipkart(accountName);

    for (const line of result.logs || []) appendLog(line);

    if (!result.success) {
      setSummary(result.error || `${platform} login failed.`);
      appendLog(`${platform} login failed: ${result.error || "Unknown error"}`, "error");
      return;
    }

    setSummary(result.message || `${platform} login completed.`);
    appendLog(result.message || `${platform} session saved.`);
    await refreshAccounts();
    accountSelect.value = accountName;
    await loadSavedOrders();
  } catch (error) {
    setSummary(`Unexpected error: ${error.message}`);
    appendLog(error.message, "error");
  } finally {
    setLoading(false);
  }
}

async function handleFetchOrders() {
  const accountName = resolveAccountName();
  if (!accountName) {
    setSummary("Please choose or enter an account first.");
    appendLog("Fetch blocked: account not selected.", "error");
    return;
  }

  setLoading(true, "Fetching orders...");
  setSummary("Saved session se orders fetch ho rahe hain...");
  appendLog(`Fetching orders for account: ${accountName}`);

  try {
    const result = await window.orderApp.fetchOrders(accountName);
    for (const line of result.logs || []) appendLog(line);
    for (const line of result.errors || []) appendLog(line, "error");

    if (!result.success) {
      setSummary((result.errors && result.errors[0]) || "Order fetch failed.");
      renderOrders([]);
      return;
    }

    renderOrders(result.orders || []);
    const summary = (result.platformResults || [])
      .map((item) => `${item.platform}: ${item.count}`)
      .join(", ");
    setSummary(`Orders fetched successfully (${summary || "no platform summary"}).`);
    appendLog("Orders saved to data/orders.json");
  } catch (error) {
    setSummary(`Fetch error: ${error.message}`);
    appendLog(error.message, "error");
  } finally {
    setLoading(false);
  }
}

async function handleExport() {
  if (currentOrders.length === 0) {
    setSummary("No orders available for export.");
    return;
  }

  const accountName = resolveAccountName();
  setLoading(true, "Preparing JSON export...");
  appendLog(`Export request started for ${currentOrders.length} orders.`);

  try {
    const result = await window.orderApp.exportOrders({
      accountName,
      orders: currentOrders,
    });

    if (result.cancelled) {
      setSummary("Export cancelled.");
      appendLog("Export cancelled by user.");
      return;
    }
    if (!result.success) {
      setSummary(result.error || "Export failed.");
      appendLog(result.error || "Export failed.", "error");
      return;
    }

    setSummary(`Export successful: ${result.filePath}`);
    appendLog(`Orders exported to ${result.filePath}`);
  } catch (error) {
    setSummary(`Export error: ${error.message}`);
    appendLog(error.message, "error");
  } finally {
    setLoading(false);
  }
}

function wireEvents() {
  amazonLoginBtn.addEventListener("click", () => handleLogin("amazon"));
  flipkartLoginBtn.addEventListener("click", () => handleLogin("flipkart"));
  fetchOrdersBtn.addEventListener("click", handleFetchOrders);
  exportBtn.addEventListener("click", handleExport);
  refreshAccountsBtn.addEventListener("click", async () => {
    await refreshAccounts();
    setSummary("Account list refreshed.");
  });
  accountSelect.addEventListener("change", loadSavedOrders);
}

async function init() {
  wireEvents();
  await refreshAccounts();
  await loadSavedOrders();
  setSummary("Ready. Account name enter karo aur login start karo.");
  appendLog("App initialized.");
}

init().catch((error) => {
  setSummary(`Initialization failed: ${error.message}`);
  appendLog(`Initialization failed: ${error.message}`, "error");
});
