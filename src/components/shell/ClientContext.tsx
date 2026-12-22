"use client";
import { createContext } from "react";

/** 7.6 AC-14: true inside the client shell (the signed-in person is a client). The editor then opens the client's own copy of a page. */
export const ClientShellContext = createContext(false);
