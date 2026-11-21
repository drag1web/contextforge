function trustedFrame(event, window, approvedUrl) {
  if (!window || window.isDestroyed() || !event || event.sender !== window.webContents ||
      !event.senderFrame || event.senderFrame !== window.webContents.mainFrame || event.senderFrame.url !== approvedUrl) {
    throw new Error("desktop_ipc_denied");
  }
}
module.exports = { trustedFrame };
