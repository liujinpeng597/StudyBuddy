export { openChannel } from "./core-channel.cjs";
export * from "./client";
export * from "./knowledge-modules";
export * from "./migrate";
export * from "./schema";
export * from "./vault-relations";
export { nativeRelations } from "./native-relations";

export const DB_PACKAGE_VERSION = 1;

export { digest, validPart, vaultIdentity, writeLocal, type LocalVault } from "./local-vault";
export * from "./trash";
export * from "./links";
export * from "./history";
export * from "./insert-note";
export * from "./sync-vault";
export * from "./remove-note";
export * from "./card-template";
