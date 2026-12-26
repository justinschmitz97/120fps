import type { ReactNode } from "react";

export default function Badge({ children }: { children: ReactNode }) {
  return <strong>{children}</strong>;
}
