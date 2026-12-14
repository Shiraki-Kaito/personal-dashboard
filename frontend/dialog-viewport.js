// キーボードで縮む表示領域へ合わせる。ピンチ拡大はブラウザーに任せる。
export function dialogViewport(viewport) {
  if (
    !viewport ||
    viewport.scale !== 1 ||
    !Number.isFinite(viewport.height) ||
    viewport.height <= 0 ||
    !Number.isFinite(viewport.offsetTop) ||
    viewport.offsetTop < 0
  )
    return null;
  return { height: viewport.height, top: viewport.offsetTop };
}
export function installDialogViewport(window) {
  const viewport = window.visualViewport;
  if (!viewport) return;
  const update = () => {
    const bounds = dialogViewport(viewport),
      style = window.document.documentElement.style;
    if (bounds) {
      style.setProperty("--dialog-visible-height", `${bounds.height}px`);
      style.setProperty("--dialog-viewport-top", `${bounds.top}px`);
    } else {
      style.removeProperty("--dialog-visible-height");
      style.removeProperty("--dialog-viewport-top");
    }
  };
  viewport.addEventListener("resize", update);
  viewport.addEventListener("scroll", update);
  update();
}
