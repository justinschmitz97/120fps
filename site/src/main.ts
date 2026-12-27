import { mount } from "svelte";
import OneKeystroke from "./landing/OneKeystroke.svelte";
import "./styles.css";

mount(OneKeystroke, { target: document.querySelector("#page")! });
