"use client";

import { createContext, useContext, type ReactNode } from "react";

const Theme = createContext<string | null>(null);

export function ThemeProvider({ children }: { children: ReactNode }) {
  return <Theme.Provider value="dark">{children}</Theme.Provider>;
}

export function useTheme(): string {
  const theme = useContext(Theme);
  if (!theme) throw new Error("useTheme needs a ThemeProvider");
  return theme;
}
