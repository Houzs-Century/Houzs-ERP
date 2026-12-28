/** What the caller of a save gets once the "set aside for postage" dialog was read. A notify with only this text is
 *  not shown again. In a file of its own: the first load of the app needs these texts, not the dialog. */
export const POSTAGE_HELD_TOLD = 'The goods are set aside for postage.';

/** Shown the usual way when that dialog could not be loaded. */
export const POSTAGE_HELD_NO_DIALOG = 'These goods are set aside for postage, so nothing was saved. Try again when the postage DO is confirmed or cancelled.';
