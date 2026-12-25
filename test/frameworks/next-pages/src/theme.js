import { createContext, useContext } from "react";

const Theme = createContext(null);

export function ThemeProvider({ children }) {
  return <Theme.Provider value="dark">{children}</Theme.Provider>;
}

export function useTheme() {
  const theme = useContext(Theme);
  if (!theme) throw new Error("useTheme needs a ThemeProvider");
  return theme;
}
