"use client";

/* Directory: people and pages for mention chips, provided by the Editor. */
import { createContext } from "react";
import type { EditorDirectory } from "@/server/editor-actions";

export const DirectoryContext = createContext<EditorDirectory | null>(null);
