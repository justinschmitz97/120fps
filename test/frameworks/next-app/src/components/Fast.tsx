"use client";

import Link from "next/link";
import { useTheme } from "@/theme";

export default function Fast() {
  return <Link href="/">{useTheme()}</Link>;
}
