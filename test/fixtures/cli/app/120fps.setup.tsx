import type { ReactNode } from "react";
import { Theme } from "./theme";

export default ({ children }: { children: ReactNode }) => <Theme.Provider value="dark">{children}</Theme.Provider>;
export const setup = () => {
  globalThis.fetch = async () => Response.json(["Ada", "Grace"]);
};
