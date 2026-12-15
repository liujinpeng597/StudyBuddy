"use client";

import { createContext } from "react";
import type { getLatestJob } from "@/lib/server/imports";

export type LatestJob = Awaited<ReturnType<typeof getLatestJob>>;
export const LatestJobContext = createContext<LatestJob>(null);
