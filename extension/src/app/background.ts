import { LOST, SHOT, type Picked, type Shot } from "./messages.ts";

async function capture(tab: chrome.tabs.Tab) {
  const image = await chrome.tabs.captureVisibleTab(tab.windowId, { format: "png" });
  try {
    // The page is photographed before anything is drawn over it.
    await chrome.scripting.executeScript({ target: { tabId: tab.id! }, files: ["select.js"] });
    await chrome.tabs.sendMessage(tab.id!, { type: "choose", image });
  } catch {
    // Browser pages and the PDF viewer refuse scripts, so choose in our own page.
    await open({ image, near: null, about: "" }, tab);
  }
}

async function open(shot: Shot, tab: chrome.tabs.Tab) {
  // Session storage stays in memory; the page removes the picture at once.
  const key = SHOT + crypto.randomUUID();
  const show = (hash: string) => chrome.tabs.create({ url: `app.html#${hash}`, index: tab.index + 1, openerTabId: tab.id });
  const put = () => chrome.storage.session.set({ [key]: shot });
  try {
    // A page closed before it took its picture leaves it behind, which may fill the storage.
    await put().catch(() => chrome.storage.session.clear().then(put));
  } catch {
    await show(LOST);
    return;
  }
  await show(key).catch(() => chrome.storage.session.remove(key));
}

chrome.action.onClicked.addListener((tab) => {
  if (tab.id !== undefined) void capture(tab).catch(() => chrome.tabs.create({ url: "app.html" }));
});

chrome.runtime.onMessage.addListener((message: Picked, sender) => {
  if (!sender.tab) return;
  if (message.type === "picked") void open(message.shot, sender.tab);
  // The photograph shows the tab in front, which may be another one by now.
  if (message.type === "again" && sender.tab.active) void capture(sender.tab).catch(() => {});
});
