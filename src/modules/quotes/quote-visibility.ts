export const VISIBLE_QUOTE = {
  deletionRequestedAt: { $exists: false },
  isHiddenBySystem: { $ne: true },
  isHiddenByModerator: { $ne: true },
};
