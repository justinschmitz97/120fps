import type { Framework } from "./index.js";

export const react: Framework = {
  id: "react",
  name: "React",
  packages: ["react"],
  mounts: /\b(createRoot|hydrateRoot)\s*\(|ReactDOM\.(render|hydrate)\(|\brender\(\s*</,
  layouts: [
    [/[\\/]layout\.[jt]sx?$/, /(^|[\\/])page\.[jt]sx?$/],
    [/[\\/](_app|_document|__root)\.[jt]sx?$/, /^(?!api[\\/]).*\.[jt]sx?$/],
    [/[\\/]root\.[jt]sx$/, /^(routes|pages)[\\/]/],
  ],
};
