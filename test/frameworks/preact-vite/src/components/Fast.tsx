import { useState } from "react";

export default function Fast() {
  return <p>{useState("Fast")[0]}</p>;
}
