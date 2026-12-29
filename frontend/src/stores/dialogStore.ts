import { create } from 'zustand';

/** Open modal dialogs, in opening order: the last is the top-most. A modal
 * makes the rest of the page inert, so what must stay usable above it has
 * to render inside it. */
export const useDialogStore = create<{ open: HTMLDialogElement[] }>()(() => ({ open: [] }));
