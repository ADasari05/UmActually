export default defineBackground(() => {
  browser.sidePanel
    ?.setPanelBehavior?.({ openPanelOnActionClick: true })
    .catch((err: unknown) => {
      console.error('Failed to set side panel behavior:', err);
    });
});
