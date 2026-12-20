// Opens the Folio PDF workspace in a tab. If one is already open, focus it instead.
// Uses runtime.getContexts, which needs no extra permissions.
const APP_URL = chrome.runtime.getURL("app.html");

chrome.action.onClicked.addListener(async () => {
  try {
    if (chrome.runtime.getContexts) {
      const contexts = await chrome.runtime.getContexts({ contextTypes: ["TAB"] });
      const open = contexts.find((c) => c.documentUrl && c.documentUrl.startsWith(APP_URL) && c.tabId >= 0);
      if (open) {
        await chrome.tabs.update(open.tabId, { active: true });
        if (open.windowId >= 0) await chrome.windows.update(open.windowId, { focused: true });
        return;
      }
    }
  } catch (e) {
    // Fall through and open a fresh tab.
  }
  await chrome.tabs.create({ url: APP_URL });
});
