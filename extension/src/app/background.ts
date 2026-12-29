import { SHOT, type Picked, type Shot } from "./messages.ts";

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
  await chrome.storage.session.set({ [SHOT]: shot });
  await chrome.tabs.create({ url: `app.html#${SHOT}`, index: tab.index + 1, openerTabId: tab.id });
}

chrome.action.onClicked.addListener((tab) => {
  if (tab.id !== undefined) void capture(tab).catch(() => chrome.tabs.create({ url: "app.html" }));
});

chrome.runtime.onMessage.addListener((message: Picked, sender) => {
  if (!sender.tab) return;
  if (message.type === "picked") void open(message.shot, sender.tab);
  if (message.type === "again") void capture(sender.tab);
});
