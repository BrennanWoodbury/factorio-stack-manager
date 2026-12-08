// Every test sees FSM's English text.
import './i18n';

/**
 * jsdom implements no layout engine, so scroll APIs are missing entirely. The log
 * viewer follows its tail with scrollTo; stub it rather than guarding in product
 * code for a browser gap that doesn't exist in browsers.
 */
if (!Element.prototype.scrollTo) {
  Element.prototype.scrollTo = () => {};
}

// Native modal dialogs trap focus and handle Escape in browsers. jsdom only supplies the element.
if (!HTMLDialogElement.prototype.showModal) {
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
}
