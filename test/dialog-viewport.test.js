import test from "node:test";
import assert from "node:assert/strict";
import {
  dialogViewport,
  installDialogViewport,
} from "../frontend/dialog-viewport.js";
test("キーボードによる表示領域の縮小と位置移動を反映する", () => {
  const handlers = {},
    values = new Map();
  const viewport = {
    height: 800,
    offsetTop: 0,
    scale: 1,
    addEventListener: (name, handler) => (handlers[name] = handler),
  };
  installDialogViewport({
    visualViewport: viewport,
    document: {
      documentElement: {
        style: {
          setProperty: (k, v) => values.set(k, v),
          removeProperty: (k) => values.delete(k),
        },
      },
    },
  });
  assert.equal(values.get("--dialog-visible-height"), "800px");
  viewport.height = 320;
  viewport.offsetTop = 40;
  handlers.resize();
  assert.equal(values.get("--dialog-visible-height"), "320px");
  assert.equal(values.get("--dialog-viewport-top"), "40px");
  viewport.scale = 2;
  handlers.scroll();
  assert.equal(values.size, 0);
});
test("非対応端末・不正サイズ・ピンチ拡大はCSSの標準動作に戻す", () => {
  for (const value of [
    null,
    { height: 0, offsetTop: 0, scale: 1 },
    { height: 300, offsetTop: -1, scale: 1 },
    { height: 300, offsetTop: 0, scale: 2 },
  ])
    assert.equal(dialogViewport(value), null);
  assert.doesNotThrow(() => installDialogViewport({}));
});
