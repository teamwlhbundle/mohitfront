const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("orderApp", {
  listAccounts: () => ipcRenderer.invoke("accounts:list"),
  loginAmazon: (accountName) => ipcRenderer.invoke("amazon:login", accountName),
  loginFlipkart: (accountName) =>
    ipcRenderer.invoke("flipkart:login", accountName),
  fetchOrders: (accountName) => ipcRenderer.invoke("orders:fetch", accountName),
  getSavedOrders: (accountName) =>
    ipcRenderer.invoke("orders:get-saved", accountName),
  exportOrders: (payload) => ipcRenderer.invoke("orders:export-json", payload),
});
