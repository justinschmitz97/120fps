import { hydrate, mount } from "svelte";
import OneKeystroke from "./landing/OneKeystroke.svelte";
import "./styles.css";

const page = document.querySelector("#page")!;
// the build puts the finished page into the HTML, the dev server does not
const start = page.hasChildNodes() ? hydrate : mount;
start(OneKeystroke, { target: page });
