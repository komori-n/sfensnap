import { LOST, SHOT, type Picked, type Shot } from "./messages.ts";

async function choose(tab: chrome.tabs.Tab) {
  // Our own page would only open itself again and again.
  if ((await chrome.runtime.getContexts({ contextTypes: ["TAB"], tabIds: [tab.id!] })).length) return;
  const target = { tabId: tab.id! };
  try {
    // A page that never finishes loading would otherwise wait for ever.
    await chrome.scripting.executeScript({ target, files: ["select.js"], injectImmediately: true });
    const [{ result }] = await chrome.scripting.executeScript({ target, func: () => !!window.sfensnapStop, injectImmediately: true });
    if (result) return;
  } catch {
    // Browser pages refuse scripts, so choose in our own page.
  }
  await open({ image: await photograph(tab), near: null, about: "" }, tab);
}

async function photograph(tab: chrome.tabs.Tab): Promise<string> {
  const take = () => chrome.tabs.captureVisibleTab(tab.windowId, { format: "png" });
  // Chrome allows two photographs a second.
  return take().catch(() => new Promise((resolve) => setTimeout(resolve, 1000)).then(take));
}

/** Opens our page beside the tab. */
async function show(hash: string, tab: chrome.tabs.Tab) {
  const url = `app.html${hash}`;
  await chrome.tabs
    .create({ url, windowId: tab.windowId, index: tab.index + 1, openerTabId: tab.id })
    // The tab may have moved or closed since.
    .catch(() => chrome.tabs.create({ url }));
}

async function open(shot: Shot, tab: chrome.tabs.Tab) {
  // Session storage stays in memory; the page removes the picture at once.
  const key = SHOT + crypto.randomUUID();
  const put = () => chrome.storage.session.set({ [key]: shot });
  try {
    // A page closed before it took its picture leaves it behind, which may fill the storage.
    await put().catch(() => chrome.storage.session.clear().then(put));
  } catch {
    return show(`#${LOST}`, tab);
  }
  await show(`#${key}`, tab).catch(() => chrome.storage.session.remove(key));
}

chrome.action.onClicked.addListener((tab) => {
  if (tab.id !== undefined) void choose(tab).catch(() => show("", tab));
});

chrome.runtime.onMessage.addListener((message: Picked, { tab }, reply: (image: string | null) => void) => {
  if (!tab) return;
  if (message.type === "picked") {
    void open(message.shot, tab);
    return;
  }
  // The photograph shows the tab in front, which may be another one by now.
  const image = tab.active ? photograph(tab) : Promise.reject();
  image.then(reply, () => {
    reply(null);
    void show(`#${LOST}`, tab);
  });
  // The reply comes later.
  return true;
});
