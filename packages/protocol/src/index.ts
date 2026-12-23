export * from "./manifest.js";
export * as wire from "./wire.js";
// Namespaced rather than flattened: `seal`, `open` and `roomId` are generic
// enough names that an unqualified import would read ambiguously at exactly the
// call sites most worth being able to audit at a glance.
export * as e2e from "./crypto.js";
export { SecureChannel, envelopeHeader, type ChannelRole } from "./channel.js";
// Shared by the app (local banner) and the daemon (remote push), so one
// finished turn reads identically however it reached the phone.
export {
  summarise,
  noticeTitle,
  noticeBody,
  endsTurn,
  HANDOFF_BODY,
  type NoticeKind,
  type NoticeOrigin,
} from "./notice.js";
// Both sides parse payloads from agents they do not control.
export { asRecord, asString } from "./record.js";
export { plainText } from "./plain.js";
// One rule for "a background job's folder", so the daemon's split and the
// app's "Autopilot chats" heading always agree.
export { isScratchPath, isWhatsAppJobTitle } from "./scratch.js";
// Teams Autopilot's sessions by title, listed apart on the phone.
export { AUTOPILOT_TEMPLATE_PREFIX, isAutopilotTaskTitle } from "./autopilotTitle.js";
