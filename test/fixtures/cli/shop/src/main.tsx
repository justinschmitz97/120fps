import { createRoot } from "react-dom/client";
import { Currency } from "./currency";

createRoot(document.getElementById("root")!).render(
  <Currency.Provider value="EUR">
    <div />
  </Currency.Provider>,
);
