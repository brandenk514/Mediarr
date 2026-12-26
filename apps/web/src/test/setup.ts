import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach } from 'vitest';
// Sets up translations as the app does, so a plain render() shows the English text.
import { setLanguage } from '../lib/i18n';

afterEach(async () => {
  cleanup();
  await setLanguage('en');
});

// jsdom knows <dialog> but not how to open one as a modal. Focus and the
// keyboard are Dialog's own work; only the top layer is missing here.
HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
  this.open = true;
};
HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
  this.open = false;
};
