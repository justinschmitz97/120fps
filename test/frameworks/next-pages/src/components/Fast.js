import { useRouter } from "next/router";
import { useTheme } from "@/theme";

export default function Fast() {
  return <a href={useRouter().pathname}>{useTheme()}</a>;
}
