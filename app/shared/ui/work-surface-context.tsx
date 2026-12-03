"use client";
import { createContext, useContext } from "react";
export const WorkFormContext = createContext(false);
export type WorkFieldLayout = "adaptive" | "stacked";
export const WorkFieldLayoutContext = createContext<WorkFieldLayout>("adaptive");
export const WorkSurfaceContext = createContext("workspace");
export const useWorkForm = () => useContext(WorkFormContext);
