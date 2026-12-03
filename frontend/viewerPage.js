// Does this core show a page as a viewer (core v0.1.275: focus and viewer on menu pages)?
export function usesViewerPage(coreApi) {
  return coreApi.focusMode === true && typeof coreApi.registerMenuPage === 'function';
}
