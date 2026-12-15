export const VISIBLE_QUOTE = {
  isHiddenBySystem: { $ne: true },
  isHiddenByModerator: { $ne: true },
};
