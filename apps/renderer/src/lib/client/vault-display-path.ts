import { createContext } from "react";

// Only for labels. File operations use the stable path stored in the database.
export const VaultDisplayPath = createContext((path: string) => path);
