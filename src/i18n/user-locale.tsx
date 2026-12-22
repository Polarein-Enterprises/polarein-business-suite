"use client";
/* 7.8 GP-13: the person's date, time and number choices for client components. Outside a provider nothing is chosen, so screens print as before. */
import { createContext, useContext, type ReactNode } from "react";
import type { UserLocale } from "@/lib/format";

const Context = createContext<UserLocale>({ language: "en" });
export const useUserLocale = () => useContext(Context);
export const UserLocaleProvider = ({ value, children }: { value: UserLocale; children: ReactNode }) => <Context value={value}>{children}</Context>;
